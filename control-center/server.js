import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import helmet from "helmet";
import cookieSession from "cookie-session";
import pg from "pg";
import { google } from "googleapis";

const { Pool } = pg;

const required = [
  "DATABASE_URL",
  "COOKIE_SECRET",
  "TOKEN_ENCRYPTION_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "ADMIN_API_KEY",
];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  console.error(`Missing required environment variables: ${missing.join(", ")}`);
  process.exit(1);
}
if (!/^[a-fA-F0-9]{64}$/.test(process.env.TOKEN_ENCRYPTION_KEY)) {
  throw new Error("TOKEN_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ...(process.env.DATABASE_SSL === "true"
    ? { ssl: { rejectUnauthorized: true } }
    : {}),
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on("error", (err) => {
  console.error("Unexpected PostgreSQL pool error:", err.message);
});

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS oauth_tokens (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      encrypted_payload TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

const app = express();
const port = Number(process.env.PORT || 3000);

app.disable("x-powered-by");
// Render terminates HTTPS at its proxy; trust the proxy so secure session cookies work.
app.set("trust proxy", 1);
app.use(helmet());
app.use(express.json({ limit: "32kb" }));
app.use(cookieSession({
  name: "orviynt_oauth",
  keys: [process.env.COOKIE_SECRET],
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  maxAge: 10 * 60 * 1000,
}));

const oauth2 = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  process.env.GOOGLE_REDIRECT_URI,
);

function encrypt(value) {
  const key = Buffer.from(process.env.TOKEN_ENCRYPTION_KEY, "hex");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map((part) => part.toString("base64")).join(".");
}

function decrypt(payload) {
  const [ivPart, tagPart, dataPart] = payload.split(".");
  if (!ivPart || !tagPart || !dataPart) {
    throw new Error("Stored OAuth token payload is malformed.");
  }
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    Buffer.from(process.env.TOKEN_ENCRYPTION_KEY, "hex"),
    Buffer.from(ivPart, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tagPart, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(dataPart, "base64")),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString("utf8"));
}

async function saveTokens(tokens) {
  const result = await pool.query(
    "SELECT encrypted_payload FROM oauth_tokens WHERE id = 1",
  );
  const previous = result.rows[0] ? decrypt(result.rows[0].encrypted_payload) : {};
  const merged = { ...previous, ...tokens };
  await pool.query(
    `INSERT INTO oauth_tokens (id, encrypted_payload, updated_at)
     VALUES (1, $1, NOW())
     ON CONFLICT (id) DO UPDATE SET
       encrypted_payload = EXCLUDED.encrypted_payload,
       updated_at = NOW()`,
    [encrypt(merged)],
  );
}

async function getAuthorizedClient() {
  const result = await pool.query(
    "SELECT encrypted_payload FROM oauth_tokens WHERE id = 1",
  );
  if (!result.rows[0]) return null;

  const tokens = decrypt(result.rows[0].encrypted_payload);
  oauth2.setCredentials(tokens);

  if (tokens.expiry_date && tokens.expiry_date <= Date.now() + 60_000 && tokens.refresh_token) {
    const refreshed = await oauth2.refreshAccessToken();
    await saveTokens(refreshed.credentials);
    oauth2.setCredentials({ ...tokens, ...refreshed.credentials });
  }
  return oauth2;
}

function requireAdmin(req, res, next) {
  const supplied = req.get("x-admin-key") || "";
  const expected = process.env.ADMIN_API_KEY;
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  if (suppliedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

app.get("/", (_req, res) => {
  res.type("text").send("ORVIYNT Control Center API is running.");
});

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, service: "orviynt-control-center", database: "connected" });
  } catch {
    res.status(503).json({ ok: false, service: "orviynt-control-center", database: "unavailable" });
  }
});

app.get("/auth/google", (req, res) => {
  const state = crypto.randomBytes(24).toString("hex");
  req.session.oauthState = state;
  const url = oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: ["https://www.googleapis.com/auth/webmasters"],
    state,
  });
  res.redirect(url);
});

app.get("/oauth2callback", async (req, res) => {
  const { code, state, error } = req.query;
  if (error) return res.status(400).send("Google authorization was not completed.");
  const suppliedState = Buffer.from(String(state || ""));
  const expectedState = Buffer.from(req.session?.oauthState || "");
  if (!code || !state || !req.session?.oauthState ||
      suppliedState.length !== expectedState.length ||
      !crypto.timingSafeEqual(suppliedState, expectedState)) {
    return res.status(400).send("Invalid or expired OAuth state. Start again at /auth/google.");
  }
  try {
    const { tokens } = await oauth2.getToken(String(code));
    await saveTokens(tokens);
    req.session = null;
    res.send("Google Search Console is connected. You can close this page.");
  } catch (err) {
    console.error("OAuth token exchange failed:", err.message);
    res.status(500).send("Google authorization failed. Check server configuration and logs.");
  }
});

