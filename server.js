const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY;
const DATA_FILE = process.env.DATA_FILE || path.join(process.cwd(), "panel-data.json");
const ALLOWED_ORIGIN = "https://bot-panel-silk.vercel.app";

function ensureDataDirectory() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
}

function readData() {
  ensureDataDirectory();
  if (!fs.existsSync(DATA_FILE)) return {};

  try {
    const value = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch (error) {
    console.error("Could not read panel data:", error.message);
    return {};
  }
}

function writeData(data) {
  ensureDataDirectory();
  const tempFile = `${DATA_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tempFile, DATA_FILE);
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Key",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";

    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_048_576) {
        reject(new Error("Request body is too large"));
        req.destroy();
      }
    });

    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });

    req.on("error", reject);
  });
}

function authorized(req) {
  if (!ADMIN_KEY) return false;
  const headerKey = req.headers["x-admin-key"];
  const authHeader = req.headers.authorization;
  const bearerKey = typeof authHeader === "string" && authHeader.startsWith("Bearer ")
    ? authHeader.slice(7)
    : null;
  return headerKey === ADMIN_KEY || bearerKey === ADMIN_KEY;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Key",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    res.end();
    return;
  }

  if (url.pathname === "/health" && req.method === "GET") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname === "/panel" && req.method === "GET") {
    const subdomain = url.searchParams.get("subdomain")?.trim();
    if (!subdomain) {
      sendJson(res, 400, { error: "subdomain query parameter is required" });
      return;
    }

    const data = readData();
    sendJson(res, 200, data[subdomain] || null);
    return;
  }

  if (url.pathname === "/panel" && req.method === "POST") {
    if (!authorized(req)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    try {
      const body = await readJsonBody(req);
      const subdomain = typeof body.subdomain === "string" ? body.subdomain.trim() : "";
      if (!subdomain) {
        sendJson(res, 400, { error: "subdomain field is required" });
        return;
      }

      const data = readData();
      data[subdomain] = body;
      writeData(data);
      sendJson(res, 200, { ok: true, subdomain });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Panel server listening on port ${PORT}`);
  if (!ADMIN_KEY) console.warn("WARNING: ADMIN_KEY is not set; POST /panel will be denied.");
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
