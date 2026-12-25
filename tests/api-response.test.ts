import { describe, expect, it } from "vitest";
import {
  authErrorMessage,
  errorMessage,
  readJson,
} from "../src/lib/api-response";

const failure = (response: Response) =>
  readJson(response).then(
    () => null,
    (error: unknown) => error,
  );

describe("readJson", () => {
  it("returns the body of a 2xx answer", async () => {
    await expect(readJson(Response.json([{ id: 1 }]))).resolves.toEqual([
      { id: 1 },
    ]);
  });

  it("fails with the server's own error", async () => {
    const error = await failure(
      Response.json({ error: "del servidor" }, { status: 409 }),
    );
    expect(error).toEqual(new Error("del servidor"));
  });

  it("gives one plain message whenever the answer has none", async () => {
    const errors = await Promise.all([
      failure(new Response("<html>Bad gateway</html>", { status: 502 })),
      failure(new Response("<html>login</html>")),
      failure(new Response(null, { status: 500 })),
      failure(Response.json(null, { status: 500 })),
      failure(Response.json({ error: { code: 1 } }, { status: 500 })),
    ]);
    const messages = errors.map((error) => {
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(SyntaxError);
      return (error as Error).message;
    });
    expect(messages[0]).toBeTruthy();
    expect(new Set(messages).size).toBe(1);
  });

  it("lets a cancelled read through as a cancellation", async () => {
    const abort = new DOMException("aborted", "AbortError");
    const body = new ReadableStream({
      start: (controller) => controller.error(abort),
    });
    expect(await failure(new Response(body))).toBe(abort);
  });
});

describe("messages for a person", () => {
  it("replaces the browser's own errors and keeps the hub's", () => {
    expect(errorMessage(new Error("del hub"), "reserva")).toBe("del hub");
    for (const error of [
      new TypeError("Failed to fetch"),
      new DOMException("push service error", "AbortError"),
      "texto",
    ])
      expect(errorMessage(error, "reserva")).toBe("reserva");
  });

  it("never shows Better Auth's text", () => {
    const text = "Invalid email or password";
    const known = { code: "INVALID_EMAIL_OR_PASSWORD", status: 401, message: text };
    const unknown = { code: "SOMETHING_NEW", status: 400, message: text };
    const limited = { status: 429, message: text };
    expect(authErrorMessage(unknown, "reserva")).toBe("reserva");
    const messages = [known, limited].map((e) => authErrorMessage(e, "reserva"));
    expect(new Set([...messages, "reserva", text]).size).toBe(4);
  });
});
