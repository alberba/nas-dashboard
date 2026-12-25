-- 0014 · memory_total_history · reverse migration
--
-- Operational preconditions (the script refuses only what it can check):
--   1. Stop the app and the worker. A live worker would keep writing
--      sizes while the column is dropped.
--   2. Take a restorable copy of the database (or a schema dump) first.
--   3. Run this file as one transaction against PostgreSQL 18, for example:
--        psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/rollback/0014_memory_total_history.sql
--      The script never touches another migration and aborts unless 0014 is the
--      last applied advance.
--   4. The earlier version writes the sizes in GB with the present memory.
--
-- The sizes cannot be rebuilt: applying 0014 again leaves them null in the
-- buckets already stored, where Recursos shows only the percentage.

BEGIN;

DO $$
DECLARE
  last_applied bigint;
BEGIN
  IF to_regclass('drizzle.__drizzle_migrations') IS NULL THEN
    RAISE EXCEPTION
      'Reversa 0014 cancelada: no existe drizzle.__drizzle_migrations, así que no se puede verificar el journal';
  END IF;

  SELECT max(created_at) INTO last_applied
  FROM drizzle.__drizzle_migrations;

  IF last_applied IS DISTINCT FROM 1798203250790 THEN
    RAISE EXCEPTION
      'Reversa 0014 cancelada: 0014_memory_total_history no es el último avance aplicado (último created_at: %)',
      last_applied;
  END IF;
END $$;

ALTER TABLE "sample_rollups" DROP COLUMN "memoryTotal";

-- The journal entry is identified by the applied 0014 advance (its `when` in
-- drizzle/meta/_journal.json), never by row position, so entries from other
-- migrations are untouched.
DELETE FROM drizzle.__drizzle_migrations
WHERE created_at = 1798203250790;

COMMIT;
