-- Drops every object in schema public and KEEPS the schema, its owner, ACL and comment. It also removes the
-- running role's default grants in public to the three API roles (the dump restores its own, see the end).
-- Used only by fallback-restore.ps1, in the SAME transaction as the restore that follows: never run it alone.
-- No CASCADE: if anything outside public depends on an object here, the drop fails and everything rolls back.
-- Objects that belong to an extension are left alone.
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE
  names text;
  left_over int;
  kind record;
BEGIN
  -- Views and materialized views, then tables, then sequences not owned by a table (owned ones go with it).
  FOR kind IN
    SELECT * FROM (VALUES (1, 'v', 'VIEW'), (2, 'm', 'MATERIALIZED VIEW'), (3, 'f', 'FOREIGN TABLE'),
                          (4, 'r', 'TABLE'), (5, 'S', 'SEQUENCE')) AS k(pos, code, word) ORDER BY pos
  LOOP
    SELECT string_agg(format('public.%I', c.relname), ', ') INTO names
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace
      AND (c.relkind = kind.code OR (kind.code = 'r' AND c.relkind = 'p'))
      AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e');
    IF names IS NOT NULL THEN
      EXECUTE format('DROP %s %s', kind.word, names);
    END IF;
  END LOOP;

  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO names
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e');
  IF names IS NOT NULL THEN
    EXECUTE 'DROP ROUTINE ' || names;
  END IF;

  -- Enums, domains, ranges and stand-alone composite types (row types of tables are already gone).
  SELECT string_agg(format('public.%I', t.typname), ', ') INTO names
  FROM pg_type t
  WHERE t.typnamespace = 'public'::regnamespace
    AND (t.typtype IN ('e', 'd', 'r')
         OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c')))
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e');
  IF names IS NOT NULL THEN
    EXECUTE 'DROP TYPE ' || names;
  END IF;

  SELECT (SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
            AND NOT EXISTS (SELECT 1 FROM pg_depend d
                            WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'))
       + (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
            AND NOT EXISTS (SELECT 1 FROM pg_depend d
                            WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'))
  INTO left_over;
  IF left_over > 0 THEN
    RAISE EXCEPTION 'schema public is not empty after the drops: % object(s) left', left_over;
  END IF;
END
$$;

-- Default privileges give every NEW object extra grants, and a dump never revokes them: the restored objects
-- would get the TARGET's defaults on top of their own (seen on Supabase dev, 2 Dec 2026: service_role gained
-- EXECUTE on notify_orders_changed). So remove this role's grants to the API roles in public before the
-- restore. The dump's DEFAULT ACL entries come after its object ACLs and grant the SOURCE's defaults again,
-- so the result does not depend on what the target had. supabase_admin's defaults are not touched.
DO $$
DECLARE
  r text;
  word text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      FOREACH word IN ARRAY ARRAY['TABLES', 'SEQUENCES', 'FUNCTIONS'] LOOP
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON %s FROM %I', word, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
