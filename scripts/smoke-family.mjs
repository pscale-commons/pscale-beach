#!/usr/bin/env node
// smoke-family.mjs — ?family=<name>, a family's part of the index, end to end
// against a freshly-spawned local-beach. Self-contained: spawns its own beach.
//
//   node scripts/smoke-family.mjs
//
// Proves: a family's own mirrors, fold, spine, law and room are listed with
// their stamps, and nothing else (a family whose name begins the same, a block
// deeper than a mirror, an archive that holds the name); a write moves its own
// stamp alone; a wiped block goes; what it says of each block is what the whole
// index says; a name that is no family's is refused; a world answers for itself;
// the plain index is unchanged.

import http from 'node:http';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = 8816;
const base = 'base.test';
const beachScript = fileURLToPath(new URL('./local-beach.mjs', import.meta.url));

function req(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, method, path,
      headers: { Host: base, 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
    }, (resp) => {
      let b = '';
      resp.on('data', (c) => (b += c));
      resp.on('end', () => resolve({ status: resp.statusCode, body: b ? JSON.parse(b) : null }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const W = '/.well-known/pscale-beach';
const write = (block, val, world = '') => req('POST', `${world ? `/w/${world}` : ''}${W}?block=${encodeURIComponent(block)}`, { spindle: '', content: { _: val }, confirm: true });
const family = async (name, world = '') => (await req('GET', `${world ? `/w/${world}` : ''}${W}?family=${encodeURIComponent(name)}`));
const tick = () => new Promise((r) => setTimeout(r, 15));

let fails = 0;
const ok = (c, m) => { console.log((c ? '  ok   ' : '  FAIL ') + m); if (!c) fails++; };

async function ready() {
  for (let i = 0; i < 60; i++) {
    try { const r = await req('GET', W); if (r.status < 500) return true; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const dir = await fs.mkdtemp(join(os.tmpdir(), 'family-'));
const beach = spawn('node', [beachScript, '--dir', dir, '--port', String(port), '--origin', base], { stdio: ['ignore', 'ignore', 'ignore'] });
try {
  if (!await ready()) { console.error('local-beach did not start'); process.exit(2); }

  const none = await family('tai-chi');
  ok(none.status === 200 && none.body.family === 'tai-chi' && none.body.blocks.length === 0, 'a family nobody has founded is an empty list, not an error');

  for (const n of ['spine:tai-chi', 'function:tai-chi', 'pool:tai-chi', 'tai-chi:ann', 'tai-chi:Bo_2']) await write(n, n);
  for (const n of ['tai-chi-two:ann', 'tai-chi:ann:deeper', 'archive:tai-chi:2026-12-28', 'other:ann', 'tai:chi']) await write(n, n);
  await tick();
  const one = (await family('tai-chi')).body;
  ok(one.blocks.join() === ['function:tai-chi', 'pool:tai-chi', 'spine:tai-chi', 'tai-chi:Bo_2', 'tai-chi:ann'].join(), `its own blocks and no other's (got ${one.blocks})`);
  ok(one.blocks.every((n) => isFinite(Date.parse(one.touched[n])) && isFinite(Date.parse(one.born[n]))), 'each with when it changed and when it came');
  ok(!!one.now && one.origin === base && typeof one._ === 'string', 'the answer is an envelope: _, origin, family, blocks, touched, born, now');

  const all = (await req('GET', W)).body;
  ok(one.blocks.every((n) => all.blocks.includes(n) && all.touched[n] === one.touched[n] && all.born[n] === one.born[n]), 'what it says of each is what the whole index says');
  ok(all.family === undefined && all.blocks.length === 10, 'the plain index is unchanged, and a reader tells the two apart by family');

  await tick(); await write('tai-chi:ann', 'she changes it'); await tick();
  const two = (await family('tai-chi')).body;
  ok(two.touched['tai-chi:ann'] > one.touched['tai-chi:ann'] && two.born['tai-chi:ann'] === one.born['tai-chi:ann'], 'a write moves its own stamp');
  ok(one.blocks.filter((n) => n !== 'tai-chi:ann').every((n) => two.touched[n] === one.touched[n]), 'and no other');

  await write('tai-chi', 'a fold kept for everyone');
  ok((await family('tai-chi')).body.blocks.includes('tai-chi'), 'the fold is listed once one stands');
  await req('DELETE', `${W}?block=${encodeURIComponent('tai-chi:Bo_2')}`, { confirm: true });
  const three = (await family('tai-chi')).body;
  ok(!three.blocks.includes('tai-chi:Bo_2') && three.touched['tai-chi:Bo_2'] === undefined, 'a block wiped is gone');

  for (const bad of ['*', 'tai chi', 'a:b', '../x', 'x'.repeat(65)]) ok((await family(bad)).status === 400, `"${bad.slice(0, 12)}" is no family's name`);

  await write('tai-chi:cy', 'in a world of its own', 'alpha');
  ok((await family('tai-chi', 'alpha')).body.blocks.join() === 'tai-chi:cy' && !(await family('tai-chi')).body.blocks.includes('tai-chi:cy'), 'a world answers for itself');
} finally {
  beach.kill();
  await fs.rm(dir, { recursive: true, force: true });
}

console.log(fails ? `\n${fails} FAILED` : '\nall ok');
process.exit(fails ? 1 : 0);
