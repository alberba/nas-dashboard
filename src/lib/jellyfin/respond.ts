import {
  jellyfinConfig,
  JellyfinUnavailable,
  type JellyfinConfig,
} from "./client";
import type { JellyfinUnavailableState } from "./types";

const headers = { "Cache-Control": "no-store" };

export const jellyfinNotFound = () =>
  Response.json({ error: "No encontrado" }, { status: 404, headers });

/**
 * What every route that reads Jellyfin live shares: 404 when it is not
 * configured, and a normal answer when it is down so the page keeps working.
 */
export async function jellyfinAnswer<T>(
  read: (config: JellyfinConfig) => Promise<T>,
): Promise<Response> {
  const config = jellyfinConfig();
  if (!config) return jellyfinNotFound();
  let body: T | JellyfinUnavailableState;
  try {
    body = await read(config);
  } catch (error) {
    if (!(error instanceof JellyfinUnavailable)) throw error;
    body = { state: "unavailable" };
  }
  return Response.json(body, { headers });
}
