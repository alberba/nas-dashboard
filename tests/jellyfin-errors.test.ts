import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/lib/auth";
import { readErrors } from "@/lib/jellyfin/errors";
import type { JellyfinErrors } from "@/lib/jellyfin/types";
import { startFakeApp, type FakeRoutes } from "../scripts/demo/fake-app";
import { startJellyfin } from "../scripts/demo/jellyfin";

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: vi.fn() } },
  bootstrapAuth: { api: { signUpEmail: vi.fn() } },
  origins: ["http://localhost:3000"],
}));

const { GET } = await import("@/app/api/[...path]/route");
const apiKey = "test-only-jellyfin-key";
const now = Date.parse("2026-12-24T12:00:00Z");
const HOUR = 3_600_000;
const userId = "0123456789abcdef0123456789abcdef";

let closers: (() => Promise<void>)[] = [];
let entryId = 0;
const entry = (
  Type: string,
  Name: string,
  hoursAgo: number,
  over: object = {},
) => ({
  Id: ++entryId,
  Type,
  Name,
  Date: new Date(now - hoursAgo * HOUR).toISOString().replace("Z", "1234Z"),
  UserId: "00000000000000000000000000000000",
  Severity: "Error",
  ...over,
});
const task = (Status: string, over: object = {}) => ({
  Id: "scan",
  Name: "Escanear la biblioteca",
  State: "Idle",
  LastExecutionResult: {
    Status,
    EndTimeUtc: "2026-12-24T03:12:00.1234567Z",
    ErrorMessage: "No existe\nla <b>ruta</b>\u0000",
    ...over,
  },
});

async function fake(
  { tasks = [] as unknown, entries = [] as { Type: string }[] } = {},
  extra: FakeRoutes = {},
) {
  const app = await startFakeApp(
    {
      "/ScheduledTasks": () => tasks as object,
      "/System/ActivityLog/Entries": ({ url }) => {
        const type = url.searchParams.get("type")!;
        const limit = Number(url.searchParams.get("limit"));
        const found = entries.filter((item) => item.Type.includes(type));
        return { Items: found.slice(0, limit), TotalRecordCount: found.length };
      },
      ...extra,
    },
    (headers) => headers.authorization === `MediaBrowser Token="${apiKey}"`,
  );
  closers.push(app.close);
  return { url: app.url, apiKey };
}
const failedFrom = (name: string, hoursAgo: number) =>
  entry(
    "AuthenticationFailed",
    `Intento fallido de inicio de sesión de ${name}`,
    hoursAgo,
  );

function call(method = "GET") {
  return GET(
    new NextRequest("http://localhost:3000/api/jellyfin/errors", {
      method,
      headers: { origin: "http://localhost:3000" },
    }),
    { params: Promise.resolve({ path: ["jellyfin", "errors"] }) },
  );
}

beforeEach(() => {
  vi.stubEnv("JELLYFIN_URL", "");
  vi.stubEnv("JELLYFIN_API_KEY", "");
  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id: "u", name: "Test" },
  } as never);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(closers.map((close) => close()));
  closers = [];
});

describe("tasks", () => {
  it("shows a task whose last run failed, with its message as plain text", async () => {
    const { tasks } = await readErrors(await fake({ tasks: [task("Failed")] }), now);
    expect(tasks).toEqual([
      {
        id: "scan",
        name: "Escanear la biblioteca",
        at: "2026-12-24T03:12:00.123Z",
        message: "No existe\nla <b>ruta</b>",
      },
    ]);
  });

  it("forgets it as soon as it ends well", async () => {
    const tasks = [task("Failed")];
    const config = await fake({ tasks });
    expect((await readErrors(config, now)).tasks).toHaveLength(1);
    tasks[0] = task("Completed");
    expect((await readErrors(config, now)).tasks).toEqual([]);
  });

  it("cuts a long message and ignores a task that never ran", async () => {
    const { tasks } = await readErrors(
      await fake({
        tasks: [
          task("Failed", { ErrorMessage: "x".repeat(5000) }),
          { Id: "never", Name: "Nunca", State: "Idle" },
        ],
      }),
      now,
    );
    expect(tasks.map(({ message }) => message?.length)).toEqual([1000]);
  });
});

describe("access", () => {
  it("joins the attempts of the last 7 days by account", async () => {
    const { access } = await readErrors(
      await fake({
        entries: [
          failedFrom("lucia", 2),
          failedFrom("Lucia", 3),
          failedFrom("admin", 4),
          failedFrom("admin", 24 * 7 + 1),
        ],
      }),
      now,
    );
    expect(access).toEqual({
      count: 3,
      lastAt: "2026-12-24T10:00:00.000Z",
      accounts: [
        { name: "lucia", count: 2, locked: false },
        { name: "admin", count: 1, locked: false },
      ],
    });
  });

  it("marks a locked account, but not once it is enabled again", async () => {
    let IsDisabled = true;
    const config = await fake(
      {
        entries: [
          failedFrom("lucia", 2),
          entry("UserLockedOut", "Frase en otro idioma: lucia", 2, { UserId: userId }),
        ],
      },
      { "/Users": () => [{ Id: userId, Name: "lucia", Policy: { IsDisabled } }] },
    );
    expect((await readErrors(config, now)).access).toMatchObject({
      count: 1,
      accounts: [{ name: "lucia", count: 1, locked: true }],
    });
    IsDisabled = false;
    expect((await readErrors(config, now)).access).toMatchObject({
      accounts: [{ name: "lucia", locked: false }],
    });
  });

  it("does not depend on the list of users", async () => {
    const { access } = await readErrors(
      await fake({
        entries: [entry("UserLockedOut", "El usuario lucia ha sido bloqueado", 1)],
      }),
      now,
    );
    expect(access?.accounts).toMatchObject([{ name: "lucia", locked: true }]);
  });

  it("shows the whole sentence when its language is not known", async () => {
    const sentence = "Anmeldung von lucia fehlgeschlagen";
    const { access } = await readErrors(
      await fake({ entries: [entry("AuthenticationFailed", sentence, 1)] }),
      now,
    );
    expect(access).toMatchObject({ count: 1, accounts: [{ name: sentence, count: 1 }] });
  });

  it("counts them all when there are more than it reads", async () => {
    const { access } = await readErrors(
      await fake({
        entries: Array.from({ length: 1200 }, () => failedFrom("lucia", 1)),
      }),
      now,
    );
    expect(access?.count).toBe(1200);
  });
});

it("shows each plugin once with its last failure, whatever its severity", async () => {
  const failure = (hoursAgo: number, Overview: string) =>
    entry("InstallationFailed", "Trakt error de instalación", hoursAgo, {
      Overview,
      Severity: "Information",
    });
  const { plugins } = await readErrors(
    await fake({ entries: [failure(1, "Sin red"), failure(25, "Antes")] }),
    now,
  );
  expect(plugins).toMatchObject([
    { name: "Trakt", at: "2026-12-24T11:00:00.000Z", message: "Sin red" },
  ]);
});

it("recognises an entry by its type and not by its text", async () => {
  const errors = await readErrors(
    await fake({
      entries: [entry("AuthenticationFailedOther", "Intento fallido de inicio de sesión de x", 1)],
    }),
    now,
  );
  expect(errors).toEqual({ state: "ready", tasks: [], access: null, plugins: [] });
});

describe("route", () => {
  it("needs a session, only reads and does not exist without Jellyfin", async () => {
    expect((await call()).status).toBe(404);
    expect((await call("POST")).status).toBe(405);
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    expect((await call()).status).toBe(401);
  });

  it.each([
    ["the tasks", { tasks: { not: "a list" } }, {}],
    ["the activity", {}, { "/System/ActivityLog/Entries": () => null }],
  ])("says so when it cannot read %s", async (_, data, extra) => {
    const { url } = await fake(data, extra);
    vi.stubEnv("JELLYFIN_URL", url);
    vi.stubEnv("JELLYFIN_API_KEY", apiKey);
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: "unavailable" });
  });

  it("the demo has a failed task and failed logins", async () => {
    const demo = await startJellyfin();
    closers.push(demo.close);
    for (const [name, value] of Object.entries(demo.env)) vi.stubEnv(name, value);
    const body: JellyfinErrors = await (await call()).json();
    if (body.state !== "ready") throw new Error(body.state);
    expect(body.tasks).toHaveLength(1);
    expect(body.access).toMatchObject({
      count: 6,
      accounts: [{ name: "lucia", count: 5 }, { name: "admin", count: 1 }],
    });
  });
});
