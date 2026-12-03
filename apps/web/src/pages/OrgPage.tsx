import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Link } from "react-router-dom";
import {
  createOrgUnit,
  deleteOrgUnit,
  listOrgUnits,
  updateOrgUnit,
  type OrgUnit,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import { canManage, selectedRole, useAuthMe, useCsrfToken } from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";

const KIND_LABELS: Record<OrgUnit["kind"], string> = {
  branch: "Chi nhánh",
  factory: "Nhà máy",
  warehouse: "Kho",
  location: "Vị trí",
};

const KIND_OPTIONS = Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label }));

const orgUnitSchema = z.object({
  kind: z.enum(["branch", "factory", "warehouse", "location"]),
  parentId: z.string().nullable(),
  name: z.string().min(1, "Nhập tên đơn vị."),
  code: z.string().min(1, "Nhập mã đơn vị."),
});
type OrgUnitForm = z.infer<typeof orgUnitSchema>;

/** Parent units allowed for a kind (coordinator contract). */
function parentOptions(kind: OrgUnit["kind"], units: OrgUnit[]): OrgUnit[] {
  if (kind === "branch") {
    return [];
  }
  if (kind === "factory") {
    return units.filter((u) => u.kind === "branch");
  }
  if (kind === "warehouse") {
    return units.filter((u) => u.kind === "branch" || u.kind === "factory");
  }
  return units.filter((u) => u.kind === "warehouse");
}

