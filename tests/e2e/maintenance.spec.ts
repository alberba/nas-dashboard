import { expect, test, type Cookie, type Page } from "@playwright/test";
import { requiresVerificationForAction } from "../../src/lib/sensitive-actions";
import { sharedSession } from "./login";

const containers = [
  ["jellyfin", "running", "Up 2 hours (healthy)", false],
  ["bazarr", "running", "Up 12 minutes (unhealthy)", false],
  ["tailscale", "running", "Up 3 days", true],
  ["sonarr", "exited", "Exited (137) 1 hour ago", false],
  ["wire", "exited", "Exited (0) 3 days ago", false],
].map(([name, state, status, isProtected]) => ({
  id: String(name).padEnd(64, "0"),
  name,
  image: `lscr.io/linuxserver/${name}:latest`,
  state,
  status,
  protected: isProtected,
  oneShot: name === "wire",
  exitCode: name === "wire" ? 0 : state === "exited" ? 137 : null,
  orphan: false,
  cpu: state === "running" ? 1.5 : null,
  memory: state === "running" ? 200_000_000 : null,
}));

const overview = {
  latest: {
    timestamp: Date.now(),
    hostname: "nas",
    cpu: 10,
    memory: { total: 8e9, used: 4e9 },
    network: { rx: 1000, tx: 1000 },
    io: { read: 0, write: 0 },
    uptime: 3600,
    disks: [],
    temperatures: [],
    containers,
  },
  lastAt: new Date().toISOString(),
  connected: true,
  interval: 5,
  alerts: [],
  watchPending: [],
  operations: [],
  history: [],
  settings: {
    cpu: 90,
    memory: 90,
    disk: 90,
    temperature: 70,
    sustainedSeconds: 300,
    expectedContainers: ["sonarr"],
    initialized: true,
  },
};

let session: Cookie[] = [];

// Every test mocks its own data: `test:e2e:parallel` may split this file.
test.describe.configure({ mode: "parallel" });
test.beforeAll(async ({ request }) => {
  session = await sharedSession(request);
});

async function signIn(page: Page) {
  await page.context().addCookies(session);
  await page.route("**/api/overview?*", (route) =>
    route.fulfill({ json: overview }),
  );
  await page.goto("/");
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
}

const rows = (page: Page) => page.locator("[data-container]");
const mainRows = (page: Page) =>
  page.locator("[data-container-table] [data-container]");
const stoppedSection = (page: Page) =>
  page.locator("[data-stopped-section]");
const stoppedRows = (page: Page) =>
  page.locator("[data-stopped-table] [data-container]");
const mainContainer = (page: Page, name: string) =>
  page.locator(`[data-container-table] [data-container="${name}"]`);
const stoppedContainer = (page: Page, name: string) =>
  page.locator(`[data-stopped-table] [data-container="${name}"]`);
const filter = (page: Page, id: string) =>
  page.locator(`[data-filter="${id}"]`);

test("maintenance status is reachable from the navigation and by URL", async ({
  page,
}) => {
  await signIn(page);
  const entry = page.locator('[data-nav="maintenance"]');
  await entry.click();
  await expect(entry).toHaveAttribute("aria-current", "page");
  const view = page.locator('[data-view="maintenance"]');
  await expect(view).toHaveAttribute("data-subview", "status");
  await expect(page).toHaveURL(/[?&]view=maintenance(&|$)/);
  await expect(page).toHaveURL(/[?&]tab=status(&|$)/);
  await expect(page.locator('[data-subview-link="status"]')).toHaveAttribute(
    "aria-current",
    "page",
  );

  await page.goto("/?view=containers");
  await expect(page.locator('[data-view="maintenance"]')).toHaveAttribute(
    "data-subview",
    "status",
  );
  await page.goto("/?view=maintenance&tab=status");
  await expect(page.locator('[data-view="maintenance"]')).toHaveAttribute(
    "data-subview",
    "status",
  );
  await expect(rows(page)).toHaveCount(containers.length);
});

