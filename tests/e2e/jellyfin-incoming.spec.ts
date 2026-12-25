import { expect, test, type Cookie, type Page } from "@playwright/test";
import type {
  JellyfinIncoming,
  JellyfinNow,
} from "../../src/lib/jellyfin/types";
import { sharedSession } from "./login";

const host = { id: "nas-home", name: "NAS-HOME", role: "instance" };
const jellyfinId = "a".repeat(64);
const overview = {
  host,
  hosts: [{ ...host, connected: true, lastAt: new Date().toISOString() }],
  connected: true,
  lastAt: new Date().toISOString(),
  interval: 5,
  openAlerts: 0,
  alerts: [],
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
    containers: [
      {
        id: jellyfinId,
        name: "jellyfin",
        image: "example/jellyfin",
        state: "running",
        status: "Up 2 hours",
        protected: false,
        cpu: 1,
        memory: 1e8,
      },
    ],
  },
};

const MINUTE = 60_000;
const DAY = 86_400_000;
const film: JellyfinIncoming["downloads"][number] = {
  id: "radarr:film",
  app: "radarr",
  imageId: "radarr.7",
  title: "El fantasma de la ópera",
  detail: null,
  progress: 0.62,
  remainingMs: 18 * MINUTE,
  problem: null,
  message: null,
};
const stalled: typeof film = {
  ...film,
  id: "sonarr-vo:stalled",
  app: "sonarr-vo",
  imageId: null,
  title: "Sherlock Holmes",
  detail: "T1 E7",
  remainingMs: null,
  problem: "stalled",
  message: "<b>The download is stalled</b> with no connections",
};
const incoming: JellyfinIncoming = {
  configured: ["seerr", "radarr", "radarr-vo", "sonarr", "sonarr-vo"],
  missing: [],
  downloads: [film, stalled],
  requests: [
    {
      id: "2",
      imageId: null,
      title: "Viaje a la Luna",
      user: "Marta",
      requestedAt: new Date().toISOString(),
    },
  ],
  releases: [
    {
      id: "sonarr:6",
      app: "sonarr",
      imageId: "sonarr.1",
      title: "Flash Gordon",
      detail: "T1 E6",
      at: new Date(Date.now() + DAY).toISOString(),
    },
  ],
};

let cookies: Cookie[] = [];
test.beforeAll(async ({ request }) => {
  cookies = await sharedSession(request);
});

test.beforeEach(async ({ page }) => {
  await page.context().addCookies(cookies);
  await page.route("**/api/hosts", (r) =>
    r.fulfill({ json: { default: host.id, hosts: overview.hosts } }),
  );
  await page.route("**/api/overview?*", (r) => r.fulfill({ json: overview }));
  await page.route(/\/api\/(maintenance|events|home|jellyfin\/(?:usage|library))(?:\?.*)?$/, (r) =>
    r.fulfill({ status: 503, json: { error: "offline" } }),
  );
  await page.route("**/api/jellyfin/additions", (r) =>
    r.fulfill({ json: { state: "ready", items: [] } }),
  );
  await page.route("**/api/jellyfin/errors", (r) =>
    r.fulfill({
      json: { state: "ready", tasks: [], access: null, plugins: [] },
    }),
  );
  await page.route("**/api/jellyfin/incoming-image?*", (r) =>
    r.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"/>',
    }),
  );
  await page.route("**/api/jellyfin/sessions", (r) =>
    r.fulfill({
      json: {
        state: "ready",
        at: new Date().toISOString(),
        sessions: [],
      } satisfies JellyfinNow,
    }),
  );
});

const serve = (page: Page, json: JellyfinIncoming) =>
  page.route("**/api/jellyfin/incoming", (r) => r.fulfill({ json }));
const block = (page: Page) => page.locator('[data-block="incoming"]');
const list = (page: Page) => page.locator("[data-incoming]");
const rows = (page: Page) => list(page).getByRole("listitem");
const link = (page: Page) => page.locator("[data-incoming-app]");

test("each choice shows its list and links to its app", async ({ page }) => {
  await serve(page, incoming);
  await page.goto("/?view=jellyfin");
  const choices = block(page).getByRole("group").getByRole("button");
  await expect(choices).toHaveCount(3);
  for (const [index, id, count, app, address] of [
    [0, "downloads", 2, "qbittorrent", /^https:\/\/qbittorrent\./],
    [1, "requests", 1, "seerr", /^https:\/\/request\./],
    [2, "releases", 1, "sonarr", /^https:\/\/sonares\./],
  ] as const) {
    await choices.nth(index).click();
    await expect(choices.nth(index)).toHaveAttribute("aria-pressed", "true");
    await expect(list(page)).toHaveAttribute("data-incoming", id);
    await expect(rows(page)).toHaveCount(count);
    await expect(link(page)).toHaveAttribute("data-incoming-app", app);
    await expect(link(page)).toHaveAttribute("href", address);
  }
});

