import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from "./database";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

/** Real Better Auth routes and database, with a software authenticator. */
const url = testDatabaseUrl();
const PRIMARY = "https://hub.example.test";
const ALTERNATE = "https://alt.example.test";
const password = "correct-horse-battery";
const setupToken = "setup-token-of-at-least-thirty-two-chars";

type Client = { origin: string; cookies: Map<string, string> };
type Authenticator = ReturnType<typeof authenticator>;

/** Speaks WebAuthn for the primary domain, whatever page it is used from. */
function authenticator() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const id = randomBytes(16);
  const rpIdHash = createHash("sha256").update("hub.example.test").digest();
  const coseKey = Buffer.concat([
    Buffer.from("a5010203262001215820", "hex"),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from("225820", "hex"),
    Buffer.from(jwk.y, "base64url"),
  ]);
  const clientData = (type: string, challenge: string) =>
    Buffer.from(
      JSON.stringify({ type, challenge, origin: PRIMARY, crossOrigin: false }),
    );
  const credential = (response: Record<string, unknown>) => ({
    id: id.toString("base64url"),
    rawId: id.toString("base64url"),
    type: "public-key",
    clientExtensionResults: {},
    response,
  });
  let counter = 0;
  return {
    create(challenge: string) {
      const data = Buffer.concat([
        rpIdHash,
        Buffer.from([0x45, 0, 0, 0, 0]),
        Buffer.alloc(16),
        Buffer.from([0, id.length]),
        id,
        coseKey,
      ]);
      const attestation = Buffer.concat([
        Buffer.from("a363666d74646e6f6e656761747453746d74a0686175746844617461", "hex"),
        Buffer.from([0x58, data.length]),
        data,
      ]);
      return credential({
        clientDataJSON: clientData("webauthn.create", challenge).toString("base64url"),
        attestationObject: attestation.toString("base64url"),
        transports: ["internal"],
      });
    },
    get(challenge: string) {
      counter += 1;
      const data = Buffer.concat([rpIdHash, Buffer.from([5, 0, 0, 0, counter])]);
      const client = clientData("webauthn.get", challenge);
      const signature = sign(
        "sha256",
        Buffer.concat([data, createHash("sha256").update(client).digest()]),
        privateKey,
      );
      return credential({
        clientDataJSON: client.toString("base64url"),
        authenticatorData: data.toString("base64url"),
        signature: signature.toString("base64url"),
      });
    },
  };
}

