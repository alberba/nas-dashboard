import { and, desc, eq, gt, sql } from "drizzle-orm";
import type { db as hubDb } from "../db";
import { madridDateOf } from "../madrid-day";
import {
  jellyfinCoverage,
  jellyfinPlays,
  type JellyfinPlayHours,
} from "../schema";
import type { JellyfinConfig } from "./client";
import { readSessions, type PlayingSession } from "./sessions";
import type { JellyfinSession } from "./types";

type Database = Pick<typeof hubDb, "transaction" | "execute">;

export const JELLYFIN_READ_INTERVAL_MS = 15_000;
const READ_TIMEOUT_MS = 8_000;
/** Past this gap nobody knows what happened in between, so it adds nothing. */
export const JELLYFIN_MAX_GAP_MS = 45_000;
/**
 * When a client vanishes, Jellyfin keeps its playback moving for 5 to 10
 * minutes. Past this time without a new sign of life, nothing is added.
 */
export const JELLYFIN_MAX_SILENCE_MS = 60_000;
/** The same id after longer than this is another playback. */
const RESUME_MS = 3_600_000;
export const HOUR_MS = 3_600_000;

type Span = { from: number; to: number };
type Reading = { at: number; sessions: Map<string, JellyfinSession> };
/** The last sign of life of a playback, and when the hub first saw it. */
type Signal = { checkIn: string; seenAt: number };

/** Splits a span at the hour marks; no Madrid day or hour crosses one. */
export function byHour({ from, to }: Span): { hour: number; ms: number }[] {
  const pieces: { hour: number; ms: number }[] = [];
  for (let start = from; start < to; ) {
    const hour = Math.floor(start / HOUR_MS);
    const end = Math.min(to, (hour + 1) * HOUR_MS);
    pieces.push({ hour, ms: end - start });
    start = end;
  }
  return pieces;
}

/**
 * The part of the gap between two readings that was actually played. When the
 * pause changed in between, the position tells how much of it was playing.
 */
function playedSpan(
  before: JellyfinSession,
  after: JellyfinSession,
  gap: Span,
): Span | null {
  if (before.paused && after.paused) return null;
  if (!before.paused && !after.paused) return gap;
  const advanced = Math.min(
    Math.max(Math.round(after.positionMs - before.positionMs), 0),
    gap.to - gap.from,
  );
  if (advanced === 0) return null;
  return after.paused
    ? { from: gap.from, to: gap.from + advanced }
    : { from: gap.to - advanced, to: gap.to };
}

/** Compares the marks with each other: the two clocks may not agree. */
function nextSignals(
  signals: Map<string, Signal>,
  sessions: PlayingSession[],
  at: number,
): Map<string, Signal> {
  return new Map(
    sessions.flatMap(({ id, checkIn }) => {
      if (!checkIn) return [];
      const known = signals.get(id);
      return [[id, known?.checkIn === checkIn ? known : { checkIn, seenAt: at }]];
    }),
  );
}

