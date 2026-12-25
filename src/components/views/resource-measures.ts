import { bytes } from "@/lib/format";
import { HUB_TIME_ZONE } from "@/lib/madrid-day";
import type { Metrics, Overview } from "@/lib/types";
import { rateFigure, wholePercent } from "../home/resource-chart";
import type { MeasureId } from "./routes";

/** What Recursos can draw and how each value is written, scaled and dated. */

export type Point = Overview["history"][number] & {
  [field: string]: number | string | null | undefined;
};
export type ContainerRow = {
  at: string;
  container: string;
  cpu: number | null;
  memory: number | null;
  rx: number | null;
  tx: number | null;
};
export type Kind = "percent" | "rate" | "load" | "ms";
type Reading = (point: Point) => number | null;
/** One way to look at a measure: its line and, when there is one, a part of it. */
export type Lens = {
  id: string;
  label: string;
  kind: Kind;
  main: Reading;
  /** `rest` names what is left of a total once the part is taken out. */
  part?: { label: string; rest?: string; of: Reading };
};
export type Measure = {
  id: MeasureId;
  name: string;
  lenses: [Lens, ...Lens[]];
  /** Absent when containers do not report this measure. */
  containers?: {
    of: (row: Omit<ContainerRow, "at" | "container">) => number | null;
    format: (value: number) => string;
  };
};

export const known = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
/** Total of two readings; unknown only when both are. */
const sum = (a: unknown, b: unknown) =>
  known(a) === null && known(b) === null
    ? null
    : (known(a) ?? 0) + (known(b) ?? 0);
const field =
  (name: string): Reading =>
  (point) =>
    known(point[name]);

export const decimal = (value: number, digits = 1) =>
  value.toLocaleString("es", { maximumFractionDigits: digits });
export function rate(value: number) {
  const { text, unit } = rateFigure(value);
  return `${text} ${unit}`;
}

export const measures: Measure[] = [
  {
    id: "cpu",
    name: "CPU",
    lenses: [
      { id: "use", label: "Uso", kind: "percent", main: field("cpu") },
      {
        id: "load",
        label: "Carga",
        kind: "load",
        main: field("load1"),
        part: { label: "15 min", of: field("load15") },
      },
    ],
    containers: {
      of: (row) => row.cpu,
      format: (value) => `${decimal(value)} %`,
    },
  },
  {
    id: "memory",
    name: "Memoria",
    lenses: [
      { id: "use", label: "Memoria", kind: "percent", main: field("memory") },
      { id: "swap", label: "Swap", kind: "percent", main: field("swap") },
    ],
    containers: { of: (row) => row.memory, format: (value) => bytes(value) },
  },
  {
    id: "network",
    name: "Red",
    lenses: [
      {
        id: "use",
        label: "Tráfico",
        kind: "rate",
        main: (point) => sum(point.rx, point.tx),
        part: { label: "Salida", rest: "Entrada", of: field("tx") },
      },
    ],
    containers: { of: (row) => sum(row.rx, row.tx), format: rate },
  },
  {
    id: "disks",
    name: "Discos",
    lenses: [
      {
        id: "use",
        label: "Velocidad",
        kind: "rate",
        main: (point) => sum(point.ioRead, point.ioWrite),
        part: { label: "Escritura", rest: "Lectura", of: field("ioWrite") },
      },
      {
        id: "wait",
        label: "Espera",
        kind: "ms",
        main: field("writeAwait"),
        part: { label: "Lectura", of: field("readAwait") },
      },
      {
        id: "busy",
        label: "Ocupación",
        kind: "percent",
        main: field("utilization"),
      },
    ],
  },
];

/** More points than this are noise at the width of the chart. */
const MAX_POINTS = 180;

/**
 * Averages neighbouring buckets until the chart can show them apart. The last
 * bucket stays alone: it is the present. A group is unknown only when all of
 * its buckets are. The size of the memory is not averaged: the mean of before
 * and after an upgrade is a size the host never had.
 */
