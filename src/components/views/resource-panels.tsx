import { bytes, percent } from "@/lib/format";
import type { Metrics, Overview } from "@/lib/types";
import { Panel } from "../ui";
import styles from "./overview.module.css";
import {
  Meter,
  levelTone,
  occupation,
  volumeLevel,
} from "./shared";

export function volumesOf(metrics: Metrics) {
  if (metrics.filesystems?.length)
    return metrics.filesystems.map((volume) => ({
      ...volume,
      root: volume.name,
    }));
  return metrics.disks;
}

export function VolumesPanel({
  metrics,
  settings,
}: {
  metrics: Metrics;
  settings: Overview["settings"];
}) {
  const volumes = volumesOf(metrics);
  return (
    <Panel id="volumes-title" title="Volúmenes">
      <div className="table-scroll">
        <table className={`data-table ${styles.table}`} data-volume-table="">
          <thead>
            <tr>
              <th scope="col">Volumen</th>
              <th scope="col">Libre</th>
              <th scope="col">Uso</th>
            </tr>
          </thead>
          <tbody>
            {volumes.map((volume) => {
              const used = occupation(volume);
              const level = volumeLevel(used, settings.disk);
              const tone = levelTone[level];
              return (
                <tr
                  key={volume.root}
                  data-volume={volume.root}
                  data-level={level}
                >
                  <td className="name-cell">
                    <strong>{volume.name}</strong>
                    <span className="row-meta">
                      {bytes(volume.free)} libres
                    </span>
                  </td>
                  <td>
                    {bytes(volume.free)}{" "}
                    <span className="muted">de {bytes(volume.total)}</span>
                  </td>
                  <td className={styles.compactValue}>
                    <span className={styles.usage}>
                      <Meter
                        label={`Ocupación de ${volume.name}`}
                        value={used}
                        tone={tone}
                      />
                      <span className={level === "normal" ? "" : tone}>
                        {percent(Math.round(used))}
                      </span>
                    </span>
                  </td>
                </tr>
              );
            })}
            {!volumes.length && (
              <tr className="empty-row">
                <td colSpan={3}>Sin volúmenes</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
