/* The room plug — a game's players introduced, then playing player to player (27 Oct 2026, the first piece
 * of the relay: spine:tronic-glass 1.1.1.1.3, David's GO; the scope in bsp-mcp proposals/2026-10-22-the-
 * relay-for-live-play.md §8 step 1). A third script beside the voice and the plug:
 *
 *   <script src="https://beach.happyseaurchin.com/button/voice.js"></script>
 *   <script src="https://beach.happyseaurchin.com/button/game.js" data-game="ghost-wire"></script>
 *   <script src="https://beach.happyseaurchin.com/button/room.js" data-game="ghost-wire"></script>
 *
 * The beach is where a room is found; the bytes of play go player to player. The players of a room are
 * introduced over the room's WIRE, and each pair opens one RTCPeerConnection with two data channels: STATE,
 * unordered and never retransmitted (a late position is dropped, the next supersedes it), and EVENTS,
 * ordered (a move, a finish, a word). A pair the direct path cannot join is carried by the wire instead,
 * so the room always plays, only slower. Each pair's ping is measured both ways, direct and relayed.
 *
 *   beachRoom.join({ room, name, direct, max })   enter the room (the game's, pool:<game>, or one named); with max, a
 *                                            full open room seats you in the next (:2, :3 and on); resolves
 *                                            { ok, id, name, room, wire } — wire is 'vapour' or 'beach'
 *   beachRoom.peers()                        who is in the room: [{ id, name, direct, status, ping }], ping being
 *                                            { direct, relayed, theirs: { direct, relayed } } in milliseconds
 *   beachRoom.send(kind, body, { to, reliable })  a message to one peer or all, direct where a channel is open,
 *                                            else over the wire; returns where it went, 'direct' or 'relayed'
 *   beachRoom.on(event, fn)                  'peer' (arrived), 'direct' (channel open), 'gone', 'message'
 *                                            ({ from, name, kind, body, via }), 'ping' (a pair's numbers moved),
 *                                            'host' (the room's host changed), 'start' (a start was called)
 *   beachRoom.ping()                         one ping round now (one runs every two seconds while joined)
 *   beachRoom.leave()                        out of the room, the slot blanked, every connection closed
 *   beachRoom.host()                         the room's host, { id, name, me }: of everyone here, the lowest id,
 *                                            handed on to the next lowest when it leaves ('host' fires on each move)
 *   beachRoom.start({ in, body })            a start called for everyone here, 'in' milliseconds away (three seconds
 *                                            unless said): every page's 'start' fires with { from, name, me, in, at,
 *                                            body }, 'in' the milliseconds left there and 'at' that page's own clock
 *                                            time of the start, a direct pair timed by its ping and a relayed one by
 *                                            the beach's clock, so one countdown lands together
 *   beachRoom.link(word)                     this page's address with ?with=<word> (a word made where none is given):
 *                                            whoever opens it joins the same room, the game's room with :<word> after
 *   <beach-here>                             the anteroom drawn, for a game that wants no code of its own: who is here
 *                                            and how they are joined, the host, 'Start together', and a room for
 *                                            friends by a word of the player's own (an easy one offered), its link
 *                                            to share; with the attribute 'join' it enters the room itself
 *
 * THE ANTEROOM IS THE PLUG'S, NOT EACH GAME'S (23 Nov 2026, David: 'Build the quick path first', lane
 * anteroom.1): who is here, who hosts, and a start called together, the same on every game, so a game only
 * says what a start begins. A ROOM BY LINK: ?with=<word> on the page's address (or join({ with })) puts its
 * players in <the room>:<word>, a room of their own beside the game's open one. A SLOT IS A PLAYER'S BY ID,
 * never by name, so two players of one name meet; a newcomer takes a blank slot, or one silent twice over,
 * before it appends, so a room's liquid holds about as many slots as it has ever had players at once; and a
 * pair joined directly lives on its own channel's pings, a quiet slot on the wire no longer parting them.
 *
 * THE WIRE IS THE RELAY THE BEACH NAMES. A beach says at its own address where its introductions go (the
 * fourth decision at tronic-glass 1.1.1.1.5, GO), in its settings block under 1, the vapour subsystem:
 * 1.3 'vapour_url=<the realtime host>' and 1.4 'vapour_key=<its publishable key>' — the mirror's Supabase
 * Realtime, which this script speaks over one raw WebSocket in the Phoenix shape, with no library; and 1.5
 * 'turn_url=<a route answering { iceServers }>' for the pairs that cannot connect without TURN. Where the
 * beach names no vapour, the room's own LIQUID carries the introductions: liquid:<room>, one slot per
 * player, overwriting (block-conventions 4.5), each slot a pending intention ('ann is in the room, reaching
 * bob') with the player's mailbox at 7, polled every second while its tab is in view — a hop takes a second or two, so a pair that
 * cannot connect directly plays slowly there, and the page should say so. Nothing of the wire is play's
 * record: a slot is blanked on leaving, and the beach keeps nothing of what crossed it.
 *
 * WHO OFFERS: of a pair, the lower id offers and the higher answers (the voice's perfect negotiation, the
 * polite side by name); candidates are gathered before the offer is sent, so an introduction is one offer
 * and one answer over any wire. STUN is Google's public server until the beach names TURN. */
