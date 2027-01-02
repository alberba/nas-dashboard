import { expect, test, type Cookie, type Page } from "@playwright/test";
import type { HomeOverview } from "../../src/lib/home-types";
import { sharedSession } from "./login";

const GB = 1024 ** 3;
const containers = [
  ["jellyfin", "running", 3.2, 1.9 * GB],
  ["qbittorrent", "running", 12, 0.8 * GB],
  ["sonarr", "running", 0.4, 0.5 * GB],
  ["radarr", "running", 0.6, 0.6 * GB],
  ["bazarr", "running", 0.2, 0.2 * GB],
  ["prowlarr", "running", 0.1, 0.3 * GB],
  ["tdarr", "exited", null, null],
].map(([name, state, cpu, memory]) => ({
  id: String(name).padEnd(64, "0"),
  name,
  image: `lscr.io/linuxserver/${name}:latest`,
  state,
  status: state === "running" ? "Up 2 hours" : "Exited (0) 1 hour ago",
  protected: false,
  composeProject: "media-stack",
  composeService: name,
  oneShot: false,
  exitCode: state === "running" ? null : 0,
  orphan: false,
  recreateOnCompose: true,
  cpu,
  memory,
  network: { rx: 1_000, tx: 500 },
  compose: { project: "media-stack", service: name },
}));

const start = Date.now() - 60 * 60 * 1000;
const containerHistory = Array.from({ length: 13 }, (_, i) => ({
  at: new Date(start + i * 5 * 60 * 1000).toISOString(),
  cpu: 2 + i / 10,
  memory: (0.2 + i / 10) * GB,
  rx: 1_000 * i,
  tx: 100 * i,
}));
const containerRows = containerHistory.flatMap((point) => [
  { at: point.at, container: "jellyfin", cpu: point.cpu, memory: point.memory, rx: point.rx, tx: point.tx },
  {
    at: point.at,
    container: "qbittorrent",
    cpu: point.cpu === null ? null : point.cpu * 3,
    memory: point.memory === null ? null : point.memory * 2,
    rx: point.rx,
    tx: point.tx,
  },
  { at: point.at, container: "radarr", cpu: 0.2, memory: 0.1 * GB, rx: 100, tx: 50 },
]);
const history = Array.from({ length: 13 }, (_, i) => ({
  at: new Date(start + i * 5 * 60 * 1000).toISOString(),
  cpu: i === 4 ? null : 10 + i,
  memory: i === 4 ? null : 40 + i,
  swap: i === 4 ? null : 20 + i,
  rx: i === 4 ? null : 1_000_000 * i,
  tx: i === 4 ? null : 200_000 * i,
  ioRead: i === 4 ? null : 500_000 * i,
  ioWrite: i === 4 ? null : 100_000 * i,
  load1: i === 4 ? null : 0.5 + i / 10,
  load5: i === 4 ? null : 0.4 + i / 10,
  load15: i === 4 ? null : 0.3 + i / 10,
  readAwait: i === 4 ? null : 1 + i / 10,
  writeAwait: i === 4 ? null : 2 + i / 10,
  utilization: i === 4 ? null : 5 + i,
  storage: i === 4 ? null : 55 + i,
}));

