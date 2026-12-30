# SitePilot AI — Production Deployment Guide (Cloud Run + Cloud SQL)

This guide deploys SitePilot AI using minimal portfolio-demo resources on **Google Cloud Run**, **Cloud SQL PostgreSQL 18**, **Secret Manager**, and **Firebase Authentication**.

> **Billing note:** Cloud SQL PostgreSQL incurs monthly charges. Do not provision Cloud SQL unless you explicitly intend to attach billing to your chosen GCP project.

## 1. Prerequisites

- Authenticated `gcloud` CLI pointing to your chosen GCP project (`PROJECT_ID`)
- Enabled APIs: Cloud Run, Cloud Build, Artifact Registry, Cloud SQL Admin, Secret Manager, PageSpeed Insights
- A Firebase project linked to the same GCP project with Email/Password Auth enabled

## 2. Provision Minimal Cloud SQL PostgreSQL 18 Instance

```bash
gcloud sql instances create sitepilot-db \
  --database-version=POSTGRES_18 \
  --tier=db-f1-micro \
  --region=us-east1 \
  --project="${PROJECT_ID}" \
  --quiet

gcloud sql databases create sitepilot --instance=sitepilot-db --project="${PROJECT_ID}" --quiet
```

Create three separate roles matching `sql/init/00-roles.sql`, using strong randomly generated passwords stored in **Secret Manager**:

- `sitepilot_owner` — migration owner (Flyway only; never used by Cloud Run runtime)
- `sitepilot_app` — restricted runtime role (`NOBYPASSRLS`, no `DELETE` on history, no access to `github_webhook_deliveries`)
- `sitepilot_webhook` — dedicated least-privilege webhook role (`NOBYPASSRLS`, access restricted strictly to `github_webhook_deliveries`, `github_installations`, and `github_repositories`)

## 3. Run Flyway Migrations (V1–V4)

Run Flyway against the Cloud SQL instance using `sitepilot_owner` credentials (via Cloud SQL Auth Proxy) before deploying the application container. Ensure V3 preflight checks show zero duplicate `installation_id` claims, zero malformed base SHAs, and zero diff-bearing proposals with empty `target_files`. V4 restricts `sitepilot_webhook` to column-level `UPDATE` privileges on `github_installations` and `github_repositories`.

## 4. Configure GitHub App (Setup URL + Separate OAuth Callback + Webhooks)

In your GitHub App settings:

1. **Callback URL**: `https://<cloud-run-url>/api/github/callback`
2. **Setup URL**: `https://<cloud-run-url>/github/setup`
3. **Disable** **Request user authorization (OAuth) during installation** (so first-time installs redirect to `/github/setup`, which treats `installation_id` as an untrusted candidate and starts SitePilot's state-bound OAuth flow).
4. **Permissions** (minimum):
   - Repository `Contents`: Read & Write
   - Repository `Pull requests`: Read & Write
   - Repository `Metadata`: Read-only
   - Organization `Members`: Read-only (required for verifying active org `admin` membership via `GET /user/memberships/orgs/{org}` with GitHub App user-to-server tokens; without it, org connections fail closed with `org_admin_required`)
5. **Subscribe to webhook events**:
   - `Installation` (`created`, `deleted`, `suspend`, `unsuspend`)
   - `Installation repositories` (`added`, `removed`)
6. **Webhook URL**: `https://<cloud-run-url>/api/github/webhook`
7. Runtime image standardizes on **Node.js 26.15.1 Active LTS** (`Dockerfile` pinned by SHA-256 digest).
8. Conservative org policy: only active organization administrators (`role === 'admin'`) may connect an Organization installation.

## 5. Store Secrets in Secret Manager

Store the following server-only secrets (never commit to GitHub):

- `sitepilot-db-password` (`sitepilot_app` password)
- `sitepilot-webhook-db-password` (`sitepilot_webhook` password)
- `sitepilot-csrf-secret` (>= 32 random chars)
- `sitepilot-gemini-api-key`
- `sitepilot-pagespeed-api-key`
- `sitepilot-github-app-client-id` (optional, required for GitHub OAuth)
- `sitepilot-github-app-client-secret` (optional, required for GitHub OAuth)
- `sitepilot-github-app-private-key` (optional, required for GitHub App JWT)
- `sitepilot-github-webhook-secret` (optional, required for HMAC webhook verification)

Grant the Cloud Run runtime service account `roles/secretmanager.secretAccessor` and `roles/cloudsql.client`.

## 6. Deploy to Google Cloud Run

```bash
gcloud run deploy sitepilot-ai \
  --source . \
  --region us-east1 \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 2 \
  --memory 512Mi \
  --cpu 1 \
  --timeout 120s \
  --set-env-vars="NODE_ENV=production,USE_CLOUD_SQL_CONNECTOR=true,CLOUD_SQL_INSTANCE_CONNECTION_NAME=${PROJECT_ID}:us-east1:sitepilot-db,CLOUD_SQL_DB_NAME=sitepilot,CLOUD_SQL_DB_USER=sitepilot_app,CLOUD_SQL_WEBHOOK_DB_USER=sitepilot_webhook,FIREBASE_PROJECT_ID=${PROJECT_ID},GEMINI_MODEL=gemini-helium,GITHUB_API_BASE_URL=https://api.github.com,GITHUB_OAUTH_BASE_URL=https://github.com,DAILY_SCAN_QUOTA=3,DAILY_AI_QUOTA=20,SCAN_BURST_LIMIT=5,SCAN_BURST_WINDOW_SECONDS=60" \
  --set-secrets="CLOUD_SQL_DB_PASSWORD=sitepilot-db-password:latest,CLOUD_SQL_WEBHOOK_DB_PASSWORD=sitepilot-webhook-db-password:latest,CSRF_SECRET=sitepilot-csrf-secret:latest,GEMINI_API_KEY=sitepilot-gemini-api-key:latest,PAGESPEED_API_KEY=sitepilot-pagespeed-api-key:latest" \
  --project="${PROJECT_ID}" \
  --quiet
```

Production startup strictly enforces `https://` for both `GITHUB_API_BASE_URL` and `GITHUB_OAUTH_BASE_URL`.

## 7. Post-Deployment Verification

1. Add the Cloud Run HTTPS hostname to Firebase Authentication **Authorized Domains**.
2. Set `APP_URL` to the exact Cloud Run HTTPS URL.
3. Verify `GET https://<service-url>/api/health` returns `"status": "ok"` and `"database": "connected"`.
4. Confirm `POST https://<service-url>/api/github/installations` returns `405` (or `401` unauthenticated) — direct arbitrary binding is disabled.
5. Set a GCP Billing Budget Alert (e.g., \$5/\$10 monthly threshold).
