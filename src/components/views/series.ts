import { bytes } from "@/lib/format";

export type SeriesField =
  | "cpu"
  | "memory"
  | "swap"
  | "storage"
  | "rx"
  | "tx"
  | "ioRead"
  | "ioWrite"
  | "load1"
  | "load5"
  | "load15"
  | "readAwait"
  | "writeAwait"
  | "containerCpu"
  | "containerMemory"
  | "containerRx"
  | "containerTx";
export type HistoryPoint = {
  at: string;
  [field: string]: string | number | null | undefined;
};
export type History = HistoryPoint[];
/** How a series value is formatted; inferred from `field` when not given. */
export type SeriesKind = "percent" | "bytes" | "rate" | "load" | "latency";
export type Series = {
  field: string;
  label: string;
  color: string;
  kind?: SeriesKind;
};

/** History periods offered by the period picker, in display order. */
export const ranges = [
  { id: "1h", label: "1h", spoken: "la última hora" },
  { id: "6h", label: "6h", spoken: "las últimas 6 horas" },
  { id: "24h", label: "24h", spoken: "las últimas 24 horas" },
  { id: "7d", label: "7d", spoken: "los últimos 7 días" },
  { id: "30d", label: "30d", spoken: "los últimos 30 días" },
];

const loadFields: SeriesField[] = ["load1", "load5", "load15"];
const latencyFields: SeriesField[] = ["readAwait", "writeAwait"];

export const isRate = (field: string) =>
  ["rx", "tx", "ioRead", "ioWrite", "containerRx", "containerTx"].includes(field);
export const isBytes = (field: string) => field === "containerMemory";
export const isPercent = (field: string) =>
  ["cpu", "memory", "swap", "storage", "containerCpu"].includes(field);
export const isLoad = (field: string) =>
  loadFields.includes(field as SeriesField);
export const isLatency = (field: string) =>
  latencyFields.includes(field as SeriesField);
/** Series whose scale is not fixed to 0–100. */
export const isScaled = (field: string) =>
  isRate(field) ||
  isBytes(field) ||
  isLoad(field) ||
  isLatency(field) ||
  field === "containerCpu";

/** Measure kind of a series: the explicit `kind`, or inferred from its field. */
export function seriesKind(series: Series): SeriesKind {
  if (series.kind) return series.kind;
  const field = series.field as SeriesField;
  if (isRate(field)) return "rate";
  if (isBytes(field)) return "bytes";
  if (isLatency(field)) return "latency";
  if (isLoad(field)) return "load";
  return "percent";
}

export function seriesSummary(history: History, field: string) {
  const values = history
    .map((point) => point[field])
    .filter(
      (value): value is number =>
        typeof value === "number" && Number.isFinite(value),
    );
  if (!values.length) return { average: null, peak: null, samples: 0 };
  return {
    average: values.reduce((sum, value) => sum + value, 0) / values.length,
    peak: Math.max(...values),
    samples: values.length,
  };
}

export function formatSeries(
  field: string,
  value: number | null | undefined,
  kind?: SeriesKind,
) {
  if (value === null || value === undefined) return "sin datos";
  const measure =
    kind ?? seriesKind({ field, label: "", color: "" });
  if (measure === "rate") return bytes(value, true);
  if (measure === "bytes") return bytes(value);
  if (measure === "latency")
    return `${value.toLocaleString("es", { maximumFractionDigits: 1 })} ms`;
  if (measure === "load")
    return value.toLocaleString("es", { maximumFractionDigits: 2 });
  // Percentages below 10 keep two decimals so a container at 0,04 % does not
  // collapse to 0 %; Intl trims trailing zeros (0,1 stays «0,1»).
  return (
    value.toLocaleString("es", {
      maximumFractionDigits: Math.abs(value) < 10 ? 2 : 1,
    }) + " %"
  );
}

/**
 * Axis ("nice") scale for a chart: automatic peak with 1/2/2.5/5 steps and
 * four intervals, so ticks land on round numbers instead of a fixed 0–100.
 */
