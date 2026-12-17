#!/usr/bin/env node
// smoke-stamps.mjs — THE STAMP CLIMBS (stamp-climb:keel, 15 December 2026).
//
// The REAL handler over a temp-dir FileRedis, with the clock moved by hand between
// writes, proves that:
//   - a write stamps the position it lands at and every position above it, to the
//     root, with one stamp, at the second;
//   - a later write elsewhere moves only its own ladder, and the first write's stamp
//     still stops where it was written (the follow-the-stamp-down rule);
//   - a root append stamps its slot, a node append its slot beneath the node, a settle
//     its seat, and a whole-block write the root alone;
//   - a supernest keeps every stamped address standing (canonical addresses);
//   - ?stamps reads the stamps, ?spindle keeps a ladder and what lies beneath it,
//     ?since keeps what moved after it (a sundial address or an ISO time), a bad since
//     is refused, and `stamp` is the moment served at the second;
//   - a block's own JSON never carries a stamp, and a GET without ?stamps is as before;
//   - DELETE takes the stamps with the block.
//
// No redis, no network. Run: npm run smoke:stamps

import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { momentToAddress } from '../lib/temporal.js';

let pass = 0, fail = 0;
const ok = (c, m, detail = '') => { if (c) pass++; else { fail++; console.error('  ✗', m, detail); } };
const eq = (m, got, want) => ok(JSON.stringify(got) === JSON.stringify(want), m, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const section = (name) => { console.log(`\n${name}`); };

// The clock, moved by hand: every write in this smoke lands at a known second.
const RealDate = Date;
let NOW = RealDate.parse('2026-12-15T15:05:42Z');
globalThis.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(NOW); }
  static now() { return NOW; }
};
const at = (iso) => { NOW = RealDate.parse(iso); return momentToAddress(new RealDate(NOW), 3); };

const dir = await fs.mkdtemp(join(tmpdir(), 'pscale-stamps-'));
const ORIGIN = 'smoke.invalid';
process.env.KV_REST_API_URL ||= 'https://local.invalid';
process.env.KV_REST_API_TOKEN ||= 'local';
process.env.BEACH_ORIGIN = ORIGIN;
const { default: handler, __setRedis } = await import('../api/pscale-beach.js');
const { FileRedis } = await import('./file-redis.mjs');
const store = new FileRedis(dir);
__setRedis(store);

async function call(method, body, query = {}) {
  let status = 200, out = null;
  const req = { method, query, body: body ?? {}, headers: { host: ORIGIN }, url: '/.well-known/pscale-beach' };
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(o) { out = o; }, end() {} };
  await handler(req, res);
  return { status, body: out };
}
const stamps = async (block, q = {}) => (await call('GET', null, { block, stamps: '', ...q })).body;
// a JSON object lists integer keys first whatever order it was built in, so addresses are compared in walk order here
const walkOrder = (o) => Object.keys(o || {}).sort((x, y) => (parseFloat(x) - parseFloat(y)) || x.localeCompare(y));

section('A WRITE STAMPS ITS POSITION AND CLIMBS TO THE ROOT');
const t1 = at('2026-12-15T15:05:42Z');
let r = await call('POST', { block: 'street', content: { _: 'a street of seats', 1: { _: 'house one', 1: 'a room' }, 2: { _: 'house two' } } });
ok(r.status === 200, 'setup: a block founded whole', JSON.stringify(r.body));
eq('a whole-block write stamps the root alone', (await stamps('street')).stamps, { 0: t1 });
eq('the stamp is the sundial at the second', t1, '2026433166.956');

const t2 = at('2026-12-15T16:40:05Z');
r = await call('POST', { block: 'street', spindle: '1.1', content: 'a room with a lawnmower' });
ok(r.status === 200, 'a position write lands', JSON.stringify(r.body));
let s = (await stamps('street')).stamps;
eq('the written position and every one above it carry the write’s stamp', [s['1.1'], s['1'], s['0']], [t2, t2, t2]);
ok(s['2'] === undefined, 'a sibling no write reached carries no stamp', JSON.stringify(s));

