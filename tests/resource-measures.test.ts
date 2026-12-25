import { describe, expect, it } from "vitest";
import { bytes } from "../src/lib/format";
import {
  ceiling,
  condense,
  containerShares,
  ticksFor,
  withPresent,
  type Point,
} from "../src/components/views/resource-measures";
import { raidFault } from "../src/lib/raid";
import { metricsSnapshot } from "./host-fixtures";

const start = Date.parse("2026-12-20T09:07:00Z");
const pointsEvery = (minutes: number, count: number, cpu: (i: number) => number | null) =>
  Array.from(
    { length: count },
    (_, i): Point => ({
      at: new Date(start + i * minutes * 60_000).toISOString(),
      cpu: cpu(i),
      memory: null,
      rx: null,
      tx: null,
    }),
  );

describe("condense", () => {
  it("keeps a short history as it is", () => {
    const points = pointsEvery(1, 60, (i) => i);
    expect(condense(points)).toBe(points);
  });

  it("averages what is known, keeps whole gaps and leaves the last bucket alone", () => {
    // 721 buckets in groups of five.
    const points = condense(
      pointsEvery(2, 721, (i) => (i < 5 ? null : i < 10 ? (i === 7 ? 30 : null) : 10)),
    );
    expect(points.length).toBeLessThanOrEqual(181);
    expect(points[0].cpu).toBeNull();
    expect(points[1].cpu).toBe(30);
    expect(points[2].cpu).toBe(10);
    expect(points.at(-1)!.at).toBe(new Date(start + 1440 * 60_000).toISOString());
  });
});

describe("the memory a host had", () => {
  it("is never an average of before and after an upgrade", () => {
    const points = condense(
      pointsEvery(2, 721, () => 10).map((point, i) => ({
        ...point,
        memoryTotal: i < 2 ? null : i < 13 ? 8 : 16,
      })),
    );
    // The upgrade falls inside the third group of five.
    expect(points.slice(0, 4).map((point) => point.memoryTotal)).toEqual([8, 8, 16, 16]);
  });

  it("is the live one only in the present", () => {
    const metrics = metricsSnapshot();
    const history = pointsEvery(1, 3, () => 5).map((point) => ({ ...point, memoryTotal: 8 }));
    expect(withPresent(history, metrics).map((point) => point.memoryTotal)).toEqual([
      8, 8, metrics.memory.total,
    ]);
  });
});

describe("withPresent", () => {
  it("ends the history on the live reading and keeps what the host does not report", () => {
    const metrics = { ...metricsSnapshot(), cpu: 42, load: null };
    const history = pointsEvery(1, 3, () => 5).map((point) => ({ ...point, load1: 1.5 }));
    const points = withPresent(history, metrics);
    expect(points.map((point) => point.cpu)).toEqual([5, 5, 42]);
    expect(points.at(-1)!.load1).toBe(1.5);
  });

  it("invents no point without history", () => {
    expect(withPresent([], metricsSnapshot())).toEqual([]);
  });
});

describe("containerShares", () => {
  const points = pointsEvery(5, 3, () => 10);
  const row = (at: string, container: string, cpu: number | null) => ({
    at,
    container,
    cpu,
    memory: null,
    rx: null,
    tx: null,
  });

  it("averages the rows of each bucket, heaviest container first", () => {
    const shares = containerShares(
      "cpu",
      [
        row(points[0].at, "light", 1),
        row(points[0].at, "heavy", 10),
        row(new Date(start + 60_000).toISOString(), "heavy", 30),
        row(points[2].at, "heavy", 6),
      ],
      points,
      { ...metricsSnapshot(), cpuCores: [1] },
      false,
    );
    expect(shares).toEqual([
      { name: "heavy", values: [20, null, 6] },
      { name: "light", values: [1, null, null] },
    ]);
  });

  it("counts CPU over every thread and takes the present from the host", () => {
    const base = metricsSnapshot();
    const metrics = {
      ...base,
      cpuCores: [1, 2, 3, 4],
      containers: [{ ...base.containers[0], name: "heavy", state: "running", cpu: 100 }],
    };
    const [heavy] = containerShares(
      "cpu",
      [row(points[0].at, "heavy", 40)],
      points,
      metrics,
    );
    expect(heavy).toEqual({ name: "heavy", values: [10, null, 25] });
  });

  it("keeps counting every thread without connection, and leaves the present empty", () => {
    const base = metricsSnapshot();
    const metrics = {
      ...base,
      cpuCores: [1, 2, 3, 4],
      containers: [{ ...base.containers[0], name: "heavy", state: "running", cpu: 100 }],
    };
    expect(
      containerShares("cpu", [row(points[0].at, "heavy", 40)], points, metrics, false),
    ).toEqual([{ name: "heavy", values: [10, null, null] }]);
  });

  it("has nobody to name for the disks", () => {
    expect(containerShares("disks", [], points, metricsSnapshot())).toEqual([]);
  });
});

describe("ceiling", () => {
  it("is always over the peak and never far from it", () => {
    for (const kind of ["rate", "load", "ms"] as const)
      for (const peak of [0.03, 0.7, 9, 180, 4_000, 3_000_000, 900_000_000]) {
        const top = ceiling(kind, peak);
        expect(top).toBeGreaterThan(peak);
        if (kind !== "rate" || peak > 1024) expect(top).toBeLessThan(peak * 2.4);
      }
    expect(ceiling("percent", 97)).toBe(100);
  });
});

describe("ticksFor", () => {
  const hours = (at: number) =>
    Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Madrid",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(at),
    );

  it("marks round hours of Madrid", () => {
    const ticks = ticksFor(pointsEvery(10, 145, () => 1), "24h", false);
    expect(ticks).toHaveLength(8);
    for (const { at } of ticks) expect(hours(at) % 3).toBe(0);
  });

  it("marks midnights on both sides of a clock change", () => {
    const from = Date.parse("2026-10-22T10:00:00Z");
    const points = Array.from({ length: 169 }, (_, i) => ({
      ...pointsEvery(60, 1, () => 1)[0],
      at: new Date(from + i * 3_600_000).toISOString(),
    }));
    const ticks = ticksFor(points, "7d", false);
    expect(ticks).toHaveLength(7);
    for (const { at } of ticks) expect(hours(at)).toBe(0);
  });
});

describe("raidFault", () => {
  const array = {
    name: "md1",
    level: "raid5",
    state: "clean",
    disks: 3,
    capacity: 1,
    degraded: 0,
    syncAction: "idle",
    syncCompleted: null,
    syncSpeed: null,
  };

  it("accepts every resting state of a complete array", () => {
    for (const state of ["clean", "active", "active-idle", "write-pending", "read-auto", null])
      expect(raidFault({ ...array, state, degraded: null })).toBeNull();
  });

  it("reports a missing disk or a stopped array", () => {
    expect(raidFault({ ...array, degraded: 1 })).not.toBeNull();
    expect(raidFault({ ...array, state: "inactive" })).not.toBeNull();
  });
});

describe("bytes", () => {
  it("names a unit for amounts under one byte", () => {
    expect(bytes(0.5)).toMatch(/B$/);
  });
});
