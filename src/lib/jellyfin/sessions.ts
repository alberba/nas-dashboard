import { z } from "zod";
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
import type { JellyfinNow, JellyfinSession } from "./types";

const MAX_SESSIONS = 100;
const TICKS_PER_MS = 10_000;

const REASONS: Record<string, string> = {
  ContainerNotSupported: "Formato de archivo no compatible",
  VideoCodecNotSupported: "Códec de vídeo no compatible",
  VideoCodecTagNotSupported: "Códec de vídeo no compatible",
  AudioCodecNotSupported: "Códec de audio no compatible",
  SubtitleCodecNotSupported: "Subtítulos no compatibles",
  AudioIsExternal: "El audio está en otro archivo",
  SecondaryAudioNotSupported: "Pista de audio secundaria no compatible",
  VideoProfileNotSupported: "Perfil de vídeo no compatible",
  VideoLevelNotSupported: "Nivel de vídeo no compatible",
  VideoResolutionNotSupported: "Resolución no compatible",
  VideoBitDepthNotSupported: "Profundidad de color no compatible",
  VideoFramerateNotSupported: "Fotogramas por segundo no compatibles",
  VideoRangeTypeNotSupported: "HDR no compatible",
  VideoRotationNotSupported: "Rotación de vídeo no compatible",
  RefFramesNotSupported: "Fotogramas de referencia no compatibles",
  AnamorphicVideoNotSupported: "Vídeo anamórfico no compatible",
  InterlacedVideoNotSupported: "Vídeo entrelazado no compatible",
  AudioChannelsNotSupported: "Canales de audio no compatibles",
  AudioProfileNotSupported: "Perfil de audio no compatible",
  AudioSampleRateNotSupported: "Frecuencia de audio no compatible",
  AudioBitDepthNotSupported: "Profundidad de audio no compatible",
  ContainerBitrateExceedsLimit: "Supera el límite de velocidad",
  VideoBitrateNotSupported: "Velocidad de vídeo no compatible",
  AudioBitrateNotSupported: "Velocidad de audio no compatible",
  StreamCountExceedsLimit: "Demasiadas pistas",
  UnknownVideoStreamInfo: "Datos de vídeo desconocidos",
  UnknownAudioStreamInfo: "Datos de audio desconocidos",
  DirectPlayError: "Falló la reproducción directa",
};
const OTHER_REASON = "Otro motivo";

const number = z.number().nonnegative().nullish().catch(null);
const flag = z.boolean().nullish().catch(null);

const itemSchema = z.object({
  Id: z.string(),
  Name: remoteText,
  Type: z.string().nullish().catch(null),
  SeriesName: remoteText,
  SeriesId: z.string().nullish().catch(null),
  SeriesPrimaryImageTag: z.string().nullish().catch(null),
  ParentIndexNumber: number,
  IndexNumber: number,
  RunTimeTicks: number,
  ImageTags: imageTags,
  Width: number,
  Height: number,
  MediaStreams: streams,
});

const sessionSchema = z.object({
  Id: z.string().min(1).max(200),
  UserName: remoteText,
  DeviceName: remoteText,
  Client: remoteText,
  LastPlaybackCheckIn: z.string().max(100).nullish().catch(null),
  NowPlayingItem: itemSchema,
  PlayState: z
    .object({
      PositionTicks: number,
      IsPaused: flag,
      PlayMethod: z.string().nullish().catch(null),
      AudioStreamIndex: number,
    })
    .nullish()
    .catch(null),
  TranscodingInfo: z
    .object({
      VideoCodec: remoteText,
      AudioCodec: remoteText,
      IsVideoDirect: flag,
      IsAudioDirect: flag,
      Bitrate: number,
      Width: number,
      Height: number,
      TranscodeReasons: z.unknown().optional(),
    })
    .nullish()
    .catch(null),
});
type RawSession = z.infer<typeof sessionSchema>;

/** A session with what only the usage history needs. */
export type PlayingSession = JellyfinSession & {
  /** Last sign of life of the client; absent when Jellyfin does not say. */
  checkIn?: string;
};

function reasons(value: unknown): string[] {
  // A list today; older servers wrote the flags in one text.
  const names = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",").map((name) => name.trim())
      : [];
  return [
    ...new Set(
      names
        .slice(0, 50)
        .filter((name) => typeof name === "string" && name !== "")
        .map((name) =>
          Object.hasOwn(REASONS, name) ? REASONS[name] : OTHER_REASON,
        ),
    ),
  ];
}

