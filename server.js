const crypto = require('crypto');
const { createHash, randomBytes, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { extname, resolve, sep } = require('node:path');
const { Pool } = require('pg');
const { WebSocket, WebSocketServer } = require('ws');

const scrypt = promisify(scryptCallback);
const PORT = Number(process.env.PORT || 4173);
const ROOT = __dirname;
const MAX_PLAYERS = 10;
const QUEUE_DELAY_MS = 30_000;
const MATCH_LIMITS = { showdown: 10, brawlball: 6, heist: 6 };
const PUBLIC_FILES = new Set(['/index.html', '/online-client.js', '/three.min.js']);
const SESSION_DAYS = 30;
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

const schema = `
CREATE TABLE IF NOT EXISTS players (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  nickname_key TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  friend_code TEXT UNIQUE,
  progress JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE players ADD COLUMN IF NOT EXISTS friend_code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS players_friend_code_idx ON players(friend_code);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_player_id_idx ON sessions(player_id);
CREATE TABLE IF NOT EXISTS clubs (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  invite_code TEXT NOT NULL UNIQUE,
  owner_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS club_members (
  club_id BIGINT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  player_id BIGINT NOT NULL UNIQUE REFERENCES players(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (club_id, player_id)
);
CREATE INDEX IF NOT EXISTS club_members_player_id_idx ON club_members(player_id);
CREATE TABLE IF NOT EXISTS friendships (
  player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  friend_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (player_id < friend_id),
  PRIMARY KEY (player_id, friend_id)
);
CREATE TABLE IF NOT EXISTS match_history (
  id BIGSERIAL PRIMARY KEY,
  player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('showdown', 'brawlball', 'heist')),
  brawler TEXT NOT NULL,
  result TEXT NOT NULL,
  trophy_delta INTEGER NOT NULL,
  trophy_total INTEGER NOT NULL CHECK (trophy_total >= 0),
  played_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS match_history_player_date_idx ON match_history(player_id, played_at DESC);
`;

function apiError(status, message) {
  return Object.assign(new Error(message), { status });
}

function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function cleanProgress(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw apiError(400, 'Invalid progress data');
  }
  const result = {};
  const boundedInteger = (v, max) => Number.isSafeInteger(v) && v >= 0 ? Math.min(v, max) : 0;
  for (const key of ['tr', 'coins', 'gems', 'xp', 'tokens', 'pp', 'keys', 'starKeys']) {
    result[key] = boundedInteger(value[key], 1_000_000_000);
  }
  for (const key of ['tb', 'claimed', 'own', 'got', 'levels']) {
    const source = value[key];
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      result[key] = {};
      continue;
    }
    result[key] = Object.fromEntries(
      Object.entries(source).slice(0, 100).map(([name, v]) => [
        cleanText(name, 32),
        key === 'tb' ? boundedInteger(v, 1_000_000)
          : key === 'levels' ? Math.min(9, Math.max(1, boundedInteger(v, 9)))
            : Boolean(v)
      ]).filter(([name]) => name)
    );
  }
  result.tr = Math.max(result.tr, Object.values(result.tb).reduce((total, trophies) => total + trophies, 0));
  return result;
}

function safeUser(row, club = null) {
  const progress = row.progress || {};
  const trophies = Object.values(progress.tb || {}).reduce((total, value) =>
    total + (Number.isSafeInteger(value) && value > 0 ? value : 0), 0);
  return {
    id: String(row.id),
    email: row.email,
    nickname: row.nickname,
    progress: { ...progress, tr: Math.max(Number.isSafeInteger(progress.tr) ? progress.tr : 0, trophies) },
    club
  };
}

async function passwordHash(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `${salt.toString('base64url')}.${key.toString('base64url')}`;
}

async function verifyPassword(password, encoded) {
  const [saltPart, keyPart] = encoded.split('.');
  if (!saltPart || !keyPart) return false;
  const salt = Buffer.from(saltPart, 'base64url');
  const expected = Buffer.from(keyPart, 'base64url');
  const actual = await scrypt(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(body);
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > 16_384) throw apiError(413, 'Request is too large');
  }
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    throw apiError(400, 'Invalid JSON');
  }
}

