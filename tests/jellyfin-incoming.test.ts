import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/lib/auth";
import { readIncoming, resetIncomingMemory } from "@/lib/jellyfin/incoming";
import type { IncomingAppConfig } from "@/lib/jellyfin/incoming-config";
import type { JellyfinIncoming } from "@/lib/jellyfin/types";
import {
  startFakeApp,
  type FakeRequest,
  type FakeRoutes,
} from "../scripts/demo/fake-app";
import { startIncoming } from "../scripts/demo/incoming";
import { poster } from "../scripts/demo/poster";

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn() } },
  bootstrapAuth: { api: { signUpEmail: vi.fn() } },
  origins: ["http://localhost:3000"],
}));

const { GET } = await import("@/app/api/[...path]/route");
const apiKey = "test-only-incoming-key";
const now = Date.parse("2026-12-24T12:00:00Z");
const prefixes = ["SEERR", "RADARR", "RADARR_VO", "SONARR", "SONARR_VO"];

let closers: (() => Promise<void>)[] = [];
async function fake(
  app: IncomingAppConfig["app"],
  routes: FakeRoutes,
): Promise<IncomingAppConfig> {
  const server = await startFakeApp(
    {
      "/api/v3/queue": () => page([]),
      "/api/v3/calendar": () => [],
      ...routes,
    },
    (headers) => headers["x-api-key"] === apiKey,
  );
  closers.push(server.close);
  return { app, url: server.url, apiKey };
}
function configure({ app, url }: IncomingAppConfig) {
  const prefix = app.toUpperCase().replace("-", "_");
  vi.stubEnv(`${prefix}_URL`, url);
  vi.stubEnv(`${prefix}_API_KEY`, apiKey);
}
/** An address where nothing listens any more. */
async function down(app: IncomingAppConfig["app"]) {
  const server = await startFakeApp({});
  await server.close();
  return { app, url: server.url, apiKey };
}

function call(path: string, method = "GET") {
  const [route] = path.split("?");
  return GET(
    new NextRequest(`http://localhost:3000/api/${path}`, {
      method,
      headers: { origin: "http://localhost:3000" },
    }),
    { params: Promise.resolve({ path: route.split("/") }) },
  );
}

beforeEach(() => {
  resetIncomingMemory();
  for (const prefix of prefixes) {
    vi.stubEnv(`${prefix}_URL`, "");
    vi.stubEnv(`${prefix}_API_KEY`, "");
  }
  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id: "u", name: "Test" },
  } as never);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(closers.map((close) => close()));
  closers = [];
});

const page = (records: object[], totalRecords = records.length) => ({
  page: 1,
  pageSize: 200,
  totalRecords,
  records,
});
const images = [{ coverType: "poster", url: "/MediaCover/7/poster.jpg" }];
const film = { id: 7, title: "Metrópolis", tmdbId: 19, monitored: true, images };
const show = { id: 3, title: "Flash Gordon", tvdbId: 78, monitored: true, images };
const row = (over: object = {}) => ({
  id: 1,
  downloadId: "HASH",
  title: "Release.Name.1080p",
  size: 1000,
  sizeleft: 250,
  status: "downloading",
  trackedDownloadStatus: "ok",
  trackedDownloadState: "downloading",
  statusMessages: [],
  estimatedCompletionTime: new Date(now + 60_000).toISOString(),
  ...over,
});
const episodeRow = (seasonNumber: number, episodeNumber: number, over = {}) =>
  row({
    id: seasonNumber * 100 + episodeNumber,
    series: show,
    seasonNumber,
    episode: { seasonNumber, episodeNumber },
    ...over,
  });

async function queue(
  app: "radarr" | "sonarr",
  rows: object[],
): Promise<JellyfinIncoming["downloads"]> {
  const config = await fake(app, { "/api/v3/queue": () => page(rows) });
  const answer = await readIncoming([config], { now });
  expect(answer.missing).toEqual([]);
  return answer.downloads;
}

describe("downloads", () => {
  it("shows a film with its progress and time left", async () => {
    expect(await queue("radarr", [row({ movie: film })])).toEqual([
      {
        id: "radarr:HASH",
        app: "radarr",
        imageId: "radarr.7",
        title: "Metrópolis",
        detail: null,
        progress: 0.75,
        remainingMs: 60_000,
        problem: null,
        message: null,
      },
    ]);
  });

  it("shows a download that comes without status messages", async () => {
    const downloads = await queue("radarr", [
      row({ movie: film, statusMessages: undefined }),
    ]);
    expect(downloads.map(({ id }) => id)).toEqual(["radarr:HASH"]);
  });

  it("joins a whole season in one row without adding up its size", async () => {
    const downloads = await queue("sonarr", [
      ...[1, 2, 3, 4].map((number) => episodeRow(2, number)),
      episodeRow(1, 5, { downloadId: "OTHER" }),
    ]);
    expect(
      downloads.map(({ title, detail, progress }) => [title, detail, progress]),
    ).toEqual([
      ["Flash Gordon", "T2", 0.75],
      ["Flash Gordon", "T1 E5", 0.75],
    ]);
  });

  it("does not call a double episode a season", async () => {
    const [download] = await queue("sonarr", [episodeRow(1, 5), episodeRow(1, 6)]);
    expect(download.detail).toBe("T1 E5-E6");
  });

  it("reads every page, even when a season is split between two", async () => {
    const rows = Array.from({ length: 230 }, (_, index) =>
      index < 30
        ? episodeRow(1, index + 1, { id: index, downloadId: `D${index}` })
        : episodeRow(2, index, { id: index, downloadId: "PACK" }),
    );
    const config = await fake("sonarr", {
      "/api/v3/queue": ({ url }) => {
        const size = Number(url.searchParams.get("pageSize"));
        const start = (Number(url.searchParams.get("page")) - 1) * size;
        return page(rows.slice(start, start + size), rows.length);
      },
    });
    const { downloads } = await readIncoming([config], { now });
    expect(downloads).toHaveLength(31);
    expect(downloads.filter(({ detail }) => detail === "T2")).toHaveLength(1);
  });

  it.each([
    [{ status: "warning", errorMessage: "Atascado" }, "stalled"],
    [{ status: "downloadClientUnavailable", downloadId: null }, "stalled"],
    [{ status: "completed", trackedDownloadStatus: "warning" }, "stalled"],
    [{ status: "failed" }, "error"],
    [{ trackedDownloadStatus: "error" }, "error"],
    [{ status: "completed", trackedDownloadState: "importBlocked" }, "error"],
    [{ status: "paused" }, null],
    [{ status: "queued" }, null],
  ])("%o means %s", async (over, problem) => {
    const [download] = await queue("radarr", [row({ movie: film, ...over })]);
    expect(download.problem).toBe(problem);
    if (problem) expect(download.remainingMs).toBeNull();
  });

  it("gives the reason of a failing download, within a limit", async () => {
    const [direct, nested] = await queue("radarr", [
      row({ downloadId: "A", trackedDownloadStatus: "error", errorMessage: "Sin\nespacio" }),
      row({
        downloadId: "B",
        trackedDownloadStatus: "error",
        statusMessages: Array.from({ length: 9 }, (_, index) => ({
          title: "Release",
          messages: [`${index}${"x".repeat(200)}`],
        })),
      }),
    ]);
    expect(direct.message).toBe("Sin espacio");
    expect(nested.message).toHaveLength(500);
  });

  it("names an unknown download by its release and skips what is not one", async () => {
    const downloads = await queue("radarr", [
      row({ downloadId: "A" }),
      row({ downloadId: null, status: "delay", movie: film }),
      row({ downloadId: "B", trackedDownloadState: "imported", movie: film }),
      { nonsense: true },
    ]);
    expect(downloads.map(({ title, imageId }) => [title, imageId])).toEqual([
      ["Release.Name.1080p", null],
    ]);
  });
});

