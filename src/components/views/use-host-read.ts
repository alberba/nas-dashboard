"use client";
import { useEffect, useState } from "react";
import { SLOW_READ_TIMEOUT_MS } from "@/lib/visible-polling";
import { useHostScope } from "../host-context";
/**
 * Host-keyed, abortable read. Failed refreshes retain explicitly stale data;
 * `outdated` marks data that answers another path of the same host. A hidden
 * page skips the periodic read and makes it as soon as it is visible again.
 */
export function useHostRead<T>(path: string, revision = 0) {
  const { key, withHost } = useHostScope();
  const url = withHost(path);
  const [held, setHeld] = useState<{
    key: string;
    /** URL `data` was read from. */
    source: string;
    data: T | null;
    error: string;
  }>({ key: "", source: "", data: null, error: "" });
  useEffect(() => {
    let controller = new AbortController();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    /** The interval ended while the page was hidden. */
    let due = false;
    async function read() {
      due = false;
      controller.abort();
      const attempt = new AbortController();
      controller = attempt;
      const current = () => !stopped && controller === attempt;
      const deadline = setTimeout(() => attempt.abort(), SLOW_READ_TIMEOUT_MS);
      let message = "No se pudo actualizar esta sección";
      try {
        const response = await fetch(url, { signal: attempt.signal });
        if (!response.ok) {
          // The only server message the view shows is the stable too-large one.
          const failure = (await response.json().catch(() => null)) as {
            code?: unknown;
            error?: unknown;
          } | null;
          if (
            failure?.code === "agent_response_too_large" &&
            typeof failure.error === "string"
          )
            message = failure.error;
          throw new Error(message);
        }
        const data = (await response.json()) as T;
        if (current()) setHeld({ key, source: url, data, error: "" });
      } catch {
        if (current())
          setHeld((old) => ({
            key,
            source: old.source,
            data: old.key === key ? old.data : null,
            error: message,
          }));
      } finally {
        clearTimeout(deadline);
        if (current()) timer = setTimeout(periodic, 60_000);
      }
    }
    function periodic() {
      if (document.visibilityState === "visible") void read();
      else due = true;
    }
    const visible = () => {
      if (due) periodic();
    };
    const refresh = () => {
      clearTimeout(timer);
      void read();
    };
    window.addEventListener("maintenance-refresh", refresh);
    document.addEventListener("visibilitychange", visible);
    void read();
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("maintenance-refresh", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [key, url, revision]);
  if (held.key !== key)
    return { key, data: null, error: "", outdated: false };
  const { data, error, source } = held;
  return { key, data, error, outdated: data !== null && source !== url };
}
