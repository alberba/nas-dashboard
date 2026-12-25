"use client";
import { useState, type ReactNode } from "react";
import {
  CalendarCheck,
  DatabaseBackup,
  HeartPulse,
  MousePointerClick,
  PackageCheck,
  ShieldCheck,
} from "lucide-react";
import type { TodayEvent, TodayEvents } from "@/lib/events";
import { clock } from "@/lib/format";
import { HUB_TIME_ZONE } from "@/lib/madrid-day";
import type {
  Alert,
  DigestState,
  Operation,
  Overview,
  PublicDigestReason,
  PublicDigestStatus,
} from "@/lib/types";
import { useNow } from "../use-now";
import { FilterChips, StatusDot, hasDot, type Tone } from "../ui";
import { useHostRead } from "./use-host-read";
import styles from "./timeline.module.css";

const filters = {
  all: "Todo",
  alert: "Avisos",
  action: "Acciones",
  system: "Sistema",
} as const;
type Filter = keyof typeof filters;

type Entry = {
  id: string;
  kind: Exclude<Filter, "all">;
  /** Epoch milliseconds. */
  at: number;
  /** Extra attributes that expose the state of the row. */
  data?: Record<`data-${string}`, string | undefined>;
  content: ReactNode;
};

/** An action without a label shows its identifier. */
const operationLabels: Record<string, string> = {
  start: "Iniciar",
  stop: "Detener",
  restart: "Reiniciar",
  "update-container": "Actualizar",
  "remove-container": "Eliminar",
  "deployment-settings": "Guardar ajustes del despliegue",
  merge: "Fusionar actualización",
  reboot: "Reiniciar NAS",
  // Archivos no longer exists; its past actions still have a name.
  move: "Mover",
  trash: "Enviar a papelera",
  restore: "Restaurar",
  purge: "Eliminar definitivamente",
  "empty-trash": "Vaciar papelera",
  "backup-now": "Copia ahora",
  "deploy-now": "Desplegar ahora",
  "pause-follower": "Pausar seguidor",
  "resume-follower": "Reanudar seguidor",
  "run-security": "Ejecutar seguridad",
  "clean-images": "Limpiar imágenes",
  "check-health": "Comprobar salud",
  "reconnect-apps": "Reconectar apps",
};

const systemEvents: Record<TodayEvent["kind"], { label: string; icon: ReactNode }> = {
  deploy: { label: "Despliegue", icon: <PackageCheck /> },
  health: { label: "Comprobación de salud", icon: <HeartPulse /> },
  retention: { label: "Release retenida", icon: <PackageCheck /> },
  backup: { label: "Copia de seguridad", icon: <DatabaseBackup /> },
  security: { label: "Revisión de seguridad", icon: <ShieldCheck /> },
};

const digestStates: Record<PublicDigestStatus, { label: string; tone: Tone }> = {
  pending: { label: "Preparado o en curso", tone: "accent" },
  sent: { label: "Enviado", tone: "gain" },
  empty: { label: "Sin contenido", tone: "muted" },
  unconfigured: { label: "Sin configurar", tone: "muted" },
  expired: { label: "Vencido", tone: "peach" },
  failed: { label: "No entregado", tone: "loss" },
  uncertain: { label: "Sin confirmación", tone: "peach" },
};

/**
 * Reasons explain a date without ever asserting what the provider did. An
 * uncertain attempt says that confirmation is missing, not whether Telegram
 * accepted the message.
 */
