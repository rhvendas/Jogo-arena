// index.js — Servidor autoritativo do ARENA DUEL.
// Node.js + Express + Socket.IO. Tick 20 Hz. Salas em memória.
// Perfis e histórico persistidos em server/data/players.json.
//
// Protocolo (resumo completo no README):
//   cliente -> servidor: hello, updateProfile, createRoom, joinRoom, setReady,
//                        startGame, input, leaveRoom, rematch, reconnectRoom
//   servidor -> cliente: profile, roomUpdate, gameStart, state (20 Hz),
//                        gameOver, opponentLeft, opponentBack, error, roomClosed
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { randomUUID } = require('crypto');
const store = require('./store');
const { createGame, applyInput, step, snapshot } = require('./game');

const PORT = process.env.PORT || 3000;
const TICK_MS = 50; // 20 Hz
const RECONNECT_WINDOW_MS = 60 * 1000; // pode voltar à sala em até 60s
const WO_AFTER_MS = 20 * 1000;         // adversário some 20s -> W.O.
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O/1/I p/ não confundir

const MODES = {
  arena: { name: 'Batalha de Arena', maxPlayers: 2 },
  survival: { name: 'Sobrevivência', maxPlayers: 2 },
  race: { name: 'Corrida Maluca', maxPlayers: 2 },
};

const app = express();
app.use(express.json());
// Serve o cliente (mesma origem) — útil p/ teste local e deploy simples.
app.use(express.static(path.join(__dirname, '..', 'client')));
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size, uptime: process.uptime() }));
app.get('/api/modes', (req, res) => res.json(MODES));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingTimeout: 20000,
  pingInterval: 10000,
});

// ---------------- Salas ----------------
// room = {
//   code, mode, hostId, createdAt,
//   players: [{ playerId, socketId, name, avatar, color, ready, connected, disconnectedAt }],
//   state: 'lobby' | 'playing' | 'over',
//   game: null (objeto de game.js) | null,
//   timer: Interval do tick,
//   woTimer: Timeout p/ W.O.,
// }
const rooms = new Map();
const socketRoom = new Map(); // socketId -> code
const playerRoom = new Map(); // playerId -> code (p/ reconexão)

function genCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 6; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  } while (rooms.has(code));
  return code;
}

function roomPublic(room) {
  return {
    code: room.code,
    mode: room.mode,
    modeName: MODES[room.mode].name,
    hostId: room.hostId,
    state: room.state,
    players: room.players.map(p => ({
      playerId: p.playerId, name: p.name, avatar: p.avatar, color: p.color,
      ready: p.ready, connected: p.connected,
    })),
  };
}

function broadcastRoom(room) {
  io.to(room.code).emit('roomUpdate', roomPublic(room));
}

function cleanupRoom(room) {
  if (room.timer) { clearInterval(room.timer); room.timer = null; }
  if (room.woTimer) { clearTimeout(room.woTimer); room.woTimer = null; }
  rooms.delete(room.code);
  for (const p of room.players) playerRoom.delete(p.playerId);
}

