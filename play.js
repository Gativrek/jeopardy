'use strict';
/* Player buzzer. Connects to the host's PeerJS room and measures reaction time locally, from receiving "armed" to the tap. */
const { $, esc, fmt } = JP;
const C = {
  room: '', name: '', clientId: localStorage.getItem('jp-client') || JP.uid(12),
  peer: null, conn: null, connected: false, fails: 0, retryT: null, joined: false,
  view: null, lastArmId: -1, armAt: 0, lockedUntil: 0, sentArm: -1, reqSig: '', wakeLock: null, finalSend: null, leftAt: 0, leftVal: null
};
localStorage.setItem('jp-client', C.clientId);

/* ---------------- join ---------------- */
const qs = new URLSearchParams(location.search);
$('#code').value = (qs.get('room') || '').toUpperCase();
$('#name').value = localStorage.getItem('jp-name') || '';
if ($('#code').value) $('#name').focus();
$('#join').onsubmit = e => {
  e.preventDefault();
  C.room = $('#code').value.trim().toUpperCase(); C.name = $('#name').value.trim().slice(0, 24);
  if (!C.room || !C.name) return;
  localStorage.setItem('jp-name', C.name);
  const q = JP.peerQuery(); q.set('room', C.room); history.replaceState(null, '', 'play.html?' + q);
  C.joined = true;
  $('#join').classList.add('hidden'); $('#game').classList.remove('hidden');
  $('#me').textContent = C.name;
  wake(); connect(); render();
};
$('#leave').onclick = () => { if (!confirm('Leave the game? You can rejoin with the same name and keep your score.')) return; C.joined = false; try { C.conn?.close(); C.peer?.destroy(); } catch {} location.reload(); };

/* ---------------- networking ---------------- */
function netMsg(t) { const n = $('#net'); n.classList.toggle('hidden', !t); n.textContent = t || ''; }
function retry(ms = 2000) { clearTimeout(C.retryT); if (C.joined) C.retryT = setTimeout(connect, ms); }
function connect() {
  clearTimeout(C.retryT);
  if (C.conn && C.conn.open) return;
  netMsg(C.fails >= 2
    ? 'Found the room, but your device could not open a connection to the host. Retrying... Tell the host: you may need the relay (TURN) server set up, then reopen the new join link.'
    : 'Connecting to room ' + C.room + '...');
  if (!C.peer || C.peer.destroyed) {
    const peer = C.peer = new Peer(JP.peerOptions());
    peer.on('open', () => openConn());
    peer.on('disconnected', () => { if (!peer.destroyed) setTimeout(() => !peer.destroyed && peer.disconnected && peer.reconnect(), 1000); });
    peer.on('error', err => {
      console.warn('peer error', err.type, err);
      if (err.type === 'peer-unavailable') { C.fails = 0; netMsg(`Room ${C.room} not found. Check the code, and that the host page is open. Retrying...`); retry(3000); }
      else if (['network', 'server-error', 'socket-error', 'socket-closed', 'unavailable-id'].includes(err.type)) { netMsg('Cannot reach the connection server (0.peerjs.com). A firewall, VPN or ad blocker may be blocking it. Retrying...'); try { peer.destroy(); } catch {} retry(3000); }
    });
  } else if (C.peer.open) openConn();
  else retry(1500);
}
function openConn() {
  if (C.conn && C.conn.open) return;
  try { C.conn?.close(); } catch {}
  const c = C.conn = C.peer.connect(JP.PEER_PREFIX + C.room, { reliable: true });
  const to = setTimeout(() => { if (!c.open && C.conn === c) { C.fails++; try { c.close(); } catch {} retry(500); } }, 9000);
  c.on('open', () => { clearTimeout(to); C.connected = true; C.fails = 0; netMsg(''); c.send({ t: 'hello', clientId: C.clientId, name: C.name }); render(); });
  c.on('data', onData);
  const lost = () => { clearTimeout(to); if (C.conn !== c) return; C.connected = false; render(); netMsg('Connection lost, reconnecting...'); retry(1500); };
  c.on('close', lost); c.on('error', lost);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && C.joined) { if (!C.connected) connect(); wake(); } });
async function wake() { try { if ('wakeLock' in navigator && !C.wakeLock) { C.wakeLock = await navigator.wakeLock.request('screen'); C.wakeLock.addEventListener('release', () => C.wakeLock = null); } } catch {} }

function onData(m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'ping') return C.conn.send({ t: 'pong', ts: m.ts });
  if (m.t === 'kicked') { C.joined = false; alert('The host removed you from the game.'); try { C.peer.destroy(); } catch {} location.reload(); return; }
  if (m.t === 'view') {
    if (m.buzz.armed && m.buzz.armId !== C.lastArmId) { C.lastArmId = m.buzz.armId; C.armAt = performance.now(); }
    if (m.req && m.req.kind === 'answer' && m.req.left != null) { C.leftAt = performance.now(); C.leftVal = m.req.left; }
    C.view = m; render();
  }
}

