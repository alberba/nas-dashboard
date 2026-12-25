import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/lib/auth";
import { JellyfinUnavailable } from "@/lib/jellyfin/client";
import { readSessions } from "@/lib/jellyfin/sessions";
import type {
  JellyfinAdditions,
  JellyfinNow,
  JellyfinSession,
} from "@/lib/jellyfin/types";
import { startFakeApp, type FakeRoutes } from "../scripts/demo/fake-app";
import { startJellyfin } from "../scripts/demo/jellyfin";
import { poster } from "../scripts/demo/poster";

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn() } },
  bootstrapAuth: { api: { signUpEmail: vi.fn() } },
  origins: ["http://localhost:3000"],
}));

const { GET } = await import("@/app/api/[...path]/route");
const apiKey = "test-only-jellyfin-key";
const id = (n: number) => n.toString(16).padStart(32, "0");

let closers: (() => Promise<void>)[] = [];
async function fake(routes: FakeRoutes) {
  const app = await startFakeApp(
    routes,
    (headers) => headers.authorization === `MediaBrowser Token="${apiKey}"`,
  );
  closers.push(app.close);
  vi.stubEnv("JELLYFIN_URL", app.url);
  vi.stubEnv("JELLYFIN_API_KEY", apiKey);
  return { url: app.url, apiKey };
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
  vi.stubEnv("JELLYFIN_URL", "");
  vi.stubEnv("JELLYFIN_API_KEY", "");
  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id: "u", name: "Test" },
  } as never);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(closers.map((close) => close()));
  closers = [];
});

const film = {
  Id: id(1),
  Name: "Metrópolis",
  Type: "Movie",
  RunTimeTicks: 60_000 * 10_000,
  ImageTags: { Primary: "tag" },
  Width: 1920,
  Height: 800,
  MediaStreams: [
    { Type: "Video", Codec: "hevc", Width: 1920, Height: 800, BitRate: 8e6, Index: 0 },
    { Type: "Audio", Codec: "eac3", BitRate: 1e6, Index: 1 },
    { Type: "Audio", Codec: "dts", BitRate: 2e6, Index: 2 },
  ],
};
const playing = (over: object = {}) => ({
  Id: "tv",
  UserName: "Marta",
  Client: "Android TV",
  DeviceName: "Salón",
  NowPlayingItem: film,
  PlayState: { PositionTicks: 15_000 * 10_000, IsPaused: false, PlayMethod: "DirectPlay" },
  ...over,
});
const transcoding = (info: object) =>
  playing({
    PlayState: { PositionTicks: 0, IsPaused: false, PlayMethod: "Transcode" },
    TranscodingInfo: {
      VideoCodec: "h264",
      AudioCodec: "aac",
      IsVideoDirect: false,
      IsAudioDirect: true,
      Bitrate: 4e6,
      Width: 1280,
      Height: 534,
      TranscodeReasons: ["VideoCodecNotSupported"],
      ...info,
    },
  });
async function one(session: object): Promise<JellyfinSession> {
  const config = await fake({ "/Sessions": () => [session] });
  const sessions = await readSessions(config);
  expect(sessions).toHaveLength(1);
  return sessions[0];
}

describe("routes", () => {
  const routes = ["jellyfin/sessions", "jellyfin/additions", `jellyfin/image?id=${id(1)}`];

  it.each(routes)("%s needs a session", async (route) => {
    let requests = 0;
    const count = () => ((requests += 1), []);
    await fake({ "/Sessions": count, "/Items": count, "/Items/:id/Images/Primary": count });
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    expect((await call(route)).status).toBe(401);
    expect(requests).toBe(0);
  });

  it.each(routes)("%s is not found without configuration", async (route) => {
    expect((await call(route)).status).toBe(404);
  });

  it.each(routes)("%s only reads", async (route) => {
    expect((await call(route, "POST")).status).toBe(405);
  });

  it.each(["jellyfin/sessions", "jellyfin/additions"])(
    "%s says Jellyfin is down with a normal answer",
    async (route) => {
      const app = await startFakeApp({});
      await app.close();
      for (const setUp of [
        () => vi.stubEnv("JELLYFIN_URL", app.url),
        // Not the documented shape.
        () => fake({ "/Sessions": () => ({}), "/Items": () => ({}) }),
      ]) {
        vi.stubEnv("JELLYFIN_API_KEY", apiKey);
        await setUp();
        const response = await call(route);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({ state: "unavailable" });
      }
    },
  );

  it("answers with the demo server and leaks neither key nor address", async () => {
    const app = await startJellyfin();
    closers.push(app.close);
    for (const [name, value] of Object.entries(app.env)) vi.stubEnv(name, value);
    const sessions = await (await call("jellyfin/sessions")).text();
    const additions = await (await call("jellyfin/additions")).text();
    const errors = await (await call("jellyfin/errors")).text();
    expect(JSON.parse(errors).state).toBe("ready");
    for (const text of [sessions, additions, errors]) {
      expect(text).not.toContain(app.env.JELLYFIN_API_KEY);
      expect(text).not.toContain(new URL(app.url).host);
    }
    const now = JSON.parse(sessions) as JellyfinNow;
    if (now.state !== "ready") throw new Error("expected sessions");
    expect(now.sessions.map((s) => s.conversion !== null)).toEqual([false, true]);
    expect(now.sessions[1].quality).toBe("1080p → 720p");
    const news = JSON.parse(additions) as JellyfinAdditions;
    if (news.state !== "ready") throw new Error("expected additions");
    expect(news.items.length).toBeGreaterThan(5);
    const image = await call(`jellyfin/image?id=${news.items[0].imageId}`);
    expect(image.headers.get("content-type")).toBe("image/png");
  });
});

