import { spawnSync } from "node:child_process";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { temporaryDatabase } from "../scripts/local-database";
import { testDatabaseUrl } from "./database";

const oldPassword = "old-password-of-the-owner";
const newPassword = "new-password-of-the-owner";

describe.skipIf(!testDatabaseUrl())("password reset command", () => {
  let database: Awaited<ReturnType<typeof temporaryDatabase>>;
  let client: Client;

  beforeEach(async () => {
    database = await temporaryDatabase("hub_reset");
    client = new Client({ connectionString: database.url });
    await client.connect();
    await addUser("owner");
    await client.query(
      `INSERT INTO account (id, "accountId", "providerId", "userId", password)
       VALUES ('account', 'owner', 'credential', 'owner', $1)`,
      [await hashPassword(oldPassword)],
    );
    await client.query(
      `INSERT INTO session (id, "expiresAt", token, "userId")
       VALUES ('session', now() + interval '1 day', 'token', 'owner')`,
    );
    await client.query(
      `INSERT INTO passkey (id, "publicKey", "userId", "credentialID", counter, "deviceType", "backedUp")
       VALUES ('passkey', 'key', 'owner', 'credential', 0, 'singleDevice', false)`,
    );
  });

  afterEach(async () => {
    await client?.end();
    await database?.drop();
  });

  const addUser = (id: string) =>
    client.query(
      `INSERT INTO "user" (id, name, email) VALUES ($1, $1, $1 || '@example.com')`,
      [id],
    );

  const reset = (input: string) =>
    spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/reset-password.ts"],
      {
        env: { ...process.env, DATABASE_URL: database.url },
        input,
        encoding: "utf8",
      },
    ).status;

  async function access() {
    const { rows } = await client.query<{
      password: string;
      sessions: number;
      passkeys: number;
    }>(
      `SELECT password,
              (SELECT count(*)::int FROM session) AS sessions,
              (SELECT count(*)::int FROM passkey) AS passkeys
       FROM account`,
    );
    const { password: hash, sessions, passkeys } = rows[0];
    return {
      acceptsOld: await verifyPassword({ hash, password: oldPassword }),
      acceptsNew: await verifyPassword({ hash, password: newPassword }),
      sessions,
      passkeys,
    };
  }

  const untouched = {
    acceptsOld: true,
    acceptsNew: false,
    sessions: 1,
    passkeys: 1,
  };

  it("replaces the password, revokes the sessions and keeps the passkeys", async () => {
    expect(await access()).toEqual(untouched);
    expect(reset(newPassword)).toBe(0);
    expect(await access()).toEqual({
      acceptsOld: false,
      acceptsNew: true,
      sessions: 0,
      passkeys: 1,
    });
  });

  it("changes nothing when the password is too short", async () => {
    expect(reset("short")).toBe(1);
    expect(await access()).toEqual(untouched);
  });

  it("changes nothing when there is more than one user", async () => {
    await addUser("intruder");
    expect(reset(newPassword)).toBe(1);
    expect(await access()).toEqual(untouched);
  });
});
