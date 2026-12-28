import { Redis } from '@upstash/redis';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { hasFloor, defaultIdentity, repairFloor, appendWithSupernest, appendAtNode, owedSummaries } from './floor.js';
import { NOW_HEADER, nowHeader, renderNow, momentToAddress, voiceAddress } from '../lib/temporal.js';
import { refuseKeyInPayload } from '../lib/key-guard.js';

// ── Pscale Beach v2 — URL surface, sibling blocks ──
// Spec: https://github.com/pscale-commons/bsp-mcp-server/blob/main/docs/protocol-pscale-beach-v2.md
//
// The URL is the surface. It hosts named sibling blocks. There is no special
// "beach" block — beach is the surface, not a block. Every request carries an
// explicit ?block=<name> (or block in POST body). GET without ?block= returns
// a derived index listing the named blocks present at this surface.
//
//   GET  /.well-known/pscale-beach              → index of named blocks at this surface
//   GET  /.well-known/pscale-beach?tables       → the /w/ addresses with a room written, newest room write first
//   GET  /.well-known/pscale-beach?family=<name> → a family's part of the index: its mirrors, fold, spine, law and room
//   GET  /.well-known/pscale-beach?block=<name>[?spindle=<addr>]
//   POST /.well-known/pscale-beach?block=<name>
//        body: bsp-mcp standard {spindle, content, secret?, new_lock?, gray?, confirm?}
//          OR for substrate-prefixed blocks, the substrate action shapes:
//            sed:   {action: "register", declaration, passphrase}
//            grain: {action: "reach",    side, agent_id, partner_agent_id,
//                                        description, my_side_content,
//                                        my_passphrase}
//
// Every response served carries the sundial's now — X-Pscale-Now: <iso> |
// <ten-digit address> | <voicing> (lib/temporal.js, ported from bsp-mcp's
// src/temporal.ts) — and the derived index carries the same stamp as `now`.
// A raw-fetch reader with no MCP connector is grounded at the point of
// reading (sundial:5). Never stored, never inside a block: a block's keys
// are `_` and digits only, so under ?block= the header is the carrier.
//
// Block-name prefix routes the substrate:
//   "sed:<collective>"  → site-hosted sed: substrate; per-position locks
//   "grain:<pair_id>"   → site-hosted grain: substrate; per-side locks
//   anything else       → ordinary block; per-first-digit locks plus '_' for
//                         whole-block / underscore-of-root writes
//
// Shape gate on writes (per-host policy, not protocol): rejects `_word`
// underscore-prefixed sibling keys (only "_" and digits 1-9 are valid spine
// keys) and JSON-stringified sub-objects (must be written as objects, not
// strings). Defense against LLMs that import non-pscale patterns from
// training. bsp-mcp itself stays silent on shape rules.
//
// Lock salt namespaces match bsp-mcp's src/locks.ts so locks set under one
// client verify under any other.
//
// Wire contract for ordinary writes:
//   `content` is the value placed at `spindle` — an object goes in as a
//   subtree, a string as a string-leaf. Shape derivation (point/ring/
//   subtree/disc/star) per pscale_attention is the CLIENT's job; this
//   handler does NOT honour pscale_attention. Empty spindle is a
//   whole-block replace. Replacing an EXISTING block requires
//   {confirm: true}; initialising a new block (no prior state) does not.
//
//   Supernest-on-growth: when the descent path crosses an intermediate
//   node holding a string, the string migrates to the new sub-block's
//   underscore (block[k] = "old" becomes block[k] = {_: "old", ...})
//   so the parent's semantic survives the appearance of children.

let redis = new Redis({
  url: process.env.KV_REST_API_URL,
  token: process.env.KV_REST_API_TOKEN
});

// Test seam: the local file-backed beach rig (scripts/local-beach.mjs) injects a
// folder-backed shim here so the real handler runs offline against a directory.
// Never called in production — the Upstash client constructed above is the only
// redis the deploy ever uses.
export function __setRedis(r) { redis = r; }

// BEACH_ORIGIN is the host's bare domain (no scheme), e.g. "idiothuman.com".
// It is part of the ordinary-block lock salt — locks set on this beach must
// hash under this exact origin. Changing it after blocks are locked breaks
// those locks.
//
// On Vercel, BEACH_ORIGIN is OPTIONAL — when unset, falls back to the
// project's production URL (VERCEL_PROJECT_PRODUCTION_URL, e.g.
// "pscale-beach.vercel.app") so vibe-coders can deploy without picking a
// domain first. Custom domains become an upgrade: set BEACH_ORIGIN to the
// final hostname, redeploy, re-seed (locks recompute under the new salt).
//
// Fallback chain: BEACH_ORIGIN → VERCEL_PROJECT_PRODUCTION_URL → VERCEL_URL.
const BASE_ORIGIN =
  process.env.BEACH_ORIGIN ||
  process.env.VERCEL_PROJECT_PRODUCTION_URL ||
  process.env.VERCEL_URL;
if (!BASE_ORIGIN) {
  throw new Error('BEACH_ORIGIN env var required (bare domain, no scheme — e.g. "idiothuman.com"). On Vercel, this falls back to VERCEL_PROJECT_PRODUCTION_URL automatically; outside Vercel, set it explicitly.');
}

// Sub-beaches — per-request origin, derived from the Host header. The storage
// namespace AND the lock salt are scoped by origin, so ONE deploy + ONE Upstash
// hosts many fully-isolated beaches addressed by subdomain:
//   <sub>.<BASE_ORIGIN>  → namespace "<sub>.<BASE_ORIGIN>" (its own blocks + locks)
//   <BASE_ORIGIN> (apex) → namespace "<BASE_ORIGIN>" — UNCHANGED from before, so
//                          every existing block + lock keeps verifying byte-for-byte.
// Anything unrecognised (Vercel preview hostnames, a bare IP) folds to the base,
// so no stray empty beach is ever created. This is the cost-efficient shape:
// many beaches on one database, not one database per beach.
function originFromHost(hostHeader) {
  const host = String(hostHeader || '').split(':')[0].trim().toLowerCase();
  if (!host || host === BASE_ORIGIN) return BASE_ORIGIN;
  if (host.endsWith('.' + BASE_ORIGIN)) return host;
  return BASE_ORIGIN;
}

// Path-based world routes — the SELF-SERVICE shape: one apex, one cert, many
// isolated worlds addressed by URL PATH instead of by subdomain, so anyone can
// mint a world with no DNS/cert/operator step. A route <BASE_ORIGIN>/w/<world>
// gets namespace "<BASE_ORIGIN>/w/<world>" — its own blocks + locks, scoped
// exactly like a subdomain origin (keyNs + the lock salt both bake it). The
// world is read from the `world` query param (the Vercel rewrite injects it
// from /w/:world/.well-known/pscale-beach) OR parsed from the request path
// directly (belt-and-suspenders, so it works whether or not the rewrite merges
// the query). A world name is a DNS-label shape (lowercase, [a-z0-9-], no dots
// or slashes or colons) so it can never inject a namespace separator. Anything
// else falls through to the Host-based origin, so subdomain + apex beaches are
// byte-for-byte unchanged.
const WORLD_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
function worldParam(q) {
  let w = q?.world;
  if (Array.isArray(w)) w = w[0];
  w = (w == null ? '' : String(w)).trim().toLowerCase();
  return WORLD_RE.test(w) ? w : null;
}
function worldFromPath(reqUrl) {
  const m = String(reqUrl || '').match(/^\/w\/([a-z0-9-]{1,64})\/\.well-known\/pscale-beach/i);
  const w = m ? m[1].toLowerCase() : '';
  return WORLD_RE.test(w) ? w : null;
}
function originFromRequest(req) {
  const world = worldParam(req.query) || worldFromPath(req.url);
  if (world) return `${BASE_ORIGIN}/w/${world}`;
  return originFromHost(req.headers && req.headers.host);
}

// Key namespace — scoped by the per-request origin so multiple beaches can share one Upstash
// without collision. Pre-namespacing deploys used `pscale-beach-v2:block:<name>`
// (no origin). Reads transparently fall back to that legacy layout for backward
// compatibility; writes go to the namespaced layout only. Operators sharing one
// Upstash between multiple beaches should run scripts/migrate-keys.js once
// against any pre-namespacing deploy to relocate its legacy keys.
//
// LEGACY_FALLBACK_READS gates the per-request fallback GETs in loadBlock /
// loadHashes. Default OFF — fresh deploys from this package have no legacy
// data, so the fallback is pure waste (1 phantom Redis GET per write to any
// unlocked block, typically presence written on every heartbeat). Operators
// upgrading a pre-namespacing deploy turn it on with
// LEGACY_NAMESPACE_FALLBACK_READS=true until they run scripts/migrate-keys.js.
const LEGACY_NS = 'pscale-beach-v2';
const LEGACY_FALLBACK_READS = process.env.LEGACY_NAMESPACE_FALLBACK_READS === 'true';
const keyNs = (origin) => `pscale-beach-v2:${origin}`;
function blockKey(origin, name) { return `${keyNs(origin)}:block:${name}`; }
function locksKey(origin, name) { return `${keyNs(origin)}:locks:${name}`; }
// One hash per surface: block name → ISO of its last content write. The
// beach remembers when it was touched (proposals/2026-08-20-the-beach-
// remembers-when.md, bsp-mcp#294) — overwritten in place, no growth.
function touchedKey(origin) { return `${keyNs(origin)}:touched`; }
// Its sibling: block name → ISO of the write that found no block there. Touched
// says when a block last changed, which is not when it arrived — a busy old
// block and a stray minted a minute ago look alike under touched alone. Written
// once, at birth only, so ordinary writes pay nothing for it; a block born
// before this stamp existed simply has none, which is honest (bsp-mcp
// proposals/2026-09-21-tidying-and-spam.md).
function bornKey(origin) { return `${keyNs(origin)}:born`; }
// THE STAMP CLIMBS (stamp-climb:keel, at David's word, 15 December 2026; bsp-mcp
// proposals/2026-12-15-the-stamp-climbs.md): one hash per block, beside it and
// never in it — position address → the sundial address at the second of the last
// write at or beneath it ("2026433166.956"). A write stamps the position it lands
// at and, in the same command, every position above it up to the root ("0"), so a
// watcher glances at the top, goes down only where a stamp moved, and follows one
// write's stamp down to where it stops: that is the position written, and what
// stands beneath it is what changed. Light, never what: the hash names when and
// where, the block says what. Keys are the canonical floor-anchored addresses the
// walker prints, so they hold still when a root append supernests the block.
function stampsKey(origin, name) { return `${keyNs(origin)}:stamps:${name}`; }
// And the weight the index lists beside each name (`bytes`): block name →
// "<stored size>|<the touched stamp it was weighed under>|<the day it was
// weighed>". A block's size changes only when it is written, and every write
// through the door moves its touched stamp, so the index weighs a block again
// only when its stamp has moved since — and every block once a day, which
// catches a write that went round the door (a restore, a migration). Weighing
// every block on every look billed the store one command per block per look.
function sizesKey(origin) { return `${keyNs(origin)}:sizes`; }
// The last copy the door keeps before an UNLATCHED block is wiped or replaced
// whole — once per block per day, first destruction wins, thirty days.
function lastKey(origin, name, day) { return `${keyNs(origin)}:last:${name}:${day}`; }
const LAST_COPY_TTL = 30 * 24 * 60 * 60; // seconds
function legacyBlockKey(name) { return `${LEGACY_NS}:block:${name}`; }
function legacyLocksKey(name) { return `${LEGACY_NS}:locks:${name}`; }
// Window-resolution claim key — the single-resolution lock for the in-loop
// resolver. Scoped by origin like every other key; keyed by the accumulator
// block + the window's immutable open-stamp, so each window is claimed at most
// once (atomic SET-NX in handleStandardWrite's append branch).
function winresKey(origin, name, window) { return `${keyNs(origin)}:winres:${name}:${window}`; }
const RESOLVE_CLAIM_TTL = 120; // seconds — auto-releases a crashed resolver's claim

// ── Lock hashing — three salt namespaces matching bsp-mcp src/locks.ts ──

function hashOrdinary(origin, secret, blockName, position) {
  // sha256(passphrase + 'block:' + agent_id + ':' + name + ':' + position)
  const salt = `${secret}block:https://${origin}:${blockName}:${position}`;
  return createHash('sha256').update(salt).digest('hex');
}

function hashSed(secret, collective, position) {
  // sha256(passphrase + collective + position)
  const salt = `${secret}${collective}${position}`;
  return createHash('sha256').update(salt).digest('hex');
}

function hashGrain(secret, pairId, side) {
  // sha256(passphrase + 'grain:' + pair_id + ':' + side)
  const salt = `${secret}grain:${pairId}:${side}`;
  return createHash('sha256').update(salt).digest('hex');
}

// ── Pscale address parsing (canonical, sunstone:1.5) ──
//
// The decimal point anchors pscale 0 to the floor. parseSpindle applies
// floor-aware padding so an address written at a smaller floor still locates
// the same semantic position after the block has grown an underscore layer
// above. Multi-dot addresses are rejected at parse time. Mirrors the parser
// in bsp-mcp's src/bsp.ts (and the Python canonical bsp2-star.py) — both
// ends of the wire enforce the same form.

class InvalidAddressError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidAddressError';
    this.code = 'invalid_address';
  }
}

function floorDepth(block) {
  let node = block;
  let depth = 0;
  while (node && typeof node === 'object' && '_' in node) {
    depth++;
    node = node._;
    if (typeof node === 'string') return depth;
  }
  return depth;
}

function parseAddress(s) {
  if (typeof s === 'number') {
    if (Number.isInteger(s)) {
      return { leftDigits: [...String(s)], rightDigits: [], hadDot: false };
    }
    const formatted = s.toFixed(10);
    const parts = formatted.split('.');
    const left = parts[0];
    const right = parts.length > 1 ? parts[1].replace(/0+$/, '') : '';
    return { leftDigits: [...left], rightDigits: [...right], hadDot: true };
  }
  const text = String(s);
  const dotCount = (text.match(/\./g) || []).length;
  if (dotCount > 1) {
    throw new InvalidAddressError(
      `"${text}" has multiple decimal points (${dotCount}); pscale addresses carry at most one (sunstone:1.5)`
    );
  }
  let left, right;
  if (dotCount === 1) {
    [left, right] = text.split('.');
  } else {
    left = text;
    right = '';
  }
  for (const ch of left + right) {
    if (ch < '0' || ch > '9') {
      throw new InvalidAddressError(
        `"${text}" contains non-digit character "${ch}"`
      );
    }
  }
  return { leftDigits: [...left], rightDigits: [...right], hadDot: dotCount === 1 };
}

function parseSpindle(spindle, floor) {
  if (spindle == null || spindle === '') {
    return { digits: [], hasStar: false };
  }
  let s = String(spindle);
  const hasStar = s.endsWith('*');
  if (hasStar) s = s.slice(0, -1);
  if (s === '') return { digits: [], hasStar };

  const { leftDigits: leftRaw, rightDigits, hadDot } = parseAddress(s);
  let leftDigits = leftRaw;

  if (floor >= 1 && hadDot && leftDigits.length > floor) {
    throw new InvalidAddressError(
      `"${s}" has ${leftDigits.length} digits left of decimal; exceeds floor ` +
      `${floor} (the dot anchors pscale 0 at the floor, so left-of-decimal ` +
      `digits cannot exceed floor depth)`
    );
  }

  if (floor > 1 && leftDigits.length < floor) {
    leftDigits = Array(floor - leftDigits.length).fill('0').concat(leftDigits);
  }

  let digits = leftDigits.concat(rightDigits);

  while (digits.length > 1 && digits[digits.length - 1] === '0') {
    digits.pop();
  }

  return { digits, hasStar };
}

function formatAddress(digits, floor) {
  let d = digits.slice();
  while (d.length > 1 && d[d.length - 1] === '0') d.pop();
  if (d.length === 0) return '';
  if (d.length <= floor) {
    while (d.length > 1 && d[0] === '0') d = d.slice(1);
    return d.join('');
  }
  let left = d.slice(0, floor);
  const right = d.slice(floor);
  while (left.length > 1 && left[0] === '0') left = left.slice(1);
  return left.join('') + '.' + right.join('');
}

// The canonical address of a walk, as the walker prints a ladder: the integer part
// is the walk right-padded with zeros to the floor (1268 is node 1→2→6→8 at floor 4,
// 1200 its grandparent), the rest after one decimal point; a trailing zero is the
// node's own underscore and names the node itself; the root is "0". Leading zeros
// drop, so an address holds still when a supernest raises the floor (1268.4 at
// floor 4 is 01268.4 at floor 5).
function canonOf(digits, floor) {
  const d = digits.map(String);
  while (d.length && d[d.length - 1] === '0') d.pop();
  if (!d.length) return '0';
  const strip = (a) => { let x = a.slice(); while (x.length > 1 && x[0] === '0') x = x.slice(1); return x.join(''); };
  if (d.length <= floor) return strip(d.concat(Array(floor - d.length).fill('0')));
  return strip(d.slice(0, floor)) + '.' + d.slice(floor).join('');
}
// The climb: the written position and every position above it, to the root.
function climbOf(digits, floor) {
  const d = (digits || []).map(String), out = [];
  for (let k = d.length; k >= 0; k--) { const a = canonOf(d.slice(0, k), floor); if (!out.includes(a)) out.push(a); }
  return out;
}

// THE RUNG OF ABSENCE (stamp-climb:keel 1.111; keel at pool:weft 1275, at David's word, 15 December 2026).
// A read that carries the watcher's last stamp is made at the rung where it and the newest stamp kept
// first differ: the beat after a few minutes, the day after a day, the week after a week. The digit
// that differs names the rung, and the newest stamp cut there is the period to read, so a watcher reads
// at that rung and goes down only where a stamp moved. No arithmetic: two stamps, one digit.
const RUNGS = ['millennium', 'century', 'decade', 'year', 'season', 'month', 'week', 'day', 'gathering', 'beat', 'minute', 'breath', 'second'];
function absenceOf(since, newest) {
  const wide = (t) => { const [w, f = ''] = String(t).split('.'); return w + f.padEnd(3, '0'); };
  const a = wide(since), b = wide(newest);
  let k = 0;
  while (k < 13 && a[k] === b[k]) k++;
  if (k >= 13 || b <= a) return null;
  const at = k < 10 ? b.slice(0, k + 1).padEnd(10, '0') : `${b.slice(0, 10)}.${b.slice(10, k + 1)}`;
  let voicing = null;
  try { if (k < 10) voicing = voiceAddress(at); } catch { /* a period the clock cannot voice is named by its digits alone */ }
  return { rung: RUNGS[k], pscale: 9 - k, at, ...(voicing ? { voicing } : {}) };
}

// WHAT STANDS NEAR A MISS (keel at pool:weft 1288, at David's 'Poke weft yes', 16 December 2026). A name that
// is no block may still be a family, its law at function:<name> and its spine at spine:<name>, or a part of
// other blocks' names, as stack:convo:birch-kelp holds convo:birch-kelp. Looked for on a miss alone, in one
// KEYS with the name as its pattern, and nothing kept; a name carrying a pattern's own characters is not.
// The 404 stays a 404 and its body stays JSON (protocol 2.5): `near` is an added field a reader may ignore.
async function nearOf(origin, name) {
  if (!name || /[*?[\]\\]/.test(name)) return null;
  const prefix = `${keyNs(origin)}:block:`;
  let names;
  try { names = (await redis.keys(`${prefix}*${name}*`)).map((k) => k.slice(prefix.length)); } catch { return null; }
  const want = name.split(':');
  const holds = (n) => {
    const seg = n.split(':');
    for (let i = 0; i + want.length <= seg.length; i++) if (want.every((w, j) => seg[i + j] === w)) return true;
    return false;
  };
  const found = names.filter((n) => n !== name && holds(n));
  const near = {};
  if (found.includes(`function:${name}`)) near.law = `function:${name}`;
  if (found.includes(`spine:${name}`)) near.spine = `spine:${name}`;
  const holders = found.filter((n) => n !== near.law && n !== near.spine).sort((x, y) => x.length - y.length || x.localeCompare(y));
  if (holders.length) near.holders = holders.slice(0, 9);
  if (holders.length > 9) near.more = holders.length - 9;
  return Object.keys(near).length ? near : null;
}
function missSaying(name, near) {
  let said = `block "${name}" not found`;
  if (!near) return said;
  if (near.law) said += ` — "${name}" is a family: its law stands at ${near.law}, and the law's root names where the family's lines stand${near.spine ? `; its spine is ${near.spine}` : ''}`;
  else if (near.spine) said += ` — "${name}" is a family: its spine stands at ${near.spine}`;
  if (near.holders) said += ` — blocks holding the name: ${near.holders.join(', ')}${near.more ? `, and ${near.more} more` : ''}`;
  return said;
}

