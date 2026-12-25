import { NextRequest } from "next/server";
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { actionSchema, sampleInterval } from "../src/lib/validation";
import {
  nas,
  NasRejected,
  NasUnavailable,
  NasInvalidResponse,
} from "../src/lib/nas";

describe("administration boundaries", () => {
  it.each([
    { action: "exec", command: "reboot" },
    { action: "stop", id: "../secret" },
    { action: "stop", id: "a; reboot" },
    // The Archivos section is gone, and so are its actions.
    { action: "trash", root: "media", path: "movie.mkv" },
  ])("rejects %j", (body) => {
    expect(actionSchema.safeParse(body).success).toBe(false);
  });
  it("requires an explicit reboot confirmation", () => {
    expect(actionSchema.safeParse({ action: "reboot" }).success).toBe(false);
    expect(
      actionSchema.safeParse({
        action: "reboot",
        confirmation: "REINICIAR NAS",
      }).success,
    ).toBe(true);
  });
  it("switches collection between 5 and 30 seconds", () => {
    expect(sampleInterval(true)).toBe(5000);
    expect(sampleInterval(false)).toBe(30000);
  });
});

describe("Effect NAS errors", () => {
  beforeEach(() => {
    process.env.NAS_AGENT_URL = "http://nas.invalid:9450";
    process.env.AGENT_TOKEN = "c".repeat(32);
    delete process.env.NAS_HOSTS;
  });
  afterEach(() => vi.unstubAllGlobals());
  it("does not retry a rejected administrative action", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: "Protected" }), { status: 400 }),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(nas("/action", { action: "stop" })).rejects.toBeInstanceOf(
      NasRejected,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("retains an explicit unavailable error when the network fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(nas("/metrics")).rejects.toBeInstanceOf(NasUnavailable);
  });
  it("rejects malformed agent responses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not json")));
    await expect(nas("/metrics")).rejects.toBeInstanceOf(NasInvalidResponse);
  });
});

describe("trusted origins of the API", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** An accepted origin reaches the session check; there is no session. */
  async function mutateFrom(origin: string) {
    const { POST } = await import("../src/app/api/[...path]/route");
    const response = await POST(
      new NextRequest("https://a.hub.test/api/action", {
        method: "POST",
        headers: { origin },
      }),
      { params: Promise.resolve({ path: ["action"] }) },
    );
    return response.status;
  }

  it.each(["https://a.hub.test, https://b.hub.test/", " ,", ""])(
    "matches the origins the startup check accepted for %j",
    async (list) => {
      vi.resetModules();
      vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
      vi.stubEnv("BETTER_AUTH_URL", "https://a.hub.test/");
      vi.stubEnv("TRUSTED_ORIGINS", list);
      expect(await mutateFrom("https://a.hub.test")).toBe(401);
      expect(await mutateFrom("https://b.hub.test")).toBe(
        list.includes("b.hub") ? 401 : 403,
      );
      expect(await mutateFrom("https://other.test")).toBe(403);
    },
  );
});

describe("verification status", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/auth");
    vi.doUnmock("@/lib/verification");
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("answers 503 without caching when the store fails", async () => {
    vi.resetModules();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.doMock("@/lib/auth", () => ({
      auth: {
        api: {
          getSession: async () => ({
            user: { id: "user" },
            session: { id: "session" },
          }),
        },
      },
      bootstrapAuth: {},
      origins: [],
    }));
    vi.doMock("@/lib/verification", async (original) => ({
      ...(await original<typeof import("../src/lib/verification")>()),
      verificationStore: {
        find: async () => {
          throw new Error("database unavailable");
        },
      },
    }));
    const { GET } = await import("../src/app/api/[...path]/route");
    const response = await GET(
      new NextRequest("http://localhost/api/verification"),
      { params: Promise.resolve({ path: ["verification"] }) },
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toHaveProperty("error");
  });
});
