import type { DeploymentsSnapshot } from "./deployments";
import type { MaintenanceSnapshot } from "./maintenance";
import { madridClock, madridDateOf, shortMadridDate } from "./madrid-day";

export type AlertSeverity = "warning" | "critical";

/**
 * One switchable condition, already scoped by the caller to a host. A signal is
 * only emitted when the source section was readable: a missing or degraded
 * snapshot must leave the existing alert untouched to avoid churn.
 */
export type AlertSignal = {
  key: string;
  failing: boolean;
  title: string;
  detail: string;
  severity: AlertSeverity;
  /**
   * Epoch milliseconds of the evidence behind the signal. Only `backup-failed`
   * carries it (the backup's own timestamp), so a cached snapshot older than an
   * episode the ingest just opened cannot close it.
   */
  evidenceAt?: number;
  /**
   * Whether an open episode's text lacks something this reading names. Counts,
   * dates and recovered items never qualify, so a flapping reading cannot edit
   * the notice each time. Absent when the episode keeps its first text.
   */
  changed?: (open: { detail: string }) => boolean;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Items listed in a detail before it only counts the rest. */
const DETAIL_ITEMS = 5;

function names(values: string[], limit = DETAIL_ITEMS) {
  const unique = [...new Set(values)];
  const shown = unique.slice(0, limit).join(", ");
  return unique.length > limit ? `${shown} (+${unique.length - limit})` : shown;
}

/**
 * Whether more items are missing from a detail than its "+N" already counts.
 * Comparing names or N alone would edit the notice each time one item comes
 * and goes.
 */
function uncovered(detail: string, missing: Iterable<string>) {
  const counted = /\+(\d+)(?: más|\))$/.exec(detail);
  return new Set(missing).size > Number(counted?.[1] ?? 0);
}

const automationLabels = {
  follower: "Despliegue automático de media-stack",
  security: "Actualizaciones de seguridad",
  backup: "Copia de seguridad",
  automation: null,
};

const systemdResults: Readonly<Record<string, string>> = {
  "exit-code": "El proceso terminó con un código de error.",
  timeout: "La ejecución agotó el tiempo de espera.",
  signal: "El proceso terminó por una señal.",
  "oom-kill": "El proceso se detuvo por falta de memoria.",
};

const stableRelease = /^v(\d+)\.(\d+)\.(\d+)$/;

