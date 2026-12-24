import { bytes, percent } from "@/lib/format";
import type { HomeChange, HomeOutage } from "@/lib/home-types";
import { HUB_TIME_ZONE } from "@/lib/madrid-day";

/** From this many minutes down in one day the outage counts as long. */
export const LONG_OUTAGE_MINUTES = 15;

const number = (value: number, digits: number) =>
  value.toLocaleString("es", { maximumFractionDigits: digits });

/** A value of a weekly comparison in its own unit. */
export function changeValue(
  value: number | null | undefined,
  unit: HomeChange["unit"],
): string {
  if (value == null || !Number.isFinite(value)) return "Sin datos";
  // `bytes` has no unit below one byte.
  if (unit === "bytes") return bytes(Math.round(value));
  if (unit === "rate") return bytes(Math.round(value), true);
  if (unit === "percent") return percent(value);
  return number(value, 1);
}

/** Like `changeValue`, with the noun for counts, which have no unit. */
export function changeDayValue(
  value: number | null | undefined,
  unit: HomeChange["unit"],
): string {
  const text = changeValue(value, unit);
  if (unit !== "count" || value == null) return text;
  return `${text} ${value === 1 ? "fallo" : "fallos"}`;
}

/** Size of the difference, without sign: the arrow says the direction. */
export function changeDifference(
  now: number,
  before: number,
  unit: HomeChange["unit"],
): string {
  const size = Math.abs(now - before);
  if (unit !== "percent") return changeValue(size, unit);
  // Two percentages differ in points. Keep tiny differences above zero.
  const text =
    size < 1
      ? size.toLocaleString("es", { maximumSignificantDigits: 1 })
      : number(size, 1);
  return `${text} ${text === "1" ? "punto" : "puntos"}`;
}

export type ChangeTone = "bad" | "good" | "neutral";
/** Only memory and failures say if a change is good or bad. */
export function changeTone({
  id,
  trend,
}: Pick<HomeChange, "id" | "trend">): ChangeTone {
  if (trend === "up" && (id === "container-memory" || id === "failures"))
    return "bad";
  return trend === "down" && id === "failures" ? "good" : "neutral";
}

export function changeLabel({
  id,
  container,
}: Pick<HomeChange, "id" | "container">): string {
  if (id === "container-memory")
    return container ? `Memoria de ${container}` : "Memoria";
  return { network: "Red", cpu: "CPU", failures: "Fallos" }[id];
}

const weekday = new Intl.DateTimeFormat("es", {
  weekday: "short",
  day: "numeric",
  timeZone: HUB_TIME_ZONE,
});
/** Name of a 24-hour window, by the day it ends. */
export function weekDayLabel(to: string, last: boolean): string {
  return last ? "Hoy" : weekday.format(new Date(to)).replace(/[.,]/g, "");
}

// Civil dates have no zone, so they are read and written in UTC.
const civil = new Intl.DateTimeFormat("es", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
/** `2026-12-12` as `12 dic`. */
export function civilDayLabel(date: string, last = false): string {
  return last
    ? "Hoy"
    : civil.format(new Date(`${date}T00:00:00Z`)).replace(".", "");
}

/**
 * Percent without the sign. It never rounds up to 100: it adds decimals until
 * the downtime shows. `outage` covers a value that was already rounded.
 */
export function uptimeNumber(value: number | null, outage = false): string {
  if (value === null) return "—";
  if (value >= 100) return outage ? "99,99" : "100";
  for (let digits = 2; digits <= 6; digits += 1)
    if (Number(value.toFixed(digits)) < 100)
      return value.toLocaleString("es", {
        minimumFractionDigits: 2,
        maximumFractionDigits: digits,
      });
  return "99,999999";
}

export function outageDuration(minutes: number): string {
  if (minutes < 1) return "menos de 1 min";
  const total = Math.round(minutes);
  if (total < 60) return `${total} min`;
  const rest = total % 60;
  return `${Math.floor(total / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** What the bars need of one day. */
export type DayStatus = {
  date: string;
  /** False when there is no data for the day. */
  known: boolean;
  /** Longest first. */
  outages: HomeOutage[];
};
export type DayState = "ok" | "short" | "long" | "unknown";

export function dayState({ known, outages }: DayStatus): DayState {
  if (outages.length === 0) return known ? "ok" : "unknown";
  // Outages can overlap, so their minutes are not added up.
  const longest = Math.max(...outages.map((outage) => outage.minutes));
  return longest >= LONG_OUTAGE_MINUTES ? "long" : "short";
}

export function daySummary({ known, outages }: DayStatus): string {
  const [first] = outages;
  if (!first) return known ? "Sin fallos" : "Sin datos";
  const longest = `${first.container ?? "NAS sin respuesta"}, ${outageDuration(first.minutes)}`;
  return outages.length === 1
    ? longest
    : `${outages.length} caídas, la mayor ${longest}`;
}

/** Joins the days of some services into one series. */
export function serviceDays(
  dates: string[],
  services: { container: string; down: (number | null)[] }[],
): DayStatus[] {
  return dates.map((date, index) => ({
    date,
    known: services.some((service) => service.down[index] != null),
    outages: services
      .map(({ container, down }) => ({ container, minutes: down[index] ?? 0 }))
      .filter((outage) => outage.minutes > 0)
      .sort((a, b) => b.minutes - a.minutes),
  }));
}
