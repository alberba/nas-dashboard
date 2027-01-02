"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bell,
  CircleCheck,
  Clapperboard,
  House,
  LoaderCircle,
  LogOut,
  TriangleAlert,
  Wrench,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { interruptsPlayback } from "@/lib/jellyfin/interrupts";
import { requiresVerificationForAction } from "@/lib/sensitive-actions";
import { errorMessage, readJson } from "@/lib/api-response";
import { updatePresentIncidentNotification } from "@/lib/incident-push";
import { startVisiblePolling, type Polling } from "@/lib/visible-polling";
import type { Alert, HostStatus, Overview } from "@/lib/types";
import type { ActionRequest } from "./action-request";
import {
  HostScopeContext,
  HostSwitcher,
  withHost,
  type HostScope,
} from "./host-context";
import { readyUpdates } from "./home/attention-items";
import { Settings } from "./settings";
import { AlertsView, type IncidentHubAction } from "./views/alerts";
import { CommandSearch } from "./command-search";
import { JellyfinView, OpenJellyfin } from "./jellyfin/jellyfin-view";
import { PlaybackWarning } from "./jellyfin/playback-warning";
import {
  useSensitiveAction,
  type SensitiveActionOutcome,
} from "./sensitive-action/sensitive-action";
import { nothingSent, Updates, type SentUpdates } from "./views/updates";
import { MaintenanceStatus } from "./views/maintenance";
import { ResourcesView } from "./views/resources";
import {
  readRoute,
  routeHref,
  type MaintenanceTab,
  type Route,
  type View,
} from "./views/routes";
import { Range } from "./views/shared";
import {
  MaintenanceSnapshotProvider,
  useMaintenanceSnapshot,
} from "./views/use-maintenance-snapshot";
import { SummaryView } from "./views/summary";

const navigation: { id: View; label: string; icon: typeof Activity }[] = [
  { id: "summary", label: "Inicio", icon: House },
  { id: "resources", label: "Recursos", icon: Activity },
  { id: "jellyfin", label: "Jellyfin", icon: Clapperboard },
  { id: "maintenance", label: "Mantenimiento", icon: Wrench },
];
const headings: Record<View, string> = {
  summary: "Inicio",
  resources: "Recursos",
  jellyfin: "Jellyfin",
  maintenance: "Mantenimiento",
  settings: "Ajustes",
  alerts: "Actividad",
};
const maintenanceTabs: { id: MaintenanceTab; label: string }[] = [
  { id: "status", label: "Estado" },
  { id: "deployments", label: "Actualizaciones" },
];

/** Services with a newer image, next to Mantenimiento; nothing when all is up to date. */
function PendingUpdates() {
  const { snapshot } = useMaintenanceSnapshot();
  const count = readyUpdates(snapshot?.containers);
  return count > 0 ? (
    <b data-pending-updates={count}>
      {count}
      <span className="sr-only"> actualizaciones pendientes</span>
    </b>
  ) : null;
}

