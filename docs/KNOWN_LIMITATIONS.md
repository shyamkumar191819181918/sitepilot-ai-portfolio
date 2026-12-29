# SitePilot AI — Known Limitations & Residual Risks

1. **External Credentials Required for Live Integrations**:
   - Firebase Authentication, Google PageSpeed Insights, Google Gemini, and GitHub App require owner-supplied project keys/credentials in `.env.local` or Google Secret Manager. The UI reports unconfigured providers honestly rather than mocking results.
2. **Cloud Deployment External Prerequisites**:
   - Live Cloud Run + Cloud SQL deployment requires selecting a billing-enabled GCP project, storing production secrets in Secret Manager, and configuring Firebase Authorized Domains. No paid cloud resources were provisioned autonomously.
3. **DNS-Rebinding Window**:
   - `validatePublicUrlWithDns` validates all resolved A/AAAA records before reserving scan quota, and actual fetching is delegated to Google PageSpeed Insights servers (not direct arbitrary HTTP fetches from the app container). If direct target fetching is added in future, pin resolved IPs at socket level.
4. **Heuristic Finding-to-Code Mapping**:
   - Mapping audit rules (e.g. `largest-contentful-paint`, `meta-description`) to source files uses path/category/route heuristics and cannot guarantee causal attribution without runtime instrumentation or source maps. The UI displays an explicit uncertainty notice.
5. **Single-Turn Code Proposal File Budget**:
   - AI code proposal generation inspects up to 5 selected files (<= 256 KiB each) per request to bound latency, token cost, and prompt size.
6. **Synchronous Scan Request Execution**:
   - PageSpeed scans run outside DB transactions within the API request lifecycle (`POST /api/scans`). For very slow sites on serverless hosts, moving execution to a durable background job queue (e.g. Cloud Tasks) is a recommended future improvement.
7. **GitHub Webhook Event Persistence**:
   - `/api/github/webhook` verifies HMAC-SHA256 signatures and logs delivery metadata, but does not yet automatically update installation suspension records in PostgreSQL from webhook events.
8. **GitHub Execution Test Repository**:
   - End-to-end live GitHub PR creation requires a dedicated test repository with the GitHub App installed and private key configured.
9. **Playwright E2E Scope in Unconfigured Env**:
   - Without Firebase client/server credentials configured, Playwright verifies public landing page rendering, auth pages, `/api/health`, and `401` enforcement on protected APIs. Full authenticated user-journey E2E tests require a Firebase Auth Emulator or live test project.
