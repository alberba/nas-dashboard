"use client";
import { createContext, use, useState, type ReactNode } from "react";
import { Clapperboard } from "lucide-react";
import type { JellyfinSession } from "@/lib/jellyfin/types";
import { Segmented } from "../ui";
import { episodePlace } from "./jellyfin-format";
import styles from "./parts.module.css";

/** Panel of the «Jellyfin» page: title, optional controls and its content. */
export function Block({
  id,
  title,
  count,
  tools,
  busy,
  children,
}: {
  id: string;
  title: string;
  count?: ReactNode;
  tools?: ReactNode;
  /** First read still on its way. */
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={styles.block}
      aria-labelledby={`jellyfin-${id}`}
      aria-busy={busy || undefined}
      data-block={id}
    >
      <header className={styles.head}>
        <h2 id={`jellyfin-${id}`}>{title}</h2>
        {count !== undefined && <span className={styles.count}>{count}</span>}
        {tools && <div className={styles.tools}>{tools}</div>}
      </header>
      {children}
    </section>
  );
}

/** Choice inside the header of a block. */
export function Segments<T extends string>(props: {
  label: string;
  options: { id: T; label: ReactNode }[];
  value: T;
  onSelect: (id: T) => void;
}) {
  return <Segmented {...props} className={styles.segments} />;
}

/** Changes when it is worth asking again for the covers that failed. */
export const CoverAttempt = createContext(0);

/**
 * Cover with a fixed 2:3 frame; the caller sets its width. It is decorative:
 * the title always goes next to it. `src` is an image route of the hub.
 */
export function Poster({
  src,
  className = "",
}: {
  src: string | null;
  className?: string;
}) {
  const attempt = use(CoverAttempt);
  const [failed, setFailed] = useState<{ src: string; attempt: number }>();
  const shown =
    src !== null && !(failed?.src === src && failed.attempt === attempt);
  return (
    <span
      className={`${styles.poster} ${className}`}
      data-poster={shown ? "image" : "empty"}
    >
      {shown ? (
        // The route needs the session cookie, which the image optimizer drops.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed({ src, attempt })}
        />
      ) : (
        <Clapperboard aria-hidden="true" />
      )}
    </span>
  );
}

/** Address of a Jellyfin cover, for `Poster`. */
export const jellyfinImage = (imageId: string | null) =>
  imageId && `/api/jellyfin/image?id=${encodeURIComponent(imageId)}`;

/** Bar for a share from 0 to 1. Give the figure as text next to it. */
export function Progress({
  value,
  tone = "accent",
}: {
  value: number;
  tone?: "accent" | "gain" | "muted";
}) {
  return (
    <span className={styles.progress} data-tone={tone} aria-hidden="true">
      <i style={{ inlineSize: `${Math.min(1, Math.max(0, value)) * 100}%` }} />
    </span>
  );
}

/** Title of a playback: when it does not fit, the episode stays in sight. */
export function PlaybackTitle({ session }: { session: JellyfinSession }) {
  const place = episodePlace(session);
  return (
    <span className={styles.playback}>
      <span>{session.title}</span>
      {place && <span data-episode=""> · {place}</span>}
    </span>
  );
}

export function Rows({
  scrollLabel,
  children,
}: {
  /** Name of a list with its own scroll, which has to take the focus. */
  scrollLabel?: string;
  children: ReactNode;
}) {
  return (
    <ul
      className={styles.rows}
      aria-label={scrollLabel}
      tabIndex={scrollLabel ? 0 : undefined}
    >
      {children}
    </ul>
  );
}

/** Compact line: cover, title over its detail or bar, and a figure. */
export function Row({
  image,
  title,
  detail,
  value,
  children,
}: {
  /** Address of the cover, or null for the empty frame. */
  image: string | null;
  title: ReactNode;
  detail?: ReactNode;
  value?: ReactNode;
  /** Goes under the title, after the detail: a `Progress`, a message. */
  children?: ReactNode;
}) {
  return (
    <li className={styles.row}>
      <Poster src={image} className={styles.rowPoster} />
      <div className={styles.rowText}>
        <strong>{title}</strong>
        {detail && <span>{detail}</span>}
        {children}
      </div>
      {value !== undefined && <span className={styles.rowValue}>{value}</span>}
    </li>
  );
}
