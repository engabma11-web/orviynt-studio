import "dotenv/config";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import express from "express";
import helmet from "helmet";
import cookieSession from "cookie-session";
import pg from "pg";
import { google } from "googleapis";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const { Pool } = pg;
const required = [
  "DATABASE_URL", "COOKIE_SECRET", "TOKEN_ENCRYPTION_KEY",
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI", "ADMIN_API_KEY",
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
  ...(process.env.DATABASE_SSL === "true" ? { ssl: { rejectUnauthorized: true } } : {}),
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});
pool.on("error", (err) => console.error("Unexpected PostgreSQL pool error:", err.message));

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
app.set("trust proxy", 1);
app.use(helmet());
app.use(express.json({ limit: "32kb" }));
app.use(cookieSession({
  name: "orviynt_oauth",
  keys: [process.env.COOKIE_SECRET],
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  maxAge: 8 * 60 * 60 * 1000,
}));

const oauth2 = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  process.env.GOOGLE_REDIRECT_URI,
);

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(process.env.TOKEN_ENCRYPTION_KEY, "hex"), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64")).join(".");
}

function decrypt(payload) {
  const [ivPart, tagPart, dataPart] = payload.split(".");
  if (!ivPart || !tagPart || !dataPart) throw new Error("Stored OAuth token payload is malformed.");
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
  const result = await pool.query("SELECT encrypted_payload FROM oauth_tokens WHERE id = 1");
  const previous = result.rows[0] ? decrypt(result.rows[0].encrypted_payload) : {};
  const merged = { ...previous, ...tokens };
  await pool.query(
    `INSERT INTO oauth_tokens (id, encrypted_payload, updated_at) VALUES (1, $1, NOW())
     ON CONFLICT (id) DO UPDATE SET encrypted_payload = EXCLUDED.encrypted_payload, updated_at = NOW()`,
    [encrypt(merged)],
  );
}

async function getAuthorizedClient() {
  const result = await pool.query("SELECT encrypted_payload FROM oauth_tokens WHERE id = 1");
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

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

async function listSearchConsoleSites(auth) {
  const api = google.searchconsole({ version: "v1", auth });
  const response = await api.sites.list();
  return response.data.siteEntry || [];
}

async function listSitemaps(auth, siteUrl) {
  const api = google.searchconsole({ version: "v1", auth });
  const response = await api.sitemaps.list({ siteUrl });
  return response.data.sitemap || [];
}

async function getSearchConsoleAnalytics(auth, { siteUrl, startDate, endDate, dimensions = ["date"], rowLimit = 1000 }) {
  if (!siteUrl || !validDate(startDate) || !validDate(endDate) || startDate > endDate) {
    throw new Error("A siteUrl and valid ordered startDate/endDate values (YYYY-MM-DD) are required.");
  }
  const allowed = new Set(["date", "query", "page", "country", "device", "searchAppearance"]);
  if (!dimensions.length || dimensions.some((item) => !allowed.has(item))) {
    throw new Error("Unsupported Search Console dimension.");
  }
  if (!Number.isInteger(rowLimit) || rowLimit < 1 || rowLimit > 25000) {
    throw new Error("rowLimit must be an integer from 1 to 25000.");
  }
  const api = google.searchconsole({ version: "v1", auth });
  const response = await api.searchanalytics.query({
    siteUrl,
    requestBody: { startDate, endDate, dimensions, rowLimit, dataState: "final" },
  });
  return {
    siteUrl, startDate, endDate, dimensions, rowLimit,
    responseAggregationType: response.data.responseAggregationType || null,
    rows: response.data.rows || [],
  };
}

async function listGa4Properties(auth) {
  const api = google.analyticsadmin({ version: "v1beta", auth });
  const response = await api.accountSummaries.list({ pageSize: 200 });
  return (response.data.accountSummaries || []).flatMap((account) =>
    (account.propertySummaries || []).map((property) => ({
      propertyId: String(property.property || "").split("/").pop(),
      property: property.property || "",
      displayName: property.displayName || "GA4 property",
      account: account.displayName || "",
    })),
  );
}

async function getGa4Report(auth, { propertyId, startDate, endDate }) {
  if (!/^\d{5,}$/.test(String(propertyId || "")) || !validDate(startDate) || !validDate(endDate) || startDate > endDate) {
    throw new Error("A numeric GA4 propertyId and valid ordered startDate/endDate values are required.");
  }
  const api = google.analyticsdata({ version: "v1beta", auth });
  const response = await api.properties.runReport({
    property: `properties/${propertyId}`,
    requestBody: {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: "date" }],
      metrics: [
        { name: "sessions" },
        { name: "totalUsers" },
        { name: "screenPageViews" },
        { name: "conversions" },
      ],
      limit: "1000",
    },
  });
  return {
    propertyId: String(propertyId),
    startDate,
    endDate,
    dimensionHeaders: response.data.dimensionHeaders || [],
    metricHeaders: response.data.metricHeaders || [],
    rows: response.data.rows || [],
    totals: response.data.totals || [],
  };
}

