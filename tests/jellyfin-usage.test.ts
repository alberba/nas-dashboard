import { Client } from "pg";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { seedJellyfin } from "../scripts/demo/seed";
import { readSessions, type PlayingSession } from "@/lib/jellyfin/sessions";
import { startFakeApp } from "../scripts/demo/fake-app";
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
          ? { user: { id: "u", name: "Test", email: "test@hub.invalid" } }
          : null,
      ),
    },
  },
  bootstrapAuth: { api: { signUpEmail: vi.fn() } },
  origins: ["http://localhost:3000"],
}));

const baseUrl = testDatabaseUrl();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const config = { url: "http://jellyfin.invalid", apiKey: "test" };

function playing(changes: Partial<PlayingSession> = {}): PlayingSession {
  return {
    id: "device-film",
    itemId: "film",
    imageId: "film",
    kind: "movie",
    title: "Metrópolis",
    episode: null,
    user: "Marta",
    device: "TV",
    deviceKind: "tv",
    paused: false,
    positionMs: 0,
    runtimeMs: 2 * HOUR,
    quality: null,
    bitrate: null,
    conversion: null,
    ...changes,
  };
}

describe.skipIf(!baseUrl)("Jellyfin usage history", () => {
  let context: TestDatabase;
  let database: typeof import("@/lib/db");
  let history: typeof import("@/lib/jellyfin/history");
  let usage: typeof import("@/lib/jellyfin/usage");
  let routes: typeof import("../src/app/api/[...path]/route");
  let recorder: { stop: () => Promise<void> } | null = null;
  let logged: string[];
  /** What the fake Jellyfin answers; an error means it does not. */
  let answer: typeof readSessions;
  let reads: number;
  /** The last reading and the last write, to wait for both. */
  let reading: Promise<unknown>;
  let writing: Promise<unknown>;

  beforeAll(async () => {
    context = await createTestDatabase(baseUrl!);
    vi.stubEnv("DATABASE_URL", context.url);
    database = await import("@/lib/db");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(database.db, { migrationsFolder: "./drizzle" });
    history = await import("@/lib/jellyfin/history");
    usage = await import("@/lib/jellyfin/usage");
    routes = await import("../src/app/api/[...path]/route");
  }, 60_000);

  beforeEach(() => {
    // Only the clock and the recorder's timer: the driver keeps the real ones.
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    logged = [];
    reads = 0;
    reading = writing = Promise.resolve();
    session.active = true;
  });

  afterEach(async () => {
    await recorder?.stop();
    recorder = null;
    vi.useRealTimers();
    await database.pool.query("TRUNCATE jellyfin_plays, jellyfin_coverage");
  });

  afterAll(async () => {
    await database?.pool.end();
    if (context) await dropTestDatabase(context);
    vi.unstubAllEnvs();
  });

  function start() {
    recorder = history.startJellyfinRecorder({
      config,
      db: {
        execute: database.db.execute.bind(database.db),
        transaction: ((...args: Parameters<typeof database.db.transaction>) => {
          const write = database.db.transaction(...args);
          writing = write;
          return write;
        }) as typeof database.db.transaction,
      },
      signal: new AbortController().signal,
      log: (line) => logged.push(line),
      read: async (...args) => {
        reads += 1;
        const sessions = answer(...args);
        reading = sessions;
        return sessions;
      },
    });
  }

  const shows = (...sessions: PlayingSession[]) => {
    answer = async () => sessions;
  };
  const fails = () => {
    answer = async () => {
      throw new Error("down");
    };
  };
  const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
  /** Waits for the reading in course and its write; one that hangs is left. */
  async function settle() {
    const hung = new Promise((resolve) => setTimeout(resolve, 5));
    await Promise.race([reading.catch(() => undefined), hung]);
    await nextTurn();
    await writing;
    await nextTurn();
  }

  /** Lets the time pass, one reading at a time. */
  async function pass(ms: number) {
    for (let left = ms; left > 0; left -= 15 * SECOND) {
      vi.advanceTimersByTime(Math.min(left, 15 * SECOND));
      await settle();
    }
  }

  async function startAt(at: string) {
    vi.setSystemTime(new Date(at));
    start();
    await settle();
  }

  const plays = async () =>
    (
      await database.pool.query<{
        person: string;
        device: string;
        title: string;
        watched: number;
        converted: number;
      }>(
        `SELECT person, device, title, "watchedMs"::int AS watched, "convertedMs"::int AS converted
         FROM jellyfin_plays ORDER BY id`,
      )
    ).rows;
  const read = () => usage.readUsage(database.db);
  const dayOf = async (day: string) =>
    (await read()).days.find((entry) => entry.day === day);

  it("reads at least every 30 seconds and stores one row per playback", async () => {
    shows(
      playing({ conversion: { video: true, audio: false, reasons: [] } }),
      playing({ id: "device-2", user: "Dani", device: "Portátil" }),
    );
    await startAt("2026-12-10T20:00:00Z");
    await pass(2 * MINUTE);

    expect(reads).toBeGreaterThanOrEqual(5);
    expect(await plays()).toEqual([
      { person: "Marta", device: "TV", title: "Metrópolis", watched: 2 * MINUTE, converted: 2 * MINUTE },
      { person: "Dani", device: "Portátil", title: "Metrópolis", watched: 2 * MINUTE, converted: 0 },
    ]);
    expect((await read()).week).toEqual({
      hours: 4 / 60,
      convertedShare: 0.5,
    });
  });

  it("leaves music out of the history but not out of what is playing", async () => {
    const item = (n: number, Type: string) => ({
      Id: `s${n}`,
      UserName: "Marta",
      DeviceName: "TV",
      NowPlayingItem: { Id: String(n).repeat(32), Name: Type, Type },
      PlayState: { IsPaused: false },
    });
    const app = await startFakeApp(
      { "/Sessions": () => [item(1, "Audio"), item(2, "Movie")] },
      () => true,
    );
    try {
      const jellyfin = { url: app.url, apiKey: "test" };
      expect(await readSessions(jellyfin)).toHaveLength(2);

      answer = (_, options) => readSessions(jellyfin, options);
      vi.setSystemTime(new Date("2026-12-10T20:00:00Z"));
      start();
      await reading;
      await settle();
      vi.advanceTimersByTime(15 * SECOND);
      await reading;
      await settle();
      expect(await plays()).toMatchObject([
        { title: "Movie", watched: 15 * SECOND },
      ]);
    } finally {
      await app.close();
    }
  });

  it("counts no paused time, using the position when the pause changed", async () => {
    shows(playing({ positionMs: 0 }));
    await startAt("2026-12-10T20:00:00Z");
    await pass(30 * SECOND);
    shows(playing({ paused: true, positionMs: 5 * SECOND }));
    await pass(15 * SECOND);
    await pass(5 * MINUTE);
    // Moving along the film while it is paused is not watching it.
    shows(playing({ paused: true, positionMs: 60 * SECOND }));
    await pass(15 * SECOND);

    expect((await plays())[0].watched).toBe(35 * SECOND);

    shows(playing({ positionMs: 64 * SECOND }));
    await pass(15 * SECOND);
    expect(await plays()).toMatchObject([{ watched: 39 * SECOND }]);
  });

  it("counts nothing around a failed reading and says so once", async () => {
    shows(playing());
    await startAt("2026-12-10T20:00:00Z");
    await pass(MINUTE);
    // One failure leaves the good readings close enough to look consecutive.
    fails();
    await pass(15 * SECOND);
    shows(playing());
    await pass(15 * SECOND);
    expect(await plays()).toMatchObject([{ watched: MINUTE }]);

    await pass(30 * SECOND);
    expect(await plays()).toMatchObject([{ watched: MINUTE + 30 * SECOND }]);
    fails();
    await pass(MINUTE);
    expect(logged).toHaveLength(2);
  });

  it("counts nothing across a long gap between two good readings", async () => {
    shows(playing());
    await startAt("2026-12-10T20:00:00Z");
    await pass(MINUTE);
    vi.setSystemTime(Date.now() + 10 * MINUTE);
    await pass(15 * SECOND);
    expect(await plays()).toMatchObject([{ watched: MINUTE }]);
    await pass(15 * SECOND);
    expect(await plays()).toMatchObject([{ watched: MINUTE + 15 * SECOND }]);
  });

  it("stops counting a minute after the client vanishes, until it is back", async () => {
    // The clock of Jellyfin is an hour behind and only its changes matter.
    const checkIn = () => new Date(Date.now() - HOUR).toISOString();
    answer = async () => [playing({ positionMs: Date.now(), checkIn: checkIn() })];
    await startAt("2026-12-10T20:00:00Z");
    await pass(2 * MINUTE);
    // Jellyfin goes on moving the position by itself.
    const lost = checkIn();
    answer = async () => [playing({ positionMs: Date.now(), checkIn: lost })];
    await pass(2 * MINUTE);
    expect(await plays()).toMatchObject([{ watched: 3 * MINUTE }]);
    // A failed reading does not give it another minute.
    const vanished = answer;
    fails();
    await pass(15 * SECOND);
    answer = vanished;
    await pass(2 * MINUTE);
    expect(await plays()).toMatchObject([{ watched: 3 * MINUTE }]);

    answer = async () => [playing({ positionMs: Date.now(), checkIn: checkIn() })];
    await pass(MINUTE);
    expect(await plays()).toMatchObject([{ watched: 4 * MINUTE }]);
  });

  it("continues the same row after a restart", async () => {
    shows(playing());
    await startAt("2026-12-10T20:00:00Z");
    await pass(MINUTE);
    await recorder!.stop();
    vi.setSystemTime(Date.now() + 20 * SECOND);
    start();
    await settle();
    await pass(MINUTE);
    expect(await plays()).toMatchObject([{ watched: 2 * MINUTE }]);
  });

  it("starts another row when the same film is played again later", async () => {
    shows(playing());
    await startAt("2026-12-10T10:00:00Z");
    await pass(30 * SECOND);
    shows();
    await pass(15 * SECOND);
    vi.setSystemTime(Date.now() + 5 * HOUR);
    shows(playing());
    await pass(45 * SECOND);
    expect(await plays()).toHaveLength(2);
  });

  it("keeps a single reading in course while Jellyfin hangs", async () => {
    let release = () => {};
    answer = () =>
      new Promise((resolve) => {
        release = () => resolve([]);
      });
    await startAt("2026-12-10T20:00:00Z");
    await pass(MINUTE);
    expect(reads).toBe(1);
    release();
    await settle();
    await pass(15 * SECOND);
    expect(reads).toBe(2);
    release();
  });

  it("splits a playback that crosses midnight in Madrid", async () => {
    shows(playing());
    await startAt("2026-12-10T22:59:35Z");
    await pass(MINUTE);
    expect((await dayOf("2026-12-10"))!.hours).toBeCloseTo(25 / 3600);
    expect((await dayOf("2026-12-11"))!.hours).toBeCloseTo(35 / 3600);
    const { hourly } = await read();
    expect(hourly[23]).toBeCloseTo(25 / 3600);
    expect(hourly[0]).toBeCloseTo(35 / 3600);
    expect(await plays()).toHaveLength(1);
  });

  it("joins the repeated hour in October and skips the missing one in March", async () => {
    shows(playing());
    // 2:59:30 summer time, then 2:00 again in winter time.
    await startAt("2026-10-25T00:59:30Z");
    await pass(MINUTE);
    let result = await read();
    expect(result.hourly[2]).toBeCloseTo(60 / 3600);
    expect((await dayOf("2026-10-25"))!.hours).toBeCloseTo(60 / 3600);
    await recorder!.stop();
    await database.pool.query("TRUNCATE jellyfin_plays, jellyfin_coverage");

    // 1:59:30 winter time, then 3:00.
    await startAt("2027-03-28T00:59:30Z");
    await pass(MINUTE);
    result = await read();
    expect(result.hourly.slice(1, 4).map((h) => Math.round(h * 3600))).toEqual([
      30, 0, 30,
    ]);
    expect(result.days).toHaveLength(30);
    expect(new Set(result.days.map(({ day }) => day)).size).toBe(30);
  });

  it("tells a day without playbacks from a day without data", async () => {
    vi.setSystemTime(new Date("2026-12-10T11:00:00Z"));
    const empty = await read();
    expect(empty.since).toBeNull();
    expect(empty.days).toHaveLength(30);
    expect(empty.days.every(({ hours }) => hours === null)).toBe(true);

    await database.pool.query(
      `INSERT INTO jellyfin_coverage VALUES
        ('2026-12-07', '2026-12-07T22:00:00Z', $1), ('2026-12-08', '2026-12-07T23:00:00Z', $2),
        ('2026-12-10', '2026-12-09T23:00:00Z', $3)`,
      [HOUR, 24 * HOUR, 12 * HOUR],
    );
    const { since, days } = await read();
    expect(since).toBe("2026-12-07T22:00:00.000Z");
    expect(days.slice(-4)).toEqual([
      { day: "2026-12-07", hours: null, converted: null },
      { day: "2026-12-08", hours: 0, converted: 0 },
      { day: "2026-12-09", hours: null, converted: null },
      { day: "2026-12-10", hours: 0, converted: 0 },
    ]);
  });

  it("adds up the episodes of a series and orders people and titles", async () => {
    const episode = (id: string, user: string) =>
      playing({ id: `${user}-${id}`, itemId: id, imageId: "poster", kind: "series", title: "Serie", user });
    shows(episode("e1", "Marta"), playing({ id: "x", user: "Dani" }));
    await startAt("2026-12-10T20:00:00Z");
    await pass(30 * SECOND);
    shows(episode("e2", "Marta"), episode("e1", "Lucía"));
    await pass(45 * SECOND);
    const { top, people } = await read();
    expect(top).toMatchObject([
      { title: "Serie", imageId: "poster", people: 2 },
      { title: "Metrópolis", id: "film", people: 1 },
    ]);
    expect(top[0].hours).toBeCloseTo(90 / 3600);
    expect(people.map(({ name }) => name)).toEqual(["Marta", "Dani", "Lucía"]);
  });

  it("deletes what is older than 12 months and nothing else", async () => {
    vi.useRealTimers();
    for (const [age, day] of [
      ["12 months 1 day", "old"],
      ["11 months 28 days", "recent"],
    ]) {
      await database.pool.query(
        `INSERT INTO jellyfin_plays ("playbackId", "itemId", kind, title, person, device, "startedAt", "lastSeenAt", "watchedMs", "convertedMs", hours)
         VALUES ('p', 'i', 'movie', $2, 'Marta', 'TV', now() - $1::interval, now() - $1::interval, 1, 0, '{}')`,
        [age, day],
      );
      await database.pool.query(
        `INSERT INTO jellyfin_coverage VALUES ($2, now() - $1::interval, 1)`,
        [age, day],
      );
    }
    await history.pruneJellyfinHistory(database.db);
    expect((await plays()).map(({ title }) => title)).toEqual(["recent"]);
    const { rows } = await database.pool.query("SELECT day FROM jellyfin_coverage");
    expect(rows).toEqual([{ day: "recent" }]);
  });

  it("invents a month for the demo", async () => {
    vi.useRealTimers();
    const client = new Client({ connectionString: context.url });
    await client.connect();
    try {
      await seedJellyfin(client);
    } finally {
      await client.end();
    }
    const result = await read();
    expect(result.days.filter(({ hours }) => hours === null)).toHaveLength(1);
    expect(result.days.filter(({ hours }) => (hours ?? 0) > 0).length).toBeGreaterThan(15);
    expect(result.days.every(({ hours }) => (hours ?? 0) < 24)).toBe(true);
    expect(result.people).toHaveLength(3);
    expect(result.top.length).toBeGreaterThan(4);
  });

  describe("GET /api/jellyfin/usage", () => {
    const get = () =>
      routes.GET(new NextRequest("http://localhost/api/jellyfin/usage"), {
        params: Promise.resolve({ path: ["jellyfin", "usage"] }),
      });
    beforeEach(() => {
      vi.useRealTimers();
      vi.stubEnv("JELLYFIN_URL", "http://127.0.0.1:1");
      vi.stubEnv("JELLYFIN_API_KEY", "test-only-jellyfin-key");
    });

    it("answers from the hub's history while Jellyfin is down", async () => {
      const response = await get();
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ since: null, people: [] });
    });

    it("gives neither the key nor the address", async () => {
      const client = new Client({ connectionString: context.url });
      await client.connect();
      try {
        await seedJellyfin(client);
      } finally {
        await client.end();
      }
      const text = await (await get()).text();
      expect(JSON.parse(text).people).toHaveLength(3);
      expect(text).not.toContain("test-only-jellyfin-key");
      expect(text).not.toContain("127.0.0.1:1");
    });

    it("needs a session and a configured Jellyfin", async () => {
      session.active = false;
      expect((await get()).status).toBe(401);
      session.active = true;
      vi.stubEnv("JELLYFIN_URL", "");
      vi.stubEnv("JELLYFIN_API_KEY", "");
      expect((await get()).status).toBe(404);
    });
  });
});
