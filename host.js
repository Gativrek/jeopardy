'use strict';
/* Host control panel. Owns the game state, the PeerJS room, and drives the board window over a BroadcastChannel. */
const { $, $$, esc, fmt } = JP;
const H = {
  game: null, st: null, hist: [],
  peer: null, peerGen: 0, net: 'offline', conns: new Map(), rtt: {},
  chan: new BroadcastChannel('jp-board'), boardWin: null,
  resolveTimer: null, armAt: 0
};
const DEFAULTS = { fair: 'rt', window: 300, lockout: 250, buzzTimer: 0, answerTimer: 0, finalTimer: 30, autoRearm: true, negative: true, autoplay: true, lobbyQR: true };
const SAVE_KEY = 'jp-host-state', ROOM_KEY = 'jp-room', SET_KEY = 'jp-settings';

const toast = msg => { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), 2200); };
const S = () => H.st;
const P = id => H.st.players.find(p => p.id === id);
const R = () => H.game.data.rounds[H.st.round];
const key = (r, c, i) => `${r}-${c}-${i}`;
const clueAt = (r, c, i) => H.game.data.rounds[r]?.categories[c]?.clues[i];
const playable = q => !!(q && (q.clue || q.media));
const roundDone = (r = H.st.round) => H.game.data.rounds[r].categories.every((c, ci) => c.clues.every((q, i) => !playable(q) || H.st.used[key(r, ci, i)]));
const lowestId = () => [...H.st.players].sort((a, b) => a.score - b.score)[0]?.id || null;
const loadSettings = () => { try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(SET_KEY) || '{}')); } catch { return { ...DEFAULTS }; } };

function newState(gameId) {
  return {
    v: 1, gameId, room: localStorage.getItem(ROOM_KEY) || JP.roomCode(), settings: loadSettings(),
    players: [], round: 0, used: {}, controlId: null, phase: 'lobby', cur: null,
    buzz: { armed: false, armId: 0, excluded: [], winner: null, queue: [], timeUp: false },
    showAnswer: false, timer: null, lastResult: null,
    dd: { playerId: null, wager: null },
    fin: null
  };
}

/* ---------------- persistence / undo ---------------- */
const save = () => { if (H.st) localStorage.setItem(SAVE_KEY, JSON.stringify(H.st)); };
function snap(label) { H.hist.push({ label, s: JSON.stringify(H.st) }); if (H.hist.length > 100) H.hist.shift(); }
function undo() {
  const h = H.hist.pop(); if (!h) return toast('Nothing to undo');
  const keep = { settings: H.st.settings, room: H.st.room };
  H.st = Object.assign(JSON.parse(h.s), keep);
  H.st.players.forEach(p => p.connected = H.conns.has(p.id));
  clearTimeout(H.resolveTimer); H.resolveTimer = null;
  H.st.buzz.armed = false;
  commit(); toast('Undid: ' + h.label);
}
function commit() { save(); renderHost(); sendBoard(); sendViews(); }

