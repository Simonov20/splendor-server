// Splendor multiplayer relay server
// Stateless game logic — clients hold the game state, the server just relays
// updates from the active player to everyone else and enforces turn order.
//
// Run locally:    npm install && npm start
// Deploy: Render / Railway / Fly / Glitch / any host that supports Node + ws.

const { WebSocketServer } = require('ws');
const http = require('http');

const PORT = process.env.PORT || 8080;
const ROOM_IDLE_TTL_MS = 30 * 60 * 1000;     // 30 min: empty rooms get GC'd
const MAX_PLAYERS = 4;
const MAX_NAME = 24;

const rooms = new Map();

function code4() {
  const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1 to avoid confusion
  let c = '';
  for (let i = 0; i < 4; i++) c += alpha[Math.floor(Math.random() * alpha.length)];
  return c;
}

function newConnId() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function sanitize(s) {
  return String(s || '').replace(/[\x00-\x1f]/g, '').trim().slice(0, MAX_NAME);
}

// === HTTP layer (health checks + landing) =================================
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  } else if (req.url === '/' || req.url === '/status') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`Splendor multiplayer relay\nrooms: ${rooms.size}\nuptime_sec: ${Math.floor(process.uptime())}\n`);
  } else {
    res.writeHead(404); res.end();
  }
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.connId = null;
  ws.roomCode = null;
  ws.name = null;

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) {
      return safeSend(ws, { type: 'error', error: 'Невалидный JSON' });
    }
    try { handle(ws, msg); }
    catch (e) { safeSend(ws, { type: 'error', error: String(e.message || e) }); }
  });

  ws.on('close', () => onDisconnect(ws));
  ws.on('error', () => { try { ws.terminate(); } catch (_) {} });
});

// Heartbeat — drop dead sockets every 30s
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { try { ws.terminate(); } catch (_) {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  }
}, 30_000);

// GC idle empty rooms
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyConnected = room.players.some(p => p.connected);
    if (!anyConnected && now - room.lastActivity > ROOM_IDLE_TTL_MS) {
      rooms.delete(code);
    }
  }
}, 60_000);

// === Routing ==============================================================
function handle(ws, msg) {
  switch (msg.type) {
    case 'create':       return doCreate(ws, msg);
    case 'join':         return doJoin(ws, msg);
    case 'leave':        return doLeave(ws);
    case 'startGame':    return doStart(ws, msg);
    case 'updateState':  return doUpdate(ws, msg);
    case 'chat':         return doChat(ws, msg);
    case 'ping':         return safeSend(ws, { type: 'pong' });
    default:             return safeSend(ws, { type: 'error', error: 'Unknown message type' });
  }
}

function doCreate(ws, msg) {
  const name = sanitize(msg.name) || 'Игрок';
  let code; let tries = 0;
  do { code = code4(); tries++; } while (rooms.has(code) && tries < 20);
  if (rooms.has(code)) return safeSend(ws, { type: 'error', error: 'Не удалось создать комнату, попробуйте ещё раз' });

  const connId = newConnId();
  ws.connId = connId; ws.roomCode = code; ws.name = name;
  const room = {
    code,
    host: connId,
    players: [{ connId, name, connected: true, ws }],
    state: null,
    lastActivity: Date.now()
  };
  rooms.set(code, room);

  safeSend(ws, {
    type: 'joined', code, playerId: connId, isHost: true,
    players: publicPlayers(room)
  });
}

function doJoin(ws, msg) {
  const code = String(msg.code || '').toUpperCase().trim();
  const name = sanitize(msg.name) || 'Игрок';
  const room = rooms.get(code);
  if (!room) return safeSend(ws, { type: 'error', error: 'Комната не найдена' });

  room.lastActivity = Date.now();

  // Reconnect path: same name, slot already exists
  const existing = room.players.find(p => p.name === name);
  if (existing) {
    if (existing.connected) {
      return safeSend(ws, { type: 'error', error: 'Игрок с таким именем уже в комнате' });
    }
    const newId = newConnId();
    // If a game is running, remap connId inside the game state too
    if (room.state) {
      const sp = room.state.players && room.state.players.find(p => p.name === name);
      if (sp) sp.connId = newId;
    }
    existing.ws = ws;
    existing.connId = newId;
    existing.connected = true;
    ws.connId = newId; ws.roomCode = code; ws.name = name;
    safeSend(ws, {
      type: 'joined', code, playerId: newId,
      isHost: room.host === newId,
      players: publicPlayers(room),
      state: room.state
    });
    broadcast(room, { type: 'players', players: publicPlayers(room) }, ws);
    return;
  }

  if (room.state) return safeSend(ws, { type: 'error', error: 'Партия уже идёт' });
  if (room.players.length >= MAX_PLAYERS) return safeSend(ws, { type: 'error', error: 'Комната заполнена' });

  const connId = newConnId();
  ws.connId = connId; ws.roomCode = code; ws.name = name;
  room.players.push({ connId, name, connected: true, ws });
  safeSend(ws, {
    type: 'joined', code, playerId: connId, isHost: false,
    players: publicPlayers(room)
  });
  broadcast(room, { type: 'players', players: publicPlayers(room) }, ws);
}

