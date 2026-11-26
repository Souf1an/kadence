-- Demo reset (step 17a): let one transaction skip the realtime "orders changed" ping without
-- disabling the trigger (DISABLE TRIGGER would lock the whole "Order" table for every
-- restaurant). The reset runs set_config('kadence.skip_order_ping', 'on', true): the setting is
-- TRANSACTION-local, so every other transaction (and the next one on the same pooled
-- connection) still sends the ping. current_setting(..., true) returns NULL when unset.
-- Body otherwise copied exactly from 20261119150000_realtime_ping.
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
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_orders_changed() FROM PUBLIC;
