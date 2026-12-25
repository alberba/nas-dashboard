import type { DeploymentsSnapshot } from "./deployments";
import type { SnapshotState } from "./maintenance-polling";
import type { RenovateState } from "./renovate-polling";
import { securityReviewRows } from "./security-review";
import type {
  DeployProgressOverview,
  DeployProgressUpdate,
  RenovatePullRequest,
} from "./types";

/** Merges on its own, so nobody has to decide unless its checks fail. */
const isAutomatic = (pr: RenovatePullRequest) =>
  pr.automerge && !pr.draft && pr.ci !== "failure";

/** Everything after the merge went well: from then on it is history. */
const isFinished = (update: DeployProgressUpdate) =>
  !update.failed && update.steps.every((step) => step.state === "done");

/** Sorts what Actualizaciones knows into what waits for a person and what moves alone. */
export function updatesView({
  deployments,
  renovate,
  maintenance,
  progress,
}: {
  /** Null while it has not been read; `failed` when the last read did not work. */
  deployments: { snapshot: DeploymentsSnapshot | null; failed: boolean };
  renovate: RenovateState;
  maintenance: SnapshotState;
  progress: DeployProgressOverview | null;
}) {
  const prs = renovate.overview?.enabled ? renovate.overview.prs : [];
  const retained = deployments.snapshot?.retained ?? [];
  const waiting = prs.filter((pr) => !isAutomatic(pr));
  const automatic = prs.filter(isAutomatic);
  const reviews = securityReviewRows(maintenance.snapshot?.security.review ?? []);
  // Open pull requests are already listed above with their own actions.
  const running = progress?.enabled
    ? progress.updates.filter((u) => u.state === "merged" && !isFinished(u))
    : [];
  const pending = retained.length + waiting.length + reviews.length;
  const loading =
    maintenance.phase === "loading" ||
    renovate.phase === "loading" ||
    (!deployments.snapshot && !deployments.failed);
  const complete =
    !!deployments.snapshot?.available &&
    !deployments.failed &&
    // The journal says nothing about what is waiting.
    deployments.snapshot.degraded.every((section) => section === "journal") &&
    renovate.phase === "ready" &&
    !renovate.stale &&
    !!maintenance.snapshot &&
    !maintenance.stale &&
    !maintenance.snapshot.degraded.includes("security");
  return {
    retained,
    waiting,
    automatic,
    reviews,
    running,
    pending,
    /** `none` is good news, so it needs every source read in full. */
    decisions: pending
      ? ("some" as const)
      : complete
        ? ("none" as const)
        : loading
          ? ("loading" as const)
          : ("unknown" as const),
  };
}
