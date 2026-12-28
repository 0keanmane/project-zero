# Project Zero

Browser arena game with online matchmaking, player accounts, persistent progress, and clubs.

## Deploy on Render

1. Push this project to a GitHub repository.
2. In Render, choose **New > Blueprint** and select that repository. `render.yaml` creates the Node.js web service and PostgreSQL database.
3. Wait for the first deploy, then open the Render service URL. The site and its API use the same host, so login, matchmaking, and WebSockets work without extra CORS settings.

The free Render service may sleep when idle, so its first request or match can take longer than usual. Confirm the database plan's retention period before using it for long-term player accounts.

## Run locally

Create a PostgreSQL database, set `DATABASE_URL`, then run:

```bash
npm ci
npm start
```

Open `http://localhost:4173`. The server creates the required tables on startup. Passwords are hashed and sessions are stored as expiring tokens; progress and club memberships are stored in PostgreSQL.

## Online features

- Matchmaking waits 30 seconds, then starts a match with queued players and bots filling the remaining slots (10 for Showdown, 6 for 3v3 modes).
- Player positions, health, upgrade levels, and attack actions are relayed through WebSockets.
- The public trophy leaderboard ranks saved player accounts; signed-in players can review their latest 20 saved matches.
- Accounts save brawler trophies, Trophy Road rewards, coins, Power Points, levels, and other game progress.
- Friends can be added by 8-character code; clubs support invite codes, rosters, online status, and chat.
- Trophy Road unlocks brawlers; character upgrades use coins and Power Points, and the Battle Box (100 keys) and Star Box (10 star keys) award coins, Power Points or (5%) 10 gems; max level is 9.
- The brawler roster includes Rusty, Dotty, Blaze, Aegis, Mistral, plus Volta and Thorn (Star Box only, 5% each); online movement updates are smoothed on each player's screen.

This is an online MVP: clients simulate combat locally and relay their state, so match outcomes are not yet authoritative or cheat-resistant.

GitHub Pages alone cannot run the backend or connect to its PostgreSQL database; deploy the combined service using the Render blueprint.