/* ---------------- buzzing ---------------- */
function press() {
  const v = C.view; if (!v || !C.connected) return;
  if (v.apReady) { if (!v.apReady.done) { C.conn.send({ t: 'ready' }); if (navigator.vibrate) navigator.vibrate(30); } return; }
  const b = v.buzz, now = performance.now();
  if (!b.open || b.winner || b.excluded) return;
  if (!b.armed) { C.lockedUntil = now + (v.lockout || 0); flash('locked'); return; }
  if (now < C.lockedUntil) { flash('locked'); return; }
  if (C.sentArm === b.armId) return;
  C.sentArm = b.armId;
  C.conn.send({ t: 'buzz', armId: b.armId, rt: now - C.armAt });
  if (navigator.vibrate) navigator.vibrate(30);
  render();
}
let flashT;
function flash(cls) {
  const el = $('#buzz'); el.className = cls; el.innerHTML = 'TOO EARLY<small>Wait for red</small>';
  clearTimeout(flashT); flashT = setTimeout(render, Math.max(300, C.view?.lockout || 250));
}
$('#buzz').addEventListener('pointerdown', e => { e.preventDefault(); press(); });
document.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.target.matches('input, textarea, button')) { e.preventDefault(); press(); } });

/* ---------------- render ---------------- */
function render() {
  if (!C.joined) return;
  const v = C.view;
  $('#dot').className = 'dot ' + (C.connected ? 'on' : '');
  if (!v) { $('#msg').textContent = C.connected ? 'Joined. Waiting for the host...' : ''; setBtn('', 'WAIT'); return; }
  $('#me').textContent = v.me.name || C.name;
  const sc = $('#score'); sc.textContent = fmt(v.me.score); sc.className = 'score' + (v.me.score < 0 ? ' neg' : '');
  $('#msg').textContent = v.msg || '';
  renderButton(v);
  $('#buzz').classList.toggle('hidden', !v.apReady && (!!v.req || v.phase.startsWith('final') || v.phase.startsWith('ap_') || v.phase === 'end'));
  renderReq(v);
  $('#board').innerHTML = [...v.players].sort((a, b) => b.score - a.score).map(p => `<div class="${p.id === v.me.id ? 'meRow' : ''}"><span>${p.id === v.controlId ? '&#9656; ' : ''}${esc(p.name)}${p.connected ? '' : ' <span class="mute status">(offline)</span>'}</span><b>${fmt(p.score)}</b></div>`).join('');
}
function setBtn(cls, html) { const el = $('#buzz'); if (el.className !== cls) el.className = cls; if (el.innerHTML !== html) el.innerHTML = html; }
function renderButton(v) {
  const b = v.buzz;
  if (v.apReady) return setBtn(v.apReady.done ? 'won' : 'armed', v.apReady.done ? 'READY!<small>Waiting for the host</small>' : "I'M READY<small>Tap when you're ready</small>");
  if (v.phase !== 'clue') return setBtn('', v.phase === 'board' ? 'WAIT<small>Next clue soon</small>' : v.phase === 'dd_clue' || v.phase === 'dd_wager' ? 'DAILY DOUBLE<small>Not your turn to buzz</small>' : 'WAIT');
  if (b.winner) return setBtn(b.winner === v.me.id ? 'won' : 'lost', b.winner === v.me.id ? "YOU'RE IN!<small>Answer out loud</small>" : esc(b.winnerName || 'Someone') + '<small>buzzed in</small>');
  if (b.excluded) return setBtn('excluded', 'LOCKED OUT<small>You already answered this one</small>');
  if (!b.open) return setBtn('', 'WAIT');
  if (b.armed && C.sentArm === b.armId) return setBtn('sent', 'BUZZED<small>Waiting...</small>');
  if (b.armed) return setBtn('armed', 'BUZZ!');
  setBtn('ready', 'GET READY<small>Wait for red</small>');
}
function renderReq(v) {
  const r = v.req, box = $('#req');
  const sig = r ? r.kind + ':' + (r.ctx || '') + ':' + v.phase : '';
  if (sig !== C.reqSig) {
    C.reqSig = sig;
    if (!r) box.innerHTML = '';
    else if (r.kind === 'wager') {
      const cat = r.category || v.final?.category;
      box.innerHTML = `<form class="panel" id="wf"><h3>${r.title ? esc(r.title) + ' wager' : r.ctx === 'dd' ? 'Daily Double wager' : 'Final Jeopardy wager'}</h3>
        ${cat ? `<p>Category: <b>${esc(cat)}</b></p>` : ''}
        <p class="mute small">Between ${fmt(r.min)} and ${fmt(r.max)}.</p>
        <input type="number" id="wamt" inputmode="numeric" min="${r.min}" max="${r.max}" step="1" required>
        <div class="row" style="margin-top:.6rem"><button type="button" id="allin">All in (${fmt(r.max)})</button>${r.allowSkip ? '<button type="button" id="skip">Sit out</button>' : ''}<span class="grow"></span><button class="primary big">Lock wager</button></div>
        <p class="small" id="wst"></p></form>`;
      $('#allin').onclick = () => { $('#wamt').value = r.max; };
      const sk = $('#skip'); if (sk) sk.onclick = () => C.conn.send({ t: 'wager', amount: 0 });
      $('#wf').onsubmit = e => {
        e.preventDefault();
        const a = Math.round(+$('#wamt').value);
        if (!(a >= C.view.req.min && a <= C.view.req.max)) { $('#wst').textContent = `Must be between ${fmt(C.view.req.min)} and ${fmt(C.view.req.max)}.`; return; }
        C.conn.send({ t: 'wager', amount: a }); $('#wamt').blur();
      };
    } else if (r.kind === 'image') {
      box.innerHTML = `<form class="panel" id="imf"><h3>${esc(r.title || 'Final Jeopardy')}</h3><p>Category: <b>${esc(r.category || v.final?.category)}</b></p>
        <label for="imgin">Your picture (take a photo or pick one)</label><input type="file" id="imgin" accept="image/*">
        <img id="imgprev" alt="" style="max-width:100%;max-height:38vh;display:none;border-radius:8px;margin-top:.6rem">
        <label for="atext">Note (optional)</label><textarea id="atext" maxlength="200" rows="2" style="min-height:3em"></textarea>
        <div class="row" style="margin-top:.6rem"><span id="aleft" class="mute grow"></span><button class="primary big" id="imsend" disabled>Send picture</button></div>
        <p class="small" id="ast"></p></form>`;
      const t = $('#atext'); t.value = r.value || '';
      const sendNote = () => C.conn?.open && C.conn.send({ t: 'final', text: t.value });
      t.oninput = JP.debounce(sendNote, 250);
      let pic = null;
      $('#imgin').onchange = async e => {
        const f = e.target.files[0]; if (!f) return;
        $('#ast').textContent = 'Preparing picture...';
        try { pic = await shrinkImage(f); } catch { $('#ast').textContent = 'Could not read that picture. Try another one.'; return; }
        const pv = $('#imgprev'); pv.src = URL.createObjectURL(pic); pv.style.display = 'block';
        $('#imsend').disabled = false; $('#ast').textContent = `Ready (${Math.round(pic.size / 1024)} KB). Tap Send picture.`;
      };
      $('#imf').onsubmit = async e => {
        e.preventDefault(); if (!pic || !C.conn?.open) return;
        $('#imsend').disabled = true; $('#ast').textContent = 'Sending...';
        C.conn.send({ t: 'finalImage', data: await pic.arrayBuffer(), mime: pic.type });
        sendNote(); C.sentPic = true;
        setTimeout(() => { if ($('#imsend')) $('#imsend').disabled = false; }, 1500);
      };
    } else if (r.kind === 'answer') {
      box.innerHTML = `<form class="panel" id="af"><h3>${esc(r.title || 'Final Jeopardy')}</h3><p>Category: <b>${esc(r.category || v.final?.category)}</b></p>
        <label for="atext">Your response (watch the stream for the clue)</label><textarea id="atext" maxlength="200" placeholder="What is..."></textarea>
        <div class="row" style="margin-top:.6rem"><span id="aleft" class="mute grow"></span><button class="primary">Submit</button></div><p class="small mute" id="ast">Whatever is typed when time runs out counts.</p></form>`;
      const t = $('#atext'); t.value = r.value || '';
      const send = () => C.conn?.open && C.conn.send({ t: 'final', text: t.value });
      C.finalSend = JP.debounce(send, 250);
      t.oninput = C.finalSend;
      $('#af').onsubmit = e => { e.preventDefault(); send(); $('#ast').textContent = 'Sent. You can still edit until time runs out.'; };
    }
  }
  if (r && r.kind === 'image' && $('#ast') && r.hasImage && C.sentPic) $('#ast').innerHTML = '<b>Picture received by the host.</b> You can send a new one until time runs out; the last one counts.';
  if (r && r.kind === 'wager' && $('#wst')) $('#wst').innerHTML = r.value == null ? '' : r.value === 0 && r.allowSkip ? '<b>Sitting this one out.</b> You can still wager until the host continues.' : `<b>Locked in: ${fmt(r.value)}</b>. You can change it until the host continues.`;
}
// downscale a photo so it travels quickly over the connection (max 1600 px, JPEG on white)
async function shrinkImage(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(bmp, 0, 0, cv.width, cv.height);
  return new Promise(res => cv.toBlob(res, 'image/jpeg', 0.86));
}
setInterval(() => {
  const el = $('#aleft'); if (!el || C.leftVal == null) return;
  const left = Math.max(0, C.leftVal - (performance.now() - C.leftAt));
  el.textContent = Math.ceil(left / 1000) + 's left';
}, 250);
