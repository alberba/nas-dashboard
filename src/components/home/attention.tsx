"use client";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  Archive,
  Box,
  ChevronRight,
  CircleArrowUp,
  Clock,
  Ellipsis,
  Gauge,
  HardDrive,
  Lock,
  Play,
  RefreshCw,
  RotateCw,
  ScrollText,
  Server,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import type { DeploymentsRetainedReason } from "@/lib/deployments";
import type { MaintenanceResponse } from "@/lib/maintenance";
import type { Alert, Container } from "@/lib/types";
import type { ActionRequest } from "../file-browser";
import { useHostScope } from "../host-context";
import type { IncidentHubAction } from "../views/alerts";
import { ContainerLogs } from "../views/container-logs";
import type { Navigate, View } from "../views/routes";
import { useHostRead } from "../views/use-host-read";
import {
  alertContainer,
  alertTarget,
  attentionItems,
  blockedRelease,
  containerName,
  elapsed,
  openAlerts,
  readyUpdates,
  recentFailures,
  MAX_ROWS,
  type AlertIcon,
} from "./attention-items";
import styles from "./attention.module.css";

const icons: Record<AlertIcon, LucideIcon> = {
  container: Box,
  disk: HardDrive,
  release: Lock,
  backup: Archive,
  host: Server,
  resource: Gauge,
  restart: RotateCw,
  other: TriangleAlert,
};

const actionLabels: Partial<Record<View, string>> = {
  alerts: "Ver aviso",
  files: "Ver archivos",
  maintenance: "Revisar",
  resources: "Ver recursos",
};

const releaseReasons: Record<DeploymentsRetainedReason, string> = {
  "release-recovery-pending": "Transacción pendiente",
  "security-recovery-pending": "Recuperación de seguridad pendiente",
  "checkout-unavailable": "Checkout no disponible",
  "dirty-checkout": "El checkout tiene cambios sin commit",
  "missing-manifest": "Falta el manifiesto de despliegue",
  "invalid-manifest": "Manifiesto no válido",
  "missing-configuration": "Faltan ajustes",
  "previously-failed": "El intento anterior falló",
  "blocked-by-previous-release": "Bloqueada por la release anterior",
};

function describe(alert: Alert, hostName: string | undefined) {
  const container = containerName(alert);
  if (container)
    return {
      title: alert.observationPending
        ? `${container} sin verificar`
        : `${container} está detenido`,
      detail: "",
    };
  const blocked = blockedRelease(alert);
  if (blocked)
    return {
      title: `${blocked.release} está bloqueada`,
      detail:
        releaseReasons[blocked.reason as DeploymentsRetainedReason] ??
        blocked.reason,
    };
  // Inicio shows one host, so its name in every title is noise.
  const suffix = hostName ? ` en ${hostName}` : "";
  return {
    title:
      suffix && alert.title.endsWith(suffix)
        ? alert.title.slice(0, -suffix.length)
        : alert.title,
    detail: alert.detail,
  };
}

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Row({
  icon: Icon,
  title,
  detail,
  action,
  onClick,
  ...data
}: {
  icon: LucideIcon;
  title: string;
  detail?: string;
  action: string;
  onClick: () => void;
  "data-row": string;
  "data-alert"?: number;
  "data-severity"?: string;
}) {
  return (
    <li>
      <button type="button" className={styles.row} onClick={onClick} {...data}>
        <Icon aria-hidden="true" />
        <span className={styles.text}>
          <b>{title}</b>
          {detail && <span className={styles.detail}>{detail}</span>}
        </span>
        <span className={styles.action}>{action}</span>
        <ChevronRight aria-hidden="true" />
      </button>
    </li>
  );
}

/** «⋯» button with a small panel: Escape, outside click and focus return. */
function More({
  label,
  toggle,
  open,
  setOpen,
  children,
}: {
  label: string;
  toggle: RefObject<HTMLButtonElement | null>;
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  children: ReactNode;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggle.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, setOpen, toggle]);

  return (
    <div
      ref={root}
      className={styles.more}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false);
      }}
    >
      <button
        ref={toggle}
        type="button"
        className={styles.toggle}
        data-action="more"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <Ellipsis aria-hidden="true" />
      </button>
      <div id={id} className={styles.popover} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

