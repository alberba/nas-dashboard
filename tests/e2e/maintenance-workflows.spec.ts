import { test, expect } from "@playwright/test";
import type { Cookie, Page } from "@playwright/test";
import { hostCommandPolicies } from "../../src/lib/sensitive-actions";
import { maintenanceSnapshot } from "../host-fixtures";
import { sharedSession } from "./login";
const host = {
  id: "nas-home",
  name: "NAS-HOME",
  role: "instance",
  connected: true,
  lastAt: new Date().toISOString(),
};
const id = "a".repeat(64);
/** A key pressed before hydration has no listener and is lost. */
async function shortcutsReady(page: Page) {
  await expect(
    page.locator('[data-search-toggle][data-shortcuts="ready"]'),
  ).toBeVisible();
}
const overview = {
  host,
  hosts: [host],
  connected: true,
  lastAt: new Date().toISOString(),
  openAlerts: 2,
  alerts: [],
  operations: [],
  history: [],
  settings: { expectedContainers: [], initialized: true },
  latest: {
    timestamp: Date.now(),
    hostname: "nas",
    cpu: 1,
    memory: { total: 8e9, used: 1e9 },
    network: { rx: 0, tx: 0 },
    io: { read: 0, write: 0 },
    uptime: 10,
    disks: [],
    temperatures: [],
    containers: [
      {
        id,
        name: "orphan-preview",
        image: "local",
        state: "exited",
        status: "Exited (255)",
        protected: false,
        orphan: true,
        cpu: null,
        memory: null,
      },
    ],
  },
};
const retained = {
  release: "v9.0.0",
  reason: "missing-configuration",
  blockedBy: null,
  breaking: true,
  manualSteps: ["Revisar compatibilidad"],
  missingSettings: ["NEW_TOKEN"],
  secretSettings: ["NEW_TOKEN"],
  services: ["jellyfin"],
  sourceCommit: null,
  at: null,
};
let cookies: Cookie[] = [];
// Every test mocks its own data: `test:e2e:parallel` may split this file.
test.describe.configure({ mode: "parallel" });
test.beforeAll(async ({ request }) => {
  cookies = await sharedSession(request);
});
test.beforeEach(async ({ page }) => {
  await page.context().addCookies(cookies);
  await page.route("**/api/overview?*", (r) => r.fulfill({ json: overview }));
  await page.route(/\/api\/renovate(?:\?.*)?$/, (r) =>
    r.fulfill({ json: { enabled: false, prs: [] } }),
  );
  await page.route(/\/api\/maintenance(?:\?.*)?$/, (r) =>
    r.fulfill({ status: 503, json: { error: "offline" } }),
  );
  await page.route(/\/api\/events(?:\?.*)?$/, (r) =>
    r.fulfill({
      json: {
        host,
        day: "2026-11-13",
        timeZone: "Europe/Madrid",
        events: [],
        degraded: [],
      },
    }),
  );
  await page.route("**/api/verification", (r) =>
    r.fulfill({ json: { method: "password", recent: true, reason: null } }),
  );
  await page.route("**/api/deployments?*", (r) =>
    r.fulfill({
      json: {
        host,
        deployments: {
          timestamp: Date.now() / 1000,
          role: "instance",
          available: true,
          follower: {},
          blocker: {
            code: "dirty-checkout",
            files: [{ path: "compose.yml", from: null }],
            missingSettings: [],
          },
          history: [],
          retained: [retained],
          journal: { entries: [] },
          degraded: [],
        },
      },
    }),
  );
  await page.route("**/api/renovate/progress?*", (r) =>
    r.fulfill({ json: { enabled: false, updates: [] } }),
  );
});
test("retained releases expose missing secrets only as write-only inputs and require manual acknowledgement", async ({
  page,
}) => {
  await page.goto("/?view=maintenance&tab=deployments");
  await expect(page.locator('[data-blocker="dirty-checkout"]')).toBeVisible();
  await page.locator('[data-release="v9.0.0"] summary').click();
  await page.screenshot({
    path: "test-results/deployments-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const form = page.locator('[data-release-settings="v9.0.0"]');
  await expect(form).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/deployments-mobile.png",
    fullPage: true,
  });
  await expect(form.locator('input[name="NEW_TOKEN"]')).toHaveAttribute(
    "type",
    "password",
  );
  await expect(
    form.getByRole("button", { name: "Guardar ajustes" }),
  ).toBeDisabled();
  await form.locator('input[name="NEW_TOKEN"]').fill("secret-value");
  await form.locator('input[type="checkbox"]').check();
  await form.getByRole("button", { name: "Guardar ajustes" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});
for (const status of [200, 409])
  test(`saving release settings sends one request without leaving the page (${status})`, async ({
    page,
  }) => {
    const calls: { url: string; body: unknown; key: string | undefined }[] = [];
    await page.route("**/api/deployments/settings*", (r) => {
      calls.push({
        url: r.request().url(),
        body: r.request().postDataJSON(),
        key: r.request().headers()["idempotency-key"],
      });
      return r.fulfill({
        status,
        json: status === 200 ? { status: "success" } : { error: "rechazado" },
      });
    });
    await page.goto("/?view=maintenance&tab=deployments&host=nas-home");
    await page.locator('[data-release="v9.0.0"] summary').click();
    const form = page.locator('[data-release-settings="v9.0.0"]');
    const input = form.locator('input[name="NEW_TOKEN"]');
    await input.fill("secret-value");
    await form.locator('input[type="checkbox"]').check();
    await form.getByRole("button", { name: "Guardar ajustes" }).click();
    const dialog = page.locator("dialog[data-sensitive-action]");
    await dialog.locator('input[type="checkbox"]').check();
    await dialog.locator("[data-confirm]").click();
    if (status === 200) await expect(dialog).toHaveCount(0);
    else await expect(dialog).toHaveAttribute("data-phase", "failed");
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).searchParams.get("host")).toBe("nas-home");
    expect(calls[0].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[0].body).toEqual({
      release: "v9.0.0",
      values: { NEW_TOKEN: "secret-value" },
      acknowledgedManualSteps: true,
    });
    await expect(page).toHaveURL(/tab=deployments/);
    // A rejected save keeps what was typed.
    await expect(input).toHaveValue(status === 200 ? "" : "secret-value");
  });

