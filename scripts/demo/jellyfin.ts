/**
 * The Jellyfin of the demo, with the shape of the 12.4 API. To answer another
 * path, add it to `routes`. Titles are in the public domain; people, files and
 * covers are invented.
 */
import { createHash } from "node:crypto";
import { startFakeApp, type FakeRoutes } from "./fake-app";
import { poster } from "./poster";

const API_KEY = "demo-only-jellyfin-key";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GB = 1e9;
const startedAt = Date.now();

export const demoId = (name: string) =>
  createHash("md5").update(name).digest("hex");
const ticks = (ms: number) => Math.round(ms) * 10_000;

const RESOLUTIONS = {
  "4K": [3840, 2160],
  "1080p": [1920, 1080],
  "720p": [1280, 720],
} as const;
type Video = {
  resolution: keyof typeof RESOLUTIONS;
  codec: "hevc" | "h264" | "av1";
  gb: number;
  minutes: number;
};

function mediaStreams({ resolution, codec, gb, minutes }: Video) {
  const [Width, Height] = RESOLUTIONS[resolution];
  const audio = 640_000;
  return [
    {
      Type: "Video",
      Index: 0,
      Codec: codec,
      Width,
      Height,
      BitRate: Math.round((gb * GB * 8) / (minutes * 60)) - audio,
      IsDefault: true,
    },
    {
      Type: "Audio",
      Index: 1,
      Codec: "eac3",
      Language: "spa",
      Channels: 6,
      BitRate: audio,
      IsDefault: true,
    },
  ];
}

function baseItem(name: string, video: Video, addedAgo: number) {
  const [Width, Height] = RESOLUTIONS[video.resolution];
  const streams = mediaStreams(video);
  return {
    Name: name,
    Id: demoId(name),
    DateCreated: new Date(startedAt - addedAgo).toISOString(),
    RunTimeTicks: ticks(video.minutes * 60_000),
    Width,
    Height,
    MediaType: "Video",
    IsFolder: false,
    MediaStreams: streams,
    MediaSources: [
      {
        Id: demoId(name),
        Container: "mkv",
        Size: video.gb * GB,
        MediaStreams: streams,
      },
    ],
  };
}

const film = (name: string, year: number, video: Video, addedAgo: number) => ({
  ...baseItem(name, video, addedAgo),
  Type: "Movie",
  ProductionYear: year,
  ImageTags: { Primary: demoId(`${name} cover`) },
});

const episode = (
  series: string,
  year: number,
  [season, number, name]: [number, number, string],
  video: Video,
  addedAgo: number,
) => ({
  ...baseItem(`${series} ${season}x${number}`, video, addedAgo),
  Name: name,
  Type: "Episode",
  ProductionYear: year,
  IndexNumber: number,
  ParentIndexNumber: season,
  SeriesName: series,
  SeriesId: demoId(series),
  SeriesPrimaryImageTag: demoId(`${series} cover`),
  ImageTags: {},
});

const video = (
  resolution: Video["resolution"],
  codec: Video["codec"],
  gb: number,
  minutes: number,
): Video => ({ resolution, codec, gb, minutes });

export const metropolis = film(
  "Metrópolis",
  1927,
  video("4K", "hevc", 24.1, 153),
  40 * DAY,
);
export const flashGordon = [
  episode("Flash Gordon", 1936, [1, 5, "La torre de la destrucción"], video("1080p", "hevc", 1.8, 20), 26 * HOUR),
  episode("Flash Gordon", 1936, [1, 4, "La batalla contra los hombres tiburón"], video("1080p", "hevc", 1.7, 20), 26 * HOUR + 60_000),
];

/** The library, newest first; the summary and the history can use it too. */
export const items = [
  film("El gabinete del doctor Caligari", 1920, video("4K", "hevc", 18.7, 76), 2 * HOUR),
  film("El chico", 1921, video("1080p", "hevc", 4.9, 68), 3 * HOUR),
  film("Nosferatu", 1922, video("1080p", "h264", 8.2, 94), 25 * HOUR),
  ...flashGordon,
  film("El maquinista de La General", 1926, video("1080p", "h264", 9.4, 79), 2 * DAY),
  film("Charada", 1963, video("4K", "hevc", 38.2, 113), 3 * DAY),
  film("El acorazado Potemkin", 1925, video("4K", "hevc", 31.6, 75), 4 * DAY),
  film("El moderno Sherlock Holmes", 1924, video("1080p", "h264", 5.1, 45), 5 * DAY),
  film("La quimera del oro", 1925, video("1080p", "hevc", 6.7, 95), 7 * DAY),
  film("La mujer en la Luna", 1929, video("4K", "hevc", 29.5, 169), 9 * DAY),
  film("Häxan", 1922, video("720p", "h264", 3.2, 105), 12 * DAY),
  metropolis,
].sort((a, b) => b.DateCreated.localeCompare(a.DateCreated));

