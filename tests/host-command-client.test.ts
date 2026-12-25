import { describe, expect, it } from "vitest";
import {
  commandAvailable,
  healthFailures,
} from "../src/lib/host-command-client";

const app = (name: string | null, healthy: boolean) => ({
  name,
  service: name,
  state: "running",
  health: null,
  healthy,
});
const answer = (
  vpn: { applicable: boolean; connected: boolean | null },
  apps: ReturnType<typeof app>[],
) => ({
  status: "success",
  result: { command: "check-health", status: "success", health: { vpn, apps } },
});
const up = { applicable: true, connected: true };

describe("healthFailures", () => {
  it("lists the VPN and every app that fails", () => {
    const failures = healthFailures(
      answer({ applicable: true, connected: false }, [
        app("sonarr", false),
        app("radarr", true),
        app(null, false),
      ]),
    );
    expect(failures).toHaveLength(3);
    expect(failures[1]).toContain("sonarr");
  });

  it("is empty when all is well, without a VPN or without a result", () => {
    expect(healthFailures(answer(up, [app("sonarr", true)]))).toEqual([]);
    expect(
      healthFailures(answer({ applicable: false, connected: null }, [])),
    ).toEqual([]);
    expect(healthFailures({ status: "success" })).toEqual([]);
    expect(healthFailures(null)).toEqual([]);
  });
});

describe("commandAvailable", () => {
  it("offers backup and wiring only on an instance host", () => {
    for (const command of ["backup-now", "reconnect-apps"] as const) {
      expect(commandAvailable(command, "instance")).toBe(true);
      expect(commandAvailable(command, "apps-server")).toBe(false);
    }
    expect(commandAvailable("deploy-now", "apps-server")).toBe(true);
  });
});
