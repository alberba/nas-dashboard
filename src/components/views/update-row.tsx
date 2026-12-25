"use client";
import type { ReactNode } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { StatusDot, hasDot, type Tone } from "../ui";
import styles from "./updates.module.css";

/** One update in a line that opens into its detail, with at most one action. */
export function UpdateRow({
  name,
  change,
  state,
  tone = "muted",
  track,
  action,
  children,
  ...data
}: {
  name: string;
  change?: string;
  state: string;
  tone?: Tone;
  track?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  [hook: `data-${string}`]: string | number | boolean | undefined;
}) {
  return (
    <div className={styles.item} data-with-action={action ? "" : undefined} {...data}>
      <details>
        <summary>
          <ChevronDown aria-hidden="true" />
          <strong>{name}</strong>
          {change && <span className="muted">{change}</span>}
          <span className={`${styles.state} ${tone}`}>
            {track}
            {hasDot(tone) && <StatusDot tone={tone} />}
            {state}
          </span>
        </summary>
        <div className={styles.detail}>{children}</div>
      </details>
      {action && <div className={styles.action}>{action}</div>}
    </div>
  );
}

export function PullRequestLink({ number, url, title }: { number: number; url: string; title: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer" title={title}>
      PR #{number}
      <ArrowUpRight aria-hidden="true" />
    </a>
  );
}
