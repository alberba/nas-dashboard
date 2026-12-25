"use client";
import { useState } from "react";
import type { DeploymentsRetained } from "@/lib/deployments";
import { useHostScope } from "../host-context";
import type { SensitiveActionRequest } from "../sensitive-action/sensitive-action";
import styles from "./updates.module.css";

/** Why a release has not been installed, for retained releases and blockers. */
export const releaseReasons: Record<string, string> = {
  "dirty-checkout": "El checkout tiene cambios sin commit",
  "missing-configuration": "Faltan ajustes",
  "release-recovery-pending": "Transacción pendiente",
  "security-recovery-pending": "Recuperación de seguridad pendiente",
  "checkout-unavailable": "Checkout no disponible",
  "missing-manifest": "Falta el manifiesto de despliegue",
  "invalid-manifest": "Manifiesto no válido",
  "previously-failed": "El intento anterior falló",
  "blocked-by-previous-release": "Bloqueada por la release anterior",
};

/**
 * Asks for the settings a release needs; the values are written once and never
 * read back. The dialog belongs to the page: inside this form its own form
 * would submit natively, and the release can leave the list while it is open.
 */
export function ReleaseSettings({
  release,
  request,
}: {
  release: DeploymentsRetained;
  request: (action: SensitiveActionRequest) => void;
}) {
  const { host, canMutate, withHost } = useHostScope();
  const [values, setValues] = useState<Record<string, string>>({});
  const [ack, setAck] = useState(false);
  const [result, setResult] = useState("");
  if (!release.missingSettings.length) return null;
  return (
    <form
      data-release-settings={release.release}
      onSubmit={(e) => {
        e.preventDefault();
        request({
          title: `Guardar ajustes de ${release.release}`,
          consequences: [
            {
              tone: "ok",
              text: "Solo se añaden claves ausentes; se conserva una copia previa.",
            },
            {
              tone: "warn",
              text: "El seguidor podrá desplegar la release en su próximo ciclo.",
            },
          ],
          confirmLabel: "Guardar ajustes",
          endpoint: withHost("/api/deployments/settings"),
          body: {
            release: release.release,
            values,
            acknowledgedManualSteps: ack,
          },
          acknowledgement: release.manualSteps.length
            ? "He leído los pasos manuales"
            : undefined,
          onSettled: (outcome) => {
            if (outcome.status === "succeeded") setValues({});
            setResult(
              outcome.status === "pending"
                ? "Pendiente de verificar"
                : outcome.status === "succeeded"
                  ? "Guardado"
                  : "No se guardaron los ajustes",
            );
            window.dispatchEvent(new Event("maintenance-refresh"));
          },
        });
      }}
      className={styles.settings}
    >
      {release.missingSettings.map((name) => (
        <label key={name}>
          <span className="mono">{name}</span>
          <input
            required
            autoComplete="off"
            name={name}
            type={release.secretSettings.includes(name) ? "password" : "text"}
            value={values[name] ?? ""}
            onChange={(e) => setValues({ ...values, [name]: e.target.value })}
          />
          <span className="subtle">
            Se escribe en .env y no se vuelve a mostrar.
          </span>
        </label>
      ))}
      {release.manualSteps.length > 0 && (
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
          />{" "}
          He leído los pasos manuales
        </label>
      )}
      <button
        className="primary"
        disabled={
          !canMutate ||
          host?.role !== "instance" ||
          (release.manualSteps.length > 0 && !ack)
        }
      >
        Guardar ajustes
      </button>
      {result && <p role="status">{result}</p>}
    </form>
  );
}
