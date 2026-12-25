import { expect, test, type Cookie, type Page } from "@playwright/test";
import type { JellyfinUsage } from "../../src/lib/jellyfin/types";
import { sharedSession } from "./login";

const host = { id: "nas-home", name: "NAS-HOME", role: "instance" };
const hosts = [{ ...host, connected: true, lastAt: new Date().toISOString() }];
const overview = {
  host,
  hosts,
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
    containers: [],
  },
};

const DAY = 86_400_000;
/** Ten days without data, one with a known zero and nineteen with playback. */
const usage: JellyfinUsage = {
  since: new Date(Date.now() - 20 * DAY).toISOString(),
  days: Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.now() - (29 - i) * DAY).toISOString().slice(0, 10),
    hours: i < 10 ? null : i === 10 ? 0 : (i % 5) + 1,
    converted: i < 10 ? null : i % 5 === 0 ? 0 : 0.5,
  })),
  week: { hours: 21, convertedShare: 0.2 },
  hourly: Array.from({ length: 24 }, (_, hour) => (hour >= 18 ? hour - 17 : 0)),
  people: [
    { name: "Marta", hours: 13 },
    { name: "Un nombre de persona bastante largo", hours: 8 },
  ],
  top: Array.from({ length: 12 }, (_, i) => ({
    id: String(i).padStart(32, "a"),
    imageId: i === 1 ? null : String(i % 10).repeat(32),
    title: `Un título bastante largo ${i}`,
    hours: 12 - i,
    people: i === 0 ? 1 : 2,
  })),
};
/** What a hub installed a moment ago answers. */
const installed: JellyfinUsage = {
  since: null,
  days: usage.days.map(({ day }) => ({ day, hours: null, converted: null })),
  week: { hours: 0, convertedShare: null },
  hourly: new Array(24).fill(0),
  people: [],
  top: [],
};

let cookies: Cookie[] = [];
test.beforeAll(async ({ request }) => {
  cookies = await sharedSession(request);
});

test.beforeEach(async ({ page }) => {
  await page.context().addCookies(cookies);
  await page.route("**/api/hosts", (r) =>
    r.fulfill({ json: { default: host.id, hosts } }),
  );
  await page.route("**/api/overview?*", (r) => r.fulfill({ json: overview }));
  await page.route(/\/api\/(maintenance|events|home)(?:\?.*)?$/, (r) =>
    r.fulfill({ status: 503, json: { error: "offline" } }),
  );
  // The usage is the hub's own: everything else can be down.
  await page.route("**/api/jellyfin/**", (r) =>
    r.fulfill({ status: 503, json: { error: "offline" } }),
  );
  await serve(page, usage);
});

const serve = (page: Page, json: JellyfinUsage) =>
  page.route("**/api/jellyfin/usage", (r) => r.fulfill({ json }));
const block = (page: Page) => page.locator('[data-block="usage"]');
const chart = (page: Page) => block(page).getByRole("slider");
const figure = (page: Page) => block(page).locator("[data-usage-figure]");
const choose = (page: Page, group: string, index: number) =>
  page.locator(`[data-block="${group}"] [aria-pressed]`).nth(index).click();

test("a day without data draws nothing and a known zero does", async ({
  page,
}) => {
  await page.goto("/?view=jellyfin");
  await expect(chart(page).locator("[data-bar]")).toHaveCount(30);
  const unknown = chart(page).locator('[data-bar="unknown"]');
  await expect(unknown).toHaveCount(10);
  await expect(unknown.locator("i")).toHaveCount(0);
  await expect(chart(page).locator('[data-bar="zero"] i')).toHaveCount(1);

  // The words for both differ as well.
  await chart(page).focus();
  await page.keyboard.press("Home");
  await expect(figure(page)).not.toContainText(/\d+ ?h/);
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
  await expect(chart(page)).toHaveAttribute("data-scrub", "10");
  await expect(figure(page)).toContainText(/^0 h/);
});

test("the chart is read with the keyboard", async ({ page }) => {
  await page.goto("/?view=jellyfin");
  await expect(chart(page)).toHaveAttribute("data-scrub", "rest");
  const total = await figure(page).textContent();
  await chart(page).focus();
  await expect(chart(page)).toHaveAttribute("aria-valuenow", "29");
  await expect(chart(page)).toHaveAttribute("data-scrub", "29");
  await page.keyboard.press("ArrowLeft");
  await expect(chart(page)).toHaveAttribute("aria-valuenow", "28");
  await expect(figure(page)).not.toHaveText(total!);
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowRight");
  await expect(chart(page)).toHaveAttribute("aria-valuenow", "29");
  await page.keyboard.press("Escape");
  await expect(chart(page)).toHaveAttribute("data-scrub", "rest");
  await expect(figure(page)).toHaveText(total!);
});

