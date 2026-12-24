import type { HomeServiceGroupId } from "./home-types";

/** Groups of Inicio in display order. Safe to import from client code. */
export const SERVICE_GROUPS: readonly {
  id: HomeServiceGroupId;
  label: string;
}[] = [
  { id: "watch", label: "Ver y pedir" },
  { id: "organize", label: "Organizar" },
  { id: "search", label: "Buscar" },
  { id: "download", label: "Descargar" },
  { id: "convert", label: "Convertir" },
  { id: "support", label: "Soporte" },
];

export const SERVICE_GROUP_LABELS = Object.fromEntries(
  SERVICE_GROUPS.map((group) => [group.id, group.label]),
) as Record<HomeServiceGroupId, string>;

const PATTERNS: readonly [RegExp, HomeServiceGroupId][] = [
  [/^(jellyfin|seerr|jellyseerr)$/i, "watch"],
  [/^(radarr|sonarr|bazarr)/i, "organize"],
  [/^(prowlarr|jackett|flaresolverr)$/i, "search"],
  [/^(qbittorrent.*|qui|gluetun)$/i, "download"],
  [/^tdarr/i, "convert"],
];

/** Group of a container by its name; anything unknown is support. */
export function serviceGroupOf(container: string): HomeServiceGroupId {
  return (
    PATTERNS.find(([pattern]) => pattern.test(container))?.[1] ?? "support"
  );
}
