const app = document.getElementById('app');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const QTEXT = { title: 'Which song is this?' };
const LET = ['A', 'B', 'C', 'D'];
const socket = io();
let st = { phase: 'lobby' }, me = null, joined = false, pid = localStorage.getItem('pid'), msg = '';

socket.on('connect', () => { socket.emit('hello', 'phone'); if (pid) join(pid); else render(); });
socket.on('state', s => { st = s; render(); });
socket.on('me', m => { me = m; render(); });
socket.on('kicked', () => { localStorage.removeItem('pid'); localStorage.removeItem('pname'); pid = null; joined = false; me = null; msg = 'You were removed by the host.'; render(); });

function join(id, name) {
  socket.emit('player:join', { playerId: id, name }, r => {
    if (r && r.ok) { pid = r.id; joined = true; localStorage.setItem('pid', pid); localStorage.setItem('pname', r.name); msg = ''; }
    else {
      joined = false;
      if (id) { localStorage.removeItem('pid'); pid = null; const n = localStorage.getItem('pname'); if (n) return join(null, n); } // server restarted: rejoin by name
      msg = r?.error || '';
    }
    render();
  });
}
function buildJoin() {
  if (document.getElementById('nm')) { document.getElementById('err').textContent = msg; return; }
  app.replaceChildren();
  const box = el('div', 'box'), inp = el('input'), btn = el('button', '', 'Join game'), er = el('p', 'err', msg);
  inp.id = 'nm'; inp.maxLength = 20; inp.placeholder = 'Your name'; inp.autocomplete = 'nickname'; inp.value = localStorage.getItem('pname') || ''; er.id = 'err';
  btn.onclick = () => join(null, inp.value); inp.onkeydown = e => { if (e.key === 'Enter') btn.click(); };
  box.append(el('h1', '', '❄️ Christmas Hitster'), el('p', '', 'Enter your name to join'), inp, btn, er); app.append(box);
}
function render() {
  if (!joined) return buildJoin();
  app.replaceChildren();
  const head = el('div', 'head'); head.append(el('b', '', me?.name || ''), el('span', '', `${me?.score || 0} pts`)); app.append(head);
  const box = el('div', 'box'), ph = st.phase;
  if (ph === 'lobby') box.append(el('h1', '', 'You’re in! ❄️'), el('p', '', 'Waiting for the host to start the game…'));
  else if (ph === 'ready') {
    if (!me?.eligible) box.append(el('h1', '', 'Round in progress'), el('p', '', 'You’ll join in from the next round.'));
    else if (me.answered) box.append(el('h1', '', 'Answer locked in ✓'), el('p', 'big', st.options?.[me.choice] ?? ''), el('p', 'small', 'Waiting for the reveal…'));
    else if (!st.started) box.append(el('h1', '', 'Get ready…'), el('p', '', 'Listen carefully 🎧'));
    else {
      box.append(el('p', 'q', QTEXT[st.kind] || 'Pick your answer'));
      const g = el('div', 'opts');
      (st.options || []).forEach((o, i) => {
        const b = el('button', 'opt'); b.append(el('i', '', LET[i]), el('span', '', o));
        b.onclick = () => { g.querySelectorAll('button').forEach(x => x.disabled = true); socket.emit('player:answer', i, r => { if (!r?.ok) render(); }); };
        g.append(b);
      });
      box.append(g);
    }
  } else if (ph === 'revealed') {
    const r = me?.result;
    if (!me?.eligible || !r || r.points === undefined) box.append(el('h1', '', 'Round over'), el('p', '', 'Watch the big screen!'));
    else {
      box.append(el('h1', r.correct ? 'ok' : 'no', r.correct ? 'Correct! 🎉' : me.answered ? 'Not this time' : 'No answer'),
        el('p', 'big', r.correct ? `+${r.points} points` : '0 points'),
        el('p', '', `Rank #${me.rank} of ${st.count}`));
      if (!r.correct && st.options) box.append(el('p', 'small', `Answer: ${st.options[st.correct]}`));
    }
  } else if (ph === 'over') box.append(el('h1', '', 'Game over ❄️'), el('p', 'big', `Final rank #${me?.rank ?? '–'} of ${st.count}`), el('p', '', `${me?.score || 0} points`), el('p', 'small', 'Thanks for playing!'));
  app.append(box);
}
render();