describe("readSessions", () => {
  it("reads the sign of life of the client, and the route keeps it to itself", async () => {
    const checkIn = "2026-12-24T12:00:00.1234567Z";
    const config = await fake({
      "/Sessions": () => [
        playing({ LastPlaybackCheckIn: checkIn }),
        playing({ LastPlaybackCheckIn: "0001-01-01T00:00:00.0000000Z" }),
      ],
    });
    const sessions = await readSessions(config);
    expect(sessions.map((s) => s.checkIn)).toEqual([checkIn, undefined]);
    const body = await (await call("jellyfin/sessions")).json();
    expect(body.sessions).toHaveLength(2);
    expect(body.sessions[0]).not.toHaveProperty("checkIn");
  });

  it("describes a direct playback and skips devices that play nothing", async () => {
    const config = await fake({
      "/Sessions": () => [
        { Id: "idle", UserName: "Lucía" },
        playing(),
        playing({ NowPlayingItem: { ...film, Id: "../System" } }),
        "broken",
      ],
    });
    expect(await readSessions(config)).toEqual([
      {
        id: `tv-${id(1)}`,
        itemId: id(1),
        imageId: id(1),
        kind: "movie",
        title: "Metrópolis",
        episode: null,
        user: "Marta",
        device: "Salón",
        deviceKind: "tv",
        paused: false,
        positionMs: 15_000,
        runtimeMs: 60_000,
        quality: "1080p · HEVC",
        bitrate: 9e6,
        conversion: null,
      },
    ]);
  });

  it("is empty when nobody watches", async () => {
    const config = await fake({ "/Sessions": () => [] });
    expect(await readSessions(config)).toEqual([]);
  });

  it("marks a pause", async () => {
    const session = await one(
      playing({ PlayState: { PositionTicks: 0, IsPaused: true } }),
    );
    expect(session.paused).toBe(true);
  });

  it("uses the series for an episode", async () => {
    const session = await one(
      playing({
        NowPlayingItem: {
          ...film,
          Type: "Episode",
          Name: "Piloto",
          SeriesName: "Flash Gordon",
          SeriesId: id(9),
          SeriesPrimaryImageTag: "tag",
          ParentIndexNumber: 1,
          IndexNumber: 4,
        },
      }),
    );
    expect(session).toMatchObject({
      kind: "series",
      title: "Flash Gordon",
      imageId: id(9),
      itemId: id(1),
      episode: { season: 1, number: 4, name: "Piloto" },
    });
  });

  it("tells converting the video from copying the audio", async () => {
    const session = await one(transcoding({}));
    expect(session.quality).toBe("1080p → 720p");
    expect(session.bitrate).toBe(4e6);
    expect(session.conversion).toMatchObject({ video: true, audio: false });
    expect(session.conversion?.reasons).toHaveLength(1);
  });

  it("does not count repackaging as a conversion", async () => {
    const session = await one(
      transcoding({
        IsVideoDirect: true,
        Width: 1920,
        Height: 800,
        TranscodeReasons: ["ContainerNotSupported"],
      }),
    );
    expect(session.conversion).toBeNull();
    expect(session.quality).toBe("1080p · HEVC");
  });

  it("ignores conversion data left from an earlier playback", async () => {
    const session = await one({
      ...transcoding({}),
      PlayState: { PlayMethod: "DirectPlay" },
    });
    expect(session.conversion).toBeNull();
  });

  it("translates every known reason and survives an unknown one", async () => {
    const reasons = ["VideoCodecNotSupported", "NewReason", "OtherNewReason", "constructor", 7];
    const { conversion } = await one(transcoding({ TranscodeReasons: reasons }));
    // The known one, and a single generic text for the rest.
    expect(conversion?.reasons).toHaveLength(2);
    for (const text of conversion!.reasons)
      expect(reasons).not.toContain(text);
  });

  it("gives no length for live television", async () => {
    const session = await one(
      playing({ NowPlayingItem: { Id: id(3), Name: "La 1", Type: "TvChannel" } }),
    );
    expect(session).toMatchObject({ runtimeMs: null, quality: null, kind: "other" });
  });

  it("keeps a conversion that comes without reasons", async () => {
    const { conversion } = await one(transcoding({ TranscodeReasons: undefined }));
    expect(conversion).toEqual({ video: true, audio: false, reasons: [] });
  });

  it("knows a rotated video from an unknown reason", async () => {
    const { conversion } = await one(
      transcoding({ TranscodeReasons: ["VideoRotationNotSupported", "NewReason"] }),
    );
    expect(conversion?.reasons).toHaveLength(2);
  });

  it("gives up on a slow answer", async () => {
    const config = await fake({ "/Sessions": () => new Promise(() => {}) });
    await expect(readSessions(config, { timeoutMs: 50 })).rejects.toThrow(
      JellyfinUnavailable,
    );
  });
});

