/**
 * What the «Jellyfin» routes answer. Safe to import from client code: no field
 * carries the API key or the internal address of any app.
 *
 * Every `imageId` is opaque and only valid for the hub's own image routes.
 */

export type JellyfinKind = "movie" | "series" | "other";

/** Jellyfin did not answer; the rest of the section keeps working. */
export type JellyfinUnavailableState = { state: "unavailable" };

export type JellyfinSession = {
  /** Stable while the same playback lasts. */
  id: string;
  itemId: string;
  imageId: string | null;
  kind: JellyfinKind;
  /** The series for an episode, the film otherwise. */
  title: string;
  episode: {
    season: number | null;
    number: number | null;
    name: string | null;
  } | null;
  user: string;
  device: string;
  deviceKind: "tv" | "phone" | "tablet" | "computer" | "other";
  paused: boolean;
  positionMs: number;
  /** Null for live television and anything without a known length. */
  runtimeMs: number | null;
  /** What is being played: «4K · HEVC», or «1080p → 720p» when it is resized. */
  quality: string | null;
  bitrate: number | null;
  /** Null when nothing is converted; repackaging alone does not count. */
  conversion: { video: boolean; audio: boolean; reasons: string[] } | null;
};

/** GET /api/jellyfin/sessions */
export type JellyfinNow =
  | { state: "ready"; at: string; sessions: JellyfinSession[] }
  | JellyfinUnavailableState;

export type JellyfinAddition = {
  id: string;
  imageId: string | null;
  kind: JellyfinKind;
  title: string;
  year: number | null;
  addedAt: string;
  /** Episodes of one series added on the same Madrid day; 0 for a film. */
  episodes: number;
  quality: string | null;
  sizeBytes: number | null;
};

/** GET /api/jellyfin/additions */
export type JellyfinAdditions =
  | { state: "ready"; items: JellyfinAddition[] }
  | JellyfinUnavailableState;

/** GET /api/jellyfin/usage — read from the hub's own history. */
export type JellyfinUsage = {
  /** First moment with history; null until the collector has looked once. */
  since: string | null;
  /** Last 30 Madrid days, oldest first. Null hours: no data, never a zero. */
  days: { day: string; hours: number | null; converted: number | null }[];
  week: { hours: number; convertedShare: number | null };
  /** Hours watched at each Madrid hour, 0 to 23, over the last 30 days. */
  hourly: number[];
  people: { name: string; hours: number }[];
  top: {
    id: string;
    imageId: string | null;
    title: string;
    hours: number;
    people: number;
  }[];
};

export type JellyfinShare = { label: string; bytes: number };
export type JellyfinUnseen = {
  id: string;
  imageId: string | null;
  kind: JellyfinKind;
  title: string;
  bytes: number;
  addedAt: string | null;
};

/** GET /api/jellyfin/library — the stored daily summary. */
export type JellyfinLibrary =
  | { state: "pending" }
  | {
      state: "ready";
      takenAt: string;
      /** The last attempt failed and this is an earlier summary. */
      stale: boolean;
      totalBytes: number;
      addedWeekBytes: number;
      quality: JellyfinShare[];
      codec: JellyfinShare[];
      kind: JellyfinShare[];
      movies: number;
      series: number;
      episodes: number;
      unseenBytes: number;
      /** All of them, largest first. */
      unseen: JellyfinUnseen[];
    };

export type JellyfinIncomingApp =
  | "seerr"
  | "radarr"
  | "radarr-vo"
  | "sonarr"
  | "sonarr-vo";

/** GET /api/jellyfin/incoming */
export type JellyfinIncoming = {
  /** Apps with address and key; empty hides the block. */
  configured: JellyfinIncomingApp[];
  /** Configured apps that did not answer in time. */
  missing: JellyfinIncomingApp[];
  downloads: {
    id: string;
    app: JellyfinIncomingApp;
    imageId: string | null;
    title: string;
    /** «T2» or «T1 E5»; null for a film. */
    detail: string | null;
    /** 0 to 1. */
    progress: number;
    remainingMs: number | null;
    problem: "stalled" | "error" | null;
    message: string | null;
  }[];
  requests: {
    id: string;
    imageId: string | null;
    title: string;
    user: string;
    requestedAt: string;
  }[];
  releases: {
    id: string;
    app: JellyfinIncomingApp;
    imageId: string | null;
    title: string;
    detail: string | null;
    at: string;
  }[];
};

/** GET /api/jellyfin/errors */
export type JellyfinErrors =
  | {
      state: "ready";
      tasks: { id: string; name: string; at: string; message: string | null }[];
      access: {
        count: number;
        lastAt: string;
        accounts: { name: string; count: number; locked: boolean }[];
      } | null;
      plugins: { id: string; name: string; at: string; message: string | null }[];
    }
  | JellyfinUnavailableState;