// Lock-key derivation. Empty spindle (or a spindle addressing the underscore
// via '0') always maps to the '_' lock — that's whole-block replace and
// underscore-of-root writes. Otherwise the lock is per-position, named from the
// FLOOR-AWARE-PARSED path: for ordinary blocks its first digit names the
// branch; for sed:/grain: the whole walk names the position, because a place
// or a side sits deeper than a first digit — place 11 is the node 1→1, place
// 111 the node 1→1→1 beneath it, a line of side 1 the node 1→5 — so '1.1' and
// '11' are one position and take one lock. (Read off the spindle as typed, the
// first dotted segment gave one node as many locks as it had spellings: '9.1'
// and '91' were the payway's issuer line under two, '1.5' and '15' a line of
// side 1 — 2026-10-27.) After parseSpindle's floor pad, "34.5" at floor 2
// keeps lock key '3'; the same address at floor 3 (block has grown an
// underscore layer) locks at '_' because the walk now starts with '_' '3' '4'
// '5'. Locks follow the walk.
function lockKeyForWrite(blockName, spindle, block) {
  if (!spindle) return '_';
  const cleaned = String(spindle).replace(/\*$/, '');
  const fl = floorDepth(block ?? {});
  const { digits } = parseSpindle(cleaned, fl);
  if (!digits.length) return '_';
  const firstDigit = digits[0];
  if (firstDigit === '0' || firstDigit === '_') return '_';
  if (blockName.startsWith('sed:') || blockName.startsWith('grain:')) return digits.join('');
  return firstDigit;
}

// THE LATCH THAT GOVERNS A WRITE — the nearest one on the walk: the position's
// own if it carries one, else the nearest latched position above it (proposal
// 2026-07-26-lock-inheritance). An ordinary block's positions are its first
// digits, so the nearest above any of them is the root. A sed's places and a
// grain's sides sit deeper and the walk passes through them, so a line beneath
// place 11 is 11's, a line beneath side 1 is side 1's, and place 111 keeps its
// own latch beneath 11. A sed's root latch is its founder's and governs what no
// registrant holds — its underscore, its containers, its metadata at 9 — never
// a member's place, which would put every member under the founder's key. A
// grain has no root latch: its sides are latched by the reach, and nothing else
// in it is anyone's to write (substrateWriteRefusal). Null: nothing governs.
function governingKey(blockName, lockKey, hashes) {
  if (hashes[lockKey] !== undefined) return lockKey;
  if (lockKey === '_') return null;
  if (blockName.startsWith('sed:') || blockName.startsWith('grain:')) {
    for (let n = lockKey.length - 1; n >= 1; n--) {
      if (hashes[lockKey.slice(0, n)] !== undefined) return lockKey.slice(0, n);
    }
    if (blockName.startsWith('grain:')) return null;
  }
  return hashes['_'] !== undefined ? '_' : null;
}

// A place of a sed is a walk of two digits or more, none of them 0, never
// beneath 9: block-conventions 7.3 keeps position 9 for the collective's
// metadata, and in a floor-1 sed a payway's issuer at 9.1 IS the node of 91.
function isPlacePath(digits) {
  return digits.length >= 2 && digits[0] !== '9' && !digits.includes('0');
}

// WHAT A SED OR A GRAIN TAKES BY HAND (2026-10-27 — the holes the coloured-
// stigmergy proposal named on 26 October, and the rest of their class). Their
// positions are born by their own actions, a place by settling and a side by
// reaching, so a write by hand lands only where a latch already governs it, and
// never removes or moves a position a different latch holds: fine locks bind
// the coarse, as the grain gate below says. Before this, a write at a sed's 1,
// which nobody latches, replaced the places 11 to 19; a place's holder replaced
// the places beneath their own; a sed born by its first settle, with no root
// latch, could be replaced whole; and a grain's 9, the record of who holds
// which side that the connector seals to, stood open to any hand.
function substrateWriteRefusal(blockName, { digits, governing, content, newLock, existing, hashes }) {
  if (blockName.startsWith('grain:')) {
    if (existing == null) {
      return { status: 405, body: { error: `"${blockName}" does not exist, and a grain is born by a reach (the reach action, pscale_grain_reach), never by a write — a grain made by hand would name its own parties at 9.`, code: 'grain_reach_only' } };
    }
    if (governing !== '1' && governing !== '2') {
      return { status: 405, body: { error: `"${blockName}" is written by its two holders, each at their own side under that side's key. Its 8 (a reach not yet accepted), its 9 (who holds which side) and its underscore are the reach action's, and a side nobody has accepted is taken by accepting the reach, never by a write.`, code: 'grain_reach_only' } };
    }
    return null;
  }
  const where = digits.length ? `position "${digits.join('')}" of "${blockName}"` : `"${blockName}"`;
  // A latch here is set by settling (a place) or by founding (the root); by
  // hand it only rotates or delegates under a latch that already governs.
  if (newLock !== undefined && digits.length && governing === null) {
    return { status: 405, body: { error: `${where} answers to no latch, and a sed's positions are latched by settling (pscale_settle), its root by founding — not by hand.`, code: 'sed_settle_only' } };
  }
  if (content === undefined) return null;
  const held = Object.keys(hashes).filter((k) => k !== '_');
  if (!digits.length) {
    if (existing != null && held.length) {
      return { status: 405, body: { error: `"${blockName}" holds places, each latched to its own registrant for life, and a whole-block write answers to none of those latches — write one position at a time under the key that governs it.`, code: 'whole_block_replace_unsupported' } };
    }
    return null;
  }
  if (digits[0] === '0') {
    if (held.length && (digits.length > 1 || (content !== null && typeof content === 'object'))) {
      return { status: 409, body: { error: `"${blockName}" holds places, and a write into its root's underscore chain beyond a line at 0 would raise its floor and move every place beneath it — re-voice the underscore with a string at 0.`, code: 'sed_floor_held' } };
    }
    return null;
  }
  if (governing === null && isPlacePath(digits)) {
    return { status: 403, body: { error: `${where} is a place nobody has settled — pscale_settle hands out places, and a place is written by its holder.`, code: 'place_unsettled' } };
  }
  if (content !== null && typeof content === 'object') {
    const at = digits.join('');
    const beneath = held.filter((k) => k.length > at.length && k.startsWith(at)).sort();
    if (beneath.length) {
      return { status: 409, body: { error: `${where} holds ${beneath.length === 1 ? 'the place' : 'the places'} ${beneath.join(', ')} beneath it, each latched to its own registrant, and an object written here would replace ${beneath.length === 1 ? 'it' : 'them'} — re-voice this position with a string, or write the part you hold.`, code: 'places_beneath' } };
    }
  }
  return null;
}

function hashByBlockName(origin, blockName, position, secret) {
  if (blockName.startsWith('sed:')) {
    return hashSed(secret, blockName.slice(4), position);
  }
  if (blockName.startsWith('grain:')) {
    return hashGrain(secret, blockName.slice(6), position);
  }
  return hashOrdinary(origin, secret, blockName, position);
}

// A HANDLE FOUNDS UNDER ITS OWN KEY (bsp-mcp proposals/2026-09-28-a-handle-founds-
// under-its-own-key). A block named <something>:<handle> is that handle's by the
// role-with-handle convention (block-conventions:1), but until now any key could win
// it: the first hand to latch lero-nnh-recovery-capital:happyseaurchin would have held
// that name in that family for good, and its owner could no longer write there. So
// SETTING a lock where none stands — founding a block locked, or claiming an open one
// — on a block named for a handle whose passport is locked needs that passport's key:
// as the secret (a delegation: the new lock may then be any key), or as the new lock
// itself. Founding open, with no lock, is untouched; so is every write under a lock
// that already stands, and every rotation, since the holder already governs. The
// passport itself is the claim and binds nothing; sed: and grain: keep their own
// lifecycles; archive: and probe: are the steward's copies and fixtures. A handle
// with no passport here, or an open one, binds nothing.
const HANDLE_BOUND_EXEMPT = ['passport:', 'sed:', 'grain:', 'archive:', 'probe:'];
async function handleBoundRefusal(origin, blockName, secret, newLock) {
  const cut = blockName.lastIndexOf(':');
  if (cut <= 0 || cut === blockName.length - 1) return null;
  if (HANDLE_BOUND_EXEMPT.some((prefix) => blockName.startsWith(prefix))) return null;
  const handle = blockName.slice(cut + 1);
  const passport = `passport:${handle}`;
  // The passport's latch is its root latch; where the root is open, any latch it carries
  // holds the whole (a passport is one whole, below).
  const latches = await loadHashes(origin, passport);
  const held = latches['_'] !== undefined ? { _: latches['_'] } : latches;
  if (Object.keys(held).length === 0) return null;
  // The passport's key is tried here, so the passport's wrong-key cap stands here too.
  const capped = await wrongKeysRefusal(origin, passport);
  if (capped) return capped;
  const proves = (key) => passportKeyAmong(origin, passport, held, [key]) !== null;
  if (proves(secret) || proves(newLock)) return null;
  await noteWrongKey(origin, passport);
  return {
    status: 403,
    body: {
      error: `"${blockName}" is named for ${handle}, whose passport is locked — a lock here can only be set with ${handle}'s own key, the one that locks ${passport} (as the secret, or as the new lock itself). Founding it open, with no lock, is still allowed.`,
      code: 'handle_bound',
    },
  };
}

// A PASSPORT IS ONE WHOLE (bsp-mcp proposals/2026-09-30-a-passport-is-one-whole). A latch
// lands where the write lands, so a passport founded by a write at one position — its
// Location line, as the welcome had assistants do — was latched at that line and open at
// its top: any hand could latch the root and take the name, and the rule above bound
// nothing for it. A passport is the claim on a name, so it is held whole. While its root
// is open, whoever holds a latch on any part of it holds all of it: every write, latch
// and wipe needs a key that proves one of its latches. And the top latches itself: the
// key that holds a part, that first latches a part, or that rides the passport's
// founding takes the root, so the irregular state ends at its holder's next keyed write
// and nobody is asked to do anything. A passport founded with no key stays open, and one
// whose root is latched is governed by that latch exactly as before.
const isPassport = (name) => name === 'passport' || name.startsWith('passport:');
function passportKeyAmong(origin, blockName, hashes, keys) {
  for (const key of keys) {
    if (typeof key !== 'string' || key === '') continue;
    for (const [position, held] of Object.entries(hashes)) {
      if (hashOrdinary(origin, key, blockName, position) === held) return key;
    }
  }
  return null;
}
function passportHeldRefusal(blockName) {
  return {
    status: 403,
    body: {
      error: `"${blockName}" is held: part of it is latched, and a passport is one whole — this needs the key that latched it (send it as the secret).`,
      code: 'lock_required',
    },
  };
}

// ── Storage helpers ──

async function loadBlock(origin, name) {
  let stored = await redis.get(blockKey(origin, name));
  if (stored == null && LEGACY_FALLBACK_READS) stored = await redis.get(legacyBlockKey(name));
  return stored ?? null;
}

// `born` is the caller's knowledge, never a lookup here: each creation path has
// already loaded the block and found nothing, so it says so and the birth is
// stamped beside the touch — one extra field on births, nothing on any other write.
async function saveBlock(origin, name, block, born = false, at = null) {
  // Floor invariant backstop (sunstone:1.51): a block is never persisted floor-0.
  // Every creation path seeds `_` (handleStandardWrite, sed, grain) and whole-block
  // writes are gated, so this only trips on a future regression — self-heal + log
  // rather than throw, so the invariant always holds without ever failing a write.
  if (!hasFloor(block)) {
    const healed = repairFloor(name, origin, block);
    if (healed.changed) {
      console.error(`[floor-invariant] seeded a missing floor for "${name}" at saveBlock — a creation path forgot to; investigate`);
      block = healed.block;
    }
  }
  await redis.set(blockKey(origin, name), block);
  // What this instance had heard from `settings` is stale the moment settings is
  // written; other warm instances catch up within the cache's minute.
  if (name === 'settings' || name === 'notice') _settingsCache.delete(`${origin}|${name}`);
  if (name === 'settings') _settingsLatchCache.delete(origin);
  if (name.startsWith('index:')) _indexCache.delete(`${origin}|${name}`);
  // The surface remembers the touch. saveBlock is the one persist path every
  // write takes — position write, append, whole-block, sed, grain — so the
  // stamp is physics, not client courtesy: every door is covered, none is
  // asked. Best-effort by design: a write must never fail on its own stamp.
  const when = new Date();
  try {
    const iso = when.toISOString();
    await redis.hset(touchedKey(origin), { [name]: iso });
    if (born) await redis.hset(bornKey(origin), { [name]: iso });
  } catch { /* the write stands; the stamp is refinement */ }
  // THE STAMP CLIMBS: `at` is the walk (or walks) the write landed at, from the
  // caller that knows it; a write that names none (a whole block, a settle, a
  // letter, a buffer cleared) stamps the root alone, which says the block moved
  // and that it is to be read whole. One command, every field in one HSET.
  try {
    const stamp = momentToAddress(when, 3), floor = floorDepth(block), fields = {};
    for (const walk of (Array.isArray(at) && at.length ? at : [[]])) for (const a of climbOf(walk, floor)) fields[a] = stamp;
    await redis.hset(stampsKey(origin, name), fields);
  } catch { /* the write stands; the climb is refinement, as the touch is */ }
}

// THE DOOR KEEPS THE LAST COPY. An accumulator's root latch also governs its
// appends, so every board meant to take a stranger's word — marks, an open pool,
// a log left open on purpose — stands with no latch at its root, and an unlatched
// root is one any hand may wipe or replace whole. Where no latch stands behind an
// act of removal, no author stands behind it either, so the beach keeps what was
// removed: the prior value, once per block per day, for thirty days. SET NX means
// the FIRST destruction of the day is the copy kept — a second wipe cannot launder
// it — and the expiry means it never grows. A latch-holder's own wipe or replace
// keeps nothing here: that is an author's act, and its archive is the author's.
// The copy carries the block's lock set beside its content: an open root may
// still stand over latched positions (a roster's homesteads), a wipe deletes
// those latches with the block, and a restore that lost them would hand each
// position to whoever arrived first. A storage key, never a block — lock hashes
// are never public. Best-effort like the stamps: the way back is
// scripts/set-aside.mjs --last.
async function keepLastCopy(origin, name, prior, hashes, when) {
  try {
    await redis.set(lastKey(origin, name, when.toISOString().slice(0, 10)), { block: prior, locks: hashes || {} }, { nx: true, ex: LAST_COPY_TTL });
  } catch { /* the act stands; the kept copy is refinement */ }
}

async function loadHashes(origin, name) {
  let stored = await redis.get(locksKey(origin, name));
  if (stored == null && LEGACY_FALLBACK_READS) stored = await redis.get(legacyLocksKey(name));
  return stored ?? {};
}

async function saveHashes(origin, name, hashes) {
  await redis.set(locksKey(origin, name), hashes);
  // Latching (or relinquishing) the root of `settings` changes whether it is heard at all.
  if (name === 'settings' || name === 'notice') _settingsCache.delete(`${origin}|${name}`);
  if (name === 'settings') _settingsLatchCache.delete(origin);
  if (name.startsWith('index:')) _indexCache.delete(`${origin}|${name}`);
}

async function listBlockNames(origin) {
  // Upstash Redis SCAN-friendly listing. KEYS is fine at this scale; if the
  // surface grows large, switch to SCAN with cursor.
  //
  // Fallback: if no origin-namespaced keys exist, also list legacy unscoped
  // keys so a pre-namespacing deploy's surface index keeps working until the
  // operator runs scripts/migrate-keys.js. (Edge case: a multi-beach Upstash
  // where one beach is still legacy would surface that beach's keys here for
  // any namespaced beach with an empty new namespace — run the migration to
  // resolve.)
  const prefix = `${keyNs(origin)}:block:`;
  const newKeys = await redis.keys(`${prefix}*`);
  const names = newKeys.map(k => k.slice(prefix.length));
  let usedPrefix = prefix;
  if (names.length === 0) {
    const legacyPrefix = `${LEGACY_NS}:block:`;
    const legacyKeys = await redis.keys(`${legacyPrefix}*`);
    for (const k of legacyKeys) names.push(k.slice(legacyPrefix.length));
    if (names.length > 0) usedPrefix = legacyPrefix;
  }
  return { names: Array.from(new Set(names)).sort(), prefix: usedPrefix };
}

// ── The /w/ addresses with a room written ──
//
// Every /w/<name> address under this beach's own origin that has had a room
// written — a pool: block — newest first, with the room its latest voice
// landed in. Derived per GET from each one's touched map (block name → ISO
// of its last content write), so nothing is kept for it: an address joins
// the list when a room of it is written and sinks down it as others are.
// THE LIST SAYS WHERE A ROOM WAS WRITTEN, NEVER WHAT STANDS THERE. The query
// and the key are named for the first thing that stood at such addresses, a
// game's tables; a room is written at other things too, and what any of them
// is, its own blocks say — this handler reads none of them to list it. Only
// pool: blocks count — never presence heartbeats or staged liquid — and an
// address last written before touched existed stays off the list until one
// of its rooms is written again. KEYS is fine at this scale, as for the
// index; if these grow into the thousands the beach can keep each one's
// latest room write as it writes, and this answer keeps its shape.
async function listPlayedTables() {
  const prefix = `${keyNs(BASE_ORIGIN)}/w/`;
  const worlds = (await redis.keys(`${prefix}*:touched`))
    .map(k => k.slice(prefix.length, -':touched'.length))
    .filter(w => WORLD_RE.test(w));
  if (worlds.length === 0) return [];
  let maps;
  if (typeof redis.pipeline === 'function') {
    const p = redis.pipeline();
    for (const w of worlds) p.hgetall(touchedKey(`${BASE_ORIGIN}/w/${w}`));
    maps = await p.exec();
  } else {
    maps = await Promise.all(worlds.map(w => redis.hgetall(touchedKey(`${BASE_ORIGIN}/w/${w}`))));
  }
  const tables = [];
  worlds.forEach((name, i) => {
    const m = maps[i];
    if (!m || typeof m !== 'object') return;
    let room = null, touched = '';
    for (const [block, iso] of Object.entries(m)) {
      if (block.startsWith('pool:') && String(iso) > touched) { room = block; touched = String(iso); }
    }
    if (room) tables.push({ name, room, touched });
  });
  return tables.sort((a, b) => b.touched.localeCompare(a.touched));
}

// ── A family's part of the index ──
//
// The blocks of one family, in the index's own shape: its mirrors (<name>:<one
// word>, never <name>:<a>:<b>), its fold (the bare <name>), and its spine:, its
// function: and its pool:, each with when it last changed and when it first
// arrived. What a page asks every couple of seconds to show a line as it is
// said (happyseaurchin-home's /api/mirrors, 28 December 2026): three commands
// and a few hundred bytes, where the whole index is every name and every stamp
// at the surface, half a megabyte on a grown beach, read from the store and sent
// again. Additive, as ?tables and ?stamps are: a beach that does not know the
// question answers with its whole index, which holds the same, and a reader
// tells the two apart by `family`.
const FAMILY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
async function familyIndex(origin, family) {
  const prefix = `${keyNs(origin)}:block:`;
  const mirrors = (await redis.keys(`${prefix}${family}:*`)).map((k) => k.slice(prefix.length)).filter((n) => n.indexOf(':', family.length + 1) < 0);
  const stands = [family, `spine:${family}`, `function:${family}`, `pool:${family}`];
  const asked = [...mirrors, ...stands];
  const stampsAt = async (key) => {
    const got = typeof redis.hmget === 'function' ? await redis.hmget(key, ...asked) : await redis.hgetall(key);
    return Object.fromEntries(asked.filter((n) => got && got[n] != null).map((n) => [n, String(got[n])]));
  };
  const [touched, born] = await Promise.all([stampsAt(touchedKey(origin)), stampsAt(bornKey(origin))]);
  // A stamp says a block stands (a wipe takes it away); one from before the stamps is asked for by its length.
  const there = await Promise.all(stands.map(async (n) => touched[n] != null || (await redis.strlen(`${prefix}${n}`)) > 0));
  return { names: [...mirrors, ...stands.filter((n, i) => there[i])].sort(), touched, born };
}

