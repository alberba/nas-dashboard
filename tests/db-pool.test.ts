import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from "./database";

const baseUrl = testDatabaseUrl();

describe.skipIf(!baseUrl)("database pool", () => {
  let context: TestDatabase;
  let killer: Client;
  let db: typeof import("@/lib/db").db;
  let pool: typeof import("@/lib/db").pool;
  let log: ReturnType<typeof vi.spyOn>;
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  let previous: NodeJS.UncaughtExceptionListener[];

  beforeAll(async () => {
    context = await createTestDatabase(baseUrl!);
    process.env.DATABASE_URL = context.url;
    ({ db, pool } = await import("@/lib/db"));
    killer = new Client({ connectionString: context.url });
    await killer.connect();
  });

  afterAll(async () => {
    await pool.end();
    await killer.end();
    await dropTestDatabase(context);
  });

  beforeEach(() => {
    uncaught.length = 0;
    previous = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    process.on("uncaughtException", onUncaught);
    log = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.removeAllListeners("uncaughtException");
    for (const listener of previous) process.on("uncaughtException", listener);
    log.mockRestore();
  });

  async function kill(pid: number) {
    await killer.query("SELECT pg_terminate_backend($1)", [pid]);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  async function answers() {
    return (await pool.query("SELECT 1 AS one")).rows;
  }

  it("replaces an idle connection that PostgreSQL closes", async () => {
    const { rows } = await pool.query("SELECT pg_backend_pid() AS pid");
    await kill(rows[0].pid);
    expect(uncaught).toEqual([]);
    expect(log.mock.calls.flat().join()).toContain("57P01");
    expect(await answers()).toEqual([{ one: 1 }]);
  });

  it("fails only the transaction whose connection PostgreSQL closes", async () => {
    await expect(
      db.transaction(async (tx) => {
        const { rows } = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        await kill(rows[0].pid);
        await tx.execute(sql`SELECT 1`);
      }),
    ).rejects.toThrow();
    expect(uncaught).toEqual([]);
    expect(await answers()).toEqual([{ one: 1 }]);
  });
});
