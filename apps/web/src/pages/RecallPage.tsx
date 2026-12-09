import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  createRecallRefund,
  createRecallReturn,
  createWarrantyClaim,
  declareRecall,
  getRecall,
  getWarranty,
  listItems,
  listRecalls,
  listStockLots,
  listWarranty,
  registerWarranty,
  resolveWarrantyClaim,
  voidWarranty,
  type RecallCase,
  type WarrantyClaim,
  type WarrantyRecord,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import { selectedRole, useAuthMe, useCsrfToken } from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";
import { useOnlineStatus } from "../pwa/OfflinePanel.js";

export const recallStatusLabel: Record<string, string> = {
  open: "Đang mở",
  closed: "Đã đóng",
};

export const recallSerialStatusLabel: Record<string, string> = {
  affected: "Bị ảnh hưởng",
  returned_quarantine: "Đã trả — cách ly",
  disposed: "Đã hủy bỏ",
};

export const warrantyStatusLabel: Record<string, string> = {
  active: "Đang bảo hành",
  voided: "Đã hủy bảo hành",
  replaced: "Đã đổi máy mới",
};

export const warrantyClaimStatusLabel: Record<string, string> = {
  open: "Đang xử lý",
  repaired: "Đã sửa",
  replaced: "Đã đổi",
  rejected: "Từ chối",
};

