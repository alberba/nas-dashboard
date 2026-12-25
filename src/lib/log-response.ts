/** Logs contract shared with the browser: importing zod here would ship it. */

/** Docker's tail limit for one read; the UI must not ask for more. */
export const MAX_LOG_LINES = 5000;
export const DEFAULT_LOG_LINES = 200;

export type LogLine = {
  stream: "stdout" | "stderr";
  at: string | null;
  message: string;
};
export type LogsRead = {
  lines: LogLine[];
  cursor: string | null;
  truncated: boolean;
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const textOrNull = (value: unknown) =>
  value === null || typeof value === "string";
const isLine = (value: unknown) =>
  record(value) &&
  (value.stream === "stdout" || value.stream === "stderr") &&
  textOrNull(value.at) &&
  typeof value.message === "string";

/** Same shape as `logsResponseSchema` without the echoed id. */
export function isLogsRead(value: unknown): value is LogsRead {
  return (
    record(value) &&
    Array.isArray(value.lines) &&
    value.lines.length <= MAX_LOG_LINES &&
    value.lines.every(isLine) &&
    textOrNull(value.cursor) &&
    typeof value.truncated === "boolean"
  );
}
