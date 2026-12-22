'use strict';
/* Stream board: renders whatever the host panel sends over the BroadcastChannel. Shows no answers unless the host reveals them. */
const { $, esc, fmt } = JP;
const B = { chan: new BroadcastChannel('jp-board'), s: null, prev: null, viewId: null, media: null, mediaKey: null, urls: {}, timerPlayed: null, lastRound: null, gotState: false };

/* ---------- scaling: fixed 1920x1080 stage, letterboxed ---------- */
function fit() {
  const k = Math.min(innerWidth / 1920, innerHeight / 1080), st = $('#stage');
  st.style.left = (innerWidth - 1920 * k) / 2 + 'px'; st.style.top = (innerHeight - 1080 * k) / 2 + 'px';
  st.style.transform = `scale(${k})`;
}
addEventListener('resize', fit); fit();

/* ---------- sound ---------- */
let AC = null;
$('#gate').onclick = () => { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); AC.resume(); $('#gate').remove(); if (B.media && B.s?.autoplay) B.media.play().catch(() => {}); };
function tone(f, t0, dur, type = 'sine', vol = .15) {
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t0);
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(vol, t0 + .01); g.gain.exponentialRampToValueAtTime(.0001, t0 + dur);
  o.connect(g).connect(AC.destination); o.start(t0); o.stop(t0 + dur + .05);
}
const sfx = {
  buzz() { const t = AC.currentTime; tone(988, t, .14, 'square', .07); tone(1319, t + .08, .3, 'square', .06); },
  timeup() { const t = AC.currentTime; tone(311, t, .32, 'sawtooth', .07); tone(233, t + .36, .6, 'sawtooth', .07); },
  dd() { const t = AC.currentTime; [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => tone(f, t + i * .07, .5, 'triangle', .09)); tone(2093, t + .45, 1.2, 'sine', .05); },
  round() { const t = AC.currentTime; [392, 523, 659].forEach(f => tone(f, t, 1.1, 'triangle', .07)); },
  good() { const t = AC.currentTime; tone(784, t, .18, 'sine', .08); tone(1175, t + .1, .35, 'sine', .08); },
  bad() { const t = AC.currentTime; tone(180, t, .45, 'square', .05); }
};
const play = n => { if (AC && AC.state === 'running') try { sfx[n](); } catch {} };

/* ---------- helpers ---------- */
function fitText(el, max, min) {
  let s = max; el.style.fontSize = s + 'px';
  while (s > min && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) { s -= 2; el.style.fontSize = s + 'px'; }
}
async function mediaUrl(gameId, file) {
  const k = gameId + '/' + file; if (B.urls[k]) return B.urls[k];
  const b = await JP.getMedia(gameId, file);
  return b ? (B.urls[k] = URL.createObjectURL(b)) : null;
}
function stopMedia() { if (B.media) { try { B.media.pause(); } catch {} } B.media = null; B.mediaKey = null; }

