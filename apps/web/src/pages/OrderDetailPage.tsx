import { useEffect, useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import {
  ApiClientError,
  cancelOrder,
  closeOrder,
  confirmOrder,
  getOrder,
  getOrderRevision,
  listItems,
  listOrderRevisions,
  newClientMutationId,
  reviseOrder,
  shipOrder,
  type Order,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import {
  canAdminSales,
  canCreateSales,
  canShipSales,
  selectedRole,
  useAuthMe,
  useCsrfToken,
} from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";
import { boxConversionText } from "../lib/box-unit.js";
import { useOnlineStatus } from "../pwa/OfflinePanel.js";
import { QUEUE_CHANGED_EVENT, isOnline, notifyQueueChanged, offlineQueue } from "../pwa/queue.js";
import { orderStatusLabel } from "./SalesPage.js";

const shipSchema = z.object({
  lineId: z.string().min(1, "Chọn dòng."),
  qty: z.number().int().positive("Số lượng phải lớn hơn 0."),
});
type ShipForm = z.infer<typeof shipSchema>;

const reviseLineSchema = z.object({
  itemId: z.string().min(1),
  qty: z.number().int().positive("Số lượng phải lớn hơn 0."),
  // Preserved from the existing line: a box line revises in boxes
  // (qty = uomQty), a base line stays base ("" -> omitted on submit).
  uom: z.enum(["", "box-of-10"]),
  unitPrice: z.number().nonnegative("Đơn giá không được âm."),
});
const reviseSchema = z.object({
  lines: z.array(reviseLineSchema).min(1, "Đơn hàng cần ít nhất một dòng."),
});
type ReviseForm = z.infer<typeof reviseSchema>;

export default function OrderDetailPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const role = selectedRole(me);
  const canCreate = canCreateSales(me);
  const canShip = canShipSales(me);
  const canAdmin = canAdminSales(me);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <p className="text-sm">
        <Link to="/sales" className="text-slate-700 underline">
          ← Bán hàng
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-bold text-slate-900">Chi tiết đơn hàng</h1>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem đơn hàng.
        </p>
      ) : !tenantId || !orderId ? (
        <div className="mt-4">
          <TenantSelector me={me} />
          <p className="mt-6 text-sm text-slate-700">Vui lòng chọn một tổ chức.</p>
        </div>
      ) : (
        <>
          <div className="mt-4">
            <TenantSelector me={me} />
          </div>
          <p className="mt-4 text-sm text-slate-600">
            Vai trò của bạn trong tổ chức này: <span className="font-medium">{role}</span>
          </p>
          <OrderDetail
            tenantId={tenantId}
            orderId={orderId}
            canCreate={canCreate}
            canShip={canShip}
            canAdmin={canAdmin}
          />
        </>
      )}
    </main>
  );
}

function useCsrf(): string | undefined {
  const { data: me } = useAuthMe();
  const { data: csrf } = useCsrfToken(Boolean(me?.authenticated));
  return csrf;
}

function remaining(line: Order["lines"][number]): number {
  return line.qtyOrdered - line.qtyShipped - line.qtyCancelled;
}

