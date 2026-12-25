import { asc, gte } from "drizzle-orm";
import type { db as hubDb } from "../db";
import {
  madridClock,
  madridDateOf,
  madridTarget,
  shiftCivilDate,
} from "../madrid-day";
import { jellyfinCoverage, jellyfinPlays } from "../schema";
import { jellyfinConfig } from "./client";
import { HOUR_MS } from "./history";
import type { JellyfinUsage } from "./types";

const DAYS = 30;
const WEEK_DAYS = 7;
const TOP_ITEMS = 12;
/** A zero is only claimed when at least this share of the day was observed. */
const MIN_ZERO_COVERAGE = 0.5;

const inHours = (ms: number) => ms / HOUR_MS;

export async function readUsage(
  db: Pick<typeof hubDb, "select">,
  now = Date.now(),
): Promise<JellyfinUsage> {
  const today = madridDateOf(now);
  const dates = Array.from({ length: DAYS }, (_, i) =>
    shiftCivilDate(today, i - DAYS + 1),
  );
  const start = madridTarget(dates[0], 0, 0);
  const week = new Set(dates.slice(-WEEK_DAYS));

  const [first] = await db
    .select({ at: jellyfinCoverage.firstAt })
    .from(jellyfinCoverage)
    .orderBy(asc(jellyfinCoverage.firstAt))
    .limit(1);
  const coverage = await db
    .select()
    .from(jellyfinCoverage)
    .where(gte(jellyfinCoverage.day, dates[0]));
  const plays = await db
    .select()
    .from(jellyfinPlays)
    .where(gte(jellyfinPlays.lastSeenAt, start))
    .orderBy(asc(jellyfinPlays.lastSeenAt));

  const observed = new Map(coverage.map((row) => [row.day, row.observedMs]));
  const byDay = new Map(dates.map((day) => [day, { watched: 0, converted: 0 }]));
  const hourly = new Array<number>(24).fill(0);
  const people = new Map<string, number>();
  const top = new Map<
    string,
    { itemId: string; imageId: string | null; title: string; ms: number; people: Set<string> }
  >();
  const slots = new Map<string, { day: string; hour: number }>();
  const slotOf = (hour: string) => {
    let slot = slots.get(hour);
    if (!slot) {
      const at = Number(hour) * HOUR_MS;
      slot = { day: madridDateOf(at), hour: Number(madridClock(at).slice(0, 2)) };
      slots.set(hour, slot);
    }
    return slot;
  };

  for (const play of plays) {
    let playMs = 0;
    for (const [hour, [watched, converted]] of Object.entries(play.hours)) {
      const slot = slotOf(hour);
      const day = byDay.get(slot.day);
      // A playback may have begun before the first day shown.
      if (!day) continue;
      day.watched += watched;
      day.converted += converted;
      hourly[slot.hour] += watched;
      playMs += watched;
      if (week.has(slot.day))
        people.set(play.person, (people.get(play.person) ?? 0) + watched);
    }
    if (playMs === 0) continue;
    // Every episode has its own id; the series is only known by its title.
    const key =
      play.kind === "series" ? `series:${play.title}` : `item:${play.itemId}`;
    const entry = top.get(key) ?? {
      itemId: play.itemId,
      imageId: null,
      title: play.title,
      ms: 0,
      people: new Set<string>(),
    };
    // Oldest first: the latest title and image win.
    entry.itemId = play.itemId;
    entry.imageId = play.imageId ?? entry.imageId;
    entry.title = play.title;
    entry.ms += playMs;
    entry.people.add(play.person);
    top.set(key, entry);
  }

  const days = dates.map((day) => {
    const { watched, converted } = byDay.get(day)!;
    const from = madridTarget(day, 0, 0).getTime();
    const to = Math.min(now, madridTarget(shiftCivilDate(day, 1), 0, 0).getTime());
    const known =
      watched > 0 ||
      (observed.has(day) &&
        observed.get(day)! >= (to - from) * MIN_ZERO_COVERAGE);
    return {
      day,
      hours: known ? inHours(watched) : null,
      converted: known ? inHours(converted) : null,
    };
  });
  const weekTotals = [...week].reduce(
    (sum, day) => ({
      watched: sum.watched + byDay.get(day)!.watched,
      converted: sum.converted + byDay.get(day)!.converted,
    }),
    { watched: 0, converted: 0 },
  );

  return {
    since: first?.at.toISOString() ?? null,
    days,
    week: {
      hours: inHours(weekTotals.watched),
      convertedShare: weekTotals.watched
        ? weekTotals.converted / weekTotals.watched
        : null,
    },
    hourly: hourly.map(inHours),
    people: [...people]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, ms]) => ({ name, hours: inHours(ms) })),
    top: [...top.values()]
      .sort((a, b) => b.ms - a.ms || a.title.localeCompare(b.title))
      .slice(0, TOP_ITEMS)
      .map(({ itemId, imageId, title, ms, people: viewers }) => ({
        id: itemId,
        imageId,
        title,
        hours: inHours(ms),
        people: viewers.size,
      })),
  };
}

/** GET /api/jellyfin/usage. It reads the hub's own rows, never Jellyfin. */
export async function jellyfinUsage(
  db: Pick<typeof hubDb, "select">,
): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  if (!jellyfinConfig())
    return Response.json({ error: "No encontrado" }, { status: 404, headers });
  return Response.json(await readUsage(db), { headers });
}
