# SitePilot AI — Development Guide

## Prerequisites

- **Node.js**: >= 22.0.0 (`npm` >= 10.0.0)
- **Docker** & **Docker Compose** (for PostgreSQL 18 + Flyway 11)

## Local Setup

1. Clone or open this clean-room repository.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy environment template:
   ```bash
   cp .env.example .env.local
   ```
4. Start PostgreSQL 18 and run Flyway migrations:
   ```bash
   docker compose up -d --wait postgres
   docker compose run --rm flyway migrate
   ```
   - `sql/init/00-roles.sql` bootstraps two roles:
     - `sitepilot_owner`: DDL owner used exclusively by Flyway.
     - `sitepilot_app`: restricted runtime role (`NOBYPASSRLS`, no `DELETE` on history).
5. Start development server:
   ```bash
   npm run dev
   ```

## External Credentials

Populate `.env.local` for live integrations (never commit `.env.local`):

- **Firebase Auth & Admin**: `NEXT_PUBLIC_FIREBASE_*`, `FIREBASE_PROJECT_ID`, and either `FIREBASE_SERVICE_ACCOUNT_JSON` or Application Default Credentials. For local testing without cloud auth, set `FIREBASE_AUTH_EMULATOR_HOST`.
- **PageSpeed Insights API**: `PAGESPEED_API_KEY` (enable PageSpeed Insights API in Google Cloud).
- **Google Gemini AI**: `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-helium`).
- **GitHub App**: `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY` (PEM with `\\n` escaped newlines), `GITHUB_WEBHOOK_SECRET`. Minimum App permissions: `contents: write`, `pull_requests: write`, `metadata: read`.

## Running Tests

```bash
npm run typecheck
npm run lint
npm test
RUN_PG_TESTS=true npm run test:integration
npm run test:e2e
npm run build
```

Note: PostgreSQL integration tests execute directly against the restricted `sitepilot_app` role to verify RLS, `42501` DELETE denial, atomic quotas, concurrency races, and archival semantics.