describe.skipIf(!url)("adding and deleting passkeys", () => {
  let context: TestDatabase;
  let pool: Pool;
  let userId: string;
  let api: typeof import("../src/app/api/[...path]/route");
  let authRoute: typeof import("../src/app/api/auth/[...all]/route");

  function headers(client: Client) {
    return {
      host: new URL(client.origin).host,
      origin: client.origin,
      "content-type": "application/json",
      cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    };
  }
  async function call(client: Client, method: "GET" | "POST", path: string, body?: unknown) {
    const response = await api[method](
      new NextRequest(`${client.origin}/api/${path}`, {
        method,
        headers: { ...headers(client), "idempotency-key": crypto.randomUUID() },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { params: Promise.resolve({ path: path.split("?")[0].split("/") }) },
    );
    return { status: response.status, body: await response.json() };
  }
  async function auth(client: Client, method: "GET" | "POST", path: string, body?: unknown) {
    const response = await authRoute[method](
      new Request(`${client.origin}/api/auth/${path}`, {
        method,
        headers: headers(client),
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair.indexOf("=");
      client.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const isJson = response.headers.get("content-type")?.includes("json");
    return { status: response.status, body: isJson ? await response.json() : null };
  }

  /** A session opened with only the password; no sign-in rate limit involved. */
  async function signedIn(origin = PRIMARY): Promise<Client> {
    const { auth: server } = await import("../src/lib/auth");
    const response = await server.api.signInEmail({
      body: { email: "a@example.test", password },
      headers: new Headers({ host: new URL(origin).host }),
      asResponse: true,
    });
    const client: Client = { origin, cookies: new Map() };
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair.indexOf("=");
      client.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return client;
  }
  const confirmPassword = (client: Client, value = password) =>
    call(client, "POST", "verification/password", { password: value });
  const options = (client: Client) =>
    auth(client, "GET", "passkey/generate-register-options");
  const register = (client: Client, key: Authenticator, challenge: string) =>
    auth(client, "POST", "passkey/verify-registration", {
      response: key.create(challenge),
    });
  async function signInWith(client: Client, key: Authenticator) {
    const { body } = await auth(client, "GET", "passkey/generate-authenticate-options");
    return auth(client, "POST", "passkey/verify-authentication", {
      response: key.get(body.challenge),
    });
  }
  /** Leaves the account with one passkey and `client` without a verification. */
  async function firstPasskey(client: Client) {
    const key = authenticator();
    expect((await confirmPassword(client)).status).toBe(200);
    const { body } = await options(client);
    expect((await register(client, key, body.challenge)).status).toBe(200);
    await pool.query("DELETE FROM recent_verification");
    return key;
  }
  const passkeys = async () =>
    (await pool.query<{ id: string }>("SELECT id FROM passkey")).rows;
  const refused = (method: "passkey" | "password") => ({
    status: 403,
    body: { code: "recent_verification_required", method },
  });

  beforeAll(async () => {
    context = await createTestDatabase(url!);
    pool = new Pool({ connectionString: context.url });
    await migrate(drizzle({ client: pool }), {
      migrationsFolder: join(process.cwd(), "drizzle"),
    });
    vi.stubEnv("DATABASE_URL", context.url);
    vi.stubEnv("BETTER_AUTH_URL", PRIMARY);
    vi.stubEnv("TRUSTED_ORIGINS", `${PRIMARY},${ALTERNATE}`);
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(40));
    vi.stubEnv("SETUP_TOKEN", setupToken);
    vi.resetModules();
    api = await import("../src/app/api/[...path]/route");
    authRoute = await import("../src/app/api/auth/[...all]/route");
    const setup = await call({ origin: PRIMARY, cookies: new Map() }, "POST", "setup", {
      token: setupToken,
      email: "a@example.test",
      password,
      name: "A",
    });
    expect(setup.status).toBe(200);
    userId = (await pool.query('SELECT id FROM "user"')).rows[0].id;
  }, 60_000);
  beforeEach(async () => {
    await pool.query("DELETE FROM passkey");
    await pool.query("DELETE FROM recent_verification");
    // The rate limiter of Better Auth is not what these tests are about.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 120_000 });
    return () => vi.useRealTimers();
  });
  afterAll(async () => {
    await (await import("../src/lib/db")).pool.end();
    await pool.end();
    await dropTestDatabase(context);
    vi.unstubAllEnvs();
  });

  it("adds the first passkey only after the password", async () => {
    const client = await signedIn();
    expect(await options(client)).toMatchObject(refused("password"));
    expect(await call(client, "GET", "verification?for=passkeys")).toMatchObject({
      body: { method: "password", recent: false },
    });
    expect((await confirmPassword(client, "not the password")).status).toBe(403);
    expect(await options(client)).toMatchObject(refused("password"));
    await firstPasskey(client);
    expect(await passkeys()).toHaveLength(1);
  });

  it("does not let that password open the other sensitive actions", async () => {
    const client = await signedIn();
    expect((await confirmPassword(client)).status).toBe(200);
    expect(
      await call(client, "POST", "action", {
        action: "reboot",
        confirmation: "REINICIAR NAS",
      }),
    ).toMatchObject(refused("passkey"));
    expect(await call(client, "GET", "verification")).toMatchObject({
      body: { method: "passkey", recent: false },
    });
  });

  it("checks again when the registration is completed", async () => {
    const client = await signedIn();
    await confirmPassword(client);
    const { body } = await options(client);
    await pool.query("DELETE FROM recent_verification");
    expect(await register(client, authenticator(), body.challenge)).toMatchObject(
      refused("password"),
    );
    expect(await passkeys()).toHaveLength(0);
  });

  it.each([PRIMARY, ALTERNATE])(
    "with a passkey registered, the password adds and deletes nothing from %s",
    async (origin) => {
      await firstPasskey(await signedIn());
      const [{ id }] = await passkeys();
      const client = await signedIn(origin);
      // The alternate host still takes the password for its other actions.
      expect((await confirmPassword(client)).status).toBe(
        origin === ALTERNATE ? 200 : 403,
      );
      expect(await options(client)).toMatchObject(refused("passkey"));
      expect(await register(client, authenticator(), "x")).toMatchObject(
        refused("passkey"),
      );
      expect(
        await auth(client, "POST", "passkey/delete-passkey", { id, verified: true }),
      ).toMatchObject(refused("passkey"));
      expect(await passkeys()).toEqual([{ id }]);
    },
  );

  it("adds and deletes after using a passkey, until it expires", async () => {
    const client = await signedIn();
    const key = await firstPasskey(client);
    const [{ id }] = await passkeys();
    expect((await signInWith(client, key)).status).toBe(200);

    const { body } = await options(client);
    expect((await register(client, authenticator(), body.challenge)).status).toBe(200);
    expect(await passkeys()).toHaveLength(2);

    await pool.query(
      `UPDATE recent_verification SET "expiresAt" = "verifiedAt"`,
    );
    const remove = () => auth(client, "POST", "passkey/delete-passkey", { id });
    expect(await remove()).toMatchObject({
      status: 403,
      body: { reason: "expired", method: "passkey" },
    });
    expect((await signInWith(client, key)).status).toBe(200);
    expect((await remove()).status).toBe(200);
    expect(await passkeys()).toHaveLength(1);
  });

  it("accepts only one of two simultaneous first passkeys", async () => {
    const clients = [await signedIn(), await signedIn()];
    const challenges: string[] = [];
    for (const client of clients) {
      await confirmPassword(client);
      challenges.push((await options(client)).body.challenge);
    }
    const results = await Promise.all(
      clients.map((client, index) =>
        register(client, authenticator(), challenges[index]),
      ),
    );
    expect(results.map(({ status }) => status).sort()).toEqual([200, 403]);
    expect(await passkeys()).toHaveLength(1);
  });

  it("limits the password attempts on the primary host too", async () => {
    const client = await signedIn();
    for (let index = 0; index < 5; index += 1)
      expect((await confirmPassword(client, "not the password")).status).toBe(403);
    expect((await confirmPassword(client)).status).toBe(429);
    expect(await options(client)).toMatchObject(refused("password"));
  });

  it("has no other route that judges a password", async () => {
    const client = await signedIn();
    for (const path of ["verify-password", "verify-password/"])
      expect((await auth(client, "POST", path, { password })).status).toBe(404);
  });

  it("adds the first passkey from a session opened days ago", async () => {
    const client = await signedIn();
    vi.setSystemTime(Date.now() + 3 * 24 * 60 * 60_000);
    await firstPasskey(client);
    expect(await passkeys()).toHaveLength(1);
  });

  it("refuses the change when the verification cannot be read", async () => {
    const client = await signedIn();
    await confirmPassword(client);
    await pool.query(
      `INSERT INTO passkey (id, "publicKey", "userId", "credentialID", counter, "deviceType", "backedUp")
       VALUES ('kept', 'x', $1, 'x', 0, 'singleDevice', false)`,
      [userId],
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await pool.query("ALTER TABLE recent_verification RENAME TO hidden");
    try {
      expect((await options(client)).status).toBe(500);
      expect(
        (await auth(client, "POST", "passkey/delete-passkey", { id: "kept" })).status,
      ).toBe(500);
    } finally {
      await pool.query("ALTER TABLE hidden RENAME TO recent_verification");
      log.mockRestore();
    }
    expect(await passkeys()).toEqual([{ id: "kept" }]);
  });
});
