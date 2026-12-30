# SitePilot AI — Build Progress Ledger

Last updated: 2026-12-30

| Stage | Scope | Status | Verification Evidence |
|---|---|---|---|
| Stage 0 | Clean-room project, Git `main`, Next.js 16 + TS + Tailwind v4, Docker Compose PG18 + Flyway v2, landing page, CI workflow, docs | VERIFIED | `tsc --noEmit`, `eslint .`, `next build`, Flyway v2 applied on PostgreSQL 18.7 |
| Stage 1 | Firebase Auth + Admin verification, HttpOnly session cookie + CSRF, profile bootstrap/archive, site CRUD + soft archive (`409 SITE_ARCHIVED`), SSRF/DNS guard, same-origin policy, PageSpeed v5 scanner | VERIFIED (LOCAL / MOCKED PSI) | `url-guard`, `scanner-normalize`, `scans-and-ai-routes.test.ts` (real route handlers + mocked `fetch`/`dns.lookup`), live Firebase Auth Emulator E2E; live PageSpeed requires `PAGESPEED_API_KEY` |
| Stage 2 | 4 audit categories, versioned JSONB metadata, deterministic finding fingerprints, historical reads on archived sites, before/after comparisons | VERIFIED (LOCAL/DB) | `scanner-normalize.test.ts` + `postgres-rls-and-repos.test.ts` + `scans-and-ai-routes.test.ts` |
| Stage 3 | Official `@google/genai` Interactions API adapter (`store: false`, `gemini-helium`), prompt-injection isolation, secret redaction, Simple/Developer Mode explanations, recommendations, shared `UsageRepository` | VERIFIED (LOCAL / MOCKED GEMINI) | `ai-prompts-and-mapping.test.ts` + `scans-and-ai-routes.test.ts` (real route handlers + mocked `@google/genai`); live Gemini API calls require `GEMINI_API_KEY` |
| Stage 4 | Fix Proposals (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `REJECTED`), review history audit log, row-locked concurrent approve/reject race, content-hash binding | VERIFIED (LOCAL/DB/E2E) | PG18 integration tests + authenticated Firebase Auth Emulator E2E (`desktop` + `mobile`) |
| Stage 4.5 | Full PostgreSQL 18 repository layer, `FORCE ROW LEVEL SECURITY`, composite FKs, atomic reservation lock order, distributed burst limiter, archival-safe finalization, restricted `sitepilot_app` & `sitepilot_webhook` roles | VERIFIED | 18/18 PostgreSQL 18.7 integration tests passed under `sitepilot_app` & `sitepilot_webhook` roles |
| Stage 4.6 | Production multi-stage Dockerfile (Node 26.15.1-alpine digest-pinned), Cloud SQL Connector support, Cloud Run & Secret Manager deployment guide | IMPLEMENTED / BLOCKED (EXTERNAL) | Standalone build & runner verified under Node 26.15.1; live Cloud Run + Cloud SQL deployment requires owner-selected billing-enabled GCP project & secrets |
| Stage 5 | GitHub App RS256 JWT + short-lived installation token client, dedicated `/github/setup` Setup URL + OAuth callback, tree/file inspection, honest heuristic mapping, unified diff proposal generator, pre-write secret scan, stale base-commit rejection, feature-branch PR execution | VERIFIED (LOCAL / MOCK GITHUB) | `github-oauth-routes.test.ts` + `github-ownership-and-leases.test.ts` (mock GitHub HTTP server + PG18, including fresh 1-branch/1-commit/1-PR execution, webhook matrix, slash branches); live OAuth/PR requires dedicated test repo + GitHub App credentials |
| Stage 6 | All UI screens, responsive design, accessibility primitives, automated tests, dependency audit, secret scan, docs, resume summary, MIT license | VERIFIED (LOCAL) | `typecheck`, `lint`, Playwright desktop+mobile (public + authenticated Emulator E2E), `next build` (14 pages + 34 API routes) |
| Security Hardening + Final Acceptance Fixes (F1–F5, A1–A13, V3–V4) | Flyway V3 & V4 (column-level `UPDATE` privileges for `sitepilot_webhook`, GUC trust boundary documented), `/github/setup` flow (OAuth-during-install disabled), `?next=` login redirect validation, strict webhook `app_id`/`account_id` (legacy `NULL` fails closed) + preserved/fetched `default_branch` + streaming raw-byte HMAC + fatal UTF-8 decode, segment-wise slash-branch ref encoding (`release/v1.2`), Node `26.15.1` Active LTS standardization (`.node-version`, `package.json`, `Dockerfile` digest, `ci.yml`), digest-pinned Postgres/Flyway images, pinned `firebase-tools@16.0.1`, standalone Playwright runner (`scripts/run-standalone.mjs`), tightened secret scanner + full `npm audit --audit-level=high` gate, consistent lock ordering, nested `.git` rejection, strict `a/`/`b/` diff headers, PR recovery `headSha` persistence, no-op retry guard, PG `now()` expiry checks | MERGED TO `main` (PR #1 `d3824ab`, PR #2 `29a8263`) | Merged on `main` @ `4903097`; all local & CI checks pass under Node `v26.15.1` (zero `EBADENGINE` warnings); UI/a11y/overflow verified across 14 routes × 5 viewports |

## Test Summary (Latest Run — Node `v26.15.1` LTS)

- `npm ci`: PASS (1053 packages installed, zero `EBADENGINE` warnings)
- `npm run typecheck`: PASS (0 errors)
- `npm run lint`: PASS (0 errors, 0 warnings)
- `npm test` (`tests/unit` + `tests/security`): PASS (**5 files, 132/132 tests**)
- `RUN_PG_TESTS=true ... npm run test:integration` (PG 18.7, Flyway V4, `sitepilot_app` + `sitepilot_webhook` roles): PASS (**4 files, 18/18 tests** — `github-ownership-and-leases`, `github-oauth-routes`, `scans-and-ai-routes`, `postgres-rls-and-repos`)
- `npm run build` (Next.js 16.5.3 Turbopack standalone): PASS (**14 pages + 34 API routes**, 49 build entries including `/_not-found`)
- `npm run test:e2e -- tests/e2e/public-and-nav.spec.ts` (standalone server, Desktop Chrome + Mobile Pixel 7): PASS (**8/8 passed**, zero `next start` warnings)
- Authenticated Firebase Auth Emulator E2E (`./node_modules/.bin/firebase emulators:exec --only auth --project demo-sitepilot-ci "npx playwright test tests/e2e/authenticated-workflows.spec.ts --reporter=list,json"`): PASS (**2/2 passed**, 0 skipped, 0 unexpected, 0 flaky — Desktop Chrome + Mobile Pixel 7)
- `npm audit --omit=dev --audit-level=high`: PASS (**0 vulnerabilities**)
- `npm audit --audit-level=high`: PASS (**7 moderate advisories** strictly in `devDependencies` from `firebase-tools@16.0.1`; 0 high/critical)
- `git diff --check`: PASS
- Static secret scan (tracked & untracked): CLEAN
- Flyway V4 & role verification: `Schema version: 4` (`V1`, `V2`, `V3`, `V4` all `Success`)

## Remaining External Blockers (Owner Action Required)

See [`docs/EXTERNAL_INTEGRATION_VERIFICATION.md`](./EXTERNAL_INTEGRATION_VERIFICATION.md) for the live vs. mocked/emulated verification matrix.

1. **Firebase Auth & Admin credentials** (`NEXT_PUBLIC_FIREBASE_*`, `FIREBASE_PROJECT_ID`, service account JSON / ADC)
2. **PageSpeed Insights API key** (`PAGESPEED_API_KEY`)
3. **Google Gemini API key** (`GEMINI_API_KEY`)
4. **GitHub App configuration** (`GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, Callback URL `/api/github/callback`, Setup URL `/github/setup`, **OAuth-during-install DISABLED**, `Organization Members: Read-only`) + dedicated test repository for live OAuth & PR verification
5. **Cloud Deployment target** (intentionally out of scope for academic submission; live deployment requires billing-enabled GCP project for Cloud SQL PostgreSQL 18 with `sitepilot_owner` + `sitepilot_app` + `sitepilot_webhook` roles, Cloud Run on Node 26.15.1 container, and Secret Manager)
