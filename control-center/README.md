# ORVIYNT Control Center

A separate backend foundation for securely connecting ORVIYNT Studio services. The first integration is Google Search Console using Google OAuth 2.0.

## Current scope

- Google OAuth consent flow with the Search Console management scope (`https://www.googleapis.com/auth/webmasters`).
- OAuth access and refresh tokens encrypted at rest with AES-256-GCM and stored in PostgreSQL.
- Protected API routes for listing Search Console properties and listing, submitting, or deleting sitemaps.
- No credentials, access tokens, or refresh tokens are committed to Git.
- No changes are made to the existing ORVIYNT Studio website by this scaffold.

## Setup

1. Use Node.js 20 or newer.
2. Create a PostgreSQL database with a provider that supports persistent storage. A managed PostgreSQL service such as Neon or Supabase may be suitable; check its current free-tier limits, inactivity rules, and retention policy before relying on it.
3. Copy `.env.example` to `.env`.
4. Set `DATABASE_URL` to the provider's PostgreSQL connection string. Keep the full URL private.
5. Set `DATABASE_SSL=true` if the provider requires TLS. Certificate verification remains enabled; do not disable it to work around certificate errors.
6. In Google Cloud, create an OAuth 2.0 Client ID of type **Web application**.
7. Add the exact redirect URI from `GOOGLE_REDIRECT_URI` to the OAuth client.
8. Enable the Google Search Console API in the same Google Cloud project.
9. Run `npm install` then `npm start`. The application creates its token table automatically before accepting requests.
10. Open `/auth/google` and approve access with the Google account that owns or has full access to the Search Console property.

## Render deployment

- Root Directory: `control-center`
- Build Command: `npm install`
- Start Command: `npm start`
- Add `DATABASE_URL`, `DATABASE_SSL`, and the other required environment variables in the Render service's Environment settings.
- For a PostgreSQL provider that requires TLS, use `DATABASE_SSL=true`.
- Render Free web services can spin down after inactivity. The external database stores OAuth tokens independently of the web service filesystem.

## Protected endpoints

Send `x-admin-key: <ADMIN_API_KEY>` with requests to `/api/*`.

- `GET /api/search-console/sites`
- `GET /api/search-console/sitemaps?siteUrl=<encoded-property-url>`
- `POST /api/search-console/sitemaps` with JSON `{ "siteUrl": "...", "feedpath": "..." }`
- `DELETE /api/search-console/sitemaps?siteUrl=...&feedpath=...`

Google only permits actions supported by its Search Console API. URL Inspection API can inspect indexing status for a URL, but it does not provide a general-purpose request-indexing operation for ordinary business pages. The Search Console UI remains necessary for manual indexing requests.

## Security notes

- Keep `.env` private and never paste OAuth client secrets, database URLs, admin keys, or tokens into chat.
- Use HTTPS in production. Set `GOOGLE_REDIRECT_URI` to the deployed HTTPS callback URL.
- Restrict the OAuth consent screen to test users while developing if the app is not yet verified.
- The `webmasters` scope grants broad Search Console access. Grant it only to the Google account and properties you intend to manage.
- The API key protects this initial backend surface; before public launch, put it behind a proper authenticated admin UI and rotate secrets if exposed.