test("container filters show their counts and narrow both sections", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/?view=maintenance&tab=status");
  const section = stoppedSection(page);
  await expect(filter(page, "all")).toHaveAttribute("aria-pressed", "true");
  await expect(filter(page, "all")).toHaveAttribute("data-count", "5");
  await expect(filter(page, "problems")).toHaveAttribute("data-count", "2");
  await expect(filter(page, "stopped")).toHaveAttribute("data-count", "2");

  await expect(section).not.toHaveAttribute("open", /.+/);
  await expect(section).toHaveAttribute("data-count", "2");
  await expect(section).toHaveAttribute("data-total", "2");
  await expect(mainRows(page)).toHaveCount(3);
  await expect(stoppedRows(page)).toHaveCount(2);
  for (const row of await mainRows(page).all())
    await expect(row).not.toHaveAttribute("data-state", "exited");
  await expect(mainRows(page)).toHaveCount(
    (await rows(page).count()) - (await stoppedRows(page).count()),
  );

  await filter(page, "problems").click();
  await expect(filter(page, "problems")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(filter(page, "all")).toHaveAttribute("aria-pressed", "false");
  await expect(mainRows(page)).toHaveCount(1);
  await expect(stoppedRows(page)).toHaveCount(1);
  await expect(mainRows(page).first()).toHaveAttribute(
    "data-container",
    "bazarr",
  );
  await expect(mainRows(page).first()).toHaveAttribute(
    "data-health",
    "unhealthy",
  );
  await expect(section).not.toHaveAttribute("open", /.+/);
  await expect(section).toHaveAttribute("data-count", "1");
  await expect(
    section.locator("[data-stopped-problems]"),
  ).toHaveAttribute("data-stopped-problems", "1");
  await expect(stoppedRows(page).first()).toHaveAttribute(
    "data-container",
    "sonarr",
  );

  await filter(page, "stopped").click();
  await expect(section).toHaveAttribute("open", "");
  await expect(mainRows(page)).toHaveCount(0);
  await expect(page.locator('[data-empty="active"]')).toBeVisible();
  await expect(stoppedRows(page)).toHaveCount(2);
  for (const row of await stoppedRows(page).all())
    await expect(row).toHaveAttribute("data-state", "exited");

  await filter(page, "all").click();
  await expect(mainRows(page)).toHaveCount(3);
  await expect(stoppedRows(page)).toHaveCount(2);
  await expect(rows(page)).toHaveCount(5);
});

test("container rows keep their actions and protected services stay locked", async ({
  page,
}) => {
  await signIn(page);
  await page.route("**/api/logs?*", (route) =>
    route.fulfill({
      json: {
        lines: [{ stream: "stdout", at: null, message: "done" }],
        cursor: null,
        truncated: false,
      },
    }),
  );
  await page.goto("/?view=maintenance&tab=status");
  const bazarr = page.locator('[data-container="bazarr"]');
  await expect(bazarr.locator('[data-action="restart"]')).toBeEnabled();
  await expect(bazarr.locator('[data-action="stop"]')).toBeEnabled();
  await expect(bazarr.locator('[data-action="start"]')).toHaveCount(0);
  const tailscale = page.locator('[data-container="tailscale"]');
  for (const button of await tailscale.locator("[data-action]").all())
    await expect(button).toBeDisabled();

  await stoppedSection(page).locator("summary").click();
  await expect(stoppedSection(page)).toHaveAttribute("open", "");
  const wire = page.locator('[data-container="wire"]');
  await expect(wire.locator('[data-tag="one-shot"]')).toBeVisible();
  await wire.locator("[data-logs-toggle]").click();
  await expect(page.locator('[data-logs][data-phase="ready"]')).toBeVisible();
  const sonarr = page.locator('[data-container="sonarr"]');
  await expect(sonarr.locator('[data-action="stop"]')).toHaveCount(0);
  await sonarr.locator('[data-action="start"]').click();
  await expect(page.locator("dialog[open]")).toBeVisible();
});

test("the stopped section starts collapsed and toggles with mouse and keyboard", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/?view=maintenance&tab=status");
  const section = stoppedSection(page);
  const summary = section.locator("summary");
  const wire = page.locator('[data-container="wire"]');
  await expect(section).toBeVisible();
  await expect(section).toHaveAttribute("data-count", "2");
  await expect(section).not.toHaveAttribute("open", /.+/);
  await expect(wire).toBeHidden();

  await summary.click();
  await expect(section).toHaveAttribute("open", "");
  await expect(wire).toBeVisible();
  await summary.click();
  await expect(section).not.toHaveAttribute("open", /.+/);
  await expect(wire).toBeHidden();

  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(section).toHaveAttribute("open", "");
  await expect(wire).toBeVisible();
  await page.keyboard.press("Space");
  await expect(section).not.toHaveAttribute("open", /.+/);
  await expect(wire).toBeHidden();
});

