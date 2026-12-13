-- 0011 · storage_history · reverse migration
--
-- Operational preconditions (the script refuses only what it can check):
--   1. Stop the app and the worker. A live worker would keep writing storage
--      values while the column is dropped.
--   2. Take a restorable copy of the database (or a schema dump) first.
--   3. Run this file as one transaction against PostgreSQL 18, for example:
--        psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/rollback/0011_storage_history.sql
--      The script never touches another migration and aborts unless 0011 is the
--      last applied advance.
--   4. After the reverse the previous application version reads the overview
--      history without the storage series; the chart shows a gap until 0011
--      is applied again.
--
-- The storage column holds derived aggregates only; the rollup rows are
-- untouched, so nothing has to be exported before dropping it. Applying 0011
-- again recreates the column (null until the next rollup pass refills it).

BEGIN;

DO $$
DECLARE
  last_applied bigint;
BEGIN
  IF to_regclass('drizzle.__drizzle_migrations') IS NULL THEN
    RAISE EXCEPTION
      'Reversa 0011 cancelada: no existe drizzle.__drizzle_migrations, así que no se puede verificar el journal';
  END IF;

  SELECT max(created_at) INTO last_applied
  FROM drizzle.__drizzle_migrations;

  IF last_applied IS DISTINCT FROM 1797187915019 THEN
    RAISE EXCEPTION
      'Reversa 0011 cancelada: 0011_storage_history no es el último avance aplicado (último created_at: %)',
      last_applied;
  END IF;
END $$;

ALTER TABLE "sample_rollups" DROP COLUMN "storage";

-- The journal entry is identified by the applied 0011 advance (its `when` in
-- drizzle/meta/_journal.json), never by row position, so entries from other
-- migrations are untouched.
DELETE FROM drizzle.__drizzle_migrations
WHERE created_at = 1797187915019;

COMMIT;
