import { describe, expect, it } from "vitest";
import { interruptsPlayback } from "@/lib/jellyfin/interrupts";

const containers = (state = "running") => [
  { id: "j", name: "jellyfin", state },
  { id: "s", name: "sonarr", state: "running" },
];

describe("interruptsPlayback", () => {
  it.each(["restart", "stop", "update-container"])(
    "%s only counts on the running jellyfin container",
    (action) => {
      expect(interruptsPlayback(action, containers(), "j")).toBe(true);
      expect(interruptsPlayback(action, containers(), "s")).toBe(false);
      expect(interruptsPlayback(action, containers("exited"), "j")).toBe(false);
    },
  );

  it("a reboot counts on the host that runs jellyfin", () => {
    expect(interruptsPlayback("reboot", containers())).toBe(true);
    expect(interruptsPlayback("reboot", containers("exited"))).toBe(false);
    expect(interruptsPlayback("reboot", containers().slice(1))).toBe(false);
  });

  it("starting it cuts nothing", () => {
    expect(interruptsPlayback("start", containers(), "j")).toBe(false);
  });
});
