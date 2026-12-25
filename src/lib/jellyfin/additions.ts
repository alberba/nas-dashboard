import { z } from "zod";
import { madridDateOf } from "../madrid-day";
import {
  jellyfinJson,
  JellyfinUnavailable,
  type JellyfinConfig,
} from "./client";
import {
  imageTags,
  itemKind,
  jellyfinItemId,
  qualityLabel,
  remoteText,
  resolutionLabel,
  streams,
  validEntries,
} from "./media";
import { jellyfinAnswer } from "./respond";
import type { JellyfinAddition, JellyfinAdditions } from "./types";

const MAX_ADDITIONS = 24;
const PAGE_SIZE = 200;
/** Enough for a whole series added at once; past it, the oldest are left out. */
const MAX_PAGES = 5;
const TOTAL_TIMEOUT_MS = 12_000;

const itemSchema = z.object({
  Id: z.string(),
  Name: remoteText,
  Type: z.string(),
  DateCreated: z.string(),
  ProductionYear: z.number().int().min(1).max(9999).nullish().catch(null),
  SeriesId: z.string().nullish().catch(null),
  SeriesName: remoteText,
  SeriesPrimaryImageTag: z.string().nullish().catch(null),
  ImageTags: imageTags,
  MediaSources: z.unknown().optional(),
});
const sourceSchema = z.object({
  Size: z.number().positive().nullish().catch(null),
  MediaStreams: streams,
});
const pageSchema = z.object({ Items: z.array(z.unknown()) });

function toAddition(
  raw: z.infer<typeof itemSchema>,
): { day: string; addition: JellyfinAddition } | null {
  const itemId = jellyfinItemId(raw.Id);
  const addedAt = new Date(raw.DateCreated);
  if (!itemId || Number.isNaN(addedAt.getTime())) return null;
  const day = madridDateOf(addedAt);
  const isEpisode = raw.Type === "Episode";
  const seriesId = isEpisode ? jellyfinItemId(raw.SeriesId) : null;
  const sources = validEntries(sourceSchema, raw.MediaSources);
  const video = sources[0]?.MediaStreams.find((s) => s.Type === "Video");
  const addition: JellyfinAddition = {
    // One entry for each series and day.
    id: seriesId ? `${seriesId}-${day}` : itemId,
    imageId:
      seriesId && raw.SeriesPrimaryImageTag
        ? seriesId
        : raw.ImageTags?.Primary
          ? itemId
          : null,
    kind: itemKind(raw.Type),
    title: (isEpisode ? raw.SeriesName : null) ?? raw.Name ?? "Sin título",
    year: raw.ProductionYear ?? null,
    addedAt: addedAt.toISOString(),
    episodes: isEpisode ? 1 : 0,
    quality: qualityLabel(
      resolutionLabel(video?.Width, video?.Height),
      video?.Codec,
    ),
    sizeBytes:
      sources.reduce((sum, source) => sum + (source.Size ?? 0), 0) || null,
  };
  return { day, addition };
}

/** The last things added, newest first. Throws `JellyfinUnavailable`. */
export async function readAdditions(
  config: JellyfinConfig,
  signal?: AbortSignal,
): Promise<JellyfinAddition[]> {
  const deadline = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  const groups = new Map<string, { day: string; addition: JellyfinAddition }>();
  // An item moves to the next page when another one is added meanwhile.
  const seen = new Set<string>();
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // `/Items/Latest` needs a user, and an API key has none.
    const body = pageSchema.safeParse(
      await jellyfinJson(config, "/Items", {
        query: {
          recursive: true,
          // With an API key, Jellyfin gives a collection instead of its films.
          collapseBoxSetItems: false,
          includeItemTypes: "Movie,Episode",
          excludeLocationTypes: "Virtual",
          sortBy: "DateCreated",
          sortOrder: "Descending",
          fields: "DateCreated,MediaSources",
          enableImageTypes: "Primary",
          enableUserData: false,
          enableTotalRecordCount: false,
          startIndex: page * PAGE_SIZE,
          limit: PAGE_SIZE,
        },
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      }),
    );
    if (!body.success) throw new JellyfinUnavailable(200);
    let lastDay = "";
    for (const raw of validEntries(itemSchema, body.data.Items)) {
      const next = toAddition(raw);
      if (!next || seen.has(raw.Id)) continue;
      seen.add(raw.Id);
      lastDay = next.day;
      const { addition } = next;
      const group = groups.get(addition.id)?.addition;
      if (!group) {
        groups.set(addition.id, next);
        continue;
      }
      group.episodes += addition.episodes;
      if (addition.sizeBytes)
        group.sizeBytes = (group.sizeBytes ?? 0) + addition.sizeBytes;
      if (group.quality !== addition.quality) group.quality = null;
    }
    if (body.data.Items.length < PAGE_SIZE) break;
    // Older pages can still add episodes to a group of the last day read.
    const last = [...groups.values()][MAX_ADDITIONS - 1];
    if (last && lastDay && lastDay < last.day) break;
  }
  return [...groups.values()]
    .slice(0, MAX_ADDITIONS)
    .map(({ addition }) => addition);
}

/** GET /api/jellyfin/additions */
export const handleJellyfinAdditions = (request: Request) =>
  jellyfinAnswer<JellyfinAdditions>(async (config) => ({
    state: "ready",
    items: await readAdditions(config, request.signal),
  }));