test("search toggles with Ctrl K, shortcuts ignore inputs and removal always opens exact-name confirmation", async ({
  page,
}) => {
  let calls = 0;
  await page.route(/\/api\/host-command(?:\?.*)?$/, (r) => {
    calls++;
    return r.fulfill({ json: { status: "success" } });
  });
  await page.goto("/?view=maintenance&tab=status");
  await shortcutsReady(page);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("dialog").getByRole("combobox").fill("b");
  await page.keyboard.press("b");
  expect(calls).toBe(0);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.locator('[data-stopped-section] summary').click();
  await expect(page.locator("[data-stopped-section]")).toHaveAttribute(
    "open",
    "",
  );
  await page
    .locator('[data-container="orphan-preview"] [data-action="remove"]')
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("dialog").locator("[data-typed-confirmation]"),
  ).toHaveValue("");
  expect(calls).toBe(0);
});

test("merge sends the reviewed SHA once, with explicit major acknowledgement and a stable idempotency key", async ({
  page,
}) => {
  const sha = "b".repeat(40);
  const pr = {
    number: 17,
    title: "Update image",
    url: "https://github.com/alberba/media-stack/pull/17",
    branch: "renovate/example",
    author: "renovate[bot]",
    headSha: sha,
    draft: false,
    automerge: false,
    requiresWorker: true,
    ci: "success",
    type: "major",
    updates: [],
    containers: [],
  };
  await page.route(/\/api\/renovate(?:\?.*)?$/, (r) =>
    r.fulfill({
      json: { enabled: true, repository: "alberba/media-stack", prs: [pr] },
    }),
  );
  const calls: { body: unknown; key: string | undefined }[] = [];
  await page.route(/\/api\/renovate\/merge(?:\?.*)?$/, (r) => {
    calls.push({
      body: r.request().postDataJSON(),
      key: r.request().headers()["idempotency-key"],
    });
    return r.fulfill({ status: 502, json: { status: "pending" } });
  });
  await page.goto("/?view=maintenance&tab=deployments");
  await page.locator('[data-merge-pr="17"]').click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("[data-confirm]")).toBeDisabled();
  await dialog.locator('input[type="checkbox"]').check();
  await dialog.locator("[data-confirm]").click();
  await expect(dialog).toHaveAttribute("data-phase", "pending");
  expect(calls).toHaveLength(1);
  expect(calls[0].body).toEqual({ number: 17, headSha: sha, deployNow: false });
  expect(calls[0].key).toMatch(/^[0-9a-f-]{36}$/);
  // The list still brings the PR, but its uncertain merge cannot be sent again.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-renovate-pr="17"]')).toHaveAttribute(
    "data-merge",
    "pending",
  );
  await expect(page.locator('[data-merge-pr="17"]')).toHaveCount(0);
});

