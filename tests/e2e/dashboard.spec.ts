import { expect, test } from "@playwright/test";
import { addPasskey, email, ensureAccount, newSession, password, submitLogin } from "./login";
import { origin } from "./origin";
test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ request }) => {
  await ensureAccount(request);
});
test("private endpoints require authentication and public signup stays closed", async ({
  request,
}) => {
  expect((await request.get("/api/overview")).status()).toBe(401);
  expect((await request.get(`/api/logs?id=${"a".repeat(64)}`)).status()).toBe(401);
  const signup = await request.post("/api/auth/sign-up/email", {
    headers: { Origin: origin },
    data: { email: "intruder@hub.invalid", password, name: "Other" },
  });
  expect(signup.ok()).toBe(false);
  const setup = await request.post("/api/setup", {
    headers: { Origin: origin },
    data: {
      token: process.env.SETUP_TOKEN,
      email: "other@hub.invalid",
      password,
      name: "Other",
    },
  });
  expect(setup.status()).toBe(403);
});
test("login, navigation, origin checks and mobile layout", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Correo", { exact: true }).fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await submitLogin(page);
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
  const forbidden = await page.request.post("/api/presence", {
    headers: { Origin: "https://evil.invalid" },
    data: { id: "3f9bde9b-a17f-40d3-85d7-5b6b0ca0d2c6", visible: true },
  });
  expect(forbidden.status()).toBe(403);
  await expect(page.locator("[data-nav]")).toHaveCount(4);
  const profile = page.getByRole("button", { name: /^Ajustes/ });
  await profile.click();
  await expect(profile).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[data-view="settings"]')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  const missing = await page.request.get("/api/verification");
  expect(await missing.json()).toMatchObject({
    method: "passkey",
    recent: false,
    reason: "missing",
  });
  const denied = await page.request.post("/api/action", {
    headers: {
      Origin: origin,
      "Idempotency-Key": crypto.randomUUID(),
    },
    data: {
      action: "reboot",
      confirmation: "REINICIAR NAS",
      verified: true,
      verifiedAt: new Date().toISOString(),
    },
  });
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({
    code: "recent_verification_required",
    reason: "missing",
    method: "passkey",
  });
  await page
    .getByRole("button", { name: "Cerrar sesión", exact: true })
    .last()
    .click();
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeVisible();
});
test("registers a passkey and signs in with it", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Correo", { exact: true }).fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await submitLogin(page);
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
  await addPasskey(page);
  // The password that added it does not verify anything else here.
  const added = await page.request.get("/api/verification");
  expect(await added.json()).toMatchObject({ method: "passkey", recent: false });
  await page
    .getByRole("button", { name: "Cerrar sesión", exact: true })
    .last()
    .click();
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Entrar con passkey", exact: true })
    .click();
  await expect(page.locator('[data-view="summary"]')).toBeVisible();
  const verified = await page.request.get("/api/verification");
  expect(await verified.json()).toMatchObject({
    method: "passkey",
    recent: true,
    reason: null,
  });
});
test("deleting a passkey asks for a passkey first", async ({ page }) => {
  await page.context().addCookies(await newSession(page.request));
  await addPasskey(page);
  await page.locator("[data-passkey] button").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAttribute("data-verification-method", "passkey");
  await expect(dialog).toHaveAttribute("data-verification-recent", "false");
  await dialog.locator("[data-confirm]").click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("[data-passkeys]")).toHaveAttribute(
    "data-passkeys",
    "0",
  );
});