function adminKeyMatches(value) {
  const supplied = Buffer.from(String(value || ""));
  const expected = Buffer.from(process.env.ADMIN_API_KEY);
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function requireAdmin(req, res, next) {
  if (!adminKeyMatches(req.get("x-admin-key"))) return res.status(401).json({ error: "Unauthorized" });
  next();
}

function requireDashboard(req, res, next) {
  if (req.session?.dashboardAuthenticated !== true) return res.status(401).json({ error: "Dashboard login required." });
  next();
}

function requireMcpAuth(req, res, next) {
  const authorization = req.get("authorization") || "";
  const bearer = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!adminKeyMatches(bearer)) return res.status(401).json({ error: "Unauthorized MCP request." });
  next();
}

app.get("/", (_req, res) => res.type("text").send("ORVIYNT Control Center API is running."));
app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, service: "orviynt-control-center", database: "connected" });
  } catch {
    res.status(503).json({ ok: false, service: "orviynt-control-center", database: "unavailable" });
  }
});

// Browser dashboard login. The admin key is exchanged server-side and never stored in browser JavaScript.
app.get("/dashboard", async (_req, res) => {
  res.type("html").send(await readFile(new URL("./dashboard.html", import.meta.url), "utf8"));
});
app.post("/dashboard/login", (req, res) => {
  if (!adminKeyMatches(req.body?.adminKey)) return res.status(401).json({ error: "Invalid admin key." });
  req.session.dashboardAuthenticated = true;
  res.json({ ok: true });
});
app.post("/dashboard/logout", requireDashboard, (req, res) => {
  req.session = null;
  res.json({ ok: true });
});
app.get("/dashboard/api/overview", requireDashboard, async (req, res) => {
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const siteUrl = String(req.query.siteUrl || "https://orviynt-studio.onrender.com/");
    const endDate = String(req.query.endDate || new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10));
    const startDate = String(req.query.startDate || new Date(Date.parse(endDate + "T00:00:00Z") - 27 * 86400000).toISOString().slice(0, 10));
    const [sites, sitemaps, performance, ga4Properties] = await Promise.all([
      listSearchConsoleSites(auth),
      listSitemaps(auth, siteUrl),
      getSearchConsoleAnalytics(auth, { siteUrl, startDate, endDate, dimensions: ["date"], rowLimit: 1000 }),
      listGa4Properties(auth),
    ]);
    res.json({ sites, sitemaps, performance, ga4Properties });
  } catch (err) {
    console.error("Dashboard overview failed:", err.message);
    res.status(502).json({ error: "Could not load dashboard data. Check Google access and date range." });
  }
});
app.get("/dashboard/api/ga4-report", requireDashboard, async (req, res) => {
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const result = await getGa4Report(auth, {
      propertyId: String(req.query.propertyId || ""),
      startDate: String(req.query.startDate || ""),
      endDate: String(req.query.endDate || ""),
    });
    res.json(result);
  } catch (err) {
    console.error("GA4 report failed:", err.message);
    res.status(502).json({ error: "Could not retrieve GA4 report. Check the property and Analytics access." });
  }
});

