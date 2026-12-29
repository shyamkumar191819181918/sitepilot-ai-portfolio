# SitePilot AI — Security Architecture & Controls

## Security Contract Summary

1. **Authoritative Identity**: Firebase UID verified via Firebase Admin SDK (`checkRevoked = true`). Client-supplied `ownerUid` fields are rejected by strict Zod schemas.
2. **No Bearer Fallthrough**: If an `Authorization` header is present and malformed/invalid, authentication immediately fails with `401` and never falls through to cookie auth.
3. **CSRF Protection**: Cookie-authenticated mutations require HMAC-SHA256 double-submit `X-CSRF-Token` plus same-origin `Origin` header validation.
4. **PostgreSQL Isolation**: `FORCE ROW LEVEL SECURITY` on every table using transaction-local `app.current_user_uid`, explicit `owner_uid` SQL predicates, composite ownership FKs, and restricted runtime role `sitepilot_app` (`NOBYPASSRLS`, no `DELETE` on history).
5. **SSRF Defense**: `url-guard.ts` rejects non-HTTP(S) schemes, credentials in URLs, non-80/443 ports, localhost/internal/metadata hostnames, private/reserved IPv4 & IPv6 (including IPv4-mapped IPv6), and verifies ALL DNS-resolved addresses before reservation.
6. **Same-Origin Scan Policy**: Enforced against the stored DB `canonical_origin` (exact scheme + host + port match).
7. **Atomic Quotas & Distributed Rate Limiting**: Daily quotas use atomic conditional PostgreSQL upserts (`both` is all-or-nothing). Burst limiting (5 req / 60s) uses PostgreSQL `rate_limit_buckets` across all instances.
8. **Archival Safety**: Archived profiles cannot perform ordinary user reads or writes (`403 PROFILE_ARCHIVED`). Only previously reserved internal scan finalization (`markScanRunning`, `completeScanWithResults`, `failScan`) may proceed.
9. **AI Prompt-Injection Defense**: Untrusted website/scanner/repository text is secret-redacted and isolated inside `<untrusted_*>` tags with closing-tag escaping. `store: false` avoids retaining user data in the Gemini API. Responses are validated strictly with Zod.
10. **Human-Approved GitHub Writes**: Short-lived RS256 App JWT & installation tokens (never exposed to browser). Execution re-verifies `APPROVED` status, matching `approved_content_hash`, base commit freshness (`STALE_BASE_COMMIT`), target file allowlist, and secret scanning (`scanTextForSecrets`). Never modifies the default branch and never auto-merges PRs.
11. **Zero Secret Leaks**: Logs redact sensitive keys, SQL errors map to safe messages, APIs return `no-store`, and `.gitignore` excludes all `.env*` secrets, PEMs, and service account JSON files.
