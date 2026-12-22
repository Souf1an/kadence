-- Private kitchen channel, step 2 of 2. NOT a migration yet, on purpose: `prisma migrate deploy` applies
-- every pending migration at once, and this one must run only after the new board is deployed and checked
-- (screens of the old version listen on the public channel). When that day comes, move this file to
-- prisma/migrations/<date>_kitchen_ping_private_only/migration.sql and deploy it.
-- To go back: run the function of 20261222100000_private_kitchen_channel again (it sends both).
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
    true
  );
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_orders_changed() FROM PUBLIC;
