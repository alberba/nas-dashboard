import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema";
const globalDb = globalThis as unknown as { hubPool?: Pool };

/**
 * A connection lost outside a query emits `error`, and without a listener that
 * ends the process. The pool replaces an idle one by itself; a borrowed one
 * makes the next query of its owner fail.
 */
function createPool() {
  const created = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 8,
  });
  created.on("error", (error: Error & { code?: string }) =>
    console.error(
      `Conexión con PostgreSQL perdida (${error.code ?? error.name})`,
    ),
  );
  created.on("connect", (client) => client.on("error", () => {}));
  return created;
}

export const pool = globalDb.hubPool ?? createPool();
if (process.env.NODE_ENV !== "production") globalDb.hubPool = pool;
export const db = drizzle(pool, { schema });
