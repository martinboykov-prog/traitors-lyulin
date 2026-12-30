const socket = io();

// Persistent player ID & name in localStorage for seamless reconnects
let playerId = localStorage.getItem('tl_player_id');
if (!playerId) {
  playerId = `p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  localStorage.setItem('tl_player_id', playerId);
}

let savedName = localStorage.getItem('tl_player_name') || '';
let currentJoinedRoom = null;
let intentionallyLeft = false;
let roomState = null;
let secretHidden = false;
let soundEnabled = true;
let timerInterval = null;
let lastTurnBeep = null;
let lastPhaseNotified = null;

// DOM elements
const joinScreen = document.getElementById('join-screen');
const gameScreen = document.getElementById('game-screen');
const playerNameInput = document.getElementById('player-name-input');
const roomCodeInput = document.getElementById('room-code-input');
const roomCodeGroup = document.getElementById('room-code-group');
const directRoomBanner = document.getElementById('direct-room-banner');
const directRoomCode = document.getElementById('direct-room-code');
const btnJoinRoom = document.getElementById('btn-join-room');
const btnCreateRoom = document.getElementById('btn-create-room');

const headerRoomCode = document.getElementById('header-room-code');
const btnCopyLink = document.getElementById('btn-copy-link');
const adminPinBadge = document.getElementById('admin-pin-badge');
const btnClaimAdmin = document.getElementById('btn-claim-admin');
const btnToggleSound = document.getElementById('btn-toggle-sound');
const btnRules = document.getElementById('btn-rules');
const btnLeaveRoom = document.getElementById('btn-leave-room');
const rulesModal = document.getElementById('rules-modal');
const btnCloseRules = document.getElementById('btn-close-rules');

const roleBanner = document.getElementById('role-banner');
const roleLabel = document.getElementById('role-label');
const roleValue = document.getElementById('role-value');
const roleHint = document.getElementById('role-hint');
const btnToggleSecret = document.getElementById('btn-toggle-secret');

const phaseBadge = document.getElementById('phase-badge');
const phaseDesc = document.getElementById('phase-desc');
const timerBox = document.getElementById('timer-box');
const timerSeconds = document.getElementById('timer-seconds');

const actionBox = document.getElementById('action-box');
const playersCount = document.getElementById('players-count');
const hostMiniActions = document.getElementById('host-mini-actions');
const playersGrid = document.getElementById('players-grid');
const lobbySettings = document.getElementById('lobby-settings');

const chatMessages = document.getElementById('chat-messages');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const toastEl = document.getElementById('toast');

const tabBtnGame = document.getElementById('tab-btn-game');
const tabBtnChat = document.getElementById('tab-btn-chat');
const panelGame = document.getElementById('panel-game');
const panelChat = document.getElementById('panel-chat');
const chatUnreadBadge = document.getElementById('chat-unread-badge');
let unreadChatCount = 0;

function switchMobileTab(tab) {
  if (tab === 'chat') {
    tabBtnChat.classList.add('active');
    tabBtnGame.classList.remove('active');
    panelChat.classList.add('mobile-active');
    panelGame.classList.remove('mobile-active');
    unreadChatCount = 0;
    chatUnreadBadge.classList.add('hidden');
    chatMessages.scrollTop = chatMessages.scrollHeight;
  } else {
    tabBtnGame.classList.add('active');
    tabBtnChat.classList.remove('active');
    panelGame.classList.add('mobile-active');
    panelChat.classList.remove('mobile-active');
  }
}

tabBtnGame.addEventListener('click', () => switchMobileTab('game'));
tabBtnChat.addEventListener('click', () => switchMobileTab('chat'));

playerNameInput.value = savedName;

// Check URL ?room=CODE
const urlParams = new URLSearchParams(window.location.search);
const urlRoomCode = (urlParams.get('room') || '').trim().toUpperCase();
if (urlRoomCode) {
  roomCodeInput.value = urlRoomCode;
  directRoomCode.textContent = urlRoomCode;
  directRoomBanner.classList.remove('hidden');
  roomCodeGroup.classList.add('hidden');
  btnCreateRoom.classList.add('hidden');
}

function triggerEndGameAnimation(isWin) {
  const existing = document.getElementById('fx-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'fx-overlay';
  overlay.className = 'fx-overlay';
  document.body.appendChild(overlay);

  const banner = document.createElement('div');
  banner.className = `fx-banner ${isWin ? 'win' : 'loss'}`;
  banner.textContent = isWin ? '🏆 ПОБЕДА!' : '💀 ЗАГУБА...';
  overlay.appendChild(banner);

  if (isWin) {
    const colors = ['#10b981', '#f59e0b', '#6366f1', '#ec4899', '#fde68a', '#38bdf8'];
    for (let i = 0; i < 65; i++) {
      const piece = document.createElement('div');
      piece.className = 'confetti-piece';
      piece.style.left = `${Math.random() * 100}vw`;
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = `${Math.random() * 0.7}s`;
      piece.style.animationDuration = `${2.2 + Math.random() * 1.4}s`;
      overlay.appendChild(piece);
    }
  } else {
    const vignette = document.createElement('div');
    vignette.className = 'loss-vignette';
    overlay.appendChild(vignette);

    gameScreen.classList.add('screen-shake');
    setTimeout(() => gameScreen.classList.remove('screen-shake'), 600);
  }

  setTimeout(() => {
    overlay.remove();
  }, 3600);
}

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toastEl.classList.add('hidden'), 3000);
}

// Web Audio API gentle sound effects
function playTone(freq = 520, duration = 0.12, type = 'sine') {
  if (!soundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch (_) {}
}

function joinWithCode(code, createIfMissing) {
  const name = playerNameInput.value.trim();
  if (!name) {
    showToast('Въведи името си!');
    playerNameInput.focus();
    return;
  }
  intentionallyLeft = false;
  savedName = name;
  localStorage.setItem('tl_player_name', name);
  socket.emit('join_room', {
    roomCode: code,
    playerName: name,
    playerId,
    createIfMissing
  });
}

btnJoinRoom.addEventListener('click', () => {
  const code = roomCodeInput.value.trim().toUpperCase();
  if (!code) {
    showToast('Въведи код на стаята или създай нова!');
    return;
  }
  joinWithCode(code, false);
});

btnCreateRoom.addEventListener('click', () => {
  joinWithCode('', true);
});

playerNameInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    if (urlRoomCode || roomCodeInput.value.trim()) {
      btnJoinRoom.click();
    } else {
      btnCreateRoom.click();
    }
  }
});

btnCopyLink.addEventListener('click', async () => {
  if (!roomState) return;
  const shareUrl = `${window.location.origin}/?room=${roomState.code}`;
  try {
    await navigator.clipboard.writeText(shareUrl);
    showToast('Линкът за стаята е копиран!');
  } catch {
    showToast(shareUrl);
  }
});

btnToggleSound.addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  btnToggleSound.textContent = soundEnabled ? '🔊' : '🔇';
});

btnLeaveRoom.addEventListener('click', () => {
  intentionallyLeft = true;
  currentJoinedRoom = null;
  socket.emit('leave_room');
  roomState = null;
  lastPhaseNotified = null;
  clearInterval(timerInterval);
  gameScreen.classList.add('hidden');
  joinScreen.classList.remove('hidden');
});

btnClaimAdmin.addEventListener('click', () => {
  const pin = window.prompt('Въведи 4-цифрения Админ ПИН на стаята:');
  if (pin && pin.trim()) {
    socket.emit('claim_admin', pin.trim());
  }
});

btnRules.addEventListener('click', () => rulesModal.classList.remove('hidden'));
btnCloseRules.addEventListener('click', () => rulesModal.classList.add('hidden'));
rulesModal.addEventListener('click', e => {
  if (e.target === rulesModal) rulesModal.classList.add('hidden');
});

btnToggleSecret.addEventListener('click', () => {
  secretHidden = !secretHidden;
  btnToggleSecret.textContent = secretHidden ? '👁️ Покажи' : '👁️ Скрий';
  renderRoleBanner();
});

chatForm.addEventListener('submit', e => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  socket.emit('send_chat', text);
  chatInput.value = '';
});

// Auto-rejoin room when mobile browser wakes up or socket reconnects
socket.on('connect', () => {
  if (currentJoinedRoom && savedName && !intentionallyLeft) {
    socket.emit('join_room', {
      roomCode: currentJoinedRoom,
      playerName: savedName,
      playerId,
      createIfMissing: false
    });
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentJoinedRoom && savedName && !intentionallyLeft) {
    if (!socket.connected) {
      socket.connect();
    } else {
      socket.emit('join_room', {
        roomCode: currentJoinedRoom,
        playerName: savedName,
        playerId,
        createIfMissing: false
      });
    }
  }
});

// Socket listeners
socket.on('error_msg', msg => showToast(msg));

socket.on('kicked', msg => {
  showToast(msg);
  intentionallyLeft = true;
  currentJoinedRoom = null;
  roomState = null;
  gameScreen.classList.add('hidden');
  joinScreen.classList.remove('hidden');
});

socket.on('chat_message', msg => {
  appendChatMessage(msg);
  if (!msg.isSystem && !panelChat.classList.contains('mobile-active')) {
    unreadChatCount += 1;
    chatUnreadBadge.textContent = unreadChatCount;
    chatUnreadBadge.classList.remove('hidden');
  }
});

socket.on('room_state', state => {
  const prevPhase = roomState?.phase;
  const prevTurn = roomState?.currentTurnPlayerId;
  roomState = state;
  currentJoinedRoom = state.code;

  // Update URL cleanly without reload
  const newUrl = `${window.location.pathname}?room=${state.code}`;
  if (window.location.search !== `?room=${state.code}`) {
    window.history.replaceState({}, '', newUrl);
  }

  joinScreen.classList.add('hidden');
  gameScreen.classList.remove('hidden');
  headerRoomCode.textContent = state.code;

  // Sound cues & end-game animations
  if (state.phase === 'word_turn' && state.currentTurnPlayerId === state.myId && prevTurn !== state.myId) {
    playTone(660, 0.16, 'triangle');
  } else if (state.phase === 'voting' && prevPhase !== 'voting') {
    playTone(500, 0.18, 'sine');
  } else if (state.phase === 'game_over' && prevPhase !== 'game_over') {
    const iWon = state.myRole && state.winner === state.myRole;
    playTone(iWon ? 740 : 260, 0.28, 'triangle');
    if (state.myRole) {
      triggerEndGameAnimation(iWon);
    }
  }

  if (prevPhase !== state.phase || !lastPhaseNotified) {
    chatMessages.innerHTML = '';
    for (const m of state.chat) appendChatMessage(m);
    lastPhaseNotified = state.phase;
  }

  renderAll();
});

function appendChatMessage(msg) {
  const div = document.createElement('div');
  div.className = `chat-msg ${msg.isSystem ? 'system' : ''}`;
  if (msg.isSystem) {
    div.innerHTML = `<span>${escapeHtml(msg.text)}</span>`;
  } else {
    const tag = msg.isEliminated ? ' <small>(отпаднал)</small>' : '';
    div.innerHTML = `
      <div class="chat-msg-head">
        <span class="chat-msg-sender">${escapeHtml(msg.senderName)}${tag}</span>
        <span>${escapeHtml(msg.time || '')}</span>
      </div>
      <div>${escapeHtml(msg.text)}</div>
    `;
  }
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderAll() {
  if (!roomState) return;
  const isHost = roomState.myId === roomState.hostId;
  if (isHost && roomState.adminPin) {
    adminPinBadge.textContent = `👑 Админ ПИН: ${roomState.adminPin}`;
    adminPinBadge.classList.remove('hidden');
    btnClaimAdmin.classList.add('hidden');
  } else {
    adminPinBadge.classList.add('hidden');
    btnClaimAdmin.classList.remove('hidden');
  }
  renderRoleBanner();
  renderPhaseBar();
  renderActionBox();
  renderPlayers();
  renderLobbySettings();
  startCountdownLoop();
}

function renderRoleBanner() {
  if (!roomState.myRole || roomState.phase === 'lobby') {
    roleBanner.classList.add('hidden');
    return;
  }
  roleBanner.classList.remove('hidden', 'righteous', 'imposter');
  roleBanner.classList.add(roomState.myRole);

  if (secretHidden) {
    roleLabel.textContent = 'СКРИТО';
    roleValue.textContent = '••••••••••';
    roleHint.textContent = 'Натисни „Покажи“, за да видиш ролята си.';
    return;
  }

  if (roomState.myRole === 'righteous') {
    roleLabel.textContent = '🛡️ ТИ СИ ПРАВЕДЕН';
    roleValue.textContent = `Дума: ${roomState.mySecretWord}`;
    roleHint.textContent = `Тема: ${roomState.myCategoryHint}`;
  } else {
    roleLabel.textContent = '🕵️ ТИ СИ ИМПОСТЪР';
    roleValue.textContent = 'Не знаеш тайната дума!';
    roleHint.textContent = roomState.myCategoryHint
      ? `Подсказка (Тема): ${roomState.myCategoryHint}`
      : 'Слушай внимателно останалите и блъфирай!';
  }
}

function renderPhaseBar() {
  const { phase, round, isRunoff, currentTurnPlayerId, players } = roomState;
  if (phase === 'lobby') {
    phaseBadge.textContent = 'Лоби';
    phaseDesc.textContent = 'Хостът настройва играта. Сподели линка с приятели!';
  } else if (phase === 'word_turn') {
    const active = players.find(p => p.id === currentTurnPlayerId);
    phaseBadge.textContent = `Рунд ${round}`;
    phaseDesc.textContent = active
      ? `Ред е на ${active.name} да напише дума`
      : 'Ред на думите';
  } else if (phase === 'voting') {
    phaseBadge.textContent = isRunoff ? `Балотаж (Рунд ${round})` : `Гласуване (Рунд ${round})`;
    phaseDesc.textContent = `Анонимно гласуване • ${roomState.votesCastCount} / ${roomState.aliveVotersCount} гласували`;
  } else if (phase === 'round_result') {
    phaseBadge.textContent = `Резултат от Рунд ${round}`;
    phaseDesc.textContent = 'Следващият рунд започва след секунди...';
  } else if (phase === 'last_chance') {
    const imp = players.find(p => p.id === roomState.lastChancePlayerId);
    phaseBadge.textContent = 'Последен шанс!';
    phaseDesc.textContent = `${imp ? imp.name : 'Импостърът'} се опитва да познае тайната дума!`;
  } else if (phase === 'game_over') {
    phaseBadge.textContent = 'Край на играта';
    phaseDesc.textContent = roomState.winner === 'righteous' ? 'Праведните победиха!' : 'Импостърите победиха!';
  }
}

function startCountdownLoop() {
  clearInterval(timerInterval);
  if (roomState.timerRemainingMs === null || roomState.timerRemainingMs === undefined) {
    timerBox.classList.add('hidden');
    return;
  }

  const localEndsAt = Date.now() + roomState.timerRemainingMs;
  timerBox.classList.remove('hidden');
  const update = () => {
    const left = Math.max(0, Math.ceil((localEndsAt - Date.now()) / 1000));
    timerSeconds.textContent = left;
    if (left <= 5 && left > 0) {
      timerBox.classList.add('urgent');
      if (lastTurnBeep !== left) {
        lastTurnBeep = left;
        playTone(440, 0.06, 'sine');
      }
    } else {
      timerBox.classList.remove('urgent');
    }
  };
  update();
  timerInterval = setInterval(update, 300);
}

function renderActionBox() {
  const { phase, myId, hostId, currentTurnPlayerId, round, players } = roomState;
  const isHost = myId === hostId;
  const me = players.find(p => p.id === myId);

  actionBox.className = 'action-box';

  if (phase === 'lobby') {
    actionBox.classList.add('hidden');
    return;
  }

  if (phase === 'word_turn') {
    if (currentTurnPlayerId === myId) {
      actionBox.classList.add('turn-mine');
      const existingForm = document.getElementById('word-turn-form');
      if (existingForm && existingForm.dataset.round === String(round)) {
        // Keep existing input and typed text untouched on background state updates
        return;
      }
      actionBox.innerHTML = `
        <div><strong>🔥 Твой ред е! (Рунд ${round})</strong> — Напиши дума или асоциация:</div>
        <form id="word-turn-form" data-round="${round}" class="inline-form">
          <input type="text" id="word-turn-input" maxlength="40" placeholder="Твоята дума..." autocomplete="off" />
          <button type="submit" id="word-turn-submit" class="btn btn-primary">Изпрати</button>
        </form>
      `;
      const form = document.getElementById('word-turn-form');
      const input = document.getElementById('word-turn-input');
      input.focus();
      form.addEventListener('submit', e => {
        e.preventDefault();
        const w = input.value.trim();
        if (!w) {
          showToast('Напиши дума преди да изпратиш!');
          input.focus();
          return;
        }
        socket.emit('submit_word', w);
      });
    } else {
      const active = players.find(p => p.id === currentTurnPlayerId);
      actionBox.innerHTML = `<div>⏳ Изчакваме <strong>${escapeHtml(active ? active.name : '')}</strong> да напише дума за Рунд ${round}...</div>`;
    }
    return;
  }

  if (phase === 'voting') {
    const endVoteBtn = isHost
      ? `<button id="btn-end-voting-now" class="btn btn-secondary btn-sm" style="margin-top:8px;">⏭️ Приключи гласуването сега</button>`
      : '';
    if (me && me.alive) {
      const myTarget = roomState.myVote
        ? players.find(p => p.id === roomState.myVote)?.name
        : null;
      actionBox.innerHTML = `
        <div>
          <strong>🗳️ ${roomState.isRunoff ? 'Балотаж!' : 'Време е за гласуване!'}</strong>
          Избери бутона <em>„Гласувай“</em> под играча, когото подозираш. Гласът ти е таен.
          ${myTarget ? `<div style="margin-top:6px;color:#a5b4fc;">Твоят глас в момента е за: <strong>${escapeHtml(myTarget)}</strong></div>` : ''}
          ${endVoteBtn}
        </div>
      `;
    } else {
      actionBox.innerHTML = `<div>👀 Елиминиран си / изчакваш — останалите живи играчи гласуват.${endVoteBtn ? `<div>${endVoteBtn}</div>` : ''}</div>`;
    }
    if (isHost) {
      document.getElementById('btn-end-voting-now').addEventListener('click', () => {
        socket.emit('end_voting_now');
      });
    }
    return;
  }

  if (phase === 'round_result') {
    const elim = roomState.lastEliminated;
    const msg = elim
      ? `🚨 <strong>${escapeHtml(elim.name)}</strong> отпадна! Роля: <strong>${elim.role === 'imposter' ? '🕵️ ИМПОСТЪР' : '🛡️ ПРАВЕДЕН'}</strong>.`
      : `⚖️ Никой не отпадна в този рунд!`;
    actionBox.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
        <div>${msg}</div>
        ${isHost ? `<button id="btn-next-round-now" class="btn btn-primary btn-sm">Следващ рунд веднага ➔</button>` : ''}
      </div>
    `;
    if (isHost) {
      document.getElementById('btn-next-round-now').addEventListener('click', () => {
        socket.emit('next_round_now');
      });
    }
    return;
  }

  if (phase === 'last_chance') {
    if (roomState.lastChancePlayerId === myId) {
      actionBox.classList.add('turn-mine');
      if (document.getElementById('last-chance-form')) {
        return;
      }
      actionBox.innerHTML = `
        <div><strong>⚡ ПОСЛЕДЕН ШАНС!</strong> Хванаха те, но ако познаеш тайната дума, печелиш!</div>
        <form id="last-chance-form" class="inline-form">
          <input type="text" id="last-chance-input" maxlength="40" placeholder="Познай тайната дума..." autocomplete="off" />
          <button type="submit" class="btn btn-danger">Познай</button>
        </form>
      `;
      const form = document.getElementById('last-chance-form');
      const input = document.getElementById('last-chance-input');
      input.focus();
      form.addEventListener('submit', e => {
        e.preventDefault();
        if (!input.value.trim()) return;
        socket.emit('submit_last_chance', input.value.trim());
      });
    } else {
      const imp = players.find(p => p.id === roomState.lastChancePlayerId);
      actionBox.innerHTML = `<div>⚡ <strong>${escapeHtml(imp ? imp.name : 'Импостърът')}</strong> има 20 секунди да опита да познае тайната дума!</div>`;
    }
    return;
  }

  if (phase === 'game_over') {
    actionBox.classList.add(roomState.winner === 'righteous' ? 'game-over-righteous' : 'game-over-imposter');
    const title = roomState.winner === 'righteous' ? '🛡️ ПРАВЕДНИТЕ ПОБЕДИХА!' : '🕵️ ИМПОСТЪРИТЕ ПОБЕДИХА!';
    actionBox.innerHTML = `
      <div style="font-size:1.25rem;font-weight:800;margin-bottom:6px;">${title}</div>
      <div style="color:#cbd5e1;margin-bottom:10px;">${escapeHtml(roomState.winReason)}</div>
      <div style="margin-bottom:14px;">Тайната дума беше: <strong style="font-size:1.1rem;color:#fde68a;">${escapeHtml(roomState.revealedWord || '')}</strong> (${escapeHtml(roomState.revealedCategory || '')})</div>
      ${isHost ? `
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button id="btn-play-again" class="btn btn-success">🔄 Нова игра (същата стая)</button>
          <button id="btn-back-lobby" class="btn btn-secondary">⚙️ Настройки</button>
        </div>
      ` : '<div style="color:#94a3b8;font-size:0.9rem;">Хостът може да пусне нова игра веднага в същата стая.</div>'}
    `;
    if (isHost) {
      document.getElementById('btn-play-again').addEventListener('click', () => socket.emit('start_game'));
      document.getElementById('btn-back-lobby').addEventListener('click', () => socket.emit('back_to_lobby'));
    }
  }
}

