import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SecurityReviewContent } from "../src/components/views/security-review";
import { securityPinReason, securityReviewReason, securityReviewRows } from "../src/lib/security-review";
import type { MaintenanceReview, MaintenanceSnapshot } from "../src/lib/maintenance";
import type { SnapshotState } from "../src/lib/maintenance-polling";

const comparison: MaintenanceReview = {
  names: ["tdarr"], from: "2.58.02", to: "3.08.00", semver: "major",
  cves: 4, newSevere: 3, verifiedAt: "2026-11-14T09:20:00Z",
  reason: "major version: manual review",
};
function state(review: MaintenanceReview[] = [comparison]): SnapshotState {
  return { phase: "ready", stale: false, tooLarge: false, snapshot: {
    timestamp: 1_800_000_000,
    security: { review, pins: [], pending: null }, degraded: [],
  } as unknown as MaintenanceSnapshot };
}
const render = (value: SnapshotState) => renderToStaticMarkup(createElement(SecurityReviewContent, { state: value }));

describe("security comparison decisions", () => {
  it("keeps a major review and its CVE regression independent", () => {
    const html = render(state());
    expect(html).toContain('data-reason="major"');
    expect(html).toContain('data-cves-fixed="4"');
    expect(html).toContain('data-cves-new="3"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toMatch(/<details[^>]*data-review-analysis=""/);
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
  });
  it("keeps operational blockers when no new severe CVEs were detected", () => {
    const html = render(state([{ ...comparison, newSevere: 0, reason: "App data is shared with another running container" }]));
    expect(html).toContain('data-reason="shared-data"');
    expect(html).toContain('data-cves-new="0"');
  });
  it("does not turn an unavailable or partial source into a successful empty result", () => {
    const unavailable = render({ phase: "error", stale: false, tooLarge: false, snapshot: null });
    expect(unavailable).toContain('data-phase="error"');
    expect(unavailable).not.toContain('data-security-review-empty');
    const partial = state([]);
    partial.stale = true;
    partial.snapshot!.degraded = ["security"];
    const html = render(partial);
    expect(html).toContain('data-stale="true"');
    expect(html).toContain('data-degraded="true"');
    expect(html).toContain('data-security-review-empty');
    expect(html).not.toContain('data-security-review-detail');
  });
  it("shows each container once with its latest candidate when an older agent sends overlaps", () => {
    const shared = { ...comparison, names: ["tdarr", "tdarr-worker"] };
    const latest = { ...comparison, to: "3.09.00", verifiedAt: "2026-11-15T10:00:00Z" };
    const reviews = [shared, comparison, latest];
    expect(securityReviewRows(reviews).map(({ name, review }) => [name, review.to])).toEqual([
      ["tdarr", "3.09.00"],
      ["tdarr-worker", "3.08.00"],
    ]);
    const html = render(state(reviews));
    expect(html.match(/data-security-review="tdarr"/g)).toHaveLength(1);
    expect(html.match(/data-security-review="tdarr-worker"/g)).toHaveLength(1);
  });
  it("distinguishes unrecorded reasons from unfamiliar reasons without inventing a classification", () => {
    expect(securityReviewReason(null).code).toBe("unrecorded");
    expect(securityReviewReason("new upstream condition").code).toBe("unknown");
    expect(securityReviewReason("manual: stale comparison").code).toBe("stale");
  });
});

describe("security pin reasons", () => {
  it("says what the pin fixes and which version it replaced", () => {
    expect(securityPinReason({ from: "2.7.0.5723-ls166", cves: 1, critical: 0, since: "2026-11-05T05:08:43Z" }))
      .toBe("Corrige 1 CVE · sustituye a 2.7.0.5723-ls166 · 5/11/26, 6:08 · Madrid");
    expect(securityPinReason({ from: null, cves: 43, critical: 2, since: null })).toBe("Corrige 43 CVE, 2 críticas");
  });

  it("flags pins without a recorded reason", () => {
    expect(securityPinReason(undefined)).toBe("Motivo no registrado");
  });
});