function LogsDialog({
  id,
  name,
  onClose,
}: {
  id: string;
  name: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      data-logs-dialog={name}
      aria-labelledby={title}
      onClose={onClose}
      onClick={(event) => {
        // The content fills the dialog, so only the backdrop is a direct hit.
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <header className={styles.dialogHead}>
        <h2 id={title}>{name}</h2>
        <button
          type="button"
          className={styles.toggle}
          aria-label="Cerrar"
          onClick={() => dialog.current?.close()}
        >
          <X aria-hidden="true" />
        </button>
      </header>
      <ContainerLogs id={id} name={name} />
    </dialog>
  );
}

function MainAlert({
  alert,
  alerts,
  container,
  title,
  now,
  disabled,
  request,
  onSnooze,
  onLogs,
  navigate,
}: {
  alert: Alert;
  alerts: Alert[];
  container: Container | null;
  title: string;
  now: number;
  disabled: boolean;
  request: (action: ActionRequest) => void;
  onSnooze: (alert: Alert) => Promise<void>;
  onLogs: (container: Container) => void;
  navigate: Navigate;
}) {
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  function close() {
    setOpen(false);
    toggle.current?.focus();
  }
  const failures = recentFailures(alerts, alert.key, now);
  return (
    <div
      className={styles.main}
      data-alert={alert.id}
      data-severity={alert.severity}
    >
      <i className={styles.bar} aria-hidden="true" />
      <div className={styles.what}>
        <h3>{title}</h3>
        <p>Desde hace {elapsed(alert.at, now)}</p>
      </div>
      {container ? (
        <button
          type="button"
          className={styles.primary}
          data-action="logs"
          onClick={() => onLogs(container)}
        >
          <ScrollText aria-hidden="true" />
          Ver logs
        </button>
      ) : (
        <button
          type="button"
          className={styles.primary}
          data-action="alerts"
          onClick={() => navigate("alerts")}
        >
          Ver aviso
        </button>
      )}
      <More
        label={`Más sobre ${title}`}
        toggle={toggle}
        open={open}
        setOpen={setOpen}
      >
        {container && (
          <PowerItem
            container={container}
            disabled={disabled}
            request={(action) => {
              close();
              request(action);
            }}
          />
        )}
        <button
          type="button"
          className={styles.item}
          data-action="snooze-1h"
          data-pending={pending || undefined}
          aria-busy={pending}
          // Stays focusable while pending, so the keyboard keeps its place.
          aria-disabled={pending}
          onClick={async () => {
            if (pending) return;
            setPending(true);
            try {
              await onSnooze(alert);
            } finally {
              setPending(false);
              close();
            }
          }}
        >
          <Clock aria-hidden="true" />
          {pending ? "Posponiendo…" : "Posponer 1 hora"}
        </button>
        <dl className={styles.facts}>
          <div data-failures={failures.count}>
            <dt>{container ? "Fallos" : "Avisos"} en 30 días</dt>
            <dd>
              {failures.count}
              {failures.partial && " o más"}
            </dd>
          </div>
        </dl>
      </More>
    </div>
  );
}

/** Same request and locks as Mantenimiento, which starts a stopped container. */
function PowerItem({
  container,
  disabled,
  request,
}: {
  container: Container;
  disabled: boolean;
  request: (action: ActionRequest) => void;
}) {
  const running = container.state === "running";
  const locked = disabled || container.protected;
  return (
    <button
      type="button"
      className={styles.item}
      data-action={running ? "restart" : "start"}
      disabled={locked}
      onClick={() =>
        request(
          running
            ? {
                body: { action: "restart", id: container.id },
                title: `Reiniciar ${container.name}`,
                detail:
                  "El servicio se interrumpirá durante el reinicio. Las reproducciones o descargas que dependan de él podrían detenerse.",
              }
            : {
                body: { action: "start", id: container.id },
                title: `Iniciar ${container.name}`,
                detail: "Se iniciará el contenedor y se comprobará su estado.",
              },
        )
      }
    >
      {running ? <RefreshCw aria-hidden="true" /> : <Play aria-hidden="true" />}
      {running ? "Reiniciar" : "Iniciar"}
    </button>
  );
}

/** What fails now, with the first thing to do about it. */
export function Attention({
  alerts,
  containers,
  connected,
  disabled,
  request,
  onIncident,
  navigate,
}: {
  alerts: Alert[];
  containers: Container[];
  connected: boolean;
  disabled: boolean;
  request: (action: ActionRequest) => void;
  onIncident: (alert: Alert, action: IncidentHubAction) => Promise<boolean>;
  navigate: Navigate;
}) {
  const now = useNow();
  const { host } = useHostScope();
  const heading = useRef<HTMLHeadingElement>(null);
  const snoozed = useRef(false);
  const [logs, setLogs] = useState<{ id: string; name: string } | null>(null);
  // Cheap to poll: the agent caches this snapshot and its registry checks.
  // A failed read only leaves the updates row out.
  const { data: maintenance } = useHostRead<MaintenanceResponse>("/api/maintenance");

  const { main, rows, hidden } = attentionItems(openAlerts(alerts, now));
  const updates = connected ? readyUpdates(maintenance?.snapshot?.containers) : 0;
  const showUpdates = updates > 0 && hidden === 0 && rows.length < MAX_ROWS;
  // Postponed incidents are still failing: the calm line must not hide them.
  const postponed = main ? 0 : alerts.filter((alert) => !alert.resolvedAt).length;
  const state = main
    ? "alert"
    : !connected
      ? "offline"
      : postponed > 0
        ? "postponed"
        : "clear";

  // A postponed incident leaves the page together with the focused button.
  const mainId = main?.id;
  useEffect(() => {
    if (!snoozed.current) return;
    snoozed.current = false;
    if (document.activeElement === document.body) heading.current?.focus();
  }, [mainId]);

  return (
    <section
      className={styles.card}
      data-attention={state}
      aria-labelledby="attention-title"
    >
      <h2
        id="attention-title"
        ref={heading}
        tabIndex={-1}
        className={main ? styles.heading : "sr-only"}
      >
        Necesita tu atención
      </h2>
      {main ? (
        <MainAlert
          key={main.id}
          alert={main}
          alerts={alerts}
          container={alertContainer(main, containers)}
          title={describe(main, host?.name).title}
          now={now}
          disabled={disabled}
          request={request}
          onSnooze={async (alert) => {
            snoozed.current = true;
            if (!(await onIncident(alert, "snooze-1h"))) snoozed.current = false;
          }}
          onLogs={({ id, name }) => setLogs({ id, name })}
          navigate={navigate}
        />
      ) : (
        <p className={styles.calm}>
          <i className="dot" aria-hidden="true" />
          {state === "postponed" ? (
            <button
              type="button"
              className={styles.postponed}
              onClick={() => navigate("alerts")}
            >
              {postponed === 1 ? "1 aviso pospuesto" : `${postponed} avisos pospuestos`}
            </button>
          ) : connected ? (
            "Sin avisos activos"
          ) : (
            "Sin conexión"
          )}
        </p>
      )}
      {(rows.length > 0 || showUpdates) && (
        <ul className={styles.rows}>
          {rows.map((alert) => {
            const { icon, view } = alertTarget(alert);
            return (
              <Row
                key={alert.id}
                icon={icons[icon]}
                {...describe(alert, host?.name)}
                action={actionLabels[view] ?? "Ver"}
                onClick={() => navigate(view)}
                data-row={view}
                data-alert={alert.id}
                data-severity={alert.severity}
              />
            );
          })}
          {hidden > 0 && (
            <Row
              icon={TriangleAlert}
              title={`${hidden} avisos más`}
              action="Ver todos"
              onClick={() => navigate("alerts")}
              data-row="more"
            />
          )}
          {showUpdates && (
            <Row
              icon={CircleArrowUp}
              title={
                updates === 1
                  ? "1 actualización lista"
                  : `${updates} actualizaciones listas`
              }
              action="Revisar"
              onClick={() => navigate("maintenance")}
              data-row="updates"
            />
          )}
        </ul>
      )}
      {logs && (
        <LogsDialog key={logs.id} {...logs} onClose={() => setLogs(null)} />
      )}
    </section>
  );
}
