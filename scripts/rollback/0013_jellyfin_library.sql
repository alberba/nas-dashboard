-- 0013 · jellyfin_library · reverse migration
--
-- Operational preconditions (the script refuses only what it can check):
--   1. Stop the app and the worker. A live worker would keep writing the
--      summary while the table is dropped.
--   2. Take a restorable copy of the database (or a schema dump) first.
--   3. Run this file as one transaction against PostgreSQL 18, for example:
--        psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/rollback/0013_jellyfin_library.sql
--      The script never touches another migration and aborts unless 0013 is the
--      last applied advance.
--
-- The table only holds the last daily summary: applying 0013 again makes the
-- worker read the library and rebuild it.

BEGIN;

DO $$
DECLARE
  last_applied bigint;
BEGIN
  IF to_regclass('drizzle.__drizzle_migrations') IS NULL THEN
    RAISE EXCEPTION
      'Reversa 0013 cancelada: no existe drizzle.__drizzle_migrations, así que no se puede verificar el journal';
  END IF;

  SELECT max(created_at) INTO last_applied
  FROM drizzle.__drizzle_migrations;

  IF last_applied IS DISTINCT FROM 1798153114660 THEN
    RAISE EXCEPTION
      'Reversa 0013 cancelada: 0013_jellyfin_library no es el último avance aplicado (último created_at: %)',
      last_applied;
  END IF;
END $$;

DROP TABLE "jellyfin_library";

-- The journal entry is identified by the applied 0013 advance (its `when` in
-- drizzle/meta/_journal.json), never by row position, so entries from other
-- migrations are untouched.
DELETE FROM drizzle.__drizzle_migrations
WHERE created_at = 1798153114660;

COMMIT;
