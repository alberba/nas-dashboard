"use client";
import { bytes, clock } from "@/lib/format";
import type {
  MaintenanceFailedUnit,
  MaintenanceHelperCleanup,
} from "@/lib/maintenance";
import {
  failedUnitGroups,
  statusCells,
  type StatusCells,
  type StatusTone,
  type VpnState,
} from "@/lib/maintenance-status";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { StatusDot, hasDot } from "../ui";
import styles from "./maintenance-status.module.css";
import { useMaintenanceSnapshot } from "./use-maintenance-snapshot";

const NO_DATA = "Sin datos";

/** Spanish relative time between an ISO date and the snapshot's own clock. */
function relative(iso: string | null, nowMs: number): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const seconds = Math.round((then - nowMs) / 1000);
  const abs = Math.abs(seconds);
  const [value, unit] =
    abs < 90
      ? [1, "min"]
      : abs < 5400
        ? [Math.round(abs / 60), "min"]
        : abs < 129_600
          ? [Math.round(abs / 3600), "h"]
          : [Math.round(abs / 86_400), "d"];
  return seconds > 0 ? `en ${value} ${unit}` : `hace ${value} ${unit}`;
}

type Segment = {
  id: "backup" | "reboot" | "docker" | "cleanup";
  label: string;
  state: string;
  tone: StatusTone;
  value: React.ReactNode;
  detail?: React.ReactNode;
};

/**
 * Cleaning state is deliberately separate from the Docker usage cell: a
 * failed DELETE is not a disk-space problem. Only a complete inventory makes
 * the state clean; a first failure is already visible here, while Avisos waits
 * for the second real attempt of the same helper.
 */
function cleanupSegment(
  cleanup: MaintenanceHelperCleanup | undefined,
  nowMs: number,
): Segment | null {
  if (!cleanup || cleanup.available !== true) return null;
  const checked = relative(cleanup.checkedAt, nowMs);
  const count =
    cleanup.pending > 0
      ? `${cleanup.pending} ${
          cleanup.pending === 1 ? "pendiente" : "pendientes"
        }`
      : undefined;
  const base = {
    id: "cleanup" as const,
    label: "Limpieza",
    detail: checked ?? undefined,
  };
  if (cleanup.status === "persistent")
    return {
      ...base,
      state: "persistent",
      tone: "loss",
      value: count ?? "Pendiente",
    };
  if (cleanup.status === "failing")
    return {
      ...base,
      state: "failing",
      tone: "peach",
      value: count ?? "Pendiente",
    };
  if (cleanup.status === "clean")
    return {
      ...base,
      state: "clean",
      tone: "gain",
      value: "Sin pendientes",
    };
  return {
    ...base,
    state: "indeterminate",
    tone: "muted",
    value: count ? `${count} sin confirmar` : "Sin confirmar",
    detail: "sin inventario completo",
  };
}

/** Release, automatic deployment and security belong to Actualizaciones. */
function segments(cells: StatusCells, nowMs: number): Segment[] {
  const { backup, reboot, docker } = cells;
  const backupAt = relative(backup.at, nowMs);
  return [
    {
      id: "backup",
      label: "Copia",
      ...backup,
      value: {
        ok: "Correcta",
        failed: "Fallida",
        unknown: NO_DATA,
        absent: NO_DATA,
      }[backup.state],
      detail: backupAt ?? undefined,
    },
    {
      id: "reboot",
      label: "Reinicio",
      ...reboot,
      value: {
        none: "No hace falta",
        required: "Pendiente",
        unavailable: "No disponible",
      }[reboot.state],
    },
    {
      id: "docker",
      label: "Docker",
      ...docker,
      value: docker.state === "ok" ? bytes(docker.size) : "No disponible",
      // The age goes first: the strip cuts a long detail at the end.
      detail:
        [
          relative(docker.staleSince, nowMs),
          docker.reclaimable > 0 &&
            `${bytes(docker.reclaimable)} recuperables`,
        ]
          .filter(Boolean)
          .join(" · ") || undefined,
    },
  ];
}

function placeholders(phase: "loading" | "ready" | "error"): Segment[] {
  const labels = [
    ["backup", "Copia"],
    ["reboot", "Reinicio"],
    ["docker", "Docker"],
  ] as const;
  return labels.map(([id, label]) => ({
    id,
    label,
    state: phase === "error" ? "absent" : "loading",
    tone: "muted",
    value: phase === "error" ? NO_DATA : "…",
  }));
}