export function condense(history: Point[]): Point[] {
  const size = Math.ceil(history.length / MAX_POINTS);
  if (size <= 1) return history;
  const past = history.slice(0, -1);
  const points: Point[] = [];
  for (let from = 0; from < past.length; from += size) {
    const group = past.slice(from, from + size);
    const point: Point = { ...group[0] };
    for (const name of Object.keys(point)) {
      if (name === "at") continue;
      const values = group.map((item) => known(item[name])).filter((v) => v !== null);
      point[name] = !values.length
        ? null
        : name === "memoryTotal"
          ? Math.max(...values)
          : values.reduce((total, value) => total + value, 0) / values.length;
    }
    points.push(point);
  }
  return [...points, history[history.length - 1]];
}

/** The history with its last bucket replaced by what the host reads right now. */
export function withPresent(history: Point[], metrics: Metrics): Point[] {
  const { memory, network, io, load } = metrics;
  const swap = memory.swap;
  const last = history.at(-1);
  if (!last) return [];
  const live = {
    cpu: metrics.cpu,
    memory: (memory.used / memory.total) * 100,
    memoryTotal: memory.total,
    swap: swap && swap.total > 0 ? (swap.used / swap.total) * 100 : null,
    rx: network.rx,
    tx: network.tx,
    ioRead: io.read,
    ioWrite: io.write,
    load1: load?.[0] ?? null,
    load15: load?.[2] ?? null,
    readAwait: io.latency?.readMs ?? null,
    writeAwait: io.latency?.writeMs ?? null,
    utilization: io.latency?.utilization ?? null,
  };
  const present: Point = { ...last };
  for (const [name, value] of Object.entries(live))
    if (known(value) !== null) present[name] = value;
  return [...history.slice(0, -1), present];
}

export type Share = { name: string; values: (number | null)[] };

/**
 * What each container takes of a measure, aligned with the buckets of the
 * chart and heaviest first over the period. Docker counts one thread as 100 %,
 * so CPU is divided by the threads to add up to the figure of the host.
 */
export function containerShares(
  id: MeasureId,
  rows: ContainerRow[],
  points: Point[],
  metrics: Metrics,
  /** Whether the last bucket is the present; without connection it is not. */
  live = true,
): Share[] {
  const containers = measures.find((measure) => measure.id === id)?.containers;
  if (!containers || !points.length) return [];
  const { of } = containers;
  const threads =
    id === "cpu"
      ? metrics.cpuCores?.length || metrics.system?.threads || 1
      : 1;
  const read = (row: Omit<ContainerRow, "at" | "container">) => {
    const value = of(row);
    return value === null ? null : value / threads;
  };
  const starts = points.map((point) => Date.parse(point.at));
  /** Bucket of the chart each time belongs to; the rows come in time order. */
  const bucketOf = new Map<string, number>();
  for (const { at } of rows)
    if (!bucketOf.has(at)) {
      const time = Date.parse(at);
      bucketOf.set(at, starts.findLastIndex((start) => start <= time));
    }
  const shares = new Map<string, (number | null)[]>();
  const valuesOf = (name: string) => {
    const held = shares.get(name) ?? points.map(() => null);
    shares.set(name, held);
    return held;
  };
  const counts = new Map<string, number>();
  for (const row of rows) {
    const at = bucketOf.get(row.at) ?? -1;
    const value = read(row);
    if (at < 0 || value === null) continue;
    const values = valuesOf(row.container);
    const key = `${at}:${row.container}`;
    const count = counts.get(key) ?? 0;
    values[at] = ((values[at] ?? 0) * count + value) / (count + 1);
    counts.set(key, count + 1);
  }
  for (const { name, state, cpu, memory, network } of live
    ? (metrics.containers ?? [])
    : []) {
    if (state !== "running") continue;
    const value = read({
      cpu,
      memory,
      rx: network?.rx ?? null,
      tx: network?.tx ?? null,
    });
    if (value !== null) valuesOf(name)[points.length - 1] = value;
  }
  const weight = (values: (number | null)[]) =>
    values.reduce<number>((total, value) => total + (value ?? 0), 0);
  return [...shares]
    .map(([name, values]) => ({ name, values }))
    .sort((a, b) => weight(b.values) - weight(a.values));
}