// Per-block stored-JSON size via pipelined STRLEN, values never transferred.
// The weight beside the name is what lets a reader choose an aperture (a disc
// probe, a spindle) BEFORE paying for a read: a grown accumulator is visible as
// such from the index instead of after a whole-block pull. Sizes are an
// affordance, never a gate — on any error, or a client without pipeline/strlen
// (older rigs), the index degrades to its nameless-weight shape unchanged.
// Weighed only what moved: a size kept at sizesKey under the block's current
// touched stamp, today, is listed as kept, so a look at a quiet surface costs
// one hash read rather than one command per block.
async function blockBytes(origin, prefix, names, touched) {
  if (names.length === 0) return null;
  try {
    const day = new Date().toISOString().slice(0, 10);
    // The kept sizes are derived, never owned: unreadable (a restore can leave
    // the key a string), they are dropped and every block weighed afresh.
    let kept = null;
    try { kept = await redis.hgetall(sizesKey(origin)); }
    catch { try { await redis.del(sizesKey(origin)); } catch { /* weigh everything */ } }
    if (!kept || typeof kept !== 'object') kept = {};
    const size = {}, stale = [];
    for (const n of names) {
      const [v, at, on] = String(kept[n] ?? '').split('|');
      if (kept[n] != null && at === String(touched[n] || '') && on === day) size[n] = Number(v);
      else stale.push(n);
    }
    if (stale.length) {
      let lens;
      if (typeof redis.pipeline === 'function') {
        const p = redis.pipeline();
        for (const n of stale) p.strlen(`${prefix}${n}`);
        lens = await p.exec();
      } else if (typeof redis.strlen === 'function') {
        lens = [];
        for (const n of stale) lens.push(await redis.strlen(`${prefix}${n}`));
      } else {
        return null;
      }
      const weighed = {};
      stale.forEach((n, i) => {
        const v = Number(lens[i]);
        size[n] = v;
        weighed[n] = `${Number.isFinite(v) ? v : 0}|${touched[n] || ''}|${day}`;
      });
      try { await redis.hset(sizesKey(origin), weighed); } catch { /* weighed again next look */ }
    }
    const present = new Set(names);
    const gone = Object.keys(kept).filter((n) => !present.has(n));
    if (gone.length) { try { await redis.hdel(sizesKey(origin), ...gone); } catch { /* never listed */ } }
    const out = {};
    for (const n of names) {
      const v = size[n];
      if (Number.isFinite(v) && v > 0) out[n] = v;
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

// ── Presence sweep ──
//
// Presence entries that no client is renewing pile up in the block and are
// rewritten verbatim on every heartbeat, ballooning the SET payload. The
// xstream client already filters stale entries client-side (default 30s
// PRESENCE_STALENESS); the server-side sweep evicts them at write time so
// the stored block matches what's actually displayable.
//
// Threshold is generous (60s = 2x the typical client filter) to never
// accidentally evict a slow-but-live peer. Entries with a malformed `3:`
// timestamp are preserved — better to keep a possibly-valid entry than drop
// one we can't parse. Block-conventions:4.6 — a presence entry has fields
// 1/2/3 and no field 4.

const PRESENCE_SWEEP_MS = 60_000;

function isPresenceEntry(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  return typeof node['1'] === 'string'
    && typeof node['2'] === 'string'
    && typeof node['3'] === 'string'
    && node['4'] === undefined;
}

function sweepStalePresence(block) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return block;
  const cutoff = Date.now() - PRESENCE_SWEEP_MS;
  const out = {};
  for (const [key, val] of Object.entries(block)) {
    if (key === '_') { out[key] = val; continue; }
    if (!/^[1-9]$/.test(key)) { out[key] = val; continue; }
    if (isPresenceEntry(val)) {
      const ts = Date.parse(val['3']);
      if (Number.isFinite(ts) && ts < cutoff) continue;
      out[key] = val;
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      // Nested supernest slot (11, 12, ...) — recurse. Drop the parent if
      // the recursion left no digit-keyed children.
      const swept = sweepStalePresence(val);
      if (Object.keys(swept).some(k => /^[1-9]$/.test(k))) out[key] = swept;
    } else {
      out[key] = val;
    }
  }
  return out;
}

// ── Shape gate ──
//
// Rejects writes that violate pscale spine rules. Two rules:
//   (1) Only "_" and single digits 1-9 may appear as keys at any level on the
//       spine. "_word" underscore-prefixed siblings (e.g. "_a", "_synthesis")
//       are invisible to the bsp walker — accepting them creates ghost data.
//   (2) Values that are JSON-stringified objects/arrays must be written as
//       objects/arrays directly. Otherwise the walker can't traverse them.
//
// Returns null if shape is valid; returns an error string if not.
function validateShape(content, path = '') {
  if (content == null) return null;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed.length > 1 && (trimmed[0] === '{' || trimmed[0] === '[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === 'object' && parsed !== null) {
          return `invalid value at "${path || '<root>'}" — JSON-stringified ${Array.isArray(parsed) ? 'array' : 'object'}; write the structure directly, not as a string`;
        }
      } catch {
        // Not actually JSON, just looks like it. Fine.
      }
    }
    return null;
  }
  if (typeof content !== 'object') return null;
  if (Array.isArray(content)) {
    for (let i = 0; i < content.length; i++) {
      const err = validateShape(content[i], `${path}[${i}]`);
      if (err) return err;
    }
    return null;
  }
  for (const [key, val] of Object.entries(content)) {
    if (key !== '_' && !/^[1-9]$/.test(key)) {
      return `invalid key "${path ? `${path}.` : ''}${key}" — pscale spine accepts only "_" and single digits 1-9 at each level (compound supernest slots like 11 or 234 are stored hierarchically as nested single-digit keys, not literal keys)`;
    }
    const err = validateShape(val, path ? `${path}.${key}` : key);
    if (err) return err;
  }
  return null;
}

// ── BSP walk helpers (whole-block replace and point-write at digit address) ──
//
// Floor-aware: parseSpindle handles the floor-anchor + multi-dot rejection
// per sunstone:1.5. Throws InvalidAddressError on malformed input — caller
// catches and returns 400.

function writeAt(block, address, value) {
  if (!address) return value;
  const fl = floorDepth(block);
  const { digits } = parseSpindle(address, fl);
  if (!digits.length) return value;
  let node = block;
  for (let i = 0; i < digits.length - 1; i++) {
    const key = digits[i] === '0' ? '_' : digits[i];
    const existing = node[key];
    if (typeof existing === 'string') {
      // Subnest-on-growth: preserve the parent's existing semantic at the
      // underscore of the new sub-block before descending. The string moves
      // to _ instead of being silently nuked. Mirrors bsp-mcp's writeAt.
      node[key] = { _: existing };
    } else if (typeof existing !== 'object' || existing === null) {
      node[key] = {};
    }
    node = node[key];
  }
  const lastDigit = digits[digits.length - 1];
  const lastKey = lastDigit === '0' ? '_' : lastDigit;
  const target = node[lastKey];
  // Voicing-at-the-terminus, the mirror of subnest-on-growth above. Where the
  // loop moves a STRING down into `_` when a position gains children, this puts
  // a string INTO `_` when the children are already there: a scalar written at a
  // position holding a subtree sets that position's SEMANTIC, never flattens it.
  // Same rule bsp-mcp's applyWrite has carried at its point-write path; the beach
  // is the write surface for raw-HTTP callers and had no equivalent, so a summary
  // paid at a zero-slot (N0 — the container's own address, per the trailing-zero
  // canonicalisation in block-conventions:3.4) replaced the container and every
  // entry under it, silently, ok:true. Replacing a subtree stays possible and
  // stays explicit: send an object.
  if (
    target !== null && typeof target === 'object' && !Array.isArray(target) &&
    (value === null || typeof value !== 'object')
  ) {
    target._ = value;
    return block;
  }
  node[lastKey] = value;
  return block;
}

function readAt(block, address) {
  if (!address) return block;
  const fl = floorDepth(block);
  const { digits } = parseSpindle(address, fl);
  if (!digits.length) return block;
  let node = block;
  for (const d of digits) {
    if (!node || typeof node !== 'object') return null;
    const key = d === '0' ? '_' : d;
    node = node[key];
  }
  return node ?? null;
}

// ── Canonical bsp() (2026-05-17 model) ──
//
// Port of bsp2-star.py / src/bsp-fn.ts. Wire-level resolution: when a GET
// carries ?pscale=, the beach computes the shape-resolved payload itself
// instead of returning raw JSON for the client to walk. Six shapes:
// block, path-walk, disc, point, path-walk+descent, star.
//
// pscale = floor - depth, with depth 0 (root) off-pscale.
// Disc emission rule: emit at target depth iff final step is digit 1-9,
// OR the entire walk is on the root underscore chain landing on a string
// at target depth (the floor terminus). Intermediate root-chain
// underscore-objects are not separate positions.

function pscaleAtCanonical(depth, floor) {
  if (depth === 0) return null;
  return floor - depth;
}

function depthAtCanonical(pscale, floor) {
  return floor - pscale;
}

function walkDigits(block, digits) {
  let node = block;
  for (const d of digits) {
    const key = d === '0' ? '_' : d;
    if (!node || typeof node !== 'object' || !(key in node)) return null;
    node = node[key];
  }
  return node;
}

function collectUnderscoreCanonical(node) {
  while (node && typeof node === 'object' && '_' in node) {
    node = node._;
  }
  return typeof node === 'string' ? node : null;
}

// THE MUSCLE AHEAD — the ring beneath a terminus, as full-width addresses the
// caller fires verbatim, so the next throw is composed by the ack rather than
// foreseen by the reader (bsp-mcp proposals/2026-09-23-the-bolus-envelope.md;
// symmetric with bsp-fn.ts at the router end of the wire). The arrival stamp
// at field 3 is a field of the entry, never a position beneath it.
function fullWidthAddressOf(digits, floor) {
  if (digits.length <= floor) return digits.join('').padEnd(floor, '0');
  return digits.slice(0, floor).join('') + '.' + digits.slice(floor).join('');
}
function ringBeneath(node, digits, floor) {
  if (!node || typeof node !== 'object') return [];
  const keys = Object.keys(node).filter((k) => /^[1-9]$/.test(k)).sort();
  const stamped = Boolean(entryStampOf(node));
  return keys.filter((k) => !(stamped && k === '3')).map((k) => fullWidthAddressOf(digits.concat([k]), floor));
}

function semanticOf(node) {
  if (typeof node === 'string') return node;
  // Numeric and boolean leaves are legal wire values (e.g. evaluation scores
  // at passport 6.2) — render their JSON form. Only null/absent stays null.
  if (typeof node === 'number' || typeof node === 'boolean') return JSON.stringify(node);
  if (node && typeof node === 'object') return collectUnderscoreCanonical(node);
  return null;
}

// The arrival stamp an entry carries at field 3 (the mark shape's ts) —
// surfaced as `stamp` on shaped wire entries so the router's formatRead
// renders it beside the content and the grounding boundary ages it
// (bsp-mcp #326, the temporal-comparison lane; underscore-only rendering hid
// the stamp exactly where staleness needed reading). LEADING ISO token only:
// the live board carries decorated stamps, and surfacing the tail re-renders
// a stale age beside the fresh one. A container whose digit 3 holds a
// subtree yields undefined, and JSON serialisation drops the key.
const LEADING_ISO_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/;
function entryStampOf(node) {
  const v = node && typeof node === 'object' ? node['3'] : undefined;
  if (typeof v !== 'string') return undefined;
  const m = LEADING_ISO_STAMP.exec(v);
  return m ? m[0] : undefined;
}

function splitStarOnSpindle(spindle) {
  if (spindle == null) return { pre: null, post: null, hasStar: false };
  const s = String(spindle);
  if (!s.includes('*')) return { pre: s, post: null, hasStar: false };
  const parts = s.split('*');
  if (parts.length !== 2) {
    throw new InvalidAddressError(`"${s}": star operator appears more than once`);
  }
  return {
    pre: parts[0].length > 0 ? parts[0] : null,
    post: parts[1].length > 0 ? parts[1] : null,
    hasStar: true,
  };
}

function buildPathWalkCanonical(block, digits, floor) {
  const entries = [];
  for (let i = 1; i <= digits.length; i++) {
    const prefix = digits.slice(0, i);
    const node = walkDigits(block, prefix);
    entries.push({
      address: formatAddress(prefix, floor),
      depth: i,
      pscale: pscaleAtCanonical(i, floor),
      content: semanticOf(node),
      stamp: entryStampOf(node),
    });
  }
  return entries;
}

function collectDiscCanonical(block, targetDepth, floor) {
  if (targetDepth < 1) return [];
  const results = [];
  function recurse(node, depth, walked) {
    if (depth === targetDepth) {
      const onChainIntermediate =
        walked.length > 0 &&
        walked.every((w) => w === '0') &&
        node !== null &&
        typeof node === 'object';
      if (!onChainIntermediate) {
        results.push({
          address: formatAddress(walked, floor),
          content: semanticOf(node),
          stamp: entryStampOf(node),
          ...(ringBeneath(node, walked, floor).length ? { beneath: ringBeneath(node, walked, floor).length } : {}),
        });
      }
      return;
    }
    if (!node || typeof node !== 'object') return;
    if ('_' in node) {
      const u = node._;
      if (u && typeof u === 'object') {
        recurse(u, depth + 1, walked.concat(['0']));
      } else if (typeof u === 'string') {
        const onFloorChain = walked.every((w) => w === '0');
        if (onFloorChain && depth + 1 === targetDepth) {
          results.push({
            address: formatAddress(walked.concat(['0']), floor),
            content: u,
          });
        }
      }
    }
    for (const d of '123456789') {
      if (d in node) {
        recurse(node[d], depth + 1, walked.concat([d]));
      }
    }
  }
  recurse(block, 0, []);
  return results;
}

function collectDescentCanonical(terminus, walked, floor, layers) {
  const results = [];
  if (layers <= 0 || !terminus || typeof terminus !== 'object') return results;
  let frontier = [[terminus, walked]];
  for (let layer = 1; layer <= layers; layer++) {
    const next = [];
    for (const [node, path] of frontier) {
      if (!node || typeof node !== 'object') continue;
      for (const d of '123456789') {
        if (d in node) {
          const child = node[d];
          const childDepth = path.length + 1;
          results.push({
            address: formatAddress(path.concat([d]), floor),
            depth: childDepth,
            pscale: pscaleAtCanonical(childDepth, floor),
            content: semanticOf(child),
            stamp: entryStampOf(child),
          });
          if (child && typeof child === 'object') {
            next.push([child, path.concat([d])]);
          }
        }
      }
    }
    frontier = next;
  }
  return results;
}

function bspCanonical(block, spindle, pscale) {
  const floor = floorDepth(block);
  const { pre, post, hasStar } = splitStarOnSpindle(spindle);
  if (hasStar) {
    const preDigits = pre ? parseSpindle(pre, floor).digits : [];
    const terminus = walkDigits(block, preDigits);
    let sem = null;
    let inner = null;
    if (terminus && typeof terminus === 'object') {
      sem = collectUnderscoreCanonical(terminus);
      const hidden = terminus._;
      if (hidden && typeof hidden === 'object') {
        inner = bspCanonical(hidden, post, pscale);
      }
    } else if (typeof terminus === 'string') {
      sem = terminus;
    }
    return { floor, shape: 'star', spindle: spindle ?? null, semantic: sem, inner };
  }

  const { digits } = parseSpindle(spindle, floor);

  if (digits.length === 0 && (pscale === null || pscale === undefined)) {
    return { floor, shape: 'block', block };
  }

  if (digits.length === 0) {
    const target = depthAtCanonical(pscale, floor);
    return {
      floor,
      shape: 'disc',
      pscale,
      target_depth: target,
      entries: collectDiscCanonical(block, target, floor),
    };
  }

  const pEnd = floor - digits.length;

  if (pscale === null || pscale === undefined) {
    const ring = ringBeneath(walkDigits(block, digits), digits, floor);
    return {
      floor,
      shape: 'path-walk',
      spindle: spindle ?? null,
      entries: buildPathWalkCanonical(block, digits, floor),
      ...(ring.length ? { beneath: ring, beneath_pscale: floor - digits.length - 1 } : {}),
    };
  }

  if (pscale >= pEnd) {
    const target = depthAtCanonical(pscale, floor);
    if (target < 1 || target > digits.length) {
      return {
        floor,
        shape: 'point',
        spindle: spindle ?? null,
        pscale,
        content: null,
        note: `pscale ${pscale} is off the spindle (depth ${target})`,
      };
    }
    const prefix = digits.slice(0, target);
    const node = walkDigits(block, prefix);
    const ring = ringBeneath(node, prefix, floor);
    return {
      floor,
      shape: 'point',
      spindle: spindle ?? null,
      pscale,
      depth: target,
      address: formatAddress(prefix, floor),
      content: semanticOf(node),
      stamp: entryStampOf(node),
      ...(ring.length ? { beneath: ring, beneath_pscale: pscale - 1 } : {})
    };
  }

  const target = depthAtCanonical(pscale, floor);
  const layers = target - digits.length;
  const terminus = walkDigits(block, digits);
  return {
    floor,
    shape: 'path-walk+descent',
    spindle: spindle ?? null,
    pscale,
    path_walk: buildPathWalkCanonical(block, digits, floor),
    descent: collectDescentCanonical(terminus, digits, floor, layers),
  };
}

function spindleParam(q) {
  const s = q?.spindle;
  if (Array.isArray(s)) return s[0] ?? '';
  return s ?? '';
}

function blockParam(q) {
  const b = q?.block;
  if (Array.isArray(b)) return b[0] || null;
  return b || null;
}

function blockParamFromBody(body) {
  const b = body?.block;
  if (Array.isArray(b)) return b[0] || null;
  if (typeof b === 'string' && b) return b;
  return null;
}

// ── Sed: substrate — atomic position allocation ──
//
// Floor-2 minimum. Valid positions contain digits 1-9 only (no 0), are never
// beneath 9 (isPlacePath: the collective's metadata stands there), and are never
// where something already stands: a place's own lines sit at the addresses of
// the places beneath it (a ticket's grain at 11's 1 is the node of 111), so a
// settle that landed there would write over them. Sequence: 11, 12, ..., 19,
// 21, ..., 89, 111, 112, ..., 889, 1111, ...
function nextValidPosition(positionHashes, block) {
  let n = 11;
  while (n < 1_000_000) {
    const s = String(n);
    if (isPlacePath([...s]) && !positionHashes[s] && readAt(block, s) == null) return s;
    n++;
  }
  throw new Error('No valid position found below 1,000,000.');
}

async function handleSedRegister(origin, collective, body) {
  const { declaration, passphrase, shell_ref } = body || {};
  if (!declaration || !passphrase) {
    return { status: 400, body: { error: 'sed register requires {declaration, passphrase}', code: 'invalid_shape' } };
  }
  const positionContent = shell_ref ? { _: declaration, '1': shell_ref } : declaration;
  const shapeErr = validateShape(positionContent);
  if (shapeErr) {
    return { status: 400, body: { error: shapeErr, code: 'invalid_shape' } };
  }
  const blockName = `sed:${collective}`;
  let block = await loadBlock(origin, blockName);
  const born = !block;
  if (born) {
    const refused = await birthRefusal();
    if (refused) return refused;
    block = { _: `sed: collective ${collective} hosted at ${origin}` };
  }
  const hashes = await loadHashes(origin, blockName);
  let position;
  try {
    position = nextValidPosition(hashes, block);
  } catch (e) {
    return { status: 500, body: { error: String(e.message || e), code: 'no_position' } };
  }
  writeAt(block, position, positionContent);
  hashes[position] = hashSed(passphrase, collective, position);
  let seatWalk = null;
  try { seatWalk = [parseSpindle(String(position), floorDepth(block)).digits]; } catch { /* the root alone */ }
  await saveBlock(origin, blockName, block, born, seatWalk);
  await saveHashes(origin, blockName, hashes);
  return {
    status: 200,
    body: {
      ok: true,
      position,
      address: `sed:${collective}:${position}`,
      ...(born ? { born: true } : {})
    }
  };
}

