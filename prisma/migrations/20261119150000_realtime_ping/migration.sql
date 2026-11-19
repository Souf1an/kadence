CREATE OR REPLACE FUNCTION public.notify_orders_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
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

CREATE TRIGGER orders_changed_trigger
AFTER INSERT OR UPDATE OF status ON public."Order"
FOR EACH ROW EXECUTE FUNCTION public.notify_orders_changed();