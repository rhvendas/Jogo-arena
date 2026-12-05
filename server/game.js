// game.js — lógica AUTORITATIVA do jogo, roda só no servidor.
// O cliente envia apenas intenções (input); posição, dano, vitória e resultado
// são calculados aqui. Tick de 20 Hz (dt = 0.05s).
//
// Mundo: arena top-down 800 x 500 (modos arena e survival).
// Corrida: pista vertical, progresso 0..100.
//
// Jogador (estado do servidor):
//   x, y, vx, vy, hp, alive, facing, attackCd, skillCd, defend,
//   progress (race), stun (race), input {dx, dy, attack, defend, skill}

const WORLD_W = 800;
const WORLD_H = 500;
const PLAYER_R = 22;
const SPEED = 230;          // px/s
const ATTACK_RANGE = 78;
const ATTACK_ARC = 1.9;     // radianos (~109°) na direção do facing
const ATTACK_DMG = 12;
const ATTACK_CD = 0.6;      // s
const SKILL_DMG = 26;
const SKILL_CD = 8;         // s
const SKILL_DASH = 170;     // px de dash
const DEFEND_REDUCTION = 0.7; // defesa reduz 70% do dano
const ARENA_TIME = 90;      // s
const SURVIVAL_HAZARD_EVERY = 1.1; // s entre spawns (acelera com o tempo)

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

function makePlayerState(slot, profile) {
  const spawn = slot === 0
    ? { x: 160, y: WORLD_H / 2 }
    : { x: WORLD_W - 160, y: WORLD_H / 2 };
  return {
    slot,
    playerId: profile.playerId,
    name: profile.name,
    avatar: profile.avatar,
    color: profile.color,
    ...spawn,
    vx: 0, vy: 0,
    hp: 100,
    alive: true,
    facing: slot === 0 ? 0 : Math.PI, // 0 = direita, PI = esquerda
    attackCd: 0, skillCd: 0, defend: false,
    progress: 0, stun: 0,
    input: { dx: 0, dy: 0, attack: false, defend: false, skill: false },
    hits: 0, damageDealt: 0, survived: 0,
  };
}

function createGame(mode, players) {
  return {
    mode,
    tick: 0,
    time: 0,              // segundos desde o início
    timeLeft: mode === 'arena' ? ARENA_TIME : null,
    players: players.map((p, i) => makePlayerState(i, p)),
    hazards: [],          // survival: {id, x, y, r, vy, kind, warn, t}
    obstacles: [],        // race: {id, lane, progress, speed}
    events: [],           // eventos do tick p/ efeitos no cliente
    over: false,
    winnerSlot: null,
    reason: null,
    _hazardTimer: 0,
    _hazardId: 0,
    _obstacleTimer: 0,
    _obstacleId: 0,
  };
}

function applyInput(game, slot, input) {
  const p = game.players[slot];
  if (!p || !p.alive || game.over) return;
  if (!input || typeof input !== 'object') return;
  // Validação: normaliza vetor (nunca confia na magnitude do cliente)
  let dx = Number(input.dx) || 0;
  let dy = Number(input.dy) || 0;
  const len = Math.hypot(dx, dy);
  if (len > 1) { dx /= len; dy /= len; }
  p.input = {
    dx: clamp(dx, -1, 1),
    dy: clamp(dy, -1, 1),
    attack: input.attack === true,
    defend: input.defend === true,
    skill: input.skill === true,
  };
}

function damagePlayer(game, target, amount, attacker) {
  if (!target.alive) return;
  let dmg = amount;
  if (target.input.defend) dmg = Math.round(amount * (1 - DEFEND_REDUCTION));
  target.hp = Math.max(0, target.hp - dmg);
  if (attacker) { attacker.damageDealt += dmg; }
  game.events.push({ type: 'hit', target: target.slot, dmg, hp: target.hp, x: target.x, y: target.y });
  if (target.hp <= 0) {
    target.alive = false;
    game.events.push({ type: 'ko', target: target.slot, x: target.x, y: target.y });
  }
}

