# SitePilot AI — API Specification

All authenticated routes return `Cache-Control: no-store, max-age=0`, validate request bodies with strict Zod schemas (unknown keys rejected), enforce byte-size limits, verify Firebase UID server-side, and protect cookie-authenticated mutations with HMAC double-submit CSRF tokens (`X-CSRF-Token`).

## Authentication & Profile

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Service readiness, DB connectivity, and provider configuration flags |
| `POST` | `/api/auth/session` | Verify Firebase ID token, bootstrap profile idempotently, set HttpOnly session + CSRF cookies |
| `GET` | `/api/auth/session` | Current profile, daily usage, integration flags, and fresh CSRF token |
| `DELETE` | `/api/auth/session` | Clear cookies and revoke Firebase refresh tokens |
| `GET` | `/api/profile` | Read active user profile |
| `PATCH` | `/api/profile` | Update `displayName` |
| `POST` | `/api/profile/archive` | Soft-archive account and revoke session |
| `GET` | `/api/usage` | Current UTC day scan/AI quota usage and burst limits |

## Websites

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/sites` | List active (non-archived) websites owned by the authenticated user |
| `POST` | `/api/sites` | Register website; returns `409 SITE_ARCHIVED` if canonical URL was previously archived |
| `GET` | `/api/sites/[id]` | Get website detail (optional `?includeArchived=true`) |
| `PATCH` | `/api/sites/[id]` | Update website name or canonical URL |
| `DELETE` | `/api/sites/[id]` | Soft-archive website (preserves history & reserves URL) |
| `GET` | `/api/sites/[id]/scans` | List historical scans (allowed on archived sites for active owners) |

## Scans

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/scans` | List recent scans for active user |
| `POST` | `/api/scans` | Validate SSRF/DNS, check burst limit, reserve atomic quota (`both` = 2 credits all-or-nothing), run PageSpeed |
| `GET` | `/api/scans/[id]` | Full normalized audit report (4 category scores, findings, severity counts, metadata) |
| `POST` | `/api/scans/[id]/rescan` | Re-run a previous scan (blocked for archived sites) |
| `GET` | `/api/scans/compare?baseline=&current=` | Compare two completed scans from the same site and device profile |

## Findings & AI

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/findings` | Top prioritized findings |
| `GET` | `/api/findings/[id]` | Finding detail with linked explanations, recommendations, and fix proposals |
| `GET` / `POST` | `/api/findings/[id]/explain` | List or generate Simple Mode / Developer Mode Gemini explanation |
| `GET` / `POST` | `/api/findings/[id]/recommendations` | List or generate structured AI recommendation |
| `GET` / `POST` | `/api/findings/[id]/fix` | List or create structured fix proposal |

## Fix Proposals & Approval Centre

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/fixes` | List fix proposals (optional `?status=`) |
| `GET` | `/api/fixes/[id]` | Proposal detail, unified diff, append-only review history, and GitHub executions |
| `POST` | `/api/fixes/[id]/approve` | Record explicit human approval (`FOR UPDATE`, content-hash check) |
| `POST` | `/api/fixes/[id]/reject` | Reject or revoke approval |
| `POST` | `/api/fixes/[id]/reopen` | Reopen rejected proposal (increments version) |
| `POST` | `/api/fixes/[id]/execute` | Execute approved proposal on an isolated GitHub feature branch and open PR |

## GitHub App Integration

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/github/installations` | List connected GitHub App installations and OAuth configuration status |
| `POST` | `/api/github/installations` | **Disabled (`405 DIRECT_INSTALLATION_BIND_DISABLED`)** — use verified OAuth flow |
| `POST` | `/api/github/connect/start` | Issue single-use, expiring, SHA-256-hashed OAuth state bound to the authenticated SitePilot UID |
| `GET` | `/api/github/callback` | Verify GitHub OAuth code, `GET /user`, paginated `GET /user/installations`, `app_id`, org-admin policy, and sync repos |
| `GET` | `/github/setup` | Dedicated GitHub App Setup URL page (treats `installation_id`/`setup_action` strictly as untrusted hints; launches OAuth via `/api/github/connect/start`) |
| `DELETE` | `/api/github/installations/[id]` | Disconnect installation and soft-remove repo selections |
| `GET` | `/api/github/repositories` | List active connected repositories (excludes soft-removed repos) |
| `POST` | `/api/github/repositories/select` | Toggle selection / link repository to an active site (rejects removed repos, inactive installs, archived sites) |
| `GET` | `/api/github/repositories/[id]/tree` | Retrieve bounded file tree (requires active install + `contents:read` permission) |
| `GET` | `/api/github/repositories/[id]/file?path=` | Read bounded file content (max 256 KiB, strict POSIX `path-guard`, `contents:read` permission) |
| `POST` | `/api/github/map-finding` | Heuristic finding-to-code mapping with explicit uncertainty note |
| `POST` | `/api/github/code-proposal` | Generate AI unified diff proposal saved as `PENDING_APPROVAL` (deduplicated target & edit paths) |
| `POST` | `/api/github/webhook` | HMAC-SHA256 verified, delivery-deduplicated GitHub App webhook receiver (`sitepilot_webhook` DB role) |
