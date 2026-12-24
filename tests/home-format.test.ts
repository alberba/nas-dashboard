import { describe, expect, it } from "vitest";
import {
  changeDifference,
  changeTone,
  changeValue,
  civilDayLabel,
  dayState,
  outageDuration,
  serviceDays,
  uptimeNumber,
  weekDayLabel,
} from "@/components/home/home-format";

const day = (...minutes: number[]) => ({
  date: "2026-12-12",
  known: true,
  outages: minutes.map((value) => ({ container: "bazarr", minutes: value })),
});

describe("uptime figure", () => {
  it("shows 100 only without downtime", () => {
    expect(uptimeNumber(100)).toBe("100");
    expect(uptimeNumber(99.854)).toBe("99,85");
    expect(uptimeNumber(99.5)).toBe("99,50");
    expect(uptimeNumber(99.9967)).toBe("99,997");
    for (const value of [99.995, 99.99996, 99.9999999, 100 - 1e-12])
      expect(uptimeNumber(value)).toMatch(/^99,9/);
    expect(uptimeNumber(100, true)).toMatch(/^99,9/);
  });
  it("does not invent a figure without data", () => {
    expect(uptimeNumber(null)).not.toMatch(/\d/);
  });
});

describe("state of a day", () => {
  it("separates short, long and unknown", () => {
    expect(dayState(day())).toBe("ok");
    expect(dayState(day(14))).toBe("short");
    expect(dayState(day(15))).toBe("long");
    expect(dayState(day(10, 8))).toBe("short");
    expect(dayState({ ...day(), known: false })).toBe("unknown");
  });
  it("joins services, longest outage first, and keeps unknown days", () => {
    const days = serviceDays(
      ["2026-12-11", "2026-12-12", "2026-12-13"],
      [
        { container: "sonarr", down: [null, 5, 0] },
        { container: "radarr", down: [null, 12, null] },
      ],
    );
    expect(days.map((item) => item.known)).toEqual([false, true, true]);
    expect(days[1].outages.map((item) => item.container)).toEqual([
      "radarr",
      "sonarr",
    ]);
    expect(days[2].outages).toEqual([]);
  });
});

describe("weekly change", () => {
  it("marks more memory and failures as bad and fewer failures as good", () => {
    expect(changeTone({ id: "container-memory", trend: "up" })).toBe("bad");
    expect(changeTone({ id: "failures", trend: "up" })).toBe("bad");
    expect(changeTone({ id: "failures", trend: "down" })).toBe("good");
    expect(changeTone({ id: "container-memory", trend: "down" })).toBe("neutral");
    expect(changeTone({ id: "cpu", trend: "up" })).toBe("neutral");
  });
  it("formats values and unsigned differences in Spanish", () => {
    expect(changeValue(1.5 * 1024 ** 3, "bytes")).toBe("1,5 GB");
    expect(changeValue(0.4, "rate")).toBe("0 B/s");
    expect(changeDifference(100 * 1024 ** 2, 700 * 1024 ** 2, "bytes")).toBe(
      "600 MB",
    );
    expect(changeDifference(2, 4, "count")).toBe("2");
    expect(changeDifference(0.53, 0.5, "percent")).toMatch(/^0,03\b/);
  });
  it("does not show missing data as zero", () => {
    expect(changeValue(null, "count")).not.toMatch(/\d/);
  });
});

describe("dates", () => {
  it("names civil days and windows in Madrid", () => {
    expect(civilDayLabel("2026-12-12")).toBe("12 dic");
    // 23:30 UTC is already the next day in Madrid.
    expect(weekDayLabel("2026-12-20T23:30:00Z", false)).toMatch(/21/);
  });
  it("formats durations", () => {
    expect(outageDuration(20)).toBe("20 min");
    expect(outageDuration(59.7)).toBe("1 h");
    expect(outageDuration(125)).toBe("2 h 5 min");
  });
});
