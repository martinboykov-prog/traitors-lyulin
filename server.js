const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { getPublicCategories, pickRandomWord } = require('./words');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingTimeout: 60000,
  pingInterval: 25000
});

const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

// In-memory rooms store
const rooms = new Map();

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function createRoom(code) {
  const allCatIds = getPublicCategories().map(c => c.id);
  const adminPin = '0000';
  const room = {
    code,
    hostId: null,
    creatorId: null,
    adminPin,
    phase: 'lobby', // lobby | word_turn | voting | round_result | last_chance | game_over
    round: 0,
    players: [], // { id, socketId, name, score, connected, alive, role, words: { [round]: word }, disconnectTimer }
    settings: {
      imposterCount: 1,
      turnSeconds: 30,
      voteSeconds: 45,
      selectedCategories: allCatIds,
      customWords: '',
      showCategoryToImposter: true,
      lastChanceEnabled: true
    },
    secretWord: null,
    secretCategory: null,
    turnOrder: [], // array of playerIds
    currentTurnIndex: 0,
    turnEndsAt: null,
    votes: {}, // voterId -> targetId (kept strictly private on server!)
    voteEndsAt: null,
    isRunoff: false,
    runoffCandidates: null,
    lastVoteCounts: null, // { targetId: count } revealed anonymously after vote
    lastEliminated: null, // { id, name, role }
    lastChancePlayerId: null,
    lastChanceEndsAt: null,
    winner: null, // 'righteous' | 'imposter'
    winReason: '',
    chat: [], // { id, senderId, senderName, text, isSystem, time }
    timerHandle: null
  };
  rooms.set(code, room);
  return room;
}

function clearRoomTimer(room) {
  if (room.timerHandle) {
    clearTimeout(room.timerHandle);
    room.timerHandle = null;
  }
}

function addSystemMessage(room, text) {
  const msg = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    senderId: 'system',
    senderName: 'Система',
    text,
    isSystem: true,
    time: new Date().toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' })
  };
  room.chat.push(msg);
  if (room.chat.length > 150) room.chat.shift();
  io.to(room.code).emit('chat_message', msg);
}

function getRoomStateForPlayer(room, playerId) {
  const me = room.players.find(p => p.id === playerId);
  const showAllRoles = room.phase === 'game_over';

  const publicPlayers = room.players.map(p => ({
    id: p.id,
    name: p.name,
    score: p.score,
    connected: p.connected,
    alive: p.alive,
    words: p.words,
    isHost: p.id === room.hostId,
    // Role is only revealed if game_over, OR if player was eliminated (and not in lobby)
    role: (showAllRoles || (!p.alive && room.phase !== 'lobby' && p.role)) ? p.role : null
  }));

  let myRole = null;
  let mySecretWord = null;
  let myCategoryHint = null;

  if (me && me.role && room.phase !== 'lobby') {
    myRole = me.role;
    if (me.role === 'righteous' || showAllRoles) {
      mySecretWord = room.secretWord;
      myCategoryHint = room.secretCategory;
    } else if (me.role === 'imposter') {
      myCategoryHint = room.settings.showCategoryToImposter ? room.secretCategory : null;
    }
  }

  const currentTurnPlayerId =
    room.phase === 'word_turn' && room.turnOrder[room.currentTurnIndex]
      ? room.turnOrder[room.currentTurnIndex]
      : null;

  const aliveVotersCount = room.players.filter(p => p.alive && p.connected).length;
  const votesCastCount = Object.keys(room.votes).length;

  let timerRemainingMs = null;
  if (room.phase === 'word_turn' && room.turnEndsAt) {
    timerRemainingMs = Math.max(0, room.turnEndsAt - Date.now());
  } else if (room.phase === 'voting' && room.voteEndsAt) {
    timerRemainingMs = Math.max(0, room.voteEndsAt - Date.now());
  } else if (room.phase === 'last_chance' && room.lastChanceEndsAt) {
    timerRemainingMs = Math.max(0, room.lastChanceEndsAt - Date.now());
  } else if (room.phase === 'round_result' && room.roundResultEndsAt) {
    timerRemainingMs = Math.max(0, room.roundResultEndsAt - Date.now());
  }

  return {
    code: room.code,
    hostId: room.hostId,
    adminPin: playerId === room.hostId ? room.adminPin : null,
    phase: room.phase,
    round: room.round,
    players: publicPlayers,
    settings: room.settings,
    categories: getPublicCategories(),
    myId: playerId,
    myRole,
    mySecretWord,
    myCategoryHint,
    currentTurnPlayerId,
    turnEndsAt: room.turnEndsAt,
    voteEndsAt: room.voteEndsAt,
    timerRemainingMs,
    isRunoff: room.isRunoff,
    runoffCandidates: room.runoffCandidates,
    myVote: room.votes[playerId] || null,
    votesCastCount,
    aliveVotersCount,
    lastVoteCounts: room.lastVoteCounts,
    lastEliminated: room.lastEliminated,
    lastChancePlayerId: room.lastChancePlayerId,
    lastChanceEndsAt: room.lastChanceEndsAt,
    winner: room.winner,
    winReason: room.winReason,
    revealedWord: showAllRoles ? room.secretWord : null,
    revealedCategory: showAllRoles ? room.secretCategory : null,
    chat: room.chat
  };
}

