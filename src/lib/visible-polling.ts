export const VISIBLE_INTERVAL_MS = 5_000;
export const HIDDEN_INTERVAL_MS = 30_000;
/** Limit of one panel read: the hub answers it from its own database. */
export const PANEL_READ_TIMEOUT_MS = 15_000;
/** Limit of a read that waits for an agent or GitHub behind the hub. */
export const SLOW_READ_TIMEOUT_MS = 60_000;

export type Polling = {
  /** Drops the read in flight, reads now and restarts the interval. */
  refresh: () => Promise<void>;
  /** Aborts the read in flight; nothing is reported afterwards. */
  stop: () => void;
};

/**
 * Reads now and then one interval after each read ends: 5 s while the page is
 * visible, 30 s while hidden, at once when it becomes visible again. Reads
 * never overlap and only the newest one counts, so an older answer cannot undo
 * what a later one showed. `read` must reject when its signal aborts; a read
 * that exceeds the limit reaches `onError` like any other failure.
 */
export function startVisiblePolling({
  read,
  onError,
  timeoutMs = PANEL_READ_TIMEOUT_MS,
  page = document,
}: {
  read: (signal: AbortSignal) => Promise<void>;
  onError: (error: unknown) => void;
  timeoutMs?: number;
  page?: Pick<
    Document,
    "visibilityState" | "addEventListener" | "removeEventListener"
  >;
}): Polling {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  async function refresh() {
    if (stopped) return;
    clearTimeout(timer);
    controller?.abort();
    const attempt = new AbortController();
    controller = attempt;
    const current = () => !stopped && controller === attempt;
    const deadline = setTimeout(() => attempt.abort(), timeoutMs);
    try {
      await read(attempt.signal);
    } catch (error) {
      if (current()) onError(error);
    } finally {
      clearTimeout(deadline);
    }
    if (current())
      timer = setTimeout(
        refresh,
        page.visibilityState === "visible"
          ? VISIBLE_INTERVAL_MS
          : HIDDEN_INTERVAL_MS,
      );
  }

  function visible() {
    if (page.visibilityState === "visible") void refresh();
  }
  page.addEventListener("visibilitychange", visible);
  void refresh();
  return {
    refresh,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
      page.removeEventListener("visibilitychange", visible);
    },
  };
}
