"use client";
import { useRef, useState } from "react";
import { useMaintenanceSnapshot } from "./use-maintenance-snapshot";
import type {
  HostCommand,
  HostCommandResult,
} from "@/lib/host-command-contract";
import { sendHostCommand } from "@/lib/host-command-client";
import { raidFault } from "@/lib/raid";
import type { RaidArray } from "@/lib/types";
import { commandResult } from "@/lib/maintenance-ui";
import { requiresVerificationForCommand } from "@/lib/sensitive-actions";
import { useHostScope } from "../host-context";
import { useSensitiveAction } from "../sensitive-action/sensitive-action";
import { Disclosure, Panel, StatusDot, hasDot } from "../ui";
import styles from "./maintenance-extra.module.css";
export const commandLabels: Record<HostCommand, string> = {
  "deploy-now": "Desplegar ahora",
  "pause-follower": "Pausar seguidor",
  "resume-follower": "Reanudar seguidor",
  "run-security": "Ejecutar seguridad",
  "backup-now": "Copia ahora",
  "clean-images": "Limpiar imágenes",
  "check-health": "Comprobar salud",
  "reconnect-apps": "Reconectar apps",
};
/**
 * Everyday actions only. Deploying lives in Actualizaciones and the rarer unit
 * commands stay in the Ctrl K search.
 */
const statusCommands: HostCommand[] = [
  "check-health",
  "reconnect-apps",
  "backup-now",
  "clean-images",
];
const commandShortcuts: Partial<Record<HostCommand, string>> = {
  "check-health": "H",
  "reconnect-apps": "W",
  "backup-now": "B",
};

/** What the sensitive-action dialog tells the Operator before a protected command. */
export function commandConsequence(command: HostCommand) {
  return {
    tone: "warn" as const,
    text:
      command === "clean-images"
        ? "Se eliminarán imágenes sin contenedor, conservando las de rollback."
        : "La acción se ejecutará una sola vez en el host seleccionado.",
  };
}

type CommandBody = {
  status?: string;
  error?: unknown;
  result?: HostCommandResult;
};

