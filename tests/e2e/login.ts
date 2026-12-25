import {
  expect,
  test,
  type APIRequestContext,
  type Cookie,
  type Page,
} from "@playwright/test";
import { Client } from "pg";
import { origin } from "./origin";

export const email = "ci@hub.invalid";
export const password = "Ci-only-password-not-used-in-production!";

/** Better Auth allows three sign-ins every 10 s: wait for the next window. */
async function nextWindow(headers: Record<string, string>) {
  const seconds = Math.min(15, Number(headers["x-retry-after"] ?? 10) + 1);
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

/** Auth rate limits remain enabled. Only a refused login can be retried. */
export async function submitLogin(page: Page) {
  test.setTimeout(90_000);
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = page.waitForResponse(
      (r) =>
        r.url().includes("/api/auth/sign-in/email") &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    const result = await response;
    if (result.status() !== 429) return;
    await nextWindow(result.headers());
  }
  throw new Error("Login remained rate-limited");
}

/** Creates the only account of the server unless it already exists. */
export async function ensureAccount(request: APIRequestContext) {
  const state = await (await request.get("/api/setup")).json();
  if (!state.required) return;
  const response = await request.post("/api/setup", {
    headers: { Origin: origin },
    data: { token: process.env.SETUP_TOKEN, name: "Test", email, password },
  });
  expect(response.status()).toBe(200);
}

/** Signs in through the API; the session belongs only to the caller. */
export async function newSession(request: APIRequestContext) {
  test.setTimeout(90_000);
  await ensureAccount(request);
  for (let attempt = 0; ; attempt++) {
    const response = await request.post("/api/auth/sign-in/email", {
      headers: { Origin: origin },
      data: { email, password },
    });
    if (response.status() !== 429 || attempt === 5) {
      expect(response.status()).toBe(200);
      return (await request.storageState()).cookies;
    }
    await nextWindow(response.headers());
  }
}

let shared: Cookie[] = [];

/**
 * The session of this worker, for tests that are not about signing in. It is
 * checked on every call, so no file depends on what an earlier one left. A test
 * that signs out or verifies its identity needs a session of its own.
 */
export async function sharedSession(request: APIRequestContext) {
  const cookie = shared.map(({ name, value }) => `${name}=${value}`).join("; ");
  const current =
    cookie &&
    (await request.get("/api/auth/get-session", { headers: { Cookie: cookie } }));
  if (!current || !current.ok() || !(await current.json()))
    shared = await newSession(request);
  return shared;
}

/**
 * Leaves the account with one passkey, held by a virtual authenticator of this
 * page. Passkeys of other tests are deleted first: their authenticators are
 * gone, and adding one more would ask for them. The session ends without a
 * verification that serves for other actions.
 */
export async function addPasskey(page: Page) {
  const database = new Client({ connectionString: process.env.DATABASE_URL });
  await database.connect();
  await database.query("DELETE FROM passkey");
  // A password confirmed by an earlier test would not be asked for again.
  await database.query("DELETE FROM recent_verification");
  await database.end();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.goto("/?view=settings");
  await page.getByRole("button", { name: "Añadir", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Contraseña", { exact: true }).fill(password);
  await dialog.locator("[data-confirm]").click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("[data-passkeys]")).toHaveAttribute(
    "data-passkeys",
    "1",
  );
}
