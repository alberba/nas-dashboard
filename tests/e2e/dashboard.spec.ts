import { expect, test, type Page, type Route } from "@playwright/test";
import { addPasskey, email, ensureAccount, newSession, password, sharedSession, submitLogin } from "./login";
import { origin } from "./origin";
test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ request }) => {
  await ensureAccount(request);
});
test("private endpoints require authentication and public signup stays closed", async ({
  request,
}) => {
  expect((await request.get("/api/overview")).status()).toBe(401);
  expect((await request.get(`/api/logs?id=${"a".repeat(64)}`)).status()).toBe(401);
  const signup = await request.post("/api/auth/sign-up/email", {
    headers: { Origin: origin },
    data: { email: "intruder@hub.invalid", password, name: "Other" },
  });
  expect(signup.ok()).toBe(false);
  const setup = await request.post("/api/setup", {
    headers: { Origin: origin },
    data: {
      token: process.env.SETUP_TOKEN,
      email: "other@hub.invalid",
      password,
      name: "Other",
    },
  });
  expect(setup.status()).toBe(403);
});
test("login, navigation, origin checks and mobile layout", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Correo", { exact: true }).fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await submitLogin(page);
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
  const forbidden = await page.request.post("/api/presence", {
    headers: { Origin: "https://evil.invalid" },
    data: { id: "3f9bde9b-a17f-40d3-85d7-5b6b0ca0d2c6", visible: true },
  });
  expect(forbidden.status()).toBe(403);
  await expect(page.locator("[data-nav]")).toHaveCount(4);
  const profile = page.getByRole("button", { name: /^Ajustes/ });
  await profile.click();
  await expect(profile).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[data-view="settings"]')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  const missing = await page.request.get("/api/verification");
  expect(await missing.json()).toMatchObject({
    method: "passkey",
    recent: false,
    reason: "missing",
  });
  const denied = await page.request.post("/api/action", {
    headers: {
      Origin: origin,
      "Idempotency-Key": crypto.randomUUID(),
    },
    data: {
      action: "reboot",
      confirmation: "REINICIAR NAS",
      verified: true,
      verifiedAt: new Date().toISOString(),
    },
  });
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({
    code: "recent_verification_required",
    reason: "missing",
    method: "passkey",
  });
  await page
    .getByRole("button", { name: "Cerrar sesión", exact: true })
    .last()
    .click();
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeVisible();
});
test("registers a passkey and signs in with it", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Correo", { exact: true }).fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await submitLogin(page);
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
  await addPasskey(page);
  // The password that added it does not verify anything else here.
  const added = await page.request.get("/api/verification");
  expect(await added.json()).toMatchObject({ method: "passkey", recent: false });
  await page
    .getByRole("button", { name: "Cerrar sesión", exact: true })
    .last()
    .click();
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Entrar con passkey", exact: true })
    .click();
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
  const verified = await page.request.get("/api/verification");
  expect(await verified.json()).toMatchObject({
    method: "passkey",
    recent: true,
    reason: null,
  });
});
test("deleting a passkey asks for a passkey first", async ({ page }) => {
  await page.context().addCookies(await newSession(page.request));
  await addPasskey(page);
  await page.locator("[data-passkey] button").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAttribute("data-verification-method", "passkey");
  await expect(dialog).toHaveAttribute("data-verification-recent", "false");
  await dialog.locator("[data-confirm]").click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("[data-passkeys]")).toHaveAttribute(
    "data-passkeys",
    "0",
  );
});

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
  await expect.poll(() => reads, { timeout: 15_000 }).toBeGreaterThan(before + 2);
});

test("a read that never answers stops counting as live and is tried again", async ({
  page,
}) => {
  test.setTimeout(120_000);
  let reads = 0;
  let hang = false;
  await openPanel(page, "/", (_query, route) => {
    reads += 1;
    if (!hang) return route.fulfill({ json: overview() });
  });
  await expect(live(page)).toHaveAttribute("data-live", "true");
  hang = true;
  await expect(live(page)).toHaveAttribute("data-live", "false", {
    timeout: 30_000,
  });
  hang = false;
  const before = reads;
  await expect(live(page)).toHaveAttribute("data-live", "true", {
    timeout: 15_000,
  });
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
  await expect(error).toBeVisible({ timeout: 10_000 });
  // Neither the page nor the error of parsing it.
  await expect(error).not.toContainText(/<|JSON/);
  down = false;
  await expect(error).toHaveCount(0, { timeout: 10_000 });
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