test("empty main and stopped sections stay explicit", async ({ page }) => {
  await signIn(page);
  let current = overview;
  await page.unroute("**/api/overview?*");
  await page.route("**/api/overview?*", (route) =>
    route.fulfill({ json: current }),
  );

  current = {
    ...overview,
    latest: {
      ...overview.latest,
      containers: overview.latest.containers.filter(
        (container) => container.state === "running",
      ),
    },
  };
  await page.goto("/?view=maintenance&tab=status");
  await expect(mainRows(page)).toHaveCount(3);
  await expect(page.locator('[data-empty="active"]')).toHaveCount(0);
  const section = stoppedSection(page);
  await expect(section).toHaveAttribute("data-count", "0");
  await section.locator("summary").click();
  await expect(page.locator('[data-empty="stopped"]')).toBeVisible();
  await filter(page, "stopped").click();
  await expect(section).toHaveAttribute("open", "");
  await expect(section).toHaveAttribute("data-count", "0");
  await expect(page.locator('[data-empty="active"]')).toBeVisible();
  await expect(page.locator('[data-empty="stopped"]')).toBeVisible();

  current = {
    ...overview,
    latest: {
      ...overview.latest,
      containers: overview.latest.containers.filter(
        (container) => container.state !== "running",
      ),
    },
  };
  await page.goto("/?view=maintenance&tab=status");
  await expect(mainRows(page)).toHaveCount(0);
  await expect(page.locator('[data-empty="active"]')).toBeVisible();
  await expect(stoppedSection(page)).toHaveAttribute("data-count", "2");
  await stoppedSection(page).locator("summary").click();
  await expect(stoppedRows(page)).toHaveCount(2);
  await expect(page.locator('[data-empty="stopped"]')).toHaveCount(0);
});

test("a container moves to the matching section on refresh without duplicating", async ({
  page,
}) => {
  await signIn(page);
  let running = false;
  const current = () => ({
    ...overview,
    latest: {
      ...overview.latest,
      containers: overview.latest.containers.map((container) =>
        container.name === "sonarr"
          ? {
              ...container,
              state: running ? "running" : "exited",
              status: running
                ? "Up 1 minute (healthy)"
                : "Exited (137) 1 hour ago",
            }
          : container,
      ),
    },
  });
  await page.unroute("**/api/overview?*");
  await page.route("**/api/overview?*", (route) =>
    route.fulfill({ json: current() }),
  );
  await page.clock.install();
  await page.goto("/?view=maintenance&tab=status");
  const section = stoppedSection(page);
  const sonarr = page.locator('[data-container="sonarr"]');
  await section.locator("summary").click();
  await expect(section).toHaveAttribute("open", "");
  await expect(stoppedContainer(page, "sonarr")).toBeVisible();
  await expect(mainContainer(page, "sonarr")).toHaveCount(0);
  await expect(sonarr).toHaveCount(1);
  await expect(section).toHaveAttribute("data-count", "2");

  running = true;
  await page.clock.fastForward(6000);
  await expect(mainContainer(page, "sonarr")).toBeVisible();
  await expect(stoppedContainer(page, "sonarr")).toHaveCount(0);
  await expect(sonarr).toHaveCount(1);
  await expect(section).toHaveAttribute("data-count", "1");

  running = false;
  await page.clock.fastForward(6000);
  await expect(stoppedContainer(page, "sonarr")).toBeVisible();
  await expect(mainContainer(page, "sonarr")).toHaveCount(0);
  await expect(sonarr).toHaveCount(1);
  await expect(section).toHaveAttribute("data-count", "2");
});