describe("releases", () => {
  const dated = (id: number, dates: object) => ({ ...film, id, tmdbId: id, ...dates });
  const episode = (id: number, airDateUtc: string, over: object = {}) => ({
    id,
    seasonNumber: 1,
    episodeNumber: id,
    airDateUtc,
    monitored: true,
    series: show,
    ...over,
  });
  async function calendar(app: "radarr" | "sonarr", items: object[], at = now) {
    const config = await fake(app, { "/api/v3/calendar": () => items });
    return (await readIncoming([config], { now: at })).releases;
  }

  it("shows once what is in ES and VO, by its identifier and not its title", async () => {
    const es = await fake("radarr", {
      "/api/v3/calendar": () => [dated(1, { digitalRelease: "2026-12-30T00:00:00Z" })],
    });
    const vo = await fake("radarr-vo", {
      "/api/v3/calendar": () => [
        { ...dated(1, { digitalRelease: "2026-12-30T00:00:00Z" }), id: 90, title: "Metropolis" },
        // Same title, another film.
        { ...dated(2, { digitalRelease: "2026-12-31T00:00:00Z" }), id: 91 },
      ],
    });
    const seriesEs = await fake("sonarr", {
      "/api/v3/calendar": () => [episode(4, "2026-12-26T02:00:00Z")],
    });
    const seriesVo = await fake("sonarr-vo", {
      "/api/v3/calendar": () => [
        episode(4, "2026-12-26T02:00:00Z", { id: 80, series: { ...show, id: 9, title: "FG" } }),
        episode(5, "2026-12-27T02:00:00Z", { series: { ...show, id: 9, title: "FG" } }),
      ],
    });
    const { releases } = await readIncoming([es, vo, seriesEs, seriesVo], { now });
    expect(releases.map(({ id, detail }) => [id, detail])).toEqual([
      ["sonarr:4", "T1 E4"],
      ["sonarr-vo:5", "T1 E5"],
      ["radarr:1", "Digital"],
      ["radarr-vo:91", "Digital"],
    ]);
  });

  it("keeps the calendar day of a film and uses its next date", async () => {
    // 00:30 on the 25th in Madrid, still the 24th in UTC.
    const night = Date.parse("2026-12-24T23:30:00Z");
    const releases = await calendar(
      "radarr",
      [
        dated(1, { inCinemas: "2026-12-24T00:00:00Z" }),
        dated(2, { inCinemas: "2026-12-25T00:00:00Z" }),
        dated(3, {
          inCinemas: "2020-01-01T00:00:00Z",
          digitalRelease: "2027-01-08T00:00:00Z",
          physicalRelease: "2027-01-09T00:00:00Z",
        }),
        dated(4, { physicalRelease: "2027-01-09T00:00:00Z" }),
      ],
      night,
    );
    expect(releases.map(({ id, at }) => [id, at])).toEqual([
      ["radarr:2", "2026-12-25"],
      ["radarr:3", "2027-01-08"],
    ]);
  });

  it("leaves out episodes already aired, far away or not monitored", async () => {
    const releases = await calendar("sonarr", [
      episode(1, "2026-12-24T11:00:00Z"),
      episode(2, "2026-12-24T13:00:00Z"),
      // 23:30 of the last day in Madrid, and 00:30 of the next one.
      episode(3, "2027-01-07T22:30:00Z"),
      episode(4, "2027-01-07T23:30:00Z"),
      episode(5, "2026-12-26T13:00:00Z", { monitored: false }),
    ]);
    expect(releases.map(({ id }) => id)).toEqual(["sonarr:2", "sonarr:3"]);
  });
});

