# SitePilot AI

> **Don't just find website problems. Help fix them.**

SitePilot AI is a clean-room, full-stack website auditing and controlled improvement platform built as a portfolio software engineering project. It runs real PageSpeed Insights audits across **Performance**, **SEO**, **Accessibility**, and **Best Practices**, explains issues in **Simple Mode** (business owners) and **Developer Mode** (engineers) via **Google Gemini**, and manages proposed improvements through a human-approved **Fix Approval Centre** with controlled **GitHub App** pull requests.

## Core Workflow

`Website → Scan → Audit → Finding → AI Explanation → Recommendation → Fix Proposal → Human Approval → GitHub Branch → Pull Request → Rescan → Comparison`

## Key Features

- **Firebase Authentication & Profile Lifecycle**: Server-verified Firebase ID tokens and HttpOnly session cookies with revocation checking, HMAC double-submit CSRF protection on cookie mutations, idempotent profile bootstrap, and soft archival.
- **Website Management & SSRF Protection**: Canonical origin normalization, soft archival (`DELETE` sets `archived_at` and reserves canonical URLs returning `409 SITE_ARCHIVED`), exact same-origin scan policy, and strict numeric 32-bit IPv4 / 128-bit `BigInt` IPv6 CIDR + DNS validation (blocking all non-global IANA special-purpose ranges including `100::/64`, `100:0:0:1::/64`, `2001::/23`, `3fff::/20`, `5f00::/16`, `192.88.99.0/24`, IPv4-mapped IPv6, and metadata).
- **Four-Category Audit Engine**: PageSpeed Insights v5 integration supporting mobile, desktop, and both-device scans across Performance, SEO, Accessibility, and Best Practices with versioned JSONB metadata, deterministic SHA-256 finding fingerprinting, historical report access on archived sites, and before/after comparisons.
- **Atomic Quotas & Distributed Rate Limiting**: PostgreSQL-backed conditional upserts enforcing daily scan quota (default 3/UTC day, all-or-nothing for both-device scans), AI request quota, and distributed burst limiting (5 scan requests / 60s across instances).
- **Google Gemini AI (`@google/genai`)**: Official Interactions API adapter (`store: false`, configurable `GEMINI_MODEL`, default `gemini-helium`), strict Zod + JSON Schema validation, prompt-injection delimiter isolation, secret redaction (including unquoted `.env` assignments), Simple Mode and Developer Mode explanations, and structured recommendations.
- **Fix Approval Centre**: State-machine proposals (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `REJECTED`) with row-level `FOR UPDATE` locking, complete reviewer-visible content-hash binding, authoritative server-fetched base commit SHAs, active-lease rejection guards (`409 EXECUTION_IN_PROGRESS`), and an append-only review audit log. AI output is never treated as approval.
- **GitHub App Controlled Execution**: Verified OAuth user-authorization installation connection (single-use hashed state, conservative org-admin policy, direct arbitrary installation-ID binding disabled), dedicated least-privilege `sitepilot_webhook` role for deduplicated HMAC webhook sync, strict POSIX `path-guard` allowlisting, pre-write secret scanning, lease-fenced execution with deterministic branch/PR recovery, and pull requests (never modifies default branch, never auto-merges).

## Technology Stack

| Layer | Technology |
|---|---|
| Frontend / Server | Next.js App Router, React, TypeScript, Tailwind CSS |
| Authentication | Firebase Authentication + Firebase Admin SDK |
| Database | PostgreSQL 18 (`pg` + Google Cloud SQL Connector) |
| Schema Migrations | Flyway `V1`–`V4` (strict separation of `sitepilot_owner`, `sitepilot_app`, and `sitepilot_webhook` roles) |
| AI | Google Gemini (`@google/genai` Interactions API) |
| Auditing | Google PageSpeed Insights API v5 |
| Source Control Integration | GitHub App REST API + HMAC-SHA256 webhooks |
| Testing | Vitest (unit, security, PostgreSQL 18 integration) + Playwright (desktop & mobile) |
| Hosting Target | Google Cloud Run + Cloud SQL + Secret Manager *(reference only — not deployed for academic submission)* |

## External Integration Verification Status

