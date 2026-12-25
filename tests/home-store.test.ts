import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeOverview } from "@/lib/home-types";
import { SERVICE_GROUPS, serviceGroupOf } from "@/lib/service-groups";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from "./database";

const session = vi.hoisted(() => ({ active: true }));
vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: vi.fn(async () =>
        session.active
          ? {
              user: { id: "test-user", name: "Test", email: "test@hub.invalid" },
              session: { id: "test-session" },
            }
          : null,
      ),
    },
  },
  bootstrapAuth: { api: { signUpEmail: vi.fn() } },
  origins: ["http://localhost:3000"],
}));

const baseUrl = testDatabaseUrl();
const HOST = "nas-home";
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const at = (iso: string) => Date.parse(iso);
/** 13:07 in Madrid, winter time. */
const NOW = at("2026-02-20T12:07:00Z");

describe("service groups", () => {
  it.each([
    ["jellyfin", "watch"],
    ["seerr", "watch"],
    ["jellyseerr", "watch"],
    ["radarr-4k", "organize"],
    ["sonarr", "organize"],
    ["bazarr", "organize"],
    ["prowlarr", "search"],
    ["jackett", "search"],
    ["flaresolverr", "search"],
    ["qbittorrent-books", "download"],
    ["qui", "download"],
    ["gluetun", "download"],
    ["tdarr_node", "convert"],
    ["quiet", "support"],
    ["constructor", "support"],
  ])("%s -> %s", (name, group) => {
    expect(serviceGroupOf(name)).toBe(group);
  });
});

