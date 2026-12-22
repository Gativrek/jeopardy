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
$('#gate').onclick = () => { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); AC.resume(); $('#gate').remove(); if (B.list.length && (B.s?.autoplay || B.s?.phase === 'lobby')) playAll(); };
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
  bad() { const t = AC.currentTime; tone(180, t, .45, 'square', .05); },
  // original brassy fanfare: sawtooth through a low-pass filter, then a held major chord
  fanfare() {
    const t = AC.currentTime, out = AC.createBiquadFilter(); out.type = 'lowpass'; out.frequency.value = 2400; out.connect(AC.destination);
    const brass = (f, t0, d, v = .07) => {
      const o = AC.createOscillator(), g = AC.createGain(); o.type = 'sawtooth'; o.frequency.setValueAtTime(f, t0);
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(v, t0 + .03); g.gain.setValueAtTime(v * .8, t0 + d * .7); g.gain.exponentialRampToValueAtTime(.0001, t0 + d);
      o.connect(g).connect(out); o.start(t0); o.stop(t0 + d + .05);
    };
    [[392, 0, .14], [392, .16, .14], [392, .32, .14], [523, .48, .5], [440, 1.0, .18], [523, 1.2, .18], [659, 1.4, .7]].forEach(([f, d, l]) => brass(f, t + d, l));
    [523, 659, 784, 1047].forEach(f => brass(f, t + 2.15, 2.2, .045));
    const n = AC.createBufferSource(), buf = AC.createBuffer(1, AC.sampleRate * 1.2, AC.sampleRate), ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (AC.sampleRate * .25));
    const ng = AC.createGain(); ng.gain.value = .12; n.buffer = buf; n.connect(ng).connect(AC.destination); n.start(t + 2.15);
  }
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
// every playing element (clue media, music track, response media) answers the host's play/pause buttons
B.list = [];
function stopMedia(keepLobby) {
  B.list.forEach(el => {
    if (el === B.lobbyAudio) { if (!keepLobby) fadeOut(el); return; }
    try { el.pause(); } catch {}
  });
  B.list = []; B.media = null;
  if (!keepLobby) B.lobbyAudio = null;
}
function fadeOut(el) {
  const v0 = el.volume, t0 = performance.now();
  (function step(now) { const k = Math.min(1, 1 - (now - t0) / 1200); if (k <= 0) { el.pause(); el.volume = v0; return; } el.volume = v0 * k; requestAnimationFrame(step); })(t0);
}
function playAll() { B.list.forEach(el => el.play().catch(() => {})); }
// <img>, <video> or an equalizer + hidden <audio> for one media item
async function mediaEl(gameId, m, opts = {}) {
  const url = await mediaUrl(gameId, m.file);
  if (!url) { const d = document.createElement('div'); d.className = 'sub'; d.textContent = '(media missing)'; return { node: d }; }
  if (m.type === 'image') { const im = new Image(); im.src = url; return { node: im }; }
  if (m.type === 'video') { const v = document.createElement('video'); v.playsInline = true; v.src = url; v.loop = !!(m.loop || opts.loop); v.muted = !!(m.muted || opts.muted); return { node: v, el: v }; }
  const a = new Audio(url); a.loop = !!m.loop;
  return { node: eqFor(a), el: a };
}
function eqFor(a) {
  const eq = document.createElement('div'); eq.className = 'eq'; eq.innerHTML = '<i></i><i></i><i></i><i></i><i></i>';
  a.addEventListener('play', () => eq.classList.add('on'));
  a.addEventListener('pause', () => eq.classList.remove('on'));
  a.addEventListener('ended', () => eq.classList.remove('on'));
  return eq;
}