All external integrations are implemented in production code with strict validation and honest unconfigured-provider errors (`503`). In the cloud verification environment without live external keys:

- **Live verified locally:** PostgreSQL `18.7` (`sitepilot_owner`, `sitepilot_app`, `sitepilot_webhook`, Flyway `V1`–`V4`, forced RLS on all 16 application tables).
- **Emulated / mocked only:** Firebase Authentication (local Auth Emulator), PageSpeed Insights v5 (`fetch`/`dns.lookup` stubs), Gemini Interactions API (`@google/genai` mock), and GitHub App OAuth/API/PR/webhooks (local mock HTTP server).
- **Not yet live-tested:** Live Firebase project, live PageSpeed Insights API, live Gemini API, live GitHub App OAuth/webhooks/PRs, and Cloud Run/Cloud SQL deployment. See [External Integration Verification Report](docs/EXTERNAL_INTEGRATION_VERIFICATION.md) for exact evidence and missing prerequisites.

## Quick Start (Local Development)

### Prerequisites
- Node.js `26.15.1` Active LTS (pinned in `.node-version`; `package.json` requires `>= 26.0.0`) and npm >= 10.0.0
- Docker & Docker Compose (for PostgreSQL 18 + Flyway 11)

### 1. Install Dependencies & Configure Environment
```bash
npm ci
cp .env.example .env.local
```
Fill in `.env.local` with your Firebase, Gemini, PageSpeed Insights, and (optionally) GitHub App credentials. Never commit `.env.local`.

### 2. Start PostgreSQL 18 & Apply Flyway V1–V4 Migrations
```bash
docker compose up -d --wait postgres
docker compose run --rm flyway migrate
```
See [docs/DEVELOPMENT_GUIDE.md](docs/DEVELOPMENT_GUIDE.md) for details on role separation (`sitepilot_owner`, `sitepilot_app`, and `sitepilot_webhook`).

### 3. Run the Application
```bash
npm run dev
```
Open `http://localhost:3000`. Health check is available at `GET /api/health`.

## Testing & Verification Commands

```bash
npm run typecheck                                        # Strict TypeScript checking
npm run lint                                             # ESLint checks
npm test                                                 # Unit & security tests
RUN_PG_TESTS=true npm run test:integration               # Real PostgreSQL 18 RLS, webhook role & route tests
npm run test:e2e -- tests/e2e/public-and-nav.spec.ts     # Public desktop & mobile Playwright E2E
npm run build                                            # Production Next.js standalone build
npm audit --omit=dev --audit-level=high                  # Production dependency audit
npm audit --audit-level=high                             # Full dependency audit (including dev tooling)
git diff --check                                         # Whitespace & conflict marker check
```

For authenticated Firebase Auth Emulator E2E (`PLAYWRIGHT_AUTH_E2E=true`), see [docs/DEVELOPMENT_GUIDE.md](docs/DEVELOPMENT_GUIDE.md).

## Documentation

- [Architecture & Diagrams](docs/ARCHITECTURE.md)
- [Master Project Specification](docs/MASTER_PROJECT_SPEC.md)
- [Database Schema & RLS](docs/DATABASE_SCHEMA.md)
- [API Specification](docs/API_SPEC.md)
- [Security Architecture](docs/SECURITY.md)
- [Development Guide](docs/DEVELOPMENT_GUIDE.md)
- [Deployment Guide (Cloud Run + Cloud SQL)](docs/DEPLOYMENT_GUIDE.md)
- [External Integration Verification](docs/EXTERNAL_INTEGRATION_VERIFICATION.md)
- [Decision Log](docs/DECISION_LOG.md)
- [Build Progress](docs/BUILD_PROGRESS.md)
- [Known Limitations](docs/KNOWN_LIMITATIONS.md)
- [Resume Project Description](docs/RESUME_PROJECT_DESCRIPTION.md)

## Security & External Configuration

All external secrets stay strictly server-side (Google Secret Manager in production). Browser bundles receive only public `NEXT_PUBLIC_FIREBASE_*` keys. See [docs/SECURITY.md](docs/SECURITY.md) for the full threat model and verification checklist.

## License

MIT License — see [LICENSE](LICENSE).