function endGame(room, winnerSlot, reason) {
  // Guarda pelo state da sala (não por game.over): o tick marca game.over=true
  // via finish() e SÓ DEPOIS chama endGame para emitir o resultado.
  if (!room.game || room.state === 'over') return;
  room.game.over = true;
  room.game.winnerSlot = winnerSlot;
  room.game.reason = reason;
  room.state = 'over';
  if (room.timer) { clearInterval(room.timer); room.timer = null; }

  const [a, b] = room.game.players;
  const winner = winnerSlot == null ? null : room.game.players[winnerSlot];
  const loser = winnerSlot == null ? null : room.game.players[winnerSlot === 0 ? 1 : 0];

  // Resultado registrado NO SERVIDOR (o cliente nunca decide o resultado).
  const results = [];
  for (const gp of room.game.players) {
    const result = winnerSlot == null ? 'draw' : (gp.slot === winnerSlot ? 'win' : 'loss');
    const opp = gp.slot === 0 ? b : a;
    const prof = store.recordMatch(gp.playerId, { mode: room.mode, result, opponentName: opp.name });
    results.push({ playerId: gp.playerId, result, profile: store.publicProfile(prof) });
  }

  const stats = room.game.players.map(gp => ({
    slot: gp.slot, playerId: gp.playerId, name: gp.name,
    hits: gp.hits, damageDealt: gp.damageDealt, survived: gp.survived,
    progress: gp.progress, hp: gp.hp,
  }));

  io.to(room.code).emit('gameOver', {
    mode: room.mode,
    modeName: MODES[room.mode].name,
    winnerSlot,
    winnerName: winner ? winner.name : null,
    reason,
    stats,
    results,
  });
  // Envia perfil atualizado a cada jogador
  for (const p of room.players) {
    const s = io.sockets.sockets.get(p.socketId);
    if (s) s.emit('profile', store.publicProfile(store.getProfile(p.playerId)));
  }
  broadcastRoom(room);
}

function startTick(room) {
  room.timer = setInterval(() => {
    if (!room.game) return;
    step(room.game, TICK_MS / 1000);
    io.to(room.code).emit('state', snapshot(room.game));
    if (room.game.over) {
      clearInterval(room.timer);
      room.timer = null;
      endGame(room, room.game.winnerSlot, room.game.reason);
    }
  }, TICK_MS);
}

function startGame(room) {
  const profiles = room.players.map(p => store.getProfile(p.playerId));
  room.game = createGame(room.mode, profiles);
  room.state = 'playing';
  io.to(room.code).emit('gameStart', {
    mode: room.mode,
    modeName: MODES[room.mode].name,
    players: room.players.map(p => ({ playerId: p.playerId, name: p.name, avatar: p.avatar, color: p.color })),
  });
  broadcastRoom(room);
  startTick(room);
}

