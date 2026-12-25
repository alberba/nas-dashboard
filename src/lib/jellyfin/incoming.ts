import { z } from "zod";
import { madridDateOf, parseCivilDate, shiftCivilDate } from "../madrid-day";
import { incomingJson, IncomingUnavailable } from "./incoming-client";
import { incomingConfig, type IncomingAppConfig } from "./incoming-config";
import { appImageId, tmdbImageId } from "./incoming-image";
import { remoteText, validEntries } from "./media";
import type { JellyfinIncoming, JellyfinIncomingApp } from "./types";

/** Everything one app has to answer, pages and titles included. */
const APP_TIMEOUT_MS = 5_000;
const QUEUE_PAGE = 200;
const QUEUE_MAX_PAGES = 10;
const REQUESTS_PAGE = 100;
/** No more requests than titles fit in the cache. */
const REQUESTS_MAX_PAGES = 5;
const RELEASE_DAYS = 14;
const DAY_MS = 86_400_000;
const MAX_MESSAGE = 500;

type Download = JellyfinIncoming["downloads"][number];
type Request = JellyfinIncoming["requests"][number];
type Release = JellyfinIncoming["releases"][number];
type ServarrApp = Exclude<JellyfinIncomingApp, "seerr">;

const optional = <T extends z.ZodType>(schema: T) =>
  schema.nullish().catch(null);
const positive = optional(z.number().int().positive());
const index = optional(z.number().int().nonnegative());
const bytes = optional(z.number().nonnegative());
const text = optional(z.string());

const mediaSchema = z.object({
  id: positive,
  title: remoteText,
  tmdbId: positive,
  tvdbId: positive,
  images: optional(z.array(z.object({ coverType: text }))),
});
type Media = z.infer<typeof mediaSchema>;

const queueRowSchema = z.object({
  id: z.number(),
  title: remoteText,
  seasonNumber: index,
  episode: optional(z.object({ seasonNumber: index, episodeNumber: index })),
  movie: optional(mediaSchema),
  series: optional(mediaSchema),
  size: bytes,
  sizeleft: bytes,
  estimatedCompletionTime: text,
  status: text,
  trackedDownloadStatus: text,
  trackedDownloadState: text,
  errorMessage: remoteText,
  statusMessages: z
    .unknown()
    .optional()
    .transform((value) =>
      validEntries(
        z.object({ messages: optional(z.array(remoteText)) }),
        value,
      ),
    ),
  downloadId: optional(z.string().max(200)),
});
type QueueRow = z.infer<typeof queueRowSchema>;

const isMovieApp = (app: ServarrApp) => app.startsWith("radarr");

function mediaImage(app: ServarrApp, media: Media | null | undefined) {
  return media?.id && media.images?.some(({ coverType }) => coverType === "poster")
    ? appImageId(app, media.id)
    : null;
}

/** The state decides, never the text: each app translates its messages. */
function problemOf(row: QueueRow): Download["problem"] {
  if (
    row.status === "failed" ||
    row.trackedDownloadStatus === "error" ||
    ["importBlocked", "failedPending", "failed"].includes(
      row.trackedDownloadState ?? "",
    )
  )
    return "error";
  // qBittorrent torrents without peers arrive as «warning».
  if (
    row.status === "warning" ||
    row.status === "downloadClientUnavailable" ||
    row.trackedDownloadStatus === "warning"
  )
    return "stalled";
  return null;
}

function messageOf(row: QueueRow): string | null {
  const messages = row.errorMessage
    ? [row.errorMessage]
    : row.statusMessages.flatMap(({ messages }) => messages ?? []);
  return (
    [...new Set(messages.filter(Boolean))].join(" · ").slice(0, MAX_MESSAGE) ||
    null
  );
}

/** «T1 E5», «T1 E5-E6» for a double episode and «T1» for anything longer. */
function episodesLabel(rows: QueueRow[]): string | null {
  const seasons = new Set<number>();
  const episodes = new Set<number>();
  for (const row of rows) {
    const season = row.episode?.seasonNumber ?? row.seasonNumber;
    if (season != null) seasons.add(season);
    if (row.episode?.episodeNumber != null)
      episodes.add(row.episode.episodeNumber);
  }
  const [first, ...rest] = [...seasons].sort((a, b) => a - b);
  if (first === undefined) return null;
  if (rest.length) return `T${first}-T${rest.at(-1)}`;
  const [start, end, more] = [...episodes].sort((a, b) => a - b);
  if (start === undefined || more !== undefined) return `T${first}`;
  if (end === undefined) return `T${first} E${start}`;
  return end === start + 1 ? `T${first} E${start}-E${end}` : `T${first}`;
}