app.get("/auth/google", (req, res) => {
  const state = crypto.randomBytes(24).toString("hex");
  req.session.oauthState = state;
  const url = oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: [
      "https://www.googleapis.com/auth/webmasters",
      "https://www.googleapis.com/auth/analytics.readonly",
    ],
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
    res.send("Google Search Console and Analytics access are connected. You can close this page.");
  } catch (err) {
    console.error("OAuth token exchange failed:", err.message);
    res.status(500).send("Google authorization failed. Check server configuration and logs.");
  }
});

// Private REST API protected by x-admin-key.
app.use("/api", requireAdmin);
app.get("/api/search-console/sites", async (_req, res) => {
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    res.json({ sites: await listSearchConsoleSites(auth) });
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
    res.json({ sitemaps: await listSitemaps(auth, siteUrl) });
  } catch (err) {
    console.error("Search Console sitemaps.list failed:", err.message);
    res.status(502).json({ error: "Could not retrieve sitemaps. Check property access and siteUrl." });
  }
});
app.get("/api/search-console/analytics", async (req, res) => {
  const dimensions = req.query.dimensions
    ? String(req.query.dimensions).split(",").map((value) => value.trim()).filter(Boolean)
    : ["date"];
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const result = await getSearchConsoleAnalytics(auth, {
      siteUrl: String(req.query.siteUrl || ""),
      startDate: String(req.query.startDate || ""),
      endDate: String(req.query.endDate || ""),
      dimensions,
      rowLimit: Number(req.query.rowLimit || 1000),
    });
    res.json(result);
  } catch (err) {
    console.error("Search Console analytics failed:", err.message);
    res.status(400).json({ error: err.message || "Could not retrieve Search Console performance data." });
  }
});
app.get("/api/analytics/properties", async (_req, res) => {
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    res.json({ properties: await listGa4Properties(auth) });
  } catch (err) {
    console.error("GA4 properties.list failed:", err.message);
    res.status(502).json({ error: "Could not retrieve GA4 properties. Reconnect Google and confirm Analytics access." });
  }
});
app.get("/api/analytics/report", async (req, res) => {
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    res.json(await getGa4Report(auth, {
      propertyId: String(req.query.propertyId || ""),
      startDate: String(req.query.startDate || ""),
      endDate: String(req.query.endDate || ""),
    }));
  } catch (err) {
    console.error("GA4 report failed:", err.message);
    res.status(400).json({ error: err.message || "Could not retrieve GA4 report." });
  }
});
app.post("/api/search-console/sitemaps", async (req, res) => {
  const siteUrl = String(req.body?.siteUrl || "");
  const feedpath = String(req.body?.feedpath || "");
  if (!siteUrl || !feedpath) return res.status(400).json({ error: "siteUrl and feedpath are required." });
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const api = google.searchconsole({ version: "v1", auth });
    await api.sitemaps.submit({ siteUrl, feedpath });
    res.json({ ok: true, message: "Sitemap submission accepted by Google." });
  } catch (err) {
    console.error("Search Console sitemaps.submit failed:", err.message);
    res.status(502).json({ error: "Sitemap submission failed. Check property access and feedpath." });
  }
});
app.delete("/api/search-console/sitemaps", async (req, res) => {
  const siteUrl = String(req.query.siteUrl || "");
  const feedpath = String(req.query.feedpath || "");
  if (!siteUrl || !feedpath) return res.status(400).json({ error: "siteUrl and feedpath are required." });
  try {
    const auth = await getAuthorizedClient();
    if (!auth) return res.status(409).json({ error: "Google account is not connected. Visit /auth/google." });
    const api = google.searchconsole({ version: "v1", auth });
    await api.sitemaps.delete({ siteUrl, feedpath });
    res.json({ ok: true, message: "Sitemap deleted from this Search Console property." });
  } catch (err) {
    console.error("Search Console sitemaps.delete failed:", err.message);
    res.status(502).json({ error: "Sitemap deletion failed. Check property access and feedpath." });
  }
});