const host = { id: "nas-home", name: "NAS-HOME", role: "instance" };
const overview = {
  host,
  hosts: [{ ...host, connected: true, lastAt: new Date().toISOString() }],
  latest: {
    timestamp: Date.now(),
    hostname: "nas",
    system: {
      hostname: "nas",
      cpuModel: "13th Gen Intel(R) Core(TM) i3-1315U",
      cores: 6,
      threads: 8,
      sockets: 1,
      arch: "x86_64",
      kernel: "6.18.15",
      osName: "Debian GNU/Linux 12 (bookworm)",
      memoryTotal: 16 * GB,
    },
    cpu: 12.5,
    cpuCores: [10, 12, 14, 16, 18, 20, 22, 24],
    cpuBreakdown: {
      user: 8,
      system: 3,
      iowait: 1,
      steal: 0,
      idle: 87,
      irq: 0.5,
      softirq: 0.5,
      nice: 0,
    },
    load: [1.2, 1.1, 0.9],
    memory: {
      total: 16 * GB,
      used: 6 * GB,
      cache: 4 * GB,
      swap: { total: 8 * GB, used: 2 * GB },
    },
    network: {
      rx: 2_500_000,
      tx: 400_000,
      interfaces: [
        {
          name: "eth0",
          rx: 2_500_000,
          tx: 400_000,
          rxTotal: 8e12,
          txTotal: 2e12,
        },
        {
          name: "tailscale0",
          rx: 10_000,
          tx: 5_000,
          rxTotal: 1e9,
          txTotal: 2e9,
        },
      ],
    },
    io: {
      read: 12_000_000,
      write: 3_000_000,
      latency: {
        readMs: 1.2,
        writeMs: 2.4,
        utilization: 12,
        weightedMs: 1.8,
        devices: [
          {
            name: "nvme0n1",
            readMs: 1.2,
            writeMs: 2.4,
            utilization: 12,
            weightedMs: 1.8,
          },
          {
            name: "sda",
            readMs: null,
            writeMs: null,
            utilization: 0,
            weightedMs: null,
          },
        ],
      },
    },
    uptime: 3 * 86400 + 4 * 3600,
    disks: [
      { name: "Biblioteca", root: "/volume1", total: 8e12, used: 7.6e12, free: 0.4e12 },
      { name: "Descargas", root: "/volume2", total: 4e12, used: 1e12, free: 3e12 },
    ],
    filesystems: [
      { name: "Biblioteca", total: 8e12, used: 7.6e12, free: 0.4e12 },
      { name: "Datos", total: 4e12, used: 1e12, free: 3e12 },
      { name: "Sistema", total: 100e9, used: 20e9, free: 80e9 },
    ],
    raid: [
      {
        name: "md1",
        level: "raid0",
        state: "clean",
        disks: 3,
        capacity: 12e12,
        degraded: null,
        syncAction: null,
        syncCompleted: null,
        syncSpeed: null,
      },
      {
        name: "md2",
        level: "raid1",
        state: "clean",
        disks: 1,
        capacity: 500e9,
        degraded: 0,
        syncAction: "idle",
        syncCompleted: "none",
        syncSpeed: "none",
      },
    ],
    temperatures: [
      { name: "CPU", value: 72 },
      { name: "Disco 1", value: 38 },
    ],
    containers,
  },
  lastAt: new Date().toISOString(),
  connected: true,
  interval: 5,
  alerts: [
    {
      id: 1,
      hostId: host.id,
      key: "disk",
      title: "Biblioteca casi llena",
      detail: "95 %",
      severity: "warning",
      at: new Date().toISOString(),
      resolvedAt: null,
    },
    {
      id: 2,
      hostId: host.id,
      key: "cpu",
      title: "CPU alta",
      detail: "",
      severity: "warning",
      at: new Date(start).toISOString(),
      resolvedAt: new Date().toISOString(),
    },
  ],
  openAlerts: 1,
  operations: [],
  history,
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

/** Answer of /api/home: a day of buckets, one outage and three changes. */
const quarter = 15 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;
const homeDays = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(Date.now() - (29 - i) * dayMs).toISOString().slice(0, 10),
  uptime: i === 20 ? 98 : 100,
  outages: i === 20 ? [{ container: "jellyfin", minutes: 29 }] : [],
}));
const homeChange = (id: string, unit: string, values: number[], trend: string) => ({
  id,
  container: null,
  unit,
  days: values.map((value, i) => ({
    from: new Date(Date.now() - (7 - i) * dayMs).toISOString(),
    to: new Date(Date.now() - (6 - i) * dayMs).toISOString(),
    value,
  })),
  previous: values.map((value) => value / 2),
  now: values[0],
  before: values[0] / 2,
  trend,
});
const home: HomeOverview = {
  day: Array.from({ length: 96 }, (_, i) => ({
    at: new Date(
      Math.floor(Date.now() / quarter) * quarter - (95 - i) * quarter,
    ).toISOString(),
    cpu: i === 40 ? null : 10 + (i % 7),
    memory: i === 40 ? null : 55 + (i % 3),
    rx: 2_000_000 + i * 1000,
    tx: 300_000,
    ioRead: 5_000_000,
    ioWrite: 1_000_000,
    cpuUsual: { low: 5, high: 20 },
    memoryUsual: { low: 50, high: 60 },
    cpuCause: { name: "jellyfin", value: 40 },
    networkCause: { name: "qbittorrent", value: 2_000_000 },
  })),
  week: [
    homeChange("network", "rate", Array(7).fill(4_000_000), "up"),
    homeChange("cpu", "percent", Array(7).fill(20), "up"),
    homeChange("failures", "count", [0, 0, 0, 1, 0, 0, 0], "equal"),
  ] as HomeOverview["week"],
  availability: {
    uptime: 99.93,
    days: homeDays,
    groups: [
      {
        id: "watch",
        uptime: 99.93,
        services: [
          {
            container: "jellyfin",
            uptime: 99.93,
            down: homeDays.map((day) => day.outages[0]?.minutes ?? 0),
          },
        ],
      },
    ],
  },
};

