require('dotenv').config();
const express = require('express'), fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto');
const { execFile } = require('child_process');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = 8888, REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const app = express(), server = http.createServer(app), io = new Server(server);
const P = f => path.join(__dirname, f);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(P(f), 'utf8')); } catch { return d; } };
const writeJson = (f, v) => fs.writeFileSync(P(f), JSON.stringify(v, null, 2));
const isLocal = a => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(a);

/* ---------- HTTP: host-only API (phones may only use /api/ping) ---------- */
app.use(express.json());
app.use('/api', (req, res, next) => (req.path === '/ping' || isLocal(req.socket.remoteAddress)) ? next() : res.status(403).end());
app.get('/api/ping', (_, res) => res.json({ ok: true }));
app.get('/api/config', (_, res) => res.json({ clientId: process.env.SPOTIFY_CLIENT_ID || '', redirectUri: REDIRECT }));
app.get('/api/songs', (_, res) => {
  const ov = readJson('start-overrides.json', {});
  res.json([...readJson('songs.json', []), ...readJson('custom-songs.json', [])].map(s => ov[s.id] != null ? { ...s, startSeconds: ov[s.id] } : s));
});
app.get('/api/cache', (_, res) => res.json(readJson('uri-cache.json', {})));
app.post('/api/cache', (req, res) => {
  const { id, entry } = req.body || {};
  if (!id || !entry) return res.status(400).end();
  const c = readJson('uri-cache.json', {}); c[id] = entry; writeJson('uri-cache.json', c); res.json({ ok: true });
});
app.post('/api/custom', (req, res) => {
  const b = req.body || {};
  if (!/^c[a-z0-9]+$/.test(b.id || '') || !b.title || !['easy', 'medium', 'hard'].includes(b.difficulty)) return res.status(400).end();
  const song = { id: b.id, title: String(b.title).slice(0, 200), artist: String(b.artist || '').slice(0, 200), year: +b.year || null, difficulty: b.difficulty, startSeconds: Math.max(0, +b.startSeconds || 5), spare: false, custom: true };
  writeJson('custom-songs.json', [...readJson('custom-songs.json', []).filter(x => x.id !== song.id), song]); res.json({ ok: true });
});
app.delete('/api/custom/:id', (req, res) => { writeJson('custom-songs.json', readJson('custom-songs.json', []).filter(x => x.id !== req.params.id)); res.json({ ok: true }); });
app.post('/api/start', (req, res) => {
  const { id, startSeconds } = req.body || {};
  if (!/^[a-z0-9]+$/i.test(id || '') || !(startSeconds >= 0 && startSeconds <= 900)) return res.status(400).end();
  const ov = readJson('start-overrides.json', {}); ov[id] = Math.round(startSeconds); writeJson('start-overrides.json', ov); res.json({ ok: true });
});
app.get('/api/net', (_, res) => res.json({ ...net, qr: undefined }));

app.use(express.static(P('public')));
const page = f => (_, res) => res.sendFile(P('public/' + f));
app.get(['/callback', '/host'], page('index.html')); app.get('/screen', page('screen.html')); app.get('/play', page('play.html'));

/* ---------- Network detection (LAN address, QR, Wi-Fi name) ---------- */
const VIRT = /^(docker|veth|br-|vmnet|vboxnet|virbr|utun|tun|tap|wg|zt|tailscale|lo|awdl|llw|bridge|vethernet)/i;
const PREFER = /wi-?fi|wlan|wlp|^en0$|ethernet|^eth|^en\d/i;
function candidates() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const i of list || []) {
    if (i.family !== 'IPv4' || i.internal || VIRT.test(name) || i.address.startsWith('169.254.')) continue;
    const [p, q] = i.address.split('.').map(Number);
    if (p === 10 || (p === 192 && q === 168) || (p === 172 && q >= 16 && q <= 31)) out.push({ name, address: i.address });
  }
  return out.sort((a, b) => PREFER.test(b.name) - PREFER.test(a.name));
}
const run = (cmd, args) => new Promise(r => execFile(cmd, args, { timeout: 2000 }, (e, out) => r(e ? '' : String(out))));
async function wifiName() {
  try {
    if (process.platform === 'win32') return (await run('netsh', ['wlan', 'show', 'interfaces'])).match(/^\s*SSID\s*:\s*(.+)$/m)?.[1].trim() || null;
    if (process.platform === 'darwin') return (await run('networksetup', ['-getairportnetwork', 'en0'])).match(/Network:\s*(.+)/)?.[1].trim() || null;
    return (await run('iwgetid', ['-r'])).trim() || null;
  } catch { return null; }
}
let net = { ip: null, url: null, qr: null, candidates: [], hotspot: false, wifi: null };
async function refreshNet() {
  const c = candidates(), ip = c[0]?.address || null, url = ip ? `http://${ip}:${PORT}/play` : null, changed = url !== net.url;
  net = { ...net, ip, url, candidates: c, hotspot: !!ip && /^(172\.20\.10\.|192\.168\.43\.|192\.168\.137\.)/.test(ip) };
  if (changed) { net.qr = url ? await QRCode.toDataURL(url, { width: 640, margin: 1, color: { dark: '#16324f', light: '#ffffff' } }) : null; console.log(url ? `Players join at ${url}` : 'No usable network address found'); bcast(); }
  const w = await wifiName(); if (w !== net.wifi) { net.wifi = w; bcast(); }
}