test("a merged PR stops offering the merge before the list is read again", async ({
  page,
}) => {
  const pr = (number: number) => ({
    number,
    title: "Update image",
    url: `https://github.com/alberba/media-stack/pull/${number}`,
    branch: `renovate/${number}`,
    author: "renovate[bot]",
    headSha: "c".repeat(40),
    draft: false,
    automerge: false,
    requiresWorker: false,
    ci: "success",
    type: "patch",
    updates: [],
    containers: [],
  });
  await page.route(/\/api\/renovate(?:\?.*)?$/, (r) =>
    r.fulfill({
      json: {
        enabled: true,
        repository: "alberba/media-stack",
        prs: [pr(21), pr(22)],
      },
    }),
  );
  await page.route(/\/api\/renovate\/merge(?:\?.*)?$/, (r) =>
    r.fulfill({ json: { status: "success" } }),
  );
  await page.goto("/?view=maintenance&tab=deployments");
  await page.locator('[data-merge-pr="21"]').click();
  await page.locator("dialog [data-confirm]").click();
  await expect(page.locator('[data-renovate-pr="21"]')).toHaveAttribute(
    "data-merge",
    "merged",
  );
  await expect(page.locator('[data-merge-pr="21"]')).toHaveCount(0);
  await expect(page.locator('[data-merge-pr="22"]')).toBeEnabled();
});

