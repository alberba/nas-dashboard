import { expect, test, type Cookie, type Page } from "@playwright/test";
import { email, sharedSession } from "./login";

const nas = { id: "nas-home", name: "NAS-HOME", role: "instance" };
const apps = { id: "apps", name: "Apps", role: "apps-server" };
const hosts = [nas, apps].map((host) => ({
  ...host,
  connected: true,
  lastAt: new Date().toISOString(),
}));
const stoppedId = "c".repeat(64);
const container = (id: string, name: string, state: string) => ({
  id,
  name,
  image: "example/image",
  state,
  status: state === "running" ? "Up 2 hours" : "Exited (1) 2 hours ago",
  protected: false,
  cpu: 1,
  memory: 1e8,
});

function overview(host: typeof nas) {
  return {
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
      containers: [
        ...Array.from({ length: 30 }, (_, i) =>
          container(String(i).padStart(64, "0"), `app-${i}`, "running"),
        ),
        container(stoppedId, "tdarr", "exited"),
      ],
    },
  };
}

let cookies: Cookie[] = [];
test.beforeAll(async ({ request }) => {
  cookies = await sharedSession(request);
});

test.beforeEach(async ({ page }) => {
  await page.context().addCookies(cookies);
  await page.route("**/api/hosts", (r) =>
    r.fulfill({ json: { default: nas.id, hosts } }),
  );
  await page.route("**/api/overview?*", (r) =>
    r.fulfill({
      json: overview(
        new URL(r.request().url()).searchParams.get("host") === apps.id
          ? apps
          : nas,
      ),
    }),
  );
  await page.route(/\/api\/(maintenance|events|home)(?:\?.*)?$/, (r) =>
    r.fulfill({ status: 503, json: { error: "offline" } }),
  );
  await page.route(/\/api\/renovate(?:\?.*)?$/, (r) =>
    r.fulfill({ json: { enabled: false, prs: [] } }),
  );
  await page.route("**/api/verification", (r) =>
    r.fulfill({ json: { method: "password", recent: true, reason: null } }),
  );
});

/** Opens a page whose shortcuts work: hydrated and with its host's data. */
async function open(page: Page, path: string, host: typeof nas) {
  await page.goto(path);
  await expect(page.locator(".page-content")).toHaveAttribute(
    "data-host",
    host.id,
  );
  await expect(page.locator("[data-search-toggle]")).toHaveAttribute(
    "data-shortcuts",
    "ready",
  );
}
const sensitive = (page: Page) => page.locator("dialog[data-sensitive-action]");

async function checkHealth(page: Page, vpnConnected: boolean) {
  await page.route("**/api/host-command*", (r) =>
    r.fulfill({
      json: {
        status: "success",
        result: {
          command: "check-health",
          status: "success",
          health: {
            vpn: { applicable: true, connected: vpnConnected },
            apps: [{ name: "sonarr", service: "sonarr", healthy: true }],
            healthy: vpnConnected,
          },
        },
      },
    }),
  );
  await open(page, "/", nas);
  await page.keyboard.press("h");
}

/** Finds a container by name in Ctrl K and opens it. */
async function choose(page: Page, id: string, name: string) {
  await page.keyboard.press("Control+k");
  await page.keyboard.type(name);
  await page.locator(`[data-search-container="${id}"]`).click();
}

test("the health shortcut does not report a fallen VPN as a success", async ({
  page,
}) => {
  await checkHealth(page, false);
  await expect(page.locator("[data-toast]")).toHaveAttribute(
    "data-tone",
    "loss",
  );
});

test("the health shortcut reports a healthy host as a success", async ({
  page,
}) => {
  await checkHealth(page, true);
  await expect(page.locator("[data-toast]")).toHaveAttribute(
    "data-tone",
    "gain",
  );
});

test("choosing a stopped container opens its section and shows its row", async ({
  page,
}) => {
  await open(page, "/", nas);
  await choose(page, stoppedId, "tdarr");
  await expect(page.locator("[data-stopped-section]")).toHaveAttribute(
    "open",
    "",
  );
  await expect(page.locator('[data-container="tdarr"]')).toBeInViewport();
});

test("choosing a container hidden by the active filter goes back to all", async ({
  page,
}) => {
  await open(page, "/?view=maintenance&tab=status", nas);
  const filter = (id: string) => page.locator(`[data-filter="${id}"]`);
  await filter("stopped").click();
  await expect(filter("stopped")).toHaveAttribute("aria-pressed", "true");
  const row = page.locator('[data-container="app-29"]');
  await expect(row).toHaveCount(0);
  await choose(page, "29".padStart(64, "0"), "app-29");
  await expect(filter("all")).toHaveAttribute("aria-pressed", "true");
  await expect(row).toBeInViewport();

  // A filter that already shows the container stays.
  await filter("stopped").click();
  await choose(page, stoppedId, "tdarr");
  await expect(page.locator('[data-container="tdarr"]')).toBeInViewport();
  await expect(filter("stopped")).toHaveAttribute("aria-pressed", "true");
});

