"use client";
import type { Alert, Metrics, Overview } from "@/lib/types";
import type { HomeOverview } from "@/lib/home-types";
import type { ActionRequest } from "../action-request";
import { Attention } from "../home/attention";
import { Availability } from "../home/availability";
import { ResourceCards } from "../home/resource-cards";
import { Storage } from "../home/storage";
import { WeeklyChanges } from "../home/weekly-changes";
import type { IncidentHubAction } from "./alerts";
import type { Navigate } from "./routes";
import { useHostRead } from "./use-host-read";
import styles from "../home/home.module.css";

/** Inicio: what fails, how full it is, how it is going and how it has been. */
export function SummaryView({
  data,
  metrics,
  connected,
  disabled,
  request,
  onIncident,
  navigate,
}: {
  data: Overview;
  metrics: Metrics;
  connected: boolean;
  /** Actions on the host are not possible right now. */
  disabled: boolean;
  request: (action: ActionRequest) => void;
  onIncident: (alert: Alert, action: IncidentHubAction) => Promise<boolean>;
  navigate: Navigate;
}) {
  const { data: home, error } = useHostRead<HomeOverview>("/api/home");
  return (
    <div className={styles.home} data-home={home ? "ready" : error ? "error" : "loading"}>
      <div className={styles.top}>
        <Attention
          alerts={data.alerts}
          containers={metrics.containers}
          connected={connected}
          disabled={disabled}
          request={request}
          onIncident={onIncident}
          navigate={navigate}
        />
        <Storage
          disks={metrics.disks}
          threshold={data.settings.disk}
          navigate={navigate}
        />
      </div>
      <ResourceCards
        metrics={metrics}
        connected={connected}
        day={home?.day ?? null}
        navigate={navigate}
      />
      {home && home.week.length > 0 && <WeeklyChanges changes={home.week} />}
      {home && home.availability.uptime !== null && (
        <Availability availability={home.availability} />
      )}
      {!home && error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