// Streamable HTTP MCP endpoint. Read tools are separate from explicitly confirmed write tools.
function buildMcpServer() {
  const server = new McpServer({ name: "orviynt-control-center", version: "0.2.0" });
  const textResult = (value) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });
  const withGoogle = async (work) => {
    const auth = await getAuthorizedClient();
    if (!auth) throw new Error("Google account is not connected. Reconnect at /auth/google.");
    return work(auth);
  };

  server.tool("search_console_list_sites", "Read the Google Search Console properties available to the connected Google account.", {}, async () =>
    textResult({ sites: await withGoogle(listSearchConsoleSites) }));
  server.tool("search_console_list_sitemaps", "Read sitemap submissions for a Search Console property.", {
    siteUrl: z.string().url(),
  }, async ({ siteUrl }) => textResult({ sitemaps: await withGoogle((auth) => listSitemaps(auth, siteUrl)) }));
  server.tool("search_console_performance", "Read Search Console clicks, impressions, CTR and average position. Dimensions can include date, query, page, country or device.", {
    siteUrl: z.string().url(),
    startDate: z.string(),
    endDate: z.string(),
    dimensions: z.array(z.enum(["date", "query", "page", "country", "device", "searchAppearance"])).default(["date"]),
    rowLimit: z.number().int().min(1).max(25000).default(1000),
  }, async (args) => textResult(await withGoogle((auth) => getSearchConsoleAnalytics(auth, args))));
  server.tool("ga4_list_properties", "List GA4 properties accessible to the connected Google account.", {}, async () =>
    textResult({ properties: await withGoogle(listGa4Properties) }));
  server.tool("ga4_report", "Read GA4 sessions, users, page views and conversions by date for a GA4 property.", {
    propertyId: z.string().regex(/^\d{5,}$/),
    startDate: z.string(),
    endDate: z.string(),
  }, async (args) => textResult(await withGoogle((auth) => getGa4Report(auth, args))));
  server.tool("search_console_submit_sitemap", "Submit a sitemap to Search Console. This changes the Google property. Only call after the user explicitly approves and set confirm to true.", {
    siteUrl: z.string().url(),
    feedpath: z.string().url(),
    confirm: z.literal(true).describe("Must be true only after the user explicitly approved this exact sitemap submission."),
  }, async ({ siteUrl, feedpath }) => textResult(await withGoogle(async (auth) => {
    const api = google.searchconsole({ version: "v1", auth });
    await api.sitemaps.submit({ siteUrl, feedpath });
    return { ok: true, message: "Sitemap submission accepted by Google.", siteUrl, feedpath };
  })));
  server.tool("search_console_delete_sitemap", "Delete a sitemap submission from Search Console. This is destructive. Only call after the user explicitly approves and set confirm to true.", {
    siteUrl: z.string().url(),
    feedpath: z.string().url(),
    confirm: z.literal(true).describe("Must be true only after the user explicitly approved this exact sitemap deletion."),
  }, async ({ siteUrl, feedpath }) => textResult(await withGoogle(async (auth) => {
    const api = google.searchconsole({ version: "v1", auth });
    await api.sitemaps.delete({ siteUrl, feedpath });
    return { ok: true, message: "Sitemap deleted from this Search Console property.", siteUrl, feedpath };
  })));
  return server;
}

app.post("/mcp", requireMcpAuth, async (req, res) => {
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("MCP request failed:", err.message);
    if (!res.headersSent) res.status(500).json({ error: "MCP request failed." });
  }
});
app.get("/mcp", requireMcpAuth, (_req, res) => res.status(405).json({ error: "Use POST for Streamable HTTP MCP requests." }));
app.delete("/mcp", requireMcpAuth, (_req, res) => res.status(405).json({ error: "This MCP endpoint is stateless." }));

async function start() {
  try {
    await initializeDatabase();
    app.listen(port, () => console.log(`ORVIYNT Control Center listening on port ${port}`));
  } catch (err) {
    console.error("Could not initialize PostgreSQL:", err.message);
    process.exit(1);
  }
}
start();
