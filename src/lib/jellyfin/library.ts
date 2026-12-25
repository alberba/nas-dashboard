import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { db as hubDb } from "../db";
import { madridDateOf, madridTarget, shiftCivilDate } from "../madrid-day";
import * as schema from "../schema";
import {
  jellyfinJson,
  JellyfinUnavailable,
  type JellyfinConfig,
} from "./client";
import {
  codecLabel,
  imageTags,
  jellyfinItemId,
  remoteText,
  resolutionLabel,
  streams,
  validEntries,
} from "./media";
import { jellyfinAnswer } from "./respond";
import type {
  JellyfinLibrary,
  JellyfinShare,
  JellyfinUnseen,
} from "./types";

type Database = NodePgDatabase<typeof schema>;
export type JellyfinLibrarySummary = Omit<
  Extract<JellyfinLibrary, { state: "ready" }>,
  "state" | "takenAt" | "stale"
>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WEEK = 7 * 24 * HOUR;
/** Quiet time in Madrid for the daily reading. */
const DAILY_HOUR = 5;
/** Waits after one, two, three… failures in a row; the last one repeats. */
const RETRY_MS = [15 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR];
const CHECK_MS = MINUTE;

/** With `MediaSources` an item can weigh tens of kilobytes. */
const LIBRARY_PAGE = 100;
const WATCHED_PAGE = 500;
const PAGE_TIMEOUT_MS = 30_000;
/** Between requests, so the reading never keeps Jellyfin busy. */
const PAUSE_MS = 200;
/** Times a listing is read when it keeps changing underneath. */
const READ_ATTEMPTS = 3;
const MAX_ITEMS = 200_000;
const MAX_SHARES = 8;
const OTHERS = "Otros";
const ROW_ID = "library";

const optionalText = z.string().nullish().catch(null);
const itemSchema = z.object({
  Id: z.string(),
  Name: remoteText,
  Type: z.string(),
  DateCreated: optionalText,
  SeriesId: optionalText,
  SeriesName: remoteText,
  /** Set on trailers, deleted scenes and the like. */
  ExtraType: optionalText,
  ImageTags: imageTags,
  /** Absent in a series. */
  MediaSources: z.unknown().optional(),
});
type RawItem = z.infer<typeof itemSchema>;
const sourceSchema = z.object({
  Id: z.string(),
  Size: z.number().positive().nullish().catch(null),
  MediaStreams: streams,
});
const watchedSchema = z.object({
  Id: z.string(),
  UserData: z.object({
    Played: z.boolean(),
    PlaybackPositionTicks: z.number(),
    PlayCount: z.number().nullish().catch(null),
    LastPlayedDate: optionalText,
  }),
});
const pageSchema = z.object({
  Items: z.array(z.unknown()),
  TotalRecordCount: z.number().int().nonnegative(),
});
const usersSchema = z.array(z.object({ Id: z.string() })).min(1);

type Reader = {
  config: JellyfinConfig;
  signal: AbortSignal;
  pauseMs: number;
};

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });
}

async function get(
  reader: Reader,
  path: `/${string}`,
  query?: Record<string, string | number | boolean>,
) {
  await pause(reader.pauseMs, reader.signal);
  reader.signal.throwIfAborted();
  return jellyfinJson(reader.config, path, {
    query,
    signal: reader.signal,
    timeoutMs: PAGE_TIMEOUT_MS,
  });
}

/**
 * Reads a whole `/Items` listing by pages. Pages are cut by position, so an
 * item added or removed meanwhile shifts the rest and one could be skipped:
 * the listing is then read again from the start. The total decides the end,
 * because Jellyfin may leave an unreadable item out of a page.
 */
