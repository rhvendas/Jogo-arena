// debug-arena.js — diagnóstico focado: uma partida arena com log de cada state.
const { io } = require('socket.io-client');
const URL = 'http://localhost:3000';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function waitFor(s, ev, t = 15000) {
  return new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('timeout ' + ev)), t);
    s.once(ev, (d) => { clearTimeout(to); res(d); });
  });
}
(async () => {
  const A = io(URL, { transports: ['websocket'], reconnection: false });
  const B = io(URL, { transports: ['websocket'], reconnection: false });
  A.on('connect_error', e => console.log('[A] connect_error', e.message));
  B.on('connect_error', e => console.log('[B] connect_error', e.message));
  A.on('disconnect', r => console.log('[A] disconnect', r));
  B.on('disconnect', r => console.log('[B] disconnect', r));
  A.on('error', e => console.log('[A] error', JSON.stringify(e)));
  B.on('error', e => console.log('[B] error', JSON.stringify(e)));
  await waitFor(A, 'connect'); await waitFor(B, 'connect');
  console.log('conectados');
  const pA = waitFor(A, 'profile'); A.emit('hello', { playerId: 'dbg-a', name: 'Alice' }); await pA;
  const pB = waitFor(B, 'profile'); B.emit('hello', { playerId: 'dbg-b', name: 'Bob' }); await pB;
  const cP = waitFor(A, 'roomCreated'); A.emit('createRoom', { mode: 'arena' });
  const { code } = await cP; console.log('sala', code);
  const jP = waitFor(B, 'joined'); B.emit('joinRoom', { code }); await jP;
  A.emit('setReady', { ready: true }); B.emit('setReady', { ready: true });
  await sleep(300);
  const gP = waitFor(A, 'gameStart'); A.emit('startGame', {}); await gP;
  console.log('jogo iniciado em', new Date().toISOString());
  let last = null, n = 0;
  A.on('state', (st) => { last = st; n++; });
  const overP = waitFor(A, 'gameOver', 115000).then(d => ({ ...d, at: Date.now() }));
  const t0 = Date.now();
  const iv = setInterval(() => {
    const el = ((Date.now() - t0) / 1000).toFixed(0);
    if (last) {
      console.log(`t=${el}s state.tick=${last.tick} time=${last.time} timeLeft=${last.timeLeft} over=${last.over} hp=[${last.players.map(p => p.hp)}] x=[${last.players.map(p => p.x)}] states=${n}`);
    } else {
      console.log(`t=${el}s SEM STATE AINDA (states=${n})`);
    }
    A.emit('input', { dx: 1, dy: 0, attack: true, defend: false, skill: false });
    B.emit('input', { dx: -1, dy: 0, attack: true, defend: false, skill: false });
  }, 1000);
  // input contínuo a 20Hz
  const iv2 = setInterval(() => {
    A.emit('input', { dx: 1, dy: 0, attack: true, defend: false, skill: false });
    B.emit('input', { dx: -1, dy: 0, attack: true, defend: false, skill: false });
  }, 50);
  try {
    const over = await overP;
    clearInterval(iv); clearInterval(iv2);
    console.log('GAMEOVER recebido após', ((Date.now() - t0) / 1000).toFixed(1), 's:', JSON.stringify(over));
  } catch (e) {
    clearInterval(iv); clearInterval(iv2);
    console.log('FALHOU:', e.message, '| último state:', last ? `tick=${last.tick} time=${last.time} timeLeft=${last.timeLeft} over=${last.over}` : 'nenhum');
  }
  A.disconnect(); B.disconnect();
  process.exit(0);
})();
