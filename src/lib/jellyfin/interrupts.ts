import { applications } from "../apps";
import type { Container } from "../types";

const { container: jellyfin } = applications.find(
  ({ host }) => host === "jellyfin",
)!;

/**
 * True when the action cuts what Jellyfin is playing on the host these
 * containers belong to. `id` is the container the action is for, if any.
 */
export function interruptsPlayback(
  action: unknown,
  containers: readonly Pick<Container, "id" | "name" | "state">[],
  id?: unknown,
): boolean {
  const target = containers.find(({ name }) => name === jellyfin);
  if (target?.state !== "running") return false;
  if (action === "reboot") return true;
  return (
    id === target.id &&
    (action === "restart" || action === "stop" || action === "update-container")
  );
}
