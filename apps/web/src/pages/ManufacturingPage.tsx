import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  allocateWorkOrder,
  cancelWorkOrder,
  completeWorkOrder,
  createMachine,
  createWorkOrder,
  getSerial,
  getWorkOrder,
  listItems,
  listMachines,
  listOrgUnits,
  listWorkOrders,
  machineFailure,
  machineRepair,
  materialEvents,
  moveWorkOrder,
  planProduction,
  produceWorkOrder,
  scheduleWorkOrder,
  startWorkOrder,
  type Machine,
  type MaterialEventKind,
  type WorkOrder,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import { canWriteProduction, selectedRole, useAuthMe, useCsrfToken } from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";
import { useOnlineStatus } from "../pwa/OfflinePanel.js";

export const machineStatusLabel: Record<Machine["status"], string> = {
  active: "Đang hoạt động",
  failed: "Hỏng",
  maintenance: "Bảo trì",
};

export const workOrderStatusLabel: Record<WorkOrder["status"], string> = {
  planned: "Đã lên kế hoạch",
  scheduled: "Đã xếp lịch",
  running: "Đang sản xuất",
  paused: "Tạm dừng",
  completed: "Hoàn thành",
  cancelled: "Đã hủy",
};

const inputClass = "mt-1 rounded-md border border-slate-300 px-2 py-1";
const tableClass =
  "mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm";
const thClass = "border-b border-slate-200 px-4 py-2";
const tdClass = "px-4 py-2";
const formClass = "mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "lỗi không xác định.";
}