test("the chart is read with the mouse and left on the way out", async ({
  page,
}) => {
  await page.goto("/?view=jellyfin");
  await chart(page).scrollIntoViewIfNeeded();
  const box = (await chart(page).boundingBox())!;
  const over = (index: number) =>
    page.mouse.move(
      box.x + (box.width * (index + 0.5)) / 30,
      box.y + box.height / 2,
    );
  for (const index of [0, 17, 29]) {
    await over(index);
    await expect(chart(page)).toHaveAttribute("data-scrub", String(index));
  }
  await page.mouse.move(box.x + 20, box.y - 40);
  await expect(chart(page)).toHaveAttribute("data-scrub", "rest");
});

test("a tap keeps the reading until another place is touched", async ({
  page,
}) => {
  await page.goto("/?view=jellyfin");
  await chart(page).scrollIntoViewIfNeeded();
  const box = (await chart(page).boundingBox())!;
  const touch = { pointerType: "touch", pointerId: 2, isPrimary: true };
  const at = {
    clientX: box.x + (box.width * 12.5) / 30,
    clientY: box.y + box.height / 2,
  };
  for (const type of ["pointerdown", "pointerup", "pointerout"])
    await chart(page).dispatchEvent(type, { ...touch, ...at, bubbles: true });
  await expect(chart(page)).toHaveAttribute("data-scrub", "12");
  await block(page).locator("h2").dispatchEvent("pointerdown", {
    ...touch,
    bubbles: true,
  });
  await expect(chart(page)).toHaveAttribute("data-scrub", "rest");
});

test("the selector changes to hours and opens people", async ({ page }) => {
  await page.goto("/?view=jellyfin");
  await expect(chart(page)).toBeVisible();
  await expect(block(page).locator("[data-person]")).toHaveCount(0);
  await choose(page, "usage", 1);
  await expect(chart(page).locator("[data-bar]")).toHaveCount(24);
  await expect(figure(page)).toContainText("23:00");
  await choose(page, "usage", 2);
  await expect(chart(page)).toHaveCount(0);
  await expect(block(page).locator("[data-person]")).toHaveCount(2);
});

test("a week without data is not a week of zero hours", async ({ page }) => {
  await serve(page, {
    ...usage,
    days: usage.days.map((day, i) =>
      i < 23 ? day : { ...day, hours: null, converted: null },
    ),
    week: { hours: 0, convertedShare: null },
    people: [],
  });
  await page.goto("/?view=jellyfin");
  await expect(figure(page)).toBeVisible();
  await expect(figure(page)).not.toContainText(/\d/);
  await choose(page, "usage", 2);
  await expect(block(page).locator("[data-person]")).toHaveCount(0);
  await expect(figure(page)).not.toContainText(/\d/);
});

test("a hub just installed has neither chart nor zeros", async ({ page }) => {
  await serve(page, installed);
  await page.goto("/?view=jellyfin");
  await expect(block(page).locator("[data-usage-empty]")).toBeVisible();
  await expect(chart(page)).toHaveCount(0);
  await expect(block(page)).not.toContainText(/\d/);
  await choose(page, "additions", 1);
  await expect(page.locator("[data-top-empty]")).toBeVisible();
});

test("the most watched titles take the place of the additions", async ({
  page,
}) => {
  await page.goto("/?view=jellyfin");
  await expect(chart(page)).toBeVisible();
  await expect(page.locator("[data-top]")).toHaveCount(0);
  await choose(page, "additions", 1);
  const titles = page.locator("[data-top]");
  await expect(titles).toHaveCount(usage.top.length);
  await expect(titles.first()).toHaveAttribute("data-top", usage.top[0].id);
  await expect(titles.nth(1).locator("[data-poster]")).toHaveAttribute(
    "data-poster",
    "empty",
  );
  await choose(page, "additions", 0);
  await expect(titles).toHaveCount(0);
});

for (const width of [1440, 1000, 390])
  test(`usage does not scroll the page sideways at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?view=jellyfin");
    await expect(chart(page)).toBeVisible();
    await choose(page, "additions", 1);
    for (const mode of [0, 1, 2]) {
      await choose(page, "usage", mode);
      await expect(figure(page)).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        ),
      ).toBeLessThanOrEqual(0);
    }
  });
