// The beach's voice (button/voice.js) on a plain page, as a page that takes words would use it.
//
// With no beach button the page's own text entry speaks: the name the page passes, and the key the
// browser keeps or asks for once. Turned on, the button stands on the page and the same call goes
// through it, and the person's choice is kept in their own settings on the beach (settings:<handle>
// 9.1), so another device that knows their name shows it too. A mock beach holds the blocks and
// refuses a wrong key, and a name with a passport takes only the passport's key (handle_bound). A mirror is
// founded at its family's floor (a family on the clock: ten deep, so a day's line lands under the day's
// digits; the arcade's step 1), and a newcomer is given a name and a key in one tap (propose, enter, made,
// known; the arcade's step 2, moved here from the premiere page), the key three digits and two words of the list (David,
// 1 December 2026), and the name made theirs in one more (claim: passport:<name> founded under the key this device keeps,
// never asked for; a claimed name and a name with no key here refused, nothing written). A family whose law names its colour (a line of
// function:<field> opening SEALED IN colour:<name>, as the connector reads it; bsp-mcp #640) is sealed in it with no
// gray passed: a holder's say with their own copy, anyone else's as a letter, a keep's every line, through the page's
// own text entry and through the button alike; gray: false writes open, and a law naming a colour that stands nowhere
// writes nothing, asks for no key, and says why.
//
// Runs offline in headless Chromium (Playwright). CommonJS (.cjs), as this package is ESM:
//   NODE_PATH=$(npm root -g) npm run smoke:voice
const http = require('http');
const fs = require('fs');
const path = require('path');
let chromium;
try { ({ chromium } = require('playwright')); }
catch (e) { console.error('smoke:voice needs Playwright — npm i -g playwright && npx playwright install chromium, then NODE_PATH=$(npm root -g) npm run smoke:voice'); process.exit(2); }

const ROOT = path.resolve(__dirname, '..');
const SITE = 8775, BEACH = 8776;
const VOICE = `http://127.0.0.1:${SITE}/button/voice.js`;
const SECRET = 'correct horse battery';
const READING = 'The Walkman, on the bus to school.';

