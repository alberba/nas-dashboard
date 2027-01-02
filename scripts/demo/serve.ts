/**
 * The built hub with an invented month of data: `bun run build && bun run demo`.
 * It uses a temporary database on the local server of DATABASE_URL and drops
 * it on exit. No NAS agent runs, so what is read live from one has no data.
 */
import { spawn } from "node:child_process";
import { Client } from "pg";
import { localEnv, temporaryDatabase } from "../local-database";
import { account, demoOrigin, demoPort } from "./account";
import { startIncoming } from "./incoming";
import { startJellyfin } from "./jellyfin";
import { insertSample, seedHistory } from "./seed";

const SAMPLE_MS = 5000;
const START_LIMIT_MS = 30_000;

const database = await temporaryDatabase("hub_demo");
const client = new Client({ connectionString: database.url });
await client.connect();
await client.query("SET TIME ZONE 'UTC'");
await seedHistory(client);
await insertSample(client);
const jellyfin = await startJellyfin();
const incoming = await startIncoming();

const server = spawn("bun", ["run", "start"], {
  env: {
    ...process.env,
    ...localEnv,
    DATABASE_URL: database.url,
    PORT: String(demoPort),
    BETTER_AUTH_URL: demoOrigin,
    TRUSTED_ORIGINS: demoOrigin,
    ...jellyfin.env,
    ...incoming.env,
  },
  // A group of its own, so the server behind bun also gets the signal.
  detached: true,
  stdio: ["ignore", "ignore", "inherit"],
});
const samples = setInterval(
  () => void insertSample(client).catch((error) => console.error(error)),
  SAMPLE_MS,
);

let closing = false;
async function close(code: number) {
  if (closing) return;
  closing = true;
  clearInterval(samples);
  if (server.pid && server.exitCode === null)
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      // It had already stopped.
    }
  await jellyfin.close();
  await incoming.close();
  await client.end();
  await database.drop();
  process.exit(code);
}
process.on("SIGINT", () => void close(0));
process.on("SIGTERM", () => void close(0));
server.on("exit", () => void close(1));

async function createAccount() {
  const limit = Date.now() + START_LIMIT_MS;
  while (Date.now() < limit) {
    const response = await fetch(`${demoOrigin}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: demoOrigin },
      body: JSON.stringify({ token: localEnv.SETUP_TOKEN, ...account }),
    }).catch(() => null);
    if (response?.ok) return;
    if (response) throw new Error(`La cuenta no se pudo crear: ${response.status}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error("El servidor no ha arrancado; ¿falta bun run build?");
}
try {
  await createAccount();
  console.log(`${demoOrigin} · ${account.email} · ${account.password}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  await close(1);
}
