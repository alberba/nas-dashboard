import { HUB_TIME_ZONE } from "./madrid-day";

export function bytes(value: number | null | undefined, rate = false) {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const index =
    value >= 1
      ? Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
      : 0;
  return `${(value / 1024 ** index).toLocaleString("es", { maximumFractionDigits: index > 0 ? 1 : 0 })} ${units[index]}${rate ? "/s" : ""}`;
}
export function percent(value: number | null | undefined) {
  return value == null
    ? "—"
    : value.toLocaleString("es", { maximumFractionDigits: 1 }) + " %";
}
export function uptime(value: number) {
  const days = Math.floor(value / 86400),
    hours = Math.floor(value / 3600) % 24;
  return days
    ? `${days} d ${hours} h`
    : `${hours} h ${Math.floor(value / 60) % 60} min`;
}

// Every time the hub shows is in Europe/Madrid, not in the zone of the device.
type Instant = string | number | Date;
const timeZone = HUB_TIME_ZONE;

/** `5/7/2026, 9:05:03` */
export const dateTime = (at: Instant) =>
  new Date(at).toLocaleString("es", { timeZone });
/** `5/7/2026` */
export const shortDate = (at: Instant) =>
  new Date(at).toLocaleDateString("es", { timeZone });
/** `5/7/26, 9:05` */
export const shortDateTime = (at: Instant) =>
  new Date(at).toLocaleString("es", {
    timeZone,
    dateStyle: "short",
    timeStyle: "short",
  });
/** `5 jul, 09:05` */
export const dayClock = (at: Instant) =>
  new Date(at).toLocaleString("es", {
    timeZone,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
/** `09:05` */
export const clock = (at: Instant) =>
  new Date(at).toLocaleTimeString("es", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
  });
/** `9:05:03` */
export const clockSeconds = (at: Instant) =>
  new Date(at).toLocaleTimeString("es", { timeZone });
