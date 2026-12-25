import { bytes, percent } from "@/lib/format";
import type { Metrics, Overview } from "@/lib/types";
import { Chart } from "../chart";
import styles from "./overview.module.css";
import { ContainerHistoryPanel } from "./container-history";
import {
  HardwarePanel,
  TemperaturesPanel,
  VolumesPanel,
} from "./resource-panels";
import { Range, describeChart } from "./shared";
import {
  formatSeries,
  seriesSummary,
  type History,
  type HistoryPoint,
  type Series,
} from "./series";

type Measure = {
  id: string;
  title: string;
  /** What it reads now, with its unit after the last space. */
  now: string;
  /** Each series, with what it reads now when there is more than one. */
  series: (Series & { now?: string })[];
  stacked?: boolean;
};

const decimal = (value: number) =>
  value.toLocaleString("es", { maximumFractionDigits: 2 });
const milliseconds = (value: number | null | undefined) =>
  formatSeries("readAwait", value ?? null);

/** Total of two readings; unknown only when both are. */
const total = (a: number | null, b: number | null) =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

const hasValue = (point: HistoryPoint, field: string) =>
  typeof point[field] === "number" && Number.isFinite(point[field]);

function measuresOf(metrics: Metrics, history: History): Measure[] {
  const { memory, network, io, load } = metrics;
  const storage = history.findLast((point) => hasValue(point, "storage"));
  return [
    {
      id: "cpu",
      title: "CPU",
      now: percent(metrics.cpu),
      series: [{ field: "cpu", label: "CPU", color: "var(--accent)" }],
    },
    {
      id: "memory",
      title: "Memoria",
      now: percent((memory.used / memory.total) * 100),
      series: [
        {
          field: "memory",
          label: "Memoria",
          color: "var(--lilac)",
          now: `${bytes(memory.used)} de ${bytes(memory.total)}`,
        },
        {
          field: "swap",
          label: "Swap",
          color: "var(--peach)",
          now: memory.swap ? bytes(memory.swap.used) : "—",
        },
      ],
    },
    {
      id: "network",
      title: "Red",
      now: bytes(total(network.rx, network.tx), true),
      stacked: true,
      series: [
        {
          field: "rx",
          label: "Entrada",
          color: "var(--gain)",
          now: bytes(network.rx, true),
        },
        {
          field: "tx",
          label: "Salida",
          color: "var(--peach)",
          now: bytes(network.tx, true),
        },
      ],
    },
    {
      id: "io",
      title: "Discos",
      now: bytes(total(io.read, io.write), true),
      stacked: true,
      series: [
        {
          field: "ioRead",
          label: "Lectura",
          color: "var(--gain)",
          now: bytes(io.read, true),
        },
        {
          field: "ioWrite",
          label: "Escritura",
          color: "var(--peach)",
          now: bytes(io.write, true),
        },
      ],
    },
    {
      id: "load",
      title: "Carga",
      now: load ? decimal(load[0]) : "—",
      series: (["load1", "load5", "load15"] as const).map((field, i) => ({
        field,
        label: ["1 min", "5 min", "15 min"][i],
        color: ["var(--accent)", "var(--peach)", "var(--lilac)"][i],
        now: load ? decimal(load[i]) : "—",
      })),
    },
    {
      id: "latency",
      title: "Latencia de discos",
      now: milliseconds(io.latency?.weightedMs),
      series: [
        {
          field: "readAwait",
          label: "Lectura",
          color: "var(--gain)",
          now: milliseconds(io.latency?.readMs),
        },
        {
          field: "writeAwait",
          label: "Escritura",
          color: "var(--peach)",
          now: milliseconds(io.latency?.writeMs),
        },
      ],
    },
    {
      id: "storage",
      title: "Almacenamiento",
      now: percent(storage ? Number(storage.storage) : null),
      series: [
        { field: "storage", label: "Almacenamiento", color: "var(--gain)" },
      ],
    },
  ];
}

/** Average and peak of what the figure of the card measures. */
function periodSummary({ series, stacked }: Measure, history: History) {
  const [first] = series;
  const points = stacked
    ? history
        .filter((point) => series.some((item) => hasValue(point, item.field)))
        .map((point) => ({
          at: point.at,
          [first.field]: series.reduce(
            (sum, item) => sum + (Number(point[item.field]) || 0),
            0,
          ),
        }))
    : history;
  const { average, peak, samples } = seriesSummary(points, first.field);
  if (!samples) return null;
  return `media ${formatSeries(first.field, average)} · pico ${formatSeries(first.field, peak)}`;
}

function MeasureCard({
  measure,
  history,
  range,
}: {
  measure: Measure;
  history: History;
  range: string;
}) {
  const { id, title, now, stacked } = measure;
  // A host that never reports one of the series does not need its key.
  const series = measure.series.filter(
    (item) => !history.length || history.some((point) => hasValue(point, item.field)),
  );
  const [, figure, unit] = /^(\S+)(?: (.+))?$/.exec(now) ?? [null, now, ""];
  // The figure of latency weighs both series, so neither one sums it up.
  const summary =
    id === "latency" ? null : periodSummary({ ...measure, series }, history);
  return (
    <section
      className={styles.card}
      aria-labelledby={`measure-${id}`}
      data-measure={id}
    >
      <header className={styles.cardHead}>
        <h2 id={`measure-${id}`}>{title}</h2>
        {summary && <span className={styles.summary}>{summary}</span>}
        <p className={styles.figure}>
          {figure} {unit && <small>{unit}</small>}
        </p>
        {series.length > 1 && (
          <p className={styles.keys}>
            {series.map((item) => (
              <span key={item.field} data-measure-series={item.field}>
                <i
                  className="dot"
                  style={{ color: item.color }}
                  aria-hidden="true"
                />
                {item.label} <b>{item.now}</b>
              </span>
            ))}
          </p>
        )}
      </header>
      <Chart
        id={series[0].field}
        history={history}
        series={series}
        stacked={stacked}
        description={`${title}. ${describeChart(history, series, range)}`}
      />
    </section>
  );
}

export function ResourcesView({
  data,
  metrics,
  range,
  setRange,
}: {
  data: Overview;
  metrics: Metrics;
  range: string;
  setRange: (range: string) => void;
}) {
  const { history, settings } = data;
  // An empty period keeps every card; a measure the host lacks has none.
  const measures = measuresOf(metrics, history).filter(
    ({ series }) =>
      !history.length ||
      series.some((item) =>
        history.some((point) => hasValue(point, item.field)),
      ),
  );
  return (
    <div className="page-stack">
      <Range value={range} set={setRange} />
      <div
        className={styles.cards}
        data-stale={!data.connected || undefined}
      >
        {measures.map((measure) => (
          <MeasureCard
            key={measure.id}
            measure={measure}
            history={history}
            range={range}
          />
        ))}
      </div>
      <ContainerHistoryPanel data={data} range={range} />
      <div className="columns">
        <div className={`main-column ${styles.column}`}>
          <VolumesPanel metrics={metrics} settings={settings} />
          <HardwarePanel metrics={metrics} />
        </div>
        <div className="side-column">
          <TemperaturesPanel metrics={metrics} settings={settings} />
        </div>
      </div>
    </div>
  );
}