async function readListing<T extends z.ZodType<{ Id: string }>>(
  reader: Reader,
  itemType: T,
  limit: number,
  query: Record<string, string | number | boolean>,
): Promise<Map<string, z.infer<T>>> {
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt += 1) {
    const items = new Map<string, z.infer<T>>();
    let total: number | null = null;
    let moved = false;
    for (let start = 0; !moved && start < (total ?? 1); start += limit) {
      const page = pageSchema.safeParse(
        await get(reader, "/Items", {
          recursive: true,
          // With an API key, Jellyfin gives a collection instead of its films.
          collapseBoxSetItems: false,
          excludeLocationTypes: "Virtual",
          sortBy: "DateCreated,SortName",
          sortOrder: "Ascending",
          ...query,
          startIndex: start,
          limit,
        }),
      );
      if (!page.success || page.data.TotalRecordCount > MAX_ITEMS)
        throw new JellyfinUnavailable(200);
      moved = total !== null && page.data.TotalRecordCount !== total;
      total = page.data.TotalRecordCount;
      for (const item of validEntries(itemType, page.data.Items)) {
        const id = jellyfinItemId(item.Id);
        if (!id) continue;
        if (items.has(id)) moved = true;
        items.set(id, item);
      }
    }
    if (!moved) return items;
  }
  throw new JellyfinUnavailable(200);
}

async function readUsers(reader: Reader): Promise<string[]> {
  const users = usersSchema.safeParse(await get(reader, "/Users"));
  const ids = users.success ? users.data.map((user) => jellyfinItemId(user.Id)) : [];
  // Missing one of them would list as unseen what that person has watched.
  if (!ids.length || ids.includes(null)) throw new JellyfinUnavailable(200);
  return ids as string[];
}

/** Item id → whether that person has started it. */
async function readWatched(reader: Reader, userId: string) {
  const items = await readListing(reader, watchedSchema, WATCHED_PAGE, {
    includeItemTypes: "Movie,Episode",
    userId,
    enableUserData: true,
    enableImages: false,
  });
  return new Map(
    [...items].map(([id, { UserData: data }]) => [
      id,
      // Closed in the first minutes, only the count keeps the trace. Of another
      // version of the same item, only the date arrives.
      data.Played ||
        data.PlaybackPositionTicks > 0 ||
        (data.PlayCount ?? 0) > 0 ||
        knownTime(data.LastPlayedDate) !== null,
    ]),
  );
}

/** Item id → started by anyone, among the people Jellyfin has at the end. */
async function readStarted(reader: Reader): Promise<Map<string, boolean>> {
  const readings = new Map<string, Map<string, boolean>>();
  let users = await readUsers(reader);
  // Another round only when someone was added or deleted during the last one.
  for (let round = 0; round < READ_ATTEMPTS; round += 1) {
    const missing = new Map<string, JellyfinUnavailable>();
    for (const id of users) {
      if (readings.has(id)) continue;
      try {
        readings.set(id, await readWatched(reader, id));
      } catch (error) {
        if (!(error instanceof JellyfinUnavailable) || error.status !== 404)
          throw error;
        missing.set(id, error);
      }
    }
    users = await readUsers(reader);
    for (const id of users) if (missing.has(id)) throw missing.get(id);
    if (users.some((id) => !readings.has(id))) continue;

    const started = new Map<string, boolean>();
    for (const user of users)
      for (const [id, value] of readings.get(user)!)
        started.set(id, value || started.get(id) === true);
    return started;
  }
  throw new JellyfinUnavailable(200);
}

function shares(totals: Map<string, number>): JellyfinShare[] {
  const known = [...totals]
    .filter(([label, bytes]) => label !== OTHERS && bytes > 0)
    .sort((a, b) => b[1] - a[1]);
  const rest = known
    .splice(MAX_SHARES)
    .reduce((sum, [, bytes]) => sum + bytes, totals.get(OTHERS) ?? 0);
  if (rest > 0) known.push([OTHERS, rest]);
  return known.map(([label, bytes]) => ({ label, bytes }));
}

/** Jellyfin writes the year 1 when it does not know the date. */
function knownTime(value: string | null | undefined): number | null {
  const time = value ? Date.parse(value) : NaN;
  return time > 0 ? time : null;
}

type Title = Omit<JellyfinUnseen, "addedAt"> & {
  addedAt: number | null;
  /** The film, or every episode of the series. */
  parts: string[];
};