function broadcastRoomState(room) {
  for (const p of room.players) {
    if (p.connected && p.socketId) {
      io.to(p.socketId).emit('room_state', getRoomStateForPlayer(room, p.id));
    }
  }
}

function startGame(room) {
  const connectedPlayers = room.players.filter(p => p.connected);
  if (connectedPlayers.length < 3) {
    return { error: 'Нужни са поне 3-ма свързани играчи, за да започне играта.' };
  }

  clearRoomTimer(room);

  // Validate imposter count (at least 1, and imposters must be < righteous)
  const maxImposters = Math.max(1, Math.floor((connectedPlayers.length - 1) / 2));
  const imposterCount = Math.min(Math.max(1, room.settings.imposterCount), maxImposters);

  // Pick secret word
  const picked = pickRandomWord(room.settings.selectedCategories, room.settings.customWords);
  room.secretWord = picked.word;
  room.secretCategory = picked.category;

  // Reset all players
  for (const p of room.players) {
    p.words = {};
    p.role = null;
    p.alive = p.connected; // only connected players participate
  }

  // Assign random imposters
  const shuffledIds = connectedPlayers.map(p => p.id).sort(() => Math.random() - 0.5);
  const imposterIds = new Set(shuffledIds.slice(0, imposterCount));

  for (const p of connectedPlayers) {
    p.role = imposterIds.has(p.id) ? 'imposter' : 'righteous';
  }

  // Random starting player!
  const playerIds = connectedPlayers.map(p => p.id);
  const randomStartIdx = Math.floor(Math.random() * playerIds.length);
  room.turnOrder = [
    ...playerIds.slice(randomStartIdx),
    ...playerIds.slice(0, randomStartIdx)
  ];

  room.round = 1;
  room.votes = {};
  room.isRunoff = false;
  room.runoffCandidates = null;
  room.lastVoteCounts = null;
  room.lastEliminated = null;
  room.lastChancePlayerId = null;
  room.lastChanceEndsAt = null;
  room.winner = null;
  room.winReason = '';

  const starter = room.players.find(p => p.id === room.turnOrder[0]);
  addSystemMessage(
    room,
    `🎮 Нова игра започна! Импостъри: ${imposterCount}. Случайно избран да започне пръв: ${starter ? starter.name : ''}!`
  );

  startWordRound(room);
  return { ok: true };
}

