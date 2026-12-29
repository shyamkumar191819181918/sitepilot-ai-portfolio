# SitePilot AI — Master Project Specification

**Project Name:** SitePilot AI
**Tagline:** Don't just find website problems. Help fix them.
**Type:** Clean-room portfolio software engineering application (non-commercial).

## Product Scope

End-to-end workflow:

`Website → Scan → Audit → Finding → AI Explanation → Recommendation → Fix Proposal → Human Approval → GitHub Change → Pull Request → Rescan → Improvement Comparison`

## Stages Implemented

- **Stage 0**: Clean-room repository, Next.js App Router + TypeScript + Tailwind CSS, Docker Compose PostgreSQL 18 + Flyway v2, design system, landing page, CI workflow, architecture docs.
- **Stage 1**: Firebase Auth + Admin verification, session cookies + CSRF, profile lifecycle & soft archival, website management (`409 SITE_ARCHIVED`), SSRF/DNS guard, same-origin scan policy, PageSpeed Insights v5 scanner, scan state machine.
- **Stage 2**: Four audit categories (Performance, SEO, Accessibility, Best Practices), versioned JSONB metadata, deterministic finding fingerprinting, historical reads on archived sites, before/after scan comparison.
- **Stage 3**: Official `@google/genai` Interactions API adapter (`store: false`, configurable `GEMINI_MODEL`), prompt-injection isolation, secret redaction, Simple Mode & Developer Mode explanations, structured AI recommendations, shared `UsageRepository`.
- **Stage 4**: Fix Proposal state machine (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `REJECTED`), review history audit log, row-locked concurrent approval protection, content-hash binding.
- **Stage 4.5**: Full PostgreSQL 18 repository layer with `FORCE ROW LEVEL SECURITY`, composite ownership FKs, atomic scan reservation (`profiles → sites → usage_limits → scans`), distributed burst limiter (`rate_limit_buckets`), archival-safe scan finalization, explicit finite numeric parsing.
- **Stage 4.6**: Production multi-stage Dockerfile for Google Cloud Run, Cloud SQL Connector support, Secret Manager guide, minimal resource configuration.
- **Stage 5**: GitHub App RS256 JWT client, short-lived installation access tokens, repository tree/file inspection, honest heuristic finding-to-code mapping, AI code proposals with unified diffs, secret scanning, stale base-commit rejection, feature-branch PR execution.
- **Stage 6**: Complete responsive UI screens, automated unit/security/PostgreSQL integration/Playwright tests, security verification, complete documentation, resume description, and MIT License.
