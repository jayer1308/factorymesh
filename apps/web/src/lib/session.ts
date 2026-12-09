import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getAuthMe,
  getCsrfToken,
  listTenants,
  logout,
  selectTenant,
} from "@factorymesh/api-client";
import type { AuthMeResponse } from "@factorymesh/contracts";

export function useAuthMe() {
  return useQuery({
    queryKey: ["auth-me"],
    queryFn: () => getAuthMe(""),
    retry: false,
    staleTime: 30_000,
  });
}

export function useCsrfToken(enabled: boolean) {
  return useQuery({
    queryKey: ["csrf"],
    queryFn: () => getCsrfToken(""),
    enabled,
    retry: false,
  });
}

export function useTenants(enabled: boolean) {
  return useQuery({
    queryKey: ["tenants"],
    queryFn: () => listTenants(""),
    enabled,
    retry: false,
  });
}

export function useSelectTenant() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tenantId, csrfToken }: { tenantId: string; csrfToken: string }) =>
      selectTenant("", tenantId, csrfToken),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["auth-me"] });
      void queryClient.invalidateQueries({ queryKey: ["org-units"] });
      void queryClient.invalidateQueries({ queryKey: ["partners"] });
      void queryClient.invalidateQueries({ queryKey: ["items"] });
      void queryClient.invalidateQueries({ queryKey: ["boms"] });
      void queryClient.invalidateQueries({ queryKey: ["quotes"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      void queryClient.invalidateQueries({ queryKey: ["demands"] });
      void queryClient.invalidateQueries({ queryKey: ["prs"] });
      void queryClient.invalidateQueries({ queryKey: ["pos"] });
      void queryClient.invalidateQueries({ queryKey: ["qc-audit"] });
      void queryClient.invalidateQueries({ queryKey: ["machines"] });
      void queryClient.invalidateQueries({ queryKey: ["work-orders"] });
      void queryClient.invalidateQueries({ queryKey: ["stock-lots"] });
      void queryClient.invalidateQueries({ queryKey: ["shipments"] });
      void queryClient.invalidateQueries({ queryKey: ["returns"] });
      void queryClient.invalidateQueries({ queryKey: ["collections"] });
      void queryClient.invalidateQueries({ queryKey: ["refunds"] });
      void queryClient.invalidateQueries({ queryKey: ["money-summary"] });
      void queryClient.invalidateQueries({ queryKey: ["telemetry-stats"] });
      void queryClient.invalidateQueries({ queryKey: ["telemetry-devices"] });
      void queryClient.invalidateQueries({ queryKey: ["telemetry-device-state"] });
      void queryClient.invalidateQueries({ queryKey: ["telemetry-readings"] });
      void queryClient.invalidateQueries({ queryKey: ["telemetry-quarantine"] });
      void queryClient.invalidateQueries({ queryKey: ["threshold-rules"] });
      void queryClient.invalidateQueries({ queryKey: ["maintenance-tickets"] });
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (csrfToken: string) => logout("", csrfToken),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["auth-me"] });
      void queryClient.invalidateQueries({ queryKey: ["csrf"] });
    },
  });
}

/** Role of the user in the currently selected tenant. */
export function selectedRole(me: AuthMeResponse | undefined): string | undefined {
  if (!me?.selectedTenantId) {
    return undefined;
  }
  return me.memberships.find((m) => m.tenantId === me.selectedTenantId)?.role;
}

/** M1 write permission: company_admin (own tenant) or platform_admin. */
export function canManage(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "company_admin" || role === "platform_admin";
}

/**
 * M2 sales roles (coordinator contract, M2): sales + company_admin
 * create quotes/orders and confirm; warehouse + company_admin ship;
 * company_admin only revises / cancels / closes; executive and every
 * other role are read-only. platform_admin keeps full access (M1 model).
 */
export function canCreateSales(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "sales" || role === "company_admin";
}

export function canShipSales(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "warehouse" || role === "company_admin";
}

export function canAdminSales(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "company_admin";
}

/**
 * M3 purchasing roles (coordinator contract, M3): the `purchasing`
 * role + company_admin create PRs and receive/cancel POs; approving a
 * PR is company_admin + `approver`; incoming QC (inspections, decide,
 * disposition) is the `quality` role + company_admin; executive and
 * every other role are read-only. platform_admin keeps full access
 * (M1 model). NOTE: no purchasing/quality/approver demo user exists
 * in the realm yet (7 users only, M1 contract), so in practice
 * company_admin (owner-t1) drives these flows until W1 adds them.
 */
export function canCreatePurchasing(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "purchasing" || role === "company_admin";
}

export function canApprovePurchasing(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "company_admin" || role === "approver";
}

export function canReceivePurchasing(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "purchasing" || role === "warehouse" || role === "company_admin";
}

export function canInspectQc(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "quality" || role === "company_admin";
}

/**
 * M4 manufacturing roles (GOAL-007): the `production` role +
 * company_admin plan/schedule/run work orders and record machine
 * failures; executive and every other role are read-only.
 * platform_admin keeps full access (M1 model).
 */
export function canWriteProduction(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "production" || role === "company_admin";
}

/**
 * M5 delivery + payment roles (GOAL-009): shipment actions (POD,
 * fail, reship/return decision) are `warehouse` + company_admin;
 * return QC is `quality` + `production` + company_admin; refund
 * approval is `finance` + company_admin. Executive and every other
 * role are read-only. platform_admin keeps full access (M1 model).
 * The server stays the authority — these only gate the buttons.
 */
export function canManageShipments(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "warehouse" || role === "company_admin";
}

export function canQcReturns(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "quality" || role === "production" || role === "company_admin";
}

export function canApproveRefunds(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "finance" || role === "company_admin";
}

export function selectedTenantName(me: AuthMeResponse | undefined): string | undefined {
  if (!me?.selectedTenantId) {
    return undefined;
  }
  const membership = me.memberships.find((m) => m.tenantId === me.selectedTenantId);
  return membership?.tenantName ?? membership?.tenantCode ?? me.selectedTenantId;
}

/**
 * M6 IoT + maintenance roles (GOAL-010): registering devices, creating
 * threshold rules and resolving/closing maintenance tickets are
 * `production` + company_admin; executive and every other role are
 * read-only. platform_admin keeps full access (M1 model). The server
 * stays the authority — this only gates the forms/buttons.
 */
export function canManageTelemetry(me: AuthMeResponse | undefined): boolean {
  if (me?.isPlatformAdmin) {
    return true;
  }
  const role = selectedRole(me);
  return role === "production" || role === "company_admin";
}
