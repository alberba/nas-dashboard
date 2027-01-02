import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, desc, eq, inArray, isNotNull, isNull, lt } from "drizzle-orm";
import { incidentHref, routeHref } from "../components/views/routes";
import type { RuntimeConfig } from "./runtime-config";
import { madridClock, madridDateOf, shortMadridDate } from "./madrid-day";
import * as schema from "./schema";
import {
  incidents,
  notificationOutbox,
  samples,
  telegramActionIntents,
  type NotificationOutcome,
} from "./schema";
import {
  deleteTelegramMessage,
  editTelegramMessage,
  sendTelegramMessage,
  sendTelegramReply,
  TELEGRAM_REQUEST_TIMEOUT_MS,
  type TelegramActionButton,
  type TelegramTransport,
} from "./telegram";
import {
  issueActionTokens,
  keyboardActions,
  renderActionRows,
  type KeyboardView,
} from "./telegram-keyboard";
import { activeSnooze, SNOOZE_SUPPRESSION_REASON } from "./incident-snooze";
import {
  handoffHref,
  handoffToken,
  expireDueIntents,
  hostActionsFor,
  INTENT_VERBS,
  liveIntentOf,
  type IntentActionId,
} from "./telegram-intents";
import {
  noticeIsSilent,
  notificationPolicy,
  RELAPSE_WINDOW_MS,
} from "./notification-policy";
import { takeRelapsedNotices } from "./incident-store";
import { renderWhyText, whyFacts } from "./incident-why";
import { deliverPush, type PushTransport } from "./push";

/** Session-level PostgreSQL advisory lock already used by the collector. */
export const COLLECTION_LOCK_KEY = 734921;
/** The HTTP request must finish well before its claim lease expires. */
export const CLAIM_LEASE_MS = 30_000;
export const CLAIM_REQUEST_TIMEOUT_MS = TELEGRAM_REQUEST_TIMEOUT_MS;
export const MAX_CONFIRMED_ATTEMPTS = 5;

export type DispatchAction =
  | "idle"
  | "sent"
  | "retry"
  | "failed"
  | "uncertain"
  | "suppressed"
  | "edited"
  | "superseded";

export type DispatchResult = {
  action: DispatchAction;
  jobId?: number;
  kind?: string;
  channel?: string;
  reason?: string;
  /** The request never left this machine. */
  unsent?: boolean;
};

export type DispatcherOptions = {
  /** Dedicated connection that owns the advisory lock. */
  client: Client;
  config: RuntimeConfig;
  now?: () => number;
  fetchImpl?: TelegramTransport;
  pushTransport?: PushTransport;
  /** Aborted on process shutdown or when the lock session is lost. */
  signal?: AbortSignal;
  requestTimeoutMs?: number;
  leaseMs?: number;
  maxAttempts?: number;
  claimToken?: () => string;
};

export class CollectionLockLost extends Error {
  constructor() {
    super("Se perdió el lock de recolección");
    this.name = "CollectionLockLost";
  }
}

class ClaimLostError extends Error {
  constructor() {
    super("La reclamación ya no es válida");
    this.name = "ClaimLostError";
  }
}

export async function acquireCollectionLock(client: Client): Promise<boolean> {
  const { rows } = await client.query<{ ok: boolean }>(
    "SELECT pg_try_advisory_lock($1) AS ok",
    [COLLECTION_LOCK_KEY],
  );
  return rows[0]?.ok === true;
}

export async function releaseCollectionLock(client: Client): Promise<void> {
  await client.query("SELECT pg_advisory_unlock($1)", [COLLECTION_LOCK_KEY]);
}

/**
 * Checks the current backend actually owns the session advisory lock. A dead
 * or replaced session must never claim or start a provider request.
 */
