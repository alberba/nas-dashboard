import { describe, expect, it } from "vitest";
import {
  area,
  corridor,
  curve,
  geometry,
  indexAt,
  rateFigure,
  ratePart,
  runs,
  scaleTop,
  soften,
  total,
  type Dot,
} from "@/components/home/resource-chart";

const MB = 1024 ** 2;
const coordinates = (path: string) =>
  (path.match(/-?[\d.]+,-?[\d.]+/g) ?? []).map((pair) =>
    pair.split(",").map(Number),
  );

describe("gaps", () => {
  it("softens the line without touching gaps, ends or steady values", () => {
    expect(soften([1, 5, null, 8, 8, 8])).toEqual([1, 5, null, 8, 8, 8]);
    const [first, middle, last] = soften([0, 4, 0], 1) as number[];
    expect([first, last]).toEqual([0, 0]);
    expect(middle).toBe(2);
  });

  it("splits the series at every null and keeps real zeros", () => {
    expect(
      runs([null, 1, 0, null, null, 3]).map((run) => run.map((p) => p.index)),
    ).toEqual([[1, 2], [5]]);
    expect(runs([null, null])).toEqual([]);
  });

  it("does not add up a known and an unknown rate", () => {
    expect(total(2, 3)).toBe(5);
    expect(total(2, null)).toBeNull();
  });

  it("breaks the usual range where it is unknown", () => {
    const band = { low: 5, high: 20 };
    const geo = geometry(200, 5, 80);
    expect(
      corridor([band, band, null, band, band], geo).fill.match(/Z/g),
    ).toHaveLength(2);
    expect(corridor([null, null], geo)).toEqual({ fill: "", limits: "" });
  });
});

describe("curve", () => {
  it("never goes past the samples", () => {
    const dots: Dot[] = [[0, 90], [10, 90], [20, 10], [30, 12], [40, 90]];
    for (const [, y] of coordinates(curve(dots))) {
      expect(y).toBeGreaterThanOrEqual(10);
      expect(y).toBeLessThanOrEqual(90);
    }
  });

  it("draws constant, single and empty series without invalid numbers", () => {
    const flat = curve([[0, 5], [10, 5], [20, 5]]);
    expect(coordinates(flat).every(([, y]) => y === 5)).toBe(true);
    expect(curve([[3, 4]])).toMatch(/^M3\.0,4\.0/);
    expect(area([[3, 4]])).toBe("");
    expect(curve([])).toBe("");
  });
});

describe("scale and position", () => {
  it("keeps every value inside the scale, also without data", () => {
    expect(scaleTop([10, 95], "percent")).toBeGreaterThanOrEqual(95);
    expect(scaleTop([5 * MB, null], "rate")).toBeGreaterThan(5 * MB);
    expect(scaleTop([], "rate")).toBeGreaterThan(0);
    expect(scaleTop([0, 0], "rate")).toBeGreaterThan(0);
  });

  it("finds the sample drawn at a position and stays inside the series", () => {
    const geo = geometry(276, 97, 80);
    for (const index of [0, 40, 96])
      expect(indexAt(geo.x(index), 276, 97)).toBe(index);
    expect(indexAt(-50, 276, 97)).toBe(0);
    expect(indexAt(276, 276, 97)).toBe(96);
    expect(Number.isFinite(geometry(276, 1, 80).x(0))).toBe(true);
  });
});

describe("rates", () => {
  it("picks the unit by size", () => {
    expect(rateFigure(0)).toEqual({ text: "0", unit: "KB/s" });
    expect(rateFigure(6.2 * MB)).toEqual({ text: "6,2", unit: "MB/s" });
    expect(rateFigure(29.4 * MB)).toEqual({ text: "29", unit: "MB/s" });
    expect(rateFigure(1023.9 * 1024).unit).toBe("MB/s");
  });

  it("writes a part in the unit of the total", () => {
    expect(ratePart(0.5 * MB, 6 * MB)).toBe("0,5");
  });
});