/* ---------------- game flow ---------------- */
function resetBuzz() {
  clearTimeout(H.resolveTimer); H.resolveTimer = null;
  const b = H.st.buzz;
  H.st.buzz = { armed: false, armId: b.armId, excluded: [], winner: null, queue: [], timeUp: false };
}
function openClue(c, i) {
  const s = S(), r = s.round, q = clueAt(r, c, i);
  if (s.phase !== 'board' || !playable(q) || s.used[key(r, c, i)]) return;
  snap('open clue');
  s.used[key(r, c, i)] = true;
  s.cur = { r, c, i, value: +q.value || 0, dd: !!q.dd, done: false };
  resetBuzz(); s.showAnswer = false; s.timer = null; s.lastResult = null;
  if (q.dd) {
    s.phase = 'dd_wager';
    s.dd = { playerId: P(s.controlId) ? s.controlId : lowestId(), wager: null };
  } else if (q.allplay) {
    s.phase = 'ap_wager';
    s.ap = { wagers: {}, answers: {}, judged: {}, mults: {}, deltas: {}, open: 'wager', showResults: false, forced: !!q.apForceMax, ready: {} };
    if (q.apForceMax) s.players.forEach(p => s.ap.wagers[p.id] = s.cur.value);   // everyone plays for the full value
  } else s.phase = 'clue';
  commit();
}
function arm() {
  const s = S(), b = s.buzz;
  if (s.phase !== 'clue' || s.cur.done || b.winner || b.armed) return;
  if (!s.players.some(p => !b.excluded.includes(p.id))) return toast('Everyone is locked out on this clue');
  b.armed = true; b.armId++; b.queue = []; b.timeUp = false; H.armAt = performance.now();
  const t = s.settings.buzzTimer;
  s.timer = t ? { end: Date.now() + t * 1000, dur: t * 1000, kind: 'buzz' } : null;
  commit();
}
function onBuzz(pid, m) {
  const s = S(), b = s.buzz;
  if (s.phase !== 'clue' || !b.armed || m.armId !== b.armId || b.excluded.includes(pid) || b.queue.some(x => x.id === pid)) return;
  const rt = Math.max(0, Math.min(+m.rt || 0, 120000));
  b.queue.push({ id: pid, rt: Math.round(rt), at: Math.round(performance.now() - H.armAt) });
  if (s.settings.fair === 'arrival') setWinner(pid);
  else { if (!H.resolveTimer) H.resolveTimer = setTimeout(resolveBuzz, s.settings.window); renderHost(); }
}
function resolveBuzz() {
  H.resolveTimer = null;
  const b = S().buzz; if (!b.armed || !b.queue.length) return;
  const best = [...b.queue].sort((x, y) => x.rt - y.rt || x.at - y.at)[0];
  setWinner(best.id);
}
function setWinner(pid) {
  const s = S(); s.buzz.armed = false; s.buzz.winner = pid;
  const t = s.settings.answerTimer;
  s.timer = t ? { end: Date.now() + t * 1000, dur: t * 1000, kind: 'answer' } : null;
  commit();
}
// The clue being judged right now (a board clue, or Final Jeopardy).
function judgedClue() {
  const s = S();
  if ((s.phase === 'clue' || s.phase === 'dd_clue' || s.phase.startsWith('ap_')) && s.cur) return clueAt(s.cur.r, s.cur.c, s.cur.i);
  if (s.phase.startsWith('final')) return H.game.data.final;
  return null;
}
// alt = true awards the alternate answer, scaled by its multiplier
function judge(ok, alt = false) {
  const s = S(), q = judgedClue();
  if (alt && !JP.hasAlt(q)) return;
  const mult = alt ? JP.altMult(q) : 1, tag = alt ? ` alt x${mult}` : '';
  if (s.phase === 'ap_judge') return apJudge(apNext(), ok, mult);
  if (s.phase === 'clue' && s.buzz.winner && !s.cur.done) {
    const p = P(s.buzz.winner), v = s.cur.value;
    snap(`${ok ? 'correct' + tag : 'incorrect'} (${p.name})`);
    s.timer = null;
    if (ok) {
      const g = Math.round(v * mult);
      p.score += g; s.controlId = p.id; s.cur.done = true; s.showAnswer = true; s.cur.mult = mult;
      s.lastResult = { id: p.id, delta: g };
    } else {
      const d = s.settings.negative ? -v : 0; p.score += d;
      s.lastResult = { id: p.id, delta: d };
      s.buzz.excluded.push(p.id); s.buzz.winner = null;
      const left = s.players.filter(x => x.connected && !s.buzz.excluded.includes(x.id));
      if (s.settings.autoRearm && left.length) { save(); arm(); return; }
    }
    commit();
  } else if (s.phase === 'dd_clue' && !s.cur.done) {
    const p = P(s.dd.playerId); if (!p) return;
    const w = s.dd.wager || 0, d = ok ? Math.round(w * mult) : -w;
    snap(`daily double ${ok ? 'correct' + tag : 'incorrect'} (${p.name})`);
    p.score += d; s.cur.done = true; s.showAnswer = true; s.timer = null; if (ok) s.cur.mult = mult;
    s.lastResult = { id: p.id, delta: d };
    commit();
  } else if (s.phase === 'final_judge') judgeFinal(ok, mult);
}
function reveal() {
  const s = S();
  if (s.phase === 'clue' || s.phase === 'dd_clue') {
    clearTimeout(H.resolveTimer); H.resolveTimer = null;
    s.buzz.armed = false; s.cur.done = true; s.showAnswer = true; s.timer = null; commit();
  } else if (s.phase === 'final_judge' || s.phase === 'final_clue' || s.phase === 'ap_judge') { s.showAnswer = !s.showAnswer; commit(); }
}
function toBoard() {
  const s = S();
  if (!['clue', 'dd_clue', 'dd_wager', 'ap_wager', 'ap_clue', 'ap_judge'].includes(s.phase)) return;
  if (s.phase === 'dd_wager' && !confirm('Leave this Daily Double without playing it? (Undo can bring it back.)')) return;
  if ((s.phase === 'ap_wager' || s.phase === 'ap_clue') && !confirm('Leave this clue before everyone has answered? (Undo can bring it back.)')) return;
  if (s.phase === 'ap_judge') { const left = apIn().filter(id => !(id in s.ap.judged)); if (left.length && !confirm(`Not judged yet: ${left.map(id => P(id)?.name).join(', ')}. Leave anyway?`)) return; }
  s.ap = null;
  s.phase = 'board'; s.cur = null; s.showAnswer = false; s.timer = null; s.lastResult = null; resetBuzz();
  commit();
}
function setRound(n) {
  const s = S(); if (n < 0 || n >= H.game.data.rounds.length) return;
  snap('change round');
  s.round = n; s.phase = 'board'; s.cur = null; s.showAnswer = false; s.timer = null; s.lastResult = null; resetBuzz();
  s.controlId = lowestId();
  commit();
}
/* Daily Double */
const ddLimits = pid => { const p = P(pid), max = Math.max(p ? p.score : 0, JP.roundMax(R())); return { min: Math.min(5, max), max }; };
function setDDWager(pid, amt) {
  const s = S(); if (s.phase !== 'dd_wager' || pid !== s.dd.playerId) return;
  const { min, max } = ddLimits(pid); amt = Math.round(+amt);
  if (!Number.isFinite(amt)) return;
  s.dd.wager = Math.max(min, Math.min(max, amt)); commit();
}
/* Everyone plays: each player may wager $0 up to the clue value, then types a response */
const apMax = () => S().cur?.value || 0;
const apIn = () => S().players.filter(p => (S().ap.wagers[p.id] || 0) > 0).map(p => p.id);
const apNext = () => apIn().find(id => !(id in S().ap.judged));
function setAPWager(pid, amt) {
  const s = S(); if (s.phase !== 'ap_wager' || !P(pid) || s.ap.forced) return;
  amt = Math.round(+amt); if (!Number.isFinite(amt)) return;
  s.ap.wagers[pid] = Math.max(0, Math.min(apMax(), amt)); commit();
}
function apShowClue() {
  const s = S(); if (s.phase !== 'ap_wager') return;
  if (!apIn().length && !confirm('Nobody has wagered yet. Show the clue anyway?')) return;
  snap('show everyone-plays clue');
  if (s.ap.forced) s.players.forEach(p => s.ap.wagers[p.id] = apMax());   // includes anyone who joined meanwhile
  s.phase = 'ap_clue'; s.ap.open = 'answer';
  const t = s.settings.finalTimer; s.timer = t ? { end: Date.now() + t * 1000, dur: t * 1000, kind: 'ap' } : null;
  commit();
}
function apLock() { const s = S(); if (s.phase !== 'ap_clue') return; s.ap.open = 'closed'; s.phase = 'ap_judge'; s.timer = null; commit(); }
function apJudge(pid, ok, mult = 1) {
  const s = S(), a = s.ap; if (s.phase !== 'ap_judge' || !pid || pid in a.judged) return;
  const p = P(pid); if (!p) return;
  const w = a.wagers[pid] || 0, d = ok ? Math.round(w * mult) : -w;
  snap(`everyone plays: ${p.name} ${ok ? 'correct' + (mult !== 1 ? ' x' + mult : '') : 'wrong'}`);
  p.score += d; a.judged[pid] = ok; a.mults[pid] = ok ? mult : 1; a.deltas[pid] = d;
  s.lastResult = { id: pid, delta: d };
  commit();
}
function apResults() {
  const s = S(); if (s.phase !== 'ap_judge') return;
  const left = apIn().filter(id => !(id in s.ap.judged));
  if (left.length && !confirm(`Not judged yet: ${left.map(id => P(id)?.name).join(', ')}. Show results anyway?`)) return;
  s.ap.showResults = true; s.showAnswer = true; s.cur.done = true; commit();
}
function revealDD() {
  const s = S(); if (s.phase !== 'dd_wager') return;
  if (!P(s.dd.playerId)) return toast('Pick who plays the Daily Double');
  if (s.dd.wager == null) return toast('No wager yet');
  snap('reveal daily double'); s.phase = 'dd_clue'; commit();
}
/* Final Jeopardy */
function goFinal() {
  const s = S();
  if (!H.game.data.final.clue && !H.game.data.final.media) return toast('This game has no Final Jeopardy clue');
  snap('start final');
  s.phase = 'final_cat'; s.cur = null; s.showAnswer = false; s.timer = null; s.lastResult = null; resetBuzz();
  const pts = H.game.data.final.scoring === 'points';
  s.fin = { eligible: s.players.filter(p => pts || p.score > 0).map(p => p.id), wagers: {}, answers: {}, images: {}, deltas: {}, mults: {}, open: null, order: [], idx: 0, stage: 0, judged: {} };
  commit();
}
const finMax = pid => Math.max(0, P(pid)?.score || 0);
function setFinalWager(pid, amt) {
  const f = S().fin; if (!f || !f.eligible.includes(pid) || S().phase !== 'final_cat') return;
  amt = Math.round(+amt); if (!Number.isFinite(amt)) return;
  f.wagers[pid] = Math.max(0, Math.min(finMax(pid), amt)); commit();
}
function showFinalClue() {
  const s = S(), f = s.fin; if (s.phase !== 'final_cat') return;
  const pts = finPoints();
  const missing = pts ? [] : f.eligible.filter(id => f.wagers[id] == null).map(id => P(id)?.name);
  if (!f.eligible.length && !confirm('Nobody is playing Final Jeopardy. Show the clue anyway?')) return;
  if (missing.length && !confirm(`No wager yet from: ${missing.join(', ')}. They will wager $0. Continue?`)) return;
  snap('show final clue');
  f.eligible.forEach(id => { if (f.wagers[id] == null) f.wagers[id] = 0; });
  s.phase = 'final_clue'; f.open = 'answer';
  const t = +H.game.data.final.time || s.settings.finalTimer; s.timer = t ? { end: Date.now() + t * 1000, dur: t * 1000, kind: 'final' } : null;
  commit();
}
function lockFinal() {
  const s = S(), f = s.fin; if (s.phase !== 'final_clue') return;
  f.open = 'closed'; s.phase = 'final_judge'; s.timer = null;
  f.order = [...f.eligible].sort((a, b) => (P(a)?.score || 0) - (P(b)?.score || 0));
  f.idx = -1; f.stage = 0; s.showAnswer = true; commit();   // idx -1: the board shows the correct response first
}
function finalStep() {
  const s = S(), f = s.fin; if (s.phase !== 'final_judge') return;
  if (f.idx >= f.order.length) return endGame();
  if (f.idx === -1) { f.idx = 0; f.stage = 0; commit(); return; }
  if (f.stage === 0) { f.stage = 1; commit(); }
  else if (f.stage === 2) { f.idx++; f.stage = 0; commit(); }
}
function judgeFinal(ok, mult = 1) {
  const s = S(), f = s.fin, pid = f.order[f.idx]; if (!pid || f.stage !== 1) return;
  const p = P(pid), w = f.wagers[pid] || 0;
  snap(`final ${ok ? 'correct' + (mult !== 1 ? ' x' + mult : '') : 'incorrect'} (${p?.name})`);
  const d = ok ? Math.round(w * mult) : -w;
  if (p) p.score += d;
  f.judged[pid] = ok; f.mults = f.mults || {}; f.mults[pid] = ok ? mult : 1; f.deltas = f.deltas || {}; f.deltas[pid] = d; f.stage = 2;
  s.lastResult = { id: pid, delta: d }; commit();
}
// host awards any number of points (points mode, or a custom amount in wager mode)
function finalPoints(pts) {
  const s = S(), f = s.fin, pid = f.order[f.idx]; if (!pid || f.stage !== 1) return;
  pts = Math.round(+pts); if (!Number.isFinite(pts)) return toast('Type a number of points');
  const p = P(pid);
  snap(`final ${pts >= 0 ? '+' : ''}${pts} (${p?.name})`);
  if (p) p.score += pts;
  f.judged[pid] = pts > 0; f.mults = f.mults || {}; f.mults[pid] = 1; f.deltas = f.deltas || {}; f.deltas[pid] = pts; f.stage = 2;
  s.lastResult = { id: pid, delta: pts }; commit();
}
const finPoints = () => H.game.data.final.scoring === 'points';
const finImage = () => H.game.data.final.responseType === 'image';
async function onFinalImage(pid, m) {
  const f = S().fin;
  if (S().phase !== 'final_clue' || !f || f.open !== 'answer' || !f.eligible.includes(pid) || !finImage()) return;
  const data = m.data instanceof ArrayBuffer || ArrayBuffer.isView(m.data) ? m.data : null;   // PeerJS may deliver a Uint8Array
  if (!data || data.byteLength > 12e6) return;
  const mime = /^image\/(png|jpeg|webp|gif)$/.test(m.mime) ? m.mime : 'image/jpeg';
  const file = `resp_${pid}_${Date.now()}.${mime.split('/')[1].replace('jpeg', 'jpg')}`;
  await JP.putMedia(H.game.id, file, new Blob([data], { type: mime }));
  f.images = f.images || {}; f.images[pid] = file;
  commit();
}
function endGame() { const s = S(); snap('finish game'); s.phase = 'end'; s.timer = null; commit(); }

