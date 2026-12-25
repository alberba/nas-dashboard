import { describe, expect, it } from "vitest";
import { bytes } from "../src/lib/format";
import { commandResult } from "../src/lib/maintenance-ui";
describe("maintenance operation outcomes", () => {
  it("keeps an uncertain operation pending and reports reclaimed space on success", () => {
    expect(commandResult({ status: "pending" }).state).toBe("pending");
    const success = commandResult({
      status: "success",
      result: { cleanup: { reclaimedBytes: 1073741824 } },
    });
    expect(success.state).toBe("success");
    expect(success.detail).toContain(bytes(1073741824));
  });
});
