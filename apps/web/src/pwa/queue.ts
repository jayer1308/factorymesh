import { newClientMutationId } from "@factorymesh/api-client";

/**
 * Offline mutation queue (M2 R-6 / AC-7).
 *
 * While the browser is offline, sales mutations (ship / confirm /
 * create-order) are stored in IndexedDB instead of being lost. On
 * reconnect the queue replays them in order, each carrying its
 * `clientMutationId` as the server-side idempotency key, so a retried
 * or replayed mutation can never ship a unit twice.
 *
 * A replayed ship that the server refuses with 409 SHIP_CONFLICT is
 * NOT dropped: it is marked `conflicted` and kept, with the server
 * state attached, so the UI can show the conflict screen.
 *
 * No new dependencies: the IndexedDB wrapper below is hand-written,
 * and the unit tests run against the in-memory store.
 */

export type MutationKind = "ship" | "confirm" | "create-order";
export type QueuedMutationStatus = "pending" | "conflicted" | "failed";

export interface QueuedMutation {
  /** Idempotency key (uuid); also sent as `clientMutationId` in the body. */
  id: string;
  kind: MutationKind;
  url: string;
  method: string;
  body: Record<string, unknown>;
  createdAt: string;
  status: QueuedMutationStatus;
  /** Set when a replay was refused with 409 SHIP_CONFLICT. */
  conflict?: { code: string; message: string; serverBody?: unknown };
  /** Set when a replay failed with a non-retryable (4xx) error. */
  error?: { code?: string; message: string };
}

export interface MutationStore {
  list(): Promise<QueuedMutation[]>;
  put(item: QueuedMutation): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

/** In-memory store: used by unit tests and as a fallback when IndexedDB is unavailable. */
export class MemoryMutationStore implements MutationStore {
  private readonly items = new Map<string, QueuedMutation>();

  async list(): Promise<QueuedMutation[]> {
    return [...this.items.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async put(item: QueuedMutation): Promise<void> {
    this.items.set(item.id, item);
  }

  async remove(id: string): Promise<void> {
    this.items.delete(id);
  }

  async clear(): Promise<void> {
    this.items.clear();
  }
}

const DB_NAME = "factorymesh-pwa";
const STORE_NAME = "queued-mutations";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // TEMP-DIAG (round 11): trace where the offline enqueue hangs.
    console.log("[diag-queue] openDb start");
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      console.log("[diag-queue] openDb onupgradeneeded");
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => {
      console.log("[diag-queue] openDb onsuccess");
      resolve(request.result);
    };
    request.onerror = () => {
      console.log("[diag-queue] openDb onerror", request.error);
      reject(request.error ?? new Error("Không mở được IndexedDB."));
    };
    request.onblocked = () => {
      console.log("[diag-queue] openDb ONBLOCKED — another connection holds the DB");
    };
  });
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Lỗi IndexedDB."));
  });
}

/**
 * Wait for an IndexedDB transaction to COMMIT. A request's `onsuccess`
 * fires before the transaction commits, so resolving on the request
 * alone leaves a race: a reader that starts right after (e.g. the
 * QUEUE_CHANGED_EVENT handler re-reading the queue) opens a new
 * transaction that snapshots the pre-write state and never sees the
 * just-written item — it then clears the `ship-queued` notice that
 * the mutation's onSuccess had just set. Waiting for `oncomplete`
 * makes every write visible to the next read.
 */
function awaitTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Lỗi IndexedDB."));
    tx.onabort = () => reject(tx.error ?? new Error("Lỗi IndexedDB."));
  });
}

/** IndexedDB-backed store (the production store). */
export class IndexedDBMutationStore implements MutationStore {
  async list(): Promise<QueuedMutation[]> {
    const db = await openDb();
    try {
      const items = await promisify(
        db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll(),
      );
      return (items as QueuedMutation[]).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    } finally {
      db.close();
    }
  }

  async put(item: QueuedMutation): Promise<void> {
    const db = await openDb();
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      // Attach oncomplete BEFORE the request: a transaction with no
      // pending requests can commit as soon as the current microtask
      // yields, and an oncomplete attached after the put resolves
      // would never fire — put() would hang forever and the
      // mutation would stay pending (button disabled, nothing
      // queued). Attaching first guarantees the handler is in place.
      const done = awaitTransaction(tx);
      console.log("[diag-queue] put request start", item.id);
      await promisify(tx.objectStore(STORE_NAME).put(item));
      console.log("[diag-queue] put request ok, awaiting tx complete");
      await done;
      console.log("[diag-queue] put tx complete");
    } finally {
      db.close();
    }
  }

  async remove(id: string): Promise<void> {
    const db = await openDb();
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = awaitTransaction(tx);
      await promisify(tx.objectStore(STORE_NAME).delete(id));
      await done;
    } finally {
      db.close();
    }
  }

  async clear(): Promise<void> {
    const db = await openDb();
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = awaitTransaction(tx);
      await promisify(tx.objectStore(STORE_NAME).clear());
      await done;
    } finally {
      db.close();
    }
  }
}