// ---------------- Socket.IO ----------------
io.on('connection', (socket) => {
  let playerId = null;

  const sendError = (message) => socket.emit('error', { message });

  socket.on('hello', (data) => {
    const d = data || {};
    playerId = (typeof d.playerId === 'string' && d.playerId.trim()) ? d.playerId.trim().slice(0, 64) : randomUUID();
    const prof = store.getProfile(playerId);
    if (typeof d.name === 'string' && d.name.trim()) store.updateProfile(playerId, { name: d.name });
    if (typeof d.avatar === 'string' && d.avatar.trim()) store.updateProfile(playerId, { avatar: d.avatar });
    if (typeof d.color === 'string') store.updateProfile(playerId, { color: d.color });
    socket.emit('profile', store.publicProfile(store.getProfile(playerId)));
  });

  socket.on('updateProfile', (patch) => {
    if (!playerId) return sendError('Identifique-se primeiro (hello).');
    socket.emit('profile', store.publicProfile(store.updateProfile(playerId, patch || {})));
    // Reflete no lobby, se estiver numa sala
    const code = playerRoom.get(playerId);
    if (code) {
      const room = rooms.get(code);
      if (room) {
        const p = room.players.find(x => x.playerId === playerId);
        if (p) { const prof = store.getProfile(playerId); p.name = prof.name; p.avatar = prof.avatar; p.color = prof.color; }
        broadcastRoom(room);
      }
    }
  });

  socket.on('createRoom', (data) => {
    if (!playerId) return sendError('Identifique-se primeiro (hello).');
    const mode = (data && data.mode) || 'arena';
    if (!MODES[mode]) return sendError('Modo inválido.');
    // Sai de sala anterior, se houver
    const prev = playerRoom.get(playerId);
    if (prev) leaveRoomByCode(socket, playerId, prev, true);

    const prof = store.getProfile(playerId);
    const code = genCode();
    const room = {
      code, mode, hostId: playerId, createdAt: Date.now(),
      players: [{
        playerId, socketId: socket.id, name: prof.name, avatar: prof.avatar, color: prof.color,
        ready: false, connected: true, disconnectedAt: null,
      }],
      state: 'lobby', game: null, timer: null, woTimer: null,
    };
    rooms.set(code, room);
    playerRoom.set(playerId, code);
    socketRoom.set(socket.id, code);
    socket.join(code);
    socket.emit('roomCreated', { code, mode, modeName: MODES[mode].name });
    broadcastRoom(room);
  });

  socket.on('joinRoom', (data) => {
    if (!playerId) return sendError('Identifique-se primeiro (hello).');
    const code = (data && typeof data.code === 'string') ? data.code.trim().toUpperCase() : '';
    const room = rooms.get(code);
    if (!room) return sendError('Sala não encontrada. Confira o código.');
    if (room.players.length >= 2) return sendError('Sala cheia. Esta sala privada já tem 2 jogadores.');
    if (room.players.some(p => p.playerId === playerId)) return sendError('Você já está nesta sala.');
    if (room.state === 'playing') return sendError('A partida já começou. Peça ao criador para iniciar uma revanche.');
    const prev = playerRoom.get(playerId);
    if (prev && prev !== code) leaveRoomByCode(socket, playerId, prev, true);

    const prof = store.getProfile(playerId);
    room.players.push({
      playerId, socketId: socket.id, name: prof.name, avatar: prof.avatar, color: prof.color,
      ready: false, connected: true, disconnectedAt: null,
    });
    playerRoom.set(playerId, code);
    socketRoom.set(socket.id, code);
    socket.join(code);
    socket.emit('joined', { code, mode: room.mode, modeName: MODES[room.mode].name });
    broadcastRoom(room);
  });

  socket.on('reconnectRoom', (data) => {
    if (!playerId) return sendError('Identifique-se primeiro (hello).');
    const code = (data && typeof data.code === 'string') ? data.code.trim().toUpperCase() : '';
    const room = rooms.get(code);
    if (!room) return sendError('Sala não encontrada ou expirada.');
    const p = room.players.find(x => x.playerId === playerId);
    if (!p) return sendError('Você não estava nesta sala.');
    if (Date.now() - (p.disconnectedAt || 0) > RECONNECT_WINDOW_MS) {
      return sendError('Janela de reconexão (60s) expirou.');
    }
    p.socketId = socket.id;
    p.connected = true;
    p.disconnectedAt = null;
    socketRoom.set(socket.id, code);
    socket.join(code);
    if (room.woTimer) { clearTimeout(room.woTimer); room.woTimer = null; }
    socket.emit('reconnected', { code, state: room.state });
    io.to(room.code).emit('opponentBack', { playerId, name: p.name });
    broadcastRoom(room);
    // Se voltou no meio da partida, manda o estado atual imediatamente
    if (room.state === 'playing' && room.game) socket.emit('state', snapshot(room.game));
    if (room.state === 'over' && room.game) {
      // Reenvia o resultado (o cliente pode ter perdido o gameOver)
      const winnerSlot = room.game.winnerSlot;
      socket.emit('gameOver', {
        mode: room.mode, modeName: MODES[room.mode].name,
        winnerSlot, winnerName: winnerSlot == null ? null : room.game.players[winnerSlot].name,
        reason: room.game.reason, stats: [], results: [], resent: true,
      });
    }
  });

  socket.on('setReady', (data) => {
    const code = playerRoom.get(playerId);
    const room = code && rooms.get(code);
    if (!room) return sendError('Você não está em nenhuma sala.');
    const p = room.players.find(x => x.playerId === playerId);
    if (!p) return;
    p.ready = !!(data && data.ready);
    broadcastRoom(room);
  });

  socket.on('startGame', () => {
    const code = playerRoom.get(playerId);
    const room = code && rooms.get(code);
    if (!room) return sendError('Você não está em nenhuma sala.');
    if (room.hostId !== playerId) return sendError('Só o criador da sala pode iniciar a partida.');
    if (room.players.length < 2) return sendError('Aguardando o segundo jogador entrar.');
    if (!room.players.every(p => p.ready)) return sendError('Os dois jogadores precisam estar PRONTOS.');
    if (room.state === 'playing') return sendError('A partida já está em andamento.');
    room.players.forEach(p => { p.ready = false; });
    startGame(room);
  });

  socket.on('rematch', () => {
    const code = playerRoom.get(playerId);
    const room = code && rooms.get(code);
    if (!room) return sendError('Você não está em nenhuma sala.');
    if (room.state !== 'over') return sendError('A partida ainda não terminou.');
    room.state = 'lobby';
    room.game = null;
    room.players.forEach(p => { p.ready = false; });
    io.to(room.code).emit('rematchReady', { message: 'Revanche liberada! Marquem PRONTO e o criador inicia.' });
    broadcastRoom(room);
  });

  socket.on('input', (input) => {
    const code = playerRoom.get(playerId);
    const room = code && rooms.get(code);
    if (!room || !room.game || room.state !== 'playing') return;
    const slot = room.game.players.findIndex(p => p.playerId === playerId);
    if (slot < 0) return;
    applyInput(room.game, slot, input);
  });

  socket.on('leaveRoom', () => {
    const code = playerRoom.get(playerId);
    if (code) leaveRoomByCode(socket, playerId, code, false);
  });

  socket.on('disconnect', () => {
    const code = socketRoom.get(socket.id) || playerRoom.get(playerId);
    socketRoom.delete(socket.id);
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.find(x => x.socketId === socket.id);
    if (!p) return;
    p.connected = false;
    p.disconnectedAt = Date.now();
    broadcastRoom(room);
    io.to(room.code).emit('opponentLeft', {
      playerId: p.playerId, name: p.name,
      message: `${p.name} desconectou. Aguardando reconexão (60s)...`,
    });
    // Se a partida está rolando e o outro some por 20s -> W.O.
    if (room.state === 'playing') {
      const other = room.players.find(x => x.playerId !== p.playerId);
      if (other && other.connected) {
        room.woTimer = setTimeout(() => {
          const r = rooms.get(code);
          if (!r || r.state !== 'playing') return;
          const gone = r.players.find(x => x.playerId === p.playerId);
          if (gone && !gone.connected) {
            const winnerSlot = r.game.players.findIndex(x => x.playerId === other.playerId);
            endGame(r, winnerSlot, 'wo');
          }
        }, WO_AFTER_MS);
      }
    }
    // Sala vazia (ninguém conectado) expira após 60s
    setTimeout(() => {
      const r = rooms.get(code);
      if (r && r.players.every(x => !x.connected)) cleanupRoom(r);
    }, RECONNECT_WINDOW_MS);
  });
});

