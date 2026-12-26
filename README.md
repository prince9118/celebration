# December 25 Opt-In Email Service

A zero-dependency Node.js (>= 20) email service that schedules and sends an annual **December 25** greeting to your **consented, opt-in subscriber list**.

> **Important note:** It is not technically possible or legal to email "all users on the internet" — there is no global directory of email addresses, and unsolicited bulk mail violates anti-spam laws (CAN-SPAM, GDPR, etc.) and triggers ISP/provider blocks. This service is built strictly for recipients who explicitly opt in.

## Features

- **Web Frontend (`public/`):**
  - Public opt-in signup page (`/`) with live countdown to December 25
  - Admin dashboard (`/admin`) with KPI cards, subscriber search & filter tabs, CSV importer, custom email template editor with live HTML/text preview & placeholder chips, manual campaign trigger, and `.eml` outbox viewer
- **Signup web UI & API** (`GET /`, `POST /api/subscribe`, `GET /api/public/info`) with explicit consent checkbox and rate limiting
- **Double opt-in confirmation** (`GET /confirm?token=...`)
- **One-click unsubscribe** (`GET` and RFC 8058 `POST /unsubscribe?token=...`) with `List-Unsubscribe` and `List-Unsubscribe-Post` MIME headers
- **Timezone-aware Dec 25 scheduler** configured via `SEND_MONTH`, `SEND_DAY`, `SEND_TIME`, and `TIMEZONE`
- **Idempotent delivery log** (`data/delivery-log.json`) so restarting the server never sends duplicates for the same year
- **Three mail modes:**
  - `dry-run` (default): writes `.eml` preview files to `outbox/` without sending real emails
  - `smtp`: built-in SMTP client supporting implicit TLS (`465`), `STARTTLS` (`587`), and `AUTH PLAIN`
  - `resend`: direct HTTP API integration using Resend (`https://api.resend.com/emails`)
- **Batching, rate limiting, and exponential-backoff retries**
- **CSV importer** for pre-consented subscriber lists

## Architecture

```mermaid
flowchart LR
  UI["Frontend (public/)"] --> Server["HTTP Server (src/server.js)"]
  CLI["CLI (src/cli.js)"] --> Campaign["Campaign Runner (src/campaign.js)"]
  Server --> Processor["Email Checker & Processor (src/emailProcessor.js)"]
  Server --> Store["JSON Store (src/store.js)"]
  Server --> Campaign
  Scheduler["Timezone Scheduler (src/scheduler.js)"] --> Campaign
  Campaign --> Store
  Campaign --> Template["Template Renderer (src/template.js)"]
  Campaign --> Mailer["Mailer (src/mailer.js)"]
  Processor --> Store
  Processor --> Mailer
  Mailer --> DryRun["outbox/*.eml (dry-run)"]
  Mailer --> SMTP["SMTP / STARTTLS"]
  Mailer --> Resend["Resend HTTP API"]
```

### Module Breakdown

| Path | Responsibility |
| --- | --- |
| `src/server.js` | Serves `public/` assets, public signup/check/confirm/unsubscribe routes, and Bearer-protected `/api/admin/*` endpoints |
| `src/config.js` | Loads `.env` and validates server, schedule, rate-limit, SMTP, and Resend settings |
| `src/store.js` | Atomic JSON persistence for `data/subscribers.json`, `data/delivery-log.json`, and `data/template.json` |
| `src/emailProcessor.js` | Validates syntax, detects disposable domains and role-based prefixes, suggests domain typos, checks MX records, and processes `verify` / `subscribe` / `send-test` actions |
| `src/template.js` | Renders HTML-escaped `text/plain` and `text/html` emails with `{{name}}`, `{{year}}`, `{{nextYear}}`, and `{{fromName}}` placeholders |
| `src/mailer.js` | Builds RFC 5322 `multipart/alternative` MIME messages with `List-Unsubscribe` headers and sends via `dry-run`, `smtp`, or `resend` |
| `src/campaign.js` | Runs idempotent yearly campaigns with batching, per-second rate limiting, and exponential-backoff retries |
| `src/scheduler.js` | Polls `Intl.DateTimeFormat` in `TIMEZONE` and triggers the campaign once per year on `SEND_MONTH`/`SEND_DAY` at `SEND_TIME` |
| `src/cli.js` | CLI entry point for `preview`, `send`, and `import` |
| `public/` | Festive signup page (`index.html`, `app.js`), admin dashboard (`admin.html`, `admin.js`), snowfall canvas (`snow.js`), and shared styles (`styles.css`) |

## Quick Start

1. Copy `.env.example` to `.env` and update your values:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Run the automated test suite:

   ```powershell
   npm test
   ```

3. Generate a sample December 25 email preview (`.eml` file saved under `outbox/preview/`):

   ```powershell
   npm run preview
   ```

4. Start the server and scheduler (starts in safe `dry-run` mode by default):

   ```powershell
   npm start
   ```

   Open `http://localhost:3000` in your browser to see the opt-in signup page.

## CLI Commands

```powershell
# Render a sample Dec 25 email preview to outbox/preview/
node src/cli.js preview --year 2026

# Import a CSV of already-consented opt-in subscribers
node src/cli.js import data/sample-subscribers.csv --consent-source "website-optin"

# Manually run the campaign (respects MAIL_MODE in .env; pass --dry-run to force preview)
node src/cli.js send --year 2026 --dry-run
node src/cli.js send --year 2026 --limit 10
```

## Admin API Endpoints

All `/api/admin/*` routes require `Authorization: Bearer <ADMIN_TOKEN>`.

- `GET /api/admin/status` — subscriber counts, schedule info, and campaign delivery progress
- `GET /api/admin/subscribers` — list subscribers (tokens redacted)
- `POST /api/admin/subscribers/import` — import pre-consented subscribers from CSV or JSON
- `GET /api/admin/template`, `PUT /api/admin/template`, `DELETE /api/admin/template` — view, save, or reset the custom December 25 email template (supports `{{name}}`, `{{year}}`, `{{nextYear}}`, `{{fromName}}`)
- `GET /api/admin/preview?name=...&year=...` and `POST /api/admin/preview` — render live HTML/text previews of the saved or draft template
- `GET /api/admin/outbox` and `GET /api/admin/outbox/file?folder=...&file=...` — inspect generated `.eml` files
- `POST /api/admin/campaign/run` — manually trigger a send (`{ "year": 2026, "dryRun": true, "limit": 10 }`)

## Going Live Checklist

Before switching `MAIL_MODE` from `dry-run` to `smtp` or `resend`:

1. Set a strong `ADMIN_TOKEN`, public HTTPS `BASE_URL`, real `FROM_EMAIL`, and real physical `MAILING_ADDRESS` in `.env`.
2. Verify your sending domain with **SPF**, **DKIM**, and **DMARC** DNS records.
3. Send a test email to your own inbox first (`--limit 1`).
4. Ensure every recipient in `data/subscribers.json` has verifiable opt-in consent.
5. Check your email provider's daily sending limits and warm up gradually for large lists.
