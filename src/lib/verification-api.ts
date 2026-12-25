import { isAPIError } from "better-auth/api";
import { z } from "zod";
import { BodyTooLarge, readJsonBody } from "./request-body";
import {
  requiresVerificationForIntent,
} from "./sensitive-actions";
import type { IntentActionId } from "./telegram-intents";
import {
  passkeyChangeMethod,
  recordRecentVerification,
  requireRecentVerification,
  verificationMethodForRequest,
  verificationState,
  type VerificationSession,
  type VerificationStore,
} from "./verification";

const noStore = { "Cache-Control": "no-store" };
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: noStore });

export type VerifyPassword = (input: {
  body: { password: string };
  headers: Headers;
}) => Promise<unknown>;

export type HasPasskey = (userId: string) => Promise<boolean>;
/** Without a lookup the account counts as having one: the stricter answer. */
const assumePasskey: HasPasskey = async () => true;

const MAX_PASSWORD_ATTEMPTS = 5;
const PASSWORD_WINDOW_MS = 60_000;

/**
 * Recent password attempts per user. Better Auth only rate limits its HTTP
 * endpoints, not `auth.api`. In memory is enough with a single web replica.
 */
const passwordAttempts = new Map<string, number[]>();

function isInvalidPassword(error: unknown) {
  return isAPIError(error) && error.body?.code === "INVALID_PASSWORD";
}

/** `?for=passkeys` answers for adding or deleting a passkey. */
export async function handleVerificationStatus({
  request,
  session,
  store,
  now = new Date(),
  hasPasskey = assumePasskey,
}: {
  request: Request;
  session: VerificationSession;
  store: VerificationStore;
  now?: Date;
  hasPasskey?: HasPasskey;
}) {
  const method =
    new URL(request.url).searchParams.get("for") === "passkeys"
      ? passkeyChangeMethod(await hasPasskey(session.user.id))
      : verificationMethodForRequest(request);
  return json(
    verificationState(await store.find(session.session.id), method, now),
  );
}

export async function handlePasswordVerification({
  request,
  session,
  store,
  now = new Date(),
  verifyPassword,
  hasPasskey = assumePasskey,
}: {
  request: Request;
  session: VerificationSession;
  store: VerificationStore;
  now?: Date;
  verifyPassword: VerifyPassword;
  hasPasskey?: HasPasskey;
}) {
  // On the primary host the password only serves to add the first passkey: the
  // record says "password", which no other action accepts there.
  const method = "password";
  if (
    verificationMethodForRequest(request) !== method &&
    (await hasPasskey(session.user.id))
  )
    return json(
      {
        code: "password_not_allowed",
        method: "passkey",
        error: "Este dominio utiliza passkeys para confirmar la identidad.",
      },
      403,
    );

  let password: string;
  try {
    ({ password } = z
      .object({ password: z.string().min(1).max(128) })
      .parse(await readJsonBody(request)));
  } catch (error) {
    // An oversized body is not "invalid data": the catch-all answers 413.
    if (error instanceof BodyTooLarge) throw error;
    return json({ error: "Datos no válidos" }, 400);
  }

  const at = now.getTime();
  const attempts = (passwordAttempts.get(session.user.id) ?? []).filter(
    (time) => at - time < PASSWORD_WINDOW_MS,
  );
  if (attempts.length >= MAX_PASSWORD_ATTEMPTS)
    return json(
      {
        code: "too_many_attempts",
        method,
        error: "Demasiados intentos. Espera un minuto y vuelve a probar.",
      },
      429,
    );
  // Counted before verifying, so simultaneous attempts cannot exceed the limit.
  attempts.push(at);
  passwordAttempts.set(session.user.id, attempts);

  try {
    await verifyPassword({ body: { password }, headers: request.headers });
  } catch (error) {
    if (!isInvalidPassword(error)) {
      // The password was never judged: the attempt does not count.
      const current = passwordAttempts.get(session.user.id);
      const index = current?.indexOf(at) ?? -1;
      if (index >= 0) current!.splice(index, 1);
      throw error;
    }
    return json(
      {
        code: "invalid_password",
        method,
        error: "La contraseña no es correcta.",
      },
      403,
    );
  }

  passwordAttempts.delete(session.user.id);
  return json(await recordRecentVerification(store, session, "password", now));
}

/**
 * The only source of truth is the server-side record created after Better Auth
 * verified a passkey or after the password route verified the current session.
 * Headers or body fields sent by the client are never consulted.
 */
export async function guardSensitiveAction({
  request,
  session,
  store,
  now = new Date(),
}: {
  request: Request;
  session: VerificationSession;
  store: VerificationStore;
  now?: Date;
}) {
  const method = verificationMethodForRequest(request);
  const failure = await requireRecentVerification(
    store,
    session,
    method,
    now,
  );
  return failure ? json(failure, 403) : null;
}

/**
 * Guard of the Telegram handoff. The decision comes from the action stored in
 * the intent and from the phase 6 manifest, never from the request body, and a
 * protected action is then judged by the same recent-verification rule as any
 * other (`guardSensitiveAction`). A session that is not the intent's owner gets
 * the same 404 as an unknown token, so intents cannot be enumerated.
 */
export async function guardIntentAction({
  request,
  session,
  store,
  intent,
  now = new Date(),
}: {
  request: Request;
  session: VerificationSession;
  store: VerificationStore;
  intent: { userId: string; action: IntentActionId };
  now?: Date;
}) {
  if (session.user.id !== intent.userId)
    return json(
      { error: "El aviso no existe o ya no está disponible", code: "intent_unknown" },
      404,
    );
  if (!requiresVerificationForIntent(intent.action)) return null;
  return guardSensitiveAction({ request, session, store, now });
}