function renderPlayers() {
  const { players, myId, hostId, phase, currentTurnPlayerId, isRunoff, runoffCandidates, lastVoteCounts, myVote } = roomState;
  const isHost = myId === hostId;
  const me = players.find(p => p.id === myId);

  playersCount.textContent = players.length;

  const hasOffline = players.some(p => !p.connected);
  hostMiniActions.innerHTML = isHost
    ? `<div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${phase !== 'lobby' ? `<button id="btn-force-end-game" class="btn btn-danger btn-sm">⏹️ Край на играта</button>` : ''}
        ${hasOffline ? `<button id="btn-clear-offline" class="btn btn-ghost btn-sm">🧹 Изчисти офлайн</button>` : ''}
        <button id="btn-reset-scores" class="btn btn-ghost btn-sm">Нулирай точки</button>
      </div>`
    : '';
  if (isHost) {
    document.getElementById('btn-reset-scores').addEventListener('click', () => socket.emit('reset_scores'));
    const endGameBtn = document.getElementById('btn-force-end-game');
    if (endGameBtn) endGameBtn.addEventListener('click', () => socket.emit('back_to_lobby'));
    const clearBtn = document.getElementById('btn-clear-offline');
    if (clearBtn) clearBtn.addEventListener('click', () => socket.emit('clear_offline'));
  }

  playersGrid.innerHTML = '';

  for (const p of players) {
    const card = document.createElement('div');
    card.className = 'player-card';

    const isEliminated = phase !== 'lobby' && !p.alive;
    if (isEliminated) card.classList.add('eliminated');
    if (phase === 'word_turn' && currentTurnPlayerId === p.id) card.classList.add('active-turn');
    if (phase === 'voting' && myVote === p.id) card.classList.add('voted-by-me');

    // Word history chips under name
    const wordEntries = Object.entries(p.words || {}).sort((a, b) => Number(a[0]) - Number(b[0]));
    const wordsHtml = wordEntries.length
      ? wordEntries.map(([r, w]) => `<div class="word-chip"><span>Р${r}:</span>${escapeHtml(w)}</div>`).join('')
      : (phase !== 'lobby' ? `<span style="font-size:0.75rem;color:#64748b;">Няма думи</span>` : '');

    // Role reveal badge (if eliminated or game_over)
    let roleHtml = '';
    if (p.role) {
      roleHtml = `<div class="role-pill ${p.role}">${p.role === 'imposter' ? '🕵️ Импостър' : '🛡️ Праведен'}</div>`;
    }

    // Anonymous vote count (only shown in round_result / game_over / or if runoff just happened)
    let voteCountHtml = '';
    if (lastVoteCounts && lastVoteCounts[p.id] !== undefined && (phase === 'round_result' || phase === 'game_over' || phase === 'last_chance')) {
      voteCountHtml = `<div class="vote-count-badge">🗳️ ${lastVoteCounts[p.id]} ${lastVoteCounts[p.id] === 1 ? 'глас' : 'гласа'}</div>`;
    }

    // Vote button during voting
    let voteBtnHtml = '';
    if (phase === 'voting' && me && me.alive && p.alive) {
      const allowed = !isRunoff || (runoffCandidates && runoffCandidates.includes(p.id));
      if (allowed) {
        const votedThis = myVote === p.id;
        voteBtnHtml = `<button class="btn ${votedThis ? 'btn-primary' : 'btn-secondary'} btn-sm vote-btn" data-id="${p.id}">
          ${votedThis ? '✓ Твоят глас' : 'Гласувай'}
        </button>`;
      }
    }

    card.innerHTML = `
      <div class="player-top">
        <div class="player-identity">
          <div class="avatar">
            ${escapeHtml(p.name.charAt(0).toUpperCase())}
            <span class="status-dot ${p.connected ? 'online' : 'offline'}"></span>
          </div>
          <div class="player-name">
            ${p.isHost ? '👑 ' : ''}${escapeHtml(p.name)}${p.id === myId ? ' (Ти)' : ''}
          </div>
        </div>
        <div class="player-meta">
          <span class="score-pill">⭐ ${p.score}</span>
          ${isHost && p.id !== myId ? `<button class="kick-btn" data-kick="${p.id}" title="Премахни играча">Махни</button>` : ''}
        </div>
      </div>
      <div class="word-history">${wordsHtml}</div>
      ${roleHtml}
      ${voteCountHtml}
      ${voteBtnHtml}
    `;

    playersGrid.appendChild(card);
  }

  // Bind vote & kick buttons
  playersGrid.querySelectorAll('.vote-btn').forEach(btn => {
    btn.addEventListener('click', () => socket.emit('cast_vote', btn.dataset.id));
  });
  playersGrid.querySelectorAll('.kick-btn').forEach(btn => {
    btn.addEventListener('click', () => socket.emit('kick_player', btn.dataset.kick));
  });
}