let pass = true;
const check = (label, ok, detail) => {
  if (!ok) pass = false;
  console.log(`  ${ok ? '✓' : '✗'} ${label}` + (ok || detail === undefined ? '' : `\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`));
};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// a page that takes words, as an o-page would: it carries the voice and nothing else of the beach's
const page = (extra) => `<!doctype html><html><head><meta charset="utf-8"><title>a page that takes words</title></head>
<body${extra || ''}><h1>Readings</h1>
<script src="${VOICE}" data-beach="http://127.0.0.1:${BEACH}"></script>
<script>window.__turns = []; beachVoice.onButton(function (on) { __turns.push(on); });</script></body></html>`;
function site(req, res) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__test/page.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page()); }
  if (url.pathname === '/__test/off.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page(' data-beach-button="off"')); }
  if (url.pathname === '/__test/framer.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<!doctype html><iframe id="f" src="/__test/page.html" style="width:600px;height:400px"></iframe>`); }
  const file = path.join(ROOT, url.pathname);
  if (!url.pathname.startsWith('/button/') || !file.startsWith(path.join(ROOT, 'button')) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  let body = fs.readFileSync(file, 'utf8');
  // test only: let the frame reach the mock beach (the published CSP names only the real one)
  if (url.pathname.endsWith('frame.html')) body = body.replace('https://api.anthropic.com;', `https://api.anthropic.com http://127.0.0.1:${BEACH};`);
  res.writeHead(200, { 'content-type': { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }[path.extname(file)] || 'text/plain' });
  res.end(body);
}

// ── the mock beach ──
const BLOCKS = {}, LOCKS = {};
const log = [];
// the floor is the depth of a block's own underscore chain, as the handler reads it (floorDepth)
function floorOf(b) { let d = 0; while (b && typeof b === 'object' && '_' in b) { d++; b = b._; if (typeof b === 'string') return d; } return d; }
const nested = (line, floor) => { let n = line; for (let i = 0; i < floor; i++) n = { _: n }; return n; };
function seed() {
  Object.keys(BLOCKS).forEach((k) => { delete BLOCKS[k]; delete LOCKS[k]; });
  BLOCKS['passport:tester'] = { _: 'tester — a person testing the voice' }; LOCKS['passport:tester'] = SECRET;
  BLOCKS['spine:reflexive-reading'] = { _: 'Reading this reflexively.', 1: { _: 'Most charts ask you to take in information…' } };
  BLOCKS['spine:clock'] = nested('A family on the clock.', 10);          // floor 10: the sundial's day is 2026414500
  BLOCKS['spine:table'] = nested('A floor-3 tabletop world.', 3);         // floor 3: a stop is 311
  // A LAW NAMES ITS COLOUR (bsp-mcp #640): where a line of function:<field> opens SEALED IN colour:<name> — at a digit
  // (function:admin 7), a digit's own underscore, or the root, a supernested one too — and nowhere else
  BLOCKS['spine:sealed'] = nested('A family its law seals.', 1);
  BLOCKS['function:sealed'] = { _: 'THE SEALED FAMILY — its law, as function:admin is one.', 7: 'SEALED IN colour:test — every line said in this family is sealed in its colour by default.' };
  BLOCKS['spine:under'] = nested('A family whose law names its colour at a digit’s own underscore.', 1);
  BLOCKS['function:under'] = { _: 'the law', 3: { _: 'Sealed in colour:test, in any case', 1: 'beneath' } };
  BLOCKS['spine:passing'] = nested('A family whose law only mentions a colour.', 1);
  BLOCKS['function:passing'] = { _: 'a law whose lines are sealed in colour:test, said in passing', 1: { _: 'a branch', 1: 'SEALED IN colour:test — two digits down names nothing' } };
  BLOCKS['spine:nowhere'] = nested('A family whose law names a colour never founded.', 1);
  BLOCKS['function:nowhere'] = { _: { _: 'SEALED IN colour:nowhere — the wrapped root names a colour that stands nowhere' } };
  log.length = 0;
}
// a point-write as the handler makes it: trailing zeros are floor padding, an interior 0 steps into the underscore
function setAt(tree, spindle, value) {
  const p = String(spindle).replace('.', '').replace(/0+$/, '').split('').map((d) => (d === '0' ? '_' : d));
  let n = tree;
  p.slice(0, -1).forEach((d) => { if (typeof n[d] === 'string') n[d] = { _: n[d] }; else if (!n[d] || typeof n[d] !== 'object') n[d] = {}; n = n[d]; });
  const last = p[p.length - 1];
  if (n[last] && typeof n[last] === 'object' && (value === null || typeof value !== 'object')) n[last]._ = value; else n[last] = value;
}
function beach(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('access-control-allow-headers', 'Content-Type, Accept');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x'), body = raw ? JSON.parse(raw) : {};
    const name = url.searchParams.get('block') || body.block;
    const say = (status, d) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
    log.push({ method: req.method, block: name, body });
    if (req.method === 'GET' && !name) return say(200, { blocks: Object.keys(BLOCKS) });
    if (req.method === 'GET') {
      const b = BLOCKS[name];
      if (!b) return say(404, { error: 'not found', code: 'not_found' });
      return say(200, url.searchParams.has('pscale') ? { floor: floorOf(b), shape: 'disc', entries: [] } : b);
    }
    // a block named for a handle with a passport takes only the passport's key
    const hand = /:([^:]+)$/.exec(name || ''), bound = hand && BLOCKS['passport:' + hand[1]] && name !== 'passport:' + hand[1] ? LOCKS['passport:' + hand[1]] : null;
    if (req.method === 'DELETE') {
      if (!BLOCKS[name]) return say(404, { error: 'not found', code: 'not_found' });
      if (body.secret !== LOCKS[name]) return say(403, { error: 'secret does not match', code: 'lock_required' });
      delete BLOCKS[name]; delete LOCKS[name]; return say(200, { ok: true });
    }
    if (!BLOCKS[name]) {
      if (body.spindle) return say(404, { error: 'not found', code: 'not_found' });
      if (bound && (body.secret !== bound || body.new_lock !== bound)) return say(403, { error: 'this name has a passport; prove its key', code: 'handle_bound' });
      BLOCKS[name] = body.content; if (body.new_lock) LOCKS[name] = body.new_lock;
      return say(200, { ok: true, born: true });
    }
    if (LOCKS[name] && body.secret !== LOCKS[name]) return say(403, { error: 'secret does not match', code: 'lock_required' });
    if (body.spindle) { setAt(BLOCKS[name], body.spindle, body.content); return say(200, { ok: true }); }
    if (body.confirm !== true) return say(400, { error: 'whole-block replace requires {confirm: true}', code: 'confirm_required' });
    BLOCKS[name] = body.content; return say(200, { ok: true });
  });
}
const listen = (fn, port) => new Promise((ok) => { const s = http.createServer(fn); s.listen(port, () => ok(s)); });
const writes = (block) => log.filter((x) => x.method !== 'GET' && (!block || x.block === block));

