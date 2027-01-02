import type { Client } from "pg";
import { routeHref } from "../components/views/routes";
import { madridClock } from "./madrid-day";
import { diskVolumes } from "./incident-why";
import { titleWithoutHost } from "./notice-text";
import { TELEGRAM_TEXT_LIMIT, type TelegramEntity } from "./telegram";
import type { Metrics } from "./types";

/**
 * Daily digest snapshot composition.
 *
 * The content is frozen inside the transaction that prepares the row: retries
 * reuse those exact bytes instead of rendering a moving picture of the hub.
 * Only configured hosts contribute and the durable opening disposition decides
 * what is listed.
 */

/** Detail rows materialised before the rest is folded into `+N`. */
export const DIGEST_DETAIL_LIMIT = 40;
/** Conservative ceiling for the identifying fields of one line. */
const HOST_LIMIT = 40;
const TITLE_LIMIT = 120;

export type DigestDetail = {
  id: number;
  hostId: string;
  key: string;
  title: string;
  severity: string;
  /** Opening instant in epoch milliseconds: orders the lines and dates them. */
  at: number;
  /** True when the operator acknowledged the episode by any channel. */
  acknowledged?: boolean;
  /** Instant of the live silence in epoch milliseconds, or null. */
  snoozeUntil?: number | null;
};

export type DigestSnapshot = DigestRendered & {
  /** Digest episodes open at the snapshot instant. */
  openNow: number;
};

export type DigestSnapshotInput = {
  /** Session of the transaction that prepares the run. */
  client: Client;
  /** Hosts the runtime configuration actually knows, in display order. */
  hosts: readonly DigestHost[];
  /** Instant the snapshot was taken. */
  snapshotAt: Date;
};

export type DigestHost = { id: string; name: string };

export type DigestRenderInput = {
  openNow: number;
  details: readonly DigestDetail[];
  hosts: readonly DigestHost[];
  /** Latest reading of each host, for the share of its volumes. */
  metrics?: ReadonlyMap<string, Metrics>;
  snapshotAt: Date;
  /** UTF-16 ceiling; the provider limit unless a test exercises a narrow one. */
  limit?: number;
};

export type DigestRendered = {
  /** Plain text ready for the Telegram client; never empty. */
  text: string;
  /** Episodes with a line, in message order. */
  listed: number[];
  /** Episodes without a line; the `+N` figure. */
  omitted: number;
};

/**
 * Control, line-separator and bidi characters could impersonate another row.
 * The zero-width joiner stays so emoji sequences remain intact.
 */
const UNSAFE_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b\u200c\u200e\u200f\u2060-\u2069\ufeff]/g;

/** Collapses everything that could forge a line into one printable phrase. */
function clean(value: string): string {
  return value.replace(UNSAFE_CHARACTERS, " ").replace(/\s+/g, " ").trim();
}

/** Clips at a code point boundary so a surrogate pair is never split. */
function clip(value: string, limit: number): string {
  if (value.length <= limit) return value;
  let out = "";
  for (const character of value) {
    // One unit stays free for the ellipsis.
    if (out.length + character.length > limit - 1) break;
    out += character;
  }
  return `${out}…`;
}

function field(value: string, limit: number): string {
  return clip(clean(value), limit);
}

const DAY_MS = 86_400_000;
const WARNING_MARK = "🟡";
const CRITICAL_MARK = "🔴";

