"use client";
import { useState } from "react";
import { ArrowUpRight, ScrollText, TriangleAlert } from "lucide-react";
import { applications } from "@/lib/apps";
import type {
  JellyfinLibrary,
  JellyfinNow,
  JellyfinUsage,
} from "@/lib/jellyfin/types";
import type { Container } from "@/lib/types";
import { LogsDialog } from "../home/attention";
import { Errors } from "./errors";
import { Incoming } from "./incoming";
import styles from "./jellyfin-view.module.css";
import { Library } from "./library";
import { Now } from "./now";
import { CoverAttempt } from "./parts";
import { Shelf } from "./shelf";
import { Unseen } from "./unseen";
import { Usage } from "./usage";
import { useVisibleRead, type VisibleRead } from "./use-visible-read";

/** The summary changes once a day. */
const LIBRARY_EVERY_MS = 5 * 60_000;

const app = applications.find(({ host }) => host === "jellyfin")!;

/** Totals of a month barely move in five minutes. */
const USAGE_EVERY_MS = 5 * 60_000;

/** Goes next to the page title. */
export function OpenJellyfin({ appDomain }: { appDomain: string }) {
  return (
    <a
      className={styles.open}
      href={`https://${app.host}.${appDomain}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Abrir Jellyfin"
      data-open-jellyfin=""
    >
      <ArrowUpRight aria-hidden="true" />
    </a>
  );
}

function Unavailable({
  container,
  onLogs,
}: {
  container?: Container;
  onLogs: (container: Container) => void;
}) {
  return (
    <div className={styles.unavailable} data-jellyfin-unavailable="">
      <TriangleAlert aria-hidden="true" />
      <strong role="status">Jellyfin no responde</strong>
      {container && (
        <button type="button" data-action="logs" onClick={() => onLogs(container)}>
          <ScrollText aria-hidden="true" />
          Ver logs
        </button>
      )}
    </div>
  );
}

/** How many times Jellyfin, or the hub itself, has answered again. */
function useRecoveries({ data, failed }: VisibleRead<JellyfinNow>): number {
  const down = failed || data?.state === "unavailable";
  const [held, setHeld] = useState({ down, count: 0 });
  if (held.down !== down)
    setHeld({ down, count: held.count + (down ? 0 : 1) });
  return held.count;
}

/**
 * Order of the page, one file per block: the notice, `pair` of «Ahora mismo»
 * and «En camino», «Errores», the shelf, `pair` of «Uso» and «Sin ver», and
 * «Biblioteca». A `pair` has two columns only while it holds two blocks, so a
 * block that is missing or returns null leaves no gap.
 */
export function JellyfinView({
  containers,
  appDomain,
}: {
  containers?: Container[];
  appDomain: string;
}) {
  const now = useVisibleRead<JellyfinNow>("/api/jellyfin/sessions");
  const usage = useVisibleRead<JellyfinUsage & { state?: undefined }>(
    "/api/jellyfin/usage",
    USAGE_EVERY_MS,
  );
  const library = useVisibleRead<JellyfinLibrary>(
    "/api/jellyfin/library",
    LIBRARY_EVERY_MS,
  );
  const recoveries = useRecoveries(now);
  // Kept here: the dialog stays open when Jellyfin comes back and the notice goes.
  const [logs, setLogs] = useState<Container | null>(null);
  return (
    <div
      className={styles.view}
      data-jellyfin={now.data?.state ?? (now.failed ? "error" : "loading")}
    >
      {now.data?.state === "unavailable" && (
        <Unavailable
          container={containers?.find(({ name }) => name === app.container)}
          onLogs={setLogs}
        />
      )}
      {logs && (
        <LogsDialog
          id={logs.id}
          name={logs.name}
          onClose={() => setLogs(null)}
        />
      )}
      <CoverAttempt value={recoveries}>
        <div className={styles.pair}>
          <Now read={now} />
          <Incoming appDomain={appDomain} />
        </div>
        <Errors now={now} />
        <Shelf usage={usage} />
        <div className={styles.pair}>
          <Usage read={usage} />
          <Unseen read={library} />
        </div>
        <Library read={library} />
      </CoverAttempt>
    </div>
  );
}
