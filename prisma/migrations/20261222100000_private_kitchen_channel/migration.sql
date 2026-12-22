-- Private kitchen channel, step 1 of 2.
-- 1. The order ping goes to the public channel (screens of the current version) AND to the private one.
--    Step 2 (prisma/pending/kitchen_ping_private_only.sql) drops the public send, later.
--    A private message reaches only private subscribers and a public one only public subscribers.
CREATE OR REPLACE FUNCTION public.notify_orders_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF current_setting('kadence.skip_order_ping', true) = 'on' THEN
    RETURN NULL;
  END IF;
  PERFORM realtime.send(
    '{}'::jsonb,
    'orders_changed',
    'kitchen:' || NEW."restaurantId" || ':orders',
    false
  );
  PERFORM realtime.send(
    '{}'::jsonb,
    'orders_changed',
    'kitchen:' || NEW."restaurantId" || ':orders',
    true
  );
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_orders_changed() FROM PUBLIC;

-- 2. Who may LISTEN on a private channel: a token (signed with our key, app/api/realtime-token) whose
--    claim names the restaurant of that channel. The publishable key alone has no such claim.
--    There is deliberately NO insert policy: no client can send; only the database does.
--    Skipped where Supabase Realtime does not exist (a plain or local database).
DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NOT NULL
     AND to_regprocedure('realtime.topic()') IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'DROP POLICY IF EXISTS kadence_kitchen_listen ON realtime.messages';
    EXECUTE $policy$
      CREATE POLICY kadence_kitchen_listen ON realtime.messages
      FOR SELECT TO anon
      USING (
        realtime.messages.extension = 'broadcast'
        AND (SELECT realtime.topic()) = 'kitchen:'
          || (SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'kadence_restaurant')
          || ':orders'
      )
    $policy$;
  END IF;
END
$$;