function summarize(
  items: Map<string, RawItem>,
  started: Map<string, boolean>,
  now: number,
): JellyfinLibrarySummary {
  const quality = new Map<string, number>();
  const codec = new Map<string, number>();
  const kind = new Map<string, number>();
  const add = (totals: Map<string, number>, label: string, bytes: number) =>
    totals.set(label, (totals.get(label) ?? 0) + bytes);
  // Every version lists all the files of its group, so a version that is also
  // an item of its own must not count them again.
  const filmOfSource = new Map<string, Title>();
  const countedSources = new Set<string>();
  const films: Title[] = [];
  const series = new Map<string, Title>();
  let totalBytes = 0;
  let addedWeekBytes = 0;
  let seriesCount = 0;
  let episodes = 0;

  for (const [id, item] of items) {
    const sources = validEntries(sourceSchema, item.MediaSources);
    const addedAt = knownTime(item.DateCreated);
    const type = item.ExtraType ? "Extra" : item.Type;
    let bytes = 0;
    for (const source of sources) {
      if (countedSources.has(source.Id)) continue;
      countedSources.add(source.Id);
      const size = source.Size ?? 0;
      const video = source.MediaStreams.find((s) => s.Type === "Video");
      bytes += size;
      add(quality, resolutionLabel(video?.Width, video?.Height) ?? OTHERS, size);
      add(codec, codecLabel(video?.Codec) ?? OTHERS, size);
    }
    totalBytes += bytes;
    if (addedAt !== null && addedAt >= now - WEEK) addedWeekBytes += bytes;
    add(
      kind,
      type === "Movie" ? "Películas" : type === "Episode" ? "Series" : OTHERS,
      bytes,
    );

    const title = (name: string | null | undefined): Title => ({
      id,
      imageId: item.ImageTags?.Primary ? id : null,
      kind: type === "Movie" ? "movie" : "series",
      title: name ?? "Sin título",
      bytes: 0,
      addedAt,
      parts: [],
    });
    if (type === "Movie") {
      let film = sources
        .map((source) => filmOfSource.get(source.Id))
        .find(Boolean);
      if (!film) {
        film = title(item.Name);
        films.push(film);
      }
      for (const source of sources) filmOfSource.set(source.Id, film);
      film.bytes += bytes;
      film.parts.push(id);
    } else if (type === "Series") {
      seriesCount += 1;
      // Its episodes may have come first.
      const known = series.get(id);
      series.set(id, {
        ...title(item.Name),
        addedAt: addedAt ?? known?.addedAt ?? null,
        bytes: known?.bytes ?? 0,
        parts: known?.parts ?? [],
      });
    } else if (type === "Episode") {
      episodes += 1;
      const seriesId = jellyfinItemId(item.SeriesId);
      if (!seriesId) continue;
      let show = series.get(seriesId);
      if (!show) {
        show = { ...title(item.SeriesName), id: seriesId, imageId: null };
        series.set(seriesId, show);
      }
      show.bytes += bytes;
      show.parts.push(id);
    }
  }

  // What nobody's reading contains is unknown, not unseen: it may have replaced
  // a watched file a moment ago.
  const unseen = [...films, ...series.values()]
    .filter(
      ({ parts }) =>
        parts.length > 0 && parts.every((id) => started.get(id) === false),
    )
    .sort((a, b) => b.bytes - a.bytes || a.title.localeCompare(b.title, "es"))
    .map(({ id, imageId, kind, title, bytes, addedAt }) => ({
      id,
      imageId,
      kind,
      title,
      bytes,
      addedAt: addedAt === null ? null : new Date(addedAt).toISOString(),
    }));
  return {
    totalBytes,
    addedWeekBytes,
    quality: shares(quality),
    codec: shares(codec),
    kind: shares(kind),
    movies: films.length,
    series: seriesCount,
    episodes,
    unseenBytes: unseen.reduce((sum, item) => sum + item.bytes, 0),
    unseen,
  };
}

