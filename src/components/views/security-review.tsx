"use client";
import type { MaintenanceReview } from "@/lib/maintenance";
import type { SnapshotState } from "@/lib/maintenance-polling";
import { maintenanceDate, securityPinReason, securityReviewReason } from "@/lib/security-review";
import { ChevronDown } from "lucide-react";
import { UpdateRow } from "./update-row";
import { useMaintenanceSnapshot } from "./use-maintenance-snapshot";
import styles from "./security-review.module.css";
import updates from "./updates.module.css";

/** What keeps the security candidates from being complete or final. */
export function SecurityNotes({ state: { snapshot } }: { state: SnapshotState }) {
  if (!snapshot) return null;
  const notes = [
    snapshot.degraded.includes("security") && ["degraded", "Los datos de seguridad están incompletos."],
    snapshot.containers?.available === false && ["docker", "No se pudo comprobar qué imágenes están en ejecución."],
    snapshot.security.pending && ["pending", `Actualización de seguridad en curso: ${snapshot.security.pending.service}`],
  ].filter((note) => !!note);
  return notes.map(([id, text]) => (
    <p key={id} className={updates.note} role="status" data-security-note={id}>
      {text}
    </p>
  ));
}

/** A newer image that fixes vulnerabilities but needs a person to look at it. */
export function SecurityDecision({ name, review }: { name: string; review: MaintenanceReview }) {
  const reason = securityReviewReason(review.reason);
  const fixed = `${review.cves} ${review.cves === 1 ? "fallo grave corregido" : "fallos graves corregidos"}`;
  const added = review.newSevere ? `, ${review.newSevere} ${review.newSevere === 1 ? "nuevo" : "nuevos"}` : "";
  return (
    <UpdateRow
      name={name}
      change={`${review.from ?? "Desconocida"} → ${review.to ?? "Desconocida"}`}
      state={fixed + added}
      tone={review.newSevere ? "peach" : "muted"}
      data-security-review={name}
      data-reason={reason.code}
      data-cves-fixed={review.cves}
      data-cves-new={review.newSevere}
    >
      {reason.label && <strong>{reason.label}</strong>}
      <p>{reason.next}</p>
      {review.verifiedAt && <p className="muted">Analizado el {maintenanceDate(review.verifiedAt)}</p>}
      {/* Without a known label, the raw text is all there is to go by. */}
      {reason.code === "unknown" && <p className="mono muted">{review.reason}</p>}
    </UpdateRow>
  );
}

export function SecurityPins() {
  const { snapshot, stale, phase } = useMaintenanceSnapshot();
  return <details className={`data-panel ${styles.disclosure}`} data-security-pins="">
    <summary className="panel-head">
      <h2>
        Versiones fijadas
        <span className="panel-count">{snapshot ? snapshot.security.pins.length : "Sin datos"}</span>
      </h2>
      <ChevronDown className="chevron-down" aria-hidden="true" />
    </summary>
    <div className={styles.pins}>
      {stale && <p role="status">Sin actualizar · datos anteriores.</p>}
      {!snapshot ? <p>{phase === "loading" ? "Cargando…" : "No se pudieron obtener las versiones fijadas."}</p> : <>
        {snapshot.degraded.includes("security") && <p role="status">Datos de seguridad incompletos.</p>}
        <ul className={styles.list}>{snapshot.security.pins.map((pin) => <li className={styles.pin} key={pin.service} data-security-pin={pin.service}><strong>{pin.service}</strong><span className="soft">{pin.version ?? pin.image}</span><p className={styles.pinReason} data-pin-reason={pin.reason ? "recorded" : "unrecorded"}>{securityPinReason(pin.reason)}</p><p className={`mono ${styles.pinReason}`}>{pin.image}</p></li>)}</ul>
        {!snapshot.security.pins.length && <p>No hay versiones fijadas en los datos recibidos.</p>}
      </>}
    </div>
  </details>;
}
