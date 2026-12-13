"use client";
import { useEffect, useMemo, useState } from "react";
import type { Overview } from "@/lib/types";
import { Chart } from "../chart";
import { Panel } from "../ui";
import styles from "./overview.module.css";
import {
  containerColor,
  formatSeries,
  pivotContainers,
  rankedContainers,
  type ContainerHistoryRow,
  type Series,
} from "./series";

/** Spoken summary of a stacked chart: the total is what the layers add up to. */
function stackedDescription(points: ReturnType<typeof pivotContainers>, series: Series[]) {
  if (!series.length) return "Ningún contenedor coincide con el filtro";
  const totals = points
    .map((point) =>
      series.reduce((sum, s) => {
        const value = point[s.field];
        return sum + (typeof value === "number" && Number.isFinite(value) ? value : 0);
      }, 0),
    )
    .filter((_, i) =>
      series.some((s) => typeof points[i][s.field] === "number"),
    );
  if (!totals.length) return "Sin datos de contenedores en este periodo";
  const average = totals.reduce((a, b) => a + b, 0) / totals.length;
  const peak = Math.max(...totals);
  return `${series.length} contenedores apilados: total medio ${formatSeries(series[0].field, average, series[0].kind)}, pico ${formatSeries(series[0].field, peak, series[0].kind)}`;
}

const dockerCharts = [
  { id: "containers-cpu", metric: "cpu", title: "Uso de CPU de Docker" },
  { id: "containers-memory", metric: "memory", title: "Uso de memoria de Docker" },
] as const;

function stackedSeries(
  points: ReturnType<typeof pivotContainers>,
  metric: (typeof dockerCharts)[number]["metric"],
  filter: string,
): Series[] {
  const names = rankedContainers(points, metric, filter);
  return names.map((name, rank) => ({
    field: `${metric}:${name}`,
    label: name,
    color: containerColor(rank, names.length),
    kind: metric === "cpu" ? ("percent" as const) : ("bytes" as const),
  }));
}

/**
 * Docker containers, Beszel-style: every container stacked into CPU and
 * memory charts side by side, heaviest at the bottom, with a name filter.
 * The per-container endpoint stays for other callers.
 */
export function ContainerHistoryPanel({
  data,
  range,
}: {
  data: Overview;
  range: string;
}) {
  const [rows, setRows] = useState<ContainerHistoryRow[]>([]);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetch(
      `/api/containers-history?host=${encodeURIComponent(data.host.id)}&range=${range}`,
      { signal: controller.signal },
    )
      .then((response) => {
        if (!response.ok) throw new Error("containers history");
        return response.json();
      })
      .then((body) => {
        setRows(body.history ?? []);
        setError(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRows([]);
          setError(true);
        }
      });
    return () => controller.abort();
  }, [data.host.id, range]);

  const points = useMemo(() => pivotContainers(rows), [rows]);

  return (
    <Panel
      id="containers-history-title"
      title="Contenedores"
      tools={
        <input
          type="search"
          aria-label="Filtrar contenedores"
          placeholder="Filtrar…"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className={styles.containerFilter}
          data-container-filter=""
        />
      }
    >
      {points.length ? (
        <div className={styles.historyGrid} data-container-history="">
          {dockerCharts.map((chart) => {
            const series = stackedSeries(points, chart.metric, filter);
            return (
              <div
                className={styles.chartCell}
                data-container-chart={chart.metric}
                key={chart.id}
              >
                <div>
                  <h3 className={styles.chartTitle}>{chart.title}</h3>
                </div>
                <Chart
                  id={chart.id}
                  history={points}
                  series={series}
                  stacked
                  large
                  description={stackedDescription(points, series)}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <p className={styles.emptyNote} data-container-history="">
          Sin datos de contenedores en este periodo.
        </p>
      )}
      {error && (
        <p className={styles.emptyNote} data-container-history-error="">
          No se pudo leer el histórico de contenedores.
        </p>
      )}
    </Panel>
  );
}
