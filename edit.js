'use strict';
const E = { game: null, tab: 0, sel: null, urls: {} };
const { $, $$, esc } = JP;

const toast = msg => { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), 2500); };

/* ---------------- library ---------------- */
async function showLibrary() {
  E.game = null;
  history.replaceState(null, '', 'edit.html' + (JP.peerQuery().toString() ? '?' + JP.peerQuery() : ''));
  $('#edView').classList.add('hidden'); $('#libView').classList.remove('hidden');
  const games = await JP.listGames();
  $('#libList').innerHTML = games.length ? games.map(g => `
    <div class="item">
      <span class="grow"><b>${esc(g.title)}</b> <span class="mute small">edited ${new Date(g.updated).toLocaleString()}</span></span>
      <button class="sm" data-open="${g.id}">Edit</button>
      <button class="sm" data-exp="${g.id}">Export</button>
      <button class="sm" data-dup="${g.id}">Duplicate</button>
      <button class="sm bad" data-del="${g.id}">Delete</button>
    </div>`).join('') : '<p class="mute">No games yet. Create one, or add the demo game to see how it works.</p>';
}
$('#libList').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.open) openGame(b.dataset.open);
  if (b.dataset.exp) exportGame(b.dataset.exp);
  if (b.dataset.dup) { const g = await JP.getGame(b.dataset.dup); await JP.copyGame(g.id, g.data.title + ' (copy)'); showLibrary(); }
  if (b.dataset.del) {
    const g = await JP.getGame(b.dataset.del);
    if (confirm(`Delete "${g.data.title}"? This can't be undone. Export it first if you want a backup.`)) { await JP.deleteGame(g.id); showLibrary(); }
  }
});
$('#newBtn').onclick = async () => { const g = { id: JP.uid(), data: JP.newGameData() }; await JP.putGame(g); openGame(g.id); };
$('#importBtn').onclick = () => $('#importFile').click();
$('#importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const g = await JP.importZip(f); if (g.missing.length) alert('Imported, but these media files were missing:\n' + g.missing.join('\n')); openGame(g.id); }
  catch (err) { alert('Import failed: ' + err.message); }
};
$('#demoBtn').onclick = async () => {
  try { const r = await fetch('samples/demo.zip'); if (!r.ok) throw new Error(r.status); await JP.importZip(await r.blob()); showLibrary(); toast('Demo game added'); }
  catch (err) { alert('Could not load the demo (it needs the site to be served over http, not opened as a file): ' + err.message); }
};
async function exportGame(id) {
  const g = await JP.getGame(id);
  JP.download(await JP.exportZip(id), JP.safeName(g.data.title) + '.zip');
}

/* ---------------- editor ---------------- */
async function openGame(id) {
  const g = await JP.getGame(id); if (!g) return showLibrary();
  JP.normalize(g.data);
  E.game = g; E.tab = 0; E.sel = null;
  Object.values(E.urls).forEach(URL.revokeObjectURL); E.urls = {};
  const q = JP.peerQuery(); q.set('edit', id);
  history.replaceState(null, '', 'edit.html?' + q);
  const hq = JP.peerQuery(); hq.set('game', id);
  $('#hostBtn').href = 'host.html?' + hq;
  $('#libView').classList.add('hidden'); $('#edView').classList.remove('hidden');
  $('#titleIn').value = g.data.title;
  render();
}
const save = JP.debounce(async () => { await JP.putGame(E.game); $('#savedLbl').textContent = 'Saved'; }, 400);
const changed = () => { $('#savedLbl').textContent = 'Saving...'; save(); };

$('#backBtn').onclick = showLibrary;
$('#exportBtn').onclick = async () => { await JP.putGame(E.game); exportGame(E.game.id); };
$('#titleIn').oninput = e => { E.game.data.title = e.target.value; changed(); };

function render() { renderTabs(); renderRound(); renderForm(); }

