import { expect, test, type Cookie, type Page } from "@playwright/test";
import type {
  JellyfinAddition,
  JellyfinAdditions,
  JellyfinNow,
  JellyfinSession,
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
const film: JellyfinSession = {
  id: "film",
  itemId: "1".repeat(32),
  imageId: "1".repeat(32),
  kind: "movie",
  title: "Metrópolis",
  episode: null,
  user: "Marta",
  device: "Tele del salón",
  deviceKind: "tv",
  paused: false,
  positionMs: 85 * MINUTE,
  runtimeMs: 150 * MINUTE,
  quality: "4K · HEVC",
  bitrate: 22e6,
  conversion: null,
};
const episode: JellyfinSession = {
  ...film,
  id: "episode",
  itemId: "2".repeat(32),
  imageId: null,
  kind: "series",
  title: "Flash Gordon",
  episode: { season: 1, number: 4, name: "Un nombre" },
  user: "Dani",
  device: "Móvil",
  deviceKind: "phone",
  positionMs: 8 * MINUTE,
  runtimeMs: 20 * MINUTE,
  quality: "1080p → 720p",
  bitrate: 4e6,
  conversion: {
    video: true,
    audio: false,
    reasons: ["Códec de vídeo no compatible"],
  },
};
/** 23:30 in Madrid: the film ends the next day, at 00:35. */
const ready = (...sessions: JellyfinSession[]): JellyfinNow => ({
  state: "ready",
  at: "2026-12-24T22:30:00.000Z",
  sessions,
});
const additions: JellyfinAddition[] = Array.from({ length: 12 }, (_, i) => ({
  id: `addition-${i}`,
  imageId: String(i % 10).repeat(32),
  kind: i === 1 ? "series" : "movie",
  title: `Un título bastante largo ${i}`,
  year: 1927,
  addedAt: new Date(Date.now() - i * 86_400_000).toISOString(),
  episodes: i === 1 ? 2 : 0,
  quality: "4K · HEVC",
  sizeBytes: 24e9,
}));

// Every test mocks its own data: `test:e2e:parallel` may split this file.
test.describe.configure({ mode: "parallel" });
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
  await serve(page, ready(film, episode));
  await page.route("**/api/jellyfin/additions", (r) =>
    r.fulfill({
      json: { state: "ready", items: additions } satisfies JellyfinAdditions,
    }),
  );
});

const serve = (page: Page, json: JellyfinNow) =>
  page.route("**/api/jellyfin/sessions", (r) => r.fulfill({ json }));
const view = (page: Page) => page.locator("[data-jellyfin]");
const session = (page: Page, id: string) =>
  page.locator(`[data-session="${id}"]`);

test("the section sits between resources and maintenance and is in the search", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("[data-search-toggle]")).toHaveAttribute(
    "data-shortcuts",
    "ready",
  );
  const order = await page
    .locator("[data-nav]")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-nav")));
  expect(order).toEqual(["summary", "resources", "jellyfin", "maintenance"]);

  await page.keyboard.press("Control+k");
  await page.keyboard.type("jelly");
  await page.locator('[data-search-view="jellyfin"]').click();
  await expect(page).toHaveURL(/view=jellyfin/);
  await expect(page.locator('[data-nav="jellyfin"]')).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator("[data-open-jellyfin]")).toHaveAttribute(
    "href",
    /^https:\/\/jellyfin\./,
  );
});

test("each playback shows when it ends in Madrid and its details", async ({
  page,
}) => {
  await page.goto("/?view=jellyfin");
  await expect(page.locator("[data-session]")).toHaveCount(2);
  await expect(session(page, "film").locator("[data-end]")).toHaveAttribute(
    "data-end",
    "00:35",
  );
  await expect(session(page, "film")).toHaveAttribute(
    "data-converting",
    "false",
  );
  await expect(session(page, "episode")).toHaveAttribute(
    "data-converting",
    "true",
  );

  const row = session(page, "episode").getByRole("button");
  const reason = session(page, "episode").getByText(
    episode.conversion!.reasons[0],
  );
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(reason).toBeHidden();
  await row.press("Enter");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(reason).toBeVisible();
  // A new read keeps the row open.
  await page.waitForResponse("**/api/jellyfin/sessions");
  await expect(row).toHaveAttribute("aria-expanded", "true");
});

