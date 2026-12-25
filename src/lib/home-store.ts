import { sql } from "drizzle-orm";
import {
  ROLLUP_BUCKET_SECONDS,
  type HistoryExecutor,
} from "./history-rollups";
import type {
  HomeAvailability,
  HomeBand,
  HomeCause,
  HomeChange,
  HomeOverview,
  HomePoint,
  HomeService,
} from "./home-types";
import { HUB_TIME_ZONE, madridClock, madridDay, type MadridDay } from "./madrid-day";
import { SERVICE_GROUPS, serviceGroupOf } from "./service-groups";
import type { Settings } from "./types";

/**
 * Everything Inicio draws besides the overview. It reads only the 15-minute
 * rollups and the incidents, never the raw samples: every open tab polls it.
 *
 * The time columns are `timestamp` without zone and hold UTC. Instants go in
 * as `iso::timestamp` (PostgreSQL ignores the final Z) and come out as epoch
 * seconds, so the session time zone never shifts a comparison.
 */

type Executor = Pick<HistoryExecutor, "execute">;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const BUCKET_MS = ROLLUP_BUCKET_SECONDS * 1000;
const USUAL_DAYS = 30;
const USUAL_MIN_DAYS = 7;
/** Buckets on each side of the compared one: one hour. */
const USUAL_SPREAD = 4;
const WEEK_DAYS = 7;
const PREVIOUS_MIN_DAYS = 4;
/** A smaller relative difference is noise. */
const NOISE = 0.05;
const AVAILABILITY_DAYS = 30;

const stamp = (ms: number) => sql`${new Date(ms).toISOString()}::timestamp`;
const bucketStart = (ms: number) => Math.floor(ms / BUCKET_MS) * BUCKET_MS;

async function rowsOf<T>(executor: Executor, query: ReturnType<typeof sql>) {
  return (await executor.execute(query)).rows as T[];
}

type UsualRow = {
  clock: string;
  cpuDays: number;
  memoryDays: number;
  cpu: number[] | null;
  memory: number[] | null;
};

/**
 * Usual range per Madrid wall clock, so a daily job stays at its hour across a
 * clock change. Each past bucket counts for the nine clock times around it;
 * the day belongs to that clock time, so a window over midnight is one day.
 */
function readUsual(executor: Executor, hostId: string, now: number) {
  return rowsOf<UsualRow>(
    executor,
    sql`
    WITH past AS (
      SELECT bucket AT TIME ZONE 'UTC' AT TIME ZONE ${HUB_TIME_ZONE} AS local, cpu, memory
      FROM sample_rollups
      WHERE "hostId" = ${hostId}
        AND bucket >= ${stamp(now - USUAL_DAYS * DAY_MS)}
        AND bucket < ${stamp(bucketStart(now - DAY_MS))}),
    near AS (
      SELECT local + step * interval '15 minutes' AS target, cpu, memory
      FROM past CROSS JOIN generate_series(${-USUAL_SPREAD}::int, ${USUAL_SPREAD}::int) step)
    SELECT to_char(target, 'HH24:MI') AS clock,
      (count(DISTINCT target::date) FILTER (WHERE cpu IS NOT NULL))::int AS "cpuDays",
      (count(DISTINCT target::date) FILTER (WHERE memory IS NOT NULL))::int AS "memoryDays",
      percentile_cont(ARRAY[0.1, 0.9]::float[]) WITHIN GROUP (ORDER BY cpu) AS cpu,
      percentile_cont(ARRAY[0.1, 0.9]::float[]) WITHIN GROUP (ORDER BY memory) AS memory
    FROM near GROUP BY 1`,
  );
}

function band(days: number | undefined, values: number[] | null | undefined): HomeBand | null {
  if (!values || (days ?? 0) < USUAL_MIN_DAYS) return null;
  return { low: values[0], high: values[1] };
}

type Measures = Pick<
  HomePoint,
  "cpu" | "memory" | "rx" | "tx" | "ioRead" | "ioWrite"
>;
type CauseRow = {
  at: number;
  cpuName: string | null;
  cpu: number | null;
  networkName: string | null;
  network: number | null;
};

function cause(name: string | null | undefined, value: number | null | undefined): HomeCause | null {
  return name != null && value != null ? { name, value } : null;
}