function startWordRound(room) {
  clearRoomTimer(room);
  room.phase = 'word_turn';
  room.votes = {};
  room.isRunoff = false;
  room.runoffCandidates = null;
  room.lastVoteCounts = null;

  // Filter turnOrder to alive & connected players
  room.turnOrder = room.turnOrder.filter(id => {
    const p = room.players.find(pl => pl.id === id);
    return p && p.alive && p.connected;
  });

  if (room.turnOrder.length === 0) {
    finishGame(room, 'imposter', 'Няма останали активни играчи.');
    return;
  }

  room.currentTurnIndex = 0;
  scheduleTurnTimer(room);
  broadcastRoomState(room);
}

function scheduleTurnTimer(room) {
  clearRoomTimer(room);
  const currentId = room.turnOrder[room.currentTurnIndex];
  const currentPlayer = room.players.find(p => p.id === currentId);

  if (!currentPlayer || !currentPlayer.alive || !currentPlayer.connected) {
    advanceTurn(room);
    return;
  }

  room.turnEndsAt = Date.now() + room.settings.turnSeconds * 1000;
  room.timerHandle = setTimeout(() => {
    if (room.phase !== 'word_turn') return;
    currentPlayer.words[room.round] = '(пропусна)';
    addSystemMessage(room, `⏱️ Времето на ${currentPlayer.name} изтече!`);
    advanceTurn(room);
  }, room.settings.turnSeconds * 1000);
}

function advanceTurn(room) {
  clearRoomTimer(room);
  room.currentTurnIndex += 1;

  // Skip any disconnected/eliminated players
  while (room.currentTurnIndex < room.turnOrder.length) {
    const nextId = room.turnOrder[room.currentTurnIndex];
    const nextPlayer = room.players.find(p => p.id === nextId);
    if (nextPlayer && nextPlayer.alive && nextPlayer.connected && !nextPlayer.words[room.round]) {
      break;
    }
    room.currentTurnIndex += 1;
  }

  if (room.currentTurnIndex >= room.turnOrder.length) {
    // All alive players finished this word round -> Voting!
    startVotingPhase(room, false, null);
  } else {
    scheduleTurnTimer(room);
    broadcastRoomState(room);
  }
}

function startVotingPhase(room, isRunoff, runoffCandidates) {
  clearRoomTimer(room);
  room.phase = 'voting';
  room.votes = {};
  room.isRunoff = isRunoff;
  room.runoffCandidates = runoffCandidates;
  room.lastVoteCounts = null;
  room.voteEndsAt = Date.now() + room.settings.voteSeconds * 1000;

  if (isRunoff) {
    const names = runoffCandidates
      .map(id => room.players.find(p => p.id === id)?.name)
      .filter(Boolean)
      .join(', ');
    addSystemMessage(room, `⚖️ Равенство! Балотаж само между: ${names}. Гласувайте!`);
  } else {
    addSystemMessage(room, `🗳️ Рунд ${room.round} приключи! Време е за дискусия и тайно гласуване.`);
  }

  room.timerHandle = setTimeout(() => {
    if (room.phase === 'voting') {
      resolveVotes(room);
    }
  }, room.settings.voteSeconds * 1000);

  broadcastRoomState(room);
}

