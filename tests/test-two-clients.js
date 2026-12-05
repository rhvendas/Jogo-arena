// test-two-clients.js — teste de integração real contra o servidor ARENA DUEL.
// Sobe o servidor (ou usa URL em ARENA_TEST_URL, default http://localhost:3000),
// conecta 2 clientes socket.io-client de verdade e executa o fluxo completo:
// criar sala -> código -> entrar -> lobby/prontos -> iniciar -> jogar (movimento+ataque)
// -> estado sincronizado nos dois -> fim -> resultado nos dois -> revanche.
// Também testa: 3º jogador recusado, código errado recusado, desconexão tratada.
// Uso: node tests/test-two-clients.js   (o servidor precisa estar no ar)
//      ou: ARENA_TEST_URL=http://localhost:3000 node tests/test-two-clients.js
const { io } = require('socket.io-client');

const URL = process.env.ARENA_TEST_URL || 'http://localhost:3000';
const TIMEOUT = 15000;

let passed = 0, failed = 0;
const results = [];
function ok(name, cond, extra) {
  if (cond) { passed++; results.push(`PASS  ${name}${extra ? ' — ' + extra : ''}`); }
  else { failed++; results.push(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}

function waitFor(socket, event, timeout = TIMEOUT) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout esperando '${event}'`)), timeout);
    socket.once(event, (data) => { clearTimeout(t); resolve(data); });
  });
}
function waitForError(socket, timeout = TIMEOUT) {
  return waitFor(socket, 'error', timeout);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function connectClient(name) {
  const s = io(URL, { transports: ['websocket'], reconnection: false, forceNew: true });
  await waitFor(s, 'connect');
  const profileP = waitFor(s, 'profile');
  s.emit('hello', { playerId: `test-${name}-${Date.now()}`, name, avatar: '🤖', color: '#ff4757' });
  const profile = await profileP;
  return { s, profile };
}

async function playOneMatch(mode) {
  const tag = `[${mode}]`;
  const A = await connectClient('Alice');
  const B = await connectClient('Bob');
  let code;
  try {
    // 1. A cria sala
    const createdP = waitFor(A.s, 'roomCreated');
    A.s.emit('createRoom', { mode });
    const created = await createdP;
    code = created.code;
    ok(`${tag} A cria sala e recebe código de 6 caracteres`, /^[A-Z0-9]{6}$/.test(code), `código=${code}`);

    // 2. B tenta código errado
    const errP = waitForError(B.s);
    B.s.emit('joinRoom', { code: 'XXXXXX' });
    const err = await errP;
    ok(`${tag} código errado é recusado`, /não encontrada/i.test(err.message), err.message);

    // 3. B entra com o código certo
    const joinedP = waitFor(B.s, 'joined');
    const roomP = waitFor(A.s, 'roomUpdate');
    B.s.emit('joinRoom', { code });
    await joinedP;
    const room = await roomP;
    ok(`${tag} B entra na sala e os dois aparecem no lobby`, room.players.length === 2, `players=${room.players.length}`);

    // 4. Terceiro jogador é recusado
    const C = await connectClient('Carol');
    try {
      const err3P = waitForError(C.s);
      C.s.emit('joinRoom', { code });
      const err3 = await err3P;
      ok(`${tag} terceiro jogador é recusado (sala privada, máx 2)`, /cheia/i.test(err3.message), err3.message);
    } finally { C.s.disconnect(); }

    // 5. B tenta iniciar (não é host) -> recusado
    const errStartP = waitForError(B.s);
    B.s.emit('startGame', {});
    const errStart = await errStartP;
    ok(`${tag} só o criador pode iniciar`, /criador/i.test(errStart.message), errStart.message);

    // 6. A tenta iniciar sem prontos -> recusado
    const errReadyP = waitForError(A.s);
    A.s.emit('startGame', {});
    const errReady = await errReadyP;
    ok(`${tag} iniciar sem os dois prontos é recusado`, /PRONTOS/i.test(errReady.message), errReady.message);

    // 7. Ambos prontos, A inicia
    A.s.emit('setReady', { ready: true });
    B.s.emit('setReady', { ready: true });
    await sleep(300);
    const startAP = waitFor(A.s, 'gameStart');
    const startBP = waitFor(B.s, 'gameStart');
    A.s.emit('startGame', {});
    const gsA = await startAP;
    const gsB = await startBP;
    ok(`${tag} partida inicia para os dois`, gsA.mode === mode && gsB.mode === mode, `mode=${gsA.mode}`);

    // 8. Jogam: movimento + ataque contínuos, coletando states
    let lastStateA = null, lastStateB = null, sawBothMove = false, sawHpChange = false;
    A.s.on('state', (st) => { lastStateA = st; });
    B.s.on('state', (st) => { lastStateB = st; });
    const t0 = Date.now();
    let gameOverA = null, gameOverB = null;
    const overAP = waitFor(A.s, 'gameOver', 120000).then(d => { gameOverA = d; return d; });
    const overBP = waitFor(B.s, 'gameOver', 120000).then(d => { gameOverB = d; return d; });
    while (Date.now() - t0 < 120000 && !gameOverA) {
      // Perseguição: cada jogador anda NA DIREÇÃO do adversário (posição do
      // último state). Sem isso, um dash da habilidade pode atravessar o
      // oponente e os dois terminam andando para lados opostos sem lutar.
      let dxA = 1, dxB = -1;
      if (lastStateA && lastStateA.players.length === 2) {
        const [pa, pb] = lastStateA.players;
        dxA = pa.x < pb.x ? 1 : -1;
        dxB = pb.x < pa.x ? 1 : -1;
      }
      // Na corrida, avançar exige dy<0 (segurar para cima).
      const dy = mode === 'race' ? -1 : 0;
      A.s.emit('input', { dx: dxA, dy, attack: true, defend: false, skill: false });
      B.s.emit('input', { dx: dxB, dy, attack: true, defend: false, skill: Math.random() < 0.1 });
      if (lastStateA && lastStateB) {
        const pa = lastStateA.players[0], pb = lastStateA.players[1];
        if (pa && pb && (pa.x !== 160 || pb.x !== 640)) sawBothMove = true;
        if (lastStateA.players.some(p => p.hp < 100)) sawHpChange = true;
        // sincronização: os dois clientes veem o mesmo tick/posições
        if (Math.abs(lastStateA.tick - lastStateB.tick) > 2) {
          ok(`${tag} ticks sincronizados entre os clientes`, false, `tickA=${lastStateA.tick} tickB=${lastStateB.tick}`);
        }
      }
      await sleep(50);
    }
    ok(`${tag} posições se movem nos dois clientes`, sawBothMove);
    ok(`${tag} dano sincronizado (HP caiu em algum jogador)`, sawHpChange || mode !== 'arena', mode === 'arena' ? 'HP nunca caiu — ataque pode não ter alcançado' : 'modo sem dano direto');
    const overA = await overAP;
    const overB = await overBP;
    ok(`${tag} resultado chega aos dois jogadores`, !!overA && !!overB && overA.winnerSlot === overB.winnerSlot,
      `vencedor slot=${overA && overA.winnerSlot} motivo=${overA && overA.reason}`);
    ok(`${tag} resultado registrado (win/loss)`, overA.results && overA.results.length === 2,
      JSON.stringify(overA.results && overA.results.map(r => r.result)));

    // 9. Revanche
    const remP = waitFor(A.s, 'rematchReady');
    A.s.emit('rematch', {});
    await remP;
    A.s.emit('setReady', { ready: true });
    B.s.emit('setReady', { ready: true });
    await sleep(300);
    const start2P = waitFor(B.s, 'gameStart');
    A.s.emit('startGame', {});
    const gs2 = await start2P;
    ok(`${tag} revanche funciona (nova partida inicia)`, gs2.mode === mode);

    // 10. Desconexão do adversário durante a partida -> aviso + W.O.
    // (o W.O. leva 20s; aqui verificamos só o aviso imediato para não alongar o teste)
    const leftP = waitFor(A.s, 'opponentLeft');
    B.s.disconnect();
    const left = await leftP;
    ok(`${tag} desconexão do adversário é avisada`, /desconectou/i.test(left.message), left.message);
    A.s.disconnect();
    return { code };
  } catch (e) {
    ok(`${tag} fluxo completo sem erro inesperado`, false, e.message);
    try { A.s.disconnect(); } catch (_) {}
    try { B.s.disconnect(); } catch (_) {}
    return { code };
  }
}

(async () => {
  console.log(`== ARENA DUEL — teste de 2 clientes reais ==\nServidor: ${URL}\n`);
  // Checa se o servidor responde
  try {
    const res = await fetch(`${URL}/health`);
    const h = await res.json();
    ok('servidor responde /health', h.ok === true, JSON.stringify(h));
  } catch (e) {
    ok('servidor responde /health', false, e.message);
    console.log('\nERRO: suba o servidor primeiro: cd server && npm start');
    process.exit(1);
  }

  for (const mode of ['arena', 'survival', 'race']) {
    await playOneMatch(mode);
  }

  console.log('\n' + results.join('\n'));
  console.log(`\nTOTAL: ${passed} PASS, ${failed} FAIL`);
  process.exit(failed ? 1 : 0);
})();