let session: Cookie[] = [];

// Every test mocks its own data: `test:e2e:parallel` may split this file.
test.describe.configure({ mode: "parallel" });
test.beforeAll(async ({ request }) => {
  session = await sharedSession(request);
});

async function open(page: Page, path = "/", answer: unknown = overview) {
  const ranges: string[] = [];
  await page.context().addCookies(session);

  await page.route("**/api/overview*", (route) => {
    ranges.push(new URL(route.request().url()).searchParams.get("range") ?? "");
    return route.fulfill({ json: answer });
  });
  await page.route("**/api/home*", (route) => route.fulfill({ json: home }));
  await page.route("**/api/containers-history*", (route) =>
    route.fulfill({
      json: { host: host, history: containerRows },
    }),
  );
  await page.goto(path);
  return ranges;
}

const range = (page: Page, id: string) =>
  page.locator(`button:has([data-range="${id}"])`);

test("summary shows what fails, the volumes, the four resources, the week and the availability", async ({
  page,
}) => {
  await open(page);
  const view = page.locator('[data-view="summary"]');
  await expect(view.locator("[data-attention]")).toHaveAttribute(
    "data-attention",
    "alert",
  );
  await expect(view.locator('[data-alert="1"]')).toBeVisible();
  await expect(view.locator("[data-volume]")).toHaveCount(2);
  await expect(view.locator('[data-volume="Biblioteca"]')).toHaveAttribute(
    "data-level",
    "high",
  );
  await expect(view.locator("[data-resource]")).toHaveCount(4);
  // Only CPU and memory have a usual range to compare with.
  for (const [id, ranges] of [["cpu", 1], ["memory", 1], ["network", 0], ["disks", 0]]) {
    await expect(view.locator(`[data-resource="${id}"]`).getByRole("slider")).toBeVisible();
    await expect(
      view.locator(`[data-resource="${id}"] [data-usual]`),
    ).toHaveCount(Number(ranges));
  }
  await expect(view.locator('[data-change="network"]')).toHaveAttribute(
    "data-trend",
    "up",
  );
  const availability = view.locator('[data-block="availability"]');
  await expect(availability.locator("[data-day]")).toHaveCount(30);
  await expect(availability.locator("[data-group]")).toHaveCount(0);
  await availability.locator("button[aria-expanded]").first().click();
  await expect(availability.locator('[data-group="watch"]')).toBeVisible();
});

test("scrubbing one resource with the keyboard moves the four of them", async ({
  page,
}) => {
  await open(page);
  const block = page.locator("[data-scrub]");
  await expect(block).toHaveAttribute("data-scrub", "now");
  const cpu = page.locator('[data-resource="cpu"]');
  const memory = page.locator('[data-resource="memory"]');
  const present = await memory.getAttribute("data-value");
  await cpu.getByRole("slider").focus();
  await page.keyboard.press("Home");
  await expect(block).toHaveAttribute("data-scrub", "0");
  await expect(memory).not.toHaveAttribute("data-value", String(present));
  await page.keyboard.press("ArrowRight");
  await expect(block).toHaveAttribute("data-scrub", "1");
  await page.keyboard.press("Escape");
  await expect(block).toHaveAttribute("data-scrub", "now");
  await expect(memory).toHaveAttribute("data-value", String(present));
});