/* ---------- views ---------- */
function viewId(s) {
  if (!s) return 'idle';
  switch (s.phase) {
    case 'board': return 'board';
    case 'clue': case 'dd_clue': return 'clue-' + s.clue.key;
    case 'dd_wager': return 'dd-' + s.clue.key;
    case 'ap_wager': return 'apw-' + s.clue.key;
    case 'ap_clue': case 'ap_judge': return 'clue-' + s.clue.key;
    case 'final_cat': return 'fcat';
    case 'final_clue': return 'fclue';
    case 'final_judge': return 'fjudge';
    case 'end': return 'end';
  }
  return 'idle';
}
function build(s) {
  const M = $('#main');
  stopMedia();
  if (!s) { M.innerHTML = `<div class="idle"><div class="big">JEOPARDY</div><div class="sub">Waiting for the host...</div></div>`; return; }
  if (s.phase === 'board') return buildBoard(s);
  if (s.phase === 'dd_wager') { M.innerHTML = `<div class="card"><div class="dd">DAILY<br>DOUBLE</div><div class="sub" id="ddsub"></div></div>`; return; }
  if (s.phase === 'clue' || s.phase === 'dd_clue') return buildClue(s, s.clue, `${s.clue.catImage ? `<img class="hcat" data-file="${esc(s.clue.catImage)}" alt="">` : `<span>${esc(s.clue.cat)}</span>`}<span class="val">${s.clue.dd ? 'DAILY DOUBLE' : fmt(s.clue.value)}</span>`);
  if (s.phase === 'ap_wager') {
    M.innerHTML = `<div class="card"><div class="big">EVERYONE PLAYS</div><div class="fcat" id="apcat"></div><div class="apbadge">Wager up to ${fmt(s.ap.max)}</div><div class="sub" id="apsub"></div></div>`;
    if (s.clue.catImage) { $('#apcat').innerHTML = `<img class="hcat" data-file="${esc(s.clue.catImage)}" alt="" style="height:160px">`; loadImgs(M, s.gameId); } else $('#apcat').textContent = s.clue.cat;
    return;
  }
  if (s.phase === 'ap_clue' || s.phase === 'ap_judge') return buildClue(s, s.clue, `${s.clue.catImage ? `<img class="hcat" data-file="${esc(s.clue.catImage)}" alt="">` : `<span>${esc(s.clue.cat)}</span>`}<span class="val">EVERYONE PLAYS</span>`);
  if (s.phase === 'final_cat') { M.innerHTML = `<div class="card"><div class="big">FINAL JEOPARDY</div><div class="fcat" id="fcatT"></div><div class="sub" id="fsub"></div></div>`; $('#fcatT').textContent = s.final.category; return; }
  if (s.phase === 'final_clue') return buildClue(s, s.final.clue, `<span>FINAL JEOPARDY</span><span class="val">${esc(s.final.category)}</span>`);
  if (s.phase === 'final_judge') { M.innerHTML = `<div class="card"><div class="head">FINAL JEOPARDY &middot; ${esc(s.final.category)}</div><div class="jname" id="jn"></div><div class="jresp" id="jr"></div><div class="jwager" id="jw"></div><div class="ans hidden" id="ans"></div></div>`; return; }
  if (s.phase === 'end') {
    const st = s.standings || [];
    M.innerHTML = `<div class="card"><div class="big">FINAL SCORES</div><div class="standings">${st.map(p => `<div><span>${esc(p.name)}</span><span class="${p.score < 0 ? 'bad' : ''}">${fmt(p.score)}</span></div>`).join('')}</div>${st[0] ? `<div class="sub">Champion: <b>${esc(st[0].name)}</b></div>` : ''}</div>`;
  }
}
function buildBoard(s) {
  const n = s.cats.length, rows = Math.max(0, ...s.grid.map(c => c.length));
  const g = document.createElement('div'); g.className = 'grid';
  g.style.gridTemplateColumns = `repeat(${n}, 1fr)`; g.style.gridTemplateRows = `1.3fr repeat(${rows}, 1fr)`;
  const cellH = (852 - 20 - 10 * rows) / (rows + 1.3);
  const imgs = s.catImages || [];
  let h = s.cats.map((c, i) => imgs[i] ? `<div class="cat catimg"><img data-file="${esc(imgs[i])}" alt=""></div>` : `<div class="cat"><span>${esc(c)}</span></div>`).join('');
  for (let i = 0; i < rows; i++) for (let c = 0; c < n; c++) {
    const x = s.grid[c][i];
    h += x ? `<div class="v ${x.used ? 'used' : ''}" style="font-size:${Math.min(96, cellH * .62, 1700 / n / 3.2)}px">${fmt(x.v)}</div>` : '<div></div>';
  }
  g.innerHTML = h;
  $('#main').replaceChildren(g);
  g.querySelectorAll('.cat:not(.catimg)').forEach(el => fitText(el, Math.min(48, 1800 / n / 5), 16));
  loadImgs(g, s.gameId);
}
// fill <img data-file> from the game's stored media
function loadImgs(root, gameId) {
  root.querySelectorAll('img[data-file]').forEach(async im => { const u = await mediaUrl(gameId, im.dataset.file); if (u) im.src = u; });
}
function buildClue(s, clue, head) {
  const m = clue.media, text = clue.text || '';
  const M = $('#main');
  M.innerHTML = `<div class="card ${m ? '' : 'nomedia'} ${m && !text ? 'mediaonly' : ''}" id="card">
    <div class="light l"></div><div class="light r"></div>
    <div class="head">${head}</div>
    <div class="media" id="med"></div>
    <div class="text" id="ctext"></div>
    <div class="ans hidden" id="ans"></div>
    <div class="apres hidden" id="apres"></div>
    <div class="who hidden" id="who"></div>
    <div class="timer hidden" id="tbar"><i></i></div></div>`;
  loadImgs(M, s.gameId);
  const t = $('#ctext'); t.textContent = text;
  t.style.height = m ? (text ? '190px' : '0px') : '640px';
  if (text) fitText(t, m ? 60 : 92, 24);
  if (m) loadMedia(s, clue.key, m);
}
async function loadMedia(s, key, m) {
  const url = await mediaUrl(s.gameId, m.file), box = $('#med');
  if (!box || viewId(B.s) !== B.viewId) return;
  if (!url) { box.innerHTML = '<div class="sub">(media missing)</div>'; return; }
  let el;
  if (m.type === 'image') { el = new Image(); el.src = url; box.replaceChildren(el); return; }
  if (m.type === 'video') { el = document.createElement('video'); el.playsInline = true; el.src = url; box.replaceChildren(el); }
  else {
    el = new Audio(url);
    box.innerHTML = '<div class="eq" id="eq"><i></i><i></i><i></i><i></i><i></i></div>';
    const eq = $('#eq');
    el.addEventListener('play', () => eq.classList.add('on'));
    el.addEventListener('pause', () => eq.classList.remove('on'));
    el.addEventListener('ended', () => eq.classList.remove('on'));
  }
  el.loop = !!m.loop;
  B.media = el; B.mediaKey = key;
  if (s.autoplay) el.play().catch(() => {});
}
function update(s) {
  if (!s) return;
  const card = $('#card');
  if (card) {
    card.classList.toggle('armed', !!s.buzz?.armed && s.phase === 'clue');
    const ans = s.phase === 'final_clue' ? s.final.answer : s.clue?.answer;
    const alt = s.phase === 'final_clue' ? s.final.alt : s.clue?.alt;
    const a = $('#ans');
    if (a) {
      a.classList.toggle('hidden', !ans);
      const html = ans ? esc(ans) + (alt ? `<div class="alt">or ${esc(alt.text)} <b>(x${alt.mult})</b></div>` : '') : '';
      if (a.innerHTML !== html) a.innerHTML = html;
    }
    const who = $('#who'), name = s.phase === 'clue' ? s.buzz.winnerName : s.phase === 'dd_clue' ? s.dd?.name : null;
    if (who) { who.classList.toggle('hidden', !name || !!ans); who.textContent = name || ''; }
  }
  if (s.phase === 'ap_wager') $('#apsub').textContent = `${s.ap.playing} of ${s.ap.total} in`;
  const ar = $('#apres');
  if (ar) {
    const res = s.ap && s.ap.showResults ? s.ap.results : null;
    card.classList.toggle('results', !!res); ar.classList.toggle('hidden', !res);
    const html = res ? (res.length ? res.map(r => `<div><span>${esc(r.name)}</span><span class="r">${esc(r.answer || '(blank)')}</span><span class="d ${r.delta > 0 ? 'ok' : r.delta < 0 ? 'bad' : ''}">${r.delta == null ? '' : (r.delta > 0 ? '+' : '') + fmt(r.delta)}</span></div>`).join('') : '<div><span>Nobody played</span></div>') : '';
    if (ar.innerHTML !== html) ar.innerHTML = html;
  }
  if (s.phase === 'dd_wager') $('#ddsub').innerHTML = `<b>${esc(s.dd.name)}</b>${s.dd.wager != null ? `<br>wagers ${fmt(s.dd.wager)}` : ''}`;
  if (s.phase === 'final_cat') $('#fsub').textContent = s.final.open === 'wager' ? `Wagers in: ${s.final.wagersIn} of ${s.final.eligible}` : '';
  if (s.phase === 'final_judge') {
    const r = s.final.reveal || {};
    $('#jn').textContent = r.done ? 'All responses in' : r.name || '';
    $('#jr').textContent = r.answer == null ? '' : (r.answer || '(no response)');
    $('#jw').innerHTML = r.wager == null ? '' : `<span class="${r.correct ? 'ok' : 'bad'}">${r.correct ? 'Correct' + (r.mult && r.mult !== 1 ? ' x' + r.mult : '') : 'Incorrect'}</span> &middot; wagered ${fmt(r.wager)}`;
    const a = $('#ans'); a.classList.toggle('hidden', !s.final.answer);
    a.innerHTML = s.final.answer ? 'Correct response: ' + esc(s.final.answer) + (s.final.alt ? `<div class="alt">or ${esc(s.final.alt.text)} <b>(x${s.final.alt.mult})</b></div>` : '') : '';
  }
}
function renderScores(s) {
  const el = $('#scores');
  if (!s || !s.players.length) { el.innerHTML = ''; return; }
  const res = s.result, prevRes = B.prev?.result;
  const fresh = res && JSON.stringify(res) !== JSON.stringify(prevRes);
  el.innerHTML = s.players.map(p => {
    const win = (s.phase === 'clue' && s.buzz.winner === p.id) || (s.phase.startsWith('dd') && s.dd?.name === p.name);
    const d = fresh && res.id === p.id && res.delta ? `<div class="delta ${res.delta > 0 ? 'ok' : 'bad'}">${res.delta > 0 ? '+' : '-'}${fmt(Math.abs(res.delta)).replace('-', '')}</div>` : '';
    return `<div class="pod ${p.id === s.controlId ? 'ctl' : ''} ${win ? 'win' : ''} ${p.connected ? '' : 'off'}">${d}<div class="sc ${p.score < 0 ? 'neg' : ''}">${fmt(p.score)}</div><div class="nm">${esc(p.name)}</div></div>`;
  }).join('');
  el.querySelectorAll('.nm').forEach(n => fitText(n, 30, 14));
}
function sounds(p, s) {
  if (!s) return;
  if (s.phase === 'clue' && s.buzz.winner && (!p || p.buzz?.winner !== s.buzz.winner || p.clue?.key !== s.clue?.key)) play('buzz');
  if ((s.phase === 'dd_wager' && p?.phase !== 'dd_wager') || (s.phase === 'ap_wager' && p?.phase !== 'ap_wager')) play('dd');
  if (s.buzz?.timeUp && !p?.buzz?.timeUp) play('timeup');
  if (s.result && JSON.stringify(s.result) !== JSON.stringify(p?.result) && s.result.delta) play(s.result.delta > 0 ? 'good' : 'bad');
  if (s.phase === 'final_judge' && p?.phase === 'final_judge' && s.final.reveal?.correct != null && p.final.reveal?.correct == null) play(s.final.reveal.correct ? 'good' : 'bad');
  if (s.phase === 'board' && B.lastRound !== null && B.lastRound !== s.roundIdx) {
    $('#splash').innerHTML = `<div class="rs">${esc(s.roundName)}</div>`; play('round');
  }
  if (s.phase === 'board' || s.phase === 'clue') B.lastRound = s.roundIdx;
}
function render(s) {
  B.prev = B.s; B.s = s;
  sounds(B.prev, s);
  const id = viewId(s);
  if (id !== B.viewId || id === 'board') { B.viewId = id; build(s); }
  update(s);
  renderScores(s);
}