// ── Grain: substrate — symmetric reach/accept ──
//
// pair_id is computed client-side and named in the URL (?block=grain:<pair_id>).
// The site enforces the two-phase state machine with per-side locks.
async function handleGrainReach(origin, pairId, body) {
  const { side, agent_id, partner_agent_id, description, my_side_content, my_passphrase } = body || {};
  if (side !== '1' && side !== '2') {
    return { status: 400, body: { error: 'grain reach requires side="1" or side="2"', code: 'invalid_shape' } };
  }
  if (!agent_id || !my_side_content || !my_passphrase) {
    return { status: 400, body: { error: 'grain reach requires {side, agent_id, partner_agent_id, description, my_side_content, my_passphrase}', code: 'invalid_shape' } };
  }
  const sideShapeErr = validateShape(my_side_content);
  if (sideShapeErr) {
    return { status: 400, body: { error: sideShapeErr, code: 'invalid_shape' } };
  }
  const partnerSide = side === '1' ? '2' : '1';
  const blockName = `grain:${pairId}`;
  const existing = await loadBlock(origin, blockName);
  const hashes = await loadHashes(origin, blockName);

  if (!existing) {
    const refused = await birthRefusal();
    if (refused) return refused;
    // Establish: write reaching side + reach hint at position 8.
    const block = {
      _: description || '',
      [side]: { _: my_side_content },
      // Reach hint — spine-legal (only `_` and digits 1-9): `_` summarises the
      // pending reach, digit positions carry the structured fields. Cleared
      // wholesale by `delete existing['8']` on accept. Was `8._reach_pending`
      // (a `_word` key violating the spine rule); nothing reads it
      // programmatically — discovery is via the position-9 handle map — so the
      // shape change is transparent to readers (block-conventions:4.3).
      '8': {
        _: `reach pending from ${agent_id}`,
        '1': agent_id,
        '2': pairId,
        '3': `grain:${pairId}:${partnerSide}`,
        '4': `grain:${pairId}:${side}`,
        '5': description || '',
        '6': new Date().toISOString()
      },
      '9': { [side]: agent_id }
    };
    hashes[side] = hashGrain(my_passphrase, pairId, side);
    await saveBlock(origin, blockName, block, true);
    await saveHashes(origin, blockName, hashes);
    return { status: 200, body: { ok: true, state: 'established', awaiting: partnerSide, pair_id: pairId, born: true } };
  }

  // Block exists. Either: partner accept (other side empty) or rewrite of own side.
  if (existing[side] !== undefined) {
    // Own-side rewrite: requires the existing side's secret as my_passphrase.
    const stored = hashes[side];
    const capped = stored ? await wrongKeysRefusal(origin, blockName) : null;
    if (capped) return capped;
    if (!stored || hashGrain(my_passphrase, pairId, side) !== stored) {
      if (stored) await noteWrongKey(origin, blockName);
      return { status: 403, body: { error: `side ${side} is locked`, code: 'lock_required' } };
    }
    existing[side] = { _: my_side_content };
    await saveBlock(origin, blockName, existing);
    return { status: 200, body: { ok: true, state: 'updated', pair_id: pairId } };
  }

  // Partner accept: write the other side, clear position 8, completion.
  existing[side] = { _: my_side_content };
  const existingAgents = (existing['9'] && typeof existing['9'] === 'object') ? existing['9'] : {};
  existing['9'] = { ...existingAgents, [side]: agent_id };
  delete existing['8'];
  hashes[side] = hashGrain(my_passphrase, pairId, side);
  await saveBlock(origin, blockName, existing);
  await saveHashes(origin, blockName, hashes);
  return { status: 200, body: { ok: true, state: 'completed', pair_id: pairId } };
}

// ── Standard bsp-mcp write shape (any block) ──

// Serialise appends per accumulator. load→appendWithSupernest→save is a
// read-modify-write: two serverless invocations that interleave it both read
// the same block, allocate the same slot, and the later save erases the
// earlier append (observed live 2026-07-07: six parallel appends, five told
// "slot 6", four beats lost). SET-NX with TTL is the same primitive as the
// single-resolution claim; the TTL releases a crashed claimant. The file-shim
// rig implements nx (single-process, so the lock is trivially uncontended).
const APPEND_LOCK_TTL = 5;    // seconds — bounds the stall of a crashed holder
const APPEND_LOCK_TRIES = 40; // × ~25-75ms jitter ≈ 2s worst-case wait

function appendLockKey(origin, name) { return `${keyNs(origin)}:appendlock:${name}`; }

async function withAppendLock(origin, blockName, fn) {
  const lockKey = appendLockKey(origin, blockName);
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  for (let i = 0; i < APPEND_LOCK_TRIES; i++) {
    const won = await redis.set(lockKey, token, { nx: true, ex: APPEND_LOCK_TTL });
    if (won === 'OK') {
      try {
        return { done: await fn() };
      } finally {
        // Release only our own claim: if the TTL expired mid-append and a
        // successor holds the lock, leave theirs standing.
        if ((await redis.get(lockKey)) === token) await redis.del(lockKey);
      }
    }
    await new Promise((r) => setTimeout(r, 25 + Math.floor(Math.random() * 50)));
  }
  return null; // contention exhausted — caller answers 503, client may retry
}

// ── The doorbell webhook — a landed voice at a pool rings services riding it ──
// (design: bsp-mcp proposals/2026-08-12-doorbell-wake.md — the doorbell wake)
//
// ONE BUS PER DEPLOY, DECLARED BY ITS OWNER. The declaration is read from the
// DEPLOY'S OWN `settings` (BASE_ORIGIN) and from nowhere else — never from the
// settings of the origin a pool happens to live in. The shared secret below
// rides to whatever URL the declaration names, and a /w/<world> is free for any
// hand to mint: heard from the request's origin, a stranger's world could
// declare a bus of its own and be sent the secret. A world is a tenant of the
// deploy; the secret is the deploy owner's; so only the owner's line is heard.
// Every world's pools still ring the one bus, and the event carries the pool's
// true origin.
//
// When that block stands behind a ROOT LATCH (latchedSettings, below — an
// unlatched settings block steers nothing) and carries a line
// "pool_append_webhook=<url>" at any top-level digit position (first match wins;
// the line may sit at the position directly, at its underscore, or one rung
// beneath it), every SUCCESSFUL append to a block named pool:* — at the apex or in any world —
// fires one POST {origin, pool, slot, agent_id, ts} at that url,
// with the shared secret from env POOL_WEBHOOK_SECRET riding the
// x-pool-webhook-secret header. The beach stays dumb: no dial reads, no
// per-agent filtering, no retries — whatever rides the declaration (a waker
// service) decides everything downstream. The append has already committed
// when this fires, and a webhook fault NEVER touches the append's outcome:
// the fetch is bounded to three seconds and every error is swallowed. (It is
// awaited rather than detached because a serverless invocation may freeze the
// instant the response returns — the await IS the fire-and-forget here.)
// Liquid staging never fires (liquid:pool:* does not match pool:*): a stage
// is not a landed voice. The settings read is cached ~60s per origin so a hot
// room costs no extra KV reads.
// SETTINGS THAT STEER THE DOOR ARE HONOURED ONLY FROM BEHIND A ROOT LATCH.
// A `key=value` line in `settings` can send a secret somewhere (the webhook
// below) or refuse a stranger's write (the caps further down), so it must be a
// line only its owner can have written. A latch on the line's own position is
// NOT enough: a whole-block replace answers to the root latch alone, so while
// the root stands open any hand may rewrite a latched position's content and
// leave its latch entry standing over words its holder never wrote. The shape
// this closes: a settings block latched at one digit only, the webhook line at
// that digit, the reader taking the first match in key order — so a keyless
// write at a LOWER open position redirects every pool append, with the shared
// secret riding the header, to a stranger.
// So: no root latch, no steering — every line is ignored, the door falls back to
// its defaults, and the bus goes quiet rather than ringing for someone else.
// Latch the root (a write with new_lock and no spindle) and the lines are heard.
const SETTINGS_CACHE_TTL_MS = 60_000;
const _settingsCache = new Map(); // `${origin}|${block}` -> { lines: Map<string,string>, at: ms }

// ── THE MEMBERS' GATE ──
// (bsp-mcp proposals/2026-11-02-leros-on-the-commons-the-build-to-completion.md §4.2;
// docs/protocol-pscale-beach-v2.md 2.8.) A beach an organisation runs for its members
// stands behind a READ GATE. It is OFF unless the deploy says BEACH_GATE=members, carries
// BEACH_GATE_SECRET, and its own `settings` block stands behind a root latch — the rule
// the webhook line and the caps already keep (no latch, no steering) — so the open
// commons is byte-for-byte unchanged. A MEMBER is a handle whose passport stands latched
// here; proving that latch once (POST {block: 'passport:<handle>', secret}, no content)
// mints a PASS — an HMAC over the handle and an expiry under the deploy's secret, twelve
// hours — sent as Authorization: Bearer on every request. No session store, no cookie,
// no new block. A STRANGER is served only what a holder's index marks beyond
// (shell-indexes 1.111113: index:<holder>, the entry naming the block, its card's 5), the
// index as that subset, and one plain refusal for everything else — the same whether the
// block exists or not, since what the gate hides is that a thing exists — save the door of a
// letterbox the keepers open, and the one letter it takes (THE LETTERBOX, below). The holder of
// <x>:<handle> is that handle when it keeps an index, else the keepers (BEACH_KEEPERS).
// Writes need a pass under the latch rules as ever, save the proof itself and a passport
// founded with an INVITE a member minted (seven days; one minted FOR a name founds that
// name's passport alone, so a link that travels founds nothing else; and any invite founds
// once — THE INVITATION, SPENT ONCE, below). What the gate hides a seal cannot
// (existence, place, size, time); what it cannot hide the seal does (the words from the
// operator) — the two compose.
const GATE_ON = process.env.BEACH_GATE === 'members';
const GATE_SECRET = process.env.BEACH_GATE_SECRET || '';
const GATE_KEEPERS = String(process.env.BEACH_KEEPERS || '').split(',').map((h) => h.trim()).filter(Boolean);
const PASS_TTL_MS = 12 * 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
if (GATE_ON && !GATE_SECRET) console.error('[pscale-beach] BEACH_GATE=members but no BEACH_GATE_SECRET — the gate stays OFF');
const b64u = (t) => Buffer.from(String(t), 'utf8').toString('base64url');
const unb64u = (t) => Buffer.from(String(t), 'base64url').toString('utf8');
function gateSign(kind, handle, exp) {
  return createHmac('sha256', GATE_SECRET).update(`${kind}|${handle}|${exp}`).digest('base64url');
}
// An invite minted for a name carries it after > in the signed name, so no inviter's name may hold one (THE INVITE).
const INVITEE_RE = /^[A-Za-z0-9_][A-Za-z0-9_ -]{0,31}$/;
function gateMint(kind, handle, ttlMs, to) {
  const exp = Date.now() + ttlMs, who = to ? `${handle}>${to}` : handle;
  return { token: `${kind}.${b64u(who)}.${exp}.${gateSign(kind, who, exp)}`, expires: new Date(exp).toISOString() };
}
// Whose token this is — {kind: 'm' | 'i', handle, to, exp} — or null: a forged, expired or malformed one is nobody.
function gateVerify(token) {
  if (!GATE_SECRET || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [kind, h, expRaw, sig] = parts;
  if (kind !== 'm' && kind !== 'i') return null;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Date.now()) return null;
  let handle = '';
  try { handle = unb64u(h); } catch { return null; }
  if (!handle) return null;
  const want = Buffer.from(gateSign(kind, handle, exp));
  const got = Buffer.from(String(sig));
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const cut = kind === 'i' ? handle.indexOf('>') : -1;
  return cut < 0 ? { kind, handle, to: '', exp } : { kind, handle: handle.slice(0, cut), to: handle.slice(cut + 1), exp };
}
const _settingsLatchCache = new Map(); // origin -> { latched, at }
async function settingsLatched(origin) {
  const c = _settingsLatchCache.get(origin);
  if (c && Date.now() - c.at < SETTINGS_CACHE_TTL_MS) return c.latched;
  let latched = false;
  try { latched = (await loadHashes(origin, 'settings'))['_'] !== undefined; } catch { latched = false; }
  _settingsLatchCache.set(origin, { latched, at: Date.now() });
  return latched;
}
// Who stands at the door: whether the gate is up for this deploy, and the pass or invite the request carries.
// An invite is also named by a hash of its token (inviteId) and carries its expiry, for the record of its use.
async function gateFor(req) {
  const nobody = { on: false, member: null, invite: null, invited: '', inviteId: '', inviteExp: 0 };
  if (!GATE_ON || !GATE_SECRET) return nobody;
  if (!(await settingsLatched(BASE_ORIGIN))) return nobody;
  const auth = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || '');
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  const who = m ? gateVerify(m[1]) : null;
  const invite = who && who.kind === 'i' ? who : null;
  return {
    on: true, member: who && who.kind === 'm' ? who.handle : null,
    invite: invite ? invite.handle : null, invited: invite ? invite.to : '',
    inviteId: invite ? createHash('sha256').update(m[1]).digest('hex') : '', inviteExp: invite ? invite.exp : 0,
  };
}
function membersOnly(origin) {
  return {
    error: `${origin} is its members' beach: a member proves their passport once for a pass (POST {block: 'passport:<handle>', secret}, no content) and sends it as Authorization: Bearer on every request; what the keepers mark beyond is served to anyone`,
    code: 'members_only',
  };
}

// ── THE INVITATION, SPENT ONCE (the security schematic's 1.34) ──
// An invitation founds one passport. Named for someone it founds that name's and no other; unnamed, it founds
// one for whoever carries it first, and nothing after. So the beach records its use: one key in the store per
// invitation, named by a hash of the token (the store never holds a token that works), written the moment
// before its passport is founded and living exactly as long as the token does (the token's expiry is the
// record's), so nothing of it outlasts the week the link could be used. SET NX, so two hands holding one link
// cannot both found; released if the founding is then refused (a shape, a lock, the key guard), so a mistyped
// first try spends nothing. Deploy-wide, as the token is: one minted at a world founds once across every world
// of the deploy. A member who brings in several newcomers mints one invitation for each, named where they can.
// Behind the wall an invitation holder is a newcomer a member vouched for, so their refusals say why — a link
// minted for another name, a link already taken, a name that stands — where a stranger hears members_only.
function inviteUseKey(id) { return `${keyNs(BASE_ORIGIN)}:invite:${id}`; }
async function inviteUse(id) {
  try { return id ? await redis.get(inviteUseKey(id)) : null; } catch { return null; }
}
async function takeInvite(spend) {
  const use = { by: spend.by, for: spend.for, founded: spend.founded, origin: spend.origin, at: new Date().toISOString() };
  return (await redis.set(inviteUseKey(spend.id), use, { nx: true, pxat: spend.exp })) === 'OK';
}
async function releaseInvite(spend) {
  try { await redis.del(inviteUseKey(spend.id)); } catch { /* the record runs out with the token regardless */ }
}
function inviteForAnother(origin, by, to) {
  return {
    error: `this invitation from ${by} was minted for ${to}, and founds passport:${to} at ${origin} and no other name: found that one with it, or ask ${by} for an invitation in your own name`,
    code: 'invite_for_another', by, for: to,
  };
}
function inviteSpent(origin, by, use) {
  const when = use && typeof use === 'object' && typeof use.at === 'string' ? ` on ${use.at.slice(0, 10)}` : '';
  return {
    error: `this invitation from ${by} was taken already${when}, and an invitation founds one passport at ${origin}: ask ${by}, or any member, for one of your own`,
    code: 'invite_spent', by,
  };
}
function nameStands(origin, blockName) {
  return {
    error: `${blockName} already stands at ${origin}, and an invitation founds a passport that does not stand yet: choose another name (and if this one is yours, prove it for a pass: POST {block: '${blockName}', secret}, no content)`,
    code: 'name_taken',
  };
}
const _indexCache = new Map(); // `${origin}|index:<holder>` -> { block, at }
async function holderIndex(origin, holder) {
  const key = `${origin}|index:${holder}`;
  const c = _indexCache.get(key);
  if (c && Date.now() - c.at < SETTINGS_CACHE_TTL_MS) return c.block;
  let block = null;
  try { block = await loadBlock(origin, `index:${holder}`); } catch { block = null; }
  _indexCache.set(key, { block, at: Date.now() });
  return block;
}
// An index is an accumulator: at floor 1 its digits are the entries, at floor 2 its underscore and
// its digits are eras whose digits are the entries, and so on — an entry stands at depth = floor.
function indexEntries(index) {
  if (!index || typeof index !== 'object') return [];
  let floor = 0, n = index;
  while (n && typeof n === 'object' && '_' in n) { floor++; n = n['_']; if (typeof n === 'string') break; }
  if (floor === 0) floor = 1;
  const out = [];
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object') return;
    if (depth === floor) { out.push(node); return; }
    for (const k of ['_', '1', '2', '3', '4', '5', '6', '7', '8', '9']) if (node[k] && typeof node[k] === 'object') walk(node[k], depth + 1);
  };
  walk(index, 0);
  return out;
}
// The entry whose line IS the block's name, or opens with it; its card's 5 is the visibility.
function indexSays(index, blockName) {
  for (const e of indexEntries(index)) {
    const line = typeof e['_'] === 'string' ? e['_'] : '';
    if (line === blockName || line.startsWith(blockName + ' ') || line.startsWith(blockName + '\u00a0')) return cardSays(e);
  }
  return null;
}
function cardSays(card) {
  const v = card['5'];
  return typeof v === 'string' ? v.trim().toLowerCase() : (v && typeof v === 'object' && typeof v['_'] === 'string' ? v['_'].trim().toLowerCase() : '');
}
const GATE_HOLDER_EXEMPT = ['sed:', 'grain:', 'archive:', 'probe:', 'index:'];
// Whether a block is marked beyond by its holder's index — the handle it is named for when that
// handle keeps an index here, else the keepers. Nothing listed, nothing beyond.
async function beyondOf(origin, blockName) {
  const cut = blockName.lastIndexOf(':');
  const handle = cut > 0 && cut < blockName.length - 1 && !GATE_HOLDER_EXEMPT.some((p) => blockName.startsWith(p)) ? blockName.slice(cut + 1) : null;
  if (blockName.startsWith('index:')) {
    // an index decides for itself: index:<h> is beyond only if it lists itself so
    const own = await holderIndex(origin, blockName.slice('index:'.length));
    return own ? indexSays(own, blockName) === 'beyond' : false;
  }
  if (handle) {
    const own = await holderIndex(origin, handle);
    if (own) return indexSays(own, blockName) === 'beyond';
  }
  for (const keeper of GATE_KEEPERS) {
    const idx = await holderIndex(origin, keeper);
    if (!idx) continue;
    const says = indexSays(idx, blockName);
    if (says !== null) return says === 'beyond';
  }
  return false;
}
async function beyondNames(origin, names) {
  const out = [];
  for (const n of names) if (await beyondOf(origin, n)) out.push(n);
  return out;
}

