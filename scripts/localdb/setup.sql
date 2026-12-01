-- Local PostgreSQL stand-in for what Supabase provides and our migrations expect.
-- Run by scripts/localdb/setup.ps1 in EACH local database (kadence_test, kadence_rehearsal), as the
-- postgres user, BEFORE the migrations. Idempotent: running it again changes nothing.
-- LOCAL ONLY. Never run this against a Supabase project (it would only add a fake realtime.send there).
--
-- What the repository references (searched in all migrations and scripts, 1 Dec 2026):
--   * roles anon, authenticated, service_role: used only behind `pg_roles` checks in
--     lock_down_data_api, revoke_order_ping_execute and revoke_default_function_sequence_privileges.
--     Without them those migrations silently skip their REVOKEs, so they are created here.
--   * realtime.send(jsonb, text, text, boolean): called by the order trigger function
--     notify_orders_changed() (realtime_ping, order_ping_skip_flag). Only the demo reset skips it.
--   * nothing else: no extensions, no auth/storage/extensions schemas, no supabase_admin, no vault.

-- 1. The API roles. Roles are cluster-wide; NOLOGIN: nobody connects as them.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
END
$$;

-- 2. Supabase's default privileges, so the migrations' REVOKEs have something to revoke and the DEPLOY.md
-- section 5 checks mean something. Evidence in the migration comments: Supabase grants new tables ALL,
-- new functions EXECUTE and new sequences USAGE/SELECT/UPDATE to these roles for objects postgres creates
-- in public (lock_down_data_api, revoke_order_ping_execute, revoke_default_function_sequence_privileges).
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;

-- 3. Stub for Supabase Realtime's send(). Same signature as the call in the migrations; does nothing.
CREATE SCHEMA IF NOT EXISTS realtime;
CREATE OR REPLACE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean DEFAULT true)
RETURNS void
LANGUAGE sql
AS 'SELECT';
