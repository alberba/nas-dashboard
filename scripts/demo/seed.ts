import type { Client } from "pg";
import { byHour } from "../../src/lib/jellyfin/history";
import type { JellyfinLibrarySummary } from "../../src/lib/jellyfin/library";
import { madridDateOf, madridTarget, shiftCivilDate } from "../../src/lib/madrid-day";
import { demoId } from "./jellyfin";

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

/** What the host and its containers read at one instant of the month. */
function reading(at: number, now: number, random: () => number) {
  const date = new Date(at);
  const hour = date.getHours() + date.getMinutes() / 60;
  const evening = Math.exp(-((hour - 21) ** 2) / 6);
  const ago = now - at;
  const peak = ago > 28 * BUCKET && ago < 40 * BUCKET;
  const daysAgo = ago / DAY;
  return {
    cpu: 11 + 9 * evening + random() * 4 + (peak ? 52 : 0),
    memory: 56 + 3 * evening + random() * 1.2 - daysAgo * 0.05,
    rx: 3e6 + 5e6 * evening + random() * 1.2e6,
    tx: 6e5 + random() * 4e5,
    ioRead: 8e6 * evening + random() * 5e6 + (peak ? 9e7 : 0),
    ioWrite: 3e6 + random() * 3e6,
    containers: services.map((name) => {
      const jellyfin = name === "jellyfin";
      return {
        name,
        // Docker counts one thread as 100 %.
        cpu:
          name === "tdarr" && peak
            ? 380
            : jellyfin
              ? 6 + 30 * evening
              : random() * 2,
        memory: jellyfin
          ? (1.3 + Math.max(0, 7 - daysAgo) * 0.09) * GB
          : (200 + random() * 20) * MB,
        rx: name === "qbittorrent" ? 3e6 : jellyfin ? 4e6 * evening : 2e4,
        tx: 1e4,
      };
    }),
  };
}

