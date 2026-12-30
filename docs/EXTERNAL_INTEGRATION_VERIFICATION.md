# SitePilot AI — External Integration Verification Report

- **Date (UTC):** 2026-12-30
- **Branch:** `docs/complete-final-verification` (from `main` @ `4903097cb46f82d3da02defa3799f115623ea0ac`)
- **Environment:** Remote Linux workspace, Node.js `v26.15.1` Active LTS, npm `11.21.3`, PostgreSQL `18.7` (local isolated Docker container), Flyway `V1`–`V4`
- **Security Notice:** This report contains **zero** credential values, tokens, private keys, or personal email addresses.

---

## 1. Credential & Configuration Discovery (Boolean Only)

No `.env.local` or `.firebaserc` file exists in the repository (`.gitignore` excludes `.env.local`). All application integration environment variables were checked strictly via non-empty boolean tests:

| Variable | Status |
|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY` | `unset` |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | `unset` |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | `unset` |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | `unset` |
| `FIREBASE_PROJECT_ID` | `unset` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | `unset` |
| `GOOGLE_APPLICATION_CREDENTIALS` | `unset` |
| `PAGESPEED_API_KEY` | `unset` |
| `GEMINI_API_KEY` | `unset` |
| `GEMINI_MODEL` | `unset` (code default: `gemini-helium`) |
| `GITHUB_APP_ID` | `unset` |
| `GITHUB_APP_SLUG` | `unset` |
| `GITHUB_APP_CLIENT_ID` | `unset` |
| `GITHUB_APP_CLIENT_SECRET` | `unset` |
| `GITHUB_APP_PRIVATE_KEY` | `unset` |
| `GITHUB_WEBHOOK_SECRET` | `unset` |
| `GITHUB_TEST_REPOSITORY` | `unset` |
| `DATABASE_URL` | `unset` (tests pass isolated local PG 18.7 URL explicitly) |
| `DATABASE_WEBHOOK_URL` | `unset` (tests pass isolated local PG 18.7 URL explicitly) |
| `CSRF_SECRET` | `unset` (tests pass ephemeral CI-only secret explicitly) |

> **GCP Context Note:** Pre-installed `gcloud` credentials are present in the remote environment (`CLOUDSDK_AUTH=set`), showing existing unrelated personal GCP projects. None of those projects is configured or authorized as the SitePilot AI Firebase/GCP project (no `.firebaserc`, no `FIREBASE_PROJECT_ID`, no `.env.local`), so **none** were touched, queried for secrets, modified, or billed.

---

## 2. External Integration Verification Matrix

| Provider | Classification | Credential Status | Actual Test Performed | API Response Status | Evidence / Summary | Remaining Limitations | Owner Action Required |
|---|---|---|---|---|---|---|---|
| **Firebase Authentication & Admin SDK** | **BLOCKED — CREDENTIAL OR CONFIGURATION MISSING** | All `NEXT_PUBLIC_FIREBASE_*`, `FIREBASE_PROJECT_ID`, and `FIREBASE_SERVICE_ACCOUNT_JSON` variables `unset`; no `.firebaserc` | Live Firebase Admin check skipped (no project configured). Separately tested **Firebase Auth Emulator** (`demo-sitepilot-ci`) in Playwright E2E (`tests/e2e/authenticated-workflows.spec.ts`: 2/2 passed) | N/A (live API not called) | Real signup, login, session cookies, CSRF, logout, and `?next=` redirects verified **against local Auth Emulator only** | Live Firebase project auth, token revocation on real Google servers, and authorized-domain checks not yet run | Provide Firebase project config in `.env.local` (or Secret Manager) and run a non-mutating Admin SDK check |
| **Google PageSpeed Insights v5** | **BLOCKED — CREDENTIAL OR CONFIGURATION MISSING** | `PAGESPEED_API_KEY` `unset` | Live request to `https://example.com` (mobile) skipped. Separately tested real `POST /api/scans`, `GET /api/scans/:id`, `POST /api/scans/:id/rescan` with deterministic `fetch`/`dns.lookup` stubs (`tests/integration/scans-and-ai-routes.test.ts`: passed) | N/A (live API not called); unconfigured app returns `503 PAGESPEED_NOT_CONFIGURED` | Payload normalization, 4-category scores, findings, DNS SSRF blocking, upstream error persistence, and burst limiting verified **with mocks only** | Live PageSpeed v5 latency, CrUX field data availability, and API quota behavior not yet verified | Enable PageSpeed Insights API, set `PAGESPEED_API_KEY`, and run one controlled mobile scan on `https://example.com` |
| **Google Gemini (`@google/genai` Interactions API)** | **BLOCKED — CREDENTIAL OR CONFIGURATION MISSING** | `GEMINI_API_KEY` `unset` | Live `interactions.create` (`store: false`, `gemini-helium`) skipped. Separately tested real `POST/GET /api/findings/:id/explain` & `/recommendations` with mocked `@google/genai` (`tests/integration/scans-and-ai-routes.test.ts`: passed) | N/A (live API not called); unconfigured app returns `503 AI_NOT_CONFIGURED` | Prompt-injection tag escaping, secret redaction, Zod schema validation, 504/429 handling, and daily AI quota verified **with mocks only** | Live model availability (`gemini-helium`), actual output latency, and token usage not yet verified | Set `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`) and run one harmless structured request with `store: false` |
| **GitHub App Authentication (JWT + Installation Token)** | **BLOCKED — CREDENTIAL OR CONFIGURATION MISSING** | `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` `unset` | Live RS256 App JWT check skipped. Separately tested against isolated local mock GitHub HTTP server (`tests/integration/github-ownership-and-leases.test.ts` & `github-oauth-routes.test.ts`) | N/A (live API not called); unconfigured app returns `503 GITHUB_APP_NOT_CONFIGURED` | RS256 JWT signing, installation info verification, permission checks, and token minting verified **with mocks only** | Real GitHub API JWT acceptance and permission enforcement not yet verified | Create/configure a dedicated non-production GitHub App and supply `GITHUB_APP_ID` + `GITHUB_APP_PRIVATE_KEY` |
| **GitHub Live Branch & Pull Request Test** | **BLOCKED — CREDENTIAL OR CONFIGURATION MISSING** | `GITHUB_TEST_REPOSITORY` and GitHub App creds `unset` | Live branch/PR creation skipped (SitePilot repository is **never** used as a live execution target). Separately tested fresh 1-branch/1-commit/1-PR execution, recovery, no-op guard, stale SHA, and slash branch `release/v1.2` against local mock server | N/A (live API not called) | `executeApprovedProposalOnGitHub` verified end-to-end **with local mock HTTP server + real PG 18.7 only** | Real GitHub REST API slash-branch path encoding, conflict handling, and PR creation not yet verified | Create a dedicated non-production test repo, install the GitHub App, set `GITHUB_TEST_REPOSITORY`, and run one temporary PR test |
| **GitHub App OAuth Callback** | **BLOCKED — CREDENTIAL OR CONFIGURATION MISSING** | `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` `unset`; no reachable HTTPS callback URL | Live OAuth callback skipped. Separately tested real `POST /api/github/connect/start` & `GET /api/github/callback` against local mock HTTP server (`tests/integration/github-oauth-routes.test.ts`: 4/4 passed) | N/A (live API not called); unconfigured app returns `503 GITHUB_OAUTH_NOT_CONFIGURED` | Hashed single-use expiring state, cross-UID/replay rejection, paginated `/user/installations`, org-admin policy, and token secrecy verified **with mocks only** | Real GitHub OAuth redirect, code exchange, and org-membership endpoint behavior not yet verified | Configure Callback URL (`/api/github/callback`), Setup URL (`/github/setup`), **disable OAuth-during-install**, and enable `Organization Members: Read-only` |
| **GitHub App Webhook Delivery** | **BLOCKED — CREDENTIAL OR CONFIGURATION MISSING** | `GITHUB_WEBHOOK_SECRET` `unset`; no reachable HTTPS webhook endpoint | Live delivery skipped. Separately tested real `POST /api/github/webhook` against local mock HMAC + PG 18.7 `sitepilot_webhook` role (`tests/integration/github-ownership-and-leases.test.ts`: passed) | N/A (live delivery not received) | Raw-byte HMAC-SHA256, 512 KiB streaming cap, fatal UTF-8 decode, delivery deduplication, strict `app_id`/`account_id` (legacy `NULL` fails closed), `default_branch` preservation/fetch, and V4 column-level `UPDATE` grants verified **locally** | Real GitHub webhook header variations and HTTPS delivery latency not yet verified | Configure Webhook URL (`/api/github/webhook`) and `GITHUB_WEBHOOK_SECRET` on the non-production GitHub App |
| **PostgreSQL 18.7 & Flyway V1–V4 (Local Isolated DB)** | **LIVE VERIFIED** *(local isolated container — not Cloud SQL)* | Local container running on `127.0.0.1:5432` | Verified `flyway_schema_history` V1–V4 `success = t`, 3 `NOBYPASSRLS` roles, `FORCE ROW LEVEL SECURITY` on 16 tables, V4 column grants, and all 18 PG18 integration tests | PostgreSQL `18.7` healthy | Restricted `sitepilot_app` and `sitepilot_webhook` enforcement verified directly against PostgreSQL 18.7 | Does **not** verify managed Google Cloud SQL networking or IAM auth | Only needed if deploying beyond local academic submission |
| **Google Cloud Run / Cloud SQL** | **INTENTIONALLY OUT OF SCOPE** | N/A (academic submission) | No Cloud Run, Cloud SQL, Secret Manager, or billing actions executed | N/A | Multi-stage digest-pinned `Dockerfile` (`node:26.15.1-alpine`) and `docs/DEPLOYMENT_GUIDE.md` provided for reference | Production cloud hosting not provisioned or verified | None required for academic submission |

---

## 3. Verification Boundary Summary

- **LIVE VERIFIED (local infrastructure):** PostgreSQL `18.7` (`sitepilot_owner`, `sitepilot_app`, `sitepilot_webhook`, Flyway `V1`–`V4`, forced RLS on all 16 application tables).
- **MOCKED / EMULATED ONLY:** Firebase Auth Emulator (signup/login/session/logout/CSRF), PageSpeed Insights v5 (`fetch`/`dns.lookup` mocks), Gemini Interactions API (`@google/genai` mock), GitHub App OAuth/API/PR/webhooks (local mock HTTP server).
- **BLOCKED — CREDENTIAL OR CONFIGURATION MISSING:** Live Firebase project, live PageSpeed Insights API, live Gemini Interactions API, live GitHub App auth/OAuth/webhooks/test-repo PR.
- **INTENTIONALLY OUT OF SCOPE:** Cloud Run, Cloud SQL, billing enablement, and public production deployment.
