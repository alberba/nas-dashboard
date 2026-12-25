import { publicHost, type HostConfig } from "./hosts";
import { nasForHost } from "./nas";
import type { HostInfo, HostRole } from "./types";

export type MaintenanceFollowerState =
  | "idle"
  | "deploying"
  | "failed"
  | "unknown";

export type MaintenanceInstalledRelease = {
  release: string;
  commit: string | null;
  bootstrap: boolean;
  installedAt: string | null;
};

export type MaintenancePendingRelease = {
  release: string;
  status: string | null;
  previousRelease: string | null;
  changed: string[];
  since: string | null;
};

export type MaintenanceFailedRelease = {
  release: string;
  since: string | null;
};

/** Why the security updater pinned an image; absent from older agents. */
export type MaintenancePinReason = {
  /** Version the pin replaced. */
  from: string | null;
  cves: number;
  critical: number;
  since: string | null;
};

export type MaintenancePin = {
  service: string;
  image: string;
  version: string | null;
  digest: string | null;
  reason?: MaintenancePinReason | null;
};

export type MaintenancePendingUpdate = {
  service: string;
  status: string | null;
  candidate: string | null;
  candidateRef: string | null;
  since: string | null;
};

export type MaintenanceReview = {
  names: string[];
  from: string | null;
  to: string | null;
  semver: string | null;
  cves: number;
  newSevere: number;
  verifiedAt: string | null;
  reason: string | null;
};

export type MaintenanceDiskKind = "sata" | "nvme" | "other";

export type MaintenanceDiskStatus = "ok" | "watch" | "fail" | "unknown";

export type MaintenanceDisk = {
  device: string;
  model: string | null;
  serial: string | null;
  kind: MaintenanceDiskKind;
  size: number | null;
  temperature: number | null;
  reallocatedSectors: number | null;
  /** Sectors the disk could not read; absent on older agents. */
  pendingSectors?: number | null;
  /** Count before the growth of the last 24 hours; null when stable. */
  pendingSectorsBefore?: number | null;
  uncorrectableSectors?: number | null;
  selfTest?: "passed" | "failed" | null;
  wear: number | null;
  status: MaintenanceDiskStatus;
  /** Stable machine keys that explain a non-ok status, never user copy. */
  issues: string[];
};

export type MaintenanceDisks = {
  available: boolean;
  devices: MaintenanceDisk[];
};

export type MaintenanceUnitState =
  | "active"
  | "paused"
  | "inactive"
  | "failed";

export type MaintenanceUnit = {
  name: string;
  kind: "follower" | "security" | "backup" | "automation";
  service: string | null;
  timer: string | null;
  activeState: string | null;
  subState: string | null;
  unitFileState: string | null;
  result: string | null;
  state: MaintenanceUnitState;
  paused: boolean;
  lastRun: string | null;
  nextRun: string | null;
};

export type MaintenanceFailedUnit = {
  name: string;
  description: string | null;
};

export type MaintenanceDockerUsage = {
  available: boolean;
  images: { count: number; size: number; reclaimable: number };
  containers: { count: number; size: number };
  volumes: { count: number; size: number };
  buildCache: { count: number; size: number };
  /** ISO date of the reading, older than the snapshot when Docker did not answer since. */
  measuredAt?: string | null;
  total: number;
  reclaimable: number;
};

/** One container as the agent sees it: page, version and update availability. */
export type MaintenanceContainer = {
  id: string;
  name: string;
  image: string | null;
  /** Readable version from the image labels, or a non-floating tag. */
  version: string | null;
  tag: string | null;
  /** Public page from the container's own labels, never invented. */
  url: string | null;
  /** The agent accepts a Compose pull and recreate for this container. */
  canUpdate: boolean;
  /** true: the registry digest differs; false: up to date; null: unknown. */
  updateAvailable: boolean | null;
  /** Unix seconds of the last registry check. */
  checkedAt: number | null;
};

export type MaintenanceContainers = {
  available: boolean;
  items: MaintenanceContainer[];
};

export type MaintenanceHelperCleanupStatus =
  | "clean"
  | "failing"
  | "persistent"
  | "indeterminate";

/** Optional section: agents before helper cleanup leave it undefined. */
export type MaintenanceHelperCleanup = {
  available: boolean;
  status: MaintenanceHelperCleanupStatus;
  /** ISO date of the last real check, never of a hub read. */
  checkedAt: string | null;
  /** Helpers that failed at least one real DELETE attempt. */
  pending: number;
  /** Pending helpers with two or more failed attempts. */
  persistent: number;
};

export type MaintenanceSnapshot = {
  /** Snapshot generation time, in seconds since the Unix epoch. */
  timestamp: number;
  role: HostRole;
  follower: {
    available: boolean;
    state: MaintenanceFollowerState;
    installed: MaintenanceInstalledRelease | null;
    pending: MaintenancePendingRelease | null;
    failed: MaintenanceFailedRelease | null;
  };
  security: {
    pins: MaintenancePin[];
    pending: MaintenancePendingUpdate | null;
    review: MaintenanceReview[];
  };
  backup: {
    status: "ok" | "failed" | "unknown";
    at: string | null;
  };
  disks: MaintenanceDisks;
  /** Optional: agents before this section leave it undefined. */
  containers?: MaintenanceContainers;
  /** Optional: agents before helper cleanup leave it undefined. */
  helperCleanup?: MaintenanceHelperCleanup;
  units: MaintenanceUnit[];
  failedUnits: {
    stack: MaintenanceFailedUnit[];
    other: MaintenanceFailedUnit[];
  };
  reboot: {
    available: boolean;
    required: boolean | null;
  };
  docker: MaintenanceDockerUsage;
  /** Sections that could not be read; they keep their empty defaults. */
  degraded: string[];
};

export type MaintenanceResponse = {
  host: HostInfo;
  snapshot: MaintenanceSnapshot;
};

/** Reads the cached maintenance snapshot from one agent. Never mutates the host. */
export async function maintenanceForHost(
  host: HostConfig,
): Promise<MaintenanceResponse> {
  const snapshot = await nasForHost<MaintenanceSnapshot>(host, "/maintenance");
  return { host: publicHost(host), snapshot };
}
