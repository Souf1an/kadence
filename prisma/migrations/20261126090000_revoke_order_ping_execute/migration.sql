-- Supabase's default privileges grant EXECUTE on new public functions directly to anon,
-- authenticated and service_role; REVOKE ... FROM PUBLIC (realtime_ping, order_ping_skip_flag)
-- does not remove those direct grants. The trigger function never needs them: triggers do not
-- check EXECUTE when they fire, and it runs as its owner (SECURITY DEFINER).
-- The roles exist only on Supabase: check pg_roles first, so this also replays on a plain
-- shadow database that has none of them.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.notify_orders_changed() FROM %I', r);
    END IF;
  END LOOP;
END
$$;
