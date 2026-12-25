"use client";
import { useId, useState } from "react";
import type { MaintenanceReview } from "@/lib/maintenance";
import type { SnapshotState } from "@/lib/maintenance-polling";
import { maintenanceDate, securityPinReason, securityReviewReason, securityReviewRows } from "@/lib/security-review";
import { ChevronDown } from "lucide-react";
import { Panel } from "../ui";
import { useHostScope } from "../host-context";
import { useMaintenanceSnapshot } from "./use-maintenance-snapshot";
import styles from "./security-review.module.css";

export function SecurityReview() {
  const state = useMaintenanceSnapshot();
  const { key } = useHostScope();
  return <SecurityReviewContent key={key} state={state} />;
}

export function SecurityReviewContent({ state }: { state: SnapshotState }) {
  const { snapshot, stale, phase } = state;
  const [selected, select] = useState<string>();
  const detailId = useId();
  const rows = securityReviewRows(snapshot?.security.review ?? []);
  const active = rows.find(({ name }) => name === selected) ?? rows[0];
  const degraded = !!snapshot?.degraded.includes("security");
  const dockerUnavailable = snapshot?.containers?.available === false;
  return (
    <Panel id="security-review-heading" title="Candidatos de seguridad" count={snapshot && !degraded ? rows.length : undefined}>
      <div data-phase={phase} data-stale={stale || undefined} data-degraded={degraded || undefined}>
        {(stale || degraded || dockerUnavailable || snapshot?.security.pending) && (
          <div className={styles.status}>
            {stale && <p role="status">Datos anteriores · {maintenanceDate(snapshot ? new Date(snapshot.timestamp * 1000).toISOString() : null)}</p>}
            {degraded && <p role="status">Datos de seguridad incompletos.</p>}
            {dockerUnavailable && <p role="status">No se pudo comprobar qué imágenes están en ejecución.</p>}
            {snapshot?.security.pending && <p role="status">Actualización en curso · {snapshot.security.pending.service}</p>}
          </div>
        )}
        {!snapshot ? (
          <p className={styles.body} role="status">{phase === "loading" ? "Cargando candidatos…" : "No se pudieron cargar los candidatos."}</p>
        ) : !rows.length ? (
          <p className={styles.body} data-security-review-empty="">
            {stale || degraded ? "Sin candidatos en los datos recibidos." : "Sin candidatos pendientes."}
          </p>
        ) : (
          <div className={styles.split}>
            <ul className={styles.list} aria-label="Contenedores con candidatas">
              {rows.map(({ name }) => (
                <li key={name}>
                  <button
                    type="button"
                    className={styles.candidate}
                    aria-pressed={name === active.name}
                    aria-controls={detailId}
                    data-security-review={name}
                    onClick={() => select(name)}
                  >
                    {name}
                  </button>
                </li>
              ))}
            </ul>
            <CandidateDetail key={active.name} id={detailId} {...active} />
          </div>
        )}
      </div>
    </Panel>
  );
}

function CandidateDetail({ id, name, review }: { id: string; name: string; review: MaintenanceReview }) {
  const reason = securityReviewReason(review.reason);
  return (
    <div id={id} className={styles.details} data-security-review-detail={name} data-reason={reason.code} aria-live="polite">
      <h3>{name}</h3>
      <p className="mono soft">{review.from ?? "Desconocida"} → {review.to ?? "Desconocida"}</p>
      <ul className={styles.metrics}>
        <li data-cves-fixed={review.cves}>{review.cves} CVE {review.cves === 1 ? "grave corregida" : "graves corregidas"}</li>
        <li className={review.newSevere ? "peach" : "soft"} data-cves-new={review.newSevere}>
          {review.newSevere} CVE {review.newSevere === 1 ? "grave nueva o agravada" : "graves nuevas o agravadas"}
        </li>
      </ul>
      {reason.label && <strong>{reason.label}</strong>}
      <p>{reason.next}</p>
      {(review.verifiedAt || review.reason) && (
        <details className={styles.technical} data-review-analysis="">
          <summary>
            Detalles del análisis
            <ChevronDown className="chevron-down" aria-hidden="true" />
          </summary>
          {review.verifiedAt && <p className={styles.note}>{maintenanceDate(review.verifiedAt)}</p>}
          {review.reason && <p>{review.reason}</p>}
        </details>
      )}
    </div>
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
