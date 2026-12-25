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
import { startFakeApp, type FakeAnswer } from "../scripts/demo/fake-app";
import { seedLibrary } from "../scripts/demo/seed";
import { JellyfinUnavailable } from "@/lib/jellyfin/client";
import type { JellyfinLibrarySummary } from "@/lib/jellyfin/library";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from "./database";

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn(async () => ({ user: { id: "u" } })) } },
  bootstrapAuth: { api: { signUpEmail: vi.fn() } },
  origins: ["http://localhost:3000"],
}));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GB = 1e9;
const now = Date.parse("2026-12-24T12:00:00Z");
const id = (n: number) => n.toString(16).padStart(32, "0");
const [marta, dani, lucia] = [id(0xa1), id(0xa2), id(0xa3)];

const source = (n: number, gb: number, video: object | null = {}) => ({
  Id: id(n),
  Size: gb * GB,
  MediaStreams: [
    { Type: "Audio", Codec: "eac3" },
    ...(video
      ? [{ Type: "Video", Codec: "hevc", Width: 3840, Height: 1600, ...video }]
      : []),
  ],
});
type Item = Record<string, unknown> & { Id: string; Type: string };
const film = (n: number, gb: number, over: object = {}): Item => ({
  Id: id(n),
  Name: `Film ${n}`,
  Type: "Movie",
  DateCreated: new Date(now - 30 * DAY + n).toISOString(),
  ImageTags: { Primary: "tag" },
  MediaSources: [source(n, gb)],
  ...over,
});
const show = (n: number): Item => ({ ...film(n, 0), Type: "Series", MediaSources: undefined });
const episode = (n: number, series: number, gb: number): Item => ({
  ...film(n, gb),
  Type: "Episode",
  SeriesId: id(series),
  SeriesName: `Film ${series}`,
});

const untouched = { Played: false, PlaybackPositionTicks: 0, PlayCount: 0 };
type Started = Record<string, Record<string, object>>;

/** A Jellyfin whose content the test may change before any request. */
class Fake {
  items: Item[] = [];
  users = [marta, dani];
  /** Films in a collection. */
  collection: string[] = [];
  /** By person and item. */
  started: Started = {};
  requests: URL[] = [];
  before: (url: URL, count: number) => void = () => {};

  answer = ({ url }: { url: URL }): FakeAnswer => {
    this.requests.push(url);
    this.before(url, this.requests.length);
    if (url.pathname === "/Users") return this.users.map((Id) => ({ Id }));
    const user = url.searchParams.get("userId");
    if (user && !this.users.includes(user)) return null;
    const types = url.searchParams.get("includeItemTypes")!.split(",");
    const start = Number(url.searchParams.get("startIndex"));
    const limit = Number(url.searchParams.get("limit"));
    let found = this.items.filter((item) => types.includes(item.Type));
    // Without this parameter it gives the collection instead of its films.
    if (this.collection.length && url.searchParams.get("collapseBoxSetItems") !== "false")
      found = [
        film(0xc0, 0, { Type: "BoxSet", MediaSources: undefined }),
        ...found.filter((item) => !this.collection.includes(item.Id)),
      ];
    return {
      Items: found.slice(start, start + limit).map((item) =>
        user
          ? { Id: item.Id, UserData: this.started[user]?.[item.Id] ?? untouched }
          : item,
      ),
      TotalRecordCount: found.length,
    };
  };
  readings = (user: string | null) =>
    this.requests.filter(
      (url) =>
        url.pathname === "/Items" && url.searchParams.get("userId") === user,
    ).length;
}

const { readLibrary, refreshLibrary, startJellyfinLibrary } = await import(
  "@/lib/jellyfin/library"
);

let jellyfin: Fake;
let app: Awaited<ReturnType<typeof startFakeApp>>;
let config: { url: string; apiKey: string };
beforeEach(async () => {
  jellyfin = new Fake();
  app = await startFakeApp({
    "/Users": jellyfin.answer,
    "/Items": jellyfin.answer,
  });
  config = { url: app.url, apiKey: "test-only-jellyfin-key" };
});
afterEach(() => app.close());

