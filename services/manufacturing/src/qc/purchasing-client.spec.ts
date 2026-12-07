import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_PURCHASING_CLIENT, PurchasingClientError } from "./purchasing-client";

const T1 = "10000000-0000-4000-8000-000000000001";
const RECEIPT = "20000000-0000-4000-8000-000000000002";
const LINE1 = "30000000-0000-4000-8000-000000000003";

describe("DEFAULT_PURCHASING_CLIENT", () => {
  let server: Server;
  let port: number;
  // Holder object (not a plain `let`): assignments inside the server
  // callback must stay visible to the test assertions without TS
  // narrowing the variable to its last local assignment.
  const seen: { current: { method?: string; url?: string; auth?: string; body?: unknown } | null } =
    {
      current: null,
    };

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res) => {
      let raw = "";
      req.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
      });
      req.on("end", () => {
        seen.current = {
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          body: raw ? (JSON.parse(raw) as unknown) : null,
        };
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        port = (server.address() as { port: number }).port;
        resolve();
      });
    });
    process.env.PURCHASING_URL = `http://localhost:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    delete process.env.PURCHASING_URL;
  });

  it("posts QC to the tenant-scoped path with the bearer token forwarded", async () => {
    seen.current = null;
    await DEFAULT_PURCHASING_CLIENT.notifyQc(
      T1,
      RECEIPT,
      "user-qc-1",
      [{ receiptLineId: LINE1, result: "pass" }],
      "tok-123",
    );
    expect(seen.current).toMatchObject({
      method: "POST",
      url: `/api/v1/tenants/${T1}/receipts/${RECEIPT}/qc`,
      auth: "Bearer tok-123",
      body: { tenantId: T1, decidedBy: "user-qc-1" },
    });
  });

  it("posts disposition to the tenant-scoped path with the bearer token forwarded", async () => {
    seen.current = null;
    await DEFAULT_PURCHASING_CLIENT.notifyDisposition(
      T1,
      RECEIPT,
      "user-qc-1",
      [{ receiptLineId: LINE1, disposition: "return", reason: "damaged" }],
      "tok-456",
    );
    expect(seen.current).toMatchObject({
      url: `/api/v1/tenants/${T1}/receipts/${RECEIPT}/disposition`,
      auth: "Bearer tok-456",
    });
  });

  it("refuses to call without a bearer token (fail-closed, 502)", async () => {
    seen.current = null;
    await expect(
      DEFAULT_PURCHASING_CLIENT.notifyQc(
        T1,
        RECEIPT,
        "user-qc-1",
        [{ receiptLineId: LINE1, result: "pass" }],
        "",
      ),
    ).rejects.toBeInstanceOf(PurchasingClientError);
    expect(seen.current).toBeNull();
  });
});
