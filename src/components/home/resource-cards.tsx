"use client";
import { ChevronRight } from "lucide-react";
import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { HomeBand, HomePoint } from "@/lib/home-types";
import type { Metrics } from "@/lib/types";
import type { Navigate } from "../views/routes";
import styles from "./resource-cards.module.css";
import {
  area,
  CHART_HEIGHT,
  corridor,
  curve,
  geometry,
  indexAt,
  rateFigure,
  ratePart,
  runs,
  scaleTop,
  soften,
  total,
  wholePercent,
  type Dot,
} from "./resource-chart";

type ResourceId = "cpu" | "memory" | "network" | "disks";
type Detail = { text: string; short: string };
type Resource = {
  id: ResourceId;
  name: string;
  kind: "percent" | "rate";
  /** One value per bucket and then the present one. */
  values: (number | null)[];
  bands: (HomeBand | null)[];
  detail: (index: number) => Detail | null;
};
/** Index of the bucket under the cursor and the card that holds the cursor. */
type Scrub = { index: number; id: ResourceId };

/** Below this chart width the pill uses its short text. */
const NARROW = 220;
const clock = new Intl.DateTimeFormat("es", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Madrid",
});

const isOutside = (value: number | null, band: HomeBand | null) =>
  value !== null && band !== null && value > band.high;

function usualDetail(band: HomeBand | null): Detail | null {
  if (!band) return null;
  const short = `${wholePercent(band.low)} a ${wholePercent(band.high)}`;
  return { text: `habitual ${short}`, short };
}
function partDetail(
  part: number | null,
  whole: number | null,
  name: string,
): Detail | null {
  if (part === null || whole === null) return null;
  const amount = ratePart(part, whole);
  return { text: `${amount} de ${name}`, short: `${amount} ${name}` };
}
const nameDetail = (name: string): Detail => ({ text: name, short: name });

function buildResources(
  metrics: Metrics,
  connected: boolean,
  points: HomePoint[],
): Resource[] {
  // Without connection the last sample is old: the present is unknown.
  const live = (value: number | null) => (connected ? value : null);
  const last = points.at(-1);
  // The present has no range of its own: it uses the one of the last bucket.
  const cpuBands = [...points.map((p) => p.cpuUsual), last?.cpuUsual ?? null];
  const memoryBands = [
    ...points.map((p) => p.memoryUsual),
    last?.memoryUsual ?? null,
  ];
  const cpu = [...points.map((p) => p.cpu), live(metrics.cpu)];
  const { used, total: size } = metrics.memory;
  const network = [
    ...points.map((p) => total(p.rx, p.tx)),
    live(total(metrics.network.rx, metrics.network.tx)),
  ];
  const disks = [
    ...points.map((p) => total(p.ioRead, p.ioWrite)),
    live(total(metrics.io.read, metrics.io.write)),
  ];
  return [
    {
      id: "cpu",
      name: "CPU",
      kind: "percent",
      values: cpu,
      bands: cpuBands,
      detail: (i) => {
        const cause = points[i].cpuCause;
        return cause && isOutside(cpu[i], cpuBands[i])
          ? nameDetail(cause.name)
          : usualDetail(cpuBands[i]);
      },
    },
    {
      id: "memory",
      name: "Memoria",
      kind: "percent",
      values: [
        ...points.map((p) => p.memory),
        live(size > 0 ? (used / size) * 100 : null),
      ],
      bands: memoryBands,
      detail: (i) => usualDetail(memoryBands[i]),
    },
    {
      id: "network",
      name: "Red",
      kind: "rate",
      values: network,
      bands: [],
      detail: (i) => {
        const cause = points[i].networkCause;
        return cause
          ? nameDetail(cause.name)
          : partDetail(points[i].tx, network[i], "salida");
      },
    },
    {
      id: "disks",
      name: "Discos",
      kind: "rate",
      values: disks,
      bands: [],
      detail: (i) => partDetail(points[i].ioWrite, disks[i], "escritura"),
    },
  ];
}

/** CPU, memory, network and disks: the present and the last 24 hours. */
export function ResourceCards({
  metrics,
  connected,
  day,
  navigate,
}: {
  metrics: Metrics;
  connected: boolean;
  /** Null while it loads. */
  day: HomePoint[] | null;
  navigate: Navigate;
}) {
  const [held, setHeld] = useState<Scrub | null>(null);
  const resources = useMemo(
    () => buildResources(metrics, connected, day ?? []),
    [metrics, connected, day],
  );
  // A refresh can bring fewer buckets than the one being read.
  const scrub = held && day && held.index < day.length ? held : null;
  const reading = scrub !== null;
  useEffect(() => {
    if (!reading) return;
    // Runs before the handler of a chart, which can select again.
    const clear = () => setHeld(null);
    document.addEventListener("pointerdown", clear, true);
    return () => document.removeEventListener("pointerdown", clear, true);
  }, [reading]);
  const time = scrub && day ? clock.format(new Date(day[scrub.index].at)) : null;
  return (
    <section
      className={styles.cards}
      aria-label="Recursos, últimas 24 horas"
      data-scrub={scrub ? scrub.index : "now"}
    >
      {resources.map((resource) => (
        <ResourceCard
          key={resource.id}
          resource={resource}
          ready={day !== null}
          index={scrub?.index ?? null}
          time={time}
          active={scrub?.id === resource.id}
          onScrub={(index) =>
            setHeld(index === null ? null : { index, id: resource.id })
          }
          navigate={navigate}
        />
      ))}
    </section>
  );
}

function ResourceCard({
  resource,
  ready,
  index,
  time,
  active,
  onScrub,
  navigate,
}: {
  resource: Resource;
  ready: boolean;
  /** Bucket shown, or null for the present. */
  index: number | null;
  time: string | null;
  /** The cursor is on this card, so it shows the pill. */
  active: boolean;
  onScrub: (index: number | null) => void;
  navigate: Navigate;
}) {
  const { id, name, kind, values, bands } = resource;
  const stem = useId();
  const chart = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = chart.current;
    if (!element) return;
    // An empty size is only a layout in progress: keep the chart mounted.
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const present = values.length - 1;
  const shown = index ?? present;
  const value = values[shown];
  const figure =
    value === null
      ? { text: "—", unit: "" }
      : kind === "percent"
        ? { text: wholePercent(value), unit: "%" }
        : rateFigure(value);
  const interactive = ready && present > 0;
  const detail =
    index === null
      ? null
      : value === null
        ? nameDetail("sin datos")
        : resource.detail(index);
  const geo = useMemo(
    () =>
      geometry(
        width,
        values.length,
        scaleTop([...values, ...bands.map((band) => band?.high ?? null)], kind),
      ),
    [width, values, bands, kind],
  );
  const drawn = useMemo(() => soften(values), [values]);
  const height = drawn[shown];
  const dot: Dot | null =
    height === null ? null : [geo.x(shown), geo.y(height)];

  // Reaching the right end is the same as going back to the present.
  const move = (next: number) =>
    onScrub(next >= present ? null : Math.max(0, next));
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    move(indexAt(event.clientX - box.left, box.width, values.length));
  };
  const leave = () => onScrub(null);
  const key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowLeft") move(shown - 1);
    else if (event.key === "ArrowRight") move(shown + 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End" || event.key === "Escape") leave();
    else return;
    event.preventDefault();
  };
  const label = `${name}, últimas 24 horas`;
  const reading = [
    time ?? "Ahora",
    value === null ? null : `${figure.text} ${figure.unit}`,
    detail?.text,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <article
      className={styles.card}
      data-resource={id}
      data-value={value ?? undefined}
      data-outside={isOutside(value, bands[shown] ?? null)}
    >
      <h2 className={styles.name}>
        <button type="button" onClick={() => navigate("resources", { measure: id })}>
          {name}
          <ChevronRight className={styles.chevron} aria-hidden="true" />
        </button>
      </h2>
      <p className={styles.figure}>
        <span>{figure.text}</span>
        {figure.unit && <small>{figure.unit}</small>}
      </p>
      <div
        ref={chart}
        className={styles.chart}
        {...(interactive
          ? {
              role: "slider",
              tabIndex: 0,
              "aria-label": label,
              "aria-valuemin": 0,
              "aria-valuemax": present,
              "aria-valuenow": shown,
              "aria-valuetext": reading,
              onPointerDown: point,
              onPointerMove: point,
              onPointerLeave: (event: PointerEvent) => {
                // After a tap the reading stays on screen.
                if (event.pointerType === "mouse") leave();
              },
              onPointerCancel: leave,
              onKeyDown: key,
              onBlur: leave,
            }
          : { role: "img", "aria-label": `${label}. ${reading}` })}
        aria-busy={!ready}
      >
        {ready && width > 0 && (
          <svg
            className={styles.plot}
            viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
            aria-hidden="true"
          >
            <Series values={drawn} bands={bands} geo={geo} width={width} />
            {dot && (
              <>
                <linearGradient
                  id={stem}
                  gradientUnits="userSpaceOnUse"
                  x1="0"
                  x2="0"
                  y1={dot[1]}
                  y2={CHART_HEIGHT}
                >
                  <stop offset="0" stopColor="currentColor" stopOpacity="0.9" />
                  <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
                <path
                  d={`M${dot[0]},${dot[1]}V${CHART_HEIGHT}`}
                  stroke={`url(#${stem})`}
                  strokeWidth="1.4"
                />
                <circle cx={dot[0]} cy={dot[1]} r="6" className={styles.halo} />
                <circle cx={dot[0]} cy={dot[1]} r="4.2" fill="currentColor" />
              </>
            )}
          </svg>
        )}
        {active && time && (
          <Pill
            x={geo.x(shown)}
            y={dot ? dot[1] : CHART_HEIGHT / 2}
            width={width}
            time={time}
            detail={width < NARROW ? detail?.short : detail?.text}
          />
        )}
      </div>
    </article>
  );
}

