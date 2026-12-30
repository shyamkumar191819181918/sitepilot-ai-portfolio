# SitePilot AI — Known Limitations & Residual Risks

1. **External Credentials Required for Live Integrations**:
   - Firebase Authentication, Google PageSpeed Insights, Google Gemini, and GitHub App (including `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET` for OAuth verification) require owner-supplied project keys/credentials in `.env.local` or Google Secret Manager. The UI reports unconfigured providers honestly rather than mocking results. See [`docs/EXTERNAL_INTEGRATION_VERIFICATION.md`](./EXTERNAL_INTEGRATION_VERIFICATION.md) for exact live vs. mocked/emulated verification classifications.
2. **Cloud Deployment External Prerequisites**:
   - Live Cloud Run + Cloud SQL deployment requires selecting a billing-enabled GCP project, creating both `sitepilot_app` and `sitepilot_webhook` Cloud SQL roles, storing production secrets in Secret Manager, and configuring Firebase Authorized Domains and GitHub App OAuth callback URLs. No paid cloud resources were provisioned autonomously.
3. **DNS-Rebinding Window**:
   - `validatePublicUrlWithDns` validates all resolved A/AAAA records before reserving scan quota, and actual fetching is delegated to Google PageSpeed Insights servers (not direct arbitrary HTTP fetches from the app container). If direct target fetching is added in the future, pin resolved IPs at socket level.
4. **Conservative IPv6 `2001::/23` Block**:
   - The SSRF IP classifier intentionally blocks all of `2001::/23` conservatively rather than allowing narrow globally reachable exceptions within that IETF protocol-assignment block (e.g., PCP/TURN anycast or AS112 service prefixes), because they are not ordinary website audit targets.
5. **Distributed Atomicity Boundary (DB Lease vs. GitHub HTTP)**:
   - A PostgreSQL execution lease and an outbound GitHub HTTP request cannot execute in a single atomic transaction. If a worker stalls while an HTTP write is already in flight and its lease expires, that in-flight request might still complete on GitHub before the response is received. SitePilot mitigates this through short pre-phase `assertActiveExecutionLease` checks, fenced DB updates, deterministic feature branches, and remote branch/PR reconciliation on retry.
6. **Controlled-Fix Scope (Modifications Only)**:
   - For safety, unified diffs may only modify existing files explicitly listed in the approved `target_files` allowlist. File additions, deletions, and renames (`/dev/null` or mismatched old/new paths) are intentionally rejected.
7. **Heuristic Finding-to-Code Mapping**:
   - Mapping audit rules (e.g. `largest-contentful-paint`, `meta-description`) to source files uses path/category/route heuristics and cannot guarantee causal attribution without runtime instrumentation or source maps. The UI displays an explicit uncertainty notice.
8. **Single-Turn Code Proposal File Budget**:
   - AI code proposal generation inspects up to 5 selected files (<= 256 KiB each) per request to bound latency, token cost, and prompt size.
9. **Synchronous Scan Request Execution**:
   - PageSpeed scans run outside DB transactions within the API request lifecycle (`POST /api/scans`). For very slow sites on serverless hosts, moving execution to a durable background job queue (e.g. Cloud Tasks) is a recommended future improvement.
10. **GitHub Execution Test Repository & Live OAuth**:
    - End-to-end live GitHub OAuth verification and PR creation require a dedicated test repository with the GitHub App installed, OAuth client credentials configured, and webhook endpoint reachable.
11. **Authenticated E2E Requires Emulator Opt-In (`PLAYWRIGHT_AUTH_E2E=true`)**:
    - `firebase-tools@16.0.1` is pinned in `devDependencies` (never bundled into production) and executed in CI with `firebase emulators:exec --only auth`. Running standard `npm run test:e2e` locally without `PLAYWRIGHT_AUTH_E2E=true` executes the public, responsive, and unauthenticated `401` Playwright suite while skipping the emulator-only spec.
12. **Moderate Dev-Toolchain Advisories**:
    - Full `npm audit --audit-level=high` passes with 0 high/critical issues, while 7 moderate transitive advisories remain inside `firebase-tools@16.0.1` (`archiver@7` / `exegesis@4` → `glob@10` → `minimatch@9`). Production dependencies (`npm audit --omit=dev`) have 0 vulnerabilities. Do not run `npm audit fix --force`, which proposes an incompatible major downgrade to `firebase-tools@13.11.2`.
