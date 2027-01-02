import { expect, test, type Cookie, type Page } from "@playwright/test";
import { sharedSession } from "./login";

type HostFixture = {
  id: string;
  name: string;
  role: "instance" | "apps-server";
  connected: boolean;
  containers: string[];
  alerts?: Record<string, unknown>[];
};

const nas: HostFixture = {
  id: "nas-home",
  name: "NAS-HOME",
  role: "instance",
  connected: true,
  containers: ["jellyfin", "sonarr", "radarr"],
};
const apps: HostFixture = {
  id: "apps",
  name: "Apps",
  role: "apps-server",
  connected: true,
  containers: ["seerr"],
};

function status(host: HostFixture) {
  return {
    id: host.id,
    name: host.name,
    role: host.role,
    connected: host.connected,
    lastAt: host.connected ? new Date().toISOString() : null,
  };
}

function overviewFor(host: HostFixture, all: HostFixture[]) {
  return {
    host: { id: host.id, name: host.name, role: host.role },
    hosts: all.map(status),
    latest: {
      timestamp: Date.now(),
      hostname: host.id,
      cpu: 10,
      memory: { total: 8e9, used: 4e9 },
      network: { rx: 1000, tx: 1000 },
      io: { read: 0, write: 0 },
      uptime: 3600,
      disks: [],
      temperatures: [],
      containers: host.containers.map((name) => ({
        id: name.padEnd(64, "0"),
        name,
        image: `example/${name}:latest`,
        state: "running",
        status: "Up 2 hours (healthy)",
        protected: false,
        cpu: 1.5,
        memory: 200_000_000,
      })),
    },
    lastAt: host.connected ? new Date().toISOString() : null,
    connected: host.connected,
    interval: 5,
    alerts: host.alerts ?? [],
    openAlerts: host.alerts?.length ?? 0,
    operations: [],
    history: [],
    settings: {
      cpu: 90,
      memory: 90,
      disk: 90,
      temperature: 70,
      sustainedSeconds: 300,
      expectedContainers: [],
      initialized: true,
    },
  };
}

/**
 * Serves /api/hosts and /api/overview from fixtures. The overview follows the
 * `host` query parameter like the hub API: no parameter means the primary
 * host, an unknown one answers 404.
 */
async function serveHosts(
  page: Page,
  all: HostFixture[],
  delay: (host: string) => number = () => 0,
) {
  await page.route("**/api/hosts", (route) =>
    route.fulfill({ json: { default: all[0].id, hosts: all.map(status) } }),
  );
  await page.route("**/api/overview?*", async (route) => {
    const requested = new URL(route.request().url()).searchParams.get("host");
    const host = requested
      ? all.find((entry) => entry.id === requested)
      : all[0];
    if (!host)
      return route.fulfill({
        status: 404,
        json: { error: "Host no configurado" },
      });
    const wait = delay(host.id);
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    await route.fulfill({ json: overviewFor(host, all) }).catch(() => {});
  });
}

let session: Cookie[] = [];

// Every test mocks its own data: `test:e2e:parallel` may split this file.
test.describe.configure({ mode: "parallel" });
test.beforeAll(async ({ request }) => {
  session = await sharedSession(request);
});

async function open(page: Page, path: string, all: HostFixture[]) {
  await page.context().addCookies(session);
  await serveHosts(page, all);
  await page.goto(path);
}

const content = (page: Page) => page.locator(".page-content");
const option = (page: Page, id: string) =>
  page.locator(`[data-host-option="${id}"]`);
const container = (page: Page, name: string) =>
  page.locator(`[data-container="${name}"]`);

