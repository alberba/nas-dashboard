import { bytes, percent, uptime } from "@/lib/format";
import type { Metrics, Overview } from "@/lib/types";
import { Disclosure, Panel, StatusDot } from "../ui";
import styles from "./overview.module.css";
import {
  Meter,
  celsius,
  levelTone,
  occupation,
  temperatureLevel,
  volumeLevel,
  type Level,
} from "./shared";

const temperatureWords: Partial<Record<Level, string>> = {
  watch: "vigilar",
  high: "alta",
};
const breakdownWords: [keyof NonNullable<Metrics["cpuBreakdown"]>, string][] = [
  ["user", "usuario"],
  ["system", "sistema"],
  ["iowait", "iowait"],
  ["steal", "steal"],
  ["idle", "inactivo"],
  ["irq", "irq"],
  ["softirq", "softirq"],
  ["nice", "nice"],
];

const milliseconds = (value: number | null | undefined) =>
  value == null
    ? "—"
    : `${value.toLocaleString("es", { maximumFractionDigits: 1 })} ms`;

export function volumesOf(metrics: Metrics) {
  if (metrics.filesystems?.length)
    return metrics.filesystems.map((volume) => ({
      ...volume,
      root: volume.name,
    }));
  return metrics.disks;
}

function Cores({ metrics }: { metrics: Metrics }) {
  const breakdown = metrics.cpuBreakdown;
  return (
    <>
      <div className={styles.cores} data-cpu-cores="">
        {metrics.cpuCores?.map((value, index) => (
          <div className={styles.core} key={index} data-cpu-core={index}>
            <span className={styles.coreValue}>{percent(value)}</span>
            <span className={styles.coreBar}>
              <i
                style={{
                  blockSize: `${Math.min(100, Math.max(0, value ?? 0))}%`,
                }}
              />
            </span>
          </div>
        ))}
      </div>
      {breakdown && (
        <p className={styles.legend} data-cpu-breakdown="">
          {breakdownWords.map(([key, label]) => (
            <span key={key}>
              {label} <b>{percent(breakdown[key])}</b>
            </span>
          ))}
        </p>
      )}
    </>
  );
}

function MemoryParts({ memory }: { memory: Metrics["memory"] }) {
  const cache = memory.cache ?? 0;
  const free = Math.max(0, memory.total - memory.used - cache);
  const parts = [
    { id: "used", label: "En uso", value: memory.used, color: "var(--lilac)" },
    ...(memory.cache === undefined
      ? []
      : [{ id: "cache", label: "Caché", value: cache, color: "var(--peach)" }]),
    { id: "free", label: "Libre", value: free, color: "var(--ctrl-line)" },
  ];
  return (
    <>
      <div className={styles.stack} aria-hidden="true">
        {parts.map((part) => (
          <i
            key={part.id}
            style={{
              inlineSize: `${(part.value / memory.total) * 100}%`,
              background: part.color,
            }}
          />
        ))}
      </div>
      <p className={styles.legend}>
        {parts.map((part) => (
          <span key={part.id} data-memory={part.id}>
            <i className="dot" style={{ color: part.color }} aria-hidden="true" />
            {part.label} <b>{bytes(part.value)}</b>
          </span>
        ))}
        {memory.swap && (
          <span data-memory="swap">
            Swap <b>{bytes(memory.swap.used)}</b> de {bytes(memory.swap.total)}
          </span>
        )}
      </p>
    </>
  );
}

