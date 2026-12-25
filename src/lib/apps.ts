import { containerHealth } from "./containers";
import type { Container } from "./types";

export type Application = {
  name: string;
  host: string;
  /** Contenedor de media-stack que sirve la app; sin él no hay estado. */
  container?: string;
  description: string;
  letter: string;
  tone: "accent" | "gain" | "lilac" | "peach";
};

export const applications: Application[] = [
  {
    name: "Jellyfin",
    host: "jellyfin",
    container: "jellyfin",
    description: "Películas, series y sesiones de reproducción.",
    letter: "J",
    tone: "lilac",
  },
  {
    name: "Peticiones",
    host: "request",
    container: "seerr",
    description: "Descubre contenido y pide lo que te apetezca ver.",
    letter: "P",
    tone: "peach",
  },
  {
    name: "Radarr ES",
    host: "radares",
    container: "radarr",
    description: "Biblioteca y descargas de películas en español.",
    letter: "R",
    tone: "accent",
  },
  {
    name: "Radarr VO",
    host: "radarvo",
    container: "radarr-vo",
    description: "Películas en versión original.",
    letter: "R",
    tone: "accent",
  },
  {
    name: "Sonarr ES",
    host: "sonares",
    container: "sonarr",
    description: "Series, temporadas y próximos episodios.",
    letter: "S",
    tone: "gain",
  },
  {
    name: "Sonarr VO",
    host: "sonarvo",
    container: "sonarr-vo",
    description: "Series en versión original.",
    letter: "S",
    tone: "gain",
  },
  {
    name: "qBittorrent",
    host: "qbittorrent",
    container: "qbittorrent",
    description: "Transferencias, colas y actividad de torrents.",
    letter: "q",
    tone: "lilac",
  },
  {
    name: "Qui",
    host: "qui",
    container: "qui",
    description: "Otra vista de tus descargas.",
    letter: "Q",
    tone: "lilac",
  },
  {
    name: "Bazarr",
    host: "bazarr",
    container: "bazarr",
    description: "Subtítulos para películas y series.",
    letter: "B",
    tone: "peach",
  },
  {
    name: "Prowlarr",
    host: "prowlarr",
    container: "prowlarr",
    description: "Indexadores y búsquedas.",
    letter: "P",
    tone: "accent",
  },
  {
    name: "Jackett",
    host: "jackett",
    container: "jackett",
    description: "Conexiones con indexadores.",
    letter: "J",
    tone: "gain",
  },
  {
    name: "Filebrowser",
    host: "file",
    container: "filebrowser",
    description: "Explorador de los archivos del NAS.",
    letter: "F",
    tone: "peach",
  },
  {
    name: "Beszel",
    host: "beszel",
    container: "beszel",
    description: "Tu monitorización existente.",
    letter: "B",
    tone: "gain",
  },
  {
    name: "Finanzas",
    host: "finance",
    description: "Tu espacio de finanzas personales.",
    letter: "f",
    tone: "accent",
  },
  {
    name: "Balance",
    host: "balance",
    description: "Tu aplicación de balance.",
    letter: "b",
    tone: "peach",
  },
];

export type ServiceStatus =
  | "healthy"
  | "running"
  | "starting"
  | "unhealthy"
  | "stopped"
  | "unknown";

export function serviceStatus(
  app: Application,
  containers: Container[] | undefined,
): ServiceStatus {
  const container = app.container
    ? containers?.find((c) => c.name === app.container)
    : undefined;
  if (!container) return "unknown";
  if (container.state !== "running") return "stopped";
  const health = containerHealth(container);
  return health === "none" ? "running" : health;
}