/* ---------- timer bar ---------- */
(function tick() {
  const s = B.s, bar = $('#tbar');
  if (bar) {
    const t = s?.timer;
    bar.classList.toggle('hidden', !t);
    if (t) {
      const left = Math.max(0, t.end - Date.now());
      bar.firstChild.style.width = (100 * left / t.dur) + '%';
      if (left === 0 && B.timerPlayed !== t.end && t.kind !== 'buzz') { B.timerPlayed = t.end; play('timeup'); }
    }
  }
  requestAnimationFrame(tick);
})();

/* ---------- messages ---------- */
B.chan.onmessage = e => {
  const m = e.data; if (!m) return;
  if (m.t === 'state') { B.gotState = true; render(m); }
  if (m.t === 'idle') { B.gotState = false; render(null); }
  if (m.t === 'media') {
    const el = B.media, card = $('#card');
    if (m.cmd === 'toggle-hide') { card?.classList.toggle('nomedia'); return; }
    if (!el) return;
    if (m.cmd === 'play') el.play().catch(() => {});
    if (m.cmd === 'pause') el.pause();
    if (m.cmd === 'restart') { el.currentTime = 0; el.play().catch(() => {}); }
    if (m.cmd === 'toggle') el.paused ? el.play().catch(() => {}) : el.pause();
  }
};
render(null);
B.chan.postMessage({ t: 'hello' });
setInterval(() => { if (!B.gotState) B.chan.postMessage({ t: 'hello' }); }, 1500);
