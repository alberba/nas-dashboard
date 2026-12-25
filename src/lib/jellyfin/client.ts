const REQUEST_TIMEOUT_MS = 8_000;
/** Far above a page of any query the hub makes. */
const MAX_JSON_BYTES = 32 * 1024 * 1024;

export class JellyfinConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JellyfinConfigError";
  }
}

/** Carries no address, key or remote text: it can be logged as it is. */
export class JellyfinUnavailable extends Error {
  constructor(readonly status: number) {
    super("Jellyfin no está disponible");
    this.name = "JellyfinUnavailable";
  }
}

export type JellyfinConfig = { url: string; apiKey: string };

/**
 * The key always has administrator rights, so it stays in the hub environment.
 * Both variables or none: half a configuration is a mistake to fix at start-up.
 */
export function jellyfinConfig(
  env: Record<string, string | undefined> = process.env,
): JellyfinConfig | null {
  const raw = env.JELLYFIN_URL?.trim();
  const apiKey = env.JELLYFIN_API_KEY?.trim();
  if (!raw && !apiKey) return null;
  if (!raw) throw new JellyfinConfigError("Falta JELLYFIN_URL");
  if (!apiKey) throw new JellyfinConfigError("Falta JELLYFIN_API_KEY");
  if (!/^[A-Za-z0-9_-]+$/.test(apiKey))
    throw new JellyfinConfigError("JELLYFIN_API_KEY no es válida");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new JellyfinConfigError("JELLYFIN_URL no es una URL válida");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new JellyfinConfigError("JELLYFIN_URL no es una URL válida");
  return { url: url.toString().replace(/\/+$/, ""), apiKey };
}

type RequestOptions = {
  query?: Record<string, string | number | boolean>;
  timeoutMs?: number;
  signal?: AbortSignal;
};

/** GET only: the hub never asks Jellyfin to change anything. */
export async function jellyfinFetch(
  config: JellyfinConfig,
  path: `/${string}`,
  { query = {}, timeoutMs = REQUEST_TIMEOUT_MS, signal }: RequestOptions = {},
): Promise<Response> {
  const url = new URL(config.url + path);
  for (const [name, value] of Object.entries(query))
    url.searchParams.set(name, String(value));
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      // A redirect would carry the key to another address.
      redirect: "error",
      headers: { Authorization: `MediaBrowser Token="${config.apiKey}"` },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new JellyfinUnavailable(0);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new JellyfinUnavailable(response.status);
  }
  return response;
}

/** The whole body, or null as soon as it goes over the limit. */
export async function readBounded(
  response: Response,
  limit: number,
): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  // Leaving the loop early cancels the download.
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength;
    if (total > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function jellyfinJson(
  config: JellyfinConfig,
  path: `/${string}`,
  options?: RequestOptions,
): Promise<unknown> {
  const response = await jellyfinFetch(config, path, options);
  try {
    const body = await readBounded(response, MAX_JSON_BYTES);
    if (body) return JSON.parse(body.toString("utf8"));
  } catch {
    // Cut off, too slow or not JSON: the same as no answer.
  }
  throw new JellyfinUnavailable(response.status);
}