function OrderDetail({
  tenantId,
  orderId,
  canCreate,
  canShip,
  canAdmin,
}: {
  tenantId: string;
  orderId: string;
  canCreate: boolean;
  canShip: boolean;
  canAdmin: boolean;
}) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const [shipConflict, setShipConflict] = useState<string | null>(null);
  const [shipQueued, setShipQueued] = useState(false);
  const [viewRevision, setViewRevision] = useState<number | "">("");

  // The "queued" notice must clear once the offline panel's sync has
  // replayed (or dropped) this order's queued ship.
  useEffect(() => {
    const onQueueChanged = (): void => {
      void offlineQueue.listPending().then((items) => {
        setShipQueued(
          items.some(
            (item) => item.kind === "ship" && item.url.includes(`/orders/${orderId}/ship`),
          ),
        );
      });
    };
    window.addEventListener(QUEUE_CHANGED_EVENT, onQueueChanged);
    return () => window.removeEventListener(QUEUE_CHANGED_EVENT, onQueueChanged);
  }, [orderId]);

  const {
    data: order,
    isPending,
    isError,
  } = useQuery({
    queryKey: ["order", tenantId, orderId],
    queryFn: () => getOrder("", tenantId, orderId),
    retry: false,
  });
  const { data: items = [] } = useQuery({
    queryKey: ["items", tenantId],
    queryFn: () => listItems("", tenantId),
    retry: false,
  });
  const { data: revisions = [] } = useQuery({
    queryKey: ["order-revisions", tenantId, orderId],
    queryFn: () => listOrderRevisions("", tenantId, orderId),
    retry: false,
  });
  const { data: oldRevision, isPending: oldPending } = useQuery({
    queryKey: ["order-revision", tenantId, orderId, viewRevision],
    queryFn: () => getOrderRevision("", tenantId, orderId, Number(viewRevision)),
    enabled: viewRevision !== "" && Number(viewRevision) > 0,
    retry: false,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["order", tenantId, orderId] });
    void queryClient.invalidateQueries({ queryKey: ["orders", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["order-revisions", tenantId, orderId] });
  };

  const itemName = (itemId: string): string => {
    const item = items.find((i) => i.id === itemId);
    return item ? `${item.name} (${item.code})` : itemId;
  };
  const itemBaseUom = (itemId: string): string | undefined =>
    items.find((i) => i.id === itemId)?.baseUom;

  const confirmMutation = useMutation({
    // networkMode "always": TanStack Query pauses mutations while
    // offline by default ("online"), so the mutationFn — which is
    // where the offline enqueue lives — would never run and the
    // confirm would silently never queue. "always" lets the
    // mutationFn run offline so it can enqueue.
    networkMode: "always",
    mutationFn: async () => {
      const url = `/api/v1/tenants/${tenantId}/orders/${orderId}/confirm`;
      if (!isOnline()) {
        const item = await offlineQueue.enqueue("confirm", url, "POST", {});
        notifyQueueChanged();
        return { queuedId: item.id } as const;
      }
      try {
        return { order: await confirmOrder("", tenantId, orderId, csrf!) } as const;
      } catch (error) {
        if (error instanceof ApiClientError && error.status === undefined) {
          const item = await offlineQueue.enqueue("confirm", url, "POST", {});
          notifyQueueChanged();
          return { queuedId: item.id } as const;
        }
        throw error;
      }
    },
    onSuccess: (result) => {
      if ("queuedId" in result) {
        setShipQueued(true);
        return;
      }
      invalidate();
    },
  });

  const shipMutation = useMutation({
    // networkMode "always": see confirmMutation — without it the
    // mutationFn is paused while offline and the ship never queues.
    networkMode: "always",
    mutationFn: async (values: ShipForm) => {
      const url = `/api/v1/tenants/${tenantId}/orders/${orderId}/ship`;
      const body = { lineId: values.lineId, qty: values.qty };
      if (!isOnline()) {
        const item = await offlineQueue.enqueue("ship", url, "POST", body);
        notifyQueueChanged();
        return { queuedId: item.id } as const;
      }
      try {
        return {
          order: await shipOrder(
            "",
            tenantId,
            orderId,
            {
              ...body,
              clientMutationId: newClientMutationId(),
            },
            csrf!,
          ),
        } as const;
      } catch (error) {
        if (error instanceof ApiClientError && error.status === undefined) {
          // Network dropped: queue the ship instead of losing it. The
          // clientMutationId in the queue item dedups the replay.
          const item = await offlineQueue.enqueue("ship", url, "POST", body);
          notifyQueueChanged();
          return { queuedId: item.id } as const;
        }
        if (error instanceof ApiClientError && error.code === "SHIP_CONFLICT") {
          // Already shipped by another device: show it, reload server state.
          setShipConflict(error.message);
          invalidate();
          return { conflict: true } as const;
        }
        throw error;
      }
    },
    onSuccess: (result) => {
      if ("queuedId" in result) {
        setShipQueued(true);
        setShipConflict(null);
        return;
      }
      if ("conflict" in result) {
        return;
      }
      setShipQueued(false);
      setShipConflict(null);
      invalidate();
    },
  });

  const closeMutation = useMutation({
    mutationFn: () => closeOrder("", tenantId, orderId, csrf!),
    onSuccess: invalidate,
  });
  const cancelMutation = useMutation({
    mutationFn: () => cancelOrder("", tenantId, orderId, csrf!),
    onSuccess: invalidate,
  });

  if (isPending) {
    return <p className="mt-6 text-slate-600">Đang tải đơn hàng…</p>;
  }
  if (isError || !order) {
    return <p className="mt-6 text-sm text-red-800">Không tải được đơn hàng.</p>;
  }

  const shippableLines = order.lines.filter((line) => remaining(line) > 0);
  const canShipNow =
    canShip && (order.status === "reserved" || order.status === "partially_shipped");

  return (
    <div className="mt-6 space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-4">
        <h2 className="font-medium text-slate-900">
          Đơn {order.id.slice(0, 8)} — {orderStatusLabel[order.status]}
        </h2>
        <dl className="mt-2 grid grid-cols-2 gap-2 text-sm text-slate-700">
          <div>
            <dt className="text-slate-500">Tổng tiền</dt>
            <dd className="font-medium">{order.totalAmount.toLocaleString("vi-VN")} đ</dd>
          </div>
          <div>
            <dt className="text-slate-500">Phiên bản</dt>
            <dd className="font-medium">v{order.revision}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Khách hàng</dt>
            <dd>{order.partnerId ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Tạo lúc</dt>
            <dd>{new Date(order.createdAt).toLocaleString("vi-VN")}</dd>
          </div>
        </dl>

        <table className="mt-4 w-full border-collapse rounded-md border border-slate-200 text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Vật tư</th>
              <th className="border-b border-slate-200 px-4 py-2">Đặt</th>
              <th className="border-b border-slate-200 px-4 py-2">Đã giữ</th>
              <th className="border-b border-slate-200 px-4 py-2">Đã xuất</th>
              <th className="border-b border-slate-200 px-4 py-2">Đã trả</th>
              <th className="border-b border-slate-200 px-4 py-2">Đã hủy</th>
              <th className="border-b border-slate-200 px-4 py-2">Đơn giá</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((line) => (
              <tr
                key={line.id}
                data-testid={`order-line-${line.id}`}
                className="border-b border-slate-100 last:border-0"
              >
                <td className="px-4 py-2 font-medium">{itemName(line.itemId)}</td>
                <td className="px-4 py-2">
                  {line.qtyOrdered}
                  {boxConversionText(line, itemBaseUom(line.itemId)) && (
                    <span className="block text-xs text-slate-600">
                      {boxConversionText(line, itemBaseUom(line.itemId))}
                    </span>
                  )}
                </td>
                <td className="px-4 py-2">{line.qtyReserved}</td>
                <td className="px-4 py-2">{line.qtyShipped}</td>
                <td className="px-4 py-2">{line.qtyReturned}</td>
                <td className="px-4 py-2">{line.qtyCancelled}</td>
                <td className="px-4 py-2">{line.unitPrice.toLocaleString("vi-VN")} đ</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="flex flex-wrap gap-2">
        {canCreate && order.status === "draft" && (
          <Button
            disabled={(online && !csrf) || confirmMutation.isPending}
            onClick={() => confirmMutation.mutate()}
          >
            Xác nhận đơn
          </Button>
        )}
        {canAdmin && (order.status === "shipped" || order.status === "partially_shipped") && (
          <Button
            variant="outline"
            disabled={!csrf || closeMutation.isPending}
            onClick={() => closeMutation.mutate()}
          >
            Đóng đơn
          </Button>
        )}
        {canAdmin && order.status !== "closed" && order.status !== "cancelled" && (
          <Button
            variant="outline"
            disabled={!csrf || cancelMutation.isPending}
            onClick={() => {
              if (window.confirm("Hủy đơn hàng này?")) {
                cancelMutation.mutate();
              }
            }}
          >
            Hủy đơn
          </Button>
        )}
      </section>
      {confirmMutation.isError && (
        <p className="text-sm text-red-800">Không xác nhận được đơn hàng.</p>
      )}
      {(closeMutation.isError || cancelMutation.isError) && (
        <p className="text-sm text-red-800">Không thực hiện được thao tác.</p>
      )}

      {canShipNow && (
        <ShipForm
          order={order}
          shippableLines={shippableLines}
          csrf={csrf}
          online={online}
          pending={shipMutation.isPending}
          onShip={(values) => shipMutation.mutate(values)}
          conflict={shipConflict}
          queued={shipQueued}
          error={shipMutation.isError}
        />
      )}

      {canAdmin && order.status !== "closed" && order.status !== "cancelled" && (
        <ReviseSection order={order} tenantId={tenantId} csrf={csrf} onRevised={invalidate} />
      )}

      <section className="rounded-md border border-slate-200 bg-white p-4">
        <h3 className="font-medium text-slate-900">Lịch sử phiên bản</h3>
        {revisions.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">Chưa có phiên bản nào được ghi.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {revisions.map((rev) => (
              <li key={rev.revision}>
                <button
                  type="button"
                  className="text-slate-900 underline"
                  onClick={() => setViewRevision(viewRevision === rev.revision ? "" : rev.revision)}
                >
                  v{rev.revision} — {new Date(rev.createdAt).toLocaleString("vi-VN")} —{" "}
                  {rev.totalAmount.toLocaleString("vi-VN")} đ
                </button>
              </li>
            ))}
          </ul>
        )}
        {oldPending && <p className="mt-2 text-sm text-slate-600">Đang tải phiên bản…</p>}
        {oldRevision && (
          <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-900">
              Phiên bản v{oldRevision.revision} (chỉ xem)
            </p>
            <ul className="mt-1 text-sm text-slate-700">
              {oldRevision.lines.map((line, index) => (
                <li key={`${line.itemId}-${index}`}>
                  {itemName(line.itemId)} — {line.qty} × {line.unitPrice.toLocaleString("vi-VN")} đ
                </li>
              ))}
            </ul>
            <p className="mt-1 text-sm text-slate-700">
              Tổng: {oldRevision.totalAmount.toLocaleString("vi-VN")} đ
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function ShipForm({
  order,
  shippableLines,
  csrf,
  online,
  pending,
  onShip,
  conflict,
  queued,
  error,
}: {
  order: Order;
  shippableLines: Order["lines"];
  csrf: string | undefined;
  online: boolean;
  pending: boolean;
  onShip: (values: ShipForm) => void;
  conflict: string | null;
  queued: boolean;
  error: boolean;
}) {
  const form = useForm<ShipForm>({
    defaultValues: { lineId: shippableLines[0]?.id ?? "", qty: 1 },
  });
  const selectedLineId = form.watch("lineId");
  const selectedLine = shippableLines.find((l) => l.id === selectedLineId);
  const maxQty = selectedLine ? remaining(selectedLine) : 0;

  // The ship is submitted from the button's onClick, not via
  // form.handleSubmit. handleSubmit (react-hook-form + zodResolver)
  // never completes for this form in the Playwright offline flow:
  // the submit event fires but neither the valid nor the invalid
  // callback ever runs, with no error and no unhandled rejection,
  // so the mutation never starts and nothing is queued. Reading
  // the values with getValues() and validating them synchronously
  // with the same zod schema avoids that path entirely. The server
  // remains the authority on ship validity (SHIP_CONFLICT,
  // over-ship rejection), so this does not weaken the checks.
  const submitShip = (): void => {
    const parsed = shipSchema.safeParse(form.getValues());
    if (!parsed.success) {
      return;
    }
    onShip(parsed.data);
  };

  return (
    <section className="rounded-md border border-slate-200 bg-white p-4">
      <h3 className="font-medium text-slate-900">Xuất kho</h3>
      {shippableLines.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">Không còn dòng nào để xuất.</p>
      ) : (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          // noValidate: the server is the authority on ship validity
          // (and the offline queue must capture the attempt so a
          // conflict can be detected on sync). The input's max is only
          // a hint; the browser's native validation would otherwise
          // block an offline ship whose qty exceeds the (possibly
          // stale) remaining quantity, so the mutation would never be
          // queued and no conflict screen could ever appear.
          noValidate
          onSubmit={(e) => e.preventDefault()}
        >
          <label className="block text-sm">
            <span className="text-slate-700">Dòng</span>
            <select
              data-testid="ship-line"
              className="mt-1 rounded-md border border-slate-300 px-2 py-1"
              {...form.register("lineId")}
            >
              {shippableLines.map((line) => (
                <option key={line.id} value={line.id}>
                  {line.id.slice(0, 8)} — còn {remaining(line)}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Số lượng xuất</span>
            <input
              data-testid="ship-qty"
              type="number"
              min={1}
              max={maxQty}
              className="mt-1 w-24 rounded-md border border-slate-300 px-2 py-1"
              {...form.register("qty", { valueAsNumber: true })}
            />
          </label>
          <Button
            type="button"
            size="sm"
            disabled={(online && !csrf) || pending}
            onClick={submitShip}
          >
            Xuất kho
          </Button>
        </form>
      )}
      {maxQty > 0 && (
        <p className="mt-2 text-xs text-slate-500">
          Tối đa {maxQty} cho dòng đã chọn (đặt {selectedLine?.qtyOrdered} − đã xuất{" "}
          {selectedLine?.qtyShipped} − đã hủy {selectedLine?.qtyCancelled}).
        </p>
      )}
      {queued && (
        <p className="mt-2 text-sm text-amber-800" data-testid="ship-queued">
          Đã xếp hàng chờ đồng bộ — thao tác xuất kho sẽ được gửi khi có mạng trở lại.
        </p>
      )}
      {conflict && (
        <div
          data-testid="ship-conflict"
          role="alert"
          className="mt-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          Xung đột xuất kho: {conflict} Đơn vị đã được xuất kho trước đó và sẽ không xuất lần nữa.
          Số liệu trên màn hình đã được tải lại từ máy chủ.
        </div>
      )}
      {error && <p className="mt-2 text-sm text-red-800">Không xuất kho được.</p>}
      <p className="mt-2 text-xs text-slate-500">
        Đơn {order.id.slice(0, 8)} — trạng thái {orderStatusLabel[order.status]}.
      </p>
    </section>
  );
}

function ReviseSection({
  order,
  tenantId,
  csrf,
  onRevised,
}: {
  order: Order;
  tenantId: string;
  csrf: string | undefined;
  onRevised: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const form = useForm<ReviseForm>({
    resolver: zodResolver(reviseSchema),
    defaultValues: {
      lines: order.lines.map((l) => ({
        itemId: l.itemId,
        qty: l.uomQty ?? l.qtyOrdered,
        uom: l.uom ?? ("" as const),
        unitPrice: l.unitPrice,
      })),
    },
  });
  const { fields, remove } = useFieldArray({ control: form.control, name: "lines" });
  const reviseMutation = useMutation({
    mutationFn: (values: ReviseForm) =>
      reviseOrder(
        "",
        tenantId,
        order.id,
        {
          lines: values.lines.map((l) =>
            l.uom === "box-of-10"
              ? { itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, uom: l.uom }
              : { itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice },
          ),
        },
        csrf!,
      ),
    onSuccess: () => {
      setEditing(false);
      onRevised();
    },
  });

  if (!editing) {
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          form.reset({
            lines: order.lines.map((l) => ({
              itemId: l.itemId,
              qty: l.uomQty ?? l.qtyOrdered,
              uom: l.uom ?? ("" as const),
              unitPrice: l.unitPrice,
            })),
          });
          setEditing(true);
        }}
      >
        Sửa đơn (tạo phiên bản mới)
      </Button>
    );
  }

  return (
    <section className="rounded-md border border-slate-200 bg-white p-4">
      <h3 className="font-medium text-slate-900">Sửa đơn — tạo phiên bản v{order.revision + 1}</h3>
      <p className="mt-1 text-sm text-slate-600">
        Lưu sẽ tạo phiên bản mới; phiên bản cũ vẫn xem được trong lịch sử.
      </p>
      <form
        className="mt-3 space-y-3"
        onSubmit={form.handleSubmit((values) => reviseMutation.mutate(values))}
      >
        {fields.map((field, index) => (
          <div key={field.id} className="flex flex-wrap items-end gap-2">
            <input type="hidden" {...form.register(`lines.${index}.itemId` as const)} />
            <input type="hidden" {...form.register(`lines.${index}.uom` as const)} />
            <span className="text-sm text-slate-700">{field.itemId.slice(0, 8)}</span>
            <label className="block text-sm">
              <span className="text-slate-700">Số lượng</span>
              <input
                type="number"
                min={1}
                className="mt-1 w-24 rounded-md border border-slate-300 px-2 py-1"
                {...form.register(`lines.${index}.qty` as const, { valueAsNumber: true })}
              />
            </label>
            <label className="block text-sm">
              <span className="text-slate-700">Đơn giá</span>
              <input
                type="number"
                min={0}
                className="mt-1 w-32 rounded-md border border-slate-300 px-2 py-1"
                {...form.register(`lines.${index}.unitPrice` as const, { valueAsNumber: true })}
              />
            </label>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={fields.length <= 1}
              onClick={() => remove(index)}
            >
              Xóa dòng
            </Button>
          </div>
        ))}
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={!csrf || reviseMutation.isPending}>
            Lưu phiên bản mới
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setEditing(false)}>
            Hủy
          </Button>
        </div>
        {reviseMutation.isError && (
          <p className="text-sm text-red-800">Không lưu được phiên bản mới.</p>
        )}
      </form>
    </section>
  );
}