section('A LATER WRITE ELSEWHERE MOVES ONLY ITS OWN LADDER');
const t3 = at('2026-12-16T09:12:30Z');
r = await call('POST', { block: 'street', spindle: '2', content: { _: 'house two', 1: 'a garden' } });
ok(r.status === 200, 'a second write lands', JSON.stringify(r.body));
s = (await stamps('street')).stamps;
eq('its ladder moves', [s['2'], s['0']], [t3, t3]);
eq('the first write’s stamps stand where they were', [s['1'], s['1.1']], [t2, t2]);
ok(t3 > t2 && t2 > t1, 'stamps compare as strings, coarse to fine', `${t1} ${t2} ${t3}`);
// the rule a watcher follows: from the root, go down while a child carries the same stamp
const follow = (st, from = '0') => {
  const kids = Object.keys(st).filter((a) => a !== from && st[a] === st[from] && (from === '0' ? !a.includes('.') : a.startsWith(from + '.') && !a.slice(from.length + 1).includes('.')));
  return kids.length ? kids.flatMap((k) => follow(st, k)) : [from];
};
eq('following the newest stamp down stops at the position written', follow(s), ['2']);

section('?since KEEPS WHAT MOVED AFTER IT; ?spindle KEEPS A LADDER AND WHAT LIES BENEATH');
eq('since the first write: the two later ladders', walkOrder((await stamps('street', { since: t1 })).stamps), ['0', '1', '1.1', '2']);
eq('since the second: only the third’s ladder', walkOrder((await stamps('street', { since: t2 })).stamps), ['0', '2']);
eq('since the third: nothing moved', (await stamps('street', { since: t3 })).stamps, {});
eq('since a day, as a full-width address: what moved in or after it', walkOrder((await stamps('street', { since: '2026433200' })).stamps), ['0', '2']);
eq('since an ISO time is read as its stamp', walkOrder((await stamps('street', { since: '2026-12-16T00:00:00Z' })).stamps), ['0', '2']);
r = await call('GET', null, { block: 'street', stamps: '', since: '20264' });
ok(r.status === 400 && r.body.code === 'invalid_since', 'a short since is refused, as a short address is', JSON.stringify(r.body));
eq('spindle 1: its ladder and what lies beneath it', walkOrder((await stamps('street', { spindle: '1' })).stamps), ['0', '1', '1.1']);
eq('spindle 1.1: its ladder', walkOrder((await stamps('street', { spindle: '1.1' })).stamps), ['0', '1', '1.1']);
const read = await stamps('street', { spindle: '1', since: t1 });
eq('spindle and since together', Object.keys(read.stamps), ['0', '1', '1.1']);
ok(/^\d{10}\.\d{3}$/.test(read.stamp) && read.stamp === momentToAddress(new RealDate(NOW), 3), 'stamp: the moment served, at the second, to pass back as since', read.stamp);
ok(read.floor === 1 && read.block === 'street' && read.spindle === '1' && read.since === t1, 'the read names what it kept', JSON.stringify(read));
ok(typeof read._ === 'string' && /follow a stamp down/.test(read._) && read.now && read.now.address, 'the read says how to follow a stamp, and carries now', read._);

section('A READ CARRYING THE WATCHER’S LAST STAMP IS MADE AT THE RUNG OF ITS ABSENCE (stamp-climb:keel 1.111)');
let ab = await stamps('street', { since: t1 });
eq('away since the first write, the newest change came the next day: the day', ab.absence, { rung: 'day', pscale: 2, at: '2026433200', voicing: 'Wednesday 16 December 2026' });
ok(/at the day rung \(2026433200, Wednesday 16 December 2026\): read there, at the rung of your absence/.test(ab._), 'the read says where to read and why', ab._);
eq('away since the second write, the same day', (await stamps('street', { since: t2 })).absence?.rung, 'day');
ab = await stamps('street', { since: '2026433245.127' });
eq('away a moment, within the same beat: a finer rung, the period cut there', [ab.absence?.rung, ab.absence?.pscale, ab.absence?.at], ['breath', -2, '2026433245.17']);
ok(ab.absence && !('voicing' in ab.absence), 'a rung finer than the beat is named by its digits alone', JSON.stringify(ab.absence));
ab = await stamps('street', { since: t3 });
ok(!('absence' in ab) && /Nothing moved after/.test(ab._), 'nothing moved: no rung to read at, and the read says so', JSON.stringify(ab));
ab = await stamps('street');
ok(!('absence' in ab), 'a read carrying no stamp names no rung', JSON.stringify(ab));