function stepArena(game, dt) {
  const [a, b] = game.players;
  for (const p of game.players) {
    if (!p.alive) continue;
    p.attackCd = Math.max(0, p.attackCd - dt);
    p.skillCd = Math.max(0, p.skillCd - dt);
    const speedMul = p.input.defend ? 0.5 : 1;
    p.vx = p.input.dx * SPEED * speedMul;
    p.vy = p.input.dy * SPEED * speedMul;
    p.x = clamp(p.x + p.vx * dt, PLAYER_R, WORLD_W - PLAYER_R);
    p.y = clamp(p.y + p.vy * dt, PLAYER_R, WORLD_H - PLAYER_R);
    if (p.input.dx !== 0 || p.input.dy !== 0) {
      p.facing = Math.atan2(p.input.dy, p.input.dx);
    }
    p.defend = p.input.defend;
  }
  // Colisão entre jogadores (empurra)
  const d = dist(a, b);
  const minD = PLAYER_R * 2;
  if (a.alive && b.alive && d < minD && d > 0.001) {
    const push = (minD - d) / 2;
    const nx = (b.x - a.x) / d, ny = (b.y - a.y) / d;
    a.x = clamp(a.x - nx * push, PLAYER_R, WORLD_W - PLAYER_R);
    a.y = clamp(a.y - ny * push, PLAYER_R, WORLD_H - PLAYER_R);
    b.x = clamp(b.x + nx * push, PLAYER_R, WORLD_W - PLAYER_R);
    b.y = clamp(b.y + ny * push, PLAYER_R, WORLD_H - PLAYER_R);
  }
  // Ataques
  for (const p of game.players) {
    const o = p === a ? b : a;
    if (!p.alive || !o.alive) continue;
    if (p.input.attack && p.attackCd <= 0) {
      p.attackCd = ATTACK_CD;
      const dd = dist(p, o);
      const angTo = Math.atan2(o.y - p.y, o.x - p.x);
      let diff = Math.abs(angTo - p.facing);
      if (diff > Math.PI) diff = 2 * Math.PI - diff;
      if (dd <= ATTACK_RANGE && diff <= ATTACK_ARC) {
        p.hits += 1;
        damagePlayer(game, o, ATTACK_DMG, p);
      } else {
        game.events.push({ type: 'swing', slot: p.slot, x: p.x, y: p.y, facing: p.facing });
      }
    }
    if (p.input.skill && p.skillCd <= 0) {
      p.skillCd = SKILL_CD;
      // Dash na direção do facing + golpe forte se acertar
      p.x = clamp(p.x + Math.cos(p.facing) * SKILL_DASH, PLAYER_R, WORLD_W - PLAYER_R);
      p.y = clamp(p.y + Math.sin(p.facing) * SKILL_DASH, PLAYER_R, WORLD_H - PLAYER_R);
      game.events.push({ type: 'skill', slot: p.slot, x: p.x, y: p.y });
      const dd = dist(p, o);
      if (dd <= ATTACK_RANGE + 20) {
        p.hits += 1;
        damagePlayer(game, o, SKILL_DMG, p);
      }
    }
  }
  // Fim por KO ou tempo
  game.timeLeft = ARENA_TIME - game.time;
  if (!a.alive && !b.alive) return finish(game, null, 'draw');
  if (!a.alive) return finish(game, 1, 'ko');
  if (!b.alive) return finish(game, 0, 'ko');
  if (game.timeLeft <= 0) {
    if (a.hp === b.hp) return finish(game, null, 'draw');
    return finish(game, a.hp > b.hp ? 0 : 1, 'time');
  }
}

function stepSurvival(game, dt) {
  // Movimento livre igual à arena, sem ataque (ataque não causa dano aqui)
  for (const p of game.players) {
    if (!p.alive) continue;
    p.vx = p.input.dx * SPEED;
    p.vy = p.input.dy * SPEED;
    p.x = clamp(p.x + p.vx * dt, PLAYER_R, WORLD_W - PLAYER_R);
    p.y = clamp(p.y + p.vy * dt, PLAYER_R, WORLD_H - PLAYER_R);
    if (p.input.dx !== 0 || p.input.dy !== 0) p.facing = Math.atan2(p.input.dy, p.input.dx);
    p.survived = game.time;
  }
  // Spawns de hazards: bolas de fogo caem do topo; dificuldade cresce com o tempo
  game._hazardTimer -= dt;
  const interval = Math.max(0.45, SURVIVAL_HAZARD_EVERY - game.time * 0.008);
  if (game._hazardTimer <= 0) {
    game._hazardTimer = interval;
    const kind = Math.random() < 0.35 ? 'meteor' : 'fireball';
    game.hazards.push({
      id: ++game._hazardId,
      kind,
      x: 40 + Math.random() * (WORLD_W - 80),
      y: kind === 'meteor' ? -30 : WORLD_H + 30,
      r: kind === 'meteor' ? 30 : 20,
      vy: kind === 'meteor' ? 260 + game.time * 2 : -(240 + game.time * 2),
      warn: kind === 'meteor' ? 0.7 : 0, // meteoro tem aviso (círculo no chão)
      t: 0,
    });
  }
  // Move hazards e checa colisão
  for (const h of game.hazards) {
    h.t += dt;
    if (h.warn > 0) {
      h.warn -= dt; // ainda caindo no aviso: fica parado no céu
      continue;
    }
    h.y += h.vy * dt;
    for (const p of game.players) {
      if (!p.alive) continue;
      if (Math.hypot(p.x - h.x, p.y - h.y) < h.r + PLAYER_R - 6) {
        damagePlayer(game, p, 25, null);
        h.dead = true;
      }
    }
  }
  game.hazards = game.hazards.filter(h => !h.dead && h.y > -80 && h.y < WORLD_H + 80);
  const [a, b] = game.players;
  if (!a.alive && !b.alive) return finish(game, null, 'draw');
  if (!a.alive) return finish(game, 1, 'survival');
  if (!b.alive) return finish(game, 0, 'survival');
}

