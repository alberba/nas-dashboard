import type { MaintenancePinReason, MaintenanceReview } from "./maintenance";

const reasons = {
  "major version: manual review": ["major", "Cambio de versión principal", "Revisa la compatibilidad y las migraciones antes de actualizar."],
  "candidate introduces or escalates HIGH/CRITICAL CVEs": ["regression", "La candidata introduce o agrava CVEs graves", "Mantén la versión actual y revisa una candidata que corrija las vulnerabilidades sin introducir estas regresiones."],
  "App data is shared with another running container": ["shared-data", "Datos compartidos con otro contenedor", "Prepara una actualización coordinada en el host: otro contenedor en ejecución escribe en estos datos."],
  "App data in a named volume requires manual review": ["named-volume", "Datos en un volumen que requiere revisión", "Revisa el volumen y prepara una copia y una actualización manual en el host."],
  "missing healthcheck or current app is unhealthy": ["health", "La salud actual no permite una actualización automática", "Comprueba la aplicación y su healthcheck en el host antes de actualizar."],
  "stale comparison": ["stale", "La comparación ha caducado", "Necesitas un análisis nuevo antes de decidir sobre esta candidata."],
  "running image changed since scan": ["changed-image", "La imagen en ejecución cambió después del análisis", "Compara la imagen actual con la candidata antes de decidir."],
  "unknown or prerelease version": ["unknown-version", "Versión desconocida o preliminar", "Revisa la versión candidata y su compatibilidad en el repositorio."],
  "unclassified version change": ["unclassified", "Cambio de versión sin clasificar", "Revisa las versiones y las notas de publicación antes de actualizar."],
  "volume configuration differs from the running app": ["volume-change", "Los volúmenes difieren de la configuración", "Revisa los montajes y las copias de datos en el host antes de actualizar."],
  "environment differs from the running app": ["environment-change", "La configuración difiere de la aplicación en ejecución", "Revisa las variables de configuración en el host antes de actualizar."],
} as const;

export function securityReviewReason(raw: string | null) {
  const reason = raw?.replace(/^manual:\s*/, "").trim() ?? "";
  const known = reasons[reason as keyof typeof reasons];
  return known
    ? { code: known[0], label: known[1], next: known[2] }
    : {
        code: reason ? "unknown" : "unrecorded",
        label: reason ? "Requiere revisión manual" : null,
        next: "Revisa las versiones y el registro en el host.",
      };
}

/** Older agents can still return multiple comparisons for one container. */
export function securityReviewRows(reviews: MaintenanceReview[]) {
  const rows = new Map<string, MaintenanceReview>();
  const newestFirst = [...reviews].sort(
    (a, b) => (Date.parse(b.verifiedAt ?? "") || 0) - (Date.parse(a.verifiedAt ?? "") || 0),
  );
  for (const review of newestFirst) {
    for (const name of review.names) {
      if (!rows.has(name)) rows.set(name, review);
    }
  }
  return Array.from(rows, ([name, review]) => ({ name, review }));
}

/** One line on why a security pin exists, for older pins too. */
export function securityPinReason(reason: MaintenancePinReason | null | undefined) {
  if (!reason) return "Motivo no registrado";
  const cves = reason.cves === 1 ? "1 CVE" : `${reason.cves} CVE`;
  const critical = reason.critical
    ? `, ${reason.critical} ${reason.critical === 1 ? "crítica" : "críticas"}`
    : "";
  const parts = [reason.cves ? `Corrige ${cves}${critical}` : "Sin CVE registradas"];
  if (reason.from) parts.push(`sustituye a ${reason.from}`);
  if (reason.since) parts.push(maintenanceDate(reason.since));
  return parts.join(" · ");
}

export function maintenanceDate(value: string | null) {
  return value
    ? new Date(value).toLocaleString("es", { timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short" }) + " · Madrid"
    : "Fecha no disponible";
}
