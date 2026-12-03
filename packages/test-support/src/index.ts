import http from "node:http";

export * from "./auth.js";

export interface WaitForOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

/**
 * Poll `fn` until it returns a truthy value, or throw after `timeoutMs`.
 * Defaults: 5s timeout, 50ms interval.
 */
export async function waitFor(
  fn: () => boolean | Promise<boolean>,
  options: WaitForOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const intervalMs = options.intervalMs ?? 50;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** A short unique id with an optional prefix, e.g. `tenant-k3f9a1b2`. */
export function uniqueId(prefix = "id"): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Current time as an ISO-8601 string. */
export function isoNow(): string {
  return new Date().toISOString();
}

export interface StubHealthServer {
  url: string;
  close: () => Promise<void>;
}

/**
 * Start a tiny HTTP server answering GET /health with
 * `{service: name, status: "ok", version: "0.1.0"}`.
 * Useful as a stand-in backend service in BFF/E2E tests.
 */
export async function stubHealthServer(port: number, name: string): Promise<StubHealthServer> {
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      const body = JSON.stringify({
        service: name,
        status: "ok",
        version: "0.1.0",
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: "NOT_FOUND", message: "not found" }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address !== null ? address.port : port;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