function deviceKind(raw: RawSession): JellyfinSession["deviceKind"] {
  const text = `${raw.DeviceName ?? ""} ${raw.Client ?? ""}`.toLowerCase();
  // «Android TV» and «Apple TV» before the phones they are named after.
  if (
    /\b(tv|android ?tv|google ?tv|smart ?tv|webos|tizen|roku|chromecast|shield|bravia|kodi|xbox|playstation|fire ?(tv|stick))\b/.test(
      text,
    )
  )
    return "tv";
  if (/\b(ipad\w*|tablet|tab)\b/.test(text)) return "tablet";
  if (/\b(iphone|phone|android|pixel|galaxy|ios|mobile|móvil)\b/.test(text))
    return "phone";
  if (
    /\b(web|chrome|firefox|safari|edge|opera|windows|linux|mac\w*|desktop|media player|pc)\b/.test(
      text,
    )
  )
    return "computer";
  return "other";
}

const milliseconds = (ticks: number) => Math.round(ticks / TICKS_PER_MS);

function toSession(raw: RawSession): PlayingSession | null {
  const item = raw.NowPlayingItem;
  const itemId = jellyfinItemId(item.Id);
  if (!itemId) return null;
  const isEpisode = item.Type === "Episode";
  const play = raw.PlayState;
  // Left over from an earlier playback when the file is now sent as it is.
  const transcoding =
    play?.PlayMethod === "DirectPlay" ? null : raw.TranscodingInfo;
  // Without a codec there is no such track, so nothing of it is converted.
  const video = Boolean(
    transcoding?.VideoCodec && transcoding.IsVideoDirect === false,
  );
  const audio = Boolean(
    transcoding?.AudioCodec && transcoding.IsAudioDirect === false,
  );

  const videoStream = item.MediaStreams.find((s) => s.Type === "Video");
  const audioStreams = item.MediaStreams.filter((s) => s.Type === "Audio");
  const audioStream =
    audioStreams.find((s) => s.Index === play?.AudioStreamIndex) ??
    audioStreams.find((s) => s.IsDefault) ??
    audioStreams[0];
  const source = resolutionLabel(
    videoStream?.Width ?? item.Width,
    videoStream?.Height ?? item.Height,
  );
  const target = video
    ? resolutionLabel(transcoding?.Width, transcoding?.Height)
    : null;
  const fileBitrate = (videoStream?.BitRate ?? 0) + (audioStream?.BitRate ?? 0);

  const seriesId = isEpisode ? jellyfinItemId(item.SeriesId) : null;
  return {
    id: `${raw.Id}-${itemId}`,
    itemId,
    imageId:
      seriesId && item.SeriesPrimaryImageTag
        ? seriesId
        : item.ImageTags?.Primary
          ? itemId
          : null,
    kind: itemKind(item.Type),
    title: (isEpisode ? item.SeriesName : null) ?? item.Name ?? "Sin título",
    episode: isEpisode
      ? {
          season: item.ParentIndexNumber ?? null,
          number: item.IndexNumber ?? null,
          name: item.Name ?? null,
        }
      : null,
    user: raw.UserName ?? "Sin usuario",
    device: raw.DeviceName ?? raw.Client ?? "Dispositivo desconocido",
    deviceKind: deviceKind(raw),
    paused: play?.IsPaused === true,
    positionMs: milliseconds(play?.PositionTicks ?? 0),
    runtimeMs: item.RunTimeTicks ? milliseconds(item.RunTimeTicks) : null,
    quality:
      source && target && source !== target
        ? `${source} → ${target}`
        : qualityLabel(source, videoStream?.Codec),
    bitrate: transcoding?.Bitrate || fileBitrate || null,
    conversion:
      video || audio
        ? { video, audio, reasons: reasons(transcoding?.TranscodeReasons) }
        : null,
    // Jellyfin writes the year 1 until the first one.
    checkIn: raw.LastPlaybackCheckIn?.startsWith("0001-")
      ? undefined
      : (raw.LastPlaybackCheckIn ?? undefined),
  };
}

/**
 * What is being played right now, songs included unless `skipMusic`. Throws
 * `JellyfinUnavailable`.
 */
export async function readSessions(
  config: JellyfinConfig,
  {
    skipMusic = false,
    ...options
  }: { timeoutMs?: number; signal?: AbortSignal; skipMusic?: boolean } = {},
): Promise<PlayingSession[]> {
  const body = await jellyfinJson(config, "/Sessions", options);
  if (!Array.isArray(body)) throw new JellyfinUnavailable(200);
  // Every signed-in device is a session; only some of them are playing.
  return validEntries(sessionSchema, body)
    .filter((raw) => !skipMusic || raw.NowPlayingItem.Type !== "Audio")
    .slice(0, MAX_SESSIONS)
    .flatMap((raw) => toSession(raw) ?? []);
}

/** GET /api/jellyfin/sessions */
export const handleJellyfinSessions = (request: Request) =>
  jellyfinAnswer<JellyfinNow>(async (config) => ({
    state: "ready",
    at: new Date().toISOString(),
    sessions: (await readSessions(config, { signal: request.signal })).map(
      (session) => ({ ...session, checkIn: undefined }),
    ),
  }));
