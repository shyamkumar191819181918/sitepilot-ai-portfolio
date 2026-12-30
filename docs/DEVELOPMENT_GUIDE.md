# SitePilot AI — Development Guide

## Prerequisites

- **Node.js**: `26.15.1` Active LTS (pinned in `.node-version`; `package.json` requires `>= 26.0.0`, `npm` >= 10.0.0)
- **Docker** & **Docker Compose** (for PostgreSQL 18 + Flyway 11)

## Local Setup

1. Clone or open this repository.
2. Install dependencies strictly from the lockfile:
   ```bash
   npm ci
   ```
3. Copy the environment template:
   ```bash
   cp .env.example .env.local
   ```
4. Start PostgreSQL 18 and apply Flyway `V1`–`V4` migrations:
   ```bash
   docker compose up -d --wait postgres
   docker compose run --rm flyway migrate
   ```
   - `sql/init/00-roles.sql` bootstraps three least-privilege roles (all `NOSUPERUSER`, `NOBYPASSRLS`):
     - `sitepilot_owner`: DDL owner used exclusively by Flyway migrations (`V1`–`V4`). Never used at runtime.
     - `sitepilot_app`: restricted application runtime role (`FORCE ROW LEVEL SECURITY` scoped by transaction-local `app.current_user_uid`, no `DELETE` on retained history tables, zero access to `github_webhook_deliveries`).
     - `sitepilot_webhook`: dedicated webhook-processing role (`FORCE ROW LEVEL SECURITY` scoped by transaction-local `app.webhook_installation_id`, restricted to `github_webhook_deliveries`, `github_installations`, and `github_repositories`, with column-level `UPDATE` privileges enforced by `V4__webhook_column_privileges.sql`).
5. Start the local development server (or build and run standalone):
   ```bash
   npm run dev
   ```
   Verify readiness via:
   ```bash
   curl http://127.0.0.1:3000/api/health
   ```

## External Credentials

Populate `.env.local` for live integrations (never commit `.env.local` — it is Git-ignored):

- **Firebase Auth & Admin**: `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`, `FIREBASE_PROJECT_ID`, and either `FIREBASE_SERVICE_ACCOUNT_JSON` or Application Default Credentials. For local testing without a live Firebase project, set `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099` and `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099` (loopback-only on the client).
- **PageSpeed Insights API**: `PAGESPEED_API_KEY` (enable PageSpeed Insights API in Google Cloud).
- **Google Gemini AI**: `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-helium`).
- **GitHub App**: `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY` (PEM with `\\n` escaped newlines), `GITHUB_WEBHOOK_SECRET`. Configure Callback URL `/api/github/callback`, separate Setup URL `/github/setup`, **OAuth-during-install disabled**, Webhook URL `/api/github/webhook`, and minimum permissions: Repository `Contents` (Read & Write), `Pull requests` (Read & Write), `Metadata` (Read-only), and Organization `Members` (Read-only).

## Firebase Auth Emulator Setup (Local Authenticated E2E)

`firebase-tools@16.0.1` is pinned in `devDependencies` (never bundled into production). Build with emulator config and execute:

```bash
echo '{"emulators":{"auth":{"host":"127.0.0.1","port":9099}}}' > /tmp/firebase.ci.json
PLAYWRIGHT_AUTH_E2E=true \
APP_URL=http://127.0.0.1:3000 \
DATABASE_URL=postgresql://sitepilot_app:local_dev_app_password_change_me@127.0.0.1:5432/sitepilot \
DATABASE_WEBHOOK_URL=postgresql://sitepilot_webhook:local_dev_webhook_password_change_me@127.0.0.1:5432/sitepilot \
FIREBASE_PROJECT_ID=demo-sitepilot-ci \
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 \
NEXT_PUBLIC_FIREBASE_API_KEY=demo-ci-emulator-api-key \
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=demo-sitepilot-ci.firebaseapp.com \
NEXT_PUBLIC_FIREBASE_PROJECT_ID=demo-sitepilot-ci \
NEXT_PUBLIC_FIREBASE_APP_ID=1:000000000000:web:demositepilotci \
NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 \
CSRF_SECRET=ci-only-ephemeral-csrf-secret-value-123456 \
./node_modules/.bin/firebase emulators:exec --config /tmp/firebase.ci.json --only auth --project demo-sitepilot-ci \
  "npx playwright test tests/e2e/authenticated-workflows.spec.ts --reporter=list,json"
```

## Running Tests & Verification

```bash
npm run typecheck                                        # Strict TypeScript checking
npm run lint                                             # ESLint checks
npm test                                                 # Unit & security tests (Vitest)
RUN_PG_TESTS=true \
  DATABASE_URL=postgresql://sitepilot_app:local_dev_app_password_change_me@127.0.0.1:5432/sitepilot \
  DATABASE_WEBHOOK_URL=postgresql://sitepilot_webhook:local_dev_webhook_password_change_me@127.0.0.1:5432/sitepilot \
  npm run test:integration                               # PG18 RLS, webhook role, OAuth, Scan & AI route tests
npm run test:e2e -- tests/e2e/public-and-nav.spec.ts     # Public desktop & mobile Playwright E2E
npm run build                                            # Production Next.js standalone build
npm audit --omit=dev --audit-level=high                  # Production dependency audit
npm audit --audit-level=high                             # Full dependency audit (including dev tooling)
```

Note: PostgreSQL integration tests execute directly against both restricted roles (`sitepilot_app` and `sitepilot_webhook`) to verify `FORCE ROW LEVEL SECURITY`, `42501` privilege denials (including V4 column-level `UPDATE` restrictions), atomic quotas, concurrency races, archival semantics, and webhook isolation. Standard `npm run test:e2e` without `PLAYWRIGHT_AUTH_E2E=true` skips the emulator-only authenticated spec.