describe("additions", () => {
  const item = (n: number, date: string, over: object = {}) => ({
    Id: id(n),
    Name: `Item ${n}`,
    Type: "Movie",
    DateCreated: date,
    ProductionYear: 1927,
    ImageTags: { Primary: "tag" },
    MediaSources: [
      {
        Size: 1000,
        MediaStreams: [{ Type: "Video", Codec: "h264", Width: 1920, Height: 1080 }],
      },
    ],
    ...over,
  });
  const episode = (n: number, date: string) =>
    item(n, date, {
      Type: "Episode",
      SeriesId: id(900),
      SeriesName: "Flash Gordon",
      SeriesPrimaryImageTag: "tag",
    });
  /** `collection`: ids of the films that Jellyfin keeps in one. */
  async function additions(items: { Id: string }[], collection: string[] = []) {
    const saga = item(800, "2026-12-23T12:00:00Z", { Type: "BoxSet", MediaSources: undefined });
    await fake({
      "/Items": ({ url }) => {
        const start = Number(url.searchParams.get("startIndex"));
        // Without this parameter it gives the collection instead of its films.
        const found =
          collection.length && url.searchParams.get("collapseBoxSetItems") !== "false"
            ? [saga, ...items.filter(({ Id }) => !collection.includes(Id))]
            : items;
        return {
          Items: found.slice(start, start + Number(url.searchParams.get("limit"))),
        };
      },
    });
    const body = (await (await call("jellyfin/additions")).json()) as JellyfinAdditions;
    if (body.state !== "ready") throw new Error("expected additions");
    return body.items;
  }

  it("joins the episodes of a series added on the same Madrid day", async () => {
    const items = await additions([
      // 00:30 and 00:10 in Madrid, and 23:50 of the day before.
      episode(1, "2026-12-23T23:30:00.0000000Z"),
      item(2, "2026-12-23T23:20:00.0000000Z"),
      episode(3, "2026-12-23T23:10:00.0000000Z"),
      episode(4, "2026-12-23T22:50:00.0000000Z"),
      item(5, "not a date"),
    ]);
    expect(items.map((i) => [i.title, i.episodes, i.sizeBytes])).toEqual([
      ["Flash Gordon", 2, 2000],
      ["Item 2", 0, 1000],
      ["Flash Gordon", 1, 1000],
    ]);
    expect(items[0]).toMatchObject({
      imageId: id(900),
      kind: "series",
      quality: "1080p · H.264",
    });
    expect(new Set(items.map((i) => i.id)).size).toBe(3);
  });

  it("shows the films of a collection and not the collection", async () => {
    const items = await additions(
      [1, 2, 3].map((n) => item(n, "2026-12-23T12:00:00Z")),
      [id(1), id(2)],
    );
    expect(items.map((i) => [i.id, i.sizeBytes])).toEqual([
      [id(1), 1000],
      [id(2), 1000],
      [id(3), 1000],
    ]);
  });

  it("keeps an item without file data", async () => {
    const [only] = await additions([
      item(1, "2026-12-23T12:00:00Z", { MediaSources: undefined, ImageTags: undefined }),
    ]);
    expect(only).toMatchObject({ quality: null, sizeBytes: null, imageId: null });
  });

  it("counts a whole series that does not fit in one page", async () => {
    const items = await additions([
      ...Array.from({ length: 250 }, (_, n) => episode(n + 1, "2026-12-23T12:00:00Z")),
      item(500, "2026-12-22T12:00:00Z"),
    ]);
    expect(items.map((i) => i.episodes)).toEqual([250, 0]);
  });
});

describe("image", () => {
  const image = (bytes: Buffer) =>
    fake({ "/Items/:id/Images/Primary": () => bytes });

  it("serves a cover with safe headers", async () => {
    await image(poster("a"));
    const response = await call(`jellyfin/image?id=${id(1)}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(poster("a"));
  });

  it("asks nothing for an id that is not one", async () => {
    let requests = 0;
    const count = () => ((requests += 1), poster("a"));
    await fake({ "/Items/:id/Images/Primary": count, "/System/Info": count });
    for (const bad of ["", "1", "../../System/Info", `${id(1)}/../x`, `${id(1)}%0A`, "http://x"])
      expect((await call(`jellyfin/image?id=${encodeURIComponent(bad)}`)).status).toBe(404);
    expect(requests).toBe(0);
  });

  it.each([
    ["a page", Buffer.from("<html><script>alert(1)</script>")],
    ["an SVG", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")],
    ["too much", Buffer.concat([poster("a"), Buffer.alloc(3 * 1024 * 1024)])],
  ])("refuses %s even when it is declared as an image", async (_name, bytes) => {
    await image(bytes);
    const response = await call(`jellyfin/image?id=${id(1)}`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
