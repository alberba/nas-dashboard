import { bytes } from "@/lib/format";
import type { Metrics } from "@/lib/types";
import type { Navigate } from "../views/routes";
import { levelTone, occupation, volumeLevel } from "../views/shared";
import styles from "./storage.module.css";

/** How full each volume is, the fullest one first and largest. */
export function Storage({
  disks,
  threshold,
  navigate,
}: {
  disks: Metrics["disks"];
  threshold: number;
  navigate: Navigate;
}) {
  const volumes = disks
    .map((disk) => ({ ...disk, used: occupation(disk) }))
    .sort((a, b) => b.used - a.used);
  return (
    <section className={styles.card} aria-labelledby="storage-title">
      <h2 id="storage-title" className={styles.heading}>
        Almacenamiento
      </h2>
      {volumes.length === 0 && <p className={styles.empty}>Sin datos</p>}
      <ul className={styles.volumes} data-count={volumes.length}>
        {volumes.map((disk) => {
          const level = volumeLevel(disk.used, threshold);
          return (
            <li key={disk.root}>
              <button
                type="button"
                className={styles.volume}
                data-volume={disk.name}
                data-level={level}
                onClick={() => navigate("resources")}
              >
                <span className={styles.name}>{disk.name}</span>
                <strong
                  className={level === "normal" ? undefined : levelTone[level]}
                >
                  {Math.round(disk.used)}
                  <small>%</small>
                </strong>
                <span className={styles.free} data-free={disk.free}>
                  {bytes(disk.free)} libres
                </span>
                <span
                  className={`${styles.meter} ${levelTone[level]}`}
                  aria-hidden="true"
                >
                  <i
                    style={{ inlineSize: `${Math.min(100, Math.max(0, disk.used))}%` }}
                  />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
