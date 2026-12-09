import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  approveRefund,
  createCollection,
  createRefund,
  decideShipment,
  failShipment,
  getMoneySummary,
  listCollections,
  listOrders,
  listRefunds,
  listReturns,
  listShipments,
  qcReturn,
  recordProofOfDelivery,
  rejectRefund,
  type CollectionKind,
  type OrderReturn,
  type ReturnDisposition,
  type Shipment,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import {
  canApproveRefunds,
  canManageShipments,
  canQcReturns,
  selectedRole,
  useAuthMe,
  useCsrfToken,
} from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";
import { useOnlineStatus } from "../pwa/OfflinePanel.js";

export const shipmentStatusLabel: Record<string, string> = {
  in_transit: "Đang giao",
  delivered: "Đã giao",
  waiting: "Giao thất bại — chờ quyết định",
  returned_to_stock: "Đã nhập lại kho",
};

export const returnStatusLabel: Record<string, string> = {
  quarantine: "Cách ly chờ QC",
  qc_passed: "QC đạt",
  qc_failed: "QC không đạt",
};

export const collectionStatusLabel: Record<string, string> = {
  pending: "Chờ thu",
  paid: "Đã thu",
  reconciliation_required: "Cần đối soát",
  failed: "Thu thất bại",
};

export const refundStatusLabel: Record<string, string> = {
  pending: "Chờ duyệt",
  approved: "Đã duyệt",
  rejected: "Đã từ chối",
};

export const collectionKindLabel: Record<CollectionKind, string> = {
  deposit: "Đặt cọc",
  collection: "Thu tiền",
};

/**
 * Whole-dong amount with the explicit contract currency
 * (intervention 4), vi-VN grouping (e.g. 4.500.000 đ). Responses
 * always carry currency "VND"; the default keeps old-shape data
 * rendering identically.
 */
