/**
 * What a notice says in the chat. The first line is the whole story: how bad it
 * is, where and what. Everything below is detail, and a closed episode shrinks
 * to two lines. Copy lives here; tests assert the facts, never the wording.
 *
 * Bold travels as an entity with its position, so no text from a container, a
 * disk or a person is ever parsed as markup.
 */

import { madridClock, madridDateOf, shortMadridDate } from "./madrid-day";
import { SEERR_ISSUE_PREFIX } from "./notification-policy";
import type { incidents } from "./schema";
import type { TelegramEntity } from "./telegram";

type Incident = typeof incidents.$inferSelect;

/** Run of episodes of one condition with no long gap between them. */
export type Relapse = { count: number; since: Date };

/** Past this many relapses the exact figure says nothing new. */
export const MAX_COUNTED_EPISODES = 100;

export type NoticeInput = {
  incident: Incident;
  /** Name of the host as the hub shows it. */
  host: string;
  relapse: Relapse | null;
  snoozedUntil?: Date | null;
  /** Outcome of the last action started from the notice. */
  outcome?: string | null;
};

export type NoticeText = { text: string; entities: TelegramEntity[] };

const SEPARATOR = " · ";

/** `03:17`, with the day in front when it is not the one of `reference`. */
function moment(at: Date, reference: Date): string {
  const clock = madridClock(at);
  return madridDateOf(at) === madridDateOf(reference)
    ? clock
    : `${shortMadridDate(at)} ${clock}`;
}

/** `12 min`, `2 h 5 min` or `3 d 4 h`. */
export function spanText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "menos de 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`;
}

/** `CPU elevada en NAS-HOME` under a heading that already names the host. */
export function titleWithoutHost(title: string, host: string): string {
  return title.replace(` en ${host}`, "");
}

/**
 * The title without the host it repeats: the notice already starts with it.
 * Titles that are a sentence about the host, and those of a person's report,
 * stay whole.
 */
export function headlineOf(
  incident: Pick<Incident, "key" | "title">,
  host: string,
): string {
  const { key, title } = incident;
  if (key.startsWith(SEERR_ISSUE_PREFIX) || title.startsWith(`${host} `))
    return title;
  return `${host}${SEPARATOR}${titleWithoutHost(title, host)}`;
}

/** What closing the episode means, for the conditions where it is certain. */
const RECOVERED: Record<string, string> = {
  temperature: "Temperatura normal",
  raid: "RAID recuperado",
  "backup-failed": "Copia recuperada",
  "backup-late": "Copia al día",
  "disk-health": "Discos recuperados",
  "deploy-failed": "Despliegue recuperado",
  "stack-unit-failed": "Tareas recuperadas",
};

function resolvedHeadline(incident: Incident, host: string): string {
  if (incident.key === "connection") return `${host} vuelve a responder`;
  return Object.hasOwn(RECOVERED, incident.key)
    ? `${host}${SEPARATOR}${RECOVERED[incident.key]}`
    : `${headlineOf(incident, host)}${SEPARATOR}resuelto`;
}

function relapseLines(incident: Incident, relapse: Relapse | null): string[] {
  if (!relapse) return [];
  const times =
    relapse.count < MAX_COUNTED_EPISODES
      ? `${relapse.count}.ª vez`
      : `Más de ${MAX_COUNTED_EPISODES - 1} veces`;
  const day =
    madridDateOf(relapse.since) === madridDateOf(incident.at)
      ? "las"
      : `el ${shortMadridDate(relapse.since)} a las`;
  return [`${times} desde ${day} ${madridClock(relapse.since)}`];
}

/** Severity at a glance. The text says it too: the mark is never alone. */
function mark(incident: Pick<Incident, "key" | "severity">): string {
  if (incident.key.startsWith(SEERR_ISSUE_PREFIX)) return "💬";
  return incident.severity === "critical" ? "🔴" : "🟡";
}

export function noticeText(input: NoticeInput): NoticeText {
  const { incident, host, relapse } = input;
  const { at, resolvedAt } = incident;
  const headline = resolvedAt
    ? `✅ ${resolvedHeadline(incident, host)}`
    : `${mark(incident)} ${headlineOf(incident, host)}`;
  const lines = [headline];
  if (resolvedAt) {
    lines.push(
      `${moment(at, resolvedAt)} – ${madridClock(resolvedAt)}${SEPARATOR}${spanText(resolvedAt.getTime() - at.getTime())}`,
    );
  } else {
    if (incident.detail)
      lines.push(
        // The ingest joins what the person wrote, who did and what was done.
        incident.key.startsWith(SEERR_ISSUE_PREFIX)
          ? incident.detail.replaceAll(SEPARATOR, "\n")
          : incident.detail,
      );
    if (incident.key === "stack-unit-failed")
      lines.push(`Detectado a las ${madridClock(at)}`);
    if (incident.acknowledgedAt)
      lines.push(`Visto${SEPARATOR}${madridClock(incident.acknowledgedAt)}`);
    if (input.snoozedUntil)
      lines.push(
        `Silenciado hasta ${madridClock(input.snoozedUntil)}`,
      );
  }
  lines.push(...relapseLines(incident, relapse));
  // Acting never acknowledges: the outcome is a line, not a state change.
  if (input.outcome) lines.push(input.outcome);
  return {
    text: lines.join("\n"),
    entities: [{ type: "bold", offset: 0, length: headline.length }],
  };
}