export function Dashboard({
  name,
  jellyfin = false,
}: {
  name: string;
  /** The hub has the address and key of Jellyfin. */
  jellyfin?: boolean;
}) {
  const router = useRouter();
  const [route, setRoute] = useState<Route>({
    view: "summary",
    tab: "status",
  });
  const view =
    route.view === "jellyfin" && !jellyfin ? "summary" : route.view;
  /** Requested host the server does not know; the primary one replaces it. */
  const [unknownHost, setUnknownHost] = useState<string | null>(null);
  /** Host the visible data belongs to; null is the hub's primary host. */
  const scope =
    (view === "maintenance" || view === "alerts") &&
    route.host !== unknownHost
      ? (route.host ?? null)
      : null;
  const [period, setPeriod] = useState("24h");
  /** Only Recursos draws the history; the other views read without it. */
  const range = view === "resources" ? period : null;
  const [snapshot, setSnapshot] = useState<{
    scope: string | null;
    range: string | null;
    data: Overview;
  } | null>(null);
  /** Point lookup for a linked episode outside the 100 recent. */
  const [incidentDetail, setIncidentDetail] = useState<{
    host: string;
    id: number;
    data: Alert | null;
    missing: boolean;
  } | null>(null);
  const [directory, setDirectory] = useState<{
    primary: string | null;
    hosts: HostStatus[];
  }>({ primary: null, hosts: [] });
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{
    text: string;
    tone: "gain" | "peach" | "loss";
  } | null>(null);
  const [incidentError, setIncidentError] = useState(false);
  const sensitive = useSensitiveAction();
  /** Merges and deployments sent from Actualizaciones, by host. */
  const [sentUpdates, setSentUpdates] = useState<Record<string, SentUpdates>>(
    {},
  );
  const tabId = useRef("");
  /** Last revision already checked against the device tray, per episode. */
  const notifiedRevisions = useRef(new Map<number, number>());
  const currentRoute = useRef(route);
  useEffect(() => {
    currentRoute.current = route;
  }, [route]);
  const overviewPolling = useRef<Polling>(null);
  const incidentPolling = useRef<Polling>(null);
  /** Reads what the page shows again, dropping any answer already on its way. */
  const refresh = useCallback(async () => {
    await Promise.all([
      overviewPolling.current?.refresh(),
      incidentPolling.current?.refresh(),
    ]);
  }, []);

  const go = useCallback((next: Route, scroll = true) => {
    setRoute(next);
    window.history.replaceState(null, "", routeHref(next));
    if (scroll) window.scrollTo({ top: 0 });
  }, []);

  /** Rebuild the known internal route so a session expiry keeps the episode. */
  const signInAgain = useCallback(() => {
    router.replace(routeHref(readRoute(window.location.search)));
    router.refresh();
  }, [router]);

  /**
   * D-05: only a visible authenticated refresh may replace an older notice in
   * the tray. Absent or already-current notifications are left untouched and
   * no push is sent; the hub already shows the new revision.
   */
  const refreshPresentNotifications = useCallback((alerts: Alert[]) => {
    if (document.visibilityState !== "visible") return;
    for (const alert of alerts) {
      if (
        !Number.isSafeInteger(alert.id) ||
        !Number.isSafeInteger(alert.seq)
      )
        continue;
      if (notifiedRevisions.current.get(alert.id) === alert.seq) continue;
      notifiedRevisions.current.set(alert.id, alert.seq);
      void updatePresentIncidentNotification({
        hostId: alert.hostId,
        incidentId: alert.id,
        seq: alert.seq,
        title: alert.title,
        body: alert.detail,
        url: routeHref({
          view: "alerts",
          tab: "status",
          host: alert.hostId,
          incident: alert.id,
        }),
        visible: true,
      }).catch(() => {});
    }
  }, []);

  const readOverview = useCallback(
    async (signal: AbortSignal) => {
      const query = new URLSearchParams(range ? { range } : {});
      const response = await fetch(
        withHost(`/api/overview?${query}`, scope),
        { signal },
      );
      if (response.status === 401) {
        signInAgain();
        return;
      }
      if (response.status === 404 && scope) {
        // The host left the server configuration: show the primary one. A
        // linked incident keeps its link and is reported as missing.
        setUnknownHost(scope);
        const { view, incident } = currentRoute.current;
        if (view !== "alerts" || incident === undefined)
          go({ ...currentRoute.current, host: undefined }, false);
        return;
      }
      const result = await readJson<Overview>(response);
      signal.throwIfAborted();
      setSnapshot({ scope, range, data: result });
      if (Array.isArray(result.alerts))
        refreshPresentNotifications(result.alerts);
      if (Array.isArray(result.hosts))
        setDirectory((previous) => ({
          primary:
            previous.primary ?? (scope === null ? result.host?.id : null),
          hosts: result.hosts,
        }));
      setError("");
    },
    [range, scope, go, signInAgain, refreshPresentNotifications],
  );

  useEffect(() => {
    const requested = readRoute(window.location.search);
    queueMicrotask(() => setRoute(requested));
    const hostsRequest = new AbortController();
    void fetch("/api/hosts", { signal: hostsRequest.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const result = await response.json();
        if (!Array.isArray(result.hosts)) return;
        setDirectory((previous) => ({
          primary: typeof result.default === "string" ? result.default : null,
          hosts: previous.hosts.length ? previous.hosts : result.hosts,
        }));
      })
      .catch(() => {});
    tabId.current = crypto.randomUUID();
    function heartbeat() {
      void fetch("/api/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: tabId.current,
          visible: document.visibilityState === "visible",
        }),
        keepalive: true,
      }).catch(() => {});
    }
    heartbeat();
    const timer = setInterval(heartbeat, 15000);
    document.addEventListener("visibilitychange", heartbeat);
    function leaving() {
      void fetch("/api/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: tabId.current, visible: false }),
        keepalive: true,
      }).catch(() => {});
    }
    window.addEventListener("pagehide", leaving);
    if ("serviceWorker" in navigator)
      void navigator.serviceWorker.register("/sw.js").catch(() => {});
    return () => {
      hostsRequest.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", heartbeat);
      window.removeEventListener("pagehide", leaving);
      leaving();
    };
  }, []);

  useEffect(() => {
    const polling = startVisiblePolling({
      read: readOverview,
      onError: (err) =>
        setError(errorMessage(err, "No se pudo actualizar el panel")),
    });
    overviewPolling.current = polling;
    return () => polling.stop();
  }, [readOverview]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(timer);
  }, [toast]);

  const primary =
    directory.primary ??
    (snapshot?.scope === null ? (snapshot.data.host?.id ?? null) : null);
  const requestedIncident = view === "alerts" ? route.incident : undefined;
  const incidentHost =
    requestedIncident === undefined
      ? undefined
      : (route.host ?? primary ?? undefined);
  useEffect(() => {
    const id = requestedIncident;
    const host = incidentHost;
    queueMicrotask(() => setIncidentError(false));
    if (id === undefined || !host) {
      queueMicrotask(() => setIncidentDetail(null));
      return;
    }
    const polling = startVisiblePolling({
      read: async (signal) => {
        const response = await fetch(
          `/api/incidents/${id}?host=${encodeURIComponent(host)}`,
          { signal },
        );
        if (response.status === 401) {
          signInAgain();
          return;
        }
        const missing = response.status === 404;
        const incident = missing
          ? null
          : (await readJson<{ incident: Alert }>(response)).incident;
        signal.throwIfAborted();
        setIncidentDetail({ host, id, data: incident, missing });
        setIncidentError(false);
        if (incident) refreshPresentNotifications([incident]);
      },
      onError: () => setIncidentError(true),
    });
    incidentPolling.current = polling;
    return () => {
      polling.stop();
      incidentPolling.current = null;
    };
  }, [
    requestedIncident,
    incidentHost,
    signInAgain,
    refreshPresentNotifications,
  ]);
  /**
   * Sends one operator action from Avisos. The browser supplies the Origin,
   * the session cookie authorises it and the shared API applies the same state
   * Telegram writes; the list and the linked episode are refreshed afterwards.
   */
  const runIncidentAction = useCallback(
    async (alert: Alert, action: IncidentHubAction): Promise<boolean> => {
      const verb =
        action === "acknowledge"
          ? "acknowledge"
          : action === "unsnooze"
            ? "unsnooze"
            : "snooze";
      const hours = action === "snooze-1h" ? 1 : action === "snooze-24h" ? 24 : null;
      try {
        const response = await fetch(`/api/incidents/${alert.id}/${verb}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            hours === null
              ? { host: alert.hostId }
              : { host: alert.hostId, hours },
          ),
        });
        if (response.status === 401) {
          signInAgain();
          return false;
        }
        const result = (await response.json().catch(() => null)) as {
          incident?: Alert;
          error?: string;
        } | null;
        if (!response.ok) {
          setToast({
            text: result?.error ?? "No se pudo actualizar la incidencia",
            tone: "loss",
          });
          return false;
        }
        const updated = result?.incident;
        if (updated)
          setIncidentDetail((previous) =>
            previous && previous.id === updated.id
              ? { ...previous, data: updated, missing: false }
              : previous,
          );
        await refresh();
        return true;
      } catch {
        setToast({ text: "No se pudo actualizar la incidencia", tone: "loss" });
        return false;
      }
    },
    [refresh, signInAgain],
  );

  const sameHost = (a: string | null, b: string | null) =>
    a === b || (a ?? primary) === (b ?? primary);
  /** Never render one host's data while another host is selected. */
  const data =
    snapshot && sameHost(snapshot.scope, scope) ? snapshot.data : null;
  const connected = Boolean(data?.connected && !error);
  const busy = sensitive.phase === "executing";
  const shownId = data?.host?.id ?? scope ?? primary;
  const hosts = useMemo<HostStatus[]>(
    () =>
      (directory.hosts.length
        ? directory.hosts
        : data
          ? [
              {
                id: shownId ?? "nas-home",
                name: data.host?.name ?? "NAS-HOME",
                role: data.host?.role ?? "instance",
                connected,
                lastAt: data.lastAt,
              },
            ]
          : []
      ).map((host) =>
        // The visible snapshot is the freshest word on its own host.
        data && host.id === shownId ? { ...host, connected } : host,
      ),
    [directory.hosts, data, shownId, connected],
  );
  const selectedId = scope ?? primary;
  const updatesHost = selectedId ?? "";
  const selected = hosts.find((host) => host.id === shownId) ?? null;
  const hostName = selected?.name ?? "NAS-HOME";
  const canReboot = (selected?.role ?? "instance") === "instance";

  const pages = navigation.filter(({ id }) => jellyfin || id !== "jellyfin");
  const hostScope = useMemo<HostScope>(
    () => ({
      hosts,
      host: selected,
      key: scope ?? "",
      connected,
      canMutate: connected && !busy,
      canReboot,
      jellyfin,
      withHost: (path: string) => withHost(path, scope),
    }),
    [hosts, selected, scope, connected, busy, canReboot, jellyfin],
  );

  function navigate(next: View) {
    go({
      view: next,
      tab: "status",
      // Actividad opens on the host of the count next to the bell.
      host: next === "alerts" ? (scope ?? undefined) : route.host,
    });
  }
  function selectHost(host: string, target: "maintenance" | "alerts") {
    if (host === route.host && view === target) return;
    setError("");
    go({ view: target, tab: route.tab, host }, view !== target);
  }
  /** Completion notice for a sensitive action, same wording as the own dialog. */
  function settled(outcome: SensitiveActionOutcome, hostLabel: string) {
    if (outcome.status === "failed") return;
    setToast(
      outcome.status === "pending"
        ? {
            text: `Acción solicitada. Esperando confirmación de ${hostLabel}.`,
            tone: "peach",
          }
        : { text: "Operación completada.", tone: "gain" },
    );
  }
  function request(action: ActionRequest) {
    if (action.body.action === "reboot" && !canReboot) {
      setToast({
        text: `${hostName} no se puede reiniciar desde el hub.`,
        tone: "loss",
      });
      return;
    }
    // The server is the authority; the UI only asks for a passkey where the
    // shared manifest says the action is protected (D-07).
    const requiresVerification = requiresVerificationForAction(
      action.body.action,
    );
    const hostLabel = hostName;
    sensitive.request({
      title: action.title,
      description: hostLabel,
      notice: jellyfin &&
        interruptsPlayback(
          action.body.action,
          data?.latest?.containers ?? [],
          action.body.id,
        ) && <PlaybackWarning />,
      consequences: [
        { tone: requiresVerification ? "warn" : "ok", text: action.detail },
      ],
      confirmLabel: "Confirmar",
      requiresVerification,
      endpoint: withHost("/api/action", scope),
      body: action.body,
      onSettled: (outcome) => {
        settled(outcome, hostLabel);
        void refresh();
      },
    });
  }
  const metrics = data?.latest;
  const alertCount =
    data?.openAlerts ??
    data?.alerts.filter((alert) => !alert.resolvedAt).length ??
    0;
  const appDomain = process.env.NEXT_PUBLIC_APP_DOMAIN ?? "example.com";

  return (
    <HostScopeContext value={hostScope}>
      <MaintenanceSnapshotProvider>
      <div className="app-frame">
        <div className="shell">
          <aside className="sidebar">
            <Link
              className="brand"
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigate("summary");
              }}
            >
              hub<span>.</span>
            </Link>
            <nav aria-label="Navegación principal">
              {pages.map((item) => (
                <button
                  key={item.id}
                  className={
                    view === item.id ? "nav-item selected" : "nav-item"
                  }
                  aria-current={view === item.id ? "page" : undefined}
                  data-nav={item.id}
                  onClick={() => navigate(item.id)}
                >
                  <item.icon />
                  <span>{item.label}</span>
                  {item.id === "maintenance" && <PendingUpdates />}
                </button>
              ))}
            </nav>
            {hosts.length > 0 && (
              <ul className="sidebar-hosts" aria-label="Hosts">
                {hosts.map((host) => (
                  <li key={host.id}>
                    <a
                      href={routeHref({
                        view: "maintenance",
                        tab: route.tab,
                        host: host.id,
                      })}
                      data-sidebar-host={host.id}
                      data-connected={host.connected}
                      aria-current={
                        view === "maintenance" && host.id === selectedId
                          ? "true"
                          : undefined
                      }
                      onClick={(event) => {
                        event.preventDefault();
                        selectHost(host.id, "maintenance");
                      }}
                    >
                      <i
                        className={`dot ${host.connected ? "gain" : "muted"}`}
                        aria-hidden="true"
                      />
                      <strong>{host.name}</strong>
                      <span>{host.connected ? "Conectado" : "Sin conexión"}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <div className="sidebar-account">
              <button
                className="profile"
                aria-current={view === "settings" ? "page" : undefined}
                aria-label={`Ajustes de ${name}`}
                onClick={() => navigate("settings")}
              >
                <span className="avatar">{name.charAt(0).toUpperCase()}</span>
                <strong>{name}</strong>
              </button>
              <button
                className="icon-button"
                aria-label="Cerrar sesión"
                onClick={async () => {
                  await authClient.signOut();
                  router.replace("/");
                  router.refresh();
                }}
              >
                <LogOut />
              </button>
            </div>
          </aside>
          <main className="workspace">
            {/* Always present, so the connection can be read while the chip is hidden. */}
            <header className="topbar" data-live={connected}>
              <h1>{headings[view]}</h1>
              {view === "jellyfin" && <OpenJellyfin appDomain={appDomain} />}
              {!connected && (data || error) && (
                <span className="connection-chip">
                  <i className="dot" aria-hidden="true" />
                  Sin conexión
                </span>
              )}
              {view === "resources" && (
                <Range value={period} set={setPeriod} />
              )}
              <div className="topbar-tools">
                <CommandSearch
                  appDomain={appDomain}
                  connected={connected}
                  containers={metrics?.containers ?? []}
                  onView={navigate}
                  onNotice={(text, tone) => setToast({ text, tone })}
                  onContainer={(id) => {
                    // The list is the shown host's, not the last one chosen.
                    go({
                      view: "maintenance",
                      tab: "status",
                      host: scope ?? undefined,
                    });
                    window.dispatchEvent(
                      new CustomEvent("container-reveal", { detail: id }),
                    );
                  }}
                />
                <button
                  className="icon-button notification-button"
                  aria-label={`Actividad, ${alertCount} incidencias abiertas`}
                  aria-current={view === "alerts" ? "page" : undefined}
                  data-open-alerts={alertCount}
                  onClick={() => navigate("alerts")}
                >
                  <Bell />
                  {alertCount > 0 && <b>{alertCount}</b>}
                </button>
              </div>
            </header>
            <div
              className="page-content"
              data-view={view}
              data-subview={view === "maintenance" ? route.tab : undefined}
              data-host={data ? (shownId ?? undefined) : undefined}
            >
              {(view === "maintenance" ||
                (view === "alerts" && hosts.length > 1)) && (
                <div className="page-tools">
                  {hosts.length > 1 && (
                    <HostSwitcher
                      hosts={hosts}
                      selected={selectedId}
                      onSelect={(host) => selectHost(host, view)}
                    />
                  )}
                  {view === "maintenance" && (
                    <nav className="segmented" aria-label="Secciones">
                      {maintenanceTabs.map((tab) => (
                        <a
                          key={tab.id}
                          href={routeHref({ ...route, tab: tab.id })}
                          data-subview-link={tab.id}
                          aria-current={route.tab === tab.id ? "page" : undefined}
                          onClick={(event) => {
                            event.preventDefault();
                            go({ ...route, tab: tab.id });
                          }}
                        >
                          {tab.label}
                        </a>
                      ))}
                    </nav>
                  )}
                </div>
              )}
              {error && (
                <p className="notice error" role="alert">
                  <TriangleAlert />
                  {error}
                </p>
              )}
              {!connected && data && (
                <p className="notice warning">
                  <TriangleAlert />
                  {hostName} no responde o los datos están desactualizados.
                  Puedes consultar el historial; las acciones están
                  desactivadas.
                </p>
              )}
              {(!data || !metrics) &&
                ["summary", "resources", "maintenance"].includes(view) && (
                  <section className="panel empty-state">
                    <LoaderCircle />
                    <h2>Esperando el primer pulso.</h2>
                  </section>
                )}

              {metrics && data && view === "summary" && (
                <SummaryView
                  data={data}
                  metrics={metrics}
                  connected={connected}
                  disabled={!connected || busy}
                  request={request}
                  onIncident={runIncidentAction}
                  // Inicio is always about the primary host, never the last one
                  // chosen in Mantenimiento.
                  navigate={(next, place) =>
                    go({ view: next, tab: "status", ...place })
                  }
                />
              )}
              {metrics && data && view === "resources" && (
                <ResourcesView
                  data={data}
                  metrics={metrics}
                  range={period}
                  loading={snapshot?.range !== period}
                  measure={route.measure ?? "cpu"}
                  onMeasure={(measure) => go({ ...route, measure }, false)}
                />
              )}
              {view === "jellyfin" && (
                <JellyfinView
                  containers={metrics?.containers}
                  appDomain={appDomain}
                />
              )}
              {metrics &&
                data &&
                view === "maintenance" &&
                route.tab === "status" && (
                  <MaintenanceStatus
                    metrics={metrics}
                    expected={data.settings.expectedContainers}
                    watchPending={data.watchPending}
                    connected={connected}
                    disabled={!connected || busy}
                    lastAt={data.lastAt}
                    request={request}
                    appDomain={appDomain}
                    onSensitiveSettled={() => void refresh()}
                  />
                )}
              {view === "maintenance" && route.tab === "deployments" && (
                <Updates
                  key={selectedId}
                  sent={sentUpdates[updatesHost] ?? nothingSent}
                  onSent={(change) =>
                    setSentUpdates((old) => ({
                      ...old,
                      [updatesHost]: change(old[updatesHost] ?? nothingSent),
                    }))
                  }
                />
              )}
              {view === "settings" && data && (
                <Settings
                  value={data.settings}
                  hosts={data.hosts ?? [data.host]}
                  refresh={refresh}
                />
              )}
              {view === "alerts" &&
                data &&
                incidentError &&
                incidentDetail?.id !== requestedIncident &&
                !data.alerts.some((a) => a.id === requestedIncident) && (
                  <p
                    className="notice error"
                    role="alert"
                    data-incident-error={requestedIncident}
                  >
                    <TriangleAlert />
                    No se pudo leer la incidencia enlazada.
                  </p>
                )}
              {view === "alerts" && data && (
                <AlertsView
                  data={data}
                  requested={requestedIncident}
                  onAction={runIncidentAction}
                  incident={
                    incidentDetail &&
                    incidentDetail.id === requestedIncident
                      ? incidentDetail.data
                      : null
                  }
                  incidentHost={incidentDetail?.host ?? incidentHost}
                  incidentMissing={Boolean(
                    incidentDetail &&
                      incidentDetail.id === requestedIncident &&
                      incidentDetail.missing,
                  )}
                />
              )}
            </div>
          </main>
          {sensitive.dialog}
          {toast && (
            <div
              className="toast"
              role="status"
              data-toast=""
              data-tone={toast.tone}
            >
              {toast.tone === "gain" ? <CircleCheck /> : <TriangleAlert />}
              <span>{toast.text}</span>
              <button
                className="icon-button"
                aria-label="Cerrar aviso"
                onClick={() => setToast(null)}
              >
                <X />
              </button>
            </div>
          )}
        </div>
      </div>
      </MaintenanceSnapshotProvider>
    </HostScopeContext>
  );
}