export function niceScale(
  rawMax: number,
  kind: SeriesKind = "percent",
): { max: number; ticks: number[] } {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return { max: 1, ticks: [0, 0.5, 1] };
  const rawStep = rawMax / 4;
  // Byte scales step in binary units (1/2/5 × 1024^k) so ticks read as
  // 100 MB, 1,0 GB…; everything else steps in decimal 1/2/2.5/5.
  const binary = kind === "bytes" || kind === "rate";
  const magnitude = binary
    ? 1024 ** Math.floor(Math.log(rawStep) / Math.log(1024))
    : 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / magnitude;
  // A binary magnitude spans 1–1024, so its steps go on after 10.
  const steps = binary
    ? [1, 2, 5, 10, 20, 50, 100, 200, 500, 1024]
    : [1, 2, 2.5, 5, 10];
  const step = magnitude * (steps.find((size) => norm <= size) ?? steps.at(-1)!);
  const max = Math.ceil(rawMax / step) * step;
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
  return { max, ticks };
}

/** One row per container and bucket, as served by `/api/containers-history`. */
export type ContainerHistoryRow = {
  at: string;
  container: string;
  cpu: number | null;
  memory: number | null;
  rx: number | null;
  tx: number | null;
};

/**
 * Pivots per-container rows into chart points keyed `cpu:<name>` /
 * `memory:<name>`, over the union of buckets in time order. A container
 * absent from a bucket stays `null` there, never zero.
 */
export function pivotContainers(rows: ContainerHistoryRow[]): History {
  const byAt = new Map<string, Map<string, ContainerHistoryRow>>();
  for (const row of rows) {
    const bucket = byAt.get(row.at) ?? new Map();
    bucket.set(row.container, row);
    byAt.set(row.at, bucket);
  }
  return [...byAt.keys()]
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .map((at) => {
      const point: HistoryPoint = { at };
      for (const [name, row] of byAt.get(at) ?? []) {
        point[`cpu:${name}`] = row.cpu;
        point[`memory:${name}`] = row.memory;
        point[`rx:${name}`] = row.rx;
        point[`tx:${name}`] = row.tx;
      }
      return point;
    });
}

/** Container names present in the rows, heaviest first for the given metric. */
export function rankedContainers(
  points: History,
  metric: string,
  filter = "",
): string[] {
  const needle = filter.trim().toLowerCase();
  const totals = new Map<string, number>();
  for (const point of points) {
    for (const key of Object.keys(point)) {
      if (!key.startsWith(`${metric}:`)) continue;
      const value = point[key];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      const name = key.slice(metric.length + 1);
      totals.set(name, (totals.get(name) ?? 0) + value);
    }
  }
  return [...totals.keys()]
    .filter((name) => !needle || name.toLowerCase().includes(needle))
    .sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
}

/**
 * Spectral colour for the container at `rank` of `count`: rank 0 (heaviest,
 * drawn at the bottom of the stack) is red, sweeping through the spectrum.
 */
export function containerColor(rank: number, count: number): string {
  const hue = count <= 1 ? 0 : Math.round((rank * 360) / count);
  return `hsl(${hue} 72% 62%)`;
}

/** Spoken description of a chart for `role="img"`, built from its data. */
export function describeChart(
  history: History,
  series: Series[],
  range?: string,
) {
  const parts = series.map((s) => {
    const summary = seriesSummary(history, s.field);
    return summary.samples
      ? `${s.label}: media ${formatSeries(s.field, summary.average, s.kind)}, pico ${formatSeries(s.field, summary.peak, s.kind)}`
      : `${s.label}: sin datos`;
  });
  const period = range
    ? (ranges.find((r) => r.id === range)?.spoken ?? range)
    : null;
  return `${parts.join(". ")}. ${period ? `Historial de ${period}` : "Historial"}; los huecos son periodos sin datos.`;
}
