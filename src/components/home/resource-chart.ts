import type { HomeBand } from "@/lib/home-types";

/** Pure scale, geometry and number helpers of the resource cards. */

export const CHART_HEIGHT = 118;
/** Space above the highest value, so the dot and its glow are not cut. */
const TOP = 22;
/** Space on the right of the present, so its dot is not cut. */
const RIGHT = 22;
const BOTTOM = CHART_HEIGHT - 1;

export type Dot = [x: number, y: number];

/** Total of two rates; unknown when one of them is unknown. */
export function total(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}

/**
 * Top of the vertical scale. Percentages share fixed tops, so CPU and Memoria
 * compare between days; rates follow the peak, with a floor that keeps an idle
 * network from looking busy.
 */
export function scaleTop(values: (number | null)[], kind: "percent" | "rate") {
  const peak = values.reduce<number>((max, v) => Math.max(max, v ?? 0), 0);
  if (kind === "percent") return peak > 80 ? 100 : 80;
  return Math.max(peak * 1.12, 100 * 1024);
}

/** Maps sample index and value to pixels. The last sample is the present. */
export function geometry(width: number, count: number, top: number) {
  const end = Math.max(1, width - RIGHT);
  return {
    x: (index: number) => (count > 1 ? (index * end) / (count - 1) : end),
    y: (value: number) =>
      BOTTOM - Math.min(1.04, Math.max(0, value / top)) * (BOTTOM - TOP),
  };
}

/** Sample under a horizontal position, kept inside the series. */
export function indexAt(x: number, width: number, count: number) {
  const end = Math.max(1, width - RIGHT);
  const index = Math.round((x / end) * (count - 1));
  return Math.max(0, Math.min(count - 1, index));
}

/** Runs of consecutive known samples; a null always breaks the run. */
export function runs<T>(items: (T | null)[]) {
  const result: { index: number; value: T }[][] = [];
  let open = false;
  items.forEach((value, index) => {
    if (value === null) {
      open = false;
      return;
    }
    if (!open) result.push([]);
    open = true;
    result[result.length - 1].push({ index, value });
  });
  return result;
}

/**
 * Softens the drawn line only: figures always read the real samples. Gaps and
 * the points next to them, first and last included, stay as they are.
 */
export function soften(values: (number | null)[], passes = 2) {
  let result = values;
  for (let pass = 0; pass < passes; pass++) {
    const source = result;
    result = source.map((value, i) => {
      const before = source[i - 1] ?? null;
      const after = source[i + 1] ?? null;
      return value === null || before === null || after === null
        ? value
        : (before + 2 * value + after) / 4;
    });
  }
  return result;
}

const at = ([x, y]: Dot) => `${x.toFixed(1)},${y.toFixed(1)}`;

/** Monotone curve: it never invents peaks between samples. */
export function curve(dots: Dot[]) {
  if (dots.length === 0) return "";
  // A round cap turns this empty segment into a visible point.
  if (dots.length === 1) return `M${at(dots[0])}h0`;
  const last = dots.length - 1;
  const slope = dots
    .slice(1)
    .map(([x, y], i) => (y - dots[i][1]) / (x - dots[i][0]));
  const tangent = dots.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === last) return slope[last - 1];
    const [a, b] = [slope[i - 1], slope[i]];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  let path = `M${at(dots[0])}`;
  for (let i = 0; i < last; i++) {
    const [x, y] = dots[i];
    const [nextX, nextY] = dots[i + 1];
    const third = (nextX - x) / 3;
    path += `C${at([x + third, y + tangent[i] * third])} ${at([nextX - third, nextY - tangent[i + 1] * third])} ${at([nextX, nextY])}`;
  }
  return path;
}

/** The curve closed down to the bottom edge of the card. */
export function area(dots: Dot[]) {
  if (dots.length < 2) return "";
  return `${curve(dots)}L${dots[dots.length - 1][0].toFixed(1)},${CHART_HEIGHT}L${dots[0][0].toFixed(1)},${CHART_HEIGHT}Z`;
}

/** Usual range: the closed corridor and its two limit lines. */
export function corridor(
  bands: (HomeBand | null)[],
  { x, y }: ReturnType<typeof geometry>,
) {
  let fill = "";
  let limits = "";
  for (const run of runs(bands)) {
    if (run.length < 2) continue;
    const high = run.map(({ index, value }): Dot => [x(index), y(value.high)]);
    const low = run.map(({ index, value }): Dot => [x(index), y(value.low)]);
    fill += `${curve(high)}L${curve([...low].reverse()).slice(1)}Z`;
    limits += curve(high) + curve(low);
  }
  return { fill, limits };
}

const rateUnits = ["KB/s", "MB/s", "GB/s"];
const number = (value: number, digits: number) =>
  value.toLocaleString("es", { maximumFractionDigits: digits });

export function wholePercent(value: number) {
  return number(value, 0);
}

/** Large figure and its unit; one decimal only for small rates. */
export function rateFigure(value: number) {
  let power = 0;
  let scaled = value / 1024;
  // 999.5 would already round to four digits.
  while (scaled >= 999.5 && power < rateUnits.length - 1) {
    scaled /= 1024;
    power++;
  }
  return { text: number(scaled, scaled < 10 ? 1 : 0), unit: rateUnits[power] };
}

/** A part of a rate written in the unit of its total, without the unit. */
export function ratePart(part: number, whole: number) {
  const power = rateUnits.indexOf(rateFigure(whole).unit) + 1;
  const scaled = part / 1024 ** power;
  return number(scaled, scaled < 10 ? 1 : 0);
}