test("a paused playback has no end time", async ({ page }) => {
  await serve(page, ready({ ...film, paused: true }));
  await page.goto("/?view=jellyfin");
  const row = session(page, "film");
  await expect(row).toHaveAttribute("data-paused", "true");
  await expect(row.locator("[data-remaining]")).toBeVisible();
  await expect(row.locator("[data-end]")).toHaveCount(0);
});

test("a live playback has neither remaining nor end time", async ({ page }) => {
  await serve(page, ready({ ...film, runtimeMs: null }));
  await page.goto("/?view=jellyfin");
  const row = session(page, "film");
  await expect(row).toBeVisible();
  await expect(row.locator("[data-remaining], [data-end]")).toHaveCount(0);
});

test("nobody watching is said", async ({ page }) => {
  await serve(page, ready());
  await page.goto("/?view=jellyfin");
  await expect(page.locator("[data-idle]")).toBeVisible();
  await expect(page.locator("[data-session]")).toHaveCount(0);
});

test("Jellyfin down gives its logs and keeps the rest of the page", async ({
  page,
}) => {
  await page.clock.install();
  await serve(page, { state: "unavailable" });
  await page.route("**/api/logs?*", (r) =>
    r.fulfill({
      json: { id: jellyfinId, lines: [], cursor: null, truncated: false },
    }),
  );
  await page.goto("/?view=jellyfin");
  const notice = page.locator("[data-jellyfin-unavailable]");
  await expect(notice).toBeVisible();
  await expect(page.locator('[data-block="now"]')).toHaveCount(0);
  await expect(page.locator("[data-addition]")).toHaveCount(additions.length);

  const request = page.waitForRequest("**/api/logs?*");
  await notice.locator('[data-action="logs"]').click();
  await expect(page.locator('[data-logs-dialog="jellyfin"]')).toBeVisible();
  expect((await request).url()).toContain(jellyfinId);
  await page.keyboard.press("Escape");

  await serve(page, ready(film));
  await page.clock.runFor(5_000);
  await expect(session(page, "film")).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("the logs stay open when Jellyfin comes back", async ({ page }) => {
  await page.clock.install();
  await serve(page, { state: "unavailable" });
  await page.route("**/api/logs?*", (r) =>
    r.fulfill({
      json: { id: jellyfinId, lines: [], cursor: null, truncated: false },
    }),
  );
  await page.goto("/?view=jellyfin");
  await page
    .locator('[data-jellyfin-unavailable] [data-action="logs"]')
    .click();
  const logs = page.locator('[data-logs-dialog="jellyfin"]');
  await expect(logs).toBeVisible();
  await serve(page, ready(film));
  await page.clock.runFor(5_000);
  await expect(view(page)).toHaveAttribute("data-jellyfin", "ready");
  await expect(logs).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(logs).toHaveCount(0);
});

test("a cover that failed is asked again when Jellyfin comes back", async ({
  page,
}) => {
  await page.clock.install();
  await serve(page, { state: "unavailable" });
  let down = true;
  await page.route("**/api/jellyfin/image?*", (r) =>
    down ? r.fulfill({ status: 404, json: { error: "x" } }) : r.fallback(),
  );
  await page.goto("/?view=jellyfin");
  const cover = page.locator('[data-addition="addition-0"] [data-poster]');
  await expect(view(page)).toHaveAttribute("data-jellyfin", "unavailable");
  await expect(cover).toHaveAttribute("data-poster", "empty");
  down = false;
  await serve(page, ready(film));
  await page.clock.runFor(5_000);
  await expect(cover).toHaveAttribute("data-poster", "image");
});

test("a long title leaves its episode in sight and is whole when open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await serve(
    page,
    ready({
      ...episode,
      title: "Las larguísimas aventuras de Flash Gordon en el planeta Mongo",
    }),
  );
  await page.goto("/?view=jellyfin");
  const row = session(page, "episode").getByRole("button");
  const title = row.locator("strong");
  const place = title.locator("[data-episode]");
  /** The episode ends inside the title, which is what gets cut. */
  const inside = async () => {
    const [outer, inner] = await Promise.all([
      title.boundingBox(),
      place.boundingBox(),
    ]);
    return (
      inner!.x + inner!.width <= outer!.x + outer!.width + 1 &&
      inner!.y + inner!.height <= outer!.y + outer!.height + 1
    );
  };
  await expect(place).toBeVisible();
  expect(await inside()).toBe(true);
  const closed = (await title.boundingBox())!.height;
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  expect((await title.boundingBox())!.height).toBeGreaterThan(closed * 1.5);
  expect(await inside()).toBe(true);
});

