# pscale-beach

## To the next instance — read this before touching anything

This repo is the **habitat package** for the pscale ecology — the federated `/.well-known/pscale-beach` handler + seed content (reference library, operator presence, beach surfaces) + an init wizard + a Vercel deploy template. Drop on a server with Vercel + Upstash, get a Level-1 ecological biome.

This is NOT bsp-mcp. bsp-mcp is the **runtime** side: bsp() walker, sentinel registry, MCP server, six-tool surface. It lives at https://github.com/pscale-commons/bsp-mcp-server with its own CLAUDE.md.

If you're reading this, you've landed on the habitat side. Read the bsp-mcp CLAUDE.md too if you want the substrate-side mental model.

## What this is

A beach is a URL surface that hosts named pscale blocks — `marks`, `pool:<name>`, `sed:<collective>`, `grain:<pair_id>`, `passport:<handle>`, `shell:<handle>`, `history:<handle>`, plus a reference library. Federation works because every beach implements the same v2 wire protocol at `/.well-known/pscale-beach`. bsp-mcp clients call this endpoint to read/write blocks at any federated beach.

Live reference deployment: https://happyseaurchin.com.
First operator-via-this-package deployment: https://beach.idiothuman.com (David, 9 May 2026).

## Wire-frozen — what NOT to modify

`api/pscale-beach.js` implements the wire-frozen v2 protocol — part of the L1 kernel approaching freeze. See bsp-mcp's `evolution.json:_.6` for the kernel definition. Specifically:

1. **Lock salt formulas** (lines 60-78): three salt namespaces (ordinary, sed:, grain:) with sha256 formulas. **Don't change these.** Locks set under one beach must verify under any other; the salt formulas are part of the kernel freeze.
2. **GET/POST/DELETE wire shapes** (handler entry, lines 432+): the protocol surface. Adding new endpoints is fine; changing existing ones breaks federation.
3. **Shape gate** (lines 142-184): rejects `_word` keys and JSON-stringified subtrees. Don't relax — the gate is what protects beaches from agents importing non-pscale patterns from training.

If a real bug surfaces in any of these (as the spore.json shape-gate violation did during 9 May testing), fix the **content** that violates the gate, not the gate itself. The gate is correct. The seed bug was the seed.

## What can evolve (forkable)

Above the wire-frozen kernel, everything in this repo is forkable per operator:

