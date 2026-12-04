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

export function selectedTenantName(me: AuthMeResponse | undefined): string | undefined {
  if (!me?.selectedTenantId) {
    return undefined;
  }
  const membership = me.memberships.find((m) => m.tenantId === me.selectedTenantId);
  return membership?.tenantName ?? membership?.tenantCode ?? me.selectedTenantId;
}
