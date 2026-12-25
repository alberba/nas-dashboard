import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Dashboard } from "../src/components/dashboard";
import {
  ageLabel,
  dayLabel,
  duration,
  endClock,
  episodePlace,
  releaseDay,
  remainingMs,
  timeLeft,
  whenLabel,
} from "../src/components/jellyfin/jellyfin-format";
import type { JellyfinSession } from "../src/lib/jellyfin/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

const MINUTE = 60_000;
const session = {
  title: "Flash Gordon",
  episode: { season: 1, number: 4, name: null },
  paused: false,
  positionMs: 0,
  runtimeMs: 65 * MINUTE,
} as JellyfinSession;

describe("jellyfin section", () => {
  const sections = (jellyfin: boolean) =>
    [
      ...renderToStaticMarkup(
        createElement(Dashboard, { name: "Test", jellyfin }),
      ).matchAll(/data-nav="([^"]+)"/g),
    ].map(([, id]) => id);

  it("is absent from navigation until it is configured", () => {
    expect(sections(true)).toContain("jellyfin");
    expect(sections(false)).toContain("maintenance");
    expect(sections(false)).not.toContain("jellyfin");
  });
});

describe("jellyfin formats", () => {
  it("gives the age in the largest unit that says enough", () => {
    const now = Date.parse("2026-12-24T22:30:00Z");
    const age = (at: string) => ageLabel(at, now);
    // Already the 24th in Madrid.
    expect(age("2026-12-23T23:10:00Z")).toBe("hoy");
    expect(age("2026-12-23T22:50:00Z")).toBe("ayer");
    expect(age("2026-12-12T10:00:00Z")).toBe("hace 12 días");
    expect(age("2026-11-20T10:00:00Z")).toBe("hace 1 mes");
    expect(age("2025-10-20T10:00:00Z")).toBe("hace 14 meses");
    expect(age("2024-12-01T10:00:00Z")).toBe("hace 2 años");
    // A clock ahead of the hub is never the future.
    expect(age("2026-12-26T10:00:00Z")).toBe("hoy");
  });

  it("names an episode with what is known of its place", () => {
    expect(episodePlace(session)).toBe("T1 E4");
    expect(
      episodePlace({
        ...session,
        episode: { season: null, number: 4, name: null },
      }),
    ).toBe("E4");
    expect(episodePlace({ ...session, episode: null })).toBe(null);
  });
  it("writes the end in Madrid, across midnight and in summer", () => {
    expect(endClock(session, "2026-12-24T22:30:00Z")).toBe("00:35");
    expect(endClock(session, "2026-07-24T22:30:00Z")).toBe("01:35");
    expect(endClock({ ...session, paused: true }, "2026-12-24T22:30:00Z")).toBe(
      null,
    );
    expect(
      endClock({ ...session, runtimeMs: null }, "2026-12-24T22:30:00Z"),
    ).toBe(null);
  });
  it("changes from minutes to hours without writing 60 minutes", () => {
    expect(duration(59.5 * MINUTE)).toEqual({ value: "1:00", unit: "h" });
    expect(duration(12 * MINUTE)).toEqual({ value: "12", unit: "min" });
    expect(remainingMs({ runtimeMs: 10, positionMs: 20 })).toBe(0);
  });
  it("counts days by the Madrid calendar", () => {
    const now = Date.parse("2026-12-24T23:30:00Z"); // 25 dic, 00:30
    expect(dayLabel("2026-12-24T23:10:00Z", now)).toBe("hoy");
    expect(dayLabel("2026-12-24T22:50:00Z", now)).toBe("ayer");
    expect(dayLabel("2026-12-22T12:00:00Z", now)).toBe("mar 22");
    expect(dayLabel("2026-12-04T12:00:00Z", now)).toBe("4 dic");
    expect(dayLabel("2025-12-04T12:00:00Z", now)).toBe("4 dic 2025");
  });
  it("keeps the date of a film and takes an episode to its Madrid day", () => {
    // 23:30 of the 24th in Madrid.
    const now = Date.parse("2026-12-24T22:30:00Z");
    expect(releaseDay("2026-12-24", now)).toBe("hoy");
    expect(releaseDay("2026-12-25", now)).toBe("mañana");
    expect(releaseDay("2026-12-24T23:30:00.000Z", now)).toBe("mañana");
    expect(releaseDay("2026-12-26", now)).toBe("sáb 26");
    expect(releaseDay("2026-12-31", now)).toBe("31 dic");
  });
  it("says when something failed and how long a download has left", () => {
    const now = Date.parse("2026-12-24T22:30:00Z");
    expect(whenLabel("2026-12-24T03:12:00Z", now)).toBe("hoy a las 04:12");
    expect(whenLabel("2026-12-22T03:12:00Z", now)).toBe("el mar 22 a las 04:12");
    expect(whenLabel("2026-12-02T03:12:00Z", now)).toBe("el 2 dic a las 04:12");
    expect(timeLeft(18 * MINUTE)).toBe("18 min");
    expect(timeLeft(125 * MINUTE)).toBe("2:05 h");
    expect(timeLeft(72 * 60 * MINUTE)).toBe("3 d");
  });
});
