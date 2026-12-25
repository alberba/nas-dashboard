"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, CircleCheck, OctagonAlert, TriangleAlert } from "lucide-react";
import { elapsed } from "../home/attention-items";
import { useNow } from "../use-now";
import { Panel, StatusDot, type Tone } from "../ui";
import type {
  Alert,
  DigestState,
  PublicDelivery,
  PublicDeliveryReason,
  PublicDeliveryState,
  PublicDigestReason,
  PublicDigestStatus,
  Overview,
} from "@/lib/types";
import { TelegramHandoff } from "./telegram-handoff";
import styles from "./alerts.module.css";

/** The operator actions Avisos offers, shared with the hub API verbs. */
export type IncidentHubAction =
  | "acknowledge"
  | "snooze-1h"
  | "snooze-24h"
  | "unsnooze";

/** Labels of «Acciones recientes»; an action without one shows its identifier. */
const operationLabels: Record<string, string> = {
  start: "Iniciar",
  stop: "Detener",
  restart: "Reiniciar",
  reboot: "Reiniciar NAS",
  move: "Mover",
  trash: "Enviar a papelera",
  restore: "Restaurar",
  purge: "Eliminar definitivamente",
  "empty-trash": "Vaciar papelera",
  "backup-now": "Copia ahora",
  "deploy-now": "Desplegar ahora",
};

const stateLabels: Record<PublicDeliveryState, string> = {
  pending: "En cola",
  sent: "Enviado",
  failed: "No entregado",
  suppressed: "Suprimido",
  uncertain: "Entrega incierta",
  none: "Sin envío",
};

const stateTones: Record<PublicDeliveryState, Tone> = {
  pending: "accent",
  sent: "gain",
  failed: "loss",
  suppressed: "muted",
  uncertain: "peach",
  none: "muted",
};

const reasonLabels: Record<PublicDeliveryReason, string> = {
  legacy_open: "Aviso heredado sin nuevo envío",
  digest_pending: "Pendiente del resumen",
  policy_silent: "Silenciado por la política de avisos",
  telegram_disabled: "Telegram desactivado",
  push_disabled: "Push desactivado",
  snoozed: "Retenido por un silencio",
  permanent_rejection: "Rechazo permanente del proveedor",
  uncertain: "Resultado incierto, sin reenvío automático",
};

const digestStateLabels: Record<PublicDigestStatus, string> = {
  pending: "Preparado o en curso",
  sent: "Enviado",
  empty: "Sin contenido",
  unconfigured: "Sin configurar",
  expired: "Vencido",
  failed: "No entregado",
  uncertain: "Sin confirmación",
};

const digestStateTones: Record<PublicDigestStatus, Tone> = {
  pending: "accent",
  sent: "gain",
  empty: "muted",
  unconfigured: "muted",
  expired: "peach",
  failed: "loss",
  uncertain: "peach",
};

/**
 * Reasons explain a date without ever asserting what the provider did. An
 * uncertain attempt says that confirmation is missing, not whether Telegram
 * accepted the message.
 */
const digestReasonLabels: Record<PublicDigestReason, string> = {
  telegram_disabled: "Telegram está desactivado",
  digest_empty: "El periodo no tenía nada que contar",
  window_closed: "La ventana de recuperación terminó",
  digest_missed: "No hubo ejecución dentro de la ventana",
  retry_budget_exhausted: "Se agotaron los reintentos permitidos",
  lease_expired_after_attempt: "Falta confirmación del proveedor",
  rate_limited: "El proveedor pidió esperar antes de reintentar",
  telegram_400: "El proveedor rechazó la solicitud",
  telegram_401: "El proveedor rechazó la credencial",
  telegram_403: "El proveedor bloqueó la entrega",
  telegram_404: "El destino no existe en el proveedor",
  telegram_server_error: "El proveedor no respondió correctamente",
  message_missing: "El mensaje ya no existe en el proveedor",
  network: "No se pudo contactar con el proveedor",
  timeout: "El proveedor no respondió a tiempo",
  aborted: "La entrega se interrumpió",
  invalid_response: "El proveedor devolvió una respuesta no válida",
  missing_message_id: "El proveedor no confirmó el mensaje",
};

