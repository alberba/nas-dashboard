"use client";
import {
  useEffect,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { JellyfinUsage } from "@/lib/jellyfin/types";
import { dayLabel } from "./jellyfin-format";
import { Block, Progress, Segments } from "./parts";
import { hourValues, watched, weekKnown } from "./usage-format";
import type { VisibleRead } from "./use-visible-read";
import styles from "./usage.module.css";

type Mode = "days" | "hours" | "people";
/** Large figure, what it is, and the converted share when it is known. */
type Reading = { value: string; label: string; converted?: number | null };
/** Null hours: no data. */
type Bar = { hours: number | null; converted: number; reading: Reading };

const NO_DATA = "Sin datos";
const modes: { id: Mode; label: string }[] = [
  { id: "days", label: "Días" },
  { id: "hours", label: "Horas" },
  { id: "people", label: "Personas" },
];

const convertedText = (share: number) =>
  `${Math.round(share * 100)} % convertido`;

function hoursReading(
  hours: number | null,
  when: string,
  converted?: number | null,
): Reading {
  if (hours === null) return { value: NO_DATA, label: when };
  const { value, unit } = watched(hours);
  return { value, label: `${unit} ${when}`, converted };
}

function Figure({ value, label, converted }: Reading) {
  return (
    <p className={styles.figure} data-usage-figure="">
      {value} <small>{label}</small>
      {converted != null && (
        <span className={styles.converted}>{convertedText(converted)}</span>
      )}
    </p>
  );
}

/** Figure and bars. Pointing at a bar puts its data in the figure. */
function Bars({
  label,
  rest,
  bars,
  axis,
}: {
  label: string;
  /** What the figure says with no bar chosen. */
  rest: Reading;
  bars: Bar[];
  axis: string[];
}) {
  const [index, setIndex] = useState<number | null>(null);
  const reading = index !== null;
  useEffect(() => {
    if (!reading) return;
    // Runs before the handler of the chart, which can select again.
    const clear = () => setIndex(null);
    document.addEventListener("pointerdown", clear, true);
    return () => document.removeEventListener("pointerdown", clear, true);
  }, [reading]);

  const last = bars.length - 1;
  const shown = index === null ? rest : bars[index].reading;
  const top = Math.max(...bars.map(({ hours }) => hours ?? 0)) || 1;
  const height = (hours: number) => ({ blockSize: `${(hours / top) * 100}%` });

  const move = (next: number) => setIndex(Math.min(last, Math.max(0, next)));
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    move(
      Math.floor(((event.clientX - box.left) / box.width) * bars.length),
    );
  };
  const leave = () => setIndex(null);
  const key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown")
      move(index === null ? last : index - 1);
    else if (event.key === "ArrowRight" || event.key === "ArrowUp")
      move(index === null ? last : index + 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(last);
    else if (event.key === "Escape") leave();
    else return;
    event.preventDefault();
  };

  return (
    <>
      <Figure {...shown} />
      <div
        className={styles.bars}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={index ?? last}
        aria-valuetext={[
          `${shown.value} ${shown.label}`,
          shown.converted != null && convertedText(shown.converted),
        ]
          .filter(Boolean)
          .join(", ")}
        data-scrub={index ?? "rest"}
        onPointerDown={point}
        onPointerMove={point}
        onPointerLeave={(event) => {
          // After a tap the reading stays on screen.
          if (event.pointerType === "mouse") leave();
        }}
        onPointerCancel={leave}
        onKeyDown={key}
        onFocus={() => setIndex((old) => old ?? last)}
        onBlur={leave}
      >
        {bars.map(({ hours, converted }, i) => (
          <span
            key={i}
            data-bar={hours === null ? "unknown" : hours > 0 ? "some" : "zero"}
            data-selected={i === index || undefined}
          >
            {converted > 0 && (
              <i data-converted="" style={height(converted)} />
            )}
            {hours !== null && (hours > converted || hours === 0) && (
              <i style={height(hours - converted)} />
            )}
          </span>
        ))}
      </div>
      <p className={styles.axis} aria-hidden="true">
        {axis.map((text) => (
          <span key={text}>{text}</span>
        ))}
      </p>
    </>
  );
}

function Days({ usage }: { usage: JellyfinUsage }) {
  // Noon is on the same civil day in Madrid all year round.
  const names = usage.days.map(({ day }) => dayLabel(`${day}T12:00:00Z`));
  const last = names.length - 1;
  return (
    <Bars
      label="Horas vistas cada día, últimos 30 días"
      rest={hoursReading(
        weekKnown(usage) ? usage.week.hours : null,
        "esta semana",
        usage.week.convertedShare,
      )}
      bars={usage.days.map(({ hours, converted }, i) => ({
        hours,
        converted: converted ?? 0,
        reading: hoursReading(
          hours,
          names[i],
          hours ? (converted ?? 0) / hours : null,
        ),
      }))}
      axis={[0, 1, 2, 3].map((part) => names[Math.round((last * part) / 3)])}
    />
  );
}

function Hours({ usage }: { usage: JellyfinUsage }) {
  const values = hourValues(usage);
  const top = Math.max(...usage.hourly);
  return (
    <Bars
      label="Horas vistas según la hora del día, últimos 30 días"
      rest={
        top > 0
          ? {
              value: `${usage.hourly.indexOf(top)}:00`,
              label: "la hora con más uso",
            }
          : hoursReading(
              values.some((hours) => hours !== null) ? 0 : null,
              "en 30 días",
            )
      }
      bars={values.map((hours, hour) => ({
        hours,
        converted: 0,
        reading: hoursReading(hours, `a las ${hour}:00`),
      }))}
      axis={[0, 6, 12, 18, 23].map((hour) => `${hour}:00`)}
    />
  );
}

function People({ usage }: { usage: JellyfinUsage }) {
  const { people } = usage;
  const top = Math.max(...people.map(({ hours }) => hours));
  return (
    <>
      <Figure
        value={weekKnown(usage) ? String(people.length) : NO_DATA}
        label={`${!weekKnown(usage) ? "" : people.length === 1 ? "persona " : "personas "}esta semana`}
      />
      <ul className={styles.people}>
        {people.map(({ name, hours }) => {
          const { value, unit } = watched(hours);
          return (
            <li key={name} data-person={name}>
              <strong>{name}</strong>
              <Progress value={hours / top} />
              <span>
                {value} {unit}
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** «Uso»: the hub's own history, so it stays while Jellyfin is down. */
export function Usage({ read }: { read: VisibleRead<JellyfinUsage> }) {
  const [mode, setMode] = useState<Mode>("days");
  const { data, failed } = read;
  const loading = !data && !failed;
  if (!data || data.since === null)
    return (
      <Block id="usage" title="Uso" busy={loading}>
        <p
          className={styles.quiet}
          data-usage-empty={data ? "" : undefined}
        >
          {loading
            ? "Cargando…"
            : data
              ? "Nada registrado todavía"
              : "No se pudo leer. Reintentando…"}
        </p>
      </Block>
    );
  return (
    <Block
      id="usage"
      title="Uso"
      tools={
        <Segments
          label="Desglose del uso"
          options={modes}
          value={mode}
          onSelect={setMode}
        />
      }
    >
      {mode === "days" ? (
        <Days key={mode} usage={data} />
      ) : mode === "hours" ? (
        <Hours key={mode} usage={data} />
      ) : (
        <People usage={data} />
      )}
    </Block>
  );
}
