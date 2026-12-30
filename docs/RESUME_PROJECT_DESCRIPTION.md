# SitePilot AI — Resume & Interview Summary

## One-Line Summary

**SitePilot AI** — Full-stack AI website auditing and controlled improvement platform built with Next.js App Router, TypeScript, PostgreSQL 18 (RLS), Flyway, Firebase Auth, Google Gemini, PageSpeed Insights API, and GitHub App PR automation.

## Verified Engineering Highlights (Resume Bullet Points)

- Engineered a clean-room full-stack web platform (**Next.js App Router, TypeScript, React, Tailwind CSS**) that audits websites across Performance, SEO, Accessibility, and Best Practices via PageSpeed Insights v5 and normalizes lab/field metrics with deterministic SHA-256 finding fingerprinting.
- Designed a 16-table **PostgreSQL 18** schema managed by **Flyway (`V1`–`V4`)** with `FORCE ROW LEVEL SECURITY`, transaction-local identity verification, composite ownership foreign keys, soft archival (`409 SITE_ARCHIVED`), and strict 3-role separation (`sitepilot_owner`, `sitepilot_app`, `sitepilot_webhook` — all `NOBYPASSRLS`, zero `DELETE` grants on history, column-level webhook `UPDATE` grants).
- Implemented deadlock-safe atomic quota reservations (`profiles → sites → usage_limits → scans`) enforcing all-or-nothing dual-device credits, plus a distributed PostgreSQL-backed burst limiter (`5 req / 60s`) for multi-instance Cloud Run scaling.
- Integrated **Google Gemini** (`@google/genai` Interactions API, `store: false`) with strict Zod/JSON Schema output validation, secret redaction, and delimiter isolation against prompt injection to generate both plain-English **Simple Mode** and technical **Developer Mode** analyses.
- Built a human-in-the-loop **Fix Approval Centre** and **GitHub App** execution pipeline using short-lived RS256 installation tokens, `FOR UPDATE` approval concurrency locks, content-hash binding, pre-write secret scanning, and stale base-commit rejection to open isolated feature-branch pull requests without ever modifying the default branch.

## Key Interview Talking Points

- **Why separate `fix_proposals.status` from `github_executions.execution_status`?** Prevents conflating human authorization with external API failure or partial branch creation.
- **How does archival-safe scan finalization work?** Ordinary reads/writes lock active profiles `FOR SHARE` and reject archived users, whereas `markScanRunning`/`completeScanWithResults`/`failScan` verify RLS identity + scan ownership + valid state transitions so already-reserved background scans finish cleanly.
- **How do you guarantee no external calls inside DB transactions?** DNS/SSRF validation runs before reservation; `reserveScansAtomic` commits queued rows immediately; PageSpeed Insights HTTP runs outside any transaction; finalization opens a fresh short transaction.