export default function OrgPage() {
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const { data: csrf } = useCsrfToken(Boolean(me?.authenticated));
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<OrgUnit | null>(null);

  const {
    data: units = [],
    isPending: unitsPending,
    isError: unitsError,
  } = useQuery({
    queryKey: ["org-units", tenantId],
    queryFn: () => listOrgUnits("", tenantId!),
    enabled: Boolean(tenantId),
    retry: false,
  });

  const createForm = useForm<OrgUnitForm>({
    resolver: zodResolver(orgUnitSchema),
    defaultValues: { kind: "branch", parentId: null, name: "", code: "" },
  });
  const watchedKind = createForm.watch("kind");

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["org-units", tenantId] });
  };
  const createMutation = useMutation({
    mutationFn: (values: OrgUnitForm) => createOrgUnit("", tenantId!, values, csrf!),
    onSuccess: () => {
      createForm.reset({ kind: "branch", parentId: null, name: "", code: "" });
      invalidate();
    },
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, values }: { id: string; values: OrgUnitForm }) =>
      updateOrgUnit("", tenantId!, id, values, csrf!),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteOrgUnit("", tenantId!, id, csrf!),
    onSuccess: invalidate,
  });

  const writable = canManage(me);
  const role = selectedRole(me);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-bold text-slate-900">Tổ chức</h1>
      <p className="mt-1 text-sm text-slate-600">
        Cây tổ chức: chi nhánh, nhà máy, kho, vị trí của tổ chức đang chọn.
      </p>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem cây tổ chức.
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
                {!writable && " — chỉ xem, không được tạo/sửa."}
              </p>

              {unitsPending ? (
                <p className="mt-6 text-slate-600">Đang tải cây tổ chức…</p>
              ) : unitsError ? (
                <p className="mt-6 text-sm text-red-800">Không tải được cây tổ chức.</p>
              ) : units.length === 0 ? (
                <p className="mt-6 text-slate-600">Chưa có đơn vị nào.</p>
              ) : (
                <table className="mt-4 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border-b border-slate-200 px-4 py-2">Mã</th>
                      <th className="border-b border-slate-200 px-4 py-2">Tên</th>
                      <th className="border-b border-slate-200 px-4 py-2">Loại</th>
                      <th className="border-b border-slate-200 px-4 py-2">Đơn vị cha</th>
                      {writable && (
                        <th className="border-b border-slate-200 px-4 py-2">Thao tác</th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {units.map((unit) => (
                      <tr key={unit.id} className="border-b border-slate-100 last:border-0">
                        <td className="px-4 py-2 font-medium">{unit.code}</td>
                        <td className="px-4 py-2">{unit.name}</td>
                        <td className="px-4 py-2">{KIND_LABELS[unit.kind]}</td>
                        <td className="px-4 py-2 text-slate-600">
                          {units.find((u) => u.id === unit.parentId)?.name ?? "—"}
                        </td>
                        {writable && (
                          <td className="px-4 py-2">
                            <div className="flex gap-2">
                              <Button size="sm" variant="outline" onClick={() => setEditing(unit)}>
                                Sửa
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={deleteMutation.isPending}
                                onClick={() => {
                                  if (window.confirm(`Xóa đơn vị ${unit.name}?`)) {
                                    deleteMutation.mutate(unit.id);
                                  }
                                }}
                              >
                                Xóa
                              </Button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {writable && (
                <section className="mt-8 rounded-md border border-slate-200 bg-white p-4">
                  <h2 className="font-medium text-slate-900">Thêm đơn vị</h2>
                  <form
                    className="mt-3 space-y-3"
                    onSubmit={createForm.handleSubmit((values) => createMutation.mutate(values))}
                  >
                    <label className="block text-sm">
                      <span className="text-slate-700">Loại đơn vị</span>
                      <select
                        className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
                        {...createForm.register("kind")}
                      >
                        {KIND_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-sm">
                      <span className="text-slate-700">Đơn vị cha</span>
                      <select
                        className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
                        {...createForm.register("parentId", {
                          setValueAs: (v: string) => (v === "" ? null : v),
                        })}
                        disabled={parentOptions(watchedKind, units).length === 0}
                      >
                        <option value="">— Không có —</option>
                        {parentOptions(watchedKind, units).map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} ({u.code})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-sm">
                      <span className="text-slate-700">Tên</span>
                      <input
                        className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
                        {...createForm.register("name")}
                      />
                      {createForm.formState.errors.name && (
                        <span className="text-xs text-red-700">
                          {createForm.formState.errors.name.message}
                        </span>
                      )}
                    </label>
                    <label className="block text-sm">
                      <span className="text-slate-700">Mã</span>
                      <input
                        className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
                        {...createForm.register("code")}
                      />
                      {createForm.formState.errors.code && (
                        <span className="text-xs text-red-700">
                          {createForm.formState.errors.code.message}
                        </span>
                      )}
                    </label>
                    <Button type="submit" disabled={!csrf || createMutation.isPending}>
                      Thêm đơn vị
                    </Button>
                    {createMutation.isError && (
                      <p className="text-sm text-red-800">Không thêm được đơn vị.</p>
                    )}
                  </form>
                </section>
              )}

              {writable && editing && (
                <section className="mt-8 rounded-md border border-slate-200 bg-white p-4">
                  <h2 className="font-medium text-slate-900">Sửa đơn vị {editing.code}</h2>
                  <EditOrgUnitForm
                    key={editing.id}
                    unit={editing}
                    units={units}
                    csrf={csrf}
                    onSubmit={(values) => updateMutation.mutate({ id: editing.id, values })}
                    onCancel={() => setEditing(null)}
                    pending={updateMutation.isPending}
                    error={updateMutation.isError}
                  />
                </section>
              )}
            </>
          )}
        </>
      )}
    </main>
  );
}

function EditOrgUnitForm({
  unit,
  units,
  csrf,
  onSubmit,
  onCancel,
  pending,
  error,
}: {
  unit: OrgUnit;
  units: OrgUnit[];
  csrf: string | undefined;
  onSubmit: (values: OrgUnitForm) => void;
  onCancel: () => void;
  pending: boolean;
  error: boolean;
}) {
  const form = useForm<OrgUnitForm>({
    resolver: zodResolver(orgUnitSchema),
    defaultValues: {
      kind: unit.kind,
      parentId: unit.parentId,
      name: unit.name,
      code: unit.code,
    },
  });
  const parents = parentOptions(
    unit.kind,
    units.filter((u) => u.id !== unit.id),
  );
  return (
    <form className="mt-3 space-y-3" onSubmit={form.handleSubmit(onSubmit)}>
      <p className="text-sm text-slate-600">
        Loại: {KIND_LABELS[unit.kind]} (không đổi được loại đơn vị)
      </p>
      <label className="block text-sm">
        <span className="text-slate-700">Đơn vị cha</span>
        <select
          className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
          {...form.register("parentId", {
            setValueAs: (v: string) => (v === "" ? null : v),
          })}
          disabled={parents.length === 0}
        >
          <option value="">— Không có —</option>
          {parents.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} ({u.code})
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Tên</span>
        <input
          className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
          {...form.register("name")}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-700">Mã</span>
        <input
          className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
          {...form.register("code")}
        />
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={!csrf || pending}>
          Lưu
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Hủy
        </Button>
      </div>
      {error && <p className="text-sm text-red-800">Không lưu được đơn vị.</p>}
    </form>
  );
}
