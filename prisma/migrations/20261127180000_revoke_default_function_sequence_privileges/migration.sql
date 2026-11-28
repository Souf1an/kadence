-- Pre-launch review F4: Supabase's default privileges grant EXECUTE on every FUTURE function and
-- USAGE/SELECT/UPDATE on every FUTURE sequence created by "postgres" in schema public to the API roles
-- anon and authenticated (pg_default_acl). The existing objects are already locked down
-- (lock_down_data_api for tables, revoke_order_ping_execute for the one function); this stops new ones
-- from being exposed by default. service_role is left as it is. Existing objects are not changed.
-- The roles exist only on Supabase: check pg_roles first, so this also replays on a plain shadow
-- database that has none of them (same pattern as revoke_order_ping_execute).
DO $$
DECLARE
  r text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    RETURN;
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
    END IF;
  END LOOP;
END
$$;