function renderTabs() {
  const d = E.game.data;
  $('#tabs').innerHTML = `<button class="${E.tab === 'home' ? 'on' : ''}" data-tab="home">Home screen</button>` + d.rounds.map((r, i) => `<button class="${E.tab === i ? 'on' : ''}" data-tab="${i}">${esc(r.name || 'Round ' + (i + 1))}</button>`).join('')
    + `<button class="${E.tab === 'final' ? 'on' : ''}" data-tab="final">Final Jeopardy</button><button data-addround>+ Round</button>`;
}
$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if ('addround' in b.dataset) {
    const d = E.game.data, last = d.rounds[d.rounds.length - 1];
    const base = last ? (last.categories[0]?.clues[0]?.value || 200) * 2 : 200;
    d.rounds.push(JP.newRound('Round ' + (d.rounds.length + 1), base, last?.categories.length || 6, last?.categories[0]?.clues.length || 5));
    E.tab = d.rounds.length - 1; E.sel = null; changed(); return render();
  }
  E.tab = ['final', 'home'].includes(b.dataset.tab) ? b.dataset.tab : +b.dataset.tab; E.sel = null; render();
});

function renderRound() {
  if (E.tab === 'final') { $('#roundTools').innerHTML = ''; $('#gridWrap').innerHTML = '<p class="mute">Final Jeopardy is a single clue. Edit it on the right.</p>'; return; }
  if (E.tab === 'home') { $('#roundTools').innerHTML = ''; $('#gridWrap').innerHTML = '<p class="mute">The home screen shows the game title, the room code and (optionally) a QR code to join. Set its music on the right.</p>'; return; }
  const r = E.game.data.rounds[E.tab], cats = r.categories, rows = Math.max(0, ...cats.map(c => c.clues.length));
  const ddCount = cats.reduce((n, c) => n + c.clues.filter(q => q.dd).length, 0);
  $('#roundTools').innerHTML = `
    <input id="roundName" value="${esc(r.name)}" style="max-width:240px" placeholder="Round name">
    <button class="sm" data-t="addcat">+ Category</button><button class="sm" data-t="delcat" ${cats.length < 2 ? 'disabled' : ''}>- Category</button>
    <button class="sm" data-t="addrow">+ Row</button><button class="sm" data-t="delrow" ${rows < 2 ? 'disabled' : ''}>- Row</button>
    <button class="sm" data-t="dd">Randomize Daily Doubles</button>
    <span class="mute small">${ddCount} Daily Double${ddCount === 1 ? '' : 's'}</span>
    <span class="grow"></span>
    <button class="sm bad" data-t="delround" ${E.game.data.rounds.length < 2 ? 'disabled' : ''}>Delete round</button>`;
  $('#roundName').oninput = e => { r.name = e.target.value; changed(); renderTabs(); };
  let h = `<div class="grid" style="grid-template-columns:repeat(${cats.length}, minmax(110px,1fr))">`;
  h += cats.map((c, ci) => `<div class="cathead ${E.sel && E.sel.cat === ci ? 'sel' : ''}"><input class="cat" data-cat="${ci}" value="${esc(c.name)}" placeholder="Category ${ci + 1}">
    <button class="catimg" data-catimg="${ci}" title="Category image">${c.image ? `<img data-thumb="${esc(c.image.file)}" alt="">` : 'Image'}</button></div>`).join('');
  for (let i = 0; i < rows; i++) cats.forEach((c, ci) => {
    const q = c.clues[i]; if (!q) { h += '<div></div>'; return; }
    const empty = !q.clue && !q.media, incomplete = (q.clue || q.media) && !q.answer;
    const sel = E.sel && E.sel.c === ci && E.sel.i === i;
    h += `<div class="cell ${sel ? 'sel' : ''} ${empty ? 'empty' : ''} ${incomplete ? 'warn' : ''}" data-c="${ci}" data-i="${i}" title="${incomplete ? 'Missing answer' : ''}">
      <div class="v">${JP.fmt(+q.value || 0)}</div><div class="s">${esc(q.clue)}</div>
      <div class="b">${q.media ? `<span>${q.media.type}</span>` : ''}${q.music ? '<span>music</span>' : ''}${q.answerMedia ? '<span>resp media</span>' : ''}${JP.hasAlt(q) ? `<span>alt x${JP.altMult(q)}</span>` : ''}${q.dd ? '<span class="dd">DD</span>' : ''}${q.allplay ? '<span class="dd">ALL</span>' : ''}</div></div>`;
  });
  $('#gridWrap').innerHTML = h + '</div>';
  JP.$$('img[data-thumb]').forEach(async im => { im.src = await mediaUrl(im.dataset.thumb); });
}
$('#gridWrap').addEventListener('input', e => {
  if (e.target.dataset.cat === undefined) return;
  E.game.data.rounds[E.tab].categories[+e.target.dataset.cat].name = e.target.value; changed();
});
$('#gridWrap').addEventListener('click', e => {
  const ib = e.target.closest('[data-catimg]');
  if (ib) { E.sel = { cat: +ib.dataset.catimg }; renderRound(); renderForm(); return; }
  const cell = e.target.closest('.cell'); if (!cell) return;
  E.sel = { c: +cell.dataset.c, i: +cell.dataset.i }; renderRound(); renderForm();
  setTimeout(() => $('#f_clue')?.focus(), 0);
});
$('#roundTools').addEventListener('click', e => {
  const t = e.target.closest('button')?.dataset.t; if (!t) return;
  const d = E.game.data, r = d.rounds[E.tab], cats = r.categories;
  const rows = Math.max(...cats.map(c => c.clues.length));
  const rowValue = i => cats.find(c => c.clues[i])?.clues[i].value ?? (cats[0].clues[0]?.value || 200) * (i + 1);
  if (t === 'addcat') cats.push({ name: '', clues: Array.from({ length: rows }, (_, i) => JP.newClue(rowValue(i))) });
  if (t === 'delcat') { if (!confirm('Remove the last category and its clues?')) return; cats.pop(); }
  if (t === 'addrow') { const step = rows > 1 ? rowValue(rows - 1) - rowValue(rows - 2) : rowValue(0); cats.forEach(c => c.clues.push(JP.newClue(rowValue(rows - 1) + step))); }
  if (t === 'delrow') { if (!confirm('Remove the bottom row of clues?')) return; cats.forEach(c => c.clues.pop()); }
  if (t === 'dd') {
    const n = +prompt('How many Daily Doubles in this round?', E.tab === 0 ? 1 : 2); if (!(n >= 0)) return;
    let all = []; cats.forEach(c => c.clues.forEach((q, i) => { q.dd = false; if (i > 0) all.push(q); })); // never on the top row
    const filled = all.filter(q => q.clue || q.media); if (filled.length >= n) all = filled; // prefer clues that are written
    for (let k = 0; k < n && all.length; k++) all.splice(Math.floor(Math.random() * all.length), 1)[0].dd = true;
  }
  if (t === 'delround') { if (!confirm(`Delete the round "${r.name}" and all its clues?`)) return; d.rounds.splice(E.tab, 1); E.tab = 0; }
  E.sel = null; changed(); render();
});

