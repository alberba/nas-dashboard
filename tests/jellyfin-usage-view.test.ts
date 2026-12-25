import { describe, expect, it } from "vitest";
import {
  hourValues,
  watched,
  weekKnown,
} from "../src/components/jellyfin/usage-format";

const day = (hours: number | null) => ({ day: "2026-12-01", hours, converted: hours && 0 });

describe("jellyfin usage", () => {
  it("writes minutes below one hour and never turns a little into zero", () => {
    expect(watched(0)).toEqual({ value: "0", unit: "h" });
    expect(watched(0.001)).toEqual({ value: "1", unit: "min" });
    expect(watched(0.5)).toEqual({ value: "30", unit: "min" });
    expect(watched(0.999)).toEqual({ value: "1", unit: "h" });
    expect(watched(5.34)).toEqual({ value: "5,3", unit: "h" });
    expect(watched(9.97)).toEqual({ value: "10", unit: "h" });
    expect(watched(40.4)).toEqual({ value: "40", unit: "h" });
  });

  it("knows a week with a zero and not one without data", () => {
    const empty = Array.from({ length: 7 }, () => day(null));
    expect(weekKnown({ days: [day(4), ...empty] })).toBe(false);
    expect(weekKnown({ days: [...empty, day(0)] })).toBe(true);
  });

  it("does not claim a zero for hours that have not passed yet", () => {
    const hourly = new Array<number>(24).fill(0);
    hourly[21] = 1;
    const usage = { since: "2026-12-24T19:40:00Z", days: [day(1)], hourly };
    // From 20:40 to 23:10 in Madrid.
    const first = hourValues(usage, Date.parse("2026-12-24T22:10:00Z"));
    expect(first.slice(19)).toEqual([null, 0, 1, 0, 0]);
    expect(first[3]).toBeNull();
    const later = hourValues(usage, Date.parse("2026-12-26T00:00:00Z"));
    expect(later).toEqual(hourly);
    expect(
      hourValues({ since: null, days: [day(null)], hourly: hourly.map(() => 0) }),
    ).toEqual(hourly.map(() => null));
  });
});
