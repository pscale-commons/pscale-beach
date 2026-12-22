#!/usr/bin/env node
// smoke-race.mjs — writes that arrive together at one block are all kept (22 Dec 2026, lane peloton.1).
// A write reads a block, sets its position and saves the block whole; before the handler held each block's writes
// under the lock its appends take, eight players writing their own slots of one room's liquid at once each got a 200
// and one or two of the eight were kept. Against a running beach (the local-beach rig by default):
//   BEACH_URL=http://localhost:8787 node scripts/smoke-race.mjs
const BEACH = (process.env.BEACH_URL || 'http://localhost:8787').replace(/\/+$/, '') + '/.well-known/pscale-beach';
let passed = 0, failed = 0;
const check = (label, ok, detail) => { ok ? passed++ : failed++; console.log(`  ${ok ? '✓' : '✗'} ${label}` + (ok || detail === undefined ? '' : `\n      ${JSON.stringify(detail)}`)); };
const post = (body) => fetch(BEACH, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const get = (block) => fetch(`${BEACH}?block=${encodeURIComponent(block)}`, { headers: { Accept: 'application/json' } }).then((r) => (r.ok ? r.json() : null));
const entry = (text, name) => ({ _: text, 1: name, 3: new Date().toISOString() });
(async () => {
  console.log(`smoke-race against ${BEACH}`);
  const room = `liquid:pool:race-${Date.now().toString(36)}`;
  for (let s = 1; s <= 9; s++) await post({ block: room, spindle: String(s), content: entry('seed', `p${s}`) });
  for (let round = 1; round <= 3; round++) {
    const answers = await Promise.all(Array.from({ length: 9 }, (_, i) => post({ block: room, spindle: String(i + 1), content: entry(`round ${round}`, `p${i + 1}`) })));
    const b = await get(room), kept = Array.from({ length: 9 }, (_, i) => b && b[String(i + 1)] && b[String(i + 1)]._ === `round ${round}`).filter(Boolean).length;
    check(`round ${round}: nine writes at once to nine slots of one block, every one answered ok and every one kept`, answers.every((a) => a.status === 200) && kept === 9, { answers: answers.map((a) => a.status), kept });
  }
  // each writer three times as fast as it can, all at once: every slot ends at its writer's last
  await Promise.all(Array.from({ length: 9 }, async (_, i) => { for (let k = 1; k <= 3; k++) await post({ block: room, spindle: String(i + 1), content: entry(`burst ${k}`, `p${i + 1}`) }); }));
  const after = await get(room);
  check('nine writers writing three times over at once: every slot holds its writer\'s last', Array.from({ length: 9 }, (_, i) => after[String(i + 1)] && after[String(i + 1)]._ === 'burst 3').every(Boolean), after && Object.keys(after).map((k) => k + ':' + (after[k] && after[k]._)));
  // appends and writes to one block at once: the appends all land, the writes all kept
  const pool = `pool:race-${Date.now().toString(36)}`;
  await post({ block: pool, spindle: '1', content: entry('a line to write over', 'w') });
  const mixed = await Promise.all([
    ...Array.from({ length: 6 }, (_, i) => post({ block: pool, append: true, content: entry(`append ${i}`, `a${i}`) })),
    ...Array.from({ length: 3 }, (_, i) => post({ block: pool, spindle: '1', content: entry(`write ${i}`, 'w') })),
  ]);
  const p = await get(pool), texts = JSON.stringify(p);
  check('six appends and three writes at once to one block: every append lands and the line written stands', mixed.every((a) => a.status === 200) && Array.from({ length: 6 }, (_, i) => texts.includes(`"append ${i}"`)).every(Boolean) && /"write \d"/.test(texts), { answers: mixed.map((a) => a.status), block: p });
  console.log(`\nsmoke:race — ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