/* ---------------- clue form ---------------- */
function currentClue() {
  if (E.tab === 'final') return E.game.data.final;
  if (E.tab === 'home') return null;
  if (!E.sel || E.sel.cat != null) return null;
  return E.game.data.rounds[E.tab].categories[E.sel.c]?.clues[E.sel.i] || null;
}
async function mediaUrl(file) {
  if (E.urls[file]) return E.urls[file];
  const b = await JP.getMedia(E.game.id, file);
  return b ? (E.urls[file] = URL.createObjectURL(b)) : '';
}
async function renderHomeForm() {
  const d = E.game.data;
  $('#form').innerHTML = `<h2>Home screen</h2>
    ${mediaHTML(d, 'lobbyMusic', 'Music (loops while the home screen is up, fades out when you start a round)', 'audio/*')}
    <p class="help">The QR code is switched on and off from the host panel.</p>`;
  bindMedia(d, 'lobbyMusic');
  if (d.lobbyMusic) { const url = await mediaUrl(d.lobbyMusic.file); const box = $('#prev_lobbyMusic'); if (box) box.innerHTML = url ? `<audio src="${url}" controls></audio>` : '<p class="mute small">Media file missing.</p>'; }
}
async function renderCatForm(ci) {
  const c = E.game.data.rounds[E.tab].categories[ci];
  $('#form').innerHTML = `<h2>Category ${ci + 1}</h2>
    <label>Name</label><input id="c_name" value="${esc(c.name)}">
    <p class="help">With an image set, the board shows the image instead of the name. The name still appears on your host panel, so it is worth filling in.</p>
    <label>Image</label>
    <div class="row"><input type="file" id="c_file" accept="image/*" class="hidden"><button class="sm" id="c_pick">${c.image ? 'Replace' : 'Add'} image</button>
      ${c.image ? `<span class="small mute grow">${esc(c.image.name || c.image.file)}</span><button class="sm bad" id="c_rm">Remove</button>` : ''}</div>
    <div class="preview" id="c_prev"></div>
    <p class="help">Wide images work best (the header cell is about 2:1). Transparent PNGs look good on the blue.</p>`;
  $('#c_name').oninput = e => { c.name = e.target.value; changed(); const el = $(`input.cat[data-cat="${ci}"]`); if (el) el.value = c.name; };
  $('#c_pick').onclick = () => $('#c_file').click();
  $('#c_file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    if (JP.mediaType(f.type || JP.guessMime(f.name)) !== 'image') return alert('Pick an image file.');
    const ext = (f.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
    const file = 'c_' + JP.uid(8) + '.' + ext;
    await JP.putMedia(E.game.id, file, f);
    c.image = { file, type: 'image', name: f.name };
    changed(); renderRound(); renderForm();
  };
  const rm = $('#c_rm'); if (rm) rm.onclick = () => { c.image = null; changed(); renderRound(); renderForm(); };
  if (c.image) { const url = await mediaUrl(c.image.file); $('#c_prev').innerHTML = url ? `<img src="${url}" style="background:#0a14a0;padding:8px">` : '<p class="mute small">Image file missing.</p>'; }
}
async function renderForm() {
  if (E.tab === 'home') return renderHomeForm();
  if (E.tab !== 'final' && E.sel && E.sel.cat != null) return renderCatForm(E.sel.cat);
  const q = currentClue(), fin = E.tab === 'final';
  if (!q) { $('#form').innerHTML = '<p class="mute">Click a clue on the board to edit it.</p><p class="help">Write the clue as the statement shown on the board, and the answer as the correct response that only you will see on the host panel. Media plays on the stream board; your players hear audio only if you share the board with audio on Discord.</p>'; return; }
  const cat = fin ? null : E.game.data.rounds[E.tab].categories[E.sel.c];
  $('#form').innerHTML = `
    <h2>${fin ? 'Final Jeopardy' : esc(cat.name || 'Category ' + (E.sel.c + 1))}</h2>
    ${fin ? `<label>Category</label><input id="f_category" value="${esc(q.category)}">`
          : `<div class="row"><div class="grow"><label>Value</label><input id="f_value" type="number" step="100" value="${+q.value || 0}"></div>
             <div style="margin-top:1.4em"><label class="inline"><input type="checkbox" id="f_dd" ${q.dd ? 'checked' : ''}> Daily Double</label><br>
             <label class="inline" title="Every player may wager from $0 up to this clue's value and types a response"><input type="checkbox" id="f_ap" ${q.allplay ? 'checked' : ''}> Everyone plays</label></div></div>
             ${q.allplay ? `<label class="inline" style="margin-top:.4rem"><input type="checkbox" id="f_apmax" ${q.apForceMax ? 'checked' : ''}> Everyone plays for the full value (no wager step)</label>
               <p class="help">${q.apForceMax ? 'Every player plays for the full value: right adds it, wrong subtracts it.' : 'Each player secretly wagers $0 up to this value (or sits out), then types a response on their phone. Right adds the wager, wrong subtracts it.'}</p>` : ''}`}
    <label>Clue (shown on the board)</label><textarea id="f_clue" rows="4">${esc(q.clue)}</textarea>
    <label>Correct response (host only)</label><input id="f_answer" value="${esc(q.answer)}">
    <div class="row"><div class="grow"><label>Alternate response (optional)</label><input id="f_alt" value="${esc(q.altAnswer || '')}" placeholder="Also accepted, worth a different amount"></div>
      <div style="width:6.5em"><label>Multiplier</label><input id="f_mult" type="number" step="0.1" min="0.1" value="${JP.altMult(q)}"></div></div>
    ${mediaHTML(q, 'media', 'Clue media (image, video or audio)')}
    ${mediaHTML(q, 'music', 'Music (optional audio that plays along with the clue media, e.g. a song over a silent video)', 'audio/*')}
    ${mediaHTML(q, 'answerMedia', 'Response media (optional, shown when you reveal the answer)')}
    ${fin ? `<label>Players respond with</label><select id="f_rtype"><option value="text">Typed text</option><option value="image" ${q.responseType === 'image' ? 'selected' : ''}>An image (photo or picture from their phone)</option></select>
      <label>Scoring</label><select id="f_scoring"><option value="wager">Wagers (classic)</option><option value="points" ${q.scoring === 'points' ? 'selected' : ''}>I give each player points (no wagers, everyone plays)</option></select>
      <label>Time limit in seconds (0 = use the host setting)</label><input id="f_time" type="number" min="0" max="3600" step="10" value="${+q.time || 0}">
      <p class="help">On the board, your correct response is revealed first, then each player's.</p>` : ''}
    ${fin ? '' : `<div class="row" style="margin-top:1rem"><button class="sm" id="f_prevclue">&larr; Prev</button><button class="sm" id="f_next">Next &rarr;</button><span class="grow"></span><button class="sm" id="f_clear">Clear clue</button></div>`}`;
  const bind = (id, fn) => { const el = $('#' + id); if (el) el.oninput = e => { fn(e.target); changed(); renderRound(); }; };
  bind('f_category', el => q.category = el.value);
  bind('f_value', el => q.value = +el.value || 0);
  bind('f_clue', el => q.clue = el.value);
  bind('f_answer', el => q.answer = el.value);
  bind('f_alt', el => q.altAnswer = el.value);
  bind('f_mult', el => q.altMult = +el.value > 0 ? +el.value : 1.5);
  const dd = $('#f_dd'); if (dd) dd.onchange = () => { q.dd = dd.checked; if (q.dd) q.allplay = false; changed(); renderRound(); renderForm(); };
  const apm = $('#f_apmax'); if (apm) apm.onchange = () => { q.apForceMax = apm.checked; changed(); renderForm(); };
  const ap = $('#f_ap'); if (ap) ap.onchange = () => { q.allplay = ap.checked; if (q.allplay) q.dd = false; changed(); renderRound(); renderForm(); };
  bindMedia(q, 'media'); bindMedia(q, 'music'); bindMedia(q, 'answerMedia');
  const rt = $('#f_rtype'); if (rt) rt.onchange = () => { q.responseType = rt.value; changed(); };
  const sc = $('#f_scoring'); if (sc) sc.onchange = () => { q.scoring = sc.value; changed(); };
  bind('f_time', el => q.time = Math.max(0, Math.round(+el.value || 0)));
  const step = d => {
    const cats = E.game.data.rounds[E.tab].categories; let { c, i } = E.sel;
    i += d; if (i >= cats[c].clues.length) { i = 0; c = (c + 1) % cats.length; } if (i < 0) { c = (c - 1 + cats.length) % cats.length; i = cats[c].clues.length - 1; }
    E.sel = { c, i }; renderRound(); renderForm(); setTimeout(() => $('#f_clue')?.focus(), 0);
  };
  if (!fin) {
    $('#f_next').onclick = () => step(1); $('#f_prevclue').onclick = () => step(-1);
    $('#f_clear').onclick = () => { if (!confirm('Clear this clue?')) return; Object.assign(q, { clue: '', answer: '', altAnswer: '', altMult: 1.5, media: null, music: null, answerMedia: null, dd: false, allplay: false }); changed(); renderRound(); renderForm(); };
  }
  for (const k of ['media', 'music', 'answerMedia']) if (q[k]) {
    const url = await mediaUrl(q[k].file), t = q[k].type, box = $('#prev_' + k); if (!box) continue;
    box.innerHTML = !url ? '<p class="mute small">Media file missing.</p>'
      : t === 'image' ? `<img src="${url}">` : t === 'video' ? `<video src="${url}" controls ${q[k].muted ? 'muted' : ''}></video>` : `<audio src="${url}" controls></audio>`;
  }
}
// media picker for a clue field ('media' or 'answerMedia')
function mediaHTML(q, k, label, accept = 'image/*,video/*,audio/*') {
  const m = q[k];
  return `<label>${label}</label>
    <div class="row"><input type="file" id="file_${k}" accept="${accept}" class="hidden">
      <button class="sm" id="pick_${k}">${m ? 'Replace' : 'Add'}</button>
      ${m ? `<span class="small mute grow">${esc(m.name || m.file)} (${m.type})</span><button class="sm bad" id="rm_${k}">Remove</button>` : ''}</div>
    ${m && m.type !== 'image' ? `<div class="row" style="margin-top:.5rem"><label class="inline"><input type="checkbox" id="loop_${k}" ${m.loop ? 'checked' : ''}> Loop ${m.type}</label>
      ${m.type === 'video' ? `<label class="inline"><input type="checkbox" id="mute_${k}" ${m.muted ? 'checked' : ''}> Mute video sound</label>` : ''}</div>` : ''}
    <div class="preview" id="prev_${k}"></div>`;
}
function bindMedia(q, k) {
  $('#pick_' + k).onclick = () => $('#file_' + k).click();
  $('#file_' + k).onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const type = JP.mediaType(f.type || JP.guessMime(f.name));
    if (!type) return alert('That file is not an image, video or audio file.');
    if ((k === 'music' || k === 'lobbyMusic') && type !== 'audio') return alert('Music has to be an audio file (mp3, ogg, wav, m4a...).');
    if (f.size > 150e6 && !confirm(`This file is ${(f.size / 1e6).toFixed(0)} MB. Large files make the .zip big. Use it anyway?`)) return;
    const ext = (f.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '');
    const file = 'm_' + JP.uid(8) + '.' + ext;
    await JP.putMedia(E.game.id, file, f);
    q[k] = { file, type, name: f.name };
    if (k === 'lobbyMusic') q[k].loop = true;
    changed(); renderRound(); renderForm();
  };
  const rm = $('#rm_' + k); if (rm) rm.onclick = () => { q[k] = null; changed(); renderRound(); renderForm(); };
  const lp = $('#loop_' + k); if (lp) lp.onchange = () => { q[k].loop = lp.checked; changed(); };
  const mt = $('#mute_' + k); if (mt) mt.onchange = () => { q[k].muted = mt.checked; changed(); renderForm(); };
}

/* ---------------- boot ---------------- */
(async () => {
  const id = new URLSearchParams(location.search).get('edit');
  if (id && await JP.getGame(id)) openGame(id); else showLibrary();
})();