/** ISO timestamp -> vi-VN date-time; falls back to the raw value. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("vi-VN");
}

const inputClass = "mt-1 rounded-md border border-slate-300 px-2 py-1";
const tableClass =
  "mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm";
const thClass = "border-b border-slate-200 px-4 py-2";
const tdClass = "px-4 py-2";
const formClass = "mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "lỗi không xác định.";
}

function statusLabel(labels: Record<string, string>, status: string): string {
  return labels[status] ?? status;
}

export default function RecallPage() {
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const role = selectedRole(me);
  // M7 roles (GOAL-011): declaring a recall is company_admin +
  // production + quality; warranty writes follow the same set. The
  // server stays the authority — this only gates the forms/buttons.
  const canManage =
    Boolean(me?.isPlatformAdmin) ||
    role === "company_admin" ||
    role === "production" ||
    role === "quality";

  return (
    <main className="mx-auto max-w-3xl px-4 py-8" data-testid="recall-page">
      <h1 className="text-2xl font-bold text-slate-900">Thu hồi &amp; bảo hành</h1>
      <p className="mt-1 text-sm text-slate-600">
        Khai báo lô vật tư lỗi để mở hồ sơ thu hồi: hệ thống tìm đúng các serial đã dùng lô đó, nhóm
        theo đơn hàng/khách hàng/lô giao, chặn cấp phát và giao hàng ngay, nhận hàng trả về cách ly
        và hoàn tiền qua sổ tiền có duyệt. Bảo hành quản lý theo serial với lịch sử linh kiện.
      </p>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem thu hồi &amp; bảo hành.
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
              </p>
              <RecallSection tenantId={tenantId} canManage={canManage} />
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

function RecallSection({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const [selectedRecallId, setSelectedRecallId] = useState("");
  const [lookupSerial, setLookupSerial] = useState("");

  const recallsQuery = useQuery({
    queryKey: ["recalls", tenantId],
    queryFn: () => listRecalls("", tenantId),
    retry: false,
  });
  const recallDetailQuery = useQuery({
    queryKey: ["recall-detail", tenantId, selectedRecallId],
    queryFn: () => getRecall("", tenantId, selectedRecallId),
    enabled: selectedRecallId !== "",
    retry: false,
  });
  const lotsQuery = useQuery({
    queryKey: ["stock-lots", tenantId],
    queryFn: () => listStockLots("", tenantId),
    retry: false,
  });
  const itemsQuery = useQuery({
    queryKey: ["items", tenantId],
    queryFn: () => listItems("", tenantId),
    retry: false,
  });
  const warrantyListQuery = useQuery({
    queryKey: ["warranty-list", tenantId],
    queryFn: () => listWarranty("", tenantId),
    retry: false,
  });
  const warrantyQuery = useQuery({
    queryKey: ["warranty", tenantId, lookupSerial],
    queryFn: () => getWarranty("", tenantId, lookupSerial),
    enabled: lookupSerial !== "",
    retry: false,
  });

  const recalls = recallsQuery.data ?? [];
  const lots = lotsQuery.data ?? [];
  const items = itemsQuery.data ?? [];
  const itemCode = (itemId: string | null | undefined) =>
    items.find((item) => item.id === itemId)?.code ?? itemId ?? "—";
  const detail = recallDetailQuery.data;
  const warranty = warrantyQuery.data;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["recalls", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["recall-detail", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["stock-lots", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["warranty-list", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["warranty", tenantId] });
  };
  // networkMode "always" on every write (see DeliveryPage): without it
  // TanStack pauses the mutation while offline and it never runs.
  const writeOptions = <T,>(mutationFn: (input: T) => Promise<unknown>) => ({
    networkMode: "always" as const,
    mutationFn,
    onSuccess: refresh,
  });

  const declareMutation = useMutation(
    writeOptions((input: { lotId: string; reason: string }) =>
      declareRecall("", tenantId, input, csrf!),
    ),
  );
  const returnMutation = useMutation(
    writeOptions((input: { recallId: string; serial: string; reason?: string }) =>
      createRecallReturn(
        "",
        tenantId,
        input.recallId,
        { serial: input.serial, reason: input.reason },
        csrf!,
      ),
    ),
  );
  const refundMutation = useMutation(
    writeOptions((input: { recallId: string; orderId: string; amount: number; reason: string }) =>
      createRecallRefund(
        "",
        tenantId,
        input.recallId,
        { orderId: input.orderId, amount: input.amount, reason: input.reason },
        csrf!,
      ),
    ),
  );
  const registerMutation = useMutation(
    writeOptions((input: { serial: string; termMonths?: number }) =>
      registerWarranty("", tenantId, input, csrf!),
    ),
  );
  const claimMutation = useMutation(
    writeOptions((input: { serial: string; issue: string }) =>
      createWarrantyClaim("", tenantId, input.serial, { issue: input.issue }, csrf!),
    ),
  );
  const resolveMutation = useMutation(
    writeOptions(
      (input: {
        claimId: string;
        outcome: "repair" | "replace";
        note?: string;
        replacementSerial?: string;
        parts?: { itemId: string; qty: number }[];
      }) =>
        resolveWarrantyClaim(
          "",
          tenantId,
          input.claimId,
          {
            outcome: input.outcome,
            note: input.note,
            replacementSerial: input.replacementSerial,
            parts: input.parts,
          },
          csrf!,
        ),
    ),
  );
  const voidMutation = useMutation(
    writeOptions((input: { serial: string; reason: string }) =>
      voidWarranty("", tenantId, input.serial, { reason: input.reason }, csrf!),
    ),
  );

  const noCsrf = online && !csrf;
  const mutations = [
    declareMutation,
    returnMutation,
    refundMutation,
    registerMutation,
    claimMutation,
    resolveMutation,
    voidMutation,
  ];
  const actionError = mutations.find((m) => m.isError)?.error;
  const busy = mutations.some((m) => m.isPending);

  return (
    <>
      {actionError !== undefined && (
        <p className="mt-4 text-sm text-red-800" data-testid="recall-action-error">
          Không thực hiện được: {errorText(actionError)}
        </p>
      )}

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Hồ sơ thu hồi</h2>
        {recallsQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải hồ sơ thu hồi…</p>
        ) : recallsQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được hồ sơ thu hồi.</p>
        ) : recalls.length === 0 ? (
          <p className="mt-2 text-slate-600">Chưa có hồ sơ thu hồi nào.</p>
        ) : (
          <table className={tableClass} data-testid="recalls-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Mã</th>
                <th className={thClass}>Lô lỗi</th>
                <th className={thClass}>Lý do</th>
                <th className={thClass}>Serial ảnh hưởng</th>
                <th className={thClass}>Trạng thái</th>
                <th className={thClass}>Chi tiết</th>
              </tr>
            </thead>
            <tbody>
              {recalls.map((recall) => (
                <tr key={recall.id} className="border-b border-slate-100 last:border-0">
                  <td className={`${tdClass} font-medium`}>{recall.code}</td>
                  <td className={tdClass}>{recall.lotCode}</td>
                  <td className={tdClass}>{recall.reason}</td>
                  <td className={tdClass}>{recall.affectedCount}</td>
                  <td className={tdClass}>{statusLabel(recallStatusLabel, recall.status)}</td>
                  <td className={tdClass}>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid={`recall-detail-${recall.id}`}
                      onClick={() =>
                        setSelectedRecallId(selectedRecallId === recall.id ? "" : recall.id)
                      }
                    >
                      {selectedRecallId === recall.id ? "Ẩn" : "Xem"}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canManage && (
          <DeclareRecallForm
            lots={lots.map((lot) => ({
              id: lot.id,
              label: `${lot.lotCode} — ${itemCode(lot.itemId)} — còn ${lot.qtyOnHand}${
                lot.faultyAt ? " (đã khai báo lỗi)" : ""
              }`,
            }))}
            disabled={noCsrf || busy}
            onSubmit={(input) => declareMutation.mutate(input)}
          />
        )}
      </section>

      {selectedRecallId !== "" && (
        <section className="mt-8" data-testid="recall-detail-section">
          <h2 className="text-lg font-medium text-slate-900">Chi tiết hồ sơ thu hồi</h2>
          {recallDetailQuery.isPending ? (
            <p className="mt-2 text-slate-600">Đang tải chi tiết…</p>
          ) : recallDetailQuery.isError || !detail ? (
            <p className="mt-2 text-sm text-red-800">Không tải được chi tiết hồ sơ.</p>
          ) : (
            <RecallDetail
              recall={detail}
              canManage={canManage}
              disabled={noCsrf || busy}
              onReturn={(serial, reason) =>
                returnMutation.mutate({ recallId: detail.id, serial, reason })
              }
              onRefund={(orderId, amount, reason) =>
                refundMutation.mutate({ recallId: detail.id, orderId, amount, reason })
              }
            />
          )}
        </section>
      )}

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Bảo hành theo serial</h2>
        <WarrantyLookupForm
          onLookup={(serial) => setLookupSerial(serial)}
          records={warrantyListQuery.data ?? []}
        />
        {lookupSerial !== "" &&
          (warrantyQuery.isPending ? (
            <p className="mt-2 text-slate-600">Đang tra cứu bảo hành…</p>
          ) : warrantyQuery.isError || !warranty ? (
            <p className="mt-2 text-sm text-red-800">
              Không tìm thấy bảo hành cho serial {lookupSerial}.
            </p>
          ) : (
            <WarrantyDetail
              record={warranty}
              itemCode={itemCode(warranty.itemId)}
              canManage={canManage}
              disabled={noCsrf || busy}
              onClaim={(issue) => claimMutation.mutate({ serial: warranty.serial, issue })}
              onResolve={(input) => resolveMutation.mutate(input)}
              onVoid={(reason) => voidMutation.mutate({ serial: warranty.serial, reason })}
            />
          ))}
        {canManage && (
          <RegisterWarrantyForm
            disabled={noCsrf || busy}
            onSubmit={(input) => registerMutation.mutate(input)}
          />
        )}
      </section>
    </>
  );
}

function DeclareRecallForm({
  lots,
  disabled,
  onSubmit,
}: {
  lots: { id: string; label: string }[];
  disabled: boolean;
  onSubmit: (input: { lotId: string; reason: string }) => void;
}) {
  const [lotId, setLotId] = useState("");
  const [reason, setReason] = useState("");
  const valid = lotId !== "" && reason.trim() !== "";
  return (
    <form
      className={formClass}
      data-testid="declare-recall-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) {
          onSubmit({ lotId, reason: reason.trim() });
        }
      }}
    >
      <h3 className="font-medium text-slate-900">Khai báo lô lỗi — mở hồ sơ thu hồi</h3>
      <p className="text-sm text-slate-600">
        Lô và các serial đã dùng lô sẽ bị chặn cấp phát/giao hàng ngay; tồn kho còn lại của lô vào
        cách ly.
      </p>
      <label className="block text-sm">
        <span className="text-slate-700">Lô vật tư</span>
        <select
          className={`${inputClass} w-full`}
          data-testid="recall-lot"
          value={lotId}
          onChange={(event) => setLotId(event.target.value)}
        >
          <option value="">— Chọn lô —</option>
          {lots.map((lot) => (
            <option key={lot.id} value={lot.id}>
              {lot.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Lý do (bắt buộc)</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="recall-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <Button type="submit" size="sm" disabled={disabled || !valid} data-testid="declare-recall">
        Khai báo thu hồi
      </Button>
    </form>
  );
}

function RecallDetail({
  recall,
  canManage,
  disabled,
  onReturn,
  onRefund,
}: {
  recall: RecallCase;
  canManage: boolean;
  disabled: boolean;
  onReturn: (serial: string, reason?: string) => void;
  onRefund: (orderId: string, amount: number, reason: string) => void;
}) {
  return (
    <>
      <p className="mt-2 text-sm text-slate-700">
        <span className="font-medium">{recall.code}</span> — lô {recall.lotCode}, khai báo{" "}
        {formatDateTime(recall.declaredAt)} bởi {recall.declaredBy}; {recall.affectedCount} serial
        ảnh hưởng; tồn lô cách ly {recall.quarantinedLotQty}.
      </p>
      {recall.groups.length > 0 && (
        <table className={tableClass} data-testid="recall-groups-table">
          <thead>
            <tr className="bg-slate-100">
              <th className={thClass}>Đơn hàng</th>
              <th className={thClass}>Khách hàng</th>
              <th className={thClass}>Lô giao</th>
              <th className={thClass}>Serial</th>
            </tr>
          </thead>
          <tbody>
            {recall.groups.map((group, index) => (
              <tr key={index} className="border-b border-slate-100 last:border-0">
                <td className={tdClass}>{group.orderCode ?? group.orderId ?? "—"}</td>
                <td className={tdClass}>{group.customerName ?? group.customerId ?? "—"}</td>
                <td className={tdClass}>{group.shipmentCode ?? group.shipmentId ?? "—"}</td>
                <td className={tdClass}>{group.serials.join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {recall.serials.length === 0 ? (
        <p className="mt-2 text-slate-600">Không có serial nào dùng lô này.</p>
      ) : (
        <table className={tableClass} data-testid="recall-serials-table">
          <thead>
            <tr className="bg-slate-100">
              <th className={thClass}>Serial</th>
              <th className={thClass}>Lệnh sản xuất</th>
              <th className={thClass}>Đơn / khách</th>
              <th className={thClass}>Giao hàng</th>
              <th className={thClass}>Trạng thái</th>
              {canManage && <th className={thClass}>Nhận trả về</th>}
            </tr>
          </thead>
          <tbody>
            {recall.serials.map((entry) => (
              <tr key={entry.serial} className="border-b border-slate-100 last:border-0">
                <td className={`${tdClass} font-medium`}>{entry.serial}</td>
                <td className={tdClass}>{entry.workOrderCode}</td>
                <td className={tdClass}>
                  {entry.orderCode ?? "—"}
                  {entry.customerName ? ` — ${entry.customerName}` : ""}
                </td>
                <td className={tdClass}>
                  {entry.shipmentCode ?? "—"}
                  {entry.deliveredAt ? ` (${formatDateTime(entry.deliveredAt)})` : ""}
                </td>
                <td className={tdClass}>
                  {statusLabel(recallSerialStatusLabel, entry.status)}
                  {entry.returnCode ? ` — ${entry.returnCode}` : ""}
                </td>
                {canManage && (
                  <td className={tdClass}>
                    {entry.status === "affected" && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={disabled}
                        data-testid={`recall-return-${entry.serial}`}
                        onClick={() => onReturn(entry.serial, "Thu hồi theo hồ sơ " + recall.code)}
                      >
                        Nhận vào cách ly
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canManage && <RecallRefundForm recall={recall} disabled={disabled} onSubmit={onRefund} />}
    </>
  );
}

function RecallRefundForm({
  recall,
  disabled,
  onSubmit,
}: {
  recall: RecallCase;
  disabled: boolean;
  onSubmit: (orderId: string, amount: number, reason: string) => void;
}) {
  const orderOptions = recall.groups.filter((group) => group.orderId);
  const [orderId, setOrderId] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const parsed = Number(amount);
  const valid = orderId !== "" && Number.isFinite(parsed) && parsed > 0 && reason.trim() !== "";
  return (
    <form
      className={formClass}
      data-testid="recall-refund-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) {
          onSubmit(orderId, parsed, reason.trim());
        }
      }}
    >
      <h3 className="font-medium text-slate-900">Hoàn tiền thu hồi (chờ duyệt)</h3>
      <p className="text-sm text-slate-600">
        Yêu cầu hoàn tiền đi qua luồng duyệt của tài chính; tiền chỉ trừ khỏi sổ sau khi duyệt.
      </p>
      <label className="block text-sm">
        <span className="text-slate-700">Đơn hàng bị ảnh hưởng</span>
        <select
          className={`${inputClass} w-full`}
          data-testid="recall-refund-order"
          value={orderId}
          onChange={(event) => setOrderId(event.target.value)}
        >
          <option value="">— Chọn đơn —</option>
          {orderOptions.map((group) => (
            <option key={group.orderId} value={group.orderId ?? ""}>
              {group.orderCode ?? group.orderId}
              {group.customerName ? ` — ${group.customerName}` : ""} ({group.serials.length} serial)
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Số tiền (VND)</span>
        <input
          className={`${inputClass} w-full`}
          type="number"
          min="1"
          data-testid="recall-refund-amount"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Lý do</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="recall-refund-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <Button type="submit" size="sm" disabled={disabled || !valid} data-testid="recall-refund">
        Tạo yêu cầu hoàn tiền
      </Button>
    </form>
  );
}

function WarrantyLookupForm({
  onLookup,
  records,
}: {
  onLookup: (serial: string) => void;
  records: WarrantyRecord[];
}) {
  const [serial, setSerial] = useState("");
  return (
    <>
      <form
        className={formClass}
        data-testid="warranty-lookup-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (serial.trim() !== "") {
            onLookup(serial.trim());
          }
        }}
      >
        <label className="block text-sm">
          <span className="text-slate-700">Serial</span>
          <input
            className={`${inputClass} w-full`}
            data-testid="warranty-serial"
            value={serial}
            onChange={(event) => setSerial(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          size="sm"
          disabled={serial.trim() === ""}
          data-testid="warranty-lookup"
        >
          Tra cứu bảo hành
        </Button>
      </form>
      {records.length > 0 && (
        <table className={tableClass} data-testid="warranty-table">
          <thead>
            <tr className="bg-slate-100">
              <th className={thClass}>Serial</th>
              <th className={thClass}>Hạn bảo hành</th>
              <th className={thClass}>Trạng thái</th>
              <th className={thClass}>Đủ điều kiện</th>
            </tr>
          </thead>
          <tbody>
            {records.map((record) => (
              <tr key={record.id} className="border-b border-slate-100 last:border-0">
                <td className={`${tdClass} font-medium`}>{record.serial}</td>
                <td className={tdClass}>{formatDateTime(record.expiresAt)}</td>
                <td className={tdClass}>{statusLabel(warrantyStatusLabel, record.status)}</td>
                <td className={tdClass}>{record.eligible ? "Có" : "Không"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function WarrantyDetail({
  record,
  itemCode,
  canManage,
  disabled,
  onClaim,
  onResolve,
  onVoid,
}: {
  record: WarrantyRecord;
  itemCode: string;
  canManage: boolean;
  disabled: boolean;
  onClaim: (issue: string) => void;
  onResolve: (input: {
    claimId: string;
    outcome: "repair" | "replace";
    note?: string;
    replacementSerial?: string;
    parts?: { itemId: string; qty: number }[];
  }) => void;
  onVoid: (reason: string) => void;
}) {
  return (
    <div data-testid="warranty-detail">
      <p className="mt-4 text-sm text-slate-700">
        <span className="font-medium">{record.serial}</span> — {itemCode}; giao{" "}
        {formatDateTime(record.deliveredAt)}, hạn {record.termMonths} tháng đến{" "}
        {formatDateTime(record.expiresAt)}; {statusLabel(warrantyStatusLabel, record.status)};{" "}
        {record.eligible
          ? "đủ điều kiện bảo hành"
          : `không đủ điều kiện${record.eligibilityReason ? `: ${record.eligibilityReason}` : ""}`}
        {record.replacedBySerial ? `; đã đổi sang ${record.replacedBySerial}` : ""}
        {record.replacesSerial ? `; thay cho ${record.replacesSerial}` : ""}.
      </p>
      {record.claims.length === 0 ? (
        <p className="mt-2 text-slate-600">Chưa có yêu cầu bảo hành nào.</p>
      ) : (
        <table className={tableClass} data-testid="warranty-claims-table">
          <thead>
            <tr className="bg-slate-100">
              <th className={thClass}>Sự cố</th>
              <th className={thClass}>Ngày yêu cầu</th>
              <th className={thClass}>Trạng thái</th>
              <th className={thClass}>Linh kiện đã dùng</th>
              {canManage && <th className={thClass}>Xử lý</th>}
            </tr>
          </thead>
          <tbody>
            {record.claims.map((claim) => (
              <tr key={claim.id} className="border-b border-slate-100 last:border-0">
                <td className={tdClass}>
                  {claim.issue}
                  {claim.resolutionNote ? (
                    <span className="block text-xs text-slate-600">{claim.resolutionNote}</span>
                  ) : null}
                  {claim.replacementSerial ? (
                    <span className="block text-xs text-slate-600">
                      Serial thay thế: {claim.replacementSerial}
                    </span>
                  ) : null}
                </td>
                <td className={tdClass}>{formatDateTime(claim.claimedAt)}</td>
                <td className={tdClass}>{statusLabel(warrantyClaimStatusLabel, claim.status)}</td>
                <td className={tdClass}>
                  {claim.parts.length === 0
                    ? "—"
                    : claim.parts
                        .map(
                          (part) =>
                            `${part.itemCode ?? part.itemId} x${part.qty}${
                              part.lotCode ? ` (${part.lotCode})` : ""
                            }`,
                        )
                        .join(", ")}
                </td>
                {canManage && (
                  <td className={tdClass}>
                    {claim.status === "open" && (
                      <ClaimResolveForm claim={claim} disabled={disabled} onResolve={onResolve} />
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canManage && (
        <>
          <WarrantyClaimForm disabled={disabled} onSubmit={onClaim} />
          <VoidWarrantyForm disabled={disabled} onSubmit={onVoid} />
        </>
      )}
    </div>
  );
}

function ClaimResolveForm({
  claim,
  disabled,
  onResolve,
}: {
  claim: WarrantyClaim;
  disabled: boolean;
  onResolve: (input: {
    claimId: string;
    outcome: "repair" | "replace";
    note?: string;
    replacementSerial?: string;
    parts?: { itemId: string; qty: number }[];
  }) => void;
}) {
  const [outcome, setOutcome] = useState<"repair" | "replace">("repair");
  const [note, setNote] = useState("");
  const [replacementSerial, setReplacementSerial] = useState("");
  const [partItemId, setPartItemId] = useState("");
  const [partQty, setPartQty] = useState("");
  const parsedQty = Number(partQty);
  const valid = outcome === "repair" || replacementSerial.trim() !== "";
  return (
    <div className="space-y-2" data-testid={`claim-resolve-${claim.id}`}>
      <select
        className={inputClass}
        data-testid={`claim-outcome-${claim.id}`}
        value={outcome}
        onChange={(event) => setOutcome(event.target.value as "repair" | "replace")}
      >
        <option value="repair">Sửa chữa</option>
        <option value="replace">Đổi máy mới</option>
      </select>
      {outcome === "replace" && (
        <input
          className={inputClass}
          placeholder="Serial thay thế"
          data-testid={`claim-replacement-${claim.id}`}
          value={replacementSerial}
          onChange={(event) => setReplacementSerial(event.target.value)}
        />
      )}
      <input
        className={inputClass}
        placeholder="Mã vật tư linh kiện (itemId, không bắt buộc)"
        data-testid={`claim-part-item-${claim.id}`}
        value={partItemId}
        onChange={(event) => setPartItemId(event.target.value)}
      />
      <input
        className={inputClass}
        type="number"
        min="1"
        placeholder="Số lượng linh kiện"
        data-testid={`claim-part-qty-${claim.id}`}
        value={partQty}
        onChange={(event) => setPartQty(event.target.value)}
      />
      <input
        className={inputClass}
        placeholder="Ghi chú xử lý"
        data-testid={`claim-note-${claim.id}`}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={disabled || !valid}
        data-testid={`claim-resolve-button-${claim.id}`}
        onClick={() =>
          onResolve({
            claimId: claim.id,
            outcome,
            note: note.trim() !== "" ? note.trim() : undefined,
            replacementSerial: outcome === "replace" ? replacementSerial.trim() : undefined,
            parts:
              partItemId.trim() !== "" && Number.isFinite(parsedQty) && parsedQty > 0
                ? [{ itemId: partItemId.trim(), qty: parsedQty }]
                : undefined,
          })
        }
      >
        Hoàn tất xử lý
      </Button>
    </div>
  );
}

function WarrantyClaimForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (issue: string) => void;
}) {
  const [issue, setIssue] = useState("");
  return (
    <form
      className={formClass}
      data-testid="warranty-claim-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (issue.trim() !== "") {
          onSubmit(issue.trim());
        }
      }}
    >
      <h3 className="font-medium text-slate-900">Tạo yêu cầu bảo hành</h3>
      <label className="block text-sm">
        <span className="text-slate-700">Mô tả sự cố</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="warranty-issue"
          value={issue}
          onChange={(event) => setIssue(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        size="sm"
        disabled={disabled || issue.trim() === ""}
        data-testid="warranty-claim"
      >
        Gửi yêu cầu
      </Button>
    </form>
  );
}

function VoidWarrantyForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <form
      className={formClass}
      data-testid="warranty-void-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (reason.trim() !== "") {
          onSubmit(reason.trim());
        }
      }}
    >
      <h3 className="font-medium text-slate-900">Hủy bảo hành</h3>
      <label className="block text-sm">
        <span className="text-slate-700">Lý do</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="warranty-void-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={disabled || reason.trim() === ""}
        data-testid="warranty-void"
      >
        Hủy bảo hành
      </Button>
    </form>
  );
}

function RegisterWarrantyForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (input: { serial: string; termMonths?: number }) => void;
}) {
  const [serial, setSerial] = useState("");
  const [termMonths, setTermMonths] = useState("");
  const parsed = Number(termMonths);
  const valid =
    serial.trim() !== "" && (termMonths.trim() === "" || (Number.isFinite(parsed) && parsed > 0));
  return (
    <form
      className={formClass}
      data-testid="register-warranty-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) {
          onSubmit({
            serial: serial.trim(),
            ...(termMonths.trim() !== "" ? { termMonths: parsed } : {}),
          });
        }
      }}
    >
      <h3 className="font-medium text-slate-900">Đăng ký bảo hành thủ công</h3>
      <label className="block text-sm">
        <span className="text-slate-700">Serial</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="register-warranty-serial"
          value={serial}
          onChange={(event) => setSerial(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Thời hạn (tháng, không bắt buộc)</span>
        <input
          className={`${inputClass} w-full`}
          type="number"
          min="1"
          data-testid="register-warranty-term"
          value={termMonths}
          onChange={(event) => setTermMonths(event.target.value)}
        />
      </label>
      <Button type="submit" size="sm" disabled={disabled || !valid} data-testid="register-warranty">
        Đăng ký
      </Button>
    </form>
  );
}
