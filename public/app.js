const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SCOPES = 'streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state';
const CLIP = { easy: 5, medium: 3, hard: 1 };
const EXTRA = 3; // seconds added by the host's extra-time button
let cfg, songs = [], cache = {}, deviceId = null, player = null, market = 'US';
let game = [], round = -1, picked = new Set(), cur = null, busy = false, preparing = false, over = false, listening = false, playHook = null, sdkReady = false, lastState = { phase: 'waiting' };
const socket = io(); let screenWin = null, roster = { players: [], phones: 0 }, srv = {};

const showErr = m => { $('err').textContent = m; $('err').hidden = !m; };
const log = m => { $('log').textContent += m + '\n'; $('log').scrollTop = 1e9; };

/* ---------- PKCE login ---------- */
const rand = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(x => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[x % 62]).join(''); };
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function login() {
  const v = rand(64); localStorage.setItem('verifier', v);
  const challenge = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, scope: SCOPES,
    code_challenge_method: 'S256', code_challenge: challenge, redirect_uri: cfg.redirectUri });
}
async function tokenReq(params) {
  const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, ...params }) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error_description || d.error);
  const old = JSON.parse(localStorage.getItem('tok') || '{}');
  localStorage.setItem('tok', JSON.stringify({ access: d.access_token, refresh: d.refresh_token || old.refresh, exp: Date.now() + d.expires_in * 1000 - 60000 }));
}
async function getToken() {
  const t = JSON.parse(localStorage.getItem('tok') || 'null');
  if (!t) return null;
  if (Date.now() > t.exp) { await tokenReq({ grant_type: 'refresh_token', refresh_token: t.refresh }); return JSON.parse(localStorage.getItem('tok')).access; }
  return t.access;
}
async function api(method, path, body, retry = 0) {
  const tok = await getToken();
  if (!tok) throw new Error('Not logged in');
  const r = await fetch('https://api.spotify.com/v1' + path, { method,
    headers: { Authorization: 'Bearer ' + tok, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  if (r.status === 429 && retry < 3) { await sleep((+r.headers.get('Retry-After') || 2) * 1000); return api(method, path, body, retry + 1); }
  if (r.status === 204 || r.status === 202) return {};
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error?.message || 'Spotify error ' + r.status);
  return d;
}

/* ---------- Web Playback SDK ---------- */
window.onSpotifyWebPlaybackSDKReady = () => { sdkReady = true; initPlayer(); };
function loadSdk() { const s = document.createElement('script'); s.src = 'https://sdk.scdn.co/spotify-player.js'; document.head.appendChild(s); }

function initPlayer() {
  player = new Spotify.Player({ name: 'Christmas Hitster', getOAuthToken: async cb => cb(await getToken()), volume: 0.8 });
  player.addListener('ready', async ({ device_id }) => {
    deviceId = device_id;
    for (let i = 0; i < 3; i++) { try { await api('PUT', '/me/player', { device_ids: [device_id], play: false }); break; } catch { await sleep(1000); } }
    $('status').textContent += ' · Player ready ✔'; setBtns();
  });
  player.addListener('not_ready', () => { deviceId = null; showErr('Spotify player went offline. Refresh the page.'); setBtns(); });
  player.addListener('initialization_error', e => showErr('This browser is not supported (use Chrome or Edge): ' + e.message));
  player.addListener('authentication_error', () => showErr('Spotify login expired. Click Login with Spotify.'));
  player.addListener('account_error', () => showErr('Spotify Premium is required to play audio.'));
  player.addListener('player_state_changed', s => { if (s && !s.paused && playHook) { playHook(); playHook = null; } });
  player.connect();
}

/* ---------- helpers ---------- */
const wk = new Worker(URL.createObjectURL(new Blob(['onmessage=e=>setTimeout(()=>postMessage(e.data.id),e.data.ms)'], { type: 'text/javascript' })));
const waiters = {}; let wid = 0;
wk.onmessage = e => { waiters[e.data](); delete waiters[e.data]; };
const pSleep = ms => new Promise(r => { const id = ++wid; waiters[id] = r; wk.postMessage({ id, ms }); }); // worker timer: not throttled when window is in background
const shuffle = a => a.map(x => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
const PICK = { easy: 4, medium: 3, hard: 3 };
const byId = id => songs.find(s => s.id === id);
const countOf = d => [...picked].filter(id => byId(id).difficulty === d).length;
const pickComplete = () => Object.keys(PICK).every(d => countOf(d) === PICK[d]);

/* ---------- Song lookup ---------- */
async function resolve(s) {
  if (cache[s.id]) return cache[s.id];
  const q = encodeURIComponent(`${s.title} ${s.artist || s.searchHint || ''}`);
  const d = await api('GET', `/search?q=${q}&type=track&limit=5&market=${market}`);
  const items = (d.tracks?.items || []).filter(t => t.is_playable !== false);
  const want = (s.artist || '').toLowerCase().split(/ and |,/)[0].trim();
  const t = items.find(t => t.artists.some(a => a.name.toLowerCase().includes(want))) || items[0];
  if (!t) return null;
  const e = { uri: t.uri, name: t.name, artist: t.artists.map(a => a.name).join(', '), year: +t.album.release_date.slice(0, 4), art: t.album.images?.[0]?.url, dur: t.duration_ms };
  cache[s.id] = e;
  await fetch('/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: s.id, entry: e }) });
  return e;
}
async function prepareAll() {
  preparing = true; setBtns(); $('prog').hidden = false; $('prog').max = songs.length; $('prog').value = 0; $('log').textContent = '';
  let ok = 0;
  for (const s of songs) {
    const had = !!cache[s.id];
    try {
      const e = await resolve(s);
      if (!e) log(`✗ NOT FOUND/unavailable in ${market}: ${s.title}`);
      else { ok++; if (s.year && e.year !== s.year) log(`⚠ year check: "${s.title}" plan ${s.year} vs Spotify album ${e.year} (${e.name} – ${e.artist}) – likely remaster/compilation, review`); }
    } catch (err) { log(`✗ ${s.title}: ${err.message}`); }
    $('prog').value++; if (!had) await sleep(120);
  }
  log(`Done: ${ok}/${songs.length} tracks ready (market ${market}).`);
  preparing = false; $('prog').hidden = true; renderPicker(); setBtns();
}

/* ---------- Song picker ---------- */
function renderPicker() {
  $('picker').hidden = false;
  const box = $('pick-cols'); box.replaceChildren();
  for (const d of Object.keys(PICK)) {
    const col = document.createElement('div');
    const h = document.createElement('h3'); h.append(d[0].toUpperCase() + d.slice(1) + ' '); const c = document.createElement('span'); c.id = 'cnt-' + d; h.append(c); col.append(h);
    for (const s of songs.filter(s => s.difficulty === d)) {
      const e = cache[s.id], lab = document.createElement('label'), cb = document.createElement('input');
      lab.className = e ? '' : 'na'; cb.type = 'checkbox'; cb.disabled = !e; cb.checked = picked.has(s.id);
      cb.onchange = () => {
        if (cb.checked) { if (countOf(d) >= PICK[d]) { cb.checked = false; showErr(`${d} allows only ${PICK[d]} songs – untick one first.`); return; } picked.add(s.id); showErr(''); }
        else picked.delete(s.id);
        updateCounts();
      };
      const who = s.artist || e?.artist;
      lab.append(cb, ` ${s.title}${who ? ' – ' + who : ''}${e ? '' : ' ✗ unavailable'}`);
      const prow = document.createElement('div'); prow.className = 'prow'; prow.append(lab);
      const st = document.createElement('input'); st.type = 'number'; st.min = 0; st.className = 'st'; st.value = s.startSeconds; st.title = 'Clip start in seconds (medium/hard: the chorus)';
      st.onchange = () => { s.startSeconds = Math.max(0, +st.value || 0); fetch('/api/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: s.id, startSeconds: s.startSeconds }) }); };
      const pv = document.createElement('button'); pv.textContent = '▶'; pv.className = 'x'; pv.title = 'Preview 6 seconds from this start time'; pv.disabled = !e;
      pv.onclick = () => deviceId ? clip(e.uri, (+st.value || 0) * 1000, 6000) : showErr('Spotify player is not ready yet.');
      prow.append(st, pv);
      if (s.custom) {
        const x = document.createElement('button'); x.textContent = '✕'; x.className = 'x'; x.title = 'Remove this added song';
        x.onclick = async () => { picked.delete(s.id); songs.splice(songs.indexOf(s), 1); await fetch('/api/custom/' + s.id, { method: 'DELETE' }); renderPicker(); };
        prow.append(x);
      }
      col.append(prow);
    }
    box.append(col);
  }
  updateCounts();
}
function updateCounts() { for (const d in PICK) { const c = $('cnt-' + d); if (c) c.textContent = `${countOf(d)}/${PICK[d]}`; } setBtns(); }
function autoPick() {
  for (const d in PICK) {
    [...picked].filter(id => byId(id).difficulty === d).forEach(id => picked.delete(id));
    const ok = songs.filter(s => s.difficulty === d && cache[s.id]);
    const pool = [...shuffle(ok.filter(s => !s.spare)), ...shuffle(ok.filter(s => s.spare))].sort((a, b) => !!b.funFact - !!a.funFact); // Filipino songs first
    pool.slice(0, PICK[d]).forEach(s => picked.add(s.id));
  }
  renderPicker();
}

/* ---------- Search & add songs ---------- */
async function searchTracks() {
  const q = $('q').value.trim(); if (!q) return;
  const box = $('results'); box.textContent = 'Searching…'; showErr('');
  try {
    const path = n => `/search?q=${encodeURIComponent(q)}&type=track&limit=${n}&market=${market}`;
    let d; try { d = await api('GET', path(10)); } catch (err) { if (/limit/i.test(err.message)) d = await api('GET', path(5)); else throw err; }
    const items = (d.tracks?.items || []).filter(t => t.is_playable !== false);
    box.replaceChildren();
    if (!items.length) { box.textContent = 'No playable results in your market.'; return; }
    for (const t of items) {
      const row = document.createElement('div'); row.className = 'res';
      const img = document.createElement('img'); img.src = t.album.images?.at(-1)?.url || ''; img.alt = '';
      const txt = document.createElement('span'); txt.textContent = `${t.name} – ${t.artists.map(x => x.name).join(', ')} · ${t.album.name}`;
      const yr = document.createElement('input'); yr.type = 'number'; yr.className = 'yr'; yr.title = 'Release year (edit if this is a remaster/compilation year)'; yr.value = t.album.release_date.slice(0, 4);
      row.append(img, txt, yr);
      for (const d of Object.keys(PICK)) { const b = document.createElement('button'); b.textContent = '+ ' + d; b.onclick = () => addCustom(t, d, +yr.value); row.append(b); }
      box.append(row);
    }
  } catch (err) { box.textContent = ''; showErr(err.message); }
}
async function addCustom(t, d, year) {
  const dup = songs.find(s => cache[s.id]?.uri === t.uri);
  if (dup) { showErr(`"${dup.title}" is already in the ${dup.difficulty} list.`); return; }
  const artist = t.artists.map(x => x.name).join(', ');
  const s = { id: 'c' + Date.now().toString(36), title: t.name, artist, year: year || +t.album.release_date.slice(0, 4), difficulty: d, startSeconds: 5, spare: false, custom: true };
  cache[s.id] = { uri: t.uri, name: t.name, artist, year: s.year, art: t.album.images?.[0]?.url, dur: t.duration_ms };
  await fetch('/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: s.id, entry: cache[s.id] }) });
  await fetch('/api/custom', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) });
  songs.push(s);
  const full = countOf(d) >= PICK[d];
  if (!full) picked.add(s.id);
  showErr(full ? `Added to ${d}, but ${d} already has ${PICK[d]} picks – untick one to use it.` : '');
  renderPicker();
}

/* ---------- Server sync (socket) ---------- */
socket.on('connect', () => socket.emit('hello', 'host'));
socket.on('state', s => { srv = s; renderInfo(); });
socket.on('roster', r => { roster = r; renderRoster(); });
function renderInfo() {
  $('joininfo').textContent = srv.join?.url ? srv.join.url + (srv.join.wifi ? `   ·   Wi-Fi: ${srv.join.wifi}` : '') : 'No network address detected';
  $('answered').textContent = srv.phase === 'ready' && srv.started ? `${srv.answered} of ${srv.eligible} players answered` : '';
}
function renderRoster() {
  const n = roster.players.length;
  $('pcount').textContent = `${n} player${n === 1 ? '' : 's'} · ${roster.phones} phone${roster.phones === 1 ? '' : 's'} connected${roster.phones ? ' ✔' : ''}`;
  const box = $('roster'); box.replaceChildren();
  for (const p of roster.players) {
    const chip = document.createElement('span'); chip.className = 'chip'; chip.append((p.connected ? '● ' : '○ ') + p.name);
    const x = document.createElement('button'); x.textContent = '✕'; x.title = 'Remove player'; x.onclick = () => socket.emit('host:kick', p.id);
    chip.append(x); box.append(chip);
  }
}
async function checkConn() {
  const box = $('net'); box.hidden = false; box.className = 'net'; box.textContent = 'Checking…';
  const n = await (await fetch('/api/net')).json();
  let level = 'good', lines = [];
  if (!n.ip) { level = 'bad'; lines.push('No usable network address found. Connect the laptop to Wi-Fi (or your phone hotspot) and check again.'); }
  else {
    let reach = false; try { await fetch(n.url.replace('/play', '/api/ping'), { mode: 'no-cors', cache: 'no-store' }); reach = true; } catch {}
    lines.push(`Address: ${n.url}${n.wifi ? ' · Wi-Fi: ' + n.wifi : ''}`);
    if (!reach) { level = 'bad'; lines.push('The server cannot be reached on that address. Allow Node.js through the firewall (choose "Private networks").'); }
    else if (n.hotspot) { level = 'warn'; lines.push('This looks like a phone hotspot. That works, but it uses mobile data.'); }
    else if (n.candidates.length > 1) { level = 'warn'; lines.push(`More than one network is active (${n.candidates.map(c => c.address).join(', ')}). The QR uses ${n.ip}. If phones cannot join, disconnect the other networks.`); }
    if (roster.phones > 0) lines.push(`✔ ${roster.phones} phone${roster.phones === 1 ? ' has' : 's have'} loaded the player page over this network.`);
    else { if (level === 'good') level = 'warn'; lines.push('Test it: scan the QR on the big screen with your own phone. A green tick appears here once it loads the page.'); }
  }
  if (level !== 'good') lines.push('If a phone cannot load the page, the venue Wi-Fi may be blocking devices from talking to each other. Switch the laptop and phones to your phone hotspot.');
  box.className = 'net ' + level; box.replaceChildren(...lines.map(t => { const p = document.createElement('div'); p.textContent = t; return p; }));
}
function openScreen() {
  if (!screenWin || screenWin.closed) screenWin = window.open('/screen', 'hitsterScreen', 'popup,width=1280,height=720');
  if (!screenWin) showErr('Popup blocked: allow popups for 127.0.0.1, then click Open Big Screen.'); else screenWin.focus();
}

/* ---------- Questions (answer options for phones) ---------- */
const ansOf = c => ({ title: c.s.title, artist: c.s.artist || c.e.artist, year: c.s.year || c.e.year, art: c.e.art, fact: c.s.funFact || '' });
function makeQuestion(s) { // every difficulty: guess the song title from 4 choices
  const e = cache[s.id], d = s.difficulty;
  const answer = { title: s.title, artist: s.artist || e.artist, year: s.year || e.year, art: e.art, fact: s.funFact || '' };
  const others = songs.filter(x => x.id !== s.id && x.title !== s.title);
  const decoys = [...shuffle(others.filter(x => x.difficulty === d)), ...shuffle(others.filter(x => x.difficulty !== d))];
  const seen = new Set([s.title]), picks = [];
  for (const x of decoys) { if (!seen.has(x.title)) { seen.add(x.title); picks.push(x.title); } if (picks.length === 3) break; }
  const opts = shuffle([{ t: s.title, c: true }, ...picks.map(t => ({ t, c: false }))]);
  return { difficulty: d, kind: 'title', options: opts.map(o => o.t), correct: opts.findIndex(o => o.c), answer };
}

/* ---------- Clip engine ---------- */
async function clip(uri, posMs, durMs, total) { // total = clip length in seconds after this play (omit for previews/tests)
  if (busy) return false; busy = true; setBtns(); showErr('');
  let ok = false;
  try {
    player.activateElement();
    const started = new Promise(res => { playHook = res; setTimeout(res, 2500); });
    await api('PUT', `/me/player/play?device_id=${deviceId}`, { uris: [uri], position_ms: Math.max(0, Math.round(posMs)) });
    await started; playHook = null;
    if (total) socket.emit('host:clip', { listening: true, secs: total });   // phones get their options now
    await pSleep(durMs);
    await player.pause(); ok = true;
  } catch (err) {
    showErr(/device/i.test(err.message) ? 'No active Spotify device. Refresh the page and wait for "Player ready".' : err.message);
  } finally { if (total) socket.emit('host:clip', { listening: false }); busy = false; setBtns(); }
  return ok;
}
const startMs = () => cur.s.startSeconds * 1000;
function updateClip() { $('clip').textContent = `Clip so far: ${cur.plays ? cur.secs : 0} seconds`; setBtns(); }
async function play() { if (await clip(cur.e.uri, startMs(), cur.secs * 1000, cur.secs)) { cur.plays++; updateClip(); } }
async function replay() { await clip(cur.e.uri, startMs(), cur.secs * 1000, cur.secs); }
async function plus() {
  const from = startMs() + cur.secs * 1000;
  if (from >= cur.e.dur - 500) return;
  if (await clip(cur.e.uri, from, EXTRA * 1000, cur.secs + EXTRA)) { cur.secs += EXTRA; updateClip(); }
}
async function reveal() {
  cur.phase = 'revealed';
  const a = ansOf(cur);
  $('a-title').textContent = a.title; $('a-artist').textContent = a.artist; $('a-year').textContent = a.year; $('a-fact').textContent = a.fact;
  $('art').src = a.art || ''; $('answer').hidden = false;
  socket.emit('host:reveal'); setBtns();
  try { await api('PUT', `/me/player/play?device_id=${deviceId}`, { uris: [cur.e.uri], position_ms: startMs() }); } // plays on until Stop / Next Round
  catch (err) { showErr(err.message); }
}

/* ---------- Game flow ---------- */
function startGame() {
  game = Object.keys(PICK).flatMap(d => shuffle(songs.filter(s => picked.has(s.id) && s.difficulty === d)));
  over = false; $('game').hidden = false;
  socket.emit('host:start', game.map(makeQuestion));
  openScreen(); loadRound(0);
}
async function loadRound(i) {
  try { await player.pause(); } catch {}
  $('answer').hidden = true; showErr('');
  if (i >= game.length) { cur = null; over = true; socket.emit('host:end'); $('round').textContent = 'Game over ❄️ – change the picks above and press Start Game to play again.'; $('clip').textContent = ''; setBtns(); return; }
  round = i; const s = game[i];
  cur = { s, e: cache[s.id], secs: CLIP[s.difficulty], plays: 0, phase: 'ready' };
  socket.emit('host:round', i);
  $('round').textContent = `Round ${i + 1} of ${game.length} · ${s.difficulty} (${CLIP[s.difficulty]}s clip)`;
  $('nextr').textContent = i === game.length - 1 ? 'Finish Game' : 'Next Round ▶';
  updateClip();
}

/* ---------- UI ---------- */
function setBtns() {
  const ready = !!deviceId && !busy, g = ready && cur, ph = cur?.phase;
  $('prep').disabled = !localStorage.tok || preparing; $('test').disabled = !ready || preparing;
  $('start').disabled = !(ready && pickComplete());
  $('play').disabled = !(g && ph === 'ready' && cur.plays === 0);
  $('replay').disabled = !(g && ph === 'ready' && cur.plays > 0);
  $('plus').disabled = !(g && ph === 'ready' && cur.plays > 0 && startMs() + cur.secs * 1000 < cur.e.dur - 500);
  $('reveal').disabled = !(g && ph === 'ready');
  $('stop').disabled = !(deviceId && cur); $('nextr').disabled = !g;
}
async function init() {
  cfg = await (await fetch('/api/config')).json();
  songs = await (await fetch('/api/songs')).json();
  cache = await (await fetch('/api/cache')).json();
  if (!cfg.clientId || cfg.clientId.startsWith('paste')) showErr('Add your SPOTIFY_CLIENT_ID to the .env file, then restart the server.');
  const code = new URLSearchParams(location.search).get('code');
  if (code) {
    try { await tokenReq({ grant_type: 'authorization_code', code, redirect_uri: cfg.redirectUri, code_verifier: localStorage.getItem('verifier') }); }
    catch (e) { showErr('Login failed: ' + e.message); }
    history.replaceState({}, '', '/');
  }
  if (await getToken().catch(() => null)) {
    try {
      const me = await api('GET', '/me'); market = me.country || 'US';
      $('status').textContent = `Logged in as ${me.display_name || me.id} · market ${market} · ${me.product}`;
      if (me.product !== 'premium') showErr('Spotify Premium is required for the Web Playback SDK.');
    } catch (e) { showErr(e.message); }
    sdkReady ? initPlayer() : loadSdk();
  }
  setBtns();
}
$('login').onclick = login;
$('prep').onclick = prepareAll;
$('auto').onclick = autoPick;
$('search').onclick = searchTracks;
$('q').onkeydown = e => { if (e.key === 'Enter') searchTracks(); };
$('start').onclick = startGame;
$('opens').onclick = openScreen;
$('check').onclick = checkConn;
$('test').onclick = async () => { try { const e = await resolve(songs[0]); if (e) await clip(e.uri, 30000, 4000); else showErr('Could not find a test track.'); } catch (err) { showErr(err.message); } };
$('play').onclick = play; $('replay').onclick = replay; $('plus').onclick = plus; $('reveal').onclick = reveal;
$('stop').onclick = () => player.pause();
$('nextr').onclick = () => loadRound(round + 1);
init();
