import { expect, test, type Cookie, type Page } from "@playwright/test";
import type { JellyfinNow, JellyfinSession } from "../../src/lib/jellyfin/types";
import { sharedSession } from "./login";

const nas = { id: "nas-home", name: "NAS-HOME", role: "instance" };
const apps = { id: "apps", name: "Apps", role: "apps-server" };
const hosts = [nas, apps].map((host) => ({
  ...host,
  connected: true,
  lastAt: new Date().toISOString(),
}));
const idOf = (name: string) => name.padEnd(64, "0");

function overview(host: typeof nas, names: string[], state: string) {
  return {
    host,
    hosts,
    connected: true,
    lastAt: new Date().toISOString(),
    interval: 5,
    openAlerts: 0,
    alerts:
      host === nas
        ? [
            {
              id: 1,
              seq: 1,
              hostId: nas.id,
              key: "container:jellyfin",
              kind: "container",
              title: "Aviso",
              detail: "Detalle",
              severity: "critical",
              at: new Date(Date.now() - 600_000).toISOString(),
              resolvedAt: null,
              snoozedUntil: null,
              delivery: { channel: null, state: "none", reason: null },
            },
          ]
        : [],
    operations: [],
    history: [],
    settings: { expectedContainers: [], initialized: true },
    latest: {
      timestamp: Date.now(),
      hostname: host.id,
      cpu: 1,
      memory: { total: 8e9, used: 1e9 },
      network: { rx: 0, tx: 0 },
      io: { read: 0, write: 0 },
      uptime: 10,
      disks: [],
      temperatures: [],
      containers: names.map((name) => ({
        id: idOf(name),
        name,
        image: `example/${name}`,
        state,
        status: "Up 2 hours",
        protected: false,
        cpu: 1,
        memory: 1e8,
      })),
    },
  };
}