test("the last additions stay when Jellyfin goes down", async ({ page }) => {
  await page.clock.install();
  await page.goto("/?view=jellyfin");
  await expect(page.locator("[data-addition]")).toHaveCount(additions.length);
  await serve(page, { state: "unavailable" });
  let refused = 0;
  await page.route("**/api/jellyfin/additions", (r) => {
    refused++;
    return r.fulfill({ json: { state: "unavailable" } });
  });
  await page.clock.fastForward(6 * MINUTE);
  await expect.poll(() => refused).toBeGreaterThan(0);
  await expect(page.locator("[data-jellyfin-unavailable]")).toBeVisible();
  await expect(page.locator("[data-addition]")).toHaveCount(additions.length);
});

test("a slow answer leaves the block loading until it arrives", async ({
  page,
}) => {
  let answer = () => {};
  const waiting = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/jellyfin/sessions", async (r) => {
    await waiting;
    await r.fulfill({ json: ready(film) });
  });
  await page.goto("/?view=jellyfin");
  await expect(page.locator('[data-block="now"]')).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(page.locator("[data-addition]")).toHaveCount(additions.length);
  await expect(view(page)).toHaveAttribute("data-jellyfin", "loading");
  answer();
  await expect(session(page, "film")).toBeVisible();
  await expect(view(page)).toHaveAttribute("data-jellyfin", "ready");
});

test("playbacks are only read while the page is visible", async ({ page }) => {
  let reads = 0;
  await page.route("**/api/jellyfin/sessions", (r) => {
    reads++;
    return r.fulfill({ json: ready(film) });
  });
  await page.clock.install();
  await page.goto("/?view=jellyfin");
  await expect(session(page, "film")).toBeVisible();
  await page.clock.runFor(6_000);
  await expect.poll(() => reads).toBeGreaterThan(1);

  const show = (state: string) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => value,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  await show("hidden");
  const before = reads;
  await page.clock.runFor(120_000);
  expect(reads).toBe(before);
  await show("visible");
  await expect.poll(() => reads).toBeGreaterThan(before);
});

test("a cover opens its file and a missing one keeps its place", async ({
  page,
}) => {
  await page.route(`**/api/jellyfin/image?id=${"0".repeat(32)}`, (r) =>
    r.fulfill({ status: 404, json: { error: "x" } }),
  );
  await page.goto("/?view=jellyfin");
  const first = page.locator('[data-addition="addition-0"]');
  const second = page.locator('[data-addition="addition-1"]');
  await expect(first.locator("[data-poster]")).toHaveAttribute(
    "data-poster",
    "empty",
  );
  await expect(second.locator("[data-poster]")).toHaveAttribute(
    "data-poster",
    "image",
  );
  const heights = await Promise.all(
    [first, second].map(
      async (item) =>
        (await item.locator("[data-poster]").boundingBox())!.height,
    ),
  );
  expect(heights[0]).toBeCloseTo(heights[1], 0);

  const details = page.locator("[data-addition-details]");
  await first.press("Enter");
  await expect(details).toHaveAttribute("data-addition-details", "addition-0");
  await second.click();
  await expect(details).toHaveAttribute("data-addition-details", "addition-1");
  await second.click();
  await expect(second).toHaveAttribute("aria-expanded", "false");
  await expect(details).toHaveCount(0);
});

for (const width of [1440, 1000, 390])
  test(`the page does not scroll sideways at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?view=jellyfin");
    await session(page, "episode").getByRole("button").click();
    await page.locator('[data-addition="addition-0"]').click();
    await expect(page.locator("[data-addition-details]")).toBeVisible();
    // The last cover is reachable inside its own row.
    const last = page.locator(`[data-addition="addition-${additions.length - 1}"]`);
    await last.focus();
    await expect(last).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });
