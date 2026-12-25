"use client";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { bytes } from "@/lib/format";
import type { HomeBand, HomeOverview } from "@/lib/home-types";
import type { Metrics, Overview } from "@/lib/types";
import {
  corridor,
  curve,
  runs,
  soften,
  wholePercent,
  type Dot,
} from "../home/resource-chart";
import { Segmented } from "../ui";
import {
  ceiling,
  clock,
  condense,
  containerShares,
  decimal,
  figure,
  known,
  measures,
  rate,
  ticksFor,
  withPresent,
  words,
  type ContainerRow,
  type Lens,
  type Point,
  type Share,
} from "./resource-measures";
import type { MeasureId } from "./routes";
import { useHostRead } from "./use-host-read";
import styles from "./resource-explorer.module.css";

/**
 * Four measures: the chosen one is drawn large, next to the containers that
 * use it. One cursor moves the chart, the four figures and that list.
 */
export function ResourceExplorer({
  data,
  metrics,
  range,
  loading,
  chosen,
  onChoose,
}: {
  data: Overview;
  metrics: Metrics;
  range: string;
  /** The history on hand still belongs to another period. */
  loading: boolean;
  chosen: MeasureId;
  onChoose: (measure: MeasureId) => void;
}) {
  const { connected, settings } = data;
  // The other pages read without history: meanwhile the last sample stands in.
  const waiting = loading && !data.history.length;
  const points = useMemo(() => {
    if (waiting) return withPresent([presentOnly(metrics)], metrics);
    const history = condense(data.history as Point[]);
    return connected ? withPresent(history, metrics) : history;
  }, [data.history, metrics, connected, waiting]);
  /** View and pinned container, valid only for the measure they were set on. */
  const [picked, setPicked] = useState<{
    measure: MeasureId;
    lens?: string;
    container?: string | null;
  }>({ measure: chosen });
  const [cursor, setCursor] = useState<{ range: string; index: number } | null>(
    null,
  );
  const [hovered, setHovered] = useState<string | null>(null);
  const { data: home } = useHostRead<HomeOverview>("/api/home");
  const rows = useContainerRows(range);

  const measure = measures.find((item) => item.id === chosen)!;
  const held = picked.measure === chosen ? picked : { measure: chosen };
  // A host that never reports a view does not offer it.
  const lenses = measure.lenses.filter(
    (item, i) => i === 0 || points.some((point) => item.main(point) !== null),
  );
  const lens = lenses.find((item) => item.id === held.lens) ?? lenses[0];
  const whole = lens === measure.lenses[0];

  // Without connection the last bucket is empty: what is known is older.
  const present = Math.max(
    0,
    points.findLastIndex((point) => measure.lenses[0].main(point) !== null),
  );
  const at =
    cursor?.range === range && cursor.index < present ? cursor.index : present;
  const reading = at !== present;
  const point: Point | undefined = points[at];
  useEffect(() => {
    if (!reading) return;
    // Runs before the handler of the chart, which can select again.
    const clear = () => setCursor(null);
    document.addEventListener("pointerdown", clear, true);
    return () => document.removeEventListener("pointerdown", clear, true);
  }, [reading]);

  const shares = useMemo(
    () =>
      containerShares(chosen, rows, points, metrics, connected || waiting),
    [chosen, rows, points, metrics, connected, waiting],
  );
  const usual = useMemo(() => {
    if (range !== "24h" || !whole || !home?.day.length) return null;
    if (chosen !== "cpu" && chosen !== "memory") return null;
    const field = chosen === "cpu" ? "cpuUsual" : "memoryUsual";
    const times = home.day.map((bucket) => Date.parse(bucket.at));
    return points.map((item) => {
      const time = Date.parse(item.at);
      const bucket = times.findLastIndex((start) => start <= time);
      return home.day[Math.max(0, bucket)][field];
    });
  }, [home, points, range, whole, chosen]);

  const focused = hovered ?? held.container;
  const lit = whole ? shares.find((share) => share.name === focused) : undefined;
  const value = point ? lens.main(point) : null;
  const part = point ? (lens.part?.of(point) ?? null) : null;
  /** What the host had at that moment, not what it has now. */
  const memoryTotal = known(point?.memoryTotal);
  // Only the present temperature is known.
  const heat =
    connected && !reading
      ? metrics.temperatures.find((sensor) => /cpu/i.test(sensor.name))?.value
      : undefined;

  function choose(id: MeasureId) {
    setPicked({ measure: id });
    setHovered(null);
    onChoose(id);
  }
  return (
    <section
      className={styles.explorer}
      aria-label="Recursos"
      data-explorer={chosen}
      data-lens={lens.id}
      data-at={reading ? at : "now"}
      data-stale={!connected || undefined}
    >
      <div className={styles.picks} role="group" aria-label="Medida">
        {measures.map(({ id, name, lenses: [main] }) => {
          const now = point ? main.main(point) : null;
          const shown = figure(main.kind, now);
          return (
            <button
              key={id}
              type="button"
              className={styles.pick}
              data-measure={id}
              data-value={now ?? undefined}
              aria-pressed={id === chosen}
              onClick={() => choose(id)}
            >
              <span className={styles.name}>{name}</span>
              <strong>
                {shown.text}
                {shown.unit && <small>{shown.unit}</small>}
                {id === "cpu" && heat !== undefined && (
                  <span
                    className={styles.heat}
                    data-temperature={heat}
                    data-level={heat >= settings.temperature ? "high" : "normal"}
                  >
                    {Math.round(heat)} °C
                  </span>
                )}
              </strong>
            </button>
          );
        })}
      </div>
      <div className={styles.detail}>
        <div>
          <header className={styles.head}>
            {!whole && (
              <p className={styles.figure}>
                {figure(lens.kind, value).text}
                <small>{figure(lens.kind, value).unit}</small>
              </p>
            )}
            <p className={styles.parts}>
              {point && (reading || !connected) && (
                <time dateTime={point.at}>{clock(point.at, range, true)}</time>
              )}
              {lit ? (
                <span data-lit={lit.name}>
                  <i className={styles.key} aria-hidden="true" />
                  {lit.name}{" "}
                  <b>
                    {lit.values[at] === null
                      ? "—"
                      : measure.containers!.format(lit.values[at])}
                  </b>
                </span>
              ) : (
                lens.part && (
                  <>
                    {lens.part.rest && value !== null && part !== null && (
                      <span>
                        {lens.part.rest} <b>{words(lens.kind, value - part)}</b>
                      </span>
                    )}
                    <span>
                      <i
                        className={styles.key}
                        data-part=""
                        aria-hidden="true"
                      />
                      {lens.part.label} <b>{words(lens.kind, part)}</b>
                    </span>
                  </>
                )
              )}
              {chosen === "memory" &&
                whole &&
                !lit &&
                value !== null &&
                memoryTotal !== null && (
                  <span data-memory-total={memoryTotal}>
                    {bytes((memoryTotal * value) / 100)} de{" "}
                    {bytes(memoryTotal)}
                  </span>
                )}
            </p>
            {lenses.length > 1 && (
              <Segmented
                label="Qué ver"
                options={lenses.map(({ id, label }) => ({ id, label }))}
                value={lens.id}
                onSelect={(id) => setPicked({ measure: chosen, lens: id })}
              />
            )}
          </header>
          <Plot
            key={`${chosen}-${lens.id}-${range}`}
            label={`${measure.name}, ${lens.label}`}
            points={loading ? noPoints : points}
            loading={loading}
            lens={lens}
            range={range}
            at={at}
            present={present}
            connected={connected}
            usual={usual}
            lit={
              lit &&
              (chosen === "memory"
                ? lit.values.map((held, i) => {
                    const total = known(points[i]?.memoryTotal);
                    return held === null || total === null
                      ? null
                      : (held / total) * 100;
                  })
                : lit.values)
            }
            heaviest={whole ? shares : []}
            onCursor={(index) =>
              setCursor(index === null ? null : { range, index })
            }
          />
        </div>
        {measure.containers ? (
          <Who
            key={chosen}
            shares={shares}
            at={at}
            format={measure.containers.format}
            pinned={held.container ?? null}
            onHover={setHovered}
            onPin={(name) =>
              setPicked({
                measure: chosen,
                container: held.container === name ? null : name,
              })
            }
          />
        ) : (
          <Drives metrics={metrics} point={point} live={connected && !reading} />
        )}
      </div>
    </section>
  );
}

/** Rows of the chosen period; those of another period are never shown. */
function useContainerRows(range: string) {
  const { data, outdated } = useHostRead<{ history?: ContainerRow[] }>(
    `/api/containers-history?range=${range}`,
  );
  return (!outdated && data?.history) || emptyRows;
}
const emptyRows: ContainerRow[] = [];
const noPoints: Point[] = [];
const presentOnly = ({ timestamp }: Metrics): Point => ({
  at: new Date(timestamp * 1000).toISOString(),
  cpu: null,
  memory: null,
  rx: null,
  tx: null,
});

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // An empty size is only a layout in progress: keep the chart mounted.
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Room for the peak label, for the time marks and for the last dot. */
const TOP = 34;
const FLOOR = 30;
const RIGHT = 18;

/** Highest value of a series, when it stands out from the usual of the period. */
function peakOf(values: (number | null)[], top: number) {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
  const high = sorted.at(-1);
  if (high === undefined) return null;
  const median = sorted[sorted.length >> 1];
  if (high <= median * 1.45 || high <= top * 0.3) return null;
  return { index: values.indexOf(high), value: high };
}

/** Where the drawn line, which is softer than the data, tops around the peak. */
function crestOf(line: (number | null)[], peak: number) {
  let best = peak;
  for (let i = Math.max(0, peak - 4); i <= peak + 4; i++)
    if ((line[i] ?? -1) > (line[best] ?? -1)) best = i;
  return best;
}

function Plot({
  label,
  points,
  loading,
  lens,
  range,
  at,
  present,
  connected,
  usual,
  lit,
  heaviest,
  onCursor,
}: {
  label: string;
  points: Point[];
  loading: boolean;
  lens: Lens;
  range: string;
  at: number;
  /** Index of the newest reading. */
  present: number;
  connected: boolean;
  usual: (HomeBand | null)[] | null;
  /** The part of the chosen container, in the unit of the chart. */
  lit?: (number | null)[];
  /** Whoever weighs the most explains the peak. */
  heaviest: Share[];
  onCursor: (index: number | null) => void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const id = useId();
  const narrow = width < 500;
  const height = narrow ? 240 : 340;
  const last = points.length - 1;
  const span = Math.max(1, width - RIGHT);
  const drawn = useMemo(() => {
    const values = points.map(lens.main);
    const highest = Math.max(
      0,
      ...values.map((value) => value ?? 0),
      ...(usual ?? []).map((band) => band?.high ?? 0),
    );
    const top = ceiling(lens.kind, highest);
    const floor = height - FLOOR;
    const x = (index: number) => (index * span) / Math.max(1, last);
    const y = (value: number) =>
      floor - (Math.min(value, top * 1.03) / top) * (floor - TOP);
    const lines = (series: (number | null)[]) =>
      runs(series).map((run) =>
        run.map(({ index, value }): Dot => [x(index), y(value)]),
      );
    const area = (dots: Dot[][]) =>
      dots
        .filter((line) => line.length > 1)
        .map(
          (line) =>
            `${curve(line)}L${line[line.length - 1][0].toFixed(1)},${height}L${line[0][0].toFixed(1)},${height}Z`,
        )
        .join("");
    const path = (series: (number | null)[]) => {
      const dots = lines(series);
      return { fill: area(dots), line: dots.map(curve).join("") };
    };
    const main = soften(values, 1);
    const sub = lit
      ? soften(lit, 1)
      : lens.part
        ? soften(points.map(lens.part.of), 1)
        : null;
    const peak = peakOf(values, top);
    return {
      empty: values.every((value) => value === null),
      main: { values: main, ...path(main) },
      sub: sub && { values: sub, ...path(sub) },
      band: usual ? corridor(usual, { x, y }) : null,
      peak:
        peak && peak.index < present - 2
          ? { ...peak, crest: crestOf(main, peak.index) }
          : null,
      crown: y(highest),
      x,
      y,
    };
  }, [points, lens, usual, lit, present, height, span, last]);
  const ticks = useMemo(
    () => (points.length > 1 ? ticksFor(points, range, narrow) : []),
    [points, range, narrow],
  );

  if (points.length < 2 || drawn.empty)
    return (
      <div
        className={styles.plot}
        style={{ blockSize: height }}
        ref={ref}
        data-chart="empty"
        aria-busy={loading}
      >
        {!loading && <p className={styles.empty}>Sin datos en este periodo</p>}
      </div>
    );

  const { main, sub, band, peak, crown, x, y } = drawn;
  const reading = at !== present;
  const now = main.values[at];
  const part = sub?.values[at] ?? null;
  const cause = peak && topShare(heaviest, peak.index);

  // Reaching the right end is the same as going back to the present.
  const move = (index: number) =>
    onCursor(index >= present ? null : Math.max(0, index));
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    move(Math.round(((event.clientX - box.left) / span) * last));
  };
  const key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = {
      ArrowLeft: at - 1,
      ArrowRight: at + 1,
      PageUp: at - 10,
      PageDown: at + 10,
      Home: 0,
      End: present,
      Escape: present,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    move(target);
  };
  return (
    <div
      ref={ref}
      className={styles.plot}
      style={{ blockSize: height }}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={present}
      aria-valuenow={at}
      aria-valuetext={`${reading || !connected ? clock(points[at].at, range, true) : "Ahora"}, ${words(lens.kind, lens.main(points[at]))}`}
      data-chart=""
      data-points={points.length}
      data-dim={lit ? "" : undefined}
      onPointerDown={follow}
      onPointerMove={follow}
      onPointerLeave={(event) => {
        // After a tap the reading stays on screen.
        if (event.pointerType === "mouse") onCursor(null);
      }}
      // The finger was scrolling the page, not reading the chart.
      onPointerCancel={() => onCursor(null)}
      onBlur={() => onCursor(null)}
      onKeyDown={key}
    >
      {width > 0 && (
        <>
          <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
            <defs>
              <linearGradient
                id={`${id}-fill`}
                gradientUnits="userSpaceOnUse"
                x1="0"
                x2="0"
                y1={crown}
                y2={height}
              >
                <stop offset="0" stopColor="currentColor" stopOpacity="0.46" />
                <stop offset="0.55" stopColor="currentColor" stopOpacity="0.17" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0.02" />
              </linearGradient>
              <linearGradient
                id={`${id}-line`}
                gradientUnits="userSpaceOnUse"
                x1="0"
                x2={span}
                y1="0"
                y2="0"
              >
                <stop offset="0" stopColor="currentColor" stopOpacity="0.45" />
                <stop offset="0.6" stopColor="currentColor" stopOpacity="0.92" />
                <stop offset="1" stopColor="currentColor" />
              </linearGradient>
              <filter
                id={`${id}-glow`}
                filterUnits="userSpaceOnUse"
                x="-20"
                y="-30"
                width={width + 40}
                height={height + 60}
              >
                <feGaussianBlur stdDeviation="7" />
              </filter>
            </defs>
            <g className={styles.reveal}>
              <path d={main.fill} fill={`url(#${id}-fill)`} className={styles.area} />
              {band?.fill && (
                <g data-usual="">
                  <path d={band.fill} className={styles.usual} />
                  <path d={band.limits} className={styles.limits} />
                </g>
              )}
              {sub && (
                <g className={lit ? styles.lit : styles.part}>
                  <path d={sub.fill} />
                  <path d={sub.line} />
                </g>
              )}
              <path
                d={main.line}
                className={styles.line}
                stroke="currentColor"
                strokeWidth="5"
                opacity="0.45"
                filter={`url(#${id}-glow)`}
              />
              <path
                d={main.line}
                className={styles.line}
                stroke={`url(#${id}-line)`}
                strokeWidth="2.6"
              />
            </g>
            {now !== null && (
              <>
                <path
                  d={`M${x(at)},${reading ? TOP - 14 : y(now)}V${height - FLOOR + 6}`}
                  className={styles.stem}
                />
                {part !== null && reading && (
                  <circle
                    cx={x(at)}
                    cy={y(part)}
                    r="3.2"
                    className={lit ? styles.litDot : styles.partDot}
                  />
                )}
                <circle cx={x(at)} cy={y(now)} r="6.5" className={styles.halo} />
                <circle cx={x(at)} cy={y(now)} r="4.4" fill="currentColor" />
              </>
            )}
            {peak && !reading && (
              <circle
                cx={x(peak.crest)}
                cy={y(main.values[peak.crest]!)}
                r="3.4"
                className={styles.peakDot}
              />
            )}
          </svg>
          {ticks
            .map(({ at: time, place }) => ({ time, left: x(place) }))
            .filter(({ left }) => left > 24 && left < width - 30)
            .map(({ time, left }) => (
              <span
                key={time}
                className={styles.tick}
                style={{ insetInlineStart: left }}
              >
                {clock(time, range)}
              </span>
            ))}
          {peak && !reading && (
            <span
              className={styles.peak}
              data-peak={peak.index}
              style={{
                insetInlineStart: Math.min(Math.max(x(peak.crest), 64), width - 64),
                insetBlockStart: y(main.values[peak.crest]!) - 12,
              }}
            >
              <b>{words(lens.kind, peak.value)}</b>{" "}
              {cause ?? clock(points[peak.index].at, range)}
            </span>
          )}
        </>
      )}
    </div>
  );
}

/** Name of the container that takes the most at one bucket. */
function topShare(shares: Share[], at: number) {
  return shares.reduce<Share | null>(
    (best, share) =>
      (share.values[at] ?? 0) > (best?.values[at] ?? 0) ? share : best,
    null,
  )?.name;
}

/** Containers in sight before «Ver los N». */
const SHOWN = 5;

/** Who takes the measure at the cursor. The rows climb and fall with it. */
function Who({
  shares,
  at,
  format,
  pinned,
  onHover,
  onPin,
}: {
  shares: Share[];
  at: number;
  format: (value: number) => string;
  pinned: string | null;
  onHover: (name: string | null) => void;
  onPin: (name: string) => void;
}) {
  const [all, setAll] = useState(false);
  const rank = new Map(
    [...shares]
      .sort((a, b) => (b.values[at] ?? -1) - (a.values[at] ?? -1))
      .map(({ name }, place) => [name, place]),
  );
  const count = all ? shares.length : Math.min(SHOWN, shares.length);
  return (
    <div className={styles.who} data-who={count}>
      <h2>Quién</h2>
      {shares.length === 0 && <p className={styles.none}>Sin datos</p>}
      <ul
        className={styles.ranking}
        style={{ blockSize: `calc(${count} * var(--row))` }}
        onPointerLeave={() => onHover(null)}
      >
        {/* The order of the list never changes, so a row can slide and keep the focus. */}
        {shares.map(({ name, values }) => {
          const place = rank.get(name)!;
          const value = values[at];
          return (
            <li
              key={name}
              hidden={place >= count}
              style={{ transform: `translateY(calc(${place} * var(--row)))` }}
              data-container={name}
              data-place={place}
            >
              <button
                type="button"
                aria-pressed={pinned === name}
                onPointerEnter={(event) => {
                  if (event.pointerType === "mouse") onHover(name);
                }}
                onFocus={(event) => {
                  if (event.target.matches(":focus-visible")) onHover(name);
                }}
                onBlur={() => onHover(null)}
                onClick={() => onPin(name)}
              >
                <span>{name}</span>
                <b>{value === null ? "—" : format(value)}</b>
              </button>
            </li>
          );
        })}
      </ul>
      {shares.length > SHOWN && (
        <button
          type="button"
          className={styles.more}
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Ver menos" : `Ver los ${shares.length}`}
        </button>
      )}
    </div>
  );
}

/** Disks have no containers behind them: how the work splits and where. */
function Drives({
  metrics,
  point,
  live,
}: {
  metrics: Metrics;
  point: Point | undefined;
  /** The use of each disk is only known now. */
  live: boolean;
}) {
  const busy = known(point?.utilization);
  const devices = metrics.io.latency?.devices ?? [];
  const facts = [
    { name: "Lectura", speed: known(point?.ioRead), wait: known(point?.readAwait) },
    {
      name: "Escritura",
      speed: known(point?.ioWrite),
      wait: known(point?.writeAwait),
    },
  ];
  return (
    <div className={styles.who} data-drives="">
      <h2>Reparto</h2>
      <ul>
        {facts.map(({ name, speed, wait }) => (
          <li key={name}>
            <span>{name}</span>
            {wait !== null && <small>{decimal(wait)} ms</small>}
            <b>{speed === null ? "—" : rate(speed)}</b>
          </li>
        ))}
      </ul>
      {devices.length > 0 && (
        <>
          <h2>
            Ocupación{" "}
            <span>{busy === null ? "—" : `${wholePercent(busy)} %`}</span>
          </h2>
          <ul>
            {devices.map(({ name, utilization }) => (
              <li key={name} data-latency={name}>
                <span>{name}</span>
                <b>
                  {live && utilization !== null
                    ? `${wholePercent(utilization)} %`
                    : "—"}
                </b>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