test("a day of the week and of the availability can be read with the keyboard", async ({
  page,
}) => {
  await open(page);
  for (const block of ['[data-change="cpu"]', '[data-block="availability"]']) {
    const slider = page.locator(block).getByRole("slider").first();
    await slider.focus();
    await page.keyboard.press("End");
    await expect(slider.locator("[data-selected]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(slider.locator("[data-selected]")).toHaveCount(0);
  }
});

test("a postponed incident is not shown as if everything were fine", async ({
  page,
}) => {
  const snooze = {
    until: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    via: "hub",
  };
  await open(page, "/", {
    ...overview,
    alerts: overview.alerts.map((alert) => ({ ...alert, resolvedAt: null, snooze })),
  });
  await expect(page.locator("[data-attention]")).toHaveAttribute(
    "data-attention",
    "postponed",
  );
});

test("without connection the cards do not present an old sample as the present", async ({
  page,
}) => {
  await open(page, "/", { ...overview, connected: false });
  await expect(page.locator('[data-resource="cpu"]')).toBeVisible();
  await expect(page.locator("[data-resource][data-value]")).toHaveCount(0);
});

test("Inicio opens Mantenimiento of its own host, not of the last one visited", async ({
  page,
}) => {
  await open(page, "/?view=maintenance&tab=status&host=apps", {
    ...overview,
    alerts: [1, 2].map((id) => ({
      ...overview.alerts[0],
      id,
      key: "release-retained",
      resolvedAt: null,
    })),
  });
  await page.locator('[data-nav="summary"]').click();
  // A second incident is a row that leads to Mantenimiento.
  await page.locator('[data-row="maintenance"]').first().click();
  await expect(page.locator('[data-view="maintenance"]')).toBeVisible();
  expect(new URL(page.url()).searchParams.get("host")).toBeNull();
});

test("the summary fits a phone without scrolling sideways", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.locator('[data-block="availability"]')).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("on a phone the navigation stays at the bottom and hides no content", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.locator('[data-block="availability"]')).toBeVisible();
  const nav = page.locator("nav:has([data-nav])");
  const bottom = () =>
    nav.evaluate((bar) => Math.round(bar.getBoundingClientRect().bottom));
  expect(await bottom()).toBe(844);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect(await bottom()).toBe(844);
  // At the end of the page, the last block is above the bar.
  const content = await page.locator('[data-view="summary"]').boundingBox();
  const bar = await nav.boundingBox();
  expect(content && bar && content.y + content.height <= bar.y).toBe(true);
  // A short page keeps it there too.
  await page.locator('[data-nav="maintenance"]').click();
  await expect(page.locator('[data-view="maintenance"]')).toBeVisible();
  expect(await bottom()).toBe(844);
});

test("resources draws the chosen measure, its views and who uses it", async ({
  page,
}) => {
  await open(page, "/?view=resources");
  const view = page.locator('[data-view="resources"]');
  const explorer = view.locator("[data-explorer]");
  await expect(explorer).toHaveAttribute("data-explorer", "cpu");
  await expect(view.locator("[data-measure]")).toHaveCount(4);
  const chart = view.getByRole("slider");
  await expect(chart).toHaveAttribute("data-points", String(history.length));
  // The sensor is over its threshold.
  await expect(view.locator("[data-temperature]")).toHaveAttribute(
    "data-level",
    "high",
  );

  // qbittorrent weighs more than jellyfin on CPU; the stopped one has no row.
  const who = view.locator("[data-who]");
  await expect(who.locator('[data-container="qbittorrent"]')).toHaveAttribute(
    "data-place",
    "0",
  );
  await expect(who.locator('[data-container="tdarr"]')).toHaveCount(0);
  await expect(who).toHaveAttribute("data-who", "5");
  await who.locator("button[aria-expanded]").click();
  await expect(who).toHaveAttribute("data-who", "6");
  const jellyfin = who.locator('[data-container="jellyfin"] button');
  await jellyfin.click();
  await expect(jellyfin).toHaveAttribute("aria-pressed", "true");
  await expect(view.locator('[data-lit="jellyfin"]')).toBeVisible();

  // Disks have no containers behind them, but they have three views.
  await view.locator('[data-measure="disks"]').click();
  await expect(explorer).toHaveAttribute("data-explorer", "disks");
  expect(new URL(page.url()).searchParams.get("measure")).toBe("disks");
  await expect(view.locator("[data-drives]")).toBeVisible();
  await expect(view.locator('[data-latency="nvme0n1"]')).toBeVisible();
  const views = view.getByRole("group", { name: "Qué ver" }).getByRole("button");
  await expect(views).toHaveCount(3);
  await views.nth(1).click();
  await expect(explorer).toHaveAttribute("data-lens", "wait");
  await page.reload();
  await expect(explorer).toHaveAttribute("data-explorer", "disks");

  await expect(view.locator('[data-volume="Biblioteca"]')).toHaveAttribute(
    "data-level",
    "high",
  );
  await expect(
    view.locator('[data-volume="Datos"]').getByRole("meter"),
  ).toHaveAttribute("aria-valuenow", "25");
  await expect(view.locator("[data-smart-disks]")).toBeVisible();
  await expect(view.locator("[data-raid]")).toHaveCount(0);
});

