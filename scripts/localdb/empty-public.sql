-- Drops every object in schema public and KEEPS the schema, its owner, ACL, comment and default privileges.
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
