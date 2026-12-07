# BotPanel

A small Node.js panel for bots users already created on [BotForge](https://botforge.zite.so). It does not create Discord bots or run bot processes. Owners connect with their own BotForge API key, view/control their bots privately, and publish a public information page with a Discord invite link.

## BotForge integration

The adapter reads BotForge's published OpenAPI document (`/api/v1/openapi.json`) and discovers only documented bot list, detail/status, start, stop, and restart operations. This avoids hardcoding guessed routes. Requests are server-to-server and use `Authorization: Bearer <user API key>`. The API key is held in page memory, sent to this server's `/api/botforge` proxy, and is not written to panel data or browser storage. Reloading the page clears it.

Create a BotForge key under your BotForge profile's **API keys** page. Give it read access; enable control if you want to use start/stop/restart. The key must be permitted for this panel's domain if BotForge enforces approved domains. Never put a BotForge key in a public link or public bot profile.

## Run locally

Requires Node.js 18+.

```bash
npm start
```

Open `http://localhost:3000`. Deploy the static page and API server on the same origin when possible. If hosted separately, set the API address in the UI and add the exact frontend origin to `ALLOWED_ORIGINS` on the API server.

## Environment

- `PORT`: HTTP port (default `3000`)
- `DATA_FILE`: persistent JSON data path (default `./panel-data.json`)
- `BOTFORGE_API_BASE`: BotForge origin (default `https://botforge.zite.so`)
- `BOTFORGE_OPENAPI_URL`: OpenAPI document URL (defaults to `${BOTFORGE_API_BASE}/api/v1/openapi.json`)
- `ALLOWED_ORIGINS`: comma-separated exact browser origins (default includes the existing Vercel frontend and localhost)

Persist `DATA_FILE` in production. Panel edit tokens are stored as SHA-256 hashes; the raw edit token is returned only once at creation. Public pages expose only their name, description, invite link, and BotForge bot ID.

## Routes

- `GET /health`
- `POST /api/botforge` — server-side proxy for documented BotForge bot operations (`list`, `detail`, `start`, `stop`, `restart`); accepts `{ "operation", "botId", "apiKey" }`. The proxy never logs or persists the API key.
- `POST /api/panels` — create a public profile from `{ "name", "description", "botforgeBotId", "inviteUrl" }`; returns a share URL path and one-time private edit token.
- `GET /api/panels/:slug` — get a published public profile.
- `PUT /api/panels/:slug` — edit/disable with `X-Panel-Token`.

The published public profile is informational; it does not expose management operations or API keys. Owner bot controls require their BotForge key and are not available through public pages.

## Docker

```bash
docker build -t bot-panel .
docker run -d --name bot-panel --restart unless-stopped \
  -p 3000:3000 -v bot-panel-data:/app/data bot-panel
```