test("the resources chart is read with the keyboard, the mouse and a finger", async ({
  page,
}) => {
  await open(page, "/?view=resources");
  const explorer = page.locator("[data-explorer]");
  const chart = explorer.getByRole("slider");
  const last = history.length - 1;
  await expect(explorer).toHaveAttribute("data-at", "now");
  await chart.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(explorer).toHaveAttribute("data-at", String(last - 1));
  await page.keyboard.press("Home");
  await expect(chart).toHaveAttribute("aria-valuenow", "0");
  await page.keyboard.press("Escape");
  await expect(explorer).toHaveAttribute("data-at", "now");

  const box = (await chart.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 60);
  await expect(explorer).not.toHaveAttribute("data-at", "now");
  await page.mouse.move(box.x, box.y - 200);
  await expect(explorer).toHaveAttribute("data-at", "now");

  // After a tap the reading stays until the next touch elsewhere.
  const touch = { pointerType: "touch", bubbles: true, clientX: box.x + box.width / 3, clientY: box.y + 60 };
  await chart.dispatchEvent("pointerdown", touch);
  await chart.dispatchEvent("pointerleave", touch);
  await expect(explorer).not.toHaveAttribute("data-at", "now");
  await page.locator("h1").dispatchEvent("pointerdown", touch);
  await expect(explorer).toHaveAttribute("data-at", "now");

  // A finger that ends up scrolling the page leaves no reading behind.
  await chart.dispatchEvent("pointerdown", touch);
  await expect(explorer).not.toHaveAttribute("data-at", "now");
  await chart.dispatchEvent("pointercancel", touch);
  await expect(explorer).toHaveAttribute("data-at", "now");
});

test("a past reading uses the memory the host had then", async ({ page }) => {
  await open(page, "/?view=resources&measure=memory", {
    ...overview,
    history: history.map((point, i) => ({
      ...point,
      memoryTotal: i === 0 ? null : 8 * GB,
    })),
  });
  const explorer = page.locator("[data-explorer]");
  const total = explorer.locator("[data-memory-total]");
  await expect(total).toHaveAttribute("data-memory-total", String(16 * GB));
  await explorer.getByRole("slider").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(total).toHaveAttribute("data-memory-total", String(8 * GB));
  // Stored before the hub kept it: the size is not made up.
  await page.keyboard.press("Home");
  await expect(explorer).toHaveAttribute("data-at", "0");
  await expect(total).toHaveCount(0);
});

for (const connected of [true, false]) {
  test(`the figures of Recursos do not wait for the history (connected: ${connected})`, async ({
    page,
  }) => {
    await open(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/overview*", async (route) => {
      const read = new URL(route.request().url()).searchParams.has("range");
      if (read) await held;
      await route
        .fulfill({
          json: { ...overview, connected, history: read ? history : [] },
        })
        .catch(() => {});
    });
    await page.reload();
    await expect(page.locator('[data-view="summary"] [data-resource="cpu"]')).toBeVisible();
    await page.locator('[data-nav="resources"]').click();
    await expect(page.locator('[data-chart="empty"]')).toHaveAttribute("aria-busy", "true");
    await expect(page.locator('[data-measure="cpu"]')).toHaveAttribute(
      "data-value",
      String(overview.latest.cpu),
    );
    await expect(page.locator('[data-who] [data-container="jellyfin"]')).toBeVisible();
    release();
    await expect(page.locator("[data-explorer]").getByRole("slider")).toBeVisible();
  });
}

