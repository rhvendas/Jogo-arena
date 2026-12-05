/* ARENA DUEL — cliente (HTML5 + Canvas 2D + socket.io-client local).
   Protocolo exato do servidor em ../server/index.js + ../server/game.js.
   Mundo 800x500. Tick do servidor 20 Hz. */
(function () {
  'use strict';

  // ---------------- Utilidades ----------------
  var $ = function (id) { return document.getElementById(id); };
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.ceil(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  var MODES = { arena: 'Batalha de Arena', survival: 'Sobrevivência', race: 'Corrida Maluca' };
  var AVATARS = ['😀', '😎', '🤖', '👽', '🦊', '🐼', '🦁', '🐸', '😈', '👻', '🤡', '🥷'];
  var COLORS = ['#ff4757', '#ffa502', '#2ed573', '#1e90ff', '#a55eea', '#ff6b81', '#00d2d3', '#eccc68'];
  var WORLD_W = 800, WORLD_H = 500;

  // ---------------- Estado local ----------------
  var playerId = localStorage.getItem('ad_playerId');
  if (!playerId) { playerId = uuid(); localStorage.setItem('ad_playerId', playerId); }

  var profile = {
    playerId: playerId,
    name: localStorage.getItem('ad_name') || 'Jogador',
    avatar: localStorage.getItem('ad_avatar') || '😀',
    color: localStorage.getItem('ad_color') || '#ff4757',
    xp: 0, coins: 0, wins: 0, losses: 0, level: 1, matches: []
  };

  var settings = { soundOn: true, musicVol: 40, sfxVol: 80, joystickSide: 'left' };
  try {
    var savedSettings = JSON.parse(localStorage.getItem('ad_settings') || '{}');
    if (typeof savedSettings.soundOn === 'boolean') settings.soundOn = savedSettings.soundOn;
    if (typeof savedSettings.musicVol === 'number') settings.musicVol = clamp(savedSettings.musicVol, 0, 100);
    if (typeof savedSettings.sfxVol === 'number') settings.sfxVol = clamp(savedSettings.sfxVol, 0, 100);
    if (savedSettings.joystickSide === 'right') settings.joystickSide = 'right';
  } catch (e) { /* configurações corrompidas: usa o padrão */ }
  function saveSettings() { localStorage.setItem('ad_settings', JSON.stringify(settings)); }

  var socket = null;
  var connected = false;
  var room = null;              // último roomUpdate
  var roomCode = localStorage.getItem('ad_roomCode') || null;
  var myReady = false;
  var expectLobby = false;      // true após clicar em revanche: roomUpdate(lobby) -> tela lobby
  var currentScreen = 'menu';
  var latestState = null;
  var selectedMode = 'arena';
  var selAvatar = profile.avatar;
  var selColor = profile.color;
  var particles = [];
  var floaters = [];
  var opponentGone = false;

  // Input (teclado + joystick)
  var keys = {};
  var joy = { active: false, dx: 0, dy: 0 };
  var attackUntil = 0, skillUntil = 0, defendHeld = false;
  var lastSentInput = '';

  // ---------------- Toasts ----------------
  function toast(msg, type) {
    var box = $('toasts');
    var el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = msg;
    box.appendChild(el);
    while (box.children.length > 3) box.removeChild(box.firstChild);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 3800);
  }

  // ---------------- Áudio (WebAudio, sem arquivos) ----------------
  var audioCtx = null, musicGain = null, musicTimer = null, musicStep = 0;
  var MUSIC_NOTES = [110, 130.81, 98, 146.83, 110, 164.81, 130.81, 98];
  function ensureAudio() {
    if (!audioCtx) {
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        audioCtx = new AC();
        musicGain = audioCtx.createGain();
        musicGain.gain.value = settings.musicVol / 100 * 0.12;
        musicGain.connect(audioCtx.destination);
      } catch (e) { audioCtx = null; }
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  }
  function tone(freq, dur, type, vol, delay, slideTo) {
    if (!settings.soundOn || !audioCtx) return;
    var t0 = audioCtx.currentTime + (delay || 0);
    var osc = audioCtx.createOscillator();
    var g = audioCtx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime((vol == null ? 0.5 : vol) * (settings.sfxVol / 100), t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g); g.connect(audioCtx.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.02);
  }
  function sfx(name) {
    if (!settings.soundOn) return;
    ensureAudio();
    if (name === 'click') tone(700, 0.06, 'sine', 0.35);
    else if (name === 'hit') { tone(180, 0.12, 'square', 0.5, 0, 70); tone(90, 0.15, 'sawtooth', 0.4); }
    else if (name === 'swing') tone(600, 0.12, 'sine', 0.3, 0, 220);
    else if (name === 'skill') { tone(300, 0.25, 'sawtooth', 0.45, 0, 900); tone(900, 0.15, 'sine', 0.3, 0.12); }
    else if (name === 'ko') { tone(120, 0.5, 'sawtooth', 0.6, 0, 40); tone(60, 0.6, 'sine', 0.6, 0.05, 30); }
    else if (name === 'trap') { tone(500, 0.1, 'square', 0.4, 0, 150); tone(350, 0.12, 'square', 0.35, 0.08, 120); }
    else if (name === 'win') [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.22, 'triangle', 0.5, i * 0.13); });
    else if (name === 'lose') [400, 350, 300, 220].forEach(function (f, i) { tone(f, 0.25, 'triangle', 0.45, i * 0.15); });
    else if (name === 'draw') { tone(440, 0.2, 'triangle', 0.45); tone(440, 0.3, 'triangle', 0.45, 0.25); }
  }
  function startMusic() {
    if (musicTimer || !audioCtx) return;
    musicTimer = setInterval(function () {
      if (!settings.soundOn || settings.musicVol <= 0 || document.hidden) return;
      var f = MUSIC_NOTES[musicStep % MUSIC_NOTES.length]; musicStep++;
      var t0 = audioCtx.currentTime;
      var osc = audioCtx.createOscillator(), g = audioCtx.createGain();
      osc.type = 'triangle'; osc.frequency.setValueAtTime(f, t0);
      g.gain.setValueAtTime(0.5, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
      osc.connect(g); g.connect(musicGain);
      osc.start(t0); osc.stop(t0 + 0.6);
    }, 620);
  }
  function applyMusicVolume() { if (musicGain) musicGain.gain.value = settings.musicVol / 100 * 0.12; }
  document.addEventListener('pointerdown', function once() {
    ensureAudio(); startMusic();
    document.removeEventListener('pointerdown', once);
  });
  document.addEventListener('keydown', function onceKey() {
    ensureAudio(); startMusic();
    document.removeEventListener('keydown', onceKey);
  });

  // ---------------- Telas ----------------
  function showScreen(name) {
    currentScreen = name;
    var screens = document.querySelectorAll('.screen');
    for (var i = 0; i < screens.length; i++) screens[i].classList.remove('active');
    var el = $('screen-' + name);
    if (el) el.classList.add('active');
    window.scrollTo(0, 0);
  }
  var navButtons = document.querySelectorAll('[data-go]');
  for (var ni = 0; ni < navButtons.length; ni++) {
    navButtons[ni].addEventListener('click', function () {
      sfx('click');
      showScreen(this.getAttribute('data-go'));
    });
  }

  // ---------------- Status de conexão ----------------
  function setConn(status, text) {
    var pill = $('conn-pill');
    pill.className = 'conn-pill ' + status;
    $('conn-text').textContent = text;
  }

  // ---------------- Socket.IO ----------------
  function serverUrl() {
    var u = (localStorage.getItem('ad_serverUrl') || '').trim();
    if (!u) return null;
    u = u.replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }
  function describeServerUrl() {
    var u = serverUrl();
    var label = u || (location.protocol === 'file:'
      ? 'nenhum — configure a URL do servidor abaixo (obrigatório no APK)'
      : 'mesma origem do app');
    $('settings-current-url').textContent = 'Servidor atual: ' + label;
  }

  function connectSocket() {
    if (typeof io === 'undefined') {
      setConn('offline', 'Sem socket.io');
      toast('Não foi possível carregar o socket.io local (vendor/socket.io.min.js).', 'error');
      return;
    }
    // No APK o jogo roda de file:// — sem origem de servidor. Sem URL
    // configurada não há para onde conectar: avisa em vez de falhar mudo.
    if (!serverUrl() && location.protocol === 'file:') {
      setConn('offline', 'Sem servidor');
      toast('Configure a URL do servidor em Configurações > Servidor (ex.: https://seu-servidor.onrender.com).', 'error');
      return;
    }
    if (socket) { socket.removeAllListeners(); socket.disconnect(); socket = null; }
    var url = serverUrl();
    socket = url
      ? io(url, { reconnection: true, reconnectionAttempts: Infinity, reconnectionDelay: 1000, timeout: 10000 })
      : io({ reconnection: true, reconnectionAttempts: Infinity, reconnectionDelay: 1000, timeout: 10000 });
    bindSocket();
  }

  function bindSocket() {
    socket.on('connect', function () {
      connected = true;
      setConn('online', 'Online');
      socket.emit('hello', { playerId: playerId, name: profile.name, avatar: profile.avatar, color: profile.color });
      if (roomCode) {
        socket.emit('reconnectRoom', { code: roomCode });
      }
    });
    socket.on('disconnect', function () {
      connected = false;
      setConn('offline', 'Offline — reconectando…');
      toast('Conexão perdida. Tentando reconectar…', 'warn');
    });
    socket.on('connect_error', function (err) {
      setConn('offline', 'Sem conexão');
      toast('Não foi possível conectar ao servidor' + (err && err.message ? ': ' + err.message : '. Verifique a URL do servidor nas configurações.'), 'error');
    });
    socket.on('reconnect', function () { toast('Reconectado ao servidor!', 'success'); });

    socket.on('profile', function (p) {
      if (!p) return;
      profile = p;
      localStorage.setItem('ad_name', p.name);
      localStorage.setItem('ad_avatar', p.avatar);
      localStorage.setItem('ad_color', p.color);
      renderProfile();
      renderStats();
    });

    socket.on('roomCreated', function (d) {
      roomCode = d.code;
      localStorage.setItem('ad_roomCode', d.code);
      $('create-code').textContent = d.code;
      $('create-result').classList.remove('hidden');
      toast('Sala criada! Compartilhe o código ' + d.code, 'success');
      sfx('click');
    });
    socket.on('joined', function (d) {
      roomCode = d.code;
      localStorage.setItem('ad_roomCode', d.code);
      toast('Você entrou na sala ' + d.code + ' (' + (d.modeName || MODES[d.mode] || d.mode) + ')', 'success');
      showScreen('lobby');
    });
    socket.on('reconnected', function (d) {
      roomCode = d.code;
      localStorage.setItem('ad_roomCode', d.code);
      toast('Você voltou para a sala ' + d.code, 'success');
      if (d.state === 'playing') showScreen('game');
      else if (d.state === 'lobby') showScreen('lobby');
      // state 'over': o gameOver reenviado chega em seguida e mostra o resultado
    });
    socket.on('roomUpdate', function (r) {
      room = r;
      roomCode = r.code;
      localStorage.setItem('ad_roomCode', r.code);
      renderLobby();
      if (r.state === 'playing' && currentScreen !== 'game') showScreen('game');
      else if (r.state === 'lobby' && expectLobby) { expectLobby = false; showScreen('lobby'); }
      else if (r.state === 'lobby' && currentScreen === 'game') showScreen('lobby');
    });
    socket.on('gameStart', function (d) {
      particles = []; floaters = []; latestState = null; opponentGone = false;
      $('game-banner').classList.add('hidden');
      $('hud-mode').textContent = d.modeName || MODES[d.mode] || d.mode;
      showScreen('game');
      toast('A batalha começou! ' + (d.modeName || ''), 'success');
      sfx('skill');
    });
    socket.on('state', function (s) {
      latestState = s;
      handleEvents(s.events || []);
      updateHUD(s);
    });
    socket.on('gameOver', function (d) { showResult(d); });
    socket.on('rematchReady', function (d) {
      toast(d && d.message ? d.message : 'Revanche liberada!', 'success');
    });
    socket.on('opponentLeft', function (d) {
      opponentGone = true;
      var msg = (d && d.message) || ((d && d.name ? d.name : 'O adversário') + ' saiu.');
      toast(msg, 'warn');
      showBanner($('lobby-banner'), msg);
      showBanner($('game-banner'), msg);
    });
    socket.on('opponentBack', function (d) {
      opponentGone = false;
      $('lobby-banner').classList.add('hidden');
      $('game-banner').classList.add('hidden');
      toast((d && d.name ? d.name : 'O adversário') + ' voltou à sala!', 'success');
    });
    socket.on('error', function (e) {
      toast((e && e.message) || 'Erro do servidor.', 'error');
    });
  }
  function showBanner(el, msg) {
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  // ---------------- Perfil (menu / stats) ----------------
  function renderProfile() {
    $('menu-avatar').textContent = profile.avatar;
    $('menu-avatar').style.background = profile.color;
    $('menu-name').textContent = profile.name;
    $('menu-level').textContent = profile.level;
    $('menu-coins').textContent = profile.coins;
    var xpInLevel = profile.xp % 200;
    $('menu-xp-fill').style.width = (xpInLevel / 200 * 100) + '%';
    $('menu-xp-text').textContent = profile.xp + ' XP (' + xpInLevel + '/200 p/ o próximo nível)';
    $('custom-preview-avatar').textContent = selAvatar;
    $('custom-preview-avatar').style.background = selColor;
    $('custom-preview-name').textContent = $('custom-name').value || profile.name;
  }
  function renderStats() {
    $('stats-wins').textContent = profile.wins;
    $('stats-losses').textContent = profile.losses;
    $('stats-level').textContent = profile.level;
    $('stats-xp').textContent = profile.xp;
    $('stats-coins').textContent = profile.coins;
    var matches = profile.matches || [];
    $('stats-matches-count').textContent = matches.length;
    var list = $('stats-matches');
    list.innerHTML = '';
    if (!matches.length) {
      var empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Nenhuma partida ainda. Jogue sua primeira batalha!';
      list.appendChild(empty);
      return;
    }
    matches.slice(0, 20).forEach(function (m) {
      var item = document.createElement('div');
      item.className = 'match-item';
      var left = document.createElement('div');
      var mode = document.createElement('div');
      mode.className = 'match-mode';
      mode.textContent = MODES[m.mode] || m.mode;
      var opp = document.createElement('div');
      opp.className = 'match-opp';
      var date = m.date ? new Date(m.date) : null;
      opp.textContent = 'vs ' + (m.opponent || '?') + (date && !isNaN(date) ? ' · ' + date.toLocaleDateString('pt-BR') + ' ' + date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '');
      left.appendChild(mode); left.appendChild(opp);
      var res = document.createElement('span');
      res.className = 'match-result ' + (m.result || 'draw');
      res.textContent = m.result === 'win' ? 'VITÓRIA' : m.result === 'loss' ? 'DERROTA' : 'EMPATE';
      item.appendChild(left); item.appendChild(res);
      list.appendChild(item);
    });
  }

  // ---------------- Lobby ----------------
  function renderLobby() {
    if (!room) return;
    $('lobby-code').textContent = room.code;
    $('lobby-mode').textContent = room.modeName || MODES[room.mode] || room.mode;
    var players = room.players || [];
    for (var slot = 0; slot < 2; slot++) {
      var el = $('lobby-player-' + slot);
      var p = players[slot];
      var av = el.querySelector('.lobby-avatar');
      var nm = el.querySelector('.lobby-name');
      var st = el.querySelector('.lobby-status');
      if (!p) {
        av.textContent = '❓'; av.style.background = '';
        nm.textContent = 'Aguardando jogador…';
        st.textContent = '—'; st.className = 'lobby-status';
        el.classList.remove('me');
        continue;
      }
      av.textContent = p.avatar; av.style.background = p.color;
      nm.textContent = p.name + (p.playerId === playerId ? ' (você)' : '');
      el.classList.toggle('me', p.playerId === playerId);
      if (!p.connected) { st.textContent = '🔴 Desconectado'; st.className = 'lobby-status offline'; }
      else if (p.ready) { st.textContent = '✅ PRONTO'; st.className = 'lobby-status ready'; }
      else { st.textContent = 'Aguardando pronto…'; st.className = 'lobby-status'; }
      if (p.playerId === playerId) myReady = !!p.ready;
    }
    var isHost = room.hostId === playerId;
    var startBtn = $('btn-start');
    startBtn.classList.toggle('hidden', !isHost);
    var readyBtn = $('btn-ready');
    readyBtn.textContent = myReady ? '❌ CANCELAR PRONTO' : '✋ ESTOU PRONTO';
    var hint = $('start-hint');
    if (players.length < 2) {
      hint.textContent = 'Aguardando o segundo jogador entrar na sala…';
      startBtn.classList.add('disabled');
    } else if (!players.every(function (p) { return p.ready; })) {
      hint.textContent = 'Os dois jogadores precisam estar PRONTOS para iniciar.';
      startBtn.classList.add('disabled');
    } else {
      hint.textContent = isHost ? 'Todos prontos! Você pode iniciar a partida.' : 'Todos prontos! Aguardando o criador iniciar.';
      startBtn.classList.remove('disabled');
    }
    if (!opponentGone) $('lobby-banner').classList.add('hidden');
  }

  // ---------------- Resultado ----------------
  function showResult(d) {
    latestState = null;
    var isResent = !!d.resent && (!d.stats || !d.stats.length) && (!d.results || !d.results.length);
    var myResult = null, myProfileAfter = null;
    if (d.results) {
      for (var i = 0; i < d.results.length; i++) {
        if (d.results[i].playerId === playerId) { myResult = d.results[i].result; myProfileAfter = d.results[i].profile; }
      }
    }
    var title = $('result-title');
    if (d.winnerSlot == null) { title.textContent = '🤝 Empate!'; sfx('draw'); }
    else if (myResult === 'win' || (d.winnerName === profile.name && myResult !== 'loss')) { title.textContent = '🏆 Vitória!'; sfx('win'); }
    else if (myResult === 'loss') { title.textContent = '💥 Derrota'; sfx('lose'); }
    else { title.textContent = d.winnerName ? '🏆 ' + d.winnerName + ' venceu!' : '🏁 Fim de partida'; sfx('draw'); }
    $('result-subtitle').textContent = (d.modeName || MODES[d.mode] || d.mode || '') +
      (d.reason ? ' · ' + reasonText(d.reason) : '');
    $('result-winner').textContent = d.winnerName ? 'Vencedor: ' + d.winnerName : 'Sem vencedor — empate.';

    $('result-resent-note').classList.toggle('hidden', !isResent);
    $('btn-rematch').classList.toggle('hidden', isResent);

    var statsBox = $('result-stats');
    statsBox.innerHTML = '';
    if (!isResent && d.stats && d.stats.length) {
      var table = document.createElement('table');
      var head = document.createElement('tr');
      ['Jogador', 'Acertos', 'Dano', 'Tempo/Progresso', 'HP final'].forEach(function (h) {
        var th = document.createElement('th'); th.textContent = h; head.appendChild(th);
      });
      table.appendChild(head);
      d.stats.forEach(function (s) {
        var tr = document.createElement('tr');
        var cells = [
          s.name + (s.playerId === playerId ? ' (você)' : ''),
          s.hits,
          s.damageDealt,
          d.mode === 'race' ? Math.round(s.progress) + '%' : (s.survived ? s.survived.toFixed(1) + 's' : '—'),
          s.hp
        ];
        cells.forEach(function (c) { var td = document.createElement('td'); td.textContent = c; tr.appendChild(td); });
        table.appendChild(tr);
      });
      statsBox.appendChild(table);
    } else if (!isResent) {
      statsBox.innerHTML = '<p class="hint">Sem estatísticas desta partida.</p>';
    }

    var rewards = $('result-rewards');
    if (!isResent && myResult) {
      var xp = myResult === 'win' ? 50 : myResult === 'loss' ? 15 : 25;
      var coins = myResult === 'win' ? 20 : myResult === 'loss' ? 5 : 10;
      rewards.textContent = '+' + xp + ' XP  ·  +' + coins + ' 🪙 moedas';
    } else rewards.textContent = '';

    if (myProfileAfter) { profile = myProfileAfter; renderProfile(); renderStats(); }
    showScreen('result');
  }
  function reasonText(r) {
    return { ko: 'nocaute', time: 'fim do tempo', draw: 'empate', survival: 'sobrevivência', race: 'chegada', wo: 'vitória por W.O. (adversário saiu)' }[r] || r;
  }

  // ---------------- HUD ----------------
  function updateHUD(s) {
    var ps = s.players || [];
    for (var slot = 0; slot < 2; slot++) {
      var p = ps[slot];
      if (!p) continue;
      var hpEl = $('hud-p' + slot + '-hp');
      hpEl.style.width = clamp(p.hp, 0, 100) + '%';
      hpEl.classList.toggle('low', p.hp <= 30);
      $('hud-p' + slot + '-name').textContent = p.name + (p.playerId === playerId ? ' (você)' : '');
      $('hud-p' + slot + '-avatar').textContent = p.avatar;
      var raceWrap = $('hud-p' + slot + '-race-wrap');
      if (s.mode === 'race') {
        raceWrap.classList.remove('hidden');
        $('hud-p' + slot + '-race').style.width = clamp(p.progress, 0, 100) + '%';
      } else raceWrap.classList.add('hidden');
      if (p.playerId === playerId) {
        var skillBtn = $('btn-skill');
        var cd = p.skillCd || 0;
        $('skill-cd').textContent = cd > 0 ? cd.toFixed(0) + 's' : '';
        skillBtn.classList.toggle('on-cooldown', cd > 0);
      }
    }
    var timer = $('hud-timer');
    if (s.mode === 'arena') {
      timer.textContent = s.timeLeft != null ? fmtTime(s.timeLeft) : '—';
      timer.classList.toggle('urgent', s.timeLeft != null && s.timeLeft <= 10);
    } else if (s.mode === 'survival') {
      timer.textContent = fmtTime(s.time || 0);
      timer.classList.remove('urgent');
    } else {
      timer.textContent = fmtTime(s.time || 0);
      timer.classList.remove('urgent');
    }
  }

  // ---------------- Partículas / eventos ----------------
  function burst(x, y, color, n, speed) {
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2, v = (speed || 160) * (0.4 + Math.random() * 0.8);
      particles.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.5 + Math.random() * 0.4, max: 0.9, color: color, size: 3 + Math.random() * 4 });
    }
  }
  function addFloater(x, y, text, color) {
    floaters.push({ x: x, y: y - 30, text: text, color: color, life: 0.9 });
  }
  function handleEvents(events) {
    events.forEach(function (ev) {
      if (ev.type === 'hit') {
        burst(ev.x, ev.y, '#ff4757', 12, 200);
        addFloater(ev.x, ev.y, '-' + ev.dmg, '#ff6b81');
        sfx('hit');
      } else if (ev.type === 'ko') {
        burst(ev.x, ev.y, '#ffd32a', 30, 260);
        burst(ev.x, ev.y, '#ff4757', 20, 200);
        addFloater(ev.x, ev.y, 'K.O.!', '#ffd32a');
        sfx('ko');
      } else if (ev.type === 'swing') {
        burst(ev.x + Math.cos(ev.facing || 0) * 40, ev.y + Math.sin(ev.facing || 0) * 40, '#ffffff', 5, 120);
        sfx('swing');
      } else if (ev.type === 'skill') {
        burst(ev.x, ev.y, '#a55eea', 18, 220);
        sfx('skill');
      } else if (ev.type === 'trap') {
        burst(ev.x, ev.y, '#ffa502', 14, 180);
        addFloater(ev.x, ev.y, 'OBSTÁCULO!', '#ffa502');
        sfx('trap');
      }
    });
  }

  // ---------------- Renderização (Canvas) ----------------
  var canvas = $('game-canvas');
  var ctx = canvas.getContext('2d');

  function drawPlayer(p, isMe) {
    var r = 22;
    ctx.save();
    if (!p.alive) ctx.globalAlpha = 0.35;
    // sombra
    ctx.beginPath(); ctx.ellipse(p.x, p.y + r + 4, r, 7, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill();
    // corpo
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = p.color || '#888'; ctx.fill();
    ctx.lineWidth = isMe ? 3.5 : 2;
    ctx.strokeStyle = isMe ? '#fff' : 'rgba(255,255,255,.5)';
    ctx.stroke();
    // direção (setinha)
    ctx.beginPath();
    ctx.moveTo(p.x + Math.cos(p.facing) * (r + 8), p.y + Math.sin(p.facing) * (r + 8));
    ctx.lineTo(p.x + Math.cos(p.facing + 2.5) * (r - 2), p.y + Math.sin(p.facing + 2.5) * (r - 2));
    ctx.lineTo(p.x + Math.cos(p.facing - 2.5) * (r - 2), p.y + Math.sin(p.facing - 2.5) * (r - 2));
    ctx.closePath(); ctx.fillStyle = '#fff'; ctx.fill();
    // escudo de defesa
    if (p.defend) {
      ctx.beginPath(); ctx.arc(p.x, p.y, r + 7, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,210,255,.9)'; ctx.lineWidth = 3; ctx.stroke();
      ctx.beginPath(); ctx.arc(p.x, p.y, r + 7, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,210,255,.12)'; ctx.fill();
    }
    if (p.stun > 0) {
      ctx.font = '20px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('💫', p.x, p.y - r - 14);
    }
    // avatar
    ctx.font = '24px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(p.avatar || '😀', p.x, p.y + 1);
    // barra de HP
    var bw = 52, bx = p.x - bw / 2, by = p.y - r - 16;
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    ctx.fillRect(bx - 1, by - 1, bw + 2, 8);
    ctx.fillStyle = p.hp > 30 ? '#2ed573' : '#ff4757';
    ctx.fillRect(bx, by, bw * clamp(p.hp, 0, 100) / 100, 6);
    // nome
    ctx.font = 'bold 12px sans-serif'; ctx.fillStyle = '#fff';
    ctx.fillText(p.name, p.x, by - 8);
    ctx.restore();
  }

  function drawArena(s) {
    // chão + grade
    ctx.fillStyle = '#12122e'; ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    ctx.strokeStyle = 'rgba(124,92,255,.14)'; ctx.lineWidth = 1;
    for (var gx = 0; gx <= WORLD_W; gx += 40) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, WORLD_H); ctx.stroke(); }
    for (var gy = 0; gy <= WORLD_H; gy += 40) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(WORLD_W, gy); ctx.stroke(); }
    // borda neon
    ctx.strokeStyle = '#7c5cff'; ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, WORLD_W - 4, WORLD_H - 4);
    ctx.strokeStyle = 'rgba(0,210,255,.5)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(WORLD_W / 2, WORLD_H / 2, 70, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(WORLD_W / 2, WORLD_H / 2, 4, 0, Math.PI * 2); ctx.fillStyle = 'rgba(0,210,255,.5)'; ctx.fill();

    // hazards (survival)
    (s.hazards || []).forEach(function (h) {
      var hy = clamp(h.y, h.r, WORLD_H - h.r);
      if (h.warn > 0) {
        // círculo de aviso pulsante no chão (meteoro ainda no céu)
        var pulse = 0.5 + 0.5 * Math.sin(Date.now() / 90);
        ctx.beginPath(); ctx.arc(h.x, hy, h.r + 6, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,71,87,' + (0.18 + 0.25 * pulse) + ')'; ctx.fill();
        ctx.strokeStyle = 'rgba(255,71,87,' + (0.5 + 0.5 * pulse) + ')'; ctx.lineWidth = 3;
        ctx.stroke();
        ctx.setLineDash([6, 6]);
        ctx.beginPath(); ctx.moveTo(h.x, 0); ctx.lineTo(h.x, WORLD_H);
        ctx.strokeStyle = 'rgba(255,71,87,.35)'; ctx.lineWidth = 2; ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '22px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('⚠️', h.x, hy);
      } else {
        var grad = ctx.createRadialGradient(h.x, h.y, 2, h.x, h.y, h.r + 12);
        grad.addColorStop(0, h.kind === 'meteor' ? '#ffd32a' : '#ff6b35');
        grad.addColorStop(1, 'rgba(255,71,87,0)');
        ctx.beginPath(); ctx.arc(h.x, h.y, h.r + 12, 0, Math.PI * 2);
        ctx.fillStyle = grad; ctx.fill();
        ctx.beginPath(); ctx.arc(h.x, h.y, h.r, 0, Math.PI * 2);
        ctx.fillStyle = h.kind === 'meteor' ? '#ff8c42' : '#ff4757'; ctx.fill();
        ctx.font = (h.r + 6) + 'px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(h.kind === 'meteor' ? '☄️' : '🔥', h.x, h.y);
      }
    });

    (s.players || []).forEach(function (p) { drawPlayer(p, p.playerId === playerId); });
  }

  function drawRace(s) {
    // céu / pista
    var sky = ctx.createLinearGradient(0, 0, 0, WORLD_H);
    sky.addColorStop(0, '#1a1a4e'); sky.addColorStop(1, '#0d0d24');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    // raias
    [200, 600].forEach(function (cx, i) {
      ctx.fillStyle = i === 0 ? 'rgba(124,92,255,.14)' : 'rgba(0,210,255,.14)';
      ctx.fillRect(cx - 95, 20, 190, WORLD_H - 40);
      ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.lineWidth = 2;
      ctx.strokeRect(cx - 95, 20, 190, WORLD_H - 40);
    });
    // linha de chegada
    ctx.fillStyle = '#fff';
    for (var cx2 = 0; cx2 < WORLD_W; cx2 += 20) {
      if ((cx2 / 20) % 2 === 0) ctx.fillRect(cx2, 20, 20, 12);
      else ctx.fillRect(cx2, 32, 20, 12);
    }
    ctx.fillStyle = '#ffd32a'; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('🏁 CHEGADA', WORLD_W / 2, 60);
    // marcas de progresso
    ctx.fillStyle = 'rgba(255,255,255,.5)'; ctx.font = '12px sans-serif';
    [25, 50, 75].forEach(function (pc) {
      var y = WORLD_H - 90 - (pc / 100) * (WORLD_H - 180);
      ctx.fillText(pc + '%', 30, y + 4);
      ctx.fillText(pc + '%', WORLD_W - 30, y + 4);
    });
    // obstáculos
    (s.obstacles || []).forEach(function (o) {
      var ox = o.lane === 0 ? 200 : 600;
      var oy = WORLD_H - 90 - (o.progress / 100) * (WORLD_H - 180);
      ctx.font = '34px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('🚧', ox, oy);
    });
    (s.players || []).forEach(function (p) { drawPlayer(p, p.playerId === playerId); });
    // % de progresso sobre cada jogador
    (s.players || []).forEach(function (p) {
      ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#ffd32a';
      ctx.fillText(Math.round(p.progress) + '%', p.x, p.y + 44);
    });
  }

  function drawParticles(dt) {
    for (var i = particles.length - 1; i >= 0; i--) {
      var pt = particles[i];
      pt.life -= dt;
      if (pt.life <= 0) { particles.splice(i, 1); continue; }
      pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 260 * dt;
      ctx.globalAlpha = clamp(pt.life / pt.max, 0, 1);
      ctx.fillStyle = pt.color;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.size, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (var j = floaters.length - 1; j >= 0; j--) {
      var f = floaters[j];
      f.life -= dt;
      if (f.life <= 0) { floaters.splice(j, 1); continue; }
      f.y -= 40 * dt;
      ctx.globalAlpha = clamp(f.life / 0.9, 0, 1);
      ctx.font = 'bold 18px sans-serif'; ctx.textAlign = 'center';
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;
  }

  var lastFrame = 0;
  function renderLoop(ts) {
    requestAnimationFrame(renderLoop);
    var dt = Math.min(0.05, (ts - lastFrame) / 1000 || 0.016);
    lastFrame = ts;
    if (currentScreen !== 'game') return;
    if (!latestState) {
      ctx.fillStyle = '#12122e'; ctx.fillRect(0, 0, WORLD_W, WORLD_H);
      ctx.fillStyle = '#a5a5cf'; ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Aguardando início da partida…', WORLD_W / 2, WORLD_H / 2);
      return;
    }
    if (latestState.mode === 'race') drawRace(latestState);
    else drawArena(latestState);
    drawParticles(dt);
    if (latestState.over) {
      ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(0, 0, WORLD_W, WORLD_H);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 30px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Fim de partida!', WORLD_W / 2, WORLD_H / 2);
    }
  }
  requestAnimationFrame(renderLoop);

  // ---------------- Envio de input (~20 Hz) ----------------
  function currentInput() {
    var dx = 0, dy = 0;
    if (keys['arrowleft'] || keys['a']) dx -= 1;
    if (keys['arrowright'] || keys['d']) dx += 1;
    if (keys['arrowup'] || keys['w']) dy -= 1;
    if (keys['arrowdown'] || keys['s']) dy += 1;
    if (joy.active) { dx += joy.dx; dy += joy.dy; }
    var len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }
    var now = Date.now();
    return {
      dx: Math.round(dx * 100) / 100,
      dy: Math.round(dy * 100) / 100,
      attack: now < attackUntil,
      defend: defendHeld || !!keys['k'],
      skill: now < skillUntil
    };
  }
  setInterval(function () {
    if (!socket || !connected || currentScreen !== 'game' || !latestState || latestState.over) return;
    var input = currentInput();
    var key = input.dx + ',' + input.dy + ',' + input.attack + ',' + input.defend + ',' + input.skill;
    if (key !== lastSentInput) {
      socket.emit('input', input);
      lastSentInput = key;
    }
  }, 50);

  // ---------------- Joystick virtual ----------------
  var joystickEl = $('joystick'), knobEl = $('joystick-knob');
  function joystickMove(e) {
    var rect = joystickEl.getBoundingClientRect();
    var cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    var dx = e.clientX - cx, dy = e.clientY - cy;
    var max = rect.width / 2 - 10;
    var len = Math.hypot(dx, dy);
    if (len > max) { dx = dx / len * max; dy = dy / len * max; }
    joy.dx = dx / max; joy.dy = dy / max;
    knobEl.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
  }
  joystickEl.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    joy.active = true;
    joystickEl.setPointerCapture(e.pointerId);
    joystickMove(e);
  });
  joystickEl.addEventListener('pointermove', function (e) { if (joy.active) joystickMove(e); });
  function joystickEnd() {
    joy.active = false; joy.dx = 0; joy.dy = 0;
    knobEl.style.transform = 'translate(0px,0px)';
  }
  joystickEl.addEventListener('pointerup', joystickEnd);
  joystickEl.addEventListener('pointercancel', joystickEnd);

  // ---------------- Botões de ação ----------------
  function pressAttack() { attackUntil = Date.now() + 180; sfx('swing'); }
  function pressSkill() { skillUntil = Date.now() + 180; }
  $('btn-attack').addEventListener('pointerdown', function (e) { e.preventDefault(); pressAttack(); });
  $('btn-skill').addEventListener('pointerdown', function (e) { e.preventDefault(); pressSkill(); });
  var defendBtn = $('btn-defend');
  defendBtn.addEventListener('pointerdown', function (e) { e.preventDefault(); defendHeld = true; defendBtn.classList.add('held'); });
  defendBtn.addEventListener('pointerup', function () { defendHeld = false; defendBtn.classList.remove('held'); });
  defendBtn.addEventListener('pointercancel', function () { defendHeld = false; defendBtn.classList.remove('held'); });
  defendBtn.addEventListener('pointerleave', function () { defendHeld = false; defendBtn.classList.remove('held'); });

  // ---------------- Teclado (PC) ----------------
  document.addEventListener('keydown', function (e) {
    var k = e.key.toLowerCase();
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].indexOf(k) >= 0) e.preventDefault();
    if (e.repeat) return;
    keys[k] = true;
    if (currentScreen === 'game') {
      if (k === 'j') pressAttack();
      if (k === 'l') pressSkill();
    }
  });
  document.addEventListener('keyup', function (e) { keys[e.key.toLowerCase()] = false; });

  // ---------------- Menu / navegação ----------------
  $('btn-play').addEventListener('click', function () { sfx('click'); showScreen('create'); toast('Escolha o modo e compartilhe o código com seu adversário.'); });
  $('btn-create').addEventListener('click', function () { sfx('click'); showScreen('create'); });
  $('btn-join').addEventListener('click', function () { sfx('click'); showScreen('join'); setTimeout(function () { $('join-code').focus(); }, 100); });
  $('btn-customize').addEventListener('click', function () { sfx('click'); showScreen('customize'); });
  $('btn-edit-profile').addEventListener('click', function () { sfx('click'); showScreen('customize'); });
  $('btn-stats').addEventListener('click', function () { sfx('click'); renderStats(); showScreen('stats'); });
  $('btn-settings').addEventListener('click', function () { sfx('click'); describeServerUrl(); showScreen('settings'); });

  // ---------------- Criar sala ----------------
  var modeCards = document.querySelectorAll('.mode-card');
  modeCards.forEach(function (card) {
    card.addEventListener('click', function () {
      modeCards.forEach(function (c) { c.classList.remove('selected'); });
      card.classList.add('selected');
      selectedMode = card.getAttribute('data-mode');
      sfx('click');
    });
  });
  $('btn-create-room').addEventListener('click', function () {
    if (!socket || !connected) { toast('Sem conexão com o servidor. Verifique a URL nas configurações.', 'error'); return; }
    $('create-result').classList.add('hidden');
    socket.emit('createRoom', { mode: selectedMode });
  });
  $('btn-go-lobby').addEventListener('click', function () { sfx('click'); showScreen('lobby'); });

  function copyText(text, okMsg) {
    function done() { toast(okMsg || 'Copiado!', 'success'); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    } else { fallbackCopy(text); done(); }
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) { /* sem clipboard */ }
    document.body.removeChild(ta);
  }
  $('btn-copy-code').addEventListener('click', function () {
    var code = $('create-code').textContent.trim();
    if (!code || code === '------') { toast('Crie a sala primeiro.', 'warn'); return; }
    copyText(code, 'Código ' + code + ' copiado!');
  });
  $('btn-share-code').addEventListener('click', function () {
    var code = $('create-code').textContent.trim();
    if (!code || code === '------') { toast('Crie a sala primeiro.', 'warn'); return; }
    var text = 'Entra na minha sala do ARENA DUEL! Código: ' + code + ' — ' + (MODES[selectedMode] || '');
    if (navigator.share) {
      navigator.share({ title: 'ARENA DUEL', text: text }).catch(function () { /* cancelado: sem toast de erro */ });
    } else {
      copyText(text, 'Compartilhamento não suportado — código copiado!');
    }
  });

  // ---------------- Entrar em sala ----------------
  $('join-code').addEventListener('input', function () {
    this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  $('join-code').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('btn-join-room').click(); });
  $('btn-join-room').addEventListener('click', function () {
    var code = $('join-code').value.trim().toUpperCase();
    if (code.length !== 6) { toast('Digite o código de 6 caracteres.', 'warn'); return; }
    if (!socket || !connected) { toast('Sem conexão com o servidor. Verifique a URL nas configurações.', 'error'); return; }
    socket.emit('joinRoom', { code: code });
  });

  // ---------------- Lobby ----------------
  $('btn-lobby-copy').addEventListener('click', function () {
    if (!roomCode) { toast('Nenhuma sala ativa.', 'warn'); return; }
    copyText(roomCode, 'Código ' + roomCode + ' copiado!');
  });
  $('btn-ready').addEventListener('click', function () {
    if (!socket || !connected) { toast('Sem conexão com o servidor.', 'error'); return; }
    socket.emit('setReady', { ready: !myReady });
    sfx('click');
  });
  $('btn-start').addEventListener('click', function () {
    if (!room) { toast('Você não está em nenhuma sala.', 'error'); return; }
    if ((room.players || []).length < 2) { toast('Aguardando o segundo jogador entrar.', 'warn'); return; }
    if (!(room.players || []).every(function (p) { return p.ready; })) { toast('Os dois jogadores precisam estar PRONTOS.', 'warn'); return; }
    socket.emit('startGame', {});
    sfx('click');
  });
  function leaveCurrentRoom() {
    if (socket && connected && roomCode) socket.emit('leaveRoom', {});
    roomCode = null; room = null; myReady = false; latestState = null; opponentGone = false;
    localStorage.removeItem('ad_roomCode');
  }
  $('btn-leave').addEventListener('click', function () {
    leaveCurrentRoom();
    showScreen('menu');
    toast('Você saiu da sala.');
  });
  $('btn-quit-game').addEventListener('click', function () {
    leaveCurrentRoom();
    showScreen('menu');
    toast('Você saiu da partida.');
  });

  // ---------------- Resultado ----------------
  $('btn-rematch').addEventListener('click', function () {
    if (!socket || !connected) { toast('Sem conexão com o servidor.', 'error'); return; }
    expectLobby = true;
    socket.emit('rematch', {});
    sfx('click');
  });
  $('btn-result-menu').addEventListener('click', function () {
    leaveCurrentRoom();
    showScreen('menu');
  });

  // ---------------- Personalizar ----------------
  var avatarGrid = $('avatar-grid'), colorGrid = $('color-grid');
  AVATARS.forEach(function (a) {
    var b = document.createElement('button');
    b.type = 'button'; b.textContent = a;
    b.addEventListener('click', function () {
      selAvatar = a; sfx('click');
      renderCustomizeSelection();
    });
    avatarGrid.appendChild(b);
  });
  COLORS.forEach(function (c) {
    var b = document.createElement('button');
    b.type = 'button'; b.style.background = c;
    b.addEventListener('click', function () {
      selColor = c; sfx('click');
      renderCustomizeSelection();
    });
    colorGrid.appendChild(b);
  });
  function renderCustomizeSelection() {
    var abs = avatarGrid.children, cbs = colorGrid.children;
    for (var i = 0; i < abs.length; i++) abs[i].classList.toggle('selected', abs[i].textContent === selAvatar);
    for (var j = 0; j < cbs.length; j++) cbs[j].classList.toggle('selected', COLORS[j] === selColor);
    $('custom-preview-avatar').textContent = selAvatar;
    $('custom-preview-avatar').style.background = selColor;
    $('custom-preview-name').textContent = $('custom-name').value.trim() || profile.name;
  }
  $('custom-name').addEventListener('input', renderCustomizeSelection);
  $('btn-save-profile').addEventListener('click', function () {
    var name = $('custom-name').value.trim();
    if (!name) { toast('Digite um nome para o seu lutador.', 'warn'); return; }
    profile.name = name.slice(0, 20);
    profile.avatar = selAvatar;
    profile.color = selColor;
    localStorage.setItem('ad_name', profile.name);
    localStorage.setItem('ad_avatar', profile.avatar);
    localStorage.setItem('ad_color', profile.color);
    if (socket && connected) socket.emit('updateProfile', { name: profile.name, avatar: profile.avatar, color: profile.color });
    renderProfile();
    toast('Perfil salvo!', 'success');
    sfx('click');
    showScreen('menu');
  });

  // ---------------- Configurações ----------------
  function syncSettingsUI() {
    $('set-sound').checked = settings.soundOn;
    $('set-music').value = settings.musicVol;
    $('set-music-val').textContent = settings.musicVol + '%';
    $('set-sfx').value = settings.sfxVol;
    $('set-sfx-val').textContent = settings.sfxVol + '%';
    $('set-joystick').value = settings.joystickSide;
    $('set-server-url').value = localStorage.getItem('ad_serverUrl') || '';
    $('controls').className = 'controls joystick-' + settings.joystickSide;
    describeServerUrl();
  }
  $('set-sound').addEventListener('change', function () {
    settings.soundOn = this.checked; saveSettings();
    if (!settings.soundOn) toast('Som desligado.');
  });
  $('set-music').addEventListener('input', function () {
    settings.musicVol = parseInt(this.value, 10); saveSettings(); applyMusicVolume();
    $('set-music-val').textContent = settings.musicVol + '%';
  });
  $('set-sfx').addEventListener('input', function () {
    settings.sfxVol = parseInt(this.value, 10); saveSettings();
    $('set-sfx-val').textContent = settings.sfxVol + '%';
  });
  $('set-joystick').addEventListener('change', function () {
    settings.joystickSide = this.value === 'right' ? 'right' : 'left';
    saveSettings();
    $('controls').className = 'controls joystick-' + settings.joystickSide;
    toast('Joystick movido para a ' + (settings.joystickSide === 'right' ? 'direita' : 'esquerda') + '.', 'success');
  });
  $('btn-test-sound').addEventListener('click', function () {
    ensureAudio(); sfx('skill'); setTimeout(function () { sfx('hit'); }, 250);
    toast('Som de teste tocado. Ajuste os volumes se necessário.');
  });
  $('btn-save-settings').addEventListener('click', function () {
    var raw = $('set-server-url').value.trim().replace(/\/+$/, '');
    if (raw && !/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    if (raw) {
      try { new URL(raw); } catch (e) { toast('URL do servidor inválida. Ex.: https://meu-servidor.onrender.com', 'error'); return; }
    }
    if (raw) localStorage.setItem('ad_serverUrl', raw);
    else localStorage.removeItem('ad_serverUrl');
    saveSettings();
    describeServerUrl();
    toast('Configurações salvas. Reconectando…', 'success');
    sfx('click');
    connectSocket();
  });

  // ---------------- Inicialização ----------------
  $('custom-name').value = profile.name;
  selAvatar = profile.avatar;
  selColor = profile.color;
  renderCustomizeSelection();
  renderProfile();
  renderStats();
  syncSettingsUI();
  setConn('connecting', 'Conectando…');
  connectSocket();
  showScreen('menu');
})();
