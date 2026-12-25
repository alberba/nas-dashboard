import { describe, expect, it } from "vitest";
import {
  alertContainer,
  alertTarget,
  attentionItems,
  blockedRelease,
  openAlerts,
  readyUpdates,
  recentFailures,
} from "../src/components/home/attention-items";
import type { MaintenanceContainer } from "../src/lib/maintenance";
import type { Alert, Container } from "../src/lib/types";

const now = Date.parse("2026-12-24T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const DAY = 24 * 60;

let nextId = 1;
function alert(values: Partial<Alert> = {}): Alert {
  return {
    id: nextId++,
    hostId: "nas-home",
    key: "cpu",
    kind: "condition",
    title: "",
    detail: "",
    severity: "warning",
    at: ago(5),
    resolvedAt: null,
    seq: 1,
    delivery: { state: "none" } as Alert["delivery"],
    fallback: null,
    lastUpdate: null,
    acknowledged: null,
    snooze: null,
    inventory: null,
    inhibitedBy: null,
    inhibitedReason: null,
    observationPending: false,
    inhibited: null,
    ...values,
  };
}
const snoozedUntil = (until: string) => ({ until }) as Alert["snooze"];

describe("openAlerts", () => {
  it("puts critical incidents first and then the oldest", () => {
    const recent = alert({ at: ago(1) });
    const old = alert({ at: ago(90) });
    const critical = alert({ at: ago(2), severity: "critical" });
    const oldCritical = alert({ at: ago(20), severity: "critical" });
    expect(openAlerts([recent, critical, old, oldCritical], now)).toEqual([
      oldCritical,
      critical,
      old,
      recent,
    ]);
  });

  it("leaves out resolved and postponed incidents until the silence ends", () => {
    const expired = alert({ snooze: snoozedUntil(ago(1)) });
    expect(
      openAlerts(
        [
          alert({ resolvedAt: ago(1) }),
          alert({ snooze: snoozedUntil(ago(-30)) }),
          expired,
        ],
        now,
      ),
    ).toEqual([expired]);
  });

  it("hides containers blocked by an outage only while it is open", () => {
    const outage = alert({ key: "connection", severity: "critical" });
    const blocked = alert({ key: "container:bazarr", inhibitedBy: outage.id });
    expect(openAlerts([blocked, outage], now)).toEqual([outage]);
    expect(
      openAlerts([blocked, { ...outage, resolvedAt: ago(1) }], now),
    ).toEqual([blocked]);
  });
});

describe("attentionItems", () => {
  it.each([
    { open: 0, rows: 0, hidden: 0 },
    { open: 1, rows: 0, hidden: 0 },
    { open: 4, rows: 3, hidden: 0 },
    { open: 5, rows: 2, hidden: 2 },
  ])("keeps three rows at most with $open open", ({ open, rows, hidden }) => {
    const alerts = Array.from({ length: open }, () => alert());
    const items = attentionItems(alerts);
    expect(items.main).toBe(alerts[0] ?? null);
    expect(items.rows).toHaveLength(rows);
    expect(items.hidden).toBe(hidden);
  });
});

describe("alertTarget", () => {
  it("sends each condition to the view that explains it", () => {
    expect(alertTarget({ key: "container:bazarr" }).view).toBe("maintenance");
    expect(alertTarget({ key: "temperature" }).view).toBe("resources");
    expect(alertTarget({ key: "disk" }).view).toBe("resources");
    expect(alertTarget({ key: "disk:Sistema" })).toEqual(
      alertTarget({ key: "disk" }),
    );
  });
  it("sends unknown keys to Actividad", () => {
    expect(alertTarget({ key: "seerr:12" }).view).toBe("alerts");
    expect(alertTarget({ key: "constructor" }).view).toBe("alerts");
  });
});

it("finds the container of an incident by its exact name", () => {
  const containers = [{ name: "bazarr-2" }, { name: "bazarr" }] as Container[];
  expect(alertContainer(alert({ key: "container:bazarr" }), containers)).toBe(
    containers[1],
  );
  expect(alertContainer(alert({ key: "container:gone" }), containers)).toBeNull();
  expect(alertContainer(alert({ key: "cpu" }), containers)).toBeNull();
});

describe("recentFailures", () => {
  it("counts the same key inside 30 days, resolved ones too", () => {
    const key = "container:bazarr";
    const alerts = [
      alert({ key }),
      alert({ key, at: ago(29 * DAY), resolvedAt: ago(28 * DAY) }),
      alert({ key, at: ago(31 * DAY), resolvedAt: ago(30 * DAY) }),
      alert({ key: "container:sonarr" }),
    ];
    expect(recentFailures(alerts, key, now)).toEqual({ count: 2, partial: false });
  });
  it("marks the count as partial when the list was cut before 30 days", () => {
    const alerts = Array.from({ length: 100 }, () => alert());
    expect(recentFailures(alerts, "cpu", now).partial).toBe(true);
    alerts[99] = alert({ at: ago(40 * DAY) });
    expect(recentFailures(alerts, "cpu", now).partial).toBe(false);
  });
});

it("counts only confirmed updates that the hub can apply", () => {
  const item = (canUpdate: boolean, updateAvailable: boolean | null) =>
    ({ canUpdate, updateAvailable }) as MaintenanceContainer;
  const items = [item(true, true), item(false, true), item(true, null), item(true, false)];
  expect(readyUpdates({ available: true, items })).toBe(1);
  expect(readyUpdates({ available: false, items })).toBe(0);
  expect(readyUpdates(undefined)).toBe(0);
});

it("reads the blocked release only when there is exactly one", () => {
  const key = "release-retained";
  expect(
    blockedRelease({ key, detail: "v3.5.0 (missing-configuration)" }),
  ).toEqual({ release: "v3.5.0", reason: "missing-configuration" });
  expect(
    blockedRelease({ key, detail: "v3.5.0 (a), v3.6.0 (b)" }),
  ).toBeNull();
  expect(blockedRelease({ key: "cpu", detail: "v3.5.0 (a)" })).toBeNull();
});