async function readDay(
  executor: Executor,
  hostId: string,
  now: number,
): Promise<HomePoint[]> {
  const from = bucketStart(now - DAY_MS);
  const range = sql`"hostId" = ${hostId} AND bucket >= ${stamp(from)} AND bucket <= ${stamp(now)}`;
  const samples = await rowsOf<Measures & { at: number }>(
    executor,
    sql`SELECT extract(epoch FROM bucket)::float AS at, cpu, memory, rx, tx, "ioRead", "ioWrite"
      FROM sample_rollups WHERE ${range}`,
  );
  // An idle container is not a cause: only values above zero count.
  const causes = await rowsOf<CauseRow>(
    executor,
    sql`
    SELECT extract(epoch FROM bucket)::float AS at,
      (array_agg(container ORDER BY cpu DESC, container) FILTER (WHERE cpu > 0))[1] AS "cpuName",
      max(cpu) FILTER (WHERE cpu > 0) AS cpu,
      (array_agg(container ORDER BY network DESC, container) FILTER (WHERE network > 0))[1] AS "networkName",
      max(network) FILTER (WHERE network > 0) AS network
    FROM (SELECT bucket, container, cpu, coalesce(rx, 0) + coalesce(tx, 0) AS network
      FROM container_rollups WHERE ${range}) c
    GROUP BY bucket`,
  );
  const usual = await readUsual(executor, hostId, now);

  const sampleAt = new Map(samples.map((row) => [row.at * 1000, row]));
  const causeAt = new Map(causes.map((row) => [row.at * 1000, row]));
  const usualAt = new Map(usual.map((row) => [row.clock, row]));
  const points: HomePoint[] = [];
  for (let at = from; at <= now; at += BUCKET_MS) {
    const sample = sampleAt.get(at);
    // The bucket in progress may wait a minute for its first rollup pass: that
    // is not a gap yet.
    if (!sample && at === bucketStart(now)) break;
    const top = causeAt.get(at);
    const range = usualAt.get(madridClock(at));
    points.push({
      at: new Date(at).toISOString(),
      cpu: sample?.cpu ?? null,
      memory: sample?.memory ?? null,
      rx: sample?.rx ?? null,
      tx: sample?.tx ?? null,
      ioRead: sample?.ioRead ?? null,
      ioWrite: sample?.ioWrite ?? null,
      cpuUsual: band(range?.cpuDays, range?.cpu),
      memoryUsual: band(range?.memoryDays, range?.memory),
      cpuCause: cause(top?.cpuName, top?.cpu),
      networkCause: cause(top?.networkName, top?.network),
    });
  }
  return points;
}

/** Fourteen values, oldest first: seven previous windows and seven current. */
type Windows = (number | null)[];
const emptyWindows = (): Windows =>
  Array.from({ length: 2 * WEEK_DAYS }, () => null);

function mean(values: (number | null)[]): number | null {
  const known = values.filter((value) => value !== null);
  return known.length
    ? known.reduce((sum, value) => sum + value, 0) / known.length
    : null;
}

function compare(
  id: HomeChange["id"],
  unit: HomeChange["unit"],
  windows: Windows,
  nowMs: number,
  container: string | null = null,
): HomeChange {
  const previous = windows.slice(0, WEEK_DAYS);
  const current = windows.slice(WEEK_DAYS);
  const total = (values: Windows) => {
    const average = mean(values);
    if (unit !== "count" || average === null) return average;
    return values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  };
  const now = total(current);
  // Sums only compare over the same number of days.
  const comparable =
    unit === "count"
      ? !windows.includes(null)
      : previous.filter((value) => value !== null).length >= PREVIOUS_MIN_DAYS;
  const before =
    !comparable
      ? null
      : total(previous);
  let trend: HomeChange["trend"] = "unknown";
  if (now !== null && before !== null) {
    const difference = now - before;
    const noise =
      unit !== "count" && Math.abs(difference) < NOISE * Math.abs(before);
    trend =
      difference === 0 || noise ? "equal" : difference > 0 ? "up" : "down";
  }
  return {
    id,
    container,
    unit,
    days: current.map((value, index) => ({
      from: new Date(nowMs - (WEEK_DAYS - index) * DAY_MS).toISOString(),
      to: new Date(nowMs - (WEEK_DAYS - index - 1) * DAY_MS).toISOString(),
      value,
    })),
    previous,
    now,
    before,
    trend,
  };
}