test("the stopped section follows the selected host", async ({ page }) => {
  await signIn(page);
  const hosts = [
    {
      id: "nas-home",
      name: "NAS-HOME",
      role: "instance",
      connected: true,
      lastAt: new Date().toISOString(),
    },
    {
      id: "apps",
      name: "Apps",
      role: "apps-server",
      connected: true,
      lastAt: new Date().toISOString(),
    },
  ];
  const seerr = {
    ...containers[0],
    id: "seerr".padEnd(64, "0"),
    name: "seerr",
    state: "running",
    status: "Up 2 hours (healthy)",
  };
  const orphan = {
    ...containers[3],
    id: "orphan-preview".padEnd(64, "0"),
    name: "orphan-preview",
    state: "exited",
    status: "Exited (255)",
  };
  const forHost = (id: string) => ({
    ...overview,
    host: { id, name: hosts.find((h) => h.id === id)!.name },
    hosts,
    latest: {
      ...overview.latest,
      containers: id === "apps" ? [seerr, orphan] : overview.latest.containers,
    },
    settings: { ...overview.settings, expectedContainers: [] },
  });
  await page.unroute("**/api/overview?*");
  await page.route("**/api/hosts", (route) =>
    route.fulfill({ json: { default: "nas-home", hosts } }),
  );
  await page.route("**/api/overview?*", (route) => {
    const id =
      new URL(route.request().url()).searchParams.get("host") ?? "nas-home";
    return route.fulfill({ json: forHost(id) });
  });
  await page.goto("/?view=maintenance&tab=status");
  const section = stoppedSection(page);
  await expect(section).toHaveAttribute("data-count", "2");
  await expect(mainRows(page)).toHaveCount(3);
  await section.locator("summary").click();
  await expect(stoppedRows(page)).toHaveCount(2);

  await page.locator('[data-host-option="apps"]').click();
  await expect(mainContainer(page, "seerr")).toBeVisible();
  await expect(page.locator('[data-container="sonarr"]')).toHaveCount(0);
  await expect(section).toHaveAttribute("data-count", "1");
  await expect(mainRows(page)).toHaveCount(1);
  await expect(stoppedRows(page)).toHaveCount(1);
  await section.locator("summary").click();
  await expect(stoppedContainer(page, "orphan-preview")).toBeVisible();

  await page.locator('[data-host-option="nas-home"]').click();
  await expect(mainContainer(page, "jellyfin")).toBeVisible();
  await expect(page.locator('[data-container="seerr"]')).toHaveCount(0);
  await expect(section).toHaveAttribute("data-count", "2");
  await expect(mainRows(page)).toHaveCount(3);
  await section.locator("summary").click();
  await expect(stoppedRows(page)).toHaveCount(2);
});

test("an absent name is pending for its host without Docker actions", async ({
  page,
}) => {
  await signIn(page);
  const hosts = [
    {
      id: "nas-home",
      name: "NAS-HOME",
      role: "instance",
      connected: true,
      lastAt: new Date().toISOString(),
    },
    {
      id: "apps",
      name: "Apps",
      role: "apps-server",
      connected: true,
      lastAt: new Date().toISOString(),
    },
  ];
  const absentSince = Math.floor(Date.now() / 1000) - 600;
  const pending = {
    name: "ghost",
    state: "pending" as const,
    absentSince,
    accreditedMs: 600_000,
    thresholdMs: 1_800_000,
  };
  await page.unroute("**/api/overview?*");
  await page.route("**/api/hosts", (route) =>
    route.fulfill({ json: { default: "nas-home", hosts } }),
  );
  await page.route("**/api/overview?*", (route) => {
    const id =
      new URL(route.request().url()).searchParams.get("host") ?? "nas-home";
    return route.fulfill({
      json: {
        ...overview,
        host: { id, name: hosts.find((host) => host.id === id)!.name },
        watchPending: id === "nas-home" ? [pending] : [],
      },
    });
  });
  await page.goto("/?view=maintenance&tab=status");
  const row = page.locator('[data-watch-row="ghost"]');
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("data-watch-state", "pending");
  await expect(row).toHaveAttribute("data-watch-since", String(absentSince));
  // A phone hides the other columns: the row itself has to carry their values.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(row.locator("[data-watch-label]")).toBeHidden();
  await expect(row.locator(".row-meta")).toBeVisible();
  await expect(row.locator(".row-meta")).toContainText("10");
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(row.locator("[data-action]")).toHaveCount(0);
  await expect(
    page.locator('[data-container="ghost"]'),
  ).toHaveCount(0);

  await page.locator('[data-host-option="apps"]').click();
  await expect(page.locator('[data-watch-row="ghost"]')).toHaveCount(0);
  await page.locator('[data-host-option="nas-home"]').click();
  await expect(page.locator('[data-watch-row="ghost"]')).toBeVisible();
});

