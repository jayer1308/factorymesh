import { useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ApiClientError,
  closeMaintenanceTicket,
  createThresholdRule,
  getTelemetryDeviceState,
  getTelemetryStats,
  listMaintenanceTickets,
  listTelemetryDevices,
  listTelemetryQuarantine,
  listTelemetryReadings,
  listThresholdRules,
  registerTelemetryDevice,
  resolveMaintenanceTicket,
  type MaintenanceTicket,
  type MaintenanceTicketStatus,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import { canManageTelemetry, selectedRole, useAuthMe, useCsrfToken } from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";
import { useOnlineStatus } from "../pwa/OfflinePanel.js";

export const deviceStatusLabel: Record<string, string> = {
  running: "Đang chạy",
  stopped: "Đang dừng",
};

export const ticketStatusLabel: Record<string, string> = {
  open: "Đang mở",
  resolved: "Đã xử lý",
  closed: "Đã đóng",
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

export default function TelemetryPage() {
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const role = selectedRole(me);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8" data-testid="telemetry-page">
      <h1 className="text-2xl font-bold text-slate-900">IoT &amp; bảo trì</h1>
      <p className="mt-1 text-sm text-slate-600">
        Thiết bị mô phỏng gửi dữ liệu máy (chạy/dừng, nhiệt độ, bộ đếm sản lượng) qua MQTT; hệ thống
        khử trùng lặp, cách ly bản tin không hợp lệ và tự tạo phiếu bảo trì khi nhiệt độ vượt ngưỡng
        của tổ chức đang chọn.
      </p>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem IoT &amp; bảo trì.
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
              <TelemetrySection tenantId={tenantId} canManage={canManageTelemetry(me)} />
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

interface TelemetrySectionProps {
  tenantId: string;
  canManage: boolean;
}

function TelemetrySection({ tenantId, canManage }: TelemetrySectionProps) {
  const csrf = useCsrf();
  const online = useOnlineStatus();
  const queryClient = useQueryClient();
  const [ticketFilter, setTicketFilter] = useState<"" | MaintenanceTicketStatus>("");
  const [readingsDeviceId, setReadingsDeviceId] = useState("");

  const statsQuery = useQuery({
    queryKey: ["telemetry-stats", tenantId],
    queryFn: () => getTelemetryStats("", tenantId),
    retry: false,
  });
  const devicesQuery = useQuery({
    queryKey: ["telemetry-devices", tenantId],
    queryFn: () => listTelemetryDevices("", tenantId),
    retry: false,
  });
  const devices = devicesQuery.data ?? [];
  // Current state per device; 404 NO_STATE just means "chưa có dữ liệu".
  const stateQueries = useQueries({
    queries: devices.map((device) => ({
      queryKey: ["telemetry-device-state", tenantId, device.deviceId],
      queryFn: () => getTelemetryDeviceState("", tenantId, device.deviceId),
      retry: false,
    })),
  });
  const readingsQuery = useQuery({
    queryKey: ["telemetry-readings", tenantId, readingsDeviceId],
    queryFn: () => listTelemetryReadings("", tenantId, readingsDeviceId, 20),
    enabled: readingsDeviceId !== "",
    retry: false,
  });
  const rulesQuery = useQuery({
    queryKey: ["threshold-rules", tenantId],
    queryFn: () => listThresholdRules("", tenantId),
    retry: false,
  });
  const ticketsQuery = useQuery({
    queryKey: ["maintenance-tickets", tenantId, ticketFilter],
    queryFn: () => listMaintenanceTickets("", tenantId, ticketFilter || undefined),
    retry: false,
  });
  const quarantineQuery = useQuery({
    queryKey: ["telemetry-quarantine", tenantId],
    queryFn: () => listTelemetryQuarantine("", tenantId, 50),
    retry: false,
  });

  const rules = rulesQuery.data ?? [];
  const tickets = ticketsQuery.data ?? [];
  const quarantine = quarantineQuery.data ?? [];
  const readings = readingsQuery.data ?? [];

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["telemetry-stats", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["telemetry-devices", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["telemetry-device-state", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["telemetry-readings", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["telemetry-quarantine", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["threshold-rules", tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["maintenance-tickets", tenantId] });
  };
  // networkMode "always" on every write (see DeliveryPage): without it
  // TanStack pauses the mutation while offline and it never runs.
  const writeOptions = <T,>(mutationFn: (input: T) => Promise<unknown>) => ({
    networkMode: "always" as const,
    mutationFn,
    onSuccess: refresh,
  });

  const deviceMutation = useMutation(
    writeOptions((input: { deviceId: string; machineCode: string; name?: string }) =>
      registerTelemetryDevice("", tenantId, input, csrf!),
    ),
  );
  const ruleMutation = useMutation(
    writeOptions(
      (input: { code: string; name?: string; threshold: number; effectiveFrom: string }) =>
        createThresholdRule(
          "",
          tenantId,
          { ...input, metric: "temperature", operator: ">" },
          csrf!,
        ),
    ),
  );
  const resolveMutation = useMutation(
    writeOptions((input: { ticketId: string; note?: string }) =>
      resolveMaintenanceTicket("", tenantId, input.ticketId, { note: input.note }, csrf!),
    ),
  );
  const closeMutation = useMutation(
    writeOptions((input: { ticketId: string; note?: string }) =>
      closeMaintenanceTicket("", tenantId, input.ticketId, { note: input.note }, csrf!),
    ),
  );

  const noCsrf = online && !csrf;
  const actionError = [deviceMutation, ruleMutation, resolveMutation, closeMutation].find(
    (m) => m.isError,
  )?.error;
  const stats = statsQuery.data;

  return (
    <>
      {actionError !== undefined && (
        <p className="mt-4 text-sm text-red-800" data-testid="telemetry-action-error">
          Không thực hiện được: {errorText(actionError)}
        </p>
      )}

      <section className="mt-8" data-testid="telemetry-stats">
        <h2 className="text-lg font-medium text-slate-900">Tổng quan thu thập dữ liệu</h2>
        {statsQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải tổng quan…</p>
        ) : statsQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được tổng quan.</p>
        ) : stats ? (
          <dl className="mt-2 grid grid-cols-2 gap-2 rounded-md border border-slate-200 bg-white p-4 text-sm sm:grid-cols-5">
            <div>
              <dt className="text-slate-600">Thiết bị</dt>
              <dd className="font-medium" data-testid="stats-devices">
                {stats.devices}
              </dd>
            </div>
            <div>
              <dt className="text-slate-600">Bản ghi</dt>
              <dd className="font-medium" data-testid="stats-readings">
                {stats.readings}
              </dd>
            </div>
            <div>
              <dt className="text-slate-600">Trùng lặp đã khử</dt>
              <dd className="font-medium" data-testid="stats-duplicates">
                {stats.duplicates}
              </dd>
            </div>
            <div>
              <dt className="text-slate-600">Cách ly</dt>
              <dd className="font-medium" data-testid="stats-quarantined">
                {stats.quarantined}
              </dd>
            </div>
            <div>
              <dt className="text-slate-600">Phiếu đang mở</dt>
              <dd className="font-medium" data-testid="stats-open-tickets">
                {stats.openTickets}
              </dd>
            </div>
          </dl>
        ) : null}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Thiết bị</h2>
        {devicesQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải thiết bị…</p>
        ) : devicesQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được thiết bị.</p>
        ) : devices.length === 0 ? (
          <p className="mt-2 text-slate-600">Chưa có thiết bị nào được đăng ký.</p>
        ) : (
          <table className={tableClass} data-testid="devices-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Thiết bị</th>
                <th className={thClass}>Máy</th>
                <th className={thClass}>Trạng thái</th>
                <th className={thClass}>Nhiệt độ</th>
                <th className={thClass}>Bộ đếm</th>
                <th className={thClass}>Lần đo cuối</th>
                <th className={thClass}>Bản ghi</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device, index) => {
                const stateQuery = stateQueries[index];
                const state = stateQuery?.data;
                const noState =
                  stateQuery?.error instanceof ApiClientError &&
                  (stateQuery.error.status === 404 || stateQuery.error.code === "NO_STATE");
                return (
                  <tr
                    key={device.deviceId}
                    className="border-b border-slate-100 last:border-0"
                    data-testid={`device-row-${device.deviceId}`}
                  >
                    <td className={`${tdClass} font-medium`}>
                      {device.deviceId}
                      {device.name && (
                        <span className="block text-xs text-slate-600">{device.name}</span>
                      )}
                    </td>
                    <td className={tdClass}>{device.machineCode}</td>
                    {state ? (
                      <>
                        <td className={tdClass}>{statusLabel(deviceStatusLabel, state.status)}</td>
                        <td className={tdClass}>{state.temperature} °C</td>
                        <td className={tdClass}>{state.counter}</td>
                        <td className={tdClass}>{formatDateTime(state.measuredAt)}</td>
                      </>
                    ) : (
                      <td className={tdClass} colSpan={4}>
                        {stateQuery?.isPending
                          ? "Đang tải trạng thái…"
                          : noState
                            ? "Chưa có dữ liệu"
                            : "Không tải được trạng thái"}
                      </td>
                    )}
                    <td className={tdClass}>
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid={`readings-device-${device.deviceId}`}
                        onClick={() =>
                          setReadingsDeviceId(
                            readingsDeviceId === device.deviceId ? "" : device.deviceId,
                          )
                        }
                      >
                        {readingsDeviceId === device.deviceId ? "Ẩn" : "Xem"}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {canManage && (
          <RegisterDeviceForm
            disabled={noCsrf || deviceMutation.isPending}
            onSubmit={(input) => deviceMutation.mutate(input)}
          />
        )}
      </section>

      {readingsDeviceId !== "" && (
        <section className="mt-8">
          <h2 className="text-lg font-medium text-slate-900">
            Bản ghi gần nhất — {readingsDeviceId}
          </h2>
          {readingsQuery.isPending ? (
            <p className="mt-2 text-slate-600">Đang tải bản ghi…</p>
          ) : readingsQuery.isError ? (
            <p className="mt-2 text-sm text-red-800">Không tải được bản ghi.</p>
          ) : readings.length === 0 ? (
            <p className="mt-2 text-slate-600">Chưa có bản ghi nào.</p>
          ) : (
            <table className={tableClass} data-testid="readings-table">
              <thead>
                <tr className="bg-slate-100">
                  <th className={thClass}>Seq</th>
                  <th className={thClass}>Trạng thái</th>
                  <th className={thClass}>Nhiệt độ</th>
                  <th className={thClass}>Bộ đếm</th>
                  <th className={thClass}>Thời điểm đo</th>
                  <th className={thClass}>Thời điểm nhận</th>
                </tr>
              </thead>
              <tbody>
                {readings.map((reading) => (
                  <tr
                    key={`${reading.deviceId}-${reading.seq}`}
                    className="border-b border-slate-100 last:border-0"
                  >
                    <td className={tdClass}>{reading.seq}</td>
                    <td className={tdClass}>{statusLabel(deviceStatusLabel, reading.status)}</td>
                    <td className={tdClass}>{reading.temperature} °C</td>
                    <td className={tdClass}>{reading.counter}</td>
                    <td className={tdClass}>{formatDateTime(reading.measuredAt)}</td>
                    <td className={tdClass}>{formatDateTime(reading.receivedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Ngưỡng cảnh báo</h2>
        {rulesQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải ngưỡng cảnh báo…</p>
        ) : rulesQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được ngưỡng cảnh báo.</p>
        ) : rules.length === 0 ? (
          <p className="mt-2 text-slate-600">Chưa có ngưỡng cảnh báo nào.</p>
        ) : (
          <table className={tableClass} data-testid="threshold-rules-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Mã</th>
                <th className={thClass}>Điều kiện</th>
                <th className={thClass}>Phiên bản</th>
                <th className={thClass}>Hiệu lực từ</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={rule.id} className="border-b border-slate-100 last:border-0">
                  <td className={`${tdClass} font-medium`}>
                    {rule.code}
                    {rule.name && <span className="block text-xs text-slate-600">{rule.name}</span>}
                  </td>
                  <td className={tdClass}>
                    Nhiệt độ {rule.operator} {rule.threshold} °C
                  </td>
                  <td className={tdClass}>v{rule.version}</td>
                  <td className={tdClass}>{formatDateTime(rule.effectiveFrom)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canManage && (
          <ThresholdRuleForm
            disabled={noCsrf || ruleMutation.isPending}
            onSubmit={(input) => ruleMutation.mutate(input)}
          />
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium text-slate-900">Phiếu bảo trì</h2>
        <label className="mt-2 block text-sm">
          <span className="text-slate-700">Trạng thái phiếu</span>
          <select
            className={`${inputClass} w-full`}
            data-testid="ticket-status-filter"
            value={ticketFilter}
            onChange={(event) =>
              setTicketFilter(event.target.value as "" | MaintenanceTicketStatus)
            }
          >
            <option value="">Tất cả</option>
            <option value="open">Đang mở</option>
            <option value="resolved">Đã xử lý</option>
            <option value="closed">Đã đóng</option>
          </select>
        </label>
        {ticketsQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải phiếu bảo trì…</p>
        ) : ticketsQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được phiếu bảo trì.</p>
        ) : tickets.length === 0 ? (
          <p className="mt-2 text-slate-600">Chưa có phiếu bảo trì nào.</p>
        ) : (
          <table className={tableClass} data-testid="tickets-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Mã phiếu</th>
                <th className={thClass}>Thiết bị / máy</th>
                <th className={thClass}>Quy tắc</th>
                <th className={thClass}>Vượt ngưỡng</th>
                <th className={thClass}>Trạng thái</th>
                <th className={thClass}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {tickets.map((ticket) => (
                <tr
                  key={ticket.id}
                  className="border-b border-slate-100 last:border-0"
                  data-testid={`ticket-row-${ticket.id}`}
                >
                  <td className={`${tdClass} font-medium`}>{ticket.code}</td>
                  <td className={tdClass}>
                    {ticket.deviceId}
                    <span className="block text-xs text-slate-600">{ticket.machineCode}</span>
                  </td>
                  <td className={tdClass}>
                    {ticket.ruleCode} v{ticket.ruleVersion}
                  </td>
                  <td className={tdClass}>
                    {ticket.breachCount} lần, cao nhất {ticket.maxValue} °C
                    <span className="block text-xs text-slate-600">
                      {formatDateTime(ticket.firstBreachAt)} → {formatDateTime(ticket.lastBreachAt)}
                    </span>
                  </td>
                  <td className={tdClass}>{statusLabel(ticketStatusLabel, ticket.status)}</td>
                  <td className={tdClass}>
                    {canManage && ticket.status !== "closed" && (
                      <TicketActions
                        ticket={ticket}
                        disabled={noCsrf || resolveMutation.isPending || closeMutation.isPending}
                        onResolve={(note) => resolveMutation.mutate({ ticketId: ticket.id, note })}
                        onClose={(note) => closeMutation.mutate({ ticketId: ticket.id, note })}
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
        <h2 className="text-lg font-medium text-slate-900">Bản tin cách ly</h2>
        {quarantineQuery.isPending ? (
          <p className="mt-2 text-slate-600">Đang tải bản tin cách ly…</p>
        ) : quarantineQuery.isError ? (
          <p className="mt-2 text-sm text-red-800">Không tải được bản tin cách ly.</p>
        ) : quarantine.length === 0 ? (
          <p className="mt-2 text-slate-600">Không có bản tin nào bị cách ly.</p>
        ) : (
          <table className={tableClass} data-testid="quarantine-table">
            <thead>
              <tr className="bg-slate-100">
                <th className={thClass}>Thiết bị</th>
                <th className={thClass}>Topic</th>
                <th className={thClass}>Lý do</th>
                <th className={thClass}>Thời điểm nhận</th>
              </tr>
            </thead>
            <tbody>
              {quarantine.map((entry) => (
                <tr key={entry.id} className="border-b border-slate-100 last:border-0">
                  <td className={tdClass}>{entry.deviceId ?? "—"}</td>
                  <td className={tdClass}>{entry.topic}</td>
                  <td className={tdClass}>{entry.reason}</td>
                  <td className={tdClass}>{formatDateTime(entry.receivedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

function RegisterDeviceForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (input: { deviceId: string; machineCode: string; name?: string }) => void;
}) {
  const [deviceId, setDeviceId] = useState("");
  const [machineCode, setMachineCode] = useState("");
  const [name, setName] = useState("");
  const valid = deviceId.trim() !== "" && machineCode.trim() !== "";
  return (
    <form
      className={formClass}
      data-testid="register-device-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) {
          onSubmit({
            deviceId: deviceId.trim(),
            machineCode: machineCode.trim(),
            ...(name.trim() !== "" ? { name: name.trim() } : {}),
          });
        }
      }}
    >
      <h3 className="font-medium text-slate-900">Đăng ký thiết bị</h3>
      <label className="block text-sm">
        <span className="text-slate-700">Mã thiết bị (deviceId)</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="device-id"
          value={deviceId}
          onChange={(event) => setDeviceId(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Mã máy</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="device-machine-code"
          value={machineCode}
          onChange={(event) => setMachineCode(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Tên hiển thị (không bắt buộc)</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="device-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <Button type="submit" size="sm" disabled={disabled || !valid} data-testid="register-device">
        Đăng ký thiết bị
      </Button>
    </form>
  );
}

function ThresholdRuleForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (input: {
    code: string;
    name?: string;
    threshold: number;
    effectiveFrom: string;
  }) => void;
}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [threshold, setThreshold] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const parsed = Number(threshold);
  const valid =
    code.trim() !== "" &&
    threshold.trim() !== "" &&
    Number.isFinite(parsed) &&
    effectiveFrom !== "";
  return (
    <form
      className={formClass}
      data-testid="create-threshold-rule-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) {
          onSubmit({
            code: code.trim(),
            ...(name.trim() !== "" ? { name: name.trim() } : {}),
            threshold: parsed,
            effectiveFrom: new Date(effectiveFrom).toISOString(),
          });
        }
      }}
    >
      <h3 className="font-medium text-slate-900">Tạo phiên bản ngưỡng mới</h3>
      <p className="text-sm text-slate-600">
        Điều kiện cố định: nhiệt độ &gt; ngưỡng (°C). Cùng một mã sẽ tạo phiên bản tiếp theo, áp
        dụng từ thời điểm hiệu lực.
      </p>
      <label className="block text-sm">
        <span className="text-slate-700">Mã quy tắc</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="rule-code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Tên (không bắt buộc)</span>
        <input
          className={`${inputClass} w-full`}
          data-testid="rule-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Ngưỡng nhiệt độ (°C)</span>
        <input
          className={`${inputClass} w-full`}
          type="number"
          step="any"
          data-testid="rule-threshold"
          value={threshold}
          onChange={(event) => setThreshold(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Hiệu lực từ</span>
        <input
          className={`${inputClass} w-full`}
          type="datetime-local"
          data-testid="rule-effective-from"
          value={effectiveFrom}
          onChange={(event) => setEffectiveFrom(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        size="sm"
        disabled={disabled || !valid}
        data-testid="create-threshold-rule"
      >
        Tạo ngưỡng
      </Button>
    </form>
  );
}

function TicketActions({
  ticket,
  disabled,
  onResolve,
  onClose,
}: {
  ticket: MaintenanceTicket;
  disabled: boolean;
  onResolve: (note?: string) => void;
  onClose: (note?: string) => void;
}) {
  const [note, setNote] = useState("");
  const noteValue = note.trim() !== "" ? note.trim() : undefined;
  return (
    <div className="space-y-2">
      <input
        className={inputClass}
        placeholder="Ghi chú (không bắt buộc)"
        data-testid={`ticket-note-${ticket.id}`}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <span className="flex gap-2">
        {ticket.status === "open" && (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            data-testid={`resolve-ticket-${ticket.id}`}
            onClick={() => onResolve(noteValue)}
          >
            Đã xử lý
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          data-testid={`close-ticket-${ticket.id}`}
          onClick={() => onClose(noteValue)}
        >
          Đóng phiếu
        </Button>
      </span>
    </div>
  );
}
