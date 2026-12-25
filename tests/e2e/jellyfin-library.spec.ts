import { expect, test, type Cookie, type Locator, type Page } from "@playwright/test";
import type {
  JellyfinLibrary,
  JellyfinUnseen,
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

type Summary = Extract<JellyfinLibrary, { state: "ready" }>;
const unseen: JellyfinUnseen[] = Array.from({ length: 40 }, (_, i) => ({
  id: `unseen-${i}`,
  imageId: String(i % 10).repeat(32),
  kind: i % 3 ? "movie" : "series",
  title: `Un título bastante largo que no cabe en una línea del móvil ${i}`,
  bytes: (40 - i) * 1e9,
  addedAt: i === 1 ? null : new Date(Date.now() - i * 20 * 86_400_000).toISOString(),
}));
const summary: Summary = {
  state: "ready",
  takenAt: "2026-12-20T04:00:00.000Z",
  stale: false,
  totalBytes: 7.3e12,
  addedWeekBytes: 181e9,
  quality: [
    { label: "4K", bytes: 3.9e12 },
    { label: "1080p", bytes: 2.5e12 },
    { label: "720p", bytes: 0.8e12 },
    { label: "480p", bytes: 0.09e12 },
    { label: "Otros", bytes: 0.01e12 },
  ],
  codec: [
    { label: "HEVC", bytes: 5e12 },
    { label: "H.264", bytes: 2.3e12 },
  ],
  kind: [{ label: "Películas", bytes: 7.3e12 }],
  movies: 612,
  series: 84,
  episodes: 3908,
  unseenBytes: 820e9,
  unseen,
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
  await page.route(/\/api\/(maintenance|events|home)(?:\?.*)?$/, (r) =>
    r.fulfill({ status: 503, json: { error: "offline" } }),
  );
  await page.route("**/api/jellyfin/image?*", (r) =>
    r.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="#456"/></svg>',
    }),
  );
  await page.route("**/api/jellyfin/sessions", (r) =>
    r.fulfill({
      json: { state: "ready", at: new Date().toISOString(), sessions: [] },
    }),
  );
  await page.route("**/api/jellyfin/additions", (r) =>
    r.fulfill({ json: { state: "ready", items: [] } }),
  );
  await page.route(/\/api\/jellyfin\/(usage|incoming|errors)$/, (r) =>
    r.fulfill({ status: 503, json: { error: "offline" } }),
  );
  await serve(page, summary);
});

const serve = (page: Page, json: JellyfinLibrary) =>
  page.route("**/api/jellyfin/library", (r) => r.fulfill({ json }));
const library = (page: Page) => page.locator('[data-block="library"]');
const unseenBlock = (page: Page) => page.locator('[data-block="unseen"]');
const rows = (block: Locator) => block.getByRole("listitem");

test("the split of the library follows the chosen view", async ({ page }) => {
  await page.goto("/?view=jellyfin");
  const block = library(page);
  const pieces = block.locator("[data-shares-bar] > li");
  const names = () =>
    pieces.evaluateAll((items) =>
      items.map((item) => item.getAttribute("data-share")),
    );
  await expect(pieces).toHaveCount(5);
  expect(await names()).toEqual(summary.quality.map(({ label }) => label));

  const options = block.getByRole("group").getByRole("button");
  await options.nth(1).press("Enter");
  await expect(options.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(pieces).toHaveCount(2);
  expect(await names()).toEqual(["HEVC", "H.264"]);
  await options.nth(2).click();
  await expect(pieces).toHaveCount(1);
});

for (const width of [1440, 1000, 390])
  test(`every piece of the bar has its name in view at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?view=jellyfin");
    const block = library(page);
    await expect(block.locator("[data-shares-bar]")).toBeVisible();
    for (const { label } of summary.quality) {
      const inside = block.locator(
        `[data-shares-bar] [data-share="${label}"] > strong`,
      );
      const below = block.locator(
        `[data-shares-legend] [data-share="${label}"]`,
      );
      // In one place only, and never cut.
      expect(await inside.isVisible(), label).toBe(!(await below.isVisible()));
      if (await inside.isVisible())
        expect(
          await inside.evaluate(
            (name) =>
              name.parentElement!.scrollWidth - name.parentElement!.clientWidth,
          ),
          label,
        ).toBeLessThanOrEqual(0);
    }
    await expect(
      block.locator('[data-shares-legend] [data-share="Otros"]'),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });

test("the largest unseen titles lead to the whole list", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/?view=jellyfin");
  await expect(rows(unseenBlock(page))).toHaveCount(3);
  await expect(rows(unseenBlock(page)).first()).toContainText(unseen[0].title);

  const all = unseenBlock(page).locator('[data-action="all-unseen"]');
  await all.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(rows(dialog)).toHaveCount(unseen.length);
  const last = rows(dialog).last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(last).toContainText(unseen.at(-1)!.title);
  // The way out stays on screen at the end of the list.
  await expect(dialog.getByRole("button", { name: "Cerrar" })).toBeInViewport();
  expect(
    await dialog.evaluate((box) => box.scrollWidth - box.clientWidth),
  ).toBeLessThanOrEqual(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(all).toBeFocused();
  await all.click();
  await dialog.getByRole("button", { name: "Cerrar" }).click();
  await expect(dialog).toHaveCount(0);
});

test("a short unseen list has nothing else to open", async ({ page }) => {
  await serve(page, { ...summary, unseen: unseen.slice(0, 3) });
  await page.goto("/?view=jellyfin");
  await expect(rows(unseenBlock(page))).toHaveCount(3);
  await expect(page.locator('[data-action="all-unseen"]')).toHaveCount(0);
});

test("an old summary says its date in both blocks", async ({ page }) => {
  await serve(page, { ...summary, stale: true });
  await page.goto("/?view=jellyfin");
  for (const block of [library(page), unseenBlock(page)])
    await expect(block.locator("[data-stale]")).toHaveAttribute(
      "data-stale",
      summary.takenAt,
    );
  await expect(rows(unseenBlock(page))).toHaveCount(3);

  await serve(page, summary);
  await page.reload();
  await expect(rows(unseenBlock(page))).toHaveCount(3);
  await expect(page.locator("[data-stale]")).toHaveCount(0);
});

test("a summary not calculated yet is not an empty library", async ({
  page,
}) => {
  await serve(page, { state: "pending" });
  await page.goto("/?view=jellyfin");
  for (const block of [library(page), unseenBlock(page)])
    await expect(block.locator("[data-summary]")).toHaveAttribute(
      "data-summary",
      "pending",
    );
  await expect(
    page.locator("[data-library-empty], [data-unseen-empty], [data-shares-bar]"),
  ).toHaveCount(0);
});

test("an empty library and nothing unseen are said", async ({ page }) => {
  await serve(page, {
    ...summary,
    totalBytes: 0,
    addedWeekBytes: 0,
    quality: [],
    codec: [],
    kind: [],
    movies: 0,
    series: 0,
    episodes: 0,
    unseenBytes: 0,
    unseen: [],
  });
  await page.goto("/?view=jellyfin");
  await expect(library(page).locator("[data-library-empty]")).toBeVisible();
  await expect(library(page).locator("[data-shares-bar]")).toHaveCount(0);
  await expect(unseenBlock(page).locator("[data-unseen-empty]")).toBeVisible();
  await expect(rows(unseenBlock(page))).toHaveCount(0);
});