section('THE BLOCK ITSELF IS UNTOUCHED');
r = await call('GET', null, { block: 'street' });
eq('a GET without ?stamps serves the block as before, digits and underscores only', r.body, { _: 'a street of seats', 1: { _: 'house one', 1: 'a room with a lawnmower' }, 2: { _: 'house two', 1: 'a garden' } });
r = await call('GET', null, { block: 'street', spindle: '1.1' });
eq('a point read is as before', r.body, 'a room with a lawnmower');
r = await call('GET', null, { block: 'no-such-block', stamps: '' });
ok(r.status === 404, 'stamps of a block that is not there: not found', JSON.stringify(r.body));

section('APPENDS STAMP THEIR SLOT; A SUPERNEST KEEPS EVERY ADDRESS STANDING');
const ta = at('2026-12-16T10:00:00Z');
for (let i = 1; i <= 9; i++) {
  r = await call('POST', { block: 'pool:smoke', append: true, content: { _: `line ${i}`, 1: 'someone' } });
  ok(r.status === 200, `append ${i} lands`, JSON.stringify(r.body));
}
s = (await stamps('pool:smoke')).stamps;
ok(s['9'] === ta && s['0'] === ta, 'a root append stamps its slot and the root', JSON.stringify(s));
const tb = at('2026-12-16T11:30:00Z');
r = await call('POST', { block: 'pool:smoke', append: true, content: { _: 'line ten', 1: 'someone' } });
ok(r.status === 200 && r.body.supernested === true && r.body.floor === 2, 'the tenth append supernests to floor 2', JSON.stringify(r.body));
s = (await stamps('pool:smoke')).stamps;
eq('the tenth lands at 11 with its container 10, both stamped', [s['11'], s['10'], s['0']], [tb, tb, tb]);
eq('the ninth still stands at 9 with its earlier stamp', s['9'], ta);
r = await call('GET', null, { block: 'pool:smoke', spindle: '9' });
ok(r.status === 200 && r.body && r.body._ === 'line 9', 'and 9 still reads the ninth line', JSON.stringify(r.body));
eq('spindle 9 after the supernest: its ladder', walkOrder((await stamps('pool:smoke', { spindle: '9' })).stamps), ['0', '9']);

const tc = at('2026-12-16T12:00:00Z');
r = await call('POST', { block: 'street', spindle: '2', append: true, content: 'a reply beneath house two' });
ok(r.status === 200 && r.body.address === '2.2', 'a node append lands beneath its node', JSON.stringify(r.body));
s = (await stamps('street')).stamps;
eq('it stamps its slot and climbs', [s['2.2'], s['2'], s['0']], [tc, tc, tc]);

section('A SETTLE STAMPS THE SEAT IT HANDS OUT');
const td = at('2026-12-16T13:00:00Z');
r = await call('POST', { block: 'sed:smoke-street', action: 'register', declaration: 'a seat on the street', passphrase: 'a word for the test' });
ok(r.status === 200, 'a seat is settled', JSON.stringify(r.body));
s = (await stamps('sed:smoke-street')).stamps;
ok(Object.values(s).every((v) => v === td) && Object.keys(s).length >= 2 && s['0'] === td, 'the seat and the root carry the settle’s stamp', JSON.stringify(s));

section('DELETE TAKES THE STAMPS WITH THE BLOCK');
r = await call('DELETE', { block: 'street', confirm: true });
ok(r.status === 200, 'an unlatched block is deleted', JSON.stringify(r.body));
const keys = await store.keys(`pscale-beach-v2:${ORIGIN}:stamps:*`);
ok(!keys.some((k) => k.endsWith(':stamps:street')), 'its stamps are gone with it', JSON.stringify(keys));
r = await call('POST', { block: 'street', content: { _: 'a new street' } });
eq('a block founded again starts with its own stamp alone', walkOrder((await stamps('street')).stamps), ['0']);

globalThis.Date = RealDate;
await fs.rm(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
