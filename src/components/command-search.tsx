"use client";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  Activity,
  Bell,
  Box,
  Clapperboard,
  House,
  Play,
  Search,
  Settings2,
  Wrench,
} from "lucide-react";
import {
  applications,
  serviceStatus,
  type Application,
  type ServiceStatus,
} from "@/lib/apps";
import type { Container } from "@/lib/types";
import type { HostCommand } from "@/lib/host-command-contract";
import { useHostScope } from "./host-context";
import {
  commandAvailable,
  healthFailures,
  sendHostCommand,
} from "@/lib/host-command-client";
import { requiresVerificationForCommand } from "@/lib/sensitive-actions";
import { useSensitiveAction } from "./sensitive-action/sensitive-action";
import { StatusDot } from "./ui";
import { commandConsequence, commandLabels } from "./views/maintenance-extras";
import type { View } from "./views/routes";
import styles from "./command-search.module.css";

const shortcuts: Record<string, HostCommand> = {
  d: "deploy-now",
  h: "check-health",
  w: "reconnect-apps",
  b: "backup-now",
};
const keyOf = (command: HostCommand) =>
  Object.keys(shortcuts).find((key) => shortcuts[key] === command);

/** What works says nothing: only these states are named. */
const troubles: Partial<Record<ServiceStatus, string>> = {
  starting: "Arrancando",
  unhealthy: "Falla",
  stopped: "Detenida",
};
const pages: { view: View; label: string; icon: ReactNode }[] = [
  { view: "summary", label: "Inicio", icon: <House /> },
  { view: "resources", label: "Recursos", icon: <Activity /> },
  { view: "jellyfin", label: "Jellyfin", icon: <Clapperboard /> },
  { view: "maintenance", label: "Mantenimiento", icon: <Wrench /> },
  { view: "alerts", label: "Actividad", icon: <Bell /> },
  { view: "settings", label: "Ajustes", icon: <Settings2 /> },
];

/** Accents and case do not matter when searching. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

type Item = {
  id: string;
  label: string;
  icon: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  href?: string;
  run?: () => void;
  command?: HostCommand;
  data?: Record<`data-${string}`, string>;
};

/** Opens the section that holds a container's row and brings the row into view. */
function revealContainer(id: string) {
  const row = document.getElementById(`container-${id}`);
  const section = row?.closest("details");
  if (section) section.open = true;
  row?.scrollIntoView({ block: "center" });
}

