# SitePilot AI — System Architecture

This document illustrates the implemented architecture of SitePilot AI across application layers, authentication, database isolation, scanning, Gemini AI, human approval, GitHub execution, and Cloud Run deployment.

## 1. Application Architecture

```mermaid
flowchart LR
  Browser["Browser (Next.js / React UI)"] --> API["Next.js App Router API Routes"]
  API --> Auth["Auth Guard (Firebase Admin + CSRF)"]
  API --> Services["Domain Services (Scanner, AI, GitHub Executor)"]
  Services --> Repos["PostgreSQL Repositories (src/lib/db)"]
  Repos --> PG["PostgreSQL 18 (FORCE RLS, V1-V4: owner / app / webhook roles)"]
  API --> WH["POST /api/github/webhook (HMAC + Delivery Dedup)"]
  WH --> PG
  Services --> PSI["PageSpeed Insights API v5"]
  Services --> Gemini["Google Gemini (@google/genai)"]
  Services --> GH["GitHub App REST API"]
```

## 2. Authentication & Session Flow

```mermaid
sequenceDiagram
  participant U as User Browser
  participant FB as Firebase Auth
  participant API as POST /api/auth/session
  participant Admin as Firebase Admin SDK
  participant DB as PostgreSQL (profiles)

  U->>FB: Sign in / Sign up
  FB-->>U: ID Token
  U->>API: Submit ID Token
  API->>Admin: verifyIdToken(token, checkRevoked=true)
  Admin-->>API: Verified UID
  API->>Admin: createSessionCookie(idToken)
  API->>DB: bootstrapProfile(UID) idempotent
  API-->>U: Set HttpOnly Session Cookie + HMAC CSRF Cookie
```

## 3. Database Ownership & RLS Model

```mermaid
flowchart TD
  TX["withVerifiedUserTransaction(uid)"] --> SetCfg["SELECT set_config('app.current_user_uid', uid, true)"]
  SetCfg --> Verify["assertClientRlsIdentity(client, uid)"]
  Verify --> Active["assertActiveProfile(FOR SHARE)"]
  Active --> Query["Parameterized SQL + Explicit owner_uid predicate"]
  Query --> RLS["PostgreSQL FORCE ROW LEVEL SECURITY"]
  WH["withWebhookTransaction(installationId)"] --> WHCfg["SELECT set_config('app.webhook_installation_id', id, true)"]
  WHCfg --> WHRole["sitepilot_webhook (column-level UPDATE, V4)"]
  WHRole --> RLS
```

## 4. Scanning Orchestration (No External Calls in DB Transactions)

```mermaid
sequenceDiagram
  participant API as POST /api/scans
  participant Guard as URL & DNS SSRF Guard
  participant Burst as rate_limit_buckets (PG)
  participant Res as reserveScansAtomic (PG Tx)
  participant PSI as PageSpeed Insights v5
  participant Fin as complete/failScan (PG Tx)

  API->>Guard: validatePublicUrlWithDns(url)
  Guard-->>API: Verified public IP(s) (0 quota used on failure)
  API->>Burst: consumeBurstRateLimitAtomic (5 / 60s)
  API->>Res: Lock profiles -> sites -> usage_limits -> scans
  Res-->>API: Queued scan ID(s) committed
  API->>Fin: markScanRunning (archival-safe)
  API->>PSI: GET runPagespeed (outside DB txn)
  PSI-->>API: Normalized 4-category results & findings
  API->>Fin: completeScanWithResults (atomic commit)
```

## 5. AI Explanation & Recommendation Pipeline

```mermaid
flowchart LR
  Finding["Normalized Finding (DB)"] --> Redact["Secret Redaction + Tag Escaping"]
  Redact --> Prompt["System Rules + <untrusted_finding_data>"]
  Prompt --> Quota["UsageRepository.consumeAiQuota()"]
  Quota --> GenAI["@google/genai interactions.create (store: false)"]
  GenAI --> Zod["Strict Zod Schema Validation"]
  Zod --> Save["Persist in ai_explanations / ai_recommendations"]
```

## 6. Fix Proposal Approval State Machine

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> PENDING_APPROVAL: Submit
  PENDING_APPROVAL --> APPROVED: Human Approve (FOR UPDATE + hash check)
  PENDING_APPROVAL --> REJECTED: Human Reject
  APPROVED --> REJECTED: Human Revoke
  REJECTED --> PENDING_APPROVAL: Reopen (version + 1)
```

## 7. Controlled GitHub Execution

```mermaid
flowchart TD
  Start["POST /api/fixes/:id/execute"] --> Verify["Verify APPROVED status + content hash + repo binding"]
  Verify --> Lease["Acquire fenced execution lease (github_executions)"]
  Lease --> Secret["scanTextForSecrets(unifiedDiff)"]
  Secret --> Token["Mint short-lived GitHub App installation token"]
  Token --> Base["Verify default branch HEAD == approved baseCommitSha"]
  Base --> Branch["Create/reconcile feature branch (sitepilot/fix-...)"]
  Branch --> Patch["Apply ONLY approved targetFiles + rescan result"]
  Patch --> PR["Open/reconcile Pull Request (never auto-merge)"]
  PR --> Audit["Fenced update of github_executions (pr_opened)"]
```

## 8. Production Deployment Topology

```mermaid
flowchart LR
  Internet["HTTPS Client"] --> CloudRun["Google Cloud Run (Next.js standalone, port 8080)"]
  CloudRun --> SM["Google Secret Manager"]
  CloudRun --> SQLConn["Cloud SQL Connector (TLS/IAM)"]
  SQLConn --> CloudSQL["Cloud SQL PostgreSQL 18"]
  CloudRun --> ExtAPIs["Firebase Admin / Gemini / PageSpeed / GitHub API"]
```