function digestTarget(value: string) {
  const target = new Date(value);
  if (Number.isNaN(target.getTime())) return value;
  return target.toLocaleString("es", {
    timeZone: "Europe/Madrid",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function DigestStatus({ digest }: { digest: DigestState }) {
  return (
    <div
      className={styles.digest}
      data-digest-panel
      data-digest-scope="global"
      data-digest-state={digest.status}
      data-digest-date={digest.date}
      data-digest-target={digest.targetAt}
      data-digest-reason={digest.reason ?? undefined}
    >
      <span className={`${styles.state} ${digestStateTones[digest.status]}`}>
        <StatusDot tone={digestStateTones[digest.status]} />
        {digestStateLabels[digest.status]}
      </span>
      <time dateTime={digest.targetAt}>{digestTarget(digest.targetAt)}</time>
      {digest.reason && <p>{digestReasonLabels[digest.reason]}</p>}
    </div>
  );
}

function DeliveryStatus({
  part,
  label,
  delivery,
}: {
  part: string;
  label: string;
  delivery: PublicDelivery;
}) {
  return (
    <span
      className={styles.delivery}
      data-delivery-part={part}
      data-delivery-state={delivery.state}
      data-delivery-reason={delivery.reason ?? undefined}
    >
      <span>{label}</span>
      <span className={`${styles.state} ${stateTones[delivery.state]}`}>
        <StatusDot tone={stateTones[delivery.state]} />
        {stateLabels[delivery.state]}
        {delivery.reason ? ` · ${reasonLabels[delivery.reason]}` : ""}
      </span>
    </span>
  );
}

function inventoryTime(value: number | null) {
  return value === null ? "Sin inventario conocido" : new Date(value * 1000).toLocaleString("es");
}

function InventoryDetail({ alert }: { alert: Alert }) {
  const inventory = alert.inventory;
  if (!inventory) return null;
  return (
    <div
      className={styles.block}
      data-incident-group="services-down"
      data-inventory-source={inventory.observedFrom}
      data-inventory-complete={inventory.complete ? "true" : "false"}
      data-inventory-observed-at={inventory.observedAt ?? undefined}
      data-inventory-count={inventory.entries.length}
      data-inventory-omitted={inventory.omitted}
    >
      <p className={styles.pair}>
        <strong>Último inventario conocido</strong>
        <time>{inventoryTime(inventory.observedAt)}</time>
      </p>
      {!inventory.complete ? (
        <p className="subtle">No hay una lectura válida del inventario de este host.</p>
      ) : inventory.entries.length === 0 ? (
        <p className="subtle">El host no tenía contenedores en esa lectura.</p>
      ) : (
        <ul className={styles.list}>
          {inventory.entries.map((entry) => (
            <li key={entry.name} data-inventory-entry={entry.name}>
              <span>{entry.name}</span>
              <span data-inventory-state={entry.state}>
                {entry.state === "running" ? "En marcha" : "Detenido"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {inventory.omitted > 0 && (
        <p className="subtle" data-inventory-remaining={inventory.omitted}>
          {inventory.omitted} contenedores más no se muestran.
        </p>
      )}
    </div>
  );
}

function ObservationBlock({ alert }: { alert: Alert }) {
  if (
    alert.inhibitedBy === null &&
    !alert.observationPending &&
    alert.inhibitedReason === null
  )
    return null;
  const absence = alert.inhibitedReason === "container-absent";
  return (
    <p
      className={styles.unverified}
      data-inhibited={alert.inhibitedBy !== null ? "true" : undefined}
      data-inhibited-by={alert.inhibitedBy ?? undefined}
      data-inhibited-reason={alert.inhibitedReason ?? undefined}
      data-observation-pending={alert.observationPending ? "true" : "false"}
      data-watch-pending={absence ? "true" : undefined}
    >
      <TriangleAlert />
      <span>
        {absence
          ? "Estado pendiente: el nombre no aparece en el inventario. La vigilancia se conserva mientras se acreditan 30 minutos de ausencia."
          : "Estado sin verificar: el host no responde" +
            (alert.inhibitedReason === "host-unreachable"
              ? " y la lectura se reanudará al recuperar la conexión."
              : ".")}
      </span>
    </p>
  );
}

function InhibitedEpisodes({ alert }: { alert: Alert }) {
  if (!alert.inhibited?.length) return null;
  return (
    <div
      className={styles.block}
      data-inhibited-count={alert.inhibited.length}
    >
      <strong>Episodios inhibidos por la caída</strong>
      {alert.inhibited.map((episode) => (
        <div
          className={styles.pair}
          key={episode.id}
          data-inhibited-incident={episode.id}
          data-observation-pending={
            episode.observationPending ? "true" : "false"
          }
          data-delivery-state={episode.delivery.state}
          data-delivery-reason={episode.delivery.reason ?? undefined}
        >
          <span>{episode.title}</span>
          <span className="subtle">
            Sin verificar · {stateLabels[episode.delivery.state]}
            {episode.delivery.reason
              ? ` · ${reasonLabels[episode.delivery.reason]}`
              : ""}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Madrid wall clock of an instant, independent of the browser time zone. */
function madridTime(value: string) {
  return new Date(value).toLocaleTimeString("es", {
    timeZone: "Europe/Madrid",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Current acknowledgement and silence of an open episode. A closed episode
 * keeps no controls and no state: after resolution the silence expires on its
 * own and the history stays in the timeline.
 */
function HubState({ alert }: { alert: Alert }) {
  if (alert.resolvedAt) return null;
  const acknowledged = alert.acknowledged;
  const snooze = alert.snooze;
  const actor = acknowledged
    ? acknowledged.by
      ? ` por ${acknowledged.by}`
      : acknowledged.via === "telegram"
        ? " desde Telegram"
        : ""
    : "";
  return (
    <div
      className={styles.hubState}
      data-ack-state={acknowledged ? "acknowledged" : "none"}
      data-ack-via={acknowledged?.via}
      data-snooze-state={snooze ? "active" : "none"}
      data-snooze-until={snooze?.until}
    >
      {acknowledged && (
        <span
          data-ack-by={acknowledged.by ?? undefined}
          title={new Date(acknowledged.at).toLocaleString("es")}
        >
          Reconocida{actor}
        </span>
      )}
      {snooze && (
        <span>Silenciada hasta {madridTime(snooze.until)}</span>
      )}
    </div>
  );
}

/** Avisos offers the same actions as the notice, while the episode is open. */
function HubControls({
  alert,
  onAction,
  disabled,
}: {
  alert: Alert;
  onAction?: (alert: Alert, action: IncidentHubAction) => void;
  disabled: boolean;
}) {
  if (!onAction || alert.resolvedAt) return null;
  return (
    <div className={styles.actions}>
      {!alert.acknowledged && (
        <button
          type="button"
          className="text-button"
          data-action="acknowledge"
          disabled={disabled}
          onClick={() => onAction(alert, "acknowledge")}
        >
          Reconocer
        </button>
      )}
      {alert.snooze ? (
        <button
          type="button"
          className="text-button"
          data-action="unsnooze"
          disabled={disabled}
          onClick={() => onAction(alert, "unsnooze")}
        >
          Quitar silencio
        </button>
      ) : (
        <>
          <button
            type="button"
            className="text-button"
            data-action="snooze-1h"
            disabled={disabled}
            onClick={() => onAction(alert, "snooze-1h")}
          >
            Silenciar 1 h
          </button>
          <button
            type="button"
            className="text-button"
            data-action="snooze-24h"
            disabled={disabled}
            onClick={() => onAction(alert, "snooze-24h")}
          >
            Silenciar 24 h
          </button>
        </>
      )}
    </div>
  );
}

const RESOLVED_STEP = 10;

/** Short date of an instant, e.g. «15 dic, 23:41». */
function moment(value: string) {
  return new Date(value).toLocaleString("es", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Avisos shows one host, so its name in every title is noise. */
function titleOf(alert: Alert, hostName: string | undefined) {
  return hostName ? alert.title.replace(` en ${hostName}`, "") : alert.title;
}

function Deliveries({ alert }: { alert: Alert }) {
  return (
    <div className={styles.block}>
      <DeliveryStatus
        part="initial"
        label="Entrega inicial"
        delivery={alert.delivery}
      />
      {alert.fallback && (
        <DeliveryStatus
          part="fallback"
          label="Respaldo push"
          delivery={alert.fallback}
        />
      )}
      {alert.lastUpdate && (
        <DeliveryStatus
          part="last-update"
          label="Última actualización"
          delivery={alert.lastUpdate}
        />
      )}
    </div>
  );
}

/** One line that opens into everything known about the episode. */
function Episode({
  alert,
  hostName,
  selected,
  now,
  pending,
  onAction,
}: {
  alert: Alert;
  hostName: string | undefined;
  selected: boolean;
  now: number;
  pending: boolean;
  onAction?: (alert: Alert, action: IncidentHubAction) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) row.current?.focus();
  }, [selected]);
  const critical = alert.severity === "critical";
  const Icon = alert.resolvedAt
    ? CircleCheck
    : critical
      ? OctagonAlert
      : TriangleAlert;
  const tone = alert.resolvedAt ? "muted" : critical ? "loss" : "peach";
  return (
    <div
      className={styles.episode}
      data-incident={alert.id}
      data-incident-kind={alert.kind}
      data-incident-selected={selected ? "true" : undefined}
      data-severity={alert.severity}
      data-delivery-state={alert.delivery.state}
      data-delivery-reason={alert.delivery.reason ?? undefined}
      tabIndex={selected ? -1 : undefined}
      ref={row}
    >
      <details open={selected}>
        <summary>
          <Icon className={tone} aria-hidden="true" />
          <span className={styles.text}>
            <strong>{titleOf(alert, hostName)}</strong>
            <span
              className={critical ? styles.critical : "sr-only"}
              data-severity-indicator={alert.severity}
            >
              {critical ? "Crítica" : "Advertencia"}
            </span>
            {alert.detail && (
              <span className={styles.detail}>{alert.detail}</span>
            )}
          </span>
          <time dateTime={alert.at}>
            {alert.resolvedAt
              ? `${moment(alert.at)} · ${elapsed(alert.at, Date.parse(alert.resolvedAt))}`
              : `hace ${elapsed(alert.at, now)}`}
          </time>
          <ChevronDown aria-hidden="true" />
        </summary>
        <div className={styles.more}>
          <p>
            Desde {moment(alert.at)}
            {alert.resolvedAt && ` hasta ${moment(alert.resolvedAt)}`}
          </p>
          <InventoryDetail alert={alert} />
          <InhibitedEpisodes alert={alert} />
          <Deliveries alert={alert} />
        </div>
      </details>
      {!alert.resolvedAt && (
        <div className={styles.open}>
          <ObservationBlock alert={alert} />
          <HubControls alert={alert} onAction={onAction} disabled={pending} />
          <HubState alert={alert} />
        </div>
      )}
    </div>
  );
}

export function AlertsView({
  data,
  requested,
  incident,
  incidentHost,
  incidentMissing = false,
  onAction,
}: {
  data: Overview;
  requested?: number;
  incident?: Alert | null;
  incidentHost?: string;
  incidentMissing?: boolean;
  /** Sends one operator action; absent in views without a session handler. */
  onAction?: (alert: Alert, action: IncidentHubAction) => void | Promise<unknown>;
}) {
  const now = useNow();
  const [limit, setLimit] = useState(RESOLVED_STEP);
  /** Episode whose action is in flight: its buttons stay disabled meanwhile. */
  const [pending, setPending] = useState<number | null>(null);

  async function run(alert: Alert, action: IncidentHubAction) {
    if (!onAction || pending !== null) return;
    setPending(alert.id);
    try {
      await onAction(alert, action);
    } catch {
      // The handler reports the failure; the row keeps its last known state.
    } finally {
      setPending(null);
    }
  }

  const rows = data.alerts.slice();
  if (incident && !rows.some((alert) => alert.id === incident.id))
    rows.unshift(incident);
  const trueAbsence =
    Boolean(requested) &&
    incidentMissing &&
    !rows.some((alert) => alert.id === requested);
  const open = rows
    .filter((alert) => !alert.resolvedAt)
    .sort(
      (a, b) =>
        Number(b.severity === "critical") - Number(a.severity === "critical"),
    );
  const resolved = rows.filter((alert) => alert.resolvedAt);
  // The linked episode is always listed, however old it is.
  const listed = resolved.filter(
    (alert, index) => index < limit || alert.id === requested,
  );
  const episode = (alert: Alert) => (
    <Episode
      key={alert.id}
      alert={alert}
      hostName={data.host?.name}
      selected={requested === alert.id}
      now={now}
      pending={pending === alert.id}
      onAction={onAction ? run : undefined}
    />
  );

  return (
    <div className="page-stack">
      <TelegramHandoff />
      <div className="columns">
        <div className={`main-column ${styles.column}`}>
          {trueAbsence && (
            <section
              className="panel empty-state"
              data-incident-missing={requested}
              data-incident-host={incidentHost ?? data.host.id}
            >
              <TriangleAlert />
              <h3>No encontramos esa incidencia en este host</h3>
              <p className="subtle">
                El enlace sigue apuntando al host original; no se ha cambiado.
              </p>
            </section>
          )}
          {open.length > 0 ? (
            <Panel id="open-title" title="Abiertas" count={open.length}>
              {open.map(episode)}
            </Panel>
          ) : (
            <p className={`panel ${styles.calm}`} data-incidents="none">
              <StatusDot tone={data.connected ? "gain" : "muted"} />
              Sin incidencias abiertas
            </p>
          )}
          {resolved.length > 0 && (
            <Panel id="resolved-title" title="Resueltas">
              {listed.map(episode)}
              {resolved.length > listed.length && (
                <button
                  type="button"
                  className={`command ${styles.showMore}`}
                  onClick={() => setLimit((value) => value + RESOLVED_STEP)}
                >
                  Ver más
                </button>
              )}
            </Panel>
          )}
        </div>
        <div className="side-column">
          <Panel id="operations-title" title="Acciones recientes">
            {!data.operations.length && (
              <p className={styles.empty}>Sin acciones</p>
            )}
            {data.operations.map((op) => {
              const [tone, state] =
                op.status === "success"
                  ? (["gain", "Completada"] as const)
                  : op.status === "failed"
                    ? (["loss", "No realizada"] as const)
                    : (["peach", "Pendiente de verificar"] as const);
              return (
                <div
                  className={styles.operation}
                  key={op.id}
                  data-operation={op.id}
                  data-operation-action={op.action}
                  data-operation-channel={op.channel ?? "hub"}
                >
                  <p className={styles.pair}>
                    <strong>{operationLabels[op.action] ?? op.action}</strong>
                    <time dateTime={op.at}>{moment(op.at)}</time>
                  </p>
                  <p className={styles.detail}>
                    {[
                      op.target.length === 64
                        ? `Contenedor ${op.target.slice(0, 12)}`
                        : op.target,
                      op.detail,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {(op.status !== "success" || op.channel === "telegram") && (
                    <p className={`${styles.state} ${tone === "gain" ? "subtle" : tone}`}>
                      {tone !== "gain" && <StatusDot tone={tone} />}
                      {[
                        tone === "gain" ? "" : state,
                        op.channel === "telegram" ? "Desde Telegram" : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
              );
            })}
          </Panel>
          <Panel id="digest-title" title="Resumen diario">
            {data.digest ? (
              <DigestStatus digest={data.digest} />
            ) : (
              <p
                className={styles.empty}
                data-digest-panel
                data-digest-state="none"
                data-digest-scope="global"
              >
                Todavía no hay ninguno
              </p>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
