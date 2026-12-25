/** Seerr, Radarr and Sonarr of the demo, with the shape of their APIs. */
import { startFakeApp, type FakeRoutes } from "./fake-app";
import { poster } from "./poster";

const API_KEY = "demo-only-incoming-key";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GB = 1e9;
const startedAt = Date.now();
const after = (ms: number) => new Date(startedAt + ms).toISOString();
/** Radarr writes a calendar date as UTC midnight. */
const day = (ms: number) => `${after(ms).slice(0, 10)}T00:00:00Z`;

const images = [{ coverType: "poster", url: "/MediaCover/1/poster.jpg" }];
const film = (id: number, title: string, tmdbId: number) => ({
  id,
  title,
  tmdbId,
  monitored: true,
  images,
});
const series = (id: number, title: string, tvdbId: number) => ({
  id,
  title,
  tvdbId,
  monitored: true,
  images,
});

/** Goes on downloading while the demo runs, up to 99 %. */
function transfer(gb: number, from: number, totalMs: number) {
  const done = Math.min(0.99, from + (Date.now() - startedAt) / totalMs);
  return {
    size: gb * GB,
    sizeleft: Math.round(gb * GB * (1 - done)),
    estimatedCompletionTime: new Date(
      Date.now() + (1 - done) * totalMs,
    ).toISOString(),
    status: "downloading",
    trackedDownloadStatus: "ok",
    trackedDownloadState: "downloading",
    statusMessages: [],
  };
}

const dayTheEarth = film(1, "El día que la Tierra se detuvo", 828);
const goldRush = film(2, "La quimera del oro", 962);
const flash = series(1, "Flash Gordon", 78_874);
const sherlock = series(2, "Sherlock Holmes", 72_163);

const page = (records: object[]) => ({
  page: 1,
  pageSize: 200,
  totalRecords: records.length,
  records,
});

function servarr(queue: () => object[], calendar: object[]): FakeRoutes {
  return {
    "/api/v3/queue": () => page(queue()),
    "/api/v3/calendar": () => calendar,
    "/api/v3/mediacover/:id/:file": ({ params }) => poster(`cover ${params.id}`),
  };
}

const goldRushRelease = { ...goldRush, digitalRelease: day(6 * DAY) };
const flashRelease = {
  id: 6,
  seasonNumber: 1,
  episodeNumber: 6,
  airDateUtc: after(DAY),
  monitored: true,
  series: flash,
};

const apps = {
  RADARR: servarr(
    () => [
      {
        id: 1,
        downloadId: "DEMO-FILM",
        title: "The.Day.the.Earth.Stood.Still.1951.2160p",
        movie: dayTheEarth,
        ...transfer(24, 0.62, 2 * HOUR),
      },
    ],
    [goldRushRelease],
  ),
  RADARR_VO: servarr(() => [], [goldRushRelease]),
  SONARR: servarr(
    // A season pack: the same download once per episode.
    () =>
      Array.from({ length: 13 }, (_, index) => ({
        id: 10 + index,
        downloadId: "DEMO-SEASON",
        title: "Flash.Gordon.1936.S01.1080p",
        series: flash,
        seasonNumber: 1,
        episode: { seasonNumber: 1, episodeNumber: index + 1 },
        ...transfer(21, 0.27, 5 * HOUR),
      })),
    [flashRelease],
  ),
  SONARR_VO: servarr(
    () => [
      {
        id: 30,
        downloadId: "DEMO-STALLED",
        title: "Sherlock.Holmes.1954.S01E07.720p",
        series: sherlock,
        seasonNumber: 1,
        episode: { seasonNumber: 1, episodeNumber: 7 },
        ...transfer(1.4, 0.08, 1000 * HOUR),
        estimatedCompletionTime: null,
        status: "warning",
        errorMessage: "The download is stalled with no connections",
      },
    ],
    [flashRelease],
  ),
  SEERR: {
    "/api/v1/request": () => ({
      pageInfo: { page: 1, pages: 1, pageSize: 100, results: 2 },
      results: [
        {
          id: 2,
          type: "movie",
          status: 1,
          createdAt: after(-3 * HOUR),
          media: { tmdbId: 1 },
          requestedBy: { id: 2, displayName: "Marta" },
        },
        {
          id: 1,
          type: "tv",
          status: 1,
          createdAt: after(-2 * DAY),
          media: { tmdbId: 2 },
          requestedBy: { id: 3, displayName: "Dani" },
        },
      ],
    }),
    // Without a poster: those come from image.tmdb.org, never from the demo.
    "/api/v1/movie/:id": () => ({ title: "Viaje a la Luna", posterPath: null }),
    "/api/v1/tv/:id": () => ({ name: "Los vampiros", posterPath: null }),
  } satisfies FakeRoutes,
};

export async function startIncoming() {
  const started = await Promise.all(
    Object.entries(apps).map(async ([name, routes]) => ({
      name,
      ...(await startFakeApp(
        routes,
        (headers) => headers["x-api-key"] === API_KEY,
      )),
    })),
  );
  return {
    env: Object.fromEntries(
      started.flatMap(({ name, url }) => [
        [`${name}_URL`, url],
        [`${name}_API_KEY`, API_KEY],
      ]),
    ),
    close: async () => {
      await Promise.all(started.map(({ close }) => close()));
    },
  };
}