test("an uncertain merge or deployment is not offered again after leaving the page", async ({
  page,
}) => {
  const apps = { ...host, id: "apps", name: "Apps", role: "apps-server" };
  const hosts = [host, apps];
  let headSha = "d".repeat(40);
  await page.route("**/api/overview?*", (r) => {
    const asked = new URL(r.request().url()).searchParams.get("host");
    return r.fulfill({
      json: { ...overview, hosts, host: asked === apps.id ? apps : host },
    });
  });
  await page.route(/\/api\/renovate(?:\?.*)?$/, (r) =>
    r.fulfill({
      json: {
        enabled: true,
        repository: "alberba/media-stack",
        prs: [
          {
            number: 31,
            title: "Update image",
            url: "https://github.com/alberba/media-stack/pull/31",
            branch: "renovate/31",
            author: "renovate[bot]",
            headSha,
            draft: false,
            automerge: false,
            requiresWorker: false,
            ci: "success",
            type: "patch",
            updates: [],
            containers: [],
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/(renovate\/merge|host-command)(?:\?.*)?$/, (r) =>
    r.fulfill({ status: 502, json: { error: "x" } }),
  );
  let release = "v2.4.1";
  await page.route("**/api/maintenance*", (r) => {
    const { follower, ...snapshot } = maintenanceSnapshot();
    const installed = { ...follower.installed!, release };
    return r.fulfill({
      json: {
        host,
        snapshot: { ...snapshot, follower: { ...follower, installed } },
      },
    });
  });
  await page.goto("/?view=maintenance&tab=deployments");
  const installed = page.locator("[data-installed]");
  await expect(installed).toContainText(release);
  const merge = page.locator('[data-merge-pr="31"]');
  const deploy = page.locator('[data-host-command="deploy-now"]');
  const row = page.locator('[data-renovate-pr="31"]');
  const dialog = page.locator("dialog[data-sensitive-action]");
  for (const button of [merge, deploy]) {
    await button.click();
    await dialog.locator("[data-confirm]").click();
    await expect(dialog).toHaveAttribute("data-phase", "pending");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }

  // The other host has nothing pending.
  await page.locator('[data-host-option="apps"]').click();
  await expect(merge).toBeEnabled();
  await expect(deploy).toBeEnabled();
  await page.locator(`[data-host-option="${host.id}"]`).click();
  await page.locator('[data-subview-link="status"]').click();
  await expect(page.locator('[data-subview="status"]')).toBeVisible();
  // A new head means the earlier merge did not go through.
  for (const outcome of ["pending", null]) {
    await page.locator('[data-subview-link="deployments"]').click();
    await expect(row).toBeVisible();
    await expect(deploy).toBeDisabled();
    if (outcome) {
      await expect(row).toHaveAttribute("data-merge", outcome);
      await expect(merge).toHaveCount(0);
    } else await expect(merge).toBeEnabled();
    headSha = "e".repeat(40);
    await page.locator('[data-subview-link="status"]').click();
  }

  // Neither does the deployment stay in doubt once the host shows a newer release.
  release = "v2.5.0";
  await page.evaluate(() =>
    window.dispatchEvent(new Event("maintenance-refresh")),
  );
  await page.locator('[data-subview-link="deployments"]').click();
  await expect(installed).toContainText(release);
  await expect(deploy).toBeEnabled();
});

const uuid = /^[0-9a-f-]{36}$/;
type CommandCall = { body: unknown; key: string | undefined };

/** Counts host-command requests and fails the test on any native dialog. */
async function watchCommands(page: Page, status = 200) {
  const calls: CommandCall[] = [];
  const native: string[] = [];
  page.on("dialog", (dialog) => {
    native.push(dialog.type());
    void dialog.dismiss();
  });
  await page.route("**/api/verification", (r) =>
    r.fulfill({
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
  await page.route("**/api/host-command*", (r) => {
    calls.push({
      body: r.request().postDataJSON(),
      key: r.request().headers()["idempotency-key"],
    });
    return r.fulfill(
      status === 200
        ? { json: { status: "success" } }
        : { status, json: { error: "rechazado" } },
    );
  });
  return { calls, native };
}

test("the host actions card asks for verification exactly for the protected commands", async ({
  page,
}) => {
  const { calls, native } = await watchCommands(page);
  await page.goto("/?view=maintenance&tab=status");
  // evaluateAll does not wait. The card draws after the overview loads, and an
  // instance host is the only one that lists every command, backup-now among them.
  await expect(page.locator('[data-host-command="backup-now"]')).toBeVisible();
  const ids = await page
    .locator("[data-host-command]")
    .evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLElement).dataset.hostCommand ?? ""),
    );
  const policies: Record<string, { kind: string }> = hostCommandPolicies;
  expect(ids.some((id) => policies[id]?.kind === "protected")).toBe(true);
  expect(ids).toContain("check-health");
  for (const id of ids) {
    const sent = calls.length;
    await page.locator(`[data-host-command="${id}"]`).click();
    if (policies[id].kind === "protected") {
      await expect(page.locator("dialog[data-sensitive-action]")).toBeVisible();
      expect(calls).toHaveLength(sent);
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog[data-sensitive-action]")).toHaveCount(0);
    } else {
      await expect.poll(() => calls.length).toBe(sent + 1);
      expect(calls[sent].key).toMatch(uuid);
      expect(calls[sent].body).toEqual({ command: id });
      await expect(page.locator("dialog[data-sensitive-action]")).toHaveCount(0);
      await expect(page.locator("[data-command-state]")).toHaveAttribute(
        "data-command-state",
        "success",
      );
    }
  }
  expect(native).toEqual([]);
});

test("the Ctrl K search asks for verification exactly for the protected commands", async ({
  page,
}) => {
  const { calls, native } = await watchCommands(page);
  await page.goto("/?view=maintenance&tab=status");
  await shortcutsReady(page);
  const palette = page.locator("dialog[aria-label]");
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await expect(page.locator("[data-command-option]").first()).toBeVisible();
  await page.keyboard.press("Control+k");
  const policies: Record<string, { kind: string }> = hostCommandPolicies;
  const ids = Object.keys(policies);
  for (const id of ids) {
    const sent = calls.length;
    await page.keyboard.press("Control+k");
    await expect(palette).toBeVisible();
    await page.keyboard.type(id);
    await page.locator(`[data-command-option="${id}"]`).click();
    if (policies[id].kind === "protected") {
      await expect(page.locator("dialog[data-sensitive-action]")).toBeVisible();
      expect(calls).toHaveLength(sent);
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog[data-sensitive-action]")).toHaveCount(0);
    } else {
      await expect.poll(() => calls.length).toBe(sent + 1);
      expect(calls[sent].key).toMatch(uuid);
      expect(calls[sent].body).toEqual({ command: id });
      await expect(page.locator("dialog[data-sensitive-action]")).toHaveCount(0);
      await expect(page.locator("[data-toast]")).toBeVisible();
    }
  }
  expect(native).toEqual([]);
});

test("a check-health rejected from the search is reported in the panel notice", async ({
  page,
}) => {
  const { calls } = await watchCommands(page, 500);
  await page.goto("/?view=maintenance&tab=status");
  await shortcutsReady(page);
  await page.keyboard.press("Control+k");
  await page.locator('[data-command-option="check-health"]').click();
  await expect(page.locator("[data-toast]")).toBeVisible();
  expect(calls).toHaveLength(1);
  await expect(page.locator("dialog[data-sensitive-action]")).toHaveCount(0);
});

test("confirming clean-images in the dialog sends one request and the card shows the outcome", async ({
  page,
}) => {
  const { calls, native } = await watchCommands(page);
  await page.goto("/?view=maintenance&tab=status");
  await page.locator('[data-host-command="clean-images"]').click();
  const dialog = page.locator("dialog[data-sensitive-action]");
  await expect(dialog).toHaveAttribute("data-verification-recent", "true");
  expect(calls).toHaveLength(0);
  await dialog.locator("[data-confirm]").click();
  await expect(page.locator("[data-command-state]")).toHaveAttribute(
    "data-command-state",
    "success",
  );
  expect(calls).toHaveLength(1);
  expect(calls[0].body).toEqual({ command: "clean-images" });
  expect(calls[0].key).toMatch(uuid);
  expect(native).toEqual([]);
});

test.describe("on a device in another zone", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test("maintenance times are the ones of Madrid", async ({ page }) => {
    // 00:05:03 of the next day in Madrid.
    const at = "2026-07-05T22:05:03Z";
    const seconds = Date.parse(at) / 1000;
    await page.route("**/api/overview?*", (r) =>
      r.fulfill({
        json: {
          ...overview,
          watchPending: [
            {
              name: "ghost",
              state: "pending",
              absentSince: seconds,
              accreditedMs: 600_000,
              thresholdMs: 1_800_000,
            },
          ],
        },
      }),
    );
    await page.route("**/api/deployments?*", (r) =>
      r.fulfill({
        json: {
          host,
          deployments: {
            timestamp: seconds,
            role: "instance",
            available: true,
            follower: {},
            blocker: null,
            history: [],
            retained: [{ ...retained, at }],
            journal: {
              entries: [{ at, level: "info", unit: "u", message: "m" }],
            },
            degraded: [],
          },
        },
      }),
    );
    await page.goto("/?view=maintenance&tab=status");
    await expect(page.locator('[data-watch-row="ghost"] time')).toContainText(
      "0:05:03",
    );
    await page.goto("/?view=maintenance&tab=deployments");
    await expect(page.locator('[data-release="v9.0.0"]')).toContainText("0:05");
    await expect(page.locator('[role="log"] time')).toHaveText("0:05:03");
  });
});
