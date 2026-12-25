import type { Metrics, Overview } from "@/lib/types";
import { DisksPanel } from "./maintenance-extras";
import styles from "./overview.module.css";
import { ResourceExplorer } from "./resource-explorer";
import { VolumesPanel } from "./resource-panels";
import type { MeasureId } from "./routes";
import { MaintenanceSnapshotProvider } from "./use-maintenance-snapshot";

/** Recursos: how the host is going, who uses it and how its storage is. */
export function ResourcesView({
  data,
  metrics,
  range,
  loading,
  measure,
  onMeasure,
}: {
  data: Overview;
  metrics: Metrics;
  range: string;
  loading: boolean;
  measure: MeasureId;
  onMeasure: (measure: MeasureId) => void;
}) {
  return (
    <div className="page-stack">
      <ResourceExplorer
        data={data}
        metrics={metrics}
        range={range}
        loading={loading}
        chosen={measure}
        onChoose={onMeasure}
      />
      <div className="columns">
        <div className={`main-column ${styles.column}`}>
          <VolumesPanel metrics={metrics} settings={data.settings} />
        </div>
        <div className="side-column">
          <MaintenanceSnapshotProvider>
            <DisksPanel raid={metrics.raid} />
          </MaintenanceSnapshotProvider>
        </div>
      </div>
    </div>
  );
}
