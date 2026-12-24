/** Answer of `GET /api/home?host=`: everything Inicio draws besides the overview. */

export type HomeBand = { low: number; high: number };
/** Container that weighed the most in one bucket. */
export type HomeCause = { name: string; value: number };

/** One 15-minute bucket of the last 24 hours, oldest first; null means no sample. */
export type HomePoint = {
  at: string;
  /** Percent of the host. */
  cpu: number | null;
  memory: number | null;
  /** Bytes per second. */
  rx: number | null;
  tx: number | null;
  ioRead: number | null;
  ioWrite: number | null;
  /**
   * Usual range at this hour over the previous 30 days, without the lowest and
   * highest 10 %. Null until there are at least seven days to compare.
   */
  cpuUsual: HomeBand | null;
  memoryUsual: HomeBand | null;
  /** Top container by CPU, in the unit of `container_rollups.cpu`. */
  cpuCause: HomeCause | null;
  /** Top container by received plus sent bytes per second. */
  networkCause: HomeCause | null;
};

export type HomeChangeId = "container-memory" | "network" | "cpu" | "failures";
/**
 * One weekly comparison. `days` are seven consecutive 24-hour windows ending
 * now, oldest first; `previous` are the seven before them, same order.
 */
export type HomeChange = {
  id: HomeChangeId;
  /** Container the change is about; only for `container-memory`. */
  container: string | null;
  /** bytes, bytes per second, percent or number of incidents. */
  unit: "bytes" | "rate" | "percent" | "count";
  days: { from: string; to: string; value: number | null }[];
  previous: (number | null)[];
  /**
   * Week value: mean of the days, or the sum for `count`. Null without data;
   * `before` is also null when fewer than four previous days have data, or any
   * of the fourteen days is unknown for `count`.
   */
  now: number | null;
  before: number | null;
  /** `equal` when the difference is noise (below 5 %, never for `count`). */
  trend: "up" | "down" | "equal" | "unknown";
};

export type HomeServiceGroupId =
  | "watch"
  | "organize"
  | "search"
  | "download"
  | "convert"
  | "support";
/** `container` is null for an outage of the whole host. */
export type HomeOutage = { container: string | null; minutes: number };
/** One Europe/Madrid civil day, oldest first; 30 entries, today last. */
export type HomeDay = {
  /** `YYYY-MM-DD`. */
  date: string;
  /** Null for days before the hub had data. */
  uptime: number | null;
  /** Longest first. Host downtime is one entry, not one per container. */
  outages: HomeOutage[];
};
export type HomeService = {
  container: string;
  /** Percent over the known time of the 30 days; null when unknown. */
  uptime: number | null;
  /** Minutes down per day, aligned with `HomeAvailability.days`; null unknown. */
  down: (number | null)[];
};
export type HomeAvailability = {
  /** Mean uptime of the watched containers; null when nothing is watched. */
  uptime: number | null;
  days: HomeDay[];
  /** Only groups with watched containers, in display order. */
  groups: {
    id: HomeServiceGroupId;
    uptime: number | null;
    services: HomeService[];
  }[];
};

export type HomeOverview = {
  day: HomePoint[];
  /** Only the comparisons that can be computed, in display order. */
  week: HomeChange[];
  availability: HomeAvailability;
};