function doLeave(ws) {
  if (!ws.roomCode) return;
  const room = rooms.get(ws.roomCode);
  if (!room) return;

  if (!room.state) {
    // pre-game: hard remove
    room.players = room.players.filter(p => p.connId !== ws.connId);
    if (room.players.length === 0) {
      rooms.delete(room.code);
    } else if (room.host === ws.connId) {
      room.host = room.players[0].connId;
      broadcast(room, { type: 'players', players: publicPlayers(room) });
    } else {
      broadcast(room, { type: 'players', players: publicPlayers(room) });
    }
  } else {
    // mid-game: just disconnect
    const p = room.players.find(p => p.connId === ws.connId);
    if (p) { p.connected = false; p.ws = null; }
    broadcast(room, { type: 'players', players: publicPlayers(room) });
  }
  ws.roomCode = null;
}

function doStart(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room) return safeSend(ws, { type: 'error', error: 'Вы не в комнате' });
  if (room.host !== ws.connId) return safeSend(ws, { type: 'error', error: 'Только хост может начать игру' });
  if (room.players.length < 2) return safeSend(ws, { type: 'error', error: 'Нужно минимум 2 игрока' });
  if (!msg.state || !Array.isArray(msg.state.players)) {
    return safeSend(ws, { type: 'error', error: 'Некорректное начальное состояние' });
  }
  room.state = msg.state;
  room.lastActivity = Date.now();
  broadcast(room, { type: 'gameStarted', state: room.state });
}

function doUpdate(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room || !room.state) return;
  const active = room.state.players[room.state.currentPlayer];
  if (!active || active.connId !== ws.connId) {
    return safeSend(ws, { type: 'error', error: 'Сейчас не ваш ход' });
  }
  if (!msg.state || !Array.isArray(msg.state.players)) {
    return safeSend(ws, { type: 'error', error: 'Некорректное состояние' });
  }
  room.state = msg.state;
  room.lastActivity = Date.now();
  broadcast(room, { type: 'stateUpdate', state: room.state }, ws);
}

function doChat(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room) return;
  const text = sanitize(msg.text).slice(0, 240);
  if (!text) return;
  broadcast(room, { type: 'chat', from: ws.name || 'Игрок', text, ts: Date.now() });
}

function onDisconnect(ws) {
  if (!ws.roomCode) return;
  const room = rooms.get(ws.roomCode);
  if (!room) return;
  const p = room.players.find(p => p.connId === ws.connId);
  if (p) { p.connected = false; p.ws = null; }
  // If pre-game host left, hand over
  if (!room.state && room.host === ws.connId) {
    const next = room.players.find(p => p.connected);
    if (next) room.host = next.connId;
  }
  broadcast(room, { type: 'players', players: publicPlayers(room) });
}

// === Helpers ==============================================================
function publicPlayers(room) {
  return room.players.map(p => ({
    connId: p.connId, name: p.name, connected: p.connected,
    isHost: p.connId === room.host
  }));
}

function broadcast(room, msg, except = null) {
  const data = JSON.stringify(msg);
  for (const p of room.players) {
    if (!p.ws || p.ws === except || p.ws.readyState !== 1) continue;
    try { p.ws.send(data); } catch (_) {}
  }
}

function safeSend(ws, msg) {
  if (!ws || ws.readyState !== 1) return;
  try { ws.send(JSON.stringify(msg)); } catch (_) {}
}

server.listen(PORT, () => {
  console.log(`Splendor relay listening on :${PORT}`);
});