test("a stalled or failed download goes first with its message as text", async ({
  page,
}) => {
  await serve(page, {
    ...incoming,
    downloads: [film, stalled, { ...stalled, id: "x", problem: "error" }],
  });
  await page.goto("/?view=jellyfin");
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(0).locator("[data-problem]")).toHaveAttribute(
    "data-problem",
    "stalled",
  );
  await expect(rows(page).nth(0).locator("[data-message]")).toHaveText(
    stalled.message!,
  );
  await expect(rows(page).nth(1).locator("[data-problem]")).toHaveAttribute(
    "data-problem",
    "error",
  );
  await expect(rows(page).nth(2).locator("[data-remaining]")).toBeVisible();
  await expect(rows(page).nth(2).locator("[data-problem]")).toHaveCount(0);
});

test("a long message is cut and can be read whole", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await serve(page, {
    ...incoming,
    downloads: [
      { ...stalled, message: "Una ruta y su archivo. ".repeat(20) },
      { ...stalled, id: "short", message: "Sin conexiones" },
    ],
  });
  await page.goto("/?view=jellyfin");
  const long = rows(page).nth(0);
  const message = long.locator("[data-message]");
  const more = long.getByRole("button");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(rows(page).nth(1).locator("[data-message]")).toBeVisible();
  await expect(rows(page).nth(1).getByRole("button")).toHaveCount(0);
  const cut = (await message.boundingBox())!.height;
  await more.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  expect((await message.boundingBox())!.height).toBeGreaterThan(cut * 2);
  expect(
    await message.evaluate((node) => node.scrollHeight - node.clientHeight),
  ).toBeLessThanOrEqual(1);
  await more.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  expect((await message.boundingBox())!.height).toBeCloseTo(cut, 0);
});

test("an app that does not answer is named and the rest is shown", async ({
  page,
}) => {
  await serve(page, {
    ...incoming,
    missing: ["seerr", "radarr-vo"],
    requests: [],
  });
  await page.goto("/?view=jellyfin");
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator("[data-missing]")).toHaveAttribute(
    "data-missing",
    "seerr radarr-vo",
  );
  // Unknown is not the same as empty.
  await block(page).getByRole("group").getByRole("button").nth(1).click();
  await expect(list(page)).toHaveAttribute("data-incoming", "requests");
  await expect(page.locator("[data-missing]")).toBeVisible();
  await expect(page.locator("[data-incoming-empty]")).toHaveCount(0);
});

test("without any app the block is not there", async ({ page }) => {
  await serve(page, {
    configured: [],
    missing: [],
    downloads: [],
    requests: [],
    releases: [],
  });
  const answered = page.waitForResponse("**/api/jellyfin/incoming");
  await page.goto("/?view=jellyfin");
  await answered;
  await expect(page.locator('[data-block="now"]')).toBeVisible();
  await expect(block(page)).toHaveCount(0);
});

test("only what the configured apps can fill is offered", async ({ page }) => {
  await serve(page, {
    ...incoming,
    configured: ["radarr-vo"],
    downloads: [],
    requests: [],
    releases: [],
  });
  await page.goto("/?view=jellyfin");
  await expect(page.locator("[data-incoming-empty]")).toBeVisible();
  const choices = block(page).getByRole("group").getByRole("button");
  await expect(choices).toHaveCount(2);
  await choices.nth(1).click();
  await expect(link(page)).toHaveAttribute("data-incoming-app", "radarr-vo");
});

test("a failed read is said", async ({ page }) => {
  await page.route("**/api/jellyfin/incoming", (r) =>
    r.fulfill({ status: 500, json: { error: "x" } }),
  );
  await page.goto("/?view=jellyfin");
  await expect(page.locator("[data-incoming-failed]")).toBeVisible();
});

for (const width of [1440, 1000, 390])
  test(`a long list unfolds without sideways scroll at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await serve(page, {
      ...incoming,
      missing: ["radarr-vo", "sonarr-vo"],
      downloads: Array.from({ length: 12 }, (_, i) => ({
        ...stalled,
        id: `download-${i}`,
        title: "Un título larguísimo que no cabe en una sola línea del bloque",
        message: "ruta/sin/espacios/".repeat(12),
      })),
    });
    await page.goto("/?view=jellyfin");
    const more = page.locator("[data-incoming-all]");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(rows(page)).toHaveCount(5);
    await more.press("Enter");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(rows(page)).toHaveCount(12);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });

for (const width of [390, 360, 320])
  test(`the choices with three-figure counts fit the panel at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const many = <T extends { id: string }>(item: T) =>
      Array.from({ length: 888 }, (_, i) => ({ ...item, id: `${i}` }));
    await serve(page, {
      ...incoming,
      downloads: many(film),
      requests: many(incoming.requests[0]),
      releases: many(incoming.releases[0]),
    });
    await page.goto("/?view=jellyfin");
    const group = block(page).getByRole("group");
    await expect(group.getByRole("button")).toHaveCount(3);
    const panel = (await block(page).boundingBox())!;
    for (const control of [group, ...(await group.getByRole("button").all())]) {
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(panel.x);
      expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
      expect(
        await control.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(0);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });
