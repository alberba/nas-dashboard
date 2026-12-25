import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

/** Throwaway values, only for servers that these scripts start on loopback. */
export const localEnv = {
  HUB_E2E_HARNESS: "1",
  BETTER_AUTH_SECRET: "ci-only-auth-secret-at-least-thirty-two-characters",
  SETUP_TOKEN: "ci-only-setup-token-at-least-thirty-two-characters",
  NAS_HOSTS: "",
  NAS_AGENT_URL: "http://127.0.0.1:9450",
  AGENT_TOKEN: "ci-only-agent-token-at-least-thirty-two-characters",
};

/** The local PostgreSQL server of `DATABASE_URL`; never a remote one. */
export function localServer(): string {
  const value = process.env.DATABASE_URL;
  if (!value)
    throw new Error("Falta DATABASE_URL apuntando a un PostgreSQL local");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname))
    throw new Error("DATABASE_URL debe ser de loopback");
  return value;
}

/** Creates and migrates a database of its own, and drops only that one. */
export async function temporaryDatabase(prefix: string) {
  const server = localServer();
  const name = `${prefix}_${randomBytes(5).toString("hex")}`;
  const query = async (text: string) => {
    const admin = new Client({ connectionString: server });
    await admin.connect();
    try {
      await admin.query(text);
    } finally {
      await admin.end();
    }
  };
  await query(`CREATE DATABASE "${name}"`);
  const drop = () => query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  const scoped = new URL(server);
  scoped.pathname = `/${name}`;
  const url = scoped.toString();
  const client = new Client({ connectionString: url });
  try {
    await client.connect();
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
  } catch (cause) {
    await client.end().catch(() => {});
    await drop();
    throw new Error("No se pudo migrar la base temporal", { cause });
  }
  await client.end();
  return { url, drop };
}