/** One episode: what is wrong, its figure, its age and what was done about it. */
function detailLine(
  detail: DigestDetail,
  host: string,
  input: DigestRenderInput,
): string {
  // Only the share of a volume moves slowly enough to still be true when read.
  const metrics = input.metrics?.get(detail.hostId);
  const volume = metrics && diskVolumes(metrics).get(detail.key);
  const parts = [
    volume
      ? `${field(volume.name, TITLE_LIMIT)} al ${Math.round(volume.share)} %`
      : field(titleWithoutHost(detail.title, host), TITLE_LIMIT),
  ];
  const days = Math.floor((input.snapshotAt.getTime() - detail.at) / DAY_MS);
  if (days > 0) parts.push(`desde hace ${days} ${days === 1 ? "día" : "días"}`);
  // Acknowledging or silencing does not change what the episode is (D-04).
  if (detail.acknowledged) parts.push("Visto");
  if (typeof detail.snoozeUntil === "number")
    parts.push(`Silenciado hasta ${madridClock(detail.snoozeUntil)}`);
  const mark = detail.severity === "critical" ? CRITICAL_MARK : WARNING_MARK;
  return `${mark} ${parts.join(" · ")}`;
}

/**
 * Renders what is pending, grouped by server. Lines are dropped from the end
 * until the exact `+N` fits, so the message never hides that there is more.
 */
export function renderDigestSnapshot(input: DigestRenderInput): DigestRendered {
  const limit = input.limit ?? TELEGRAM_TEXT_LIMIT;
  const groups = input.hosts.map(({ id, name }) => {
    const host = field(name.trim() ? name : id, HOST_LIMIT);
    return input.details
      .filter((detail) => detail.hostId === id)
      .sort((left, right) => left.at - right.at || left.id - right.id)
      .map((detail) => ({
        id: detail.id,
        host,
        hostId: id,
        text: detailLine(detail, host, input),
      }));
  });
  const candidates = groups.flat();
  const title = `☀️ ${input.openNow} ${input.openNow === 1 ? "cosa pendiente" : "cosas pendientes"}`;

  for (let kept = candidates.length; ; kept -= 1) {
    const lines = candidates.slice(0, kept);
    // The rows the bounded query never read fall in the same figure.
    const omitted = Math.max(0, input.openNow - kept);
    const parts = [title];
    lines.forEach((line, index) => {
      if (line.hostId !== lines[index - 1]?.hostId) parts.push("", line.host);
      parts.push(line.text);
    });
    if (omitted > 0) parts.push("", `+${omitted} más`);
    const text = parts.join("\n");
    if (text.length <= limit || kept === 0)
      return { text, listed: lines.map((line) => line.id), omitted };
  }
}

/**
 * Bold of a frozen digest: its title and the name of each server, which are the
 * first line and the ones after a blank. Only the text is stored, so the spans
 * are read back from it.
 */
export function digestEntities(text: string): TelegramEntity[] {
  const entities: TelegramEntity[] = [];
  let offset = 0;
  let heading = true;
  for (const line of text.split("\n")) {
    if (heading && line && !line.startsWith("+"))
      entities.push({ type: "bold", offset, length: line.length });
    heading = line === "";
    offset += line.length + 1;
  }
  return entities;
}

type DigestQueryRow = {
  openNow: number;
  detail: DigestDetail[];
};

/**
 * What is open and nobody was told about one by one, from one statement.
 *
 * `temperature` episodes never contribute: they are immediate criticals notified
 * at the moment.
 *
 * The set follows the durable opening disposition, not today's policy:
 * `incident-open` recorded as `channel=digest`, `status=suppressed` and
 * `reason=digest_pending`, or an opening or escalation a live silence withheld
 * (`status=suppressed`, `reason=snoozed`). D-01 keeps the latter visible: the
 * digest is the safety net when the individual notice never left. A later
 * escalada rewrites that row, so an episode that became an individual notice
 * stops being a digest line.
 *
 * The incident timestamps are stored by Drizzle as UTC wall-clock values, so
 * every comparison normalises them with `AT TIME ZONE 'UTC'`. The silence
 * deadline is already `timestamptz` and is compared as an instant.
 */
