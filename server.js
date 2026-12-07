const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3000);
const DATA_FILE = process.env.DATA_FILE || path.join(process.cwd(), "panel-data.json");
const BOTFORGE_BASE = (process.env.BOTFORGE_API_BASE || "https://botforge.zite.so").replace(/\/$/, "");
const OPENAPI_URL = process.env.BOTFORGE_OPENAPI_URL || `${BOTFORGE_BASE}/api/v1/openapi.json`;
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "https://bot-panel-silk.vercel.app,http://localhost:3000,http://127.0.0.1:3000")
  .split(",").map((origin) => origin.trim()).filter(Boolean);
const MAX_BODY = 64 * 1024;

function ensureDataDirectory() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
}
function readData() {
  ensureDataDirectory();
  if (!fs.existsSync(DATA_FILE)) return { panels: {} };
  try {
    const value = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    if (value && value.panels && typeof value.panels === "object") return value;
    // Migrate the original prototype's { subdomain: config } file without losing panels.
    return { panels: value && typeof value === "object" ? value : {} };
  } catch (error) {
    console.error("Could not read panel data:", error.message);
    return { panels: {} };
  }
}
function writeData(data) {
  ensureDataDirectory();
  const tempFile = `${DATA_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tempFile, DATA_FILE);
}
function sendJson(res, status, value, req) {
  const body = JSON.stringify(value);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  const origin = req && req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  res.writeHead(status, headers);
  res.end(body);
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > MAX_BODY) {
        reject(new Error("Request body is too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { reject(new Error("Invalid JSON body")); }
    });
    req.on("error", reject);
  });
}
function sha256(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function makeSlug() { return crypto.randomBytes(7).toString("hex"); }
function safeText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}
function validInvite(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && ["discord.com", "www.discord.com"].includes(u.hostname) && u.pathname.startsWith("/oauth2/authorize");
  } catch { return false; }
}
async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, headers: { Accept: "application/json", ...options.headers } });
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: "BotForge returned a non-JSON response" }; }
    return { response, data };
  } finally { clearTimeout(timer); }
}
let specCache = { expires: 0, value: null };
async function getOpenApi() {
  if (specCache.value && Date.now() < specCache.expires) return specCache.value;
  const { response, data } = await fetchJson(OPENAPI_URL);
  if (!response.ok || !data || typeof data.paths !== "object") throw new Error("Could not load BotForge's published OpenAPI specification");
  specCache = { value: data, expires: Date.now() + 5 * 60_000 };
  return data;
}
function operationText(pathname, operation) {
  return `${pathname} ${operation.operationId || ""} ${(operation.tags || []).join(" ")} ${operation.summary || ""} ${operation.description || ""}`.toLowerCase();
}
function chooseOperation(spec, kind) {
  const candidates = [];
  for (const [pathname, methods] of Object.entries(spec.paths)) {
    for (const method of ["get", "post", "put", "patch", "delete"]) {
      const operation = methods[method];
      if (!operation) continue;
      const text = operationText(pathname, operation);
      if (!/(^|\/)bots?(\/|\{|$)/.test(pathname.toLowerCase())) continue;
      const hasBotParam = /\{[^}]*bot[^}]*\}/i.test(pathname);
      const actionWord = kind === "restart" ? /restart|reboot/.test(text)
        : kind === "start" ? /start|launch/.test(text)
          : kind === "stop" ? /stop|shutdown|halt/.test(text)
            : false;
      if (["start", "stop", "restart"].includes(kind)) {
        if (method === "post" && actionWord) candidates.push({ pathname, method, operation, score: 10 + (pathname.includes("{") ? 1 : 0) });
      } else if (kind === "list") {
        if (method === "get" && !hasBotParam && /list|bots|bot management/.test(text)) candidates.push({ pathname, method, operation, score: 10 + (/list/.test(text) ? 2 : 0) });
      } else if (kind === "detail") {
        if (method === "get" && hasBotParam && /get|detail|status|bot/.test(text)) candidates.push({ pathname, method, operation, score: 10 + (/status|detail/.test(text) ? 2 : 0) });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  if (!candidates.length) throw new Error(`The BotForge OpenAPI spec does not document a compatible ${kind} endpoint`);
  return candidates[0];
}
function operationUrl(spec, picked, botId) {
  let apiPath = picked.pathname.replace(/\{([^}]+)\}/g, (_match, name) => {
    if (!botId || !/bot/i.test(name)) throw new Error("BotForge endpoint requires an unsupported path parameter");
    return encodeURIComponent(botId);
  });
  const serverUrl = picked.operation.servers?.[0]?.url || spec.servers?.[0]?.url || BOTFORGE_BASE;
  const base = new URL(serverUrl, BOTFORGE_BASE);
  if (/^https?:\/\//i.test(picked.pathname)) return picked.pathname;
  return new URL(apiPath.replace(/^\//, ""), `${base.toString().replace(/\/$/, "")}/`).toString();
}
async function callBotForge(kind, botId, apiKey) {
  const spec = await getOpenApi();
  const picked = chooseOperation(spec, kind);
  const url = operationUrl(spec, picked, botId);
  const { response, data } = await fetchJson(url, {
    method: picked.method.toUpperCase(),
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  return { status: response.status, data };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const origin = req.headers.origin;
  if (req.method === "OPTIONS") {
    if (origin && !ALLOWED_ORIGINS.includes(origin)) return sendJson(res, 403, { error: "Origin is not approved" }, req);
    res.writeHead(204, {
      ...(origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Panel-Token",
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      "Access-Control-Max-Age": "600",
    });
    return res.end();
  }
  if (origin && !ALLOWED_ORIGINS.includes(origin)) return sendJson(res, 403, { error: "Origin is not approved" }, req);

  if (url.pathname === "/health" && req.method === "GET") return sendJson(res, 200, { ok: true }, req);

  // Public share pages contain only the owner's explicitly published profile and invite URL.
  const publicMatch = url.pathname.match(/^\/api\/panels\/([a-f0-9]{14})$/);
  if (publicMatch && req.method === "GET") {
    const panel = readData().panels[publicMatch[1]];
    if (!panel || !panel.enabled) return sendJson(res, 404, { error: "Public panel not found" }, req);
    const { name, description, inviteUrl, botforgeBotId, createdAt } = panel;
    return sendJson(res, 200, { slug: publicMatch[1], name, description, inviteUrl, botforgeBotId, createdAt }, req);
  }

  if (url.pathname === "/api/panels" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const name = safeText(body.name, 80);
      const description = safeText(body.description, 400);
      const botforgeBotId = safeText(body.botforgeBotId, 120);
      const inviteUrl = safeText(body.inviteUrl, 500);
      if (!name || !botforgeBotId) return sendJson(res, 400, { error: "name and botforgeBotId are required" }, req);
      if (inviteUrl && !validInvite(inviteUrl)) return sendJson(res, 400, { error: "inviteUrl must be a Discord OAuth2 bot invite URL" }, req);
      const data = readData();
      let slug = makeSlug();
      while (data.panels[slug]) slug = makeSlug();
      const editToken = crypto.randomBytes(32).toString("hex");
      data.panels[slug] = { name, description, inviteUrl, botforgeBotId, enabled: true, editTokenHash: sha256(editToken), createdAt: new Date().toISOString() };
      writeData(data);
      return sendJson(res, 201, { slug, editToken, url: `/b/${slug}` }, req);
    } catch (error) { return sendJson(res, 400, { error: error.message }, req); }
  }

  const editMatch = url.pathname.match(/^\/api\/panels\/([a-f0-9]{14})$/);
  if (editMatch && req.method === "PUT") {
    const data = readData();
    const panel = data.panels[editMatch[1]];
    const token = req.headers["x-panel-token"];
    if (!panel || !token || !crypto.timingSafeEqual(Buffer.from(sha256(String(token))), Buffer.from(panel.editTokenHash || ""))) {
      return sendJson(res, 404, { error: "Panel not found" }, req);
    }
    try {
      const body = await readJsonBody(req);
      if (body.enabled !== undefined) panel.enabled = Boolean(body.enabled);
      if (body.name !== undefined) panel.name = safeText(body.name, 80);
      if (body.description !== undefined) panel.description = safeText(body.description, 400);
      if (body.inviteUrl !== undefined) {
        const inviteUrl = safeText(body.inviteUrl, 500);
        if (inviteUrl && !validInvite(inviteUrl)) return sendJson(res, 400, { error: "inviteUrl must be a Discord OAuth2 bot invite URL" }, req);
        panel.inviteUrl = inviteUrl;
      }
      writeData(data);
      return sendJson(res, 200, { ok: true }, req);
    } catch (error) { return sendJson(res, 400, { error: error.message }, req); }
  }

  // Proxy only documented BotForge bot operations; API keys are never persisted or logged here.
  if (url.pathname === "/api/botforge" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const kind = body.operation;
      const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
      const botId = typeof body.botId === "string" ? body.botId.trim() : "";
      if (!apiKey || apiKey.length > 512) return sendJson(res, 400, { error: "A valid BotForge API key is required" }, req);
      if (!["list", "detail", "start", "stop", "restart"].includes(kind)) return sendJson(res, 400, { error: "Unsupported operation" }, req);
      if (kind !== "list" && (!botId || botId.length > 160)) return sendJson(res, 400, { error: "botId is required" }, req);
      const result = await callBotForge(kind, botId, apiKey);
      return sendJson(res, result.status, result.data, req);
    } catch (error) {
      return sendJson(res, 502, { error: "BotForge request failed", message: error.message }, req);
    }
  }

  // Backwards-compatible legacy read route.
  if (url.pathname === "/panel" && req.method === "GET") {
    const subdomain = url.searchParams.get("subdomain")?.trim();
    if (!subdomain) return sendJson(res, 400, { error: "subdomain query parameter is required" }, req);
    return sendJson(res, 200, readData().panels[subdomain] || null, req);
  }
  return sendJson(res, 404, { error: "Not found" }, req);
});

server.listen(PORT, "0.0.0.0", () => console.log(`Bot panel listening on port ${PORT}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