describe("requests", () => {
  const request = (id: number, type: string, tmdbId: number) => ({
    id,
    type,
    createdAt: "2026-12-23T10:00:00.000Z",
    media: { tmdbId },
    requestedBy: { id: 1, displayName: "Marta", email: "marta@hub.invalid" },
  });

  it("gives title, cover, person and date, and asks for a title once", async () => {
    const seen: FakeRequest[] = [];
    const config = await fake("seerr", {
      "/api/v1/request": (received) => {
        seen.push(received);
        return { results: [request(1, "movie", 19), request(2, "tv", 20)] };
      },
      "/api/v1/movie/19": (received) => {
        seen.push(received);
        return { title: "Metrópolis", posterPath: "/abc123.jpg" };
      },
      "/api/v1/tv/20": () => ({ name: "Los vampiros", posterPath: "/../x.jpg" }),
    });
    const { requests } = await readIncoming([config], { now });
    expect(requests).toEqual([
      {
        id: "1",
        imageId: "tmdb.abc123.jpg",
        title: "Metrópolis",
        user: "Marta",
        requestedAt: "2026-12-23T10:00:00.000Z",
      },
      expect.objectContaining({ id: "2", title: "Los vampiros", imageId: null }),
    ]);
    expect(seen[0].url.searchParams.get("filter")).toBe("pending");
    await readIncoming([config], { now });
    expect(seen.filter(({ url }) => url.pathname.includes("/movie/"))).toHaveLength(1);
  });

  it("reads every page once, up to a limit", async () => {
    let total = 230;
    const skips: number[] = [];
    const config = await fake("seerr", {
      "/api/v1/request": ({ url }) => {
        const take = Number(url.searchParams.get("take"));
        const skip = Number(url.searchParams.get("skip"));
        skips.push(skip);
        // The last of each page comes again, as when a new one is added.
        const first = Math.max(0, skip - 1);
        return {
          pageInfo: { results: total },
          results: Array.from(
            { length: Math.min(take, total - first) },
            (_, index) => request(first + index, "movie", 19),
          ),
        };
      },
      "/api/v1/movie/19": () => ({ title: "Metrópolis" }),
    });
    const { requests } = await readIncoming([config], { now });
    expect(new Set(requests.map(({ id }) => id)).size).toBe(230);
    expect(requests).toHaveLength(230);

    total = 100_000;
    skips.length = 0;
    await readIncoming([config], { now });
    expect(skips).toEqual([0, 100, 200, 300, 400]);
  });

  it("keeps the last requests for an hour while Seerr does not answer", async () => {
    let hangs = false;
    let results = [request(1, "movie", 19)];
    // Seerr waits up to 10 s for a Radarr of its own that hangs.
    const config = await fake("seerr", {
      "/api/v1/request": () => (hangs ? new Promise<object>(() => {}) : { results }),
      "/api/v1/movie/19": () => ({ title: "Metrópolis" }),
    });
    const at = (minutes: number) =>
      readIncoming([config], { now: now + minutes * 60_000, timeoutMs: 200 });
    const { requests } = await at(0);
    expect(requests).toHaveLength(1);

    hangs = true;
    expect(await at(59)).toMatchObject({ missing: ["seerr"], requests });
    expect(await at(61)).toMatchObject({ missing: ["seerr"], requests: [] });

    // An empty answer is an answer.
    hangs = false;
    results = [];
    expect(await at(62)).toMatchObject({ missing: [], requests: [] });
    hangs = true;
    expect((await at(63)).requests).toEqual([]);
  });

  it("keeps a request whose title cannot be read", async () => {
    const config = await fake("seerr", {
      "/api/v1/request": () => ({ results: [request(1, "movie", 19)] }),
    });
    const { requests, missing } = await readIncoming([config], { now });
    expect(requests).toMatchObject([{ id: "1", user: "Marta", imageId: null }]);
    expect(missing).toEqual([]);
  });
});

