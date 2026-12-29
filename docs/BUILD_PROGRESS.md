# SitePilot AI — Build Progress Ledger

Last updated: 2026-12-29

| Stage | Scope | Status | Verification Evidence |
|---|---|---|---|
| Stage 0 | Clean-room project, Git `main`, Next.js 16 + TS + Tailwind v4, Docker Compose PG18 + Flyway v2, landing page, CI workflow, docs | VERIFIED | `tsc --noEmit`, `eslint .`, `next build`, Flyway v2 applied on PostgreSQL 18.7 |
| Stage 1 | Firebase Auth + Admin verification, HttpOnly session cookie + CSRF, profile bootstrap/archive, site CRUD + soft archive (`409 SITE_ARCHIVED`), SSRF/DNS guard, same-origin policy, PageSpeed v5 scanner | IMPLEMENTED / UNIT & DB TESTED | Unit tests (`url-guard`, `scanner-normalize`), security tests (`CSRF`, `Bearer` no-fallthrough, strict Zod), real PG18 tests; live Firebase & PageSpeed require owner credentials |
| Stage 2 | 4 audit categories, versioned JSONB metadata, deterministic finding fingerprints, historical reads on archived sites, before/after comparisons | VERIFIED (LOCAL/DB) | `scanner-normalize.test.ts` + `postgres-rls-and-repos.test.ts` (`compareScans`, numeric parsing, archival reads) |
| Stage 3 | Official `@google/genai` Interactions API adapter (`store: false`, `gemini-helium`), prompt-injection isolation, secret redaction, Simple/Developer Mode explanations, recommendations, shared `UsageRepository` | IMPLEMENTED / UNIT TESTED | `ai-prompts-and-mapping.test.ts`; live Gemini API calls require `GEMINI_API_KEY` |
| Stage 4 | Fix Proposals (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `REJECTED`), review history audit log, row-locked concurrent approvals, content-hash binding | VERIFIED (LOCAL/DB) | `postgres-rls-and-repos.test.ts` approval race, unapproved execution block, revoke & reopen |
| Stage 4.5 | Full PostgreSQL 18 repository layer, `FORCE ROW LEVEL SECURITY`, composite FKs, atomic reservation lock order, distributed burst limiter, archival-safe finalization, restricted `sitepilot_app` role | VERIFIED | 6/6 PostgreSQL 18.7 integration tests passed under `sitepilot_app` role |
| Stage 4.6 | Production multi-stage Dockerfile, Cloud SQL Connector support, Cloud Run & Secret Manager deployment guide | IMPLEMENTED / BLOCKED (EXTERNAL) | Dockerfile & `next build` standalone verified; live Cloud Run + Cloud SQL deployment requires owner-selected billing-enabled GCP project & secrets |
| Stage 5 | GitHub App RS256 JWT + short-lived installation token client, tree/file inspection, honest heuristic mapping, unified diff proposal generator, pre-write secret scan, stale base-commit rejection, feature-branch PR execution | IMPLEMENTED / UNIT & SECURITY TESTED | `security-controls.test.ts` (webhook HMAC, secret scan in diffs) + `ai-prompts-and-mapping.test.ts`; live PR test requires dedicated test repo + GitHub App credentials |
| Stage 6 | All UI screens, responsive design, accessibility primitives, automated tests, dependency audit, secret scan, docs, resume summary, MIT license | VERIFIED (LOCAL) | `typecheck`, `lint`, 19 unit/security tests, 6 PG18 integration tests, `next build` (44 routes) |

## Test Summary (Latest Run)

- `npm run typecheck`: PASS (0 errors)
- `npm run lint`: PASS (0 errors, 0 warnings)
- `npm test` (`tests/unit` + `tests/security`): PASS (4 files, 19/19 tests)
- `RUN_PG_TESTS=true npm run test:integration` (PostgreSQL 18.7, `sitepilot_app` role): PASS (1 file, 6/6 tests)
- `npm run test:e2e` (Playwright Desktop Chrome + Mobile Pixel 7): PASS (8/8 tests, 0 console errors)
- `npm run build` (Next.js 16.5.3 Turbopack standalone): PASS (44 routes built)
- `npm audit --omit=dev`: PASS (0 vulnerabilities)
- Secret scan: CLEAN (no `.env*` secrets, PEMs, or tokens)

## Remaining External Blockers (Owner Action Required)

1. **Firebase Auth & Admin credentials** (`NEXT_PUBLIC_FIREBASE_*`, `FIREBASE_PROJECT_ID`, service account JSON / ADC)
2. **PageSpeed Insights API key** (`PAGESPEED_API_KEY`)
3. **Google Gemini API key** (`GEMINI_API_KEY`)
4. **GitHub App configuration** (`GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`) + dedicated test repository for live PR verification
5. **Cloud Deployment target** (billing-enabled GCP project for Cloud SQL PostgreSQL 18 + Cloud Run + Secret Manager, since Cloud SQL incurs charges and no billing was enabled autonomously)