/* ---------- Game state (server is the single source of truth) ---------- */
const BASE_PTS = { easy: 1000, medium: 2000, hard: 3000 }, BASE_SECS = { easy: 5, medium: 3, hard: 1 };
const G = { phase: 'lobby', round: -1, total: 0, plan: [], q: null, started: false, firstPlayAt: 0, secs: 0, listening: false, players: new Map() };
const BAD = /(fuck|shit|bitch|cunt|dick|cock|pussy|asshole|bastard|nigg|fag|slut|whore|tangina|putang|gago|ulol)/i;
const ranked = () => [...G.players.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
const rankOf = p => 1 + [...G.players.values()].filter(x => x.score > p.score).length;

function cleanName(raw) {
  const n = String(raw || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
  if (!n) return { err: 'Please enter a name.' };
  if (BAD.test(n.replace(/[^a-z]/gi, ''))) return { err: 'Please choose a different name.' };
  const taken = new Set([...G.players.values()].map(p => p.name.toLowerCase()));
  let out = n, i = 2; while (taken.has(out.toLowerCase())) { const s = ' ' + i++; out = n.slice(0, 20 - s.length) + s; }
  return { name: out };
}
function pub() { // what screens and phones may see. Correct answer only after reveal.
  const list = ranked(), live = list.filter(p => p.eligible <= G.round);
  const s = { phase: G.phase, round: G.round + 1, total: G.total, difficulty: G.q?.difficulty, kind: G.q?.kind, started: G.started, secs: G.secs, listening: G.listening,
    options: G.started && G.q ? G.q.options : null, answered: live.filter(p => p.choice != null).length, eligible: live.length, count: list.length,
    players: list.map(p => p.name), join: { url: net.url, qr: net.qr, hotspot: net.hotspot, wifi: net.wifi } };
  if (G.phase === 'revealed') { s.answer = G.q.answer; s.correct = G.q.correct; s.board = list.slice(0, 5).map(p => ({ name: p.name, score: p.score, rank: rankOf(p), delta: (p.prevRank || rankOf(p)) - rankOf(p) })); }
  if (G.phase === 'over') s.podium = list.slice(0, 3).map(p => ({ name: p.name, score: p.score, rank: rankOf(p) }));
  return s;
}
const me = p => ({ name: p.name, score: p.score, rank: rankOf(p), answered: p.choice != null, choice: p.choice, eligible: p.eligible <= G.round || G.phase === 'lobby', result: G.phase === 'revealed' && p.last?.round === G.round ? p.last : null });
const roster = () => ({ players: [...G.players.values()].map(p => ({ id: p.id, name: p.name, connected: !!p.sock, score: p.score })), phones: io.sockets.adapter.rooms.get('phones')?.size || 0 });
function bcast() {
  io.emit('state', pub()); io.to('host').emit('roster', roster());
  for (const p of G.players.values()) p.sock?.emit('me', me(p));
}
function reveal() {
  if (G.phase !== 'ready' || !G.q) return;
  const q = G.q;
  for (const p of G.players.values()) p.prevRank = rankOf(p);
  for (const p of G.players.values()) {
    if (p.eligible > G.round) { p.last = { round: G.round, correct: false, points: 0 }; continue; }
    const correct = p.choice === q.correct; let pts = 0;
    if (correct) {
      const factor = Math.max(0.5, 1 - 0.1 * Math.max(0, p.secsAt - BASE_SECS[q.difficulty]));   // -10% per extra second, min 50%
      const bonus = Math.round(500 * Math.max(0, 1 - (p.at - G.firstPlayAt) / 30000));            // speed bonus up to 500
      pts = Math.round((BASE_PTS[q.difficulty] * factor + bonus) * (1 + Math.min(0.3, 0.1 * p.streak))); p.streak++;
    } else p.streak = 0;
    p.score += pts; p.last = { round: G.round, correct, points: pts };
  }
  G.phase = 'revealed'; G.listening = false; bcast();
}

io.on('connection', socket => {
  const mine = () => G.players.get(socket.data.pid);
  const host = fn => (...a) => { if (socket.data.host) fn(...a); };
  socket.on('hello', role => {
    if (role === 'host' && isLocal(socket.handshake.address)) { socket.data.host = true; socket.join('host'); }
    else if (role === 'screen') socket.join('screen');
    else if (role === 'phone') socket.join('phones');
    socket.emit('state', pub()); io.to('host').emit('roster', roster());
  });
  socket.on('player:join', ({ playerId, name } = {}, ack) => {
    let p = playerId && G.players.get(playerId);
    if (!p) {
      const r = cleanName(name); if (r.err) return ack?.({ ok: false, error: r.err });
      p = { id: crypto.randomUUID(), name: r.name, score: 0, streak: 0, eligible: G.phase === 'lobby' ? 0 : G.round + 1, choice: null, at: 0, secsAt: 0, last: null };
      G.players.set(p.id, p);
    }
    p.sock = socket; socket.data.pid = p.id; ack?.({ ok: true, id: p.id, name: p.name }); bcast();
  });
  socket.on('player:answer', (choice, ack) => {
    const p = mine();
    if (!p || G.phase !== 'ready' || !G.started || p.eligible > G.round || p.choice != null || !Number.isInteger(choice) || choice < 0 || choice >= G.q.options.length) return ack?.({ ok: false });
    p.choice = choice; p.at = Date.now(); p.secsAt = G.secs; ack?.({ ok: true }); bcast();
  });
  socket.on('host:start', host(plan => {
    if (!Array.isArray(plan) || !plan.length) return;
    G.plan = plan; G.total = plan.length; G.round = -1; G.q = null; G.phase = 'lobby'; G.started = false; G.listening = false; G.secs = 0;
    for (const p of G.players.values()) Object.assign(p, { score: 0, streak: 0, eligible: 0, choice: null, last: null, prevRank: null });
    bcast();
  }));
  socket.on('host:round', host(i => {
    if (!Number.isInteger(i) || !G.plan[i]) return;
    G.round = i; G.q = G.plan[i]; G.phase = 'ready'; G.started = false; G.firstPlayAt = 0; G.secs = 0; G.listening = false;
    for (const p of G.players.values()) Object.assign(p, { choice: null, at: 0, secsAt: 0 });
    bcast();
  }));
  socket.on('host:clip', host(({ listening, secs } = {}) => {
    if (G.phase !== 'ready') return;
    G.listening = !!listening; if (secs > 0) G.secs = secs;
    if (listening && !G.started) { G.started = true; G.firstPlayAt = Date.now(); }
    bcast();
  }));
  socket.on('host:reveal', host(reveal));
  socket.on('host:end', host(() => { G.phase = 'over'; G.listening = false; bcast(); }));
  socket.on('host:kick', host(id => { const p = G.players.get(id); if (!p) return; p.sock?.emit('kicked'); G.players.delete(id); bcast(); }));
  socket.on('disconnect', () => { const p = mine(); if (p && p.sock === socket) p.sock = null; bcast(); });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Host page: http://127.0.0.1:${PORT}  (always use 127.0.0.1, not localhost)`);
  if (!process.env.SPOTIFY_CLIENT_ID || process.env.SPOTIFY_CLIENT_ID.startsWith('paste')) console.log('WARNING: set SPOTIFY_CLIENT_ID in .env');
  refreshNet(); setInterval(refreshNet, 5000);
});
