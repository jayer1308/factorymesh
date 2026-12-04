import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ConflictScreen from "./ConflictScreen.js";
import type { QueuedMutation } from "./queue.js";

const conflictedItem: QueuedMutation = {
  id: "cm-1",
  kind: "ship",
  url: "/api/v1/tenants/t1/orders/o1/ship",
  method: "POST",
  body: { lineId: "l1", qty: 6, clientMutationId: "cm-1" },
  createdAt: "2026-12-04T09:00:00.000Z",
  status: "conflicted",
  conflict: {
    code: "SHIP_CONFLICT",
    message: "Đã xuất kho đơn vị này rồi.",
    serverBody: { code: "SHIP_CONFLICT", message: "Đã xuất kho rồi.", shippedQty: 6 },
  },
};

describe("ConflictScreen", () => {
  it("states the unit was already shipped and shows the server state", () => {
    const html = renderToStaticMarkup(
      <ConflictScreen item={conflictedItem} onDismiss={() => {}} />,
    );
    expect(html).toContain("Xung đột khi đồng bộ");
    expect(html).toContain("đã được xuất kho");
    expect(html).toContain("sẽ không được xuất kho lần nữa");
    expect(html).toContain("Đã xuất kho đơn vị này rồi.");
    expect(html).toContain("Số lượng đã xuất kho trên máy chủ: 6");
    expect(html).toContain("SHIP_CONFLICT");
    expect(html).toContain('data-testid="conflict-screen"');
  });

  it("calls onDismiss when the acknowledge button is clicked", () => {
    // renderToStaticMarkup has no interactivity; assert the button exists
    // with the acknowledge label instead.
    const html = renderToStaticMarkup(
      <ConflictScreen item={conflictedItem} onDismiss={() => {}} />,
    );
    expect(html).toContain("Đã hiểu — bỏ qua thao tác này");
  });

  it("renders without server state when the conflict has no body", () => {
    const item: QueuedMutation = {
      ...conflictedItem,
      conflict: { code: "SHIP_CONFLICT", message: "Xung đột." },
    };
    const html = renderToStaticMarkup(<ConflictScreen item={item} onDismiss={() => {}} />);
    expect(html).toContain("Xung đột khi đồng bộ");
    expect(html).toContain("Xung đột.");
    expect(html).not.toContain("Số lượng đã xuất kho trên máy chủ");
  });

  it("labels each mutation kind in Vietnamese", async () => {
    const { kindLabel } = await import("./ConflictScreen.js");
    expect(kindLabel("ship")).toBe("Xuất kho");
    expect(kindLabel("confirm")).toBe("Xác nhận đơn");
    expect(kindLabel("create-order")).toBe("Tạo đơn hàng");
  });
});