/* ---------- views ---------- */
function viewId(s) {
  if (!s) return 'idle';
  switch (s.phase) {
    case 'board': return 'board';
    case 'lobby': return 'lobby-' + (s.lobby?.link || '') + s.lobby?.room;
    case 'clue': case 'dd_clue': return 'clue-' + s.clue.key + (s.clue.answerMedia ? '-ans' : '');
    case 'dd_wager': return 'dd-' + s.clue.key;
    case 'ap_wager': return 'apw-' + s.clue.key;
    case 'ap_clue': case 'ap_judge': return 'clue-' + s.clue.key + (s.clue.answerMedia ? '-ans' : '');
    case 'final_cat': return 'fcat';
    case 'final_clue': return 'fclue' + (s.final.answerMedia ? '-ans' : '');
    case 'final_judge': { const r = s.final.reveal || {}; return `fjudge-${r.intro ? 'intro' : r.done ? 'done' : r.n + '-' + r.stage}-${s.final.answer ? 1 : 0}`; }
    case 'end': return 'end';
  }
  return 'idle';
}
function build(s) {
  const M = $('#main');
  stopMedia(s && s.phase === 'lobby');
  if (!s) { M.innerHTML = `<div class="idle"><div class="big">JEOPARDY</div><div class="sub">Waiting for the host...</div></div>`; return; }
  if (s.phase !== 'board') $('#splash').innerHTML = '';   // never leave a round title over a clue
  if (s.phase === 'board') return buildBoard(s);
  if (s.phase === 'lobby') return buildLobby(s);
  if (s.phase === 'dd_wager') { M.innerHTML = `<div class="card"><div class="dd">DAILY<br>DOUBLE</div><div class="sub" id="ddsub"></div></div>`; return; }
  if (s.phase === 'clue' || s.phase === 'dd_clue') return buildClue(s, s.clue, `${s.clue.catImage ? `<img class="hcat" data-file="${esc(s.clue.catImage)}" alt="">` : `<span>${esc(s.clue.cat)}</span>`}<span class="val">${s.clue.dd ? 'DAILY DOUBLE' : fmt(s.clue.value)}</span>`);
  if (s.phase === 'ap_wager') {
    M.innerHTML = `<div class="card"><div class="big">EVERYONE PLAYS</div><div class="fcat" id="apcat"></div><div class="apbadge">${s.ap.forced ? 'Everyone plays for ' + fmt(s.ap.max) : 'Wager up to ' + fmt(s.ap.max)}</div><div class="sub" id="apsub"></div></div>`;
    if (s.clue.catImage) { $('#apcat').innerHTML = `<img class="hcat" data-file="${esc(s.clue.catImage)}" alt="" style="height:160px">`; loadImgs(M, s.gameId); } else $('#apcat').textContent = s.clue.cat;
    return;
  }
  if (s.phase === 'ap_clue' || s.phase === 'ap_judge') return buildClue(s, s.clue, `${s.clue.catImage ? `<img class="hcat" data-file="${esc(s.clue.catImage)}" alt="">` : `<span>${esc(s.clue.cat)}</span>`}<span class="val">EVERYONE PLAYS</span>`);
  if (s.phase === 'final_cat') { M.innerHTML = `<div class="card"><div class="big">FINAL JEOPARDY</div><div class="fcat" id="fcatT"></div><div class="sub" id="fsub"></div></div>`; $('#fcatT').textContent = s.final.category; return; }
  if (s.phase === 'final_clue') return buildClue(s, Object.assign({}, s.final.clue, { answerMedia: s.final.answerMedia }), `<span>FINAL JEOPARDY</span><span class="val">${esc(s.final.category)}</span>`);
  if (s.phase === 'final_judge') return buildJudge(s);
  if (s.phase === 'end') return buildEnd(s);
}
/* Final Jeopardy reveal: the correct response first, then each player next to it */
async function buildJudge(s) {
  const M = $('#main'), r = s.final.reveal || {}, F = s.final, same = B.lastJudge === 'judge';
  B.lastJudge = 'judge';
  const ansText = F.answer ? esc(F.answer) + (F.alt ? `<div class="alt">or ${esc(F.alt.text)} <b>(x${F.alt.mult})</b></div>` : '') : '';
  let h = `<div class="card judge ${same ? 'noanim' : ''}" id="card"><div class="head">FINAL JEOPARDY &middot; ${esc(F.category)}</div>`;
  if (r.intro) h += `<div class="jlabel">THE CORRECT RESPONSE</div><div class="jmedia" id="jm"></div><div class="jresp gold">${ansText}</div>`;
  else if (r.done) h += `<div class="jname">All responses in</div>${ansText ? `<div class="jresp gold">${ansText}</div>` : ''}`;
  else {
    const d = r.stage >= 2 ? r.delta : null;
    h += `<div class="jname">${esc(r.name)}${d != null ? ` <span class="jdelta ${d > 0 ? 'ok' : d < 0 ? 'bad' : ''}">${(d > 0 ? '+' : '') + fmt(d)}</span>` : ''}</div>`;
    if (r.stage >= 1) {
      const ref = F.answer || F.answerMedia;
      h += `<div class="jgrid ${ref ? 'two' : ''}"><div class="jpane"><div class="jmedia" id="jp"></div><div class="jresp">${r.answer ? esc(r.answer) : r.image ? '' : '(no response)'}</div></div>
        ${ref ? `<div class="jpane ref"><div class="jlabel small">CORRECT</div><div class="jmedia" id="jref"></div><div class="jresp gold">${ansText}</div></div>` : ''}</div>`;
    }
    if (r.stage >= 2 && r.wager != null) h += `<div class="jwager small">wagered ${fmt(r.wager)}</div>`;
  }
  M.innerHTML = h + '</div>';
  const put = async (id, m, opts) => { const box = $('#' + id); if (!box || !m) return; const x = await mediaEl(s.gameId, m, opts); if (!$('#' + id)) return; box.replaceChildren(x.node); if (x.el) { B.list.push(x.el); if (opts.play) x.el.play().catch(() => {}); } };
  if (r.intro) put('jm', F.answerMedia, { play: true });
  else if (r.stage >= 1) {
    if (r.image) put('jp', { file: r.image, type: 'image' }, {});
    if (F.answerMedia && F.answerMedia.type !== 'audio') put('jref', F.answerMedia, { muted: true, loop: true, play: true });
  }
}
/* victory screen: winner name on fire, confetti and embers */
function buildEnd(s) {
  const st = s.standings || [], top = st.length ? st[0].score : 0, champs = st.filter(p => p.score === top), rest = st.filter(p => p.score !== top);
  $('#main').innerHTML = `<div class="card endcard" id="card"><canvas id="fx" width="1872" height="852"></canvas>
    <div class="champlabel">${champs.length > 1 ? 'CHAMPIONS' : 'CHAMPION'}</div>
    <div class="fire" id="champ">${champs.map(p => esc(p.name)).join(' &amp; ') || '-'}</div>
    <div class="champscore">${fmt(top)}</div>
    <div class="standings">${rest.map(p => `<div><span>${esc(p.name)}</span><span class="${p.score < 0 ? 'bad' : ''}">${fmt(p.score)}</span></div>`).join('')}</div></div>`;
  fitText($('#champ'), 190, 60);
  runFx();
}
function runFx() {
  const cv = $('#fx'); if (!cv) return;
  const g = cv.getContext('2d'), W = cv.width, H = cv.height, parts = [];
  const colors = ['#e5a843', '#ffffff', '#ff5a5a', '#4f7dff', '#6dff9d', '#ffd84a'];
  const champ = $('#champ').getBoundingClientRect(), card = $('#card').getBoundingClientRect(), k = W / card.width;
  const cx = (champ.left - card.left + champ.width / 2) * k, cy = (champ.top - card.top + champ.height * .55) * k, cw = champ.width * k;
  let t0 = performance.now();
  (function frame(now) {
    if (!document.body.contains(cv)) return;
    const dt = Math.min(50, now - t0); t0 = now;
    if (parts.length < 260) for (let i = 0; i < 4; i++) parts.push({ c: 1, x: Math.random() * W, y: -20, vx: (Math.random() - .5) * .15, vy: .12 + Math.random() * .18, r: Math.random() * 6, vr: (Math.random() - .5) * .01, w: 10 + Math.random() * 10, h: 6 + Math.random() * 6, col: colors[Math.random() * colors.length | 0] });
    for (let i = 0; i < 6; i++) parts.push({ c: 0, x: cx + (Math.random() - .5) * cw, y: cy, vx: (Math.random() - .5) * .08, vy: -(.08 + Math.random() * .2), life: 1, s: 2 + Math.random() * 4 });
    g.clearRect(0, 0, W, H);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.c) {
        p.r += p.vr * dt;
        if (p.y > H + 20) { parts.splice(i, 1); continue; }
        g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.col; g.fillRect(-p.w / 2, -p.h / 2 * Math.abs(Math.sin(p.r * 2)), p.w, p.h * Math.abs(Math.sin(p.r * 2)) + 1); g.restore();
      } else {
        p.life -= dt / 1400; p.vx += (Math.random() - .5) * .01;
        if (p.life <= 0) { parts.splice(i, 1); continue; }
        g.globalAlpha = p.life; g.fillStyle = p.life > .6 ? '#fff3b0' : p.life > .3 ? '#ffa020' : '#ff3a00';
        g.beginPath(); g.arc(p.x, p.y, p.s * p.life, 0, 7); g.fill(); g.globalAlpha = 1;
      }
    }
    requestAnimationFrame(frame);
  })(t0);
}
/* home screen: game title, room code and a QR code to join */
function buildLobby(s) {
  const L = s.lobby || {};
  let qr = '';
  if (L.link && window.qrcode) { try { const q = qrcode(0, 'M'); q.addData(L.link); q.make(); qr = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); } catch (e) { console.warn(e); } }
  $('#main').innerHTML = `<div class="lobby"><div class="ltitle" id="ltitle"></div>
    <div class="ljoin">${qr ? `<div class="qr">${qr}</div>` : ''}<div class="lcode"><small>Join on your phone</small><b>${esc(L.room || '')}</b><span>${esc(L.site || '')}</span></div></div>
    <div class="lcount" id="lcount"></div></div>`;
  $('#ltitle').textContent = s.title || 'Jeopardy';
  fitText($('#ltitle'), 150, 60);
  lobbyMusic(s);
}
// home screen music: keeps playing when the home screen redraws (e.g. QR toggled), fades out when a round starts
async function lobbyMusic(s) {
  const m = s.lobby && s.lobby.music;
  if (!m) { if (B.lobbyAudio) { fadeOut(B.lobbyAudio); B.lobbyAudio = null; } return; }
  if (!B.lobbyAudio || B.lobbyFile !== m.file) {
    if (B.lobbyAudio) B.lobbyAudio.pause();
    const u = await mediaUrl(s.gameId, m.file); if (!u || B.s?.phase !== 'lobby') return;
    B.lobbyAudio = new Audio(u); B.lobbyAudio.loop = m.loop !== false; B.lobbyFile = m.file;
    B.lobbyAudio.play().catch(() => {});
  }
  if (!B.list.includes(B.lobbyAudio)) B.list.push(B.lobbyAudio);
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
  const am = clue.answerMedia, m = am || clue.media, music = am ? null : clue.music, text = am ? '' : clue.text || '';
  const visual = m || music, again = B.lastClueKey === clue.key;   // revealing response media: no zoom-in again
  B.lastClueKey = clue.key; B.lastJudge = null;
  const M = $('#main');
  M.innerHTML = `<div class="card ${visual ? '' : 'nomedia'} ${visual && !text ? 'mediaonly' : ''} ${am ? 'showans' : ''} ${again ? 'noanim' : ''}" id="card">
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
  t.style.height = visual ? (text ? '190px' : '0px') : '640px';
  if (text) fitText(t, visual ? 60 : 92, 24);
  if (visual) loadMedia(s, m, music, !!am);
}
// the clue's media plus an optional music track; response media always plays when revealed
async function loadMedia(s, m, music, isAnswer) {
  const id = B.viewId, box = $('#med');
  const main = m ? await mediaEl(s.gameId, m) : null;
  let mu = null;
  if (music) { const u = await mediaUrl(s.gameId, music.file); if (u) { mu = new Audio(u); mu.loop = !!music.loop; } }
  if (!box || B.viewId !== id) return;
  if (main) box.replaceChildren(main.node);
  if (mu && !main) box.replaceChildren(eqFor(mu));   // music alone: show the equalizer; over a picture or video it just plays
  B.list = [main && main.el, mu].filter(Boolean);
  B.media = B.list[0] || null;
  if (s.autoplay || isAnswer) playAll();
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
  if (s.phase === 'ap_wager') $('#apsub').textContent = s.ap.forced ? `${s.ap.ready} of ${s.ap.total} ready` : `${s.ap.playing} of ${s.ap.total} in`;
  if (s.phase === 'lobby') { const n = s.players.length; $('#lcount').textContent = n ? `${n} player${n === 1 ? '' : 's'} in` : 'Waiting for players...'; }
  const ar = $('#apres');
  if (ar) {
    const res = s.ap && s.ap.showResults ? s.ap.results : null;
    card.classList.toggle('results', !!res); ar.classList.toggle('hidden', !res);
    const html = res ? (res.length ? res.map(r => `<div><span>${esc(r.name)}</span><span class="r">${esc(r.answer || '(blank)')}</span><span class="d ${r.delta > 0 ? 'ok' : r.delta < 0 ? 'bad' : ''}">${r.delta == null ? '' : (r.delta > 0 ? '+' : '') + fmt(r.delta)}</span></div>`).join('') : '<div><span>Nobody played</span></div>') : '';
    if (ar.innerHTML !== html) ar.innerHTML = html;
  }
  if (s.phase === 'dd_wager') $('#ddsub').innerHTML = `<b>${esc(s.dd.name)}</b>${s.dd.wager != null ? `<br>wagers ${fmt(s.dd.wager)}` : ''}`;
  if (s.phase === 'final_cat') $('#fsub').textContent = s.final.open === 'wager' ? `Wagers in: ${s.final.wagersIn} of ${s.final.eligible}` : '';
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
  if (s.phase === 'end' && p?.phase !== 'end') play('fanfare');
  if (s.phase === 'board' && ((B.lastRound !== null && B.lastRound !== s.roundIdx) || p?.phase === 'lobby')) {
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
    const card = $('#card'), L = B.list;
    if (m.cmd === 'toggle-hide') { card?.classList.toggle('nomedia'); return; }
    if (!L.length) return;
    if (m.cmd === 'play') playAll();
    if (m.cmd === 'pause') L.forEach(el => el.pause());
    if (m.cmd === 'restart') { L.forEach(el => { el.currentTime = 0; }); playAll(); }
    if (m.cmd === 'toggle') L[0].paused ? playAll() : L.forEach(el => el.pause());
  }
};
render(null);
B.chan.postMessage({ t: 'hello' });
setInterval(() => { if (!B.gotState) B.chan.postMessage({ t: 'hello' }); }, 1500);