(async () => {
  const servers = [await listen(site, SITE), await listen(beach, BEACH)];
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const errors = [], asked = [];
  async function device(store) {
    const context = await browser.newContext({ viewport: { width: 1000, height: 760 } });
    context.setDefaultTimeout(15000);
    const p = await context.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', async (d) => { asked.push(d.message()); const a = (p.__answers || []).shift(); if (a == null) await d.dismiss(); else await d.accept(a); });
    await p.goto(`http://localhost:${SITE}/__test/page.html`);
    if (store) { await p.evaluate((s) => Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, v)), store); await p.reload(); }
    return { context, p };
  }
  const up = (p) => p.evaluate(() => beachVoice.button.shown());
  async function until(p, want, ms = 5000) { for (let t = 0; t < ms && (await up(p)) !== want; t += 100) await sleep(100); return (await up(p)) === want; }
  seed();

  console.log('\nno button: the page\'s own text entry speaks');
  let { context, p } = await device();
  await sleep(800);
  check('a page carrying the voice shows no button until the person turns it on', !(await up(p)) && (await p.locator('iframe[title="beach button"]').count()) === 0);
  let r = await p.evaluate(() => beachVoice.say({ field: 'reflexive-reading', at: '1.2', text: 'no name given' }));
  check('with no name, nothing is written and the page is told to ask for one', !r.ok && r.needName && writes().length === 0, r);
  r = await p.evaluate(() => beachVoice.say({ field: 'no-such-family', at: '1', text: 'hello', name: 'tester' }));
  check('a family that does not stand is refused before anyone is asked for a key', !r.ok && /no family called no-such-family/.test(r.error) && asked.length === 0 && writes().length === 0, r);
  p.__answers = ['a wrong key', SECRET];
  asked.length = 0;
  r = await p.evaluate((t) => beachVoice.say({ field: 'reflexive-reading', at: '1.2', text: t, name: 'tester' }), READING);
  let m = BLOCKS['reflexive-reading:tester'];
  check('the first reading asks for the key in the browser\'s own prompt, and again when the beach refuses it', asked.length === 2 && /locked to you/.test(asked[0]) && /passport/.test(asked[1]), asked);
  check('…founds the mirror under the passport\'s key, and the reading stands at its address', r.ok && r.name === 'tester' && LOCKS['reflexive-reading:tester'] === SECRET && m && m['1']['2'] === READING, { r, m });
  const kept = await p.evaluate(() => [localStorage.getItem('beach-key:reflexive-reading:tester'), localStorage.getItem('render:who')]);
  check('…the key is kept on this device — wrapped, never plain — and the name is the one it signs with', /^w1\./.test(kept[0] || '') && !kept[0].includes(SECRET) && kept[1] === 'tester', kept);
  asked.length = 0;
  r = await p.evaluate(() => beachVoice.say({ field: 'reflexive-reading', at: '1.2', text: 'Said again, it replaces.' }));
  check('saying again asks nothing, takes the kept name, and replaces the reading', r.ok && asked.length === 0 && BLOCKS['reflexive-reading:tester']['1']['2'] === 'Said again, it replaces.', r);
  r = await p.evaluate(() => beachVoice.keep({ field: 'clock', content: { 1: 'a whole day' } }));
  check('a family on the clock is never kept whole', !r.ok && /keeps time/.test(r.error), r);

  console.log('\na mirror stands at its family\'s floor');
  asked.length = 0;
  r = await p.evaluate(() => beachVoice.say({ field: 'clock', at: '2026414500', text: 'Monday: the arcade\'s door.' }));
  m = BLOCKS['clock:tester'];
  check('said at a day on the clock, the mirror is founded ten deep, as the spine stands', r.ok && asked.length === 0 && m && floorOf(m) === 10 && LOCKS['clock:tester'] === SECRET, { r, floor: m && floorOf(m) });
  const dayLine = (((((((m['2'] || {})._ || {})['2'] || {})['6'] || {})['4'] || {})['1'] || {})['4'] || {})['5'];
  check('…so the day\'s line stands under the day\'s own digits, 2026414500 read as 2 _ 2 6 4 1 4 5', dayLine === 'Monday: the arcade\'s door.', m);
  let line = m; while (line && typeof line === 'object') line = line._;
  check('…and its opening line, ten underscores down, names whose readings these are', /^MIRROR — tester’s readings on the clock family/.test(line || ''), line);
  r = await p.evaluate(() => beachVoice.keep({ field: 'table', content: { _: 'MIRROR — a table, kept whole.', 3: { 1: { 1: 'the first stop' } } } }));
  m = BLOCKS['table:tester'];
  check('kept whole on a floor-3 family, the mirror stands three deep with its stops at 311', r.ok && m && floorOf(m) === 3 && m['3']['1']['1'] === 'the first stop' && m._._._ === 'MIRROR — tester’s table, kept whole.', m);
  r = await p.evaluate(() => beachVoice.say({ field: 'table', at: '312', text: 'the second stop' }));
  check('…and a later say lands beside them', r.ok && BLOCKS['table:tester']['3']['1']['2'] === 'the second stop', r);
  r = await p.evaluate(() => beachVoice.ask('who came early?'));
  check('a question has nowhere to go without the button, and says so', !r.ok && r.unsupported, r);

  console.log('\na family whose law names its colour (bsp-mcp #640): sealed with no gray passed');
  // THE KEEPER'S DOOR, in the browser: colour:test founded with the beach's own seal — turn 1, one copy sealed to the half
  // tester's word derives (their passport's 9), the public half beside it for letters — as a keeper founds one
  BLOCKS['colour:test'] = await p.evaluate(async (word) => {
    const S = window.beachSeal; await S.ready();
    const K = await S.group.key(), half = S.published(await S.pair(word, 'tester'))['2'];
    return { _: 'colour:test — a readership for this smoke: a line sealed in this colour opens for each holder of a copy below', 1: await S.colour.turn(K, [await S.group.wrap(K, 'tester', half)]) };
  }, SECRET);
  LOCKS['colour:test'] = 'the keeper’s own key';
  asked.length = 0;
  const SEALED = 'A line only the colour’s holders read.';
  r = await p.evaluate((t) => beachVoice.say({ field: 'sealed', at: '1', text: t }), SEALED);
  m = BLOCKS['sealed:tester'];
  const env = m && m['1'];
  check('with no gray, a say into a family whose law names its colour is sealed in it with the holder’s own copy, asking nothing', r.ok && r.sealed === 'colour' && r.turn === '1' && asked.length === 0, r);
  check('…the envelope stands at the address naming its colour and turn, and the mirror carries none of the words', !!env && !!env['9'] && env['9']['1'] === 'colour' && env['9']['2'] === 'colour:test' && env['9']['3'] === '1' && !JSON.stringify(m).includes(SEALED), m);
  check('…its opening line open, as a say founds it', /^MIRROR — tester’s readings on the sealed family/.test(m && m._), m && m._);
  check('…and the holder reads it back', (await p.evaluate((e) => beachVoice.open(e, { name: 'tester' }), env)) === SEALED);
  r = await p.evaluate(() => beachVoice.say({ field: 'sealed', at: '2', text: 'Said open, on purpose.', gray: false }));
  check('gray: false writes the line open', r.ok && !r.sealed && BLOCKS['sealed:tester']['2'] === 'Said open, on purpose.', r);
  r = await p.evaluate(() => beachVoice.say({ field: 'under', at: '1', text: 'Under a digit’s own underscore.' }));
  check('a law naming its colour at a digit’s own underscore seals as well', r.ok && r.sealed === 'colour' && BLOCKS['under:tester']['1']['9']['2'] === 'colour:test', r);
  r = await p.evaluate(() => beachVoice.say({ field: 'passing', at: '1', text: 'Only mentioned in passing.' }));
  check('a law that mentions a colour mid-sentence, or two digits down, names nothing: the line is open', r.ok && !r.sealed && BLOCKS['passing:tester']['1'] === 'Only mentioned in passing.', r);
  r = await p.evaluate(() => beachVoice.say({ field: 'nowhere', at: '1', text: 'This must never land open.', name: 'someone-new' }));
  check('a law naming a colour that stands nowhere writes nothing, asks for no key, and says why', !r.ok && /function:nowhere/.test(r.error) && /colour:nowhere/.test(r.error) && /nothing was written/.test(r.error) &&
    asked.length === 0 && !BLOCKS['nowhere:someone-new'] && writes('nowhere:someone-new').length === 0, r);
  r = await p.evaluate(() => beachVoice.keep({ field: 'nowhere', content: { 1: 'nor this' } }));
  check('…and a keep there writes nothing either', !r.ok && /colour:nowhere/.test(r.error) && !BLOCKS['nowhere:tester'], r);
  r = await p.evaluate(() => beachVoice.keep({ field: 'sealed', content: { _: 'MIRROR — a sealed keep.', 1: 'the first kept line', 3: { _: 'a position’s own line', 1: 'a line beneath it' } } }));
  m = BLOCKS['sealed:tester'];
  check('a keep into the family seals every line where it stands, its opening line open', r.ok && r.sealed === 'colour' && r.turn === '1' && m._ === 'MIRROR — tester’s sealed keep.' &&
    m['1']['9']['2'] === 'colour:test' && m['3']._['9']['2'] === 'colour:test' && m['3']['1']['9']['2'] === 'colour:test' && !/first kept line|own line|beneath it/.test(JSON.stringify(m)), { r, m });
  const opened = await p.evaluate((n) => Promise.all([beachVoice.open(n['1'], { name: 'tester' }), beachVoice.open(n['3'], { name: 'tester' }), beachVoice.open(n['3']['1'], { name: 'tester' })]), m);
  check('…and the holder opens each, the position’s own line one zero deeper', opened.join(' | ') === 'the first kept line | a position’s own line | a line beneath it', opened);
  r = await p.evaluate(() => beachVoice.keep({ field: 'sealed', content: { 1: 'kept open, on purpose' }, gray: false }));
  check('gray: false keeps the mirror open', r.ok && !r.sealed && BLOCKS['sealed:tester']['1'] === 'kept open, on purpose', r);
  const visitor = await device();
  visitor.p.__answers = ['a visitor’s own key'];
  r = await visitor.p.evaluate(() => beachVoice.say({ field: 'sealed', at: '1', text: 'A letter from a visitor.', name: 'visitor' }));
  const letter = BLOCKS['sealed:visitor'] && BLOCKS['sealed:visitor']['1'];
  check('anyone holding no copy writes a letter to the colour', r.ok && r.sealed === 'letter' && r.turn === '1' && !!letter && typeof letter['9']['4'] === 'string' && !JSON.stringify(BLOCKS['sealed:visitor']).includes('A letter from a visitor.'), { r, letter });
  check('…which every holder reads, and its writer cannot', (await p.evaluate((e) => beachVoice.open(e, { name: 'tester' }), letter)) === 'A letter from a visitor.' &&
    (await visitor.p.evaluate((e) => beachVoice.open(e, { name: 'visitor' }), letter)) === null);
  await visitor.context.close();
  asked.length = 0;   // the visitor's key was theirs to give; what follows asks tester nothing

  console.log('\nturned on: the button stands, and the choice is the person\'s');
  r = await p.evaluate(() => beachVoice.button.set(true));
  check('turned on, the button comes onto the page and the page hears it come', await until(p, true) && (await p.evaluate(() => __turns)).join() === 'true');
  const s = BLOCKS['settings:tester'];
  check('…and it is kept in their own settings at 9.1, founded under their key without asking', r.ok && r.kept === 'beach' && s && s['9'] && s['9']['1'] === true &&
    /^SETTINGS — tester/.test(s._) && LOCKS['settings:tester'] === SECRET && asked.length === 0, { r, s });
  r = await p.evaluate(() => beachVoice.set('9.2', 'light'));
  check('another of their settings, the light or the dark, is kept beside it at 9.2, asking nothing', r.ok && r.kept === 'beach' && BLOCKS['settings:tester']['9']['2'] === 'light' && BLOCKS['settings:tester']['9']['1'] === true && asked.length === 0, { r, s: BLOCKS['settings:tester'] });
  r = await p.evaluate(() => beachVoice.set('3.1', 'x'));
  check('…and nothing outside the pages is written by a page', !r.ok && /9\.1 to 9\.9/.test(r.error), r);
  const other = await device({ 'render:who': 'tester' });
  check('another device that knows the name shows the button without being asked', await until(other.p, true));
  check('…and reads their light or dark', (await other.p.evaluate(() => beachVoice.setting('9.2'))) === 'light');
  const frame = other.p.frameLocator('iframe[title="beach button"]');
  const said = other.p.evaluate(() => beachVoice.say({ field: 'reflexive-reading', at: '1.3', text: 'Through the button.' }));
  const unlockOnCard = frame.locator('.card.waiting button', { hasText: 'unlock' });
  await unlockOnCard.waitFor(); await sleep(900);
  const before = writes('reflexive-reading:tester').length;
  check('with the button there, the same call waits for the person in it, and nothing is written yet', before === writes('reflexive-reading:tester').length && (await frame.locator('.card.waiting pre').textContent()) === 'Through the button.');
  const [pop] = await Promise.all([other.context.waitForEvent('page'), unlockOnCard.click()]);
  await pop.waitForLoadState();
  await pop.locator('#h').fill('tester'); await pop.locator('#s').fill(SECRET);
  await Promise.all([pop.waitForEvent('close'), pop.click('#yes').catch(() => {})]);
  const commit = frame.locator('.card.staged button', { hasText: 'commit' });
  await commit.waitFor(); await sleep(900);
  await commit.click();
  r = await said;
  check('…they unlock and commit it there, and it lands in their mirror under their words', r.ok && r.name === 'tester' && BLOCKS['reflexive-reading:tester']['1']['3'] === 'Through the button.', r);
  // the colour the family's law names rides the request, and the frame seals as it seals any coloured line
  const sealedSay = other.p.evaluate(() => beachVoice.say({ field: 'sealed', at: '5', text: 'Through the button, sealed by the law.' }));
  const commitSealed = frame.locator('.card.staged button', { hasText: 'commit' });
  await commitSealed.waitFor(); await sleep(900);
  const sayCard = await frame.locator('.card.staged p').last().textContent();
  await commitSealed.click();
  r = await sealedSay;
  const viaButton = BLOCKS['sealed:tester']['5'];
  check('through the button the law’s colour rides the request: the card says so, and the line lands sealed with the holder’s copy', /sealed in colour:test/.test(sayCard) && r.ok && r.sealed === 'colour' && r.turn === '1' &&
    !!viaButton && viaButton['9']['2'] === 'colour:test' && !JSON.stringify(BLOCKS['sealed:tester']).includes('sealed by the law'), { sayCard, r, viaButton });
  const sealedKeep = other.p.evaluate(() => beachVoice.keep({ field: 'sealed', content: { _: 'MIRROR — a sealed keep, through the button.', 1: 'kept through the button' } }));
  const commitKeep = frame.locator('.card.staged button', { hasText: 'commit' });
  await commitKeep.waitFor(); await sleep(900);
  const keepCard = await frame.locator('.card.staged p').last().textContent();
  await commitKeep.click();
  r = await sealedKeep;
  m = BLOCKS['sealed:tester'];
  check('…a keep through it seals every line, its opening line open, the card saying so and reading a sealed line as one line', /every line sealed in colour:test/.test(keepCard) && /takes away what you said at 5, and changes 1/.test(keepCard) &&
    r.ok && r.sealed === 'colour' && m._ === 'MIRROR — tester’s sealed keep, through the button.' && m['1']['9']['2'] === 'colour:test' && !JSON.stringify(m).includes('kept through the button'), { keepCard, r, m });
  const cards = await frame.locator('.card.staged').count();
  r = await other.p.evaluate(() => beachVoice.say({ field: 'nowhere', at: '1', text: 'Not through the button either.' }));
  check('…and a law naming a colour that stands nowhere is refused before the button is asked anything', !r.ok && /colour:nowhere/.test(r.error) && (await frame.locator('.card.staged').count()) === cards && !BLOCKS['nowhere:tester'], r);
  const off = other.p.evaluate(() => beachVoice.button.set(false));
  const commitOff = frame.locator('.card.staged button', { hasText: 'commit' });
  await commitOff.waitFor(); await sleep(900);
  check('turned off where the button holds them, the change is theirs to commit in it, and the page asks no key', asked.length === 0 &&
    (await frame.locator('.card.staged p').last().textContent()).includes('settings:tester at 9.1'));
  await commitOff.click();
  r = await off;
  check('…committed, it leaves that page, and their settings say so', await until(other.p, false) && r.ok && r.kept === 'beach' && BLOCKS['settings:tester']['9']['1'] === false, r);
  await p.reload();
  await sleep(1200);
  check('…so back on the first device it is off after a reload', !(await up(p)));
  await other.context.close();

  console.log('\nwhere the button never stands');
  const nameless = await device();
  r = await nameless.p.evaluate(() => beachVoice.button.set(true));
  check('a device that knows no name keeps the choice for itself, and writes nothing', await until(nameless.p, true) && r.kept === 'device' && writes('settings:').length === 0);
  await nameless.p.goto(`http://localhost:${SITE}/__test/off.html`); await sleep(1200);
  check('a page whose corner is taken (data-beach-button="off") never shows it', !(await up(nameless.p)) && (await nameless.p.locator('iframe').count()) === 0);
  await nameless.p.goto(`http://localhost:${SITE}/__test/framer.html`); await sleep(1500);
  const inner = nameless.p.frames().find((f) => f.url().endsWith('/__test/page.html'));
  check('…nor a page in a frame, whose owner has its own', !!inner && (await inner.evaluate(() => document.querySelectorAll('iframe').length)) === 0);
  await nameless.context.close();

  console.log('\na newcomer: a name proposed, a key made here, said once at the end');
  const fresh = await device();
  asked.length = 0;
  const proposed = await fresh.p.evaluate(() => beachVoice.propose());
  check('a device that knows no name is proposed a starling and four digits no block on the beach is named for', /^starling-\d{4}$/.test(proposed) && !Object.keys(BLOCKS).some((b) => b.endsWith(':' + proposed)), proposed);
  check('…the same one while it stands free', (await fresh.p.evaluate(() => beachVoice.propose())) === proposed);
  let kn = await fresh.p.evaluate((h) => Promise.all([beachVoice.known('tester'), beachVoice.known(h), beachVoice.known('nobody-yet')]), proposed);
  check('known says what the beach has under a name: a passport, blocks, or nothing', kn.join() === 'passport,,', kn);
  BLOCKS['reflexive-reading:' + proposed] = { _: 'taken since it was proposed' };   // someone else took it first
  r = await fresh.p.evaluate(() => beachVoice.enter({ field: 'reflexive-reading', intro: 'MIRROR — a premiere of reflexive-reading, first seen today.' }));
  const bornAs = r.name, bornBlock = 'reflexive-reading:' + bornAs;
  check('one tap with no name: a proposed name taken since is passed over for another, without asking', r.ok && r.born && r.made && bornAs !== proposed && /^starling-\d{4}$/.test(bornAs) && asked.length === 0, r);
  const madeKey = LOCKS[bornBlock], keptMade = await fresh.p.evaluate((b) => localStorage.getItem('beach-key:' + b), bornBlock);
  const listed = await fresh.p.evaluate((k) => String(k).split('-').slice(1).every((w) => (window.beachWords || []).indexOf(w) >= 0), madeKey);
  check('…the mirror is founded under a key made here, three digits and two words of the list (David, 1 December 2026), kept where the voice looks first — wrapped, never plain', !!BLOCKS[bornBlock] && /^[1-9][0-9]{2}-[a-z]+-[a-z]+$/.test(madeKey || '') && listed && /^w1\./.test(keptMade || '') && !keptMade.includes(madeKey), { madeKey, listed, keptMade });
  check('…with the intro the page gave, the name in a\'s place', BLOCKS[bornBlock]._ === 'MIRROR — ' + bornAs + '’s premiere of reflexive-reading, first seen today.' && (await fresh.p.evaluate(() => beachVoice.name())) === bornAs, BLOCKS[bornBlock]);
  r = await fresh.p.evaluate(() => beachVoice.say({ field: 'reflexive-reading', at: '1.1', text: 'My first answer.' }));
  check('…and the newcomer\'s answers follow, asking nothing', r.ok && asked.length === 0 && BLOCKS[bornBlock]['1']['1'] === 'My first answer.', r);
  let madeOnce = await fresh.p.evaluate(() => beachVoice.made({ field: 'reflexive-reading' }));
  check('made hands back the name and the key once', madeOnce && madeOnce.name === bornAs && madeOnce.key === madeKey, madeOnce);
  madeOnce = await fresh.p.evaluate(() => beachVoice.made({ field: 'reflexive-reading' }));
  check('…and never again', madeOnce === null, madeOnce);
  r = await fresh.p.evaluate((h) => beachVoice.enter({ field: 'reflexive-reading', name: h }), bornAs);
  check('entering again finds the mirror standing, and writes nothing', r.ok && r.standing && r.mirror && r.mirror['1']['1'] === 'My first answer.' && !r.made, r);
  r = await fresh.p.evaluate(() => beachVoice.enter({ field: 'reflexive-reading', name: 'tester' }));
  check('a name with a passport whose mirror stands is handed it without a key', r.ok && r.standing && asked.length === 0, r);
  delete BLOCKS['table:tester']; delete LOCKS['table:tester'];   // taken down elsewhere, so the founding is asked of this device
  fresh.p.__answers = [SECRET];
  r = await fresh.p.evaluate(() => beachVoice.enter({ field: 'table', name: 'tester' }));
  check('…and where its mirror does not stand, the browser asks for the passport\'s key, as say does; no key is made', r.ok && r.born && !r.made && asked.length === 1 && /passport/.test(asked[0]) && LOCKS['table:tester'] === SECRET, { r, asked });
  r = await fresh.p.evaluate(() => beachVoice.enter({ field: 'no-such-family', name: 'anyone' }));
  check('a family that does not stand is refused before any name is made', !r.ok && /no family called no-such-family/.test(r.error) && !Object.keys(BLOCKS).some((b) => b.endsWith(':anyone')), r);
  check('the index was read once for the whole visit', log.filter((x) => x.method === 'GET' && !x.block).length <= 1, log.filter((x) => x.method === 'GET' && !x.block).length);

  console.log('\na name made one\'s own: its passport founded in one tap, under the key this device keeps');
  asked.length = 0;
  const testerWrites = writes('passport:tester').length;
  r = await fresh.p.evaluate((h) => beachVoice.claim({ name: h }), bornAs);
  const claimed = BLOCKS['passport:' + bornAs], claimWrites = writes('passport:' + bornAs);
  check('claim founds passport:<name> in one write, locked to the key made for the name, sending no other and asking nothing', r.ok && r.name === bornAs && r.passport === 'passport:' + bornAs && claimWrites.length === 1 &&
    claimWrites[0].body.new_lock === madeKey && !claimWrites[0].body.secret && LOCKS['passport:' + bornAs] === madeKey && asked.length === 0, { r, claimWrites });
  check('…its opening line saying since when', !!claimed && new RegExp('^' + bornAs + ' — on the beach since \\d{1,2} [A-Z][a-z]+ \\d{4}\\.$').test(claimed._), claimed);
  const keptPassport = await fresh.p.evaluate((b) => localStorage.getItem('beach-key:' + b), 'passport:' + bornAs);
  check('…the key kept for the passport, wrapped, and known says the name has one, with no second read of the index', /^w1\./.test(keptPassport || '') && !keptPassport.includes(madeKey) &&
    (await fresh.p.evaluate((h) => beachVoice.known(h), bornAs)) === 'passport' && log.filter((x) => x.method === 'GET' && !x.block).length <= 1, keptPassport);
  r = await fresh.p.evaluate((h) => beachVoice.claim({ name: h }), bornAs);
  check('a name whose passport stands is refused as claimed, and nothing is written', !r.ok && r.code === 'claimed' && writes('passport:' + bornAs).length === 1, r);
  r = await fresh.p.evaluate(() => beachVoice.claim({ name: 'tester' }));
  check('…another\'s too', !r.ok && r.code === 'claimed' && writes('passport:tester').length === testerWrites, r);
  r = await fresh.p.evaluate(() => beachVoice.claim({ name: 'no-key-here', line: 'never written' }));
  check('a name this device keeps no key for is refused, never asked, and nothing is written', !r.ok && r.needKey && asked.length === 0 && !BLOCKS['passport:no-key-here'] && writes('passport:no-key-here').length === 0, r);
  await fresh.context.close();

  console.log('\ntaken down');
  asked.length = 0;
  r = await p.evaluate(() => beachVoice.drop({ field: 'reflexive-reading' }));
  check('a mirror is taken down with the key kept here, asking nothing', r.ok && !BLOCKS['reflexive-reading:tester'] && asked.length === 0, r);
  await context.close();

  check('no page threw', errors.length === 0, errors);
  await browser.close();
  servers.forEach((x) => x.close());
  console.log(pass ? '\nsmoke:voice passed' : '\nsmoke:voice FAILED');
  process.exit(pass ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