function Interfaces({
  interfaces,
}: {
  interfaces: NonNullable<Metrics["network"]["interfaces"]>;
}) {
  return (
    <div className="table-scroll">
      <table className={`data-table ${styles.table}`} data-network-table="">
        <thead>
          <tr>
            <th scope="col">Interfaz</th>
            <th scope="col" className="numeric">
              Entrada
            </th>
            <th scope="col" className="numeric">
              Salida
            </th>
            <th scope="col" className="numeric">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {interfaces.map((network) => (
            <tr key={network.name} data-interface={network.name}>
              <td className="name-cell">
                <strong>{network.name}</strong>
                <span className="row-meta">
                  {bytes(network.rx, true)} de entrada
                </span>
              </td>
              <td className="numeric">{bytes(network.rx, true)}</td>
              <td className="numeric">{bytes(network.tx, true)}</td>
              <td className={`numeric muted ${styles.compactValue}`}>
                {bytes(network.rxTotal + network.txTotal)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Latency = NonNullable<Metrics["io"]["latency"]>;

function Latencies({ devices }: { devices: Latency["devices"] }) {
  return (
    <div className="table-scroll">
      <table className={`data-table ${styles.table}`} data-latency-table="">
        <thead>
          <tr>
            <th scope="col">Disco</th>
            <th scope="col" className="numeric">
              Lectura
            </th>
            <th scope="col" className="numeric">
              Escritura
            </th>
            <th scope="col" className="numeric">
              Uso
            </th>
          </tr>
        </thead>
        <tbody>
          {devices.map((device) => (
            <tr key={device.name} data-latency={device.name}>
              <td className="name-cell">
                <strong>{device.name}</strong>
                <span className="row-meta">
                  {milliseconds(device.readMs)} · {milliseconds(device.writeMs)}
                </span>
              </td>
              <td className="numeric">{milliseconds(device.readMs)}</td>
              <td className="numeric">{milliseconds(device.writeMs)}</td>
              <td
                className={`numeric ${styles.compactValue} ${busy(device.utilization) ? "peach" : ""}`}
              >
                {percent(device.utilization)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const busy = (utilization: number | null | undefined) =>
  (utilization ?? 0) > 80;
const healthyArray = (state: string | null | undefined) =>
  ["clean", "active"].includes((state ?? "").toLowerCase());

function Arrays({ raid }: { raid: NonNullable<Metrics["raid"]> }) {
  return (
    <ul className={styles.facts}>
      {raid.map((array) => {
        const healthy = healthyArray(array.state);
        return (
          <li key={array.name} data-raid={array.name}>
            <strong>{array.name}</strong>
            <span>
              {[array.level, bytes(array.capacity), `${array.disks ?? "—"} discos`]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <span className={`${styles.factState} ${healthy ? "" : "peach"}`}>
              <StatusDot tone={healthy ? "gain" : "peach"} />
              {array.state ?? "—"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function SystemFacts({ system }: { system: NonNullable<Metrics["system"]> }) {
  const facts = [
    ["cpu", "Procesador", system.cpuModel],
    [
      "cores",
      "Núcleos",
      system.cores && `${system.cores}, ${system.threads ?? "—"} hilos`,
    ],
    ["memory", "RAM", bytes(system.memoryTotal)],
    ["os", "Sistema operativo", system.osName],
    [
      "kernel",
      "Kernel",
      [system.kernel, system.arch].filter(Boolean).join(" · "),
    ],
  ] as const;
  return (
    <dl className={styles.facts} data-system="">
      {facts.map(([id, label, value]) => (
        <div key={id} data-system-field={id}>
          <dt>{label}</dt>
          <dd>{value || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What the host is made of: one line each, the detail inside. */
export function HardwarePanel({ metrics }: { metrics: Metrics }) {
  const { memory, system } = metrics;
  const cores = metrics.cpuCores ?? [];
  const interfaces = metrics.network.interfaces ?? [];
  const latency = metrics.io.latency;
  const raid = metrics.raid ?? [];
  const failing = raid.filter((array) => !healthyArray(array.state));
  const busiest = Math.max(0, ...cores.map((value) => value ?? 0));
  return (
    <Panel id="hardware-title" title="Hardware">
      {cores.length > 0 && (
        <Disclosure
          title="Procesador"
          value={`el hilo más cargado, al ${percent(busiest)}`}
          data-hardware="cpu"
        >
          <Cores metrics={metrics} />
        </Disclosure>
      )}
      <Disclosure
        title="Memoria"
        value={`${bytes(Math.max(0, memory.total - memory.used))} disponibles`}
        data-hardware="memory"
      >
        <MemoryParts memory={memory} />
      </Disclosure>
      {interfaces.length > 0 && (
        <Disclosure
          title="Red"
          value={`${interfaces.length} ${interfaces.length === 1 ? "interfaz" : "interfaces"}`}
          data-hardware="network"
        >
          <Interfaces interfaces={interfaces} />
        </Disclosure>
      )}
      {latency && latency.devices.length > 0 && (
        <Disclosure
          title="Discos"
          value={`uso ${percent(latency.utilization)}`}
          tone={
            latency.devices.some((device) => busy(device.utilization))
              ? "peach"
              : undefined
          }
          data-hardware="disks"
        >
          <Latencies devices={latency.devices} />
        </Disclosure>
      )}
      {raid.length > 0 && (
        <Disclosure
          title="RAID"
          value={
            failing.length
              ? failing.map((array) => `${array.name}: ${array.state ?? "—"}`).join(", ")
              : "correcto"
          }
          tone={failing.length ? "peach" : undefined}
          data-hardware="raid"
        >
          <Arrays raid={raid} />
        </Disclosure>
      )}
      {system && (
        <Disclosure
          title="Sistema"
          value={`${uptime(metrics.uptime)} en marcha`}
          data-hardware="system"
        >
          <SystemFacts system={system} />
        </Disclosure>
      )}
    </Panel>
  );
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

export function TemperaturesPanel({
  metrics,
  settings,
}: {
  metrics: Metrics;
  settings: Overview["settings"];
}) {
  return (
    <Panel
      id="temperatures-title"
      title="Temperaturas"
    >
      <ul className={styles.facts} data-sensor-table="">
        {metrics.temperatures.map((sensor) => {
          const level = temperatureLevel(sensor.value, settings.temperature);
          const tone = level === "normal" ? "" : levelTone[level];
          return (
            <li key={sensor.name} data-sensor={sensor.name} data-level={level}>
              <strong>{sensor.name}</strong>
              <span className={`${styles.factState} ${tone}`}>
                {level !== "normal" && (
                  <>
                    <StatusDot tone={levelTone[level]} />
                    {temperatureWords[level]} ·{" "}
                  </>
                )}
                {celsius(sensor.value)}
              </span>
            </li>
          );
        })}
      </ul>
      {!metrics.temperatures.length && (
        <p className={styles.emptyNote}>Sin sensores</p>
      )}
    </Panel>
  );
}
