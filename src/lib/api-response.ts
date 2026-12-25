const fallback = "El servidor no ha respondido correctamente. Inténtalo de nuevo.";

/**
 * Reads an API response: the body on 2xx, otherwise an Error with the server's
 * `error`. A body that is not JSON (a proxy's 502 page) gets the fallback.
 */
export async function readJson<T>(response: Response): Promise<T> {
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // A cancelled read is not a bad answer.
    if (error instanceof DOMException) throw error;
    throw new Error(fallback);
  }
  if (response.ok) return body as T;
  const message = (body as { error?: unknown } | null)?.error;
  throw new Error(typeof message === "string" && message ? message : fallback);
}

/**
 * What to show for a caught error. The browser's own errors ("Failed to
 * fetch", a refused push subscription) are in its language: use the fallback.
 */
export function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error &&
    !(error instanceof TypeError || error instanceof DOMException)
    ? error.message
    : fallback;
}

const authMessages: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "Correo o contraseña incorrectos",
  PASSKEY_NOT_FOUND: "Passkey no reconocida",
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED:
    "Este dispositivo ya tiene una passkey registrada",
  SESSION_NOT_FRESH: "Cierra sesión y vuelve a entrar para continuar",
};

/** Better Auth answers in English: translate its code, never show its text. */
export function authErrorMessage(
  error: { code?: string; status?: number },
  fallback: string,
) {
  if (error.status === 429)
    return "Demasiados intentos. Espera un momento y vuelve a probar.";
  return authMessages[error.code ?? ""] ?? fallback;
}
