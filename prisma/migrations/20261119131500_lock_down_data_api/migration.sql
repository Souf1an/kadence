-- 1. Turn on row level security everywhere.
-- With no policies, the API roles (anon, authenticated) can see nothing.
ALTER TABLE "Restaurant"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DiningTable"        ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Category"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MenuItem"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Order"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OrderItem"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Membership"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "session"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "account"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "verification"       ENABLE ROW LEVEL SECURITY;

-- 2. Take away the API roles' access, now and for future tables.
-- Guarded so this migration also works on a plain Postgres without Supabase roles.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
      REVOKE ALL ON TABLES FROM anon, authenticated;
  END IF;
END $$;