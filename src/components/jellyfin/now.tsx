"use client";
import { useId, useState } from "react";
import {
  Monitor,
  MonitorPlay,
  RefreshCw,
  Smartphone,
  Tablet,
  Tv,
} from "lucide-react";
import type { JellyfinNow, JellyfinSession } from "@/lib/jellyfin/types";
import {
  bitrate,
  duration,
  endClock,
  remainingMs,
} from "./jellyfin-format";
import {
  Block,
  jellyfinImage,
  PlaybackTitle,
  Poster,
  Progress,
} from "./parts";
import styles from "./now.module.css";
import type { VisibleRead } from "./use-visible-read";

const deviceIcons = {
  tv: Tv,
  phone: Smartphone,
  tablet: Tablet,
  computer: Monitor,
  other: MonitorPlay,
};

function Session({ session, at }: { session: JellyfinSession; at: string }) {
  const [open, setOpen] = useState(false);
  const details = useId();
  const Device = deviceIcons[session.deviceKind];
  const left = remainingMs(session);
  const remaining = left === null ? null : duration(left);
  const end = endClock(session, at);
  const { conversion } = session;
  const seen = session.runtimeMs
    ? Math.min(1, session.positionMs / session.runtimeMs)
    : null;
  return (
    <li
      data-session={session.id}
      data-paused={session.paused}
      data-converting={conversion !== null}
    >
      <button
        type="button"
        className={styles.session}
        aria-expanded={open}
        aria-controls={details}
        onClick={() => setOpen((value) => !value)}
      >
        <Poster src={jellyfinImage(session.imageId)} />
        <span>
          <strong className={styles.title}>
            <PlaybackTitle session={session} />
          </strong>
          <span className={styles.who}>
            <Device aria-hidden="true" />
            <span>
              {session.user} · {session.device}
            </span>
            {conversion && (
              <span className={styles.converting}>
                <RefreshCw aria-hidden="true" />
                Convierte
              </span>
            )}
          </span>
          {seen !== null && (
            <>
              <span className="sr-only">Visto {Math.round(seen * 100)} %</span>
              <Progress
                value={seen}
                tone={session.paused ? "muted" : "accent"}
              />
            </>
          )}
        </span>
        <span className={styles.left}>
          {remaining && (
            <span data-remaining="">
              {remaining.value} <small>{remaining.unit}</small>
            </span>
          )}
          {session.paused ? (
            <em>en pausa</em>
          ) : (
            end && <em data-end={end}>acaba {end}</em>
          )}
        </span>
      </button>
      <dl id={details} className={styles.details} hidden={!open}>
        <div>
          <dt>Calidad</dt>
          <dd>{session.quality ?? "—"}</dd>
        </div>
        <div>
          <dt>Vídeo</dt>
          <dd>{conversion?.video ? "convierte" : "sin convertir"}</dd>
        </div>
        <div>
          <dt>Audio</dt>
          <dd>{conversion?.audio ? "convierte" : "sin convertir"}</dd>
        </div>
        <div>
          <dt>Velocidad</dt>
          <dd>{bitrate(session.bitrate)}</dd>
        </div>
        {conversion && conversion.reasons.length > 0 && (
          <div className={styles.reasons}>
            <dt>Motivo</dt>
            <dd>{conversion.reasons.join(" · ")}</dd>
          </div>
        )}
      </dl>
    </li>
  );
}

/** «Ahora mismo». The page shows a notice instead while Jellyfin is down. */
export function Now({ read }: { read: VisibleRead<JellyfinNow> }) {
  const { data, failed } = read;
  if (data?.state === "unavailable") return null;
  const loading = !data && !failed;
  return (
    <Block id="now" title="Ahora mismo" busy={loading}>
      {!data ? (
        <p className={styles.quiet}>
          {loading ? "Cargando…" : "No se pudo leer. Reintentando…"}
        </p>
      ) : data.sessions.length ? (
        <ul className={styles.sessions}>
          {data.sessions.map((session) => (
            <Session key={session.id} session={session} at={data.at} />
          ))}
        </ul>
      ) : (
        <p className={styles.quiet} data-idle="">
          <strong>Nadie está viendo nada</strong>
        </p>
      )}
    </Block>
  );
}