/** Reads the whole library, one request at a time. Throws if any part fails. */
export async function readLibrary(
  config: JellyfinConfig,
  {
    signal = new AbortController().signal,
    pauseMs = PAUSE_MS,
    now = Date.now(),
  }: { signal?: AbortSignal; pauseMs?: number; now?: number } = {},
): Promise<JellyfinLibrarySummary> {
  const reader = { config, signal, pauseMs };
  // People first: what is deleted while the library is read is simply gone.
  const started = await readStarted(reader);
  const items = await readListing(reader, itemSchema, LIBRARY_PAGE, {
    includeItemTypes: "Movie,Series,Episode,Video,MusicVideo",
    fields: "DateCreated,MediaSources",
    enableImageTypes: "Primary",
    enableUserData: false,
  });
  return summarize(items, started, now);
}

/** The next 05:00 in Madrid. */
function nextDaily(now: number): Date {
  const today = madridDateOf(now);
  const target = madridTarget(today, DAILY_HOUR, 0);
  return target.getTime() > now
    ? target
    : madridTarget(shiftCivilDate(today, 1), DAILY_HOUR, 0);
}

/**
 * One turn of the daily summary: does nothing until it is due. The next attempt
 * is stored before reading, so a worker that keeps restarting does not start
 * over each time.
 */
export async function refreshLibrary({
  config,
  db,
  signal = new AbortController().signal,
  now = Date.now,
  read = readLibrary,
}: {
  config: JellyfinConfig;
  db: Database;
  signal?: AbortSignal;
  now?: () => number;
  read?: typeof readLibrary;
}): Promise<"idle" | "stored" | "failed"> {
  const table = schema.jellyfinLibrary;
  const [row] = await db.select().from(table).where(eq(table.id, ROW_ID));
  if (row && row.nextAttemptAt.getTime() > now()) return "idle";
  const failures = (row?.failures ?? 0) + 1;
  const retryAt = () =>
    new Date(now() + RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
  await db
    .insert(table)
    .values({ id: ROW_ID, nextAttemptAt: retryAt() })
    .onConflictDoUpdate({
      target: table.id,
      set: { nextAttemptAt: retryAt() },
    });

  let summary: JellyfinLibrarySummary;
  try {
    summary = await read(config, { signal, now: now() });
    signal.throwIfAborted();
  } catch {
    // A shutdown is not a failure of Jellyfin.
    if (signal.aborted) return "idle";
    await db
      .update(table)
      .set({ failures, nextAttemptAt: retryAt() })
      .where(eq(table.id, ROW_ID));
    return "failed";
  }
  await db
    .update(table)
    .set({
      summary,
      takenAt: new Date(now()),
      failures: 0,
      nextAttemptAt: nextDaily(now()),
    })
    .where(eq(table.id, ROW_ID));
  return "stored";
}

/** Runs beside the worker turns: metrics and notices never wait for it. */
export function startJellyfinLibrary({
  config,
  db,
  signal,
  log,
}: {
  config: JellyfinConfig;
  db: Database;
  /** Losing the collection lock must stop the reading at once. */
  signal: AbortSignal;
  log: (line: string) => void;
}): { stop: () => Promise<void> } {
  const closed = new AbortController();
  const shutdown = AbortSignal.any([signal, closed.signal]);
  async function run() {
    while (!shutdown.aborted) {
      const result = await refreshLibrary({
        config,
        db,
        signal: shutdown,
      }).catch(() => "failed" as const);
      if (result === "failed" && !shutdown.aborted)
        log("No se pudo resumir la biblioteca de Jellyfin; se reintentará");
      await pause(CHECK_MS, shutdown);
    }
  }
  const running = run();
  return {
    async stop() {
      closed.abort();
      await running;
    },
  };
}

/** GET /api/jellyfin/library: only the stored summary, never Jellyfin. */
export const handleJellyfinLibrary = () =>
  jellyfinAnswer<JellyfinLibrary>(async () => {
    const table = schema.jellyfinLibrary;
    const [row] = await hubDb.select().from(table).where(eq(table.id, ROW_ID));
    if (!row?.summary || !row.takenAt) return { state: "pending" };
    return {
      state: "ready",
      takenAt: row.takenAt.toISOString(),
      stale: row.failures > 0,
      ...row.summary,
    };
  });