export default function ManufacturingPage() {
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const role = selectedRole(me);
  const canWrite = canWriteProduction(me);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8" data-testid="manufacturing-page">
      <h1 className="text-2xl font-bold text-slate-900">Sản xuất</h1>
      <p className="mt-1 text-sm text-slate-600">
        Máy sản xuất, lệnh sản xuất theo định mức (BOM), cấp phát vật tư theo lô và truy xuất số
        seri của tổ chức đang chọn.
      </p>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem sản xuất.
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
                {!canWrite && " — chỉ xem, không được lập kế hoạch hay vận hành lệnh sản xuất."}
              </p>
              <ProductionSection tenantId={tenantId} canWrite={canWrite} />
              <SerialLookupSection tenantId={tenantId} />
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

function ProductionSection({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const [selectedWorkOrderId, setSelectedWorkOrderId] = useState<string | null>(null);

  const machinesQuery = useQuery({
    queryKey: ["machines", tenantId],
    queryFn: () => listMachines("", tenantId),
    retry: false,
  });
  const workOrdersQuery = useQuery({
    queryKey: ["work-orders", tenantId],
    queryFn: () => listWorkOrders("", tenantId),
    retry: false,
  });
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
  const detailQuery = useQuery({
    queryKey: ["work-orders", tenantId, selectedWorkOrderId],
    queryFn: () => getWorkOrder("", tenantId, selectedWorkOrderId!),
    enabled: selectedWorkOrderId !== null,
    retry: false,
  });

  const machines = machinesQuery.data ?? [];
  const workOrders = workOrdersQuery.data ?? [];
  const selected =
    detailQuery.data ?? workOrders.find((wo) => wo.id === selectedWorkOrderId) ?? null;

  const itemLabel = (itemId: string): string => {
    const item = items.find((i) => i.id === itemId);
    return item ? `${item.name} (${item.code})` : itemId;
  };
  const machineLabel = (machineId: string | null): string => {
    if (!machineId) return "—";
    const machine = machines.find((m) => m.id === machineId);
    return machine ? `${machine.code} — ${machine.name}` : machineId;
  };
  const workOrderCode = (workOrderId: string | null): string => {
    if (!workOrderId) return "—";
    return workOrders.find((wo) => wo.id === workOrderId)?.code ?? workOrderId;
  };

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["machines", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["work-orders", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["stock-lots", tenantId] });
  };
  // networkMode "always" on every write (see PurchasingPage): without it
  // TanStack pauses the mutation while offline and it never runs.
  const writeOptions = <T,>(mutationFn: (input: T) => Promise<unknown>) => ({
    networkMode: "always" as const,
    mutationFn,
    onSuccess: refresh,
  });

  const createMachineMutation = useMutation(
    writeOptions((input: { code: string; name: string }) =>
      createMachine("", tenantId, input, csrf!),
    ),
  );
  const repairMutation = useMutation(
    writeOptions((machineId: string) => machineRepair("", tenantId, machineId, csrf!)),
  );
  const failureMutation = useMutation(
    writeOptions((input: { machineId: string; reason: string }) =>
      machineFailure("", tenantId, input.machineId, { reason: input.reason }, csrf!),
    ),
  );
  const planMutation = useMutation(
    writeOptions((input: { warehouseId: string; maxWorkOrderQty?: number }) =>
      planProduction("", tenantId, input, csrf!),
    ),
  );
  const createWorkOrderMutation = useMutation(
    writeOptions((input: { itemId: string; warehouseId: string; qtyPlanned: number }) =>
      createWorkOrder("", tenantId, input, csrf!),
    ),
  );
  const scheduleMutation = useMutation(
    writeOptions(
      (input: { id: string; machineId: string; scheduledStart: string; scheduledEnd: string }) =>
        scheduleWorkOrder("", tenantId, input.id, input, csrf!),
    ),
  );
  const startMutation = useMutation(
    writeOptions((id: string) => startWorkOrder("", tenantId, id, csrf!)),
  );
  const allocateMutation = useMutation(
    writeOptions((id: string) => allocateWorkOrder("", tenantId, id, csrf!)),
  );
  const materialMutation = useMutation(
    writeOptions(
      (input: {
        id: string;
        allocationId: string;
        kind: MaterialEventKind;
        qty: number;
        reason?: string;
      }) =>
        materialEvents(
          "",
          tenantId,
          input.id,
          {
            lines: [
              {
                allocationId: input.allocationId,
                kind: input.kind,
                qty: input.qty,
                ...(input.reason ? { reason: input.reason } : {}),
              },
            ],
          },
          csrf!,
        ),
    ),
  );
  const produceMutation = useMutation(
    writeOptions((input: { id: string; qty: number }) =>
      produceWorkOrder("", tenantId, input.id, { qty: input.qty }, csrf!),
    ),
  );
  const completeMutation = useMutation(
    writeOptions((id: string) => completeWorkOrder("", tenantId, id, csrf!)),
  );
  const moveMutation = useMutation(
    writeOptions((input: { id: string; machineId: string }) =>
      moveWorkOrder("", tenantId, input.id, { machineId: input.machineId }, csrf!),
    ),
  );
  const cancelMutation = useMutation(
    writeOptions((input: { id: string; reason: string }) =>
      cancelWorkOrder("", tenantId, input.id, { reason: input.reason }, csrf!),
    ),
  );

  const writeDisabled = (online && !csrf) || !canWrite;
  const actionError = [
    scheduleMutation,
    startMutation,
    allocateMutation,
    materialMutation,
    produceMutation,
    completeMutation,
    moveMutation,
    cancelMutation,
    failureMutation,
  ].find((m) => m.isError)?.error;

  return (
    <>
      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Máy sản xuất</h2>
        {machinesQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải máy sản xuất…</p>
        ) : machinesQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được máy sản xuất.</p>
        ) : (
          <table className={tableClass} data-testid="machines-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Mã máy</th>
                <th className={thClass}>Tên máy</th>
                <th className={thClass}>Trạng thái</th>
                <th className={thClass}>Lệnh đang chạy</th>
                {canWrite && <th className={thClass}>Thao tác</th>}
              </tr>
            </thead>
            <tbody>
              {machines.length === 0 ? (
                <tr>
                  <td className={tdClass} colSpan={5}>
                    Chưa có máy sản xuất nào.
                  </td>
                </tr>
              ) : (
                machines.map((machine) => (
                  <tr
                    key={machine.id}
                    className="border-b border-slate-100 last:border-0"
                    data-testid={`machine-row-${machine.id}`}
                  >
                    <td className={`${tdClass} font-medium`}>{machine.code}</td>
                    <td className={tdClass}>{machine.name}</td>
                    <td className={tdClass}>{machineStatusLabel[machine.status]}</td>
                    <td className={tdClass}>{workOrderCode(machine.currentWorkOrderId)}</td>
                    {canWrite && (
                      <td className={tdClass}>
                        {machine.status !== "active" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={writeDisabled || repairMutation.isPending}
                            data-testid={`repair-machine-${machine.id}`}
                            onClick={() => repairMutation.mutate(machine.id)}
                          >
                            Đã sửa xong
                          </Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
        {repairMutation.isError && (
          <p className="mt-2 text-sm text-red-800">
            Không ghi nhận sửa máy được: {errorText(repairMutation.error)}
          </p>
        )}

        {canWrite && (
          <form
            className={formClass}
            data-testid="create-machine-form"
            onSubmit={(event) => {
              event.preventDefault();
              const formData = new FormData(event.currentTarget);
              const code = String(formData.get("code") ?? "").trim();
              const name = String(formData.get("name") ?? "").trim();
              if (code && name) createMachineMutation.mutate({ code, name });
            }}
          >
            <h3 className="font-medium text-slate-900">Thêm máy sản xuất</h3>
            <div className="flex flex-wrap items-end gap-2">
              <label className="block text-sm">
                <span className="text-slate-700">Mã máy</span>
                <input
                  name="code"
                  required
                  className={`${inputClass} block w-32`}
                  data-testid="machine-code"
                />
              </label>
              <label className="block text-sm">
                <span className="text-slate-700">Tên máy</span>
                <input
                  name="name"
                  required
                  className={`${inputClass} block w-56`}
                  data-testid="machine-name"
                />
              </label>
              <Button
                type="submit"
                size="sm"
                disabled={writeDisabled || createMachineMutation.isPending}
              >
                Thêm máy
              </Button>
            </div>
            {createMachineMutation.isError && (
              <p className="text-sm text-red-800">
                Không thêm được máy: {errorText(createMachineMutation.error)}
              </p>
            )}
          </form>
        )}
      </section>

      {canWrite && (
        <section className="mt-8">
          <h2 className="text-lg font-medium text-slate-900">Lập kế hoạch sản xuất</h2>
          <form
            className={formClass}
            data-testid="plan-production-form"
            onSubmit={(event) => {
              event.preventDefault();
              const formData = new FormData(event.currentTarget);
              const warehouseId = String(formData.get("warehouseId") ?? "");
              const maxRaw = String(formData.get("maxWorkOrderQty") ?? "").trim();
              if (!warehouseId) return;
              planMutation.mutate({
                warehouseId,
                ...(maxRaw ? { maxWorkOrderQty: Number(maxRaw) } : {}),
              });
            }}
          >
            <p className="text-sm text-slate-600">
              Tạo lệnh sản xuất từ nhu cầu đơn hàng đã xác nhận (đã trừ tồn thành phẩm đã giữ chỗ),
              chốt phiên bản định mức tại thời điểm tạo lệnh.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="block text-sm">
                <span className="text-slate-700">Kho</span>
                <select
                  name="warehouseId"
                  required
                  className={`${inputClass} block`}
                  data-testid="plan-warehouse"
                >
                  <option value="">— Chọn kho —</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.code})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                <span className="text-slate-700">
                  Số lượng tối đa mỗi lệnh (để trống nếu không chia)
                </span>
                <input
                  type="number"
                  name="maxWorkOrderQty"
                  min={1}
                  className={`${inputClass} block w-32`}
                  data-testid="plan-max-qty"
                />
              </label>
              <Button
                type="submit"
                size="sm"
                disabled={writeDisabled || planMutation.isPending}
                data-testid="plan-production"
              >
                Lập kế hoạch từ nhu cầu
              </Button>
            </div>
            {planMutation.isSuccess && (
              <p className="text-sm text-green-800">
                Đã lập kế hoạch sản xuất
                {planMutation.data &&
                typeof planMutation.data === "object" &&
                "created" in planMutation.data &&
                Array.isArray((planMutation.data as { created: unknown }).created)
                  ? `: tạo ${(planMutation.data as { created: unknown[] }).created.length} lệnh sản xuất.`
                  : "."}
              </p>
            )}
            {planMutation.isError && (
              <p className="text-sm text-red-800">
                Không lập được kế hoạch: {errorText(planMutation.error)}
              </p>
            )}
          </form>

          <form
            className={formClass}
            data-testid="create-work-order-form"
            onSubmit={(event) => {
              event.preventDefault();
              const formData = new FormData(event.currentTarget);
              const itemId = String(formData.get("itemId") ?? "");
              const warehouseId = String(formData.get("warehouseId") ?? "");
              const qtyPlanned = Number(formData.get("qtyPlanned"));
              if (itemId && warehouseId && qtyPlanned > 0) {
                createWorkOrderMutation.mutate({ itemId, warehouseId, qtyPlanned });
              }
            }}
          >
            <h3 className="font-medium text-slate-900">Tạo lệnh sản xuất thủ công</h3>
            <div className="flex flex-wrap items-end gap-2">
              <label className="block text-sm">
                <span className="text-slate-700">Thành phẩm</span>
                <select
                  name="itemId"
                  required
                  className={`${inputClass} block`}
                  data-testid="wo-item"
                >
                  <option value="">— Chọn thành phẩm —</option>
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
                  name="qtyPlanned"
                  min={1}
                  defaultValue={1}
                  required
                  className={`${inputClass} block w-24`}
                  data-testid="wo-qty"
                />
              </label>
              <label className="block text-sm">
                <span className="text-slate-700">Kho</span>
                <select
                  name="warehouseId"
                  required
                  className={`${inputClass} block`}
                  data-testid="wo-warehouse"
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
                disabled={writeDisabled || createWorkOrderMutation.isPending}
              >
                Tạo lệnh sản xuất
              </Button>
            </div>
            {createWorkOrderMutation.isError && (
              <p className="text-sm text-red-800">
                Không tạo được lệnh sản xuất: {errorText(createWorkOrderMutation.error)}
              </p>
            )}
          </form>
        </section>
      )}

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Lệnh sản xuất</h2>
        {workOrdersQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải lệnh sản xuất…</p>
        ) : workOrdersQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được lệnh sản xuất.</p>
        ) : (
          <table className={tableClass} data-testid="work-orders-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Mã lệnh</th>
                <th className={thClass}>Thành phẩm</th>
                <th className={thClass}>Kế hoạch / Đã sản xuất / Đã hủy</th>
                <th className={thClass}>Định mức</th>
                <th className={thClass}>Trạng thái</th>
                <th className={thClass}>Máy</th>
              </tr>
            </thead>
            <tbody>
              {workOrders.length === 0 ? (
                <tr>
                  <td className={tdClass} colSpan={6}>
                    Chưa có lệnh sản xuất nào.
                  </td>
                </tr>
              ) : (
                workOrders.map((wo) => (
                  <tr
                    key={wo.id}
                    className="border-b border-slate-100 last:border-0"
                    data-testid={`work-order-row-${wo.id}`}
                  >
                    <td className={`${tdClass} font-medium`}>
                      <button
                        type="button"
                        className="text-slate-900 underline"
                        data-testid={`work-order-link-${wo.id}`}
                        onClick={() => setSelectedWorkOrderId(wo.id)}
                      >
                        {wo.code}
                      </button>
                    </td>
                    <td className={tdClass}>{itemLabel(wo.itemId)}</td>
                    <td className={tdClass}>
                      {wo.qtyPlanned} / {wo.qtyProduced} / {wo.qtyCancelled}
                    </td>
                    <td className={tdClass}>BOM v{wo.bomVersion}</td>
                    <td className={tdClass}>{workOrderStatusLabel[wo.status]}</td>
                    <td className={tdClass}>{machineLabel(wo.machineId)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {selected && (
          <div
            className="mt-4 rounded-md border border-slate-200 bg-white p-4"
            data-testid="work-order-detail"
          >
            <h3 className="font-medium text-slate-900">
              {selected.code} — {itemLabel(selected.itemId)} (
              {workOrderStatusLabel[selected.status]})
            </h3>
            <p className="mt-1 text-sm text-slate-600">
              Kế hoạch {selected.qtyPlanned}, đã sản xuất {selected.qtyProduced}, đã hủy{" "}
              {selected.qtyCancelled}; định mức BOM v{selected.bomVersion}; máy{" "}
              {machineLabel(selected.machineId)}
              {selected.scheduledStart &&
                `; lịch ${new Date(selected.scheduledStart).toLocaleString("vi-VN")} – ${
                  selected.scheduledEnd
                    ? new Date(selected.scheduledEnd).toLocaleString("vi-VN")
                    : "…"
                }`}
              .
            </p>

            <h4 className="mt-4 font-medium text-slate-900">Vật tư theo định mức</h4>
            {(selected.materials ?? []).length === 0 ? (
              <p className="mt-1 text-sm text-slate-600">Chưa có vật tư.</p>
            ) : (
              <table className={tableClass} data-testid="work-order-materials-table">
                <thead>
                  <tr className="bg-slate-100">
                    <th className={thClass}>Vật tư</th>
                    <th className={thClass}>Định mức / sản phẩm</th>
                    <th className={thClass}>Cần dùng</th>
                    <th className={thClass}>Đơn vị</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.materials.map((material) => (
                    <tr
                      key={material.componentItemId}
                      className="border-b border-slate-100 last:border-0"
                    >
                      <td className={tdClass}>{itemLabel(material.componentItemId)}</td>
                      <td className={tdClass}>{material.qtyPerUnit}</td>
                      <td className={tdClass}>{material.qtyRequired}</td>
                      <td className={tdClass}>{material.uom}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <h4 className="mt-4 font-medium text-slate-900">Cấp phát theo lô</h4>
            {(selected.allocations ?? []).length === 0 ? (
              <p className="mt-1 text-sm text-slate-600">Chưa cấp phát lô vật tư nào.</p>
            ) : (
              <table className={tableClass} data-testid="work-order-allocations-table">
                <thead>
                  <tr className="bg-slate-100">
                    <th className={thClass}>Vật tư</th>
                    <th className={thClass}>Lô</th>
                    <th className={thClass}>Đã cấp</th>
                    <th className={thClass}>Đã dùng</th>
                    <th className={thClass}>Đã trả</th>
                    <th className={thClass}>Phế phẩm</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.allocations.map((allocation) => (
                    <tr key={allocation.id} className="border-b border-slate-100 last:border-0">
                      <td className={tdClass}>{itemLabel(allocation.itemId)}</td>
                      <td className={tdClass}>{allocation.lotCode}</td>
                      <td className={tdClass}>{allocation.qtyAllocated}</td>
                      <td className={tdClass}>{allocation.qtyConsumed}</td>
                      <td className={tdClass}>{allocation.qtyReturned}</td>
                      <td className={tdClass}>{allocation.qtyScrapped}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {canWrite && selected.status !== "completed" && selected.status !== "cancelled" && (
              <div className="mt-4 space-y-3" key={`${selected.id}-${selected.status}`}>
                {(selected.status === "planned" || selected.status === "scheduled") && (
                  <form
                    className="flex flex-wrap items-end gap-2"
                    data-testid="schedule-work-order-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const formData = new FormData(event.currentTarget);
                      const machineId = String(formData.get("machineId") ?? "");
                      const start = String(formData.get("scheduledStart") ?? "");
                      const end = String(formData.get("scheduledEnd") ?? "");
                      if (machineId && start && end) {
                        scheduleMutation.mutate({
                          id: selected.id,
                          machineId,
                          scheduledStart: new Date(start).toISOString(),
                          scheduledEnd: new Date(end).toISOString(),
                        });
                      }
                    }}
                  >
                    <label className="block text-sm">
                      <span className="text-slate-700">Máy</span>
                      <select
                        name="machineId"
                        required
                        className={`${inputClass} block`}
                        data-testid="schedule-machine"
                      >
                        <option value="">— Chọn máy —</option>
                        {machines.map((machine) => (
                          <option key={machine.id} value={machine.id}>
                            {machine.code} — {machine.name} ({machineStatusLabel[machine.status]})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-sm">
                      <span className="text-slate-700">Bắt đầu</span>
                      <input
                        type="datetime-local"
                        name="scheduledStart"
                        required
                        className={`${inputClass} block`}
                        data-testid="schedule-start"
                      />
                    </label>
                    <label className="block text-sm">
                      <span className="text-slate-700">Kết thúc</span>
                      <input
                        type="datetime-local"
                        name="scheduledEnd"
                        required
                        className={`${inputClass} block`}
                        data-testid="schedule-end"
                      />
                    </label>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={writeDisabled || scheduleMutation.isPending}
                    >
                      Xếp lịch
                    </Button>
                  </form>
                )}

                <div className="flex flex-wrap gap-2">
                  {(selected.status === "scheduled" || selected.status === "paused") && (
                    <Button
                      size="sm"
                      disabled={writeDisabled || startMutation.isPending}
                      data-testid="start-work-order"
                      onClick={() => startMutation.mutate(selected.id)}
                    >
                      {selected.status === "paused" ? "Tiếp tục sản xuất" : "Bắt đầu sản xuất"}
                    </Button>
                  )}
                  {selected.status !== "paused" && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={writeDisabled || allocateMutation.isPending}
                      data-testid="allocate-work-order"
                      onClick={() => allocateMutation.mutate(selected.id)}
                    >
                      Cấp phát vật tư theo lô
                    </Button>
                  )}
                  {(selected.status === "running" || selected.status === "paused") && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={writeDisabled || completeMutation.isPending}
                      data-testid="complete-work-order"
                      onClick={() => completeMutation.mutate(selected.id)}
                    >
                      Hoàn thành lệnh
                    </Button>
                  )}
                </div>

                {selected.status === "running" && (
                  <form
                    className="flex flex-wrap items-end gap-2"
                    data-testid="produce-work-order-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const qty = Number(new FormData(event.currentTarget).get("qty"));
                      if (qty > 0) produceMutation.mutate({ id: selected.id, qty });
                    }}
                  >
                    <label className="block text-sm">
                      <span className="text-slate-700">Số lượng sản xuất thêm</span>
                      <input
                        type="number"
                        name="qty"
                        min={1}
                        defaultValue={1}
                        required
                        className={`${inputClass} block w-28`}
                        data-testid="produce-qty"
                      />
                    </label>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={writeDisabled || produceMutation.isPending}
                    >
                      Ghi nhận sản xuất
                    </Button>
                  </form>
                )}

                {(selected.status === "running" || selected.status === "paused") &&
                  (selected.allocations ?? []).length > 0 && (
                    <form
                      className="flex flex-wrap items-end gap-2"
                      data-testid="material-event-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const formData = new FormData(event.currentTarget);
                        const allocationId = String(formData.get("allocationId") ?? "");
                        const kind = String(formData.get("kind") ?? "consume") as MaterialEventKind;
                        const qty = Number(formData.get("qty"));
                        const reason = String(formData.get("reason") ?? "").trim();
                        if (allocationId && qty > 0) {
                          materialMutation.mutate({
                            id: selected.id,
                            allocationId,
                            kind,
                            qty,
                            ...(reason ? { reason } : {}),
                          });
                        }
                      }}
                    >
                      <label className="block text-sm">
                        <span className="text-slate-700">Lô đã cấp</span>
                        <select
                          name="allocationId"
                          required
                          className={`${inputClass} block`}
                          data-testid="material-allocation"
                        >
                          <option value="">— Chọn lô —</option>
                          {selected.allocations.map((allocation) => (
                            <option key={allocation.id} value={allocation.id}>
                              {itemLabel(allocation.itemId)} — lô {allocation.lotCode}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block text-sm">
                        <span className="text-slate-700">Loại</span>
                        <select
                          name="kind"
                          className={`${inputClass} block`}
                          data-testid="material-kind"
                        >
                          <option value="consume">Tiêu hao</option>
                          <option value="return">Trả lại kho</option>
                          <option value="scrap">Phế phẩm</option>
                        </select>
                      </label>
                      <label className="block text-sm">
                        <span className="text-slate-700">Số lượng</span>
                        <input
                          type="number"
                          name="qty"
                          min={1}
                          defaultValue={1}
                          required
                          className={`${inputClass} block w-24`}
                          data-testid="material-qty"
                        />
                      </label>
                      <label className="block text-sm">
                        <span className="text-slate-700">Lý do (bắt buộc với phế phẩm)</span>
                        <input
                          name="reason"
                          className={`${inputClass} block w-48`}
                          data-testid="material-reason"
                        />
                      </label>
                      <Button
                        type="submit"
                        size="sm"
                        variant="outline"
                        disabled={writeDisabled || materialMutation.isPending}
                      >
                        Ghi nhận vật tư
                      </Button>
                    </form>
                  )}

                {(selected.status === "scheduled" ||
                  selected.status === "running" ||
                  selected.status === "paused") && (
                  <form
                    className="flex flex-wrap items-end gap-2"
                    data-testid="move-work-order-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const machineId = String(
                        new FormData(event.currentTarget).get("machineId") ?? "",
                      );
                      if (machineId) moveMutation.mutate({ id: selected.id, machineId });
                    }}
                  >
                    <label className="block text-sm">
                      <span className="text-slate-700">Chuyển sang máy</span>
                      <select
                        name="machineId"
                        required
                        className={`${inputClass} block`}
                        data-testid="move-machine"
                      >
                        <option value="">— Chọn máy —</option>
                        {machines
                          .filter((machine) => machine.id !== selected.machineId)
                          .map((machine) => (
                            <option key={machine.id} value={machine.id}>
                              {machine.code} — {machine.name} ({machineStatusLabel[machine.status]})
                            </option>
                          ))}
                      </select>
                    </label>
                    <Button
                      type="submit"
                      size="sm"
                      variant="outline"
                      disabled={writeDisabled || moveMutation.isPending}
                    >
                      Chuyển máy
                    </Button>
                  </form>
                )}

                {selected.status === "running" && selected.machineId && (
                  <form
                    className="flex flex-wrap items-end gap-2"
                    data-testid="machine-failure-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const reason = String(
                        new FormData(event.currentTarget).get("reason") ?? "",
                      ).trim();
                      if (reason && selected.machineId) {
                        failureMutation.mutate({ machineId: selected.machineId, reason });
                      }
                    }}
                  >
                    <label className="block text-sm">
                      <span className="text-slate-700">Lý do máy hỏng (lệnh sẽ tạm dừng)</span>
                      <input
                        name="reason"
                        required
                        className={`${inputClass} block w-64`}
                        data-testid="failure-reason"
                      />
                    </label>
                    <Button
                      type="submit"
                      size="sm"
                      variant="outline"
                      disabled={writeDisabled || failureMutation.isPending}
                    >
                      Báo máy hỏng
                    </Button>
                  </form>
                )}

                <form
                  className="flex flex-wrap items-end gap-2"
                  data-testid="cancel-work-order-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const reason = String(
                      new FormData(event.currentTarget).get("reason") ?? "",
                    ).trim();
                    if (reason) cancelMutation.mutate({ id: selected.id, reason });
                  }}
                >
                  <label className="block text-sm">
                    <span className="text-slate-700">Lý do hủy phần chưa sản xuất</span>
                    <input
                      name="reason"
                      required
                      className={`${inputClass} block w-64`}
                      data-testid="cancel-reason"
                    />
                  </label>
                  <Button
                    type="submit"
                    size="sm"
                    variant="outline"
                    disabled={writeDisabled || cancelMutation.isPending}
                  >
                    Hủy lệnh
                  </Button>
                </form>

                {actionError !== undefined && (
                  <p className="text-sm text-red-800">
                    Thao tác không thành công: {errorText(actionError)}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </>
  );
}

function SerialLookupSection({ tenantId }: { tenantId: string }) {
  const [serial, setSerial] = useState("");
  const [submittedSerial, setSubmittedSerial] = useState("");
  const { data: items = [] } = useQuery({
    queryKey: ["items", tenantId],
    queryFn: () => listItems("", tenantId),
    retry: false,
  });
  const serialQuery = useQuery({
    queryKey: ["serial", tenantId, submittedSerial],
    queryFn: () => getSerial("", tenantId, submittedSerial),
    enabled: submittedSerial.length > 0,
    retry: false,
  });
  const itemLabel = (itemId: string): string => {
    const item = items.find((i) => i.id === itemId);
    return item ? `${item.name} (${item.code})` : itemId;
  };

  return (
    <section className="mt-8">
      <h2 className="text-lg font-medium text-slate-900">Truy xuất số seri</h2>
      <form
        className={formClass}
        data-testid="serial-lookup"
        onSubmit={(event) => {
          event.preventDefault();
          setSubmittedSerial(serial.trim());
        }}
      >
        <div className="flex flex-wrap items-end gap-2">
          <label className="block text-sm">
            <span className="text-slate-700">Số seri</span>
            <input
              value={serial}
              onChange={(event) => setSerial(event.target.value)}
              required
              className={`${inputClass} block w-64`}
              data-testid="serial-input"
            />
          </label>
          <Button type="submit" size="sm" disabled={serialQuery.isFetching}>
            Tra cứu seri
          </Button>
        </div>
        {submittedSerial && serialQuery.isPending ? (
          <p className="text-sm text-slate-600">Đang tra cứu…</p>
        ) : submittedSerial && serialQuery.isError ? (
          <p className="text-sm text-red-800">
            Không tìm thấy số seri: {errorText(serialQuery.error)}
          </p>
        ) : serialQuery.data ? (
          <div data-testid="serial-result">
            <p className="text-sm text-slate-700">
              Seri <span className="font-medium">{serialQuery.data.serial}</span> —{" "}
              {itemLabel(serialQuery.data.itemId)}, lệnh {serialQuery.data.workOrderCode}, sản xuất
              lúc {new Date(serialQuery.data.producedAt).toLocaleString("vi-VN")}.
            </p>
            {serialQuery.data.consumedLots.length === 0 ? (
              <p className="mt-1 text-sm text-slate-600">Không ghi nhận lô vật tư đã dùng.</p>
            ) : (
              <table className={tableClass} data-testid="serial-lots-table">
                <thead>
                  <tr className="bg-slate-100">
                    <th className={thClass}>Vật tư đã dùng</th>
                    <th className={thClass}>Lô</th>
                    <th className={thClass}>Số lượng</th>
                  </tr>
                </thead>
                <tbody>
                  {serialQuery.data.consumedLots.map((lot) => (
                    <tr
                      key={`${lot.itemId}-${lot.lotId}`}
                      className="border-b border-slate-100 last:border-0"
                    >
                      <td className={tdClass}>{itemLabel(lot.itemId)}</td>
                      <td className={tdClass}>{lot.lotCode}</td>
                      <td className={tdClass}>{lot.qty}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ) : null}
      </form>
    </section>
  );
}
