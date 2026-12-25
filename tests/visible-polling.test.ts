import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HIDDEN_INTERVAL_MS,
  PANEL_READ_TIMEOUT_MS,
  VISIBLE_INTERVAL_MS,
  startVisiblePolling,
  type Polling,
} from "@/lib/visible-polling";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

class FakePage extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
  set(state: DocumentVisibilityState) {
    this.visibilityState = state;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

let polling: Polling;
afterEach(() => polling.stop());

function run(read: (signal: AbortSignal) => Promise<void>) {
  const page = new FakePage();
  const onError = vi.fn();
  const spy = vi.fn(read);
  polling = startVisiblePolling({
    read: spy,
    onError,
    page: page as unknown as Document,
  });
  return { page, onError, read: spy };
}

/** Like fetch: never answers, but rejects when it is aborted. */
const hung = (signal: AbortSignal) =>
  new Promise<void>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason)),
  );

describe("visible polling", () => {
  it("reads every 5 s while visible and every 30 s while hidden", async () => {
    const { page, read } = run(async () => {});
    await vi.advanceTimersByTimeAsync(VISIBLE_INTERVAL_MS * 2);
    expect(read).toHaveBeenCalledTimes(3);
    page.set("hidden");
    await vi.advanceTimersByTimeAsync(VISIBLE_INTERVAL_MS);
    expect(read).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(HIDDEN_INTERVAL_MS - 1);
    expect(read).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(5);
  });

  it("reads at once when the page is shown again and keeps the cadence", async () => {
    const { page, read } = run(async () => {});
    await vi.advanceTimersByTimeAsync(0);
    page.set("hidden");
    await vi.advanceTimersByTimeAsync(1_000);
    page.set("visible");
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(VISIBLE_INTERVAL_MS * 3);
    expect(read).toHaveBeenCalledTimes(5);
  });

  it("reports a read that never answers and keeps reading", async () => {
    const { read, onError } = run(hung);
    await vi.advanceTimersByTimeAsync(PANEL_READ_TIMEOUT_MS - 1);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onError).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(VISIBLE_INTERVAL_MS);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("drops the read in flight when a newer one is asked for", async () => {
    const { read, onError } = run(hung);
    void polling.refresh();
    expect(read.mock.calls[0][0].aborted).toBe(true);
    expect(read.mock.calls[1][0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).not.toHaveBeenCalled();
    // Only the newest read schedules the next one.
    await vi.advanceTimersByTimeAsync(VISIBLE_INTERVAL_MS);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stays silent once stopped", async () => {
    const { page, read, onError } = run(hung);
    polling.stop();
    page.set("visible");
    await polling.refresh();
    await vi.advanceTimersByTimeAsync(HIDDEN_INTERVAL_MS * 2);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][0].aborted).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });
});
