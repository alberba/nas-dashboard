import { civilDayLabel } from "../home/home-format";
import { clock } from "@/lib/format";
import type { JellyfinSession } from "@/lib/jellyfin/types";
import { HUB_TIME_ZONE, madridDateOf, shiftCivilDate } from "@/lib/madrid-day";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** `T1 E4`, with what is known of it; null when it is not an episode. */
export function episodePlace({ episode }: JellyfinSession): string | null {
  const place = [
    episode?.season != null && `T${episode.season}`,
    episode?.number != null && `E${episode.number}`,
  ].filter(Boolean);
  return place.join(" ") || null;
}

/** Null without a known length. */
export function remainingMs({
  runtimeMs,
  positionMs,
}: Pick<JellyfinSession, "runtimeMs" | "positionMs">): number | null {
  return runtimeMs === null ? null : Math.max(0, runtimeMs - positionMs);
}

/** `1:04` hours or `12` minutes, with the unit apart to draw it smaller. */
export function duration(ms: number): { value: string; unit: "h" | "min" } {
  const minutes = Math.ceil(ms / MINUTE_MS);
  if (minutes < 60) return { value: String(minutes), unit: "min" };
  return {
    value: `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`,
    unit: "h",
  };
}

/** Wall clock at which a playback ends; null when paused or without length. */
export function endClock(session: JellyfinSession, at: string): string | null {
  const left = remainingMs(session);
  return session.paused || left === null
    ? null
    : clock(Date.parse(at) + left);
}

export function bitrate(value: number | null): string {
  if (value === null) return "—";
  const mega = value / 1e6;
  return `${mega.toLocaleString("es", { maximumFractionDigits: mega < 10 ? 1 : 0 })} Mb/s`;
}

const weekday = new Intl.DateTimeFormat("es", {
  weekday: "short",
  day: "numeric",
  timeZone: HUB_TIME_ZONE,
});

/** `hoy`, `ayer`, `mar 22` within the week, `4 dic` before it. */
export function dayLabel(at: string, now = Date.now()): string {
  const day = madridDateOf(Date.parse(at));
  const today = madridDateOf(now);
  if (day === today) return "hoy";
  if (day === shiftCivilDate(today, -1)) return "ayer";
  if (day < today && day > shiftCivilDate(today, -7))
    return weekday.format(new Date(at)).replace(/[.,]/g, "");
  const label = civilDayLabel(day);
  return day.slice(0, 4) === today.slice(0, 4)
    ? label
    : `${label} ${day.slice(0, 4)}`;
}

const plainAge = (count: number, one: string, many: string) =>
  `hace ${count} ${count === 1 ? one : many}`;

/** `hoy`, `ayer`, `hace 12 días`, `hace 14 meses`, `hace 2 años`. */
export function ageLabel(at: string, now = Date.now()): string {
  const [from, to] = [Date.parse(at), now].map((time) =>
    Date.parse(madridDateOf(time)),
  );
  const days = Math.round((to - from) / 86_400_000);
  if (days < 1) return "hoy";
  if (days === 1) return "ayer";
  const months = Math.floor(days / 30.44);
  if (months < 1) return plainAge(days, "día", "días");
  if (months < 24) return plainAge(months, "mes", "meses");
  return plainAge(Math.floor(days / 365.25), "año", "años");
}

/** `hoy a las 04:12`, `el mar 22 a las 04:12`, to follow a verb or a comma. */
export function whenLabel(at: string, now = Date.now()): string {
  const day = dayLabel(at, now);
  return `${/^\p{L}+$/u.test(day) ? "" : "el "}${day} a las ${clock(at)}`;
}

/**
 * Day of a release: `hoy`, `mañana`, `mar 29` within the week, `4 ene` after
 * it. A film has a calendar date, which is never moved to another zone.
 */
export function releaseDay(at: string, now = Date.now()): string {
  const day = at.length === 10 ? at : madridDateOf(Date.parse(at));
  const today = madridDateOf(now);
  if (day === today) return "hoy";
  if (day === shiftCivilDate(today, 1)) return "mañana";
  return day > today && day < shiftCivilDate(today, 7)
    ? weekday.format(new Date(`${day}T12:00:00Z`)).replace(/[.,]/g, "")
    : civilDayLabel(day);
}

/** `18 min`, `2:05 h` or `3 d`. */
export function timeLeft(ms: number): string {
  if (ms >= DAY_MS) return `${Math.round(ms / DAY_MS)} d`;
  const { value, unit } = duration(ms);
  return `${value} ${unit}`;
}