test("choosing a host in maintenance shows that host and keeps it in the URL", async ({
  page,
}) => {
  await open(page, "/?view=maintenance&tab=status", [nas, apps]);
  await expect(content(page)).toHaveAttribute("data-host", "nas-home");
  await expect(option(page, "nas-home")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(container(page, "jellyfin")).toBeVisible();

  await option(page, "apps").click();
  await expect(page).toHaveURL(/[?&]host=apps(&|$)/);
  await expect(page).toHaveURL(/[?&]view=maintenance(&|$)/);
  await expect(option(page, "apps")).toHaveAttribute("aria-pressed", "true");
  await expect(option(page, "nas-home")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(content(page)).toHaveAttribute("data-host", "apps");
  await expect(container(page, "seerr")).toBeVisible();
  await expect(container(page, "jellyfin")).toHaveCount(0);

  await page.reload();
  await expect(content(page)).toHaveAttribute("data-host", "apps");
  await expect(option(page, "apps")).toHaveAttribute("aria-pressed", "true");

  await page.locator('[data-nav="summary"]').click();
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
  await page.locator('[data-nav="maintenance"]').click();
  await expect(page).toHaveURL(/[?&]host=apps(&|$)/);
  await expect(content(page)).toHaveAttribute("data-host", "apps");
});

test("the sidebar lists every host with its own connection state", async ({
  page,
}) => {
  const offline = { ...apps, connected: false };
  await open(page, "/", [nas, offline]);
  const entry = (id: string) => page.locator(`[data-sidebar-host="${id}"]`);
  await expect(entry("nas-home")).toHaveAttribute("data-connected", "true");
  await expect(entry("apps")).toHaveAttribute("data-connected", "false");

  await entry("apps").click();
  await expect(page.locator('[data-view="maintenance"]')).toBeVisible();
  await expect(page).toHaveURL(/[?&]host=apps(&|$)/);
  await expect(entry("apps")).toHaveAttribute("aria-current", "true");
  await expect(entry("nas-home")).not.toHaveAttribute("aria-current", /.+/);
});

test("mutating controls follow the selected host's connection", async ({
  page,
}) => {
  const offline = { ...apps, connected: false };
  await open(page, "/?view=maintenance&tab=status&host=apps", [nas, offline]);
  await expect(content(page)).toHaveAttribute("data-host", "apps");
  await expect(page.locator("[data-live]")).toHaveAttribute(
    "data-live",
    "false",
  );
  await expect(container(page, "seerr").locator("[data-action]")).toHaveCount(
    2,
  );
  for (const button of await container(page, "seerr")
    .locator("[data-action]")
    .all())
    await expect(button).toBeDisabled();
  await expect(page.locator('[data-command="reboot"]')).toBeDisabled();

  await option(page, "nas-home").click();
  await expect(content(page)).toHaveAttribute("data-host", "nas-home");
  await expect(page.locator("[data-live]")).toHaveAttribute(
    "data-live",
    "true",
  );
  await expect(
    container(page, "jellyfin").locator('[data-action="restart"]'),
  ).toBeEnabled();
});

test("actions are sent to the selected host", async ({ page }) => {
  await open(page, "/?view=maintenance&tab=status&host=apps", [nas, apps]);
  const sent: string[] = [];
  await page.route("**/api/action*", (route) => {
    sent.push(route.request().url());
    return route.fulfill({ json: { status: "success" } });
  });
  await page.route("**/api/verification", (route) =>
    route.fulfill({
      json: {
        method: "passkey",
        recent: true,
        reason: null,
        verifiedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        ttlSeconds: 300,
      },
    }),
  );
  await container(page, "seerr").locator('[data-action="restart"]').click();
  // Restart is protected: the endpoint, host included, is fixed when the dialog opens.
  const dialog = page.locator("dialog[data-sensitive-action]");
  await expect(dialog).toBeVisible();
  expect(sent).toHaveLength(0);
  await dialog.locator("[data-confirm]").click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(new URL(sent[0]).searchParams.get("host")).toBe("apps");
});

test("a late answer from the previous host never replaces the selected one", async ({
  page,
}) => {
  await page.context().addCookies(session);
  await serveHosts(page, [nas, apps], (host) =>
    host === "nas-home" ? 1500 : 0,
  );
  await page.goto("/?view=maintenance&tab=status");
  await option(page, "apps").click();
  await expect(content(page)).toHaveAttribute("data-host", "apps");
  await page.waitForTimeout(2000);
  await expect(content(page)).toHaveAttribute("data-host", "apps");
  await expect(container(page, "seerr")).toBeVisible();
  await expect(container(page, "jellyfin")).toHaveCount(0);
});

test("an unknown host in the URL falls back to the primary host", async ({
  page,
}) => {
  await open(page, "/?view=maintenance&tab=status&host=ghost", [nas, apps]);
  await expect(content(page)).toHaveAttribute("data-host", "nas-home");
  await expect(page).not.toHaveURL(/host=ghost/);
  await expect(option(page, "nas-home")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("with a single host maintenance has no host selector", async ({
  page,
}) => {
  await open(page, "/?view=maintenance&tab=status", [nas]);
  await expect(content(page)).toHaveAttribute("data-host", "nas-home");
  await expect(container(page, "jellyfin")).toBeVisible();
  await expect(page.locator("[data-host-option]")).toHaveCount(0);
  await expect(page.locator("[data-sidebar-host]")).toHaveCount(1);
});

test("only an instance host can be rebooted", async ({ page }) => {
  await open(page, "/?view=maintenance&tab=status&host=apps", [nas, apps]);
  let sent = 0;
  await page.route("**/api/action*", (route) => {
    sent += 1;
    return route.fulfill({ json: { status: "pending" } });
  });
  const reboot = page.locator('[data-command="reboot"]');
  await expect(reboot).toBeDisabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await option(page, "nas-home").click();
  await expect(content(page)).toHaveAttribute("data-host", "nas-home");
  await expect(reboot).toBeEnabled();
  await reboot.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-confirm]")).toBeDisabled();
  await dialog.locator("[data-typed-confirmation]").fill("REINICIAR NAS");
  await expect(dialog.locator("[data-confirm]")).toBeEnabled();
  expect(sent).toBe(0);
});

const incident = (id: number, hostId: string) => ({
  id,
  hostId,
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
  snooze: null,
  inventory: null,
  inhibitedBy: null,
  inhibitedReason: null,
  observationPending: false,
  inhibited: null,
});
const row = (page: Page, id: number) =>
  page.locator(`[data-incident="${id}"]`);
const bell = (page: Page) => page.locator(".notification-button");

test("Actividad shows the incidents of the host in the route and acts on it", async ({
  page,
}) => {
  await open(page, "/?view=maintenance&tab=status&host=apps", [
    { ...nas, alerts: [incident(1, "nas-home")] },
    { ...apps, alerts: [incident(7, "apps")] },
  ]);
  const sent: unknown[] = [];
  await page.route("**/api/incidents/7/acknowledge", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { incident: incident(7, "apps") } });
  });
  await expect(content(page)).toHaveAttribute("data-host", "apps");

  await bell(page).click();
  await expect(page.locator('[data-view="alerts"]')).toBeVisible();
  await expect(row(page, 7)).toBeVisible();
  await expect(row(page, 1)).toHaveCount(0);
  await row(page, 7).locator('[data-action="acknowledge"]').click();
  await expect.poll(() => sent).toEqual([{ host: "apps" }]);

  await option(page, "nas-home").click();
  await expect(page.locator('[data-view="alerts"]')).toBeVisible();
  await expect(page).toHaveURL(/[?&]host=nas-home(&|$)/);
  await expect(row(page, 1)).toBeVisible();
  await expect(row(page, 7)).toHaveCount(0);
});

test("Actividad is not called empty until the events of the host are read", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/events*", async (route) => {
    if (new URL(route.request().url()).searchParams.get("host") === "apps")
      return route.fulfill({ status: 503, json: { error: "offline" } });
    await held;
    await route.fulfill({ json: { events: [], degraded: [] } }).catch(() => {});
  });
  await open(page, "/?view=alerts", [nas, apps]);
  const timeline = page.locator('[data-timeline="0"]');
  const empty = timeline.locator("[data-empty]");
  const filter = (id: string) => timeline.locator(`[data-filter="${id}"]`);
  await expect(empty).toHaveAttribute("data-empty", "loading");
  // The actions of the hub do not depend on that read.
  await filter("action").click();
  await expect(empty).toHaveAttribute("data-empty", "none");
  await filter("system").click();
  await expect(empty).toHaveAttribute("data-empty", "loading");
  release();
  await expect(empty).toHaveAttribute("data-empty", "none");

  await option(page, "apps").click();
  await expect(content(page)).toHaveAttribute("data-host", "apps");
  await expect(timeline.getByRole("status")).toBeVisible();
  await expect(empty).toHaveCount(0);
});