async function readSnapshot(
  input: DigestSnapshotInput,
): Promise<DigestQueryRow> {
  const { rows } = await input.client.query<DigestQueryRow>(
    `WITH pending AS MATERIALIZED (
       SELECT i.id,
              i."hostId" AS "hostId",
              i.key,
              i.title,
              i.severity,
              (extract(epoch FROM (i.at AT TIME ZONE 'UTC')) * 1000)::double precision AS at,
              (i."acknowledgedAt" IS NOT NULL) AS acknowledged,
              (extract(epoch FROM silence.until) * 1000)::double precision AS "snoozeUntil"
         FROM incidents i
         JOIN LATERAL (
           SELECT o.channel, o.status, o.result->>'reason' AS reason
             FROM notification_outbox o
            WHERE o."incidentId" = i.id AND o.kind = 'incident-open'
            ORDER BY o.id ASC
            LIMIT 1
         ) opening ON true
         LEFT JOIN LATERAL (
           SELECT s.until
             FROM incident_snoozes s
            WHERE s."hostId" = i."hostId"
              AND s.key = i.key
              AND s.until > $2::timestamptz
            LIMIT 1
         ) silence ON true
        WHERE i."hostId" = ANY($1::text[])
          AND (i."resolvedAt" IS NULL
            OR i."resolvedAt" AT TIME ZONE 'UTC' > $2::timestamptz)
          AND i.key <> 'temperature'
          AND opening.status = 'suppressed'
          AND (opening.reason = 'snoozed'
            OR (opening.channel = 'digest' AND opening.reason = 'digest_pending'))
     ),
     detail AS (
       SELECT * FROM pending
        ORDER BY array_position($1::text[], "hostId"), at, id
        LIMIT $3
     )
     SELECT (SELECT count(*)::int FROM pending) AS "openNow",
            COALESCE((SELECT json_agg(d) FROM detail d), '[]'::json) AS detail`,
    [
      input.hosts.map((host) => host.id),
      input.snapshotAt,
      DIGEST_DETAIL_LIMIT,
    ],
  );
  return rows[0];
}

/** Older readings than this say nothing about the volume now. */
const READING_MAX_AGE_MS = 3_600_000;

async function latestMetrics(
  input: DigestSnapshotInput,
): Promise<Map<string, Metrics>> {
  const { rows } = await input.client.query<{ hostId: string; data: Metrics }>(
    `SELECT h.id AS "hostId", s.data
       FROM unnest($1::text[]) AS h(id)
       JOIN LATERAL (
         SELECT data FROM samples
          WHERE "hostId" = h.id
            AND at AT TIME ZONE 'UTC' > $2::timestamptz
          ORDER BY at DESC
          LIMIT 1
       ) s ON true`,
    [
      input.hosts.map((host) => host.id),
      new Date(input.snapshotAt.getTime() - READING_MAX_AGE_MS),
    ],
  );
  return new Map(rows.map((row) => [row.hostId, row.data]));
}

/**
 * Renders the daily snapshot, or returns null when nothing is pending: a day
 * with nothing to do is a terminal state, never a message.
 */
export async function buildDigestSnapshot(
  input: DigestSnapshotInput,
): Promise<DigestSnapshot | null> {
  if (input.hosts.length === 0) return null;
  const { openNow, detail } = await readSnapshot(input);
  if (openNow === 0) return null;
  const rendered = renderDigestSnapshot({
    openNow,
    details: detail,
    hosts: input.hosts,
    metrics: await latestMetrics(input),
    snapshotAt: input.snapshotAt,
  });
  return { ...rendered, openNow };
}

/**
 * Absolute link to Avisos derived from the canonical origin the runtime already
 * validated. It carries no token: the browser still needs a session.
 */
export function digestAlertsUrl(betterAuthUrl: string): string {
  let base: URL;
  try {
    base = new URL(betterAuthUrl);
  } catch {
    throw new Error("BETTER_AUTH_URL no es una URL válida");
  }
  if (base.username || base.password || base.search || base.hash)
    throw new Error("BETTER_AUTH_URL no puede llevar credenciales ni consulta");
  if (base.protocol !== "https:" && base.protocol !== "http:")
    throw new Error("BETTER_AUTH_URL debe usar HTTP o HTTPS");
  return new URL(
    routeHref({ view: "alerts", tab: "status" }),
    base.origin,
  ).toString();
}
