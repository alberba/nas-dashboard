"use client";
import { useState } from "react";
import {
  appFilters,
  applications,
  serviceStatus,
  type ServiceStatus,
} from "@/lib/apps";
import type { Container } from "@/lib/types";
import { FilterChips, StatusDot, hasDot, type Tone } from "../ui";
import styles from "../files-apps.module.css";

const statusLabels: Record<ServiceStatus, string> = {
  healthy: "Activa, sana",
  running: "Activa",
  starting: "Arrancando",
  unhealthy: "Falla",
  stopped: "Detenida",
  unknown: "Sin dato",
};
const statusTones: Record<ServiceStatus, Tone> = {
  healthy: "gain",
  running: "gain",
  starting: "peach",
  unhealthy: "loss",
  stopped: "muted",
  unknown: "muted",
};
const filters = appFilters(applications);

export function AppsView({
  appDomain,
  containers,
}: {
  appDomain: string;
  /**
   * Contenedores conocidos de los hosts conectados (se buscan por nombre).
   * Sin ellos, cada app muestra «Sin dato».
   */
  containers?: Container[];
}) {
  const [filter, setFilter] = useState("all");
  const visible = filters.find((f) => f.id === filter)?.items ?? applications;

  return (
    <div className="page-stack" data-apps="">
      <FilterChips
        label="Filtrar aplicaciones por categoría"
        options={filters.map((f) => ({
          id: f.id,
          label: f.label,
          count: f.items.length,
        }))}
        value={filter}
        onSelect={setFilter}
      />
      <ul className={styles.apps} data-apps-table="">
        {visible.map((app) => {
          const status = serviceStatus(app, containers);
          const tone = statusTones[status];
          const url = `https://${app.host}.${appDomain}`;
          return (
            <li key={app.host} data-app={app.host} data-service={status}>
              <a
                href={url}
                title={`${app.host}.${appDomain}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span
                  className={`${styles.mark} ${app.tone}`}
                  aria-hidden="true"
                >
                  {app.letter}
                </span>
                <span className={styles.appText}>
                  <strong>{app.name}</strong>
                  <span className="muted">{app.description}</span>
                </span>
                {/* What works says nothing; only the exception is drawn. */}
                <span
                  className={
                    tone === "gain" ? "sr-only" : `${styles.service} ${tone}`
                  }
                >
                  {hasDot(tone) && <StatusDot tone={tone} />}
                  {statusLabels[status]}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
