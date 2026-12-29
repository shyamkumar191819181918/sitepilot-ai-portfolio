-- Local development role bootstrap ONLY.
-- Separates migration owner (sitepilot_owner) from restricted runtime role (sitepilot_app).
-- In production Cloud SQL, provision these roles via IaC/Secret Manager with strong passwords.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sitepilot_owner') THEN
    CREATE ROLE sitepilot_owner WITH LOGIN PASSWORD 'local_dev_owner_password_change_me' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sitepilot_app') THEN
    CREATE ROLE sitepilot_app WITH LOGIN PASSWORD 'local_dev_app_password_change_me' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

GRANT CREATE, USAGE ON SCHEMA public TO sitepilot_owner;
ALTER SCHEMA public OWNER TO sitepilot_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO sitepilot_app;

-- Default privileges for objects created by sitepilot_owner are set inside Flyway migrations
-- so RLS and least-privilege grants are strictly version-controlled.