test("on a phone the container table becomes compact rows without page scroll", async ({
  page,
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=maintenance&tab=status");
  await expect(rows(page)).toHaveCount(5);
  await expect(page.locator("[data-container-table] thead")).toBeHidden();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  const row = page.locator('[data-container="bazarr"]');
  await row.scrollIntoViewIfNeeded();
  const box = await row.boundingBox();
  expect(box && box.x + box.width).toBeLessThanOrEqual(390);
  await expect(row.locator('[data-action="restart"]')).toBeInViewport();

  await expect(stoppedSection(page)).toBeVisible();
  await stoppedSection(page).locator("summary").click();
  await expect(stoppedSection(page)).toHaveAttribute("open", "");
  await expect(page.locator('[data-container="wire"]')).toBeVisible();
});

test("rebooting the NAS asks for the typed phrase and sends one action that carries its idempotency key", async ({
  page,
}) => {
  await signIn(page);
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
  const sent: { key: string | undefined; body: unknown }[] = [];
  await page.route("**/api/action*", async (route) => {
    sent.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    await route.fulfill({ json: { status: "pending" } });
  });
  await page.goto("/?view=maintenance&tab=status");
  await page.locator('[data-command="reboot"]').click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAttribute("data-verification-recent", "true");
  const confirm = dialog.locator("[data-confirm]");
  await expect(confirm).toBeDisabled();

  await dialog.locator("[data-typed-confirmation]").fill("REINICIAR NAS");
  await confirm.click();
  await expect(dialog).toHaveAttribute("data-phase", "pending");
  expect(sent).toHaveLength(1);
  expect(sent[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent[0].body).toMatchObject({ action: "reboot" });
});

test("container row actions open the passkey dialog exactly for the protected ones", async ({
  page,
}) => {
  await signIn(page);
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
  const sent: { key: string | undefined; body: unknown }[] = [];
  await page.route("**/api/action*", async (route) => {
    sent.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    await route.fulfill({ json: { ok: true, status: "success" } });
  });
  await page.goto("/?view=maintenance&tab=status");
  await stoppedSection(page).locator("summary").click();

  // The UI reads the same manifest as the server: stop and restart need the
  // passkey, start does not.
  const rowActions = [
    ["bazarr", "stop"],
    ["bazarr", "restart"],
    ["sonarr", "start"],
  ] as const;
  const protectedFlags = rowActions.map(([, action]) =>
    requiresVerificationForAction(action),
  );
  expect(protectedFlags).toContain(true);
  expect(protectedFlags).toContain(false);
  for (const [name, action] of rowActions) {
    const before = sent.length;
    await page
      .locator(`[data-container="${name}"] [data-action="${action}"]`)
      .click();
    if (requiresVerificationForAction(action)) {
      const dialog = page.locator("dialog[data-sensitive-action]");
      await expect(dialog).toBeVisible();
      expect(sent).toHaveLength(before);
      await dialog.locator("[data-confirm]").click();
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      expect(sent).toHaveLength(before + 1);
      expect(sent[before].key).toMatch(/^[0-9a-f-]{36}$/);
      expect(sent[before].body).toEqual({ action, id: name.padEnd(64, "0") });
    } else {
      const dialog = page.locator("dialog[data-sensitive-action]");
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute(
        "data-verification-required",
        "false",
      );
      expect(sent).toHaveLength(before);
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog[open]")).toHaveCount(0);
    }
  }
});

test("a container links to its page, shows its version and updates with warnings", async ({
  page,
}) => {
  await signIn(page);
  const jellyfinId = String("jellyfin").padEnd(64, "0");
  const snapshot = {
    timestamp: Math.floor(Date.now() / 1000),
    role: "instance",
    follower: {
      available: true,
      state: "idle",
      installed: {
        release: "v3.2.1",
        commit: "a".repeat(40),
        bootstrap: false,
        installedAt: new Date(Date.now() - 14_400_000).toISOString(),
      },
      pending: null,
      failed: null,
    },
    security: { pins: [], pending: null, review: [] },
    backup: { status: "ok", at: new Date(Date.now() - 3_600_000).toISOString() },
    disks: { available: false, devices: [] },
    containers: {
      available: true,
      items: [
        {
          id: jellyfinId,
          name: "jellyfin",
          image: "lscr.io/linuxserver/jellyfin:latest",
          version: "10.10.7",
          tag: "latest",
          url: "https://jellyfin.alberba.es",
          canUpdate: true,
          updateAvailable: true,
          checkedAt: Math.floor(Date.now() / 1000),
        },
      ],
    },
    units: [],
    failedUnits: { stack: [], other: [] },
    reboot: { available: true, required: false },
    docker: {
      available: true,
      images: { count: 1, size: 1e9, reclaimable: 0 },
      containers: { count: 1, size: 1e6 },
      volumes: { count: 0, size: 0 },
      buildCache: { count: 0, size: 0 },
      total: 1e9,
      reclaimable: 0,
    },
    degraded: [],
  };
  await page.route("**/api/maintenance*", (route) =>
    route.fulfill({
      json: {
        host: { id: "nas-home", name: "NAS-HOME", role: "instance" },
        snapshot,
      },
    }),
  );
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
  const sent: unknown[] = [];
  await page.route("**/api/action*", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true, status: "success" } });
  });

  await page.goto("/?view=maintenance&tab=status");
  const row = mainContainer(page, "jellyfin");
  await expect(row.locator("[data-container-link]")).toHaveAttribute(
    "href",
    "https://jellyfin.alberba.es",
  );
  await expect(row.locator("[data-container-version]")).toHaveAttribute(
    "data-container-version",
    "10.10.7",
  );
  await expect(page.locator('[data-container="tailscale"] [data-action="update"]')).toHaveCount(0);

  const update = row.locator('[data-action="update"]');
  await expect(update).toHaveAttribute("data-update-available", "");
  await update.click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAttribute("data-verification-recent", "true");
  await expect(dialog.locator('[data-consequence="warn"]')).toHaveCount(3);
  const confirm = dialog.locator("[data-confirm]");
  await expect(confirm).toBeDisabled();

  await dialog.locator('input[type="checkbox"]').check();
  await confirm.click();
  expect(sent).toEqual([{ action: "update-container", id: jellyfinId }]);
});