function renderLobbySettings() {
  if (roomState.phase !== 'lobby') {
    lobbySettings.classList.add('hidden');
    return;
  }
  lobbySettings.classList.remove('hidden');

  const isHost = roomState.myId === roomState.hostId;
  const s = roomState.settings;
  const cats = roomState.categories || [];

  const catChipsHtml = cats
    .map(c => {
      const selected = s.selectedCategories.includes(c.id);
      return `<button type="button" class="cat-chip ${selected ? 'selected' : ''}" data-cat="${c.id}" ${!isHost ? 'disabled' : ''}>
        ${c.emoji} ${escapeHtml(c.name)} (${c.count})
      </button>`;
    })
    .join('');

  lobbySettings.innerHTML = `
    <h3>⚙️ Настройки на стаята ${isHost ? '' : '(Само хостът може да променя)'}</h3>
    <div class="settings-grid">
      <div class="form-group">
        <label>Брой импостъри</label>
        <select id="set-imposters" ${!isHost ? 'disabled' : ''}>
          <option value="1" ${s.imposterCount === 1 ? 'selected' : ''}>1 импостър</option>
          <option value="2" ${s.imposterCount === 2 ? 'selected' : ''}>2 импостъра (при 5+ играчи)</option>
          <option value="3" ${s.imposterCount === 3 ? 'selected' : ''}>3 импостъра (при 7+ играчи)</option>
        </select>
      </div>
      <div class="form-group">
        <label>Таймер за дума (секунди)</label>
        <select id="set-turn-sec" ${!isHost ? 'disabled' : ''}>
          ${[15, 20, 30, 45, 60, 90].map(v => `<option value="${v}" ${s.turnSeconds === v ? 'selected' : ''}>${v} сек.</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label>Таймер за гласуване (секунди)</label>
        <select id="set-vote-sec" ${!isHost ? 'disabled' : ''}>
          ${[30, 45, 60, 90].map(v => `<option value="${v}" ${s.voteSeconds === v ? 'selected' : ''}>${v} сек.</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="toggles-row">
      <label class="toggle-label">
        <input type="checkbox" id="set-hint" ${s.showCategoryToImposter ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
        Подсказка (тема) за импостъра
      </label>
      <label class="toggle-label">
        <input type="checkbox" id="set-last-chance" ${s.lastChanceEnabled ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
        Последен шанс (импостърът да познае думата)
      </label>
    </div>

    <div class="form-group">
      <label>Теми за думите</label>
      <div class="categories-grid">${catChipsHtml}</div>
    </div>

    <div class="form-group">
      <label>Собствени думи (по избор, разделени със запетая или нов ред)</label>
      <textarea id="set-custom-words" rows="2" placeholder="напр. Баничка с боза, Люлин 5, Кафене..." ${!isHost ? 'disabled' : ''}>${escapeHtml(s.customWords || '')}</textarea>
    </div>

    ${isHost ? `<button id="btn-start-game" class="btn btn-primary btn-lg">🚀 Започни играта</button>` : ''}
  `;

  if (!isHost) return;

  const pushSettings = () => {
    const selectedCats = Array.from(lobbySettings.querySelectorAll('.cat-chip.selected')).map(el => el.dataset.cat);
    socket.emit('update_settings', {
      imposterCount: Number(document.getElementById('set-imposters').value),
      turnSeconds: Number(document.getElementById('set-turn-sec').value),
      voteSeconds: Number(document.getElementById('set-vote-sec').value),
      showCategoryToImposter: document.getElementById('set-hint').checked,
      lastChanceEnabled: document.getElementById('set-last-chance').checked,
      selectedCategories: selectedCats,
      customWords: document.getElementById('set-custom-words').value
    });
  };

  ['set-imposters', 'set-turn-sec', 'set-vote-sec', 'set-hint', 'set-last-chance'].forEach(id => {
    document.getElementById(id).addEventListener('change', pushSettings);
  });

  document.getElementById('set-custom-words').addEventListener('blur', pushSettings);

  lobbySettings.querySelectorAll('.cat-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.classList.toggle('selected');
      pushSettings();
    });
  });

  document.getElementById('btn-start-game').addEventListener('click', () => {
    pushSettings();
    socket.emit('start_game');
  });
}
