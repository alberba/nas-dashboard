import { describe, expect, it } from "vitest";
import {
  appendLines,
  filterLines,
  logLevel,
  logsRequestPath,
  logsText,
} from "@/lib/log-viewer";
import { isLogsRead, MAX_LOG_LINES, type LogLine } from "@/lib/log-response";
import { logsResponseSchema } from "@/lib/logs";

const line = (message: string, at: string | null = null): LogLine => ({
  stream: "stdout",
  at,
  message,
});
const ID = "ab".repeat(32);

describe("logsRequestPath", () => {
  it("omits since on the first read", () => {
    const url = new URL(
      logsRequestPath({ id: ID, lines: 200, cursor: null }),
      "http://hub.invalid",
    );
    expect(url.pathname).toBe("/api/logs");
    expect(url.searchParams.get("id")).toBe(ID);
    expect(url.searchParams.get("lines")).toBe("200");
    expect(url.searchParams.has("since")).toBe(false);
  });

  it("returns the opaque cursor untouched, encoding the # separator", () => {
    const cursor = "2026-11-13T10:00:00.000000002Z#1";
    const path = logsRequestPath({ id: ID, lines: 50, cursor });
    expect(path).not.toContain("#");
    expect(new URL(path, "http://hub.invalid").searchParams.get("since")).toBe(
      cursor,
    );
  });
});

describe("appendLines", () => {
  it("keeps only the newest lines up to the limit", () => {
    const merged = appendLines(
      [line("a"), line("b")],
      [line("c"), line("d")],
      3,
    );
    expect(merged.map((l) => l.message)).toEqual(["b", "c", "d"]);
  });

  it("never exceeds the 5000-line ceiling", () => {
    const many = Array.from({ length: 6000 }, (_, i) => line(String(i)));
    const merged = appendLines([], many, 9999);
    expect(merged).toHaveLength(5000);
    expect(merged.at(-1)?.message).toBe("5999");
  });
});

describe("logLevel", () => {
  it.each([
    ["2026 ERROR connection refused", "error"],
    ["level=error msg=boom", "error"],
    ["[FATAL] out of memory", "error"],
    ["WARN cache miss", "warn"],
    ["level=warning slow query", "warn"],
    ["Starting service", null],
    ["0 errors found in terrain", null],
  ])("%s → %s", (message, expected) => {
    expect(logLevel(message)).toBe(expected);
  });
});

describe("filterLines", () => {
  const lines = [line("GET /health 200"), line("WARN Disk almost full")];
  it("matches text ignoring case", () => {
    expect(filterLines(lines, "disk").map((l) => l.message)).toEqual([
      "WARN Disk almost full",
    ]);
  });
  it("returns everything for an empty or blank filter", () => {
    expect(filterLines(lines, "  ")).toHaveLength(2);
  });
});

describe("logsText", () => {
  it("serialises one line per entry, with the time when known", () => {
    const text = logsText([
      line("boot", "2026-11-13T10:00:00.000000001Z"),
      line("tty output"),
    ]);
    expect(text.split("\n")).toEqual([
      "2026-11-13T10:00:00.000000001Z boot",
      "tty output",
      "",
    ]);
  });
});

describe("isLogsRead", () => {
  const valid = { lines: [line("a"), line("b", "x")], cursor: null, truncated: false };
  const cases: [string, unknown, boolean][] = [
    ["a read", valid, true],
    ["a cursor", { ...valid, cursor: "2026-11-13T10:00:00Z#1" }, true],
    ["the line limit", { ...valid, lines: Array(MAX_LOG_LINES).fill(line("a")) }, true],
    ["nothing", null, false],
    ["a list", [], false],
    ["no lines", { ...valid, lines: undefined }, false],
    ["too many lines", { ...valid, lines: Array(MAX_LOG_LINES + 1).fill(line("a")) }, false],
    ["an empty line entry", { ...valid, lines: [null] }, false],
    ["an unknown stream", { ...valid, lines: [{ ...line("a"), stream: "stdin" }] }, false],
    ["a line without time", { ...valid, lines: [{ stream: "stdout", message: "a" }] }, false],
    ["a message that is not text", { ...valid, lines: [{ ...line("a"), message: 1 }] }, false],
    ["no cursor", { ...valid, cursor: undefined }, false],
    ["a truncated that is not boolean", { ...valid, truncated: "no" }, false],
  ];

  it.each(cases)("agrees with the server's schema on %s", (_name, body, expected) => {
    expect(isLogsRead(body)).toBe(expected);
    expect(logsResponseSchema.omit({ id: true }).safeParse(body).success).toBe(expected);
  });
});