export async function holdsCollectionLock(client: Client): Promise<boolean> {
  const { rows } = await client.query<{ held: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks
       WHERE locktype = 'advisory' AND pid = pg_backend_pid()
         AND classid = 0 AND objid = $1 AND granted
     ) AS held`,
    [COLLECTION_LOCK_KEY],
  );
  return rows[0]?.held === true;
}

function workerDb(client: Client) {
  return drizzle(client, { schema });
}

/** Row key of the single durable Telegram pause shared by every delivery. */
export const TELEGRAM_COOLDOWN_CHANNEL = "telegram";

/**
 * Extends the shared Telegram pause to at least `until`. Called on every
 * confirmed 429 so a row inserted after the response can never start a request
 * before the provider allows it, and so the pause survives a restart.
 */
export async function beginTelegramCooldown(
  client: Client,
  until: number,
  reason: string,
  now: number,
): Promise<void> {
  await client.query(
    `INSERT INTO telegram_cooldown (channel, "until", reason, "updatedAt")
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (channel) DO UPDATE
       SET "until" = GREATEST(telegram_cooldown."until", EXCLUDED."until"),
           reason = EXCLUDED.reason,
           "updatedAt" = EXCLUDED."updatedAt"`,
    [
      TELEGRAM_COOLDOWN_CHANNEL,
      new Date(until),
      reason,
      new Date(now),
    ],
  );
}

/** Stable per-episode label shared with the service worker and 02-05. */
export function incidentTag(hostId: string, incidentId: number): string {
  return `hub:incident:${hostId}:${incidentId}`;
}

function openKey(incidentId: number) {
  return `incident:${incidentId}:open`;
}

function editKey(incidentId: number, seq: number) {
  return `incident:${incidentId}:edit:${seq}`;
}

function outcome(
  state: NotificationOutcome["state"],
  reason: string | null,
  at: number,
): NotificationOutcome {
  return { state, reason, at: new Date(at).toISOString() };
}

function boundedBackoffMs(attempts: number): number {
  return Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 300_000);
}

/**
 * Wait before repeating a request that never left this machine. It grows with
 * the time already waited instead of with `attempts`, which only counts
 * requests the provider may have seen.
 */
export function unsentBackoffMs(waitedMs: number): number {
  return Math.min(Math.max(waitedMs, 5_000), 60_000);
}

type Job = typeof notificationOutbox.$inferSelect;

/** Backoff or provider delay of a confirmed 429, in milliseconds. */
function telegramDelayMs(attempts: number, retryAfterMs: number | null): number {
  return retryAfterMs && retryAfterMs > 0
    ? retryAfterMs
    : boundedBackoffMs(attempts);
}

/**
 * Starts the shared pause at the reception instant of a confirmed 429 and
 * returns its end. It is written before the job's own reschedule, so a crash in
 * between pauses every Telegram delivery instead of letting a new row slip
 * through.
 */
async function pauseTelegram(
  context: DispatcherContext,
  attempts: number,
  retryAfterMs: number | null,
): Promise<number> {
  // Read now: `context.now` precedes a request that may have taken seconds.
  const now = (context.options.now ?? Date.now)();
  const until = now + telegramDelayMs(attempts, retryAfterMs);
  await beginTelegramCooldown(context.client, until, "rate_limited", now);
  return until;
}

/**
 * Resolves leases left behind by a dead owner. A lease that expired before the
 * attempt mark is safe to claim again; a lease that expired after it is an
 * uncertain initial delivery, never a resend (D-01).
 */
export async function recoverOutbox(
  client: Client,
  now: number,
  maxAttempts = MAX_CONFIRMED_ATTEMPTS,
): Promise<void> {
  const at = new Date(now);
  const iso = at.toISOString();
  await client.query(
    `UPDATE notification_outbox
        SET status = 'uncertain',
            "claimToken" = NULL,
            "leaseUntil" = NULL,
            "updatedAt" = $1,
            result = jsonb_build_object(
              'state', 'uncertain',
              'reason', 'lease_expired_after_attempt',
              'at', $2::text
            )
      WHERE status = 'claimed'
        AND "attemptStartedAt" IS NOT NULL
        AND kind NOT IN ('incident-edit', 'incident-delete')
        AND ("leaseUntil" IS NULL OR "leaseUntil" <= $1)`,
    [at, iso],
  );
  await client.query(
    `UPDATE notification_outbox
        SET status = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'pending' END,
            "editResult" = jsonb_build_object(
              'state', CASE WHEN attempts >= $3 THEN 'failed' ELSE 'uncertain' END,
              'reason', CASE WHEN attempts >= $3 THEN 'edit_retry_exhausted' ELSE 'lease_expired_edit' END,
              'at', $2::text
            ),
            "attemptStartedAt" = NULL,
            "claimToken" = NULL,
            "leaseUntil" = NULL,
            "updatedAt" = $1,
            "nextAttemptAt" = CASE WHEN attempts >= $3 THEN "nextAttemptAt" ELSE $1 END
      WHERE status = 'claimed'
        AND "attemptStartedAt" IS NOT NULL
        AND kind IN ('incident-edit', 'incident-delete')
        AND ("leaseUntil" IS NULL OR "leaseUntil" <= $1)`,
    [at, iso, maxAttempts],
  );
  await client.query(
    `UPDATE notification_outbox
        SET status = 'pending',
            "claimToken" = NULL,
            "leaseUntil" = NULL,
            "updatedAt" = $1
      WHERE status = 'claimed'
        AND "attemptStartedAt" IS NULL
        AND ("leaseUntil" IS NULL OR "leaseUntil" <= $1)`,
    [at],
  );
}

/** Claims one due delivery job with a fresh token and lease. */
export async function claimOutboxJob(
  client: Client,
  token: string,
  now: number,
  leaseMs = CLAIM_LEASE_MS,
): Promise<Job | null> {
  const at = new Date(now);
  const lease = new Date(now + leaseMs);
  const { rows } = await client.query<{ id: number }>(
    `WITH candidate AS (
       SELECT id FROM notification_outbox
        WHERE status IN ('pending', 'claimed')
          AND "attemptStartedAt" IS NULL
          AND "nextAttemptAt" <= $1
          AND ("leaseUntil" IS NULL OR "leaseUntil" <= $1)
          AND kind IN ('incident-open', 'incident-edit', 'incident-delete', 'incident-why', 'incident-push', 'push-test')
          AND (
            channel <> 'telegram' OR NOT EXISTS (
              SELECT 1 FROM telegram_cooldown c WHERE c."until" > $1
            )
          )
        ORDER BY "nextAttemptAt" ASC, id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
     UPDATE notification_outbox AS o
        SET status = 'claimed',
            "claimToken" = $2,
            "leaseUntil" = $3,
            "updatedAt" = $1
       FROM candidate
      WHERE o.id = candidate.id
      RETURNING o.id`,
    [at, token, lease],
  );
  if (!rows[0]) return null;
  const db = workerDb(client);
  const [job] = await db
    .select()
    .from(notificationOutbox)
    .where(eq(notificationOutbox.id, rows[0].id))
    .limit(1);
  return job ?? null;
}

/**
 * Marks the durable start of the request before any network call. The update
 * is conditional on the current token and a live lease; a false result means
 * the dispatcher must not contact the provider.
 */
export async function beginOutboxAttempt(
  client: Client,
  id: number,
  token: string,
  now: number,
): Promise<number | null> {
  const at = new Date(now);
  const { rows } = await client.query<{ attempts: number }>(
    `UPDATE notification_outbox
        SET "attemptStartedAt" = $3,
            attempts = attempts + 1,
            "updatedAt" = $3
      WHERE id = $1
        AND "claimToken" = $2
        AND status = 'claimed'
        AND "attemptStartedAt" IS NULL
        AND ("leaseUntil" IS NULL OR "leaseUntil" > $3)
        AND (
          channel <> 'telegram' OR NOT EXISTS (
            SELECT 1 FROM telegram_cooldown c WHERE c."until" > $3
          )
        )
      RETURNING attempts`,
    [id, token, at],
  );
  return rows[0]?.attempts ?? null;
}

type DispatcherContext = {
  client: Client;
  config: RuntimeConfig;
  token: string;
  now: number;
  options: DispatcherOptions;
};

async function loadIncident(
  db: ReturnType<typeof workerDb>,
  id: number,
): Promise<typeof incidents.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(incidents)
    .where(eq(incidents.id, id))
    .limit(1);
  return row ?? null;
}

/** Past this many relapses the exact figure says nothing new. */
const MAX_COUNTED_EPISODES = 100;

type Relapse = { count: number; since: Date };

/**
 * Run of episodes of the same condition that ends in this one without a gap as
 * long as the relapse window. Null for a condition that fails once.
 */
async function relapseOf(
  db: ReturnType<typeof workerDb>,
  incident: typeof incidents.$inferSelect,
): Promise<Relapse | null> {
  const rows = await db
    .select({ at: incidents.at, resolvedAt: incidents.resolvedAt })
    .from(incidents)
    .where(
      and(
        eq(incidents.hostId, incident.hostId),
        eq(incidents.key, incident.key),
        lt(incidents.id, incident.id),
      ),
    )
    .orderBy(desc(incidents.id))
    .limit(MAX_COUNTED_EPISODES - 1);
  let count = 1;
  let since = incident.at;
  for (const row of rows) {
    if (
      !row.resolvedAt ||
      since.getTime() - row.resolvedAt.getTime() >= RELAPSE_WINDOW_MS
    )
      break;
    count += 1;
    since = row.at;
  }
  return count > 1 ? { count, since } : null;
}

function relapseLines(
  incident: typeof incidents.$inferSelect,
  relapse: Relapse | null,
): string[] {
  if (!relapse) return [];
  const times =
    relapse.count < MAX_COUNTED_EPISODES
      ? `${relapse.count}.ª vez`
      : `Más de ${MAX_COUNTED_EPISODES - 1} veces`;
  const day = madridDateOf(relapse.since);
  const since =
    day === madridDateOf(incident.at)
      ? `las ${madridClock(relapse.since)}`
      : `el ${shortMadridDate(relapse.since)} a las ${madridClock(relapse.since)}`;
  return [`${times} desde ${since}`];
}

function openingText(
  incident: typeof incidents.$inferSelect,
  relapse: Relapse | null,
): string {
  const lines = [incident.title];
  if (incident.detail) lines.push(incident.detail);
  lines.push(...relapseLines(incident, relapse));
  if (incident.key === "stack-unit-failed")
    lines.push(...stackIncidentTimes(incident));
  lines.push(`${incident.hostId} · ${incident.severity}`);
  return lines.join("\n");
}

function stackIncidentTimes(incident: typeof incidents.$inferSelect): string[] {
  const { at, resolvedAt } = incident;
  const lines = [`Detectado · ${madridDateOf(at)} ${madridClock(at)} (Madrid)`];
  if (resolvedAt)
    lines.push(`Resuelto · ${madridDateOf(resolvedAt)} ${madridClock(resolvedAt)} (Madrid)`);
  return lines;
}

async function suppressJob(
  context: DispatcherContext,
  job: Job,
  reason: string,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const [updated] = await db
    .update(notificationOutbox)
    .set({
      status: "suppressed",
      result: outcome("suppressed", reason, context.now),
      claimToken: null,
      leaseUntil: null,
      updatedAt: new Date(context.now),
    })
    .where(
      and(
        eq(notificationOutbox.id, job.id),
        eq(notificationOutbox.claimToken, context.token),
      ),
    )
    .returning({ id: notificationOutbox.id });
  if (!updated) return { action: "idle", jobId: job.id, reason: "claim_lost" };
  return {
    action: "suppressed",
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
    reason,
  };
}

async function recordTelegramSent(
  context: DispatcherContext,
  job: Job,
  chatId: string,
  messageId: string,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(notificationOutbox)
      .set({
        status: "sent",
        chatId,
        messageId,
        result: outcome("sent", null, context.now),
        claimToken: null,
        leaseUntil: null,
        updatedAt: new Date(context.now),
      })
      .where(
        and(
          eq(notificationOutbox.id, job.id),
          eq(notificationOutbox.claimToken, context.token),
        ),
      )
      .returning({ id: notificationOutbox.id });
    if (!updated) throw new ClaimLostError();

    const [incident] = await tx
      .select()
      .from(incidents)
      .where(eq(incidents.id, job.incidentId!))
      .limit(1)
      // Serialize with a closure or severity change: only this side locks the
      // incident row, so the closer never waits on a confirmation lock.
      .for("update");
    if (!incident) return;
    // The new notice is in the chat: the ones it repeats can leave it.
    for (const notice of await takeRelapsedNotices(tx, incident))
      await tx
        .insert(notificationOutbox)
        .values({
          key: `message:${notice.chatId}:${notice.messageId}:delete`,
          incidentId: incident.id,
          kind: "incident-delete",
          channel: "telegram",
          status: "pending",
          revision: incident.seq,
          chatId: notice.chatId,
          messageId: notice.messageId,
        })
        .onConflictDoNothing();
    if (incident.seq <= job.revision) return;
    // The episode changed while the opening was in flight: confirm the message
    // and immediately schedule its final edit for the current seq (D-06).
    await tx
      .insert(notificationOutbox)
      .values({
        key: editKey(incident.id, incident.seq),
        incidentId: incident.id,
        kind: "incident-edit",
        channel: "telegram",
        status: "pending",
        revision: incident.seq,
        chatId,
        messageId,
      })
      .onConflictDoNothing();
  });
  return { action: "sent", jobId: job.id, kind: job.kind, channel: job.channel };
}

async function recordTelegramRetry(
  context: DispatcherContext,
  job: Job,
  attempts: number,
  retryAfterMs: number | null,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const nextAttemptAt = new Date(
    await pauseTelegram(context, attempts, retryAfterMs),
  );
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(notificationOutbox)
      .set({
        status: "pending",
        nextAttemptAt,
        result: outcome("failed", "rate_limited", context.now),
        claimToken: null,
        leaseUntil: null,
        attemptStartedAt: null,
        updatedAt: new Date(context.now),
      })
      .where(
        and(
          eq(notificationOutbox.id, job.id),
          eq(notificationOutbox.claimToken, context.token),
        ),
      )
      .returning({ id: notificationOutbox.id });
    if (!updated) throw new ClaimLostError();
    // A shared durable cooldown for this bot/chat: no other Telegram job starts
    // before the provider's retry_after, even after a restart.
    await tx
      .update(notificationOutbox)
      .set({ nextAttemptAt, updatedAt: new Date(context.now) })
      .where(
        and(
          eq(notificationOutbox.channel, "telegram"),
          inArray(notificationOutbox.status, ["pending", "claimed"]),
          isNull(notificationOutbox.attemptStartedAt),
          lt(notificationOutbox.nextAttemptAt, nextAttemptAt),
        ),
      );
  });
  return {
    action: "retry",
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
    reason: "rate_limited",
  };
}

/**
 * Returns a job whose request never left this machine to the queue, without
 * spending its attempt budget. The next claim reads the episode and its silence
 * again, so a closed or silenced incident is suppressed instead of sent.
 */
async function recordTelegramUnsent(
  context: DispatcherContext,
  job: Job,
  attempts: number,
  reason: string,
): Promise<DispatchResult> {
  // Read after the request: a slow DNS failure must not make the row due again
  // at once and keep the drain away from the collection.
  const now = (context.options.now ?? Date.now)();
  const db = workerDb(context.client);
  const [updated] = await db
    .update(notificationOutbox)
    .set({
      status: "pending",
      attempts: attempts - 1,
      nextAttemptAt: new Date(
        now + unsentBackoffMs(now - job.createdAt.getTime()),
      ),
      // An edit keeps its own result, like every other outcome of an edit.
      [job.kind === "incident-edit" ? "editResult" : "result"]: outcome(
        "failed",
        reason,
        now,
      ),
      claimToken: null,
      leaseUntil: null,
      attemptStartedAt: null,
      updatedAt: new Date(now),
    })
    .where(
      and(
        eq(notificationOutbox.id, job.id),
        eq(notificationOutbox.claimToken, context.token),
      ),
    )
    .returning({ id: notificationOutbox.id });
  if (!updated) return { action: "idle", jobId: job.id, reason: "claim_lost" };
  return {
    action: "retry",
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
    reason,
    unsent: true,
  };
}

/**
 * A confirmed rejection is terminal for the initial notice. A critical
 * episode gets exactly one push fallback, written in the same transaction.
 */
async function recordPermanentFailure(
  context: DispatcherContext,
  job: Job,
  reason: string,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(notificationOutbox)
      .set({
        status: "failed",
        result: outcome("failed", reason, context.now),
        claimToken: null,
        leaseUntil: null,
        updatedAt: new Date(context.now),
      })
      .where(
        and(
          eq(notificationOutbox.id, job.id),
          eq(notificationOutbox.claimToken, context.token),
        ),
      )
      .returning({ id: notificationOutbox.id });
    if (!updated) throw new ClaimLostError();
    if (job.kind !== "incident-open" || !job.incidentId) return;
    const [incident] = await tx
      .select()
      .from(incidents)
      .where(eq(incidents.id, job.incidentId))
      .limit(1);
    if (!incident || incident.severity !== "critical" || incident.resolvedAt)
      return;
    await tx
      .insert(notificationOutbox)
      .values({
        key: `incident:${incident.id}:push`,
        incidentId: incident.id,
        kind: "incident-push",
        channel: "push",
        status: "pending",
        revision: incident.seq,
      })
      .onConflictDoNothing();
  });
  return {
    action: "failed",
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
    reason,
  };
}

async function recordTelegramUncertain(
  context: DispatcherContext,
  job: Job,
  reason: string,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const [updated] = await db
    .update(notificationOutbox)
    .set({
      status: "uncertain",
      result: outcome("uncertain", reason, context.now),
      claimToken: null,
      leaseUntil: null,
      updatedAt: new Date(context.now),
    })
    .where(
      and(
        eq(notificationOutbox.id, job.id),
        eq(notificationOutbox.claimToken, context.token),
      ),
    )
    .returning({ id: notificationOutbox.id });
  if (!updated) return { action: "idle", jobId: job.id, reason: "claim_lost" };
  return {
    action: "uncertain",
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
    reason,
  };
}

/**
 * The action keyboard of a notice as a pure function of the database state: the
 * view stored on the opening row, the live intent and the episode itself. Every
 * render rebuilds it, so no edit can resurrect a control the state no longer
 * allows (D-05, D-06, D-07).
 */
async function composeActionRows(
  context: DispatcherContext,
  input: {
    incident: typeof incidents.$inferSelect;
    chatId: string;
    snoozed: boolean;
    view: KeyboardView;
    intent: typeof telegramActionIntents.$inferSelect | null;
  },
): Promise<TelegramActionButton[][]> {
  const { incident, intent } = input;
  const issued = await issueActionTokens(workerDb(context.client), {
    incidentId: incident.id,
    chatId: input.chatId,
    actions: keyboardActions({
      resolved: incident.resolvedAt !== null,
      acknowledged: incident.acknowledgedAt !== null,
      snoozed: input.snoozed,
      offered: hostActionsFor(incident.key),
      view: input.view,
      liveIntent: intent !== null,
    }),
    now: context.now,
  });
  return renderActionRows(issued, {
    confirm: intent
      ? {
          text: `Confirmar en el hub: ${INTENT_VERBS[intent.action as IntentActionId]} ${intent.target}`,
          url: handoffHref(
            context.config.betterAuthUrl,
            incident.hostId,
            incident.id,
            handoffToken(context.config.betterAuthSecret, intent.id),
          ),
        }
      : undefined,
  });
}

async function dispatchTelegramOpening(
  context: DispatcherContext,
  job: Job,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const incident = job.incidentId
    ? await loadIncident(db, job.incidentId)
    : null;
  if (!incident)
    return recordPermanentFailure(context, job, "incident_missing");
  // A closing observation before the attempt mark cancels the opening.
  if (incident.resolvedAt) return suppressJob(context, job, "resolved_before_send");
  const telegram = context.config.telegram;
  if (!telegram) return suppressJob(context, job, "telegram_disabled");
  if (!(await holdsCollectionLock(context.client)))
    throw new CollectionLockLost();
  // Read right before the attempt mark: a silence set after the claim still
  // withholds the request (D-01), and nothing is re-sent when it expires.
  const snoozed = await activeSnooze(
    workerDb(context.client),
    incident.hostId,
    incident.key,
    new Date(context.now),
  );
  if (snoozed) return suppressJob(context, job, SNOOZE_SUPPRESSION_REASON);

  const relapse = await relapseOf(db, incident);
  // Tokens are rendered with the notice: a failed send only leaves harmless
  // unused rows, never a button that outlived its message.
  const actionRows = await composeActionRows(context, {
    incident,
    chatId: telegram.chatId,
    snoozed: false,
    view: "normal",
    intent: null,
  });

  const attempts = await beginOutboxAttempt(
    context.client,
    job.id,
    context.token,
    context.now,
  );
  if (attempts === null)
    return { action: "idle", jobId: job.id, reason: "claim_lost" };

  const result = await sendTelegramMessage(
    {
      chatId: telegram.chatId,
      text: openingText(incident, relapse),
      silent: noticeIsSilent(incident.key, context.now),
      buttonUrl: incidentHref(
        context.config.betterAuthUrl,
        incident.hostId,
        incident.id,
      ),
      actionRows,
    },
    {
      botToken: telegram.botToken,
      fetchImpl: context.options.fetchImpl,
      signal: context.options.signal,
      timeoutMs:
        context.options.requestTimeoutMs ?? CLAIM_REQUEST_TIMEOUT_MS,
    },
  );

  switch (result.state) {
    case "sent":
      return recordTelegramSent(context, job, result.chatId, result.messageId);
    case "retry":
      if (attempts >= (context.options.maxAttempts ?? MAX_CONFIRMED_ATTEMPTS)) {
        // The confirmed 429 still owns the bot's shared pause, even though this
        // opening has exhausted its own budget.
        await pauseTelegram(context, attempts, result.retryAfterMs);
        return recordPermanentFailure(
          context,
          job,
          "retry_budget_exhausted",
        );
      }
      return recordTelegramRetry(
        context,
        job,
        attempts,
        result.retryAfterMs,
      );
    case "rejected":
      return recordPermanentFailure(context, job, result.reason);
    case "unsent":
      return recordTelegramUnsent(context, job, attempts, result.reason);
    case "uncertain":
      return recordTelegramUncertain(context, job, result.reason);
  }
}

/**
 * Marks the explanation `sent` without rewriting `chatId` or `messageId`: those
 * still point at the quoted notice, and no edit of it is scheduled.
 */
async function recordReplySent(
  context: DispatcherContext,
  job: Job,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const [updated] = await db
    .update(notificationOutbox)
    .set({
      status: "sent",
      result: outcome("sent", null, context.now),
      claimToken: null,
      leaseUntil: null,
      updatedAt: new Date(context.now),
    })
    .where(
      and(
        eq(notificationOutbox.id, job.id),
        eq(notificationOutbox.claimToken, context.token),
      ),
    )
    .returning({ id: notificationOutbox.id });
  if (!updated) return { action: "idle", jobId: job.id, reason: "claim_lost" };
  return { action: "sent", jobId: job.id, kind: job.kind, channel: job.channel };
}

/**
 * Sends the explanation as a silent reply to the notice. The text is built at
 * send time from the current state, so an escalation or a closure is always
 * reflected (D-07, D-08). A live silence never withholds it: the operator asked
 * for it, and the reply itself does not notify. A resolved episode is still
 * explained (D-10).
 */
async function dispatchWhy(
  context: DispatcherContext,
  job: Job,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const incident = job.incidentId
    ? await loadIncident(db, job.incidentId)
    : null;
  if (!incident)
    return recordPermanentFailure(context, job, "incident_missing");
  if (!job.chatId || !job.messageId)
    return recordPermanentFailure(context, job, "message_unavailable");
  const telegram = context.config.telegram;
  if (!telegram) return suppressJob(context, job, "telegram_disabled");
  if (!(await holdsCollectionLock(context.client)))
    throw new CollectionLockLost();

  const attempts = await beginOutboxAttempt(
    context.client,
    job.id,
    context.token,
    context.now,
  );
  if (attempts === null)
    return { action: "idle", jobId: job.id, reason: "claim_lost" };

  const at = new Date(context.now);
  const [opening] = await db
    .select({ channel: notificationOutbox.channel })
    .from(notificationOutbox)
    .where(eq(notificationOutbox.key, openKey(incident.id)))
    .limit(1);
  const snoozed = await activeSnooze(db, incident.hostId, incident.key, at);
  const policy = notificationPolicy(
    incident.key,
    incident.severity === "critical" ? "critical" : "warning",
    { pushWarnings: context.config.pushWarnings },
  );
  const [latest] = await db
    .select({ data: samples.data })
    .from(samples)
    .where(eq(samples.hostId, incident.hostId))
    .orderBy(desc(samples.at))
    .limit(1);
  const text = renderWhyText(
    whyFacts({
      incident,
      opening: opening ?? null,
      policy,
      snoozed,
      metrics: latest?.data ?? null,
    }),
  );

  const result = await sendTelegramReply(
    {
      chatId: job.chatId,
      replyToMessageId: job.messageId,
      text,
    },
    {
      botToken: telegram.botToken,
      fetchImpl: context.options.fetchImpl,
      signal: context.options.signal,
      timeoutMs:
        context.options.requestTimeoutMs ?? CLAIM_REQUEST_TIMEOUT_MS,
    },
  );

  switch (result.state) {
    case "sent":
      return recordReplySent(context, job);
    case "retry":
      if (attempts >= (context.options.maxAttempts ?? MAX_CONFIRMED_ATTEMPTS)) {
        await pauseTelegram(context, attempts, result.retryAfterMs);
        return recordPermanentFailure(
          context,
          job,
          "retry_budget_exhausted",
        );
      }
      return recordTelegramRetry(
        context,
        job,
        attempts,
        result.retryAfterMs,
      );
    case "rejected":
      // Not an opening, so a rejection creates no push fallback.
      return recordPermanentFailure(context, job, result.reason);
    case "unsent":
      return recordTelegramUnsent(context, job, attempts, result.reason);
    case "uncertain":
      // An explanation whose confirmation was lost is never sent again.
      return recordTelegramUncertain(context, job, result.reason);
  }
}

async function markEditSuperseded(
  context: DispatcherContext,
  job: Job,
  reason = "superseded_by_later_seq",
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const [updated] = await db
    .update(notificationOutbox)
    .set({
      status: "superseded",
      editResult: outcome("suppressed", reason, context.now),
      claimToken: null,
      leaseUntil: null,
      updatedAt: new Date(context.now),
    })
    .where(
      and(
        eq(notificationOutbox.id, job.id),
        eq(notificationOutbox.claimToken, context.token),
      ),
    )
    .returning({ id: notificationOutbox.id });
  if (!updated) return { action: "idle", jobId: job.id, reason: "claim_lost" };
  return {
    action: "superseded",
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
    reason,
  };
}

async function recordEditFailure(
  context: DispatcherContext,
  job: Job,
  reason: string,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const [updated] = await db
    .update(notificationOutbox)
    .set({
      status: "failed",
      editResult: outcome("failed", reason, context.now),
      claimToken: null,
      leaseUntil: null,
      updatedAt: new Date(context.now),
    })
    .where(
      and(
        eq(notificationOutbox.id, job.id),
        eq(notificationOutbox.claimToken, context.token),
      ),
    )
    .returning({ id: notificationOutbox.id });
  if (!updated) return { action: "idle", jobId: job.id, reason: "claim_lost" };
  return {
    action: "failed",
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
    reason,
  };
}

async function recordEditRetry(
  context: DispatcherContext,
  job: Job,
  attempts: number,
  reason: string,
  retryAfterMs: number | null,
): Promise<DispatchResult> {
  // Only a confirmed 429 pauses the whole bot; an ambiguous edit keeps its
  // bounded backoff and never borrows a deadline it did not receive.
  const nextAttemptAt =
    reason === "rate_limited"
      ? await pauseTelegram(context, attempts, retryAfterMs)
      : context.now + boundedBackoffMs(attempts);
  if (attempts >= (context.options.maxAttempts ?? MAX_CONFIRMED_ATTEMPTS))
    return recordEditFailure(context, job, "edit_retry_exhausted");
  const db = workerDb(context.client);
  const [updated] = await db
    .update(notificationOutbox)
    .set({
      status: "pending",
      nextAttemptAt: new Date(nextAttemptAt),
      editResult: outcome("uncertain", reason, context.now),
      claimToken: null,
      leaseUntil: null,
      attemptStartedAt: null,
      updatedAt: new Date(context.now),
    })
    .where(
      and(
        eq(notificationOutbox.id, job.id),
        eq(notificationOutbox.claimToken, context.token),
      ),
    )
    .returning({ id: notificationOutbox.id });
  if (!updated) return { action: "idle", jobId: job.id, reason: "claim_lost" };
  return {
    action: "retry",
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
    reason,
  };
}

async function recordEditSent(
  context: DispatcherContext,
  job: Job,
  chatId: string,
  messageId: string,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const [updated] = await db
    .update(notificationOutbox)
    .set({
      status: "sent",
      chatId,
      messageId,
      editResult: outcome("sent", null, context.now),
      claimToken: null,
      leaseUntil: null,
      updatedAt: new Date(context.now),
    })
    .where(
      and(
        eq(notificationOutbox.id, job.id),
        eq(notificationOutbox.claimToken, context.token),
      ),
    )
    .returning({ id: notificationOutbox.id });
  if (!updated) return { action: "idle", jobId: job.id, reason: "claim_lost" };
  return {
    action: "edited",
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
  };
}

/**
 * Past tense of each action for the result line. Keyed by the closed action set,
 * so adding an action stops compiling until its wording exists. A reboot is only
 * requested here: the confirmation that the host came back is read in the hub (A8).
 */
const INTENT_DONE: Record<IntentActionId, string> = {
  start: "Arrancado",
  restart: "Reiniciado",
  reboot: "Reinicio solicitado de",
  "backup-now": "Copia lanzada en",
  "deploy-now": "Despliegue lanzado en",
};

type IntentResult = Pick<
  typeof telegramActionIntents.$inferSelect,
  "action" | "target" | "status" | "finishedAt"
>;

/** The last intent of the notice that reached a terminal outcome, if any. */
async function latestIntentResult(
  database: ReturnType<typeof workerDb>,
  incidentId: number,
): Promise<IntentResult | null> {
  const [result] = await database
    .select({
      action: telegramActionIntents.action,
      target: telegramActionIntents.target,
      status: telegramActionIntents.status,
      finishedAt: telegramActionIntents.finishedAt,
    })
    .from(telegramActionIntents)
    .where(
      and(
        eq(telegramActionIntents.incidentId, incidentId),
        inArray(telegramActionIntents.status, ["executed", "failed", "uncertain"]),
        isNotNull(telegramActionIntents.finishedAt),
      ),
    )
    .orderBy(desc(telegramActionIntents.finishedAt))
    .limit(1);
  return result ?? null;
}

function resultLine(result: IntentResult): string {
  const action = result.action as IntentActionId;
  const at = madridClock(result.finishedAt ?? new Date());
  if (result.status === "executed")
    return `${INTENT_DONE[action]} ${result.target} · ${at}`;
  const verb = `${INTENT_VERBS[action]} ${result.target}`;
  return result.status === "failed"
    ? `Falló: ${verb} · ${at}`
    : `Sin confirmar: ${verb} · ${at}`;
}

function editText(
  incident: typeof incidents.$inferSelect,
  snoozed: { until: Date } | null,
  result: IntentResult | null,
  relapse: Relapse | null,
): string {
  const lines = [incident.title];
  if (incident.detail) lines.push(incident.detail);
  lines.push(...relapseLines(incident, relapse));
  if (incident.key === "stack-unit-failed")
    lines.push(...stackIncidentTimes(incident));
  // Only an open, acknowledged episode shows the moment it was read; a
  // resolved notice carries its closure state instead.
  if (!incident.resolvedAt && incident.acknowledgedAt)
    lines.push(`Reconocida ${madridClock(incident.acknowledgedAt)}`);
  // A live silence keeps interrupting nothing, so the notice says until when.
  if (!incident.resolvedAt && snoozed)
    lines.push(`Silenciada hasta ${madridClock(snoozed.until)}`);
  // Acting never acknowledges: the outcome is a line, not a state change.
  if (result) lines.push(resultLine(result));
  lines.push(
    `${incident.hostId} · ${incident.severity}${
      incident.resolvedAt ? " · resuelta" : ""
    }`,
  );
  return lines.join("\n");
}

/**
 * Edits the confirmed original message. Pending changes for the same episode
 * coalesce on the highest seq so a stale revision never overwrites a newer
 * one; the initial delivery revision and its result stay untouched (D-06).
 */
async function dispatchEdit(
  context: DispatcherContext,
  job: Job,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const incident = job.incidentId
    ? await loadIncident(db, job.incidentId)
    : null;
  if (!incident) return recordEditFailure(context, job, "incident_missing");
  const [original] = await db
    .select()
    .from(notificationOutbox)
    .where(eq(notificationOutbox.key, openKey(incident.id)))
    .limit(1);
  if (!original || original.status === "uncertain")
    return recordEditFailure(context, job, "initial_uncertain");
  if (
    original.status !== "sent" ||
    original.channel !== "telegram" ||
    !original.chatId ||
    !original.messageId
  )
    return recordEditFailure(context, job, "message_unavailable");

  const latestRevision = async () => {
    const [latest] = await db
      .select({ revision: notificationOutbox.revision })
      .from(notificationOutbox)
      .where(
        and(
          eq(notificationOutbox.incidentId, incident.id),
          eq(notificationOutbox.kind, "incident-edit"),
          inArray(notificationOutbox.status, ["pending", "claimed"]),
        ),
      )
      .orderBy(desc(notificationOutbox.revision))
      .limit(1);
    return latest?.revision ?? job.revision;
  };
  if (job.revision < (await latestRevision()))
    return markEditSuperseded(context, job);
  const telegram = context.config.telegram;
  if (!telegram) return recordEditFailure(context, job, "telegram_disabled");
  if (!(await holdsCollectionLock(context.client)))
    throw new CollectionLockLost();

  // An edit never asks for a new silence, but it must offer its removal while
  // one lasts (D-13); edits themselves are never withheld (D-01).
  const snoozed = await activeSnooze(
    workerDb(context.client),
    incident.hostId,
    incident.key,
    new Date(context.now),
  );
  // A lapsed intent is closed here, so this render and any other never show its
  // link; the `:expire` row only guarantees that some render happens (D-09).
  await expireDueIntents(workerDb(context.client), incident.id, context.now);
  // A live intent adds the confirmation link; its token is recomputed from the
  // intent id, so no render ever writes it anywhere (D-08, D-00b).
  const intent = await liveIntentOf(
    workerDb(context.client),
    incident.id,
    context.now,
  );
  const outcome = await latestIntentResult(workerDb(context.client), incident.id);
  const relapse = await relapseOf(db, incident);
  const actionRows = await composeActionRows(context, {
    incident,
    chatId: original.chatId,
    snoozed: snoozed !== null,
    view: original.keyboardView === "actions" ? "actions" : "normal",
    intent,
  });

  const attempts = await beginOutboxAttempt(
    context.client,
    job.id,
    context.token,
    context.now,
  );
  if (attempts === null)
    return { action: "idle", jobId: job.id, reason: "claim_lost" };
  // A newer change may have arrived between the coalesce check and the mark.
  if (job.revision < (await latestRevision()))
    return markEditSuperseded(context, job);

  const result = await editTelegramMessage(
    {
      chatId: original.chatId,
      messageId: original.messageId,
      text: editText(incident, snoozed, outcome, relapse),
      buttonUrl: incidentHref(
        context.config.betterAuthUrl,
        incident.hostId,
        incident.id,
      ),
      actionRows,
    },
    {
      botToken: telegram.botToken,
      fetchImpl: context.options.fetchImpl,
      signal: context.options.signal,
      timeoutMs:
        context.options.requestTimeoutMs ?? CLAIM_REQUEST_TIMEOUT_MS,
    },
  );
  switch (result.state) {
    case "sent":
      return recordEditSent(
        context,
        job,
        result.chatId,
        result.messageId,
      );
    case "retry":
      return recordEditRetry(
        context,
        job,
        attempts,
        "rate_limited",
        result.retryAfterMs,
      );
    case "rejected":
      return recordEditFailure(context, job, result.reason);
    case "unsent":
      return recordTelegramUnsent(context, job, attempts, result.reason);
    case "uncertain":
      return recordEditRetry(context, job, attempts, result.reason, null);
  }
}

/**
 * Deletes a notice that a newer one of the same condition replaced. Repeating
 * the request is harmless, so an ambiguous attempt is retried like an edit.
 */
async function dispatchDelete(
  context: DispatcherContext,
  job: Job,
): Promise<DispatchResult> {
  const telegram = context.config.telegram;
  if (!telegram) return suppressJob(context, job, "telegram_disabled");
  if (!job.chatId || !job.messageId)
    return recordEditFailure(context, job, "message_unavailable");
  if (!(await holdsCollectionLock(context.client)))
    throw new CollectionLockLost();
  const attempts = await beginOutboxAttempt(
    context.client,
    job.id,
    context.token,
    context.now,
  );
  if (attempts === null)
    return { action: "idle", jobId: job.id, reason: "claim_lost" };
  const result = await deleteTelegramMessage(
    { chatId: job.chatId, messageId: job.messageId },
    {
      botToken: telegram.botToken,
      fetchImpl: context.options.fetchImpl,
      signal: context.options.signal,
      timeoutMs: context.options.requestTimeoutMs ?? CLAIM_REQUEST_TIMEOUT_MS,
    },
  );
  if (result.state === "ok")
    return recordEditSent(context, job, job.chatId, job.messageId);
  if (result.state === "retry")
    return recordEditRetry(
      context,
      job,
      attempts,
      "rate_limited",
      result.retryAfterMs,
    );
  return /^telegram_4/.test(result.reason)
    ? recordEditFailure(context, job, result.reason)
    : recordEditRetry(context, job, attempts, result.reason, null);
}

function pushPayloadFor(
  job: Job,
  incident: typeof incidents.$inferSelect | null,
): { title: string; body: string; tag: string; url: string; seq?: number } {
  if (!incident)
    return {
      title: "hub.",
      body: "Notificaciones del hub",
      tag: "test",
      url: "/?view=alerts",
    };
  return {
    title: incident.title,
    body: incident.detail || incident.title,
    tag: incidentTag(incident.hostId, incident.id),
    url: routeHref({
      view: "alerts",
      tab: "status",
      host: incident.hostId,
      incident: incident.id,
    }),
    seq: incident.seq,
  };
}

async function recordPushOutcome(
  context: DispatcherContext,
  job: Job,
  state: NotificationOutcome["state"],
  reason: string | null,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const result = outcome(state, reason, context.now);
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(notificationOutbox)
      .set({
        status: state,
        result,
        claimToken: null,
        leaseUntil: null,
        updatedAt: new Date(context.now),
      })
      .where(
        and(
          eq(notificationOutbox.id, job.id),
          eq(notificationOutbox.claimToken, context.token),
        ),
      )
      .returning({ id: notificationOutbox.id });
    if (!updated) throw new ClaimLostError();
    if (job.kind === "incident-push" && job.incidentId) {
      await tx
        .update(notificationOutbox)
        .set({ fallbackResult: result })
        .where(eq(notificationOutbox.key, openKey(job.incidentId)));
    }
  });
  return {
    action: state,
    jobId: job.id,
    kind: job.kind,
    channel: job.channel,
    reason: reason ?? undefined,
  };
}

async function dispatchPushJob(
  context: DispatcherContext,
  job: Job,
): Promise<DispatchResult> {
  const db = workerDb(context.client);
  const incident = job.incidentId
    ? await loadIncident(db, job.incidentId)
    : null;
  if (job.kind !== "push-test" && !incident)
    return recordPushOutcome(context, job, "failed", "incident_missing");
  if (incident?.resolvedAt)
    return suppressJob(context, job, "resolved_before_send");
  if (job.kind === "push-test" && !job.ownerUserId)
    return suppressJob(context, job, "owner_required");
  if (!context.config.vapid)
    return suppressJob(context, job, "push_disabled");
  if (!(await holdsCollectionLock(context.client)))
    throw new CollectionLockLost();
  // Same pre-attempt read as the Telegram opening: a silenced condition also
  // withholds the push fallback of a permanent rejection (D-01).
  if (
    incident &&
    (await activeSnooze(
      workerDb(context.client),
      incident.hostId,
      incident.key,
      new Date(context.now),
    ))
  )
    return recordPushOutcome(
      context,
      job,
      "suppressed",
      SNOOZE_SUPPRESSION_REASON,
    );
  // A push whose confirmation is lost after this mark is uncertain, never
  // retried: a second delivery could duplicate the notification (D-01).
  const attempts = await beginOutboxAttempt(
    context.client,
    job.id,
    context.token,
    context.now,
  );
  if (attempts === null)
    return { action: "idle", jobId: job.id, reason: "claim_lost" };

  const result = await deliverPush(pushPayloadFor(job, incident), {
    ownerUserId: job.ownerUserId ?? undefined,
    vapid: context.config.vapid,
    transport: context.options.pushTransport,
    urgency: incident?.severity === "critical" ? "high" : "normal",
  });
  switch (result.state) {
    case "accepted":
      return recordPushOutcome(context, job, "sent", null);
    case "no_subscriptions":
      return recordPushOutcome(
        context,
        job,
        "suppressed",
        "no_subscriptions",
      );
    case "suppressed":
      return recordPushOutcome(context, job, "suppressed", result.reason);
    case "failed":
      return recordPushOutcome(context, job, "failed", result.reason);
    case "uncertain":
      return recordPushOutcome(context, job, "uncertain", result.reason);
  }
}

/**
 * Runs one dispatch tick on the dedicated lock session: recover stale leases,
 * claim one job, then deliver it. No transaction stays open across the network.
 */
export async function runDispatchOnce(
  options: DispatcherOptions,
): Promise<DispatchResult> {
  const client = options.client;
  if (!(await holdsCollectionLock(client))) throw new CollectionLockLost();
  const now = (options.now ?? Date.now)();
  await recoverOutbox(
    client,
    now,
    options.maxAttempts ?? MAX_CONFIRMED_ATTEMPTS,
  );
  if (!(await holdsCollectionLock(client))) throw new CollectionLockLost();

  const token = options.claimToken?.() ?? randomUUID();
  const job = await claimOutboxJob(
    client,
    token,
    now,
    options.leaseMs ?? CLAIM_LEASE_MS,
  );
  if (!job) return { action: "idle" };

  const context: DispatcherContext = {
    client,
    config: options.config,
    token,
    now,
    options,
  };
  try {
    if (job.kind === "incident-edit") return await dispatchEdit(context, job);
    if (job.kind === "incident-delete")
      return await dispatchDelete(context, job);
    if (job.kind === "incident-why") return await dispatchWhy(context, job);
    if (job.channel === "push") return await dispatchPushJob(context, job);
    if (job.kind === "incident-open" && job.channel === "telegram")
      return await dispatchTelegramOpening(context, job);
    return { action: "idle" };
  } catch (error) {
    if (error instanceof ClaimLostError)
      return { action: "idle", jobId: job.id, reason: "claim_lost" };
    throw error;
  }
}
