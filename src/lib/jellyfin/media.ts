import { z } from "zod";
import type { JellyfinKind } from "./types";

const MAX_TEXT = 300;

/** Optional field of a remote answer: anything unexpected counts as absent. */
const optional = <T extends z.ZodType>(schema: T) =>
  schema.nullish().catch(null);

/** Remote text: one line without control characters, cut to a sane length. */
export const remoteText = optional(
  z
    .string()
    .transform(
      (value) =>
        value
          .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
          .trim()
          .slice(0, MAX_TEXT) || null,
    ),
);

const ITEM_ID =
  /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The canonical item id (32 lowercase hexadecimal digits), or null. */
export function jellyfinItemId(value: unknown): string | null {
  return typeof value === "string" && ITEM_ID.test(value)
    ? value.replaceAll("-", "").toLowerCase()
    : null;
}

const size = optional(z.number().positive());
const index = optional(z.number().int().nonnegative());

const streamSchema = z.object({
  Type: optional(z.string()),
  Codec: remoteText,
  Width: size,
  Height: size,
  BitRate: size,
  Index: index,
  IsDefault: optional(z.boolean()),
});

/** Drops the malformed entries instead of rejecting the whole list. */
export function validEntries<T extends z.ZodType>(
  schema: T,
  value: unknown,
): z.infer<T>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = schema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

export const streams = z
  .unknown()
  .optional()
  .transform((value) => validEntries(streamSchema, value));

export const imageTags = optional(z.object({ Primary: optional(z.string()) }));

export function itemKind(type: string | null | undefined): JellyfinKind {
  if (type === "Movie") return "movie";
  return type === "Episode" || type === "Season" || type === "Series"
    ? "series"
    : "other";
}

/** Both sides count: a cropped film is 1920 wide, and a 4:3 one 1080 high. */
export function resolutionLabel(
  width: number | null | undefined,
  height: number | null | undefined,
): string | null {
  const w = width ?? 0;
  const h = height ?? 0;
  if (!w && !h) return null;
  if (w >= 3000 || h >= 2000) return "4K";
  if (w >= 2200 || h >= 1300) return "1440p";
  if (w >= 1800 || h >= 1000) return "1080p";
  if (w >= 1200 || h >= 700) return "720p";
  return h > 480 ? "576p" : "480p";
}

const CODEC_LABELS: Record<string, string> = {
  hevc: "HEVC",
  h265: "HEVC",
  h264: "H.264",
  avc: "H.264",
  av1: "AV1",
  vp8: "VP8",
  vp9: "VP9",
  mpeg2video: "MPEG-2",
  mpeg4: "MPEG-4",
  vc1: "VC-1",
};

export function codecLabel(codec: string | null | undefined): string | null {
  if (!codec) return null;
  return CODEC_LABELS[codec.toLowerCase()] ?? codec.toUpperCase();
}

/** «4K · HEVC», with whatever part is known. */
export function qualityLabel(
  resolution: string | null,
  codec: string | null | undefined,
): string | null {
  return [resolution, codecLabel(codec)].filter(Boolean).join(" · ") || null;
}
