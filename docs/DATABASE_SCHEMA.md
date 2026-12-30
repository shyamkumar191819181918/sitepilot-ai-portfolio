# SitePilot AI — Database Schema & Security

- Database engine: **PostgreSQL 18.x**
- Migration owner: **`sitepilot_owner`** via **Flyway** (`V1__initial_schema.sql`, `V2__rls_and_grants.sql`, `V3__security_hardening.sql`, `V4__webhook_column_privileges.sql`)
- Runtime role: **`sitepilot_app`** (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, no `DELETE` on retained history tables, zero access to `github_webhook_deliveries`).
- Webhook role: **`sitepilot_webhook`** (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, restricted strictly to `github_webhook_deliveries`, `github_installations`, and `github_repositories`, with column-level `UPDATE` privileges).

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

## Security Hardening Additions (Flyway V3: `V3__security_hardening.sql`)

- **`github_oauth_states`**: Stores SHA-256 `state_hash` (never raw state), `owner_uid`, `purpose`, optional `expected_installation_id`, `expires_at`, and `consumed_at`. Protected by `FORCE ROW LEVEL SECURITY` scoped to `sitepilot_app` (`SELECT, INSERT, UPDATE`).
- **`github_installations`**: Added immutable identity columns `account_id`, `verified_github_user_id`, `app_id`, and `suspended_at`, plus global partial unique index `idx_github_install_global_reserved (installation_id) WHERE status IN ('active', 'suspended')` so active or suspended installations cannot be claimed by two SitePilot accounts.
- **`github_repositories`**: Added `removed_at` soft-removal column and partial index `idx_github_repos_owner_active`.
- **`github_webhook_deliveries`**: Stores processed `x-github-delivery` IDs for atomic idempotency. Protected by `FORCE ROW LEVEL SECURITY` restricted strictly to `sitepilot_webhook` (`SELECT, INSERT`); `sitepilot_app` has `REVOKE ALL`.
- **`sitepilot_webhook` role**: Dedicated least-privilege role (`NOBYPASSRLS`) with policies on `github_installations` (`SELECT, UPDATE`) and `github_repositories` (`ALL`) gated by transaction-local `app.webhook_installation_id`. Zero access to unrelated user-owned tables.
- **`fix_proposals` constraints**:
  - `fix_proposals_diff_requires_targets_chk`: requires `jsonb_typeof(target_files) = 'array' AND jsonb_array_length(target_files) > 0` whenever `unified_diff IS NOT NULL`.
  - `fix_proposals_diff_requires_repo_sha_chk`: requires non-null `repository_id` and `base_commit_sha` whenever `unified_diff IS NOT NULL`.
  - `fix_proposals_base_sha_full_chk`: requires lowercase 40- or 64-character hexadecimal SHA when `base_commit_sha IS NOT NULL`.
- **`github_executions` leases & indexes**: Added `lease_token`, `lease_expires_at`, `heartbeat_at`, expanded status check to include `'abandoned'`, and added partial unique indexes `idx_github_exec_active_proposal` (at most one active execution per proposal) and `idx_github_exec_single_pr_per_approval` (at most one PR per approval review).

## Webhook Column Privileges & Trust Boundary (Flyway V4: `V4__webhook_column_privileges.sql`)

- **`github_installations`**: Table-wide `UPDATE` revoked from `sitepilot_webhook`; column-level `UPDATE` granted only on `(status, suspended_at, disconnected_at, updated_at)`.
- **`github_repositories`**: Table-wide `UPDATE` revoked from `sitepilot_webhook`; column-level `UPDATE` granted only on `(installation_record_id, full_name, default_branch, is_private, is_selected, removed_at, updated_at)` so `owner_uid` and `github_repo_id` remain immutable.
- **Trust boundary note**: Transaction-local `app.webhook_installation_id` is a caller-settable custom PostgreSQL GUC applied after HMAC-SHA256 verification and `app_id` checking. Treat it as defense-in-depth scoping inside PostgreSQL RLS — **not** as an unforgeable identity mechanism by itself if the `sitepilot_webhook` credential were compromised.

## Global GitHub & Fix Lock Order

To prevent deadlocks (`40P01`) across concurrent operations:

`profiles (FOR SHARE)` → `fix_proposals (FOR UPDATE)` → `github_executions` → `github_installations (FOR SHARE/UPDATE)` → `github_repositories (FOR SHARE/UPDATE)` → `sites (FOR SHARE)`

Both `selectGitHubRepository` and `claimApprovedProposalForExecution` resolve `installation_record_id` first, lock `github_installations` before `github_repositories`, and verify `installation_record_id` did not change concurrently (`409 CONCURRENCY_CONFLICT` on change).
