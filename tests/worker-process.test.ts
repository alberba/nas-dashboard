import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "pg";
import { describe, expect, it, vi, type TestContext } from "vitest";
import { localEnv, temporaryDatabase } from "../scripts/local-database";
import { testDatabaseUrl } from "./database";
import {
  deploymentsSnapshot,
  maintenanceSnapshot,
  metricsSnapshot,
} from "./host-fixtures";

const urlOf = (server: Server) =>
  `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** A database, an agent and the workers of one test, all of its own. */
async function startHub({ onTestFinished }: TestContext) {
  const workers: ChildProcess[] = [];
  const agent = createServer((request, response) => {
    const snapshots: Record<string, () => unknown> = {
      "/metrics": metricsSnapshot,
      "/maintenance": maintenanceSnapshot,
      "/deployments": deploymentsSnapshot,
    };
    const body = snapshots[request.url ?? ""]?.();
    response.writeHead(body ? 200 : 404, {
      "Content-Type": "application/json",
    });
    response.end(JSON.stringify(body ?? {}));
  });
  agent.listen(0, "127.0.0.1");
  await once(agent, "listening");
  const database = await temporaryDatabase("hub_worker");
  const client = new Client({ connectionString: database.url });
  onTestFinished(async () => {
    for (const worker of workers) worker.kill("SIGKILL");
    agent.close();
    await client.end();
    await database.drop();
  });
  await client.connect();

  /** Runs the real entry point with nothing inherited from the hub's own env. */
  function startWorker(env: Record<string, string> = {}) {
    const worker = spawn(
      process.execPath,
      ["--import", "tsx", "src/worker.ts"],
      {
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "production",
          ...localEnv,
          BETTER_AUTH_URL: "http://localhost:3000",
          DATABASE_URL: database.url,
          NAS_AGENT_URL: urlOf(agent),
          ...env,
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    workers.push(worker);
    let errors = "";
    worker.stderr!.on("data", (chunk) => (errors += chunk));
    // `close` comes after the last output; `exit` may come before it.
    const exit = once(worker, "close").then(([code]) => code as number | null);
    return { worker, exit, errors: () => errors };
  }

  /** Ends the session that holds the advisory lock and no other. */
  async function killLockSession() {
    const { rows } = await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_locks
        WHERE locktype = 'advisory'
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    );
    expect(rows).toHaveLength(1);
  }

  /** Waits until a session of the worker is blocked by another one. */
  const workerBlocked = () =>
    vi.waitFor(
      async () => {
        const { rows } = await client.query(
          `SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        expect(rows).not.toHaveLength(0);
      },
      { timeout: 40_000, interval: 100 },
    );

  async function sampleCount() {
    const { rows } = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM samples",
    );
    return rows[0].n;
  }

  const collectedMoreThan = (count: number) =>
    vi.waitFor(
      async () => expect(await sampleCount()).toBeGreaterThan(count),
      { timeout: 20_000, interval: 100 },
    );

  return {
    agent,
    client,
    collectedMoreThan,
    database,
    killLockSession,
    sampleCount,
    startWorker,
    workerBlocked,
  };
}

