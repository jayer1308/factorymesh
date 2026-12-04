import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@factorymesh/ui";
import { useAuthMe, useCsrfToken } from "../lib/session.js";
import ConflictScreen, { kindLabel } from "./ConflictScreen.js";
import {
  QUEUE_CHANGED_EVENT,
  isOnline,
  notifyQueueChanged,
  offlineQueue,
  syncQueue,
  type QueuedMutation,
  type SyncSummary,
} from "./queue.js";

/**
 * Offline banner + queued-mutations panel (M2 R-6).
 *
 * - Shows an offline banner whenever the browser is offline.
 * - Lists queued (pending / conflicted / failed) mutations.
 * - Replays the queue on the `online` event and on app load.
 * - A 409 SHIP_CONFLICT replay renders the conflict screen instead
 *   of silently dropping the mutation.
 */
/** Reactive online/offline state for pages that must stay usable offline. */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(isOnline());
  useEffect(() => {
    const onOnline = (): void => setOnline(true);
    const onOffline = (): void => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  return online;
}

export function useOfflineQueue() {
  const { data: me } = useAuthMe();
  const { data: csrf } = useCsrfToken(Boolean(me?.authenticated));
  const csrfRef = useRef<string | undefined>(csrf);
  csrfRef.current = csrf;
  const queryClient = useQueryClient();
  const [online, setOnline] = useState<boolean>(isOnline());
  const [items, setItems] = useState<QueuedMutation[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<SyncSummary | null>(null);
  const syncingRef = useRef(false);

  const refresh = useCallback(async () => {
    setItems(await offlineQueue.list());
  }, []);

  const runSync = useCallback(async () => {
    if (syncingRef.current || !isOnline()) {
      return;
    }
    syncingRef.current = true;
    setSyncing(true);
    try {
      const summary = await syncQueue(offlineQueue, {
        getCsrfToken: async () => csrfRef.current,
      });
      setLastSync(summary);
      await refresh();
      if (summary.synced > 0 || summary.conflicted > 0) {
        // A replayed mutation changed server state: reload the sales
        // lists so the UI shows the synced quantities, not stale ones.
        void queryClient.invalidateQueries({ queryKey: ["orders"] });
        void queryClient.invalidateQueries({ queryKey: ["order"] });
        void queryClient.invalidateQueries({ queryKey: ["quotes"] });
      }
      notifyQueueChanged();
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [refresh, queryClient]);

  useEffect(() => {
    void refresh();
    const onOnline = (): void => {
      setOnline(true);
      void runSync();
    };
    const onOffline = (): void => setOnline(false);
    const onQueueChanged = (): void => {
      void refresh();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener(QUEUE_CHANGED_EVENT, onQueueChanged);
    // Sync any mutations queued by a previous session, on app load.
    if (isOnline()) {
      void runSync();
    }
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener(QUEUE_CHANGED_EVENT, onQueueChanged);
    };
  }, [refresh, runSync]);

  const dismiss = useCallback(
    async (id: string) => {
      await offlineQueue.remove(id);
      notifyQueueChanged();
      await refresh();
    },
    [refresh],
  );

  return { online, items, syncing, lastSync, runSync, refresh, dismiss };
}

export default function OfflinePanel() {
  const { online, items, syncing, lastSync, runSync, dismiss } = useOfflineQueue();
  const pending = items.filter((i) => i.status === "pending");
  const conflicted = items.filter((i) => i.status === "conflicted");
  const failed = items.filter((i) => i.status === "failed");

  if (online && items.length === 0) {
    return null;
  }

  return (
    <div className="mx-auto max-w-3xl px-4">
      {!online && (
        <div
          data-testid="offline-banner"
          role="status"
          className="mt-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Bạn đang ngoại tuyến. Các thao tác bán hàng sẽ được xếp hàng và tự động đồng bộ khi có
          mạng trở lại.
        </div>
      )}

      {items.length > 0 && (
        <div
          data-testid="queued-mutations-panel"
          className="mt-4 rounded-md border border-slate-200 bg-white p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-medium text-slate-900">
              Thay đổi đang chờ đồng bộ ({items.length})
            </h2>
            {online && pending.length > 0 && (
              <Button size="sm" variant="outline" disabled={syncing} onClick={() => void runSync()}>
                {syncing ? "Đang đồng bộ…" : "Đồng bộ ngay"}
              </Button>
            )}
          </div>
          {lastSync && (lastSync.synced > 0 || lastSync.conflicted > 0 || lastSync.failed > 0) && (
            <p className="mt-2 text-sm text-slate-600">
              Lần đồng bộ gần nhất: {lastSync.synced} thành công, {lastSync.conflicted} xung đột,{" "}
              {lastSync.failed} lỗi.
            </p>
          )}
          <ul className="mt-2 space-y-2">
            {pending.map((item) => (
              <li
                key={item.id}
                data-testid="queued-mutation"
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 px-3 py-2 text-sm"
              >
                <span>
                  {kindLabel(item.kind)} — đang chờ (
                  {new Date(item.createdAt).toLocaleString("vi-VN")})
                </span>
                <Button size="sm" variant="outline" onClick={() => void dismiss(item.id)}>
                  Hủy xếp hàng
                </Button>
              </li>
            ))}
            {failed.map((item) => (
              <li
                key={item.id}
                data-testid="failed-mutation"
                className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
              >
                {kindLabel(item.kind)} — lỗi: {item.error?.message ?? "Không đồng bộ được."}
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-2"
                  onClick={() => void dismiss(item.id)}
                >
                  Bỏ qua
                </Button>
              </li>
            ))}
          </ul>
          {conflicted.map((item) => (
            <div key={item.id} className="mt-3">
              <ConflictScreen item={item} onDismiss={() => void dismiss(item.id)} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
