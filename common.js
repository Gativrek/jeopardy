/* Shared helpers: storage (IndexedDB), game model, PeerJS config, zip import/export. */
'use strict';

const JP = {};

/* ---------- small utils ---------- */
JP.$ = (sel, root = document) => root.querySelector(sel);
JP.$$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
JP.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
JP.uid = (n = 10) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
JP.roomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[b % 24]).join('');
JP.clone = o => JSON.parse(JSON.stringify(o));
JP.fmt = n => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US');
JP.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/* ---------- PeerJS ---------- */
JP.PEER_PREFIX = 'jpdy-gtvk-';
// Optional self-hosted PeerServer: ?peerHost=example.com&peerPort=443&peerPath=/&peerSecure=1
// Optional TURN: ?turn=turn:host:3478&turnUser=u&turnPass=p
JP.peerParamKeys = ['peerHost', 'peerPort', 'peerPath', 'peerSecure', 'turn', 'turnUser', 'turnPass'];
JP.TURN_KEY = 'jp-turn';
// Relay (TURN) config: from the URL (players get it through the join link) or saved by the host in Settings.
JP.turnConfig = () => {
  const p = new URLSearchParams(location.search);
  if (p.get('turn')) return { urls: p.get('turn'), user: p.get('turnUser') || '', pass: p.get('turnPass') || '' };
  try { const t = JSON.parse(localStorage.getItem(JP.TURN_KEY) || 'null'); return t && t.urls ? t : null; } catch { return null; }
};
JP.peerOptions = () => {
  const p = new URLSearchParams(location.search);
  const o = { debug: 1 };
  if (p.get('peerHost')) {
    o.host = p.get('peerHost');
    o.port = +(p.get('peerPort') || 443);
    o.path = p.get('peerPath') || '/';
    o.secure = p.get('peerSecure') !== '0';
  }
  const ice = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:global.stun.twilio.com:3478' }];
  const t = JP.turnConfig();
  if (t) ice.push({ urls: t.urls.split(/[\s,]+/).filter(Boolean), username: t.user || '', credential: t.pass || '' });
  o.config = { iceServers: ice };
  return o;
};
JP.peerQuery = () => {
  const p = new URLSearchParams(location.search), out = new URLSearchParams();
  JP.peerParamKeys.forEach(k => p.get(k) && out.set(k, p.get(k)));
  const t = JP.turnConfig();
  if (t && !out.get('turn')) { out.set('turn', t.urls); if (t.user) out.set('turnUser', t.user); if (t.pass) out.set('turnPass', t.pass); }
  return out;
};

/* ---------- IndexedDB library ----------
   games: { id, data, updated }     media: { key: "<gameId>/<file>", blob } */
JP.db = null;
JP.openDB = () => JP.db || (JP.db = new Promise((res, rej) => {
  const r = indexedDB.open('jeopardy', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('games', { keyPath: 'id' });
    r.result.createObjectStore('media', { keyPath: 'key' });
  };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
}));
JP.tx = async (store, mode, fn) => {
  const db = await JP.openDB();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode), s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
  });
};
JP.listGames = async () => (await JP.tx('games', 'readonly', s => s.getAll()))
  .map(g => ({ id: g.id, title: g.data.title, updated: g.updated }))
  .sort((a, b) => b.updated - a.updated);
JP.getGame = id => JP.tx('games', 'readonly', s => s.get(id));
JP.putGame = g => { g.updated = Date.now(); return JP.tx('games', 'readwrite', s => s.put({ id: g.id, data: g.data, updated: g.updated })); };
JP.getMedia = async (gameId, file) => { const r = await JP.tx('media', 'readonly', s => s.get(gameId + '/' + file)); return r && r.blob; };
JP.putMedia = (gameId, file, blob) => JP.tx('media', 'readwrite', s => s.put({ key: gameId + '/' + file, blob }));
JP.deleteMedia = (gameId, file) => JP.tx('media', 'readwrite', s => s.delete(gameId + '/' + file));
JP.deleteGame = async id => {
  await JP.tx('media', 'readwrite', s => s.delete(IDBKeyRange.bound(id + '/', id + '/\uffff')));
  await JP.tx('games', 'readwrite', s => s.delete(id));
};
JP.copyGame = async (id, title) => {
  const g = await JP.getGame(id), n = { id: JP.uid(), data: JP.clone(g.data) };
  if (title) n.data.title = title;
  for (const f of JP.mediaRefs(g.data)) { const b = await JP.getMedia(id, f); if (b) await JP.putMedia(n.id, f, b); }
  await JP.putGame(n);
  return n;
};

