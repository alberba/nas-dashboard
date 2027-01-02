import { expect, test, type Page, type Route } from "@playwright/test";
import { sharedSession } from "./login";
// Every test mocks its own data: `test:e2e:parallel` may split this file.
test.describe.configure({ mode: "parallel" });

const metrics = {
  timestamp: Date.now(),
  hostname: "nas",
  cpu: 10,
  memory: { total: 8e9, used: 4e9 },
  network: { rx: 1000, tx: 1000 },
  io: { read: 0, write: 0 },
  uptime: 3600,
  disks: [],
  temperatures: [],
  containers: [],
};
const point = (minutes: number) => ({
  at: new Date(Date.now() - minutes * 60_000).toISOString(),
  cpu: 10,
  memory: 50,
  rx: 1,
  tx: 1,
});
const overview = (alerts: unknown[] = []) => ({
  host: { id: "nas-home", name: "NAS-HOME", role: "instance" },
  hosts: [],
  latest: metrics,
  lastAt: new Date().toISOString(),
  connected: true,
  interval: 5,
  alerts,
  openAlerts: alerts.length,
  operations: [],
  history: [point(2), point(1)],
  settings: {
    cpu: 90,
    memory: 90,
    disk: 90,
    temperature: 70,
    sustainedSeconds: 300,
    expectedContainers: [],
    initialized: true,
  },
});
const live = (page: Page) => page.locator(".topbar");

/** Opens the panel signed in, with the overview answered by `answer`, called with its query. */
async function openPanel(
  page: Page,
  path: string,
  answer: (query: URLSearchParams, route: Route) => Promise<void> | void,
) {
  await page.route("**/api/overview?*", (route) =>
    answer(new URL(route.request().url()).searchParams, route),
  );
  await page.route("**/api/hosts", (route) =>
    route.fulfill({ json: { default: "nas-home", hosts: [] } }),
  );
  await page.context().addCookies(await sharedSession(page.request));
  await page.goto(path);
  await expect(page.locator("[data-view]").first()).toBeVisible();
}

/** Lets the test hide and show the page; call it before loading. */
async function controlVisibility(page: Page) {
  await page.addInitScript(() => {
    let state = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
    window.addEventListener("e2e-visibility", (event) => {
      state = (event as CustomEvent<string>).detail;
      document.dispatchEvent(new Event("visibilitychange"));
    });
  });
  return (state: string) =>
    page.evaluate(
      (detail) =>
        void window.dispatchEvent(
          new CustomEvent("e2e-visibility", { detail }),
        ),
      state,
    );
}

test("coming back to the tab reads at once and keeps the panel refreshing", async ({
  page,
}) => {
  await page.clock.install();
  const set = await controlVisibility(page);
  let reads = 0;
  await openPanel(page, "/", (_query, route) => {
    reads += 1;
    return route.fulfill({ json: overview() });
  });
  await expect(live(page)).toHaveAttribute("data-live", "true");
  await page.waitForTimeout(300);
  await set("hidden");
  const before = reads;
  await set("visible");
  await expect.poll(() => reads).toBe(before + 1);
  // Each read schedules the next one when it ends.
  for (const next of [before + 2, before + 3]) {
    await page.waitForTimeout(300);
    await page.clock.runFor(5_000);
    await expect.poll(() => reads).toBeGreaterThanOrEqual(next);
  }
});

test("a read that never answers stops counting as live and is tried again", async ({
  page,
}) => {
  await page.clock.install();
  let reads = 0;
  let hang = false;
  await openPanel(page, "/", (_query, route) => {
    reads += 1;
    if (!hang) return route.fulfill({ json: overview() });
  });
  await expect(live(page)).toHaveAttribute("data-live", "true");
  hang = true;
  const answered = reads;
  await page.clock.runFor(5_000);
  await expect.poll(() => reads).toBeGreaterThan(answered);
  await expect(live(page)).toHaveAttribute("data-live", "true");
  // The limit of a panel read.
  await page.clock.runFor(15_000);
  await expect(live(page)).toHaveAttribute("data-live", "false");
  hang = false;
  const before = reads;
  await page.clock.runFor(5_000);
  await expect(live(page)).toHaveAttribute("data-live", "true");
  expect(reads).toBeGreaterThan(before);
});

