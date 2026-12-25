import { describe, expect, it } from "vitest";
import type { DeploymentsSnapshot } from "@/lib/deployments";
import type { MaintenanceSnapshot } from "@/lib/maintenance";
import type { DeployProgressUpdate, RenovatePullRequest } from "@/lib/types";
import { updatesView } from "@/lib/updates-view";

type Input = Parameters<typeof updatesView>[0];

const deployments = (overrides: Partial<DeploymentsSnapshot> = {}) => ({
  snapshot: {
    available: true,
    retained: [],
    degraded: [],
    ...overrides,
  } as unknown as DeploymentsSnapshot,
  failed: false,
});
const maintenance = (
  review: unknown[] = [],
  degraded: string[] = [],
): Input["maintenance"] => ({
  phase: "ready",
  stale: false,
  tooLarge: false,
  snapshot: { security: { review }, degraded } as unknown as MaintenanceSnapshot,
});
const renovate = (...prs: Partial<RenovatePullRequest>[]): Input["renovate"] => ({
  phase: "ready",
  stale: false,
  overview: {
    enabled: true,
    repository: "o/r",
    prs: prs.map((pr, index) => ({
      number: index + 1,
      draft: false,
      automerge: false,
      ci: "success",
      ...pr,
    })) as RenovatePullRequest[],
  },
});
const update = (
  state: "open" | "merged",
  steps: string[],
  number = 1,
): DeployProgressUpdate =>
  ({
    number,
    state,
    failed: steps.includes("failed"),
    steps: steps.map((step) => ({ state: step })),
  }) as unknown as DeployProgressUpdate;

const view = (overrides: Partial<Input> = {}) =>
  updatesView({
    deployments: deployments(),
    renovate: renovate(),
    maintenance: maintenance(),
    progress: null,
    ...overrides,
  });

describe("updates that wait for a decision", () => {
  it("leaves alone what merges on its own until its checks fail", () => {
    const { waiting, automatic } = view({
      renovate: renovate(
        { automerge: true },
        { automerge: true, ci: "pending" },
        { automerge: true, ci: "failure" },
        { automerge: true, draft: true },
        {},
      ),
    });
    expect(automatic.map((pr) => pr.number)).toEqual([1, 2]);
    expect(waiting.map((pr) => pr.number)).toEqual([3, 4, 5]);
  });

  it("counts releases, pull requests and security candidates together", () => {
    const result = view({
      deployments: deployments({
        retained: [{ release: "v2" }] as DeploymentsSnapshot["retained"],
      }),
      renovate: renovate({}),
      maintenance: maintenance([{ names: ["a", "b"], verifiedAt: null }]),
    });
    expect(result.pending).toBe(4);
    expect(result.decisions).toBe("some");
  });

  it("says there is nothing only when every source was read in full", () => {
    expect(view().decisions).toBe("none");
    expect(view({ deployments: deployments({ degraded: ["journal"] }) }).decisions).toBe("none");
    const partial: Partial<Input>[] = [
      { deployments: { snapshot: null, failed: true } },
      { deployments: { ...deployments(), failed: true } },
      { deployments: deployments({ available: false }) },
      { deployments: deployments({ degraded: ["git"] }) },
      { renovate: { ...renovate(), stale: true } },
      { renovate: { phase: "error", stale: false, overview: null } },
      { maintenance: { ...maintenance(), stale: true } },
      { maintenance: maintenance([], ["security"]) },
      { maintenance: { phase: "error", stale: false, tooLarge: true, snapshot: null } },
    ];
    for (const input of partial) expect(view(input).decisions).toBe("unknown");
  });

  it("waits for the first answers before saying anything", () => {
    expect(
      view({ deployments: { snapshot: null, failed: false } }).decisions,
    ).toBe("loading");
  });

  it("ignores pull requests when the hub has no access to them", () => {
    const off: Input["renovate"] = {
      phase: "ready",
      stale: false,
      overview: { enabled: false, repository: null, prs: [] },
    };
    expect(view({ renovate: off }).decisions).toBe("none");
  });
});

describe("updates on their way", () => {
  it("lists what is merged until it is installed, and keeps failures", () => {
    const { running } = view({
      progress: {
        enabled: true,
        repository: "o/r",
        host: null,
        snapshotAvailable: true,
        updates: [
          update("open", ["current", "pending"], 1),
          update("merged", ["done", "current"], 2),
          update("merged", ["done", "done"], 3),
          update("merged", ["done", "failed"], 4),
        ],
      },
    });
    expect(running.map((u) => u.number)).toEqual([2, 4]);
  });
});
