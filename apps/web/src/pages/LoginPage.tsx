import { Button, buttonVariants } from "@factorymesh/ui";
import { useAuthMe, useCsrfToken, useLogout } from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";

export default function LoginPage() {
  const { data: me, isPending, isError } = useAuthMe();
  const { data: csrf } = useCsrfToken(Boolean(me?.authenticated));
  const logoutMutation = useLogout();

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-bold text-slate-900">Đăng nhập</h1>
      <p className="mt-1 text-sm text-slate-600">
        Đăng nhập bằng tài khoản FactoryMesh (Keycloak). Phiên làm việc được giữ ở phía máy chủ;
        trình duyệt không lưu token.
      </p>

      {isPending ? (
        <p className="mt-6 text-slate-600">Đang tải trạng thái đăng nhập…</p>
      ) : isError ? (
        <p className="mt-6 text-sm text-red-800">Không thể tải trạng thái đăng nhập.</p>
      ) : !me || !me.authenticated ? (
        <div className="mt-6">
          <a href="/api/auth/login" className={buttonVariants({ variant: "default" })}>
            Đăng nhập với Keycloak
          </a>
          <p className="mt-3 text-sm text-slate-600">
            Tài khoản demo: owner-t1@demo.local, sales-t1@demo.local, exec-t1@demo.local.
          </p>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          <div className="rounded-md border border-slate-200 bg-white p-4">
            <p className="text-sm text-slate-600">Đã đăng nhập:</p>
            <p className="mt-1 font-medium text-slate-900">{me.user?.email}</p>
            {me.user?.name && <p className="text-sm text-slate-600">{me.user.name}</p>}
          </div>
          <TenantSelector me={me} />
          {me.memberships.length > 0 && (
            <div>
              <h2 className="text-sm font-medium text-slate-900">Quyền trong các tổ chức</h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
                {me.memberships.map((m) => (
                  <li key={m.tenantId}>
                    {m.tenantName ?? m.tenantCode ?? m.tenantId} — {m.role}
                    {m.tenantId === me.selectedTenantId ? " (đang chọn)" : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Button
            variant="outline"
            disabled={!csrf || logoutMutation.isPending}
            onClick={() => {
              if (csrf) {
                logoutMutation.mutate(csrf);
              }
            }}
          >
            Đăng xuất
          </Button>
          {logoutMutation.isError && (
            <p className="text-sm text-red-800">Đăng xuất thất bại.</p>
          )}
        </div>
      )}
    </main>
  );
}