/** Says when the maintenance snapshot is old or missing, with a way to retry. */
export function SnapshotNote() {
  const { phase, snapshot, stale, tooLarge } = useMaintenanceSnapshot();
  if (!stale && phase !== "error") return null;
  const readAt = snapshot ? clock(snapshot.timestamp * 1000) : "";
  return (
    <p
      className={styles.note}
      role="status"
      data-snapshot-note={
        tooLarge ? "too-large" : phase === "error" ? "error" : "stale"
      }
    >
      {tooLarge
        ? `El estado de mantenimiento de este host es demasiado grande para mostrarlo.${
            phase === "error"
              ? ""
              : ` Se muestran los datos de las ${readAt}.`
          }`
        : phase === "error"
          ? "No se pudo leer el estado de mantenimiento de este host."
          : `No se pudo actualizar: se muestran los datos de las ${readAt}.`}
      <button
        type="button"
        className={`text-button ${styles.retry}`}
        onClick={() =>
          window.dispatchEvent(new Event("maintenance-refresh"))
        }
      >
        Reintentar
      </button>
    </p>
  );
}

/**
 * Estado strip of Mantenimiento plus a single alert when a systemd unit is
 * failing. Routine automation listings stay out of the page: the strip already
 * answers whether the host is healthy.
 */
export function MaintenanceSnapshotStatus({
  vpn,
}: {
  vpn?: VpnState;
}) {
  const { phase, snapshot, stale } = useMaintenanceSnapshot();
  const vpnDown = vpn === "unhealthy" || vpn === "stopped";
  const nowMs = (snapshot?.timestamp ?? 0) * 1000;
  const cells = snapshot ? statusCells(snapshot) : null;
  const failed = snapshot ? failedUnitGroups(snapshot) : null;
  const failedCount = failed
    ? failed.stack.length + failed.other.length
    : 0;
  const cleanup = snapshot
    ? cleanupSegment(snapshot.helperCleanup, nowMs)
    : null;
  const visibleSegments = cells ? segments(cells, nowMs) : placeholders(phase);
  const allSegments = cleanup
    ? [...visibleSegments, cleanup]
    : visibleSegments;

  return (
    <div
      className={styles.status}
      data-maintenance-snapshot=""
      data-phase={phase}
      data-stale={stale || undefined}
    >
      <div
        className="status-strip"
        role="group"
        aria-label="Estado de mantenimiento"
        aria-busy={phase === "loading"}
      >
        {allSegments.map((segment) => (
          <div
            className="strip-segment"
            key={segment.id}
            data-segment={segment.id}
            data-state={segment.state}
          >
            <span className="strip-label">{segment.label}</span>
            <span className="strip-value">
              {cells && hasDot(segment.tone) && (
                <StatusDot tone={segment.tone} />
              )}
              {segment.value}
            </span>
            {segment.detail && (
              <span className="strip-detail">{segment.detail}</span>
            )}
          </div>
        ))}
        {vpn && (
          <div className="strip-segment" data-segment="vpn" data-state={vpn}>
            <span className="strip-label">VPN</span>
            <span className="strip-value">
              {vpnDown && <StatusDot tone="loss" />}
              {vpn === "healthy"
                ? "Conectada"
                : vpnDown
                  ? "Falla"
                  : "Sin datos"}
            </span>
          </div>
        )}
      </div>

      <SnapshotNote />
      {failed && failedCount > 0 && (
        <details className={`notice warning ${styles.failed}`} data-failed-units="">
          <summary>
            <TriangleAlert aria-hidden="true" />
            {failedCount}{" "}
            {failedCount === 1 ? "unidad fallida" : "unidades fallidas"}
            <ChevronDown className={styles.failedChevron} aria-hidden="true" />
          </summary>
          {failed.stack.length > 0 && (
            <FailedGroup
              id="stack"
              title="Del stack"
              tone="loss"
              units={failed.stack}
            />
          )}
          {failed.other.length > 0 && (
            <FailedGroup
              id="other"
              title="Ajenas al stack"
              tone="muted"
              units={failed.other}
            />
          )}
        </details>
      )}
    </div>
  );
}

function FailedGroup({
  id,
  title,
  tone,
  units,
}: {
  id: "stack" | "other";
  title: string;
  tone: StatusTone;
  units: MaintenanceFailedUnit[];
}) {
  return (
    <section
      className={styles.failedGroup}
      data-failed-group={id}
      data-count={units.length}
      aria-label={title}
    >
      <h3 className={styles.failedHead}>{title}</h3>
      <ul className={styles.failedList}>
        {units.map((unit) => (
          <li key={unit.name} data-failed-unit={unit.name}>
            <StatusDot tone={tone} />
            <strong>{unit.name}</strong>
            {unit.description && <span>{unit.description}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