/** Ctrl K: the applications, and everything else of the hub by its name. */
export function CommandSearch({
  appDomain,
  connected,
  containers,
  onContainer,
  onView,
  onNotice,
}: {
  appDomain: string;
  /** Without connection the state of the applications is unknown. */
  connected: boolean;
  containers: Container[];
  onContainer: (id: string) => void;
  onView: (view: View) => void;
  onNotice?: (text: string, tone: "gain" | "peach" | "loss") => void;
}) {
  const scope = useHostScope();
  const sensitive = useSensitiveAction();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState(0);
  function open() {
    setQuery("");
    setPosition(0);
    dialog.current?.showModal();
  }
  function close() {
    dialog.current?.close();
    opener.current?.focus();
  }
  const runRef = useRef<(command: HostCommand) => void>(() => {});
  useEffect(() => {
    runRef.current = (command) => {
      if (!scope.canMutate || !commandAvailable(command, scope.host?.role))
        return;
      close();
      const endpoint = scope.withHost("/api/host-command");
      if (!requiresVerificationForCommand(command)) {
        // Read-only commands (check-health) need no passkey (D-03).
        void sendHostCommand(endpoint, command)
          .then(({ ok, data }) => {
            const error = (data as { error?: unknown } | null)?.error;
            const failures = ok ? healthFailures(data) : [];
            onNotice?.(
              failures.length
                ? `${commandLabels[command]}: ${failures.join(" · ")}.`
                : ok
                  ? `${commandLabels[command]}: completada.`
                  : typeof error === "string"
                    ? error
                    : `${commandLabels[command]}: no se pudo completar.`,
              ok && !failures.length ? "gain" : "loss",
            );
          })
          .catch(() =>
            onNotice?.(
              `${commandLabels[command]}: pendiente de verificar. Comprueba el host antes de otra acción.`,
              "peach",
            ),
          )
          .finally(() =>
            window.dispatchEvent(new Event("maintenance-refresh")),
          );
        return;
      }
      sensitive.request({
        title: commandLabels[command],
        description: scope.host?.name,
        consequences: [commandConsequence(command)],
        confirmLabel: "Confirmar",
        endpoint,
        body: { command },
        onSettled: () => window.dispatchEvent(new Event("maintenance-refresh")),
      });
    };
  });
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (document.querySelector("dialog[open]") && !dialog.current?.open) return;
        event.preventDefault();
        if (dialog.current?.open) close();
        else open();
        return;
      }
      const target = event.target as HTMLElement;
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.repeat ||
        target.closest(
          "input,textarea,select,[contenteditable=true],dialog[open]",
        ) ||
        document.querySelector("dialog[open]")
      )
        return;
      const command = shortcuts[event.key.toLowerCase()];
      if (command) {
        event.preventDefault();
        runRef.current(command);
      }
    };
    window.addEventListener("keydown", keydown);
    // The server renders the button before the shortcuts work.
    const button = opener.current;
    button?.setAttribute("data-shortcuts", "ready");
    return () => {
      window.removeEventListener("keydown", keydown);
      button?.removeAttribute("data-shortcuts");
    };
  }, []);

  const apps = applications.map((app) => {
    const status = serviceStatus(app, connected ? containers : undefined);
    return {
      app,
      status,
      trouble: troubles[status],
      href: `https://${app.host}.${appDomain}`,
    };
  });
  const commands: Item[] = (Object.keys(commandLabels) as HostCommand[])
    .filter((command) => commandAvailable(command, scope.host?.role))
    .map((command) => ({
      id: command,
      label: commandLabels[command],
      icon: <Play />,
      hint: keyOf(command) && <kbd>{keyOf(command)!.toUpperCase()}</kbd>,
      disabled: !scope.canMutate,
      command,
      data: { "data-command-option": command },
    }));
  const everything: Item[] = [
    ...apps.map(({ app, href, trouble }) => ({
      id: `app-${app.host}`,
      label: app.name,
      icon: <Letter app={app} className={styles.letter} />,
      hint: trouble ? (
        <small className="peach">
          <StatusDot tone="peach" />
          {trouble}
        </small>
      ) : (
        <small>Abrir</small>
      ),
      href,
    })),
    ...pages
      .filter(({ view }) => scope.jellyfin || view !== "jellyfin")
      .map(({ view, label, icon }) => ({
      id: `view-${view}`,
      label,
      icon,
      hint: <small>Página</small>,
      run: () => {
        close();
        onView(view);
      },
      data: { "data-search-view": view } as const,
    })),
    ...commands.map((item) => ({ ...item, hint: <small>Acción</small> })),
    ...containers.map(({ id, name }) => ({
      id: `container-${id}`,
      label: name,
      icon: <Box />,
      hint: <small>Contenedor</small>,
      run: () => {
        close();
        onContainer(id);
        // The view with the row is on screen by the next frame.
        requestAnimationFrame(() => revealContainer(id));
      },
      data: { "data-search-container": id } as const,
    })),
  ];
  const wanted = plain(query);
  const searching = wanted !== "";
  const items = searching
    ? everything.filter(
        ({ id, label, data }) =>
          plain(label).includes(wanted) ||
          // An action also answers to the name it has in the logs.
          (data?.["data-command-option"] !== undefined && id.includes(wanted)),
      )
    : // At rest, only the actions with a shortcut; the rest, by its name.
      commands.filter((item) => item.hint);
  const active = searching ? Math.min(position, items.length - 1) : -1;
  const optionId = (index: number) => `${listId}-${index}`;

  function onKeyDown(event: ReactKeyboardEvent) {
    if (!searching || event.nativeEvent.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      const next = Math.max(0, Math.min(items.length - 1, active + step));
      setPosition(next);
      document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
    }
    if (event.key === "Enter") {
      event.preventDefault();
      document.getElementById(optionId(active))?.click();
    }
  }
  return (
    <>
      <button
        ref={opener}
        className="search-button"
        aria-label="Buscar o abrir"
        aria-keyshortcuts="Control+K Meta+K"
        data-search-toggle=""
        onClick={open}
      >
        <Search />
        <span>Buscar o abrir</span>
        <kbd>Ctrl K</kbd>
      </button>
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-label="Buscar o abrir"
        data-search=""
        onClose={() => opener.current?.focus()}
        onClick={(event) => {
          if (event.target === dialog.current) close();
        }}
      >
        <div>
          <div className={styles.field}>
            <Search aria-hidden="true" />
            <input
              autoFocus
              role="combobox"
              aria-label="Buscar"
              aria-expanded={searching}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={active >= 0 ? optionId(active) : undefined}
              autoComplete="off"
              placeholder="Buscar o abrir"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPosition(0);
              }}
              onKeyDown={onKeyDown}
            />
            <button className={styles.escape} aria-label="Cerrar" onClick={close}>
              <kbd>Esc</kbd>
            </button>
          </div>
          {!searching && (
            <ul className={styles.tiles} aria-label="Aplicaciones">
              {apps.map(({ app, status, trouble, href }) => (
                <li key={app.host} data-app={app.host} data-service={status}>
                  <a
                    href={href}
                    title={app.description}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={close}
                  >
                    <Letter app={app} className={styles.mark} />
                    <span className={styles.tileName}>{app.name}</span>
                    {trouble && (
                      <>
                        <StatusDot tone="peach" />
                        <span className="sr-only">{trouble}</span>
                      </>
                    )}
                  </a>
                </li>
              ))}
            </ul>
          )}
          <ul
            id={listId}
            className={styles.list}
            aria-label={searching ? "Resultados" : "Acciones"}
            role={searching ? "listbox" : undefined}
            data-results={searching ? items.length : undefined}
          >
            {items.map(({ id, label, icon, hint, disabled, href, run, command, data }, i) => {
              const option = {
                ...data,
                id: optionId(i),
                className: styles.row,
                "data-active": i === active || undefined,
                ...(searching
                  ? { role: "option", "aria-selected": i === active }
                  : {}),
                onPointerMove: () => searching && setPosition(i),
              };
              const content = (
                <>
                  {icon}
                  <span className={styles.label}>{label}</span>
                  {hint}
                </>
              );
              return (
                <li key={id} role={searching ? "presentation" : undefined}>
                  {href ? (
                    <a
                      {...option}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={close}
                    >
                      {content}
                    </a>
                  ) : (
                    <button
                      {...option}
                      disabled={disabled}
                      onClick={() =>
                        command ? runRef.current(command) : run?.()
                      }
                    >
                      {content}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {searching && items.length === 0 && (
            <p className={styles.none} role="status">
              Nada con «{query.trim()}»
            </p>
          )}
        </div>
      </dialog>
      {sensitive.dialog}
    </>
  );
}

function Letter({ app, className }: { app: Application; className: string }) {
  return (
    <span className={`${className} ${app.tone}`} aria-hidden="true">
      {app.letter}
    </span>
  );
}