/** Moves on while the demo runs, and starts again at the end. */
function position(item: { RunTimeTicks: number }, from: number) {
  const elapsed = ticks(Date.now() - startedAt);
  return Math.round((item.RunTimeTicks * from + elapsed) % item.RunTimeTicks);
}

const sessions = () => [
  {
    Id: demoId("session tv"),
    UserId: demoId("Marta"),
    UserName: "Marta",
    Client: "Android TV",
    DeviceName: "Tele del salón",
    DeviceId: demoId("device tv"),
    ApplicationVersion: "0.19.0",
    IsActive: true,
    LastActivityDate: new Date().toISOString(),
    PlayState: {
      PositionTicks: position(metropolis, 0.58),
      CanSeek: true,
      IsPaused: false,
      IsMuted: false,
      AudioStreamIndex: 1,
      MediaSourceId: metropolis.Id,
      PlayMethod: "DirectPlay",
    },
    NowPlayingItem: metropolis,
  },
  {
    Id: demoId("session phone"),
    UserId: demoId("Dani"),
    UserName: "Dani",
    Client: "Jellyfin Android",
    DeviceName: "Móvil de Dani",
    DeviceId: demoId("device phone"),
    ApplicationVersion: "2.7.0",
    IsActive: true,
    LastActivityDate: new Date().toISOString(),
    PlayState: {
      PositionTicks: position(flashGordon[1], 0.41),
      CanSeek: true,
      IsPaused: false,
      IsMuted: false,
      AudioStreamIndex: 1,
      MediaSourceId: flashGordon[1].Id,
      PlayMethod: "Transcode",
    },
    NowPlayingItem: flashGordon[1],
    TranscodingInfo: {
      AudioCodec: "aac",
      VideoCodec: "h264",
      Container: "ts",
      IsVideoDirect: false,
      IsAudioDirect: false,
      Bitrate: 4_000_000,
      Framerate: 60,
      CompletionPercentage: 55,
      Width: 1280,
      Height: 720,
      AudioChannels: 2,
      HardwareAccelerationType: "qsv",
      TranscodeReasons: ["VideoCodecNotSupported", "AudioCodecNotSupported"],
    },
  },
  // Signed in without playing anything: most sessions of a real server.
  {
    Id: demoId("session web"),
    UserId: demoId("Lucía"),
    UserName: "Lucía",
    Client: "Jellyfin Web",
    DeviceName: "Firefox",
    DeviceId: demoId("device web"),
    IsActive: true,
    LastActivityDate: new Date().toISOString(),
    PlayState: { CanSeek: false, IsPaused: false, IsMuted: false },
  },
];

const ago = (ms: number) => new Date(startedAt - ms).toISOString();
const tasks = [
  {
    Id: demoId("task scan"),
    Name: "Escanear la biblioteca",
    State: "Idle",
    LastExecutionResult: {
      StartTimeUtc: ago(5 * HOUR + 60_000),
      EndTimeUtc: ago(5 * HOUR),
      Status: "Failed",
      ErrorMessage: "Could not find a part of the path '/data/media/movies'.",
    },
  },
  {
    Id: demoId("task chapters"),
    Name: "Extraer imágenes de los capítulos",
    State: "Idle",
    LastExecutionResult: {
      StartTimeUtc: ago(20 * HOUR),
      EndTimeUtc: ago(19 * HOUR),
      Status: "Completed",
    },
  },
];
/** Newest first, as Jellyfin gives them. */
const activity = ["lucia", "lucia", "admin", "lucia", "lucia", "lucia"].map(
  (name, index) => ({
    Id: 100 - index,
    Type: "AuthenticationFailed",
    Name: `Intento fallido de inicio de sesión de ${name}`,
    ShortOverview: "Dirección IP: 192.0.2.10",
    Date: ago(9 * HOUR + index * 60_000),
    UserId: "00000000000000000000000000000000",
    Severity: "Error",
  }),
);

const routes: FakeRoutes = {
  "/ScheduledTasks": () => tasks,
  "/System/ActivityLog/Entries": ({ url }) => {
    const type = url.searchParams.get("type") ?? "";
    const found = activity.filter((entry) => entry.Type.includes(type));
    return { Items: found, TotalRecordCount: found.length, StartIndex: 0 };
  },
  "/Sessions": sessions,
  "/Items": ({ url }) => {
    const types = url.searchParams.get("includeItemTypes")?.split(",");
    const start = Number(url.searchParams.get("startIndex") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? items.length);
    const found = items.filter((item) => !types || types.includes(item.Type));
    return {
      Items: found.slice(start, start + limit),
      TotalRecordCount: found.length,
      StartIndex: start,
    };
  },
  "/Items/:id/Images/Primary": ({ params }) => poster(params.id),
};

export async function startJellyfin() {
  const app = await startFakeApp(
    routes,
    (headers) => headers.authorization === `MediaBrowser Token="${API_KEY}"`,
  );
  return {
    ...app,
    env: { JELLYFIN_URL: app.url, JELLYFIN_API_KEY: API_KEY },
  };
}
