import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import {
  cancelPo,
  createQcInspection,
  decideQcInspection,
  dispositionQcInspection,
  getPo,
  listItems,
  listOrgUnits,
  listReceipts,
  receivePo,
  type QcDisposition,
  type QcInspection,
  type Receipt,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import {
  canInspectQc,
  canReceivePurchasing,
  selectedRole,
  useAuthMe,
  useCsrfToken,
} from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";
import BoxUnitSelect from "../components/BoxUnitSelect.js";
import { boxConversionText, toLineInput } from "../lib/box-unit.js";
import { useOnlineStatus } from "../pwa/OfflinePanel.js";
import { OverReceiptPolicySection, poStatusLabel } from "./PurchasingPage.js";

const receiveSchema = z.object({
  itemId: z.string().min(1, "Chọn dòng."),
  qty: z.number().int().positive("Số lượng phải lớn hơn 0."),
  // "" = đơn vị gốc; "box-of-10" = nhận theo thùng 10 (qty là số thùng).
  uom: z.enum(["", "box-of-10"]),
  warehouseId: z.string().min(1, "Chọn kho."),
  // GOAL-006: optional here; the backend requires it iff the receipt
  // over-receives within the tolerance policy (backend is authority).
  overReceiptReason: z.string().optional(),
});
type ReceiveForm = z.infer<typeof receiveSchema>;

const cancelSchema = z.object({
  itemId: z.string().min(1, "Chọn dòng."),
  qty: z.number().int().positive("Số lượng phải lớn hơn 0."),
});
type CancelForm = z.infer<typeof cancelSchema>;

export default function PurchaseOrderDetailPage() {
  const { poId } = useParams<{ poId: string }>();
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const role = selectedRole(me);
  const canReceive = canReceivePurchasing(me);
  const canInspect = canInspectQc(me);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <p className="text-sm">
        <Link to="/purchasing" className="text-slate-700 underline">
          ← Mua hàng
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-bold text-slate-900">Chi tiết đơn mua hàng</h1>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem đơn mua hàng.
        </p>
      ) : !tenantId || !poId ? (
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
          <PoDetail
            tenantId={tenantId}
            poId={poId}
            userId={me.user?.id ?? ""}
            canReceive={canReceive}
            canInspect={canInspect}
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

function remainingToReceive(line: {
  qtyOrdered: number;
  qtyReceived: number;
  qtyCancelled: number;
}): number {
  return line.qtyOrdered - line.qtyReceived - line.qtyCancelled;
}

/**
 * Vietnamese over-receipt label for a receipt line (GOAL-006), e.g.
 * "Nhận thừa +5 (đặt 100, dung sai 10%, chính sách v1, lý do: ...)".
 * Null when the line was not over-received (fields absent).
 */
function overReceiptText(line: Receipt["lines"][number]): string | null {
  if (!line.qtyOverReceived) {
    return null;
  }
  const parts: string[] = [];
  if (line.qtyOrdered !== undefined) parts.push(`đặt ${line.qtyOrdered}`);
  if (line.tolerancePercent !== undefined) parts.push(`dung sai ${line.tolerancePercent}%`);
  if (line.tolerancePolicyVersion !== undefined) {
    parts.push(`chính sách v${line.tolerancePolicyVersion}`);
  }
  if (line.overReceiptReason) parts.push(`lý do: ${line.overReceiptReason}`);
  return `Nhận thừa +${line.qtyOverReceived}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
}

function PoDetail({
  tenantId,
  poId,
  userId,
  canReceive,
  canInspect,
}: {
  tenantId: string;
  poId: string;
  userId: string;
  canReceive: boolean;
  canInspect: boolean;
}) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const [selectedReceiptId, setSelectedReceiptId] = useState<string | null>(null);
  const [inspection, setInspection] = useState<QcInspection | null>(null);

  const {
    data: po,
    isPending,
    isError,
  } = useQuery({
    queryKey: ["pos", tenantId, poId],
    queryFn: () => getPo("", tenantId, poId),
    retry: false,
  });
  // Receipts of this PO (GET /receipts?poId=): the QC work items. The
  // selected receipt defaults to the latest receive in this session,
  // else the first receipt on record — so QC survives a page refresh.
  const { data: receipts = [] } = useQuery({
    queryKey: ["receipts", tenantId, poId],
    queryFn: () => listReceipts("", tenantId, poId),
    retry: false,
  });
  const receipt = receipts.find((r) => r.id === selectedReceiptId) ?? receipts[0] ?? null;
  const { data: items = [] } = useQuery({
    queryKey: ["items", tenantId],
    queryFn: () => listItems("", tenantId),
    retry: false,
  });
  const { data: warehouses = [] } = useQuery({
    queryKey: ["org-units", tenantId, "warehouse"],
    queryFn: () => listOrgUnits("", tenantId, "warehouse"),
    retry: false,
  });
  const itemName = (itemId: string): string => {
    const item = items.find((i) => i.id === itemId);
    return item ? `${item.name} (${item.code})` : itemId;
  };
  const itemBaseUom = (itemId: string): string | undefined =>
    items.find((i) => i.id === itemId)?.baseUom;

  const refreshPo = () => {
    void queryClient.invalidateQueries({ queryKey: ["pos", tenantId, poId] });
    void queryClient.invalidateQueries({ queryKey: ["pos", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["receipts", tenantId, poId] });
  };

  const receiveForm = useForm<ReceiveForm>({
    resolver: zodResolver(receiveSchema),
    defaultValues: { itemId: "", qty: 1, uom: "", warehouseId: "", overReceiptReason: "" },
  });
  const receiveMutation = useMutation({
    networkMode: "always",
    mutationFn: (values: ReceiveForm) => {
      // overReceiptReason is top-level on the request, never a line field.
      const { overReceiptReason, ...line } = values;
      const reason = overReceiptReason?.trim();
      return receivePo(
        "",
        tenantId,
        poId,
        {
          lines: [toLineInput(line)],
          ...(reason ? { overReceiptReason: reason } : {}),
        },
        csrf!,
      );
    },
    onSuccess: (created) => {
      // The new receipt becomes the selected QC work item; receipts
      // are also loaded from the API (GET /receipts?poId=), so QC
      // survives a page refresh.
      setSelectedReceiptId(created.id);
      setInspection(null);
      receiveForm.reset({
        itemId: "",
        qty: 1,
        uom: "",
        warehouseId: "",
        overReceiptReason: "",
      });
      refreshPo();
    },
  });

  const cancelForm = useForm<CancelForm>({
    resolver: zodResolver(cancelSchema),
    defaultValues: { itemId: "", qty: 1 },
  });
  const cancelMutation = useMutation({
    networkMode: "always",
    mutationFn: (values: CancelForm) => cancelPo("", tenantId, poId, { lines: [values] }, csrf!),
    onSuccess: () => {
      cancelForm.reset({ itemId: "", qty: 1 });
      refreshPo();
    },
  });

  if (isPending) {
    return <p className="mt-6 text-slate-600">Đang tải đơn mua hàng…</p>;
  }
  if (isError || !po) {
    return <p className="mt-6 text-sm text-red-800">Không tải được đơn mua hàng.</p>;
  }

  return (
    <>
      <section className="mt-6">
        <h2 className="text-lg font-medium text-slate-900">
          {po.code} — {poStatusLabel[po.status]}
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Tổng tiền: {po.totalAmount.toLocaleString("vi-VN")} đ
        </p>
        <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Vật tư</th>
              <th className="border-b border-slate-200 px-4 py-2">Đặt</th>
              <th className="border-b border-slate-200 px-4 py-2">Đã nhận</th>
              <th className="border-b border-slate-200 px-4 py-2">QC đạt</th>
              <th className="border-b border-slate-200 px-4 py-2">QC hỏng</th>
              <th className="border-b border-slate-200 px-4 py-2">Đã hủy</th>
            </tr>
          </thead>
          <tbody>
            {po.lines.map((line) => (
              <tr
                key={line.id}
                className="border-b border-slate-100 last:border-0"
                data-testid={`po-line-${line.id}`}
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
                <td className="px-4 py-2">{line.qtyReceived}</td>
                <td className="px-4 py-2">{line.qtyQcPassed}</td>
                <td className="px-4 py-2">{line.qtyQcFailed}</td>
                <td className="px-4 py-2">{line.qtyCancelled}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <OverReceiptPolicySection tenantId={tenantId} />

      {canReceive && (
        <section className="mt-8">
          <h2 className="text-lg font-medium text-slate-900">Nhận hàng</h2>
          <p className="mt-1 text-sm text-slate-600">
            Hàng nhận vào sẽ nằm trong kho chờ kiểm tra (QC-hold), chưa dùng được cho sản xuất/xuất
            kho cho đến khi qua kiểm tra. Nhận vượt số lượng đặt chỉ được chấp nhận trong dung sai
            đã cấu hình và phải kèm lý do nhận thừa.
          </p>
          <form
            className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
            data-testid="receive-form"
            onSubmit={receiveForm.handleSubmit((values) => receiveMutation.mutate(values))}
          >
            <div className="flex flex-wrap items-end gap-2">
              <label className="block text-sm">
                <span className="text-slate-700">Dòng</span>
                <select
                  className="mt-1 rounded-md border border-slate-300 px-2 py-1"
                  data-testid="receive-line"
                  {...receiveForm.register("itemId")}
                >
                  <option value="">— Chọn —</option>
                  {po.lines
                    // Fully-received lines stay selectable: a further
                    // receipt may still be within the over-receipt
                    // tolerance (backend decides). Fully-cancelled
                    // lines cannot receive anything.
                    .filter((line) => line.qtyCancelled < line.qtyOrdered)
                    .map((line) => (
                      <option key={line.id} value={line.itemId}>
                        {itemName(line.itemId)} — còn nhận {Math.max(0, remainingToReceive(line))}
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
                  data-testid="receive-qty"
                  {...receiveForm.register("qty", { valueAsNumber: true })}
                />
              </label>
              <BoxUnitSelect data-testid="receive-uom" {...receiveForm.register("uom")} />
              <label className="block text-sm">
                <span className="text-slate-700">Kho nhận</span>
                <select
                  className="mt-1 rounded-md border border-slate-300 px-2 py-1"
                  data-testid="receive-warehouse"
                  {...receiveForm.register("warehouseId")}
                >
                  <option value="">— Chọn kho —</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.code})
                    </option>
                  ))}
                </select>
              </label>
              <Button
                type="submit"
                size="sm"
                disabled={(online && !csrf) || receiveMutation.isPending}
              >
                Nhận hàng
              </Button>
            </div>
            <label className="block text-sm">
              <span className="text-slate-700">Lý do nhận thừa</span>
              <input
                type="text"
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
                data-testid="receive-over-receipt-reason"
                {...receiveForm.register("overReceiptReason")}
              />
            </label>
            <p className="text-xs text-slate-600">
              Bắt buộc nhập lý do khi nhận vượt số lượng đặt, trong giới hạn dung sai đã cấu hình;
              nhận vượt dung sai (hoặc khi chưa cấu hình dung sai) sẽ bị từ chối.
            </p>
            {receiveMutation.isError && (
              <p className="text-sm text-red-800">
                Không nhận được hàng:{" "}
                {receiveMutation.error instanceof Error
                  ? receiveMutation.error.message
                  : "kiểm tra lại số lượng."}
              </p>
            )}
          </form>

          <form
            className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
            data-testid="cancel-po-form"
            onSubmit={cancelForm.handleSubmit((values) => cancelMutation.mutate(values))}
          >
            <h3 className="font-medium text-slate-900">Hủy phần chưa nhận</h3>
            <p className="text-sm text-slate-600">
              Chỉ hủy được phần chưa nhận; hàng đã nhận, đã kiểm tra và đã nhập kho vẫn giữ nguyên
              lịch sử.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="block text-sm">
                <span className="text-slate-700">Dòng</span>
                <select
                  className="mt-1 rounded-md border border-slate-300 px-2 py-1"
                  data-testid="cancel-line"
                  {...cancelForm.register("itemId")}
                >
                  <option value="">— Chọn —</option>
                  {po.lines
                    .filter((line) => remainingToReceive(line) > 0)
                    .map((line) => (
                      <option key={line.id} value={line.itemId}>
                        {itemName(line.itemId)} — còn {remainingToReceive(line)}
                      </option>
                    ))}
                </select>
              </label>
              <label className="block text-sm">
                <span className="text-slate-700">Số lượng hủy</span>
                <input
                  type="number"
                  min={1}
                  className="mt-1 w-24 rounded-md border border-slate-300 px-2 py-1"
                  data-testid="cancel-qty"
                  {...cancelForm.register("qty", { valueAsNumber: true })}
                />
              </label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={(online && !csrf) || cancelMutation.isPending}
              >
                Hủy phần chưa nhận
              </Button>
            </div>
            {cancelMutation.isError && (
              <p className="text-sm text-red-800">Không hủy được đơn mua hàng.</p>
            )}
          </form>
        </section>
      )}

      {receipts.length > 1 && (
        <label className="mt-8 block text-sm">
          <span className="text-slate-700">Phiếu nhận hàng để kiểm tra</span>
          <select
            className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
            data-testid="qc-receipt"
            value={receipt?.id ?? ""}
            onChange={(event) => {
              setSelectedReceiptId(event.target.value);
              setInspection(null);
            }}
          >
            {receipts.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code} —{" "}
                {r.status === "pending_qc"
                  ? "Chờ kiểm tra"
                  : r.status === "partially_inspected"
                    ? "Đã kiểm tra một phần"
                    : "Đã kiểm tra xong"}
              </option>
            ))}
          </select>
        </label>
      )}

      {receipt && (
        <QcSection
          tenantId={tenantId}
          receipt={receipt}
          inspection={inspection}
          setInspection={setInspection}
          userId={userId}
          canInspect={canInspect}
          itemName={itemName}
          onDecided={refreshPo}
        />
      )}
    </>
  );
}

function QcSection({
  tenantId,
  receipt,
  inspection,
  setInspection,
  userId,
  canInspect,
  itemName,
  onDecided,
}: {
  tenantId: string;
  receipt: Receipt;
  inspection: QcInspection | null;
  setInspection: (inspection: QcInspection | null) => void;
  userId: string;
  canInspect: boolean;
  itemName: (itemId: string) => string;
  onDecided: () => void;
}) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const [results, setResults] = useState<Record<string, "pass" | "fail">>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [dispositions, setDispositions] = useState<Record<string, QcDisposition>>({});
  const [dispositionReasons, setDispositionReasons] = useState<Record<string, string>>({});

  const createMutation = useMutation({
    networkMode: "always",
    mutationFn: () =>
      createQcInspection("", tenantId, { receiptId: receipt.id, inspectorId: userId }, csrf!),
    onSuccess: (created) => setInspection(created),
  });

  const decideMutation = useMutation({
    networkMode: "always",
    mutationFn: () =>
      decideQcInspection(
        "",
        tenantId,
        inspection!.id,
        {
          lines: receipt.lines.map((line) => ({
            receiptLineId: line.id,
            result: results[line.id] ?? "pass",
            reason: reasons[line.id] || undefined,
          })),
          decidedBy: userId,
        },
        csrf!,
      ),
    onSuccess: (decided) => {
      setInspection(decided);
      onDecided();
    },
  });

  const dispositionMutation = useMutation({
    networkMode: "always",
    mutationFn: () => {
      const failed = inspection!.lines.filter((line) => line.result === "fail");
      return dispositionQcInspection(
        "",
        tenantId,
        inspection!.id,
        {
          lines: failed.map((line) => ({
            receiptLineId: line.receiptLineId,
            disposition: dispositions[line.receiptLineId] ?? "return",
            reason: dispositionReasons[line.receiptLineId] ?? "",
          })),
          decidedBy: userId,
        },
        csrf!,
      );
    },
    onSuccess: (updated) => {
      setInspection(updated);
      onDecided();
    },
  });

  const failedLines = (inspection?.lines ?? []).filter((line) => line.result === "fail");
  const undispositioned = failedLines.filter((line) => !line.disposition);

  return (
    <section className="mt-8" data-testid="qc-section">
      <h2 className="text-lg font-medium text-slate-900">Kiểm tra chất lượng — {receipt.code}</h2>
      <p className="mt-1 text-sm text-slate-600">
        Trạng thái phiếu nhận:{" "}
        {receipt.status === "pending_qc"
          ? "Chờ kiểm tra"
          : receipt.status === "partially_inspected"
            ? "Đã kiểm tra một phần"
            : "Đã kiểm tra xong"}
      </p>
      <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
        <thead>
          <tr className="bg-slate-100">
            <th className="border-b border-slate-200 px-4 py-2">Vật tư</th>
            <th className="border-b border-slate-200 px-4 py-2">Đã nhận</th>
            <th className="border-b border-slate-200 px-4 py-2">Kết quả QC</th>
            <th className="border-b border-slate-200 px-4 py-2">Xử lý</th>
          </tr>
        </thead>
        <tbody>
          {receipt.lines.map((line) => (
            <tr key={line.id} className="border-b border-slate-100 last:border-0">
              <td className="px-4 py-2 font-medium">{itemName(line.itemId)}</td>
              <td className="px-4 py-2">
                {line.qtyReceived}
                {boxConversionText(line) && (
                  <span className="block text-xs text-slate-600">{boxConversionText(line)}</span>
                )}
                {overReceiptText(line) && (
                  <span
                    className="block text-xs text-amber-800"
                    data-testid={`receipt-over-${line.id}`}
                  >
                    {overReceiptText(line)}
                  </span>
                )}
              </td>
              <td className="px-4 py-2">
                {line.qcResult === "pending"
                  ? "Chờ kiểm tra"
                  : line.qcResult === "pass"
                    ? "Đạt"
                    : "Hỏng"}
              </td>
              <td className="px-4 py-2">
                {line.disposition === "return"
                  ? "Trả nhà cung cấp"
                  : line.disposition === "scrap"
                    ? "Hủy (scrap)"
                    : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {canInspect && !inspection && (
        <div className="mt-4">
          <Button
            size="sm"
            disabled={(online && !csrf) || createMutation.isPending || !userId}
            data-testid="create-inspection"
            onClick={() => createMutation.mutate()}
          >
            Tạo kiểm tra QC
          </Button>
          {createMutation.isError && (
            <p className="mt-2 text-sm text-red-800">Không tạo được kiểm tra QC.</p>
          )}
        </div>
      )}

      {inspection && inspection.status === "draft" && (
        <form
          className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
          data-testid="decide-form"
          onSubmit={(event) => {
            event.preventDefault();
            decideMutation.mutate();
          }}
        >
          <h3 className="font-medium text-slate-900">Quyết định kiểm tra</h3>
          {receipt.lines.map((line) => (
            <div key={line.id} className="flex flex-wrap items-end gap-2">
              <span className="text-sm font-medium">
                {itemName(line.itemId)} — {line.qtyReceived}
              </span>
              <label className="block text-sm">
                <span className="text-slate-700">Kết quả</span>
                <select
                  className="mt-1 rounded-md border border-slate-300 px-2 py-1"
                  data-testid={`decide-result-${line.id}`}
                  value={results[line.id] ?? "pass"}
                  onChange={(event) =>
                    setResults((prev) => ({
                      ...prev,
                      [line.id]: event.target.value as "pass" | "fail",
                    }))
                  }
                >
                  <option value="pass">Đạt</option>
                  <option value="fail">Hỏng</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="text-slate-700">Lý do (nếu hỏng)</span>
                <input
                  type="text"
                  className="mt-1 w-64 rounded-md border border-slate-300 px-2 py-1"
                  data-testid={`decide-reason-${line.id}`}
                  value={reasons[line.id] ?? ""}
                  onChange={(event) =>
                    setReasons((prev) => ({ ...prev, [line.id]: event.target.value }))
                  }
                />
              </label>
            </div>
          ))}
          <Button type="submit" size="sm" disabled={(online && !csrf) || decideMutation.isPending}>
            Ghi quyết định QC
          </Button>
          {decideMutation.isError && (
            <p className="text-sm text-red-800">Không ghi được quyết định QC.</p>
          )}
        </form>
      )}

      {inspection && inspection.status === "decided" && undispositioned.length > 0 && (
        <form
          className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
          data-testid="disposition-form"
          onSubmit={(event) => {
            event.preventDefault();
            dispositionMutation.mutate();
          }}
        >
          <h3 className="font-medium text-slate-900">Xử lý hàng hỏng</h3>
          <p className="text-sm text-slate-600">
            Hàng hỏng phải được trả lại nhà cung cấp hoặc hủy, kèm lý do — quyết định được ghi vào
            nhật ký kiểm tra.
          </p>
          {undispositioned.map((line) => (
            <div key={line.id} className="flex flex-wrap items-end gap-2">
              <span className="text-sm font-medium">
                {itemName(receipt.lines.find((rl) => rl.id === line.receiptLineId)?.itemId ?? "")}
              </span>
              <label className="block text-sm">
                <span className="text-slate-700">Xử lý</span>
                <select
                  className="mt-1 rounded-md border border-slate-300 px-2 py-1"
                  data-testid={`disposition-${line.receiptLineId}`}
                  value={dispositions[line.receiptLineId] ?? "return"}
                  onChange={(event) =>
                    setDispositions((prev) => ({
                      ...prev,
                      [line.receiptLineId]: event.target.value as QcDisposition,
                    }))
                  }
                >
                  <option value="return">Trả nhà cung cấp</option>
                  <option value="scrap">Hủy (scrap)</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="text-slate-700">Lý do</span>
                <input
                  type="text"
                  required
                  className="mt-1 w-64 rounded-md border border-slate-300 px-2 py-1"
                  data-testid={`disposition-reason-${line.receiptLineId}`}
                  value={dispositionReasons[line.receiptLineId] ?? ""}
                  onChange={(event) =>
                    setDispositionReasons((prev) => ({
                      ...prev,
                      [line.receiptLineId]: event.target.value,
                    }))
                  }
                />
              </label>
            </div>
          ))}
          <Button
            type="submit"
            size="sm"
            disabled={(online && !csrf) || dispositionMutation.isPending}
          >
            Ghi xử lý hàng hỏng
          </Button>
          {dispositionMutation.isError && (
            <p className="text-sm text-red-800">Không ghi được xử lý hàng hỏng.</p>
          )}
        </form>
      )}
    </section>
  );
}