const read = () => readLibrary(config, { pauseMs: 0, now });
const unseenIds = (summary: JellyfinLibrarySummary) =>
  summary.unseen.map((item) => item.id);

describe("Jellyfin library summary", () => {
  it.each([
    ["watched", { ...untouched, Played: true }],
    ["left halfway", { ...untouched, PlaybackPositionTicks: 5 }],
    ["closed in the first minutes", { ...untouched, PlayCount: 1 }],
    // Position and count stay in the version played, which is not listed.
    ["left halfway in another version", { ...untouched, LastPlayedDate: "2026-12-23T20:00:00.0000000Z" }],
  ])("does not list a film that a single person has %s", async (_, data) => {
    jellyfin.items = [film(1, 10), film(2, 20)];
    jellyfin.started = { [dani]: { [id(2)]: data } };

    const summary = await read();

    expect(unseenIds(summary)).toEqual([id(1)]);
    expect(summary.unseenBytes).toBe(10 * GB);
    expect(summary.totalBytes).toBe(30 * GB);
  });

  it("counts the films of a collection", async () => {
    jellyfin.items = [film(1, 10), film(2, 20), film(3, 5)];
    jellyfin.collection = [id(1), id(2)];
    jellyfin.started = { [dani]: { [id(2)]: { ...untouched, Played: true } } };

    const summary = await read();

    expect(summary).toMatchObject({ movies: 3, totalBytes: 35 * GB });
    expect(unseenIds(summary)).toEqual([id(1), id(3)]);
  });

  it("counts a series as seen from its first started episode", async () => {
    jellyfin.items = [
      show(1),
      episode(11, 1, 1),
      episode(12, 1, 1),
      show(2),
      episode(21, 2, 3),
      episode(22, 2, 4),
      show(3),
    ];
    jellyfin.started = {
      [marta]: { [id(12)]: { ...untouched, PlaybackPositionTicks: 5 } },
    };

    const summary = await read();

    // Series 3 has no files, so there is nothing to see or to free.
    expect(summary.unseen).toMatchObject([
      { id: id(2), kind: "series", bytes: 7 * GB, imageId: id(2) },
    ]);
    expect(summary).toMatchObject({ movies: 0, series: 3, episodes: 4 });
  });

  it("adds every version of an item once, each to its own share", async () => {
    const versions = [
      source(1, 40),
      source(2, 8, { Codec: "h264", Width: 1920, Height: 1080 }),
    ];
    // The second version also comes as an item of another library.
    jellyfin.items = [
      film(1, 0, { MediaSources: versions }),
      film(2, 0, { MediaSources: versions }),
      film(3, 5, { MediaSources: [source(3, 5, null)] }),
    ];

    const summary = await read();

    expect(summary.totalBytes).toBe(53 * GB);
    expect(summary.movies).toBe(2);
    expect(summary.unseen).toMatchObject([
      { id: id(1), bytes: 48 * GB },
      { id: id(3), bytes: 5 * GB },
    ]);
    expect(summary.quality).toEqual([
      { label: "4K", bytes: 40 * GB },
      { label: "1080p", bytes: 8 * GB },
      { label: "Otros", bytes: 5 * GB },
    ]);
    expect(summary.codec).toEqual([
      { label: "HEVC", bytes: 40 * GB },
      { label: "H.264", bytes: 8 * GB },
      { label: "Otros", bytes: 5 * GB },
    ]);

    // Starting any of the versions is starting the film.
    jellyfin.started = { [marta]: { [id(2)]: { ...untouched, Played: true } } };
    expect(unseenIds(await read())).toEqual([id(3)]);
  });

  it("separates the last week and what is neither a film nor an episode", async () => {
    jellyfin.items = [
      film(1, 10, { DateCreated: new Date(now - 8 * DAY).toISOString() }),
      film(2, 20, { DateCreated: new Date(now - 6 * DAY).toISOString() }),
      film(3, 1, { DateCreated: "0001-01-01T00:00:00.0000000Z" }),
      film(4, 2, { Type: "Video", ExtraType: "BehindTheScenes" }),
    ];

    const summary = await read();

    expect(summary.addedWeekBytes).toBe(20 * GB);
    expect(summary.unseen.find((item) => item.id === id(3))?.addedAt).toBeNull();
    expect(summary.kind).toEqual([
      { label: "Películas", bytes: 31 * GB },
      { label: "Otros", bytes: 2 * GB },
    ]);
    expect(unseenIds(summary)).not.toContain(id(4));
  });

  it("ignores a person deleted between two pages", async () => {
    jellyfin.items = Array.from({ length: 600 }, (_, i) => film(i + 1, 1));
    jellyfin.started = { [dani]: { [id(1)]: { ...untouched, Played: true } } };
    jellyfin.before = (url) => {
      if (url.searchParams.get("userId") === dani && url.searchParams.get("startIndex") === "500")
        jellyfin.users = [marta];
    };

    expect((await read()).unseen).toHaveLength(600);
  });

  it("includes a person created during the reading", async () => {
    jellyfin.items = [film(1, 1), film(2, 1)];
    jellyfin.started = { [lucia]: { [id(1)]: { ...untouched, Played: true } } };
    jellyfin.before = (url) => {
      if (url.searchParams.get("userId") === dani)
        jellyfin.users = [marta, dani, lucia];
    };

    expect(unseenIds(await read())).toEqual([id(2)]);
  });

  it("reads a listing again when an item goes away between two pages", async () => {
    jellyfin.items = Array.from({ length: 150 }, (_, i) => film(i + 1, 1));
    let removed = false;
    jellyfin.before = (url) => {
      if (!removed && !url.searchParams.has("userId") && url.searchParams.get("startIndex") === "100") {
        removed = true;
        jellyfin.items.shift();
      }
    };

    const ids = unseenIds(await read());
    // Film 101 moved to the page that had already been read.
    expect(ids).toContain(id(101));
    expect(ids).not.toContain(id(1));
  });

  it("gives up on a library that never stops changing", async () => {
    jellyfin.items = Array.from({ length: 150 }, (_, i) => film(i + 1, 1));
    let next = 1000;
    jellyfin.before = (url) => {
      if (url.pathname === "/Items" && !url.searchParams.has("userId"))
        jellyfin.items.push(film(next++, 1));
    };

    await expect(read()).rejects.toBeInstanceOf(JellyfinUnavailable);
    expect(jellyfin.readings(null)).toBe(6);
  });

  it("does not claim that nobody has seen a file that appeared halfway", async () => {
    jellyfin.items = [film(1, 1), film(2, 1)];
    jellyfin.before = (url) => {
      // A better copy replaces film 2 and Jellyfin gives it another id.
      if (url.pathname === "/Items" && !url.searchParams.has("userId"))
        jellyfin.items = [film(1, 1), film(3, 5)];
    };

    expect(unseenIds(await read())).toEqual([id(1)]);
  });

  it("reads 5000 items of 5 people in 102 requests, one at a time", async () => {
    jellyfin.items = Array.from({ length: 5000 }, (_, i) => film(i + 1, 1));
    jellyfin.users = [1, 2, 3, 4, 5].map((n) => id(0xb0 + n));

    expect((await read()).movies).toBe(5000);

    expect(jellyfin.requests).toHaveLength(102);
  });
});

