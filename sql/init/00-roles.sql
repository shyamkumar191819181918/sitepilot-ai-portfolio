-- Local development role bootstrap ONLY.
-- Separates:
--   1. sitepilot_owner   — DDL migration owner (Flyway only)
--   2. sitepilot_app     — restricted user-scoped runtime role (NOBYPASSRLS)
--   3. sitepilot_webhook — dedicated least-privilege webhook sync role (NOBYPASSRLS)
-- In production Cloud SQL, provision these roles via IaC/Secret Manager with strong passwords.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sitepilot_owner') THEN
    CREATE ROLE sitepilot_owner WITH LOGIN PASSWORD 'local_dev_owner_password_change_me' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sitepilot_app') THEN
    CREATE ROLE sitepilot_app WITH LOGIN PASSWORD 'local_dev_app_password_change_me' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sitepilot_webhook') THEN
    CREATE ROLE sitepilot_webhook WITH LOGIN PASSWORD 'local_dev_webhook_password_change_me' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

GRANT CREATE, USAGE ON SCHEMA public TO sitepilot_owner;
ALTER SCHEMA public OWNER TO sitepilot_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO sitepilot_app;
GRANT USAGE ON SCHEMA public TO sitepilot_webhook;

-- Default privileges & granular table grants are owned exclusively by Flyway migrations.
