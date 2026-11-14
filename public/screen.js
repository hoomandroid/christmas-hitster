const app = document.getElementById('app');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const QTEXT = { title: 'Which song is this?' };
const LET = ['A', 'B', 'C', 'D'];
const TRIVIA = [
  'The Philippines has one of the longest Christmas seasons in the world. Christmas music starts in September, the first of the “Ber” months!',
  'Simbang Gabi is a series of nine dawn masses held from December 16 to 24 in the lead-up to Christmas.',
  'Noche Buena is the big family feast shared after midnight mass on Christmas Eve. Hamon (Christmas ham) and queso de bola (a ball of Edam cheese) are classic dishes.',
  'The parol is a star-shaped lantern that stands for the Star of Bethlehem. Many were first made from bamboo and colored paper.',
  'San Fernando in Pampanga is known as the “Christmas Capital of the Philippines” and hosts the famous Giant Lantern Festival.',
  'Bibingka and puto bumbong are rice cakes that Filipinos traditionally enjoy after Simbang Gabi.',
  'Godparents (ninongs and ninangs) traditionally give children gifts or money called pamasko.',
  'Filipino kids go caroling door to door, often with homemade instruments such as tambourines made from flattened bottle caps.',
  'Many Filipino homes set up a belén, a nativity scene, as the heart of their Christmas decorations.',
  'On New Year’s Eve, many Filipinos prepare Media Noche, a feast that often includes twelve round fruits for good luck.',
  'The Christmas greeting in Filipino is “Maligayang Pasko!” and the New Year greeting is “Manigong Bagong Taon!”'
];
let tIdx = Math.floor(Math.random() * TRIVIA.length), last = { phase: 'lobby' };
const trivia = () => `Christmas in the Philippines: ${TRIVIA[tIdx % TRIVIA.length]}`;

function render(s) {
  last = s; app.replaceChildren();
  const mid = el('div', 'mid'), foot = el('div', 'foot'), top = el('div', 'top');
  if (s.phase === 'lobby') {
    const box = el('div', 'lobby');
    if (s.join?.qr) { const q = el('img', 'qr'); q.src = s.join.qr; q.alt = 'QR code to join'; box.append(q); }
    const info = el('div', 'info');
    info.append(el('h2', '', '❄️ Join the game!'));
    if (s.join?.url) {
      info.append(el('div', 'small', `${s.join.wifi ? 'Connect to Wi-Fi “' + s.join.wifi + '”, then scan the QR code' : 'Connect to the same Wi-Fi as this screen, then scan the QR code'} or open:`), el('div', 'url', s.join.url));
    } else info.append(el('div', 'url', 'No network found. Connect the host laptop to Wi-Fi.'));
    info.append(el('div', 'small', s.count ? `${s.count} player${s.count === 1 ? '' : 's'} joined` : 'Waiting for players…'));
    const chips = el('div', 'chips'); s.players.slice(0, 24).forEach(n => chips.append(el('span', '', n)));
    if (s.players.length > 24) chips.append(el('span', '', `+${s.players.length - 24} more`));
    info.append(chips); box.append(info); mid.append(box);
    foot.className = 'foot small'; foot.id = 'tv'; foot.textContent = trivia();
    app.append(mid, foot); return;
  }
  top.append(el('span', '', s.phase === 'over' ? 'Final results' : `Round ${s.round} / ${s.total}`));
  if (s.difficulty && s.phase !== 'over') top.append(el('span', 'pill', s.difficulty));
  if (s.phase === 'ready') {
    if (!s.started) {
      mid.append(el('div', 'huge', '🎧 Get ready…'), el('div', 'prompt', 'Listen carefully!'));
    } else {
      const eq = el('div', 'eq' + (s.listening ? ' on' : '')); eq.style.height = '9vmin'; for (let i = 0; i < 5; i++) eq.append(el('i'));
      const g = el('div', 'opts'); (s.options || []).forEach((o, i) => { const d = el('div', 'opt'); d.append(el('i', '', LET[i]), el('span', '', o)); g.append(d); });
      mid.append(eq, el('div', 'prompt', QTEXT[s.kind] || 'Guess!'), g);
      foot.textContent = `Clip so far: ${s.secs} second${s.secs === 1 ? '' : 's'}  ·  ${s.answered} of ${s.eligible} answered`;
    }
  } else if (s.phase === 'revealed') {
    const a = s.answer, rev = el('div', 'rev'), t = el('div', 't');
    if (a.art) { const img = el('img'); img.src = a.art; img.alt = ''; rev.append(img); }
    t.append(el('div', 'ti', a.title), el('div', 'ar', a.artist), el('div', 'yr', String(a.year)));
    t.append(el('div', 'fx', a.fact || trivia()));
    rev.append(t);
    if (s.board?.length) {
      const b = el('div', 'board'); b.append(el('h3', '', 'Leaderboard'));
      s.board.forEach(p => { const r = el('div'); r.append(el('span', 'r', '#' + p.rank), el('span', 'n', p.name), el('span', '', String(p.score)), el('span', 'd ' + (p.delta > 0 ? 'up' : p.delta < 0 ? 'dn' : ''), p.delta > 0 ? '▲' + p.delta : p.delta < 0 ? '▼' + -p.delta : '')); b.append(r); });
      rev.append(b);
    }
    mid.append(rev); foot.textContent = '🎵 Now playing'; tIdx++;
  } else if (s.phase === 'over') {
    mid.append(el('div', 'huge', '❄️ Thanks for playing!'));
    const pod = el('div', 'podium'), order = [s.podium?.[1], s.podium?.[0], s.podium?.[2]], hts = ['70%', '100%', '55%'];
    order.forEach((p, i) => { if (!p) return; const d = el('div'); d.style.height = hts[i]; d.append(el('b', '', '#' + p.rank), el('span', '', p.name), el('span', '', p.score + ' pts')); pod.append(d); });
    mid.append(pod);
  }
  app.append(top, mid, foot);
}

const socket = io();
socket.on('connect', () => socket.emit('hello', 'screen'));
socket.on('state', render);
render({ phase: 'lobby', players: [], join: {} });
setInterval(() => { if (last.phase === 'lobby') { tIdx++; const tv = document.getElementById('tv'); if (tv) tv.textContent = trivia(); } }, 9000);

const fs = document.getElementById('fs');
const toggleFs = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
document.addEventListener('click', toggleFs);
document.addEventListener('keydown', e => { if (e.key === 'f' || e.key === 'F') toggleFs(); });
document.addEventListener('fullscreenchange', () => { fs.style.display = document.fullscreenElement ? 'none' : ''; });
