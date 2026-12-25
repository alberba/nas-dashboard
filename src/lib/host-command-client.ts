import type { HostCommand, HostCommandResult } from "./host-command-contract";
import type { HostStatus } from "./types";

/** Backups and app wiring only exist on the `instance` host. */
export function commandAvailable(
  command: HostCommand,
  role: HostStatus["role"] | undefined,
) {
  return (
    role === "instance" ||
    (command !== "backup-now" && command !== "reconnect-apps")
  );
}

/** What a finished `check-health` found wrong; empty when all is well. */
export function healthFailures(data: unknown): string[] {
  const result = (data as { result?: HostCommandResult } | null)?.result;
  if (result?.command !== "check-health") return [];
  const { vpn, apps } = result.health;
  return [
    ...(vpn.applicable && !vpn.connected ? ["VPN sin conexión"] : []),
    ...apps
      .filter((app) => !app.healthy)
      .map((app) => `${app.name ?? app.service ?? "Una app"} falla`),
  ];
}

/**
 * Sends a host command that needs no verification (`check-health`, D-03) with
 * a fresh Idempotency-Key. A network error propagates: the caller treats it as
 * pending, since the request may have reached the hub.
 */
export async function sendHostCommand(
  endpoint: string,
  command: HostCommand,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": crypto.randomUUID(),
    },
    body: JSON.stringify({ command }),
  });
  let data: unknown = {};
  try {
    data = await response.json();
  } catch {
    // A non-JSON body leaves `data` empty.
  }
  return { ok: response.ok, status: response.status, data };
}
