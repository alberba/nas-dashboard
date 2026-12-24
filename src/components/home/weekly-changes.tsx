"use client";
import { ArrowDown, ArrowUp, Equal } from "lucide-react";
import {
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useState,
} from "react";
import type { HomeChange } from "@/lib/home-types";
import {
  changeDayValue,
  changeDifference,
  changeLabel,
  changeTone,
  changeValue,
  weekDayLabel,
} from "./home-format";
import styles from "./weekly-changes.module.css";

/**
 * Selected day of a bar series. The series is one slider, so it is one tab
 * stop: arrow keys, hover, tap and drag all move the same selection.
 */
export function useDaySeries(count: number) {
  const [active, setActive] = useState<number | null>(null);
  const last = count - 1;
  const selected = active !== null;
  useEffect(() => {
    if (!selected) return;
    // A tap elsewhere does not always blur the series on touch screens. This
    // runs before the handler of the series, which can select again.
    const clear = () => setActive(null);
    document.addEventListener("pointerdown", clear, true);
    return () => document.removeEventListener("pointerdown", clear, true);
  }, [selected]);

  const point = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const index = Math.floor(((event.clientX - box.left) / box.width) * count);
    setActive(Math.max(0, Math.min(last, index)));
  };
  return {
    active,
    /** Day that the slider announces. */
    current: active ?? last,
    props: {
      role: "slider",
      tabIndex: 0,
      "aria-orientation": "horizontal" as const,
      "aria-valuemin": 1,
      "aria-valuemax": count,
      "aria-valuenow": (active ?? last) + 1,
      onPointerDown: point,
      onPointerMove: point,
      onPointerLeave: (event: PointerEvent<HTMLElement>) => {
        // After a tap the reading stays on screen.
        if (event.pointerType === "mouse") setActive(null);
      },
      onPointerCancel: () => setActive(null),
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if (event.currentTarget.matches(":focus-visible"))
          setActive((day) => day ?? last);
      },
      onBlur: () => setActive(null),
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const day = active ?? last;
        const next = {
          ArrowLeft: day - 1,
          ArrowDown: day - 1,
          ArrowRight: day + 1,
          ArrowUp: day + 1,
          Home: 0,
          End: last,
        }[event.key];
        if (event.key === "Escape") setActive(null);
        if (next === undefined) return;
        event.preventDefault();
        setActive(Math.max(0, Math.min(last, next)));
      },
    },
  };
}

const TRENDS = {
  up: { Icon: ArrowUp, text: "Sube" },
  down: { Icon: ArrowDown, text: "Baja" },
};

function Difference({ change }: { change: HomeChange }) {
  const { trend, now, before, unit } = change;
  if (trend === "equal")
    return (
      <b className={styles.value}>
        <Equal aria-hidden="true" />
        Igual
      </b>
    );
  if (trend === "unknown" || now === null || before === null)
    return (
      <>
        <b className={styles.value}>{changeValue(now, unit)}</b>
        {now !== null && <small className={styles.note}>esta semana</small>}
      </>
    );
  const { Icon, text } = TRENDS[trend];
  return (
    <b className={styles.value} data-tone={changeTone(change)}>
      <Icon aria-hidden="true" />
      <span className="sr-only">{text}</span>
      <span className={styles.amount}>
        {changeDifference(now, before, unit)}
      </span>
    </b>
  );
}

function Change({ change }: { change: HomeChange }) {
  const { days, previous, unit } = change;
  const { active, current, props } = useDaySeries(days.length);
  const label = changeLabel(change);
  const max = Math.max(
    0,
    ...days.map((day) => day.value ?? 0),
    ...previous.map((value) => value ?? 0),
  );
  const height = (value: number | null) =>
    ({ "--height": max > 0 && value ? value / max : 0 }) as CSSProperties;
  const reading = (index: number) => ({
    day: weekDayLabel(days[index].to, index === days.length - 1),
    value: changeDayValue(days[index].value, unit),
    before:
      previous[index] == null
        ? "antes sin datos"
        : `antes ${changeDayValue(previous[index], unit)}`,
  });
  const shown = active === null ? null : reading(active);
  const spoken = days.length ? reading(current) : null;
  return (
    <li
      className={styles.item}
      data-change={change.id}
      data-trend={change.trend}
      data-active={active !== null || undefined}
    >
      <div className={styles.text}>
        {shown ? (
          <>
            <span className={styles.label}>{shown.day}</span>
            <b className={styles.value} data-reading>
              <span className={styles.amount}>{shown.value}</span>
            </b>
            <small className={styles.note}>{shown.before}</small>
          </>
        ) : (
          <>
            <span className={styles.label} title={label}>
              {label}
            </span>
            <Difference change={change} />
          </>
        )}
      </div>
      {spoken && (
        <div
          {...props}
          className={styles.bars}
          aria-label={`${label}, día a día`}
          aria-valuetext={`${spoken.day}: ${spoken.value}, ${spoken.before}`}
        >
          {days.map((day, index) => (
            <span
              key={day.from}
              className={styles.day}
              data-day={index}
              data-state={
                day.value === null ? "unknown" : day.value > 0 ? "value" : "zero"
              }
              data-selected={active === index || undefined}
            >
              <i
                className={styles.bar}
                style={{
                  ...height(day.value),
                  opacity: day.value ? 0.45 + (0.55 * index) / (days.length - 1 || 1) : 1,
                }}
              />
              {previous[index] ? (
                <i className={styles.tick} style={height(previous[index])} />
              ) : null}
            </span>
          ))}
        </div>
      )}
    </li>
  );
}

/** What moved this week against the previous one. */
export function WeeklyChanges({ changes }: { changes: HomeChange[] }) {
  if (changes.length === 0) return null;
  return (
    <section className={styles.card} data-block="weekly-changes">
      <h2 className={styles.title}>Cambios en una semana</h2>
      <ul className={styles.list} data-count={changes.length}>
        {changes.map((change) => (
          <Change
            key={`${change.id}:${change.container ?? ""}`}
            change={change}
          />
        ))}
      </ul>
    </section>
  );
}
