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
    this.members = new Map();
    this.nextPlayerId = 1;
    this.nextClubId = 1;
  }

  async connect() {
    return { query: this.query.bind(this), release() {} };
  }

  async query(sql, values = []) {
    const statement = sql.replace(/\s+/g, ' ').trim();
    if (statement.startsWith('CREATE TABLE') || statement.startsWith('CREATE INDEX') ||
        statement === 'SELECT 1' || ['BEGIN', 'COMMIT', 'ROLLBACK'].includes(statement)) {
      return { rows: [] };
    }
    if (statement.startsWith('INSERT INTO players')) {
      const [email, nickname, nickname_key, password_hash] = values;
      if (this.players.some(player => player.email === email || player.nickname_key === nickname_key)) {
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      }
      const row = { id: this.nextPlayerId++, email, nickname, nickname_key, password_hash, progress: {} };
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
    if (statement.startsWith('UPDATE players SET progress')) {
      const [progress, id] = values;
      const player = this.players.find(entry => entry.id === id);
      player.progress = JSON.parse(progress);
      return { rows: [{ progress: player.progress }] };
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
  assert.equal(progress.tr, 20);
  assert.equal(progress.coins, 0);
  assert.equal(progress.gems, 1_000_000_000);
  assert.deepEqual(progress.tb, { Rusty: 45, bad: 0 });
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
    body: JSON.stringify({ progress: { tr: 12, xp: 38, tb: { Rusty: 12 } } })
  });
  assert.deepEqual((await response.json()).progress, {
    tr: 12, coins: 0, gems: 0, xp: 38, tokens: 0,
    tb: { Rusty: 12 }, claimed: {}, own: {}, got: {}
  });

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
    state: { x: 900, y: 1200, hp: 3000, ammo: 2, cubes: 1, sup: 0.4, face: -1, ang: 1 }
  }));
  assert.equal((await remoteState).state.x, 900);
});
