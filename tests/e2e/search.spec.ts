import { submitLogin } from "./login";
import { expect, test, type Cookie, type Page } from "@playwright/test";
import { origin as serverOrigin } from "./origin";
const email = "ci@hub.invalid",
  password = "Ci-only-password-not-used-in-production!";

const containers = [
  ["jellyfin", "running", "Up 2 hours (healthy)"],
  ["bazarr", "running", "Up 12 minutes (unhealthy)"],
  ["sonarr", "exited", "Exited (137) 1 hour ago"],
].map(([name, state, status]) => ({
  id: String(name).padEnd(64, "0"),
  name,
  image: `lscr.io/linuxserver/${name}:latest`,
  state,
  status,
  protected: false,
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

let session: Cookie[] = [];

test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ request, browser, baseURL }) => {
  const origin = new URL(baseURL ?? serverOrigin).origin;
  const state = await (await request.get("/api/setup")).json();
  if (state.required) {
    const response = await request.post("/api/setup", {
      headers: { Origin: origin },
      data: { token: process.env.SETUP_TOKEN, name: "Test", email, password },
    });
    expect(response.status()).toBe(200);
  }
  // Inicio de sesión con su propia IP (TEST-NET): no gasta el cupo de 3 por
  // 10 s que comparten los inicios de sesión de los demás specs.
  const context = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": "192.0.2.27" },
  });
  const page = await context.newPage();
  await page.route("**/api/overview?*", (route) =>
    route.fulfill({ json: overview }),
  );
  await page.goto("/");
  await page.getByLabel("Correo", { exact: true }).fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await submitLogin(page);
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
  session = await context.cookies();
  await context.close();
});

async function open(page: Page, path = "/", answer: unknown = overview) {
  await page.context().addCookies(session);
  await page.route("**/api/overview?*", (route) => route.fulfill({ json: answer }));
  await page.route("**/api/home*", (route) =>
    route.fulfill({
      json: { day: [], week: [], availability: { uptime: null, days: [], groups: [] } },
    }),
  );
  await page.goto(path);
  await expect(
    page.locator('[data-search-toggle][data-shortcuts="ready"]'),
  ).toBeVisible();
}
const palette = (page: Page) => page.locator("dialog[data-search]");

test("Ctrl K opens on the applications, each with its link and what fails", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("Control+k");
  const app = (host: string) => palette(page).locator(`[data-app="${host}"]`);
  await expect(app("jellyfin")).toHaveAttribute("data-service", "healthy");
  await expect(app("bazarr")).toHaveAttribute("data-service", "unhealthy");
  await expect(app("sonares")).toHaveAttribute("data-service", "stopped");
  await expect(app("finance")).toHaveAttribute("data-service", "unknown");
  const link = app("jellyfin").getByRole("link");
  await expect(link).toHaveAttribute("href", /^https:\/\/jellyfin\./);
  await expect(link).toHaveAttribute("target", "_blank");
  await page.keyboard.press("Escape");
  await expect(palette(page)).toBeHidden();
  await expect(page.locator("[data-search-toggle]")).toBeFocused();
});

test("without connection no application claims a state", async ({ page }) => {
  await open(page, "/", { ...overview, connected: false });
  await page.keyboard.press("Control+k");
  const apps = palette(page).locator("[data-app]");
  await expect(apps.first()).toBeVisible();
  await expect(palette(page).locator('[data-service="unknown"]')).toHaveCount(
    await apps.count(),
  );
});

test("a result is chosen with the arrows and Enter, whatever its accents", async ({
  page,
}) => {
  await open(page);
  await page.locator("[data-search-toggle]").click();
  const input = palette(page).getByRole("combobox");
  await expect(input).toBeFocused();
  // An application, a page or a container can share the word.
  await page.keyboard.type("BAZÁRR");
  await expect(palette(page).locator("[data-results]")).toHaveAttribute(
    "data-results",
    "2",
  );
  const options = palette(page).getByRole("option");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  const container = palette(page).locator("[data-search-container]");
  await expect(container).toHaveAttribute("aria-selected", "true");
  await expect(input).toHaveAttribute(
    "aria-activedescendant",
    (await container.getAttribute("id"))!,
  );
  await page.keyboard.press("Enter");
  await expect(palette(page)).toBeHidden();
  await expect(page.locator('[data-view="maintenance"]')).toBeVisible();

  await page.keyboard.press("Control+k");
  await page.keyboard.type("zzzz");
  await expect(palette(page).locator("[data-results]")).toHaveAttribute(
    "data-results",
    "0",
  );
  await page.keyboard.press("Enter");
  await expect(palette(page)).toBeVisible();
});

test("links to the views that no longer exist still open the hub", async ({
  page,
}) => {
  await open(page, "/?view=files");
  await expect(page.locator('[data-view="resources"]')).toBeVisible();
  await page.goto("/?view=apps");
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
});

test("on a phone the menu and the applications fit without scrolling sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  for (const entry of await page.locator("[data-nav]").all())
    await expect(entry).toBeInViewport({ ratio: 1 });
  await page.locator("[data-search-toggle]").click();
  const apps = palette(page).locator("[data-app]");
  const first = (await apps.first().boundingBox())!;
  const second = (await apps.nth(1).boundingBox())!;
  expect(second.y).toBe(first.y);
  expect(first.height).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
