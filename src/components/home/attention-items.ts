import type { Alert, Container } from "@/lib/types";
import type { MaintenanceContainers } from "@/lib/maintenance";
import type { Place, View } from "../views/routes";

const CONTAINER_PREFIX = "container:";
const DAY_MS = 24 * 60 * 60_000;
/** The overview answers this many recent incidents, plus any older open one. */
const ALERT_WINDOW = 100;
/** Rows under the main incident. */
export const MAX_ROWS = 3;

export type AlertIcon =
  | "container"
  | "disk"
  | "release"
  | "backup"
  | "host"
  | "resource"
  | "restart"
  | "other";

/** Where each audited incident key is explained, and the icon it gets. */
type Target = { icon: AlertIcon; view: View; place?: Place };
const conditions: Record<string, Target> = {
  connection: { icon: "host", view: "alerts" },
  cpu: { icon: "resource", view: "resources", place: { measure: "cpu" } },
  memory: { icon: "resource", view: "resources", place: { measure: "memory" } },
  temperature: { icon: "resource", view: "resources", place: { measure: "cpu" } },
  disk: { icon: "disk", view: "resources" },
  "disk-health": { icon: "disk", view: "resources" },
  "disk-pending-increase": { icon: "disk", view: "resources" },
  raid: { icon: "disk", view: "resources" },
  "release-retained": {
    icon: "release",
    view: "maintenance",
    place: { tab: "deployments" },
  },
  "deploy-failed": {
    icon: "release",
    view: "maintenance",
    place: { tab: "deployments" },
  },
  "backup-failed": { icon: "backup", view: "maintenance" },
  "backup-late": { icon: "backup", view: "maintenance" },
  "reboot-pending": { icon: "restart", view: "maintenance" },
  "stack-unit-failed": { icon: "other", view: "maintenance" },
  "helper-cleanup": { icon: "other", view: "maintenance" },
};

export function alertTarget(alert: Pick<Alert, "key">): Target {
  if (alert.key.startsWith(CONTAINER_PREFIX))
    return { icon: "container", view: "maintenance" };
  // One key per volume; the bare `disk` belongs to older episodes.
  if (alert.key.startsWith("disk:")) return conditions.disk;
  // External notices have free keys; Avisos is the only view that shows them.
  return Object.hasOwn(conditions, alert.key)
    ? conditions[alert.key]
    : { icon: "other", view: "alerts" };
}

/** Name of the container an incident is about, or null for any other kind. */
export function containerName(alert: Pick<Alert, "key">) {
  return alert.key.startsWith(CONTAINER_PREFIX)
    ? alert.key.slice(CONTAINER_PREFIX.length)
    : null;
}

export function alertContainer(alert: Alert, containers: Container[]) {
  const name = containerName(alert);
  return containers.find((container) => container.name === name) ?? null;
}

/**
 * Open incidents the user has not postponed, critical first and then oldest
 * first. Container incidents blocked by a host outage are left out while that
 * outage is open: their state is unknown and the outage already explains them.
 */
export function openAlerts(alerts: Alert[], now: number): Alert[] {
  const unresolved = alerts.filter((alert) => !alert.resolvedAt);
  const ids = new Set(unresolved.map((alert) => alert.id));
  const rank = (alert: Alert) => (alert.severity === "critical" ? 0 : 1);
  return unresolved
    .filter(
      (alert) =>
        !(alert.snooze && Date.parse(alert.snooze.until) > now) &&
        !(alert.inhibitedBy !== null && ids.has(alert.inhibitedBy)),
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        Date.parse(a.at) - Date.parse(b.at) ||
        a.id - b.id,
    );
}

/**
 * Splits the incidents into the main one and its rows. With more than
 * MAX_ROWS, the last row is kept for the count of the hidden ones.
 */
export function attentionItems(open: Alert[]) {
  const [main = null, ...others] = open;
  const fits = others.length <= MAX_ROWS;
  const rows = fits ? others : others.slice(0, MAX_ROWS - 1);
  return { main, rows, hidden: others.length - rows.length };
}

/** Times one condition failed in 30 days; `partial` when older rows are missing. */
export function recentFailures(alerts: Alert[], key: string, now: number) {
  const since = now - 30 * DAY_MS;
  const times = alerts.map((alert) => Date.parse(alert.at));
  const oldestRecent = [...times].sort((a, b) => b - a)[ALERT_WINDOW - 1];
  return {
    count: alerts.filter(
      (alert, index) => alert.key === key && times[index] >= since,
    ).length,
    partial: oldestRecent !== undefined && oldestRecent > since,
  };
}

/** Containers with a newer image that can be updated from Mantenimiento. */
export function readyUpdates(containers: MaintenanceContainers | undefined) {
  if (!containers?.available) return 0;
  return containers.items.filter(
    (item) => item.canUpdate && item.updateAvailable === true,
  ).length;
}

/** The one blocked release of a `release-retained` incident, or null if several. */
export function blockedRelease(alert: Pick<Alert, "key" | "detail">) {
  if (alert.key !== "release-retained") return null;
  const match = /^(\S+) \(([^(),]+)\)$/.exec(alert.detail);
  return match ? { release: match[1], reason: match[2] } : null;
}

/** «12 min», «3 h» or «2 días» since an instant. */
export function elapsed(since: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (!Number.isFinite(minutes)) return "—";
  if (minutes < 1) return "menos de 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 día" : `${days} días`;
}