/** The agent says every container can be updated. */
const maintenance = {
  host: nas,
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
      items: ["jellyfin", "sonarr"].map((name) => ({
        id: idOf(name),
        name,
        image: `example/${name}`,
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
};

const MINUTE = 60_000;
const playback = (id: string, user: string): JellyfinSession => ({
  id,
  itemId: "1".repeat(32),
  imageId: null,
  kind: "movie",
  title: "Metrópolis",
  episode: null,
  user,
  device: "Tele del salón",
  deviceKind: "tv",
  paused: false,
  positionMs: 85 * MINUTE,
  runtimeMs: 150 * MINUTE,
  quality: null,
  bitrate: null,
  conversion: null,
});
const ready = (...sessions: JellyfinSession[]): JellyfinNow => ({
  state: "ready",
  at: new Date().toISOString(),
  sessions,
});

// Every test mocks its own data: `test:e2e:parallel` may split this file.
test.describe.configure({ mode: "parallel" });
let cookies: Cookie[] = [];
test.beforeAll(async ({ request }) => {
  cookies = await sharedSession(request);
});

/** Requests for what is being played, counted per test. */
let reads = 0;
test.beforeEach(async ({ page }) => {
  reads = 0;
  await page.context().addCookies(cookies);
  await page.route("**/api/hosts", (r) =>
    r.fulfill({ json: { default: nas.id, hosts } }),
  );
  await serveContainers(page, "running");
  await page.route(/\/api\/(events|home)(?:\?.*)?$/, (r) =>
    r.fulfill({ status: 503, json: { error: "offline" } }),
  );
  await page.route(/\/api\/maintenance(?:\?.*)?$/, (r) =>
    r.fulfill({ json: maintenance }),
  );
  await page.route("**/api/verification", (r) =>
    r.fulfill({ json: { method: "passkey", recent: true, reason: null } }),
  );
  await serve(page, ready(playback("a", "Marta"), playback("b", "Dani")));
});

const serveContainers = (page: Page, state: string) =>
  page.route("**/api/overview?*", (r) =>
    r.fulfill({
      json:
        new URL(r.request().url()).searchParams.get("host") === apps.id
          ? overview(apps, ["seerr"], state)
          : overview(nas, ["jellyfin", "sonarr"], state),
    }),
  );
const serve = (page: Page, json: unknown, status = 200) =>
  page.route("**/api/jellyfin/sessions", (r) => {
    reads++;
    return r.fulfill({ status, json });
  });

const dialog = (page: Page) => page.locator("[data-sensitive-action]");
const warning = (page: Page) =>
  dialog(page).locator("[data-playback-warning]");

async function openMaintenance(page: Page, action: string, name = "jellyfin") {
  await page.goto("/?view=maintenance&tab=status");
  await page
    .locator(`#container-${idOf(name)} [data-action="${action}"]`)
    .click();
}
async function openHandoff(
  page: Page,
  action: "restart" | "reboot",
  host: typeof nas,
  interruptsPlayback: boolean,
) {
  await page.route("**/api/telegram/intents/inspect", (r) =>
    r.fulfill({
      json: {
        state: "ready",
        action,
        verb: "Reiniciar",
        target: action === "reboot" ? host.id : "jellyfin",
        host,
        incident: { id: 1, resolved: false },
        requiresVerification: false,
        interruptsPlayback,
        expiresAt: new Date(Date.now() + 5 * MINUTE).toISOString(),
      },
    }),
  );
  await page.goto(`/?view=alerts&host=${host.id}#intent=${"A".repeat(43)}`);
}

const entries: Record<string, (page: Page) => Promise<void>> = {
  "restart from Inicio": async (page) => {
    await page.goto("/");
    await page.locator('[data-alert="1"] [data-action="more"]').click();
    await page.locator('[data-alert="1"] [data-action="restart"]').click();
  },
  "restart from Mantenimiento": (page) => openMaintenance(page, "restart"),
  "stop from Mantenimiento": (page) => openMaintenance(page, "stop"),
  "update from Mantenimiento": (page) => openMaintenance(page, "update"),
  "reboot of the NAS": async (page) => {
    await page.goto("/?view=maintenance&tab=status");
    await page.locator('[data-command="reboot"]').click();
  },
  "restart from Telegram": (page) => openHandoff(page, "restart", nas, true),
  "reboot from Telegram": (page) => openHandoff(page, "reboot", nas, true),
};
for (const [name, open] of Object.entries(entries))
  test(`${name} lists the playbacks it cuts`, async ({ page }) => {
    await open(page);
    await expect(warning(page)).toHaveAttribute(
      "data-playback-warning",
      "ready",
    );
    await expect(warning(page).locator("li")).toHaveCount(2);
    await expect(warning(page)).toHaveAttribute("data-people", "2");
  });

test("one person with two playbacks counts once", async ({ page }) => {
  await serve(page, ready(playback("a", "Marta"), playback("b", "Marta")));
  await openMaintenance(page, "restart");
  await expect(warning(page).locator("li")).toHaveCount(2);
  await expect(warning(page)).toHaveAttribute("data-people", "1");
});

for (const [width, height] of [
  [1440, 900],
  [390, 664],
])
  test(`many playbacks leave the buttons in sight at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await serve(
      page,
      ready(
        ...Array.from({ length: 8 }, (_, i) => playback(`p${i}`, `Persona ${i}`)),
      ),
    );
    await openMaintenance(page, "restart");
    await expect(warning(page).locator("li")).toHaveCount(8);
    await expect(dialog(page).locator("[data-confirm]")).toBeInViewport({
      ratio: 1,
    });
    // The keyboard reaches the last one through the scroll of the list.
    const last = warning(page).locator("li").last();
    await expect(last).not.toBeInViewport();
    await warning(page).getByRole("list").focus();
    await page.keyboard.press("End");
    await expect(last).toBeInViewport();
  });

test("nobody watching is said", async ({ page }) => {
  await serve(page, ready());
  await openMaintenance(page, "restart");
  await expect(warning(page)).toHaveAttribute("data-people", "0");
  await expect(warning(page).locator("li")).toHaveCount(0);
});

test("Jellyfin down is said and the action can be confirmed", async ({
  page,
}) => {
  await serve(page, { state: "unavailable" });
  await openMaintenance(page, "restart");
  await expect(warning(page)).toHaveAttribute(
    "data-playback-warning",
    "unavailable",
  );
  await expect(dialog(page).locator("[data-confirm]")).toBeEnabled();
});

test("without Jellyfin configured the dialog has no warning", async ({
  page,
}) => {
  await serve(page, { error: "No encontrado" }, 404);
  await openMaintenance(page, "restart");
  await expect.poll(() => reads).toBeGreaterThan(0);
  await expect(dialog(page)).toBeVisible();
  await expect(warning(page)).toHaveCount(0);
});

test("an answer that never comes is given up in a few seconds", async ({
  page,
}) => {
  await page.route("**/api/jellyfin/sessions", () => {});
  await openMaintenance(page, "restart");
  await expect(warning(page)).toHaveAttribute(
    "data-playback-warning",
    "loading",
  );
  await expect(warning(page)).toHaveAttribute(
    "data-playback-warning",
    "unavailable",
    { timeout: 8_000 },
  );
});

test("the answer is announced without moving the focus", async ({ page }) => {
  let answer = () => {};
  const waiting = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/jellyfin/sessions", async (r) => {
    await waiting;
    await r.fulfill({ json: ready(playback("a", "Marta")) });
  });
  await openMaintenance(page, "restart");
  await expect(warning(page)).toHaveAttribute("aria-live", "polite");
  await expect(warning(page)).toHaveAttribute(
    "data-playback-warning",
    "loading",
  );
  const confirm = dialog(page).locator("[data-confirm]");
  await expect(confirm).toBeEnabled();
  await confirm.focus();
  answer();
  await expect(warning(page).locator("li")).toHaveCount(1);
  await expect(confirm).toBeFocused();
});

test("the action can be confirmed while the answer is on its way", async ({
  page,
}) => {
  await page.route("**/api/jellyfin/sessions", () => {});
  const sent: unknown[] = [];
  await page.route(/\/api\/action(?:\?.*)?$/, (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill({ json: { ok: true } });
  });
  await openMaintenance(page, "restart");
  await expect(warning(page)).toHaveAttribute(
    "data-playback-warning",
    "loading",
  );
  await dialog(page).locator("[data-confirm]").click();
  await expect(dialog(page)).toHaveCount(0);
  expect(sent).toEqual([{ action: "restart", id: idOf("jellyfin") }]);
});

/** Nothing to warn about: the dialog is there and Jellyfin was not asked. */
async function expectNoWarning(page: Page) {
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).locator("[data-confirm]")).toBeVisible();
  await expect(warning(page)).toHaveCount(0);
  expect(reads).toBe(0);
}

test("a stopped jellyfin has nothing to cut", async ({ page }) => {
  await serveContainers(page, "exited");
  await page.goto("/?view=maintenance&tab=status");
  await page.locator('[data-command="reboot"]').click();
  await expectNoWarning(page);
  await page.keyboard.press("Escape");
  await page.locator("[data-stopped-summary]").click();
  await page
    .locator(`#container-${idOf("jellyfin")} [data-action="update"]`)
    .click();
  await expectNoWarning(page);
});

for (const action of ["restart", "stop", "update"])
  test(`${action} on another container does not warn`, async ({ page }) => {
    await openMaintenance(page, action, "sonarr");
    await expectNoWarning(page);
  });

test("the apps server does not warn", async ({ page }) => {
  await openHandoff(page, "reboot", apps, false);
  await expectNoWarning(page);
  await page.goto(`/?view=maintenance&tab=status&host=${apps.id}`);
  await page
    .locator(`#container-${idOf("seerr")} [data-action="restart"]`)
    .click();
  await expectNoWarning(page);
});
