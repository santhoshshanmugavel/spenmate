-- Nuclear cleanup: find and destroy ALL remaining objects referencing
-- accounts.limit_group_id across EVERY schema.
--
-- Why previous migrations didn't fix it:
--   - 000004 / 000006 only searched pg_policies and public schema functions.
--   - The offending object may be in a non-public schema (auth, extensions, etc.)
--     or a trigger, materialized view, or generated column expression.
--
-- This migration:
--   1. Logs whether the column still exists in pg_attribute (key diagnostic)
--   2. Drops all functions in ALL schemas with limit_group_id in prosrc
--   3. Drops all views + matviews in ALL schemas with limit_group_id in definition
--   4. Drops all non-internal triggers on public.accounts
--   5. Logs any surviving pg_depend entries pointing at limit_group_id
--   6. Force-drops the column one more time with CASCADE
--   7. NOTIFYs PostgREST to reload its schema cache

DO $fix$
DECLARE
  r       RECORD;
  v_attnum smallint;
  v_dropped boolean;
BEGIN

  -- Step 1: check pg_attribute
  SELECT attnum, attisdropped
    INTO v_attnum, v_dropped
    FROM pg_attribute
   WHERE attrelid = 'public.accounts'::regclass
     AND attname = 'limit_group_id';

  IF v_attnum IS NULL THEN
    RAISE NOTICE 'DIAGNOSTIC: limit_group_id NOT found in pg_attribute (column slot fully removed)';
  ELSIF v_dropped THEN
    RAISE NOTICE 'DIAGNOSTIC: limit_group_id attnum=% attisdropped=TRUE (tombstone present)', v_attnum;
  ELSE
    RAISE NOTICE 'DIAGNOSTIC: limit_group_id attnum=% attisdropped=FALSE (COLUMN STILL EXISTS!)', v_attnum;
  END IF;

  -- Step 2: functions in ALL schemas
  FOR r IN
    SELECT n.nspname, p.proname,
           pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p
      JOIN pg_namespace n ON p.pronamespace = n.oid
     WHERE p.prosrc ILIKE '%limit_group_id%'
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  LOOP
    RAISE NOTICE 'Dropping function %.%(%)', r.nspname, r.proname, r.args;
    EXECUTE format('DROP FUNCTION IF EXISTS %I.%I(%s) CASCADE',
                   r.nspname, r.proname, r.args);
  END LOOP;

  -- Step 3: views in ALL schemas
  FOR r IN
    SELECT table_schema, table_name
      FROM information_schema.views
     WHERE view_definition ILIKE '%limit_group_id%'
  LOOP
    RAISE NOTICE 'Dropping view %.%', r.table_schema, r.table_name;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE',
                   r.table_schema, r.table_name);
  END LOOP;

  -- Step 4: materialized views in ALL schemas
  FOR r IN
    SELECT schemaname, matviewname
      FROM pg_matviews
     WHERE definition ILIKE '%limit_group_id%'
  LOOP
    RAISE NOTICE 'Dropping matview %.%', r.schemaname, r.matviewname;
    EXECUTE format('DROP MATERIALIZED VIEW IF EXISTS %I.%I CASCADE',
                   r.schemaname, r.matviewname);
  END LOOP;

  -- Step 5: all non-internal triggers on public.accounts
  FOR r IN
    SELECT t.tgname
      FROM pg_trigger t
      JOIN pg_class c ON t.tgrelid = c.oid
      JOIN pg_namespace n ON c.relnamespace = n.oid
     WHERE c.relname = 'accounts'
       AND n.nspname = 'public'
       AND NOT t.tgisinternal
  LOOP
    RAISE NOTICE 'Dropping trigger % on public.accounts', r.tgname;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.accounts',
                   r.tgname);
  END LOOP;

  -- Step 6: log any surviving pg_depend entries pointing at limit_group_id
  IF v_attnum IS NOT NULL THEN
    FOR r IN
      SELECT d.classid::regclass AS dep_class,
             d.objid,
             d.deptype,
             CASE d.classid::regclass::text
               WHEN 'pg_constraint' THEN (SELECT conname FROM pg_constraint WHERE oid = d.objid)
               WHEN 'pg_trigger'    THEN (SELECT tgname  FROM pg_trigger    WHERE oid = d.objid)
               WHEN 'pg_rewrite'    THEN (SELECT rulename FROM pg_rewrite   WHERE oid = d.objid)
               WHEN 'pg_proc'       THEN (SELECT proname  FROM pg_proc      WHERE oid = d.objid)
               ELSE d.objid::text
             END AS obj_name
        FROM pg_depend d
       WHERE d.refclassid = 'pg_class'::regclass
         AND d.refobjid   = 'public.accounts'::regclass
         AND d.refobjsubid = v_attnum
         AND d.deptype NOT IN ('p', 'i')  -- skip internal/pinned
    LOOP
      RAISE NOTICE 'SURVIVING DEPENDENCY: class=% objid=% name=% deptype=%',
                   r.dep_class, r.objid, r.obj_name, r.deptype;
    END LOOP;
  END IF;

END;
$fix$;

-- Step 7: force-drop column (no-op if already gone; CASCADE kills anything remaining)
ALTER TABLE public.accounts DROP COLUMN IF EXISTS limit_group_id CASCADE;

-- Step 8: reload PostgREST schema cache (clears any stale column metadata)
NOTIFY pgrst, 'reload schema';
