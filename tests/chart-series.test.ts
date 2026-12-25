import { bytes } from "../src/lib/format";
import { describe, expect, it } from "vitest";
import {
  containerColor,
  formatSeries,
  niceScale,
  pivotContainers,
  rankedContainers,
  type ContainerHistoryRow,
} from "@/components/views/series";

const rows: ContainerHistoryRow[] = [
  { at: "2026-12-13T19:00:00", container: "beta", cpu: 2, memory: 20, rx: 1, tx: 1 },
  { at: "2026-12-13T19:00:00", container: "alpha", cpu: 5, memory: 50, rx: 3, tx: 2 },
  { at: "2026-12-13T19:05:00", container: "alpha", cpu: null, memory: null, rx: null, tx: null },
  { at: "2026-12-13T19:10:00", container: "beta", cpu: 9, memory: 90, rx: 8, tx: 8 },
];

describe("niceScale", () => {
  it("steps percent scales in round decimal ticks reaching the peak", () => {
    const scale = niceScale(17.4, "percent");
    expect(scale.ticks[0]).toBe(0);
    expect(scale.max).toBeGreaterThanOrEqual(17.4);
    expect(scale.ticks.at(-1)).toBe(scale.max);
    const steps = scale.ticks.slice(1).map((t, i) => t - scale.ticks[i]);
    expect(new Set(steps).size).toBe(1);
    expect(scale.max / steps[0]).toBeLessThanOrEqual(5);
  });

  it("steps byte scales in binary units", () => {
    const scale = niceScale(4.2 * 1024 ** 3, "bytes");
    const step = scale.ticks[1] - scale.ticks[0];
    expect(step / 1024 ** 3).toBe(2);
    expect(scale.max).toBe(6 * 1024 ** 3);
  });

  it("keeps few ticks for every size between two binary units", () => {
    for (const kind of ["bytes", "rate"] as const)
      for (let value = 1; value < 1024 ** 4; value *= 1.37) {
        const { max, ticks } = niceScale(value, kind);
        expect(max).toBeGreaterThanOrEqual(value);
        expect(ticks.length).toBeLessThanOrEqual(6);
      }
  });

  it("falls back to a unit scale without data", () => {
    expect(niceScale(0)).toEqual({ max: 1, ticks: [0, 0.5, 1] });
  });
});

describe("formatSeries", () => {
  it("keeps two decimals for small percentages instead of collapsing to 0 %", () => {
    expect(formatSeries("cpu:qbittorrent", 0.04, "percent")).toBe("0,04 %");
    expect(formatSeries("cpu:qbittorrent", 0.1, "percent")).toBe("0,1 %");
    expect(formatSeries("cpu:qbittorrent", 12.34, "percent")).toBe("12,3 %");
  });
});

describe("pivotContainers", () => {
  it("aligns rows on the union of buckets, in time order, with null gaps", () => {
    const points = pivotContainers(rows);
    expect(points.map((p) => p.at)).toEqual([
      "2026-12-13T19:00:00",
      "2026-12-13T19:05:00",
      "2026-12-13T19:10:00",
    ]);
    expect(points[0]["cpu:alpha"]).toBe(5);
    expect(points[0]["cpu:beta"]).toBe(2);
    // An explicit null bucket stays null, never invented as zero.
    expect(points[1]["cpu:alpha"]).toBeNull();
    expect(points[2]["cpu:beta"]).toBe(9);
  });
});

describe("rankedContainers", () => {
  it("orders heaviest first and honours the name filter", () => {
    const points = pivotContainers(rows);
    expect(rankedContainers(points, "cpu")).toEqual(["beta", "alpha"]);
    expect(rankedContainers(points, "cpu", "ALP")).toEqual(["alpha"]);
    expect(rankedContainers(points, "memory", "zzz")).toEqual([]);
  });
});

describe("containerColor", () => {
  it("sweeps the spectrum by rank, heaviest at red", () => {
    expect(containerColor(0, 28)).toBe("hsl(0 72% 62%)");
    expect(containerColor(7, 28)).toBe("hsl(90 72% 62%)");
  });
});

describe("bytes", () => {
  it("names a unit for amounts under one byte", () => {
    expect(bytes(0.4, true)).toBe("0 B/s");
    expect(bytes(1024, true)).toBe("1 KB/s");
  });
});