const digestReasons: Record<PublicDigestReason, string> = {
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

function Line({
  icon,
  title,
  detail,
  state,
}: {
  icon: ReactNode;
  title: string;
  detail?: string;
  /** Only what did not go as expected says how it ended. */
  state?: { label: string; tone: Tone };
}) {
  return (
    <p className={styles.line}>
      <span className={styles.icon} aria-hidden="true">
        {icon}
      </span>
      <strong>{title}</strong>
      {detail && <span className="muted">{detail}</span>}
      {state && (
        <span className={`${styles.state} ${state.tone}`}>
          {hasDot(state.tone) && <StatusDot tone={state.tone} />}
          {state.label}
        </span>
      )}
    </p>
  );
}

const outcomes: Record<string, { label: string; tone: Tone } | undefined> = {
  success: undefined,
  ok: undefined,
  info: undefined,
  failed: { label: "No realizada", tone: "loss" },
};
const unverified = { label: "Pendiente de verificar", tone: "peach" } as const;
const outcomeOf = (status: string) =>
  Object.hasOwn(outcomes, status) ? outcomes[status] : unverified;

function operationEntry(op: Operation, data: Overview): Entry {
  // Containers are recorded by their Docker id.
  const target =
    op.target.length === 64
      ? (data.latest?.containers.find(({ id }) => id === op.target)?.name ??
        `Contenedor ${op.target.slice(0, 12)}`)
      : op.target;
  const state = outcomeOf(op.status);
  return {
    id: `operation-${op.id}`,
    kind: "action",
    at: Date.parse(op.at),
    data: {
      "data-operation": op.id,
      "data-operation-action": op.action,
      "data-operation-channel": op.channel ?? "hub",
    },
    content: (
      <Line
        icon={<MousePointerClick />}
        title={operationLabels[op.action] ?? op.action}
        detail={[
          target,
          state && op.detail,
          op.channel === "telegram" && "desde Telegram",
        ]
          .filter(Boolean)
          .join(" · ")}
        state={state}
      />
    ),
  };
}

function eventEntry(event: TodayEvent): Entry {
  const { label, icon } = systemEvents[event.kind];
  const release = event.release && event.release !== "—" ? event.release : "";
  return {
    id: event.id,
    kind: "system",
    at: Date.parse(event.at),
    data: { "data-event": event.kind, "data-state": event.status },
    content: (
      <Line
        icon={icon}
        title={label}
        detail={release}
        state={
          event.status === "failed"
            ? { label: "Falló", tone: "loss" }
            : outcomeOf(event.status)
        }
      />
    ),
  };
}

function digestEntry(digest: DigestState): Entry {
  const { label, tone } = digestStates[digest.status];
  return {
    id: "digest",
    kind: "system",
    at: Date.parse(digest.targetAt),
    data: {
      "data-digest-panel": "",
      "data-digest-scope": "global",
      "data-digest-state": digest.status,
      "data-digest-date": digest.date,
      "data-digest-target": digest.targetAt,
      "data-digest-reason": digest.reason ?? undefined,
    },
    content: (
      <Line
        icon={<CalendarCheck />}
        title="Resumen diario"
        detail={digest.reason ? digestReasons[digest.reason] : undefined}
        state={digest.status === "sent" ? undefined : { label, tone }}
      />
    ),
  };
}

const timeZone = HUB_TIME_ZONE;
const civilDay = new Intl.DateTimeFormat("en-CA", { timeZone });
const longDay = new Intl.DateTimeFormat("es", {
  timeZone,
  weekday: "short",
  day: "numeric",
  month: "short",
});

function dayName(day: string, at: number, now: number) {
  const today = civilDay.format(now);
  if (day === today) return "Hoy";
  // Noon of today minus a day is always yesterday, whatever the clock change.
  const yesterday = Date.parse(`${today}T12:00:00Z`) - 24 * 60 * 60_000;
  return day === new Date(yesterday).toISOString().slice(0, 10)
    ? "Ayer"
    : longDay.format(at);
}

const STEP = 14;

/** Everything that already happened, in one list by days. */
export function Timeline({
  data,
  resolved,
  requested,
  episode,
}: {
  data: Overview;
  resolved: Alert[];
  /** Episode a link points at: always listed, however old it is. */
  requested?: number;
  episode: (alert: Alert) => ReactNode;
}) {
  const now = useNow();
  const { data: events, error } = useHostRead<TodayEvents>("/api/events");
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(STEP);
  const entries = [
    ...resolved.map(
      (alert): Entry => ({
        id: `alert-${alert.id}`,
        kind: "alert",
        at: Date.parse(alert.at),
        content: episode(alert),
      }),
    ),
    ...data.operations.map((op) => operationEntry(op, data)),
    // The operations of the hub are already in the list above.
    ...(events?.events ?? [])
      .filter(({ id }) => !id.startsWith("operation:"))
      .map(eventEntry),
    ...(data.digest ? [digestEntry(data.digest)] : []),
  ].sort((a, b) => b.at - a.at);
  const visible = entries.filter(({ kind }) => filter === "all" || kind === filter);
  const listed = visible.filter(
    ({ id }, index) => index < limit || id === `alert-${requested}`,
  );
  // Only these filters depend on the events of the host.
  const unread =
    (filter === "all" || filter === "system") && (!events || Boolean(error));
  const days: { day: string; entries: Entry[] }[] = [];
  for (const entry of listed) {
    const day = civilDay.format(entry.at);
    if (days.at(-1)?.day !== day) days.push({ day, entries: [] });
    days.at(-1)!.entries.push(entry);
  }
  return (
    <section
      className="data-panel"
      aria-labelledby="past-title"
      data-timeline={visible.length}
    >
      <header className="panel-head">
        <h2 id="past-title">Lo que ha pasado</h2>
        <FilterChips
          label="Filtrar actividad"
          options={(Object.keys(filters) as Filter[]).map((id) => ({
            id,
            label: filters[id],
            count:
              id === "all"
                ? entries.length
                : entries.filter(({ kind }) => kind === id).length,
          }))}
          value={filter}
          onSelect={(id) => {
            setFilter(id);
            setLimit(STEP);
          }}
        />
      </header>
      {(error || events?.degraded.length) && filter !== "alert" && filter !== "action" ? (
        <p className={styles.note} role="status">
          {error || "Faltan eventos del sistema: el host no los ha enviado todos"}
        </p>
      ) : null}
      {days.map(({ day, entries: rows }) => (
        <div className={styles.day} key={day} data-day={day}>
          <h3>{dayName(day, rows[0].at, now)}</h3>
          <ul>
            {rows.map((entry) => (
              <li key={entry.id} data-entry={entry.kind} {...entry.data}>
                <time dateTime={new Date(entry.at).toISOString()}>
                  {clock(entry.at)}
                </time>
                {entry.content}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {visible.length === 0 && !(unread && error) && (
        <p
          className={styles.note}
          role={unread ? "status" : undefined}
          data-empty={unread ? "loading" : "none"}
        >
          {unread ? "Cargando…" : "Nada todavía"}
        </p>
      )}
      {visible.length > listed.length && (
        <button
          type="button"
          className={`command ${styles.more}`}
          onClick={() => setLimit((value) => value + STEP)}
        >
          Ver más
        </button>
      )}
    </section>
  );
}