// Most of each test is waiting, so they wait together.
describe.skipIf(!testDatabaseUrl())("worker process", { concurrent: true }, () => {
  it("collects, stops cleanly on SIGTERM and lets the next one take over", async (context) => {
    const { collectedMoreThan, sampleCount, startWorker } = await startHub(context);
    const first = startWorker();
    await collectedMoreThan(0);
    first.worker.kill("SIGTERM");
    expect(await first.exit).toBe(0);

    const before = await sampleCount();
    const next = startWorker();
    await collectedMoreThan(before);
    next.worker.kill("SIGTERM");
    expect(await next.exit).toBe(0);
  }, 60_000);

  it("keeps the cadence of a host while the other hangs, and waits for its pass on SIGTERM", async (context) => {
    const { agent, client, startWorker } = await startHub(context);
    let answer = () => {};
    let requests = 0;
    const hung = createServer((request, response) => {
      if (request.url === "/metrics") requests += 1;
      const send = () => {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(metricsSnapshot()));
      };
      if (request.url === "/metrics") answer = send;
      else response.writeHead(404).end("{}");
    });
    hung.listen(0, "127.0.0.1");
    await once(hung, "listening");
    const samplesOf = async (hostId: string) =>
      (
        await client.query('SELECT id FROM samples WHERE "hostId" = $1', [hostId])
      ).rows.length;
    // A visible tab asks for a sample every 5 s.
    await client.query(
      `INSERT INTO "user" (id, name, email) VALUES ('u', 'Marta', 'marta@example.com')`,
    );
    await client.query(
      `INSERT INTO presence (id, "userId", "expiresAt") VALUES ('p', 'u', now() + interval '1 day')`,
    );
    try {
      const { worker, exit } = startWorker({
        NAS_AGENT_URL: "",
        AGENT_TOKEN: "",
        NAS_HOSTS: JSON.stringify([
          { id: "nas-home", name: "NAS", role: "instance", url: urlOf(agent), token: "a".repeat(32) },
          { id: "apps", name: "Apps", role: "apps-server", url: urlOf(hung), token: "b".repeat(32) },
        ]),
      });
      // Three samples fit well inside the 25 s of the pass that hangs.
      await vi.waitFor(
        async () => expect(await samplesOf("nas-home")).toBeGreaterThanOrEqual(3),
        { timeout: 22_000, interval: 100 },
      );
      expect(requests).toBe(1);

      worker.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(worker.exitCode).toBeNull();
      expect(await samplesOf("apps")).toBe(0);
      answer();
      expect(await exit).toBe(0);
      expect(await samplesOf("apps")).toBe(1);
    } finally {
      hung.closeAllConnections();
      hung.close();
    }
  }, 60_000);

  it("does not wait for a silent host beyond Docker's grace on SIGTERM", async (context) => {
    const { startWorker } = await startHub(context);
    let requests = 0;
    const hung = createServer(() => (requests += 1));
    hung.listen(0, "127.0.0.1");
    await once(hung, "listening");
    try {
      const { worker, exit } = startWorker({
        NAS_AGENT_URL: urlOf(hung),
      });
      await vi.waitFor(() => expect(requests).toBe(1), { timeout: 20_000 });
      const asked = performance.now();
      worker.kill("SIGTERM");
      expect(await exit).toBe(0);
      expect(performance.now() - asked).toBeLessThan(10_000);
    } finally {
      hung.closeAllConnections();
      hung.close();
    }
  }, 60_000);

  // A pass stuck on the samples, and the loop itself stuck on the presence.
  it.for(["samples", "presence"])(
    "exits without its lock even when PostgreSQL holds %s",
    { timeout: 90_000 },
    async (table, context) => {
      const { collectedMoreThan, database, killLockSession, startWorker, workerBlocked } = await startHub(context);
      const { exit } = startWorker();
      await collectedMoreThan(0);
      const blocker = new Client({ connectionString: database.url });
      await blocker.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
        await workerBlocked();
        await killLockSession();
        const code = await Promise.race([
          exit,
          new Promise((resolve) => setTimeout(resolve, 25_000, "alive")),
        ]);
        expect(code).toBe(1);
      } finally {
        await blocker.end();
      }
    },
  );

  it("stops in order when PostgreSQL closes every connection", async (context) => {
    const { client, collectedMoreThan, startWorker } = await startHub(context);
    const { exit, errors } = startWorker();
    await collectedMoreThan(0);
    // Between turns: the pool has idle connections besides the one of the lock.
    await vi.waitFor(
      async () => {
        const { rows } = await client.query(
          `SELECT now() - state_change > interval '300 ms' AND state = 'idle' AS idle
             FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()`,
        );
        expect(rows.length).toBeGreaterThan(1);
        expect(rows.every((row) => row.idle)).toBe(true);
      },
      { timeout: 20_000, interval: 50 },
    );
    await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()`,
    );
    expect(await exit).toBe(1);
    // A crash prints the stack of the unhandled event.
    expect(errors()).not.toContain("Unhandled");
  }, 60_000);

  it("deletes the Jellyfin history older than 12 months", async (context) => {
    const { client, startWorker } = await startHub(context);
    for (const age of ["13 months", "11 months"])
      await client.query(
        `INSERT INTO jellyfin_plays ("playbackId", "itemId", kind, title, person, device, "startedAt", "lastSeenAt", "watchedMs", "convertedMs", hours)
         VALUES ('p', 'i', 'movie', $1::text, 'Marta', 'TV', now() - $1::text::interval, now() - $1::text::interval, 1, 0, '{}')`,
        [age],
      );
    const { worker, exit } = startWorker();
    await vi.waitFor(
      async () => {
        const { rows } = await client.query("SELECT title FROM jellyfin_plays");
        expect(rows).toEqual([{ title: "11 months" }]);
      },
      { timeout: 20_000, interval: 100 },
    );
    worker.kill("SIGTERM");
    expect(await exit).toBe(0);
  }, 60_000);

  it("refuses to run next to an active worker and leaves it running", async (context) => {
    const { collectedMoreThan, startWorker } = await startHub(context);
    const first = startWorker();
    await collectedMoreThan(0);

    expect(await startWorker().exit).toBe(1);

    expect(first.worker.exitCode).toBeNull();
    first.worker.kill("SIGTERM");
    expect(await first.exit).toBe(0);
  }, 60_000);

  it("keeps collecting while Jellyfin hangs, and records once it answers", async (context) => {
    const { client, collectedMoreThan, startWorker } = await startHub(context);
    let hang = true;
    let pending = 0;
    let most = 0;
    const jellyfin = createServer((request, response) => {
      // The library summary hangs all along, on a request of its own.
      if (request.url !== "/Sessions") return;
      most = Math.max(most, (pending += 1));
      response.on("close", () => (pending -= 1));
      if (hang) return;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end("[]");
    });
    jellyfin.listen(0, "127.0.0.1");
    await once(jellyfin, "listening");
    try {
      const { worker, exit } = startWorker({
        JELLYFIN_URL: urlOf(jellyfin),
        JELLYFIN_API_KEY: "test",
      });
      await collectedMoreThan(0);
      expect(pending).toBe(1);
      hang = false;
      await vi.waitFor(
        async () => {
          const { rows } = await client.query("SELECT day FROM jellyfin_coverage");
          expect(rows).toHaveLength(1);
        },
        { timeout: 30_000, interval: 200 },
      );
      expect(most).toBe(1);
      worker.kill("SIGTERM");
      expect(await exit).toBe(0);
    } finally {
      jellyfin.closeAllConnections();
      jellyfin.close();
    }
  }, 60_000);
});