function createApplication({ pool, staticRoot = ROOT, queueDelayMs = QUEUE_DELAY_MS } = {}) {
  const queue = [];
  const queueTimers = new Map();
  const sockets = new Map();
  const socketUsers = new WeakMap();
  const matches = new Map();
  const rateLimits = new Map();
  let nextMatchId = 1;

  const isRateLimited = (key, limit, windowMs) => {
    const now = Date.now();
    const entry = rateLimits.get(key);
    if (!entry || entry.until <= now) {
      rateLimits.set(key, { count: 1, until: now + windowMs });
      return false;
    }
    entry.count += 1;
    return entry.count > limit;
  };

  async function getPlayer(req) {
    const authorization = req.headers.authorization || '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!token || token.length > 200) throw apiError(401, 'Please sign in');
    const { rows } = await pool.query(
      `SELECT p.*, c.id AS club_id, c.name AS club_name, c.invite_code AS club_code
       FROM sessions s JOIN players p ON p.id = s.player_id
       LEFT JOIN club_members cm ON cm.player_id = p.id
       LEFT JOIN clubs c ON c.id = cm.club_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
      [hashToken(token)]
    );
    if (!rows[0]) throw apiError(401, 'Session expired; please sign in again');
    const row = rows[0];
    return {
      row,
      user: safeUser(row, row.club_id ? {
        id: String(row.club_id),
        name: row.club_name,
        inviteCode: row.club_code
      } : null)
    };
  }

  async function ensureFriendCode(row) {
    if (row.friend_code) return row.friend_code;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = randomBytes(4).toString('hex').toUpperCase();
      try {
        const { rows } = await pool.query(
          'UPDATE players SET friend_code = $1 WHERE id = $2 AND friend_code IS NULL RETURNING friend_code',
          [code, row.id]
        );
        if (rows[0]) {
          row.friend_code = rows[0].friend_code;
          return row.friend_code;
        }
        const existing = await pool.query('SELECT friend_code FROM players WHERE id = $1', [row.id]);
        if (existing.rows[0]?.friend_code) {
          row.friend_code = existing.rows[0].friend_code;
          return row.friend_code;
        }
      } catch (error) {
        if (error.code !== '23505') throw error;
      }
    }
    throw new Error('Could not generate a unique friend code');
  }

  async function issueSession(playerId) {
    const token = randomBytes(32).toString('base64url');
    await pool.query(
      'INSERT INTO sessions(token_hash, player_id, expires_at) VALUES($1, $2, NOW() + ($3 * INTERVAL \'1 day\'))',
      [hashToken(token), playerId, SESSION_DAYS]
    );
    return token;
  }

  function write(socket, data) {
    if (socket.readyState === WebSocket.OPEN) {
      if (data.type === 'player_state' && socket.bufferedAmount > 32_768) return;
      socket.send(JSON.stringify(data));
    }
  }

  function sendUser(userId, data) {
    for (const socket of sockets.get(String(userId)) || []) write(socket, data);
  }

  function playerIsConnected(userId) {
    return (sockets.get(String(userId)) || new Set()).size > 0;
  }

  function broadcastMatch(match, exceptId, data) {
    for (const member of match.players) {
      if (!member.bot && String(member.id) !== String(exceptId)) sendUser(member.id, data);
    }
  }

  const rooms = new Map();
  const MODES = ['brawlball', 'heist'];
  const BRAWLERS = ['Rusty', 'Dotty', 'Blaze', 'Aegis', 'Mistral', 'Volta', 'Thorn'];
  const roomOf = id => [...rooms.values()].find(room => room.members.some(m => m.id === String(id)));
  const roomSend = (room, data) => room.members.forEach(m => sendUser(m.id, data));
  const roomUpdate = room => roomSend(room, { type: 'room_state', room });

  function leaveRoom(id) {
    const room = roomOf(id);
    if (!room) return;
    room.members = room.members.filter(m => m.id !== String(id));
    if (room.members.length) roomUpdate(room);
    else rooms.delete(room.code);
  }

  function handleRoom(user, message, fail) {
    const id = String(user.id);
    if (message.type === 'room_leave') return leaveRoom(id);
    const brawler = BRAWLERS.includes(message.brawler) ? message.brawler : 'Rusty';
    let room = roomOf(id);
    if (message.type === 'room_create' || message.type === 'room_join') {
      if (room || queue.some(item => String(item.id) === id) ||
          [...matches.values()].some(match => match.players.some(p => String(p.id) === id && !p.left))) {
        return fail('You are already in a room, queue or match');
      }
      const member = { id, nickname: user.nickname, brawler, ready: false };
      if (message.type === 'room_create') {
        let code;
        do code = crypto.randomBytes(3).toString('hex').slice(0, 4).toUpperCase(); while (rooms.has(code));
        room = { code, mode: MODES.includes(message.mode) ? message.mode : 'brawlball', members: [member] };
        rooms.set(code, room);
      } else {
        room = rooms.get(String(message.code || '').trim().toUpperCase());
        if (!room || room.members.length >= 3) return fail('Room not found or full');
        room.members.push(member);
      }
      return roomUpdate(room);
    }
    if (!room) return;
    const me = room.members.find(m => m.id === id);
    if (message.type === 'room_chat') {
      const text = String(message.text || '').trim().slice(0, 120);
      if (text) roomSend(room, { type: 'room_chat', nickname: user.nickname, text });
      return;
    }
    if (message.type === 'room_ready') Object.assign(me, { ready: Boolean(message.ready), brawler });
    if (message.type === 'room_mode' && room.members[0] === me && MODES.includes(message.mode)) {
      room.mode = message.mode;
      room.members.forEach(m => { m.ready = false; });
    }
    if (room.members.every(m => m.ready)) {
      rooms.delete(room.code);
      // the whole room enters matchmaking as one party, so it stays on one team
      joinQueue(room.members.map(m => ({ id: m.id, nickname: m.nickname, brawler: m.brawler, mode: room.mode, party: room.code })));
    } else roomUpdate(room);
  }

  function joinQueue(entries) {
    const { mode } = entries[0];
    queue.push(...entries);
    let timer = queueTimers.get(mode);
    if (!timer) {
      timer = setTimeout(() => startNextQueue(mode), queueDelayMs);
      timer.startedAt = Date.now();
      queueTimers.set(mode, timer);
    }
    const limit = MATCH_LIMITS[mode] || MAX_PLAYERS;
    const waiting = queue.filter(item => item.mode === mode);
    const status = {
      type: 'queue_status',
      players: Math.min(waiting.length, limit),
      maxPlayers: limit,
      seconds: Math.max(0, Math.ceil((timer.startedAt + queueDelayMs - Date.now()) / 1000))
    };
    for (const item of waiting) sendUser(item.id, status);
  }

  function startNextQueue(mode) {
    queueTimers.delete(mode);
    if (!queue.some(item => item.mode === mode)) return;
    const limit = MATCH_LIMITS[mode] || MAX_PLAYERS;
    const groups = new Map();
    for (const item of queue.filter(entry => entry.mode === mode)) {
      const key = item.party || `solo-${item.id}`;
      groups.set(key, [...(groups.get(key) || []), item]);
    }
    const size = mode === 'showdown' ? limit : limit / 2;
    const teams = Array.from({ length: limit / size }, () => []);
    for (const group of groups.values()) teams.find(team => team.length + group.length <= size)?.push(...group);
    const eligible = teams.flat();
    // empty seats (null) become bots and keep each party inside its own team
    const seats = teams.flatMap(team => Array.from({ length: size }, (_, i) => team[i] || null));
    const selected = new Set(eligible.map(item => String(item.id)));
    for (let i = queue.length - 1; i >= 0; i--) {
      if (selected.has(String(queue[i].id))) queue.splice(i, 1);
    }
    createMatch(mode, seats);
  }

  function createMatch(mode, eligible) {
    const limit = MATCH_LIMITS[mode] || MAX_PLAYERS;
    const active = eligible.filter(item => item && playerIsConnected(item.id));
    if (active.length) {
      const matchId = String(nextMatchId++);
      const players = Array.from({ length: limit }, (_, slot) => {
        const item = eligible[slot];
        if (active.includes(item)) return { id: String(item.id), nickname: item.nickname, brawler: item.brawler, slot, bot: false };
        return {
          id: `bot-${matchId}-${slot}`,
          nickname: ['Max', 'Luna', 'Ziggy', 'Nova', 'Pepper', 'Rex', 'Kira', 'Bolt', 'Zed'][slot % 9],
          brawler: slot % 2 ? 'Rusty' : 'Dotty',
          slot,
          bot: true
        };
      });
      const match = { id: matchId, mode, players, createdAt: Date.now() };
      matches.set(matchId, match);
      for (const member of active) {
        sendUser(member.id, { type: 'match_found', match });
      }
      const cleanup = setTimeout(() => matches.delete(matchId), 10 * 60_000);
      cleanup.unref?.();
    }
    if (queue.some(item => item.mode === mode)) {
      const timer = setTimeout(() => startNextQueue(mode), queueDelayMs);
      timer.startedAt = Date.now();
      queueTimers.set(mode, timer);
      for (const item of queue.filter(entry => entry.mode === mode)) sendUser(item.id, {
        type: 'queue_status',
        players: Math.min(queue.filter(entry => entry.mode === mode).length, limit),
        maxPlayers: limit,
        seconds: Math.ceil(queueDelayMs / 1000)
      });
    }
  }

  async function handleApi(req, res, url) {
    const path = url.pathname;
    if (req.method === 'GET' && path === '/api/health') {
      try {
        await pool.query('SELECT 1');
        return sendJson(res, 200, { ok: true });
      } catch {
        return sendJson(res, 503, { ok: false, error: 'Database unavailable' });
      }
    }
    if (req.method === 'GET' && path === '/api/leaderboard') {
      const { rows } = await pool.query(
        `SELECT id, nickname,
           GREATEST(
             COALESCE((progress->>'tr')::BIGINT, 0),
             COALESCE((
               SELECT SUM(value::BIGINT)
               FROM jsonb_each_text(COALESCE(progress->'tb', '{}'::jsonb))
             ), 0)
           ) AS trophies
         FROM players
         ORDER BY trophies DESC, nickname ASC
         LIMIT 100`
      );
      return sendJson(res, 200, {
        players: rows.map((player, index) => ({
          rank: index + 1,
          nickname: player.nickname,
          trophies: Number(player.trophies) || 0
        }))
      });
    }
    if (req.method === 'POST' && ['/api/auth/register', '/api/auth/login'].includes(path)) {
      const ip = req.socket.remoteAddress || 'unknown';
      if (isRateLimited(`auth:${ip}`, 12, 60_000)) throw apiError(429, 'Too many sign-in attempts; try again later');
      const body = await readJson(req);
      const email = cleanText(body.email, 254).toLowerCase();
      const password = typeof body.password === 'string' ? body.password : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw apiError(400, 'Enter a valid email address');
      if (password.length < 10 || password.length > 128) throw apiError(400, 'Password must be 10–128 characters');
      let row;
      if (path.endsWith('/register')) {
        const nickname = cleanText(body.nickname, 20);
        if (nickname.length < 3 || !/^[\p{L}\p{N}_ -]+$/u.test(nickname)) {
          throw apiError(400, 'Nickname must be 3–20 letters, numbers, spaces, _ or -');
        }
        try {
          const result = await pool.query(
            'INSERT INTO players(email, nickname, nickname_key, password_hash) VALUES($1, $2, $3, $4) RETURNING *',
            [email, nickname, nickname.toLowerCase(), await passwordHash(password)]
          );
          row = result.rows[0];
        } catch (error) {
          if (error.code === '23505') throw apiError(409, 'That email or nickname is already in use');
          throw error;
        }
      } else {
        const result = await pool.query('SELECT * FROM players WHERE email = $1', [email]);
        row = result.rows[0];
        if (!row || !(await verifyPassword(password, row.password_hash))) {
          throw apiError(401, 'Email or password is incorrect');
        }
      }
      const token = await issueSession(row.id);
      return sendJson(res, 200, { token, user: safeUser(row) });
    }

    const { row, user } = await getPlayer(req);
    if (req.method === 'GET' && path === '/api/me') {
      return sendJson(res, 200, { user });
    }
    if (req.method === 'PATCH' && path === '/api/profile') {
      const body = await readJson(req);
      const nickname = cleanText(body.nickname, 20);
      if (nickname.length < 3 || !/^[\p{L}\p{N}_ -]+$/u.test(nickname)) {
        throw apiError(400, 'Nickname must be 3–20 letters, numbers, spaces, _ or -');
      }
      try {
        const result = await pool.query(
          'UPDATE players SET nickname = $1, nickname_key = $2 WHERE id = $3 RETURNING *',
          [nickname, nickname.toLowerCase(), row.id]
        );
        return sendJson(res, 200, { user: safeUser(result.rows[0], user.club) });
      } catch (error) {
        if (error.code === '23505') throw apiError(409, 'That nickname is already in use');
        throw error;
      }
    }
    if (req.method === 'PUT' && path === '/api/progress') {
      const progress = cleanProgress((await readJson(req)).progress);
      const result = await pool.query(
        'UPDATE players SET progress = $1::jsonb WHERE id = $2 RETURNING progress',
        [JSON.stringify(progress), row.id]
      );
      return sendJson(res, 200, { progress: result.rows[0].progress });
    }
    if (req.method === 'GET' && path === '/api/battles') {
      const { rows } = await pool.query(
        `SELECT id, mode, brawler, result, trophy_delta, trophy_total, played_at
         FROM match_history WHERE player_id = $1
         ORDER BY played_at DESC, id DESC LIMIT 20`,
        [row.id]
      );
      return sendJson(res, 200, { matches: rows.map(match => ({
        id: String(match.id),
        mode: match.mode,
        brawler: match.brawler,
        result: match.result,
        trophyDelta: match.trophy_delta,
        trophyTotal: match.trophy_total,
        playedAt: match.played_at
      })) });
    }
    if (req.method === 'POST' && path === '/api/battles') {
      const body = await readJson(req);
      const modes = ['showdown', 'brawlball', 'heist'];
      const brawlers = ['Rusty', 'Dotty', 'Blaze', 'Aegis', 'Mistral', 'Volta', 'Thorn'];
      const mode = modes.includes(body.mode) ? body.mode : null;
      const brawler = brawlers.includes(body.brawler) ? body.brawler : null;
      const result = cleanText(body.result, 24);
      const trophyDelta = Number(body.trophyDelta);
      const trophyTotal = Number(body.trophyTotal);
      if (!mode || !brawler || !['Victory', 'Defeat', 'Draw', 'Rank 1', 'Rank 2', 'Rank 3', 'Rank 4', 'Rank 5', 'Rank 6', 'Rank 7', 'Rank 8', 'Rank 9', 'Rank 10'].includes(result) ||
          !Number.isSafeInteger(trophyDelta) || trophyDelta < -1_000_000 || trophyDelta > 1_000_000 ||
          !Number.isSafeInteger(trophyTotal) || trophyTotal < 0 || trophyTotal > 1_000_000) {
        throw apiError(400, 'Invalid match result');
      }
      const { rows } = await pool.query(
        `INSERT INTO match_history(player_id, mode, brawler, result, trophy_delta, trophy_total)
         VALUES($1, $2, $3, $4, $5, $6)
         RETURNING id, mode, brawler, result, trophy_delta, trophy_total, played_at`,
        [row.id, mode, brawler, result, trophyDelta, trophyTotal]
      );
      return sendJson(res, 201, { match: {
        id: String(rows[0].id),
        mode: rows[0].mode,
        brawler: rows[0].brawler,
        result: rows[0].result,
        trophyDelta: rows[0].trophy_delta,
        trophyTotal: rows[0].trophy_total,
        playedAt: rows[0].played_at
      } });
    }
    if (req.method === 'GET' && path === '/api/friends') {
      const friendCode = await ensureFriendCode(row);
      const { rows } = await pool.query(
        `SELECT p.id, p.nickname, p.friend_code
         FROM friendships f
         JOIN players p ON p.id = CASE WHEN f.player_id = $1 THEN f.friend_id ELSE f.player_id END
         WHERE f.player_id = $1 OR f.friend_id = $1
         ORDER BY p.nickname`,
        [row.id]
      );
      return sendJson(res, 200, {
        friendCode,
        friends: rows.map(friend => ({
          id: String(friend.id),
          nickname: friend.nickname,
          online: playerIsConnected(friend.id)
        }))
      });
    }
    if (req.method === 'POST' && path === '/api/friends') {
      if (isRateLimited(`friend-add:${row.id}`, 20, 60_000)) {
        throw apiError(429, 'Too many friend attempts; try again later');
      }
      const code = cleanText((await readJson(req)).code, 8).toUpperCase();
      if (!/^[A-F0-9]{8}$/.test(code)) throw apiError(400, 'Enter an 8-character friend code');
      const { rows } = await pool.query('SELECT id FROM players WHERE friend_code = $1', [code]);
      if (!rows[0]) throw apiError(404, 'Friend code not found');
      if (String(rows[0].id) === String(row.id)) throw apiError(400, 'That is your own friend code');
      await pool.query(
        `INSERT INTO friendships(player_id, friend_id)
         VALUES(LEAST($1::bigint, $2::bigint), GREATEST($1::bigint, $2::bigint))
         ON CONFLICT DO NOTHING`,
        [row.id, rows[0].id]
      );
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'GET' && path === '/api/club') {
      if (!user.club) return sendJson(res, 200, { club: null });
      const { rows } = await pool.query(
        `SELECT p.id, p.nickname, cm.joined_at
         FROM club_members cm JOIN players p ON p.id = cm.player_id
         WHERE cm.club_id = $1 ORDER BY cm.joined_at LIMIT 100`,
        [user.club.id]
      );
      return sendJson(res, 200, {
        club: {
          ...user.club,
          members: rows.map(member => ({
            id: String(member.id),
            nickname: member.nickname,
            online: playerIsConnected(member.id)
          }))
        }
      });
    }
    if (req.method === 'POST' && path === '/api/clubs') {
      if (user.club) throw apiError(409, 'Leave your current club before creating another');
      const name = cleanText((await readJson(req)).name, 24);
      if (name.length < 3 || !/^[\p{L}\p{N}_ -]+$/u.test(name)) {
        throw apiError(400, 'Club name must be 3–24 letters, numbers, spaces, _ or -');
      }
      const inviteCode = randomBytes(4).toString('hex').toUpperCase();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(
          'INSERT INTO clubs(name, invite_code, owner_id) VALUES($1, $2, $3) RETURNING *',
          [name, inviteCode, row.id]
        );
        await client.query('INSERT INTO club_members(club_id, player_id) VALUES($1, $2)', [result.rows[0].id, row.id]);
        await client.query('COMMIT');
        return sendJson(res, 201, {
          club: { id: String(result.rows[0].id), name, inviteCode, members: [{ id: String(row.id), nickname: row.nickname, online: true }] }
        });
      } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') throw apiError(409, 'Club name is already in use');
        throw error;
      } finally {
        client.release();
      }
    }
    if (req.method === 'POST' && path === '/api/clubs/join') {
      if (user.club) throw apiError(409, 'Leave your current club before joining another');
      const inviteCode = cleanText((await readJson(req)).inviteCode, 12).toUpperCase();
      const result = await pool.query('SELECT id FROM clubs WHERE invite_code = $1', [inviteCode]);
      if (!result.rows[0]) throw apiError(404, 'Club invite code not found');
      try {
        await pool.query('INSERT INTO club_members(club_id, player_id) VALUES($1, $2)', [result.rows[0].id, row.id]);
      } catch (error) {
        if (error.code === '23505') throw apiError(409, 'You are already in a club');
        throw error;
      }
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'DELETE' && path === '/api/clubs/membership') {
      await pool.query('DELETE FROM club_members WHERE player_id = $1', [row.id]);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && path === '/api/auth/logout') {
      const token = (req.headers.authorization || '').slice(7);
      await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
      for (const socket of sockets.get(String(row.id)) || []) socket.close(4001, 'Signed out');
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Not found' });
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      const requestedPath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!PUBLIC_FILES.has(requestedPath)) throw apiError(404, 'Not found');
      const file = resolve(staticRoot, `.${requestedPath}`);
      if (file !== staticRoot && !file.startsWith(`${staticRoot}${sep}`)) throw apiError(403, 'Forbidden');
      const data = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME_TYPES[extname(file)] || 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin'
      });
      return res.end(data);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
      if (status === 500) console.error(error);
      return sendJson(res, status, { error: status === 500 ? 'Server error' : error.message });
    }
  }

  const server = createServer(handleRequest);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16_384 });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname !== '/realtime') return socket.destroy();
    const origin = req.headers.origin;
    const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
    if (origin && allowedOrigins.length && !allowedOrigins.includes(origin)) return socket.destroy();
    if (origin && !allowedOrigins.length && process.env.NODE_ENV === 'production') {
      try {
        if (new URL(origin).host !== req.headers.host) return socket.destroy();
      } catch {
        return socket.destroy();
      }
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });

  wss.on('connection', socket => {
    let user = null;
    let lastStateAt = 0;
    let actionWindow = Date.now();
    let actionsInWindow = 0;
    const authTimer = setTimeout(() => socket.close(4001, 'Sign in required'), 5000);
    socket.on('message', async raw => {
      if (raw.length > 16_384) return socket.close(1009, 'Message too large');
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return socket.close(1007, 'Invalid JSON');
      }
      if (!user) {
        if (message.type !== 'auth' || typeof message.token !== 'string' || message.token.length > 200) {
          return socket.close(4001, 'Sign in required');
        }
        try {
          const { rows } = await pool.query(
            `SELECT p.id, p.nickname, p.progress, c.id AS club_id
             FROM sessions s JOIN players p ON p.id = s.player_id
             LEFT JOIN club_members cm ON cm.player_id = p.id
             LEFT JOIN clubs c ON c.id = cm.club_id
             WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
            [hashToken(message.token)]
          );
          if (!rows[0]) return socket.close(4001, 'Session expired');
          user = rows[0];
          clearTimeout(authTimer);
          socketUsers.set(socket, user);
          if (!sockets.has(String(user.id))) sockets.set(String(user.id), new Set());
          sockets.get(String(user.id)).add(socket);
          write(socket, { type: 'ready', userId: String(user.id) });
          return;
        } catch (error) {
          console.error(error);
          return socket.close(1011, 'Authentication failed');
        }
      }
      if (!message || typeof message.type !== 'string') return;
      if (message.type.startsWith('room_')) {
        return handleRoom(user, message, text => write(socket, { type: 'error', message: text }));
      }
      if (message.type === 'queue_join') {
        leaveRoom(user.id);
        if (queue.some(item => String(item.id) === String(user.id)) ||
            [...matches.values()].some(match => match.players.some(player => String(player.id) === String(user.id)))) {
          return write(socket, { type: 'error', message: 'You are already queued or in a match' });
        }
        const mode = ['showdown', 'brawlball', 'heist'].includes(message.mode) ? message.mode : 'showdown';
        const brawler = ['Rusty', 'Dotty', 'Blaze', 'Aegis', 'Mistral', 'Volta', 'Thorn'].includes(message.brawler)
          ? message.brawler
          : 'Rusty';
        joinQueue([{ id: String(user.id), nickname: user.nickname, mode, brawler }]);
        return;
      }
      if (message.type === 'queue_cancel') {
        const index = queue.findIndex(item => String(item.id) === String(user.id));
        if (index >= 0) {
          const removed = queue[index];
          // cancelling takes the whole party out of the queue
          for (let i = queue.length - 1; i >= 0; i--) {
            if (queue[i] !== removed && (!removed.party || queue[i].party !== removed.party)) continue;
            const [gone] = queue.splice(i, 1);
            if (gone !== removed) sendUser(gone.id, { type: 'queue_cancelled' });
          }
          if (!queue.some(item => item.mode === removed.mode)) {
            clearTimeout(queueTimers.get(removed.mode));
            queueTimers.delete(removed.mode);
          }
        }
        write(socket, { type: 'queue_cancelled' });
        return;
      }
      if (message.type === 'player_state') {
        const now = Date.now();
        if (now - lastStateAt < 40) return;
        lastStateAt = now;
        const match = [...matches.values()].find(item => item.players.some(player => String(player.id) === String(user.id)));
        if (!match) return;
        const state = message.state || {};
        const x = Number(state.x), y = Number(state.y), hp = Number(state.hp);
        if (![x, y, hp].every(Number.isFinite)) return;
        const member = match.players.find(player => String(player.id) === String(user.id));
        const baseHealth = { Rusty: 5200, Dotty: 3600, Blaze: 4400, Aegis: 6800, Mistral: 4000, Volta: 4200, Thorn: 5800 }[member?.brawler] || 5200;
        const level = Math.max(1, Math.min(9, Math.floor(Number(state.level) || 1)));
        const cubes = Math.max(0, Math.min(100, Number(state.cubes) || 0));
        const max = Math.min(100_000, Math.round(baseHealth * (1 + (level - 1) * 0.05) + 400 * cubes));
        const safeState = {
          userId: String(user.id),
          x: Math.max(20, Math.min(2860, x)),
          y: Math.max(20, Math.min(2860, y)),
          hp: Math.max(0, Math.min(max, hp)),
          max,
          level,
          ammo: Math.max(0, Math.min(3, Number(state.ammo) || 0)),
          cubes,
          sup: Math.max(0, Math.min(1, Number(state.sup) || 0)),
          face: Number(state.face) < 0 ? -1 : 1,
          ang: Number.isFinite(Number(state.ang)) ? Number(state.ang) : 0
        };
        broadcastMatch(match, user.id, { type: 'player_state', state: safeState });
        return;
      }
      if (message.type === 'player_action' &&
          ['shoot', 'super', 'kick'].includes(message.action) && Number.isFinite(message.angle)) {
        const now = Date.now();
        if (now - actionWindow >= 1000) {
          actionWindow = now;
          actionsInWindow = 0;
        }
        if (++actionsInWindow > 15) return;
        const match = [...matches.values()].find(item => item.players.some(player => String(player.id) === String(user.id)));
        if (match) broadcastMatch(match, user.id, {
          type: 'player_action',
          userId: String(user.id),
          action: message.action,
          angle: Math.max(-Math.PI, Math.min(Math.PI, message.angle))
        });
        return;
      }
      if (message.type === 'match_state') {
        // only the host (first human still in the match) may describe the shared world
        const match = [...matches.values()].find(entry => entry.players.some(p => String(p.id) === String(user.id)));
        const host = match?.players.find(p => !p.bot && !p.left);
        if (String(host?.id) === String(user.id) && message.state && typeof message.state === 'object') {
          broadcastMatch(match, user.id, { type: 'match_state', state: message.state });
        }
        return;
      }
      if (message.type === 'match_leave') {
        for (const [matchId, match] of matches) {
          if (match.players.some(player => String(player.id) === String(user.id))) {
            match.players = match.players.filter(player => String(player.id) !== String(user.id));
            broadcastMatch(match, user.id, { type: 'player_left', userId: String(user.id) });
            if (!match.players.some(player => !player.bot)) matches.delete(matchId);
            break;
          }
        }
        return;
      }
      if (message.type === 'club_chat') {
        const text = cleanText(message.text, 240);
        if (!text || !user.club_id) return;
        try {
          const { rows } = await pool.query(
            `SELECT p.nickname FROM club_members cm JOIN players p ON p.id = cm.player_id
             WHERE cm.club_id = $1 AND cm.player_id = $2`,
            [user.club_id, user.id]
          );
          if (!rows[0]) return;
          const chatMessage = { type: 'club_chat', nickname: rows[0].nickname, text, at: new Date().toISOString() };
          const { rows: recipients } = await pool.query('SELECT player_id FROM club_members WHERE club_id = $1', [user.club_id]);
          for (const recipient of recipients) sendUser(recipient.player_id, chatMessage);
        } catch (error) {
          console.error('Club chat failed:', error.message);
          write(socket, { type: 'error', message: 'Could not send club message' });
        }
      }
    });
    socket.on('close', () => {
      clearTimeout(authTimer);
      if (!user) return;
      const userSockets = sockets.get(String(user.id));
      userSockets?.delete(socket);
      if (userSockets?.size) return;
      sockets.delete(String(user.id));
      leaveRoom(user.id);
      for (const match of matches.values()) {
        const player = match.players.find(entry => String(entry.id) === String(user.id));
        if (!player || player.left) continue;
        player.left = true;
        broadcastMatch(match, user.id, { type: 'player_left', userId: String(user.id) });
      }
    });
    socket.on('error', error => console.error('WebSocket error:', error.message));
  });

  async function initialize() {
    if (!pool) throw new Error('DATABASE_URL is required');
    await pool.query(schema);
    await pool.query('DELETE FROM sessions WHERE expires_at <= NOW()');
  }

  return { server, initialize, queue, matches, close: () => new Promise(resolveClose => {
    for (const timer of queueTimers.values()) clearTimeout(timer);
    queueTimers.clear();
    for (const socket of wss.clients) socket.close();
    server.close(resolveClose);
  }) };
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required; configure PostgreSQL before starting the server');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production'
      ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' }
      : undefined,
    max: 10
  });
  const app = createApplication({ pool });
  await app.initialize();
  app.server.listen(PORT, '0.0.0.0', () => console.log(`Project Zero listening on ${PORT}`));
  const stop = async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = {
  createApplication,
  cleanProgress,
  passwordHash,
  verifyPassword,
  MAX_PLAYERS,
  MATCH_LIMITS,
  QUEUE_DELAY_MS
};
