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

Create separate migration owner (`sitepilot_owner`) and restricted runtime (`sitepilot_app`) roles matching `sql/init/00-roles.sql`, using strong randomly generated passwords stored in **Secret Manager**.

## 3. Run Flyway Migrations

Run Flyway against the Cloud SQL instance using `sitepilot_owner` credentials (via Cloud SQL Auth Proxy) before deploying the application container.

## 4. Store Secrets in Secret Manager

Store the following server-only secrets (never commit to GitHub):

- `sitepilot-db-password`
- `sitepilot-csrf-secret` (>= 32 random chars)
- `sitepilot-gemini-api-key`
- `sitepilot-pagespeed-api-key`
- `sitepilot-github-app-private-key` (optional)
- `sitepilot-github-webhook-secret` (optional)

Grant the Cloud Run runtime service account `roles/secretmanager.secretAccessor` and `roles/cloudsql.client`.

## 5. Deploy to Google Cloud Run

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
  --set-env-vars="NODE_ENV=production,USE_CLOUD_SQL_CONNECTOR=true,CLOUD_SQL_INSTANCE_CONNECTION_NAME=${PROJECT_ID}:us-east1:sitepilot-db,CLOUD_SQL_DB_NAME=sitepilot,CLOUD_SQL_DB_USER=sitepilot_app,FIREBASE_PROJECT_ID=${PROJECT_ID},GEMINI_MODEL=gemini-helium,DAILY_SCAN_QUOTA=3,DAILY_AI_QUOTA=20,SCAN_BURST_LIMIT=5,SCAN_BURST_WINDOW_SECONDS=60" \
  --set-secrets="CLOUD_SQL_DB_PASSWORD=sitepilot-db-password:latest,CSRF_SECRET=sitepilot-csrf-secret:latest,GEMINI_API_KEY=sitepilot-gemini-api-key:latest,PAGESPEED_API_KEY=sitepilot-pagespeed-api-key:latest" \
  --project="${PROJECT_ID}" \
  --quiet
```

## 6. Post-Deployment Verification

1. Add the Cloud Run HTTPS hostname to Firebase Authentication **Authorized Domains**.
2. Set `APP_URL` to the exact Cloud Run HTTPS URL.
3. Verify `GET https://<service-url>/api/health` returns `"status": "ok"` and `"database": "connected"`.
4. Set a GCP Billing Budget Alert (e.g., \$5/\$10 monthly threshold).
