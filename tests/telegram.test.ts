import { createServer, type AddressInfo, type Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { incidentHref, readRoute, routeHref } from "@/components/views/routes";
import {
  digestEntities,
  renderDigestSnapshot,
  type DigestDetail,
} from "@/lib/digest-content";
import {
  TELEGRAM_MAX_RETRY_AFTER_MS,
  TELEGRAM_ORIGIN,
  TELEGRAM_TEXT_LIMIT,
  editTelegramMessage,
  sendTelegramMessage,
  sendTelegramReply,
  telegramText,
  type TelegramTransport,
} from "@/lib/telegram";
import type { Metrics } from "@/lib/types";

const BOT_TOKEN = "123456:abcdefghijklmnopqrstuvwxyzABCDEFGH";
const CHAT_ID = "-1001234567890";
const BASE_URL = "https://hub.example.com";

type Call = { url: string; init: RequestInit; body: Record<string, unknown> };

function fakeFetch(
  respond: (call: Call) => Response | Promise<Response>,
): { calls: Call[]; transport: TelegramTransport } {
  const calls: Call[] = [];
  const transport: TelegramTransport = async (url, init) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const call = { url, init, body };
    calls.push(call);
    return respond(call);
  };
  return { calls, transport };
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("incidentHref", () => {
  it("builds the absolute alerts link for one episode without credentials", () => {
    const href = incidentHref(BASE_URL, "nas-home", 12);
    const url = new URL(href);
    expect(url.origin).toBe(BASE_URL);
    expect(url.pathname).toBe("/");
    expect(url.searchParams.get("view")).toBe("alerts");
    expect(url.searchParams.get("host")).toBe("nas-home");
    expect(url.searchParams.get("incident")).toBe("12");
    expect(href).not.toMatch(/token|secret|passkey/i);
  });

  it("rejects an invalid host, episode or base URL", () => {
    expect(() => incidentHref(BASE_URL, "../etc", 1)).toThrow();
    expect(() => incidentHref(BASE_URL, "nas-home", 0)).toThrow();
    expect(() => incidentHref(BASE_URL, "nas-home", 1.5)).toThrow();
    expect(() =>
      incidentHref("https://user:pass@hub.example.com", "nas-home", 1),
    ).toThrow();
    expect(() => incidentHref("not-a-url", "nas-home", 1)).toThrow();
    expect(() => incidentHref("ftp://hub.example.com", "nas-home", 1)).toThrow();
  });

  it("keeps the incident in the route helpers", () => {
    const route = readRoute("?view=alerts&host=nas-home&incident=12");
    expect(route).toMatchObject({ view: "alerts", host: "nas-home", incident: 12 });
    expect(routeHref(route)).toBe("/?view=alerts&host=nas-home&incident=12");
    expect(readRoute("?view=alerts&incident=0").incident).toBeUndefined();
    expect(
      readRoute("?view=alerts&incident=2147483647").incident,
    ).toBe(2147483647);
    expect(
      readRoute("?view=alerts&incident=2147483648").incident,
    ).toBeUndefined();
  });
});

describe("daily digest rendering", () => {
  const SNAPSHOT_AT = new Date("2026-11-26T07:00:00.000Z");
  const DAY = 86_400_000;
  const HOSTS = [
    { id: "nas-home", name: "NAS-HOME" },
    { id: "nas-apps", name: "NAS-APPS" },
  ];

  function detail(
    id: number,
    title: string,
    overrides: Partial<DigestDetail> = {},
  ): DigestDetail {
    return {
      id,
      hostId: "nas-home",
      key: `condition:${id}`,
      title,
      severity: "warning",
      at: SNAPSHOT_AT.getTime() - 3_600_000 + id,
      ...overrides,
    };
  }

  function render(
    details: DigestDetail[],
    overrides: Partial<Parameters<typeof renderDigestSnapshot>[0]> = {},
  ) {
    return renderDigestSnapshot({
      openNow: details.length,
      details,
      hosts: HOSTS,
      snapshotAt: SNAPSHOT_AT,
      ...overrides,
    });
  }

  /** The spans the chat shows in bold. */
  function bold(text: string): string[] {
    return digestEntities(text).map(({ offset, length }) =>
      text.slice(offset, offset + length),
    );
  }

  it("names each server once, over its own lines", () => {
    const rendered = render([
      detail(1, "Uno en NAS-APPS", { hostId: "nas-apps" }),
      detail(2, "Dos en NAS-HOME"),
      detail(3, "Tres en NAS-APPS", { hostId: "nas-apps" }),
    ]);
    const lines = rendered.text.split("\n");

    expect(rendered.listed).toEqual([2, 1, 3]);
    expect(bold(rendered.text)).toEqual([lines[0], "NAS-HOME", "NAS-APPS"]);
    expect(lines.filter((line) => line.includes("NAS-APPS"))).toHaveLength(1);
    expect(lines.findIndex((line) => line.includes("Dos"))).toBeLessThan(
      lines.indexOf("NAS-APPS"),
    );
  });

  it("dates only what has been open for a day or more", () => {
    const line = (at: number) =>
      render([detail(1, "Aviso", { at })]).text.split("\n").at(-1)!;
    const now = SNAPSHOT_AT.getTime();
    const fresh = line(now - DAY + 1);

    expect(fresh).not.toMatch(/\d/);
    expect(line(now - DAY)).toMatch(/\b1\b/);
    expect(line(now - 3 * DAY - 1)).toMatch(/\b3\b/);
  });

  it("adds the current share to a volume and no figure to the rest", () => {
    const metrics = new Map([
      [
        "nas-home",
        {
          cpu: 97,
          disks: [{ name: "Media", root: "media", used: 92, total: 100 }],
        } as unknown as Metrics,
      ],
    ]);
    const { text } = render(
      [
        detail(1, "Volumen", { key: "disk:media" }),
        detail(2, "Procesador", { key: "cpu" }),
      ],
      { metrics },
    );
    const lines = text.split("\n");

    expect(lines.find((line) => line.includes("Media"))).toContain("92 %");
    expect(lines.find((line) => line.includes("Procesador"))).not.toMatch(/\d/);
    // Without a fresh reading the title still says what it is.
    expect(render([detail(1, "Volumen", { key: "disk:media" })]).text).toContain(
      "Volumen",
    );
  });

  it("does not split surrogate pairs or let a title forge another row", () => {
    const hostile = `${"😀".repeat(80)}\n\nNAS-FALSO\n🔴 forjada\u0000\u0007\u202e`;
    const plain = render([detail(1, "Uno"), detail(2, "Sin sorpresas")]);
    const rendered = render([detail(1, hostile), detail(2, "Sin sorpresas")]);

    expect(rendered.text.length).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
    expect(rendered.text).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
    expect(rendered.text).not.toContain("\u0000");
    expect(rendered.text.split("\n")).toHaveLength(plain.text.split("\n").length);
    expect(bold(rendered.text)).toEqual(bold(plain.text));
  });

  it("orders episodes that share an instant by id", () => {
    const at = SNAPSHOT_AT.getTime() - 5;
    const rendered = render([
      detail(3, "Tercera", { at }),
      detail(1, "Primera", { at }),
      detail(2, "Segunda", { at }),
    ]);

    expect(rendered.listed).toEqual([1, 2, 3]);
  });

  it("never exceeds the limit and counts exactly what it leaves out", () => {
    const details = Array.from({ length: 80 }, (_, index) =>
      detail(index + 1, `Aviso ${index + 1} ${"z".repeat(100)}`, {
        hostId: index % 2 ? "nas-home" : "nas-apps",
      }),
    );
    for (const limit of [60, 260, 512, 2_048, TELEGRAM_TEXT_LIMIT]) {
      const rendered = render(details, { openNow: 95, limit });
      expect(rendered.text.length).toBeLessThanOrEqual(limit);
      expect(rendered.omitted).toBeGreaterThanOrEqual(15);
      expect(rendered.listed.length + rendered.omitted).toBe(95);
      expect(rendered.text.endsWith(`+${rendered.omitted} más`)).toBe(true);
      // No server is named without something under it.
      const named = new Set(
        rendered.listed.map((id) => details[id - 1].hostId),
      );
      expect(bold(rendered.text)).toHaveLength(1 + named.size);
    }
    expect(render(details.slice(0, 2)).text).not.toContain("+");
  });
});

describe("telegram client", () => {
  it("sends plain text with a URL button to the fixed provider origin", async () => {
    const provider = fakeFetch(() =>
      json({ ok: true, result: { message_id: 77, chat: { id: -1001234567890 } } }),
    );
    const result = await sendTelegramMessage(
      {
        chatId: CHAT_ID,
        text: "Incidencia de prueba",
        keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 12) }]],
      },
      { botToken: BOT_TOKEN, fetchImpl: provider.transport },
    );

    expect(provider.calls).toHaveLength(1);
    const [call] = provider.calls;
    expect(call.url).toBe(
      `${TELEGRAM_ORIGIN}/bot${BOT_TOKEN}/sendMessage`,
    );
    expect(call.init.method).toBe("POST");
    expect(call.init.redirect).toBe("error");
    expect(call.body.chat_id).toBe(CHAT_ID);
    expect(call.body.text).toBe("Incidencia de prueba");
    expect(call.body).not.toHaveProperty("parse_mode");
    const markup = call.body.reply_markup as {
      inline_keyboard: Array<Array<{ text: string; url: string }>>;
    };
    expect(markup.inline_keyboard[0]).toHaveLength(1);
    expect(markup.inline_keyboard[0][0].url).toBe(
      incidentHref(BASE_URL, "nas-home", 12),
    );
    expect(typeof markup.inline_keyboard[0][0].text).toBe("string");
    expect(result).toEqual({
      state: "sent",
      chatId: String(-1001234567890),
      messageId: "77",
    });
  });

  it("truncates plain text to the provider limit", async () => {
    const provider = fakeFetch(() =>
      json({ ok: true, result: { message_id: 1 } }),
    );
    await sendTelegramMessage(
      {
        chatId: CHAT_ID,
        text: "x".repeat(TELEGRAM_TEXT_LIMIT + 50),
        keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]],
      },
      { botToken: BOT_TOKEN, fetchImpl: provider.transport },
    );
    const text = String(provider.calls[0].body.text);
    expect(text.length).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
    expect(telegramText("y".repeat(TELEGRAM_TEXT_LIMIT + 5)).length).toBe(
      TELEGRAM_TEXT_LIMIT,
    );
  });

  it("honours retry_after in seconds", async () => {
    const provider = fakeFetch(() =>
      json(
        {
          ok: false,
          error_code: 429,
          description: "Too Many Requests",
          parameters: { retry_after: 12 },
        },
        429,
      ),
    );
    const result = await sendTelegramMessage(
      { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
      { botToken: BOT_TOKEN, fetchImpl: provider.transport },
    );
    expect(result).toMatchObject({
      state: "retry",
      status: 429,
      retryAfterMs: 12_000,
      reason: "rate_limited",
    });
  });

  it("classifies 429 without a usable wait as a retry with no deadline", async () => {
    const provider = fakeFetch(() => json({ ok: false }, 429));
    const result = await sendTelegramMessage(
      { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
      { botToken: BOT_TOKEN, fetchImpl: provider.transport },
    );
    expect(result).toMatchObject({ state: "retry", retryAfterMs: null });
  });

  it("clamps a provider wait that would leave the representable range", async () => {
    for (const retryAfter of [TELEGRAM_MAX_RETRY_AFTER_MS, 1e12, 1e308]) {
      const provider = fakeFetch(() =>
        json(
          { ok: false, error_code: 429, parameters: { retry_after: retryAfter } },
          429,
        ),
      );
      const result = await sendTelegramMessage(
        { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
        { botToken: BOT_TOKEN, fetchImpl: provider.transport },
      );
      expect(result).toMatchObject({
        state: "retry",
        reason: "rate_limited",
        retryAfterMs: TELEGRAM_MAX_RETRY_AFTER_MS,
      });
    }
  });

  it("treats 400, 403 and 404 as confirmed permanent rejections", async () => {
    for (const status of [400, 403, 404]) {
      const provider = fakeFetch(() => json({ ok: false }, status));
      const result = await sendTelegramMessage(
        { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
        { botToken: BOT_TOKEN, fetchImpl: provider.transport },
      );
      expect(result).toMatchObject({ state: "rejected", status });
    }
  });

  it("does not confirm a 5xx, a broken body or a missing message id", async () => {
    const server = fakeFetch(() => json({ ok: false }, 500));
    expect(
      await sendTelegramMessage(
        { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
        { botToken: BOT_TOKEN, fetchImpl: server.transport },
      ),
    ).toMatchObject({ state: "uncertain", reason: "telegram_server_error" });

    const broken = fakeFetch(() => new Response("{", { status: 200 }));
    expect(
      await sendTelegramMessage(
        { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
        { botToken: BOT_TOKEN, fetchImpl: broken.transport },
      ),
    ).toMatchObject({ state: "uncertain", reason: "invalid_response" });

    const noId = fakeFetch(() => json({ ok: true, result: {} }));
    expect(
      await sendTelegramMessage(
        { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
        { botToken: BOT_TOKEN, fetchImpl: noId.transport },
      ),
    ).toMatchObject({ state: "uncertain", reason: "missing_message_id" });
  });

  it("treats a transport failure as an uncertain attempt", async () => {
    const failed: TelegramTransport = async () => {
      throw new Error("network down");
    };
    const result = await sendTelegramMessage(
      { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
      { botToken: BOT_TOKEN, fetchImpl: failed },
    );
    expect(result).toMatchObject({ state: "uncertain", reason: "network" });
  });

  describe("a request that never left this machine", () => {
    const failure = (code: string, syscall?: string) =>
      Object.assign(new Error(code), syscall ? { code, syscall } : { code });
    const sendFailingWith = (cause: unknown) =>
      sendTelegramMessage(
        { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
        {
          botToken: BOT_TOKEN,
          fetchImpl: async () => {
            throw new TypeError("fetch failed", { cause });
          },
        },
      );

    it.each([
      ["ENOTFOUND", "getaddrinfo"],
      ["EAI_AGAIN", "getaddrinfo"],
      ["ECONNREFUSED", "connect"],
      ["ENETUNREACH", "connect"],
      ["EHOSTUNREACH", "connect"],
      ["ETIMEDOUT", "connect"],
      // Raised by `fetch` or by the TLS handshake: no system call.
      ["UND_ERR_CONNECT_TIMEOUT", undefined],
      ["CERT_HAS_EXPIRED", undefined],
      ["ERR_TLS_CERT_ALTNAME_INVALID", undefined],
    ])("reports %s as unsent", async (code, syscall) => {
      expect(await sendFailingWith(failure(code, syscall))).toMatchObject({
        state: "unsent",
      });
    });

    it.each([
      ["ECONNRESET", "read"],
      ["EPIPE", "write"],
      ["ETIMEDOUT", "read"],
      ["UND_ERR_SOCKET", undefined],
      ["ECONNRESET", undefined],
      ["ERR_SSL_SSLV3_ALERT_BAD_RECORD_MAC", undefined],
      // An established socket: the provider may already have the request.
      ["EHOSTUNREACH", "read"],
    ])("keeps %s on %s uncertain", async (code, syscall) => {
      expect(await sendFailingWith(failure(code, syscall))).toMatchObject({
        state: "uncertain",
      });
    });

    it("needs every address of an aggregate to have failed to connect", async () => {
      const refused = failure("ECONNREFUSED", "connect");
      const unreachable = failure("ENETUNREACH", "connect");
      const timedOut = failure("ETIMEDOUT", "connect");
      const reset = failure("ECONNRESET", "read");
      // Node copies the first code onto the aggregate: it must not decide.
      const aggregate = (errors: Error[]) =>
        Object.assign(new AggregateError(errors), { code: "ECONNREFUSED", syscall: "connect" });
      expect(await sendFailingWith(aggregate([refused, unreachable, timedOut]))).toMatchObject({
        state: "unsent",
      });
      expect(await sendFailingWith(aggregate([refused, reset]))).toMatchObject({
        state: "uncertain",
      });
      expect(await sendFailingWith(aggregate([]))).toMatchObject({
        state: "uncertain",
      });
    });

    it.each(["127.0.0.1", "localhost"])(
      "recognises the error of a real fetch to a closed port on %s",
      async (host) => {
        const server = createServer();
        await new Promise<void>((resolve) => server.listen(0, resolve));
        const { port } = server.address() as AddressInfo;
        await new Promise((resolve) => server.close(resolve));
        const result = await sendTelegramMessage(
          { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
          {
            botToken: BOT_TOKEN,
            fetchImpl: (_url, init) => fetch(`http://${host}:${port}/`, init),
          },
        );
        expect(result).toMatchObject({ state: "unsent" });
      },
    );

    /** One real `fetch` to a local server that treats each socket its own way. */
    async function sendTo(protocol: "http" | "https", onSocket: (socket: Socket) => void) {
      const sockets: Socket[] = [];
      const server = createServer((socket) => {
        sockets.push(socket);
        socket.on("error", () => {});
        onSocket(socket);
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      try {
        return await sendTelegramMessage(
          { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
          {
            botToken: BOT_TOKEN,
            fetchImpl: (_url, init) => fetch(`${protocol}://127.0.0.1:${port}/`, init),
          },
        );
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => server.close(resolve));
      }
    }

    it("keeps uncertain a request the server read before closing", async () => {
      let received = "";
      const result = await sendTo("http", (socket) =>
        socket.on("data", (chunk) => {
          received += chunk;
          if (received.includes("aviso")) socket.end();
        }),
      );
      expect(received).toContain("aviso");
      expect(result).toMatchObject({ state: "uncertain" });
    });

    it("reports as unsent a connection closed during the TLS handshake", async () => {
      const result = await sendTo("https", (socket) =>
        socket.once("data", () => socket.end()),
      );
      expect(result).toMatchObject({ state: "unsent" });
    });

    // Real 10 s wait: the connect timeout of `fetch` must win over ours.
    it("reports as unsent a connection that never completes", { timeout: 20_000 }, async () => {
      expect(await sendTo("https", () => {})).toMatchObject({ state: "unsent" });
    });

    it("reports as unsent a request cancelled before it starts", async () => {
      const provider = fakeFetch(() => json({ ok: true, result: { message_id: 1 } }));
      const result = await sendTelegramMessage(
        { chatId: CHAT_ID, text: "aviso", keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 1) }]] },
        { botToken: BOT_TOKEN, fetchImpl: provider.transport, signal: AbortSignal.abort() },
      );
      expect(result).toMatchObject({ state: "unsent", reason: "aborted" });
      expect(provider.calls).toHaveLength(0);
    });
  });

  it("edits the original message and accepts already-applied content", async () => {
    const applied = fakeFetch(() =>
      json({ ok: false, error_code: 400, description: "Bad Request: message is not modified" }, 400),
    );
    const result = await editTelegramMessage(
      {
        chatId: CHAT_ID,
        messageId: "77",
        text: "Severidad actualizada",
        keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 12) }]],
      },
      { botToken: BOT_TOKEN, fetchImpl: applied.transport },
    );
    expect(result).toMatchObject({
      state: "sent",
      chatId: CHAT_ID,
      messageId: "77",
    });
    const [call] = applied.calls;
    expect(call.url).toBe(`${TELEGRAM_ORIGIN}/bot${BOT_TOKEN}/editMessageText`);
    expect(call.body).toMatchObject({ chat_id: CHAT_ID, message_id: "77" });
    expect(call.body).not.toHaveProperty("parse_mode");
  });

  it("reports a deleted message as a permanent edit failure", async () => {
    const provider = fakeFetch(() =>
      json(
        {
          ok: false,
          error_code: 400,
          description: "Bad Request: message to edit not found",
        },
        400,
      ),
    );
    const result = await editTelegramMessage(
      {
        chatId: CHAT_ID,
        messageId: "77",
        text: "Cierre",
        keyboard: [[{ text: "Abrir", url: incidentHref(BASE_URL, "nas-home", 12) }]],
      },
      { botToken: BOT_TOKEN, fetchImpl: provider.transport },
    );
    expect(result).toMatchObject({
      state: "rejected",
      status: 400,
      reason: "message_missing",
    });
  });

  it("replies quoting the notice without sound and without a keyboard", async () => {
    const provider = fakeFetch(() =>
      json({ ok: true, result: { message_id: 88, chat: { id: -1001234567890 } } }),
    );
    const result = await sendTelegramReply(
      { chatId: CHAT_ID, replyToMessageId: "77", text: "Por qué me llegó" },
      { botToken: BOT_TOKEN, fetchImpl: provider.transport },
    );

    expect(provider.calls).toHaveLength(1);
    const [call] = provider.calls;
    expect(call.url).toBe(`${TELEGRAM_ORIGIN}/bot${BOT_TOKEN}/sendMessage`);
    expect(call.body).toMatchObject({
      chat_id: CHAT_ID,
      text: "Por qué me llegó",
      disable_notification: true,
      reply_parameters: { message_id: 77, allow_sending_without_reply: true },
    });
    expect(call.body).not.toHaveProperty("reply_markup");
    expect(call.body).not.toHaveProperty("parse_mode");
    expect(result).toEqual({
      state: "sent",
      chatId: String(-1001234567890),
      messageId: "88",
    });
    // The token only lives in the URL `botRequest` builds; no result carries it.
    expect(JSON.stringify(result)).not.toContain(BOT_TOKEN);
  });

  it("refuses a reply to a message id that is not a safe integer", async () => {
    const provider = fakeFetch(() =>
      json({ ok: true, result: { message_id: 1 } }),
    );
    for (const replyToMessageId of ["", "abc", "1.5", "-3", "0"]) {
      expect(
        await sendTelegramReply(
          { chatId: CHAT_ID, replyToMessageId, text: "x" },
          { botToken: BOT_TOKEN, fetchImpl: provider.transport },
        ),
      ).toEqual({ state: "rejected", status: 400, reason: "message_missing" });
    }
    // A refused reply never reaches the provider.
    expect(provider.calls).toHaveLength(0);
  });
});
