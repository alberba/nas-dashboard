"use client";
import { useEffect, useState } from "react";
import { readJson } from "@/lib/api-response";
import { startVisiblePolling } from "@/lib/visible-polling";

export type VisibleRead<T> = {
  /** Last answer; kept when a later read fails. */
  data: T | null;
  /** Last answer with content: it outlives a Jellyfin that goes down. */
  ready: Exclude<T, { state: "unavailable" }> | null;
  /** The last read did not reach the hub or the hub refused it. */
  failed: boolean;
};

/**
 * Reads a hub route while the page is on screen and never while it is hidden.
 * After an answer it waits `everyMs`; a failure or an app that did not answer
 * is tried again at the normal pace of the panel.
 */
export function useVisibleRead<T extends { state?: string }>(
  path: string,
  everyMs = 0,
): VisibleRead<T> {
  const [held, setHeld] = useState<VisibleRead<T>>({
    data: null,
    ready: null,
    failed: false,
  });
  useEffect(() => {
    let nextAt = 0;
    const polling = startVisiblePolling({
      read: async (signal) => {
        if (document.visibilityState !== "visible" || Date.now() < nextAt)
          return;
        const data = await readJson<T>(await fetch(path, { signal }));
        signal.throwIfAborted();
        if (data.state === "unavailable") {
          setHeld(({ ready }) => ({ data, ready, failed: false }));
          return;
        }
        nextAt = Date.now() + everyMs;
        const ready = data as Exclude<T, { state: "unavailable" }>;
        setHeld({ data, ready, failed: false });
      },
      onError: () => setHeld((old) => ({ ...old, failed: true })),
    });
    return () => polling.stop();
  }, [path, everyMs]);
  return held;
}