function resolveVotes(room) {
  clearRoomTimer(room);
  const candidates = room.isRunoff
    ? room.runoffCandidates
    : room.players.filter(p => p.alive).map(p => p.id);

  const counts = {};
  for (const id of candidates) counts[id] = 0;

  for (const targetId of Object.values(room.votes)) {
    if (counts[targetId] !== undefined) {
      counts[targetId] += 1;
    }
  }

  room.lastVoteCounts = counts;

  let maxVotes = 0;
  for (const c of Object.values(counts)) {
    if (c > maxVotes) maxVotes = c;
  }

  if (maxVotes === 0) {
    addSystemMessage(room, `🤷 Никой не гласува. Преминаваме към Рунд ${room.round + 1}.`);
    goToNextRoundOrResult(room, null);
    return;
  }

  const topCandidates = Object.keys(counts).filter(id => counts[id] === maxVotes);

  if (topCandidates.length > 1) {
    if (!room.isRunoff) {
      // First tie -> runoff between tied players!
      startVotingPhase(room, true, topCandidates);
      return;
    } else {
      // Second tie -> no one eliminated, proceed to next round!
      addSystemMessage(room, `⚖️ Отново равенство! Никой не отпада — преминаваме към Рунд ${room.round + 1}.`);
      goToNextRoundOrResult(room, null);
      return;
    }
  }

  // Single player eliminated
  const eliminatedId = topCandidates[0];
  const eliminatedPlayer = room.players.find(p => p.id === eliminatedId);
  if (!eliminatedPlayer) {
    goToNextRoundOrResult(room, null);
    return;
  }

  eliminatedPlayer.alive = false;
  room.lastEliminated = {
    id: eliminatedPlayer.id,
    name: eliminatedPlayer.name,
    role: eliminatedPlayer.role
  };

  const roleLabel = eliminatedPlayer.role === 'imposter' ? 'ИМПОСТЪР 🕵️' : 'ПРАВЕДЕН 🛡️';
  addSystemMessage(room, `🚨 ${eliminatedPlayer.name} получи най-много гласове (${maxVotes}) и отпада! Роля: ${roleLabel}.`);

  const aliveImposters = room.players.filter(p => p.alive && p.role === 'imposter');
  const aliveRighteous = room.players.filter(p => p.alive && p.role === 'righteous');

  if (aliveImposters.length === 0) {
    // All imposters caught!
    if (room.settings.lastChanceEnabled && eliminatedPlayer.role === 'imposter') {
      startLastChance(room, eliminatedPlayer);
    } else {
      finishGame(room, 'righteous', 'Всички импостъри бяха разкрити и елиминирани!');
    }
    return;
  }

  if (aliveImposters.length >= aliveRighteous.length) {
    finishGame(room, 'imposter', 'Импостърите останаха достатъчно, за да превземат играта!');
    return;
  }

  // Continue to next round
  goToNextRoundOrResult(room, room.lastEliminated);
}

function goToNextRoundOrResult(room, eliminated) {
  clearRoomTimer(room);
  room.phase = 'round_result';
  room.lastEliminated = eliminated;
  room.roundResultEndsAt = Date.now() + 5000;
  broadcastRoomState(room);

  room.timerHandle = setTimeout(() => {
    if (room.phase === 'round_result') {
      room.round += 1;
      startWordRound(room);
    }
  }, 5000);
}

function startLastChance(room, imposterPlayer) {
  clearRoomTimer(room);
  room.phase = 'last_chance';
  room.lastChancePlayerId = imposterPlayer.id;
  room.lastChanceEndsAt = Date.now() + 20000;
  addSystemMessage(
    room,
    `⚡ ПОСЛЕДЕН ШАНС! ${imposterPlayer.name} има 20 секунди да познае тайната дума, за да открадне победата!`
  );
  broadcastRoomState(room);

  room.timerHandle = setTimeout(() => {
    if (room.phase === 'last_chance') {
      finishGame(room, 'righteous', `${imposterPlayer.name} не успя да познае тайната дума навреме!`);
    }
  }, 20000);
}

function finishGame(room, winner, reason) {
  clearRoomTimer(room);
  room.phase = 'game_over';
  room.winner = winner;
  room.winReason = reason;

  // Award points to participants of this game
  for (const p of room.players) {
    if (!p.role) continue;
    if (winner === 'righteous' && p.role === 'righteous') {
      p.score += 2;
    } else if (winner === 'imposter' && p.role === 'imposter') {
      p.score += 3;
    }
  }

  const winText = winner === 'righteous' ? '🛡️ ПРАВЕДНИТЕ ПЕЧЕЛЯТ!' : '🕵️ ИМПОСТЪРИТЕ ПЕЧЕЛЯТ!';
  addSystemMessage(room, `🏆 ${winText} ${reason} Тайната дума беше: „${room.secretWord}“.`);
  broadcastRoomState(room);
}

