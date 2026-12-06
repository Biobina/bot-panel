# Bot Panel Server

A lightweight Node.js server for storing and retrieving panel JSON data. No external dependencies are required.

## Environment variables

- `PORT`: HTTP port (default: `3000`)
- `ADMIN_KEY`: required secret for `POST /panel`
- `DATA_FILE`: JSON data file path (default: `./panel-data.json`)

Keep `ADMIN_KEY` out of Git. Set it in your VPS/container environment or secret manager.

## Run locally

```bash
ADMIN_KEY='replace-with-a-long-random-secret' PORT=3000 node server.js
```

Without Docker, add a persistent disk location for the data file:

```bash
DATA_FILE=/var/lib/bot-panel/panel-data.json \
ADMIN_KEY='replace-with-a-long-random-secret' \
node server.js
```

## Test

Read a panel:

```bash
curl "http://localhost:3000/panel?subdomain=example"
```

Create or update a panel:

```bash
curl -X POST "http://localhost:3000/panel" \
  -H "Content-Type: application/json" \
  -H "X-Admin-Key: replace-with-a-long-random-secret" \
  -d '{"subdomain":"example","title":"My Panel","enabled":true}'
```

Health check:

```bash
curl http://localhost:3000/health
```

## Run with Docker continuously

Build:

```bash
docker build -t bot-panel-server .
```

Run with a persistent volume and restart policy:

```bash
docker run -d --name bot-panel-server \
  --restart unless-stopped \
  -p 3000:3000 \
  -e ADMIN_KEY='replace-with-a-long-random-secret' \
  -v bot-panel-data:/app/data \
  bot-panel-server
```

View logs:

```bash
docker logs -f bot-panel-server
```

## Run continuously with systemd

For a VPS, copy the repository to `/opt/bot-panel`, then create `/etc/systemd/system/bot-panel.service`:

```ini
[Unit]
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/bot-panel
Environment=PORT=3000
Environment=ADMIN_KEY=replace-with-a-long-random-secret
Environment=DATA_FILE=/var/lib/bot-panel/panel-data.json
ExecStart=/usr/bin/node /opt/bot-panel/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Create the data directory, enable, and start:

```bash
sudo mkdir -p /var/lib/bot-panel
sudo systemctl daemon-reload
sudo systemctl enable --now bot-panel
sudo systemctl status bot-panel
```

Or use a process manager such as PM2:

```bash
ADMIN_KEY='replace-with-a-long-random-secret' pm2 start server.js --name bot-panel
pm2 save
pm2 startup
```

## CORS

The server allows requests from:

- `https://bot-panel-silk.vercel.app`

For a different frontend origin, update `ALLOWED_ORIGIN` in `server.js`.

## API

- `GET /health`
- `GET /panel?subdomain=example`
- `POST /panel` with `X-Admin-Key` or `Authorization: Bearer <ADMIN_KEY>`
