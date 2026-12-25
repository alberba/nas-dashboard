"use client";
import { useId, useState, type ReactNode } from "react";
import { ChevronRight, TriangleAlert } from "lucide-react";
import type { JellyfinErrors, JellyfinNow } from "@/lib/jellyfin/types";
import { whenLabel } from "./jellyfin-format";
import { Block } from "./parts";
import styles from "./errors.module.css";
import { useVisibleRead, type VisibleRead } from "./use-visible-read";

const ERRORS_EVERY_MS = 60_000;

const times = (count: number) => `${count} ${count === 1 ? "vez" : "veces"}`;

function ErrorRow({
  kind,
  title,
  summary,
  children,
}: {
  kind: "task" | "access" | "plugin";
  title: string;
  summary: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detail = useId();
  return (
    <li data-jellyfin-error={kind}>
      <button
        type="button"
        className={styles.error}
        aria-expanded={open}
        aria-controls={detail}
        onClick={() => setOpen((value) => !value)}
      >
        <TriangleAlert aria-hidden="true" />
        <span className={styles.text}>
          <strong>{title}</strong>
          <span>{summary}</span>
        </span>
        <ChevronRight aria-hidden="true" />
      </button>
      <div id={detail} className={styles.detail} hidden={!open}>
        {children}
      </div>
    </li>
  );
}

/**
 * «Errores»: nothing while there are none. An unread list is said here, except
 * when the page already says that Jellyfin is down or does not know it yet.
 */
export function Errors({ now }: { now: VisibleRead<JellyfinNow> }) {
  const { data, ready, failed } = useVisibleRead<JellyfinErrors>(
    "/api/jellyfin/errors",
    ERRORS_EVERY_MS,
  );
  const unread =
    (failed || data?.state === "unavailable") &&
    (now.failed || now.data?.state === "ready");
  const { tasks = [], access = null, plugins = [] } = ready ?? {};
  const count = tasks.length + (access ? 1 : 0) + plugins.length;
  if (!count && !unread) return null;
  return (
    <Block id="errors" title="Errores" count={count || undefined}>
      {count > 0 && (
        <ul className={styles.errors}>
          {tasks.map(({ id, name, at, message }) => (
            <ErrorRow
              key={`task:${id}`}
              kind="task"
              title={name}
              summary={`falló ${whenLabel(at)}`}
            >
              {message ?? "Sin mensaje"}
            </ErrorRow>
          ))}
          {access && (
            <ErrorRow
              key="access"
              kind="access"
              title={
                access.count === 1
                  ? "1 acceso fallido"
                  : `${access.count} accesos fallidos`
              }
              summary={`el último, ${whenLabel(access.lastAt)}`}
            >
              <ul>
                {access.accounts.map(({ name, count, locked }) => (
                  <li key={name} data-locked={locked}>
                    {[name, count > 0 && times(count), locked && "bloqueada"]
                      .filter(Boolean)
                      .join(", ")}
                  </li>
                ))}
              </ul>
            </ErrorRow>
          )}
          {plugins.map(({ name, at, message }) => (
            // The id is that of its last failure and changes with each one.
            <ErrorRow
              key={`plugin:${name}`}
              kind="plugin"
              title={name}
              summary={`no se pudo instalar, ${whenLabel(at)}`}
            >
              {message ?? "Sin mensaje"}
            </ErrorRow>
          ))}
        </ul>
      )}
      {unread && (
        <p className={styles.unread} data-errors-unread="">
          No se pudieron leer los errores. Reintentando…
        </p>
      )}
    </Block>
  );
}
