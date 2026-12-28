(() => {
  const TOKEN_KEY = 'project-zero-session';
  const apiBase = (window.ONLINE_API_URL || '').replace(/\/+$/, '');
  const endpoint = path => `${apiBase}${path}`;
  let token = localStorage.getItem(TOKEN_KEY) || '';
  let user = null;
  let ws = null;
  let reconnectTimer = null;
  let pendingQueue = null;
  let queueTimeout = null;
  let saveTimeout = null;
  let authMode = 'login';
  let currentClub = null;
  let queueStartedAt = 0;
  let clubPoll = null;

  const style = document.createElement('style');
  style.textContent = `
    .online-pop{position:fixed;inset:0;z-index:80;display:grid;place-items:center;background:#000b;padding:20px;color:#fff;font:20px 'Lilita One','Arial Black',sans-serif}
    .online-pop[hidden]{display:none}
    .online-card{width:min(560px,96vw);max-height:90vh;overflow:auto;background:linear-gradient(#226ab4,#122951);border:5px solid #08132b;border-radius:20px;padding:24px;box-shadow:0 12px #0008;text-align:center}
    .online-card.club-card{width:min(760px,96vw);padding:0;text-align:left;background:#10254c}
    .club-shell{padding:22px}
    .club-banner{display:flex;align-items:center;gap:16px;padding:20px;background:linear-gradient(115deg,#245db1,#17315e);border:3px solid #08132b;border-radius:16px}
    .club-crest{display:grid;place-items:center;flex:0 0 74px;height:74px;border:3px solid #08132b;border-radius:18px;background:linear-gradient(145deg,#ffd23a,#ff8a1f);font-size:38px;text-shadow:0 3px #8b390d}
    .club-banner h2{margin:0;font-size:30px;overflow-wrap:anywhere}
    .club-kicker{color:#8edbff;font-size:13px;letter-spacing:2px;text-transform:uppercase}
    .club-banner p{margin:2px 0 0;color:#d4e8ff;font-size:15px}
    .club-invite{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:14px 0;padding:12px 16px;background:#0a1a39;border:2px solid #31527f;border-radius:12px}
    .club-invite strong{color:#ffdf3a;letter-spacing:2px}
    .club-card button{font-size:16px;padding:8px 12px}
    .club-columns{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}
    .club-panel{min-width:0;padding:14px;background:#17325f;border:2px solid #08132b;border-radius:14px}
    .club-panel h3{margin-bottom:10px;font-size:20px}
    .club-roster{display:grid;gap:7px;max-height:190px;overflow:auto}
    .club-member{display:flex;align-items:center;gap:10px;padding:9px;background:#10203f;border-radius:9px}
    .club-member>span:last-child{margin-left:auto;color:#a8c6e8;font:12px Arial,sans-serif}
    .club-dot{width:11px;height:11px;border-radius:50%;background:#73839b;box-shadow:0 0 0 3px #73839b33}
    .club-dot.online{background:#45e77a;box-shadow:0 0 0 3px #45e77a33}
    .club-form{display:grid;gap:8px;margin:8px 0 0}
    .club-form input{margin:0}
    .club-form button{width:100%;margin:0}
    .club-landing{text-align:center}
    .club-landing .club-banner{justify-content:center;text-align:left}
    .club-chat{margin-top:12px}
    @media(max-width:620px){.club-shell{padding:12px}.club-columns{grid-template-columns:1fr}.club-invite{flex-wrap:wrap}.club-banner{padding:14px}.club-crest{flex-basis:58px;height:58px;font-size:30px}}
    .friends-card{width:min(600px,96vw)}
    .friends-card h2{margin-bottom:4px}
    .friend-code{display:flex;align-items:center;justify-content:center;gap:12px;margin:12px 0;padding:14px;background:#0a1a39;border:2px solid #31527f;border-radius:12px}
    .friend-code strong{color:#ffdf3a;font-size:26px;letter-spacing:3px}
    .friends-form{display:flex;gap:8px;margin:12px auto;max-width:460px}
    .friends-form input{flex:1;min-width:0;margin:0}
    .friend-list{display:grid;gap:8px;max-height:300px;overflow:auto;text-align:left}
    .friend-row{display:flex;align-items:center;gap:10px;padding:12px;background:#10203f;border:2px solid #08132b;border-radius:10px}
    .friend-row span:last-child{margin-left:auto;color:#a8c6e8;font:12px Arial,sans-serif}
    .stats-card{width:min(720px,96vw)}
    .stats-list{display:grid;gap:7px;max-height:55vh;overflow:auto;text-align:left}
    .stats-row{display:grid;grid-template-columns:56px minmax(0,1fr) auto;align-items:center;gap:12px;padding:11px 14px;background:#10203f;border:2px solid #08132b;border-radius:10px}
    .stats-row .stats-rank{color:#ffdf3a}
    .stats-row span:nth-child(2){min-width:0;overflow-wrap:anywhere}
    .stats-row span:last-child{color:#a8c6e8;white-space:nowrap}
    .online-card h2{font-size:38px;margin-bottom:12px}
    .online-card p{margin:8px 0;color:#d4e8ff}
    .online-card input,.online-card button{font:inherit;color:#fff;border:4px solid #08132b;border-radius:10px;padding:12px;background:#17325f}
    .online-card input{width:100%;margin:7px 0;text-align:left;background:#fff;color:#10203f}
    .online-card button{cursor:pointer;background:#1688e8;margin:6px}
    .online-card button.secondary{background:#324567}
    .online-card button.danger{background:#b33148}
    .online-card form{margin:12px auto;max-width:420px}
    .online-error{min-height:26px;color:#ffb4b4}
    .online-roster{max-height:180px;overflow:auto;background:#10203f;border:3px solid #08132b;border-radius:10px;padding:8px;text-align:left}
    .online-roster div{padding:5px}
    .online-chat{height:140px;overflow:auto;background:#10203f;border:3px solid #08132b;border-radius:10px;padding:8px;text-align:left}
    .online-chat p{margin:3px 0;overflow-wrap:anywhere}
    .online-chat-form{display:flex;gap:6px;margin-top:8px}
    .online-chat-form input{flex:1;min-width:0}
    #online-queue{position:fixed;z-index:85;left:50%;top:18px;translate:-50% 0;background:#08132b;border:4px solid #1688e8;border-radius:14px;padding:12px 20px;text-align:center;color:#fff;font:22px 'Lilita One','Arial Black',sans-serif;min-width:300px}
    #online-queue[hidden]{display:none}
    #online-queue button{font:inherit;background:#b33148;color:#fff;border:3px solid #08132b;border-radius:8px;padding:4px 14px;margin-left:10px;cursor:pointer}
    #online-status{position:fixed;z-index:60;right:14px;bottom:12px;padding:7px 12px;border-radius:8px;background:#08132b;color:#b8d5fa;font:14px Arial,sans-serif;pointer-events:none}
    #online-toast{position:fixed;z-index:95;left:50%;bottom:28px;translate:-50% 0;background:#08132b;color:#fff;border:3px solid #ffc61a;border-radius:12px;padding:12px 20px;font:18px Arial,sans-serif}
    #online-toast[hidden]{display:none}
  `;
  document.head.append(style);

  const authOverlay = document.createElement('section');
  authOverlay.className = 'online-pop';
  authOverlay.hidden = true;
  authOverlay.innerHTML = `<div class="online-card">
    <h2 id="online-auth-title">Online account</h2>
    <p id="online-auth-hint">Create an account to save your progress and play online.</p>
    <form id="online-auth-form">
      <input id="online-email" type="email" autocomplete="email" placeholder="Email" maxlength="254" required>
      <input id="online-nickname" autocomplete="nickname" placeholder="Nickname" maxlength="20" required>
      <input id="online-password" type="password" autocomplete="current-password" placeholder="Password (at least 10 characters)" minlength="10" maxlength="128" required>
      <button id="online-auth-submit" type="submit">Sign in</button>
    </form>
    <div class="online-error" id="online-auth-error" role="status"></div>
    <button class="secondary" id="online-auth-switch">Create account</button>
    <button class="secondary" data-close-online>Close</button>
  </div>`;
  document.body.append(authOverlay);

  const clubOverlay = document.createElement('section');
  clubOverlay.className = 'online-pop';
  clubOverlay.hidden = true;
  clubOverlay.innerHTML = `<div class="online-card">
    <div id="online-club-content"></div>
    <div class="online-error" id="online-club-error" role="status"></div>
    <button class="secondary" data-close-online>Close</button>
  </div>`;
  document.body.append(clubOverlay);
  let clubMessages = [];
  const friendsOverlay = document.createElement('section');
  friendsOverlay.className = 'online-pop';
  friendsOverlay.hidden = true;
  friendsOverlay.innerHTML = `<div class="online-card friends-card">
    <h2>Friends</h2>
    <p>Share your code or enter a friend's code to add them.</p>
    <div class="friend-code"><span>Your code</span><strong id="online-friend-code">--------</strong><button id="online-copy-friend-code" type="button">Copy</button></div>
    <form id="online-friend-form" class="friends-form"><input name="code" maxlength="8" placeholder="8-character code" required><button>Add friend</button></form>
    <div class="online-error" id="online-friends-error" role="status"></div>
    <div id="online-friend-list" class="friend-list"></div>
    <button class="secondary" data-close-online>Close</button>
  </div>`;
  document.body.append(friendsOverlay);
  let friendsPoll = null;
  const statsOverlay = document.createElement('section');
  statsOverlay.className = 'online-pop';
  statsOverlay.hidden = true;
  statsOverlay.innerHTML = `<div class="online-card stats-card">
    <h2 id="online-stats-title"></h2>
    <div class="online-error" id="online-stats-error" role="status"></div>
    <div id="online-stats-list" class="stats-list"></div>
    <button class="secondary" data-close-online>Close</button>
  </div>`;
  document.body.append(statsOverlay);
  let leaderboardPoll = null;
  let lastLeaderboardRefresh = 0;
  const clubNav = document.querySelector('[data-nav="Band"]');
  if (clubNav?.lastChild?.nodeType === Node.TEXT_NODE) clubNav.lastChild.textContent = 'Club';

  const queueBanner = document.createElement('div');
  queueBanner.id = 'online-queue';
  queueBanner.hidden = true;
  queueBanner.innerHTML = `<span id="online-queue-text">Connecting…</span><button id="online-cancel-queue">Cancel</button>`;
  document.body.append(queueBanner);

  const status = document.createElement('div');
  status.id = 'online-status';
  status.textContent = 'Online: connecting';
  document.body.append(status);

  const toast = document.createElement('div');
  toast.id = 'online-toast';
  toast.hidden = true;
  document.body.append(toast);
  let toastTimer;

  function say(message) {
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2800);
  }

  async function request(path, options = {}) {
    const headers = { 'content-type': 'application/json', ...(options.headers || {}) };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(endpoint(path), { ...options, headers });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
    return result;
  }

  function setAuthMode(mode) {
    authMode = mode;
    const register = mode === 'register';
    document.getElementById('online-auth-title').textContent = user ? 'Your account' : register ? 'Create account' : 'Sign in';
    document.getElementById('online-auth-hint').textContent = user
      ? `Signed in as ${user.email}`
      : 'Your account saves progress and lets you play with other people.';
    document.getElementById('online-nickname').hidden = !user && !register;
    document.getElementById('online-nickname').required = register;
    document.getElementById('online-nickname').value = user?.nickname || '';
    document.getElementById('online-email').hidden = !!user;
    document.getElementById('online-password').hidden = !!user;
    document.getElementById('online-auth-submit').textContent = user ? 'Save nickname' : register ? 'Create account' : 'Sign in';
    document.getElementById('online-auth-switch').hidden = !!user;
    document.getElementById('online-auth-switch').textContent = register ? 'Already have an account? Sign in' : 'Create account';
    document.getElementById('online-auth-error').textContent = '';
  }

  function showAuth(mode = user ? 'profile' : 'login') {
    if (mode === 'profile' && user) {
      setAuthMode('profile');
      document.getElementById('online-email').value = user.email;
      document.getElementById('online-password').value = '';
      document.getElementById('online-password').placeholder = 'Password is not needed to change nickname';
      document.getElementById('online-password').required = false;
      document.getElementById('online-auth-submit').onclick = null;
      document.getElementById('online-auth-submit').after;
      document.getElementById('online-auth-form').dataset.profile = '1';
      document.getElementById('online-auth-form').querySelector('[data-logout]')?.remove();
      const logout = document.createElement('button');
      logout.type = 'button';
      logout.className = 'secondary';
      logout.dataset.logout = '1';
      logout.textContent = 'Sign out';
      document.getElementById('online-auth-form').append(logout);
      logout.onclick = signOut;
    } else {
      document.getElementById('online-password').placeholder = 'Password (at least 10 characters)';
      document.getElementById('online-password').required = true;
      document.getElementById('online-auth-form').dataset.profile = '';
      setAuthMode(mode);
    }
    authOverlay.hidden = false;
  }

  function emitProfile() {
    if (!user) return;
    status.textContent = `Online: ${user.nickname}`;
    const name = document.querySelector('.player span');
    if (name) {
      name.replaceChildren(document.createTextNode(user.nickname), document.createElement('br'));
      const level = document.createElement('em');
      level.textContent = `level ${Math.floor((user.progress?.xp || 0) / 60)}`;
      name.append(level);
    }
    document.dispatchEvent(new CustomEvent('online:profile', { detail: user }));
  }

  function setUser(nextUser) {
    user = nextUser;
    emitProfile();
    connect();
  }

  function connect(force = false) {
    clearTimeout(reconnectTimer);
    if (force && ws && ws.readyState < WebSocket.CLOSING) ws.close();
    if (!token || ws?.readyState === WebSocket.OPEN || ws?.readyState === WebSocket.CONNECTING) return;
    const origin = apiBase || location.origin;
    const socketUrl = `${origin.replace(/^http/, 'ws')}/realtime`;
    ws = new WebSocket(socketUrl);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'ready') {
        status.textContent = `Online: ${user?.nickname || 'connected'}`;
        if (pendingQueue) {
          ws.send(JSON.stringify(pendingQueue));
          pendingQueue = null;
        }
      } else if (message.type === 'queue_joined' || message.type === 'queue_status') {
        showQueue(message.players, message.maxPlayers, message.seconds);
      } else if (message.type === 'queue_cancelled') {
        queueBanner.hidden = true;
        clearInterval(queueTimeout);
      } else if (message.type === 'room_state' || message.type === 'room_chat') {
        document.dispatchEvent(new CustomEvent(`online:${message.type}`, { detail: message }));
      } else if (message.type === 'match_found') {
        document.getElementById('room')?.setAttribute('hidden', '');
        queueBanner.hidden = true;
        clearInterval(queueTimeout);
        document.dispatchEvent(new CustomEvent('online:match', { detail: { ...message.match, userId: String(user.id) } }));
      } else if (message.type === 'player_state' || message.type === 'player_action' || message.type === 'player_left' || message.type === 'match_state') {
        document.dispatchEvent(new CustomEvent(`online:${message.type}`, { detail: message }));
      } else if (message.type === 'club_chat') {
        document.dispatchEvent(new CustomEvent('online:club-chat', { detail: message }));
      } else if (message.type === 'error') {
        say(message.message);
        if (message.message === 'Room not found or full') document.querySelector('button[data-msg="Creating room"]')?.click();
      }
    });
    ws.addEventListener('close', () => {
      status.textContent = user ? `Online: reconnecting…` : 'Online: disconnected';
      if (token) reconnectTimer = setTimeout(connect, 2000);
    });
    ws.addEventListener('error', () => {
      status.textContent = 'Online: connection error';
    });
  }

  function showQueue(players = 1, maxPlayers = 10, seconds = 30) {
    if (queueBanner.hidden) {
      queueStartedAt = Date.now() - (30 - seconds) * 1000;
    }
    queueBanner.hidden = false;
    const text = document.getElementById('online-queue-text');
    clearInterval(queueTimeout);
    const draw = () => {
      const left = Math.max(0, 30 - Math.floor((Date.now() - queueStartedAt) / 1000));
      text.textContent = `Finding players… ${players}/${maxPlayers} · match starts in ${left}s`;
    };
    draw();
    queueTimeout = setInterval(draw, 500);
  }

  async function startQueue() {
    if (!user) {
      pendingQueue = {
        type: 'queue_join',
        mode: ['showdown', 'heist'].includes(document.getElementById('mode')?.textContent) ? document.getElementById('mode').textContent : 'brawlball',
        brawler: window.onlineSelectedBrawler?.() || 'Rusty'
      };
      showAuth('login');
      return;
    }
    const mode = document.getElementById('mode')?.textContent || 'showdown';
    const message = {
      type: 'queue_join',
      mode: ['showdown', 'heist'].includes(mode) ? mode : 'brawlball',
      brawler: window.onlineSelectedBrawler?.() || 'Rusty'
    };
    if (ws?.readyState === WebSocket.OPEN) {
      pendingQueue = null;
      ws.send(JSON.stringify(message));
    } else {
      pendingQueue = message;
      connect();
      say('Connecting to online server…');
    }
  }

  function showStats(title, entries, emptyMessage) {
    statsOverlay.hidden = false;
    document.getElementById('online-stats-title').textContent = title;
    document.getElementById('online-stats-error').textContent = '';
    const list = document.getElementById('online-stats-list');
    list.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.textContent = emptyMessage;
      list.append(empty);
      return;
    }
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'stats-row';
      for (const value of entry) {
        const cell = document.createElement(value.heading ? 'strong' : 'span');
        cell.textContent = value.text;
        if (value.heading) cell.className = 'stats-rank';
        row.append(cell);
      }
      list.append(row);
    }
  }

  async function showLeaderboard() {
    showStats('Trophy Leaderboard', [], '');
    clearInterval(leaderboardPoll);
    try {
      await refreshLeaderboard();
      leaderboardPoll = setInterval(() => {
        if (!statsOverlay.hidden && document.getElementById('online-stats-title').textContent === 'Trophy Leaderboard') {
          refreshLeaderboard();
        }
      }, 60 * 60 * 1000);
    } catch (error) {
      document.getElementById('online-stats-error').textContent = error.message;
    }
  }

  async function refreshLeaderboard() {
    const { players } = await request('/api/leaderboard');
    lastLeaderboardRefresh = Date.now();
    showStats('Trophy Leaderboard', players.map(player => [
      { text: `#${player.rank}`, heading: true },
      { text: player.nickname },
      { text: `🏆 ${player.trophies}` }
    ]), 'No players on the leaderboard yet.');
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !statsOverlay.hidden &&
        document.getElementById('online-stats-title').textContent === 'Trophy Leaderboard' &&
        Date.now() - lastLeaderboardRefresh >= 60 * 60 * 1000) {
      refreshLeaderboard().catch(error => {
        document.getElementById('online-stats-error').textContent = error.message;
      });
    }
  });

  async function showBattleLog() {
    const localMatches = JSON.parse(localStorage.getItem('project-zero-battlelog') || '[]');
    showStats('Recent Battles', [], '');
    try {
      const { matches } = user ? await request('/api/battles') : { matches: localMatches };
      showStats('Recent Battles', matches.map(match => [
        { text: match.result, heading: true },
        { text: `${match.mode} · ${match.brawler} · ${new Date(match.playedAt).toLocaleString()}` },
        { text: `${match.trophyDelta > 0 ? '+' : ''}${match.trophyDelta} 🏆` }
      ]), 'No recorded matches yet.');
    } catch (error) {
      document.getElementById('online-stats-error').textContent = error.message;
    }
  }

  async function recordMatch(match) {
    const localMatches = JSON.parse(localStorage.getItem('project-zero-battlelog') || '[]');
    localMatches.unshift({ ...match, playedAt: new Date().toISOString() });
    localStorage.setItem('project-zero-battlelog', JSON.stringify(localMatches.slice(0, 20)));
    if (token && user) {
      await request('/api/battles', { method: 'POST', body: JSON.stringify(match) });
    }
  }

  function cancelQueue() {
    pendingQueue = null;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'queue_cancel' }));
    queueBanner.hidden = true;
    clearInterval(queueTimeout);
  }

  async function showFriends() {
    if (!user) {
      showAuth('login');
      return;
    }
    friendsOverlay.hidden = false;
    document.getElementById('online-friends-error').textContent = '';
    await renderFriends();
    clearInterval(friendsPoll);
    friendsPoll = setInterval(() => {
      if (!friendsOverlay.hidden) renderFriends();
    }, 20_000);
  }

  async function renderFriends() {
    try {
      const { friendCode, friends } = await request('/api/friends');
      document.getElementById('online-friend-code').textContent = friendCode;
      const list = document.getElementById('online-friend-list');
      list.replaceChildren();
      if (!friends.length) {
        const empty = document.createElement('p');
        empty.textContent = 'No friends yet — share your code to get started.';
        list.append(empty);
      }

      for (const friend of friends) {
        const row = document.createElement('div');
        row.className = 'friend-row';
        const dot = document.createElement('span');
        dot.className = `club-dot${friend.online ? ' online' : ''}`;
        const nickname = document.createElement('strong');
        nickname.textContent = friend.nickname;
        const presence = document.createElement('span');
        presence.textContent = friend.online ? 'ONLINE' : 'OFFLINE';
        row.append(dot, nickname, presence);
        list.append(row);
      }
    } catch (error) {
      document.getElementById('online-friends-error').textContent = error.message;
    }
  }

  document.getElementById('online-friend-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const error = document.getElementById('online-friends-error');
    error.textContent = '';
    try {
      const code = new FormData(form).get('code').toString().trim().toUpperCase();
      await request('/api/friends', { method: 'POST', body: JSON.stringify({ code }) });
      form.reset();
      say('Friend added');
      await renderFriends();
    } catch (failure) {
      error.textContent = failure.message;
    }
  });
  document.getElementById('online-copy-friend-code').addEventListener('click', async () => {
    const code = document.getElementById('online-friend-code').textContent;
    try {
      await navigator.clipboard.writeText(code);
      say('Friend code copied');
    } catch {
      say(`Your friend code: ${code}`);
    }
  });

  async function showClub() {
    if (!user) {
      showAuth('login');
      return;
    }
    clubOverlay.hidden = false;
    clubOverlay.querySelector('.online-card').classList.add('club-card');
    document.getElementById('online-club-error').textContent = '';
    await renderClub();
  }

  async function renderClub() {
    const root = document.getElementById('online-club-content');
    try {
      const { club } = await request('/api/club');
      currentClub = club;
      root.replaceChildren();
      if (!club) {
        clubMessages = [];
        root.innerHTML = `<div class="club-shell club-landing">
          <div class="club-banner"><div class="club-crest">⚡</div><div><div class="club-kicker">Build your crew</div><h2>Join the club</h2><p>Team up, share tips, and chat between battles.</p></div></div>
          <div class="club-columns">
            <section class="club-panel"><h3>Create a club</h3><form id="online-create-club" class="club-form"><input name="name" placeholder="Club name" minlength="3" maxlength="24" required><button>Create club</button></form></section>
            <section class="club-panel"><h3>Join a crew</h3><form id="online-join-club" class="club-form"><input name="inviteCode" placeholder="Enter invite code" maxlength="12" required><button>Join with code</button></form></section>
          </div></div>`;
      } else {
        const shell = document.createElement('div');
        shell.className = 'club-shell';
        const banner = document.createElement('header');
        banner.className = 'club-banner';
        banner.innerHTML = `<div class="club-crest">⚡</div><div><div class="club-kicker">Your crew</div><h2></h2><p>Battle together. Stay connected.</p></div>`;
        banner.querySelector('h2').textContent = club.name;
        const invite = document.createElement('div');
        invite.className = 'club-invite';
        const inviteLabel = document.createElement('span');
        inviteLabel.textContent = 'INVITE CODE';
        const inviteCode = document.createElement('strong');
        inviteCode.textContent = club.inviteCode;
        const copyInvite = document.createElement('button');
        copyInvite.type = 'button';
        copyInvite.textContent = 'Copy code';
        copyInvite.onclick = async () => {
          try {
            await navigator.clipboard.writeText(club.inviteCode);
            say('Invite code copied');
          } catch {
            say(`Invite code: ${club.inviteCode}`);
          }
        };
        invite.append(inviteLabel, inviteCode, copyInvite);
        const columns = document.createElement('div');
        columns.className = 'club-columns';
        const rosterPanel = document.createElement('section');
        rosterPanel.className = 'club-panel';
        const rosterTitle = document.createElement('h3');
        rosterTitle.textContent = `Members · ${club.members.length}`;
        const roster = document.createElement('div');
        roster.className = 'club-roster';
        for (const member of club.members) {
          const item = document.createElement('div');
          item.className = 'club-member';
          const dot = document.createElement('span');
          dot.className = `club-dot${member.online ? ' online' : ''}`;
          const nickname = document.createElement('strong');
          nickname.textContent = member.nickname;
          const presence = document.createElement('span');
          presence.textContent = member.online ? 'ONLINE' : 'OFFLINE';
          item.append(dot, nickname, presence);
          roster.append(item);
        }
        rosterPanel.append(rosterTitle, roster);
        const chat = document.createElement('div');
        chat.id = 'online-chat';
        chat.className = 'online-chat club-chat';
        chat.setAttribute('aria-live', 'polite');
        for (const message of clubMessages) {
          const line = document.createElement('p');
          line.textContent = `${message.nickname}: ${message.text}`;
          chat.append(line);
        }
        chat.scrollTop = chat.scrollHeight;
        const chatForm = document.createElement('form');
        chatForm.id = 'online-chat-form';
        chatForm.className = 'online-chat-form';
        chatForm.innerHTML = `<input name="text" maxlength="240" placeholder="Message your club" required><button>Send</button>`;
        const chatPanel = document.createElement('section');
        chatPanel.className = 'club-panel';
        const chatTitle = document.createElement('h3');
        chatTitle.textContent = 'Club chat';
        chatPanel.append(chatTitle, chat, chatForm);
        columns.append(rosterPanel, chatPanel);
        shell.append(banner, invite, columns);
        root.append(shell);
        chatForm.addEventListener('submit', event => {
          event.preventDefault();
          const text = new FormData(chatForm).get('text').toString().trim();
          if (text && ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'club_chat', text }));
            chatForm.reset();
          } else {
            document.getElementById('online-club-error').textContent = 'Connecting to the online server…';
          }
        });
        clearInterval(clubPoll);
        clubPoll = setInterval(() => {
          if (!clubOverlay.hidden) renderClub();
        }, 12_000);
      }
      const createForm = document.getElementById('online-create-club');
      createForm?.addEventListener('submit', async event => {
        event.preventDefault();
        await clubAction(() => request('/api/clubs', {
          method: 'POST',
          body: JSON.stringify({ name: new FormData(createForm).get('name') })
        }));
      });
      const joinForm = document.getElementById('online-join-club');
      joinForm?.addEventListener('submit', async event => {
        event.preventDefault();
        await clubAction(() => request('/api/clubs/join', {
          method: 'POST',
          body: JSON.stringify({ inviteCode: new FormData(joinForm).get('inviteCode') })
        }));
      });
      if (club) {
        const leaveButton = document.createElement('button');
        leaveButton.className = 'danger';
        leaveButton.textContent = 'Leave club';
        leaveButton.onclick = async () => {
          await clubAction(() => request('/api/clubs/membership', { method: 'DELETE' }));
        };
        root.append(leaveButton);
      }
    } catch (error) {
      document.getElementById('online-club-error').textContent = error.message;
    }
  }

  async function clubAction(action) {
    try {
      await action();
      await request('/api/me').then(result => { user = result.user; });
      connect(true);
      await renderClub();
    } catch (error) {
      document.getElementById('online-club-error').textContent = error.message;
    }
  }

  function addClubMessage(message) {
    clubMessages.push(message);
    if (clubMessages.length > 50) clubMessages.shift();
    const chat = document.getElementById('online-chat');
    if (!chat) return;
    const line = document.createElement('p');
    line.textContent = `${message.nickname}: ${message.text}`;
    chat.append(line);
    chat.scrollTop = chat.scrollHeight;
  }

  async function signOut() {
    try { await request('/api/auth/logout', { method: 'POST' }); } catch { /* local sign-out still clears the session */ }
    token = '';
    user = null;
    localStorage.removeItem(TOKEN_KEY);
    ws?.close();
    ws = null;
    authOverlay.hidden = true;
    status.textContent = 'Online: signed out';
  }

  document.getElementById('online-auth-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const errorBox = document.getElementById('online-auth-error');
    errorBox.textContent = '';
    try {
      if (user && form.dataset.profile) {
        const result = await request('/api/profile', {
          method: 'PATCH',
          body: JSON.stringify({ nickname: document.getElementById('online-nickname').value })
        });
        setUser({ ...user, ...result.user });
      } else {
        const register = authMode === 'register';
        const result = await request(register ? '/api/auth/register' : '/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            email: document.getElementById('online-email').value,
            password: document.getElementById('online-password').value,
            nickname: document.getElementById('online-nickname').value
          })
        });
        token = result.token;
        localStorage.setItem(TOKEN_KEY, token);
        user = result.user;
        authOverlay.hidden = true;
        setUser(user);
        const pending = pendingQueue;
        if (pending) {
          connect();
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(pending));
            pendingQueue = null;
          }
        } else {
          await request('/api/me').then(me => setUser(me.user));
        }
      }
      if (authMode === 'profile') authOverlay.hidden = true;
    } catch (error) {
      errorBox.textContent = error.message;
    }
  });

  document.getElementById('online-auth-switch').addEventListener('click', () => {
    setAuthMode(authMode === 'register' ? 'login' : 'register');
  });
  document.getElementById('online-cancel-queue').addEventListener('click', cancelQueue);
  document.addEventListener('click', event => {
    if (event.target.closest('[data-close-online]')) {
      authOverlay.hidden = true;
      clubOverlay.hidden = true;
      friendsOverlay.hidden = true;
      statsOverlay.hidden = true;
      clearInterval(clubPoll);
      clearInterval(friendsPoll);
      clearInterval(leaderboardPoll);
    }
  });
  document.addEventListener('online:club-chat', event => addClubMessage(event.detail));
  document.getElementById('s').addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.msg === 'Player profile') {
      event.preventDefault();
      event.stopImmediatePropagation();
      showAuth(user ? 'profile' : 'login');
    } else if (button.dataset.nav === 'Band') {
      event.preventDefault();
      event.stopImmediatePropagation();
      showClub();
    } else if (button.dataset.nav === 'Friends') {
      event.preventDefault();
      event.stopImmediatePropagation();
      showFriends();
    } else if (button.dataset.msg === 'Leaderboard') {
      event.preventDefault();
      event.stopImmediatePropagation();
      showLeaderboard();
    } else if (button.dataset.msg === 'Battlelog') {
      event.preventDefault();
      event.stopImmediatePropagation();
      showBattleLog();
    } else if (button.classList.contains('play')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      startQueue();
    }
  }, true);

  function saveProgress(progress) {
    if (!token || !user) return;
    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
      request('/api/progress', { method: 'PUT', body: JSON.stringify({ progress }) })
        .catch(error => say(`Progress save failed: ${error.message}`));
    }, 500);
  }

  function sendState(state) {
    if (ws?.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'player_state', state }));
  }

  function sendAction(action, angle) {
    if (ws?.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'player_action', action, angle }));
  }

  function leaveMatch() {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'match_leave' }));
  }

  const client = {
    get user() { return user; },
    get currentClub() { return currentClub; },
    showAuth,
    showClub,
    showFriends,
    showLeaderboard,
    showBattleLog,
    queue: startQueue,
    recordMatch,
    saveProgress,
    sendState,
    sendMatch: state => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'match_state', state })),
    sendAction,
    leaveMatch,
    say,
    signOut
  };
  window.onlineClient = client;

  const roomBox = document.createElement('div');
  roomBox.id = 'room';
  roomBox.hidden = true;
  roomBox.innerHTML = `<style>
#room{position:fixed;inset:0;z-index:40;display:grid;grid-template-columns:1.1fr 1fr;gap:2vmin;padding:2vmin;background:#12447f;color:#fff;font:2.6vmin 'Lilita One',sans-serif;text-shadow:0 2px #08132b}
#room[hidden],#room [hidden]{display:none!important}#room section{display:flex;flex-direction:column;gap:2vmin;min-height:0}
#room button,#room select,#room input{font:inherit;color:#fff;background:#1688e8;border:3px solid #08132b;border-radius:10px;padding:1.4vmin;text-shadow:0 2px #08132b}
#room input{min-width:0;background:#08132b}#room .row{display:flex;gap:1vmin;align-items:center}#room .row>input{flex:1}
#room .slots{flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:1.5vmin;min-height:0}
#room .slot{display:flex;flex-direction:column;align-items:center;justify-content:space-between;background:#0b2350;border:3px solid #08132b;border-radius:10px;overflow:hidden;font-size:2.4vmin}
#room .slot img{width:100%;height:0;min-height:0;flex:1 1 0;object-fit:contain;padding:1vmin;box-sizing:border-box}#room .slot b{width:100%;text-align:center;padding:1vmin 0;background:#1688e8;font-weight:400}#room .slot b.ok{background:#1fae2b}
#room .modes button{flex:1;background:#24375f}#room .modes button.on{background:#ffb51b}#room .modes button:disabled:not(.on){opacity:.5}
#room .picks{display:grid;grid-template-columns:repeat(7,1fr)}#room .picks button{display:flex;flex-direction:column;align-items:center;min-width:0;padding:.4vmin;font-size:1.9vmin;background:linear-gradient(#2c6fc4,#173d7d)}#room .picks img{width:100%;height:11vmin;object-fit:contain}#room .picks button:disabled img{filter:brightness(0) opacity(.5)}#room .picks button.on{background:#1fae2b;border-color:#ffdf3a}
#room .go{flex:none;background:#ffb51b;font-size:6vmin}#room .log{flex:1;overflow:auto;background:#0b2350;border-radius:10px;padding:1.5vmin;overflow-wrap:anywhere}#room section+section{padding-bottom:44px}#room .quit{background:#e0281c;margin-left:auto}
</style><section><div class="row modes"><button data-mode="brawlball">brawlball</button><button data-mode="heist">heist</button></div><div id="rhint">Only the room host can change the mode</div><div class="slots"></div><div class="row picks" aria-label="choose brawler"></div><button class="go" id="rready">I'm ready</button></section>
<section><div class="row">Room code <b id="rcode"></b><button id="rcopy">copy</button><button class="quit" id="rquit">quit</button></div>
<div class="row" id="rjoinrow"><input id="rjoin" maxlength="4" placeholder="Friend's room code" aria-label="room code"><button id="rjoinbtn">join</button></div>
<div class="log" aria-live="polite"></div><div class="row"><input id="rmsg" maxlength="120" placeholder="Message" aria-label="message"><button id="rsend">send</button></div></section>`;
  document.body.append(roomBox);
  const $r = id => roomBox.querySelector(`#${id}`);
  let room = null;
  let cache;
  // full-body renders: the brawler grid images are zoomed in and cut off
  const portraits = () => cache ||= Object.fromEntries(['Rusty', 'Dotty', 'Blaze', 'Aegis', 'Mistral', 'Volta', 'Thorn'].map(n => [n, window.sprite(n, 0)]));
  const brawlerNow = () => window.onlineSelectedBrawler?.() || 'Rusty';
  const roomMessage = data => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
    else { connect(); say('Connecting… try again in a moment'); }
  };
  const log = text => {
    const line = document.createElement('div');
    line.textContent = text;
    roomBox.querySelector('.log').append(line);
    line.scrollIntoView();
  };
  const create = () => roomMessage({ type: 'room_create', brawler: brawlerNow(), mode: document.getElementById('mode')?.textContent });
  document.addEventListener('click', event => {
    if (!event.target.closest('button[data-msg="Creating room"]')) return;
    event.stopPropagation();
    if (!user) return showAuth('login');
    create();
  }, true);
  document.addEventListener('online:room_state', event => {
    const next = event.detail.room;
    if (room?.code !== next.code) {
      roomBox.querySelector('.log').textContent = '';
      log(`Room ${next.code}. Send the code to a friend.`);
    }
    room = next;
    roomBox.hidden = false;
    $r('rcode').textContent = room.code;
    const host = room.members[0].id === String(user.id);
    for (const button of roomBox.querySelectorAll('[data-mode]')) {
      button.classList.toggle('on', button.dataset.mode === room.mode);
      button.disabled = !host;
    }
    $r('rhint').hidden = host;
    const mine = room.members.find(m => m.id === String(user.id))?.brawler;
    roomBox.querySelector('.picks').replaceChildren(...Object.keys(portraits()).map(name => {
      const button = document.createElement('button');
      const open = window.brawlerUnlocked(name);
      const face = new Image();
      face.src = portraits()[name];
      face.alt = '';
      const label = document.createElement('span');
      label.textContent = open ? name : `🔒 ${name}`;
      button.append(face, label);
      button.disabled = !open;
      button.className = name === mine ? 'on' : '';
      button.onclick = () => {
        pick = `${name}0`;
        roomMessage({ type: 'room_ready', ready: false, brawler: name });
      };
      return button;
    }));
    $r('rjoinrow').hidden = room.members.length > 1;
    const slots = roomBox.querySelector('.slots');
    slots.replaceChildren(...[0, 1, 2].map(i => {
      const member = room.members[i];
      const slot = document.createElement('div');
      slot.className = 'slot';
      if (!member) { slot.append('', '+', ''); return slot; }
      const image = new Image();
      image.src = portraits()[member.brawler] || '';
      image.alt = member.brawler;
      const state = document.createElement('b');
      state.textContent = member.ready ? 'ready' : 'not ready';
      state.className = member.ready ? 'ok' : '';
      slot.append(member.nickname, image, state);
      return slot;
    }));
    $r('rready').textContent = room.members.find(m => m.id === String(user.id))?.ready ? 'not ready' : "I'm ready";
  });
  document.addEventListener('online:room_chat', event => log(`${event.detail.nickname}: ${event.detail.text}`));
  const quit = () => { roomMessage({ type: 'room_leave' }); room = null; roomBox.hidden = true; };
  $r('rquit').onclick = quit;
  $r('rready').onclick = () => {
    const me = room.members.find(m => m.id === String(user.id));
    roomMessage({ type: 'room_ready', ready: !me.ready, brawler: brawlerNow() });
  };
  for (const button of roomBox.querySelectorAll('[data-mode]')) button.onclick = () => roomMessage({ type: 'room_mode', mode: button.dataset.mode });
  $r('rcopy').onclick = () => navigator.clipboard?.writeText(room.code);
  $r('rjoinbtn').onclick = () => {
    const code = $r('rjoin').value.trim().toUpperCase();
    if (code.length !== 4 || code === room.code) return;
    roomMessage({ type: 'room_leave' });
    roomMessage({ type: 'room_join', code, brawler: brawlerNow() });
    room = null;
    roomBox.hidden = true;
  };
  $r('rsend').onclick = () => { roomMessage({ type: 'room_chat', text: $r('rmsg').value }); $r('rmsg').value = ''; };
  $r('rmsg').onkeydown = event => { if (event.key === 'Enter') $r('rsend').click(); };

  if (token) {
    request('/api/me').then(result => {
      setUser(result.user);
      if (result.user.progress && Object.keys(result.user.progress).length) {
        document.dispatchEvent(new CustomEvent('online:progress', { detail: result.user.progress }));
      }
    }).catch(() => {
      token = '';
      localStorage.removeItem(TOKEN_KEY);
      status.textContent = 'Online: sign in';
    });
  } else {
    status.textContent = 'Online: sign in';
  }
})();