/**
 * Sonarr repeats a season pack once per episode, each row with the size of the
 * whole download: they are grouped by download and never added up.
 */
function groupDownloads(
  app: ServarrApp,
  rows: QueueRow[],
  now: number,
): Download[] {
  const groups = new Map<string, QueueRow[]>();
  for (const row of rows) {
    // Held back by a delay profile, or already in the library.
    if (["delay", "fallback"].includes(row.status ?? "")) continue;
    if (["imported", "ignored"].includes(row.trackedDownloadState ?? ""))
      continue;
    // Nothing sent to the download client yet has no download id.
    const key =
      row.downloadId ||
      `pending:${row.movie?.id ?? row.series?.id ?? ""}:${row.title ?? row.id}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups].map(([key, group]) => {
    const failing =
      group.find((row) => problemOf(row) === "error") ??
      group.find((row) => problemOf(row));
    const row = failing ?? group[0];
    const media = isMovieApp(app) ? row.movie : row.series;
    const problem = problemOf(row);
    const end = Date.parse(row.estimatedCompletionTime ?? "");
    const size = row.size ?? 0;
    const left = row.sizeleft ?? size;
    return {
      id: `${app}:${key}`,
      app,
      imageId: mediaImage(app, media),
      title: media?.title ?? row.title ?? "Descarga sin título",
      detail: isMovieApp(app) ? null : episodesLabel(group),
      progress: size > 0 ? Math.min(1, Math.max(0, 1 - left / size)) : 0,
      remainingMs:
        problem || row.status === "paused" || Number.isNaN(end)
          ? null
          : Math.max(0, end - now),
      problem,
      message: problem && messageOf(row),
    };
  });
}

async function readQueue(
  config: IncomingAppConfig,
  app: ServarrApp,
  signal: AbortSignal,
  now: number,
): Promise<Download[]> {
  const include: Record<string, boolean> = isMovieApp(app)
    ? { includeMovie: true, includeUnknownMovieItems: true }
    : {
        includeSeries: true,
        includeEpisode: true,
        includeUnknownSeriesItems: true,
      };
  const rows: unknown[] = [];
  for (let page = 1; page <= QUEUE_MAX_PAGES; page += 1) {
    const answer = z
      .object({ totalRecords: z.number(), records: z.array(z.unknown()) })
      .safeParse(
        await incomingJson(config, "/api/v3/queue", signal, {
          page,
          pageSize: QUEUE_PAGE,
          ...include,
        }),
      );
    if (!answer.success) throw new IncomingUnavailable(200);
    rows.push(...answer.data.records);
    if (!answer.data.records.length || rows.length >= answer.data.totalRecords)
      break;
  }
  return groupDownloads(app, validEntries(queueRowSchema, rows), now);
}

const movieReleaseSchema = mediaSchema.extend({
  monitored: optional(z.boolean()),
  inCinemas: text,
  digitalRelease: text,
  physicalRelease: text,
});
const episodeReleaseSchema = z.object({
  id: z.number(),
  seasonNumber: z.number().int().nonnegative(),
  episodeNumber: z.number().int().nonnegative(),
  airDateUtc: z.string(),
  monitored: optional(z.boolean()),
  series: mediaSchema,
});

/** A release and what identifies it in both the ES and the VO versions. */
type KeyedRelease = { key: string; release: Release };

/** Radarr gives calendar dates as UTC midnight: only the day means something. */
function movieReleases(
  app: ServarrApp,
  value: unknown[],
  from: string,
  to: string,
): KeyedRelease[] {
  return validEntries(movieReleaseSchema, value).flatMap((movie) => {
    const first = [
      { detail: "En cines", at: movie.inCinemas },
      { detail: "Digital", at: movie.digitalRelease },
      { detail: "En disco", at: movie.physicalRelease },
    ]
      .map(({ detail, at }) => ({ detail, at: at?.slice(0, 10) ?? "" }))
      .filter(({ at }) => parseCivilDate(at) && at >= from && at <= to)
      .sort((a, b) => a.at.localeCompare(b.at))[0];
    if (!first || !movie.id || movie.monitored === false) return [];
    return {
      key: movie.tmdbId ? `tmdb:${movie.tmdbId}` : `${app}:${movie.id}`,
      release: {
        id: `${app}:${movie.id}`,
        app,
        imageId: mediaImage(app, movie),
        title: movie.title ?? "Película sin título",
        ...first,
      },
    };
  });
}

function episodeReleases(
  app: ServarrApp,
  value: unknown[],
  now: number,
  to: string,
): KeyedRelease[] {
  return validEntries(episodeReleaseSchema, value).flatMap((episode) => {
    const at = Date.parse(episode.airDateUtc);
    if (!(at >= now) || madridDateOf(at) > to || episode.monitored === false)
      return [];
    const { series, seasonNumber, episodeNumber } = episode;
    return {
      key: series.tvdbId
        ? `tvdb:${series.tvdbId}:${seasonNumber}:${episodeNumber}`
        : `${app}:${episode.id}`,
      release: {
        id: `${app}:${episode.id}`,
        app,
        imageId: mediaImage(app, series),
        title: series.title ?? "Serie sin título",
        detail: `T${seasonNumber} E${episodeNumber}`,
        at: new Date(at).toISOString(),
      },
    };
  });
}

async function readReleases(
  config: IncomingAppConfig,
  app: ServarrApp,
  signal: AbortSignal,
  now: number,
): Promise<KeyedRelease[]> {
  const from = madridDateOf(now);
  const to = shiftCivilDate(from, RELEASE_DAYS);
  // A day more on each side: the exact limits are Madrid days, applied here.
  const answer = await incomingJson(config, "/api/v3/calendar", signal, {
    start: new Date(now - DAY_MS).toISOString(),
    end: new Date(now + (RELEASE_DAYS + 1) * DAY_MS).toISOString(),
    unmonitored: false,
    ...(isMovieApp(app) ? {} : { includeSeries: true }),
  });
  if (!Array.isArray(answer)) throw new IncomingUnavailable(200);
  return isMovieApp(app)
    ? movieReleases(app, answer, from, to)
    : episodeReleases(app, answer, now, to);
}

const requestSchema = z.object({
  id: z.number().int(),
  type: z.enum(["movie", "tv"]),
  createdAt: z.string(),
  media: z.object({ tmdbId: z.number().int().positive() }),
  requestedBy: optional(
    z.object({
      displayName: remoteText,
      username: remoteText,
      jellyfinUsername: remoteText,
    }),
  ),
});
const titleSchema = z.object({
  title: remoteText,
  name: remoteText,
  posterPath: text,
});

type Title = { title: string; imageId: string | null };
const TITLE_TTL_MS = DAY_MS;
const TITLE_CACHE_SIZE = 500;
const TITLE_LOOKUPS = 6;
/** The title is a call per request, and this block is read again and again. */
const titles = new Map<string, Title & { until: number }>();

/** How long the last requests read stand in for a Seerr that does not answer. */
const REQUESTS_TTL_MS = 3_600_000;
let lastRequests: { requests: Request[]; until: number } | null = null;

/** For the tests. */
export function resetIncomingMemory() {
  titles.clear();
  lastRequests = null;
}

async function readTitle(
  config: IncomingAppConfig,
  type: "movie" | "tv",
  tmdbId: number,
  signal: AbortSignal,
  now: number,
): Promise<Title> {
  const key = `${type}:${tmdbId}`;
  const cached = titles.get(key);
  if (cached && cached.until > now) return cached;
  try {
    const answer = titleSchema.parse(
      await incomingJson(config, `/api/v1/${type}/${tmdbId}`, signal, {
        language: "es",
      }),
    );
    const title = type === "movie" ? answer.title : answer.name;
    if (title) {
      const found = { title, imageId: tmdbImageId(answer.posterPath) };
      titles.delete(key);
      titles.set(key, { ...found, until: now + TITLE_TTL_MS });
      if (titles.size > TITLE_CACHE_SIZE)
        titles.delete(titles.keys().next().value!);
      return found;
    }
  } catch {
    // The request is still pending even when its title cannot be read.
  }
  return {
    title: type === "movie" ? "Película sin título" : "Serie sin título",
    imageId: null,
  };
}

async function readRequests(
  config: IncomingAppConfig,
  signal: AbortSignal,
  now: number,
): Promise<Request[]> {
  const rows: unknown[] = [];
  for (let page = 0; page < REQUESTS_MAX_PAGES; page += 1) {
    const answer = z
      .object({
        pageInfo: optional(z.object({ results: z.number() })),
        results: z.array(z.unknown()),
      })
      .safeParse(
        await incomingJson(config, "/api/v1/request", signal, {
          take: REQUESTS_PAGE,
          skip: page * REQUESTS_PAGE,
          filter: "pending",
          sort: "added",
        }),
      );
    if (!answer.success) throw new IncomingUnavailable(200);
    const { pageInfo, results } = answer.data;
    rows.push(...results);
    if (!results.length || rows.length >= (pageInfo?.results ?? 0)) break;
  }
  // A request made between two pages moves the last one to the next.
  const pending = [
    ...new Map(
      validEntries(requestSchema, rows).map((entry) => [entry.id, entry]),
    ).values(),
  ].filter(({ createdAt }) => !Number.isNaN(Date.parse(createdAt)));
  const requests: Request[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: TITLE_LOOKUPS }, async () => {
      while (next < pending.length) {
        const position = next++;
        const { id, type, media, requestedBy, createdAt } = pending[position];
        requests[position] = {
          id: String(id),
          ...(await readTitle(config, type, media.tmdbId, signal, now)),
          user:
            requestedBy?.displayName ??
            requestedBy?.username ??
            requestedBy?.jellyfinUsername ??
            "Sin nombre",
          requestedAt: new Date(createdAt).toISOString(),
        };
      }
    }),
  );
  return requests.map(({ id, imageId, title, user, requestedAt }) => ({
    id,
    imageId,
    title,
    user,
    requestedAt,
  }));
}

type AppAnswer = {
  missing: boolean;
  downloads: Download[];
  requests: Request[];
  releases: KeyedRelease[];
};

async function readApp(
  config: IncomingAppConfig,
  now: number,
  timeoutMs: number,
): Promise<AppAnswer> {
  const signal = AbortSignal.timeout(timeoutMs);
  const { app } = config;
  let missing = false;
  // Half an answer is still shown, but the app is named as missing.
  const orEmpty = async <T>(reading: Promise<T[]>) => {
    try {
      return await reading;
    } catch (error) {
      if (!(error instanceof IncomingUnavailable)) throw error;
      missing = true;
      return [];
    }
  };
  if (app === "seerr") {
    let requests = await orEmpty(readRequests(config, signal, now));
    // Seerr waits for its own Radarr and Sonarr: one that hangs silences it too.
    if (!missing) lastRequests = { requests, until: now + REQUESTS_TTL_MS };
    else if (lastRequests && lastRequests.until > now)
      requests = lastRequests.requests;
    return { missing, downloads: [], requests, releases: [] };
  }
  const [downloads, releases] = await Promise.all([
    orEmpty(readQueue(config, app, signal, now)),
    orEmpty(readReleases(config, app, signal, now)),
  ]);
  return { missing, downloads, requests: [], releases };
}

/** Everything the configured apps answered, each within its own time. */
export async function readIncoming(
  configs: IncomingAppConfig[] = incomingConfig(),
  { now = Date.now(), timeoutMs = APP_TIMEOUT_MS } = {},
): Promise<JellyfinIncoming> {
  const answers = await Promise.all(
    configs.map((config) => readApp(config, now, timeoutMs)),
  );
  const releases = new Map<string, Release>();
  for (const { key, release } of answers.flatMap((answer) => answer.releases))
    if (!releases.has(key)) releases.set(key, release);
  return {
    configured: configs.map(({ app }) => app),
    missing: configs
      .filter((_, position) => answers[position].missing)
      .map(({ app }) => app),
    downloads: answers
      .flatMap((answer) => answer.downloads)
      .sort(
        (a, b) =>
          (a.remainingMs ?? Number.MAX_VALUE) -
          (b.remainingMs ?? Number.MAX_VALUE),
      ),
    requests: answers.flatMap((answer) => answer.requests),
    releases: [...releases.values()].sort(
      (a, b) => Date.parse(a.at) - Date.parse(b.at),
    ),
  };
}

/** GET /api/jellyfin/incoming: without any app, `configured` is empty. */
export async function handleIncoming(): Promise<Response> {
  return Response.json(await readIncoming(), {
    headers: { "Cache-Control": "no-store" },
  });
}
