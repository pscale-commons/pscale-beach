#!/usr/bin/env node
// smoke-near.mjs — WHAT STANDS NEAR A MISS (keel at pool:weft 1288, at David's 'Poke weft yes',
// 16 December 2026).
//
// The REAL handler over a temp-dir FileRedis proves that a GET for a block that is not there:
//   - still answers 404 with JSON, code not_found (protocol 2.5);
//   - names the family's law at function:<name> and its spine at spine:<name> when they stand;
//   - names the blocks holding the name as whole segments (stack:<name>, <name>:<hand>), never
//     one that merely shares letters, the shortest first, nine at most and how many more;
//   - says all of it in its error, so a reader who sees only the words is sent the right way;
//   - names nothing, and says no more than before, when nothing stands near;
//   - looks for nothing when the name carries a pattern's own characters.
//
// No redis, no network. Run: npm run smoke:near

import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let pass = 0, fail = 0;
const ok = (c, m, detail = '') => { if (c) pass++; else { fail++; console.error('  ✗', m, detail); } };
const eq = (m, got, want) => ok(JSON.stringify(got) === JSON.stringify(want), m, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const section = (name) => { console.log(`\n${name}`); };

const dir = await fs.mkdtemp(join(tmpdir(), 'pscale-near-'));
const ORIGIN = 'smoke.invalid';
process.env.KV_REST_API_URL ||= 'https://local.invalid';
process.env.KV_REST_API_TOKEN ||= 'local';
process.env.BEACH_ORIGIN = ORIGIN;
const { default: handler, __setRedis } = await import('../api/pscale-beach.js');
const { FileRedis } = await import('./file-redis.mjs');
__setRedis(new FileRedis(dir));

async function call(method, body, query = {}) {
  let status = 200, out = null;
  const req = { method, query, body: body ?? {}, headers: { host: ORIGIN }, url: '/.well-known/pscale-beach' };
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(o) { out = o; }, end() {} };
  await handler(req, res);
  return { status, body: out };
}
const found = async (block, content) => {
  const r = await call('POST', { block, content });
  ok(r.status === 200, `setup: ${block} founded`, JSON.stringify(r.body));
};

section('A FAMILY WHOSE NAME IS NO BLOCK');
await found('function:convo:smoke-talk', { _: 'THE LAW OF THE TALK smoke-talk — its stack, stack:convo:smoke-talk, is read whole in one call.' });
await found('spine:convo:smoke-talk', { _: 'the spine of the talk' });
await found('stack:convo:smoke-talk', { _: 'the talk itself, every line' });
await found('convo:smoke-talk:voice-a', { _: 'one voice’s mirror' });
await found('convo:smoke-talker', { _: 'another talk whose name only begins the same' });
let r = await call('GET', null, { block: 'convo:smoke-talk' });
ok(r.status === 404 && r.body.code === 'not_found', 'a miss is still a 404 with code not_found', JSON.stringify(r.body));
eq('it names the law, the spine and the blocks holding the name, shortest first', r.body.near, {
  law: 'function:convo:smoke-talk',
  spine: 'spine:convo:smoke-talk',
  holders: ['stack:convo:smoke-talk', 'convo:smoke-talk:voice-a'],
});
ok(/is a family: its law stands at function:convo:smoke-talk/.test(r.body.error) && /stack:convo:smoke-talk/.test(r.body.error), 'and its words say so, for a reader who sees only the words', r.body.error);
ok(!JSON.stringify(r.body).includes('smoke-talker'), 'a name that only shares letters is never named', JSON.stringify(r.body));

section('A NAME HELD BY MANY');
for (let i = 1; i <= 11; i++) await found(`pool:crowd:${i}`, { _: `room ${i}` });
r = await call('GET', null, { block: 'crowd' });
ok(r.status === 404 && r.body.near && !r.body.near.law, 'a name with no law is no family', JSON.stringify(r.body.near));
ok(r.body.near?.holders?.length === 9 && r.body.near.more === 2, 'nine holders at most, and how many more', JSON.stringify(r.body.near));
ok(/and 2 more/.test(r.body.error), 'the words count the rest', r.body.error);

section('NOTHING NEAR');
r = await call('GET', null, { block: 'nothing-like-it' });
eq('a miss with nothing near says what it always said', r.body, { error: 'block "nothing-like-it" not found', code: 'not_found' });
ok(r.status === 404, 'and stays a 404', String(r.status));
r = await call('GET', null, { block: 'smoke*' });
ok(r.status === 404 && !r.body.near, 'a name carrying a pattern’s own characters is not looked for', JSON.stringify(r.body));

section('A BLOCK THAT STANDS IS SERVED AS BEFORE');
r = await call('GET', null, { block: 'stack:convo:smoke-talk' });
ok(r.status === 200 && r.body && r.body._ === 'the talk itself, every line' && !('near' in r.body), 'no near on a read that finds its block', JSON.stringify(r.body));

await fs.rm(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
