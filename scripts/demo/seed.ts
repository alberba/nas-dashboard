import type { Client } from "pg";

/** Invented month of one NAS: daily rhythm, one peak, some outages. */
const GB = 1024 ** 3;
const MB = 1024 ** 2;
const MINUTE = 60_000;
const BUCKET = 15 * MINUTE;
const DAY = 24 * 60 * MINUTE;
const DAYS = 30;
const services = [
  "jellyfin",
  "seerr",
  "radarr",
  "radarr-vo",
  "sonarr",
  "sonarr-vo",
  "bazarr",
  "prowlarr",
  "jackett",
  "qbittorrent",
  "qui",
  "tdarr",
  "filebrowser",
  "beszel",
];
const stopped = "bazarr";

/** The same numbers on every run, so two captures can be compared. */
function sequence() {
  let state = 1;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

async function insert(
  client: Client,
  table: string,
  columns: Record<string, string>,
  rows: unknown[][],
) {
  const names = Object.keys(columns);
  const arrays = Object.values(columns).map((type, i) => `$${i + 1}::${type}[]`);
  await client.query(
    `INSERT INTO ${table} ("hostId", ${names.map((name) => `"${name}"`).join(", ")})
     SELECT 'nas-home', * FROM unnest(${arrays.join(", ")})`,
    names.map((_, i) => rows.map((row) => row[i])),
  );
}

const floats = (names: string[]) =>
  Object.fromEntries(names.map((name) => [name, "float"]));

export async function seedHistory(client: Client) {
  const random = sequence();
  const now = Date.now();
  const last = Math.floor(now / BUCKET) * BUCKET;
  const host: unknown[][] = [];
  const containers: unknown[][] = [];
  for (let i = (DAYS * DAY) / BUCKET - 1; i >= 0; i--) {
    const at = new Date(last - i * BUCKET);
    const bucket = at.toISOString();
    const hour = at.getHours() + at.getMinutes() / 60;
    const evening = Math.exp(-((hour - 21) ** 2) / 6);
    const peak = i > 28 && i < 40;
    const daysAgo = (i * BUCKET) / DAY;
    host.push([
      bucket,
      30,
      11 + 9 * evening + random() * 4 + (peak ? 52 : 0),
      56 + 3 * evening + random() * 1.2 - daysAgo * 0.05,
      3e6 + 5e6 * evening + random() * 1.2e6,
      6e5 + random() * 4e5,
      8e6 * evening + random() * 5e6 + (peak ? 9e7 : 0),
      3e6 + random() * 3e6,
    ]);
    for (const name of services) {
      const jellyfin = name === "jellyfin";
      containers.push([
        name,
        bucket,
        30,
        name === "tdarr" && peak
          ? 380
          : jellyfin
            ? 6 + 30 * evening
            : random() * 2,
        jellyfin
          ? (1.3 + Math.max(0, 7 - daysAgo) * 0.09) * GB
          : (200 + random() * 20) * MB,
        name === "qbittorrent" ? 3e6 : jellyfin ? 4e6 * evening : 2e4,
        1e4,
      ]);
    }
  }
  await insert(
    client,
    "sample_rollups",
    {
      bucket: "timestamp",
      n: "int",
      ...floats(["cpu", "memory", "rx", "tx", "ioRead", "ioWrite"]),
    },
    host,
  );
  await insert(
    client,
    "container_rollups",
    {
      container: "text",
      bucket: "timestamp",
      n: "int",
      ...floats(["cpu", "memory", "rx", "tx"]),
    },
    containers,
  );

  const incident = (
    key: string,
    title: string,
    severity: string,
    minutesAgo: number,
    lasted: number | null,
  ) =>
    client.query(
      `INSERT INTO incidents (key, title, detail, severity, at, "resolvedAt", fingerprint)
       VALUES ($1, $2, '', $3, $4, $5, $1)`,
      [
        key,
        title,
        severity,
        new Date(now - minutesAgo * MINUTE).toISOString(),
        lasted === null
          ? null
          : new Date(now - (minutesAgo - lasted) * MINUTE).toISOString(),
      ],
    );
  const days = (count: number) => count * 24 * 60;
  await incident(`container:${stopped}`, "Servicio detenido", "warning", 12, null);
  await incident("disk-health", "El disco sda pierde sectores", "warning", 2000, null);
  await incident("temperature", "Temperatura alta", "warning", 300, null);
  await incident("container:jellyfin", "Servicio detenido", "warning", days(9), 5);
  await incident(`container:${stopped}`, "Servicio detenido", "warning", days(12), 20);
  await incident("container:qbittorrent", "Servicio detenido", "warning", days(19), 8);
  await incident("connection", "NAS-HOME no responde", "critical", days(26), 4);
  await client.query(
    `INSERT INTO configuration ("hostId", id, value) VALUES ('nas-home', 'settings', $1)`,
    [
      {
        cpu: 90,
        memory: 90,
        disk: 90,
        temperature: 80,
        sustainedSeconds: 300,
        expectedContainers: services,
        initialized: true,
      },
    ],
  );
}

/** One live sample. Repeated every few seconds, it keeps the host connected. */
export async function insertSample(client: Client) {
  const disk = (name: string, root: string, total: number, used: number) => ({
    name,
    root,
    total,
    used,
    free: total - used,
  });
  await client.query("INSERT INTO samples (data) VALUES ($1)", [
    {
      timestamp: Date.now(),
      containersObservedAt: Date.now() / 1000,
      hostname: "nas",
      cpu: 14,
      memory: { total: 16 * GB, used: 9.2 * GB },
      network: { rx: 5.4e6, tx: 0.8e6 },
      io: { read: 6e6, write: 4e6 },
      uptime: (34 * DAY) / 1000,
      disks: [
        disk("Biblioteca", "/volume1", 12e12, 10.9e12),
        disk("Descargas", "/volume2", 4e12, 2.5e12),
      ],
      temperatures: [{ name: "CPU", value: 52 }],
      containers: services.map((name) => {
        const running = name !== stopped;
        return {
          id: Buffer.from(name).toString("hex").padEnd(64, "0").slice(0, 64),
          name,
          image: `example/${name}:1.0.0`,
          state: running ? "running" : "exited",
          status: running ? "Up 3 days" : "Exited (1) 12 minutes ago",
          protected: false,
          composeProject: "media-stack",
          composeService: name,
          oneShot: false,
          exitCode: running ? null : 1,
          orphan: false,
          recreateOnCompose: true,
          cpu: running ? 1 : null,
          memory: running ? 200 * MB : null,
          compose: { project: "media-stack", service: name },
        };
      }),
    },
  ]);
}
