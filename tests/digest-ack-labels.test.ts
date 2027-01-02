import { Client } from "pg";
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { madridClock } from "@/lib/madrid-day";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from "./database";

/**
 * The daily digest keeps listing an episode the operator acknowledged or
 * silenced, with a label and without leaving the list (D-01, D-04). The
 * Madrid deadline is asserted as the value the clock computes, never as a
 * phrase, so copy changes cannot break the test.
 */

const baseUrl = testDatabaseUrl();
const HOST = "nas-home";
const DAY_START = Date.UTC(2026, 10, 26, 0, 0, 0);
const DAY_END = DAY_START + 86_400_000;
const SNAPSHOT_AT = DAY_END + 60_000;

/** The explicit line of one episode, found by its title, or null. */
function lineOf(text: string, title: string): string | null {
  return text.split("\n").find((line) => line.includes(title)) ?? null;
}

describe.skipIf(!baseUrl)("digest acknowledgement labels", () => {
  let context: TestDatabase;
  let db: typeof import("@/lib/db").db;
  let pool: typeof import("@/lib/db").pool;
  let tables: typeof import("@/lib/schema");
  let store: typeof import("@/lib/incident-store");
  let content: typeof import("@/lib/digest-content");
  const openClients = new Set<Client>();

  beforeAll(async () => {
    context = await createTestDatabase(baseUrl!);
    process.env.DATABASE_URL = context.url;
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const database = await import("@/lib/db");
    db = database.db;
    pool = database.pool;
    await migrate(db, { migrationsFolder: "./drizzle" });
    tables = await import("@/lib/schema");
    store = await import("@/lib/incident-store");
    content = await import("@/lib/digest-content");
  });

  afterAll(async () => {
    await pool.end();
    await dropTestDatabase(context);
  });

  beforeEach(async () => {
    for (const client of openClients) await client.end().catch(() => {});
    openClients.clear();
    await db.delete(tables.notificationOutbox);
    await db.delete(tables.incidentEvents);
    await db.delete(tables.incidentSnoozes);
    await db.delete(tables.incidents);
  });

  async function connect(): Promise<Client> {
    const client = new Client({ connectionString: context.url });
    await client.connect();
    openClients.add(client);
    return client;
  }

  async function snapshot(snapshotAt = SNAPSHOT_AT) {
    const client = await connect();
    try {
      return await content.buildDigestSnapshot({
        client,
        hosts: [{ id: HOST, name: "NAS-HOME" }],
        snapshotAt: new Date(snapshotAt),
      });
    } finally {
      openClients.delete(client);
      await client.end();
    }
  }

  /** One episode whose durable opening was the digest. */
  async function digestEpisode(
    key: string,
    options: { at?: number; title?: string; severity?: string } = {},
  ) {
    const at = new Date(options.at ?? DAY_START + 3_600_000);
    const title = options.title ?? key;
    const severity = options.severity ?? "warning";
    const [row] = await db
      .insert(tables.incidents)
      .values({
        hostId: HOST,
        key,
        title,
        detail: "",
        severity,
        at,
        fingerprint: store.incidentFingerprint(HOST, key),
        seq: 1,
        origin: "live",
      })
      .returning();
    await db.insert(tables.notificationOutbox).values({
      key: `incident:${row.id}:open`,
      incidentId: row.id,
      kind: "incident-open",
      channel: "digest",
      status: "suppressed",
      revision: 1,
      result: {
        state: "suppressed",
        reason: "digest_pending",
        at: at.toISOString(),
      },
    });
    await db.insert(tables.incidentEvents).values({
      incidentId: row.id,
      seq: 1,
      kind: "opened",
      severity,
      title,
      detail: "",
      at,
    });
    return row.id;
  }

  async function silence(key: string, until: number, setAt = SNAPSHOT_AT) {
    await db.insert(tables.incidentSnoozes).values({
      hostId: HOST,
      key,
      until: new Date(until),
      setAt: new Date(setAt),
      setVia: "hub",
      setBy: "Test",
    });
  }

  it("labels an acknowledged digest episode without leaving the list", async () => {
    const incidentId = await digestEpisode("condition:disk");
    const before = await snapshot();
    expect(before).not.toBeNull();
    const original = lineOf(before!.text, "condition:disk");
    expect(original).not.toBeNull();

    await db
      .update(tables.incidents)
      .set({
        acknowledgedAt: new Date(DAY_START + 7_200_000),
        acknowledgedVia: "hub",
        acknowledgedBy: "Test",
      })
      .where(eq(tables.incidents.id, incidentId));

    const after = await snapshot();
    expect(after).not.toBeNull();
    expect(after!.openNow).toBe(before!.openNow);
    expect(after!.listed).toEqual(before!.listed);
    expect(after!.listed).toContain(incidentId);
    expect(lineOf(after!.text, "condition:disk")).not.toBe(original);
  });

  it("writes the Madrid deadline of a live silence as a computed value", async () => {
    await digestEpisode("condition:disk");
    const until = SNAPSHOT_AT + 3_600_000;
    await silence("condition:disk", until);

    const built = await snapshot();
    expect(built).not.toBeNull();
    expect(lineOf(built!.text, "condition:disk")).toContain(
      madridClock(until),
    );
  });

  it("leaves an expired silence unlabelled", async () => {
    await digestEpisode("condition:disk");
    const plain = await snapshot();
    expect(plain).not.toBeNull();

    await silence("condition:disk", SNAPSHOT_AT - 1_000);
    const expired = await snapshot();
    expect(expired).not.toBeNull();
    expect(lineOf(expired!.text, "condition:disk")).toBe(
      lineOf(plain!.text, "condition:disk"),
    );
  });

  it("lists an opening withheld by a silence in the open cohort", async () => {
    const until = SNAPSHOT_AT + 3_600_000;
    await silence("condition:silenced", until, SNAPSHOT_AT - 60_000);
    const opened = await store.recordIncidentObservation({
      hostId: HOST,
      key: "condition:silenced",
      failing: true,
      severity: "warning",
      title: "Condición silenciada",
      detail: "",
      now: DAY_START + 7_200_000,
      delivery: { channel: "telegram", reason: "policy_immediate" },
    });
    expect(opened.delivery).toBe("none");

    const built = await snapshot();
    expect(built).not.toBeNull();
    expect(built!.openNow).toBe(1);
    expect(built!.listed).toContain(opened.incidentId);
    expect(lineOf(built!.text, "Condición silenciada")).toContain(
      madridClock(until),
    );
  });

  it("keeps an episode that escalated to critical while silenced", async () => {
    const incidentId = await digestEpisode("condition:disk");
    await silence("condition:disk", SNAPSHOT_AT + 3_600_000);
    const before = await snapshot();
    expect(before).not.toBeNull();

    await store.recordIncidentObservation({
      hostId: HOST,
      key: "condition:disk",
      failing: true,
      severity: "critical",
      title: "condition:disk",
      detail: "",
      now: DAY_START + 3 * 3_600_000,
      delivery: { channel: "telegram", reason: "policy_immediate" },
    });

    const after = await snapshot();
    expect(after).not.toBeNull();
    expect(after!.openNow).toBe(before!.openNow);
    expect(after!.listed).toContain(incidentId);
    expect(lineOf(after!.text, "condition:disk")).not.toBe(
      lineOf(before!.text, "condition:disk"),
    );
  });

  it("lists older episodes one by one, before the new ones", async () => {
    const fresh = await digestEpisode("condition:new");
    const old = await digestEpisode("condition:old", {
      at: DAY_START - 86_400_000,
    });

    const built = await snapshot();
    expect(built!.listed).toEqual([old, fresh]);
    expect(built!.omitted).toBe(0);
  });

  it("fits the message with forty labelled lines", async () => {
    for (let index = 0; index < 40; index += 1) {
      const key = `condition:long-${index}`;
      const incidentId = await digestEpisode(key, {
        title: `${"detalle ".repeat(20)}${index}`,
        at: DAY_START + 60_000 + index * 60_000,
      });
      await db
        .update(tables.incidents)
        .set({
          acknowledgedAt: new Date(DAY_START + 7_200_000),
          acknowledgedVia: "telegram",
        })
        .where(eq(tables.incidents.id, incidentId));
      await silence(key, SNAPSHOT_AT + 3_600_000);
    }

    const built = await snapshot();
    expect(built).not.toBeNull();
    expect(built!.text.length).toBeLessThanOrEqual(4096);
    expect(built!.listed.length + built!.omitted).toBe(40);
    expect(built!.openNow).toBe(40);
  });

  /** One immediate critical temperature episode, opened and closed in period. */
  async function temperatureEpisode(at = DAY_START + 3_600_000) {
    const opened = await store.recordIncidentObservation({
      hostId: HOST,
      key: "temperature",
      failing: true,
      severity: "critical",
      title: "Temperatura elevada",
      detail: "Algún sensor supera 85 °C.",
      now: at,
      delivery: { channel: "telegram", reason: "policy_immediate" },
    });
    expect(opened.action).toBe("opened");
    const closed = await store.recordIncidentObservation({
      hostId: HOST,
      key: "temperature",
      failing: false,
      now: at + 30_000,
    });
    expect(closed.action).toBe("resolved");
    return opened.incidentId;
  }

  it("leaves a period whose only activity is temperature empty", async () => {
    await temperatureEpisode();

    expect(await snapshot()).toBeNull();
  });

  it("does not count temperature episodes next to digest activity", async () => {
    const incidentId = await digestEpisode("condition:disk");
    const previous = await snapshot();
    expect(previous).not.toBeNull();

    const temperatureId = await temperatureEpisode(DAY_START + 7_200_000);
    const built = await snapshot();
    expect(built).not.toBeNull();
    expect(built!.openNow).toBe(previous!.openNow);
    expect(built!.listed).toEqual(previous!.listed);
    expect(built!.listed).toContain(incidentId);
    expect(built!.listed).not.toContain(temperatureId);
    expect(lineOf(built!.text, "Temperatura elevada")).toBeNull();
  });
});
