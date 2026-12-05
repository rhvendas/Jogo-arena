// repro-arena.js — reproduz o padrão exato do teste (B com skill aleatória)
// para investigar por que a partida arena do teste terminou em empate sem dano.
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
  const A = io(URL, { transports: ['websocket'], reconnection: false, forceNew: true });
  const B = io(URL, { transports: ['websocket'], reconnection: false, forceNew: true });
  await waitFor(A, 'connect'); await waitFor(B, 'connect');
  const pA = waitFor(A, 'profile'); A.emit('hello', { playerId: 'repro-a', name: 'Alice', avatar: '🤖', color: '#ff4757' }); await pA;
  const pB = waitFor(B, 'profile'); B.emit('hello', { playerId: 'repro-b', name: 'Bob', avatar: '🤖', color: '#ff4757' }); await pB;
  const cP = waitFor(A, 'roomCreated'); A.emit('createRoom', { mode: 'arena' });
  const { code } = await cP;
  const jP = waitFor(B, 'joined'); B.emit('joinRoom', { code }); await jP;
  A.emit('setReady', { ready: true }); B.emit('setReady', { ready: true });
  await sleep(300);
  const gP = waitFor(A, 'gameStart'); A.emit('startGame', {}); await gP;
  console.log('jogo iniciado');
  let last = null;
  A.on('state', (st) => { last = st; });
  let over = null;
  const overP = waitFor(A, 'gameOver', 100000).then(d => { over = d; });
  const t0 = Date.now();
  let minHp = [100, 100];
  while (Date.now() - t0 < 95000 && !over) {
    A.emit('input', { dx: 1, dy: 0, attack: true, defend: false, skill: false });
    B.emit('input', { dx: -1, dy: 0, attack: true, defend: false, skill: Math.random() < 0.1 });
    if (last) {
      minHp = [Math.min(minHp[0], last.players[0].hp), Math.min(minHp[1], last.players[1].hp)];
    }
    await sleep(50);
  }
  await overP.catch(e => console.log('gameOver não chegou:', e.message));
  console.log('resultado:', over ? `winnerSlot=${over.winnerSlot} reason=${over.reason}` : 'nenhum');
  console.log('último state:', last ? `tick=${last.tick} time=${last.time} hp=[${last.players.map(p => p.hp)}] x=[${last.players.map(p => p.x)}] hits=[${last.players.map(p => p.hits)}]` : 'nenhum');
  console.log('minHp observado:', minHp);
  A.disconnect(); B.disconnect();
  process.exit(0);
})();
