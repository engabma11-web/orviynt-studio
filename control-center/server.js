import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import helmet from "helmet";
import cookieSession from "cookie-session";
import Database from "better-sqlite3";
import { google } from "googleapis";

const required = [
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

const app = express();
const port = Number(process.env.PORT || 3000);
const db = new Database(process.env.DB_PATH || "control-center.db");
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS oauth_tokens (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    encrypted_payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`);

app.disable("x-powered-by");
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

function saveTokens(tokens) {
  const existing = db.prepare("SELECT encrypted_payload FROM oauth_tokens WHERE id = 1").get();
  const previous = existing ? decrypt(existing.encrypted_payload) : {};
  const merged = { ...previous, ...tokens };
  db.prepare(`
    INSERT INTO oauth_tokens (id, encrypted_payload, updated_at)
    VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      encrypted_payload = excluded.encrypted_payload,
      updated_at = excluded.updated_at
  `).run(encrypt(merged), new Date().toISOString());
}

async function getAuthorizedClient() {
  const row = db.prepare("SELECT encrypted_payload FROM oauth_tokens WHERE id = 1").get();
  if (!row) return null;
  const tokens = decrypt(row.encrypted_payload);
  oauth2.setCredentials(tokens);
  if (tokens.expiry_date && tokens.expiry_date <= Date.now() + 60_000 && tokens.refresh_token) {
    const refreshed = await oauth2.refreshAccessToken();
    saveTokens(refreshed.credentials);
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

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "orviynt-control-center" });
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
    saveTokens(tokens);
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

app.listen(port, () => {
  console.log(`ORVIYNT Control Center listening on port ${port}`);
});