test("an answer older than an action does not undo it", async ({ page }) => {
  const alert = (snoozed: boolean) => ({
    id: 1,
    hostId: "nas-home",
    key: "backup-failed",
    kind: "condition",
    title: "Copia fallida",
    detail: "",
    severity: "critical",
    at: new Date().toISOString(),
    resolvedAt: null,
    seq: 1,
    delivery: { state: "sent", reason: null },
    fallback: null,
    lastUpdate: null,
    acknowledged: null,
    snooze: snoozed
      ? { until: new Date(Date.now() + 3_600_000).toISOString() }
      : null,
    inventory: null,
    inhibitedBy: null,
    inhibitedReason: null,
    observationPending: false,
    inhibited: null,
  });
  let snoozed = false;
  let hold = false;
  let release = () => {};
  await openPanel(page, "/?view=alerts", async (_query, route) => {
    const body = overview([alert(snoozed)]);
    if (hold) {
      hold = false;
      await new Promise<void>((resolve) => (release = resolve));
    }
    await route.fulfill({ json: body }).catch(() => {});
  });
  await page.route("**/api/incidents/1/snooze", (route) => {
    snoozed = true;
    return route.fulfill({ json: { incident: alert(true) } });
  });
  const state = page.locator('[data-incident="1"] [data-snooze-state]');
  await expect(state).toHaveAttribute("data-snooze-state", "none");
  hold = true;
  await expect.poll(() => hold, { timeout: 10_000 }).toBe(false);
  await page.locator('[data-incident="1"] [data-action="snooze-1h"]').click();
  await expect(state).toHaveAttribute("data-snooze-state", "active");
  release();
  await page.waitForTimeout(500);
  // Read once: the next poll would hide the mistake.
  expect(await state.getAttribute("data-snooze-state")).toBe("active");
});

test("a proxy's error page is reported without its text", async ({ page }) => {
  await page.clock.install();
  let down = false;
  await openPanel(page, "/", (_query, route) =>
    down
      ? route.fulfill({
          status: 502,
          contentType: "text/html",
          body: "<html>Bad gateway</html>",
        })
      : route.fulfill({ json: overview() }),
  );
  await expect(live(page)).toHaveAttribute("data-live", "true");
  down = true;
  const error = page.locator(".notice.error");
  await page.clock.runFor(5_000);
  await expect(error).toBeVisible();
  // Neither the page nor the error of parsing it.
  await expect(error).not.toContainText(/<|JSON/);
  down = false;
  await page.clock.runFor(5_000);
  await expect(error).toHaveCount(0);
});

test("the Docker history is read again every minute", async ({ page }) => {
  let reads = 0;
  await page.route("**/api/containers-history?*", (route) => {
    reads += 1;
    return route.fulfill({ json: { history: [] } });
  });
  await page.clock.install();
  await openPanel(page, "/?view=resources", (_query, route) =>
    route.fulfill({ json: overview() }),
  );
  await expect.poll(() => reads).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  const before = reads;
  await page.clock.runFor(61_000);
  await expect.poll(() => reads).toBe(before + 1);
});

test("the Docker history is not read while hidden and is read on coming back", async ({
  page,
}) => {
  let reads = 0;
  await page.route("**/api/containers-history?*", (route) => {
    reads += 1;
    return route.fulfill({ json: { history: [] } });
  });
  await page.clock.install();
  const set = await controlVisibility(page);
  await openPanel(page, "/?view=resources", (_query, route) =>
    route.fulfill({ json: overview() }),
  );
  await expect.poll(() => reads).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  const before = reads;
  await set("hidden");
  // Coming back before the minute is over does not bring the read forward.
  await set("visible");
  await set("hidden");
  await page.clock.runFor(180_000);
  await page.waitForTimeout(300);
  expect(reads).toBe(before);
  await set("visible");
  await expect.poll(() => reads).toBe(before + 1);
  await page.waitForTimeout(300);
  await page.clock.runFor(61_000);
  await expect.poll(() => reads).toBe(before + 2);
});

test("only Recursos asks for the history, loading until its period arrives", async ({
  page,
}) => {
  const ranges: (string | null)[] = [];
  let hold = false;
  let release = () => {};
  await page.route("**/api/containers-history?*", (route) =>
    route.fulfill({ json: { history: [] } }),
  );
  await openPanel(page, "/", async (query, route) => {
    const range = query.get("range");
    ranges.push(range);
    if (range && hold)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    await route
      .fulfill({ json: { ...overview(), ...(range ? {} : { history: [] }) } })
      .catch(() => {});
  });
  await expect(live(page)).toHaveAttribute("data-live", "true");
  expect(new Set(ranges)).toEqual(new Set([null]));

  const loading = page.locator('[data-chart="empty"][aria-busy="true"]');
  const chart = page.locator("[data-chart][data-points]");
  hold = true;
  await page.locator('[data-nav="resources"]').click();
  await expect(loading).toBeVisible();
  await expect(chart).toHaveCount(0);
  await expect.poll(() => ranges.at(-1)).toBe("24h");
  hold = false;
  release();
  await expect(chart).toBeVisible();
  await page.locator('button:has([data-range="7d"])').click();
  await expect.poll(() => ranges.at(-1)).toBe("7d");

  await page.locator('[data-nav="summary"]').click();
  await expect.poll(() => ranges.at(-1)).toBeNull();
  await page.waitForTimeout(300);
  const back = ranges.length;
  await page.locator('[data-nav="resources"]').click();
  await expect(chart).toBeVisible();
  expect(new Set(ranges.slice(back))).toEqual(new Set(["7d"]));
});