/**
 * The queue used by the app: IndexedDB in the browser, in-memory when
 * IndexedDB is unavailable (e.g. private mode) or not present (tests).
 */
export function createDefaultStore(): MutationStore {
  if (typeof indexedDB !== "undefined") {
    return new IndexedDBMutationStore();
  }
  return new MemoryMutationStore();
}

export class MutationQueue {
  constructor(private readonly store: MutationStore = createDefaultStore()) {}

  /** Enqueue a mutation; returns the stored item (with its idempotency key). */
  async enqueue(
    kind: MutationKind,
    url: string,
    method: string,
    body: Record<string, unknown>,
  ): Promise<QueuedMutation> {
    const id = newClientMutationId();
    const item: QueuedMutation = {
      id,
      kind,
      url,
      method,
      body: { ...body, clientMutationId: id },
      createdAt: new Date().toISOString(),
      status: "pending",
    };
    await this.store.put(item);
    return item;
  }

  async list(): Promise<QueuedMutation[]> {
    return this.store.list();
  }

  async listPending(): Promise<QueuedMutation[]> {
    return (await this.store.list()).filter((item) => item.status === "pending");
  }

  async remove(id: string): Promise<void> {
    await this.store.remove(id);
  }

  async markConflicted(
    id: string,
    conflict: NonNullable<QueuedMutation["conflict"]>,
  ): Promise<void> {
    const items = await this.store.list();
    const item = items.find((i) => i.id === id);
    if (item) {
      await this.store.put({ ...item, status: "conflicted", conflict });
    }
  }

  async markFailed(id: string, error: NonNullable<QueuedMutation["error"]>): Promise<void> {
    const items = await this.store.list();
    const item = items.find((i) => i.id === id);
    if (item) {
      await this.store.put({ ...item, status: "failed", error });
    }
  }

  async clear(): Promise<void> {
    await this.store.clear();
  }
}

export interface SyncDeps {
  fetchFn?: typeof fetch;
  /** Fresh CSRF token for the replayed requests (per-session token). */
  getCsrfToken: () => Promise<string | undefined>;
}

export interface SyncSummary {
  synced: number;
  conflicted: number;
  failed: number;
  remaining: number;
}

async function parseErrorBody(response: Response): Promise<{ code?: string; message: string }> {
  try {
    const body = (await response.clone().json()) as { code?: unknown; message?: unknown };
    return {
      code: typeof body.code === "string" ? body.code : undefined,
      message: typeof body.message === "string" ? body.message : `Lỗi ${response.status}.`,
    };
  } catch {
    return { message: `Lỗi ${response.status}.` };
  }
}

/**
 * Replay every pending mutation, oldest first.
 *  - 2xx: the mutation landed; it is removed from the queue.
 *  - 409 SHIP_CONFLICT: kept as `conflicted` with the server state —
 *    the unit was already shipped, it is never shipped twice.
 *  - other 4xx: kept as `failed` (retrying cannot fix it).
 *  - 5xx / network error: left `pending`; the sync stops here because
 *    connectivity (or the server) is likely gone.
 */
export async function syncQueue(queue: MutationQueue, deps: SyncDeps): Promise<SyncSummary> {
  const fetchFn = deps.fetchFn ?? fetch;
  const csrfToken = await deps.getCsrfToken();
  const summary: SyncSummary = { synced: 0, conflicted: 0, failed: 0, remaining: 0 };
  const pending = await queue.listPending();
  for (const item of pending) {
    let response: Response;
    try {
      response = await fetchFn(item.url, {
        method: item.method,
        headers: {
          "content-type": "application/json",
          ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
        },
        body: JSON.stringify(item.body),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      // Network error: stop here, everything from here on stays queued.
      break;
    }
    if (response.ok) {
      await queue.remove(item.id);
      summary.synced += 1;
      continue;
    }
    if (response.status === 409) {
      const parsed = await parseErrorBody(response);
      await queue.markConflicted(item.id, {
        code: parsed.code ?? "SHIP_CONFLICT",
        message: parsed.message,
        serverBody: await safeJson(response),
      });
      summary.conflicted += 1;
      continue;
    }
    if (response.status >= 400 && response.status < 500) {
      const parsed = await parseErrorBody(response);
      await queue.markFailed(item.id, { code: parsed.code, message: parsed.message });
      summary.failed += 1;
      continue;
    }
    // 5xx: leave pending and stop — the server may be down.
    break;
  }
  summary.remaining = (await queue.listPending()).length;
  return summary;
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.clone().json();
  } catch {
    return undefined;
  }
}

/** True when the browser reports it is online. */
export function isOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}

/**
 * The app-wide offline queue (IndexedDB in the browser, in-memory in
 * tests / when IndexedDB is unavailable). Pages enqueue through this
 * singleton so the panel and the sync hook see the same items.
 */
export const offlineQueue = new MutationQueue();

/** Event fired on `window` whenever the queue contents change. */
export const QUEUE_CHANGED_EVENT = "fm-queue-changed";

export function notifyQueueChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(QUEUE_CHANGED_EVENT));
  }
}
