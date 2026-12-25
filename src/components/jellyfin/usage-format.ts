import type { JellyfinUsage } from "@/lib/jellyfin/types";
import { madridClock } from "@/lib/madrid-day";

const HOUR_MS = 3_600_000;
const WEEK_DAYS = 7;

/** `40` or `5,3` hours, and minutes below one hour. */
export function watched(hours: number): { value: string; unit: "h" | "min" } {
  const minutes = Math.round(hours * 60);
  if (hours > 0 && minutes < 60)
    return { value: String(Math.max(1, minutes)), unit: "min" };
  return {
    value: hours.toLocaleString("es", {
      maximumFractionDigits: hours < 9.95 ? 1 : 0,
    }),
    unit: "h",
  };
}

/** False when the hub has nothing of the last seven days: not the same as 0 h. */
export const weekKnown = ({ days }: Pick<JellyfinUsage, "days">) =>
  days.slice(-WEEK_DAYS).some(({ hours }) => hours !== null);

/**
 * Hours watched by hour of the day. Null for an hour of the clock that has not
 * passed yet since the history began, or for all of them without any data.
 */
export function hourValues(
  { since, days, hourly }: Pick<JellyfinUsage, "since" | "days" | "hourly">,
  now = Date.now(),
): (number | null)[] {
  const seen = new Set<number>();
  if (since !== null && days.some(({ hours }) => hours !== null)) {
    // From the start of its hour, so the hour in course is counted too.
    const start = Math.floor(Date.parse(since) / HOUR_MS) * HOUR_MS;
    const end = Math.min(now, start + 25 * HOUR_MS);
    for (let at = start; at <= end; at += HOUR_MS)
      seen.add(Number(madridClock(at).slice(0, 2)));
  }
  return hourly.map((hours, hour) =>
    hours > 0 || seen.has(hour) ? hours : null,
  );
}
