const assert = require('node:assert/strict');
const { once } = require('node:events');
const { after, test } = require('node:test');
const { WebSocket } = require('ws');
const {
  cleanProgress,
  createApplication,
  passwordHash,
  verifyPassword,
  QUEUE_DELAY_MS
} = require('../server');

class MemoryPool {
  constructor() {
    this.players = [];
    this.sessions = new Map();
    this.clubs = [];
    this.friendships = [];
    this.matches = [];
    this.members = new Map();
    this.nextPlayerId = 1;
    this.nextClubId = 1;
    this.nextMatchId = 1;
  }

  async connect() {
    return { query: this.query.bind(this), release() {} };
  }

  async query(sql, values = []) {
    const statement = sql.replace(/\s+/g, ' ').trim();
    if (statement.startsWith('CREATE TABLE') || statement.startsWith('CREATE INDEX') ||
        statement.startsWith('ALTER TABLE') ||
        statement === 'SELECT 1' || ['BEGIN', 'COMMIT', 'ROLLBACK'].includes(statement)) {
      return { rows: [] };
    }
    if (statement.startsWith('INSERT INTO players')) {
      const [email, nickname, nickname_key, password_hash] = values;
      if (this.players.some(player => player.email === email || player.nickname_key === nickname_key)) {
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      }
      const row = { id: this.nextPlayerId++, email, nickname, nickname_key, password_hash, friend_code: null, progress: {} };
      this.players.push(row);
      return { rows: [row] };
    }
    if (statement.startsWith('INSERT INTO sessions')) {
      this.sessions.set(values[0], { player_id: values[1] });
      return { rows: [] };
    }
    if (statement.startsWith('SELECT * FROM players WHERE email')) {
      return { rows: this.players.filter(player => player.email === values[0]) };
    }
    if (statement.startsWith('SELECT id, nickname, GREATEST(')) {
      const players = this.players.map(player => ({
        id: player.id,
        nickname: player.nickname,
        trophies: Math.max(player.progress.tr || 0, Object.values(player.progress.tb || {}).reduce((sum, value) => sum + value, 0))
      })).sort((a, b) => b.trophies - a.trophies || a.nickname.localeCompare(b.nickname)).slice(0, 100);
      return { rows: players };
    }
    if (statement.includes('FROM sessions s JOIN players p')) {
      const session = this.sessions.get(values[0]);
      const player = this.players.find(entry => entry.id === session?.player_id);
      if (!player) return { rows: [] };
      const membership = [...this.members].find(([, playerIds]) => playerIds.has(player.id));
      const club = this.clubs.find(entry => entry.id === membership?.[0]);
      return { rows: [{
        ...player,
        club_id: club?.id || null,
        club_name: club?.name || null,
        club_code: club?.invite_code || null
      }] };
    }
    if (statement.startsWith('UPDATE players SET nickname')) {
      const [nickname, nicknameKey, id] = values;
      if (this.players.some(player => player.id !== id && player.nickname_key === nicknameKey)) {
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      }
      const player = this.players.find(entry => entry.id === id);
      Object.assign(player, { nickname, nickname_key: nicknameKey });
      return { rows: [player] };
    }
    if (statement.startsWith('UPDATE players SET friend_code')) {
      const [friendCode, id] = values;
      const player = this.players.find(entry => entry.id === id);
      if (this.players.some(entry => entry.friend_code === friendCode)) {
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      }
      if (!player.friend_code) player.friend_code = friendCode;
      return { rows: player.friend_code === friendCode ? [{ friend_code: player.friend_code }] : [] };
    }
    if (statement.startsWith('SELECT friend_code FROM players WHERE id')) {
      const player = this.players.find(entry => entry.id === values[0]);
      return { rows: player ? [{ friend_code: player.friend_code }] : [] };
    }
    if (statement.startsWith('SELECT id FROM players WHERE friend_code')) {
      const player = this.players.find(entry => entry.friend_code === values[0]);
      return { rows: player ? [{ id: player.id }] : [] };
    }
    if (statement.startsWith('SELECT p.id, p.nickname, p.friend_code FROM friendships')) {
      const playerId = Number(values[0]);
      const friends = this.friendships
        .filter(([first, second]) => first === playerId || second === playerId)
        .map(([first, second]) => this.players.find(player => player.id === (first === playerId ? second : first)))
        .sort((a, b) => a.nickname.localeCompare(b.nickname));
      return { rows: friends.map(({ id, nickname, friend_code }) => ({ id, nickname, friend_code })) };
    }
    if (statement.startsWith('INSERT INTO friendships')) {
      const [left, right] = values.map(Number).sort((a, b) => a - b);
      if (!this.friendships.some(([first, second]) => first === left && second === right)) {
        this.friendships.push([left, right]);
      }
      return { rows: [] };
    }
    if (statement.startsWith('UPDATE players SET progress')) {
      const [progress, id] = values;
      const player = this.players.find(entry => entry.id === id);
      player.progress = JSON.parse(progress);
      return { rows: [{ progress: player.progress }] };
    }
    if (statement.startsWith('INSERT INTO match_history')) {
      const [player_id, mode, brawler, result, trophy_delta, trophy_total] = values;
      const match = {
        id: this.nextMatchId++, player_id, mode, brawler, result, trophy_delta, trophy_total, played_at: new Date()
      };
      this.matches.push(match);
      return { rows: [match] };
    }
    if (statement.startsWith('SELECT id, mode, brawler, result, trophy_delta, trophy_total, played_at FROM match_history')) {
      return { rows: this.matches.filter(match => match.player_id === values[0])
        .sort((a, b) => b.played_at - a.played_at || b.id - a.id).slice(0, 20) };
    }
    if (statement.startsWith('INSERT INTO clubs')) {
      const [name, invite_code, owner_id] = values;
      const club = { id: this.nextClubId++, name, invite_code, owner_id };
      this.clubs.push(club);
      return { rows: [club] };
    }
    if (statement.startsWith('INSERT INTO club_members')) {
      const [clubId, playerId] = values.map(Number);
      if ([...this.members.values()].some(playerIds => playerIds.has(playerId))) {
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      }
      if (!this.members.has(clubId)) this.members.set(clubId, new Set());
      this.members.get(clubId).add(playerId);
      return { rows: [] };
    }
    if (statement.startsWith('SELECT id FROM clubs WHERE invite_code')) {
      const club = this.clubs.find(entry => entry.invite_code === values[0]);
      return { rows: club ? [{ id: club.id }] : [] };
    }
    if (statement.startsWith('SELECT p.id, p.nickname, cm.joined_at')) {
      const ids = this.members.get(Number(values[0])) || new Set();
      return { rows: this.players.filter(player => ids.has(player.id)).map(player => ({
        id: player.id,
        nickname: player.nickname,
        joined_at: new Date()
      })) };
    }
    if (statement.startsWith('SELECT player_id FROM club_members')) {
      return { rows: [...(this.members.get(Number(values[0])) || [])].map(player_id => ({ player_id })) };
    }
    if (statement.startsWith('SELECT p.nickname FROM club_members')) {
      const player = this.players.find(entry => entry.id === Number(values[1]));
      return { rows: player ? [{ nickname: player.nickname }] : [] };
    }
    if (statement.startsWith('DELETE FROM club_members')) {
      const playerId = Number(values[0]);
      for (const playerIds of this.members.values()) playerIds.delete(playerId);
      return { rows: [] };
    }
    if (statement.startsWith('DELETE FROM sessions')) {
      this.sessions.delete(values[0]);
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in test: ${statement}`);
  }

  async end() {}
}

test('progress sanitizing accepts bounded game state only', () => {
  assert.equal(QUEUE_DELAY_MS, 30_000);
  const progress = cleanProgress({
    tr: 20,
    coins: -4,
    gems: 2_000_000_000,
    tb: { Rusty: 45, bad: -1 },
    own: { Dotty: true },
    extra: 'ignored'
  });
  assert.equal(progress.tr, 45);
  assert.equal(progress.coins, 0);
  assert.equal(progress.gems, 1_000_000_000);
  assert.deepEqual(progress.tb, { Rusty: 45, bad: 0 });
  assert.equal(progress.pp, 0);
  assert.deepEqual(progress.levels, {});
  assert.deepEqual(progress.own, { Dotty: true });
  assert.equal('extra' in progress, false);
  assert.throws(() => cleanProgress(null), { status: 400 });
});

test('password hashes verify without storing the original password', async () => {
  const encoded = await passwordHash('correct horse battery');
  assert.notEqual(encoded, 'correct horse battery');
  assert.equal(await verifyPassword('correct horse battery', encoded), true);
  assert.equal(await verifyPassword('wrong password', encoded), false);
});

test('accounts, persistent profile/progress, clubs, and 30-second matchmaking work together', async t => {
  const pool = new MemoryPool();
  const app = createApplication({ pool, queueDelayMs: 40 });
  await app.initialize();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.close();
    await app.close();
  });

  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/server.js`)).status, 404);

  async function register(email, nickname) {
    const response = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, nickname, password: 'correct horse battery' })
    });
    assert.equal(response.status, 200);
    return response.json();
  }

  const first = await register('one@example.test', 'Player One');
  const second = await register('two@example.test', 'Player Two');
  assert.equal(typeof first.user.id, 'string');
  assert.equal('password_hash' in first.user, false);
  const leaderboardResponse = await fetch(`${base}/api/leaderboard`);
  assert.equal(leaderboardResponse.status, 200);
  assert.deepEqual((await leaderboardResponse.json()).players, [
    { rank: 1, nickname: 'Player One', trophies: 0 },
    { rank: 2, nickname: 'Player Two', trophies: 0 }
  ]);

  let response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'one@example.test', password: 'correct horse battery' })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).user.nickname, 'Player One');

  const auth = { authorization: `Bearer ${first.token}`, 'content-type': 'application/json' };
  response = await fetch(`${base}/api/profile`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ nickname: 'New Name' })
  });
  assert.equal((await response.json()).user.nickname, 'New Name');

  response = await fetch(`${base}/api/progress`, {
    method: 'PUT',
    headers: auth,
    body: JSON.stringify({ progress: { tr: 12, xp: 38, pp: 73, levels: { Rusty: 4 }, tb: { Rusty: 12 } } })
  });
  assert.deepEqual((await response.json()).progress, {
    tr: 12, coins: 0, gems: 0, xp: 38, tokens: 0, pp: 73, keys: 0, starKeys: 0,
    tb: { Rusty: 12 }, claimed: {}, own: {}, got: {}, levels: { Rusty: 4 }
  });
  const rankedPlayers = await fetch(`${base}/api/leaderboard`).then(result => result.json());
  assert.deepEqual(rankedPlayers.players[0], { rank: 1, nickname: 'New Name', trophies: 12 });
  response = await fetch(`${base}/api/battles`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ mode: 'showdown', brawler: 'Rusty', result: 'Rank 2', trophyDelta: 9, trophyTotal: 21 })
  });
  assert.equal(response.status, 201);
  response = await fetch(`${base}/api/battles`, { headers: auth });
  const battleLog = await response.json();
  assert.equal(battleLog.matches[0].brawler, 'Rusty');
  assert.equal(battleLog.matches[0].trophyDelta, 9);

  const firstFriends = await fetch(`${base}/api/friends`, { headers: auth }).then(result => result.json());
  const secondFriends = await fetch(`${base}/api/friends`, {
    headers: { authorization: `Bearer ${second.token}` }
  }).then(result => result.json());
  assert.match(firstFriends.friendCode, /^[A-F0-9]{8}$/);
  response = await fetch(`${base}/api/friends`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ code: secondFriends.friendCode })
  });
  assert.equal(response.status, 200);
  await fetch(`${base}/api/friends`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ code: secondFriends.friendCode })
  });
  const updatedFriends = await fetch(`${base}/api/friends`, { headers: auth }).then(result => result.json());
  assert.deepEqual(updatedFriends.friends.map(friend => friend.nickname), ['Player Two']);

  response = await fetch(`${base}/api/clubs`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ name: 'Test Club' })
  });
  const { club } = await response.json();
  assert.equal(response.status, 201);
  assert.equal(club.members[0].nickname, 'New Name');

  response = await fetch(`${base}/api/clubs/join`, {
    method: 'POST',
    headers: { authorization: `Bearer ${second.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ inviteCode: club.inviteCode })
  });
  assert.equal(response.status, 200);

  function connect(token) {
    const socket = new WebSocket(`ws://127.0.0.1:${app.server.address().port}/realtime`);
    sockets.push(socket);
    socket.once('open', () => socket.send(JSON.stringify({ type: 'auth', token })));
    return socket;
  }

  function waitFor(socket, type) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), 2000);
      const handler = raw => {
        const message = JSON.parse(raw.toString());
        if (message.type !== type) return;
        clearTimeout(timer);
        socket.off('message', handler);
        resolve(message);
      };
      socket.on('message', handler);
    });
  }

  const firstSocket = connect(first.token);
  const secondSocket = connect(second.token);
  await Promise.all([waitFor(firstSocket, 'ready'), waitFor(secondSocket, 'ready')]);
  response = await fetch(`${base}/api/club`, { headers: auth });
  assert.equal((await response.json()).club.members.filter(member => member.online).length, 2);
  const chatMessage = waitFor(secondSocket, 'club_chat');
  firstSocket.send(JSON.stringify({ type: 'club_chat', text: 'Ready to play!' }));
  assert.equal((await chatMessage).text, 'Ready to play!');

  const firstMatch = waitFor(firstSocket, 'match_found');
  const secondMatch = waitFor(secondSocket, 'match_found');
  firstSocket.send(JSON.stringify({ type: 'queue_join', mode: 'showdown', brawler: 'Rusty' }));
  secondSocket.send(JSON.stringify({ type: 'queue_join', mode: 'showdown', brawler: 'Mistral' }));
  const [matchA, matchB] = await Promise.all([firstMatch, secondMatch]);
  assert.equal(matchA.match.id, matchB.match.id);
  assert.equal(matchB.match.players.find(player => player.id === second.user.id).brawler, 'Mistral');
  assert.equal(matchA.match.players.length, 10);
  assert.equal(matchA.match.players.filter(player => player.bot).length, 8);

  const remoteState = waitFor(secondSocket, 'player_state');
  firstSocket.send(JSON.stringify({
    type: 'player_state',
    state: { x: 900, y: 1200, hp: 3000, ammo: 2, cubes: 1, sup: 0.4, face: -1, ang: 1, level: 10 }
  }));
  const syncedState = await remoteState;
  assert.equal(syncedState.state.x, 900);
  assert.equal(syncedState.state.level, 9);
  assert.equal(syncedState.state.max, 7680);
  firstSocket.send(JSON.stringify({ type: 'match_leave' }));
  secondSocket.send(JSON.stringify({ type: 'match_leave' }));
  const created = waitFor(firstSocket, 'room_state');
  firstSocket.send(JSON.stringify({ type: 'room_create', mode: 'heist' }));
  const { code } = (await created).room;
  const joined = waitFor(firstSocket, 'room_state');
  secondSocket.send(JSON.stringify({ type: 'room_join', code }));
  assert.equal((await joined).room.members.length, 2);
  const started = waitFor(secondSocket, 'match_found');
  firstSocket.send(JSON.stringify({ type: 'room_ready', ready: true }));
  secondSocket.send(JSON.stringify({ type: 'room_ready', ready: true }));
  assert.equal((await started).match.players.length, 6);
  const world = waitFor(secondSocket, 'match_state');
  firstSocket.send(JSON.stringify({ type: 'match_state', state: { l: 42 } }));
  assert.equal((await world).state.l, 42);
});
