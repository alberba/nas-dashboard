import type { PoolClient } from "pg";
import { gt, lt } from "drizzle-orm";
import { db, pool } from "./lib/db";
import { operations, presence } from "./lib/schema";
import { readRuntimeConfig, RuntimeConfigError } from "./lib/runtime-config";
import { createCollector } from "./lib/collector";
import { cleanupExpiredIncidents } from "./lib/incident-store";
import {
  acquireCollectionLock,
  CollectionLockLost,
  holdsCollectionLock,
  releaseCollectionLock,
  runDispatchOnce,
} from "./lib/notification-dispatch";
import { runDigestOnce, publicDigestReason, type DigestTransition } from "./lib/digest-runs";
import { createUpdatesLane } from "./lib/telegram-updates";
import { cleanupTelegramState } from "./lib/telegram-cleanup";
import { backfillRollups, pruneHistory, rollupRecent } from "./lib/history-rollups";
import { jellyfinConfig } from "./lib/jellyfin/client";
import { pruneJellyfinHistory, startJellyfinRecorder } from "./lib/jellyfin/history";
import { startJellyfinLibrary } from "./lib/jellyfin/library";
import { sampleInterval } from "./lib/validation";
import { WorkerHealth } from "./lib/worker-health";
import {
  WORKER_IDLE_MS,
  drainWorker,
  workerTurn,
} from "./lib/worker-loop";

const digestTransitionLabels: Record<DigestTransition["status"], string> = {
  expired: "vencido",
  failed: "fallo",
  uncertain: "incierto",
};

/**
 * One bounded line per durable terminal transition. It names only the civil
 * date and the finite reason: the payload, the chat, the bot token and any
 * provider body stay out of the log.
 */
function logDigestTransition(event: DigestTransition) {
  const reason = publicDigestReason(event.reason) ?? "unknown";
  console.log(
    `Resumen diario ${event.date}: ${digestTransitionLabels[event.status]} (${reason})`,
  );
}

/** Longest wait for the work in flight on exit, inside Docker's 10 s grace. */
const SETTLE_MS = 5_000;
const CLOSE_MS = 1_000;
/** Last resort if the loop itself is stuck; longer than a provider timeout. */
const LOCK_LOST_EXIT_MS = 15_000;

let lastCollection = 0;
let lastCleanup = 0;
let lastRollup = 0;
let stopping = false;
let lockLost = false;
let health: WorkerHealth | null = null;
const shutdown = new AbortController();

function stop() {
  stopping = true;
  // The shutdown and a lost lock must never leave a healthy mark behind.
  health?.closeSync();
  shutdown.abort();
}

/** Nothing may keep working without the advisory lock. */
function loseLock() {
  lockLost = true;
  stop();
  setTimeout(() => process.exit(1), LOCK_LOST_EXIT_MS).unref();
}

/** True when the work ended in time; false when it is stuck. */
async function within(ms: number, work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const ended = await Promise.race([
    work.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]);
  clearTimeout(timer);
  return ended;
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);

/** Responsive sleep: shutdown or a lost lock session releases the loop. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      shutdown.signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (shutdown.signal.aborted) done();
    else shutdown.signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Drains a bounded batch so delivery never starves collection. Every turn
 * dispatches at most one individual job and then offers the daily digest one
 * opportunity: a long batch can never hide the moment its window closes. Each
 * completed lane renews the health mark.
 */
async function drain(
  config: ReturnType<typeof readRuntimeConfig>,
  lock: PoolClient,
  workerHealth: WorkerHealth,
) {
  await drainWorker({
    health: workerHealth,
    stopping: () => stopping,
    runDispatch: () =>
      runDispatchOnce({
        client: lock,
        config,
        signal: shutdown.signal,
      }),
    runDigest: () =>
      runDigestOnce({
        client: lock,
        config,
        signal: shutdown.signal,
        onTransition: logDigestTransition,
      }),
  });
}

async function close(lock: PoolClient) {
  if (!lockLost) await releaseCollectionLock(lock).catch(() => {});
  try {
    lock.release();
  } catch {
    // The dedicated session may already be closed after lock loss.
  }
  await pool.end().catch(() => {});
}