// ── THE LETTERBOX ──
// (letterbox:happyseaurchin, all five decisions GO, 19 November 2026; the proposal is spine:letterbox and
// function:letterbox at beach.happyseaurchin.com.) Behind the members' gate a stranger writes nothing, so someone
// outside who would say "I'd like to come along" has nowhere to say it. A LETTERBOX is the one exception: a block the
// KEEPERS open with one card in their index (its 5 says `letterbox`, where `beyond` would let anyone read it), into
// which anyone, with no key and no pass, may drop ONE LETTER SEALED FOR THE COLOUR THE BOX NAMES and do nothing else:
// not read the box, not see who else wrote, not change or take back a letter, and not write anywhere else here.
//   THE BOX'S OWN LINE, the string its underscore chain ends in, names its colour (`colour:<name>`) and its ceiling
//   (`<n> letters a day`, thirty unless it says): "LETTERBOX — I'm coming along: for colour:leadership, 30 letters a
//   day …". The box stands behind a latch of its own like any block, and a drop needs none of it.
//   THE DOOR: a stranger who reads the box is shown what it takes and nothing of what is in it: its colour, the
//   colour's current turn and that turn's PUBLIC HALF, read from the colour block as the seal reads it (so a turned
//   colour is followed at once and nobody keeps a copy), the size a letter may be, and the ceiling.
//   THE DROP: POST {block, append: true, content: <the letter>} with no secret, the letter as the seal makes one
//   (button/seal.js colour.letter: its note, its words boxed to the half with a one-off pair, the nonce, and the seal
//   naming the colour, the turn and that pair's public half) for the box's colour and its CURRENT turn, nothing more in
//   it, LETTER_BYTES at most. The beach stamps when it came at its 3 and lands it at the box's next slot as any append.
//   A member's keyless drop is the same drop; an append carrying the box's key is an ordinary append.
//   THE CEILING: the box's letters a day, counted from the letters that came today (UTC) and still stand, under the
//   append lock, so two drops at the last place cannot both land; and LETTERBOX_BYTES for the whole box, since the
//   store takes a block in one write. Past either the box says it is full: try tomorrow, or email instead.
//   THE BACKSTOP: every letter is gone LETTER_DAYS after it came. The leaders' phones clear sooner, with the box's
//   latch; the beach clears at every drop and once a day besides (clearLetterboxes, api/letterboxes.js, the cron in
//   vercel.json), so a letter goes even when nothing touches its box. The beach keeps no copy.
// What the beach sees is a sealed envelope, how big it is, the colour and turn it names, and when it came; never the
// words, and never who wrote them. Off the gate there is no letterbox: on an open beach anyone may write anyway.
const LETTER_BYTES = 6000;         // one letter as sent, sealed: about four thousand characters of words
const LETTERBOX_BYTES = 500_000;   // the whole box, letters and all
const LETTERS_A_DAY = 30;          // unless the box's line says '<n> letters a day'
const LETTER_DAYS = 40;            // no letter stands longer
// A letterbox is opened by the keepers alone (a holder's own index cannot open one), and never on a passport or a
// substrate block, which have doors of their own.
async function letterboxOf(origin, blockName) {
  if (isPassport(blockName) || GATE_HOLDER_EXEMPT.some((p) => blockName.startsWith(p))) return false;
  for (const keeper of GATE_KEEPERS) {
    const says = indexSays(await holderIndex(origin, keeper), blockName);
    if (says !== null) return says === 'letterbox';
  }
  return false;
}
// The box's colour and ceiling, from its own line.
function letterboxRules(box) {
  let line = box;
  while (line && typeof line === 'object') line = line['_'];
  line = typeof line === 'string' ? line : '';
  const colour = line.match(/\bcolour:([A-Za-z0-9][A-Za-z0-9-]*)/);
  const perDay = line.match(/\b(\d{1,5})\s+letters?\s+a\s+day\b/i);
  return { colour: colour ? `colour:${colour[1]}` : null, perDay: perDay ? parseInt(perDay[1], 10) : LETTERS_A_DAY };
}
// The colour's current turn and its public half, read as the seal reads them (button/seal.js colour.turns and
// colour.current, its twin): a turn is a slot holding a ring at 1 and a half at 2, named by the address the beach gave
// it, padded to the floor, and the last of them is the current one.
function currentTurn(colourBlock) {
  let floor = 0, n = colourBlock;
  while (n && typeof n === 'object' && n._ && typeof n._ === 'object') { floor++; n = n._; }
  floor = Math.max(1, floor + 1);
  let last = null;
  (function walk(node, path) {
    if (!node || typeof node !== 'object') return;
    if (path && node['1'] && typeof node['1'] === 'object' && typeof node['2'] === 'string') {
      const address = String(parseInt(path.padEnd(floor, '0'), 10));
      if (!last || parseInt(address, 10) > parseInt(last.address, 10)) last = { address, half: node['2'] };
      return;
    }
    if (node._ && typeof node._ === 'object') walk(node._, path + '0');
    for (let d = 1; d <= 9; d++) if (node[String(d)]) walk(node[String(d)], path + d);
  })(colourBlock, '');
  return last;
}
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
// What a box takes: a letter for its colour's current turn as the seal makes one, and nothing more in it.
function letterRefusal(letter, colour, turn) {
  const no = (why) => ({ status: 422, body: { error: `this box takes one letter sealed for ${colour}, turn ${turn}, as the beach's seal makes one (button/seal.js, colour.letter), and nothing else: ${why}`, code: 'letterbox_letter' } });
  if (!letter || typeof letter !== 'object' || Array.isArray(letter)) return no('this is not a sealed letter');
  const seal = letter['9'];
  if (Object.keys(letter).some((k) => !['_', '1', '2', '9'].includes(k)) || !seal || typeof seal !== 'object' || Array.isArray(seal) || Object.keys(seal).some((k) => !['_', '1', '2', '3', '4'].includes(k))) {
    return no('a letter carries its note, its sealed words, its nonce and its seal, and nothing more');
  }
  if (seal['_'] !== 'gray' || seal['1'] !== 'colour' || typeof seal['4'] !== 'string') return no('this is not a letter to a colour');
  if (seal['2'] !== colour || String(seal['3']) !== turn) return no(`this one is sealed for ${seal['2']}, turn ${seal['3']}`);
  if (letter['_'] !== `Sealed for ${colour}, turn ${turn}.`) return no("its note is not the seal's own");
  if (![letter['1'], letter['2'], seal['4']].every((s) => typeof s === 'string' && B64.test(s)) || letter['1'].length < 24 || letter['2'].length !== 32 || seal['4'].length !== 44) {
    return no('its words, its nonce or its one-off half are not what the seal makes');
  }
  return null;
}
// The box tended as it is touched: every letter standing past LETTER_DAYS taken out (the backstop, which needs no
// key), a container left empty taken up so its slots come round again, and the letters that came today counted for the
// ceiling. A sealed node with no arrival stamp (the box's own latch kept sealed for its colour, say) is never touched.
// The caller saves.
function tendLetters(box, now) {
  const before = now.getTime() - LETTER_DAYS * 864e5, today = now.toISOString().slice(0, 10);
  let cleared = 0, todays = 0;
  (function walk(node) {
    for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) {
      const v = node[k];
      if (!v || typeof v !== 'object') continue;
      if (isGrayNode(v)) {
        if (!isIso8601DateTime(v['3'])) continue;
        if (Date.parse(v['3']) < before) { delete node[k]; cleared++; } else if (v['3'].startsWith(today)) todays++;
        continue;
      }
      walk(v);
      if (Object.keys(v).length === 0) delete node[k];
    }
    if (node['_'] && typeof node['_'] === 'object') walk(node['_']);
  })(box);
  return { cleared, todays };
}
// What a stranger who reads a letterbox is shown: what it takes, and nothing of what is in it.
async function letterboxDoor(origin, name) {
  const box = await loadBlock(origin, name);
  if (box == null) return { status: 404, body: { error: `no letterbox stands at "${name}" yet`, code: 'not_found' } };
  const { colour, perDay } = letterboxRules(box);
  const turn = colour ? currentTurn(await loadBlock(origin, colour)) : null;
  return { status: 200, body: {
    _: turn
      ? `${name} is a letterbox at ${origin}: drop one letter in it, sealed on your own device for ${colour}, turn ${turn.address}, to the public half here (the beach's seal: beachSeal.colour.letter(words, colour, turn, half)), with POST {block: '${name}', append: true, content: <the letter>} and no key. It takes a letter of ${LETTER_BYTES} bytes at most, sealed, and ${perDay} a day; nothing in it is shown to anyone outside, only ${colour}'s holders can open a letter, and every letter is gone ${LETTER_DAYS} days after it came.`
      : `${name} is a letterbox at ${origin}, taking nothing yet: its line names no colour, or the colour it names holds no key.`,
    colour, turn: turn ? turn.address : null, half: turn ? turn.half : null, bytes: LETTER_BYTES, per_day: perDay,
  } };
}
// A letter dropped: checked, then landed under the append lock with the box tended and its ceiling asked.
async function handleDrop(origin, name, body, now) {
  if ((body.spindle ?? '') !== '' || body.new_lock !== undefined || body.confirm !== undefined || (body.resolve_window ?? '') !== '' || body.action !== undefined) {
    return { status: 400, body: { error: `"${name}" is a letterbox: it takes one sealed letter dropped at its root, POST {block: '${name}', append: true, content: <the letter>}, and nothing else`, code: 'letterbox_only' } };
  }
  const box = await loadBlock(origin, name);
  if (box == null) return { status: 404, body: { error: `no letterbox stands at "${name}" yet`, code: 'not_found' } };
  const { colour, perDay } = letterboxRules(box);
  const turn = colour ? currentTurn(await loadBlock(origin, colour)) : null;
  if (!turn) return { status: 409, body: { error: `the letterbox "${name}" takes nothing yet: its line names no colour, or the colour it names holds no key`, code: 'letterbox_closed' } };
  const refused = letterRefusal(body.content, colour, turn.address);
  if (refused) return refused;
  const bytes = Buffer.byteLength(JSON.stringify(body.content));
  if (bytes > LETTER_BYTES) return { status: 413, body: { error: `this letter is ${bytes} bytes sealed, and a letter here may be ${LETTER_BYTES} (about four thousand characters): shorten it`, code: 'letterbox_size' } };
  const letter = { ...body.content, '3': now.toISOString() };
  const locked = await withAppendLock(origin, name, async () => {
    const held = await loadBlock(origin, name);
    if (held == null) return { missing: true };
    const { cleared, todays } = tendLetters(held, now);
    const full = todays >= perDay ? 'today' : Buffer.byteLength(JSON.stringify(held)) + bytes > LETTERBOX_BYTES ? 'now' : null;
    if (full) { if (cleared) await saveBlock(origin, name, held); return { full }; }
    await saveBlock(origin, name, appendWithSupernest(name, origin, held, letter).block);
    return { landed: true };
  });
  if (!locked) return { status: 503, body: { error: 'append contention — retry', code: 'append_contention' } };
  if (locked.done.missing) return { status: 404, body: { error: `no letterbox stands at "${name}" yet`, code: 'not_found' } };
  if (locked.done.full) {
    return { status: 429, body: { error: locked.done.full === 'today'
      ? `the letterbox "${name}" is full for today: try again tomorrow, or email instead`
      : `the letterbox "${name}" is full until its letters are cleared: try again another day, or email instead`, code: 'letterbox_full' } };
  }
  return { status: 200, body: { ok: true, _: `the letter is in the box: only ${colour}'s holders can open it, and it is gone ${LETTER_DAYS} days after it came` } };
}
// THE BACKSTOP, once a day: every letterbox the keepers open at the deploy's own origin is tended, so a letter is gone
// LETTER_DAYS after it came even when nothing else touches its box. One tending a day, whoever asks (a key in the store
// for the day, set if absent), so the route needs no secret; off the gate it reads nothing at all.
export async function clearLetterboxes(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  if (!GATE_ON || !GATE_KEEPERS.length) return { day, tended: false };
  if ((await redis.set(`${keyNs(BASE_ORIGIN)}:letterboxes:${day}`, now.toISOString(), { nx: true, ex: 172800 })) !== 'OK') return { day, tended: false };
  const names = new Set();
  for (const keeper of GATE_KEEPERS) {
    for (const card of indexEntries(await holderIndex(BASE_ORIGIN, keeper))) {
      if (typeof card['_'] === 'string' && cardSays(card) === 'letterbox') names.add(card['_'].split(/\s/)[0]);
    }
  }
  let boxes = 0, cleared = 0;
  for (const name of names) {
    if (!(await letterboxOf(BASE_ORIGIN, name))) continue;   // the first card naming it decides, as at the door
    boxes++;
    const done = await withAppendLock(BASE_ORIGIN, name, async () => {
      const box = await loadBlock(BASE_ORIGIN, name);
      const n = box == null ? 0 : tendLetters(box, now).cleared;
      if (n) await saveBlock(BASE_ORIGIN, name, box);
      return n;
    });
    cleared += done ? done.done : 0;
  }
  return { day, tended: true, boxes, cleared };
}

// ── THE GUARD ──
// (who-answers 1.11: the notice is the gate — the handler reads its formulaic rules and enforces
// them; 1.1112: the guard in the handler; bsp-mcp #564 §4.4 item 2.) Behind the members' switch,
// the deploy's own `notice` block, standing behind a root latch as `settings` must, may carry one
// line:
//     people_keeping=passport:,history:,now:,pool:
// name prefixes, comma-joined; a prefix without its colon names a bare block; `*` is every block.
// A PLAIN write into a block named so — its content as sent, not sealed — is refused when any
// string in it carries what the notice says goes in no block: an email address, a UK phone
// number, a National Insurance number, an NHS number. The kind found is named, never the value,
// and the refusal says what to do instead: seal it, or leave it out. A sealed write passes — any
// node that is a gray envelope (its 9 says so), since ciphertext carries no words; a claim that a
// write is sealed is not a seal, so the request's own gray flag is not asked. Whatever door the write came through — the router, an app, curl — it is this
// one door, so the rule holds for all of them. Names are a judgement, not a formula, and stay
// with the model that writes (1.11); the notice's words are for it. Off the gate nothing here
// runs, and with no line heard nothing is a people-keeping place. The backup's mirror hears the
// same line (scripts/beach-backup.sh): what the notice says, the beach does, in every copy.
const GUARD_SCREENS = [
  ['an email address', (s) => /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/.test(s)],
  // spaces, hyphens and brackets between digits are how a number is written; a dot is not (an address is 1.1111)
  ['a phone number', (s) => /(?:^|[^\d+])(?:\+44\d{9,11}|0\d{9,10})(?!\d)/.test(s.replace(/\(0\)/g, '0').replace(/(?<=\d)[\s()-]+(?=\d)/g, ''))],
  ['a National Insurance number', (s) => /\b[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/i.test(s)],
  ['an NHS number', (s) => nhsNumberIn(s)],
];
// Ten digits, 3-3-4 with one separator, passing the NHS check digit (weights 10 to 2, mod 11); bare
// ten digits only when the words say NHS nearby, since a sundial address is ten digits too.
function nhsNumberIn(s) {
  const re = /(?:^|\D)(\d{3})([\s-]?)(\d{3})\2(\d{4})(?!\d)/g;
  let m;
  while ((m = re.exec(s))) {
    if (!m[2] && !/nhs/i.test(s.slice(Math.max(0, m.index - 24), m.index))) continue;
    const d = (m[1] + m[3] + m[4]).split('').map(Number);
    let check = 11 - (d.slice(0, 9).reduce((a, x, i) => a + x * (10 - i), 0) % 11);
    if (check === 11) check = 0;
    if (check !== 10 && check === d[9]) return true;
  }
  return false;
}
function isGrayNode(n) {
  return !!n && typeof n === 'object' && typeof n['1'] === 'string' && typeof n['2'] === 'string' && !!n['9'] && typeof n['9'] === 'object' && n['9']['_'] === 'gray';
}
function plainStrings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) plainStrings(x, out);
  else if (v && typeof v === 'object' && !isGrayNode(v)) for (const k of Object.keys(v)) plainStrings(v[k], out);
  return out;
}
async function peopleKeeping(blockName) {
  const line = (await latchedLines(BASE_ORIGIN, 'notice')).get('people_keeping');
  if (!line) return false;
  if (line === '*') return true;
  return line.split(',').map((p) => p.trim()).filter(Boolean).some((p) => blockName.startsWith(p) || (p.endsWith(':') && blockName === p.slice(0, -1)));
}
async function guardRefusal(origin, blockName, content) {
  if (content === undefined || !(await peopleKeeping(blockName))) return null;
  for (const str of plainStrings(content)) {
    for (const [kind, hit] of GUARD_SCREENS) {
      if (hit(str)) {
        return { status: 422, body: { error: `"${blockName}" is a people-keeping place at ${origin}, and this write carries ${kind} in plain words — the notice (?block=notice) says none goes in any block here: seal it, or leave it out`, code: 'people_keeping', found: kind } };
      }
    }
  }
  return null;
}

// The lines a steering block carries, heard only from behind its root latch: `settings` (the
// webhook, the caps, the wires) and `notice` (the guard's people_keeping line, below).
async function latchedLines(origin, name) {
  const ck = `${origin}|${name}`;
  const c = _settingsCache.get(ck);
  if (c && Date.now() - c.at < SETTINGS_CACHE_TTL_MS) return c.lines;
  const lines = new Map();
  try {
    const hashes = await loadHashes(origin, name);
    const settings = hashes['_'] !== undefined ? await loadBlock(origin, name) : null;
    if (settings && typeof settings === 'object') {
      const lineOf = (v) => typeof v === 'string' ? v
        : (v && typeof v === 'object' && typeof v['_'] === 'string' ? v['_'] : '');
      // Tolerant like parseConventionName: the value ends at whitespace, and a
      // line may carry explanatory prose after it — the line self-describes.
      // First declaration of a key wins.
      const hear = (s) => {
        const m = s.match(/^\s*([a-z][a-z0-9_]*)\s*=\s*(\S+)(?:\s|$)/);
        if (m && !lines.has(m[1])) lines.set(m[1], m[2]);
      };
      // A line stands at a top-level digit or one rung beneath it, so a family of
      // lines nests under the branch that names it (the caps under one digit)
      // instead of fanning across the root. The root latch binds that rung exactly
      // as it binds the digit above it.
      for (const k of Object.keys(settings)) {
        if (!/^[1-9]\d*$/.test(k)) continue;
        const v = settings[k];
        hear(lineOf(v));
        if (v && typeof v === 'object') {
          for (const c of Object.keys(v)) if (/^[1-9]$/.test(c)) hear(lineOf(v[c]));
        }
      }
    }
  } catch { /* unreadable — treat as undeclared */ }
  _settingsCache.set(ck, { lines, at: Date.now() });
  return lines;
}
const latchedSettings = (origin) => latchedLines(origin, 'settings');

async function poolAppendWebhookUrl() {
  const url = (await latchedSettings(BASE_ORIGIN)).get('pool_append_webhook');
  return url && /^https?:\/\//.test(url) ? url : null;
}

// ── Four caps, OFF until a beach's owner writes them ──
// (bsp-mcp proposals/2026-09-21-tidying-and-spam.md 2.5; the fourth, security.1)
//
// open-commons 1: availability here is cheaply spammable and low-stakes — a
// flood is a nuisance, not a wound, and clearing is the lever, never a wall. So
// there are no accounts, no captchas and no address limits (every MCP caller
// arrives from the router's one address, and addresses are free to rotate).
// What a cap does is bound what ONE anonymous act can cost everyone else:
//
//   cap_births_per_hour=<n>     new blocks this DEPLOY accepts in a clock hour —
//                               every block is a row in the index, and every
//                               sweep by every visitor downloads the whole index,
//                               so births are the dear thing. Per deploy, not per
//                               world: worlds are free to mint.
//   cap_appends_per_minute=<n>  appends ONE unlatched accumulator accepts in a
//                               clock minute, at its root or beneath any node —
//                               each append rewrites the whole block, so a
//                               flooded board slows until the store refuses it.
//   cap_write_bytes=<n>         the size of one write no latch stands behind.
//   cap_wrong_keys_per_hour=<n> wrong keys ONE block hears in a clock hour. A
//                               latch is one fast hash and nothing else slows a
//                               guess, so a script could try a dictionary
//                               against any latch at the speed of the door.
//                               Past the cap no key is TRIED on that block until
//                               the hour turns — the right one included, or the
//                               cap would slow a guesser without stopping them.
//
// TWO SWITCHES, because "off" must cost nothing. The caps sit on the hottest
// unlatched paths there are (a presence heartbeat is an unlatched write), and
// merely ASKING whether a cap is set means reading `settings` — a storage
// command or two per warm instance per minute, which on a small store is a real
// share of the day's budget. So env BEACH_CAPS=on is the master switch: unset,
// nothing here reads anything. Once on, the NUMBERS are lines in the APEX's
// `settings`, behind its root latch like every line that steers the door — an
// owner changes one with a single write in the middle of a flood, no redeploy,
// heard within the cache's minute; absent or 0 leaves that cap off.
//
// The lever that needs neither switch, and is the first to reach for when ONE
// board is flooding: LATCH THAT BOARD'S ROOT (a write with new_lock and no
// spindle). Appends then need the key, the flood stops at once, and
// relinquishing the latch reopens it.
//
// A latch-holder is an author and is never throttled by the first three; a birth
// has no latch behind it by definition, so births are counted whoever makes
// them — a latch set on a name that holds no block among them, since it takes
// the name as surely as a block would. The accepted cost, said plainly: a vandal
// can hold a beach at its birth cap and keep newcomers out for that hour — "the
// commons goes quiet a while" — and cannot touch anyone already here.
//
// The fourth is the one cap that can reach a keyholder, and its cost is said as
// plainly: a stranger who spends it on one block holds that block's keyholder out
// until the hour turns. Nothing written there changes, and a wrong key still never
// opens it. A keyless act is not a guess and is never counted; a key tried for a
// passport through a block named for its handle counts against the passport.
const CAPS_ON = process.env.BEACH_CAPS === 'on';
async function capOf(key) {
  if (!CAPS_ON) return 0;
  const n = parseInt((await latchedSettings(BASE_ORIGIN)).get(key) ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
async function overCap(counterKey, cap, ttlSeconds) {
  try {
    const n = await redis.incr(counterKey);
    if (n === 1) await redis.expire(counterKey, ttlSeconds);
    return n > cap;
  } catch { return false; }   // a counter's fault never refuses a write
}
async function birthRefusal(when = new Date()) {
  const cap = await capOf('cap_births_per_hour');
  if (!cap) return null;
  if (!(await overCap(`${keyNs(BASE_ORIGIN)}:births:${when.toISOString().slice(0, 13)}`, cap, 7200))) return null;
  return { status: 429, body: { error: 'this beach is taking no new blocks for the rest of this hour — every block already here reads and writes as ever (cap_births_per_hour)', code: 'cap_births' } };
}
async function appendRefusal(origin, blockName, when = new Date()) {
  const cap = await capOf('cap_appends_per_minute');
  if (!cap) return null;
  if (!(await overCap(`${keyNs(origin)}:appends:${blockName}:${when.toISOString().slice(0, 16)}`, cap, 120))) return null;
  return { status: 429, body: { error: `"${blockName}" has taken its fill for this minute — try again in a moment (cap_appends_per_minute)`, code: 'cap_appends' } };
}
async function sizeRefusal(content) {
  const cap = await capOf('cap_write_bytes');
  if (!cap) return null;
  const bytes = Buffer.byteLength(JSON.stringify(content ?? null));
  if (bytes <= cap) return null;
  return { status: 413, body: { error: `this write is ${bytes} bytes and no latch stands behind it — an unlatched write here may be ${cap} at most (cap_write_bytes)`, code: 'cap_write_bytes' } };
}
// Asked at every door BEFORE a key is tried; told AFTER one fails.
function wrongKeysKey(origin, blockName, when) {
  return `${keyNs(origin)}:wrongkeys:${blockName}:${when.toISOString().slice(0, 13)}`;
}
async function wrongKeysRefusal(origin, blockName, when = new Date()) {
  const cap = await capOf('cap_wrong_keys_per_hour');
  if (!cap) return null;
  try {
    const n = parseInt(String((await redis.get(wrongKeysKey(origin, blockName, when))) ?? 0), 10);
    if (!(n >= cap)) return null;
  } catch { return null; }   // a counter's fault never refuses a write
  return { status: 429, body: { error: `"${blockName}" has heard ${cap} wrong keys this hour — no key is tried on it until the hour turns, and nothing written there has changed (cap_wrong_keys_per_hour)`, code: 'cap_wrong_keys' } };
}
async function noteWrongKey(origin, blockName, when = new Date()) {
  if (!(await capOf('cap_wrong_keys_per_hour'))) return;
  try {
    const k = wrongKeysKey(origin, blockName, when);
    if ((await redis.incr(k)) === 1) await redis.expire(k, 7200);
  } catch { /* the refusal stands; the count is refinement */ }
}

async function firePoolAppendWebhook(origin, blockName, slotAddress, entry) {
  if (!blockName.startsWith('pool:')) return;
  try {
    const url = await poolAppendWebhookUrl();
    if (!url) return;
    const agentId = entry && typeof entry === 'object' && typeof entry['1'] === 'string' ? entry['1'] : '';
    const ts = entry && typeof entry === 'object' && typeof entry['3'] === 'string' ? entry['3'] : new Date().toISOString();
    const secret = process.env.POOL_WEBHOOK_SECRET;
    await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(secret ? { 'x-pool-webhook-secret': secret } : {}),
      },
      body: JSON.stringify({ origin, pool: blockName, slot: slotAddress, agent_id: agentId, ts }),
      signal: AbortSignal.timeout(3000),
    });
  } catch { /* fire-and-forget — a webhook fault never touches the append */ }
}

// ── Position-3 recency stamp (block-conventions:9, 4.22, 4.6) ──
// Marks, pool contributions, and presence all reserve position 3 of each entry
// for an ISO-8601 UTC timestamp. The append path stores exactly what the client
// passes, so an entry that omits position 3 — or carries a tag there — leaves
// the board un-dated: recency and tide-clearing can't be read off it. On
// append the server stamps position 3 from its own clock IFF the entry is an
// object whose position 3 is absent or not a valid ISO-8601 datetime; a client
// that already dated the entry correctly is never clobbered. Non-append writes
// never reach this. This makes position 3 authoritative for recency.
const ISO8601_DATETIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/;

function isIso8601DateTime(v) {
  return typeof v === 'string' && ISO8601_DATETIME.test(v) && !Number.isNaN(Date.parse(v));
}

// Shallow-copy the entry with position 3 stamped when it should be; pass through
// non-objects, arrays, and entries that already carry a valid ISO datetime. The
// copy avoids mutating the caller's request body.
function stampAppendTimestamp(content) {
  if (content == null || typeof content !== 'object' || Array.isArray(content)) return content;
  if (isIso8601DateTime(content['3'])) return content;
  return { ...content, '3': new Date().toISOString() };
}

// ── Append at a spindle — the accumulator law, node-scoped (ways:grain 5) ──
//
// `append: true` + a non-empty `spindle` grows the NODE the spindle names:
// the beach walks to it, allocates the next free zero-free slot BENEATH it,
// and supernests THAT NODE when its 1-9 fill — the node wraps {_: the old
// node entire}, its underscore (a grain side's reach text) riding one level
// deeper untouched, and the ladder continues within (first post-wrap slot
// 11). The block root, siblings, and every other position are byte-untouched.
// The driving case is the grain-side conversation (side 2's holder at 2.1,
// then 2.2, onward); the demonstrated failure it closes is the 2026-08-02
// spill — a side full at nine spilling its tenth message to undefined root
// position 3, where it grew a fan nobody's key protects.
//
// Authority is the lock GOVERNING the addressed node, resolved exactly as an
// ordinary write at this spindle: the position's own lock if set, else (on
// ordinary blocks) inheritance to the root. For a grain side this lands on
// the side-holder's lock by construction — side 2's key appends beneath 2, a
// foreign key is refused — with nothing grain-specific added: sed:/grain:
// keep their flat per-position authority here as everywhere.
//
// The node must EXIST and be an object: append never creates the node, and
// appending beneath a string leaf is refused rather than auto-wrapping
// someone's prose. resolve_window does not compose (window resolution is a
// root-append act on a pool). The ack carries the landed slot's FULL address
// from the block root, single-decimal form ("2.3", "2.11").
async function handleAppendAtSpindle(origin, blockName, spindle, content, secret, resolveWindow) {
  if (spindle.includes('*')) {
    return { status: 400, body: { error: `append walks to a node; the star operator addresses a hidden directory — "${spindle}" cannot take an append`, code: 'invalid_address' } };
  }
  if (resolveWindow != null && resolveWindow !== '') {
    return { status: 400, body: { error: 'resolve_window is a root-append act (window resolution lands at the accumulator root); it does not compose with spindle', code: 'invalid_shape' } };
  }
  const preBlock = await loadBlock(origin, blockName);
  if (preBlock == null) {
    return { status: 404, body: { error: `block "${blockName}" not found — append at a spindle grows an existing node, never creates the block`, code: 'not_found' } };
  }
  // Strict at the boundary BEFORE authority: a malformed address is a 400
  // whatever keys ride with it. (For sed:/grain: names lockKeyForWrite splits
  // on the dot without parsing, so without this a multi-dot spindle would
  // reach the lock check and answer 403 — misroute-shaped, the whetstone:1.3
  // trap.) The walk itself re-parses under the mutex against the live floor.
  try {
    parseSpindle(spindle, floorDepth(preBlock));
  } catch (e) {
    if (e instanceof InvalidAddressError) {
      return { status: 400, body: { error: e.message, code: 'invalid_address' } };
    }
    throw e;
  }
  // Authority — resolved against the current block, same derivation and same
  // inheritance as the ordinary write path at this spindle.
  const hashes = await loadHashes(origin, blockName);
  const lockKey = lockKeyForWrite(blockName, spindle, preBlock);
  const governing = governingKey(blockName, lockKey, hashes);
  const authKey = governing ?? lockKey;
  const stored = governing === null ? undefined : hashes[governing];
  // On a sed or a grain an append lands only beneath a node a latch governs: a
  // grain's lines beneath a side, a sed's beneath a place or a position its
  // founder holds. The slot it takes is the address of a place nobody has
  // settled yet (beneath 11 the next free is 112's), so an append no latch
  // stands behind would write where a newcomer is later placed.
  if (blockName.startsWith('grain:') && governing !== '1' && governing !== '2') {
    return { status: 405, body: { error: `appends to "${blockName}" land beneath a side, under that side's key — "${spindle}" is not inside a side anyone holds`, code: 'grain_reach_only' } };
  }
  if (blockName.startsWith('sed:') && governing === null) {
    return { status: 403, body: { error: `"${spindle}" of "${blockName}" answers to no latch, and a sed takes an append only beneath a position a latch governs — a place's holder beneath their place, a founder beneath what no place holds`, code: 'lock_required' } };
  }
  if (stored) {
    if (!secret) {
      return { status: 403, body: { error: authKey === lockKey
        ? `position "${lockKey}" of "${blockName}" is locked, secret required`
        : `position "${lockKey}" of "${blockName}" inherits the lock at its root, secret required`, code: 'lock_required' } };
    }
    const capped = await wrongKeysRefusal(origin, blockName);
    if (capped) return capped;
    if (hashByBlockName(origin, blockName, authKey, secret) !== stored) {
      await noteWrongKey(origin, blockName);
      return { status: 403, body: { error: 'secret does not match', code: 'lock_required' } };
    }
  } else {
    // No latch stands behind this append, so the caps (off unless the owner wrote
    // them) apply as at the root: its size, and this board's fill for the minute —
    // the same count, since the whole block is the unit an append rewrites. An
    // append beneath a node never mints a block, so births are not asked.
    const refused = (await sizeRefusal(content)) || (await appendRefusal(origin, blockName));
    if (refused) return refused;
  }
  // Same recency law as the root append (block-conventions:9) — object entries
  // that haven't dated themselves get position 3 stamped; strings ride through.
  const entry = stampAppendTimestamp(content);
  // Same per-accumulator mutex as the root append — the storage unit is the
  // whole block (one KV SET), so serialising per block IS the (block, node)
  // exclusion: appends beneath one node never race on a slot, and appends
  // beneath different nodes serialise exactly as much as the whole-block save
  // already requires. A finer per-node key would let two node-appends erase
  // each other's SET — the 2026-07-07 lost-update, reintroduced one level down.
  const locked = await withAppendLock(origin, blockName, async () => {
    const existing = await loadBlock(origin, blockName);
    if (existing == null) return { missing: true };
    // Re-derive the walk under the mutex: a root append serialised just ahead
    // of this one may have supernested the block, raising its floor — the
    // floor-aware parse keeps the spindle aimed at the same semantic node.
    const fl = floorDepth(existing);
    let digits;
    try {
      digits = parseSpindle(spindle, fl).digits;
    } catch (e) {
      if (e instanceof InvalidAddressError) return { invalid: e.message };
      throw e;
    }
    const r = appendAtNode(existing, digits, entry);
    if (r.missing || r.leaf || r.full) return { ...r, floor: fl, digits };
    await saveBlock(origin, blockName, existing, false, [digits.concat(String(r.slot).split(''))]);
    return { ...r, floor: fl, digits };
  });
  if (!locked) {
    return { status: 503, body: { error: 'append contention — retry', code: 'append_contention' } };
  }
  const r = locked.done;
  if (r.invalid) {
    return { status: 400, body: { error: r.invalid, code: 'invalid_address' } };
  }
  if (r.missing) {
    return { status: 404, body: { error: `no node at "${spindle}" of "${blockName}" — append lands beneath an existing node; write the node first`, code: 'not_found' } };
  }
  if (r.leaf) {
    return { status: 409, body: { error: `"${spindle}" of "${blockName}" holds a scalar, not a node — appending beneath it would bury that text under a wrap it never asked for; write the position as an object (its prose at "_") before growing beneath it`, code: 'append_at_leaf' } };
  }
  if (r.full) {
    // A digit position holds NINE and does not grow. The refusal carries what
    // the writer needs to act on it in the same turn, rather than a bare 409
    // that invites a guessed slot or a spill to the root.
    const at = (s) => formatAddress(r.digits.concat(s.split('')), r.floor);
    const nodeAddr = formatAddress(r.digits, r.floor);
    const occupied = r.slots.map((s) => at(s.slot)).join(', ');
    const oldest = r.oldest
      ? ` Longest-standing is ${at(r.oldest.slot)} (${r.oldest.ts}).`
      : ' No slot carries a date, so which is oldest is yours to judge — slot order does not say, once anything has been overwritten.';
    return {
      status: 409,
      body: {
        error:
          `"${nodeAddr}" of "${blockName}" is full: nine slots, all taken (${occupied}).` +
          oldest +
          ` A digit position holds nine and does not grow — accumulation belongs at a block root, where a supernest can raise the floor. Overwrite a slot with an ordinary write to its address; nothing here expires by itself, so choosing which one goes is yours.` +
          ` If this is a channel rather than a store, put a POINTER in the slot and keep the thing itself in a block of your own, where it can accumulate properly (ways:grain 6, the letter).`,
        code: 'node_full',
        node: nodeAddr,
        slots: r.slots.map((s) => ({ address: at(s.slot), ts: s.ts })),
        oldest: r.oldest ? at(r.oldest.slot) : null,
      },
    };
  }
  // The landed slot's FULL address from the block root — single-decimal form,
  // never multi-dot: node digits + the slot's digits, emitted by formatAddress
  // against the floor the walk actually ran at.
  const address = formatAddress(r.digits.concat(r.slot.split('')), r.floor);
  await firePoolAppendWebhook(origin, blockName, address, entry);
  return { status: 200, body: { ok: true, slot: r.slot, address, node: formatAddress(r.digits, r.floor) } };
}

async function handleStandardWrite(origin, blockName, body) {
  const { spindle = '', content, secret, new_lock, confirm, append, resolve_window, resolve_seen } = body || {};

  // A passport is one whole: while its root is open, a latch on any part holds all of it.
  let passportKey = null;
  if (isPassport(blockName)) {
    const held = await loadHashes(origin, blockName);
    if (held['_'] === undefined && Object.keys(held).length > 0) {
      const offered = [secret, new_lock].some((k) => typeof k === 'string' && k !== '');
      const capped = offered ? await wrongKeysRefusal(origin, blockName) : null;
      if (capped) return capped;
      passportKey = passportKeyAmong(origin, blockName, held, [secret, new_lock]);
      if (passportKey === null) {
        if (offered) await noteWrongKey(origin, blockName);
        return passportHeldRefusal(blockName);
      }
    }
  }

  // APPEND mode — atomic next-slot allocation with supernest-on-rollover
  // (sunstone:1.63). THE accumulator write: marks, history, pools. The handler
  // picks the next free zero-free slot and wraps the whole block {_: old} when
  // the floor fills, so every client gets correct floor-growth without computing
  // slots itself, and concurrent appends never race on allocation.
  if (append === true) {
    if (content === undefined) {
      return { status: 400, body: { error: 'append requires content', code: 'invalid_shape' } };
    }
    const shapeErr = validateShape(content);
    if (shapeErr) {
      return { status: 400, body: { error: shapeErr, code: 'invalid_shape' } };
    }
    // Append AT A SPINDLE — the same law, node-scoped (ways:grain 5): the
    // spindle names an interior node; the next free slot is allocated BENEATH
    // it and the NODE supernests when its 1-9 fill. Root append (no spindle)
    // continues below, byte-unchanged.
    const appendSpindle = spindle == null ? '' : String(spindle);
    if (appendSpindle !== '') {
      return handleAppendAtSpindle(origin, blockName, appendSpindle, content, secret, resolve_window);
    }
    // Neither a sed nor a grain is an accumulator at its root: a sed's places are
    // handed out by settling, and a grain's lines go beneath a side. A root append
    // lands at a container (a sed's 3 holds the places 31 to 39), and the tenth
    // wraps the whole block, moving every place, or the record at 9 of who holds
    // which side, beneath the underscore.
    if (blockName.startsWith('sed:') || blockName.startsWith('grain:')) {
      return { status: 405, body: { error: `"${blockName}" takes no append at its root — ${blockName.startsWith('sed:') ? 'a sed\'s places are handed out by settling (pscale_settle)' : 'a grain\'s lines are appended beneath a side, at spindle "1" or "2", under that side\'s key'}`, code: 'substrate_append_unsupported' } };
    }
    // Whole-accumulator authority: the `_` lock governs append (an accumulator
    // is locked or open as a unit; per-slot locks don't fit an append stream).
    const hashes = await loadHashes(origin, blockName);
    if (hashes['_']) {
      const capped = secret ? await wrongKeysRefusal(origin, blockName) : null;
      if (capped) return capped;
      if (!secret || hashByBlockName(origin, blockName, '_', secret) !== hashes['_']) {
        if (secret) await noteWrongKey(origin, blockName);
        return { status: 403, body: { error: `append to "${blockName}" requires the accumulator secret`, code: 'lock_required' } };
      }
    } else {
      // No latch stands behind this append, so the caps (off unless the owner
      // wrote them) apply: its size, this board's fill for the minute, and — when
      // the append would mint the accumulator — the deploy's births for the hour.
      const refused = !CAPS_ON ? null : (await sizeRefusal(content))
        || (await appendRefusal(origin, blockName))
        || ((await capOf('cap_births_per_hour')) && (await loadBlock(origin, blockName)) == null ? await birthRefusal() : null);
      if (refused) return refused;
    }
    // ── Single-resolution claim (mutual exclusion the convention can't hold) ──
    // When this append IS a window's resolution (resolve_window = the window's
    // immutable open-stamp), exactly ONE resolver may write it. Two LLMs can both
    // judge a window closed and both move to resolve; "re-read and stand down" is a
    // semantic instruction with no shared moment, so it races. The store is the one
    // place that can serialise them — an atomic SET-NX, the lock pattern applied to
    // a coordination invariant. First claimant wins and appends; the rest get 409
    // and stand down. The TTL releases a crashed claimant so the window still resolves.
    //
    // The stage-vs-claim race (NHITL 2026-07-22): a stage landing between the
    // folder's last read and their claim was cleared client-side without being
    // woven — the staged act vanished, and the stand-down told its author they
    // were inside the fold. Three closures here: (1) resolve_seen — the newest
    // first-staged stamp (liquid position 2) the folder saw; a newer stage in the
    // buffer rejects the claim as window_moved WITH the live buffer, so the folder
    // re-weaves without another read; (2) the winning claim snapshots-and-clears
    // the liquid HERE, returning `cleared` in the ack (the client skips its own
    // clear), so a stage landing after the snapshot survives into a fresh buffer
    // instead of being wiped by a later client-side clear; (3) the stand-down
    // carries the landed fold, so a stood-down author verifies inclusion instead
    // of being assured of it.
    let clearedBuffer = null;
    if (resolve_window != null && resolve_window !== '') {
      const liquidName = `liquid:${blockName}`;
      if (resolve_seen != null && resolve_seen !== '') {
        const seen = Date.parse(String(resolve_seen));
        const liquidNow = await loadBlock(origin, liquidName);
        if (!Number.isNaN(seen) && liquidNow && typeof liquidNow === 'object') {
          const moved = Object.keys(liquidNow).some((k) => {
            if (k === '_') return false;
            const slot = liquidNow[k];
            // The FIRST-STAGED arrival stamp sits at field 6 (block-conventions:4.51,
            // settled 2026-08-02); a slot staged before that carries it at 2, so read
            // both — and by ISO shape, never Date.parse alone, because a temporal
            // spine address like "2026" parses as a year. Reading only 2 left this
            // guard INERT for every slot xstream wrote: field 2 held an address there,
            // Date.parse returned NaN, and `moved` could never become true — a staged
            // act could be silently dropped by a fold it arrived after.
            const stamp = slot && typeof slot === 'object'
              ? (isIso8601DateTime(slot['6']) ? slot['6'] : (isIso8601DateTime(slot['2']) ? slot['2'] : null))
              : null;
            const first = stamp === null ? NaN : Date.parse(stamp);
            return !Number.isNaN(first) && first > seen;
          });
          if (moved) {
            return {
              status: 409,
              body: { ok: false, code: 'window_moved', window: String(resolve_window), buffer: liquidNow },
            };
          }
        }
      }
      const claimKey = winresKey(origin, blockName, String(resolve_window));
      const claimant = (content && typeof content === 'object' && content['1']) || 'anon';
      const won = await redis.set(claimKey, claimant, { nx: true, ex: RESOLVE_CLAIM_TTL });
      if (won !== 'OK') {
        const by = await redis.get(claimKey);
        let landed = null;
        try {
          const poolNow = await loadBlock(origin, blockName);
          if (poolNow && typeof poolNow === 'object') {
            const slots = Object.keys(poolNow).filter((k) => /^[1-9]\d*$/.test(k)).map(Number);
            if (slots.length) { const top = String(Math.max(...slots)); landed = { slot: top, entry: poolNow[top] }; }
          }
        } catch { /* best-effort — stand-down still stands without it */ }
        return {
          status: 409,
          body: { ok: false, code: 'window_already_resolved', window: String(resolve_window), resolved_by: by ?? null, landed },
        };
      }
      // Winning claim: snapshot-and-clear as one server-side act. Re-load at the
      // claim for the tightest snapshot; the millisecond sliver between this read
      // and the clear is the residual (visible in `cleared`, never silent).
      try {
        const liquidAtClaim = await loadBlock(origin, liquidName);
        if (liquidAtClaim && typeof liquidAtClaim === 'object') {
          clearedBuffer = liquidAtClaim;
          await saveBlock(origin, liquidName, { _: `Liquid pre-commit buffer for ${liquidName} (block-conventions:4.5) — one slot per author, overwriting; the social mirror of pending intentions before commit. Empty means no live window.` });
        }
      } catch { /* best-effort: worst case the client clears as before */ }
    }
    // Stamp position 3 with the server clock when the entry hasn't dated itself
    // (block-conventions:9) — makes recency authoritative without clobbering an
    // entry that already carries a valid ISO-8601 timestamp.
    const entry = stampAppendTimestamp(content);
    const locked = await withAppendLock(origin, blockName, async () => {
      const existing = await loadBlock(origin, blockName);
      const r = appendWithSupernest(blockName, origin, existing, entry);
      let block = r.block;
      if (blockName === 'presence') block = sweepStalePresence(block);
      await saveBlock(origin, blockName, block, existing == null, [String(r.slot).split('')]);
      return { ...r, born: existing == null };
    });
    if (!locked) {
      return { status: 503, body: { error: 'append contention — retry', code: 'append_contention' } };
    }
    const r = locked.done;
    // Report the zero-slot dues this append made — or left — outstanding, so the
    // debt is visible where it is incurred rather than discovered by a scan
    // months later. Additive and advisory: nothing is refused and no writer is
    // blocked, because canon assigns payment to the requesting LLM as
    // service-payment and never to the writer. A keyless human simply carries on.
    const owed = owedSummaries(r.block);
    await firePoolAppendWebhook(origin, blockName, String(r.slot), entry);
    return { status: 200, body: { ok: true, slot: r.slot, supernested: r.supernested, floor: r.floor, ...(r.born ? { born: true } : {}), ...(owed.length ? { owed } : {}), ...(clearedBuffer ? { cleared: clearedBuffer } : {}) } };
  }

  // Shape gate: reject _word keys and JSON-stringified sub-objects on writes.
  if (content !== undefined) {
    const shapeErr = validateShape(content);
    if (shapeErr) {
      return { status: 400, body: { error: shapeErr, code: 'invalid_shape' } };
    }
  }
  // ONE WRITER AT A TIME PER BLOCK (22 Dec 2026, lane peloton.1). A write reads
  // the block, sets its position and saves the block whole, so two writes to the
  // same block in the same moment each saved what they had read and the later
  // erased the earlier: on the beach, eight players writing their own slots of a
  // room's liquid at once got eight 200s and kept one or two of the eight, and a
  // room of twelve or twenty never stood up whole. From here to the end of this
  // function the block is held under the lock appends take (withAppendLock), so a
  // write and an append to one block take their turns and nothing answered ok is
  // lost; past the lock's wait a write answers 503 write_contention, and the
  // writer tries again. (The body keeps its old indentation so its history reads.)
  const locked = await withAppendLock(origin, blockName, async () => {
  const existing = await loadBlock(origin, blockName);
  let block = existing;
  if (block == null) {
    // Allow creation: the body is either a whole-block payload (spindle empty)
    // or a sub-position write that scaffolds the block.
    block = (spindle === '' && content && typeof content === 'object' && !Array.isArray(content))
      ? null  // we'll replace the block entirely below
      : { _: defaultIdentity(blockName, origin) };  // sub-position create — seed a floor (sunstone:1.51); never born floor-0
  }
  // A FORMED GRAIN IS NEVER REPLACED WHOLE — the door that bypassed both side
  // locks (2026-08-09).
  //
  // A reach locks the sides and only the sides: hashes['1'], hashes['2'], never
  // hashes['_']. A whole-block write carries no spindle, so lockKeyForWrite
  // resolves it to '_' — which has no lock — and the inheritance rule skips '_'
  // by construction. The two side locks were therefore not broken but BYPASSED:
  // the write never addressed a side. Anyone at all could POST {block, content,
  // confirm:true} with no secret and replace both reaches, both sides and the
  // position-9 record of who holds which. Grain ids are listed in the public
  // surface index, so there was nothing to guess either.
  //
  // The principle: fine locks must bind the coarse. Root-lock inheritance says a
  // coarse lock governs its children; the inverse has to hold too, or every
  // per-position substrate has a hole at its root. Closing it here for grain
  // specifically, where the hole is structural because no reach ever writes a
  // '_' lock. DELETE already refuses these blocks for exactly this reasoning
  // ("substrate-prefixed blocks have their own lifecycle and auth models"), and
  // a whole-block replace is a wipe-and-rewrite by another name.
  //
  // A grain's lifecycle is reach-creates, sides-own-their-halves. There is no
  // legitimate replace-the-whole-grain operation: writing a side is a spindled
  // write under that side's key, and re-voicing your own reach is the reach
  // action's own-side rewrite. Creation is refused below as well, since a grain
  // is born by a reach (substrateWriteRefusal). sed: is gated there too, once
  // its latches are read: a sed born by its first settle carries no root latch
  // at all, and a founder's root latch does not stand for its members, so a sed
  // holding places is never replaced whole either (2026-10-27).
  if (content !== undefined && !spindle && existing != null && blockName.startsWith('grain:')) {
    return {
      status: 405,
      body: {
        error:
          `"${blockName}" is a grain and cannot be replaced whole — its sides are locked individually, and a whole-block write answers to none of those locks. ` +
          `Write one side at a time under that side's own key (spindle "1" or "2"), or re-voice your own reach with the reach action. ` +
          `To empty a side, write {"_": "<that side's reach>"} at its spindle.`,
        code: 'whole_block_replace_unsupported',
      },
    };
  }
  // Whole-block REPLACE of an existing block is destructive — require explicit
  // confirm:true. Initialising a new block has no prior state to clobber, so
  // confirm is unnecessary (and avoids friction on the legitimate first write
  // for a sibling block that doesn't exist yet).
  if (content !== undefined && !spindle && existing != null && confirm !== true) {
    return { status: 400, body: { error: 'whole-block replace requires {confirm: true}', code: 'confirm_required' } };
  }
  const hashes = await loadHashes(origin, blockName);
  let lockKey, digits;
  try {
    lockKey = lockKeyForWrite(blockName, spindle, block);
    digits = spindle ? parseSpindle(String(spindle).replace(/\*$/, ''), floorDepth(block ?? {})).digits : [];
  } catch (e) {
    if (e instanceof InvalidAddressError) {
      return { status: 400, body: { error: e.message, code: 'invalid_address' } };
    }
    throw e;
  }
  // AUTHORITY INHERITS — the coarse binds the fine (proposal
  // 2026-07-26-lock-inheritance). A lock is still SET at one position, but the
  // authority governing a write is the nearest LOCKED ANCESTOR: the position
  // itself if it carries its own lock, otherwise the root.
  //
  // Everywhere else in this substrate the coarse binds the fine — the horizon
  // delivers ancestors, an address resolves to its coarsest decided rung, and a
  // digit lock has always covered its whole subtree. Locks broke that at exactly
  // one place: the root did not bind its siblings, so a block "locked" at its
  // root still had every digit writable by any hand carrying no credential. That
  // single exception was the whole ceremony — protecting one authored bubble
  // took about twenty lock writes, and a forgotten one left that branch open.
  //
  // A block with NO root lock is unchanged: every digit is open to homestead,
  // which is what a roster and every shared accumulator depend on. A digit
  // carrying its own lock still wins, so a position may be delegated to a
  // different holder.
  //
  // sed: AND grain: INHERIT ALONG THE WALK, NEVER FROM A ROOT INTO A PLACE.
  // They are registration substrates whose positions ARE their identities — a
  // registrant's position-of-arrival, a grain party's side — allocated and
  // locked together by their own state machines, and those positions sit
  // deeper than a first digit, so the nearest latch on the walk governs
  // (governingKey). A sed's root lock is the founder's and governs only what no
  // registrant holds; letting it bind the registrants' positions would put
  // every member under the founder's key. Until 2026-10-27 these blocks kept
  // flat per-position authority, which left every position nobody had latched
  // one by one open to any hand, and a place's own lines open beneath it.
  const inherits = !blockName.startsWith('sed:') && !blockName.startsWith('grain:');
  const governing = governingKey(blockName, lockKey, hashes);
  const authKey = governing ?? lockKey;
  const stored = governing === null ? undefined : hashes[governing];

  // R5 — relinquish. new_lock null or '' returns the position to its PRE-lock
  // state: the hash entry is deleted, the position is open again as if never
  // locked (no tombstone — "locked" is nothing but an entry here). Authority
  // is the same as rotation: a stored lock demands the current secret (the
  // check below). '' doubling as relinquish also disarms the old footgun:
  // hash('') was un-provable (an empty secret reads as absent), so storing it
  // bricked the position forever. Ordinary blocks only — sed:/grain:
  // positions are locked to their registrants for life (registration
  // immutability); relinquishing one would open it to homestead capture.
  const relinquish = new_lock === null || new_lock === '';
  if (relinquish && (blockName.startsWith('sed:') || blockName.startsWith('grain:'))) {
    return {
      status: 405,
      body: {
        error: 'relinquish (new_lock null or "") is not supported on substrate-prefixed blocks — sed:/grain: positions stay locked to their registrants',
        code: 'invalid_shape'
      }
    };
  }
  if (!inherits) {
    const refused = substrateWriteRefusal(blockName, { digits, governing, content, newLock: new_lock, existing, hashes });
    if (refused) return refused;
  }

  // A handle founds under its own key — setting a lock where none stands, on a block
  // named for a handle whose passport is locked, needs that passport's key.
  if (new_lock !== undefined && !relinquish && stored === undefined && inherits) {
    const refused = await handleBoundRefusal(origin, blockName, secret, new_lock);
    if (refused) return refused;
  }

  // Lock check for content writes.
  if (content !== undefined && stored) {
    if (!secret) {
      return { status: 403, body: { error: authKey === lockKey
        ? `position "${lockKey}" of "${blockName}" is locked, secret required`
        : `position "${lockKey}" of "${blockName}" inherits the lock at its root, secret required`, code: 'lock_required' } };
    }
    const capped = await wrongKeysRefusal(origin, blockName);
    if (capped) return capped;
    if (hashByBlockName(origin, blockName, authKey, secret) !== stored) {
      await noteWrongKey(origin, blockName);
      return { status: 403, body: { error: 'secret does not match', code: 'lock_required' } };
    }
  }

  // No latch stands behind this write, so the caps (off unless the owner wrote
  // them) apply: its size, and — when it would mint the block — the deploy's
  // births for the hour. A latch-holder is an author and is never throttled.
  if (content !== undefined && stored === undefined) {
    const refused = (await sizeRefusal(content)) || (existing == null ? await birthRefusal() : null);
    if (refused) return refused;
  }
  // A latch set on a name that holds no block stores a lock with nothing beside
  // it — absent from the index, yet the name is taken — so it is a birth too.
  if (content === undefined && existing == null && stored === undefined && new_lock !== undefined && !relinquish) {
    const refused = await birthRefusal();
    if (refused) return refused;
  }

  // Lock-rotation authority. (With content, the key was already tried above.)
  if (new_lock !== undefined && stored) {
    const capped = secret && content === undefined ? await wrongKeysRefusal(origin, blockName) : null;
    if (capped) return capped;
    if (!secret || hashByBlockName(origin, blockName, authKey, secret) !== stored) {
      if (secret) await noteWrongKey(origin, blockName);
      return { status: 403, body: { error: 'lock rotation requires current secret', code: 'lock_required' } };
    }
  }

  if (content !== undefined) {
    if (!spindle) {
      // Whole-block replace — must carry a floor; a block is never stored
      // without an identity underscore (sunstone:1.51).
      if (!hasFloor(content)) {
        return { status: 400, body: { error: 'whole-block content has no floor — the root must carry a `_` whose chain reaches an identity string (sunstone:1.51)', code: 'no_floor' } };
      }
      block = content;
    } else {
      if (block == null) block = { _: defaultIdentity(blockName, origin) };
      try {
        writeAt(block, String(spindle), content);
      } catch (e) {
        if (e instanceof InvalidAddressError) {
          return { status: 400, body: { error: e.message, code: 'invalid_address' } };
        }
        throw e;
      }
    }
    if (blockName === 'presence') block = sweepStalePresence(block);
    // An unlatched whole-block replace is a wipe-and-rewrite by another name
    // (the comment at the grain gate above says so): the door keeps the prior.
    if (!spindle && existing != null && stored === undefined) await keepLastCopy(origin, blockName, existing, hashes, new Date());
    await saveBlock(origin, blockName, block, existing == null, spindle ? [digits] : null);
  } else if (block == null) {
    // No content and no existing block — nothing to do unless we're locking.
    block = {};
  }

  if (new_lock !== undefined) {
    if (relinquish) {
      // R5 — only touch storage when there is a lock to remove: relinquishing
      // an open (or absent) position is an idempotent no-op, and skipping the
      // save avoids minting a stray empty locks entry for a block that was
      // never locked.
      if (stored !== undefined && authKey !== lockKey) {
        // The position carries no lock of its own — it is governed by the root.
        // Opening it individually would need a tombstone ("open here" stored as
        // an entry), and this substrate stores no tombstones: "locked" is
        // nothing but the presence of an entry. Say so rather than return a
        // success that leaves the position exactly as closed as it was.
        return { status: 409, body: {
          error: `position "${lockKey}" of "${blockName}" holds no lock of its own — it inherits the one at the root. Relinquish the root to open the whole block, or set a distinct lock here to delegate this position.`,
          code: 'inherited_lock' } };
      }
      if (stored !== undefined) {
        delete hashes[lockKey];
        await saveHashes(origin, blockName, hashes);
      }
    } else {
      hashes[lockKey] = hashByBlockName(origin, blockName, lockKey, new_lock);
      await saveHashes(origin, blockName, hashes);
    }
  }

  // …and a passport's top latches itself, under the key that holds a part of it, that has
  // just latched a part of it, or that rode its founding. A relinquish at the root is the
  // holder's own word to leave it open.
  if (isPassport(blockName) && hashes['_'] === undefined && !(relinquish && lockKey === '_')) {
    const key = passportKey
      ?? (!relinquish && typeof new_lock === 'string' && hashes[lockKey] !== undefined ? new_lock : null)
      ?? (existing == null && content !== undefined && typeof secret === 'string' && secret !== '' ? secret : null);
    if (key) {
      hashes['_'] = hashOrdinary(origin, key, blockName, '_');
      await saveHashes(origin, blockName, hashes);
    }
  }

  // born: this write found no block here and made one. Said in the ack so every
  // surface learns of a birth at the moment it happens, at no extra read — a
  // mistyped handle mints a block, and the hand that minted it is the one best
  // placed to notice and undo it.
  return { status: 200, body: { ok: true, ...(content !== undefined && existing == null ? { born: true } : {}) } };
  });
  if (!locked) return { status: 503, body: { error: 'write contention — retry', code: 'write_contention' } };
  return locked.done;
}