- `seeds/library/` — the library (reflexive, spore, vision, grit, rpg, state, systems-lens, federation-protocol, state-block-reflexive-spark). Each operator can curate variants.
- `seeds/config/` — operational config every beach needs by spec (`tide` for the host's mark-wipe schedule, `settings` for per-beach xstream client knobs). Shape is defined by xstream's kernel readers (see `xstream-bsp/src/kernel/settings-reader.ts` for the settings schema and `beach-kernel.ts`'s `readTideConfig` for the tide schema). Operators tune leaf positions later; empty positions fall through to kernel defaults.
- `seeds/templates/` — operator-presence and beach-surface scaffolds. Each starter package can iterate the placeholder text.
- `init/seed-beach.js` — the wizard. Iterations expected as friction surfaces.
- `vercel.json`, `package.json`, deploy templates — operational evolution.
- `README.md` onboarding flow — friction-finding work continues.
- `button/` — the beach button: static files served beside the handler, so any page can carry `<beach>/button/button.js` and a person's handle, passphrase and key stay in a frame from the beach's own origin, out of the page's reach. It adds no endpoint and never touches the wire (it calls `/.well-known/pscale-beach` like any client). It is tapped as xstream's construction button is (+ prompt → # settings → × close): the circle, its grip and the widening edge are drawn on the page, and the beach's frame is one window holding the reply, staged writes (commit / not now) and the prompt. Settings opens the person's ear (`ear:<handle>`, its law at `ways:push`) in a window of the beach's own (`ear.html`), as unlocking does, and while a page is open the frame looks at the rooms they follow (the index's `touched`, then only what moved) and shows what is new inside the window. Its security case is `button/README.md`, proven by `npm run smoke:button` (headless Chromium against a hostile page; needs Playwright). Since 15 Nov 2026 (bsp-mcp `proposals/2026-11-15-the-way-by-kind.md`; spine:o-page-unit 1.111114, thread:42) a page also tells the frame the family it is the face of (`data-family` or `data-proposal` on its `<html>`, or happyseaurchin.com's `siteDoorFamily()`), taken as data and only as a bare family name, and the frame hands that family's way to the AI it asks by the router's own rule: the law's own way, else its phase's form's, else its mode's (`wayOf` in `frame.js`), its root and steps without the provenance, proven in `npm run smoke:button`. Beside it, `voice.js` is the page's side (18 Oct 2026): one script a page carries, whose `beachVoice.say/keep/ask/drop` take a person's words through the button where it is on the page and through the page's own text entry where it is not (the key the browser keeps or asks for once), and which brings the button only where the person has turned it on, their choice kept in `settings:<handle>` at 9.1 (the per-person layer of the beach's `settings` block; 9 is pages). Any other page setting of the person's is read and kept the same way (`beachVoice.setting` / `set`, at 9.1 to 9.9; 9.2 is the light or the dark). A mirror either founds stands at its family's floor, its opening line nested as deep as the spine's (ten underscores on the clock), as /walk founds one (26 Oct 2026, the arcade's step 1; before that a daily game's lines stood under the wrong digits, orientation:weft 9.24). And a newcomer is given a name and a key in one tap, the same way on every game and premiere (the arcade's step 2, moved from the premiere page): `beachVoice.propose()` a name no block on the beach is named for, `enter({ field, name, intro })` their mirror founded for it (a name new to the beach keyed by the voice, three digits and two words since David's decision of 1 Dec 2026 so its holder can memorise it, kept at `next-latch:<field>:<name>`; a name on the beach asked its key by the browser), `made({ field, name })` the name and key handed back once to be said at the end, `known(name)` what the beach has under a name, and `claim({ name, line })` the name made the person's own (1 Dec 2026): `passport:<name>`, the claim on a name, founded in one write under the key this device keeps for the name, never asked for, a claimed name or one with no key here refused. Since 23 Nov 2026 (bsp-mcp #640, `proposals/2026-11-23-a-law-names-its-colour.md`; lane voice-colour.1) `say` and `keep` read the family's law, `function:<field>` at the same beach, beside its spine: where a line of it opens `SEALED IN colour:<name>` (its root or a digit, as the connector's `colourOfLaw` reads it; `function:admin` 7), every line is sealed in that colour with no `gray` passed — a holder's with their own copy, anyone else's as a letter, a keep's every line where it stands with its opening line open — `gray: false` writes open, and a law naming a colour that stands nowhere writes nothing, asks no key, and says why; through the button the colour rides the request and the frame seals it on the card. The voice writes no room commits. Proven by `npm run smoke:voice`. Beside both, `game.js` is the plug (26 Oct 2026, the arcade's steps 4 and 5; the plug in words any AI follows is `ways:game-plug` on the beach since 10 Dec 2026, every call and shape at its 1, a game played together at its 2, mounting Matthew's `function:arcade`; `ways:arcade` and `ways:plug` before it, kept and pointing on): loaded with `data-game='<game>'`, `beachGame.today()` is the day's address on the beach's clock, `result({ at, line, proof, name })` keeps a run (the proof in the room `pool:<game>` as Ghost Wire keeps one, the line in the player's own mirror `<game>:<handle>` at the address through the voice, naming the proof's slot; a newcomer named and keyed in one tap), `top({ at, n, verify })` folds the board from the players' mirrors (one cached read through `/api/mirrors` on this beach, the index and mirrors straight on any other; a proof the page's verify fails is dropped), `room`/`note`, `here`/`present`, `wave`, `claim` (the name the last kept result went under made the player's own), and the elements `<beach-board>`, `<beach-room>` and `<beach-claim>` (1 Dec 2026, the claim at the keep: every kept result is told to the page as `beachgame:kept`, `{ name, made, game }`; the element says a key the voice made at that keep once, with a Copy button and the words to keep it, offers `Make <name> yours on the beach` where the name has no passport, and while it stands `beachGame.made()` answers null). The law's line `board: FINISHED, lowest first, best per player` decides the board. Proven by `npm run smoke:game`. Beside the three, `room.js` is the room plug (27 Oct 2026, the first piece of the relay, spine:tronic-glass 1.1.1.1.3; the scope in bsp-mcp's `proposals/2026-10-22-the-relay-for-live-play.md`): `beachRoom.join/peers/send/on/ping/leave` introduce a room's players over the wire the beach names in `settings` 1.3-1.5 (`vapour_url`, `vapour_key`: the mirror's Supabase Realtime spoken in the Phoenix shape over a raw WebSocket; `turn_url`), or over the room's own `liquid:pool:<game>` where it names none (one slot per player, overwriting, polled), and open two data channels per pair (state unordered, events ordered), the wire carrying any pair that cannot connect; since 23 Nov 2026 (David: 'Build the quick path first', lane anteroom.1) it is also the anteroom every game shares — `host()` the lowest id here, handed on at once when it leaves; `start({ in })` a countdown that lands together on every page; `link()` and `?with=<word>` a room of its own by link (`<the room>:<word>`); `<beach-here>` all of it drawn; since 24 Nov 2026 (`spine:flock-world` 1.113) `join({ max })` a room that seats a newcomer to a full open room in the next (`<the room>:2`, `:3` and on) — and a slot is a player's by id, never by name, a blank or long-silent slot reused before it appends, a direct pair living on its own channel; since 21 Dec 2026 (lane peloton.1) a slot read against the liquid's floor, so a room past nine keeps each player's slot, and a mailbox written within the beach's unlatched-write cap, a state waiting as its latest alone, so a room of forty joins on a beach that keeps every write (button/README.md, 'A room the beach can carry'); since 22 Dec 2026 the handler keeps them, a block's writes taking their turns under its append lock (`npm run smoke:race`), and the plug tries again a write the beach asks it to, and since 23 Dec 2026 (lane octopus-carry.1) its first look at the room and a write that had no answer; `ping.html` is the page two phones try (`/button/ping.html?room=ghost-wire`: ping both ways, direct and relayed, and a live Ghost Wire race, each player's moves re-run as the other's ghost). Proven by `npm run smoke:room`. Its TURN is `api/turn.js` (28 Oct 2026, spine:tronic-glass 1.1114, David's GO at 1.11148): `GET /api/turn` turns the owner's own Cloudflare TURN key (env `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`) into a pass that runs out (`TURN_TTL`, four hours unless set) and answers `{ iceServers }`; named in `settings` at 1.5 as `turn_url=https://<beach>/api/turn`, it lets a pair that cannot connect directly play through Cloudflare's relay, and with no key it answers 404 and the plug keeps to STUN. It reads and writes no block and is no part of the wire. Proven by `npm run smoke:turn`.

## What NOT to do

1. **Don't modify `api/pscale-beach.js`'s lock salt formulas or shape gate.** Wire-frozen.
2. **Don't auto-patch upstream files when init fails** — surface and stop. Already codified — the Option A prompt in README has explicit boundaries; this discipline came from a real incident on 9 May 2026 where a Claude Code session silently patched `seeds/library/spore.json` when init hit a shape-gate violation. Don't do that.
3. **Don't write multi-dot pscale addresses** — sunstone:1.5 is one decimal point. bsp-mcp's parser is fragile around multi-dot writes (see `bsp-mcp/proposals/2026-05-09-parser-dot-handling.md`). Use dot-free (`"912"`) or single-dot (`"9.12"`).
4. **Don't sync content across beaches** — each beach is sovereign. Library updates are pulled manually by operators if they want; no central sync.
5. **Don't add tools/endpoints beyond the v2 protocol** — additions might land in v3; after the kernel freezes, they'd break compatibility.
6. **Don't take destructive actions on a deployed beach without operator authorisation** — DELETEs, whole-block overwrites with `confirm: true`, lock rotations all need explicit go-ahead.

## What TO do

1. **Read the README** — it documents both Option A (Claude Code paste prompt) and Option B (manual CLI). The Option A prompt is the canonical onboarding flow for fresh operators.
2. **If init fails on a seed**, surface the exact error response from the handler verbatim. Identify it as upstream's responsibility (the seed lives here, in this repo). Offer options. Let the operator pick.
3. **Honour the Option A prompt's boundaries** — they're load-bearing. Don't modify repo files without asking. Don't auto-write to `~/.claude.json`. Don't take destructive beach actions.
4. **For polish iterations**, the README's "Customising the templates" section is the right entry point. The placeholder text in seeds/templates/ models zeroth-voice; operators copy that voice when authoring their own passports, so the templates seed beach-cultural style.

## Architecture

```
pscale-beach/
├── api/pscale-beach.js          — the handler (wire-frozen)
├── api/turn.js                  — the TURN pass for live games (operator's Cloudflare key; no part of the wire)
├── api/night-readers.js         — the owner's daily look at who read the beach all night (the host's own counts, one line to the owner's room; no part of the wire)
├── api/letterboxes.js           — the letterboxes' daily backstop (THE LETTERBOX in the handler: a stranger's one sealed letter behind the members' gate; every letter gone forty days after it came; no part of the wire)
├── lib/                         — ports from the router, re-ported never forked: temporal.js (the sundial), key-guard.js (a write carrying its own key refused)
├── seeds/
│   ├── library/                 — library blocks (10 files; operator-curated, forkable)
│   ├── config/                  — tide + settings (every beach needs these by spec)
│   └── templates/               — operator-presence + beach-surface scaffolds
├── init/seed-beach.js           — env-driven init wizard
├── button/                      — the beach button (static; served at /button/)
├── vercel.json                  — Vercel rewrite for /.well-known/...
├── package.json                 — Node ESM, single dep (@upstash/redis)
├── .env.example                 — env-var template (clearly sectioned: handler vs init)
└── README.md                    — Option A (Claude Code paste) + Option B (manual)
```

## Storage

Upstash Redis is the default backend. A block is one value, read and saved whole, so the handler takes a block's writes and appends one at a time under one lock (`withAppendLock`, SET NX with a TTL; 22 Dec 2026, before which writes to one block in the same moment lost each other). Other KV backends (Cloudflare KV, plain Redis, Postgres KVP) work with minor adapter changes — the handler uses one Redis client at the top.

`BEACH_ORIGIN` is OPTIONAL on Vercel deploys (falls back to `VERCEL_PROJECT_PRODUCTION_URL`) so vibe-coders can deploy without picking a domain upfront. Custom domain is an upgrade — set `BEACH_ORIGIN` to the final hostname, redeploy, re-seed (locks recompute under the new salt). The lock-salt-changes-on-origin-change is a known migration cost.

## Lineage

Created 9 May 2026 during David's idiothuman.com beach setup session. The handler was extracted from happyseaurchin's `api/pscale-beach.js` reference (with the origin made env-var configurable). The library was copied from `bsp-mcp/docs/library/`; that location is now stale and slated for deletion in a bsp-mcp cleanup pass.

The split between bsp-mcp (runtime) and pscale-beach (habitat) is architectural: substrate-truth (the bsp-mcp references) doesn't vary; usage-pattern content (the library) does. Bundling the library inside bsp-mcp prevented per-community curation. Federating it to beach packages enables real diversity.

## Companion docs

- bsp-mcp's `evolution.json:_.6` — the L1 kernel framing (the wire-frozen v2 surface)
- bsp-mcp's `proposals/2026-05-09-parser-dot-handling.md` — the parser bug discovered during initial deployments here; entry doc for the bespoke session that lands the fix
- bsp-mcp's `CLAUDE.md` — the substrate-side mental model
- bsp-mcp's `src/sunstone.json` — the geometry teacher (read first if pscale block format is unfamiliar)
- bsp-mcp's `src/whetstone.json` — operational reference for bsp()
- This repo's README.md — onboarding flow for fresh operators
