"use client";
import { useId, useState } from "react";
import { bytes } from "@/lib/format";
import type {
  JellyfinAddition,
  JellyfinAdditions,
  JellyfinUsage,
} from "@/lib/jellyfin/types";
import { dayLabel } from "./jellyfin-format";
import { Block, jellyfinImage, Poster, Segments } from "./parts";
import styles from "./shelf.module.css";
import { watched } from "./usage-format";
import { useVisibleRead, type VisibleRead } from "./use-visible-read";

/** What is added changes a few times a day. */
const ADDITIONS_EVERY_MS = 5 * 60_000;

const added = ({ addedAt, episodes }: JellyfinAddition) =>
  `${dayLabel(addedAt)}${episodes > 0 ? `, ${episodes} ${episodes === 1 ? "episodio" : "episodios"}` : ""}`;

type Mode = "additions" | "top";
const modes: { id: Mode; label: string }[] = [
  { id: "additions", label: "Novedades" },
  { id: "top", label: "Lo más visto" },
];

/** Covers of the last additions or of what is watched the most. */
export function Shelf({ usage }: { usage: VisibleRead<JellyfinUsage> }) {
  const [mode, setMode] = useState<Mode>("additions");
  // Read here so that changing the selector does not read again.
  const additions = useVisibleRead<JellyfinAdditions>(
    "/api/jellyfin/additions",
    ADDITIONS_EVERY_MS,
  );
  const { data, failed } = mode === "top" ? usage : additions;
  return (
    <Block
      id="additions"
      title={mode === "top" ? "Lo más visto" : "Novedades"}
      count={
        mode === "top" ? (
          <span className={styles.period}>en 30 días</span>
        ) : undefined
      }
      busy={!data && !failed}
      tools={
        <Segments
          label="Carátulas"
          options={modes}
          value={mode}
          onSelect={setMode}
        />
      }
    >
      {mode === "top" ? <Top read={usage} /> : <Additions read={additions} />}
    </Block>
  );
}

function Top({ read: { data, failed } }: { read: VisibleRead<JellyfinUsage> }) {
  if (!data?.top.length)
    return (
      <p className={styles.quiet} data-top-empty={data ? "" : undefined}>
        {data
          ? "Nada registrado todavía"
          : failed
            ? "No se pudo leer. Reintentando…"
            : "Cargando…"}
      </p>
    );
  return (
    // Its covers are not buttons: the row itself takes the focus to scroll.
    <ul className={styles.shelf} tabIndex={0} aria-label="Lo más visto en 30 días">
      {data.top.map(({ id, imageId, title, hours, people }) => {
        const { value, unit } = watched(hours);
        return (
          <li key={id} className={styles.item} data-top={id}>
            <Poster src={jellyfinImage(imageId)} />
            <strong>{title}</strong>
            <span className={styles.when}>
              {value} {unit} · {people} {people === 1 ? "persona" : "personas"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Additions({
  read: { data, ready, failed },
}: {
  read: VisibleRead<JellyfinAdditions>;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const details = useId();
  const loading = !data && !failed;
  const items = ready?.items;
  const chosen = items?.find((item) => item.id === picked);
  return (
    <>
      {items?.length ? (
        <ul className={styles.shelf}>
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={styles.item}
                data-addition={item.id}
                aria-expanded={item.id === picked}
                aria-controls={details}
                onClick={() =>
                  setPicked((old) => (old === item.id ? null : item.id))
                }
              >
                <Poster src={jellyfinImage(item.imageId)} />
                <strong>{item.title}</strong>
                <span className={styles.when}>{added(item)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.quiet} data-additions-empty="">
          {loading
            ? "Cargando…"
            : items
              ? "Nada añadido todavía"
              : "No se pudo leer. Reintentando…"}
        </p>
      )}
      <div id={details} aria-live="polite">
        {chosen && (
          <dl className={styles.details} data-addition-details={chosen.id}>
            <div>
              <dt>{chosen.title}</dt>
              <dd>{chosen.year ?? "—"}</dd>
            </div>
            <div>
              <dt>Archivo</dt>
              <dd>{chosen.quality ?? "—"}</dd>
            </div>
            <div>
              <dt>Tamaño</dt>
              <dd>{bytes(chosen.sizeBytes)}</dd>
            </div>
          </dl>
        )}
      </div>
    </>
  );
}
