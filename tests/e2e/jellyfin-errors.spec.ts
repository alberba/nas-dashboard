import { expect, test, type Cookie, type Page } from "@playwright/test";
import type {
  JellyfinErrors,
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

const none: JellyfinErrors = {
  state: "ready",
  tasks: [],
  access: null,
  plugins: [],
};
const failing = {
  state: "ready",
  tasks: [
    {
      id: "scan",
      name: "Escanear la biblioteca",
      at: new Date().toISOString(),
      message: "<img src=x> Could not find a part of the path",
    },
  ],
  access: {
    count: 6,
    lastAt: new Date().toISOString(),
    accounts: [
      { name: "lucia", count: 5, locked: true },
      { name: "admin", count: 1, locked: false },
    ],
  },
  plugins: [
    { id: "9", name: "Trakt", at: new Date().toISOString(), message: null },
  ],
} satisfies JellyfinErrors;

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
  await page.route("**/api/jellyfin/incoming", (r) =>
    r.fulfill({
      json: {
        configured: [],
        missing: [],
        downloads: [],
        requests: [],
        releases: [],
      },
    }),
  );
  await playing(page, {
    state: "ready",
    at: new Date().toISOString(),
    sessions: [],
  });
});

const playing = (page: Page, json: JellyfinNow) =>
  page.route("**/api/jellyfin/sessions", (r) => r.fulfill({ json }));
const serve = (page: Page, json: JellyfinErrors) =>
  page.route("**/api/jellyfin/errors", (r) => r.fulfill({ json }));
const block = (page: Page) => page.locator('[data-block="errors"]');
const error = (page: Page, kind: string) =>
  page.locator(`[data-jellyfin-error="${kind}"]`);
const unread = (page: Page) => page.locator("[data-errors-unread]");

test("each error unfolds its message as text", async ({ page }) => {
  await serve(page, failing);
  await page.goto("/?view=jellyfin");
  await expect(page.locator("[data-jellyfin-error]")).toHaveCount(3);
  expect(
    await page
      .locator("[data-block]")
      .evaluateAll((all) => all.map((one) => one.getAttribute("data-block")))
      .then((all) =>
        all.filter((id) => ["now", "errors", "additions"].includes(id!)),
      ),
  ).toEqual(["now", "errors", "additions"]);

  const task = error(page, "task").getByRole("button");
  const message = error(page, "task").getByText(failing.tasks[0].message);
  await expect(task).toHaveAttribute("aria-expanded", "false");
  await expect(message).toBeHidden();
  await task.press("Enter");
  await expect(task).toHaveAttribute("aria-expanded", "true");
  await expect(message).toBeVisible();
  await task.click();
  await expect(message).toBeHidden();

  const accounts = error(page, "access").locator("[data-locked]");
  await expect(accounts.first()).toBeHidden();
  await error(page, "access").getByRole("button").click();
  await expect(accounts.first()).toBeVisible();
  await expect(accounts).toHaveCount(2);
  await expect(accounts.first()).toHaveAttribute("data-locked", "true");
});

test("the block leaves once the task ends well", async ({ page }) => {
  await page.clock.install();
  await serve(page, { ...failing, access: null, plugins: [] });
  await page.goto("/?view=jellyfin");
  await expect(error(page, "task")).toBeVisible();
  await serve(page, none);
  await page.clock.fastForward(70_000);
  await expect(block(page)).toHaveCount(0);
  await expect(page.locator('[data-block="now"]')).toBeVisible();
});

test("without errors there is no block", async ({ page }) => {
  await serve(page, none);
  const answered = page.waitForResponse("**/api/jellyfin/errors");
  await page.goto("/?view=jellyfin");
  await answered;
  await expect(page.locator("[data-idle]")).toBeVisible();
  await expect(block(page)).toHaveCount(0);
});

test("errors that cannot be read are said, and the known ones stay", async ({
  page,
}) => {
  await page.clock.install();
  await serve(page, { state: "unavailable" });
  await page.goto("/?view=jellyfin");
  await expect(unread(page)).toBeVisible();
  await serve(page, failing);
  await page.clock.runFor(6_000);
  await expect(error(page, "task")).toBeVisible();
  await expect(unread(page)).toHaveCount(0);

  await page.route("**/api/jellyfin/errors", (r) =>
    r.fulfill({ status: 500, json: { error: "x" } }),
  );
  await page.clock.fastForward(70_000);
  await expect(unread(page)).toBeVisible();
  await expect(error(page, "task")).toBeVisible();
});

test("Jellyfin down is said only once", async ({ page }) => {
  await playing(page, { state: "unavailable" });
  await serve(page, { state: "unavailable" });
  const answered = page.waitForResponse("**/api/jellyfin/errors");
  await page.goto("/?view=jellyfin");
  await answered;
  await expect(page.locator("[data-jellyfin-unavailable]")).toBeVisible();
  await expect(block(page)).toHaveCount(0);
});

for (const width of [1440, 1000, 390])
  test(`the messages do not scroll the page sideways at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await serve(page, {
      ...failing,
      tasks: [{ ...failing.tasks[0], message: "/data/media".repeat(60) }],
    });
    await page.goto("/?view=jellyfin");
    const row = error(page, "task").getByRole("button");
    await row.click();
    await expect(row).toHaveAttribute("aria-expanded", "true");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });
