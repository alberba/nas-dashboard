"use client";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import styles from "./chart.module.css";
import {
  describeChart,
  formatSeries,
  niceScale,
  seriesKind,
  type History,
  type Series,
  type SeriesField,
} from "./views/series";

export { formatSeries, type Series };

const RIGHT = 10;
const TOP = 10;
const BOTTOM = 26;

const clock = (at: string) =>
  new Date(at).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
const dayClock = (at: string) =>
  new Date(at).toLocaleString("es", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

type Pt = [number, number];
const f = (n: number) => Math.round(n * 10) / 10;

/**
 * Segments joining consecutive points, as path text. Catmull-Rom curves by
 * default; straight lines when dense (more than ~1.5 points per pixel),
 * where smoothing only turns noise into hair.
 */
function segments(pts: Pt[], dense = false): string {
  if (pts.length < 2) return "";
  if (dense)
    return pts.slice(1).map((p) => `L${f(p[0])},${f(p[1])}`).join("");
  if (pts.length === 2) return `L${f(pts[1][0])},${f(pts[1][1])}`;
  let out = "";
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    out += `C${f(c1x)},${f(c1y)} ${f(c2x)},${f(c2y)} ${f(p2[0])},${f(p2[1])}`;
  }
  return out;
}

const linePath = (pts: Pt[], dense = false) =>
  pts.length ? `M${f(pts[0][0])},${f(pts[0][1])}${segments(pts, dense)}` : "";

/** Axis label for a tick, with the precision its step needs. */
function axisLabel(kind: string, value: number, step: number): string {
  if (kind === "bytes") return formatSeries("", value, "bytes");
  if (kind === "rate") return formatSeries("", value, "rate");
  const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const text = value.toLocaleString("es", { maximumFractionDigits: decimals });
  return kind === "latency" ? `${text} ms` : kind === "percent" ? `${text} %` : text;
}

type Layer = {
  series: Series;
  line: string;
  area: string;
  tops: (number | null)[];
};
type TickLabel = { value: number; y: number; label: string };
type XTickLabel = {
  key: number;
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
  label: string;
};

/**
 * The static plot (guides, areas, lines, axis labels). Memoized: its props
 * only change with the data or the size, never with the hover cursor, so a
 * pointermove does not re-render it.
 */
const StaticPlot = memo(function StaticPlot({
  id,
  fade,
  baseline,
  layers,
  ticks,
  xTicks,
  left,
  right,
  fillOpacity,
  strokeWidth,
  strokeOpacity,
}: {
  id: string;
  /** Areas melt into the baseline; stacked layers keep a flat fill. */
  fade: boolean;
  baseline: number;
  layers: Layer[];
  ticks: TickLabel[];
  xTicks: XTickLabel[];
  left: number;
  right: number;
  fillOpacity: number;
  strokeWidth: number;
  strokeOpacity: number;
}) {
  return (
    <>
      {ticks.map((t) => (
        <g key={t.value}>
          <line x1={left} x2={right} y1={t.y} y2={t.y} className={styles.guide} />
          <text x={left - 8} y={t.y + 3.5} textAnchor="end" className={styles.axisText}>
            {t.label}
          </text>
        </g>
      ))}
      {layers.map((layer, index) => (
        <g key={layer.series.field}>
          {fade && (
            <linearGradient
              id={`${id}${index}`}
              gradientUnits="userSpaceOnUse"
              x1="0"
              x2="0"
              y1={TOP}
              y2={baseline}
              style={{ color: layer.series.color }}
            >
              <stop offset="0" stopColor="currentColor" stopOpacity="1" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0.06" />
            </linearGradient>
          )}
          <path
            d={layer.area}
            fill={fade ? `url(#${id}${index})` : layer.series.color}
            fillOpacity={fillOpacity}
          />
          <path
            d={layer.line}
            fill="none"
            stroke={layer.series.color}
            strokeOpacity={strokeOpacity}
            strokeWidth={strokeWidth}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </g>
      ))}
      {xTicks.map((t) => (
        <text
          key={t.key}
          x={t.x}
          y={t.y}
          textAnchor={t.anchor}
          className={styles.axisText}
        >
          {t.label}
        </text>
      ))}
    </>
  );
});