describe.skipIf(!baseUrl)("home store", () => {
  let context: TestDatabase;
  let db: typeof import("@/lib/db").db;
  let pool: typeof import("@/lib/db").pool;
  let schema: typeof import("@/lib/schema");
  let store: typeof import("@/lib/home-store");
  let routes: typeof import("../src/app/api/[...path]/route");

  type Sample = Partial<typeof import("@/lib/schema").sampleRollups.$inferInsert>;

  /** One rollup per 15 minutes in `[from, to)`. */
  async function seed(
    from: number,
    to: number,
    values: (time: number) => Sample | null = () => ({}),
    hostId = HOST,
    containers: string[] = [],
  ) {
    const rows = [];
    for (let time = from; time < to; time += 15 * MINUTE) {
      const value = values(time);
      if (value)
        rows.push({ hostId, bucket: new Date(time), n: 30, cpu: 10, memory: 50, ...value });
    }
    for (let index = 0; index < rows.length; index += 1000)
      await db.insert(schema.sampleRollups).values(rows.slice(index, index + 1000));
    const listed = rows.flatMap(({ bucket }) =>
      containers.map((container) => ({ hostId, container, bucket, n: 30 })),
    );
    for (let index = 0; index < listed.length; index += 1000)
      await db.insert(schema.containerRollups).values(listed.slice(index, index + 1000));
  }

  async function incident(
    key: string,
    from: number,
    to: number | null,
    extra: Partial<typeof import("@/lib/schema").incidents.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(schema.incidents)
      .values({
        hostId: HOST,
        key,
        title: key,
        detail: "",
        severity: "warning",
        fingerprint: key,
        at: new Date(from),
        resolvedAt: to === null ? null : new Date(to),
        ...extra,
      })
      .returning();
    return row.id;
  }

  const read = (expectedContainers: string[] = [], now = NOW) =>
    store.readHome(db, HOST, { expectedContainers }, now);
  const service = (home: HomeOverview, name: string) =>
    home.availability.groups
      .flatMap((group) => group.services)
      .find((item) => item.container === name)!;
  const change = (home: HomeOverview, id: string) =>
    home.week.find((item) => item.id === id);

  beforeAll(async () => {
    process.env.NAS_HOSTS = JSON.stringify(
      [HOST, "apps"].map((id) => ({
        id,
        name: id,
        role: "instance",
        url: "http://127.0.0.1:9",
        token: id.padEnd(32, "a"),
      })),
    );
    context = await createTestDatabase(baseUrl!);
    process.env.DATABASE_URL = context.url;
    // A session outside UTC proves that no comparison depends on it.
    await context.admin.query(
      `ALTER DATABASE "${context.database}" SET timezone TO 'America/New_York'`,
    );
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    ({ db, pool } = await import("@/lib/db"));
    await migrate(db, { migrationsFolder: "./drizzle" });
    schema = await import("@/lib/schema");
    store = await import("@/lib/home-store");
    routes = await import("../src/app/api/[...path]/route");
  }, 60_000);

  beforeEach(async () => {
    session.active = true;
    await db.execute(
      sql`TRUNCATE sample_rollups, container_rollups, incidents, configuration CASCADE`,
    );
  });

  afterAll(async () => {
    await pool?.end();
    if (context) await dropTestDatabase(context);
    delete process.env.NAS_HOSTS;
  });

  describe("day", () => {
    it("keeps gaps as null and names the top container of each bucket", async () => {
      const gap = at("2026-02-20T06:00:00Z");
      const bucket = at("2026-02-20T08:00:00Z");
      await seed(NOW - (NOW % (15 * MINUTE)) - DAY, NOW, (time) =>
        time === gap ? null : { cpu: 20, rx: 5, tx: 7 },
      );
      await db.insert(schema.containerRollups).values([
        { hostId: HOST, container: "a", bucket: new Date(bucket), n: 1, cpu: 9, rx: 1, tx: 1 },
        { hostId: HOST, container: "b", bucket: new Date(bucket), n: 1, cpu: 3, rx: 0, tx: 40 },
        { hostId: HOST, container: "c", bucket: new Date(bucket), n: 1 },
        { hostId: "apps", container: "d", bucket: new Date(bucket), n: 1, cpu: 99, rx: 99, tx: 99 },
      ]);
      const { day } = await read();
      expect(day).toHaveLength(97);
      expect(day[0].at).toBe("2026-02-19T12:00:00.000Z");
      expect(day.at(-1)!.at).toBe("2026-02-20T12:00:00.000Z");
      const point = (time: number) => day.find((item) => Date.parse(item.at) === time)!;
      expect(point(gap)).toMatchObject({ cpu: null, memory: null, rx: null, cpuCause: null });
      expect(point(bucket)).toMatchObject({
        cpu: 20,
        rx: 5,
        tx: 7,
        cpuCause: { name: "a", value: 9 },
        networkCause: { name: "b", value: 40 },
      });
      expect(day.filter((item) => item.cpu === null)).toHaveLength(1);
    });

    it("does not show the bucket in progress as a gap before its first rollup", async () => {
      await seed(at("2026-02-19T12:00:00Z"), at("2026-02-20T12:00:00Z"));
      const { day } = await read();
      expect(day).toHaveLength(96);
      expect(day.at(-1)!.cpu).toBe(10);
    });

    it("computes the usual range near the same hour, without the last 24 hours", async () => {
      // 1 to 10 at 05:00-07:00 UTC, one value per day; 90 elsewhere and 999 today.
      await seed(NOW - (NOW % (15 * MINUTE)) - 10 * DAY, NOW, (time) => {
        if (time >= NOW - DAY) return { cpu: 999, memory: 999 };
        const hour = (time % DAY) / HOUR;
        const past = Math.ceil((NOW - DAY - time) / DAY);
        return hour >= 5 && hour <= 7 ? { cpu: past, memory: null } : { cpu: 90 };
      });
      const { day } = await read();
      const point = day.find((item) => item.at === "2026-02-20T06:00:00.000Z")!;
      // Nine days with values 1..9, each repeated nine times.
      expect(point.cpuUsual).toEqual({ low: 1, high: 9 });
      expect(point.memoryUsual).toBeNull();
      expect(day.find((item) => item.at === "2026-02-20T01:00:00.000Z")!.cpuUsual).toEqual({
        low: 90,
        high: 90,
      });
    });

    it.each([
      [6, false],
      [7, true],
    ])("with %i previous days has a range: %s", async (days, present) => {
      // The bucket at midnight in Madrid: its window covers two civil dates.
      const midnight = at("2026-02-19T23:00:00Z");
      await seed(midnight - days * DAY - HOUR, midnight - DAY + HOUR + 1, (time) => {
        const distance = Math.abs(((time - midnight + 40 * DAY + DAY / 2) % DAY) - DAY / 2);
        return distance <= HOUR ? {} : null;
      });
      const { day } = await read();
      const point = day.find((item) => Date.parse(item.at) === midnight)!;
      expect(point.cpuUsual !== null).toBe(present);
    });

    it("follows the Madrid hour across a clock change", async () => {
      // Summer time starts on 2026-03-29: 06:00 in Madrid moves from 05Z to 04Z.
      const now = at("2026-03-30T12:07:00Z");
      const change = at("2026-03-29T01:00:00Z");
      await seed(at("2026-03-15T00:00:00Z"), at("2026-03-29T12:00:00Z"), (time) => {
        const local = ((time + (time < change ? 1 : 2) * HOUR) % DAY) / HOUR;
        return { cpu: local >= 5 && local <= 7 ? 80 : 10 };
      });
      const { day } = await read([], now);
      const point = day.find((item) => item.at === "2026-03-30T04:00:00.000Z")!;
      expect(point.cpuUsual).toEqual({ low: 80, high: 80 });
    });
  });

  describe("week", () => {
    const FROM = NOW - (NOW % (15 * MINUTE)) - 14 * DAY;

    it("compares two weeks, weighting by the sample count", async () => {
      await seed(FROM, NOW, (time) =>
        time < NOW - 7 * DAY
          ? { cpu: 10, rx: 100, tx: 100 }
          : // One heavy and three light buckets per hour: (40*90 + 3*20*10) / 120.
            time % HOUR === 0
            ? { cpu: 40, n: 90, rx: 101, tx: 101 }
            : { cpu: 20, n: 10, rx: 101, tx: 101 },
      );
      const memory: [string, number, number][] = [
        ["small", 100, 300],
        ["big", 1000, 1500],
      ];
      for (const [container, before, now] of memory)
        await db.insert(schema.containerRollups).values(
          Array.from({ length: 14 }, (_, index) => ({
            hostId: HOST,
            container,
            bucket: new Date(NOW - (14 - index) * DAY + HOUR),
            n: 5,
            memory: index < 7 ? before : now,
          })),
        );
      // New this week: it has nothing to compare with.
      await db.insert(schema.containerRollups).values({
        hostId: HOST,
        container: "new",
        bucket: new Date(NOW - HOUR),
        n: 5,
        memory: 1e9,
      });
      const home = await read();
      expect(home.week.map((item) => item.id)).toEqual([
        "container-memory",
        "network",
        "cpu",
        "failures",
      ]);
      expect(change(home, "container-memory")).toMatchObject({
        container: "big",
        now: 1500,
        before: 1000,
        trend: "up",
      });
      expect(change(home, "network")).toMatchObject({ now: 202, before: 200, trend: "equal" });
      const cpu = change(home, "cpu")!;
      expect(cpu.now).toBeCloseTo(35, 0);
      expect(cpu.trend).toBe("up");
      expect(cpu.days).toHaveLength(7);
      expect(cpu.previous).toHaveLength(7);
      expect(cpu.days[0].from).toBe(new Date(NOW - 7 * DAY).toISOString());
      expect(cpu.days[6].to).toBe(new Date(NOW).toISOString());
    });

    it.each([
      [3, null, "unknown"],
      [4, 10, "up"],
    ])("with %i previous days the baseline is %s", async (days, before, trend) => {
      await seed(NOW - 7 * DAY - days * DAY + 8 * MINUTE, NOW - 7 * DAY, () => ({ cpu: 10 }));
      await seed(NOW - 7 * DAY + 8 * MINUTE, NOW, () => ({ cpu: 20 }));
      const home = await read();
      expect(change(home, "cpu")).toMatchObject({ now: 20, before, trend });
      expect(change(home, "container-memory")).toBeUndefined();
    });

    it("counts the opened failures only once", async () => {
      await seed(FROM, NOW);
      await incident("backup-failed", NOW - HOUR, null);
      // Warnings about something that did not break.
      await incident("cpu", NOW - HOUR, null);
      await incident("disk:Sistema", NOW - HOUR, null);
      await incident("reboot-pending", NOW - HOUR, null);
      await incident("connection", NOW - 2 * DAY, NOW - 2 * DAY + HOUR, { severity: "critical" });
      await incident("disk-health", NOW - 9 * DAY, NOW - 8 * DAY);
      await incident("info", NOW - HOUR, null, { severity: "info" });
      await incident("deploy-failed", NOW - HOUR, NOW, { closedBy: "migration-dedup" });
      // A later outage inhibits the episode; it still was a failure.
      const id = await incident("container:a", NOW - 2 * DAY, NOW - DAY);
      await db.insert(schema.incidentEvents).values({
        incidentId: id,
        seq: 2,
        kind: "inhibited",
        severity: "warning",
        title: "",
        detail: "",
      });
      const failures = change(await read(), "failures")!;
      expect(failures).toMatchObject({ now: 3, before: 1, trend: "up" });
      expect(failures.days.map((day) => day.value)).toEqual([0, 0, 0, 0, 0, 2, 1]);
    });

    it("does not compare failures when a day is unknown", async () => {
      await seed(FROM, NOW, (time) =>
        time >= NOW - 10 * DAY && time < NOW - 9 * DAY ? null : {},
      );
      await incident("backup-failed", NOW - HOUR, null);
      expect(change(await read(), "failures")).toMatchObject({
        now: 1,
        before: null,
        trend: "unknown",
      });
    });

    it("returns nothing without data", async () => {
      expect((await read()).week).toEqual([]);
    });
  });

  describe("availability", () => {
    const START = at("2026-01-21T23:00:00Z");

    it("merges overlaps and splits them at the Madrid midnight", async () => {
      await seed(START, NOW, undefined, HOST, ["jellyfin", "sonarr"]);
      const midnight = at("2026-02-17T23:00:00Z");
      await incident("container:jellyfin", midnight - 30 * MINUTE, midnight + 10 * MINUTE);
      await incident("container:jellyfin", midnight - 10 * MINUTE, midnight + 20 * MINUTE);
      const home = await read(["jellyfin", "sonarr", "jellyfin"]);
      const { days, groups } = home.availability;
      expect(days).toHaveLength(30);
      expect(days[0].date).toBe("2026-01-22");
      expect(days[29].date).toBe("2026-02-20");
      const first = days.findIndex((day) => day.date === "2026-02-17");
      expect(days[first].outages).toEqual([{ container: "jellyfin", minutes: 30 }]);
      expect(days[first + 1].outages).toEqual([{ container: "jellyfin", minutes: 20 }]);
      expect(days[first].uptime).toBeCloseTo(100 - (100 * 30) / 1440 / 2, 6);
      expect(groups.map((group) => group.id)).toEqual(["watch", "organize"]);
      expect(service(home, "jellyfin").down[first]).toBe(30);
      expect(service(home, "jellyfin").uptime).toBeCloseTo(
        100 * (1 - (50 * MINUTE) / (NOW - START)),
        6,
      );
      expect(service(home, "sonarr").uptime).toBe(100);
    });

    it("clips an open outage to now and one from before the range to its start", async () => {
      await seed(START, NOW, undefined, HOST, ["a", "b"]);
      await incident("container:a", NOW - 7 * MINUTE, null);
      await incident("container:b", START - 5 * DAY, START + HOUR);
      const home = await read(["a", "b"]);
      expect(service(home, "a").down[29]).toBe(7);
      expect(service(home, "b").down[0]).toBe(60);
    });

    it("leaves unknown time out of the percentages", async () => {
      // Data only from noon of 2026-02-18, and the collector stopped all of the 19th.
      const noon = at("2026-02-18T11:00:00Z");
      const gap = at("2026-02-18T23:00:00Z");
      await seed(noon, gap, undefined, HOST, ["a"]);
      await seed(gap + DAY, NOW, undefined, HOST, ["a"]);
      await incident("container:a", noon + HOUR, noon + 4 * HOUR);
      const home = await read(["a"]);
      const { days } = home.availability;
      expect(days.slice(0, 27).every((day) => day.uptime === null)).toBe(true);
      expect(days[27].uptime).toBeCloseTo(75, 6);
      expect(days[28].uptime).toBeNull();
      expect(days[29].uptime).toBe(100);
      expect(service(home, "a").down.slice(26)).toEqual([null, 180, null, 0]);
    });

    it("counts a host outage for every service, once", async () => {
      const from = at("2026-02-19T10:00:00Z");
      // No samples while the host does not answer.
      await seed(START, NOW, (time) => (time >= from && time < from + 2 * HOUR ? null : {}), HOST, ["a", "b"]);
      await incident("connection", from, from + 2 * HOUR, { severity: "critical" });
      await incident("container:a", from - HOUR, from + HOUR);
      const home = await read(["a", "b"]);
      expect(home.availability.days[28].outages).toEqual([
        { container: null, minutes: 120 },
        { container: "a", minutes: 60 },
      ]);
      expect(service(home, "a").down[28]).toBe(180);
      expect(service(home, "b").uptime).toBeCloseTo(
        100 * (1 - (2 * HOUR) / (NOW - START)),
        6,
      );
    });

    it("uses the real length of a day with a clock change", async () => {
      // 2026-03-29 has 23 hours in Madrid.
      const start = at("2026-03-28T23:00:00Z");
      const now = at("2026-03-30T12:00:00Z");
      await seed(start, now, undefined, HOST, ["a"]);
      await incident("container:a", start, start + 23 * HOUR);
      const home = await read(["a"], now);
      expect(service(home, "a").down.slice(28)).toEqual([1380, 0]);
      expect(home.availability.days[28].uptime).toBe(0);
    });

    it("does not invent uptime before a service existed", async () => {
      await seed(START, NOW, undefined, HOST, ["a"]);
      await db.insert(schema.containerRollups).values({
        hostId: HOST,
        container: "b",
        bucket: new Date(NOW - 15 * MINUTE),
        n: 1,
      });
      const home = await read(["a", "b"]);
      expect(service(home, "b").down.slice(0, 29).every((day) => day === null)).toBe(true);
      expect(service(home, "b").down[29]).toBe(0);
    });

    it("has no uptime when nothing is watched", async () => {
      await seed(START, NOW);
      const { availability } = await read();
      expect(availability.uptime).toBeNull();
      expect(availability.groups).toEqual([]);
      expect(availability.days).toHaveLength(30);
    });
  });

  describe("route", () => {
    const get = (path: string) =>
      routes.GET(new NextRequest(`http://localhost${path}`), {
        params: Promise.resolve({ path: ["home"] }),
      });

    it("answers for the requested host with its own watched services", async () => {
      const recent = Math.floor(Date.now() / (15 * MINUTE)) * 15 * MINUTE;
      await seed(recent - HOUR, recent + 1, () => ({ cpu: 33 }), "apps");
      await db.insert(schema.configuration).values({
        hostId: "apps",
        id: "settings",
        value: { expectedContainers: ["jellyfin"], initialized: true } as never,
      });
      const response = await get("/api/home?host=apps");
      expect(response.status).toBe(200);
      const body = (await response.json()) as HomeOverview;
      expect(body.day.at(-1)!.cpu).toBe(33);
      expect(body.availability.groups[0].services[0].container).toBe("jellyfin");
      const other = (await (await get(`/api/home?host=${HOST}`)).json()) as HomeOverview;
      expect(other.day.every((point) => point.cpu === null)).toBe(true);
    });

    it("rejects an unknown host and an anonymous caller", async () => {
      expect((await get("/api/home?host=ghost")).status).toBe(404);
      session.active = false;
      expect((await get("/api/home")).status).toBe(401);
    });
  });

  it("groups cover every id once", () => {
    expect(new Set(SERVICE_GROUPS.map((group) => group.id)).size).toBe(6);
  });
});