export function formatVnd(amount: number, currency: "VND" = "VND"): string {
  return `${amount.toLocaleString("vi-VN")} ${currency === "VND" ? "đ" : currency}`;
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

export default function DeliveryPage() {
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const role = selectedRole(me);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8" data-testid="delivery-page">
      <h1 className="text-2xl font-bold text-slate-900">Giao hàng &amp; thanh toán</h1>
      <p className="mt-1 text-sm text-slate-600">
        Lô giao hàng kèm bằng chứng giao nhận (POD), hàng trả về cách ly chờ QC, thu tiền đặt
        cọc/thu từng phần, công nợ và hoàn tiền có duyệt của tổ chức đang chọn.
      </p>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem giao hàng &amp; thanh toán.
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
              <DeliverySection
                tenantId={tenantId}
                canShip={canManageShipments(me)}
                canQc={canQcReturns(me)}
                canFinance={canApproveRefunds(me)}
              />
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

interface DeliverySectionProps {
  tenantId: string;
  canShip: boolean;
  canQc: boolean;
  canFinance: boolean;
}

function DeliverySection({ tenantId, canShip, canQc, canFinance }: DeliverySectionProps) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const orderFilter = selectedOrderId || undefined;

  const ordersQuery = useQuery({
    queryKey: ["orders", tenantId],
    queryFn: () => listOrders("", tenantId),
    retry: false,
  });
  const shipmentsQuery = useQuery({
    queryKey: ["shipments", tenantId, selectedOrderId],
    queryFn: () => listShipments("", tenantId, orderFilter),
    retry: false,
  });
  const returnsQuery = useQuery({
    queryKey: ["returns", tenantId, selectedOrderId],
    queryFn: () => listReturns("", tenantId, orderFilter),
    retry: false,
  });
  const collectionsQuery = useQuery({
    queryKey: ["collections", tenantId, selectedOrderId],
    queryFn: () => listCollections("", tenantId, orderFilter),
    retry: false,
  });
  const refundsQuery = useQuery({
    queryKey: ["refunds", tenantId, selectedOrderId],
    queryFn: () => listRefunds("", tenantId, orderFilter),
    retry: false,
  });
  const moneyQuery = useQuery({
    queryKey: ["money-summary", tenantId, selectedOrderId],
    queryFn: () => getMoneySummary("", tenantId, selectedOrderId),
    enabled: selectedOrderId !== "",
    retry: false,
  });

  const orders = ordersQuery.data ?? [];
  const shipments = shipmentsQuery.data ?? [];
  const returns = returnsQuery.data ?? [];
  const collections = collectionsQuery.data ?? [];
  const refunds = refundsQuery.data ?? [];

  const orderLabel = (orderId: string): string => orderId.slice(0, 8);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["shipments", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["returns", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["collections", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["refunds", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["money-summary", tenantId] });
  };
  // networkMode "always" on every write (see PurchasingPage): without it
  // TanStack pauses the mutation while offline and it never runs.
  const writeOptions = <T,>(mutationFn: (input: T) => Promise<unknown>) => ({
    networkMode: "always" as const,
    mutationFn,
    onSuccess: refresh,
  });

  const podMutation = useMutation(
    writeOptions((input: { shipmentId: string; receiverName: string; evidenceRef: string }) =>
      recordProofOfDelivery(
        "",
        tenantId,
        input.shipmentId,
        { receiverName: input.receiverName, evidenceRef: input.evidenceRef },
        csrf!,
      ),
    ),
  );
  const failMutation = useMutation(
    writeOptions((input: { shipmentId: string; reason: string }) =>
      failShipment("", tenantId, input.shipmentId, { reason: input.reason }, csrf!),
    ),
  );
  const decisionMutation = useMutation(
    writeOptions(
      (input: { shipmentId: string; decision: "reship" | "return_to_stock"; reason: string }) =>
        decideShipment(
          "",
          tenantId,
          input.shipmentId,
          { decision: input.decision, reason: input.reason },
          csrf!,
        ),
    ),
  );
  const qcMutation = useMutation(
    writeOptions(
      (input: { returnId: string; outcome: "pass" | "fail"; disposition?: ReturnDisposition }) =>
        qcReturn(
          "",
          tenantId,
          input.returnId,
          {
            outcome: input.outcome,
            ...(input.disposition ? { disposition: input.disposition } : {}),
          },
          csrf!,
        ),
    ),
  );
  const collectionMutation = useMutation(
    writeOptions((input: { amount: number; kind: CollectionKind }) =>
      createCollection(
        "",
        tenantId,
        { orderId: selectedOrderId, amount: input.amount, currency: "VND", kind: input.kind },
        csrf!,
      ),
    ),
  );
  const refundMutation = useMutation(
    writeOptions((input: { amount: number; reason: string }) =>
      createRefund(
        "",
        tenantId,
        { orderId: selectedOrderId, amount: input.amount, currency: "VND", reason: input.reason },
        csrf!,
      ),
    ),
  );
  const approveMutation = useMutation(
    writeOptions((refundId: string) => approveRefund("", tenantId, refundId, csrf!)),
  );
  const rejectMutation = useMutation(
    writeOptions((refundId: string) => rejectRefund("", tenantId, refundId, {}, csrf!)),
  );

  const noCsrf = online && !csrf;
  const actionError = [
    podMutation,
    failMutation,
    decisionMutation,
    qcMutation,
    collectionMutation,
    refundMutation,
    approveMutation,
    rejectMutation,
  ].find((m) => m.isError)?.error;

  return (
    <>
      <section className="mt-8">
        <label className="block text-sm">
          <span className="text-slate-700">Đơn hàng</span>
          <select
            className={`${inputClass} w-full`}
            data-testid="delivery-order"
            value={selectedOrderId}
            onChange={(event) => setSelectedOrderId(event.target.value)}
          >
            <option value="">Tất cả đơn hàng</option>
            {orders.map((order) => (
              <option key={order.id} value={order.id}>
                {order.id.slice(0, 8)} — {formatVnd(order.totalAmount)}
              </option>
            ))}
          </select>
        </label>
        {actionError !== undefined && (
          <p className="mt-2 text-sm text-red-800" data-testid="delivery-action-error">
            Không thực hiện được: {errorText(actionError)}
          </p>
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Lô giao hàng</h2>
        {shipmentsQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải lô giao hàng…</p>
        ) : shipmentsQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được lô giao hàng.</p>
        ) : shipments.length === 0 ? (
          <p className="mt-2 text-slate-600">Chưa có lô giao hàng nào.</p>
        ) : (
          <table className={tableClass} data-testid="shipments-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Mã</th>
                <th className={thClass}>Đơn</th>
                <th className={thClass}>Trạng thái</th>
                <th className={thClass}>Số seri</th>
                <th className={thClass}>Bằng chứng giao (POD)</th>
                <th className={thClass}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {shipments.map((shipment) => (
                <tr
                  key={shipment.id}
                  className="border-b border-slate-100 last:border-0"
                  data-testid={`shipment-row-${shipment.id}`}
                >
                  <td className={`${tdClass} font-medium`}>{shipment.code}</td>
                  <td className={tdClass}>{orderLabel(shipment.orderId)}</td>
                  <td className={tdClass}>
                    {statusLabel(shipmentStatusLabel, shipment.status)}
                    {shipment.failureReason && (
                      <span className="block text-xs text-red-800">{shipment.failureReason}</span>
                    )}
                  </td>
                  <td className={tdClass}>
                    {shipment.lines.flatMap((line) => line.serials).join(", ") || "—"}
                  </td>
                  <td className={tdClass}>
                    {shipment.proofOfDelivery
                      ? `${shipment.proofOfDelivery.receiverName} · ${shipment.proofOfDelivery.evidenceRef}`
                      : "—"}
                  </td>
                  <td className={tdClass}>
                    {canShip && (
                      <ShipmentActions
                        shipment={shipment}
                        disabled={noCsrf}
                        onPod={(receiverName, evidenceRef) =>
                          podMutation.mutate({ shipmentId: shipment.id, receiverName, evidenceRef })
                        }
                        onFail={(reason) =>
                          failMutation.mutate({ shipmentId: shipment.id, reason })
                        }
                        onDecision={(decision, reason) =>
                          decisionMutation.mutate({ shipmentId: shipment.id, decision, reason })
                        }
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Hàng trả về</h2>
        {returnsQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải hàng trả về…</p>
        ) : returnsQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được hàng trả về.</p>
        ) : returns.length === 0 ? (
          <p className="mt-2 text-slate-600">Chưa có hàng trả về nào.</p>
        ) : (
          <table className={tableClass} data-testid="returns-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Số seri</th>
                <th className={thClass}>Đơn</th>
                <th className={thClass}>Lý do</th>
                <th className={thClass}>Trạng thái</th>
                <th className={thClass}>QC</th>
              </tr>
            </thead>
            <tbody>
              {returns.map((ret) => (
                <tr
                  key={ret.id}
                  className="border-b border-slate-100 last:border-0"
                  data-testid={`return-row-${ret.id}`}
                >
                  <td className={`${tdClass} font-medium`}>
                    {ret.code ? `${ret.code} · ` : ""}
                    {ret.serial}
                  </td>
                  <td className={tdClass}>{orderLabel(ret.orderId)}</td>
                  <td className={tdClass}>{ret.reason}</td>
                  <td className={tdClass}>{statusLabel(returnStatusLabel, ret.status)}</td>
                  <td className={tdClass}>
                    {canQc && ret.status === "quarantine" && (
                      <ReturnQcActions
                        ret={ret}
                        disabled={noCsrf || qcMutation.isPending}
                        onQc={(outcome, disposition) =>
                          qcMutation.mutate({ returnId: ret.id, outcome, disposition })
                        }
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Thu tiền</h2>
        {collectionsQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải khoản thu…</p>
        ) : collectionsQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được khoản thu.</p>
        ) : collections.length === 0 ? (
          <p className="mt-2 text-slate-600">Chưa có khoản thu nào.</p>
        ) : (
          <table className={tableClass} data-testid="collections-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Đơn</th>
                <th className={thClass}>Loại</th>
                <th className={thClass}>Số tiền</th>
                <th className={thClass}>Trạng thái</th>
                <th className={thClass}>Tham chiếu</th>
              </tr>
            </thead>
            <tbody>
              {collections.map((collection) => (
                <tr
                  key={collection.id}
                  className="border-b border-slate-100 last:border-0"
                  data-testid={`collection-row-${collection.id}`}
                >
                  <td className={tdClass}>{orderLabel(collection.orderId)}</td>
                  <td className={tdClass}>{collectionKindLabel[collection.kind]}</td>
                  <td className={tdClass}>{formatVnd(collection.amount, collection.currency)}</td>
                  <td className={tdClass}>
                    {statusLabel(collectionStatusLabel, collection.status)}
                  </td>
                  <td className={tdClass}>{collection.providerReference}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canFinance && selectedOrderId !== "" && (
          <CollectionForm
            disabled={noCsrf || collectionMutation.isPending}
            onSubmit={(amount, kind) => collectionMutation.mutate({ amount, kind })}
          />
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Hoàn tiền</h2>
        {refundsQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải hoàn tiền…</p>
        ) : refundsQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được hoàn tiền.</p>
        ) : refunds.length === 0 ? (
          <p className="mt-2 text-slate-600">Chưa có yêu cầu hoàn tiền nào.</p>
        ) : (
          <table className={tableClass} data-testid="refunds-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Đơn</th>
                <th className={thClass}>Số tiền</th>
                <th className={thClass}>Lý do</th>
                <th className={thClass}>Trạng thái</th>
                <th className={thClass}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {refunds.map((refund) => (
                <tr
                  key={refund.id}
                  className="border-b border-slate-100 last:border-0"
                  data-testid={`refund-row-${refund.id}`}
                >
                  <td className={tdClass}>{orderLabel(refund.orderId)}</td>
                  <td className={tdClass}>{formatVnd(refund.amount, refund.currency)}</td>
                  <td className={tdClass}>{refund.reason}</td>
                  <td className={tdClass}>{statusLabel(refundStatusLabel, refund.status)}</td>
                  <td className={tdClass}>
                    {canFinance && refund.status === "pending" && (
                      <span className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={noCsrf || approveMutation.isPending}
                          data-testid={`approve-refund-${refund.id}`}
                          onClick={() => approveMutation.mutate(refund.id)}
                        >
                          Duyệt
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={noCsrf || rejectMutation.isPending}
                          data-testid={`reject-refund-${refund.id}`}
                          onClick={() => rejectMutation.mutate(refund.id)}
                        >
                          Từ chối
                        </Button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canFinance && selectedOrderId !== "" && (
          <RefundForm
            disabled={noCsrf || refundMutation.isPending}
            onSubmit={(amount, reason) => refundMutation.mutate({ amount, reason })}
          />
        )}
      </section>

      {selectedOrderId !== "" && (
        <section className="mt-8" data-testid="money-summary">
          <h2 className="text-lg font-medium text-slate-900">Tổng hợp tiền của đơn</h2>
          {moneyQuery.isPending ? (
            <p className="mt-2 text-slate-600">Đang tải tổng hợp tiền…</p>
          ) : moneyQuery.isError ? (
            <p className="mt-2 text-sm text-red-800">Không tải được tổng hợp tiền.</p>
          ) : moneyQuery.data ? (
            <>
              <dl className="mt-2 grid grid-cols-2 gap-2 rounded-md border border-slate-200 bg-white p-4 text-sm">
                <dt className="text-slate-600">Tổng đơn</dt>
                <dd className="font-medium">
                  {moneyQuery.data.orderTotal === null
                    ? "—"
                    : formatVnd(moneyQuery.data.orderTotal, moneyQuery.data.currency)}
                </dd>
                <dt className="text-slate-600">Đã thu</dt>
                <dd className="font-medium">
                  {formatVnd(moneyQuery.data.totalCollected, moneyQuery.data.currency)}
                </dd>
                <dt className="text-slate-600">Đã hoàn</dt>
                <dd className="font-medium">
                  {formatVnd(moneyQuery.data.totalRefunded, moneyQuery.data.currency)}
                </dd>
                <dt className="text-slate-600">Thu ròng</dt>
                <dd className="font-medium">
                  {formatVnd(moneyQuery.data.netCollected, moneyQuery.data.currency)}
                </dd>
                <dt className="text-slate-600">Còn nợ</dt>
                <dd className="font-medium">
                  {moneyQuery.data.outstandingDebt === null
                    ? "—"
                    : formatVnd(moneyQuery.data.outstandingDebt, moneyQuery.data.currency)}
                </dd>
                <dt className="text-slate-600">Có thể hoàn</dt>
                <dd className="font-medium">
                  {formatVnd(moneyQuery.data.refundableBalance, moneyQuery.data.currency)}
                </dd>
              </dl>
              {moneyQuery.data.entries.length > 0 && (
                <table className={tableClass} data-testid="money-entries-table">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className={thClass}>Loại</th>
                      <th className={thClass}>Số tiền</th>
                      <th className={thClass}>Tham chiếu</th>
                    </tr>
                  </thead>
                  <tbody>
                    {moneyQuery.data.entries.map((entry) => (
                      <tr key={entry.id} className="border-b border-slate-100 last:border-0">
                        <td className={tdClass}>{entry.kind}</td>
                        <td className={tdClass}>{formatVnd(entry.amount)}</td>
                        <td className={tdClass}>{entry.reference}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          ) : null}
        </section>
      )}
    </>
  );
}

interface ShipmentActionsProps {
  shipment: Shipment;
  disabled: boolean;
  onPod: (receiverName: string, evidenceRef: string) => void;
  onFail: (reason: string) => void;
  onDecision: (decision: "reship" | "return_to_stock", reason: string) => void;
}

function ShipmentActions({ shipment, disabled, onPod, onFail, onDecision }: ShipmentActionsProps) {
  const [receiverName, setReceiverName] = useState("");
  const [evidenceRef, setEvidenceRef] = useState("");
  const [reason, setReason] = useState("");

  if (shipment.status === "delivered" || shipment.status === "returned_to_stock") {
    return null;
  }
  const awaitingDecision = shipment.status === "waiting";
  return (
    <div className="space-y-2">
      {!awaitingDecision && (
        <>
          <input
            className={inputClass}
            placeholder="Người nhận"
            data-testid={`pod-receiver-${shipment.id}`}
            value={receiverName}
            onChange={(event) => setReceiverName(event.target.value)}
          />
          <input
            className={inputClass}
            placeholder="Mã bằng chứng"
            data-testid={`pod-evidence-${shipment.id}`}
            value={evidenceRef}
            onChange={(event) => setEvidenceRef(event.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || receiverName.trim() === "" || evidenceRef.trim() === ""}
            data-testid={`pod-shipment-${shipment.id}`}
            onClick={() => onPod(receiverName.trim(), evidenceRef.trim())}
          >
            Xác nhận đã giao
          </Button>
        </>
      )}
      <input
        className={inputClass}
        placeholder="Lý do"
        data-testid={`shipment-reason-${shipment.id}`}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {awaitingDecision ? (
        <span className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || reason.trim() === ""}
            data-testid={`reship-shipment-${shipment.id}`}
            onClick={() => onDecision("reship", reason.trim())}
          >
            Giao lại
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || reason.trim() === ""}
            data-testid={`return-stock-shipment-${shipment.id}`}
            onClick={() => onDecision("return_to_stock", reason.trim())}
          >
            Nhập lại kho
          </Button>
        </span>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || reason.trim() === ""}
          data-testid={`fail-shipment-${shipment.id}`}
          onClick={() => onFail(reason.trim())}
        >
          Giao thất bại
        </Button>
      )}
    </div>
  );
}

interface ReturnQcActionsProps {
  ret: OrderReturn;
  disabled: boolean;
  onQc: (outcome: "pass" | "fail", disposition?: ReturnDisposition) => void;
}

function ReturnQcActions({ ret, disabled, onQc }: ReturnQcActionsProps) {
  const [disposition, setDisposition] = useState<ReturnDisposition>("scrap");
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        data-testid={`qc-pass-return-${ret.id}`}
        onClick={() => onQc("pass")}
      >
        QC đạt
      </Button>
      <select
        className={inputClass}
        data-testid={`qc-disposition-${ret.id}`}
        value={disposition}
        onChange={(event) => setDisposition(event.target.value as ReturnDisposition)}
      >
        <option value="scrap">Hủy bỏ</option>
        <option value="repair">Sửa chữa</option>
      </select>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        data-testid={`qc-fail-return-${ret.id}`}
        onClick={() => onQc("fail", disposition)}
      >
        QC không đạt
      </Button>
    </span>
  );
}

function CollectionForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (amount: number, kind: CollectionKind) => void;
}) {
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<CollectionKind>("deposit");
  const parsed = Number(amount);
  return (
    <form
      className={formClass}
      data-testid="create-collection-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (Number.isInteger(parsed) && parsed > 0) onSubmit(parsed, kind);
      }}
    >
      <h3 className="font-medium text-slate-900">Thu tiền cho đơn đang chọn</h3>
      <label className="block text-sm">
        <span className="text-slate-700">Số tiền (đ)</span>
        <input
          className={`${inputClass} w-full`}
          type="number"
          min="1"
          step="1"
          data-testid="collection-amount"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Loại</span>
        <select
          className={`${inputClass} w-full`}
          data-testid="collection-kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as CollectionKind)}
        >
          <option value="deposit">Đặt cọc</option>
          <option value="collection">Thu tiền</option>
        </select>
      </label>
      <Button
        type="submit"
        size="sm"
        disabled={disabled || !Number.isInteger(parsed) || parsed <= 0}
        data-testid="create-collection"
      >
        Thu tiền
      </Button>
    </form>
  );
}

function RefundForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (amount: number, reason: string) => void;
}) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const parsed = Number(amount);
  return (
    <form
      className={formClass}
      data-testid="create-refund-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (Number.isInteger(parsed) && parsed > 0 && reason.trim() !== "") {
          onSubmit(parsed, reason.trim());
        }
      }}
    >
      <h3 className="font-medium text-slate-900">Yêu cầu hoàn tiền cho đơn đang chọn</h3>
      <label className="block text-sm">
        <span className="text-slate-700">Số tiền (đ)</span>
        <input
          className={`${inputClass} w-full`}
          type="number"
          min="1"
          step="1"
          data-testid="refund-amount"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Lý do</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="refund-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        size="sm"
        disabled={disabled || !Number.isInteger(parsed) || parsed <= 0 || reason.trim() === ""}
        data-testid="create-refund"
      >
        Yêu cầu hoàn tiền
      </Button>
    </form>
  );
}
