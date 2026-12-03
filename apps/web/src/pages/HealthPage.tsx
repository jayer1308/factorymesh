import { useQuery } from "@tanstack/react-query";
import { getServicesHealth } from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";

const SERVICE_NAMES = [
  "orders",
  "inventory",
  "manufacturing",
  "finance",
  "telemetry",
];

function formatCheckedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
}

export default function HealthPage() {
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: ["services-health"],
    queryFn: () => getServicesHealth(""),
    retry: false,
  });

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-bold text-slate-900">Tình trạng dịch vụ</h1>
      <p className="mt-1 text-sm text-slate-600">
        Trạng thái hoạt động của các dịch vụ FactoryMesh.
      </p>

      {isPending ? (
        <p className="mt-6 text-slate-600">Đang tải trạng thái dịch vụ…</p>
      ) : isError ? (
        <div className="mt-6 rounded-md border border-red-200 bg-red-50 p-4">
          <p className="text-sm text-red-800">
            Không thể tải trạng thái dịch vụ
            {error instanceof Error ? `: ${error.message}` : "."}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => void refetch()}
          >
            Thử lại
          </Button>
        </div>
      ) : !data || data.services.length === 0 ? (
        <p className="mt-6 text-slate-600">Không có dịch vụ nào.</p>
      ) : (
        <>
          <p className="mt-4 text-sm text-slate-600">
            Thời gian kiểm tra: {formatCheckedAt(data.checkedAt)}
          </p>
          <table className="mt-4 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
            <thead>
              <tr className="bg-slate-100">
                <th className="border-b border-slate-200 px-4 py-2">Dịch vụ</th>
                <th className="border-b border-slate-200 px-4 py-2">Trạng thái</th>
                <th className="border-b border-slate-200 px-4 py-2">
                  Thời gian kiểm tra
                </th>
              </tr>
            </thead>
            <tbody>
              {SERVICE_NAMES.map((name) => {
                const service = data.services.find((s) => s.name === name);
                return (
                  <tr key={name} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-2 font-medium">{name}</td>
                    <td className="px-4 py-2">
                      {service ? (
                        <span
                          className={
                            service.status === "ok"
                              ? "rounded-full bg-green-100 px-2 py-0.5 text-green-800"
                              : "rounded-full bg-red-100 px-2 py-0.5 text-red-800"
                          }
                        >
                          {service.status === "ok"
                            ? "Hoạt động"
                            : "Không kết nối được"}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-slate-600">
                      {formatCheckedAt(data.checkedAt)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </main>
  );
}