async function readWeek(
  executor: Executor,
  hostId: string,
  now: number,
): Promise<HomeChange[]> {
  const from = now - 2 * WEEK_DAYS * DAY_MS;
  /** Index of the 24-hour window that holds a time column. */
  const windowOf = (column: string) =>
    sql`floor(extract(epoch FROM ${sql.raw(`"${column}"`)} - ${stamp(from)}) / 86400)::int`;
  const range = sql`"hostId" = ${hostId} AND bucket >= ${stamp(from)} AND bucket < ${stamp(now)}`;
  const weighted = (expression: ReturnType<typeof sql>) =>
    sql`sum((${expression}) * n) / nullif(sum(n) FILTER (WHERE (${expression}) IS NOT NULL), 0)`;

  const hostRows = await rowsOf<{
    slot: number;
    cpu: number | null;
    network: number | null;
  }>(
    executor,
    sql`SELECT ${windowOf("bucket")} AS slot, ${weighted(sql`cpu`)} AS cpu, ${weighted(sql`rx + tx`)} AS network
      FROM sample_rollups WHERE ${range} GROUP BY 1`,
  );
  const memoryRows = await rowsOf<{
    slot: number;
    container: string;
    memory: number | null;
  }>(
    executor,
    sql`SELECT ${windowOf("bucket")} AS slot, container, ${weighted(sql`memory`)} AS memory
      FROM container_rollups WHERE ${range} GROUP BY 1, 2`,
  );
  // An inhibited episode opened before the outage, so it is a real failure too.
  const failureRows = await rowsOf<{ slot: number; opened: number }>(
    executor,
    sql`SELECT ${windowOf("at")} AS slot, count(*)::int AS opened
      FROM incidents
      WHERE "hostId" = ${hostId} AND at >= ${stamp(from)} AND at < ${stamp(now)}
        AND key NOT IN (${sql.join(NOT_FAILURES.map((key) => sql`${key}`), sql`, `)})
        AND key NOT LIKE 'disk:%'
        AND severity IN ('critical', 'warning')
        AND "closedBy" IS DISTINCT FROM 'migration-dedup'
      GROUP BY 1`,
  );

  const cpu = emptyWindows();
  const network = emptyWindows();
  // A window with samples and no incident is a real zero; without samples it
  // is unknown unless an incident proves the hub was watching.
  const failures = emptyWindows();
  for (const row of hostRows) {
    cpu[row.slot] = row.cpu;
    network[row.slot] = row.network;
    failures[row.slot] = 0;
  }
  for (const row of failureRows) failures[row.slot] = row.opened;

  const memory = new Map<string, Windows>();
  for (const row of memoryRows) {
    const windows = memory.get(row.container) ?? emptyWindows();
    windows[row.slot] = row.memory;
    memory.set(row.container, windows);
  }
  const growth = (change: HomeChange) => change.now! - change.before!;
  const [grown] = [...memory]
    .map(([name, windows]) =>
      compare("container-memory", "bytes", windows, now, name),
    )
    .filter((change) => change.now !== null && change.before !== null)
    .sort(
      (a, b) =>
        growth(b) - growth(a) || a.container!.localeCompare(b.container!),
    );

  return [
    ...(grown ? [grown] : []),
    compare("network", "rate", network, now),
    compare("cpu", "percent", cpu, now),
    compare("failures", "count", failures, now),
  ].filter((change) => change.now !== null);
}

/** Conditions that ask for attention although nothing broke. */
const NOT_FAILURES = [
  "cpu",
  "memory",
  "disk",
  "temperature",
  "reboot-pending",
  "release-retained",
  "helper-cleanup",
];

/** Half-open span of epoch milliseconds. */
type Span = [from: number, to: number];