/**
 * Smooth area chart in the manner of Beszel: automatic "nice" scale with
 * labelled ticks, smooth curves, a cursor card sorted by value with a
 * total, and — with `stacked` — layers that sum to a total (containers,
 * network in+out, disk read+write). Exposed as `role="img"`; arrow keys
 * move the cursor when focused.
 *
 * Hovering stays fluid even on a 30-day stacked chart: every path is built
 * once per data/size change (memoized geometry) and pointer moves only
 * schedule one state update per animation frame for the cursor overlay.
 *
 * Pass `series` (and ideally `description`) for new code. The single-series
 * `field`/`label`/`color` props are kept for existing callers.
 */
export function Chart({
  id,
  history,
  series,
  description,
  stacked = false,
  large = false,
  field = "cpu",
  label = "CPU",
  color = "var(--accent)",
}: {
  id?: string;
  history: History;
  series?: Series[];
  description?: string;
  stacked?: boolean;
  large?: boolean;
  field?: SeriesField;
  label?: string;
  color?: string;
}) {
  const gradient = useId();
  const [hover, setHover] = useState<number | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 720, h: 200 });
  useEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width: w, height: h } = entry.contentRect;
      setSize((prev) =>
        Math.abs(prev.w - w) < 0.5 && Math.abs(prev.h - h) < 0.5 ? prev : { w, h },
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const lines = useMemo(
    () => series ?? [{ field, label, color }],
    [series, field, label, color],
  );
  const spoken = description ?? describeChart(history, lines);
  const width = Math.max(280, size.w);
  const height = Math.max(120, size.h);

  // Hover updates are coalesced to one per animation frame: pointermove can
  // fire far more often than the display refreshes, and each one used to
  // rebuild every path. The cursor overlay is all that changes per frame.
  const hoverRaf = useRef(0);
  const pendingHover = useRef<number | null>(null);
  const scheduleHover = (index: number | null) => {
    pendingHover.current = index;
    if (hoverRaf.current) return;
    hoverRaf.current = requestAnimationFrame(() => {
      hoverRaf.current = 0;
      setHover(pendingHover.current);
    });
  };
  const flushHover = (index: number | null) => {
    pendingHover.current = index;
    if (hoverRaf.current) cancelAnimationFrame(hoverRaf.current);
    hoverRaf.current = 0;
    setHover(index);
  };
  useEffect(
    () => () => {
      if (hoverRaf.current) cancelAnimationFrame(hoverRaf.current);
    },
    [],
  );

  const geometry = useMemo(() => {
    const kind = lines[0] ? seriesKind(lines[0]) : "percent";
    const plotH = height - TOP - BOTTOM;
    const numeric = (pointIndex: number, s: Series) =>
      num(history[pointIndex]?.[s.field]);

    let rawMax = 0;
    history.forEach((_, i) => {
      if (stacked) {
        let total = 0;
        lines.forEach((s) => {
          total += numeric(i, s) ?? 0;
        });
        rawMax = Math.max(rawMax, total);
      } else {
        lines.forEach((s) => {
          rawMax = Math.max(rawMax, numeric(i, s) ?? 0);
        });
      }
    });
    // Scale to what the data reaches (Beszel-style), with a little headroom
    // so a peak does not touch the top tick.
    const scale = niceScale(rawMax > 0 ? rawMax * 1.06 : 0, kind);
    const step =
      scale.ticks.length > 1 ? scale.ticks[1] - scale.ticks[0] : scale.max;
    // Left margin fits the longest tick label (e.g. "28,1 MB/s") without clipping.
    const longest = Math.max(
      ...scale.ticks.map((t) => axisLabel(kind, t, step).length),
    );
    const left = Math.min(96, Math.max(46, Math.ceil(longest * 6.4 + 18)));
    const plotW = width - left - RIGHT;
    const dense = history.length > plotW * 1.5;

    const x = (i: number) =>
      left + (i / Math.max(1, history.length - 1)) * plotW;
    const y = (value: number) =>
      TOP + plotH - (Math.min(scale.max, Math.max(0, value)) / scale.max) * plotH;
    const baseline = y(0);

    const layers: Layer[] = [];
    if (stacked) {
      const bottoms = lines.map(() => [] as (number | null)[]);
      const tops = lines.map(() => [] as (number | null)[]);
      history.forEach((_, i) => {
        let running = 0;
        let any = false;
        lines.forEach((s, li) => {
          const value = numeric(i, s);
          if (value !== null) any = true;
          bottoms[li].push(any ? running : null);
          running += value ?? 0;
          tops[li].push(any ? running : null);
        });
      });
      lines.forEach((s, li) => {
        let line = "";
        let area = "";
        let runTop: Pt[] = [];
        let runBottom: Pt[] = [];
        const flush = () => {
          if (!runTop.length) return;
          line += linePath(runTop, dense);
          const bottom = runBottom.at(-1) as Pt;
          area += `${linePath(runTop, dense)} L${f(bottom[0])},${f(bottom[1])}${segments([...runBottom].reverse(), dense)} Z `;
          runTop = [];
          runBottom = [];
        };
        history.forEach((_, i) => {
          const top = tops[li][i];
          const bottom = bottoms[li][i];
          if (top === null || bottom === null) return flush();
          runTop.push([x(i), y(top)]);
          runBottom.push([x(i), y(bottom)]);
        });
        flush();
        layers.push({ series: s, line, area, tops: tops[li] });
      });
    } else {
      lines.forEach((s) => {
        let line = "";
        let area = "";
        let run: Pt[] = [];
        const flush = () => {
          if (!run.length) return;
          line += linePath(run, dense);
          area += `${linePath(run, dense)} L${f(run.at(-1)![0])},${f(baseline)} L${f(run[0][0])},${f(baseline)} Z `;
          run = [];
        };
        history.forEach((_, i) => {
          const value = numeric(i, s);
          if (value === null) return flush();
          run.push([x(i), y(value)]);
        });
        flush();
        layers.push({
          series: s,
          line,
          area,
          tops: history.map((_, i) => numeric(i, s)),
        });
      });
    }

    const first = history[0]?.at;
    const last = history.at(-1)?.at;
    const long =
      first &&
      last &&
      new Date(last).getTime() - new Date(first).getTime() > 24 * 3600 * 1000;
    const tick = long ? dayClock : clock;
    const tickCount = width < 420 ? 3 : width < 700 ? 5 : 7;
    const xIndex =
      history.length > 1
        ? [
            ...new Set(
              Array.from({ length: tickCount }, (_, k) =>
                Math.round((k * (history.length - 1)) / (tickCount - 1)),
              ),
            ),
          ]
        : history.length
          ? [0]
          : [];

    return {
      kind,
      dense,
      left,
      plotW,
      x,
      y,
      layers,
      // Without data the scale would be invented.
      ticks: (history.length ? scale.ticks : []).map((t) => ({
        value: t,
        y: y(t),
        label: axisLabel(kind, t, step),
      })),
      xTicks: xIndex.map(
        (i, k): XTickLabel => ({
          key: i,
          x: x(i),
          y: height - 7,
          anchor:
            k === 0 ? "start" : k === xIndex.length - 1 ? "end" : "middle",
          label: tick(history[i].at),
        }),
      ),
    };
  }, [history, lines, stacked, width, height]);

  const { kind, dense, left, plotW, x, y, layers, ticks, xTicks } = geometry;
  const fillOpacity = stacked ? 0.34 : lines.length === 1 ? 0.42 : 0.26;
  const strokeWidth = stacked ? 1.4 : 2;
  // Dense stacked layers merge into mush at full stroke opacity.
  const strokeOpacity = stacked ? (dense ? 0.55 : 0.9) : 1;

  const selected = hover !== null ? history[hover] : undefined;
  const entries = selected
    ? lines
        .map((s, li) => ({
          series: s,
          value: num(selected[s.field]),
          at: layers[li]?.tops[hover as number] ?? null,
        }))
        .sort(
          (a, b) =>
            (b.value ?? Number.NEGATIVE_INFINITY) -
            (a.value ?? Number.NEGATIVE_INFINITY),
        )
    : [];
  const sameKind = lines.every((s) => seriesKind(s) === kind);
  const total = entries.reduce((sum, e) => sum + (e.value ?? 0), 0);
  const hasAny = entries.some((e) => e.value !== null);
  const fraction =
    hover !== null && history.length > 1
      ? hover / (history.length - 1)
      : 0;
  const tipClass =
    fraction > 0.62 ? styles.tipEnd : fraction < 0.25 ? styles.tipStart : "";

  const indexFromPointer = (clientX: number) => {
    const el = plotRef.current;
    if (!el || !history.length) return null;
    const rect = el.getBoundingClientRect();
    const ratio = (clientX - rect.left - left) / plotW;
    return Math.max(
      0,
      Math.min(history.length - 1, Math.round(ratio * (history.length - 1))),
    );
  };

  return (
    <div
      className={styles.chart}
      data-chart={id ?? field}
      data-points={history.length}
      data-series={lines.length}
      data-stacked={stacked || undefined}
    >
      <div className={`${styles.plot} ${large ? styles.large : ""}`} ref={plotRef}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={spoken}
          tabIndex={history.length ? 0 : undefined}
          onPointerMove={(e) => {
            const index = indexFromPointer(e.clientX);
            if (index !== null) scheduleHover(index);
          }}
          onPointerDown={(e) => {
            const index = indexFromPointer(e.clientX);
            if (index !== null) scheduleHover(index);
          }}
          onPointerLeave={() => scheduleHover(null)}
          onPointerCancel={() => scheduleHover(null)}
          onKeyDown={(e) => {
            if (!history.length) return;
            const current = hover;
            if (e.key === "ArrowRight")
              flushHover(
                current === null
                  ? history.length - 1
                  : Math.min(history.length - 1, current + 1),
              );
            else if (e.key === "ArrowLeft")
              flushHover(
                current === null
                  ? history.length - 1
                  : Math.max(0, current - 1),
              );
            else if (e.key === "Home") flushHover(0);
            else if (e.key === "End") flushHover(history.length - 1);
            else return;
            e.preventDefault();
          }}
        >
          <StaticPlot
            id={gradient}
            fade={!stacked}
            baseline={height - BOTTOM}
            layers={layers}
            ticks={ticks}
            xTicks={xTicks}
            left={left}
            right={width - RIGHT}
            fillOpacity={fillOpacity}
            strokeWidth={strokeWidth}
            strokeOpacity={strokeOpacity}
          />
        </svg>
        {hover !== null && selected && (
          <>
            <div
              className={styles.cursorLine}
              style={{ transform: `translate3d(${x(hover)}px, 0, 0)` }}
              aria-hidden="true"
            />
            {entries.map(
              (e) =>
                e.at !== null && (
                  <i
                    key={e.series.field}
                    className={styles.cursorDot}
                    style={{
                      background: e.series.color,
                      transform: `translate3d(${x(hover)}px, ${y(e.at)}px, 0) translate(-50%, -50%)`,
                    }}
                    aria-hidden="true"
                  />
                ),
            )}
          </>
        )}
        {selected && hasAny && (
          <div
            className={`${styles.tooltip} ${tipClass}`}
            style={{ left: x(hover as number) }}
            aria-hidden="true"
            data-chart-tooltip=""
          >
            <time>{dayClock(selected.at)}</time>
            {entries.map((e) => (
              <span className={styles.tooltipRow} key={e.series.field}>
                <i
                  className={styles.tooltipPill}
                  style={{ background: e.series.color }}
                />
                <span className={styles.tooltipName}>{e.series.label}</span>
                <span className={styles.tooltipValue}>
                  {formatSeries(e.series.field, e.value, e.series.kind)}
                </span>
              </span>
            ))}
            {stacked && sameKind && lines.length > 0 && (
              <span className={styles.tooltipTotal}>
                <span>Total</span>
                <span>{formatSeries(lines[0].field, total, kind)}</span>
              </span>
            )}
          </div>
        )}
        {!history.length && (
          <p className={styles.empty}>Sin datos en este periodo</p>
        )}
      </div>
    </div>
  );
}