function removePlayerFromRoom(room, playerId, reasonText) {
  const idx = room.players.findIndex(p => p.id === playerId);
  if (idx === -1) return;

  const target = room.players[idx];
  if (target.disconnectTimer) {
    clearTimeout(target.disconnectTimer);
    target.disconnectTimer = null;
  }

  const wasActiveTurn =
    room.phase === 'word_turn' &&
    room.turnOrder[room.currentTurnIndex] === target.id;

  room.players.splice(idx, 1);

  if (reasonText) {
    addSystemMessage(room, reasonText);
  }

  if (room.hostId === target.id) {
    const nextHost = room.players.find(p => p.connected) || room.players[0];
    room.hostId = nextHost ? nextHost.id : null;
    if (nextHost) {
      addSystemMessage(room, `👑 ${nextHost.name} вече е админ на стаята.`);
    }
  }

  if (wasActiveTurn) {
    advanceTurn(room);
  } else if (room.phase === 'voting') {
    const aliveConnected = room.players.filter(p => p.alive && p.connected);
    if (aliveConnected.length > 0 && Object.keys(room.votes).length >= aliveConnected.length) {
      resolveVotes(room);
    } else {
      broadcastRoomState(room);
    }
  } else {
    broadcastRoomState(room);
  }
}

io.on('connection', socket => {
  let currentRoomCode = null;
  let currentPlayerId = null;

  socket.on('join_room', ({ roomCode, playerName, playerId, createIfMissing }) => {
    const cleanName = (playerName || '').trim().slice(0, 20);
    if (!cleanName) {
      socket.emit('error_msg', 'Моля, въведи име.');
      return;
    }

    let code = (roomCode || '').trim().toUpperCase();
    if (!code && createIfMissing) {
      code = generateRoomCode();
    }

    let room = rooms.get(code);
    if (!room) {
      if (createIfMissing || code) {
        room = createRoom(code || generateRoomCode());
      } else {
        socket.emit('error_msg', 'Стаята не беше намерена.');
        return;
      }
    }

    currentRoomCode = room.code;
    socket.join(room.code);

    // 1. Check reconnect by playerId
    let player = playerId ? room.players.find(p => p.id === playerId) : null;
    // 2. Or reclaim a disconnected player with the exact same name (prevents duplicates!)
    if (!player) {
      player = room.players.find(
        p => !p.connected && p.name.toLowerCase() === cleanName.toLowerCase()
      );
    }

    if (player) {
      if (player.disconnectTimer) {
        clearTimeout(player.disconnectTimer);
        player.disconnectTimer = null;
      }
      player.socketId = socket.id;
      player.connected = true;
      player.name = cleanName;
      currentPlayerId = player.id;

      // Reclaim admin if this player is the room creator
      if (room.creatorId === player.id) {
        room.hostId = player.id;
      }
      if (!room.hostId) {
        room.hostId = player.id;
      }
    } else {
      // Prevent duplicate names among currently connected players
      let finalName = cleanName;
      let suffix = 2;
      while (room.players.some(p => p.name.toLowerCase() === finalName.toLowerCase())) {
        finalName = `${cleanName} ${suffix++}`;
      }

      const newId = playerId || `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      player = {
        id: newId,
        socketId: socket.id,
        name: finalName,
        score: 0,
        connected: true,
        alive: room.phase === 'lobby',
        role: null,
        words: {},
        disconnectTimer: null
      };
      room.players.push(player);
      currentPlayerId = player.id;

      if (!room.creatorId) {
        room.creatorId = player.id;
      }
      if (!room.hostId || !room.players.some(p => p.id === room.hostId && p.connected)) {
        room.hostId = player.id;
      }

      addSystemMessage(
        room,
        room.phase === 'lobby'
          ? `👋 ${player.name} влезе в стаята.`
          : `👀 ${player.name} влезе в стаята и изчаква следващата игра.`
      );
    }

    broadcastRoomState(room);
  });

  socket.on('update_settings', newSettings => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId || room.phase !== 'lobby') return;

    room.settings = {
      ...room.settings,
      imposterCount: Math.min(3, Math.max(1, Number(newSettings.imposterCount) || 1)),
      turnSeconds: Math.min(120, Math.max(10, Number(newSettings.turnSeconds) || 30)),
      voteSeconds: Math.min(120, Math.max(15, Number(newSettings.voteSeconds) || 45)),
      selectedCategories: Array.isArray(newSettings.selectedCategories)
        ? newSettings.selectedCategories
        : room.settings.selectedCategories,
      customWords: typeof newSettings.customWords === 'string'
        ? newSettings.customWords.slice(0, 1000)
        : room.settings.customWords,
      showCategoryToImposter: Boolean(newSettings.showCategoryToImposter),
      lastChanceEnabled: Boolean(newSettings.lastChanceEnabled)
    };
    broadcastRoomState(room);
  });

  socket.on('start_game', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId) return;
    const res = startGame(room);
    if (res.error) {
      socket.emit('error_msg', res.error);
    }
  });

  socket.on('back_to_lobby', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId) return;
    clearRoomTimer(room);
    room.phase = 'lobby';
    room.round = 0;
    room.votes = {};
    room.lastVoteCounts = null;
    room.lastEliminated = null;
    room.winner = null;
    for (const p of room.players) {
      p.alive = p.connected;
      p.role = null;
      p.words = {};
    }
    addSystemMessage(room, '⚙️ Хостът върна стаята към настройките.');
    broadcastRoomState(room);
  });

  socket.on('submit_word', rawWord => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'word_turn') return;
    const activeId = room.turnOrder[room.currentTurnIndex];
    if (activeId !== currentPlayerId) return;

    const word = (rawWord || '').trim().slice(0, 40);
    if (!word) {
      socket.emit('error_msg', 'Напиши дума преди да изпратиш!');
      return;
    }

    const player = room.players.find(p => p.id === currentPlayerId);
    if (!player) return;

    const normalizedWord = word.toLowerCase();
    const alreadyUsed = room.players.some(p =>
      Object.values(p.words || {}).some(
        w => w && w !== '(пропусна)' && w.trim().toLowerCase() === normalizedWord
      )
    );
    if (alreadyUsed) {
      socket.emit('error_msg', `Думата „${word}“ вече е използвана! Напиши друга дума.`);
      return;
    }

    player.words[room.round] = word;
    addSystemMessage(room, `💬 ${player.name} (Рунд ${room.round}): „${word}“`);

    if (
      player.role === 'imposter' &&
      room.secretWord &&
      word.trim().toLowerCase() === room.secretWord.trim().toLowerCase()
    ) {
      finishGame(
        room,
        'imposter',
        `${player.name} (Импостър) позна тайната дума „${room.secretWord}“ директно по време на играта!`
      );
      return;
    }

    advanceTurn(room);
  });

  socket.on('cast_vote', targetId => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'voting') return;
    const voter = room.players.find(p => p.id === currentPlayerId);
    if (!voter || !voter.alive) return;

    const candidates = room.isRunoff
      ? room.runoffCandidates
      : room.players.filter(p => p.alive).map(p => p.id);

    if (!candidates.includes(targetId)) return;

    room.votes[currentPlayerId] = targetId;

    const aliveConnected = room.players.filter(p => p.alive && p.connected);
    if (Object.keys(room.votes).length >= aliveConnected.length) {
      resolveVotes(room);
    } else {
      broadcastRoomState(room);
    }
  });

  socket.on('submit_last_chance', rawGuess => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'last_chance') return;
    if (room.lastChancePlayerId !== currentPlayerId) return;

    const guess = (rawGuess || '').trim().toLowerCase();
    const actual = (room.secretWord || '').trim().toLowerCase();
    const imposter = room.players.find(p => p.id === currentPlayerId);

    if (guess && guess === actual) {
      finishGame(room, 'imposter', `${imposter ? imposter.name : 'Импостърът'} позна думата „${room.secretWord}“ в последния шанс!`);
    } else {
      finishGame(room, 'righteous', `${imposter ? imposter.name : 'Импостърът'} предположи „${rawGuess}“, но сгреши!`);
    }
  });

  socket.on('next_round_now', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId || room.phase !== 'round_result') return;
    clearRoomTimer(room);
    room.round += 1;
    startWordRound(room);
  });

  socket.on('end_voting_now', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId || room.phase !== 'voting') return;
    resolveVotes(room);
  });

  socket.on('send_chat', rawText => {
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    const player = room.players.find(p => p.id === currentPlayerId);
    if (!player) return;

    const text = (rawText || '').trim().slice(0, 300);
    if (!text) return;

    const msg = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      senderId: player.id,
      senderName: player.name,
      isEliminated: !player.alive && room.phase !== 'lobby' && room.phase !== 'game_over',
      text,
      isSystem: false,
      time: new Date().toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' })
    };
    room.chat.push(msg);
    if (room.chat.length > 150) room.chat.shift();
    io.to(room.code).emit('chat_message', msg);
  });

  socket.on('leave_room', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    const player = room.players.find(p => p.id === currentPlayerId);
    const name = player ? player.name : '';
    socket.leave(room.code);
    removePlayerFromRoom(room, currentPlayerId, name ? `🚪 ${name} напусна стаята.` : null);
    currentRoomCode = null;
    currentPlayerId = null;
  });

  socket.on('claim_admin', pin => {
    const room = rooms.get(currentRoomCode);
    if (!room || !currentPlayerId) return;
    if (String(pin || '').trim() === room.adminPin) {
      room.hostId = currentPlayerId;
      room.creatorId = currentPlayerId;
      const p = room.players.find(pl => pl.id === currentPlayerId);
      addSystemMessage(room, `👑 ${p ? p.name : 'Играч'} влезе като Админ.`);
      broadcastRoomState(room);
    } else {
      socket.emit('error_msg', 'Грешен Админ ПИН!');
    }
  });

  socket.on('clear_offline', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId) return;
    const offlineIds = room.players.filter(p => !p.connected).map(p => p.id);
    for (const id of offlineIds) {
      removePlayerFromRoom(room, id, null);
    }
    if (offlineIds.length > 0) {
      addSystemMessage(room, `🧹 Изчистени ${offlineIds.length} офлайн играчи.`);
    }
  });

  socket.on('kick_player', targetId => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId || targetId === currentPlayerId) return;
    const target = room.players.find(p => p.id === targetId);
    if (!target) return;

    if (target.socketId) {
      io.to(target.socketId).emit('kicked', 'Беше премахнат от стаята от админа.');
    }
    removePlayerFromRoom(room, targetId, `👢 ${target.name} беше премахнат от админа.`);
  });

  socket.on('reset_scores', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== currentPlayerId) return;
    for (const p of room.players) p.score = 0;
    addSystemMessage(room, '🔄 Точките бяха нулирани.');
    broadcastRoomState(room);
  });

  socket.on('disconnect', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const player = room.players.find(p => p.id === currentPlayerId);
    if (!player) return;

    player.connected = false;
    const graceMs = (room.phase === 'lobby' || room.phase === 'game_over') ? 120000 : 180000;

    if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
    player.disconnectTimer = setTimeout(() => {
      if (!player.connected) {
        removePlayerFromRoom(room, player.id, `🚪 ${player.name} излезе от стаята.`);
      }
    }, graceMs);

    broadcastRoomState(room);
  });
});

server.listen(PORT, () => {
  console.log(`Traitors Люлин сървърът работи на http://localhost:${PORT}`);
});