/** True only when both are stable vX.Y.Z tags and `left` is strictly newer. */
function newerRelease(left: string | null, right: string | null): boolean {
  if (!left || !right) return false;
  const before = stableRelease.exec(left);
  const after = stableRelease.exec(right);
  if (!before || !after) return false;
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(before[index]) - Number(after[index]);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Wear the operator already knows about. The panel shows it, but it only
 * notifies through `disk-pending-increase`, when the count grows.
 */
const standingDiskIssues = new Set([
  "pending_sectors",
  "pending_increase",
  "uncorrectable_sectors",
  "self_test_failed",
]);

function onlyStandingIssues(disk: unknown): boolean {
  return (
    record(disk) &&
    disk.status === "watch" &&
    Array.isArray(disk.issues) &&
    disk.issues.length > 0 &&
    disk.issues.every((issue) => standingDiskIssues.has(issue))
  );
}

function diskReason(disk: unknown): string {
  if (!record(disk)) return "disco: unknown";
  const pending = count(disk.pendingSectors);
  return [
    `${text(disk.device) ?? "disco"}: ${text(disk.status) ?? "unknown"}`,
    ...(pending ? [`${pending} sectores pendientes`] : []),
    ...(disk.selfTest === "failed" ? ["autotest fallido"] : []),
  ].join(" · ");
}

/** The copy runs every night: a day and a half without one is a missed run. */
const BACKUP_LATE_MS = 36 * 3_600_000;

/** Alerts derived from the read-only maintenance snapshot (#17/#18). */
export function maintenanceAlertSignals(
  snapshot: MaintenanceSnapshot | null | undefined,
  hostName: string,
  options: {
    helperCleanupAfter?: number;
    /** Pass clock; without it the age of the last copy is not judged. */
    now?: number;
  } = {},
): AlertSignal[] {
  if (!record(snapshot)) return [];
  const degraded = new Set(
    Array.isArray(snapshot.degraded)
      ? snapshot.degraded.filter((name): name is string => typeof name === "string")
      : [],
  );
  const signals: AlertSignal[] = [];

  const backup = snapshot.backup;
  if (
    !degraded.has("backup") &&
    record(backup) &&
    (backup.status === "ok" || backup.status === "failed")
  ) {
    const failed = backup.status === "failed";
    const evidenceAt =
      typeof backup.at === "string" ? Date.parse(backup.at) : Number.NaN;
    signals.push({
      key: "backup-failed",
      failing: failed,
      title: failed ? `Copia fallida en ${hostName}` : "Copia recuperada",
      detail: failed ? "La última copia registrada ha fallado." : "",
      severity: "critical",
      ...(Number.isFinite(evidenceAt) ? { evidenceAt } : {}),
    });
    if (options.now !== undefined && Number.isFinite(evidenceAt)) {
      // A failed copy already has its own notice.
      const late = !failed && options.now - evidenceAt > BACKUP_LATE_MS;
      signals.push({
        key: "backup-late",
        failing: late,
        title: late ? `Copia atrasada en ${hostName}` : "Copia al día",
        detail: late
          ? `La última es del ${shortMadridDate(evidenceAt)} a las ${madridClock(evidenceAt)}.`
          : "",
        severity: "critical",
      });
    }
  }

  const disks = snapshot.disks;
  if (!degraded.has("disks") && record(disks) && disks.available === true) {
    const devices = Array.isArray(disks.devices) ? disks.devices : [];
    if (devices.length) {
      const status = (disk: unknown) =>
        record(disk) && typeof disk.status === "string" ? disk.status : null;
      const unhealthy = devices.filter(
        (disk) =>
          (status(disk) === "watch" && !onlyStandingIssues(disk)) ||
          status(disk) === "fail",
      );
      const failing = unhealthy.length > 0;
      const critical = unhealthy.some((disk) => status(disk) === "fail");
      // A disk that only reports an unknown status carries no evidence. Do not
      // turn that silence into a healthy transition; only a fully known set
      // can resolve an open disk episode.
      const hasUnknown = devices.some((disk) => {
        const value = status(disk);
        return value !== "ok" && value !== "watch" && value !== "fail";
      });
      if (failing || !hasUnknown) {
        signals.push({
          key: "disk-health",
          failing,
          title: failing
            ? `Disco ${critical ? "con fallo" : "a vigilar"} en ${hostName}`
            : "Discos recuperados",
          detail: failing
            ? names(unhealthy.map(diskReason))
            : "",
          severity: critical ? "critical" : "warning",
          // A disk already listed as failing stays covered if it eases.
          changed: ({ detail }) =>
            uncovered(
              detail,
              unhealthy.flatMap((disk) => {
                const device = (record(disk) && text(disk.device)) || "disco";
                return detail.includes(`${device}: fail`) ||
                  detail.includes(`${device}: ${status(disk)}`)
                  ? []
                  : [device];
              }),
            ),
        });
      }
      // Growth is its own episode, so each new rise can notify again.
      // Agents that do not report the count carry no evidence either way.
      const growing = devices.flatMap((disk) => {
        if (!record(disk)) return [];
        const before = count(disk.pendingSectorsBefore);
        const pending = count(disk.pendingSectors);
        return before === null || pending === null
          ? []
          : [`${text(disk.device) ?? "disco"}: de ${before} a ${pending}`];
      });
      const reported = devices.some(
        (disk) => record(disk) && count(disk.pendingSectors) !== null,
      );
      // NVMe disks have no pending count, so an unreadable one hides nothing.
      const hidden = devices.some(
        (disk) =>
          !record(disk) || (disk.status === "unknown" && disk.kind !== "nvme"),
      );
      if (growing.length || (reported && !hidden)) {
        signals.push({
          key: "disk-pending-increase",
          failing: growing.length > 0,
          title: growing.length
            ? `Suben los sectores ilegibles en ${hostName}`
            : "Sectores ilegibles estables",
          detail: growing.length ? names(growing) : "",
          severity: "critical",
          changed: ({ detail }) =>
            uncovered(
              detail,
              growing
                .map((entry) => entry.replace(/\d+ a \d+$/, ""))
                .filter((entry) => !detail.includes(entry)),
            ),
        });
      }
    }
  }

  const reboot = snapshot.reboot;
  if (!degraded.has("reboot") && record(reboot) && reboot.available === true) {
    if (reboot.required === true || reboot.required === false) {
      const failing = reboot.required === true;
      signals.push({
        key: "reboot-pending",
        failing,
        title: failing
          ? `Reinicio pendiente en ${hostName}`
          : "Reinicio resuelto",
        detail: failing
          ? "El host pide un reinicio para completar una actualización."
          : "",
        severity: "warning",
      });
    }
  }

  const failedUnits = snapshot.failedUnits;
  if (
    !degraded.has("failedUnits") &&
    record(failedUnits) &&
    Array.isArray(failedUnits.stack)
  ) {
    // Only the stack list is an alert source. Foreign units never leak here.
    const stack = new Map<string, { label: string | null; detail: string }>();
    const units =
      !degraded.has("units") && Array.isArray(snapshot.units) ? snapshot.units : [];
    for (const failed of failedUnits.stack) {
      if (!record(failed)) continue;
      const name = text(failed.name);
      if (!name || stack.has(name)) continue;
      const unit = units.find((unit) => record(unit) && unit.service === name);
      const label = unit ? automationLabels[unit.kind] ?? null : null;
      const description = text(failed.description);
      const result = text(unit?.result);
      const lastRun = Date.parse(text(unit?.lastRun) ?? "");
      const summary = label ?? description;
      const lines = [summary ? `${summary} (${name})` : name];
      if (result && result !== "success") {
        lines.push(
          Object.hasOwn(systemdResults, result)
            ? systemdResults[result]
            : `Resultado de systemd · ${result}`,
        );
        if (Number.isFinite(lastRun)) {
          lines.push(
            `Última ejecución registrada · ${madridDateOf(lastRun)} ${madridClock(lastRun)} (Madrid)`,
          );
        }
      }
      stack.set(name, { label, detail: lines.join("\n") });
    }
    const details = [...stack.values()];
    const failing = details.length > 0;
    const label = details.length === 1 ? details[0].label : null;
    const omitted = Math.max(0, details.length - DETAIL_ITEMS);
    signals.push({
      key: "stack-unit-failed",
      failing,
      title: label
        ? `${label} · Fallo en ${hostName}`
        : failing
          ? `${details.length === 1 ? "Falló una unidad" : `Fallaron ${details.length} unidades`} de media-stack en ${hostName}`
          : "Unidades del stack recuperadas",
      detail: [
        ...details.slice(0, DETAIL_ITEMS).map((unit) => unit.detail),
        ...(omitted ? [`+${omitted} más`] : []),
      ].join("\n\n"),
      severity: "critical",
      changed: ({ detail }) => {
        const known = new Set(detail.split(/[\s()]+/));
        return uncovered(
          detail,
          [...stack.keys()].filter((name) => !known.has(name)),
        );
      },
    });
  }

  const cleanup = snapshot.helperCleanup;
  if (
    !degraded.has("helperCleanup") &&
    record(cleanup) &&
    cleanup.available === true
  ) {
    const checkedAt = text(cleanup.checkedAt);
    const checked = checkedAt ? Date.parse(checkedAt) : NaN;
    const fresh =
      Number.isFinite(checked) &&
      (options.helperCleanupAfter === undefined ||
        checked >= options.helperCleanupAfter);
    const pending =
      typeof cleanup.pending === "number" && Number.isFinite(cleanup.pending)
        ? cleanup.pending
        : null;
    if (fresh && pending !== null) {
      if (
        pending > 0 &&
        typeof cleanup.persistent === "number" &&
        cleanup.persistent > 0
      ) {
        // Two real failed attempts are known even when the last Docker list
        // failed: the indeterminate status stays visible, but the episode is
        // not lost and no healthy signal is invented.
        signals.push({
          key: "helper-cleanup",
          failing: true,
          title: `Ayudantes sin retirar en ${hostName}`,
          detail: `${pending} ${pending === 1 ? "ayudante pendiente" : "ayudantes pendientes"}; ${cleanup.persistent} con varios intentos fallidos.`,
          severity: "warning",
        });
      } else if (cleanup.status === "clean" && pending === 0) {
        signals.push({
          key: "helper-cleanup",
          failing: false,
          title: "Limpieza de ayudantes recuperada",
          detail: "",
          severity: "warning",
        });
      }
      // `failing` means one failed deletion: visible in Mantenimiento, but it
      // neither opens an episode nor closes an existing one (D-10, D-12).
      // `indeterminate` carries no evidence and leaves the episode untouched.
    }
  }

  return signals;
}

/**
 * Alerts derived from the deployments snapshot (#23). Follower failures are
 * resolved by a later successful deployment, never by the stale marker file
 * that media-stack keeps after a recovery.
 */
export function deploymentAlertSignals(
  snapshot: DeploymentsSnapshot | null | undefined,
  hostName: string,
): AlertSignal[] {
  if (!record(snapshot)) return [];
  const degraded = new Set(
    Array.isArray(snapshot.degraded)
      ? snapshot.degraded.filter((name): name is string => typeof name === "string")
      : [],
  );
  const signals: AlertSignal[] = [];
  const follower = snapshot.follower;

  const followerReadable =
    record(follower) &&
    follower.available !== false &&
    !degraded.has("follower");

  const retained = Array.isArray(snapshot.retained) ? snapshot.retained : null;
  const retainedValid =
    retained !== null &&
    retained.every((entry) => record(entry) && Boolean(text(entry.release)));

  if (
    retained !== null &&
    retainedValid &&
    followerReadable &&
    snapshot.available !== false &&
    !degraded.has("checkout") &&
    !degraded.has("git")
  ) {
    const retainedReleases = retained.filter(
      (entry) => record(entry) && text(entry.release),
    );
    const failing = retainedReleases.length > 0;
    const detail = failing
      ? names(
          retainedReleases.map(
            (entry) =>
              `${text(record(entry) ? entry.release : null) ?? "?"} (${text(record(entry) ? entry.reason : null) ?? "retenida"})`,
          ),
        )
      : "";
    signals.push({
      key: "release-retained",
      failing,
      title: failing
        ? `Release retenida en ${hostName}`
        : "Releases retenidas resueltas",
      detail,
      severity: "warning",
      changed: (open) => open.detail !== detail,
    });
  }

  if (followerReadable) {
    const history = Array.isArray(snapshot.history)
      ? snapshot.history.filter(record)
      : null;
    const latest = history?.[0];
    const marker =
      record(follower) && record(follower.failed) ? follower.failed : null;
    const installedRelease =
      record(follower) && record(follower.installed)
        ? text(follower.installed.release)
        : null;
    let failing: boolean | null = null;
    let release: string | null = null;
    if (history && latest && latest.outcome === "rolled-back") {
      failing = true;
      release = text(latest.release);
    } else if (marker) {
      const since = text(marker.since);
      const failedAt = since ? Date.parse(since) : NaN;
      const recovered = history
        ? history.some((entry) => {
            if (entry.outcome !== "success") return false;
            if (!Number.isFinite(failedAt)) return true;
            const at = text(entry.at) ? Date.parse(text(entry.at)!) : NaN;
            return Number.isFinite(at) && at >= failedAt;
          })
        : false;
      failing = !recovered;
      release = text(marker.release);
    } else if (history && history.length > 0) {
      // Positive evidence: the newest known deployment finished successfully.
      failing = false;
    }
    // An absent or empty history is not evidence of health: without a failure
    // marker or a recorded success, leave the episode untouched.
    if (failing !== null) {
      // media-stack keeps failed-release.json after moving on. A strictly newer
      // installed release supersedes that attempt, even if history was pruned.
      if (release && newerRelease(installedRelease, release)) failing = false;
      signals.push({
        key: "deploy-failed",
        failing,
        title: failing
          ? `Despliegue fallido en ${hostName}`
          : "Despliegue recuperado",
        detail: failing && release ? `Release ${release}.` : "",
        severity: "critical",
        changed: ({ detail }) =>
          release !== null && detail !== `Release ${release}.`,
      });
    }
  }

  return signals;
}