(function () {
  'use strict';
  if (window.beachRoom) return;
  var me = document.currentScript;
  var BASE = new URL('.', (me && me.src) || location.href);
  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(BASE.hostname);
  var ROOT = ((LOCAL && me && me.getAttribute('data-beach')) || BASE.origin).replace(/\/+$/, '');
  var BEACH = ROOT + '/.well-known/pscale-beach';
  var GAME = fieldOf(me && me.getAttribute('data-game'));
  var ROOM_TAG = roomOf(me && me.getAttribute('data-room'));
  var FRESH = 25000;        // a slot or a hello older than this is a player gone
  var POLL_FAST = 1000, POLL_SLOW = 4000, HEART = 10000, PING_EVERY = 2000, GATHER = 2000;
  var STUN = [{ urls: 'stun:stun.l.google.com:19302' }];

  function fieldOf(f) { f = String(f || '').trim().toLowerCase(); return /^[a-z0-9][a-z0-9-]{0,63}$/.test(f) ? f : ''; }
  function roomOf(r) { r = String(r || '').trim().toLowerCase(); return /^pool:[a-z0-9][a-z0-9-]{0,63}$/.test(r) ? r : ''; }
  function withOf(w) { w = String(w || '').trim().toLowerCase(); return /^[a-z0-9][a-z0-9-]{0,31}$/.test(w) ? w : ''; }
  var WITH = (function () { try { return withOf(new URL(location.href).searchParams.get('with')); } catch (e) { return ''; } })();
  function voiceOf(v) { while (v && typeof v === 'object') v = v._; return typeof v === 'string' ? v : ''; }
  function clean(v) { return String(v || '').replace(/[^a-z0-9_\s-]/gi, '').replace(/\s+/g, ' ').trim().slice(0, 40); }
  function fail(msg) { return Promise.resolve({ ok: false, error: msg }); }
  function failed(e) { return { ok: false, error: 'the beach could not be reached: ' + ((e && e.message) || e) }; }
  function rand(n) { var s = ''; while (s.length < n) s += Math.random().toString(36).slice(2); return s.slice(0, n); }
  function b64(s) { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64(s) { try { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return decodeURIComponent(escape(atob(s))); } catch (e) { return ''; } }

  // ── the beach, and its clock ──
  var clock = null;
  function stamp(r) {
    var h = r && r.headers && r.headers.get('X-Pscale-Now');
    var p = (h || '').split('|').map(function (x) { return x.trim(); });
    if (p.length === 3 && /^\d{10}$/.test(p[1]) && !isNaN(Date.parse(p[0]))) clock = { iso: p[0], address: p[1], at: Date.now() };
  }
  /* every slot of a room's liquid, however deep the beach has nested it, at the address the beach reads it by. A
   * room's tenth slot supernests the liquid ({_: the old root, 1: the new slot}), raising its floor, and the beach
   * reads an address against the floor: at floor 2 the old slot 5 is '05', written '5', and the new slot 1 is
   * '10' — written '1' it is read as '01', the old slot 1, another player's (21 Dec 2026, lane peloton.1: before
   * this, two players of a room past nine read one address, wrote over each other's slot and appended again,
   * their liquid filling with copies of slots nobody kept) */
  function slots(block) {
    var found = [], floor = 1;
    for (var n = block; n && typeof n === 'object' && n._ && typeof n._ === 'object'; n = n._) floor++;
    (function walk(node, path) {
      if (!node || typeof node !== 'object') return;
      Object.keys(node).forEach(function (k) {
        if (!/^[1-9]$/.test(k) && k !== '_') return;
        var s = node[k], at = path + (k === '_' ? '0' : k);
        if (s && typeof s === 'object' && typeof s['1'] === 'string' && typeof s['3'] === 'string') {
          var d = at; while (d.length < floor) d += '0';   // right-padded to the floor, leading zeros dropped
          found.push({ slot: d.replace(/^0+(?=\d)/, ''), entry: s });
        } else if (s && typeof s === 'object') walk(s, at);
      });
    })(block, '');
    return found;
  }
  function now() { return clock ? new Date(Date.parse(clock.iso) + (Date.now() - clock.at)) : new Date(); }
  function read(block) {
    return fetch(BEACH + '?block=' + encodeURIComponent(block), { cache: 'no-store', headers: { Accept: 'application/json' } }).then(function (r) {
      stamp(r);
      if (r.status === 404) return null;
      if (!r.ok) { var e = new Error('the beach answered ' + r.status); e.status = r.status; throw e; }
      return r.json();
    });
  }
  function post(body) {
    return fetch(BEACH, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) {
        stamp(r);
        return r.json().catch(function () { return null; }).then(function (d) {
          return { ok: r.ok && !(d && d.error), status: r.status, code: d && d.code, error: d && (d.error || d.message), slot: d && d.slot };
        });
      });
  }

  // ── what the beach names: its vapour, its TURN ──
  var named = null;
  /* settings 1.3 'vapour_url=…', 1.4 'vapour_key=…', 1.5 'turn_url=…' — each a 'word=value' line at its leaf;
   * a script served from a builder's own computer may name them itself, data-vapour="<url> <key>" and
   * data-turn="<url>" */
  function naming() {
    if (named) return named;
    function pair(v) { var m = /^\s*[a-z_]+\s*=\s*(\S.*)$/i.exec(voiceOf(v) || ''); return m ? m[1].trim() : ''; }
    var own = LOCAL && me && me.getAttribute('data-vapour') ? me.getAttribute('data-vapour').trim().split(/\s+/) : null;
    var p = own ? Promise.resolve({ url: own[0] || '', key: own[1] || '', turn: (me.getAttribute('data-turn') || '').trim() })
      : read('settings').then(function (s) {
        var v = s && typeof s === 'object' && s['1'] && typeof s['1'] === 'object' ? s['1'] : {};
        return { url: pair(v['3']), key: pair(v['4']), turn: pair(v['5']) };
      }, function () { return { url: '', key: '', turn: '' }; });
    return named = p.then(function (n) {
      n.vapour = !!(n.url && n.key);
      return n;
    });
  }
  function iceServers(n) {
    if (!n.turn) return Promise.resolve(STUN);
    return fetch(n.turn, { headers: { Accept: 'application/json' } }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { return d && Array.isArray(d.iceServers) && d.iceServers.length ? STUN.concat(d.iceServers) : STUN; }, function () { return STUN; });
  }

  // ── the wires ──
  /* Every wire takes a message { from, name, to, kind, body, t } to one peer (to its id) or to the room
   * ('*'), and hands each arriving message to the room with the id and name it came from. */

  /* THE BEACH'S LIQUID — liquid:<room>, one slot per player, overwriting. The slot: {_: the pending
   * intention in words, 1: name, 2: the room, 3: now, 6: first staged, 7: the mailbox}. The mailbox at 7 is
   * base64url of { id, name, out: { <peer id>: [{ s, m }] }, seen: { <peer id>: last s taken } }: a message
   * to a peer waits in out until their slot's seen says they took it; a message to the room is sent to every
   * peer standing. A blank slot (no 7) is a player gone. */
  /* A SLOT THE BEACH TAKES, AND A ROOM THAT READS LIGHT (21 Dec 2026, lane peloton.1, at David's 'Test more seats.
   * What's the max?' and 'Go ahead with adding repo to fix this issue'). Measured in rigs over real WebRTC: every
   * message waiting for a peer stood in the slot whole, a game's states relayed before a pair was joined directly
   * (sixteen a second, each one) up to sixty a peer, and a relayed ping and its answer every six seconds a pair for
   * as long as the room stood; so with twelve players a slot came to 29 KB and the room read 2 to 3 MB a second
   * from the beach, and with sixteen a slot passed 64 KB, past a beach's cap on an unlatched write
   * (cap_write_bytes, 65,536 at happyseaurchin's), which refused it, and that player's introductions never went.
   * Now: a message sent unreliably (a state, a ping, its answer) waits as its latest alone (`latest`), the states
   * dropped once the pair is joined directly (`direct`); a pair joined directly measures the wire once a minute;
   * and the mailbox written carries what fits in ROOM bytes, the oldest first and every peer's in order, the rest
   * waiting on the page until what went before is taken — and where a beach's cap is smaller, its refusal names
   * it and the mailbox fits it from then on. */
  var ROOM = 45000;   // the mailbox's bytes before base64: 60,000 written, within a 65,536 cap with the slot's own lines
  function bytes(s) { return unescape(encodeURIComponent(s)).length; }
  function BeachWire(self, liquidName, deliver) {
    var w = this;
    w.kind = 'beach';
    var slot = '', first = '', seq = 0, out = {}, seen = {}, known = {}, latest = {}, room = ROOM, timer = 0, flushTimer = 0, heart = 0, dirty = false, stopped = false, writing = null, wrote = '', wroteAt = 0;
    function blob() {
      var all = [];
      Object.keys(out).forEach(function (id) { out[id].forEach(function (x) { all.push({ id: id, x: x }); }); });
      all.sort(function (a, b) { return a.x.s - b.x.s; });
      var put = {}, used = bytes(JSON.stringify({ v: 1, id: self.id, name: self.name, out: {}, seen: seen }));
      for (var i = 0; i < all.length; i++) {
        var n = bytes(JSON.stringify(all[i].x)) + all[i].id.length + 6;
        if (used + n > room) break;   // the rest waits, so no peer's messages are ever written out of their order
        used += n; (put[all[i].id] = put[all[i].id] || []).push(all[i].x);
      }
      return b64(JSON.stringify({ v: 1, id: self.id, name: self.name, out: put, seen: seen }));
    }
    function line() {
      var others = Object.keys(known).map(function (k) { return known[k].name; }).filter(Boolean);
      return self.name + ' is in the room' + (others.length ? ', reaching ' + others.slice(0, 6).join(', ') : '') + ' — the room plug, button/room.js';
    }
    function entry(blank) {
      var e = { _: blank ? '' : line(), 1: self.name, 2: liquidName.replace(/^liquid:/, ''), 3: now().toISOString() };
      if (!blank) { if (first) e['6'] = first; e['7'] = blob(); }
      return e;
    }
    /* A WRITE THE BEACH KEEPS (22 Dec 2026, lane peloton.1): a beach that is busy with the room's block answers 503
     * (write_contention, append_contention: its lock on the block held past its wait), and that write is tried again a
     * little later, up to six times, the page's later writes waiting behind it (before, a newcomer whose slot was
     * refused so never entered the room); a room's appends past the beach's cap for the minute answer 429 and are tried
     * again after a wait that reaches the next minute; and a read begun after this page's last write that finds the slot
     * without it, the write lost, writes it again */
    function write(blank, tries) {
      tries = tries || 0;
      /* once stopped, nothing but the goodbye is written: a write that was waiting on one still on its way would
       * otherwise go out beside the blank, land after it, and stand the leaver back in the room */
      if (stopped && !blank) return Promise.resolve({ ok: true });
      if (writing) return writing.then(function () { return write(blank); });
      dirty = false;
      var e = entry(blank);
      if (!first) first = e['3'];
      if (!e['6'] && !blank) e['6'] = first;
      return writing = (slot ? post({ block: liquidName, spindle: slot, content: e }) : post({ block: liquidName, append: true, content: e })).then(function (r) {
        writing = null;
        if (r.ok && !slot && r.slot != null) slot = String(r.slot);
        if (r.ok && !blank) { wrote = e['3']; wroteAt = Date.now(); }
        if (!r.ok && slot && r.status === 404) { slot = ''; return write(blank); }
        if (!r.ok && (r.status >= 500 || r.status === 429) && tries < 6) {   // the beach asks again: again, after a while that grows
          // (429: a room's appends past the beach's cap for the minute, cap_appends_per_minute, so a wait that reaches the next)
          var wait = new Promise(function (ok) { setTimeout(ok, r.status === 429 ? 4000 + Math.floor(Math.random() * 4000) * (tries + 1) : 150 + Math.floor(Math.random() * 300) * (tries + 1)); });
          return writing = wait.then(function () { writing = null; return write(blank, tries + 1); });
        }
        if (!r.ok && !blank && r.code === 'cap_write_bytes') {   // a beach whose cap is smaller: the mailbox fits it from now on
          var cap = /may be (\d+) at most/.exec(r.error || ''), was = room;
          room = Math.max(2000, Math.floor(((cap ? +cap[1] : room) - 2000) * 3 / 4));
          if (room < was) return write(blank);
        }
        return r;
      }, function (e) {   // no answer at all (the network or the beach's edge dropped it): again, as a 5xx is
        writing = null;
        if (stopped || tries >= 6) throw e;
        return writing = new Promise(function (ok) { setTimeout(ok, 150 + Math.floor(Math.random() * 300) * (tries + 1)); }).then(function () { writing = null; return write(blank, tries + 1); });
      });
    }
    function poll() {
      if (stopped) return Promise.resolve();
      var asked = Date.now();
      return read(liquidName).then(function (block) {
        var t = now().getTime(), live = {}, mine = '', mineAt = '', lost = false;
        slots(block || {}).forEach(function (x) {
          var e = x.entry, m = null;
          if (typeof e['7'] === 'string') { try { m = JSON.parse(unb64(e['7'])); } catch (err) { m = null; } }
          if (m && m.id === self.id) { mine = x.slot; mineAt = e['3']; return; }   // my own slot, known by my id and never by my name
          if (slot && x.slot === slot) lost = true;              // another player now writes the slot I held
          if (!m || typeof m.id !== 'string') return;
          var age = t - Date.parse(e['3']);
          if (!(age < FRESH && age > -FRESH)) return;
          live[m.id] = 1;
          if (!known[m.id]) { known[m.id] = { name: clean(e['1']) || m.name, at: t }; deliver({ from: m.id, name: known[m.id].name, to: self.id, kind: 'hello', body: null, t: t }); }
          known[m.id].at = t;
          // what they took of mine is done with
          var took = m.seen && m.seen[self.id] || 0;
          if (out[m.id]) { out[m.id] = out[m.id].filter(function (x) { return x.s > took; }); if (!out[m.id].length) delete out[m.id]; }
          // what they have for me, past what I have taken
          var box = m.out && m.out[self.id] || [], last = seen[m.id] || 0, moved = false;
          box.forEach(function (x) { if (x.s > last) { last = x.s; moved = true; deliver(x.m); } });
          if (moved) { seen[m.id] = last; dirty = true; }
        });
        Object.keys(known).forEach(function (id) {
          if (!live[id] && t - known[id].at > POLL_FAST * 2) { var k = known[id]; delete known[id]; delete out[id]; delete seen[id]; delete latest[id]; deliver({ from: id, name: k.name, to: self.id, kind: 'bye', body: null, t: t, wire: true }); }
        });
        if (mine) slot = mine;
        else if (lost && !writing) { slot = ''; dirty = true; }   // taken: an append finds me a slot of my own again
        // my last write, read after it was kept, not there (the beach lost it, or another write took its place): again
        if (wrote && !writing && !stopped && asked > wroteAt && (mine ? mineAt !== wrote : slot && !lost)) dirty = true;
        if (dirty) flush();
      }).catch(function () {});
    }
    function flush() {
      if (flushTimer || stopped) return;
      flushTimer = setTimeout(function () { flushTimer = 0; write(false); }, 150);
    }
    function loop() {
      if (stopped) return;
      if (document.hidden) { timer = setTimeout(loop, POLL_SLOW); return; }   // a hidden tab reads nothing; it reads again once seen
      poll().then(function () { if (!stopped) timer = setTimeout(loop, w.fast ? POLL_FAST : POLL_SLOW); });
    }
    w.fast = true; w.pingEvery = 6000;
    /* THE FIRST LOOK, TRIED AGAIN (23 Dec 2026, lane octopus-carry.1): the room's first read, refused (a 5xx, a 429) or
     * not answered at all, is tried again a little later, up to six times, as a write the beach asks again for is, and
     * so is a write that had no answer. Before, a newcomer whose first look at the room failed never entered it, and
     * nothing on the screen said so: twenty Peloton phones joining the live beach at once once left one out, and in a
     * rig a phone whose first reads of the room were answered 502 stayed out while the others played on */
    function readAgain(block, tries) {
      tries = tries || 0;
      return read(block).catch(function (e) {
        if (stopped || tries >= 6 || (e && e.status && e.status < 500 && e.status !== 429)) throw e;
        return new Promise(function (ok) { setTimeout(ok, 250 + Math.floor(Math.random() * 500) * (tries + 1)); }).then(function () { return readAgain(block, tries + 1); });
      });
    }
    w.start = function () {
      return readAgain(liquidName).then(function (block) {
        /* a slot is free when it is blank (its player left) or silent twice over (its player is gone): take one,
         * my own name's first, else the longest silent, and append only where none is free */
        var t = now().getTime(), free = slots(block || {}).filter(function (x) {
          var age = t - Date.parse(x.entry['3']);
          return typeof x.entry['7'] !== 'string' || !(age < FRESH * 2 && age > -FRESH);
        });
        free.sort(function (a, b) { return (b.entry['1'] === self.name) - (a.entry['1'] === self.name) || (Date.parse(a.entry['3']) || 0) - (Date.parse(b.entry['3']) || 0); });
        if (free.length) slot = free[0].slot;
        return write(false);
      }).then(function (r) {
        if (!r.ok) throw new Error('the room\'s liquid would not take a slot: ' + (r.error || r.status));
        loop();
        heart = setInterval(function () { if (!stopped && !document.hidden) write(false); }, HEART);
        return w;
      });
    };
    w.send = function (to, msg, op) {
      var ids = to === '*' ? Object.keys(known) : [to], key = op && op.latest;
      ids.forEach(function (id) {
        var q = out[id] = out[id] || [], was = key && latest[id] && latest[id][key];
        if (was) for (var i = q.length - 1; i >= 0; i--) if (q[i].s === was) { q.splice(i, 1); break; }   // only the latest waits
        var s = ++seq; q.push({ s: s, m: msg });
        if (key) (latest[id] = latest[id] || {})[key] = s;
        if (q.length > 60) out[id] = q.slice(-60);
      });
      if (ids.length) flush();
    };
    /* a pair joined directly: the states waiting for it go (their channel carries the next), the rest stays until taken */
    w.direct = function (id) {
      var keys = latest[id], q = out[id]; if (!keys || !q) return;
      var drop = {};
      Object.keys(keys).forEach(function (k) { if (/^relay:/.test(k)) { drop[keys[k]] = 1; delete keys[k]; } });
      out[id] = q.filter(function (x) { return !drop[x.s]; });
      if (!out[id].length) delete out[id];
      flush();
    };
    w.stop = function () {
      stopped = true; clearTimeout(timer); clearTimeout(flushTimer); clearInterval(heart);
      return (writing || Promise.resolve()).then(function () { return slot ? post({ block: liquidName, spindle: slot, content: entry(true) }) : null; }).catch(function () {});
    };
  }

  /* THE VAPOUR — the realtime the beach names, spoken in the Phoenix shape over one WebSocket: join the
   * room's topic, a heartbeat every twenty-five seconds, every message a broadcast event 'room' to the topic,
   * taken where it is to this id or to the room. A hello on joining and every ten seconds says who is here;
   * a peer silent for FRESH is gone. */
  function VapourWire(self, n, topic, deliver) {
    var w = this;
    w.kind = 'vapour';
    var ws = null, ref = 0, stopped = false, heart = 0, hello = 0, known = {}, sweep = 0, backoff = 1000, joined = false, queue = [];
    var host = n.url.replace(/^https?:\/\//, '').replace(/^wss?:\/\//, '').replace(/\/.*$/, '');
    var url = (LOCAL && /^(ws|http):\/\//.test(n.url) ? 'ws://' : 'wss://') + host + '/realtime/v1/websocket?apikey=' + encodeURIComponent(n.key) + '&vsn=1.0.0';
    var TOPIC = 'realtime:' + topic;
    function push(event, payload, top) { if (!ws || ws.readyState !== 1) return false; ws.send(JSON.stringify({ topic: top || TOPIC, event: event, payload: payload, ref: String(++ref) })); return true; }
    function say(msg) { if (!joined) { queue.push(msg); return; } push('broadcast', { type: 'broadcast', event: 'room', payload: msg }); }
    function greet() { say({ from: self.id, name: self.name, to: '*', kind: 'hello', body: null, t: Date.now() }); }
    function open() {
      if (stopped) return;
      try { ws = new WebSocket(url); } catch (e) { return retry(); }
      ws.onopen = function () {
        backoff = 1000;
        push('phx_join', { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [] }, access_token: n.key });
      };
      ws.onmessage = function (ev) {
        var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.event === 'phx_reply' && m.topic === TOPIC && m.payload && m.payload.status === 'ok' && !joined) {
          joined = true; greet(); queue.splice(0).forEach(say); return;
        }
        if (m.event === 'phx_error' || m.event === 'phx_close') { joined = false; return; }
        if (m.event !== 'broadcast' || !m.payload || m.payload.event !== 'room') return;
        var msg = m.payload.payload;
        if (!msg || msg.from === self.id || (msg.to !== '*' && msg.to !== self.id)) return;
        var t = Date.now();
        if (!known[msg.from]) { known[msg.from] = { name: clean(msg.name), at: t }; if (msg.kind === 'hello') say({ from: self.id, name: self.name, to: msg.from, kind: 'hello', body: null, t: t }); }
        known[msg.from].at = t;
        if (msg.kind === 'bye') { delete known[msg.from]; }
        deliver(msg);
      };
      ws.onclose = function () { joined = false; retry(); };
      ws.onerror = function () {};
    }
    function retry() { if (stopped) return; setTimeout(open, backoff); backoff = Math.min(backoff * 2, 15000); }
    w.fast = true; w.pingEvery = PING_EVERY;
    w.start = function () {
      return new Promise(function (ok, no) {
        var waited = setTimeout(function () { if (!joined) no(new Error('the vapour the beach names did not answer at ' + host)); }, 8000);
        open();
        var tick = setInterval(function () { if (joined) { clearInterval(tick); clearTimeout(waited); ok(w); } }, 50);
        heart = setInterval(function () { push('heartbeat', {}, 'phoenix'); }, 25000);
        hello = setInterval(greet, HEART);
        sweep = setInterval(function () {
          var t = Date.now();
          Object.keys(known).forEach(function (id) { if (t - known[id].at > FRESH) { var k = known[id]; delete known[id]; deliver({ from: id, name: k.name, to: self.id, kind: 'bye', body: null, t: t, wire: true }); } });
        }, 5000);
      });
    };
    w.send = function (to, msg) { say(msg); };
    w.stop = function () {
      stopped = true; clearInterval(heart); clearInterval(hello); clearInterval(sweep);
      say({ from: self.id, name: self.name, to: '*', kind: 'bye', body: null, t: Date.now() });
      try { if (ws) ws.close(); } catch (e) {}
      return Promise.resolve();
    };
  }

  // ── the room ──
  var self = null, wire = null, peers = {}, handlers = {}, pinger = 0, ice = STUN, DIRECT = true, ROOM = '', joined = null, lastOp = null, hidden = false;
  window.addEventListener('pagehide', function (ev) { if (self && !ev.persisted) { hidden = true; leave(); } });
  window.addEventListener('pageshow', function () { if (hidden && !self && lastOp) { hidden = false; join(lastOp); } });
  function emit(ev, x) { (handlers[ev] || []).slice().forEach(function (f) { try { f(x); } catch (e) {} }); }
  function on(ev, f) { (handlers[ev] = handlers[ev] || []).push(f); return function () { off(ev, f); }; }
  function off(ev, f) { handlers[ev] = (handlers[ev] || []).filter(function (g) { return g !== f; }); }
  function envelope(to, kind, body) { return { from: self.id, name: self.name, to: to, kind: kind, body: body, t: Date.now() }; }

  function peerOf(id, name) {
    if (peers[id]) { if (name && !peers[id].name) peers[id].name = name; return peers[id]; }
    var p = peers[id] = { id: id, name: name || '', pc: null, state: null, events: null, direct: false, status: 'introduced', tries: 0, seen: Date.now(),
      ping: { direct: null, relayed: null, theirs: { direct: null, relayed: null } }, open: {} };
    emit('peer', view(p));
    reHost();
    return p;
  }
  /* a player gone: their connection closed, the room told, and the host handed on if it was theirs */
  function drop(g) {
    if (!peers[g.id]) return;
    delete peers[g.id];
    if (g.pc) { try { g.pc.close(); } catch (e) {} }
    g.status = 'gone'; emit('gone', view(g));
    reHost();
  }

  /* THE HOST — of everyone here, the lowest id: every page works it out alike from who it holds, so the host
   * needs no election, and the next lowest takes it up the moment the host is gone */
  var lastHost = '';
  function hostNow() {
    if (!self) return null;
    var id = [self.id].concat(Object.keys(peers)).sort()[0];
    return { id: id, name: id === self.id ? self.name : (peers[id] && peers[id].name) || '', me: id === self.id };
  }
  function reHost() { var h = hostNow(), id = h ? h.id : ''; if (id !== lastHost) { lastHost = id; if (h) emit('host', h); } }

  /* A START CALLED TOGETHER — the caller's own 'start' fires at once, and each other page's when the call
   * reaches it, with the milliseconds left there: a direct call less half its ping, a relayed one (which may
   * wait in a mailbox) against the beach's clock, which every page keeps from the beach's own stamps */
  function start(op) {
    op = op || {};
    if (!self) return fail('not in a room: join first');
    var ms = Math.max(0, Math.min(60000, op['in'] == null ? 3000 : (+op['in'] || 0))), body = op.body === undefined ? null : op.body;
    var t = Date.now(), b = now().getTime();
    Object.keys(peers).forEach(function (id) {
      var p = peers[id], m = envelope(id, 'start', { ms: ms, b: body, beach: b });
      if (p.events && p.events.readyState === 'open') { try { p.events.send(JSON.stringify(m)); return; } catch (e) {} }
      wire.send(id, m);
    });
    emit('start', { from: self.id, name: self.name, me: true, 'in': ms, at: t + ms, body: body });
    return Promise.resolve({ ok: true, 'in': ms, at: t + ms, peers: Object.keys(peers).length });
  }
  function started(p, m, via) {
    var ms = +m.body.ms || 0, left;
    if (via === 'direct') left = ms - Math.round((p.ping.direct || 0) / 2);
    else left = (+m.body.beach || 0) + ms - now().getTime();
    left = Math.max(0, Math.min(ms, isNaN(left) ? ms : left));
    emit('start', { from: p.id, name: p.name, me: false, 'in': left, at: Date.now() + left, body: m.body.b === undefined ? null : m.body.b, via: via });
  }

  /* A ROOM BY LINK — this page's address with ?with=<word>; a game the site hosts in its frame (/games/<game>/game)
   * is linked at its frame's address, so the link opens the game where its players keep their names */
  function link(word) {
    var w = withOf(word) || withOf(String(ROOM).split(':')[2]) || rand(6).toLowerCase();
    var u; try { u = new URL(location.href); } catch (e) { return ''; }
    if (/\/games\/[a-z0-9][a-z0-9-]*\/game$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/game$/, '');
    u.searchParams.set('with', w); u.hash = '';
    return u.toString();
  }
  function view(p) { return { id: p.id, name: p.name, direct: p.direct, status: p.status, ping: { direct: p.ping.direct, relayed: p.ping.relayed, theirs: { direct: p.ping.theirs.direct, relayed: p.ping.theirs.relayed } } }; }
  function offers(p) { return self.id < p.id; }

  function gathered(pc) {
    return new Promise(function (ok) {
      if (pc.iceGatheringState === 'complete') return ok();
      var done = false, t = setTimeout(function () { if (!done) { done = true; ok(); } }, GATHER);
      pc.addEventListener('icegatheringstatechange', function () { if (pc.iceGatheringState === 'complete' && !done) { done = true; clearTimeout(t); ok(); } });
    });
  }
  function attach(p, ch) {
    var name = ch.label === 'state' ? 'state' : 'events';
    p[name] = ch;
    // a player already gone says nothing more: their channels closing after the goodbye is no news
    ch.onopen = function () { if (peers[p.id] !== p) return; p.open[name] = true; if (p.open.events && !p.direct) { p.direct = true; p.status = 'direct'; if (wire && wire.direct) wire.direct(p.id); emit('direct', view(p)); ping(p, true); } };
    ch.onclose = function () { p.open[name] = false; if (peers[p.id] !== p) return; if (name === 'events' && p.direct) { p.direct = false; p.status = 'relayed'; emit('direct', view(p)); } };
    ch.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      take(p, m, 'direct');
    };
  }
  function connection(p) {
    if (p.pc) { try { p.pc.close(); } catch (e) {} }
    var pc = p.pc = new RTCPeerConnection({ iceServers: ice });
    p.open = {}; p.direct = false;
    pc.ondatachannel = function (ev) { attach(p, ev.channel); };
    pc.onconnectionstatechange = function () {
      if (pc !== p.pc || peers[p.id] !== p) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        if (p.direct) { p.direct = false; p.status = 'relayed'; emit('direct', view(p)); }
        if (pc.connectionState === 'failed' && offers(p) && p.tries < 3 && peers[p.id]) setTimeout(function () { if (peers[p.id] && p.pc === pc) offer(p); }, 3000);
      }
    };
    return pc;
  }
  function offer(p) {
    // a player who will not go direct says so when it is theirs to offer, so the other side stands relayed at once
    if (!DIRECT) { if (p.status !== 'relayed') { p.status = 'relayed'; wire.send(p.id, envelope(p.id, 'answer', { refused: true, try: 0 })); emit('direct', view(p)); } return; }
    p.tries++; p.status = 'connecting';
    var pc = connection(p);
    attach(p, pc.createDataChannel('state', { ordered: false, maxRetransmits: 0 }));
    attach(p, pc.createDataChannel('events', { ordered: true }));
    pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).then(function () { return gathered(pc); }).then(function () {
      if (pc !== p.pc) return;
      wire.send(p.id, envelope(p.id, 'offer', { sdp: pc.localDescription.sdp, type: pc.localDescription.type, try: p.tries }));
    }).catch(function () {});
  }
  function answer(p, body) {
    if (!DIRECT) { p.status = 'relayed'; wire.send(p.id, envelope(p.id, 'answer', { refused: true, try: body.try })); return; }
    p.status = 'connecting';
    var pc = connection(p);
    pc.setRemoteDescription({ type: 'offer', sdp: body.sdp }).then(function () { return pc.createAnswer(); }).then(function (a) { return pc.setLocalDescription(a); })
      .then(function () { return gathered(pc); }).then(function () {
        if (pc !== p.pc) return;
        wire.send(p.id, envelope(p.id, 'answer', { sdp: pc.localDescription.sdp, type: pc.localDescription.type, try: body.try }));
      }).catch(function () {});
  }

  /* a message arrived, over a channel or the wire */
  function take(p, m, via) {
    p.seen = Date.now();
    if (m.kind === 'ping') {
      var reply = envelope(p.id, 'pong', { t: m.body.t, via: m.body.via, mine: { direct: p.ping.direct, relayed: p.ping.relayed } });
      if (m.body.via === 'direct' && p.events && p.events.readyState === 'open') p.events.send(JSON.stringify(reply)); else wire.send(p.id, reply, { latest: 'pong' });
      return;
    }
    if (m.kind === 'pong') {
      var rtt = Date.now() - m.body.t;
      if (m.body.via === 'direct') p.ping.direct = rtt; else p.ping.relayed = rtt;
      if (m.body.mine) { p.ping.theirs.direct = m.body.mine.direct; p.ping.theirs.relayed = m.body.mine.relayed; }
      emit('ping', view(p));
      return;
    }
    if (m.kind === 'start') { started(p, m, via); return; }
    if (m.kind === 'bye') { drop(p); return; }   // said by the player themselves over our own channel: gone, at once
    if (m.kind === 'relay') { emit('message', { from: p.id, name: p.name, kind: m.body.k, body: m.body.b, via: 'relayed', t: m.t }); return; }
    if (m.kind === 'data') { emit('message', { from: p.id, name: p.name, kind: m.body.k, body: m.body.b, via: via, t: m.t }); return; }
  }
  function arrived(msg) {
    if (!self || !msg || msg.from === self.id) return;
    if (msg.kind === 'bye') {
      var g = peers[msg.from]; if (!g) return;
      // a bye the wire made because a slot went quiet does not part a pair whose own channel still hears them
      if (msg.wire && g.direct && g.events && g.events.readyState === 'open' && Date.now() - g.seen < FRESH) return;
      drop(g); return;
    }
    var p = peerOf(msg.from, clean(msg.name));
    p.seen = Date.now();
    if (msg.kind === 'hello') { if (!p.pc && offers(p)) offer(p); else if (!p.pc && !offers(p) && !DIRECT) p.status = 'relayed'; return; }
    if (msg.kind === 'offer') { if (!p.pc || !p.direct || (msg.body && msg.body.try > p.tries)) { p.tries = msg.body.try || p.tries; answer(p, msg.body); } return; }
    if (msg.kind === 'answer') {
      if (msg.body && msg.body.refused) { if (p.pc) { try { p.pc.close(); } catch (e) {} } p.pc = null; p.tries = 9; p.status = 'relayed'; emit('direct', view(p)); return; }
      if (p.pc && p.pc.signalingState === 'have-local-offer') p.pc.setRemoteDescription({ type: 'answer', sdp: msg.body.sdp }).catch(function () {});
      return;
    }
    take(p, msg, 'relayed');
  }

  var lastRelayed = {};
  function ping(p, both) {
    if (!self) return;
    if (p.events && p.events.readyState === 'open') { try { p.events.send(JSON.stringify(envelope(p.id, 'ping', { t: Date.now(), via: 'direct' }))); } catch (e) {} }
    var every = p.direct ? wire.pingEvery * 10 : wire.pingEvery;   // a pair joined directly measures the wire a tenth as often (once a minute on the liquid)
    if (both || !lastRelayed[p.id] || Date.now() - lastRelayed[p.id] >= every) { lastRelayed[p.id] = Date.now(); wire.send(p.id, envelope(p.id, 'ping', { t: Date.now(), via: 'relayed' }), { latest: 'ping' }); }
  }
  function pingAll(both) {
    var t = Date.now();
    Object.keys(peers).forEach(function (id) { var p = peers[id]; if (t - p.seen > FRESH * 1.5) drop(p); else ping(p, both === true); });   // silent everywhere: gone
    if (wire) wire.fast = Object.keys(peers).some(function (id) { return !peers[id].direct; });
    return Promise.resolve({ ok: true, peers: list() });
  }
  function list() { return Object.keys(peers).map(function (id) { return view(peers[id]); }); }

  /* a message to one peer or all: direct where the channel is open, else relayed over the wire */
  function send(kind, body, op) {
    op = op || {};
    if (!self) return 'dropped';
    var ids = op.to ? [op.to] : Object.keys(peers), via = 'dropped';
    ids.forEach(function (id) {
      var p = peers[id]; if (!p) return;
      var ch = op.reliable === false ? (p.state && p.state.readyState === 'open' ? p.state : null) : null;
      if (!ch && p.events && p.events.readyState === 'open') ch = p.events;
      if (ch) { try { ch.send(JSON.stringify(envelope(id, 'data', { k: kind, b: body }))); via = via === 'relayed' ? 'mixed' : 'direct'; return; } catch (e) {} }
      wire.send(id, envelope(id, 'relay', { k: kind, b: body }), op.reliable === false ? { latest: 'relay:' + kind } : null); via = via === 'direct' ? 'mixed' : 'relayed';
    });
    return via;
  }

  /* A ROOM THAT HOLDS SO MANY (spine:flock-world 1.113, the first cut of rooms as cells): told max, a newcomer is
   * seated in the game's open room if it holds fewer than max players present (a slot with a mailbox, heard from
   * within FRESH), else in the room with :2 after it, then :3, and on: each a room by link anyone can be sent. Read
   * from the room's liquid, so over a vapour (which writes none) a room is not yet split: the count waits for the
   * census (spine:flock-world 1.1111). */
  function roomWithSpace(base, max) {
    var n = 1;
    function look() {
      var name = n === 1 ? base : base + ':' + n;
      return read('liquid:' + name).then(function (block) {
        var t = now().getTime(), here = 0;
        slots(block || {}).forEach(function (x) { var age = t - Date.parse(x.entry['3']); if (typeof x.entry['7'] === 'string' && age < FRESH && age > -FRESH) here++; });
        if (here < max || n >= 99) return name;
        n++; return look();
      }, function () { return name; });
    }
    return look();
  }
  function join(op) {
    op = op || {};
    if (joined) return joined;
    ROOM = roomOf(op.room) || (fieldOf(op.room) ? 'pool:' + fieldOf(op.room) : '') || ROOM_TAG || (GAME ? 'pool:' + GAME : '');
    if (!ROOM) return fail('no room named: data-game="<game>" or data-room="pool:<name>" on the tag, or join({ room })');
    var word = withOf(op['with']) || WITH;   // a room by link: the game's room, and the word after it
    if (word) ROOM += ':' + word;
    var max = op.max > 1 ? Math.floor(op.max) : 0;   // a friends' room by a word is never split: it takes whoever has the link
    DIRECT = op.direct !== false;
    /* a guest keeps one name from visit to visit where the page keeps anything (a game in the site's frame keeps
     * its storage through the frame), so a reload is the same guest in the same slot, not a newcomer */
    var name = clean(op.name) || (window.beachVoice && window.beachVoice.name()) || '';
    if (!name) { try { name = localStorage.getItem('beach-room:guest') || ''; } catch (e) {} }
    if (!name) { try { name = sessionStorage.getItem('beach-room:guest') || ''; } catch (e) {} }
    if (!name) {
      name = 'guest-' + Math.floor(1000 + Math.random() * 9000);
      try { localStorage.setItem('beach-room:guest', name); } catch (e) { try { sessionStorage.setItem('beach-room:guest', name); } catch (e2) {} }
    }
    self = { id: rand(10), name: name };
    return joined = naming().then(function (n) {
      return (max && !word && !n.vapour ? roomWithSpace(ROOM, max) : Promise.resolve(ROOM)).then(function (r) { ROOM = r; return iceServers(n); }).then(function (servers) {
        ice = servers;
        var host = new URL(ROOT).hostname;
        wire = n.vapour ? new VapourWire(self, n, 'beach-room:' + host + ':' + ROOM, arrived) : new BeachWire(self, 'liquid:' + ROOM, arrived);
        return wire.start();
      }).then(function () {
        pinger = setInterval(pingAll, PING_EVERY);
        lastOp = op;
        reHost();
        return { ok: true, id: self.id, name: self.name, room: ROOM, wire: wire.kind, named: n.vapour, turn: ice.length > STUN.length };
      });
    }).catch(function (e) { joined = null; self = null; return failed(e); });
  }
  function leave() {
    if (!self) return Promise.resolve({ ok: true });
    clearInterval(pinger);
    /* goodbye said over each open channel first, so a pair joined directly hears it at once (the wire's own word
     * that a slot went quiet does not part such a pair), then every connection closed a moment later */
    var held = peers, bye = envelope('*', 'bye', null);
    Object.keys(held).forEach(function (id) { var p = held[id]; if (p.events && p.events.readyState === 'open') { try { p.events.send(JSON.stringify(bye)); } catch (e) {} } });
    setTimeout(function () { Object.keys(held).forEach(function (id) { var p = held[id]; if (p.pc) { try { p.pc.close(); } catch (e) {} } }); }, 150);
    peers = {}; lastHost = '';
    var w = wire; wire = null; self = null; joined = null;
    return (w ? w.stop() : Promise.resolve()).then(function () { return { ok: true }; });
  }

  window.beachRoom = {
    join: join, leave: leave, peers: list, send: send, on: on, off: off, ping: pingAll,
    host: hostNow, start: start, link: link,
    wire: function () { return wire ? { kind: wire.kind } : null; },
    me: function () { return self ? { id: self.id, name: self.name } : null; },
    room: function () { return ROOM; },
    joined: function () { return !!self; },
    game: GAME, beach: ROOT
  };

  /* <beach-here> — the anteroom drawn, in the page's own font and colour: who is here (● joined directly, ○ through
   * the wire, with the ping), who hosts, 'Start together' (a start in three seconds, or the 'in' attribute's
   * milliseconds, counted down on every page that carries one), and a room for friends: in the game's open room it
   * asks for a word (an easy one offered, the link it makes shown as it is typed) and opens that room by its link,
   * and in a room by link it hands that link on. The attribute 'join'
   * enters the room itself; 'label' names the start; a game that sets el.body = function () { … } has what it
   * returns carried with the start (a match's seating, say). A game listens for beachRoom.on('start') to begin. */
  if (window.customElements && !customElements.get('beach-here')) {
    var STYLE = 'beach-here{display:block;font:inherit;color:inherit}beach-here .bh-who{margin:0 0 .4em;line-height:1.5}'
      + 'beach-here .bh-row{display:flex;flex-wrap:wrap;gap:.5em;align-items:center}beach-here button{font:inherit;color:inherit;background:transparent;'
      + 'border:1px solid currentColor;border-radius:999px;padding:.35em .9em;cursor:pointer}beach-here button[disabled]{opacity:.5;cursor:default}'
      + 'beach-here .bh-count{font-size:1.4em;font-weight:700;min-height:1.3em;margin:.3em 0 0}beach-here .bh-link{font-size:.85em;opacity:.8;word-break:break-all;margin:.4em 0 0}'
      + 'beach-here .bh-ask{margin:.5em 0 0}beach-here .bh-ask label{display:flex;flex-wrap:wrap;gap:.4em;align-items:center}'
      + 'beach-here .bh-word{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:.4em;padding:.3em .5em;width:13em;max-width:100%}'
      + 'beach-here .bh-see{font-size:.85em;opacity:.8;word-break:break-all;margin:.3em 0}';
    /* a word for a room of friends: offered easy (two words and a number), taken as typed and made a link's word */
    var FIRST = ['amber', 'brisk', 'calm', 'dusk', 'early', 'fern', 'gold', 'high', 'iron', 'jade', 'kind', 'late', 'misty', 'north', 'oak', 'quiet'];
    var SECOND = ['heron', 'wren', 'finch', 'kite', 'rook', 'swift', 'tern', 'owl', 'crane', 'lark', 'plover', 'curlew', 'dunlin', 'merlin', 'raven', 'swallow'];
    var pick = function (a) { return a[Math.floor(Math.random() * a.length)]; };
    var offerWord = function () { return pick(FIRST) + '-' + pick(SECOND) + '-' + (10 + Math.floor(Math.random() * 90)); };
    var wordOf = function (v) { return String(v || '').toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-+/, '').slice(0, 32).replace(/-+$/, ''); };
    customElements.define('beach-here', (function () {
      function Here() { return Reflect.construct(HTMLElement, [], Here); }
      Here.prototype = Object.create(HTMLElement.prototype);
      Here.prototype.constructor = Here;
      Here.prototype.connectedCallback = function () {
        var el = this, offs = [], tick = 0, linkShown = '';
        if (!document.getElementById('beach-here-style')) { var st = document.createElement('style'); st.id = 'beach-here-style'; st.textContent = STYLE; (document.head || document.documentElement).appendChild(st); }
        el.innerHTML = '<p class="bh-who"></p><div class="bh-row"><button type="button" class="bh-go"></button><button type="button" class="bh-friends"></button></div><div class="bh-ask" hidden><label>A word for your room <input class="bh-word" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go"></label><p class="bh-see"></p><button type="button" class="bh-make">Go to that room</button></div>'
          + '<p class="bh-count" aria-live="polite"></p><p class="bh-link" hidden></p>';
        var who = el.querySelector('.bh-who'), go = el.querySelector('.bh-go'), friends = el.querySelector('.bh-friends'), count = el.querySelector('.bh-count'), lk = el.querySelector('.bh-link');
        var ask = el.querySelector('.bh-ask'), word = el.querySelector('.bh-word'), see = el.querySelector('.bh-see'), make = el.querySelector('.bh-make');
        function preview() { var w = wordOf(word.value); make.disabled = !w; see.textContent = w ? 'Friends join by this link: ' + link(w) : 'A word of letters, numbers and hyphens.'; return w; }
        function goTo() { var w = preview(); if (!w) return; var url = link(w); try { (window.top || window).location.href = url; } catch (e) { location.href = url; } }
        word.addEventListener('input', preview);
        word.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); goTo(); } });
        make.addEventListener('click', goTo);
        function ms() { var v = +el.getAttribute('in'); return v > 0 ? v : 3000; }
        function draw() {
          var me = beachRoom.me(), h = hostNow();
          if (!me) { who.textContent = 'Not in the room yet.'; go.disabled = true; friends.hidden = true; return; }
          var bits = [me.name + ' (you' + (h && h.me ? ', hosting' : '') + ')'];
          list().forEach(function (p) { bits.push((p.direct ? '● ' : '○ ') + (p.name || 'someone') + (h && h.id === p.id ? ' (hosting)' : '') + (p.ping.direct != null ? ' ' + p.ping.direct + ' ms' : p.direct ? '' : ' through the wire')); });
          who.textContent = 'Here: ' + bits.join(' · ');
          go.disabled = false; go.textContent = el.getAttribute('label') || 'Start together';
          var sub = String(ROOM).split(':').length > 2;
          friends.hidden = false; friends.textContent = sub ? 'Share this room' : 'A room for friends';
          if (sub) ask.hidden = true;
          if (sub && !linkShown) { linkShown = link(); lk.textContent = 'Friends join by this link: ' + linkShown; lk.hidden = false; }
        }
        function countdown(x) {
          clearInterval(tick);
          function paint() {
            var left = x.at - Date.now();
            count.textContent = left > 0 ? (x.me ? 'You' : (x.name || 'Someone')) + ' started it: ' + Math.ceil(left / 1000) : 'Go';
            if (left <= 0) { clearInterval(tick); setTimeout(function () { if (count.textContent === 'Go') count.textContent = ''; }, 1500); }
          }
          paint(); tick = setInterval(paint, 200);
        }
        go.addEventListener('click', function () { start({ 'in': ms(), body: typeof el.body === 'function' ? el.body() : undefined }); });
        friends.addEventListener('click', function () {
          var sub = String(ROOM).split(':').length > 2;
          if (!sub) {   // in the game's open room: a word asked for (one offered), then into that room by its link, whose page shows it
            ask.hidden = !ask.hidden;
            if (!ask.hidden) { if (!word.value) word.value = offerWord(); preview(); try { word.focus(); word.select(); } catch (e) {} }
            return;
          }
          var url = link();
          var said = function (t) { lk.textContent = t; lk.hidden = false; };
          if (navigator.share) navigator.share({ url: url, title: document.title }).catch(function () {});
          else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { said('Link copied: ' + url); }, function () { said('Friends join by this link: ' + url); });
          else said('Friends join by this link: ' + url);
        });
        ['peer', 'gone', 'direct', 'ping', 'host'].forEach(function (e) { offs.push(on(e, draw)); });
        offs.push(on('start', countdown));
        el.__stop = function () { offs.forEach(function (f) { f(); }); clearInterval(tick); };
        draw();
        if (el.hasAttribute('join') && !self) join({}).then(draw); else if (joined) joined.then(draw);
      };
      Here.prototype.disconnectedCallback = function () { if (this.__stop) this.__stop(); };
      return Here;
    })());
  }
})();
