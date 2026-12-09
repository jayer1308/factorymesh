import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ApiClientError,
  approvePr,
  createPo,
  createPr,
  getOverReceiptPolicy,
  listItems,
  listPartners,
  listPos,
  listPrs,
  upsertOverReceiptPolicy,
  type OverReceiptPolicy,
  type PurchaseOrder,
  type PurchaseRequisition,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import {
  canApprovePurchasing,
  canCreatePurchasing,
  selectedRole,
  useAuthMe,
  useCsrfToken,
} from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";
import BoxUnitSelect from "../components/BoxUnitSelect.js";
import { boxConversionText, toLineInput } from "../lib/box-unit.js";
import { useOnlineStatus } from "../pwa/OfflinePanel.js";

export const prStatusLabel: Record<PurchaseRequisition["status"], string> = {
  draft: "Nháp",
  approved: "Đã duyệt",
  converted: "Đã chuyển PO",
};

export const poStatusLabel: Record<PurchaseOrder["status"], string> = {
  open: "Mở",
  partially_received: "Nhận một phần",
  fully_received: "Đã nhận hết",
  cancelled: "Đã hủy",
};

const prLineSchema = z.object({
  itemId: z.string().min(1, "Chọn vật tư."),
  qty: z.number().int().positive("Số lượng phải lớn hơn 0."),
  // "" = đơn vị gốc; "box-of-10" = thùng 10 (qty là số thùng, đơn giá/thùng).
  uom: z.enum(["", "box-of-10"]),
  unitPrice: z.number().nonnegative("Đơn giá không được âm."),
});
const createPrSchema = z.object({
  supplierId: z.string().min(1, "Chọn nhà cung cấp."),
  lines: z.array(prLineSchema).min(1, "Phiếu yêu cầu cần ít nhất một dòng."),
});
type CreatePrForm = z.infer<typeof createPrSchema>;

