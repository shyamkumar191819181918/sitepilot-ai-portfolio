# SitePilot AI — Database Schema & Security

Database engine: **PostgreSQL 18.x**
Migration owner: **Flyway** (`sql/migrations/V1__initial_schema.sql`, `sql/migrations/V2__rls_and_grants.sql`)
Runtime role: **`sitepilot_app`** (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, no `DELETE` on retained history tables).

## Tables Overview

| Table | Purpose | Retention Policy |
|---|---|---|
| `profiles` | User identity keyed by Firebase UID | Soft archival (`archived_at`) |
| `sites` | Registered website canonical origins (`UNIQUE (owner_uid, canonical_url)`) | Soft archival (`archived_at`, URL stays reserved) |
| `scans` | Audit scan lifecycle & versioned JSONB `raw_metadata` | Append / transition only |
| `scan_results` | Four category scores per scan (`performance`, `seo`, `accessibility`, `best_practices`) | Append-only |
| `findings` | Normalized findings with deterministic SHA-256 `fingerprint` | Append-only |
| `usage_limits` | Daily UTC scan & AI quotas per user (`PRIMARY KEY (owner_uid, period_date)`) | Atomic conditional upsert |
| `rate_limit_buckets` | Distributed burst limiter (5 req / 60s across instances) | Rolling window upsert/cleanup |
| `ai_explanations` | Simple Mode & Developer Mode structured JSONB outputs | Append-only |
| `ai_recommendations` | Structured AI recommendations with complexity & validation plan | Append-only |
| `github_installations` | Connected GitHub App installation metadata (no plaintext tokens) | Soft disconnect (`status`) |
| `github_repositories` | Synced repository records & selection flags | Soft update |
| `fix_proposals` | Human-reviewable proposals (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `REJECTED`) with `content_hash` | Soft state transitions |
| `fix_proposal_reviews` | Append-only approval/rejection audit log tied to version & hash | Append-only |
| `github_executions` | Auditable link between approval review, base SHA, feature branch, commit & PR URL | Append/status update |

## Composite Ownership Enforcement

Composite foreign keys prevent cross-owner references directly inside PostgreSQL even if application code had a bug:

- `scans (site_id, owner_uid)` → `sites (id, owner_uid)`
- `scan_results (scan_id, owner_uid)` → `scans (id, owner_uid)`
- `findings (scan_id, owner_uid)` → `scans (id, owner_uid)`
- `ai_explanations (finding_id, owner_uid)` → `findings (id, owner_uid)`
- `ai_recommendations (finding_id, owner_uid)` → `findings (id, owner_uid)`
- `fix_proposals (finding_id, owner_uid)` → `findings (id, owner_uid)`
- `fix_proposal_reviews (proposal_id, owner_uid)` → `fix_proposals (id, owner_uid)`
- `github_executions (proposal_id, owner_uid)` → `fix_proposals (id, owner_uid)`

## Row-Level Security (RLS)

Every table has both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`. Policies deny all rows unless the transaction sets:

```sql
SELECT set_config('app.current_user_uid', '<verified_firebase_uid>', true);
```

Setting `is_local = true` guarantees the identity never leaks across pooled connections.

## Scan Reservation Lock Order

To prevent deadlocks under concurrent reservations:

`profiles (FOR SHARE) → sites (FOR SHARE) → usage_limits (atomic upsert) → scans (INSERT)`

No DNS lookups or external HTTP calls occur while this transaction is open.