/** Sorted spans without overlaps. */
function union(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (to <= from) continue;
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

function overlap(spans: Span[], from: number, to: number): number {
  return spans.reduce(
    (sum, span) =>
      sum + Math.max(0, Math.min(span[1], to) - Math.max(span[0], from)),
    0,
  );
}

/** A real outage never shows as zero minutes. */
const minutesOf = (ms: number) =>
  ms > 0 ? Math.max(1, Math.round(ms / MINUTE_MS)) : 0;
const uptimeOf = (down: number, known: number) =>
  known > 0 ? 100 * (1 - down / known) : null;

function lastDays(now: number): MadridDay[] {
  const days = [madridDay(now)];
  while (days.length < AVAILABILITY_DAYS)
    days.unshift(madridDay(days[0].start.getTime() - 1));
  return days;
}

/**
 * Time is known where the service has samples or an incident proves that it
 * was down. Everything else (before it existed, or with the collector stopped) is unknown and stays out of the percentages. While the host does
 * not answer (`connection`) nothing tells one service from another, so the
 * outage counts for all of them.
 */
async function readAvailability(
  executor: Executor,
  hostId: string,
  expected: string[],
  now: number,
): Promise<HomeAvailability> {
  const days = lastDays(now);
  const names = [...new Set(expected)];
  if (names.length === 0)
    return {
      uptime: null,
      days: days.map((day) => ({ date: day.date, uptime: null, outages: [] })),
      groups: [],
    };
  const start = days[0].start.getTime();

  // Runs of consecutive buckets: one row per stretch with samples.
  const runs = await rowsOf<{ container: string; from: number; to: number }>(
    executor,
    sql`
    SELECT container, extract(epoch FROM min(bucket))::float AS "from",
      extract(epoch FROM max(bucket))::float AS "to"
    FROM (SELECT container, bucket,
        bucket - row_number() OVER (PARTITION BY container ORDER BY bucket) * interval '15 minutes' AS run
      FROM container_rollups
      WHERE "hostId" = ${hostId}
        AND container IN (${sql.join(names.map((name) => sql`${name}`), sql`, `)})
        AND bucket >= ${stamp(start)} AND bucket <= ${stamp(now)}) b
    GROUP BY container, run`,
  );
  const sampled = new Map<string, Span[]>();
  for (const run of runs) {
    const end = run.to * 1000 + BUCKET_MS;
    const spans = sampled.get(run.container) ?? [];
    // The bucket in progress may not be rolled up yet.
    spans.push([run.from * 1000, end >= bucketStart(now) ? now : end]);
    sampled.set(run.container, spans);
  }

  const keys = ["connection", ...names.map((name) => `container:${name}`)];
  const episodes = await rowsOf<{
    key: string;
    from: number;
    to: number | null;
  }>(
    executor,
    sql`
    SELECT key, extract(epoch FROM at)::float AS "from",
      extract(epoch FROM "resolvedAt")::float AS "to"
    FROM incidents
    WHERE "hostId" = ${hostId}
      AND key IN (${sql.join(keys.map((key) => sql`${key}`), sql`, `)})
      AND at < ${stamp(now)}
      AND ("resolvedAt" IS NULL OR "resolvedAt" > ${stamp(start)})
      AND "closedBy" IS DISTINCT FROM 'migration-dedup'`,
  );
  const spansByKey = new Map<string, Span[]>();
  for (const episode of episodes) {
    const spans = spansByKey.get(episode.key) ?? [];
    spans.push([
      Math.max(start, episode.from * 1000),
      Math.min(now, episode.to === null ? now : episode.to * 1000),
    ]);
    spansByKey.set(episode.key, spans);
  }
  const hostDown = union(spansByKey.get("connection") ?? []);

  const services = names.map((container) => {
    const down = union([
      ...hostDown,
      ...(spansByKey.get(`container:${container}`) ?? []),
    ]);
    const known = union([...(sampled.get(container) ?? []), ...down]);
    const perDay = days.map((day) => {
      const from = day.start.getTime();
      const to = Math.min(now, day.end.getTime());
      const total = overlap(down, from, to);
      return {
        down: total,
        /** Downtime of its own, while the host answered. */
        own: total - overlap(hostDown, from, to),
        known: overlap(known, from, to),
      };
    });
    const service: HomeService = {
      container,
      uptime: uptimeOf(overlap(down, start, now), overlap(known, start, now)),
      down: perDay.map((day) => (day.known > 0 ? minutesOf(day.down) : null)),
    };
    return { service, perDay };
  });

  return {
    uptime: mean(services.map(({ service }) => service.uptime)),
    days: days.map((day, index) => ({
      date: day.date,
      uptime: mean(
        services.map(({ perDay }) =>
          uptimeOf(perDay[index].down, perDay[index].known),
        ),
      ),
      outages: [
        {
          container: null,
          ms: overlap(hostDown, day.start.getTime(), Math.min(now, day.end.getTime())),
        },
        ...services.map(({ service, perDay }) => ({
          container: service.container,
          ms: perDay[index].own,
        })),
      ]
        .filter(({ ms }) => ms > 0)
        .sort(
          (a, b) =>
            b.ms - a.ms ||
            (a.container ?? "").localeCompare(b.container ?? ""),
        )
        .map(({ container, ms }) => ({ container, minutes: minutesOf(ms) })),
    })),
    groups: SERVICE_GROUPS.flatMap(({ id }) => {
      const members = services
        .map(({ service }) => service)
        .filter((service) => serviceGroupOf(service.container) === id)
        .sort((a, b) => a.container.localeCompare(b.container));
      return members.length
        ? [
            {
              id,
              uptime: mean(members.map((service) => service.uptime)),
              services: members,
            },
          ]
        : [];
    }),
  };
}

/** One query at a time, so a poll never takes more than one connection. */
export async function readHome(
  executor: Executor,
  hostId: string,
  settings: Pick<Settings, "expectedContainers">,
  now: number | Date = Date.now(),
): Promise<HomeOverview> {
  const at = now instanceof Date ? now.getTime() : now;
  return {
    day: await readDay(executor, hostId, at),
    week: await readWeek(executor, hostId, at),
    availability: await readAvailability(
      executor,
      hostId,
      settings.expectedContainers,
      at,
    ),
  };
}
