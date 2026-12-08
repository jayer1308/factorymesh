import { useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ApiClientError,
  confirmQuote,
  createOrder,
  listDemands,
  listItems,
  listOrders,
  listPartners,
  listQuotes,
  type Order,
  type Quote,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import {
  canAdminSales,
  canCreateSales,
  selectedRole,
  useAuthMe,
  useCsrfToken,
} from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";
import BoxUnitSelect from "../components/BoxUnitSelect.js";
import { toLineInput } from "../lib/box-unit.js";
import { useOnlineStatus } from "../pwa/OfflinePanel.js";
import { isOnline, notifyQueueChanged, offlineQueue } from "../pwa/queue.js";

export const orderStatusLabel: Record<Order["status"], string> = {
  draft: "Nháp",
  confirmed: "Đã xác nhận",
  reserved: "Đã giữ hàng",
  partially_shipped: "Xuất một phần",
  shipped: "Đã xuất hết",
  closed: "Đã đóng",
  cancelled: "Đã hủy",
};

const quoteStatusLabel: Record<Quote["status"], string> = {
  draft: "Nháp",
  confirmed: "Đã xác nhận",
  converted: "Đã chuyển đơn",
  cancelled: "Đã hủy",
};

const orderLineSchema = z.object({
  itemId: z.string().min(1, "Chọn vật tư."),
  qty: z.number().int().positive("Số lượng phải lớn hơn 0."),
  // "" = đơn vị gốc; "box-of-10" = thùng 10 (qty là số thùng, đơn giá/thùng).
  uom: z.enum(["", "box-of-10"]),
  unitPrice: z.number().nonnegative("Đơn giá không được âm."),
});
const createOrderSchema = z.object({
  partnerId: z.string().min(1, "Chọn khách hàng."),
  lines: z.array(orderLineSchema).min(1, "Đơn hàng cần ít nhất một dòng."),
});
type CreateOrderForm = z.infer<typeof createOrderSchema>;

export default function SalesPage() {
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const role = selectedRole(me);
  const canCreate = canCreateSales(me);
  const canAdmin = canAdminSales(me);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-bold text-slate-900">Bán hàng</h1>
      <p className="mt-1 text-sm text-slate-600">Báo giá và đơn hàng của tổ chức đang chọn.</p>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem bán hàng.
        </p>
      ) : (
        <>
          <div className="mt-4">
            <TenantSelector me={me} />
          </div>
          {!tenantId ? (
            <p className="mt-6 text-sm text-slate-700">
              {me.memberships.length === 0
                ? "Tài khoản chưa thuộc tổ chức nào."
                : "Vui lòng chọn một tổ chức."}
            </p>
          ) : (
            <>
              <p className="mt-4 text-sm text-slate-600">
                Vai trò của bạn trong tổ chức này: <span className="font-medium">{role}</span>
                {!canCreate && !canAdmin && " — chỉ xem, không được tạo/xác nhận/xuất kho."}
              </p>
              <QuoteSection tenantId={tenantId} canCreate={canCreate} />
              <OrderSection tenantId={tenantId} canCreate={canCreate} />
              <DemandSection tenantId={tenantId} />
            </>
          )}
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

function QuoteSection({ tenantId, canCreate }: { tenantId: string; canCreate: boolean }) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null);
  const {
    data: quotes = [],
    isPending,
    isError,
  } = useQuery({
    queryKey: ["quotes", tenantId],
    queryFn: () => listQuotes("", tenantId),
    retry: false,
  });
  const confirmMutation = useMutation({
    // networkMode "always": TanStack Query pauses mutations while
    // offline by default ("online"), so the mutationFn — which is
    // where the offline enqueue lives — would never run and the
    // confirm would silently never queue. "always" lets the
    // mutationFn run offline so it can enqueue.
    networkMode: "always",
    mutationFn: async (quoteId: string) => {
      if (!isOnline()) {
        // Offline: queue the confirm; it syncs on reconnect.
        const item = await offlineQueue.enqueue(
          "confirm",
          `/api/v1/tenants/${tenantId}/quotes/${quoteId}/confirm`,
          "POST",
          {},
        );
        notifyQueueChanged();
        return { queuedId: item.id } as const;
      }
      try {
        return { quote: await confirmQuote("", tenantId, quoteId, csrf!) } as const;
      } catch (error) {
        if (error instanceof ApiClientError && error.status === undefined) {
          const item = await offlineQueue.enqueue(
            "confirm",
            `/api/v1/tenants/${tenantId}/quotes/${quoteId}/confirm`,
            "POST",
            {},
          );
          notifyQueueChanged();
          return { queuedId: item.id } as const;
        }
        throw error;
      }
    },
    onSuccess: (result) => {
      if ("queuedId" in result) {
        setQueuedNotice("Đã xếp hàng chờ đồng bộ — báo giá sẽ được xác nhận khi có mạng trở lại.");
        return;
      }
      setQueuedNotice(null);
      void queryClient.invalidateQueries({ queryKey: ["quotes", tenantId] });
      void queryClient.invalidateQueries({ queryKey: ["orders", tenantId] });
    },
  });

  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-medium text-slate-900">Báo giá</h2>
        {canCreate && (
          <Link to="/sales/quotes/new" className="text-sm text-slate-900 underline">
            Tạo báo giá mới
          </Link>
        )}
      </div>
      {isPending ? (
        <p className="mt-2 text-slate-600">Đang tải báo giá…</p>
      ) : isError ? (
        <p className="mt-2 text-sm text-red-800">Không tải được báo giá.</p>
      ) : quotes.length === 0 ? (
        <p className="mt-2 text-slate-600">Chưa có báo giá nào.</p>
      ) : (
        <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Mã</th>
              <th className="border-b border-slate-200 px-4 py-2">Trạng thái</th>
              <th className="border-b border-slate-200 px-4 py-2">Tổng tiền</th>
              {canCreate && <th className="border-b border-slate-200 px-4 py-2">Thao tác</th>}
            </tr>
          </thead>
          <tbody>
            {quotes.map((q) => (
              <tr key={q.id} className="border-b border-slate-100 last:border-0">
                <td className="px-4 py-2 font-medium">{q.id.slice(0, 8)}</td>
                <td className="px-4 py-2">{quoteStatusLabel[q.status]}</td>
                <td className="px-4 py-2">{q.totalAmount.toLocaleString("vi-VN")} đ</td>
                {canCreate && (
                  <td className="px-4 py-2">
                    {q.status === "draft" && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={(online && !csrf) || confirmMutation.isPending}
                        onClick={() => confirmMutation.mutate(q.id)}
                      >
                        Xác nhận
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {confirmMutation.isError && (
        <p className="mt-2 text-sm text-red-800">Không xác nhận được báo giá.</p>
      )}
      {queuedNotice && <p className="mt-2 text-sm text-amber-800">{queuedNotice}</p>}
    </section>
  );
}

function OrderSection({ tenantId, canCreate }: { tenantId: string; canCreate: boolean }) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null);
  const {
    data: orders = [],
    isPending,
    isError,
  } = useQuery({
    queryKey: ["orders", tenantId],
    queryFn: () => listOrders("", tenantId),
    retry: false,
  });
  const { data: partners = [] } = useQuery({
    queryKey: ["partners", tenantId],
    queryFn: () => listPartners("", tenantId),
    retry: false,
  });
  const { data: items = [] } = useQuery({
    queryKey: ["items", tenantId],
    queryFn: () => listItems("", tenantId),
    retry: false,
  });

  const form = useForm<CreateOrderForm>({
    resolver: zodResolver(createOrderSchema),
    defaultValues: { partnerId: "", lines: [{ itemId: "", qty: 1, uom: "", unitPrice: 0 }] },
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "lines" });

  const createMutation = useMutation({
    // networkMode "always": see confirmMutation above — without it
    // the mutationFn is paused while offline and the create-order
    // never queues.
    networkMode: "always",
    mutationFn: async (values: CreateOrderForm) => {
      const input = { partnerId: values.partnerId, lines: values.lines.map(toLineInput) };
      if (!isOnline()) {
        // Offline: queue the create-order mutation; it syncs on reconnect.
        const item = await offlineQueue.enqueue(
          "create-order",
          `/api/v1/tenants/${tenantId}/orders`,
          "POST",
          input,
        );
        notifyQueueChanged();
        return { queuedId: item.id } as const;
      }
      try {
        return { order: await createOrder("", tenantId, input, csrf!) } as const;
      } catch (error) {
        if (error instanceof ApiClientError && error.status === undefined) {
          // Network dropped mid-request: queue it instead of losing it.
          const item = await offlineQueue.enqueue(
            "create-order",
            `/api/v1/tenants/${tenantId}/orders`,
            "POST",
            input,
          );
          notifyQueueChanged();
          return { queuedId: item.id } as const;
        }
        throw error;
      }
    },
    onSuccess: (result) => {
      if ("queuedId" in result) {
        setQueuedNotice("Đã xếp hàng chờ đồng bộ — đơn hàng sẽ được tạo khi có mạng trở lại.");
        return;
      }
      setQueuedNotice(null);
      form.reset({ partnerId: "", lines: [{ itemId: "", qty: 1, uom: "", unitPrice: 0 }] });
      void queryClient.invalidateQueries({ queryKey: ["orders", tenantId] });
    },
  });

  return (
    <section className="mt-8">
      <h2 className="text-lg font-medium text-slate-900">Đơn hàng</h2>
      {isPending ? (
        <p className="mt-2 text-slate-600">Đang tải đơn hàng…</p>
      ) : isError ? (
        <p className="mt-2 text-sm text-red-800">Không tải được đơn hàng.</p>
      ) : orders.length === 0 ? (
        <p className="mt-2 text-slate-600">Chưa có đơn hàng nào.</p>
      ) : (
        <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Mã</th>
              <th className="border-b border-slate-200 px-4 py-2">Trạng thái</th>
              <th className="border-b border-slate-200 px-4 py-2">Tổng tiền</th>
              <th className="border-b border-slate-200 px-4 py-2">Phiên bản</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id} className="border-b border-slate-100 last:border-0">
                <td className="px-4 py-2 font-medium">
                  <Link
                    to={`/sales/orders/${o.id}`}
                    data-testid={`order-link-${o.id}`}
                    className="text-slate-900 underline"
                  >
                    {o.id.slice(0, 8)}
                  </Link>
                </td>
                <td className="px-4 py-2">{orderStatusLabel[o.status]}</td>
                <td className="px-4 py-2">{o.totalAmount.toLocaleString("vi-VN")} đ</td>
                <td className="px-4 py-2">v{o.revision}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {canCreate && (
        <form
          className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
          onSubmit={form.handleSubmit((values) => createMutation.mutate(values))}
        >
          <h3 className="font-medium text-slate-900">Tạo đơn hàng mới</h3>
          <label className="block text-sm">
            <span className="text-slate-700">Khách hàng</span>
            <select
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
              data-testid="order-partner"
              {...form.register("partnerId")}
            >
              <option value="">— Chọn khách hàng —</option>
              {partners
                .filter((p) => p.type === "customer")
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.code})
                  </option>
                ))}
            </select>
            {form.formState.errors.partnerId && (
              <span className="text-xs text-red-800">
                {form.formState.errors.partnerId.message}
              </span>
            )}
          </label>
          {fields.map((field, index) => (
            <div key={field.id} className="flex flex-wrap items-end gap-2">
              <label className="block text-sm">
                <span className="text-slate-700">Vật tư</span>
                <select
                  className="mt-1 rounded-md border border-slate-300 px-2 py-1"
                  data-testid={`order-line-item-${index}`}
                  {...form.register(`lines.${index}.itemId` as const)}
                >
                  <option value="">— Chọn —</option>
                  {items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.code})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                <span className="text-slate-700">Số lượng</span>
                <input
                  type="number"
                  min={1}
                  className="mt-1 w-24 rounded-md border border-slate-300 px-2 py-1"
                  data-testid={`order-line-qty-${index}`}
                  {...form.register(`lines.${index}.qty` as const, { valueAsNumber: true })}
                />
              </label>
              <BoxUnitSelect
                data-testid={`order-line-uom-${index}`}
                {...form.register(`lines.${index}.uom` as const)}
              />
              <label className="block text-sm">
                <span className="text-slate-700">Đơn giá</span>
                <input
                  type="number"
                  min={0}
                  className="mt-1 w-32 rounded-md border border-slate-300 px-2 py-1"
                  data-testid={`order-line-price-${index}`}
                  {...form.register(`lines.${index}.unitPrice` as const, {
                    valueAsNumber: true,
                  })}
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
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => append({ itemId: "", qty: 1, uom: "", unitPrice: 0 })}
            >
              Thêm dòng
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={(online && !csrf) || createMutation.isPending}
            >
              Tạo đơn hàng
            </Button>
          </div>
          {queuedNotice && <p className="text-sm text-amber-800">{queuedNotice}</p>}
          {createMutation.isError && (
            <p className="text-sm text-red-800">Không tạo được đơn hàng.</p>
          )}
        </form>
      )}
    </section>
  );
}

function DemandSection({ tenantId }: { tenantId: string }) {
  const {
    data: demands = [],
    isPending,
    isError,
  } = useQuery({
    queryKey: ["demands", tenantId],
    queryFn: () => listDemands("", tenantId),
    retry: false,
  });
  const { data: items = [] } = useQuery({
    queryKey: ["items", tenantId],
    queryFn: () => listItems("", tenantId),
    retry: false,
  });
  const itemName = (itemId: string): string => {
    const item = items.find((i) => i.id === itemId);
    return item ? `${item.name} (${item.code})` : itemId;
  };

  return (
    <section className="mt-8">
      <h2 className="text-lg font-medium text-slate-900">Nhu cầu (thiếu hàng)</h2>
      <p className="mt-1 text-sm text-slate-600">
        Khi đơn hàng không giữ đủ hàng, hệ thống tạo nhu cầu mua / sản xuất thay vì tạo kho ảo.
      </p>
      {isPending ? (
        <p className="mt-2 text-slate-600">Đang tải nhu cầu…</p>
      ) : isError ? (
        <p className="mt-2 text-sm text-red-800">Không tải được nhu cầu.</p>
      ) : demands.length === 0 ? (
        <p className="mt-2 text-slate-600">Chưa có nhu cầu nào.</p>
      ) : (
        <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Vật tư</th>
              <th className="border-b border-slate-200 px-4 py-2">Số lượng</th>
              <th className="border-b border-slate-200 px-4 py-2">Loại</th>
              <th className="border-b border-slate-200 px-4 py-2">Trạng thái</th>
            </tr>
          </thead>
          <tbody>
            {demands.map((d) => (
              <tr key={d.id} className="border-b border-slate-100 last:border-0">
                <td className="px-4 py-2 font-medium">{itemName(d.itemId)}</td>
                <td className="px-4 py-2">{d.qty}</td>
                <td className="px-4 py-2">{d.kind === "purchase" ? "Mua hàng" : "Sản xuất"}</td>
                <td className="px-4 py-2">{d.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