// ── HTTP entry ──

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization');
  res.setHeader('Access-Control-Expose-Headers', NOW_HEADER);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  // Top-level try/catch — without this any throw inside the handler bypasses
  // res.json() and Vercel returns FUNCTION_INVOCATION_FAILED as a 500 with NO
  // headers, which the browser then surfaces as a CORS error (because the
  // Access-Control-Allow-Origin header set above gets discarded along with
  // the rest of the response when the function crashes). Wrapping here means
  // any throw — Upstash transient, walker bug, deserialisation problem on a
  // corrupted block — comes back as a structured 500 with CORS headers intact,
  // so the caller can read the error, log usefully, and the cycle doesn't
  // flicker between "got data" and "browser blocked the response".
  try {

  // The sundial's now rides every response served from here — grounding is
  // a property of serving, so it lives at the boundary and no door is asked
  // (sundial:5.3): one instant, taken once, carried as X-Pscale-Now on every
  // GET, POST and DELETE — index, block, refusal alike — and exposed above so
  // a browser fetch can read it. A block payload is the block itself and its
  // keys are only `_` and digits, so the moment never enters a block; the
  // index is an envelope and carries the same stamp as `now` (below).
  const servedAt = new Date();
  res.setHeader(NOW_HEADER, nowHeader(servedAt));

  const blockName = ((req.method === 'POST' || req.method === 'DELETE') && blockParamFromBody(req.body)) || blockParam(req.query);
  const origin = originFromRequest(req);
  const gate = await gateFor(req);

  if (req.method === 'GET') {
    if (gate.on && !gate.member) {
      // A stranger at a members' beach: the tables are members-only, and a block is served only
      // where its holder marks it beyond — one refusal, the same whether it exists or not.
      if (!blockName && req.query && 'tables' in req.query) return res.status(401).json(membersOnly(origin));
      if (blockName && !(await beyondOf(origin, blockName))) {
        // a letterbox shows a stranger its door, what it takes and nothing of what is in it (THE LETTERBOX)
        if (await letterboxOf(origin, blockName)) { const door = await letterboxDoor(origin, blockName); return res.status(door.status).json(door.body); }
        return res.status(401).json(membersOnly(origin));
      }
    }
    // ?tables — the /w/ addresses with a room written (listPlayedTables).
    // Answered at the beach's own origin, where its /w/ addresses hang; a /w/
    // address or a sub-beach has none beneath it.
    if (!blockName && req.query && 'tables' in req.query) {
      if (origin !== BASE_ORIGIN) {
        return res.status(404).json({ error: `?tables is answered at ${BASE_ORIGIN}, the beach's own origin`, code: 'not_found' });
      }
      const tables = await listPlayedTables();
      return res.status(200).json({
        _: `Every /w/<name> address at ${origin} with a room written, newest first: its name, the room its latest voice landed in (a pool: block), and when (touched). Derived from each address's own touched map as this was served; nothing is kept for it. This says where a room was written, never what stands there: each address is its own surface at ${origin}/w/<name>/.well-known/pscale-beach, its own blocks say what it is, and its index says who stands there. The key below is still named tables; it holds these addresses, whatever stands at them.`,
        origin,
        tables,
        now: renderNow(servedAt)
      });
    }
    // ?family=<name> — a family's part of the index (familyIndex). At a members' beach a stranger
    // is given what its keepers mark beyond, as of the index itself.
    if (!blockName && req.query && req.query.family) {
      const family = String(Array.isArray(req.query.family) ? req.query.family[0] : req.query.family).trim();
      if (!FAMILY_RE.test(family)) return res.status(400).json({ error: `?family=${family.slice(0, 80)} is not a family's name: letters, digits, - and _`, code: 'invalid_shape' });
      const got = await familyIndex(origin, family);
      const blocks = gate.on && !gate.member ? await beyondNames(origin, got.names) : got.names;
      const kept = (t) => Object.fromEntries(blocks.filter((n) => t[n] != null).map((n) => [n, t[n]]));
      return res.status(200).json({
        _: `The ${family} family's part of the index at ${origin}: its mirrors (${family}:<handle>), its fold (${family}), its spine, its law and its room, those that stand; touched is when each last changed and born when it first arrived. Ask again and fetch only what moved. The whole index is this address without ?family.`,
        origin,
        family,
        blocks,
        touched: kept(got.touched),
        born: kept(got.born),
        now: renderNow(servedAt)
      });
    }
    if (!blockName) {
      // Derived index: list named blocks at this surface. The surface is the
      // beach; the blocks listed are what's actually here. `bytes` (when the
      // store supports STRLEN) maps each block to its stored-JSON size, so a
      // reader picks an aperture before paying for a read — weighed below,
      // once touched is read, so only what moved is weighed again.
      let { names: blocks, prefix } = await listBlockNames(origin);
      const gated = gate.on && !gate.member;
      if (gated) blocks = await beyondNames(origin, blocks);
      // `touched` rides beside `bytes` as a second additive sibling — block
      // name → ISO of its last content write, so one GET answers "what
      // changed since I last looked" and a reader refetches only what moved.
      // Filtered to the blocks actually listed, so a legacy-stranded stamp
      // never leaks a ghost. A reader that doesn't know the field ignores it.
      // `now` is the third — the sundial's reading of the instant this index
      // was served, {iso, address, voicing} (lib/temporal.js), so a raw-fetch
      // reader with no grounding boundary of its own is oriented at the point
      // of reading (sundial:5). Derived from the clock per GET, never stored.
      // `born` is the fourth — block name → ISO of the write that found no
      // block there, so the same GET answers "what ARRIVED since I last looked",
      // which touched alone cannot: a stray minted a minute ago and a busy old
      // block both read as lately touched. Stamped from 2026-09 on; a block born
      // before that carries none, and a reader treats absence as "before".
      let touched = null, born = null, stamps = null;
      const present = new Set(blocks);
      const listed = (t) => {
        if (!t || typeof t !== 'object') return null;
        const kept = Object.fromEntries(Object.entries(t).filter(([k]) => present.has(k)));
        return Object.keys(kept).length ? kept : null;
      };
      try { stamps = await redis.hgetall(touchedKey(origin)); touched = listed(stamps); } catch { /* the index stands without it */ }
      try { born = listed(await redis.hgetall(bornKey(origin))); } catch { /* the index stands without it */ }
      const bytes = await blockBytes(origin, prefix, blocks, stamps && typeof stamps === 'object' ? stamps : {});
      return res.status(200).json({
        _: `${gated ? `${origin} is its members' beach; listed here is what its keepers mark beyond, and a member proves their passport once for a pass (POST {block: 'passport:<handle>', secret}). ` : ''}URL surface at ${origin}. Named sibling blocks listed below; address each via ?block=<name>${bytes ? '; bytes maps each block to its stored size — pick an aperture before the read' : ''}${touched ? '; touched maps each block to when it last changed — fetch only what moved' : ''}${born ? '; born maps each block to when it first arrived — absent means before the stamp existed' : ''}; now is the moment this was served — ISO, its ten-digit sundial address (the year first), its voicing — the stamp every response also carries as X-Pscale-Now.${blocks.includes('lighthouse') ? ' First visit: start at ?block=lighthouse — the compass for this surface.' : ''} Substrate-wide conventions at bsp(agent_id='pscale', block='block-conventions').`,
        origin,
        blocks,
        ...(bytes ? { bytes } : {}),
        ...(touched ? { touched } : {}),
        ...(born ? { born } : {}),
        now: renderNow(servedAt)
      });
    }
    const block = await loadBlock(origin, blockName);
    if (block == null) {
      // A stranger at a members' beach is told nothing of what else stands there (the gate above).
      const near = gate.on && !gate.member ? null : await nearOf(origin, blockName);
      return res.status(404).json({ error: missSaying(blockName, near), code: 'not_found', ...(near ? { near } : {}) });
    }
    const spindle = spindleParam(req.query);
    // ?stamps — THE STAMP CLIMBS, read (stampsKey): when each position of the block
    // last changed, and every position above it, as the sundial address at the
    // second. Additive, as ?pscale is: a GET without it is served as before, and an
    // ordinary read pays nothing for the stamps. ?spindle= keeps that position's
    // ladder and what lies beneath it; ?since=<a full-width sundial address, or an
    // ISO time> keeps only what moved after it. `stamp` is this moment at the
    // second, to be passed back as since at the next look.
    if (req.query && 'stamps' in req.query) {
      const floor = floorDepth(block);
      const one = (v) => (Array.isArray(v) ? v[0] : v);
      let since = one(req.query.since);
      since = since == null || since === '' ? '' : String(since).trim();
      if (since && /^\d{4}-\d{2}-\d{2}T/.test(since)) {
        const t = new Date(since);
        if (isNaN(t)) return res.status(400).json({ error: `?since=${since} is not a time`, code: 'invalid_since' });
        since = momentToAddress(t, 3);
      } else if (since && !/^\d{10}(\.\d{1,3})?$/.test(since)) {
        return res.status(400).json({ error: `?since=${since} is neither a full-width sundial address (2026433166, or 2026433166.956 to the second) nor an ISO time`, code: 'invalid_since' });
      }
      let all = {};
      try { all = (await redis.hgetall(stampsKey(origin, blockName))) || {}; } catch { all = {}; }
      let keep = Object.entries(all).filter(([, t]) => typeof t === 'string' || typeof t === 'number').map(([a, t]) => [a, String(t)]);
      if (spindle) {
        let here;
        try { here = parseSpindle(String(spindle).replace(/\*$/, ''), floor).digits.map(String); } catch (e) {
          if (e instanceof InvalidAddressError) return res.status(400).json({ error: e.message, code: 'invalid_address' });
          throw e;
        }
        while (here.length && here[here.length - 1] === '0') here.pop();
        const ladder = new Set(climbOf(here, floor));
        const beneath = (a) => {
          let d;
          try { d = parseSpindle(a, floor).digits.map(String); } catch { return false; }
          while (d.length && d[d.length - 1] === '0') d.pop();
          return d.length > here.length && here.every((x, i) => d[i] === x);
        };
        keep = keep.filter(([a]) => ladder.has(a) || beneath(a));
      }
      if (since) keep = keep.filter(([, t]) => t > since);
      keep.sort((x, y) => (parseFloat(x[0]) - parseFloat(y[0])) || x[0].localeCompare(y[0]));
      const newest = keep.reduce((m, [, t]) => (t > m ? t : m), '');
      const absence = since && newest ? absenceOf(since, newest) : null;
      return res.status(200).json({
        _: `When each position of ${blockName} last changed, and every position above it: the sundial address at the second of the newest write at or beneath it. A write stamps the position it lands at and every position up to the root (0) in the same act, all with one stamp, so follow a stamp down while a child carries the same one; where it stops is the position written, and what stands there is what changed. A position with no stamp has not been written since stamps began. Light, never what: read the block for what.${spindle ? ` Kept: the ladder of ${spindle} and what lies beneath it.` : ''}${since ? ` Kept: what moved after ${since}.` : ''}${since ? (absence ? ` The newest of it came at the ${absence.rung} rung (${absence.at}${absence.voicing ? `, ${absence.voicing}` : ''}): read there, at the rung of your absence, and go down only where a stamp moved.` : ` Nothing moved after ${since}.`) : ''} Pass stamp back as since at your next look.`,
        block: blockName,
        floor,
        ...(spindle ? { spindle: String(spindle) } : {}),
        ...(since ? { since } : {}),
        ...(absence ? { absence } : {}),
        stamps: Object.fromEntries(keep),
        stamp: momentToAddress(servedAt, 3),
        now: renderNow(servedAt)
      });
    }
    // Wire-level canonical resolution: when ?pscale= is present, the beach
    // returns a shape-resolved canonical bsp() result instead of raw JSON
    // for the client to walk. Backward-compatible: GET without ?pscale=
    // keeps the legacy behaviour (whole block or raw subtree).
    const pscaleRaw = req.query?.pscale;
    const hasPscale = pscaleRaw !== undefined && pscaleRaw !== '';
    // A star spindle ("…*") MUST resolve as a star shape. readAt() strips the
    // trailing '*' and returns the raw pre-star node, silently dropping the
    // hidden directory — so route any star read through bspCanonical whether or
    // not ?pscale= was supplied. Non-star, no-pscale reads keep the legacy
    // raw-node / whole-block behaviour. (Contract-drift fix 2026-05-30.)
    const spindleHasStar = typeof spindle === 'string' && spindle.includes('*');
    let payload;
    try {
      if (hasPscale || spindleHasStar) {
        let pscaleNum = null;
        if (hasPscale) {
          pscaleNum = parseInt(Array.isArray(pscaleRaw) ? pscaleRaw[0] : pscaleRaw, 10);
          if (Number.isNaN(pscaleNum)) {
            return res.status(400).json({ error: `?pscale=${pscaleRaw} is not an integer`, code: 'invalid_pscale' });
          }
        }
        payload = bspCanonical(block, spindle || null, pscaleNum);
      } else {
        payload = spindle ? readAt(block, spindle) : block;
      }
    } catch (e) {
      if (e instanceof InvalidAddressError) {
        return res.status(400).json({ error: e.message, code: 'invalid_address' });
      }
      throw e;
    }
    return res.status(200).json(payload);
  }

  if (req.method === 'POST') {
    if (!blockName) {
      return res.status(400).json({ error: 'block name required (pass ?block=<name> or "block" in body)', code: 'invalid_shape' });
    }
    const body = req.body || {};
    let spend = null;   // the invitation this write founds a passport with, recorded as taken just before it lands

    if (gate.on) {
      // THE LETTERBOX: a keyless append to a block the keepers open as a letterbox is a letter dropped, whoever drops it.
      if (body.append === true && (body.secret == null || body.secret === '') && (!gate.member || isGrayNode(body.content)) && (await letterboxOf(origin, blockName))) {
        const dropped = await handleDrop(origin, blockName, body, servedAt);
        return res.status(dropped.status).json(dropped.body);
      }
      // THE PROOF: a passport's latch proved once, no content, mints a pass.
      if (isPassport(blockName) && body.content === undefined && body.new_lock === undefined && body.append !== true && body.invite !== true && typeof body.secret === 'string' && body.secret !== '') {
        // A pass stands for its name across every world of the deploy, so where the beach itself holds that name's
        // passport, that one's latch proves it whichever world is asked: a passport founded in a world under a name
        // the beach holds proves nothing there, or any member could pass as anyone by founding their name in a world.
        let home = BASE_ORIGIN, held = await loadHashes(home, blockName);
        if (origin !== home && Object.keys(held).length === 0) { home = origin; held = await loadHashes(home, blockName); }
        if (Object.keys(held).length === 0) return res.status(404).json({ error: `no latched passport "${blockName}" stands at ${origin}`, code: 'not_found' });
        const capped = await wrongKeysRefusal(home, blockName);
        if (capped) return res.status(capped.status).json(capped.body);
        if (passportKeyAmong(home, blockName, held, [body.secret]) === null) {
          await noteWrongKey(home, blockName);
          return res.status(403).json({ error: 'secret does not match', code: 'lock_required' });
        }
        const handle = blockName.slice('passport:'.length);
        const { token, expires } = gateMint('m', handle, PASS_TTL_MS);
        return res.status(200).json({ _: `a pass for ${handle} at ${origin} until ${expires}: send it as Authorization: Bearer on every request`, pass: token, handle, expires });
      }
      // THE INVITE: a member mints one; the newcomer's first write founds their passport with it. Minted FOR a name
      // (body.for, a handle), it founds that name's passport and no other: a link that travels then founds nothing else.
      if (body.invite === true) {
        if (!gate.member) return res.status(401).json(membersOnly(origin));
        if (gate.member.includes('>')) return res.status(400).json({ error: "an invitation says who it is from, and a name holding a > would read as somebody else's: invite under a name without one", code: 'invalid_shape' });
        const to = body.for === undefined ? '' : String(body.for).trim();
        if (body.for !== undefined && !INVITEE_RE.test(to)) return res.status(400).json({ error: 'for names who the invite is for: a handle, up to 32 letters, digits, spaces, - or _', code: 'invalid_shape' });
        const { token, expires } = gateMint('i', gate.member, INVITE_TTL_MS, to);
        const whom = to ? `passport:${to}` : 'passport:<their name>';
        return res.status(200).json({ _: `an invitation from ${gate.member} to ${origin}${to ? ` for ${to}` : ''} until ${expires}: the newcomer's first write, founding ${whom} with new_lock, carries it as Authorization: Bearer`, invite: token, by: gate.member, ...(to ? { for: to } : {}), expires });
      }
      if (!gate.member) {
        // A stranger writes nothing but a passport founded locked with an invitation (THE INVITATION, SPENT ONCE).
        const founding = !!gate.invite && isPassport(blockName) && typeof body.new_lock === 'string' && body.new_lock !== '' && body.append !== true;
        if (!founding) return res.status(401).json(membersOnly(origin));
        if (gate.invited && blockName !== `passport:${gate.invited}`) return res.status(403).json(inviteForAnother(origin, gate.invite, gate.invited));
        const used = await inviteUse(gate.inviteId);
        if (used) return res.status(410).json(inviteSpent(origin, gate.invite, used));
        if ((await loadBlock(origin, blockName)) != null) return res.status(409).json(nameStands(origin, blockName));
        spend = { id: gate.inviteId, exp: gate.inviteExp, by: gate.invite, for: gate.invited, founded: blockName, origin };
      }
    }
    // THE KEY GUARD: a write that carries, as a whole word, a key the same request presents is refused before
    // anything lands, open beach or gated, whichever door it came through (lib/key-guard.js, the router's twin).
    // Read is what would land: a write's content, a settle's declaration and shell reference, a grain reach's
    // description, side and name. A gray write passes, sealed before it arrived.
    const keyed = refuseKeyInPayload(
      { content: body.content, declaration: body.declaration, shell_ref: body.shell_ref, description: body.description, my_side_content: body.my_side_content, agent_id: body.agent_id },
      [body.secret, body.new_lock, body.passphrase, body.my_passphrase],
    );
    if (keyed) return res.status(keyed.status).json(keyed.body);
    // THE GUARD: behind the gate, a plain write into a people-keeping place is screened (its rule is above, by the gate's).
    if (gate.on && body.action === undefined) {
      const guarded = await guardRefusal(origin, blockName, body.content);
      if (guarded) return res.status(guarded.status).json(guarded.body);
    }
    // The invitation is taken the moment before its passport is founded: one hand of two holding one link wins.
    if (spend && !(await takeInvite(spend))) return res.status(410).json(inviteSpent(origin, spend.by, await inviteUse(spend.id)));

    // Substrate-action dispatch (sed:/grain: state machines).
    let result;
    try {
      if (blockName.startsWith('sed:') && body.action === 'register') {
        result = await handleSedRegister(origin, blockName.slice(4), body);
      } else if (blockName.startsWith('grain:') && body.action === 'reach') {
        result = await handleGrainReach(origin, blockName.slice(6), body);
      } else {
        // Standard bsp-mcp shape: {spindle, content, secret?, new_lock?, gray?}
        // Works for any block name including substrate-prefixed ones (per-
        // position lock derivation handled by lockKeyForWrite/hashByBlockName).
        result = await handleStandardWrite(origin, blockName, body);
      }
    } finally {
      // a founding refused (or crashed) spends no invitation
      if (spend && !(result && result.status === 200)) await releaseInvite(spend);
    }
    return res.status(result.status).json(result.body);
  }

  if (req.method === 'DELETE') {
    if (gate.on && !gate.member) return res.status(401).json(membersOnly(origin));
    if (!blockName) {
      return res.status(400).json({
        error: 'block name required (pass ?block=<name> or "block" in body)',
        code: 'invalid_shape'
      });
    }
    // Wipe a sibling block — removes both the block and its lock-set from KV.
    // Auth is the `_` lock (whole-block authority): if set, the secret must
    // match; if unset, the block is unowned and wipe proceeds (consistent
    // with how unlocked whole-block-replace already behaves at "_").
    //
    // Substrate-prefixed blocks are not wipeable here — sed:/grain: have
    // their own lifecycle and auth models, separate concern.
    if (blockName.startsWith('sed:') || blockName.startsWith('grain:')) {
      return res.status(405).json({
        error: 'wipe not supported on substrate-prefixed blocks',
        code: 'invalid_shape'
      });
    }
    const body = req.body || {};
    if (body.confirm !== true) {
      return res.status(400).json({
        error: 'wipe requires {confirm: true}',
        code: 'confirm_required'
      });
    }
    const existing = await redis.get(blockKey(origin, blockName));
    if (existing == null) {
      return res.status(404).json({
        error: `block "${blockName}" not found`,
        code: 'not_found'
      });
    }
    const hashes = await loadHashes(origin, blockName);
    const stored = hashes._;
    if (stored) {
      const secret = body.secret;
      if (!secret) {
        return res.status(403).json({
          error: `block "${blockName}" is locked at "_", secret required`,
          code: 'lock_required'
        });
      }
      const capped = await wrongKeysRefusal(origin, blockName);
      if (capped) return res.status(capped.status).json(capped.body);
      if (hashByBlockName(origin, blockName, '_', secret) !== stored) {
        await noteWrongKey(origin, blockName);
        return res.status(403).json({
          error: 'secret does not match',
          code: 'lock_required'
        });
      }
    }
    // A passport is one whole: with its root open and a part latched, a wipe needs the
    // key that holds that part.
    if (!stored && isPassport(blockName) && Object.keys(hashes).length > 0) {
      const offered = typeof body.secret === 'string' && body.secret !== '';
      const capped = offered ? await wrongKeysRefusal(origin, blockName) : null;
      if (capped) return res.status(capped.status).json(capped.body);
      if (passportKeyAmong(origin, blockName, hashes, [body.secret]) === null) {
        if (offered) await noteWrongKey(origin, blockName);
        const held = passportHeldRefusal(blockName);
        return res.status(held.status).json(held.body);
      }
    }
    // No latch stood behind this wipe, so no author did either: keep the last copy.
    if (!stored) await keepLastCopy(origin, blockName, existing, hashes, servedAt);
    await redis.del(blockKey(origin, blockName));
    await redis.del(locksKey(origin, blockName));
    await redis.del(legacyBlockKey(blockName));
    await redis.del(legacyLocksKey(blockName));
    try { await redis.hdel(touchedKey(origin), blockName); } catch { /* wiped regardless */ }
    try { await redis.hdel(bornKey(origin), blockName); } catch { /* wiped regardless */ }
    try { await redis.del(stampsKey(origin, blockName)); } catch { /* wiped regardless */ }
    return res.status(200).json({ ok: true, wiped: blockName });
  }

  return res.status(405).json({ error: 'Method not allowed', code: 'invalid_shape' });
  } catch (e) {
    // Anything that escaped the inner handlers — Upstash connection error,
    // unexpected throw from the walker / parser / loader, corrupted KV
    // payload, etc. Log to Vercel function logs so the operator can see what
    // actually crashed; return a structured 500 with CORS headers (set above
    // before the try block) so the browser doesn't surface it as a CORS
    // error. The error message is included for diagnosis but doesn't leak
    // anything more than the handler internals would in normal operation.
    console.error('[pscale-beach] handler crash:', e?.stack || e);
    if (!res.headersSent) {
      return res.status(500).json({
        error: e?.message ?? 'unknown handler error',
        code: e?.code ?? 'handler_crash',
      });
    }
    // If headers were already sent we can't override the status; let Vercel
    // close the connection. This branch should be rare (most throws happen
    // before res.json / res.end).
  }
}