test.describe("on a device in another time zone", () => {
  test.use({ timezoneId: "America/Los_Angeles" });
  test("the resources chart is read in the time of Madrid", async ({ page }) => {
    await open(page, "/?view=resources");
    const explorer = page.locator("[data-explorer]");
    await explorer.getByRole("slider").focus();
    await page.keyboard.press("Home");
    const time = explorer.locator("time");
    const at = await time.getAttribute("datetime");
    await expect(time).toHaveText(
      new Date(at!).toLocaleTimeString("es", {
        timeZone: "Europe/Madrid",
        hour: "2-digit",
        minute: "2-digit",
      }),
    );
  });
});

test("resources names the array that lost a disk", async ({ page }) => {
  await open(page, "/?view=resources", {
    ...overview,
    latest: {
      ...overview.latest,
      raid: [
        { ...overview.latest.raid[0] },
        { ...overview.latest.raid[1], degraded: 1 },
      ],
    },
  });
  await expect(page.locator("[data-raid]")).toHaveCount(1);
  await expect(page.locator('[data-raid="md2"]')).toBeVisible();
});

test("Inicio opens Recursos on the measure of the card", async ({ page }) => {
  await open(page);
  await page.locator('[data-resource="memory"] h2 button').click();
  await expect(page.locator("[data-explorer]")).toHaveAttribute(
    "data-explorer",
    "memory",
  );
});

test("on a phone the period picker has equal columns and the tables become compact rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, table] of [
    ["/?view=resources", "[data-volume-table]"],
  ]) {
    await open(page, path);
    await expect(page.locator(table)).toBeVisible();
    await expect(page.locator(`${table} thead`)).toBeHidden();
    // The period picker spans the panel in equal columns.
    const picker = page.locator('[role="group"]:has([data-range])');
    const widths = await picker
      .locator("button")
      .evaluateAll((buttons) =>
        buttons.map((b) => Math.round(b.getBoundingClientRect().width)),
      );
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    const row = page.locator(`${table} tbody tr`).first();
    // A compact row keeps the name and its key value; the other columns go.
    await expect(row.locator("td").first()).toBeVisible();
    await expect(row.locator("td").last()).toBeVisible();
    await expect(row.locator("td").nth(1)).toBeHidden();
    const box = await row.boundingBox();
    expect(box && box.x + box.width).toBeLessThanOrEqual(390);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
});

test("the five history periods are offered and each one reloads its range", async ({
  page,
}) => {
  const ranges = await open(page, "/?view=resources");
  const ids = ["1h", "6h", "24h", "7d", "30d"];
  await expect(page.locator("[data-range]")).toHaveCount(ids.length);
  for (const id of ids.toReversed()) {
    await range(page, id).click();
    await expect(range(page, id)).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => ranges.at(-1)).toBe(id);
  }
});

/** Opens the summary with a frozen page clock, right after the first poll. */
async function openFrozen(page: Page) {
  await page.clock.install();
  const requests = await open(page);
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 100);
  return requests;
}

/** Advances the page clock and reports how many polls happened meanwhile. */
async function pollsDuring(page: Page, requests: string[], ms: number) {
  const before = requests.length;
  await page.clock.runFor(ms);
  await page.waitForTimeout(400);
  return requests.length - before;
}

test("the overview is polled every 5 s while the tab is visible", async ({
  page,
}) => {
  const requests = await openFrozen(page);
  expect(await pollsDuring(page, requests, 3_000)).toBe(0);
  expect(await pollsDuring(page, requests, 2_000)).toBe(1);
  expect(await pollsDuring(page, requests, 5_000)).toBe(1);
});

test("a hidden tab slows the overview polling to every 30 s", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
  });
  const requests = await openFrozen(page);
  expect(await pollsDuring(page, requests, 25_000)).toBe(0);
  expect(await pollsDuring(page, requests, 5_000)).toBe(1);
});