const baseUrl = testDatabaseUrl();
describe.skipIf(!baseUrl)("Jellyfin daily summary", () => {
  let context: TestDatabase;
  let client: Client;
  let hub: typeof import("@/lib/db");
  let GET: typeof import("@/app/api/[...path]/route").GET;
  let clock: number;

  beforeAll(async () => {
    context = await createTestDatabase(baseUrl!);
    vi.stubEnv("DATABASE_URL", context.url);
    vi.resetModules();
    delete (globalThis as { hubPool?: unknown }).hubPool;
    hub = await import("@/lib/db");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(hub.db, { migrationsFolder: "./drizzle" });
    ({ GET } = await import("@/app/api/[...path]/route"));
    client = new Client({ connectionString: context.url });
    await client.connect();
  });
  afterAll(async () => {
    await client.end();
    await hub.pool.end();
    delete (globalThis as { hubPool?: unknown }).hubPool;
    await dropTestDatabase(context);
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    await client.query("TRUNCATE jellyfin_library");
    vi.stubEnv("JELLYFIN_URL", config.url);
    vi.stubEnv("JELLYFIN_API_KEY", config.apiKey);
    clock = now;
  });

  const refresh = (signal?: AbortSignal) =>
    refreshLibrary({
      config,
      db: hub.db,
      signal,
      now: () => clock,
      read: (target, options) => readLibrary(target, { ...options, pauseMs: 0 }),
    });
  async function answer() {
    const response = await GET(
      new NextRequest("http://localhost:3000/api/jellyfin/library"),
      { params: Promise.resolve({ path: ["jellyfin", "library"] }) },
    );
    return { status: response.status, body: await response.json() };
  }

  it("reads once a day and answers from the stored summary", async () => {
    jellyfin.items = [film(1, 10)];
    expect((await answer()).body).toEqual({ state: "pending" });

    expect(await refresh()).toBe("stored");
    const requests = jellyfin.requests.length;
    const text = JSON.stringify((await answer()).body);
    expect(text).not.toContain(config.apiKey);
    expect(text).not.toContain(new URL(config.url).host);
    expect((await answer()).body).toMatchObject({
      state: "ready",
      stale: false,
      takenAt: new Date(now).toISOString(),
      totalBytes: 10 * GB,
      unseen: [{ id: id(1) }],
    });
    clock = Date.parse("2026-12-25T03:59:00Z");
    expect(await refresh()).toBe("idle");
    expect(jellyfin.requests).toHaveLength(requests);

    // 05:00 in Madrid.
    clock = Date.parse("2026-12-25T04:00:00Z");
    expect(await refresh()).toBe("stored");
  });

  it("keeps the previous summary when a reading fails halfway, and waits longer each time", async () => {
    jellyfin.items = Array.from({ length: 150 }, (_, i) => film(i + 1, 1));
    await refresh();
    const before = (await answer()).body;

    clock = now + DAY;
    const lastPage = (url: URL) =>
      !url.searchParams.has("userId") && url.searchParams.get("startIndex") === "100";
    jellyfin.before = (url) => {
      // The last page is no longer a list.
      if (lastPage(url)) jellyfin.items = [null as never];
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await refresh()).toBe("failed");
    expect((await answer()).body).toEqual({ ...before, stale: true });

    const waits: number[] = [];
    await app.close();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const from = clock;
      while ((await refresh()) === "idle") clock += MINUTE;
      waits.push((clock - from) / MINUTE);
    }
    expect(waits).toEqual([15, 60, 180, 360, 360]);
    vi.restoreAllMocks();
  });

  it("leaves a stopped reading without a failure and does not start over at once", async () => {
    jellyfin.items = [film(1, 1)];
    const shutdown = new AbortController();
    jellyfin.before = () => shutdown.abort();

    expect(await refresh(shutdown.signal)).toBe("idle");

    const { rows } = await client.query("SELECT failures FROM jellyfin_library");
    expect(rows).toEqual([{ failures: 0 }]);
    expect(await refresh()).toBe("idle");
    expect(jellyfin.requests).toHaveLength(1);
  });

  it("starts without waiting for Jellyfin and stops in the middle of a request", async () => {
    const hanging = await startFakeApp({ "/Users": () => new Promise(() => {}) });
    const lane = startJellyfinLibrary({
      config: { url: hanging.url, apiKey: "test" },
      db: hub.db,
      signal: new AbortController().signal,
      log: () => {},
    });
    await vi.waitFor(async () => {
      const { rows } = await client.query("SELECT 1 FROM jellyfin_library");
      expect(rows).toHaveLength(1);
    });
    await lane.stop();
    await hanging.close();
  });

  it("answers 404 without Jellyfin", async () => {
    vi.stubEnv("JELLYFIN_URL", "");
    vi.stubEnv("JELLYFIN_API_KEY", "");
    expect((await answer()).status).toBe(404);
  });

  it("has a summary in the demo", async () => {
    await seedLibrary(client);
    const { body } = await answer();
    expect(body).toMatchObject({ state: "ready", stale: false });
    for (const split of [body.quality, body.codec, body.kind])
      expect(
        split.reduce((sum: number, part: { bytes: number }) => sum + part.bytes, 0),
      ).toBeCloseTo(body.totalBytes, -6);
  });
});