export default function PurchasingPage() {
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const role = selectedRole(me);
  const canCreate = canCreatePurchasing(me);
  const canApprove = canApprovePurchasing(me);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-bold text-slate-900">Mua hàng</h1>
      <p className="mt-1 text-sm text-slate-600">
        Yêu cầu mua hàng, đơn mua hàng và nhận hàng kiểm tra chất lượng của tổ chức đang chọn.
      </p>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem mua hàng.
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
                {!canCreate && !canApprove && " — chỉ xem, không được tạo/duyệt/nhận hàng."}
              </p>
              <PrSection
                tenantId={tenantId}
                userId={me.user?.id ?? ""}
                canCreate={canCreate}
                canApprove={canApprove}
              />
              <PoSection tenantId={tenantId} canCreate={canCreate} />
              <OverReceiptPolicySection tenantId={tenantId} />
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

function PrSection({
  tenantId,
  userId,
  canCreate,
  canApprove,
}: {
  tenantId: string;
  userId: string;
  canCreate: boolean;
  canApprove: boolean;
}) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const {
    data: prs = [],
    isPending,
    isError,
  } = useQuery({
    queryKey: ["prs", tenantId],
    queryFn: () => listPrs("", tenantId),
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

  const form = useForm<CreatePrForm>({
    resolver: zodResolver(createPrSchema),
    defaultValues: { supplierId: "", lines: [{ itemId: "", qty: 1, uom: "", unitPrice: 0 }] },
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "lines" });

  const createMutation = useMutation({
    // networkMode "always": see SalesPage — without it the mutationFn
    // is paused while offline and the create never runs.
    networkMode: "always",
    mutationFn: (values: CreatePrForm) =>
      createPr(
        "",
        tenantId,
        {
          supplierId: values.supplierId,
          requestedBy: userId,
          lines: values.lines.map(toLineInput),
        },
        csrf!,
      ),
    onSuccess: () => {
      form.reset({ supplierId: "", lines: [{ itemId: "", qty: 1, uom: "", unitPrice: 0 }] });
      void queryClient.invalidateQueries({ queryKey: ["prs", tenantId] });
    },
  });

  const approveMutation = useMutation({
    networkMode: "always",
    mutationFn: (prId: string) => approvePr("", tenantId, prId, userId, csrf!),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["prs", tenantId] });
      void queryClient.invalidateQueries({ queryKey: ["pos", tenantId] });
    },
  });

  return (
    <section className="mt-8">
      <h2 className="text-lg font-medium text-slate-900">Yêu cầu mua hàng</h2>
      {isPending ? (
        <p className="mt-2 text-slate-600">Đang tải yêu cầu mua hàng…</p>
      ) : isError ? (
        <p className="mt-2 text-sm text-red-800">Không tải được yêu cầu mua hàng.</p>
      ) : prs.length === 0 ? (
        <p className="mt-2 text-slate-600">Chưa có yêu cầu mua hàng nào.</p>
      ) : (
        <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Mã</th>
              <th className="border-b border-slate-200 px-4 py-2">Trạng thái</th>
              <th className="border-b border-slate-200 px-4 py-2">Tổng tiền</th>
              {canApprove && <th className="border-b border-slate-200 px-4 py-2">Thao tác</th>}
            </tr>
          </thead>
          <tbody>
            {prs.map((pr) => (
              <tr
                key={pr.id}
                className="border-b border-slate-100 last:border-0"
                data-testid={`pr-row-${pr.id}`}
              >
                <td className="px-4 py-2 font-medium">
                  {pr.code}
                  {pr.lines.map((line, i) => {
                    const text = boxConversionText(
                      line,
                      items.find((item) => item.id === line.itemId)?.baseUom,
                    );
                    return text ? (
                      <span key={i} className="block text-xs font-normal text-slate-600">
                        {text}
                      </span>
                    ) : null;
                  })}
                </td>
                <td className="px-4 py-2">{prStatusLabel[pr.status]}</td>
                <td className="px-4 py-2">{pr.totalAmount.toLocaleString("vi-VN")} đ</td>
                {canApprove && (
                  <td className="px-4 py-2">
                    {pr.status === "draft" && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={(online && !csrf) || approveMutation.isPending}
                        data-testid={`approve-pr-${pr.id}`}
                        onClick={() => approveMutation.mutate(pr.id)}
                      >
                        Duyệt
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {approveMutation.isError && (
        <p className="mt-2 text-sm text-red-800">Không duyệt được yêu cầu mua hàng.</p>
      )}

      {canCreate && (
        <form
          className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
          data-testid="create-pr-form"
          onSubmit={form.handleSubmit((values) => createMutation.mutate(values))}
        >
          <h3 className="font-medium text-slate-900">Tạo yêu cầu mua hàng mới</h3>
          <label className="block text-sm">
            <span className="text-slate-700">Nhà cung cấp</span>
            <select
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
              data-testid="pr-supplier"
              {...form.register("supplierId")}
            >
              <option value="">— Chọn nhà cung cấp —</option>
              {partners
                .filter((p) => p.type === "supplier")
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.code})
                  </option>
                ))}
            </select>
            {form.formState.errors.supplierId && (
              <span className="text-xs text-red-800">
                {form.formState.errors.supplierId.message}
              </span>
            )}
          </label>
          {fields.map((field, index) => (
            <div key={field.id} className="flex flex-wrap items-end gap-2">
              <label className="block text-sm">
                <span className="text-slate-700">Vật tư</span>
                <select
                  className="mt-1 rounded-md border border-slate-300 px-2 py-1"
                  data-testid={`pr-line-item-${index}`}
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
                  data-testid={`pr-line-qty-${index}`}
                  {...form.register(`lines.${index}.qty` as const, { valueAsNumber: true })}
                />
              </label>
              <BoxUnitSelect
                data-testid={`pr-line-uom-${index}`}
                {...form.register(`lines.${index}.uom` as const)}
              />
              <label className="block text-sm">
                <span className="text-slate-700">Đơn giá</span>
                <input
                  type="number"
                  min={0}
                  className="mt-1 w-32 rounded-md border border-slate-300 px-2 py-1"
                  data-testid={`pr-line-price-${index}`}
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
              disabled={(online && !csrf) || createMutation.isPending || !userId}
            >
              Tạo yêu cầu
            </Button>
          </div>
          {createMutation.isError && (
            <p className="text-sm text-red-800">Không tạo được yêu cầu mua hàng.</p>
          )}
        </form>
      )}
    </section>
  );
}

function PoSection({ tenantId, canCreate }: { tenantId: string; canCreate: boolean }) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const {
    data: pos = [],
    isPending,
    isError,
  } = useQuery({
    queryKey: ["pos", tenantId],
    queryFn: () => listPos("", tenantId),
    retry: false,
  });
  const { data: prs = [] } = useQuery({
    queryKey: ["prs", tenantId],
    queryFn: () => listPrs("", tenantId),
    retry: false,
  });

  const createPoMutation = useMutation({
    networkMode: "always",
    mutationFn: (prId: string) => createPo("", tenantId, prId, csrf!),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["pos", tenantId] });
      void queryClient.invalidateQueries({ queryKey: ["prs", tenantId] });
    },
  });

  return (
    <section className="mt-8">
      <h2 className="text-lg font-medium text-slate-900">Đơn mua hàng</h2>
      {isPending ? (
        <p className="mt-2 text-slate-600">Đang tải đơn mua hàng…</p>
      ) : isError ? (
        <p className="mt-2 text-sm text-red-800">Không tải được đơn mua hàng.</p>
      ) : pos.length === 0 ? (
        <p className="mt-2 text-slate-600">Chưa có đơn mua hàng nào.</p>
      ) : (
        <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Mã</th>
              <th className="border-b border-slate-200 px-4 py-2">Trạng thái</th>
              <th className="border-b border-slate-200 px-4 py-2">Tổng tiền</th>
            </tr>
          </thead>
          <tbody>
            {pos.map((po) => (
              <tr
                key={po.id}
                className="border-b border-slate-100 last:border-0"
                data-testid={`po-row-${po.id}`}
              >
                <td className="px-4 py-2 font-medium">
                  <Link
                    to={`/purchasing/pos/${po.id}`}
                    data-testid={`po-link-${po.id}`}
                    className="text-slate-900 underline"
                  >
                    {po.code}
                  </Link>
                </td>
                <td className="px-4 py-2">{poStatusLabel[po.status]}</td>
                <td className="px-4 py-2">{po.totalAmount.toLocaleString("vi-VN")} đ</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {canCreate && (
        <form
          className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
          data-testid="create-po-form"
          onSubmit={(event) => {
            event.preventDefault();
            const formData = new FormData(event.currentTarget);
            const prId = String(formData.get("prId") ?? "");
            if (prId) createPoMutation.mutate(prId);
          }}
        >
          <h3 className="font-medium text-slate-900">Tạo đơn mua hàng từ yêu cầu đã duyệt</h3>
          <label className="block text-sm">
            <span className="text-slate-700">Yêu cầu đã duyệt</span>
            <select
              name="prId"
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
              data-testid="po-pr"
            >
              <option value="">— Chọn yêu cầu —</option>
              {prs
                .filter((pr) => pr.status === "approved")
                .map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.code} — {pr.totalAmount.toLocaleString("vi-VN")} đ
                  </option>
                ))}
            </select>
          </label>
          <Button
            type="submit"
            size="sm"
            disabled={(online && !csrf) || createPoMutation.isPending}
          >
            Tạo đơn mua hàng
          </Button>
          {createPoMutation.isError && (
            <p className="text-sm text-red-800">Không tạo được đơn mua hàng.</p>
          )}
        </form>
      )}
    </section>
  );
}

/**
 * Over-receipt tolerance policy (Intervention 2, GOAL-006): shows the
 * tenant's current policy (404 = none configured, zero tolerance) and
 * the edit form. The backend restricts changes to company_admin +
 * approver; a refusal is surfaced with the backend's own message.
 * Also rendered on the PO detail page so receivers see the tolerance.
 */
export function OverReceiptPolicySection({ tenantId }: { tenantId: string }) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const {
    data: policy,
    isPending,
    isError,
  } = useQuery<OverReceiptPolicy | null>({
    queryKey: ["over-receipt-policy", tenantId],
    queryFn: async () => {
      try {
        return await getOverReceiptPolicy("", tenantId);
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 404) {
          return null;
        }
        throw error;
      }
    },
    retry: false,
  });

  const upsertMutation = useMutation({
    // Online-only admin action: normal networkMode is fine here
    // (unlike the offline-enqueueing receive mutation).
    mutationFn: (input: { tolerancePercent: number; maxOverQty: number | null }) =>
      upsertOverReceiptPolicy("", tenantId, input, csrf!),
    onSuccess: (saved) => {
      queryClient.setQueryData(["over-receipt-policy", tenantId], saved);
      void queryClient.invalidateQueries({ queryKey: ["over-receipt-policy", tenantId] });
    },
  });

  return (
    <section className="mt-8">
      <h2 className="text-lg font-medium text-slate-900">Dung sai nhận thừa</h2>
      {isPending ? (
        <p className="mt-2 text-slate-600">Đang tải chính sách dung sai nhận thừa…</p>
      ) : isError ? (
        <p className="mt-2 text-sm text-red-800">Không tải được chính sách dung sai nhận thừa.</p>
      ) : policy ? (
        <p className="mt-2 text-sm text-slate-700" data-testid="over-receipt-policy-current">
          Dung sai hiện tại: {policy.tolerancePercent}%
          {policy.maxOverQty !== null && `, tối đa nhận thừa ${policy.maxOverQty} đơn vị`} (chính
          sách v{policy.version})
        </p>
      ) : (
        <p className="mt-2 text-sm text-slate-700" data-testid="over-receipt-policy-current">
          Chưa cấu hình dung sai nhận thừa
        </p>
      )}

      <form
        // Remount when the loaded/saved version changes so the inputs
        // pick up the current values as defaults.
        key={policy ? `v${policy.version}` : "none"}
        className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
        data-testid="over-receipt-policy-form"
        onSubmit={(event) => {
          event.preventDefault();
          const formData = new FormData(event.currentTarget);
          const tolerancePercent = Number(formData.get("tolerancePercent"));
          const maxOverQtyRaw = String(formData.get("maxOverQty") ?? "").trim();
          if (Number.isNaN(tolerancePercent)) return;
          upsertMutation.mutate({
            tolerancePercent,
            maxOverQty: maxOverQtyRaw === "" ? null : Number(maxOverQtyRaw),
          });
        }}
      >
        <h3 className="font-medium text-slate-900">Cấu hình dung sai nhận thừa</h3>
        <p className="text-sm text-slate-600">
          Nhận vượt số lượng đặt chỉ được chấp nhận trong dung sai này và phải kèm lý do. Chỉ quản
          trị công ty hoặc người duyệt mới thay đổi được chính sách.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="block text-sm">
            <span className="text-slate-700">Dung sai nhận thừa (%)</span>
            <input
              type="number"
              name="tolerancePercent"
              min={0}
              max={100}
              step="any"
              required
              defaultValue={policy?.tolerancePercent ?? ""}
              className="mt-1 w-32 rounded-md border border-slate-300 px-2 py-1"
              data-testid="over-receipt-tolerance-percent"
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">
              Số lượng nhận thừa tối đa (để trống nếu không giới hạn)
            </span>
            <input
              type="number"
              name="maxOverQty"
              min={0}
              step={1}
              defaultValue={policy?.maxOverQty ?? ""}
              className="mt-1 w-32 rounded-md border border-slate-300 px-2 py-1"
              data-testid="over-receipt-max-qty"
            />
          </label>
          <Button
            type="submit"
            size="sm"
            disabled={(online && !csrf) || isPending || upsertMutation.isPending}
          >
            Lưu chính sách dung sai
          </Button>
        </div>
        {upsertMutation.isSuccess && (
          <p className="text-sm text-green-800">
            Đã lưu chính sách dung sai nhận thừa (phiên bản v{upsertMutation.data.version}).
          </p>
        )}
        {upsertMutation.isError && (
          <p className="text-sm text-red-800">
            Không lưu được chính sách dung sai:{" "}
            {upsertMutation.error instanceof Error
              ? upsertMutation.error.message
              : "lỗi không xác định."}
          </p>
        )}
      </form>
    </section>
  );
}