test("after visiting another host, Inicio leads to the primary one", async ({
  page,
}) => {
  await open(page, "/?view=maintenance&tab=status&host=apps", [
    { ...nas, alerts: [incident(1, "nas-home")] },
    apps,
  ]);
  await expect(content(page)).toHaveAttribute("data-host", "apps");
  await page.locator('[data-nav="summary"]').click();
  await expect(content(page)).toHaveAttribute("data-host", "nas-home");
  await bell(page).click();
  await expect(row(page, 1)).toBeVisible();

  await page.goto("/?view=maintenance&tab=status&host=apps");
  await expect(content(page)).toHaveAttribute("data-host", "apps");
  await page.locator('[data-nav="summary"]').click();
  await expect(content(page)).toHaveAttribute("data-host", "nas-home");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("jellyfin");
  await page.locator(`[data-search-container="${"jellyfin".padEnd(64, "0")}"]`).click();
  await expect(page.locator('[data-view="maintenance"]')).toBeVisible();
  await expect(content(page)).toHaveAttribute("data-host", "nas-home");
  await expect(container(page, "jellyfin")).toBeVisible();
});

test("a link to an incident of an unknown host keeps the link and says it is missing", async ({
  page,
}) => {
  await page.route("**/api/incidents/5?*", (route) =>
    route.fulfill({ status: 404, json: { error: "Host no configurado" } }),
  );
  await open(page, "/?view=alerts&host=ghost&incident=5", [nas, apps]);
  await expect(page.locator('[data-incident-missing="5"]')).toHaveAttribute(
    "data-incident-host",
    "ghost",
  );
  await expect(page).toHaveURL(/host=ghost/);
});

test("a linked incident that cannot be read is reported and read again", async ({
  page,
}) => {
  await page.clock.install();
  let fail = true;
  await page.route("**/api/incidents/7?*", (route) =>
    fail
      ? route.fulfill({ status: 500, json: { error: "x" } })
      : route.fulfill({ json: { incident: incident(7, "apps") } }),
  );
  await open(page, "/?view=alerts&host=apps&incident=7", [nas, apps]);
  const failure = page.locator('[data-incident-error="7"]');
  await expect(failure).toBeVisible();
  // Not read is not the same as none.
  await expect(page.locator('[data-view="alerts"]')).toBeVisible();
  await expect(page.locator('[data-incidents="none"]')).toHaveCount(0);
  fail = false;
  await page.clock.runFor(5_000);
  await expect(row(page, 7)).toBeVisible();
  await expect(failure).toHaveCount(0);

  await open(page, "/?view=alerts&host=apps", [nas, apps]);
  await expect(page.locator('[data-incidents="none"]')).toBeVisible();
});
