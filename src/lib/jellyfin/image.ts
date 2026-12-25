import {
  jellyfinConfig,
  jellyfinFetch,
  JellyfinUnavailable,
  readBounded,
} from "./client";
import { jellyfinItemId } from "./media";
import { jellyfinNotFound } from "./respond";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** The type its own bytes declare; the header of the other app is not enough. */
function imageType(bytes: Buffer): string | null {
  const ascii = (start: number, end: number) =>
    bytes.toString("latin1", start, end);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Serves a remote cover as a plain image, or 404 when it is not one. */
export async function coverResponse(upstream: Response): Promise<Response> {
  const bytes = await readBounded(upstream, MAX_IMAGE_BYTES).catch(() => null);
  const type = bytes && imageType(bytes);
  if (!type) return jellyfinNotFound();
  return new Response(new Uint8Array(bytes), {
    headers: {
      // Coming back to a list must not ask for every cover again.
      "Cache-Control": "private, max-age=3600",
      "Content-Type": type,
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** GET /api/jellyfin/image?id=…: the cover of one item and nothing else. */
export async function handleJellyfinImage(request: Request): Promise<Response> {
  const config = jellyfinConfig();
  const id = jellyfinItemId(new URL(request.url).searchParams.get("id"));
  if (!config || !id) return jellyfinNotFound();
  try {
    return await coverResponse(
      await jellyfinFetch(config, `/Items/${id}/Images/Primary`, {
        query: { maxHeight: 600, quality: 85 },
        signal: request.signal,
      }),
    );
  } catch (error) {
    if (error instanceof JellyfinUnavailable) return jellyfinNotFound();
    throw error;
  }
}
