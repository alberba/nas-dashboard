"use client";
import { useState } from "react";
import { bytes, dayClock } from "@/lib/format";
import type { JellyfinLibrary, JellyfinShare } from "@/lib/jellyfin/types";
import styles from "./library.module.css";
import { Block, Segments } from "./parts";
import type { VisibleRead } from "./use-visible-read";

type Summary = Extract<JellyfinLibrary, { state: "ready" }>;
type Split = "quality" | "codec" | "kind";
const SPLITS: { id: Split; label: string }[] = [
  { id: "quality", label: "Calidad" },
  { id: "codec", label: "Códec" },
  { id: "kind", label: "Tipo" },
];

/** Bytes with the unit apart, to draw it smaller. */
export function Figure({
  value,
  unit = "",
  children,
}: {
  value: number;
  /** Goes after the unit. */
  unit?: string;
  children?: React.ReactNode;
}) {
  const [amount, scale] = bytes(value).split(" ");
  return (
    <p className={styles.figure}>
      <strong>{amount}</strong>
      <span>{`${scale} ${unit}`.trim()}</span>
      {children}
    </p>
  );
}

/** Date of a summary that could not be renewed, for the header of a block. */
export const staleLabel = (summary: Summary | null) =>
  summary?.stale ? (
    <span data-stale={summary.takenAt}>
      Datos del {dayClock(summary.takenAt)}
    </span>
  ) : undefined;

/** What takes the place of the content while there is no summary. */
export function NoSummary({ read }: { read: VisibleRead<JellyfinLibrary> }) {
  return (
    <p
      className={styles.quiet}
      data-summary={read.data?.state ?? (read.failed ? "error" : "loading")}
    >
      {read.data
        ? "Todavía no se ha calculado"
        : read.failed
          ? "No se pudo leer. Reintentando…"
          : "Cargando…"}
    </p>
  );
}

/** Share of the bar that a name needs in a block of each width. */
const fits = (share: number) =>
  share >= 0.26
    ? "narrow"
    : share >= 0.15
      ? "medium"
      : share >= 0.075
        ? "wide"
        : "never";

function Shares({ shares }: { shares: JellyfinShare[] }) {
  const total = shares.reduce((sum, share) => sum + share.bytes, 0);
  const pieces = shares.map(({ label, bytes: size }) => ({
    label,
    size,
    fits: fits(size / total),
  }));
  return (
    <>
      <ul className="sr-only" data-shares="">
        {pieces.map(({ label, size }) => (
          <li key={label}>
            {label}: {bytes(size)}
          </li>
        ))}
      </ul>
      <ul className={styles.bar} data-shares-bar="" aria-hidden="true">
        {pieces.map(({ label, size, fits }) => (
          <li
            key={label}
            data-share={label}
            data-fits={fits}
            style={{ flex: `${(size / total) * 100} 1 0` }}
          >
            <strong>{label}</strong>
            <span>{bytes(size)}</span>
          </li>
        ))}
      </ul>
      <ul className={styles.legend} data-shares-legend="" aria-hidden="true">
        {pieces.map(({ label, size, fits }) => (
          <li key={label} data-share={label} data-fits={fits}>
            <strong>{label}</strong>
            <span>{bytes(size)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

const plural = (count: number, one: string, many: string) =>
  count === 1 ? one : many;

/** «Biblioteca»: size, what makes it up and how many titles it has. */
export function Library({ read }: { read: VisibleRead<JellyfinLibrary> }) {
  const [split, setSplit] = useState<Split>("quality");
  const summary = read.ready?.state === "ready" ? read.ready : null;
  const empty =
    summary !== null &&
    !summary.totalBytes &&
    !summary.movies &&
    !summary.series &&
    !summary.episodes;
  const counts: [string, number][] = summary
    ? [
        [plural(summary.movies, "película", "películas"), summary.movies],
        [plural(summary.series, "serie", "series"), summary.series],
        [plural(summary.episodes, "episodio", "episodios"), summary.episodes],
      ]
    : [];
  return (
    <Block
      id="library"
      title="Biblioteca"
      count={staleLabel(summary)}
      busy={!read.data && !read.failed}
      tools={
        summary?.totalBytes ? (
          <Segments
            label="Reparto"
            options={SPLITS}
            value={split}
            onSelect={setSplit}
          />
        ) : undefined
      }
    >
      {!summary ? (
        <NoSummary read={read} />
      ) : empty ? (
        <p className={styles.quiet} data-library-empty="">
          Biblioteca vacía
        </p>
      ) : (
        <>
          <Figure value={summary.totalBytes}>
            <small>
              {summary.addedWeekBytes > 0
                ? `+${bytes(summary.addedWeekBytes)} esta semana`
                : "nada nuevo esta semana"}
            </small>
          </Figure>
          {summary.totalBytes > 0 && <Shares shares={summary[split]} />}
          <dl className={styles.counts}>
            {counts.map(([label, count]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{count.toLocaleString("es")}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </Block>
  );
}
