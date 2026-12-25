/** An app of the demo (Jellyfin, Radarr…): invented answers on loopback. */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeRequest = {
  url: URL;
  params: Record<string, string>;
  headers: IncomingMessage["headers"];
};
/** JSON, an image, or null for a 404. */
export type FakeAnswer = object | Buffer | null;
/** By path, `:name` for a variable part: `{ "/Items/:id/Images/Primary": … }`. */
export type FakeRoutes = Record<
  string,
  (request: FakeRequest) => FakeAnswer | Promise<FakeAnswer>
>;

function match(pattern: string, path: string): Record<string, string> | null {
  const wanted = pattern.split("/");
  const parts = path.split("/");
  if (wanted.length !== parts.length) return null;
  const params: Record<string, string> = {};
  for (const [i, name] of wanted.entries()) {
    if (name.startsWith(":")) params[name.slice(1)] = parts[i];
    else if (name.toLowerCase() !== parts[i].toLowerCase()) return null;
  }
  return params;
}

/** GET only, and only with the key that `authorized` accepts. */
export async function startFakeApp(
  routes: FakeRoutes,
  authorized: (headers: IncomingMessage["headers"]) => boolean = () => true,
) {
  const server = createServer(async (request, response) => {
    const send = (status: number, body: string | Buffer, type: string) =>
      response.writeHead(status, { "Content-Type": type }).end(body);
    try {
      if (!authorized(request.headers)) return send(401, "", "text/plain");
      if (request.method !== "GET") return send(405, "", "text/plain");
      const url = new URL(request.url ?? "/", "http://localhost");
      for (const [pattern, answer] of Object.entries(routes)) {
        const params = match(pattern, url.pathname);
        if (!params) continue;
        const body = await answer({ url, params, headers: request.headers });
        if (body === null) break;
        return Buffer.isBuffer(body)
          ? send(200, body, "image/png")
          : send(200, JSON.stringify(body), "application/json");
      }
      return send(404, "", "text/plain");
    } catch (error) {
      console.error(error);
      return send(500, "", "text/plain");
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
