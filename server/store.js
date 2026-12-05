// store.js — persistência de perfis e histórico em JSON (sem dependências nativas).
// Arquivo: server/data/players.json
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const FILE = path.join(DATA_DIR, 'players.json');

let db = { players: {} };

function load() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(FILE)) {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (raw && typeof raw === 'object' && raw.players) db = raw;
    }
  } catch (e) {
    console.error('[store] falha ao carregar players.json, começando vazio:', e.message);
  }
}

let saveTimer = null;
function save() {
  // debounce: grava no máximo 1x por segundo
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
      fs.renameSync(tmp, FILE);
    } catch (e) {
      console.error('[store] falha ao salvar players.json:', e.message);
    }
  }, 500);
}

function levelFor(xp) {
  return 1 + Math.floor((xp || 0) / 200);
}

function defaultProfile(playerId) {
  return {
    playerId,
    name: 'Jogador',
    avatar: '😀',
    color: '#ff4757',
    xp: 0,
    coins: 0,
    wins: 0,
    losses: 0,
    level: 1,
    matches: [], // {mode, result: 'win'|'loss'|'draw', opponent, date}
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function getProfile(playerId) {
  if (!db.players[playerId]) {
    db.players[playerId] = defaultProfile(playerId);
    save();
  }
  const p = db.players[playerId];
  p.level = levelFor(p.xp);
  return p;
}

function updateProfile(playerId, patch) {
  const p = getProfile(playerId);
  if (typeof patch.name === 'string' && patch.name.trim().length > 0) {
    p.name = patch.name.trim().slice(0, 20);
  }
  if (typeof patch.avatar === 'string' && patch.avatar.trim()) {
    p.avatar = patch.avatar.trim().slice(0, 4);
  }
  if (typeof patch.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.color)) {
    p.color = patch.color;
  }
  p.updatedAt = new Date().toISOString();
  save();
  return p;
}

// Aplica o resultado de uma partida. SEMPRE chamado pelo servidor, nunca pelo cliente.
function recordMatch(playerId, { mode, result, opponentName }) {
  const p = getProfile(playerId);
  if (result === 'win') { p.wins += 1; p.xp += 50; p.coins += 20; }
  else if (result === 'loss') { p.losses += 1; p.xp += 15; p.coins += 5; }
  else { p.xp += 25; p.coins += 10; } // draw
  p.level = levelFor(p.xp);
  p.matches.unshift({ mode, result, opponent: opponentName || '?', date: new Date().toISOString() });
  if (p.matches.length > 50) p.matches.length = 50;
  p.updatedAt = new Date().toISOString();
  save();
  return p;
}

function publicProfile(p) {
  return {
    playerId: p.playerId, name: p.name, avatar: p.avatar, color: p.color,
    xp: p.xp, coins: p.coins, wins: p.wins, losses: p.losses, level: p.level,
    matches: p.matches,
  };
}

load();
module.exports = { getProfile, updateProfile, recordMatch, publicProfile, levelFor };