/* ---------- game model ---------- */
JP.newRound = (name, base, cats = 6, rows = 5) => ({
  name,
  categories: Array.from({ length: cats }, () => ({
    name: '',
    clues: Array.from({ length: rows }, (_, i) => JP.newClue(base * (i + 1)))
  }))
});
JP.newClue = value => ({ value, clue: '', answer: '', altAnswer: '', altMult: 1.5, media: null, music: null, answerMedia: null, dd: false, allplay: false, apForceMax: false });
JP.newGameData = () => ({
  title: 'Untitled game',
  rounds: [JP.newRound('Jeopardy!', 200), JP.newRound('Double Jeopardy!', 400)],
  final: { category: '', clue: '', answer: '', media: null }
});
JP.mediaType = mime => mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : null;
JP.mediaRefs = data => {
  const s = new Set();
  data.rounds.forEach(r => r.categories.forEach(c => { if (c.image) s.add(c.image.file); c.clues.forEach(q => ['media', 'music', 'answerMedia'].forEach(k => q[k] && s.add(q[k].file))); }));
  ['media', 'music', 'answerMedia'].forEach(k => data.final[k] && s.add(data.final[k].file));
  if (data.lobbyMusic) s.add(data.lobbyMusic.file);
  return s;
};
// Points for a correct answer: the alternate answer scales by its multiplier.
JP.hasAlt = q => !!(q && q.altAnswer && String(q.altAnswer).trim());
JP.altMult = q => (+q.altMult > 0 ? +q.altMult : 1.5);
JP.roundMax = round => Math.max(0, ...round.categories.flatMap(c => c.clues.map(q => +q.value || 0)));
JP.normalize = data => {
  if (!data || !Array.isArray(data.rounds)) throw new Error('Not a game file (missing "rounds")');
  data.title = data.title || 'Untitled game';
  data.lobbyMusic = data.lobbyMusic || null;
  data.rounds.forEach(r => {
    r.name = r.name || 'Round';
    r.categories = r.categories || [];
    r.categories.forEach(c => {
      c.name = c.name || ''; c.image = c.image || null;
      c.clues = (c.clues || []).map(q => Object.assign(JP.newClue(+q.value || 0), q, { dd: !!q.dd, allplay: !!q.allplay && !q.dd }));
    });
  });
  data.final = Object.assign({ category: '', clue: '', answer: '', altAnswer: '', altMult: 1.5, media: null, music: null, answerMedia: null, responseType: 'text', scoring: 'wager', time: 0 }, data.final || {});
  return data;
};

/* ---------- zip import/export ---------- */
JP.exportZip = async gameId => {
  const g = await JP.getGame(gameId), zip = new JSZip();
  zip.file('game.json', JSON.stringify(g.data, null, 2));
  for (const f of JP.mediaRefs(g.data)) { const b = await JP.getMedia(gameId, f); if (b) zip.file('media/' + f, b); }
  return zip.generateAsync({ type: 'blob' });
};
JP.importZip = async blob => {
  const zip = await JSZip.loadAsync(blob);
  const jf = zip.file('game.json') || zip.file(/(^|\/)game\.json$/)[0];
  if (!jf) throw new Error('No game.json inside the zip');
  const base = jf.name.replace(/game\.json$/, '');
  const data = JP.normalize(JSON.parse(await jf.async('string')));
  const game = { id: JP.uid(), data }, missing = [];
  for (const f of JP.mediaRefs(data)) {
    const entry = zip.file(base + 'media/' + f);
    if (!entry) { missing.push(f); continue; }
    await JP.putMedia(game.id, f, new Blob([await entry.async('arraybuffer')], { type: JP.guessMime(f) }));
  }
  await JP.putGame(game);
  game.missing = missing;
  return game;
};
JP.guessMime = f => ({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg'
}[f.split('.').pop().toLowerCase()] || 'application/octet-stream');
JP.deleteMediaPrefix = (gameId, prefix) => JP.tx('media', 'readwrite', s => s.delete(IDBKeyRange.bound(gameId + '/' + prefix, gameId + '/' + prefix + '\uffff')));
JP.download = (blob, name) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
JP.safeName = s => (s || 'game').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().replace(/\s+/g, '_') || 'game';
