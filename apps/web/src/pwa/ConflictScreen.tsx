import { Button } from "@factorymesh/ui";
import type { MutationKind, QueuedMutation } from "./queue.js";

export function kindLabel(kind: MutationKind): string {
  switch (kind) {
    case "ship":
      return "Xuất kho";
    case "confirm":
      return "Xác nhận đơn";
    case "create-order":
      return "Tạo đơn hàng";
  }
}

/**
 * Conflict screen (M2 R-6 / AC-7): shown when a replayed offline
 * mutation was refused because the unit was already shipped (409
 * SHIP_CONFLICT). The conflict is visible, never silently dropped,
 * and the unit is never shipped twice.
 */
export default function ConflictScreen({
  item,
  onDismiss,
}: {
  item: QueuedMutation;
  onDismiss: () => void;
}) {
  const serverBody = item.conflict?.serverBody as
    { shippedQty?: unknown; qtyShipped?: unknown; message?: unknown } | undefined;
  const shippedQty = serverBody?.shippedQty ?? serverBody?.qtyShipped;
  return (
    <div
      data-testid="conflict-screen"
      role="alert"
      className="rounded-md border border-red-300 bg-red-50 p-4"
    >
      <h3 className="font-medium text-red-900">Xung đột khi đồng bộ — {kindLabel(item.kind)}</h3>
      <p className="mt-2 text-sm text-red-800">
        Thao tác ngoại tuyến này không thể áp dụng: đơn vị đã được xuất kho trước đó bởi một thiết
        bị khác. Đơn vị sẽ không được xuất kho lần nữa.
      </p>
      {item.conflict?.message && (
        <p className="mt-1 text-sm text-red-800">Máy chủ báo: {item.conflict.message}</p>
      )}
      {typeof shippedQty === "number" && (
        <p className="mt-1 text-sm text-red-800">Số lượng đã xuất kho trên máy chủ: {shippedQty}</p>
      )}
      {serverBody && (
        <pre className="mt-2 overflow-auto rounded bg-white p-2 text-xs text-slate-700">
          {JSON.stringify(serverBody, null, 2)}
        </pre>
      )}
      <p className="mt-2 text-xs text-red-700">
        Đã tạo lúc {new Date(item.createdAt).toLocaleString("vi-VN")} — thao tác này đã bị hủy trên
        máy chủ, dữ liệu trên màn hình sẽ được tải lại từ máy chủ.
      </p>
      <Button size="sm" variant="outline" className="mt-3" onClick={onDismiss}>
        Đã hiểu — bỏ qua thao tác này
      </Button>
    </div>
  );
}
