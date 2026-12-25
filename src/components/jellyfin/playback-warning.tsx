"use client";
import { useEffect, useState } from "react";
import { readJson } from "@/lib/api-response";
import type { JellyfinNow } from "@/lib/jellyfin/types";
import { duration, remainingMs } from "./jellyfin-format";
import { jellyfinImage, PlaybackTitle, Row, Rows } from "./parts";
import styles from "./playback-warning.module.css";

const LIMIT_MS = 4_000;
/** Rows that always fit: with more, the list has its own scroll. */
const FIT = 2;

type State = JellyfinNow | { state: "loading" } | { state: "unconfigured" };

/** Distinct ones: one person may have several playbacks. */
const peopleIn = (now: State) =>
  now.state === "ready"
    ? new Set(now.sessions.map(({ user }) => user)).size
    : undefined;

function summary(now: Exclude<State, { state: "unconfigured" }>): string {
  if (now.state === "loading")
    return "Comprobando si alguien está viendo algo…";
  if (now.state === "unavailable")
    return "No se puede saber si alguien está viendo algo.";
  const people = peopleIn(now);
  if (people === 0) return "Nadie está viendo nada.";
  return people === 1
    ? "Se cortará lo que está viendo 1 persona."
    : `Se cortará lo que están viendo ${people} personas.`;
}

/**
 * `notice` of the confirmation of an action that `interruptsPlayback`. It reads
 * once when the dialog opens and never holds the confirmation back.
 */
export function PlaybackWarning() {
  const [now, setNow] = useState<State>({ state: "loading" });
  useEffect(() => {
    const closed = new AbortController();
    const signal = AbortSignal.any([
      closed.signal,
      AbortSignal.timeout(LIMIT_MS),
    ]);
    fetch("/api/jellyfin/sessions", { signal })
      .then(
        async (response): Promise<State> =>
          response.status === 404
            ? { state: "unconfigured" }
            : readJson<JellyfinNow>(response),
      )
      .catch((): State => ({ state: "unavailable" }))
      .then((next) => {
        if (!closed.signal.aborted) setNow(next);
      });
    return () => closed.abort();
  }, []);

  if (now.state === "unconfigured") return null;
  return (
    <div
      className={styles.warning}
      aria-live="polite"
      aria-atomic="true"
      data-playback-warning={now.state}
      data-people={peopleIn(now)}
    >
      <p>{summary(now)}</p>
      {now.state === "ready" && now.sessions.length > 0 && (
        <Rows
          scrollLabel={now.sessions.length > FIT ? "Reproducciones" : undefined}
        >
          {now.sessions.map((session) => {
            const left = remainingMs(session);
            const remaining = left === null ? null : duration(left);
            return (
              <Row
                key={session.id}
                image={jellyfinImage(session.imageId)}
                title={<PlaybackTitle session={session} />}
                detail={`${session.user} · ${session.device}`}
                value={
                  remaining ? `${remaining.value} ${remaining.unit}` : undefined
                }
              />
            );
          })}
        </Rows>
      )}
    </div>
  );
}
