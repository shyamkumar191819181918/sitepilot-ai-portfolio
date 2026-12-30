# SitePilot AI — Architecture Decision Log

| Date | Decision | Rationale |
|---|---|---|
| 2026-12-29 | Clean-room build in `~/Projects/sitepilot-ai-portfolio` | Honors clean-room mandate with fresh Git history on branch `main`. |
| 2026-12-29 | Use Node.js 22.23.5 (installed system LTS) | Avoids overwriting system-wide software while staying compatible with Next.js, `@google/genai`, and `pg`. |
| 2026-12-29 | Mount PostgreSQL 18 volume at `/var/lib/postgresql` | Required by official `postgres:18-alpine` image (`pg_ctlcluster` directory layout). |
| 2026-12-29 | Flyway OSS v11 for DDL ownership + separate `sitepilot_app` runtime role | Enforces least privilege, `NOBYPASSRLS`, and prevents runtime `DELETE` on retained history. |
| 2026-12-29 | Use `@google/genai` Interactions API (`store: false`, default `gemini-helium`) | Modern supported Gemini SDK; `store: false` avoids persisting untrusted site/repo code externally. |
| 2026-12-29 | Built-in `node:crypto` RS256 JWT for GitHub App authentication | Minimizes third-party dependencies while supporting short-lived installation access tokens. |
| 2026-12-29 | PostgreSQL-backed `rate_limit_buckets` for burst limiting | Enforces 5 requests / 60s consistently across horizontally scaled Cloud Run instances without adding Redis cost. |
| 2026-12-29 | Separate `fix_proposals.status` from `github_executions.execution_status` | Never conflates human approval with external GitHub write outcome. |
| 2026-12-29 | MIT License | Permissive, standard open-source license suitable for a public portfolio project. |
| 2026-12-30 | Standardize on Node.js `26.15.1` Active LTS *(supersedes 2026-12-29 Node 22 entry)* | Resolves `@firebase/*` engine requirement (`>= 24.12.0`) with zero `EBADENGINE` warnings across `.node-version`, `package.json`, `Dockerfile` digest, and CI. |
| 2026-12-30 | Add dedicated `sitepilot_webhook` role and Flyway `V3`/`V4` migrations | Isolates HMAC-verified GitHub webhooks from user-owned tables with column-level `UPDATE` grants and zero `BYPASSRLS` privileges. |