export async function seedHistory(client: Client) {
  await seedJellyfin(client);
  await seedLibrary(client);
  const random = sequence();
  const now = Date.now();
  const last = Math.floor(now / BUCKET) * BUCKET;
  const host: unknown[][] = [];
  const containers: unknown[][] = [];
  for (let i = (DAYS * DAY) / BUCKET - 1; i >= 0; i--) {
    const at = last - i * BUCKET;
    const bucket = new Date(at).toISOString();
    const read = reading(at, now, random);
    host.push([
      bucket,
      30,
      read.cpu,
      read.memory,
      read.rx,
      read.tx,
      read.ioRead,
      read.ioWrite,
      16 * GB,
    ]);
    for (const { name, cpu, memory, rx, tx } of read.containers)
      containers.push([name, bucket, 30, cpu, memory, rx, tx]);
  }
  await insert(
    client,
    "sample_rollups",
    {
      bucket: "timestamp",
      n: "int",
      ...floats(["cpu", "memory", "rx", "tx", "ioRead", "ioWrite", "memoryTotal"]),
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

  // The short periods read the samples themselves.
  const samples: unknown[] = [];
  for (let at = now - DAY; at < now - MINUTE; at += 2 * MINUTE)
    samples.push({ at: new Date(at).toISOString(), data: sample(at, now, random) });
  await client.query(
    `INSERT INTO samples (at, data)
     SELECT (item->>'at')::timestamptz, item->'data' FROM jsonb_array_elements($1::jsonb) item`,
    [JSON.stringify(samples)],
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

/** Invented playbacks of three people, with one day the hub was not looking. */
export async function seedJellyfin(client: Client) {
  const random = sequence();
  const now = Date.now();
  const today = madridDateOf(now);
  const unknownDay = 16;
  const titles: [string, "movie" | "series", number][] = [
    ["Flash Gordon", "series", 20],
    ["Metrópolis", "movie", 153],
    ["El maquinista de La General", "movie", 79],
    ["Charada", "movie", 113],
    ["Nosferatu", "movie", 94],
    ["El chico", "movie", 68],
    ["El moderno Sherlock Holmes", "movie", 45],
    ["El gabinete del doctor Caligari", "movie", 76],
  ];
  const people: [string, string, number][] = [
    ["Marta", "Tele del salón", 0.85],
    ["Dani", "Móvil de Dani", 0.6],
    ["Lucía", "Portátil", 0.4],
  ];
  for (let ago = DAYS - 1; ago >= 0; ago--) {
    if (ago === unknownDay) continue;
    const day = shiftCivilDate(today, -ago);
    const start = madridTarget(day, 0, 0).getTime();
    const end = Math.min(now, madridTarget(shiftCivilDate(day, 1), 0, 0).getTime());
    await client.query(
      `INSERT INTO jellyfin_coverage (day, "firstAt", "observedMs") VALUES ($1, $2, $3)`,
      [day, new Date(start), end - start],
    );
    for (const [person, device, chance] of people) {
      if (random() > chance) continue;
      const pick = Math.floor(random() ** 2 * titles.length);
      const [title, kind, length] = titles[pick];
      const hour = random() < 0.25 ? 16 : 20 + Math.floor(random() * 3);
      const from = madridTarget(day, hour, Math.floor(random() * 60)).getTime();
      const episodes = kind === "series" ? 1 + Math.floor(random() * 4) : 1;
      const converts = random() < (device === "Tele del salón" ? 0.1 : 0.5);
      for (let episode = 0; episode < episodes; episode++) {
        const begin = from + episode * length * MINUTE;
        const finish = begin + length * MINUTE;
        // The outage day stays empty even for a film that crosses midnight.
        if (finish > now || (ago === unknownDay + 1 && finish > end)) break;
        const item = demoId(kind === "series" ? `${title} ${ago}x${episode}` : title);
        const watched = finish - begin;
        await client.query(
          `INSERT INTO jellyfin_plays ("playbackId", "itemId", "imageId", kind, title, person, device,
             "startedAt", "lastSeenAt", "watchedMs", "convertedMs", hours)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            `${person}-${item}`,
            item,
            demoId(title),
            kind,
            title,
            person,
            device,
            new Date(begin),
            new Date(finish),
            watched,
            converts ? watched : 0,
            Object.fromEntries(
              byHour({ from: begin, to: finish }).map(({ hour, ms }) => [
                hour,
                [ms, converts ? ms : 0],
              ]),
            ),
          ],
        );
      }
    }
  }
}

/** The daily summary of the library. No title here is played in the history. */
export async function seedLibrary(client: Client) {
  const now = Date.now();
  const titles: [string, "movie" | "series", number, number][] = [
    ["Sintel", "series", 212, 410],
    ["Los vampiros", "series", 148, 290],
    ["Judex", "series", 96.4, 335],
    ["Los nibelungos", "movie", 61.8, 520],
    ["Intolerancia", "movie", 54.2, 198],
    ["Napoleón", "movie", 48.7, 87],
    ["El doctor Mabuse", "movie", 44.1, 154],
    ["Avaricia", "movie", 39.6, 611],
    ["El acorazado Potemkin", "movie", 31.6, 4],
    ["La mujer en la Luna", "movie", 29.5, 9],
    ["Fausto", "movie", 26.3, 243],
    ["Amanecer", "movie", 22.9, 32],
    ["El último", "movie", 17.4, 75],
    ["Las dos huérfanas", "movie", 12.8, 460],
    ["El gólem", "movie", 9.7, 128],
    ["La carreta fantasma", "movie", 8.6, 366],
    ["La quimera del oro", "movie", 6.7, 7],
    ["Tres luces", "movie", 5.2, 702],
    ["Häxan", "movie", 3.2, 12],
  ];
  const unseen = titles.map(([title, kind, gb, days]) => ({
    id: demoId(title),
    imageId: demoId(title),
    kind,
    title,
    bytes: gb * 1e9,
    addedAt: new Date(now - days * DAY).toISOString(),
  }));
  const share = (label: string, tb: number) => ({ label, bytes: tb * 1e12 });
  const summary: JellyfinLibrarySummary = {
    totalBytes: 7.3e12,
    addedWeekBytes: 181e9,
    quality: [share("4K", 3.9), share("1080p", 2.8), share("720p", 0.5), share("Otros", 0.1)],
    codec: [share("HEVC", 4.6), share("H.264", 2.2), share("AV1", 0.4), share("Otros", 0.1)],
    kind: [share("Películas", 4.4), share("Series", 2.9)],
    movies: 612,
    series: 84,
    episodes: 3120,
    unseenBytes: unseen.reduce((sum, item) => sum + item.bytes, 0),
    unseen,
  };
  await client.query(
    `INSERT INTO jellyfin_library (id, summary, "takenAt", "nextAttemptAt")
     VALUES ('library', $1, $2, $3)`,
    [summary, new Date(now - 6 * 60 * MINUTE), new Date(now + 18 * 60 * MINUTE)],
  );
}

/** One answer of the agent. */
function sample(at: number, now: number, random: () => number) {
  const read = reading(at, now, random);
  const disk = (name: string, root: string, total: number, used: number) => ({
    name,
    root,
    total,
    used,
    free: total - used,
  });
  const utilization = Math.min(100, 5 + read.ioRead / 1.5e6);
  const latency = { readMs: 4 + random() * 2, writeMs: 7 + random() * 3 };
  return {
    timestamp: at,
    containersObservedAt: at / 1000,
    hostname: "nas",
    cpu: read.cpu,
    cpuCores: Array.from({ length: 8 }, () => read.cpu),
    load: [read.cpu / 12, read.cpu / 13, read.cpu / 14],
    memory: {
      total: 16 * GB,
      used: (read.memory / 100) * 16 * GB,
      swap: { total: 2 * GB, used: 0.2 * GB },
    },
    network: { rx: read.rx, tx: read.tx },
    io: {
      read: read.ioRead,
      write: read.ioWrite,
      latency: {
        ...latency,
        utilization,
        weightedMs: 6,
        devices: ["sda", "sdb"].map((name) => ({
          name,
          ...latency,
          utilization,
          weightedMs: 6,
        })),
      },
    },
    uptime: (34 * DAY) / 1000,
    disks: [
      disk("Biblioteca", "/volume1", 12e12, 10.9e12),
      disk("Descargas", "/volume2", 4e12, 2.5e12),
    ],
    temperatures: [{ name: "CPU", value: 52 }],
    containers: read.containers.map(({ name, cpu, memory, rx, tx }) => {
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
        cpu: running ? cpu : null,
        memory: running ? memory : null,
        network: running ? { rx, tx } : null,
        compose: { project: "media-stack", service: name },
      };
    }),
  };
}

const live = sequence();

/** One live sample. Repeated every few seconds, it keeps the host connected. */
export async function insertSample(client: Client) {
  const now = Date.now();
  await client.query("INSERT INTO samples (data) VALUES ($1)", [
    sample(now, now, live),
  ]);
}
