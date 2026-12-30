-- SitePilot AI — Narrow Webhook Column-Level Privileges (V4)
-- Forward-only migration; NEVER modifies V1, V2, or V3.
--
-- Trust boundary note:
--   `app.webhook_installation_id` is a transaction-local custom GUC set by the
--   application after HMAC-SHA256 signature verification and App ID checking.
--   It is defense-in-depth scoping inside PostgreSQL RLS, NOT an unforgeable
--   identity mechanism by itself if the `sitepilot_webhook` credential were compromised.
--   Narrowing UPDATE grants to exact required columns further reduces blast radius.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sitepilot_webhook') THEN
    -- Replace table-wide UPDATE on github_installations with exact required columns
    REVOKE UPDATE ON github_installations FROM sitepilot_webhook;
    GRANT UPDATE (status, suspended_at, disconnected_at, updated_at)
      ON github_installations
      TO sitepilot_webhook;

    -- Replace table-wide UPDATE on github_repositories with exact required columns
    -- (prevents mutating immutable ownership or GitHub repository ID)
    REVOKE UPDATE ON github_repositories FROM sitepilot_webhook;
    GRANT UPDATE (
      installation_record_id,
      full_name,
      default_branch,
      is_private,
      is_selected,
      removed_at,
      updated_at
    )
      ON github_repositories
      TO sitepilot_webhook;
  END IF;
END
$$;
