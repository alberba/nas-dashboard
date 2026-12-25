"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, TriangleAlert } from "lucide-react";
import { applications, type Application } from "@/lib/apps";
import type { JellyfinIncoming, JellyfinIncomingApp } from "@/lib/jellyfin/types";
import { dayLabel, releaseDay, timeLeft } from "./jellyfin-format";
import { Block, Progress, Row, Rows, Segments } from "./parts";
import styles from "./incoming.module.css";
import { useVisibleRead } from "./use-visible-read";

/** Each read asks up to five apps. */
const INCOMING_EVERY_MS = 30_000;
/** Rows before «Ver los N». */
const SHOWN = 5;

type Tab = "downloads" | "requests" | "releases";

const servarr: JellyfinIncomingApp[] = [
  "sonarr",
  "sonarr-vo",
  "radarr",
  "radarr-vo",
];
const tabs: {
  id: Tab;
  label: string;
  empty: string;
  /** Apps that fill it: without any of them the choice is not offered. */
  from: JellyfinIncomingApp[];
}[] = [
  { id: "downloads", label: "Bajando", empty: "Nada bajando", from: servarr },
  { id: "requests", label: "Pedido", empty: "Nada por aprobar", from: ["seerr"] },
  {
    id: "releases",
    label: "Estrenos",
    empty: "Ningún estreno en 14 días",
    from: servarr,
  },
];

/** The ids of the route are the names of the containers. */
const application = (container: string): Application =>
  applications.find((app) => app.container === container)!;

const incomingImage = (imageId: string | null) =>
  imageId && `/api/jellyfin/incoming-image?id=${encodeURIComponent(imageId)}`;

const problems = { stalled: "Atascada", error: "Error" };

/** Text of the download app: three lines, and the rest on demand. */
function Message({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const paragraph = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useEffect(() => {
    const node = paragraph.current!;
    if (open) return;
    const observer = new ResizeObserver(() =>
      setLong(node.scrollHeight > node.clientHeight + 1),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, text]);
  return (
    <>
      <p
        ref={paragraph}
        id={id}
        className={styles.message}
        data-message={open ? "open" : "short"}
      >
        {text}
      </p>
      {long && (
        <button
          type="button"
          className={styles.whole}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Ver menos" : "Ver entero"}
        </button>
      )}
    </>
  );
}

function Download({ item }: { item: JellyfinIncoming["downloads"][number] }) {
  // Never 100 % before it ends.
  const progress = `${Math.floor(item.progress * 100)} %`;
  return (
    <Row
      image={incomingImage(item.imageId)}
      title={item.title}
      detail={item.detail}
      value={
        item.problem ? (
          <span className={styles.problem} data-problem={item.problem}>
            {problems[item.problem]}
          </span>
        ) : item.remainingMs ? (
          <span data-remaining="">{timeLeft(item.remainingMs)}</span>
        ) : (
          progress
        )
      }
    >
      <span className="sr-only">Bajado {progress}</span>
      <Progress value={item.progress} tone={item.problem ? "muted" : "gain"} />
      {item.message && <Message text={item.message} />}
    </Row>
  );
}

function rowsOf(tab: Tab, data: JellyfinIncoming): ReactNode[] {
  if (tab === "downloads")
    // The ones with a problem go first: they must not end up behind «Ver los N».
    return [
      ...data.downloads.filter(({ problem }) => problem),
      ...data.downloads.filter(({ problem }) => !problem),
    ].map((item) => <Download key={item.id} item={item} />);
  if (tab === "requests")
    return data.requests.map((item) => (
      <Row
        key={item.id}
        image={incomingImage(item.imageId)}
        title={item.title}
        detail={`${item.user}, ${dayLabel(item.requestedAt)}`}
      />
    ));
  return data.releases.map((item) => (
    <Row
      key={item.id}
      image={incomingImage(item.imageId)}
      title={item.title}
      detail={item.detail}
      value={releaseDay(item.at)}
    />
  ));
}

/** «En camino». Nothing until it is known that some app is configured. */
export function Incoming({ appDomain }: { appDomain: string }) {
  const { data, failed } = useVisibleRead<
    JellyfinIncoming & { state?: undefined }
  >("/api/jellyfin/incoming", INCOMING_EVERY_MS);
  const [picked, setPicked] = useState<Tab>("downloads");
  const [all, setAll] = useState(false);
  const list = useId();
  if (!data)
    return failed ? (
      <Block id="incoming" title="En camino">
        <p className={styles.quiet} data-incoming-failed="">
          No se pudo leer. Reintentando…
        </p>
      </Block>
    ) : null;

  const { configured, missing } = data;
  const offered = tabs.filter(({ from }) =>
    from.some((app) => configured.includes(app)),
  );
  const tab = offered.find(({ id }) => id === picked) ?? offered[0];
  if (!tab) return null;

  const rows = rowsOf(tab.id, data);
  const app = application(
    tab.id === "downloads"
      ? "qbittorrent"
      : tab.from.find((id) => configured.includes(id))!,
  );
  return (
    <Block
      id="incoming"
      title="En camino"
      tools={
        <Segments
          label="Qué mostrar"
          options={offered.map(({ id, label }) => ({
            id,
            label: data[id].length ? `${label} ${data[id].length}` : label,
          }))}
          value={tab.id}
          onSelect={(id) => {
            setPicked(id);
            setAll(false);
          }}
        />
      }
    >
      <div id={list} className={styles.body} data-incoming={tab.id}>
        {rows.length > 0 ? (
          <Rows>{all ? rows : rows.slice(0, SHOWN)}</Rows>
        ) : (
          // An app that did not answer may have some: that is said below.
          !tab.from.some((id) => missing.includes(id)) && (
            <p className={styles.quiet} data-incoming-empty="">
              {tab.empty}
            </p>
          )
        )}
      </div>
      {missing.length > 0 && (
        <p className={styles.missing} data-missing={missing.join(" ")}>
          <TriangleAlert aria-hidden="true" />
          <span>
            {missing.map((id) => application(id).name).join(", ")}{" "}
            {missing.length === 1 ? "no responde" : "no responden"}
          </span>
        </p>
      )}
      <footer className={styles.foot}>
        <a
          href={`https://${app.host}.${appDomain}`}
          target="_blank"
          rel="noopener noreferrer"
          data-incoming-app={app.container}
        >
          {app.name}
          <ArrowUpRight aria-hidden="true" />
        </a>
        {rows.length > SHOWN && (
          <button
            type="button"
            aria-expanded={all}
            aria-controls={list}
            data-incoming-all=""
            onClick={() => setAll((value) => !value)}
          >
            {all ? "Ver menos" : `Ver los ${rows.length}`}
          </button>
        )}
      </footer>
    </Block>
  );
}
