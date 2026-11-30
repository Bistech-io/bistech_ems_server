-- infra/db/bootstrap-neon-roles.sql
-- Optional least-privilege role setup for Neon PostgreSQL (run once as `neondb_owner` on an existing Neon database).
-- Usage with psql:
--   psql "$DATABASE_URL_UNPOOLED" -v migrator_password="'<strong-migrator-password>'" -v app_password="'<strong-app-password>'" -f infra/db/bootstrap-neon-roles.sql

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_migrator') THEN
    CREATE ROLE ems_migrator LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app') THEN
    CREATE ROLE ems_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

ALTER ROLE ems_migrator WITH PASSWORD :'migrator_password';
ALTER ROLE ems_app      WITH PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;

-- Allow the Neon owner role to grant/administer objects cleanly and grant ems_migrator schema ownership.
GRANT ems_migrator TO CURRENT_USER;
GRANT CREATE, USAGE ON SCHEMA public TO ems_migrator;
GRANT USAGE ON SCHEMA public TO ems_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

ALTER ROLE ems_app SET statement_timeout = '10s';
ALTER ROLE ems_app SET idle_in_transaction_session_timeout = '30s';
