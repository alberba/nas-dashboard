-- 0012 · jellyfin_plays · reverse migration
--
-- Operational preconditions (the script refuses only what it can check):
--   1. Stop the app and the worker. A live worker would keep recording
--      playbacks while the tables are dropped.
--   2. Take a restorable copy of the database (or a schema dump) first.
--   3. Run this file as one transaction against PostgreSQL 18, for example:
--        psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/rollback/0012_jellyfin_plays.sql
--      The script never touches another migration and aborts unless 0012 is the
--      last applied advance.
--
-- This deletes the whole Jellyfin history. It cannot be rebuilt from anywhere
-- else: Jellyfin does not keep it. Only the copy of step 2 preserves it, and
-- applying 0012 again starts an empty history.

BEGIN;

DO $$
DECLARE
  last_applied bigint;
BEGIN
  IF to_regclass('drizzle.__drizzle_migrations') IS NULL THEN
    RAISE EXCEPTION
      'Reversa 0012 cancelada: no existe drizzle.__drizzle_migrations, así que no se puede verificar el journal';
  END IF;

  SELECT max(created_at) INTO last_applied
  FROM drizzle.__drizzle_migrations;

  IF last_applied IS DISTINCT FROM 1798152930967 THEN
    RAISE EXCEPTION
      'Reversa 0012 cancelada: 0012_jellyfin_plays no es el último avance aplicado (último created_at: %)',
      last_applied;
  END IF;
END $$;

DROP TABLE "jellyfin_plays";
DROP TABLE "jellyfin_coverage";

-- The journal entry is identified by the applied 0012 advance (its `when` in
-- drizzle/meta/_journal.json), never by row position, so entries from other
-- migrations are untouched.
DELETE FROM drizzle.__drizzle_migrations
WHERE created_at = 1798152930967;

COMMIT;
