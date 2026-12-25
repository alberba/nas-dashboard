import { readBounded } from "./client";
import type { IncomingAppConfig } from "./incoming-config";

const JSON_LIMIT = 16 * 1024 * 1024;

/** Carries no address, key or remote text: it can be logged as it is. */
export class IncomingUnavailable extends Error {
  constructor(readonly status: number) {
    super("La aplicación no está disponible");
    this.name = "IncomingUnavailable";
  }
}

/** GET only: the hub never asks these apps to change anything. */
export async function incomingFetch(
  config: IncomingAppConfig,
  path: `/${string}`,
  signal: AbortSignal,
  query: Record<string, string | number | boolean> = {},
): Promise<Response> {
  const url = new URL(config.url + path);
  for (const [name, value] of Object.entries(query))
    url.searchParams.set(name, String(value));
  let response: Response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      // A redirect would carry the key to another address.
      redirect: "error",
      headers: { "X-Api-Key": config.apiKey },
      signal,
    });
  } catch {
    throw new IncomingUnavailable(0);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new IncomingUnavailable(response.status);
  }
  return response;
}

export async function incomingJson(
  ...request: Parameters<typeof incomingFetch>
): Promise<unknown> {
  const response = await incomingFetch(...request);
  try {
    const body = await readBounded(response, JSON_LIMIT);
    if (body) return JSON.parse(body.toString("utf8"));
  } catch {
    // Cut halfway or not JSON: the same as not answering.
  }
  throw new IncomingUnavailable(response.status);
}
