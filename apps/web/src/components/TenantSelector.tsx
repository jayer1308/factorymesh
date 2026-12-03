import { useState } from "react";
import { Button } from "@factorymesh/ui";
import type { AuthMeResponse } from "@factorymesh/contracts";
import { useCsrfToken, useSelectTenant, useTenants } from "../lib/session.js";

/**
 * Tenant selector, shown when the user belongs to more than one tenant.
 * With a single membership the tenant is shown as read-only text.
 * A platform_admin sees every tenant (fetched from the API) and may
 * select any of them; other users only see their own memberships.
 */
export default function TenantSelector({ me }: { me: AuthMeResponse }) {
  const { data: csrf } = useCsrfToken(me.authenticated);
  const selectMutation = useSelectTenant();
  const { data: tenants } = useTenants(me.isPlatformAdmin);
  const [tenantId, setTenantId] = useState(me.selectedTenantId ?? "");

  const options: { tenantId: string; tenantName?: string; tenantCode?: string; role: string }[] = [
    ...me.memberships,
  ];
  if (me.isPlatformAdmin && tenants) {
    for (const t of tenants) {
      if (!options.some((o) => o.tenantId === t.id)) {
        options.push({
          tenantId: t.id,
          tenantName: t.name,
          tenantCode: t.code,
          role: "platform_admin",
        });
      }
    }
  }

  if (options.length === 0) {
    return <p className="text-sm text-amber-800">Tài khoản chưa thuộc tổ chức nào.</p>;
  }
  if (options.length === 1) {
    const only = options[0];
    return (
      <p className="text-sm text-slate-600">
        Tổ chức:{" "}
        <span className="font-medium text-slate-900">
          {only.tenantName ?? only.tenantCode ?? only.tenantId}
        </span>{" "}
        ({only.role})
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor="tenant-select" className="text-sm text-slate-600">
        Tổ chức:
      </label>
      <select
        id="tenant-select"
        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
        value={tenantId}
        onChange={(event) => setTenantId(event.target.value)}
      >
        <option value="">— Chọn tổ chức —</option>
        {options.map((m) => (
          <option key={m.tenantId} value={m.tenantId}>
            {m.tenantName ?? m.tenantCode ?? m.tenantId} ({m.role})
          </option>
        ))}
      </select>
      <Button
        size="sm"
        disabled={
          !tenantId || !csrf || tenantId === me.selectedTenantId || selectMutation.isPending
        }
        onClick={() => {
          if (csrf) {
            selectMutation.mutate({ tenantId, csrfToken: csrf });
          }
        }}
      >
        Chuyển tổ chức
      </Button>
      {selectMutation.isError && (
        <span className="text-sm text-red-700">Không chuyển được tổ chức.</span>
      )}
    </div>
  );
}
