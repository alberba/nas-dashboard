import { Client } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from "./database";
import { createFakeBotApi } from "./telegram-fake";
import { noticeIsSilent } from "@/lib/notification-policy";
import type { RuntimeConfig } from "@/lib/runtime-config";

const baseUrl = testDatabaseUrl();
const CHAT_ID = 123456789;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Noon in Madrid, well ahead of the real clock the column defaults use. */
const START = Date.UTC(2099, 0, 5, 11);

describe("notice sound", () => {
  const madrid = (hour: number) => Date.UTC(2099, 0, 5, hour - 1);

  it.each([
    ["connection", 3, false],
    ["raid", 3, false],
    ["disk-health", 3, false],
    ["disk-pending-increase", 3, false],
    ["temperature", 3, true],
    ["backup-failed", 3, true],
    ["backup-failed", 23, true],
    ["backup-failed", 22, false],
    ["backup-failed", 8, false],
    ["deploy-failed", 12, false],
    ["issue:seerr:42", 12, true],
  ])("%s at %i:00 is silent: %s", (key, hour, silent) => {
    expect(noticeIsSilent(key, madrid(hour))).toBe(silent);
  });
});

describe.skipIf(!baseUrl)("relapse of a notified condition", () => {
  let context: TestDatabase;
  let db: typeof import("@/lib/db").db;
  let pool: typeof import("@/lib/db").pool;
  let tables: typeof import("@/lib/schema");
  let store: typeof import("@/lib/incident-store");
  let dispatch: typeof import("@/lib/notification-dispatch");
  let config: RuntimeConfig;
  let client: Client;
  let bot: ReturnType<typeof createFakeBotApi>;

  beforeAll(async () => {
    context = await createTestDatabase(baseUrl!);
    process.env.DATABASE_URL = context.url;
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    ({ db, pool } = await import("@/lib/db"));
    await migrate(db, { migrationsFolder: "./drizzle" });
    tables = await import("@/lib/schema");
    store = await import("@/lib/incident-store");
    dispatch = await import("@/lib/notification-dispatch");
    config = {
      databaseUrl: context.url,
      betterAuthSecret: "b".repeat(32),
      betterAuthUrl: "https://hub.example.com",
      setupToken: "s".repeat(32),
      trustedOrigins: [],
      hosts: [],
      telegram: {
        botToken: "123456:abcdefghijklmnopqrstuvwxyzABCDEFGH",
        chatId: String(CHAT_ID),
      },
      vapid: null,
      pushWarnings: false,
      digestTime: "08:00",
    };
    client = new Client({ connectionString: context.url });
    await client.connect();
    expect(await dispatch.acquireCollectionLock(client)).toBe(true);
  });

  afterAll(async () => {
    await client.end();
    await pool.end();
    await dropTestDatabase(context);
  });

  beforeEach(async () => {
    await db.delete(tables.notificationOutbox);
    await db.delete(tables.incidents);
    await db.delete(tables.incidentSnoozes);
    await db.delete(tables.telegramCooldown);
    bot = createFakeBotApi({ chatId: CHAT_ID });
  });

  async function observe(key: string, failing: boolean, at: number) {
    return store.recordIncidentObservation({
      hostId: "nas-home",
      key,
      failing,
      severity: "critical",
      title: "Título",
      detail: "Detalle",
      now: at,
      delivery: { channel: "telegram", reason: "policy_immediate" },
    });
  }

  /** Delivers everything that is due and returns the provider methods used. */
  async function drain(at: number) {
    const before = bot.calls.length;
    for (let turn = 0; turn < 20; turn += 1) {
      const result = await dispatch.runDispatchOnce({
        client,
        config,
        now: () => at,
        fetchImpl: bot.transport,
      });
      if (result.action === "idle") break;
    }
    return bot.calls.slice(before);
  }

  const opening = async (incidentId: number) =>
    (
      await db
        .select()
        .from(tables.notificationOutbox)
        .where(
          eq(tables.notificationOutbox.key, `incident:${incidentId}:open`),
        )
    )[0];

  it("updates the same message when a quiet condition relapses", async () => {
    const first = await observe("temperature", true, START);
    expect((await drain(START)).map((call) => call.method)).toEqual([
      "sendMessage",
    ]);
    await observe("temperature", false, START + MINUTE);
    await drain(START + MINUTE);

    const second = await observe("temperature", true, START + HOUR);
    expect(second.incidentId).not.toBe(first.incidentId);
    const calls = await drain(START + HOUR);
    expect(calls.map((call) => call.method)).toEqual(["editMessageText"]);
    expect(Number(calls[0].body.message_id)).toBe(501);
    expect(await opening(second.incidentId!)).toMatchObject({
      status: "sent",
      messageId: "501",
    });
    // The closed episode can no longer touch the message.
    expect(await opening(first.incidentId!)).toMatchObject({
      status: "sent",
      messageId: null,
    });

    await observe("temperature", false, START + HOUR + MINUTE);
    const closing = await drain(START + HOUR + MINUTE);
    expect(closing.map((call) => call.method)).toEqual(["editMessageText"]);
    expect(Number(closing[0].body.message_id)).toBe(501);
  });

  it("drops the closing edit that was still waiting when the relapse came", async () => {
    await observe("temperature", true, START);
    await drain(START);
    await observe("temperature", false, START + MINUTE);
    await observe("temperature", true, START + 2 * MINUTE);
    expect(
      (await drain(START + 2 * MINUTE)).map((call) => call.method),
    ).toEqual(["editMessageText"]);
  });

  it("sends a new audible notice and then deletes the previous one", async () => {
    await observe("connection", true, START);
    await drain(START);
    await observe("connection", false, START + MINUTE);
    await drain(START + MINUTE);

    const second = await observe("connection", true, START + HOUR);
    const calls = await drain(START + HOUR);
    expect(calls.map((call) => call.method)).toEqual([
      "sendMessage",
      "deleteMessage",
    ]);
    expect(calls[0].body.disable_notification).toBeUndefined();
    expect(calls[1].body.message_id).toBe(501);
    const replacement = await opening(second.incidentId!);
    expect(replacement.status).toBe("sent");
    expect(Number(replacement.messageId)).toBeGreaterThan(501);
  });

  it("keeps the previous notice while the new one has not arrived", async () => {
    await observe("connection", true, START);
    await drain(START);
    await observe("connection", false, START + MINUTE);
    await drain(START + MINUTE);

    bot = createFakeBotApi({
      chatId: CHAT_ID,
      failOnce: { sendMessage: "server_error" },
    });
    await observe("connection", true, START + HOUR);
    expect((await drain(START + HOUR)).map((call) => call.method)).toEqual([
      "sendMessage",
    ]);
  });

  it("retries a deletion the provider asked to delay", async () => {
    await observe("connection", true, START);
    await drain(START);
    await observe("connection", false, START + MINUTE);
    await drain(START + MINUTE);
    bot = createFakeBotApi({
      chatId: CHAT_ID,
      startMessageId: 502,
      failOnce: { deleteMessage: "rate_limited" },
    });
    await observe("connection", true, START + HOUR);
    await drain(START + HOUR);
    expect(
      (await drain(START + HOUR + MINUTE)).map((call) => call.method),
    ).toEqual(["deleteMessage"]);
  });

  it.each(["temperature", "connection"])(
    "starts a new message for %s once the window has passed",
    async (key) => {
      await observe(key, true, START);
      await drain(START);
      await observe(key, false, START + MINUTE);
      await drain(START + MINUTE);
      await observe(key, true, START + 7 * HOUR);
      expect(
        (await drain(START + 7 * HOUR)).map((call) => call.method),
      ).toEqual(["sendMessage"]);
    },
  );

  it("marks the notice as silent at the provider", async () => {
    await observe("issue:seerr:42", true, START);
    const [call] = await drain(START);
    expect(call.body.disable_notification).toBe(true);
  });
});