test("a protected command names the host it goes to", async ({ page }) => {
  await open(page, "/?view=maintenance&tab=status&host=apps", apps);
  await page.keyboard.press("d");
  await expect(sensitive(page)).toContainText(apps.name);
  await page.keyboard.press("Escape");
  await expect(sensitive(page)).toHaveCount(0);

  await page.locator('[data-nav="summary"]').click();
  await expect(page.locator(".page-content")).toHaveAttribute(
    "data-host",
    nas.id,
  );
  await page.keyboard.press("d");
  await expect(sensitive(page)).toContainText(nas.name);
});

test("shortcuts for commands the host does not offer do nothing", async ({
  page,
}) => {
  await open(page, "/?view=maintenance&tab=status&host=apps", apps);
  for (const key of ["b", "w"]) {
    await page.keyboard.press(key);
    await expect(sensitive(page)).toHaveCount(0);
  }
  // The same page does answer to a command this host has.
  await page.keyboard.press("d");
  await expect(sensitive(page)).toBeVisible();
});

test("settings tell unread passkeys from none and can retry", async ({
  page,
}) => {
  let fail = true;
  await page.route("**/api/auth/passkey/list-user-passkeys", (r) =>
    fail
      ? r.fulfill({ status: 500, json: { message: "x" } })
      : r.fulfill({ json: [{ id: "1", name: "Móvil" }] }),
  );
  await open(page, "/?view=settings", nas);
  const panel = page.locator("[data-passkeys]");
  await expect(panel).toHaveAttribute("data-passkeys", "error");
  fail = false;
  await panel.getByRole("button", { name: "Reintentar" }).click();
  await expect(panel).toHaveAttribute("data-passkeys", "1");
});

test("settings mark the services that interrupt, host by host", async ({
  page,
}) => {
  const saved: unknown[] = [];
  let refuse = false;
  await page.route("**/api/settings?host=*", (r) => {
    const host = new URL(r.request().url()).searchParams.get("host");
    const body = r.request().postDataJSON();
    if (body && refuse)
      return r.fulfill({ status: 503, json: { error: "offline" } });
    if (body) saved.push({ host, ...body });
    return r.fulfill({
      json: {
        settings: {
          expectedContainers: ["web", "proxy"],
          importantContainers: body?.importantContainers ?? [],
        },
      },
    });
  });
  await open(page, "/?view=settings", nas);
  const services = page.locator(`[data-important-host="${apps.id}"]`);
  await services.locator("summary").click();
  const web = services.getByRole("checkbox", { name: "web" });
  await expect(web).not.toBeChecked();
  await web.click();
  await expect(web).toBeChecked();
  expect(saved).toEqual([{ host: apps.id, importantContainers: ["web"] }]);

  // A refused change leaves the box as it is stored.
  refuse = true;
  await web.click();
  await expect(services.getByRole("alert")).toBeVisible();
  await expect(web).toBeChecked();
});

test("a new passkey is named after the day in Madrid", async ({ page }) => {
  // Already the next day in Madrid.
  await page.clock.setFixedTime("2026-07-05T22:05:03Z");
  const options = "**/passkey/generate-register-options?*";
  await page.route(options, (r) =>
    r.fulfill({ status: 500, json: { message: "x" } }),
  );
  await page.route("**/api/verification?*", (r) =>
    r.fulfill({ json: { method: "passkey", recent: true, reason: null } }),
  );
  await open(page, "/?view=settings", nas);
  const asked = page.waitForRequest(options);
  await page
    .locator("[data-passkeys]")
    .getByRole("button", { name: "Añadir", exact: true })
    .click();
  await sensitive(page).locator("[data-confirm]").click();
  const name = new URL((await asked).url()).searchParams.get("name");
  expect(name).toContain("6/7/2026");
});

test("a refused login does not show the auth library's text", async ({
  page,
}) => {
  const message = "Invalid email or password";
  await page.context().clearCookies();
  await page.route("**/api/auth/sign-in/email", (r) =>
    r.fulfill({
      status: 401,
      json: { code: "INVALID_EMAIL_OR_PASSWORD", message },
    }),
  );
  await page.goto("/");
  await page.getByLabel("Correo", { exact: true }).fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill("wrong");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  const error = page.locator(".login-card [role=alert]");
  await expect(error).toBeVisible();
  await expect(error).not.toContainText(message);
});
