import { Segmented, type Tone } from "../ui";
import styles from "./overview.module.css";

/** History periods offered by the period picker, in display order. */
const ranges = ["1h", "6h", "24h", "7d", "30d"];

export function Range({
  value,
  set,
}: {
  value: string;
  set: (value: string) => void;
}) {
  return (
    <div className="topbar-range">
      <Segmented
        label="Periodo del historial"
        options={ranges.map((id) => ({
          id,
          label: <span data-range={id}>{id}</span>,
        }))}
        value={value}
        onSelect={set}
      />
    </div>
  );
}

export function occupation(disk: { used: number; total: number }) {
  return disk.total > 0 ? (disk.used / disk.total) * 100 : 0;
}

export type Level = "normal" | "watch" | "high";
export const levelTone: Record<Level, Tone> = {
  normal: "gain",
  watch: "peach",
  high: "loss",
};

export function volumeLevel(percentUsed: number, limit: number): Level {
  if (percentUsed >= limit) return "high";
  if (percentUsed >= limit - 10) return "watch";
  return "normal";
}

/** Capacity bar; the value is also exposed as a meter for assistive tech. */
export function Meter({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: Tone;
}) {
  const rounded = Math.round(value);
  return (
    <span
      className={`${styles.meter} ${tone}`}
      role="meter"
      aria-label={label}
      aria-valuenow={rounded}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <i style={{ inlineSize: `${Math.min(100, Math.max(0, value))}%` }} />
    </span>
  );
}
