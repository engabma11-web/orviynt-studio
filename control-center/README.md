# ORVIYNT Control Center

A private operations service for ORVIYNT Studio. It connects Google Search Console and Google Analytics 4, provides a browser dashboard, and exposes a protected Streamable HTTP MCP endpoint.

## Included

- Google OAuth 2.0 with Search Console management and Google Analytics read-only scopes.
- OAuth access and refresh tokens encrypted at rest with AES-256-GCM in PostgreSQL.
- Browser dashboard at `/dashboard`, protected by a server-side admin-key login session.
- Search Console property, sitemap and performance reporting.
- GA4 property discovery and daily reports (sessions, users, page views and conversions).
- Streamable HTTP MCP endpoint at `/mcp` with separate read tools and explicit-confirmation sitemap write tools.
- Existing ORVIYNT Studio website is not changed by this service.

## Setup

1. Use Node.js 20 or newer.
2. Use a persistent PostgreSQL database.
3. Copy `.env.example` to `.env` and fill every required value.
4. Set `DATABASE_SSL=true` if the database provider requires TLS. Certificate verification remains enabled.
5. In Google Cloud, configure a Web OAuth client and add the exact deployed callback URL, `https://YOUR-SERVICE.onrender.com/oauth2callback`.
6. Enable **Google Search Console API**, **Google Analytics Data API**, and **Google Analytics Admin API** in the same Google Cloud project.
7. Deploy with Root Directory `control-center/`, Build Command `npm install`, Start Command `npm start`.
8. Open `/auth/google` and approve both requested scopes with the Google account that owns the relevant properties.
9. Open `/dashboard` and sign in with the private `ADMIN_API_KEY`.

### Important: re-authorize Google once

The original connection only requested Search Console access. This version also requests `https://www.googleapis.com/auth/analytics.readonly`. After deployment, visit `/auth/google` again and approve the expanded access. The existing encrypted token record is retained and refreshed with the new grant.

If the OAuth consent screen is in Testing mode, make sure the Google account is listed as a test user.

## Dashboard

- URL: `/dashboard`
- Login uses `ADMIN_API_KEY`; the key is exchanged server-side and is not stored in local storage or browser JavaScript.
- Dashboard session is held in a signed, HTTP-only, same-site cookie.
- Search Console metrics include clicks, impressions, CTR and impression-weighted average position.
- GA4 properties are discovered from the connected Google account. Select a property to load sessions, users, page views and conversions.
- Search Console data may be delayed by Google. The dashboard requests final data and uses a recent completed date range.

## REST API

Send `x-admin-key: <ADMIN_API_KEY>` with requests to `/api/*`.

- `GET /api/search-console/sites`
- `GET /api/search-console/sitemaps?siteUrl=<encoded-property-url>`
- `GET /api/search-console/analytics?siteUrl=...&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&dimensions=date`
- `POST /api/search-console/sitemaps` with JSON `{ "siteUrl": "...", "feedpath": "..." }`
- `DELETE /api/search-console/sitemaps?siteUrl=...&feedpath=...`
- `GET /api/analytics/properties`
- `GET /api/analytics/report?propertyId=NUMERIC_ID&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD`

## MCP

- Endpoint: `https://YOUR-SERVICE.onrender.com/mcp`
- Transport: Streamable HTTP (stateless).
- Authentication: HTTP Bearer token equal to the private `ADMIN_API_KEY`.
- Read tools: `search_console_list_sites`, `search_console_list_sitemaps`, `search_console_performance`, `ga4_list_properties`, `ga4_report`.
- Write tools: `search_console_submit_sitemap`, `search_console_delete_sitemap`.
- Write tools require a `confirm: true` argument. The calling assistant must obtain the user's explicit approval for the exact sitemap action before invoking them.
- Do not publish the admin key in a public repository, URL, prompt, or chat. Configure it only in the MCP client's secure authentication/header settings if supported.

A running MCP endpoint does not automatically connect itself to ChatGPT. The user must add the remote MCP server in a ChatGPT client/workspace that supports custom MCP connectors and configure its authentication. Availability of write actions depends on the ChatGPT plan, workspace policy and connector approval settings.

## Security and operational limits

- Never commit or paste OAuth client secrets, database URLs, admin keys, or access tokens.
- Use HTTPS in production. Keep the Google OAuth redirect URI exact.
- Restrict OAuth test users during development and review Google's verification requirements before public distribution.
- The `webmasters` scope grants Search Console management access; `analytics.readonly` is read-only for Analytics.
- MCP exposes destructive actions separately from read-only tools. A `confirm: true` field is an additional server-side guard, not a substitute for the assistant obtaining user approval.
- Google Search Console API can submit/delete sitemaps and read search analytics. It does not provide a general-purpose URL indexing request for ordinary business pages; use the Search Console UI for manual indexing requests.
- Render Free services may sleep after inactivity. The external PostgreSQL database retains the encrypted OAuth tokens.
