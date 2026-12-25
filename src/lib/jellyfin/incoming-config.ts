import type { JellyfinIncomingApp } from "./types";

export type IncomingAppConfig = {
  app: JellyfinIncomingApp;
  url: string;
  apiKey: string;
};

/** Spanish versions go first: they win when a title is in both. */
export const incomingAppVariables = [
  { app: "seerr", url: "SEERR_URL", key: "SEERR_API_KEY" },
  { app: "radarr", url: "RADARR_URL", key: "RADARR_API_KEY" },
  { app: "radarr-vo", url: "RADARR_VO_URL", key: "RADARR_VO_API_KEY" },
  { app: "sonarr", url: "SONARR_URL", key: "SONARR_API_KEY" },
  { app: "sonarr-vo", url: "SONARR_VO_URL", key: "SONARR_VO_API_KEY" },
] as const satisfies { app: JellyfinIncomingApp; url: string; key: string }[];

/** Names the variable and never its value. */
export class IncomingConfigError extends Error {
  constructor(
    readonly variable: string,
    readonly reason: "missing" | "invalid",
  ) {
    super(`Configuración no válida: ${variable} (${reason})`);
    this.name = "IncomingConfigError";
  }
}

function baseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  return url.toString().replace(/\/+$/, "");
}

/** One app, or null when neither of its two variables is set. */
export function incomingAppConfig(
  { app, url: urlName, key: keyName }: (typeof incomingAppVariables)[number],
  env: Record<string, string | undefined> = process.env,
): IncomingAppConfig | null {
  const raw = env[urlName]?.trim();
  const apiKey = env[keyName]?.trim();
  if (!raw && !apiKey) return null;
  if (!raw) throw new IncomingConfigError(urlName, "missing");
  if (!apiKey) throw new IncomingConfigError(keyName, "missing");
  const url = baseUrl(raw);
  if (!url) throw new IncomingConfigError(urlName, "invalid");
  // Seerr keys are base64; the others, hexadecimal.
  if (!/^[A-Za-z0-9_+/=-]+$/.test(apiKey))
    throw new IncomingConfigError(keyName, "invalid");
  return { app, url, apiKey };
}

export function incomingConfig(
  env: Record<string, string | undefined> = process.env,
): IncomingAppConfig[] {
  return incomingAppVariables.flatMap(
    (variables) => incomingAppConfig(variables, env) ?? [],
  );
}