/* players */
function adjust(pid, sign) {
  const p = P(pid); if (!p) return;
  const v = S().cur?.value || (R().categories[0]?.clues[0]?.value) || 100;
  snap(`adjust ${p.name}`); p.score += sign * v; commit();
}

/* timers */
setInterval(() => {
  const s = H.st; if (!s || !s.timer) return;
  const left = s.timer.end - Date.now();
  const el = $('#timerLeft'); if (el) el.textContent = Math.max(0, Math.ceil(left / 1000)) + 's';
  if (left > 0) return;
  if (s.timer.kind === 'buzz') {
    if (s.buzz.armed && !s.buzz.winner && !H.resolveTimer) { s.buzz.armed = false; s.buzz.timeUp = true; }
    s.timer = null; commit();
  } else if (s.timer.kind === 'final') { s.timer = null; lockFinal(); }
  else if (s.timer.kind === 'ap') { s.timer = null; apLock(); }
  else { s.timer = null; commit(); }
}, 150);

/* ---------------- networking ---------------- */
function startPeer() {
  const gen = ++H.peerGen;
  if (H.peer) try { H.peer.destroy(); } catch {}
  H.net = 'connecting'; renderNet();
  const peer = H.peer = new Peer(JP.PEER_PREFIX + H.st.room, JP.peerOptions());
  const restart = (why, ms) => {
    if (gen !== H.peerGen) return;
    const next = ++H.peerGen;
    try { peer.destroy(); } catch {}
    H.net = why; renderNet();
    setTimeout(() => { if (next === H.peerGen && H.st) startPeer(); }, ms);
  };
  peer.on('open', () => { if (gen !== H.peerGen) return; H.net = 'online'; renderNet(); });
  peer.on('connection', conn => setupConn(conn));
  peer.on('disconnected', () => {
    if (gen !== H.peerGen || peer.destroyed) return;
    H.net = 'reconnecting'; renderNet();
    setTimeout(() => { if (gen === H.peerGen && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500);
  });
  peer.on('error', err => {
    console.warn('peer error', err.type, err);
    if (err.type === 'unavailable-id') restart('room code busy, retrying...', 3000);
    else if (['network', 'server-error', 'socket-error', 'socket-closed', 'browser-incompatible'].includes(err.type)) restart('network error (' + err.type + '), retrying...', 3000);
  });
}
function setupConn(conn) {
  conn.on('data', m => { try { onMsg(conn, m); } catch (e) { console.error(e); } });
  conn.on('close', () => dropConn(conn));
  conn.on('error', () => dropConn(conn));
}
function dropConn(conn) {
  if (!conn.pid || H.conns.get(conn.pid) !== conn) return;
  H.conns.delete(conn.pid);
  const p = P(conn.pid); if (p) { p.connected = false; commit(); }
}
function onMsg(conn, m) {
  if (!m || typeof m !== 'object' || !H.st) return;
  if (m.t === 'hello') {
    const pid = String(m.clientId || '').slice(0, 40); if (!pid) return;
    const name = String(m.name || '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'Player';
    const old = H.conns.get(pid); if (old && old !== conn) { old.pid = null; try { old.close(); } catch {} }
    conn.pid = pid; H.conns.set(pid, conn);
    let p = P(pid);
    if (!p) { p = { id: pid, name, score: 0, connected: true }; H.st.players.push(p); if (!H.st.controlId) H.st.controlId = pid; }
    p.name = name; p.connected = true;
    commit(); return;
  }
  const pid = conn.pid; if (!pid || !P(pid)) return;
  if (m.t === 'pong') { H.rtt[pid] = Math.round(performance.now() - m.ts); return; }
  if (m.t === 'buzz') return onBuzz(pid, m);
  if (m.t === 'wager') { if (S().phase === 'dd_wager') setDDWager(pid, m.amount); else if (S().phase === 'ap_wager') setAPWager(pid, m.amount); else if (S().fin?.open === 'wager') setFinalWager(pid, m.amount); return; }
  if (m.t === 'finalImage') { onFinalImage(pid, m); return; }
  if (m.t === 'ready') { const a = S().ap; if (S().phase === 'ap_wager' && a && a.forced) { a.ready = a.ready || {}; a.ready[pid] = true; commit(); } return; }
  if (m.t === 'final') {
    const a = S().ap;
    if (S().phase === 'ap_clue' && a && a.open === 'answer' && (a.wagers[pid] || 0) > 0) { a.answers[pid] = String(m.text || '').slice(0, 200); save(); renderHost(); return; }
    const f = S().fin; if (!f || f.open !== 'answer' || !f.eligible.includes(pid)) return;
    f.answers[pid] = String(m.text || '').slice(0, 200); save(); renderHost(); return;
  }
}
setInterval(() => {
  for (const [, c] of H.conns) if (c.open) try { c.send({ t: 'ping', ts: performance.now() }); } catch {}
}, 2000);

function viewFor(pid) {
  const s = S(), p = P(pid), b = s.buzz, f = s.fin;
  const v = {
    t: 'view', phase: s.phase, title: H.game.data.title, round: R()?.name,
    players: s.players.map(({ id, name, score, connected }) => ({ id, name, score, connected })),
    controlId: s.controlId, me: { id: pid, name: p?.name, score: p?.score ?? 0 }, lockout: s.settings.lockout,
    buzz: {
      open: s.phase === 'clue' && !s.cur?.done && !b.winner && !b.timeUp && !b.excluded.includes(pid),
      armed: b.armed, armId: b.armId, excluded: b.excluded.includes(pid), winner: b.winner, winnerName: P(b.winner)?.name || null
    },
    req: null, msg: ''
  };
  if (s.phase === 'lobby') v.msg = "You're in! Waiting for the host to start.";
  if (s.phase === 'board') v.msg = s.controlId === pid ? 'You have control. Pick the next clue.' : (P(s.controlId) ? P(s.controlId).name + ' is picking.' : 'Waiting for the host.');
  if (s.phase === 'clue' && s.cur?.done) v.msg = 'Clue over.';
  if (s.phase === 'dd_wager' || s.phase === 'dd_clue') {
    const dp = P(s.dd.playerId);
    if (pid === s.dd.playerId && s.phase === 'dd_wager') { const l = ddLimits(pid); v.req = { kind: 'wager', ctx: 'dd', min: l.min, max: l.max, value: s.dd.wager }; }
    v.msg = pid === s.dd.playerId ? (s.phase === 'dd_clue' ? 'Your Daily Double. Answer out loud.' : 'Daily Double! Make your wager.') : `Daily Double for ${dp?.name || '...'}.`;
  }
  if (f && s.phase.startsWith('final')) {
    const el = f.eligible.includes(pid);
    v.final = { category: H.game.data.final.category, eligible: el };
    if (s.phase === 'final_cat' && finPoints()) v.msg = el ? 'Final Jeopardy is next. No wagers: the host awards points.' : 'Watch along.';
    else if (s.phase === 'final_cat') {
      if (el && f.open === 'wager') v.req = { kind: 'wager', ctx: 'final', min: 0, max: finMax(pid), value: f.wagers[pid] ?? null };
      v.msg = el ? (f.open === 'wager' ? 'Final Jeopardy. Wager secretly.' : 'Final Jeopardy is next. Wagers open soon.') : 'Final Jeopardy: you need a positive score to play. Watch along.';
    }
    if (s.phase === 'final_clue') {
      if (el) v.req = { kind: finImage() ? 'image' : 'answer', value: f.answers[pid] || '', hasImage: !!(f.images || {})[pid], left: s.timer ? Math.max(0, s.timer.end - Date.now()) : null, title: 'Final Jeopardy', category: H.game.data.final.category };
      v.msg = el ? (finImage() ? 'Send your picture.' : 'Write your response.') : 'Watch along.';
    }
    if (s.phase === 'final_judge') v.msg = 'Responses locked. Revealing...';
  }
  if (s.phase.startsWith('ap_') && s.ap) {
    const a = s.ap, w = a.wagers[pid], cat = R().categories[s.cur.c].name;
    if (s.phase === 'ap_wager' && a.forced) {
      const rd = !!(a.ready || {})[pid];
      v.apReady = { done: rd };
      v.msg = rd ? `Ready! Everyone plays for ${fmt(apMax())}.` : `Everyone plays for ${fmt(apMax())}. Tap the button when you're ready.`;
    }
    else if (s.phase === 'ap_wager') {
      v.req = { kind: 'wager', ctx: 'ap', min: 0, max: apMax(), value: w ?? null, title: 'Everyone plays', category: cat, allowSkip: true };
      v.msg = `Everyone plays! Wager up to ${fmt(apMax())}, or sit this one out.`;
    }
    if (s.phase === 'ap_clue') {
      if (w > 0) v.req = { kind: 'answer', value: a.answers[pid] || '', left: s.timer ? Math.max(0, s.timer.end - Date.now()) : null, title: 'Everyone plays', category: cat };
      v.msg = w > 0 ? `You wagered ${fmt(w)}. Write your response.` : 'You sat this one out.';
    }
    if (s.phase === 'ap_judge') v.msg = pid in a.judged ? `${a.judged[pid] ? 'Correct' : 'Incorrect'}: ${fmt(a.deltas[pid])}` : w > 0 ? 'Responses locked. Judging...' : 'You sat this one out.';
  }
  if (s.phase === 'end') { const top = Math.max(...s.players.map(x => x.score)); v.msg = p && p.score === top ? 'Game over. You won!' : 'Game over!'; }
  return v;
}
function sendViews() {
  for (const [pid, c] of H.conns) if (c.open) try { c.send(viewFor(pid)); } catch (e) { console.warn(e); }
}

/* ---------------- board window ---------------- */
function boardState() {
  const s = S(), g = H.game.data, r = g.rounds[s.round];
  const bs = {
    t: 'state', gameId: H.game.id, title: g.title, phase: s.phase, roundIdx: s.round, roundName: r?.name || '',
    autoplay: s.settings.autoplay,
    cats: r ? r.categories.map(c => c.name) : [],
    catImages: r ? r.categories.map(c => c.image ? c.image.file : null) : [],
    grid: r ? r.categories.map((c, ci) => c.clues.map((q, i) => ({ v: +q.value || 0, used: !!s.used[key(s.round, ci, i)] || !playable(q) }))) : [],
    players: s.players.map(({ id, name, score, connected }) => ({ id, name, score, connected })), controlId: s.controlId,
    buzz: { armed: s.buzz.armed, winner: s.buzz.winner, winnerName: P(s.buzz.winner)?.name || null, timeUp: s.buzz.timeUp },
    timer: s.timer, showAnswer: s.showAnswer, result: s.lastResult
  };
  if (s.cur) {
    const q = clueAt(s.cur.r, s.cur.c, s.cur.i);
    const cat = g.rounds[s.cur.r].categories[s.cur.c];
    bs.clue = { key: key(s.cur.r, s.cur.c, s.cur.i), cat: cat.name, catImage: cat.image ? cat.image.file : null, value: s.cur.value, dd: s.cur.dd, text: q.clue, media: q.media,
      music: q.music || null, answerMedia: s.showAnswer ? q.answerMedia || null : null,
      answer: s.showAnswer ? q.answer : null, alt: s.showAnswer && JP.hasAlt(q) ? { text: q.altAnswer, mult: JP.altMult(q) } : null };
  }
  if (s.phase.startsWith('dd')) bs.dd = { name: P(s.dd.playerId)?.name || '', wager: s.dd.wager };
  if (s.fin && s.phase.startsWith('final')) {
    const f = s.fin, F = g.final;
    bs.final = {
      category: F.category, clue: s.phase === 'final_cat' ? null : { key: 'final', text: F.clue, media: F.media, music: F.music || null },
      answer: s.showAnswer ? F.answer : null, answerMedia: s.showAnswer ? F.answerMedia : null, mode: F.scoring === 'points' ? 'points' : 'wager', alt: s.showAnswer && JP.hasAlt(F) ? { text: F.altAnswer, mult: JP.altMult(F) } : null,
      wagersIn: f.eligible.filter(id => f.wagers[id] != null).length, eligible: f.eligible.length, open: f.open
    };
    if (s.phase === 'final_judge') {
      const pid = f.order[f.idx];
      bs.final.reveal = f.idx === -1 ? { intro: true } : pid ? {
        name: P(pid)?.name, stage: f.stage, answer: f.stage >= 1 ? (f.answers[pid] || '') : null, image: f.stage >= 1 ? (f.images || {})[pid] || null : null,
        wager: f.stage >= 2 && !finPoints() ? f.wagers[pid] || 0 : null, delta: f.stage >= 2 ? (f.deltas || {})[pid] ?? null : null,
        correct: f.stage >= 2 ? f.judged[pid] : null, mult: f.stage >= 2 ? (f.mults || {})[pid] || 1 : null, n: f.idx + 1, of: f.order.length } : { done: true };
    }
  }
  if (s.phase.startsWith('ap_') && s.ap) {
    const a = s.ap, ins = apIn();
    bs.ap = {
      max: apMax(), forced: !!a.forced, ready: s.players.filter(p => (a.ready || {})[p.id]).length, wagersIn: Object.keys(a.wagers).length, playing: ins.length, total: s.players.length, showResults: a.showResults,
      results: a.showResults ? ins.map(id => ({ name: P(id)?.name || '', answer: a.answers[id] || '', delta: id in a.deltas ? a.deltas[id] : null })) : null
    };
  }
  if (s.phase === 'lobby') {
    const q = JP.peerQuery(); q.set('room', s.room);
    bs.lobby = { music: H.game.data.lobbyMusic || null, room: s.room, site: new URL('play.html', location.href).href.replace(/^https?:\/\//, ''), link: s.settings.lobbyQR ? joinLink() : null };
  }
  if (s.phase === 'end') bs.standings = [...s.players].sort((a, b) => b.score - a.score).map(({ name, score }) => ({ name, score }));
  return bs;
}
const sendBoard = () => { if (H.st && H.game) H.chan.postMessage(boardState()); };
H.chan.onmessage = e => { if (e.data?.t === 'hello') sendBoard(); };
const media = cmd => H.chan.postMessage({ t: 'media', cmd });
function openBoard() {
  const q = JP.peerQuery().toString();
  H.boardWin = window.open('board.html' + (q ? '?' + q : ''), 'jp-board', 'width=1280,height=760');
  if (!H.boardWin) alert('The popup was blocked. Allow popups for this site, or open board.html in a new window yourself.');
}

/* ---------------- rendering ---------------- */
function renderNet() {
  const el = $('#gNet'); if (!el) return;
  const n = H.conns.size;
  el.className = 'net ' + (H.net === 'online' ? 'ok' : 'bad');
  el.textContent = H.net === 'online' ? `online, ${n} connected` : H.net;
}
function joinLink() {
  const q = JP.peerQuery(); q.set('room', H.st.room);
  return new URL('play.html?' + q, location.href).href;
}
function renderHost() {
  const s = H.st; if (!s || !H.game) return;
  // keep focus and typing state across re-renders
  const ae = document.activeElement, fid = ae && ae.id, fval = ae && 'value' in ae ? ae.value : null, sel = ae && ae.selectionStart;
  $('#gTitle').textContent = H.game.data.title;
  $('#gRoom').textContent = s.room;
  $('#gLink').textContent = joinLink();
  $('#homeBtn').textContent = s.phase === 'lobby' ? 'Show board' : 'Home screen';
  $('#undoBtn').disabled = !H.hist.length;
  $('#undoBtn').title = H.hist.length ? 'Undo: ' + H.hist[H.hist.length - 1].label + ' (Z)' : 'Nothing to undo';
  renderNet(); renderMini(); renderAction(); renderPlayers();
  if (fid && $('#' + fid)) { const el = $('#' + fid); el.focus(); if (fval != null && el.value !== fval && el.type !== 'checkbox') el.value = fval; try { if (sel != null) el.setSelectionRange(sel, sel); } catch {} }
}
function renderMini() {
  const s = S(), g = H.game.data, r = R();
  $('#roundName').textContent = s.phase.startsWith('final') || s.phase === 'end' ? 'Final Jeopardy' : `${r.name} (round ${s.round + 1} of ${g.rounds.length})`;
  $('#roundNav').innerHTML = g.rounds.map((x, i) => `<button class="sm ${i === s.round ? 'primary' : ''}" data-round="${i}">${i + 1}</button>`).join('') + `<button class="sm" data-act="final">Final</button>`;
  const rows = Math.max(0, ...r.categories.map(c => c.clues.length));
  let h = `<div class="mini" style="grid-template-columns:repeat(${r.categories.length},1fr)">` + r.categories.map(c => `<div class="cat" title="${esc(c.name)}">${esc(c.name) || '&nbsp;'}</div>`).join('');
  for (let i = 0; i < rows; i++) r.categories.forEach((c, ci) => {
    const q = c.clues[i], k = key(s.round, ci, i), cur = s.cur && key(s.cur.r, s.cur.c, s.cur.i) === k;
    if (!playable(q)) { h += '<div class="c blank"></div>'; return; }
    h += `<div class="c ${s.used[k] ? 'used' : ''} ${cur ? 'cur' : ''}" data-c="${ci}" data-i="${i}" title="${esc(q.clue)}">${fmt(+q.value || 0)}${q.dd && !s.used[k] ? '<span class="dd">DD</span>' : ''}</div>`;
  });
  $('#mini').innerHTML = h + '</div>';
}
function clueBlock(q, value, cat, extra = '') {
  const m = q.media;
  return `<div class="mute small">${esc(cat)}${value != null ? ' &middot; ' + fmt(value) : ''}</div>
    <div class="clue">${esc(q.clue) || '<span class="mute">(media only)</span>'}</div>
    ${m || q.music || q.answerMedia ? `<div class="row small" style="margin-top:.5rem"><span class="mute">${[m && m.type + ': ' + esc(m.name || m.file), q.music && 'music: ' + esc(q.music.name || q.music.file), q.answerMedia && 'response ' + q.answerMedia.type + ': ' + esc(q.answerMedia.name || q.answerMedia.file)].filter(Boolean).join(' &middot; ')}</span><button class="sm" data-media="play">Play</button><button class="sm" data-media="pause">Pause</button><button class="sm" data-media="restart">Restart</button>${m ? '<button class="sm" data-media="toggle-hide">Hide/show</button>' : ''}</div>` : ''}
    <div class="answer"><small>Correct response${S().showAnswer ? ' (shown on board)' : ''}</small>${esc(q.answer) || '<span class="mute">(none written)</span>'}${altLine(q)}</div>${extra}`;
}
// a Final response cell: text and/or a thumbnail of the submitted picture (click to open full size)
const respCell = (f, id) => `${esc(f.answers[id] || '')}${(f.images || {})[id] ? ` <a data-respimg="${esc(f.images[id])}" target="_blank"><img data-respimg="${esc(f.images[id])}" style="max-height:70px;max-width:140px;vertical-align:middle;border-radius:4px"></a>` : ''}`;
H.respUrls = {};
async function fillRespImgs() {
  for (const el of $$('[data-respimg]')) {
    const f = el.dataset.respimg;
    if (!H.respUrls[f]) { const b = await JP.getMedia(H.game.id, f); if (b) H.respUrls[f] = URL.createObjectURL(b); }
    if (H.respUrls[f]) { if (el.tagName === 'IMG') el.src = H.respUrls[f]; else el.href = H.respUrls[f]; }
  }
}
const altLine = q => JP.hasAlt(q) ? `<div style="font-size:1rem;margin-top:.35rem">Also accepted: ${esc(q.altAnswer)} <span class="mute">(x${JP.altMult(q)})</span></div>` : '';
// Correct button(s): a second one appears when the clue has an alternate answer
const correctBtns = (q, on) => `<button class="big good" data-act="correct" ${on ? '' : 'disabled'}>Correct${JP.hasAlt(q) ? ' (x1)' : ''} <kbd>C</kbd></button>`
  + (JP.hasAlt(q) ? `<button class="big good" data-act="correctAlt" ${on ? '' : 'disabled'} title="${esc(q.altAnswer)}">Alt answer (x${JP.altMult(q)}) <kbd>V</kbd></button>` : '');
function renderAction() {
  const s = S(), A = $('#action'), b = s.buzz;
  let h = '';
  if (s.phase === 'lobby') {
    h = `<h2>Home screen</h2><p>The board is showing the home screen with the room code${s.settings.lobbyQR ? ' and a QR code to join' : ''}.</p>
      <p>${s.players.length} player${s.players.length === 1 ? '' : 's'} joined${s.players.length ? ': ' + s.players.map(p => esc(p.name)).join(', ') : ''}.</p>
      <div class="acts"><button class="big primary" data-act="start">Start ${esc(R().name)} (Enter)</button>
        <button data-act="qr">${s.settings.lobbyQR ? 'Hide' : 'Show'} QR code</button></div>
      ${H.game.data.lobbyMusic ? `<div class="row small" style="margin-top:.6rem"><span class="mute">Music: ${esc(H.game.data.lobbyMusic.name || H.game.data.lobbyMusic.file)}</span><button class="sm" data-media="play">Play</button><button class="sm" data-media="pause">Pause</button><button class="sm" data-media="restart">Restart</button></div>` : '<p class="help">Add home screen music in the editor (Home screen tab).</p>'}
      <p class="help">You can come back here between rounds with the Home button.</p>`;
  } else if (s.phase === 'board') {
    const done = roundDone(), last = s.round >= H.game.data.rounds.length - 1;
    h = `<h2>Board</h2><p>${P(s.controlId) ? `<b>${esc(P(s.controlId).name)}</b> has control.` : 'Nobody has control yet.'} Pick a clue on the left.</p>`;
    if (!s.players.length) h += `<p class="mute">No players yet. Share the join link: <b>${esc(s.room)}</b></p>`;
    if (done) h += `<p><b>Round complete.</b></p>` + (last ? `<button class="big primary" data-act="final">Go to Final Jeopardy (Enter)</button>` : `<button class="big primary" data-act="next">Next round (Enter)</button>`);
  } else if (s.phase === 'clue') {
    const q = clueAt(s.cur.r, s.cur.c, s.cur.i), winner = P(b.winner);
    let st;
    if (s.cur.done) st = `<div class="bstat">Clue finished.</div>`;
    else if (winner) {
      const e = b.queue.find(x => x.id === winner.id);
      st = `<div class="bstat win">${esc(winner.name)} buzzed in${e ? ` <span class="small">(${e.rt} ms reaction)</span>` : ''}</div>`;
    } else if (b.armed) st = `<div class="bstat armed">Buzzers ARMED${H.resolveTimer ? ' (collecting...)' : ''}</div>`;
    else if (b.timeUp) st = `<div class="bstat up">Time's up. Nobody buzzed.</div>`;
    else st = `<div class="bstat">Buzzers closed. Read the clue out loud, then arm.</div>`;
    const queue = b.queue.length ? `<div class="queue">Buzzes: ${[...b.queue].sort((x, y) => x.rt - y.rt).map(x => `${esc(P(x.id)?.name)} ${x.rt}ms rt / ${x.at}ms arrival`).join(' &middot; ')}</div>` : '';
    const excl = b.excluded.length ? `<div class="queue">Locked out: ${b.excluded.map(id => esc(P(id)?.name)).join(', ')}</div>` : '';
    h = `<h2>Clue</h2>${clueBlock(q, s.cur.value, R().categories[s.cur.c].name)}${st}${queue}${excl}
      ${s.timer ? `<div class="small mute">Timer: <span id="timerLeft"></span></div>` : ''}
      <div class="acts">
        <button class="big warn" data-act="arm" ${s.cur.done || winner || b.armed ? 'disabled' : ''}>Arm buzzers <kbd>Space</kbd></button>
        ${correctBtns(q, winner && !s.cur.done)}
        <button class="big bad" data-act="wrong" ${winner && !s.cur.done ? '' : 'disabled'}>Incorrect <kbd>X</kbd></button>
      </div>
      <div class="acts"><button data-act="reveal" ${s.showAnswer ? 'disabled' : ''}>Reveal answer <kbd>R</kbd></button><button data-act="board">Back to board <kbd>B</kbd></button></div>`;
  } else if (s.phase === 'dd_wager') {
    const p = P(s.dd.playerId), l = p ? ddLimits(p.id) : null;
    h = `<h2>Daily Double</h2>
      <label>Who plays it</label><select id="ddWho">${s.players.map(x => `<option value="${x.id}" ${x.id === s.dd.playerId ? 'selected' : ''}>${esc(x.name)} (${fmt(x.score)})</option>`).join('')}</select>
      ${p ? `<p>Wager range: ${fmt(l.min)} to ${fmt(l.max)}. ${s.dd.wager == null ? `Waiting for ${esc(p.name)} to wager on their phone...` : `<b>Wager: ${fmt(s.dd.wager)}</b>`}</p>
      <div class="row"><input id="ddManual" type="number" placeholder="Set wager" style="max-width:10em"><button data-act="ddset">Set</button><button data-act="ddtrue">True Daily Double (${fmt(l.max)})</button></div>` : '<p class="mute">No players.</p>'}
      <div class="acts"><button class="big primary" data-act="ddreveal" ${s.dd.wager == null ? 'disabled' : ''}>Reveal clue (Enter)</button><button data-act="board">Back to board</button></div>
      <p class="help">Answer stays hidden until you reveal the clue.</p>`;
  } else if (s.phase === 'dd_clue') {
    const q = clueAt(s.cur.r, s.cur.c, s.cur.i), p = P(s.dd.playerId);
    h = `<h2>Daily Double: ${esc(p?.name)} for ${fmt(s.dd.wager)}</h2>${clueBlock(q, null, R().categories[s.cur.c].name)}
      <div class="acts">${correctBtns(q, !s.cur.done)}<button class="big bad" data-act="wrong" ${s.cur.done ? 'disabled' : ''}>Incorrect <kbd>X</kbd></button></div>
      <div class="acts"><button data-act="reveal" ${s.showAnswer ? 'disabled' : ''}>Reveal answer <kbd>R</kbd></button><button data-act="board">Back to board <kbd>B</kbd></button></div>`;
  } else if (s.phase === 'final_cat') {
    const f = s.fin, F = H.game.data.final, pts = finPoints();
    h = `<h2>Final Jeopardy</h2><p>Category: <b>${esc(F.category)}</b></p>
      <p class="small mute">Responses: ${finImage() ? 'an image from each phone' : 'typed text'} &middot; Scoring: ${pts ? 'you give points' : 'wagers'} &middot; Time: ${+F.time || s.settings.finalTimer}s</p>
      <table class="t"><tr><th>Plays</th><th>Player</th><th>Score</th>${pts ? '' : '<th>Wager</th>'}</tr>
      ${s.players.map(p => `<tr><td><input type="checkbox" data-elig="${p.id}" ${f.eligible.includes(p.id) ? 'checked' : ''}></td><td>${esc(p.name)}</td><td>${fmt(p.score)}</td>
        ${pts ? '' : `<td>${f.eligible.includes(p.id) ? (f.wagers[p.id] != null ? '<b>locked in</b> <span class="mute small">(' + fmt(f.wagers[p.id]) + ')</span>' : `<span class="mute">waiting</span>`) + ` <button class="sm" data-fwset="${p.id}">set</button>` : '<span class="mute">-</span>'}</td>`}</tr>`).join('')}
      </table>
      <p class="help">${pts ? 'Everyone plays; no wagers. You award points after seeing each response.' : 'Players need a positive score to play; tick a box to override. Wager amounts are never shown on the board until the reveal.'}</p>
      <div class="acts">${pts ? '' : `<button class="big warn" data-act="fopen" ${f.open === 'wager' ? 'disabled' : ''}>${f.open === 'wager' ? 'Wagers open' : 'Open wagers'}</button>`}
      <button class="big primary" data-act="fclue">Show clue (Enter)</button></div>`;
  } else if (s.phase === 'final_clue') {
    const f = s.fin, F = H.game.data.final, pts = finPoints();
    h = `<h2>Final Jeopardy: ${finImage() ? 'pictures' : 'writing'}</h2>${clueBlock(F, null, F.category)}
      ${s.timer ? `<p>Time left: <b id="timerLeft"></b></p>` : ''}
      <table class="t"><tr><th>Player</th>${pts ? '' : '<th>Wager</th>'}<th>Response so far</th></tr>${f.eligible.map(id => `<tr><td>${esc(P(id)?.name)}</td>${pts ? '' : `<td>${fmt(f.wagers[id] || 0)}</td>`}<td>${respCell(f, id)}</td></tr>`).join('')}</table>
      <div class="acts"><button class="big primary" data-act="flock">Lock responses (Enter)</button></div>`;
  } else if (s.phase === 'final_judge') {
    const f = s.fin, F = H.game.data.final, pid = f.order[f.idx], pts = finPoints();
    const res = id => id in f.judged ? `${f.judged[id] ? 'correct' : 'wrong'} (${fmt((f.deltas || {})[id] ?? 0)})` : '';
    h = `<h2>Final Jeopardy: reveal</h2><div class="answer"><small>Correct response</small>${esc(F.answer)}${altLine(F)}${F.answerMedia ? `<div class="small mute">+ ${F.answerMedia.type}: ${esc(F.answerMedia.name || F.answerMedia.file)}</div>` : ''}</div>
      <table class="t"><tr><th>Player</th><th>Response</th>${pts ? '' : '<th>Wager</th>'}<th>Result</th></tr>${f.order.map((id, n) => `<tr class="${n === f.idx ? 'cur-row' : ''}"><td>${esc(P(id)?.name)}</td><td>${respCell(f, id) || '(blank)'}</td>${pts ? '' : `<td>${fmt(f.wagers[id] || 0)}</td>`}<td>${res(id)}</td></tr>`).join('')}</table>`;
    if (f.idx === -1) h += `<p>The board is showing <b>your correct response</b>.</p><div class="acts"><button class="big primary" data-act="fstep">Reveal the first player (Enter)</button></div>`;
    else if (pid) h += `<p>Now: <b>${esc(P(pid)?.name)}</b> (${['name shown', 'response shown', 'scored'][f.stage]})</p>
      <div class="acts">${f.stage === 0 ? `<button class="big primary" data-act="fstep">Show their response (Enter)</button>` : ''}
      ${f.stage === 1 && !pts ? `${correctBtns(F, true)}<button class="big bad" data-act="wrong">Incorrect <kbd>X</kbd></button>` : ''}
      ${f.stage === 1 ? `<span class="row"><input id="fpts" type="number" step="100" placeholder="${pts ? 'Points' : 'Custom points'}" style="width:9em"><button class="${pts ? 'big primary' : ''}" data-act="fpts">${pts ? 'Give points (Enter)' : 'Give custom'}</button></span>` : ''}
      ${f.stage === 2 ? `<button class="big primary" data-act="fstep">${f.idx + 1 < f.order.length ? 'Next player' : 'Done'} (Enter)</button>` : ''}</div>
      ${f.stage === 1 ? `<p class="help">${pts ? 'Any number, negative to take points away.' : 'Custom points override the wager for this player (negative to take away).'}</p>` : ''}`;
    else h += `<p>All responses revealed.</p>`;
    h += `<div class="acts"><button data-act="reveal">${s.showAnswer ? 'Hide' : 'Show'} correct response on board <kbd>R</kbd></button><button class="primary" data-act="end">Final standings</button></div>`;
  } else if (s.phase === 'ap_wager') {
    const a = s.ap;
    if (a.forced) h = `<h2>Everyone plays: ${esc(R().categories[s.cur.c].name)}</h2><p>Every player plays for the full <b>${fmt(apMax())}</b>: right adds it, wrong subtracts it.</p>
      <p><b>${s.players.filter(p => (a.ready || {})[p.id]).length} of ${s.players.length} ready</b>${s.players.length ? ': ' + s.players.map(p => `${esc(p.name)} ${(a.ready || {})[p.id] ? '<span style="color:var(--good)">ready</span>' : '<span class="mute">waiting</span>'}`).join(', ') : ''}</p>
      <div class="acts"><button class="big primary" data-act="apclue">Show clue (Enter)</button><button data-act="board">Back to board</button></div>`;
    else h = `<h2>Everyone plays: ${esc(R().categories[s.cur.c].name)}</h2><p>Each player wagers $0 to ${fmt(apMax())} on their phone. The board only shows how many are in.</p>
      <table class="t"><tr><th>Player</th><th>Score</th><th>Wager</th></tr>${s.players.map(p => `<tr><td>${esc(p.name)}</td><td>${fmt(p.score)}</td>
        <td>${a.wagers[p.id] == null ? '<span class="mute">waiting</span>' : a.wagers[p.id] > 0 ? '<b>' + fmt(a.wagers[p.id]) + '</b>' : 'sitting out'} <button class="sm" data-apset="${p.id}">set</button></td></tr>`).join('')}</table>
      <div class="acts"><button class="big primary" data-act="apclue">Show clue (Enter)</button><button data-act="board">Back to board</button></div>
      <p class="help">Players who haven't wagered when you show the clue sit it out.</p>`;
  } else if (s.phase === 'ap_clue' || s.phase === 'ap_judge') {
    const a = s.ap, q = clueAt(s.cur.r, s.cur.c, s.cur.i), ins = apIn(), next = apNext(), judging = s.phase === 'ap_judge';
    const row = id => {
      const res = id in a.judged ? `${a.judged[id] ? 'correct' : 'wrong'} (${fmt(a.deltas[id])})`
        : judging ? `<button class="sm good" data-apj="${id}" data-ok="1">Correct</button>${JP.hasAlt(q) ? `<button class="sm good" data-apj="${id}" data-ok="alt">Alt x${JP.altMult(q)}</button>` : ''}<button class="sm bad" data-apj="${id}" data-ok="0">Wrong</button>` : '';
      return `<tr class="${judging && id === next ? 'cur-row' : ''}"><td>${esc(P(id)?.name)}</td><td>${fmt(a.wagers[id])}</td><td>${esc(a.answers[id] || (judging ? '(blank)' : ''))}</td>${judging ? `<td>${res}</td>` : ''}</tr>`;
    };
    h = `<h2>Everyone plays${judging ? ': judging' : ': writing'}</h2>${clueBlock(q, s.cur.value, R().categories[s.cur.c].name)}
      ${s.timer ? `<p>Time left: <b id="timerLeft"></b></p>` : ''}
      <table class="t"><tr><th>Player</th><th>Wager</th><th>Response</th>${judging ? '<th>Result</th>' : ''}</tr>${ins.map(row).join('') || '<tr><td colspan="4" class="mute">Nobody wagered.</td></tr>'}</table>
      ${judging ? `<p class="help">C / ${JP.hasAlt(q) ? 'V / ' : ''}X judge the highlighted player. Wrong subtracts the wager.</p>` : ''}
      <div class="acts">${judging ? `<button class="big primary" data-act="apres" ${a.showResults ? 'disabled' : ''}>Show answer and results on board (Enter)</button>` : `<button class="big primary" data-act="aplock">Lock responses (Enter)</button>`}<button data-act="board">Back to board <kbd>B</kbd></button></div>`;
  } else if (s.phase === 'end') {
    h = `<h2>Game over</h2><table class="t">${[...s.players].sort((a, b) => b.score - a.score).map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.name)}</td><td>${fmt(p.score)}</td></tr>`).join('')}</table>
      <div class="acts"><button data-act="exit">Back to game list</button></div>`;
  }
  A.innerHTML = h;
  fillRespImgs();
  const fp = $('#fpts');
  if (fp) {
    fp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); finalPoints(fp.value); } };
    if (finPoints() && !(document.activeElement && document.activeElement.matches('input, textarea, select'))) fp.focus();
  }
  const who = $('#ddWho'); if (who) who.onchange = () => { s.dd.playerId = who.value; s.dd.wager = null; commit(); };
}
function renderPlayers() {
  const s = S();
  $('#plist').innerHTML = s.players.length ? [...s.players].sort((a, b) => b.score - a.score).map(p => `
    <div class="pl ${s.controlId === p.id ? 'ctl' : ''}">
      <span class="dot ${p.connected ? 'on' : ''}"></span>
      <span class="nm" data-rename="${p.id}" title="Rename">${esc(p.name)}</span>
      <span class="sc ${p.score < 0 ? 'neg' : ''}" data-setscore="${p.id}" title="Set score">${fmt(p.score)}</span>
      <div class="meta"><button data-adj="${p.id}" data-sign="1">+</button><button data-adj="${p.id}" data-sign="-1">-</button>
        <button data-ctl="${p.id}">control</button><button data-kick="${p.id}">remove</button>
        <span>${p.connected ? (H.rtt[p.id] != null ? H.rtt[p.id] + ' ms ping' : 'connected') : 'offline'}</span></div>
    </div>`).join('') : '<p class="mute small">Waiting for players to join...</p>';
}

/* ---------------- events ---------------- */
document.addEventListener('click', e => {
  const t = e.target.closest('[data-act],[data-c],[data-round],[data-media],[data-adj],[data-ctl],[data-kick],[data-rename],[data-setscore],[data-elig],[data-fwset],[data-apj],[data-apset]');
  if (!t || !H.st) return;
  const d = t.dataset, s = S();
  if (d.c != null && t.closest('#mini')) return openClue(+d.c, +d.i);
  if (d.round != null) { if (+d.round !== s.round || s.phase.startsWith('final') || s.phase === 'end') { if (confirm(`Switch to round ${+d.round + 1}?`)) setRound(+d.round); } return; }
  if (d.media) return media(d.media);
  if (d.adj) return adjust(d.adj, +d.sign);
  if (d.ctl) { s.controlId = d.ctl; return commit(); }
  if (d.kick) { const p = P(d.kick); if (confirm(`Remove ${p.name} from the game? Their score is lost.`)) { snap('remove ' + p.name); s.players = s.players.filter(x => x.id !== d.kick); const c = H.conns.get(d.kick); if (c) { c.pid = null; H.conns.delete(d.kick); try { c.send({ t: 'kicked' }); setTimeout(() => c.close(), 300); } catch {} } if (s.controlId === d.kick) s.controlId = lowestId(); commit(); } return; }
  if (d.rename) { const p = P(d.rename), n = prompt('Name', p.name); if (n && n.trim()) { p.name = n.trim().slice(0, 24); commit(); } return; }
  if (d.setscore) { const p = P(d.setscore), n = prompt(`Set ${p.name}'s score`, p.score); if (n != null && Number.isFinite(+n) && n.trim() !== '') { snap('set score ' + p.name); p.score = Math.round(+n); commit(); } return; }
  if (d.elig) { const f = s.fin; f.eligible = t.checked ? [...new Set([...f.eligible, d.elig])] : f.eligible.filter(x => x !== d.elig); return commit(); }
  if (d.apj) { const q = judgedClue(); return apJudge(d.apj, d.ok !== '0', d.ok === 'alt' ? JP.altMult(q) : 1); }
  if (d.apset) { const p = P(d.apset), n = prompt(`Wager for ${p.name} (0 to ${fmt(apMax())})`, s.ap.wagers[p.id] ?? ''); if (n != null && n.trim() !== '') setAPWager(p.id, n); return; }
  if (d.fwset) { const p = P(d.fwset), n = prompt(`Final wager for ${p.name} (0 to ${fmt(finMax(p.id))})`, s.fin.wagers[p.id] ?? ''); if (n != null && n.trim() !== '') setFinalWager(p.id, n); return; }
  switch (d.act) {
    case 'arm': return arm();
    case 'correct': return judge(true);
    case 'correctAlt': return judge(true, true);
    case 'wrong': return judge(false);
    case 'reveal': return reveal();
    case 'board': return toBoard();
    case 'next': return setRound(s.round + 1);
    case 'final': if (s.phase.startsWith('final') || s.phase === 'end') return; if (roundDone() || confirm('Go to Final Jeopardy now?')) goFinal(); return;
    case 'ddset': return setDDWager(s.dd.playerId, $('#ddManual').value);
    case 'ddtrue': return setDDWager(s.dd.playerId, ddLimits(s.dd.playerId).max);
    case 'ddreveal': return revealDD();
    case 'fopen': s.fin.open = 'wager'; return commit();
    case 'fclue': return showFinalClue();
    case 'flock': return lockFinal();
    case 'fstep': return finalStep();
    case 'end': return endGame();
    case 'apclue': return apShowClue();
    case 'qr': s.settings.lobbyQR = !s.settings.lobbyQR; localStorage.setItem(SET_KEY, JSON.stringify(s.settings)); return commit();
    case 'start': if (s.phase === 'lobby') { s.phase = 'board'; commit(); } return;
    case 'lobby': if (s.phase === 'board') { s.phase = 'lobby'; commit(); } else toast('Go back to the board first'); return;
    case 'fpts': return finalPoints($('#fpts').value);
    case 'aplock': return apLock();
    case 'apres': return apResults();
    case 'exit': return exitGame();
  }
});
document.addEventListener('keydown', e => {
  if (!H.st || $('#gameView').classList.contains('hidden') || $('#settingsDlg').open) return;
  if (e.target.matches('input, textarea, select') || e.ctrlKey && e.key !== 'z' || e.metaKey || e.altKey) return;
  const s = S(), k = e.key.toLowerCase();
  const act = {
    ' ': () => s.phase === 'clue' ? arm() : null,
    c: () => judge(true), v: () => judge(true, true), x: () => judge(false), r: () => reveal(), b: () => toBoard(), escape: () => toBoard(), z: () => undo(),
    p: () => media('toggle'),
    enter: () => ({
      board: () => roundDone() && (s.round >= H.game.data.rounds.length - 1 ? goFinal() : setRound(s.round + 1)),
      lobby: () => { s.phase = 'board'; commit(); },
      dd_wager: revealDD, ap_wager: apShowClue, ap_clue: apLock, ap_judge: apResults, final_cat: showFinalClue, final_clue: lockFinal, final_judge: finalStep
    }[s.phase] || (() => {}))()
  }[k];
  if (act) { e.preventDefault(); act(); }
});
$('#openBoard').onclick = openBoard;
$('#homeBtn').onclick = () => { const s = S(); if (!s) return; if (s.phase === 'lobby') { s.phase = 'board'; commit(); } else if (s.phase === 'board') { s.phase = 'lobby'; commit(); } else toast('Finish this clue first'); };
$('#undoBtn').onclick = undo;
$('#copyLink').onclick = async () => { try { await navigator.clipboard.writeText(joinLink()); toast('Join link copied'); } catch { prompt('Copy this link', joinLink()); } };
$('#exitBtn').onclick = () => { if (confirm('Exit this game? Progress is kept so you can resume it from the game list.')) exitGame(); };

/* settings */
const SET_FIELDS = ['fair', 'window', 'lockout', 'buzzTimer', 'answerTimer', 'finalTimer', 'autoRearm', 'negative', 'autoplay', 'lobbyQR'];
$('#settingsBtn').onclick = () => {
  const st = S().settings;
  SET_FIELDS.forEach(f => { const el = $('#s_' + f); if (el.type === 'checkbox') el.checked = !!st[f]; else el.value = st[f]; });
  const t = JP.turnConfig() || {};
  $('#t_urls').value = t.urls || ''; $('#t_user').value = t.user || ''; $('#t_pass').value = t.pass || '';
  H.turnBefore = JSON.stringify(t.urls ? t : null);
  $('#settingsDlg').showModal();
};
$('#settingsDlg').addEventListener('close', () => {
  const st = S().settings;
  SET_FIELDS.forEach(f => { const el = $('#s_' + f); st[f] = el.type === 'checkbox' ? el.checked : el.tagName === 'SELECT' ? el.value : Math.max(0, +el.value || 0); });
  st.window = Math.max(50, st.window); st.finalTimer = Math.max(5, st.finalTimer);
  localStorage.setItem(SET_KEY, JSON.stringify(st));
  const urls = $('#t_urls').value.split(/[\s,]+/).filter(Boolean).join(', ');
  const turn = urls ? { urls, user: $('#t_user').value.trim(), pass: $('#t_pass').value.trim() } : null;
  if (JSON.stringify(turn) !== H.turnBefore) {
    if (turn) localStorage.setItem(JP.TURN_KEY, JSON.stringify(turn)); else localStorage.removeItem(JP.TURN_KEY);
    startPeer(); toast('Relay saved. Send players the new join link.');
  }
  if ($('#settingsDlg').returnValue === 'new') {
    if (confirm('Make a new room code? Everyone will have to join again with the new code.')) {
      S().room = JP.roomCode(); localStorage.setItem(ROOM_KEY, S().room);
      for (const [, c] of H.conns) try { c.close(); } catch {}
      H.conns.clear(); S().players.forEach(p => p.connected = false); startPeer();
    }
  }
  commit();
});

$('#t_metered').onclick = () => { $('#t_urls').value = 'turn:standard.relay.metered.ca:80, turn:standard.relay.metered.ca:80?transport=tcp, turn:standard.relay.metered.ca:443, turns:standard.relay.metered.ca:443?transport=tcp'; };

/* ---------------- setup / lifecycle ---------------- */
async function showSetup() {
  $('#gameView').classList.add('hidden'); $('#setupView').classList.remove('hidden');
  const q = JP.peerQuery().toString(); if (q) $('#editLink').href = 'edit.html?' + q;
  const games = await JP.listGames();
  let saved = null; try { saved = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch {}
  const savedGame = saved && games.find(g => g.id === saved.gameId);
  $('#resumeBox').innerHTML = savedGame ? `<div class="panel row"><span class="grow">Game in progress: <b>${esc(savedGame.title)}</b> <span class="mute small">(${saved.players.length} players, ${saved.phase === 'end' ? 'finished' : 'round ' + (saved.round + 1)})</span></span><button class="primary" id="resumeBtn">Resume</button><button id="discardBtn">Discard</button></div>` : '';
  if (savedGame) {
    $('#resumeBtn').onclick = () => enterGame(saved);
    $('#discardBtn').onclick = () => { if (confirm('Discard the saved game and its scores?')) { localStorage.removeItem(SAVE_KEY); showSetup(); } };
  }
  $('#gameList').innerHTML = games.length ? games.map(g => `<div class="item"><span class="grow"><b>${esc(g.title)}</b></span><a class="btn sm" href="edit.html?edit=${g.id}">Edit</a><button class="sm primary" data-start="${g.id}">Host</button></div>`).join('')
    : '<p class="mute">No games yet. Make one in the editor, import a .zip, or add the demo game.</p>';
}
$('#gameList').addEventListener('click', e => { const b = e.target.closest('[data-start]'); if (b) startGame(b.dataset.start); });
$('#importBtn').onclick = () => $('#importFile').click();
$('#importFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { await JP.importZip(f); showSetup(); toast('Imported'); } catch (err) { alert('Import failed: ' + err.message); } };
$('#demoBtn').onclick = async () => { try { const r = await fetch('samples/demo.zip'); if (!r.ok) throw new Error(r.status); await JP.importZip(await r.blob()); showSetup(); toast('Demo added'); } catch (err) { alert('Could not load the demo: ' + err.message); } };

async function startGame(gameId) {
  let saved = null; try { saved = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch {}
  if (saved && saved.phase !== 'end' && saved.players.length && !confirm('Start a new game? The game in progress will be discarded.')) return;
  const g = await JP.getGame(gameId); if (!g) return alert('Game not found');
  if (!g.data.rounds.some(r => r.categories.some(c => c.clues.some(playable)))) return alert('This game has no clues yet. Fill it in with the editor first.');
  const st = newState(gameId);
  JP.deleteMediaPrefix(gameId, 'resp_').catch(() => {});   // pictures sent in an earlier game
  // keep the same players (with zeroed scores) if they are still connected from a previous game
  if (H.st) st.players = H.st.players.map(p => ({ ...p, score: 0 }));
  st.controlId = st.players[0]?.id || null;
  H.hist = [];
  enterGame(st);
}
async function enterGame(st) {
  const g = await JP.getGame(st.gameId); if (!g) return showSetup();
  JP.normalize(g.data);
  H.game = g; H.st = st;
  st.settings = Object.assign({}, DEFAULTS, st.settings);
  if (st.round >= g.data.rounds.length) st.round = 0;
  localStorage.setItem(ROOM_KEY, st.room);
  st.players.forEach(p => p.connected = H.conns.has(p.id));
  st.buzz.armed = false;
  const q = JP.peerQuery(); history.replaceState(null, '', 'host.html' + (q.toString() ? '?' + q : ''));
  $('#setupView').classList.add('hidden'); $('#gameView').classList.remove('hidden');
  const room = JP.PEER_PREFIX + st.room;
  if (!H.peer || H.peer.destroyed || H.peer.id !== room) startPeer();
  commit();
}
function exitGame() {
  save();
  H.peerGen++; if (H.peer) try { H.peer.destroy(); } catch {}
  H.peer = null; H.conns.clear(); H.net = 'offline';
  H.chan.postMessage({ t: 'idle' });
  H.st = null; H.game = null; H.hist = [];
  showSetup();
}
window.addEventListener('beforeunload', () => { save(); if (H.peer) try { H.peer.destroy(); } catch {} });

(async () => {
  const gid = new URLSearchParams(location.search).get('game');
  let saved = null; try { saved = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch {}
  if (gid && !(saved && saved.players?.length && saved.phase !== 'end')) { if (await JP.getGame(gid)) return startGame(gid); }
  showSetup();
})();
