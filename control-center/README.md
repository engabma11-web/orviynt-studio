# ORVIYNT Control Center

A separate backend foundation for securely connecting ORVIYNT Studio services. The first integration is Google Search Console using Google OAuth 2.0.

## Current scope

- Google OAuth consent flow with the Search Console management scope (`https://www.googleapis.com/auth/webmasters`).
- Encrypted-at-rest storage for OAuth tokens in SQLite.
- Protected API routes for listing Search Console properties and listing, submitting, or deleting sitemaps.
- No credentials, access tokens, or refresh tokens are committed to Git.
- No changes are made to the existing ORVIYNT Studio website by this scaffold.

## Setup

1. Use Node.js 20 or newer.
2. Copy `.env.example` to `.env` and fill in secrets locally.
3. In Google Cloud, create an OAuth 2.0 Client ID of type **Web application**.
4. Add the exact redirect URI from `GOOGLE_REDIRECT_URI` to the OAuth client.
5. Enable the Google Search Console API in the same Google Cloud project.
6. Run `npm install` then `npm start`.
7. Open `/auth/google` and approve access with the Google account that owns or has full access to the Search Console property.

## Protected endpoints

Send `x-admin-key: <ADMIN_API_KEY>` with requests to `/api/*`.

- `GET /api/search-console/sites`
- `GET /api/search-console/sitemaps?siteUrl=<encoded-property-url>`
- `POST /api/search-console/sitemaps` with JSON `{ "siteUrl": "...", "feedpath": "..." }`
- `DELETE /api/search-console/sitemaps?siteUrl=...&feedpath=...`

Google only permits actions supported by its Search Console API. URL Inspection API can inspect indexing status for a URL, but it does not provide a general-purpose request-indexing operation for ordinary business pages. The Search Console UI remains necessary for manual indexing requests.

## Security notes

- Keep `.env` private and never paste OAuth client secrets or tokens into chat.
- Use HTTPS in production. Set `BASE_URL` and `GOOGLE_REDIRECT_URI` to the deployed HTTPS origin.
- Restrict the OAuth consent screen to test users while developing if the app is not yet verified.
- The `webmasters` scope grants broad Search Console access. Grant it only to the Google account and properties you intend to manage.
- The API key protects this initial backend surface; before public launch, put it behind a proper authenticated admin UI and rotate secrets if exposed.