function leaveRoomByCode(socket, playerId, code, silent) {
  const room = rooms.get(code);
  if (!room) { playerRoom.delete(playerId); return; }
  const idx = room.players.findIndex(p => p.playerId === playerId);
  if (idx >= 0) room.players.splice(idx, 1);
  playerRoom.delete(playerId);
  socketRoom.delete(socket.id);
  socket.leave(code);
  if (room.players.length === 0) {
    cleanupRoom(room);
    return;
  }
  // Host saiu: o outro vira host
  if (room.hostId === playerId) room.hostId = room.players[0].playerId;
  // Se sair no meio da partida, o outro vence por W.O. imediatamente
  if (room.state === 'playing' && room.game && !room.game.over) {
    const winnerSlot = room.game.players.findIndex(p => p.playerId === room.players[0].playerId);
    endGame(room, winnerSlot, 'wo');
  }
  if (!silent) broadcastRoom(room);
  if (room.state === 'lobby') broadcastRoom(room);
}

server.listen(PORT, () => {
  console.log(`[ARENA DUEL] servidor no ar na porta ${PORT}`);
  console.log(`[ARENA DUEL] cliente servido em http://localhost:${PORT}`);
  console.log(`[ARENA DUEL] health: http://localhost:${PORT}/health`);
});