async function store(
  db: Database,
  before: Reading | null,
  now: Reading,
  silent: Set<string>,
): Promise<void> {
  const gap =
    before &&
    now.at > before.at &&
    now.at - before.at <= JELLYFIN_MAX_GAP_MS
      ? { from: before.at, to: now.at }
      : null;
  await db.transaction(async (tx) => {
    // A first reading covers no time yet, but the history starts with it.
    const covered = gap ? byHour(gap) : [];
    const days = new Map([[madridDateOf(now.at), 0]]);
    for (const { hour, ms } of covered) {
      const day = madridDateOf(hour * HOUR_MS);
      days.set(day, (days.get(day) ?? 0) + ms);
    }
    for (const [day, observedMs] of days)
      await tx
        .insert(jellyfinCoverage)
        .values({ day, firstAt: new Date(now.at), observedMs })
        .onConflictDoUpdate({
          target: jellyfinCoverage.day,
          set: {
            observedMs: sql`${jellyfinCoverage.observedMs} + excluded."observedMs"`,
          },
        });

    for (const session of now.sessions.values()) {
      const [play] = await tx
        .select()
        .from(jellyfinPlays)
        .where(
          and(
            eq(jellyfinPlays.playbackId, session.id),
            eq(jellyfinPlays.person, session.user),
            gt(jellyfinPlays.lastSeenAt, new Date(now.at - RESUME_MS)),
          ),
        )
        .orderBy(desc(jellyfinPlays.lastSeenAt))
        .limit(1);
      const previous = before?.sessions.get(session.id);
      const span =
        gap && previous?.user === session.user && !silent.has(session.id)
          ? playedSpan(previous, session, gap)
          : null;
      if (!play && !span) continue;

      const hours: JellyfinPlayHours = { ...play?.hours };
      let watchedMs = play?.watchedMs ?? 0;
      let convertedMs = play?.convertedMs ?? 0;
      for (const { hour, ms } of span ? byHour(span) : []) {
        const converted = session.conversion ? ms : 0;
        const [watchedSoFar, convertedSoFar] = hours[hour] ?? [0, 0];
        hours[hour] = [watchedSoFar + ms, convertedSoFar + converted];
        watchedMs += ms;
        convertedMs += converted;
      }
      const values = {
        imageId: session.imageId,
        title: session.title,
        lastSeenAt: new Date(now.at),
        watchedMs,
        convertedMs,
        hours,
      };
      if (play)
        await tx
          .update(jellyfinPlays)
          .set(values)
          .where(eq(jellyfinPlays.id, play.id));
      else
        await tx.insert(jellyfinPlays).values({
          ...values,
          playbackId: session.id,
          itemId: session.itemId,
          kind: session.kind,
          person: session.user,
          device: session.device,
          startedAt: new Date(span!.from),
        });
    }
  });
}

/**
 * Reads Jellyfin on its own timer, outside the worker turns: a slow answer
 * delays nothing else, and a long turn does not leave playbacks uncounted. Only
 * the time between two good readings in a row counts, so an outage, a restart
 * or a suspended process adds nothing.
 */
export function startJellyfinRecorder({
  config,
  db,
  signal,
  log,
  read = readSessions,
}: {
  config: JellyfinConfig;
  db: Database;
  /** Losing the collection lock must stop the readings at once. */
  signal: AbortSignal;
  log: (line: string) => void;
  read?: typeof readSessions;
}): { stop: () => Promise<void> } {
  const closed = new AbortController();
  const shutdown = AbortSignal.any([signal, closed.signal]);
  let last: Reading | null = null;
  // Kept through failed readings, which say nothing about the client.
  let signals = new Map<string, Signal>();
  let failing = false;
  let running: Promise<void> | null = null;

  async function readOnce() {
    const before = last;
    // Restored only when this reading is stored: a failure breaks the chain.
    last = null;
    try {
      const sessions = await read(config, {
        timeoutMs: READ_TIMEOUT_MS,
        signal: shutdown,
        // The usage counts hours watched.
        skipMusic: true,
      });
      if (shutdown.aborted) return;
      const now: Reading = {
        at: Date.now(),
        sessions: new Map(sessions.map((session) => [session.id, session])),
      };
      signals = nextSignals(signals, sessions, now.at);
      const silent = new Set(
        [...signals]
          .filter(([, { seenAt }]) => now.at - seenAt > JELLYFIN_MAX_SILENCE_MS)
          .map(([id]) => id),
      );
      await store(db, before, now, silent);
      last = now;
      failing = false;
    } catch {
      if (!failing && !shutdown.aborted)
        log("No se pudo registrar el uso de Jellyfin; se reintentará");
      failing = true;
    }
  }

  function tick() {
    if (shutdown.aborted) return;
    running ??= readOnce().finally(() => {
      running = null;
    });
  }

  tick();
  const timer = setInterval(tick, JELLYFIN_READ_INTERVAL_MS);
  return {
    async stop() {
      clearInterval(timer);
      closed.abort();
      await running;
    },
  };
}

/** Playbacks and coverage older than 12 months. */
export async function pruneJellyfinHistory(
  db: Pick<typeof hubDb, "execute">,
): Promise<void> {
  await db.execute(
    sql`DELETE FROM jellyfin_plays WHERE "lastSeenAt" < now() - interval '12 months'`,
  );
  await db.execute(
    sql`DELETE FROM jellyfin_coverage WHERE "firstAt" < now() - interval '12 months'`,
  );
}