async function main() {
  // Validate the whole environment before the pool is used: a worker with an
  // unusable configuration must never take the collection lock or query the
  // database.
  const config = readRuntimeConfig();
  const hosts = config.hosts;
  const collector = createCollector(hosts);
  const jellyfin = jellyfinConfig();
  let recorder: ReturnType<typeof startJellyfinRecorder> | null = null;
  let library: ReturnType<typeof startJellyfinLibrary> | null = null;
  const lock = await pool.connect();
  // Only a private chat will ever match the operator allowlist (D-11); the lane
  // itself refuses a group id with one finite line.
  const updatesLane = config.telegram
    ? createUpdatesLane({
        client: lock,
        config,
        signal: shutdown.signal,
        log: (line) => console.error(line),
      })
    : null;
  health = new WorkerHealth({
    holdsLock: () => holdsCollectionLock(lock),
    stalled: collector.stalled,
    log: (line) => console.error(line),
  });
  // A mark left by a previous process in the same tmpfs never means health.
  health.invalidateSync();
  // Any error or normal end of the dedicated session means the advisory lock
  // is gone: stop claiming, abort in-flight work and let a new owner recover.
  lock.on("error", loseLock);
  lock.on("end", loseLock);

  try {
    if (!(await acquireCollectionLock(lock)))
      throw new Error("Ya hay un recolector activo");
    console.log(
      `Recolector iniciado para ${hosts.map((host) => host.name).join(", ")}`,
    );
    if (jellyfin) {
      const lane = {
        config: jellyfin,
        db,
        signal: shutdown.signal,
        log: (line: string) => console.error(line),
      };
      recorder = startJellyfinRecorder(lane);
      library = startJellyfinLibrary(lane);
    }
    // D-20: fill the history rollups from the existing samples before anything
    // may shorten the raw retention. It is idempotent and a failure must not
    // stop the collector from starting; the periodic pass keeps the recent
    // hours current either way.
    try {
      const days = await backfillRollups(db, {
        stopping: () => stopping,
        onDay: async (day) => {
          console.log(`Rollups de historial: día ${day}`);
          await health?.renew();
        },
      });
      console.log(`Rollups de historial poblados (${days} días)`);
    } catch {
      console.error("No se pudo poblar el historial agregado; se reintentará al reiniciar");
    }
    const state = { lastCollection, lastCleanup, lastRollup };
    while (!stopping) {
      try {
        await workerTurn({
          health,
          holdsLock: () =>
            lockLost ? Promise.resolve(false) : holdsCollectionLock(lock),
          stopping: () => stopping,
          now: () => Date.now(),
          presenceActive: async () => {
            const [active] = await db
              .select({ id: presence.id })
              .from(presence)
              .where(gt(presence.expiresAt, new Date()))
              .limit(1);
            return Boolean(active);
          },
          sampleInterval,
          collect: () => collector.collect(),
          drain: () => drain(config, lock, health!),
          cleanup: async () => {
            const cutoff = new Date(Date.now() - 30 * 86400000);
            // Raw samples keep 48 h and only once rolled up; rollups and ingest
            // events keep 30 days. A pass is bounded below the health threshold.
            const pruned = await pruneHistory(db);
            if (pruned.deleted > 0)
              console.log(`Historial: ${pruned.deleted} muestras podadas`);
            await cleanupExpiredIncidents(cutoff);
            await db.delete(operations).where(lt(operations.at, cutoff));
            await db.delete(presence).where(lt(presence.expiresAt, new Date()));
            // Bound the bot state: expired tokens and stale silences only.
            await cleanupTelegramState(db, new Date());
            await pruneJellyfinHistory(db);
          },
          rollups: () => rollupRecent(db),
          updates: updatesLane
            ? (budget) => updatesLane.run({ waitSeconds: budget.waitSeconds })
            : undefined,
          state,
        });
        lastCollection = state.lastCollection;
        lastCleanup = state.lastCleanup;
        lastRollup = state.lastRollup ?? lastRollup;
      } catch (error) {
        if (error instanceof CollectionLockLost || lockLost) throw error;
        console.error(
          "Error de recogida; se volverá a comprobar sin repetir acciones",
        );
      }
      if (!stopping) await delay(updatesLane ? updatesLane.idleMs() : WORKER_IDLE_MS);
    }
    if (lockLost) throw new CollectionLockLost();
  } finally {
    health?.closeSync();
    const settled = await within(
      SETTLE_MS,
      Promise.all([collector.settled(), recorder?.stop(), library?.stop()]),
    );
    // Stuck work keeps the lock until the process exits and its session closes.
    if (settled) await within(CLOSE_MS, close(lock));
  }
}

// An explicit exit: stuck work must not keep the process alive.
main().then(() => process.exit(0), (error) => {
  if (error instanceof RuntimeConfigError) {
    // The message names variables and finite reasons, never their values.
    console.error(error.message);
  } else if (error instanceof CollectionLockLost) {
    console.error(error.message);
  } else {
    console.error("No se pudo iniciar el recolector");
  }
  process.exit(1);
});