export function figure(kind: Kind, value: number | null) {
  if (value === null) return { text: "—", unit: "" };
  if (kind === "percent") return { text: wholePercent(value), unit: "%" };
  if (kind === "rate") return rateFigure(value);
  return {
    text: decimal(value, value < 10 ? 1 : 0),
    unit: kind === "ms" ? "ms" : "",
  };
}
export function words(kind: Kind, value: number | null) {
  const { text, unit } = figure(kind, value);
  return unit ? `${text} ${unit}` : text;
}

/** Round top of the vertical scale, a little over the highest value. */
export function ceiling(kind: Kind, peak: number) {
  if (kind === "percent")
    return [20, 40, 60, 80, 100].find((top) => top >= peak * 1.12) ?? 100;
  const base =
    kind === "rate"
      ? 1024 ** Math.floor(Math.log(Math.max(peak, 1024)) / Math.log(1024))
      : 1;
  const target = Math.max((peak * 1.15) / base, 0.01);
  const power = 10 ** Math.floor(Math.log10(target));
  const step = [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].find(
    (size) => size * power >= target,
  );
  return (step ?? 10) * power * base;
}

const timeZone = HUB_TIME_ZONE;
const isDay = (range: string) => ["1h", "6h", "24h"].includes(range);

/** The instant of a bucket; `long` is for reading it, short for the axis. */
export function clock(at: number | string, range: string, long = false) {
  const time = { hour: "2-digit", minute: "2-digit" } as const;
  return new Date(at).toLocaleString("es", {
    timeZone,
    ...(isDay(range)
      ? time
      : long
        ? { weekday: "short", day: "numeric", month: "short", ...time }
        : range === "7d"
          ? { weekday: "short", day: "numeric" }
          : { day: "numeric", month: "short" }),
  });
}

const HOUR = 3_600_000;
/** Distance between axis marks, in a wide chart and in a narrow one. */
const steps: Record<string, [wide: number, narrow: number]> = {
  "1h": [HOUR / 6, HOUR / 3],
  "6h": [HOUR, 2 * HOUR],
  "24h": [3 * HOUR, 6 * HOUR],
  "7d": [24 * HOUR, 48 * HOUR],
  "30d": [120 * HOUR, 240 * HOUR],
};

/** Milliseconds that Madrid is ahead of UTC at an instant. */
function madridOffset(at: number) {
  const minute = Math.floor(at / 60_000) * 60_000;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(minute)
      .map(({ type, value }) => [type, Number(value)]),
  );
  return (
    Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) -
    minute
  );
}

/** Axis marks on round hours and days, with their place among the buckets. */
export function ticksFor(points: Point[], range: string, narrow: boolean) {
  const times = points.map((point) => Date.parse(point.at));
  const step = (steps[range] ?? steps["24h"])[narrow ? 1 : 0];
  const start = times[0];
  const end = times[times.length - 1];
  const found: { at: number; place: number }[] = [];
  const first = start + madridOffset(start);
  for (let wall = Math.ceil(first / step) * step; ; wall += step) {
    // The offset is read again so a clock change does not move the marks.
    const guess = wall - madridOffset(start);
    const at = wall - madridOffset(guess);
    if (!(at <= end)) return found;
    if (at < start) continue;
    const next = times.findIndex((time) => time >= at);
    const previous = times[next - 1] ?? times[next];
    const span = times[next] - previous;
    found.push({ at, place: next - (span > 0 ? (times[next] - at) / span : 0) });
  }
}