/** Everything that does not change while scrubbing. */
const Series = memo(function Series({
  values,
  bands,
  geo,
  width,
}: {
  values: (number | null)[];
  bands: (HomeBand | null)[];
  geo: ReturnType<typeof geometry>;
  width: number;
}) {
  const id = useId();
  const lines = runs(values).map((run) =>
    run.map(({ index, value }): Dot => [geo.x(index), geo.y(value)]),
  );
  const line = lines.map(curve).join("");
  const top = Math.min(CHART_HEIGHT, ...lines.flat().map(([, y]) => y));
  const usual = corridor(bands, geo);
  return (
    <>
      <defs>
        <linearGradient
          id={`${id}fill`}
          gradientUnits="userSpaceOnUse"
          x1="0"
          x2="0"
          y1={top}
          y2={CHART_HEIGHT}
        >
          <stop offset="0" stopColor="currentColor" stopOpacity="0.5" />
          <stop offset="0.5" stopColor="currentColor" stopOpacity="0.2" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0.03" />
        </linearGradient>
        <linearGradient
          id={`${id}line`}
          gradientUnits="userSpaceOnUse"
          x1="0"
          x2={geo.x(values.length - 1)}
          y1="0"
          y2="0"
        >
          <stop offset="0" stopColor="currentColor" stopOpacity="0.4" />
          <stop offset="0.6" stopColor="currentColor" stopOpacity="0.9" />
          <stop offset="1" stopColor="currentColor" />
        </linearGradient>
        <filter
          id={`${id}glow`}
          filterUnits="userSpaceOnUse"
          x="-20"
          y="-30"
          width={width + 40}
          height={CHART_HEIGHT + 60}
        >
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>
      <g className={styles.series}>
        <path d={lines.map(area).join("")} fill={`url(#${id}fill)`} />
        {usual.fill && (
          <g data-usual="">
            <path d={usual.fill} className={styles.usual} />
            <path d={usual.limits} className={styles.limits} />
          </g>
        )}
        <path
          d={line}
          className={styles.line}
          stroke="currentColor"
          strokeWidth="4.5"
          opacity="0.5"
          filter={`url(#${id}glow)`}
        />
        <path
          d={line}
          className={styles.line}
          stroke={`url(#${id}line)`}
          strokeWidth="2.8"
        />
      </g>
    </>
  );
});

/** Time and one detail next to the point, always inside the card. */
function Pill({
  x,
  y,
  width,
  time,
  detail,
}: {
  x: number;
  y: number;
  width: number;
  time: string;
  detail?: string;
}) {
  return (
    <div
      className={styles.pill}
      aria-hidden="true"
      data-pill=""
      style={{
        left: x,
        top: y < 30 ? y + 16 : y - 44,
        // Percentages are of the pill itself: centred, but never past an edge.
        transform: `translateX(clamp(${6 - x}px, -50%, calc(${width - 6 - x}px - 100%)))`,
      }}
    >
      <span>{time}</span>
      {detail && <b>{detail}</b>}
    </div>
  );
}