function stepRace(game, dt) {
  // Corrida: segurar para cima (dy<0) avança; obstáculos do servidor atrapalham.
  game._obstacleTimer -= dt;
  if (game._obstacleTimer <= 0) {
    game._obstacleTimer = 0.9 + Math.random() * 0.8;
    game.obstacles.push({
      id: ++game._obstacleId,
      lane: Math.random() < 0.5 ? 0 : 1, // 0 = esquerda, 1 = direita
      progress: 15 + Math.random() * 75,
      speed: 4 + Math.random() * 6, // %/s descendo a pista
    });
  }
  for (const ob of game.obstacles) ob.progress -= ob.speed * dt;
  game.obstacles = game.obstacles.filter(o => o.progress > 2);

  for (const p of game.players) {
    if (!p.alive) continue;
    p.stun = Math.max(0, p.stun - dt);
    const lane = p.slot; // cada jogador tem sua raia
    if (p.stun <= 0 && p.input.dy < -0.3) {
      p.progress += (6.5 + Math.abs(p.input.dy) * 3.5) * dt;
    }
    // Movimento lateral livre (x) para desviar — visual
    p.x = clamp(p.x + p.input.dx * SPEED * dt, 60, WORLD_W - 60);
    p.y = WORLD_H - 90 - (p.progress / 100) * (WORLD_H - 180);
    // Colisão com obstáculo na mesma raia e progresso próximo
    for (const ob of game.obstacles) {
      if (ob.lane !== lane) continue;
      if (Math.abs(ob.progress - p.progress) < 2.5 && !ob['hit' + p.slot]) {
        ob['hit' + p.slot] = true;
        p.progress = Math.max(0, p.progress - 4);
        p.stun = 1.0;
        game.events.push({ type: 'trap', slot: p.slot, x: p.x, y: p.y });
      }
    }
    if (p.progress >= 100) {
      p.progress = 100;
      return finish(game, p.slot, 'race');
    }
  }
}

function finish(game, winnerSlot, reason) {
  game.over = true;
  game.winnerSlot = winnerSlot;
  game.reason = reason;
}

function step(game, dt) {
  if (game.over) return;
  game.tick += 1;
  game.time += dt;
  game.events = [];
  if (game.mode === 'arena') stepArena(game, dt);
  else if (game.mode === 'survival') stepSurvival(game, dt);
  else if (game.mode === 'race') stepRace(game, dt);
}

// Snapshot enviado aos clientes (20 Hz)
function snapshot(game) {
  return {
    tick: game.tick,
    time: Math.round(game.time * 100) / 100,
    timeLeft: game.timeLeft == null ? null : Math.max(0, Math.round(game.timeLeft * 10) / 10),
    mode: game.mode,
    over: game.over,
    winnerSlot: game.winnerSlot,
    reason: game.reason,
    players: game.players.map(p => ({
      slot: p.slot, playerId: p.playerId, name: p.name, avatar: p.avatar, color: p.color,
      x: Math.round(p.x), y: Math.round(p.y), hp: p.hp, alive: p.alive,
      facing: Math.round(p.facing * 100) / 100, defend: p.defend,
      attackCd: Math.round(p.attackCd * 100) / 100,
      skillCd: Math.round(p.skillCd * 100) / 100,
      progress: Math.round(p.progress * 10) / 10, stun: Math.round(p.stun * 100) / 100,
      hits: p.hits, damageDealt: p.damageDealt, survived: Math.round(p.survived * 10) / 10,
    })),
    hazards: game.hazards.map(h => ({ id: h.id, kind: h.kind, x: Math.round(h.x), y: Math.round(h.y), r: h.r, warn: Math.max(0, Math.round(h.warn * 100) / 100) })),
    obstacles: game.obstacles.map(o => ({ id: o.id, lane: o.lane, progress: Math.round(o.progress * 10) / 10 })),
    events: game.events,
  };
}

module.exports = { createGame, applyInput, step, snapshot, WORLD_W, WORLD_H, ARENA_TIME };
