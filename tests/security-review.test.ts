import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SecurityDecision, SecurityNotes } from "../src/components/views/security-review";
import { securityPinReason, securityReviewReason, securityReviewRows } from "../src/lib/security-review";
import type { MaintenanceReview, MaintenanceSnapshot } from "../src/lib/maintenance";

const comparison: MaintenanceReview = {
  names: ["tdarr"], from: "2.58.02", to: "3.08.00", semver: "major",
  cves: 4, newSevere: 3, verifiedAt: "2026-11-14T09:20:00Z",
  reason: "major version: manual review",
};
const render = (review: MaintenanceReview) =>
  renderToStaticMarkup(createElement(SecurityDecision, { name: "tdarr", review }));
const notes = (overrides: Record<string, unknown>) => {
  const snapshot = {
    security: { review: [], pins: [], pending: null }, degraded: [], ...overrides,
  } as unknown as MaintenanceSnapshot;
  const html = renderToStaticMarkup(createElement(SecurityNotes, {
    state: { phase: "ready", stale: false, tooLarge: false, snapshot },
  }));
  return [...html.matchAll(/data-security-note="(\w+)"/g)].map(([, id]) => id);
};

describe("security comparison decisions", () => {
  it("keeps a major review and its CVE regression independent", () => {
    const html = render(comparison);
    expect(html).toContain('data-reason="major"');
    expect(html).toContain('data-cves-fixed="4"');
    expect(html).toContain('data-cves-new="3"');
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
  });
  it("keeps operational blockers when no new severe CVEs were detected", () => {
    const html = render({ ...comparison, newSevere: 0, reason: "App data is shared with another running container" });
    expect(html).toContain('data-reason="shared-data"');
    expect(html).toContain('data-cves-new="0"');
  });
  it("shows the original text of a reason it does not know", () => {
    expect(render({ ...comparison, reason: "new upstream condition" })).toContain("new upstream condition");
  });
  it("says what keeps the candidates from being complete", () => {
    expect(notes({})).toEqual([]);
    expect(notes({ degraded: ["security"] })).toEqual(["degraded"]);
    expect(notes({ containers: { available: false } })).toEqual(["docker"]);
    expect(notes({ security: { review: [], pins: [], pending: { service: "tdarr" } } })).toEqual(["pending"]);
  });
  it("lists each container once with its latest candidate when an older agent sends overlaps", () => {
    const shared = { ...comparison, names: ["tdarr", "tdarr-worker"] };
    const latest = { ...comparison, to: "3.09.00", verifiedAt: "2026-11-15T10:00:00Z" };
    expect(securityReviewRows([shared, comparison, latest]).map(({ name, review }) => [name, review.to])).toEqual([
      ["tdarr", "3.09.00"],
      ["tdarr-worker", "3.08.00"],
    ]);
  });
  it("distinguishes unrecorded reasons from unfamiliar reasons without inventing a classification", () => {
    expect(securityReviewReason(null).code).toBe("unrecorded");
    expect(securityReviewReason("new upstream condition").code).toBe("unknown");
    expect(securityReviewReason("manual: stale comparison").code).toBe("stale");
  });
});

describe("security pin reasons", () => {
  it("says what the pin fixes, which version it replaced and since when in Madrid", () => {
    const single = securityPinReason({ from: "2.7.1-ls166", cves: 1, critical: 0, since: "2026-11-05T05:08:43Z" });
    expect(single).toMatch(/\b1\b.*2\.7\.1-ls166.*5\/11\/26, 6:08/);
    expect(single).not.toMatch(/\b0\b/);
    expect(securityPinReason({ from: null, cves: 43, critical: 2, since: null })).toMatch(/\b43\b.*\b2\b/);
  });

  it("tells an unrecorded reason from a recorded one without CVEs", () => {
    const withoutCves = securityPinReason({ from: null, cves: 0, critical: 0, since: null });
    expect(securityPinReason(undefined)).not.toBe(withoutCves);
    expect(securityPinReason(null)).toBe(securityPinReason(undefined));
  });
});