export function HostCommands({ children }: { children?: React.ReactNode }) {
  const { canMutate, host, withHost, key } = useHostScope();
  const sensitive = useSensitiveAction();
  const sending = useRef(false);
  const [held, setHeld] = useState<{
    key: string;
    state: string;
    detail: string;
    result?: HostCommandResult;
  }>({ key: "", state: "", detail: "" });
  const state = held.state && held.key === key ? held : null;
  /** One way to show a command's outcome, whether it was sent directly or by the dialog. */
  function applyResult(scope: string, status: number, data: unknown) {
    const body = (typeof data === "object" && data !== null ? data : {}) as CommandBody;
    const outcome = commandResult(
      body as Parameters<typeof commandResult>[0],
    );
    const uncertain = status >= 500 && status !== 503;
    const ok = status >= 200 && status < 300;
    setHeld({
      key: scope,
      ...outcome,
      detail: ok
        ? outcome.detail
        : uncertain
          ? "Pendiente de verificar"
          : typeof body.error === "string"
            ? body.error
            : "Operación rechazada",
      state: uncertain ? "pending" : outcome.state,
      result: body.result,
    });
    window.dispatchEvent(new Event("maintenance-refresh"));
  }
  function applyPending(scope: string) {
    setHeld({
      key: scope,
      state: "pending",
      detail:
        "Pendiente de verificar. Comprueba el host antes de otra acción.",
    });
  }
  async function run(command: HostCommand) {
    if (sending.current || state?.state === "pending" || !canMutate) return;
    const scope = key;
    if (requiresVerificationForCommand(command)) {
      sensitive.request({
        title: commandLabels[command],
        consequences: [commandConsequence(command)],
        confirmLabel: "Confirmar",
        endpoint: withHost("/api/host-command"),
        body: { command },
        onSettled: (outcome) => {
          // The dialog reports no HTTP status: rebuild the one the card needs.
          const data = outcome.data as CommandBody | null;
          if (outcome.status === "pending" && data === null)
            return applyPending(scope);
          if (outcome.status === "failed" && data?.status !== "failed")
            return applyResult(scope, 400, { error: outcome.error });
          applyResult(scope, outcome.status === "pending" ? 502 : 200, data);
        },
      });
      return;
    }
    sending.current = true;
    setHeld({ key: scope, state: "executing", detail: "En curso" });
    try {
      const response = await sendHostCommand(
        withHost("/api/host-command"),
        command,
      );
      applyResult(scope, response.status, response.data);
    } catch {
      applyPending(scope);
    } finally {
      sending.current = false;
    }
  }
  return (
    <Panel title="Acciones del host" id="host-actions">
      <div className="command-list">
        {statusCommands
          .filter(
            (c) =>
              host?.role === "instance" ||
              !["backup-now", "reconnect-apps"].includes(c),
          )
          .map((c) => (
            <button
              key={c}
              className="command"
              data-host-command={c}
              disabled={
                !canMutate ||
                state?.state === "executing" ||
                state?.state === "pending"
              }
              onClick={() => void run(c)}
            >
              {commandLabels[c]}
              {commandShortcuts[c] && <kbd>{commandShortcuts[c]}</kbd>}
            </button>
          ))}
        {children}
      </div>
      {state && (
        <div
          className={styles.body}
          role="status"
          data-command-state={state.state}
        >
          {state.detail}
          {state.result?.command === "check-health" && (
            <div data-vpn-state={String(state.result.health.vpn.connected)}>
              VPN:{" "}
              {state.result.health.vpn.applicable
                ? state.result.health.vpn.connected
                  ? "Conectada"
                  : "Sin conexión"
                : "No disponible"}
              <ul>
                {state.result.health.apps.map((app) => (
                  <li key={app.service ?? app.name}>
                    {app.name ?? app.service}: {app.healthy ? "sana" : "falla"}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {sensitive.dialog}
    </Panel>
  );
}
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
/** SMART state of each disk. RAID takes a row only while an array fails. */
export function DisksPanel({ raid = [] }: { raid?: RaidArray[] }) {
  const { snapshot, stale, phase } = useMaintenanceSnapshot();
  const disks = snapshot?.disks;
  const state =
    phase !== "ready"
      ? phase
      : snapshot?.degraded.includes("disks")
        ? "error"
        : disks?.available
          ? "ready"
          : "empty";
  const labels = {
    ok: "Correcto",
    watch: "Vigilar",
    fail: "Fallo",
    unknown: "Sin datos",
  };
  const tones = {
    ok: "gain",
    watch: "peach",
    fail: "loss",
    unknown: "muted",
  } as const;
  return (
    <Panel title="Discos" id="smart-disks">
      <div className={styles.disks} data-smart-disks={state}>
        {stale && (
          <p className={styles.line} role="status">
            Sin actualizar
          </p>
        )}
        {raid.map((array) => {
          const fault = raidFault(array);
          return (
            fault && (
              <p
                key={array.name}
                className={`${styles.line} ${styles.fault}`}
                data-raid={array.name}
              >
                <StatusDot tone="loss" />
                RAID {array.name}: {fault}
              </p>
            )
          );
        })}
        {!disks?.available ? (
          <p className={styles.line} role="status">
            {state === "loading"
              ? "Cargando…"
              : state === "error"
                ? "No se han podido leer los discos"
                : "Sin datos SMART"}
          </p>
        ) : (
          disks.devices.map((d) => {
            const tone = tones[d.status];
            const heat = d.temperature === null ? "—" : `${d.temperature} °C`;
            return (
              <Disclosure
                key={d.device}
                title={d.model ?? d.device}
                value={d.status === "ok" ? heat : labels[d.status]}
                tone={hasDot(tone) ? tone : undefined}
                data-disk={d.device}
                data-state={d.status}
              >
                <dl className={styles.facts}>
                  <Fact label="SMART">{labels[d.status]}</Fact>
                  <Fact label="Temperatura">{heat}</Fact>
                  {d.kind === "nvme" ? (
                    <Fact label="Desgaste">{d.wear ?? "—"} %</Fact>
                  ) : (
                    <>
                      <Fact label="Sectores reasignados">
                        {d.reallocatedSectors ?? "—"}
                      </Fact>
                      <Fact label="Sectores pendientes">
                        {d.pendingSectors ?? "—"}
                      </Fact>
                    </>
                  )}
                  {d.selfTest === "failed" && (
                    <Fact label="Autotest">Fallido</Fact>
                  )}
                </dl>
              </Disclosure>
            );
          })
        )}
      </div>
    </Panel>
  );
}
