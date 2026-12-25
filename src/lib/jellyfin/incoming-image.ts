import { coverResponse } from "./image";
import { incomingFetch } from "./incoming-client";
import { incomingConfig, type IncomingAppConfig } from "./incoming-config";
import { jellyfinNotFound } from "./respond";
import type { JellyfinIncomingApp } from "./types";

const IMAGE_TIMEOUT_MS = 8_000;
const APP_IMAGE = /^(radarr|radarr-vo|sonarr|sonarr-vo)\.([1-9]\d{0,9})$/;
const TMDB_IMAGE = /^tmdb\.([A-Za-z0-9_-]{1,64}\.(?:jpg|png))$/;

/** Poster that Radarr or Sonarr keeps for one of its titles. */
export const appImageId = (
  app: Exclude<JellyfinIncomingApp, "seerr">,
  mediaId: number,
) => `${app}.${mediaId}`;

/** Seerr only gives the file name of the poster in TMDB («/abc.jpg»). */
export function tmdbImageId(posterPath: string | null | undefined) {
  const id = `tmdb.${posterPath?.replace(/^\//, "")}`;
  return posterPath && TMDB_IMAGE.test(id) ? id : null;
}

/**
 * The id chooses among fixed addresses and never carries one: the host comes
 * from the environment or is image.tmdb.org, and redirects are not followed.
 */
function requestImage(
  id: string,
  apps: IncomingAppConfig[],
  signal: AbortSignal,
): Promise<Response> | null {
  const tmdb = TMDB_IMAGE.exec(id);
  if (tmdb)
    return apps.some(({ app }) => app === "seerr")
      ? fetch(`https://image.tmdb.org/t/p/w342/${tmdb[1]}`, {
          cache: "no-store",
          redirect: "error",
          signal,
        })
      : null;
  const local = APP_IMAGE.exec(id);
  const config = local && apps.find(({ app }) => app === local[1]);
  return config
    ? incomingFetch(
        config,
        `/api/v3/mediacover/${local[2]}/poster-250.jpg`,
        signal,
      )
    : null;
}

/** GET /api/jellyfin/incoming-image?id=… */
export async function handleIncomingImage(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  ]);
  const image = requestImage(id, incomingConfig(), signal);
  if (!image) return jellyfinNotFound();
  // A missing poster is a gap in the page, not a failure of the hub.
  const response = await image.catch(() => null);
  if (!response?.ok) {
    await response?.body?.cancel().catch(() => undefined);
    return jellyfinNotFound();
  }
  return coverResponse(response);
}
