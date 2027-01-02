import type { IncidentDeliveryChannel } from "./incident-store";
import { madridClock } from "./madrid-day";
import type { AlertSeverity } from "./maintenance-alerts";

/** Share of a volume past which writes are about to fail. */
export const DISK_CRITICAL_SHARE = 97;

/** Finite reason persisted when a first notice is not sent immediately. */
export type NotificationReason =
  | "policy_immediate"
  | "digest_pending"
  | "policy_silent";

export type NotificationPolicy = {
  channel: IncidentDeliveryChannel;
  reason: NotificationReason;
  /** True when phase 4's daily digest should list this open episode. */
  digest: boolean;
  /** True when the first notice does not wait for the digest. */
  immediate: boolean;
};

/**
 * Audited catalog from phase 1 (`01-AUDIT.md`): hub keys that interrupt
 * immediately and keys that belong to the daily digest. Anything else is not audited yet and stays in the digest rather than
 * interrupting the operator.
 */
const CRITICAL_IMMEDIATE_KEYS = new Set([
  "connection",
  "temperature",
  "raid",
  "backup-failed",
  "backup-late",
  "stack-unit-failed",
  "deploy-failed",
  "disk-pending-increase",
]);

const DIGEST_KEYS = new Set([
  "cpu",
  "memory",
  "disk",
  "reboot-pending",
  "release-retained",
]);

const CONTAINER_PREFIX = "container:";
const DISK_PREFIX = "disk:";

/** D-04: every Seerr issue is an immediate Telegram episode, whatever its severity. */
export const SEERR_ISSUE_PREFIX = "issue:seerr:";

/** A condition that fails again this soon after closing is the same problem. */
export const RELAPSE_WINDOW_MS = 6 * 3_600_000;

/**
 * Whether a relapse only updates the notice already in the chat. Telegram never
 * rings for an edit, so every other condition sends a new notice that replaces
 * the previous one: a host that falls twice has to be heard twice.
 */
export function relapseIsQuiet(key: string): boolean {
  return key === "temperature" || key.startsWith(SEERR_ISSUE_PREFIX);
}

/** Conditions that ring at any hour: waiting until the morning makes them worse. */
const ALWAYS_AUDIBLE_KEYS = new Set([
  "connection",
  "raid",
  "disk-health",
  "disk-pending-increase",
]);

const NIGHT_START = "23:00";
const NIGHT_END = "08:00";

/** Whether the notice arrives without sound at that instant (Europe/Madrid). */
export function noticeIsSilent(key: string, at: number | Date): boolean {
  // A person's report is not a fault.
  if (key.startsWith(SEERR_ISSUE_PREFIX)) return true;
  if (
    ALWAYS_AUDIBLE_KEYS.has(key) ||
    // Only the services marked as important and the nearly full volumes get here.
    key.startsWith(CONTAINER_PREFIX) ||
    key.startsWith(DISK_PREFIX)
  )
    return false;
  const clock = madridClock(at);
  return clock >= NIGHT_START || clock < NIGHT_END;
}

/** `PUSH_WARNINGS` opt-in, false unless the operator explicitly enables it. */
export function pushWarningsEnabled(value = process.env.PUSH_WARNINGS): boolean {
  if (value === undefined) return false;
  return /^(1|true|yes|on)$/i.test(value.trim());
}

function digestNotice(
  severity: AlertSeverity,
  pushWarnings: boolean,
): NotificationPolicy {
  // Push replaces the digest only for eligible warnings. A critical key that
  // happens to be in the digest catalog keeps its digest destination.
  if (severity === "warning" && pushWarnings)
    return {
      channel: "push",
      reason: "policy_immediate",
      digest: true,
      immediate: true,
    };
  return {
    channel: "digest",
    reason: "digest_pending",
    digest: true,
    immediate: false,
  };
}

export function notificationPolicy(
  key: string,
  severity: AlertSeverity,
  options: { pushWarnings?: boolean } = {},
): NotificationPolicy {
  const pushWarnings = options.pushWarnings ?? pushWarningsEnabled();
  if (key.startsWith(CONTAINER_PREFIX))
    // Critical means the operator marked the service as important. The branch
    // is explicit so PUSH_WARNINGS never sends a push for every other one.
    return severity === "critical"
      ? {
          channel: "telegram",
          reason: "policy_immediate",
          digest: false,
          immediate: true,
        }
      : {
          channel: "digest",
          reason: "digest_pending",
          digest: true,
          immediate: false,
        };
  if (key.startsWith(SEERR_ISSUE_PREFIX))
    // Explicit branch: falling through to the not-audited digest (or letting
    // PUSH_WARNINGS turn a warning into a push) would bury a user's report.
    return {
      channel: "telegram",
      reason: "policy_immediate",
      digest: false,
      immediate: true,
    };
  if (key === "helper-cleanup")
    // D-11: phase 4 wants this condition in the daily digest. It must not turn
    // into a push when PUSH_WARNINGS is enabled, so the branch is explicit.
    return {
      channel: "digest",
      reason: "digest_pending",
      digest: true,
      immediate: false,
    };
  if (key === "disk-health" || key.startsWith(DISK_PREFIX)) {
    if (severity === "critical")
      return {
        channel: "telegram",
        reason: "policy_immediate",
        digest: false,
        immediate: true,
      };
    return digestNotice(severity, pushWarnings);
  }
  if (CRITICAL_IMMEDIATE_KEYS.has(key))
    return {
      channel: "telegram",
      reason: "policy_immediate",
      digest: false,
      immediate: true,
    };
  if (DIGEST_KEYS.has(key)) return digestNotice(severity, pushWarnings);
  // Not audited yet: keep it visible in the digest instead of interrupting.
  return digestNotice(severity, pushWarnings);
}
