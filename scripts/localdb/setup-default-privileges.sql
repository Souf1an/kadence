-- For kadence_test ONLY (built from empty by the migrations). Run by setup.ps1 BEFORE the first migration, after
-- setup.sql. NEVER run it on a restored copy: pg_restore does not revoke what these defaults grant, so the copy
-- would show privileges production does not have (seen in the rehearsal of 2 Dec 2026). Running it AFTER the
-- migrations would re-add what revoke_default_function_sequence_privileges removed; setup.ps1 skips it then.
-- LOCAL ONLY.
--
-- Supabase's default privileges, so the migrations' REVOKEs have something to revoke and the DEPLOY.md
-- section 5 checks mean something. Evidence in the migration comments: Supabase grants new tables ALL,
-- new functions EXECUTE and new sequences USAGE/SELECT/UPDATE to these roles for objects postgres creates
-- in public (lock_down_data_api, revoke_order_ping_execute, revoke_default_function_sequence_privileges).
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
