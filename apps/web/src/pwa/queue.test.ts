import { describe, expect, it, vi } from "vitest";
import { MemoryMutationStore, MutationQueue, syncQueue } from "./queue.js";

function queueWithFetch(fetchFn: (url: string, init?: RequestInit) => Promise<Response>): {
  queue: MutationQueue;
  fetchMock: ReturnType<typeof vi.fn>;
} {
  const queue = new MutationQueue(new MemoryMutationStore());
  const fetchMock = vi.fn(fetchFn);
  return { queue, fetchMock };
}

describe("MutationQueue", () => {
  it("enqueue stores the mutation with a clientMutationId in the body", async () => {
    const queue = new MutationQueue(new MemoryMutationStore());
    const item = await queue.enqueue("ship", "/api/v1/tenants/t1/orders/o1/ship", "POST", {
      lineId: "l1",
      qty: 2,
    });
    expect(item.id).toBeTruthy();
    expect(item.status).toBe("pending");
    expect(item.body.clientMutationId).toBe(item.id);
    expect(item.body.lineId).toBe("l1");
    const items = await queue.list();
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(item.id);
  });

  it("markConflicted keeps the item with the server state attached", async () => {
    const queue = new MutationQueue(new MemoryMutationStore());
    const item = await queue.enqueue("ship", "/api/v1/x", "POST", { lineId: "l1", qty: 6 });
    await queue.markConflicted(item.id, {
      code: "SHIP_CONFLICT",
      message: "Đã xuất kho rồi.",
      serverBody: { code: "SHIP_CONFLICT", shippedQty: 6 },
    });
    const items = await queue.list();
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe("conflicted");
    expect(items[0].conflict?.code).toBe("SHIP_CONFLICT");
    expect(items[0].conflict?.serverBody).toEqual({ code: "SHIP_CONFLICT", shippedQty: 6 });
    // A conflicted item is no longer pending: it will not replay again.
    expect(await queue.listPending()).toHaveLength(0);
  });

  it("remove dequeues, clear empties the queue", async () => {
    const queue = new MutationQueue(new MemoryMutationStore());
    const a = await queue.enqueue("confirm", "/api/v1/x", "POST", {});
    await queue.enqueue("ship", "/api/v1/y", "POST", {});
    await queue.remove(a.id);
    expect((await queue.list()).length).toBe(1);
    await queue.clear();
    expect(await queue.list()).toHaveLength(0);
  });
});

describe("syncQueue", () => {
  it("200 dequeues the mutation and sends the CSRF token", async () => {
    const { queue, fetchMock } = queueWithFetch(
      async () =>
        new Response(JSON.stringify({ id: "o1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    await queue.enqueue("ship", "/api/v1/tenants/t1/orders/o1/ship", "POST", {
      lineId: "l1",
      qty: 2,
    });
    const summary = await syncQueue(queue, {
      fetchFn: fetchMock as unknown as typeof fetch,
      getCsrfToken: async () => "csrf-1",
    });
    expect(summary).toEqual({ synced: 1, conflicted: 0, failed: 0, remaining: 0 });
    expect(await queue.list()).toHaveLength(0);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("csrf-1");
    expect(JSON.parse(String(init.body)).clientMutationId).toBeTruthy();
  });

  it("409 SHIP_CONFLICT marks the item conflicted and never deletes it", async () => {
    const { queue, fetchMock } = queueWithFetch(
      async () =>
        new Response(
          JSON.stringify({ code: "SHIP_CONFLICT", message: "Đã xuất kho đơn vị này rồi." }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    );
    await queue.enqueue("ship", "/api/v1/tenants/t1/orders/o1/ship", "POST", {
      lineId: "l1",
      qty: 6,
    });
    const summary = await syncQueue(queue, {
      fetchFn: fetchMock as unknown as typeof fetch,
      getCsrfToken: async () => "csrf-1",
    });
    expect(summary.conflicted).toBe(1);
    expect(summary.synced).toBe(0);
    const items = await queue.list();
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe("conflicted");
    expect(items[0].conflict?.code).toBe("SHIP_CONFLICT");
    // The conflicted item is not replayed again on the next sync.
    const second = await syncQueue(queue, {
      fetchFn: fetchMock as unknown as typeof fetch,
      getCsrfToken: async () => "csrf-1",
    });
    expect(second).toEqual({ synced: 0, conflicted: 0, failed: 0, remaining: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("network error leaves the mutation queued and stops the sync", async () => {
    const { queue, fetchMock } = queueWithFetch(async () => {
      throw new Error("Failed to fetch");
    });
    await queue.enqueue("ship", "/api/v1/tenants/t1/orders/o1/ship", "POST", {
      lineId: "l1",
      qty: 2,
    });
    await queue.enqueue("confirm", "/api/v1/tenants/t1/orders/o1/confirm", "POST", {});
    const summary = await syncQueue(queue, {
      fetchFn: fetchMock as unknown as typeof fetch,
      getCsrfToken: async () => "csrf-1",
    });
    expect(summary).toEqual({ synced: 0, conflicted: 0, failed: 0, remaining: 2 });
    expect(await queue.listPending()).toHaveLength(2);
  });

  it("other 4xx marks the item failed (not retried), 5xx stays pending", async () => {
    const { queue, fetchMock } = queueWithFetch(async (url: string) =>
      url.includes("/bad")
        ? new Response(JSON.stringify({ code: "VALIDATION_FAILED", message: "Sai dữ liệu." }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        : new Response("boom", { status: 502 }),
    );
    await queue.enqueue("create-order", "/api/v1/bad", "POST", {});
    await queue.enqueue("ship", "/api/v1/down", "POST", {});
    const summary = await syncQueue(queue, {
      fetchFn: fetchMock as unknown as typeof fetch,
      getCsrfToken: async () => "csrf-1",
    });
    expect(summary.failed).toBe(1);
    expect(summary.remaining).toBe(1);
    const items = await queue.list();
    expect(items.find((i) => i.url.includes("/bad"))?.status).toBe("failed");
    expect(items.find((i) => i.url.includes("/down"))?.status).toBe("pending");
  });

  it("replays in FIFO order and stops at the first network error", async () => {
    const calls: string[] = [];
    const { queue, fetchMock } = queueWithFetch(async (url: string) => {
      calls.push(url);
      if (url.includes("/second")) {
        throw new Error("offline");
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    await queue.enqueue("confirm", "/api/v1/first", "POST", {});
    await queue.enqueue("ship", "/api/v1/second", "POST", {});
    await queue.enqueue("ship", "/api/v1/third", "POST", {});
    const summary = await syncQueue(queue, {
      fetchFn: fetchMock as unknown as typeof fetch,
      getCsrfToken: async () => undefined,
    });
    expect(summary.synced).toBe(1);
    expect(summary.remaining).toBe(2);
    expect(calls).toEqual(["/api/v1/first", "/api/v1/second"]);
  });
});
