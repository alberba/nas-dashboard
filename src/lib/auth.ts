import { betterAuth } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getAuthoritativeSessionFromCtx,
} from "better-auth/api";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { passkey } from "@better-auth/passkey";
import { db } from "./db";
import { normalizeOrigins } from "./runtime-config";
import * as schema from "./schema";
import {
  hasPasskey,
  passkeyChangeMethod,
  rememberPasskeyVerification,
  requireRecentVerification,
  verificationStore,
} from "./verification";

const listedOrigins = normalizeOrigins(process.env.TRUSTED_ORIGINS);
export const origins =
  listedOrigins.length > 0
    ? listedOrigins
    : normalizeOrigins(process.env.BETTER_AUTH_URL ?? "http://localhost:3000");
const VERIFY_REGISTRATION = "/passkey/verify-registration";
const passkeyChanges = new Set([
  "/passkey/generate-register-options",
  VERIFY_REGISTRATION,
  "/passkey/delete-passkey",
]);
const config = {
  appName: "hub.",
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL:
    origins.length > 1
      ? {
          allowedHosts: origins.map((value) => new URL(value).host),
          fallback: process.env.BETTER_AUTH_URL,
          protocol: "https" as const,
        }
      : (process.env.BETTER_AUTH_URL ?? "http://localhost:3000"),
  trustedOrigins: origins,
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 12,
    revokeSessionsOnPasswordReset: true,
  },
  plugins: [
    passkey({
      rpName: "hub.",
      rpID: new URL(process.env.BETTER_AUTH_URL ?? "http://localhost:3000")
        .hostname,
      origin: origins,
    }),
  ],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (!passkeyChanges.has(ctx.path)) return;
      const current = await getAuthoritativeSessionFromCtx(ctx);
      // Also when the session could not be read: the endpoint must not run.
      if (!current)
        throw new APIError("UNAUTHORIZED", {
          code: "UNAUTHORIZED",
          message: "Unauthorized",
        });
      const failure = await requireRecentVerification(
        verificationStore,
        current,
        passkeyChangeMethod(await hasPasskey(current.user.id)),
      );
      if (failure)
        throw new APIError("FORBIDDEN", { ...failure, message: failure.error });
    }),
    after: createAuthMiddleware(async (ctx) => {
      try {
        const created = ctx.context.newSession;
        await rememberPasskeyVerification({
          path: ctx.path,
          context: {
            newSession: created
              ? {
                  session: { id: created.session.id },
                  user: { id: created.user.id },
                }
              : null,
          },
        });
      } catch (error) {
        // A missing verification record fails closed: the action still asks again.
        console.error(
          "No se pudo registrar la verificación con passkey",
          error instanceof Error ? error.name : "unknown",
        );
      }
    }),
  },
  // `/api/verification/password` judges passwords with its own limit, and nobody
  // lists sessions: neither route has to answer.
  disabledPaths: ["/verify-password", "/list-sessions"],
  session: {
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60,
    // Passkey changes already ask for a verification of the last 5 minutes.
    freshAge: 0,
  },
};
// One web replica: the built-in in-memory rate limiter covers authentication endpoints.
const server = betterAuth({ ...config, rateLimit: { enabled: true } });
let lastRegistration: Promise<unknown> = Promise.resolve();
export const auth = {
  ...server,
  /**
   * Registrations run one at a time. Two simultaneous ones could both find an
   * account without passkeys and be accepted with only the password.
   */
  handler(request: Request): Promise<Response> {
    if (!new URL(request.url).pathname.endsWith(VERIFY_REGISTRATION))
      return server.handler(request);
    const response = lastRegistration.then(() => server.handler(request));
    lastRegistration = response.catch(() => undefined);
    return response;
  },
};
export const bootstrapAuth = betterAuth({
  ...config,
  emailAndPassword: { ...config.emailAndPassword, disableSignUp: false },
  rateLimit: { enabled: true },
});