test("an uncertain update survives Docker recreating the container under a new id", async ({
  page,
}) => {
  await signIn(page);
  const ids = ["d".repeat(64), "e".repeat(64)];
  let id = ids[0];
  await page.unroute("**/api/overview?*");
  await page.route("**/api/overview?*", (route) =>
    route.fulfill({
      json: {
        ...overview,
        latest: {
          ...overview.latest,
          containers: [{ ...containers[0], id }],
        },
      },
    }),
  );
  await page.route("**/api/maintenance*", (route) =>
    route.fulfill({
      json: {
        host: { id: "nas-home", name: "NAS-HOME", role: "instance" },
        snapshot: {
          timestamp: Math.floor(Date.now() / 1000),
          role: "instance",
          follower: {
            available: true,
            state: "idle",
            installed: null,
            pending: null,
            failed: null,
          },
          security: { pins: [], pending: null, review: [] },
          backup: { status: "ok", at: null },
          disks: { available: false, devices: [] },
          containers: {
            available: true,
            items: ids.map((item) => ({
              id: item,
              name: "jellyfin",
              image: "jellyfin:latest",
              version: "1",
              tag: "latest",
              url: null,
              canUpdate: true,
              updateAvailable: true,
              checkedAt: 1,
            })),
          },
          units: [],
          failedUnits: { stack: [], other: [] },
          reboot: { available: true, required: false },
          docker: { available: false },
          degraded: [],
        },
      },
    }),
  );
  await page.route("**/api/verification", (route) =>
    route.fulfill({ json: { method: "passkey", recent: true, reason: null } }),
  );
  let answer = () => {};
  const gate = new Promise<void>((resolve) => (answer = resolve));
  let sent = 0;
  await page.route("**/api/action*", async (route) => {
    sent++;
    await gate;
    await route.fulfill({ status: 502, json: { error: "sin confirmar" } });
  });
  await page.goto("/?view=maintenance&tab=status");
  await mainContainer(page, "jellyfin").locator('[data-action="update"]').click();
  const dialog = page.locator("dialog[data-sensitive-action]");
  await dialog.locator('input[type="checkbox"]').check();
  await dialog.locator("[data-confirm]").click();
  await expect(dialog).toHaveAttribute("data-phase", "executing");

  id = ids[1];
  await expect(page.locator(`#container-${ids[1]}`)).toBeVisible({
    timeout: 15_000,
  });
  await expect(dialog).toHaveAttribute("data-phase", "executing");
  answer();
  await expect(dialog).toHaveAttribute("data-phase", "pending");
  await page.keyboard.press("Escape");
  const row = mainContainer(page, "jellyfin");
  await expect(row.locator("[data-update-pending]")).toBeVisible();
  await expect(row.locator('[data-action="update"]')).toHaveCount(0);
  expect(sent).toBe(1);
});
