import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from "./database";

const baseUrl = testDatabaseUrl();

describe.skipIf(!baseUrl)("ajustes por host", () => {
  let context: TestDatabase;
  let db: typeof import("@/lib/db").db;
  let pool: typeof import("@/lib/db").pool;
  let settings: typeof import("@/lib/settings");

  beforeAll(async () => {
    context = await createTestDatabase(baseUrl!);
    process.env.DATABASE_URL = context.url;
    ({ db, pool } = await import("@/lib/db"));
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(db, { migrationsFolder: "./drizzle" });
    settings = await import("@/lib/settings");
  });

  afterAll(async () => {
    await pool.end();
    await dropTestDatabase(context);
  });

  /** `ctid` changes with every new version of the row. */
  const version = async () =>
    (await db.execute(sql`SELECT ctid::text AS v FROM configuration`)).rows;

  const watch = {
    identities: { web: { containerId: "a" } },
    entries: {},
  } as unknown as NonNullable<import("@/lib/types").Settings["watch"]>;

  it("no reescribe la fila si nada cambia", async () => {
    await settings.mutateSettings("host", (current) => ({ ...current, cpu: 70, watch }));
    const before = await version();
    const next = await settings.mutateSettings("host", (current) => ({ ...current }));
    expect(next.cpu).toBe(70);
    expect(await version()).toEqual(before);
  });

  it("guarda un cambio hecho sobre el propio objeto recibido", async () => {
    await settings.mutateSettings("host", (current) => ({ ...current, watch }));
    await settings.mutateSettings("host", (current) => {
      current.watch!.identities.web.containerId = "b";
      return current;
    });
    const stored = await settings.getSettings("host");
    expect(stored.watch!.identities.web.containerId).toBe("b");
  });
});