describe("apps that fail", () => {
  it("shows the others and names the one that is down", async () => {
    const good = await fake("radarr", {
      "/api/v3/queue": () => page([row({ movie: film })]),
    });
    const answer = await readIncoming([good, await down("sonarr")], { now });
    expect(answer.configured).toEqual(["radarr", "sonarr"]);
    expect(answer.missing).toEqual(["sonarr"]);
    expect(answer.downloads).toHaveLength(1);
  });

  it("asks all at once and cuts off the slow one by itself", async () => {
    const asked: string[] = [];
    const slow = await fake("radarr", {
      "/api/v3/queue": () => {
        asked.push("slow");
        return new Promise<object>(() => {});
      },
    });
    const good = await fake("sonarr", {
      "/api/v3/queue": () => {
        asked.push("good");
        return page([episodeRow(1, 1)]);
      },
    });
    const answer = await readIncoming([slow, good], { now, timeoutMs: 400 });
    expect(asked.sort()).toEqual(["good", "slow"]);
    expect(answer.missing).toEqual(["radarr"]);
    expect(answer.downloads).toHaveLength(1);
  });

  it("does not follow a redirect with the key", async () => {
    let leaked = 0;
    const target = await startFakeApp({}, () => ((leaked += 1), true));
    closers.push(target.close);
    const server = createServer((_, response) =>
      response.writeHead(302, { Location: `${target.url}/api/v3/queue` }).end(),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(async () => void server.close());
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { missing } = await readIncoming([{ app: "radarr", url, apiKey }], { now });
    expect(missing).toEqual(["radarr"]);
    expect(leaked).toBe(0);
  });
});

describe("routes", () => {
  it.each(["jellyfin/incoming", "jellyfin/incoming-image?id=radarr.7"])(
    "%s needs a session and only reads",
    async (route) => {
      expect((await call(route, "POST")).status).toBe(405);
      vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
      expect((await call(route)).status).toBe(401);
    },
  );

  it("has nothing configured without any app", async () => {
    const response = await call("jellyfin/incoming");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      configured: [],
      missing: [],
      downloads: [],
      requests: [],
      releases: [],
    });
  });

  it("never gives the key or the address, in the answer or in the logs", async () => {
    const logs = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const good = await fake("radarr", {
      "/api/v3/queue": ({ url }) => {
        expect(url.href).not.toContain(apiKey);
        return page([row({ movie: film })]);
      },
    });
    configure(good);
    const bad = await down("sonarr");
    configure(bad);
    const response = await call("jellyfin/incoming");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(JSON.parse(body).downloads).toHaveLength(1);
    const output = body + JSON.stringify(logs.map((log) => log.mock.calls));
    for (const secret of [apiKey, good.url, bad.url])
      expect(output).not.toContain(secret);
  });

  it("the demo fills every list", async () => {
    const demo = await startIncoming();
    closers.push(demo.close);
    for (const [name, value] of Object.entries(demo.env)) vi.stubEnv(name, value);
    const body: JellyfinIncoming = await (await call("jellyfin/incoming")).json();
    expect(body.configured).toHaveLength(5);
    expect(body.missing).toEqual([]);
    expect(body.downloads).toHaveLength(3);
    expect(body.downloads.some(({ problem }) => problem)).toBe(true);
    expect(body.requests).toHaveLength(2);
    expect(body.releases).toHaveLength(2);
    const cover = await call(`jellyfin/incoming-image?id=${body.downloads[0].imageId}`);
    expect(cover.status).toBe(200);
  });
});

describe("covers", () => {
  it("asks the app that the id names, with its key", async () => {
    const paths: string[] = [];
    configure(
      await fake("sonarr-vo", {
        "/api/v3/mediacover/:id/:file": ({ url }) => {
          paths.push(url.pathname);
          return poster("x");
        },
      }),
    );
    const response = await call("jellyfin/incoming-image?id=sonarr-vo.7");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(paths).toEqual(["/api/v3/mediacover/7/poster-250.jpg"]);
  });

  it.each([
    "",
    "radarr.7",
    "sonarr.0",
    "sonarr.7/../../system/status",
    "sonarr.7%2F..%2Fbackup",
    "sonarr.-1",
    "seerr.7",
    "http://169.254.169.254/latest",
    "tmdb.http://localhost/a.jpg",
    "tmdb.../a.jpg",
    "tmdb.@localhost.jpg",
    "tmdb.a.svg",
    "tmdb.abc.jpg%0A",
  ])("asks nobody for the id %j", async (id) => {
    configure(await down("sonarr"));
    configure(await down("seerr"));
    const asked = vi.spyOn(globalThis, "fetch");
    const response = await call(
      `jellyfin/incoming-image?id=${id.includes("%") ? id : encodeURIComponent(id)}`,
    );
    expect(response.status).toBe(404);
    expect(asked).not.toHaveBeenCalled();
  });

  it("asks TMDB without any key, and only when Seerr is configured", async () => {
    const asked = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(new Uint8Array(poster("x"))));
    expect((await call("jellyfin/incoming-image?id=tmdb.abc.jpg")).status).toBe(404);
    expect(asked).not.toHaveBeenCalled();

    configure({ app: "seerr", url: "http://seerr.invalid", apiKey });
    expect((await call("jellyfin/incoming-image?id=tmdb.abc.jpg")).status).toBe(200);
    const [url, init] = asked.mock.calls[0];
    expect(url).toBe("https://image.tmdb.org/t/p/w342/abc.jpg");
    expect(init?.redirect).toBe("error");
    expect(JSON.stringify(init)).not.toContain(apiKey);
  });

  it("gives nothing when the answer is not an image or the app is down", async () => {
    configure(
      await fake("radarr", {
        "/api/v3/mediacover/:id/:file": () => Buffer.from("<svg onload=alert(1)>"),
      }),
    );
    configure(await down("sonarr"));
    for (const id of ["radarr.7", "sonarr.7"]) {
      const response = await call(`jellyfin/incoming-image?id=${id}`);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });
});
