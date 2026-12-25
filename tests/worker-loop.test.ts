import { describe, expect, it } from "vitest";
import {
  WORKER_CLEANUP_MS,
  WORKER_CLEANUP_RETRY_MS,
  workerTurn,
  type WorkerTurnDeps,
} from "@/lib/worker-loop";

describe("worker turn cleanup", () => {
  it("keeps the later lanes running and retries a failed cleanup after its wait", async () => {
    let now = 1_800_000_000_000;
    let failing = true;
    let cleanups = 0;
    let rollups = 0;
    let polls = 0;
    const deps: WorkerTurnDeps = {
      health: { renew: async () => true } as unknown as WorkerTurnDeps["health"],
      holdsLock: async () => true,
      stopping: () => false,
      now: () => now,
      presenceActive: async () => false,
      sampleInterval: () => 30_000,
      collect: async () => {},
      drain: async () => {},
      cleanup: async () => {
        cleanups += 1;
        if (failing) throw new Error("db down");
      },
      rollups: async () => {
        rollups += 1;
      },
      updates: async () => {
        polls += 1;
        return { handled: 0, ok: true, waitedSeconds: 0 };
      },
      state: { lastCollection: 0, lastCleanup: 0, lastRollup: 0 },
    };

    await expect(workerTurn(deps)).rejects.toThrow("db down");
    now += 1_000;
    await workerTurn(deps);
    expect({ cleanups, rollups, polls }).toEqual({ cleanups: 1, rollups: 1, polls: 1 });

    now += WORKER_CLEANUP_RETRY_MS;
    failing = false;
    await workerTurn(deps);
    expect(cleanups).toBe(2);

    // A successful cleanup goes back to the hourly period.
    now += WORKER_CLEANUP_MS;
    await workerTurn(deps);
    expect(cleanups).toBe(2);
    now += 1;
    await workerTurn(deps);
    expect(cleanups).toBe(3);
  });
});
