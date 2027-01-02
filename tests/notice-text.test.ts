import { describe, expect, it } from "vitest";
import { madridClock } from "@/lib/madrid-day";
import { headlineOf, noticeText, spanText } from "@/lib/notice-text";
import type { incidents } from "@/lib/schema";

const AT = new Date(Date.UTC(2026, 10, 25, 10, 2));
const HOST = "NAS-HOME";

function incident(
  overrides: Partial<typeof incidents.$inferSelect> = {},
): typeof incidents.$inferSelect {
  return {
    id: 1,
    hostId: "nas-home",
    key: "temperature",
    title: `Temperatura elevada en ${HOST}`,
    detail: "NVMe a 88 °C",
    severity: "critical",
    at: AT,
    resolvedAt: null,
    fingerprint: "f",
    seq: 1,
    origin: "live",
    closedBy: null,
    previousResolvedAt: null,
    context: null,
    inhibitedBy: null,
    inhibitedReason: null,
    observationPending: false,
    acknowledgedAt: null,
    acknowledgedVia: null,
    acknowledgedBy: null,
    ...overrides,
  };
}

const textOf = (
  row: typeof incidents.$inferSelect,
  rest: Partial<Parameters<typeof noticeText>[0]> = {},
) => noticeText({ incident: row, host: HOST, relapse: null, ...rest });

describe("notice text", () => {
  it("names the host once and never shows internal identifiers", () => {
    for (const title of [
      `Temperatura elevada en ${HOST}`,
      `Queda poco espacio en ${HOST}: Media`,
      `${HOST} no responde`,
    ]) {
      const { text } = textOf(incident({ title }));
      expect(text.split(HOST)).toHaveLength(2);
      expect(text).not.toContain("nas-home");
      expect(text).not.toContain("critical");
    }
  });

  it("keeps the words of a person's report untouched", () => {
    const title = `Algo en ${HOST}`;
    expect(headlineOf({ key: "issue:seerr:1", title }, HOST)).toBe(title);
  });

  it("marks exactly the first line in bold, emoji included", () => {
    for (const row of [incident(), incident({ resolvedAt: AT })]) {
      const { text, entities } = textOf(row);
      expect(entities).toEqual([
        { type: "bold", offset: 0, length: text.indexOf("\n") },
      ]);
    }
  });

  it("tells critical, warning and resolved apart at a glance", () => {
    const marks = [
      incident(),
      incident({ severity: "warning" }),
      incident({ key: "issue:seerr:1" }),
      incident({ resolvedAt: AT }),
    ].map((row) => textOf(row).text.split(" ")[0]);
    expect(new Set(marks).size).toBe(4);
  });

  it("shrinks a resolved notice to when it happened and how long it took", () => {
    const resolvedAt = new Date(AT.getTime() + 12 * 60_000);
    const { text } = textOf(
      incident({ resolvedAt, acknowledgedAt: AT, detail: "dato viejo" }),
      { snoozedUntil: resolvedAt },
    );
    expect(text.split("\n")).toHaveLength(2);
    expect(text).toContain(madridClock(AT));
    expect(text).toContain(madridClock(resolvedAt));
    expect(text).toContain(spanText(12 * 60_000));
    expect(text).not.toContain("dato viejo");
  });

  it("counts the relapses and says since when", () => {
    const since = new Date(AT.getTime() - 3_600_000);
    const { text } = textOf(incident(), { relapse: { count: 3, since } });
    expect(text).toMatch(/\b3\b/);
    expect(text).toContain(madridClock(since));
  });

  it.each([
    [30_000, "menos de 1 min"],
    [12 * 60_000, "12 min"],
    [125 * 60_000, "2 h 5 min"],
    [120 * 60_000, "2 h"],
    [76 * 3_600_000, "3 d 4 h"],
  ])("writes %i ms as %s", (ms, text) => {
    expect(spanText(ms)).toBe(text);
  });
});