app.use("/api", requireAdmin);

app.get("/api/search-console/sites", async (_req, res) => {
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const searchconsole = google.searchconsole({ version: "v1", auth });
    const response = await searchconsole.sites.list();
    res.json({ sites: response.data.siteEntry || [] });
  } catch (err) {
    console.error("Search Console sites.list failed:", err.message);
    res.status(502).json({ error: "Could not retrieve Search Console properties." });
  }
});

app.get("/api/search-console/sitemaps", async (req, res) => {
  const siteUrl = String(req.query.siteUrl || "");
  if (!siteUrl) return res.status(400).json({ error: "siteUrl is required." });
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const searchconsole = google.searchconsole({ version: "v1", auth });
    const response = await searchconsole.sitemaps.list({ siteUrl });
    res.json({ sitemaps: response.data.sitemap || [] });
  } catch (err) {
    console.error("Search Console sitemaps.list failed:", err.message);
    res.status(502).json({ error: "Could not retrieve sitemaps. Check property access and siteUrl." });
  }
});

app.get("/api/search-console/analytics", async (req, res) => {
  const siteUrl = String(req.query.siteUrl || "");
  const startDate = String(req.query.startDate || "");
  const endDate = String(req.query.endDate || "");
  const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
  if (!siteUrl || !validDate(startDate) || !validDate(endDate) || startDate > endDate) {
    return res.status(400).json({
      error: "siteUrl, valid startDate and endDate (YYYY-MM-DD) are required; startDate must not be after endDate.",
    });
  }

  const allowedDimensions = new Set(["date", "query", "page", "country", "device", "searchAppearance"]);
  const dimensions = req.query.dimensions
    ? String(req.query.dimensions).split(",").map((value) => value.trim()).filter(Boolean)
    : ["date"];
  if (dimensions.some((dimension) => !allowedDimensions.has(dimension))) {
    return res.status(400).json({
      error: "Unsupported dimension. Allowed: date, query, page, country, device, searchAppearance.",
    });
  }

  const requestedLimit = Number(req.query.rowLimit || 1000);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 25000) {
    return res.status(400).json({ error: "rowLimit must be an integer between 1 and 25000." });
  }

  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const searchconsole = google.searchconsole({ version: "v1", auth });
    const response = await searchconsole.searchanalytics.query({
      siteUrl,
      requestBody: {
        startDate,
        endDate,
        dimensions,
        rowLimit: requestedLimit,
        dataState: "final",
      },
    });
    res.json({
      siteUrl,
      startDate,
      endDate,
      dimensions,
      rowLimit: requestedLimit,
      responseAggregationType: response.data.responseAggregationType || null,
      rows: response.data.rows || [],
    });
  } catch (err) {
    console.error("Search Console searchanalytics.query failed:", err.message);
    res.status(502).json({ error: "Could not retrieve Search Console performance data. Check property access, date range and API status." });
  }
});

app.post("/api/search-console/sitemaps", async (req, res) => {
  const siteUrl = String(req.body?.siteUrl || "");
  const feedpath = String(req.body?.feedpath || "");
  if (!siteUrl || !feedpath) {
    return res.status(400).json({ error: "siteUrl and feedpath are required." });
  }
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const searchconsole = google.searchconsole({ version: "v1", auth });
    await searchconsole.sitemaps.submit({ siteUrl, feedpath });
    res.json({ ok: true, message: "Sitemap submission accepted by Google." });
  } catch (err) {
    console.error("Search Console sitemaps.submit failed:", err.message);
    res.status(502).json({ error: "Sitemap submission failed. Check property access and feedpath." });
  }
});

app.delete("/api/search-console/sitemaps", async (req, res) => {
  const siteUrl = String(req.query.siteUrl || "");
  const feedpath = String(req.query.feedpath || "");
  if (!siteUrl || !feedpath) {
    return res.status(400).json({ error: "siteUrl and feedpath are required." });
  }
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const searchconsole = google.searchconsole({ version: "v1", auth });
    await searchconsole.sitemaps.delete({ siteUrl, feedpath });
    res.json({ ok: true, message: "Sitemap deleted from this Search Console property." });
  } catch (err) {
    console.error("Search Console sitemaps.delete failed:", err.message);
    res.status(502).json({ error: "Sitemap deletion failed. Check property access and feedpath." });
  }
});

async function start() {
  try {
    await initializeDatabase();
    app.listen(port, () => {
      console.log(`ORVIYNT Control Center listening on port ${port}`);
    });
  } catch (err) {
    console.error("Could not initialize PostgreSQL:", err.message);
    process.exit(1);
  }
}

start();
