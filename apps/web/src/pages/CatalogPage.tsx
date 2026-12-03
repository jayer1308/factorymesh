import { useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  createBom,
  createItem,
  createPartner,
  deleteItem,
  deletePartner,
  getBom,
  getBomVersion,
  listBoms,
  listItems,
  listPartners,
  updateBom,
  updateItem,
  updatePartner,
  type BomVersion,
  type Item,
  type Partner,
} from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import { canManage, selectedRole, useAuthMe, useCsrfToken } from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";

const partnerSchema = z.object({
  type: z.enum(["customer", "supplier"]),
  name: z.string().min(1, "Nhập tên đối tác."),
  code: z.string().min(1, "Nhập mã đối tác."),
});
type PartnerForm = z.infer<typeof partnerSchema>;

const itemSchema = z.object({
  code: z.string().min(1, "Nhập mã vật tư."),
  name: z.string().min(1, "Nhập tên vật tư."),
  baseUom: z.string().min(1, "Nhập đơn vị tính gốc."),
});
type ItemForm = z.infer<typeof itemSchema>;

const bomLineSchema = z.object({
  componentItemId: z.string().min(1, "Chọn vật tư thành phần."),
  qty: z.number().positive("Số lượng phải lớn hơn 0."),
  uom: z.string().min(1, "Nhập đơn vị tính."),
});
const bomSchema = z.object({
  itemId: z.string().min(1, "Chọn vật tư."),
  lines: z.array(bomLineSchema).min(1, "BOM cần ít nhất một dòng."),
});
type BomForm = z.infer<typeof bomSchema>;

const bomUpdateSchema = z.object({
  lines: z.array(bomLineSchema).min(1, "BOM cần ít nhất một dòng."),
});
type BomUpdateForm = z.infer<typeof bomUpdateSchema>;

export default function CatalogPage() {
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const writable = canManage(me);
  const role = selectedRole(me);

  const { data: items = [] } = useQuery({
    queryKey: ["items", tenantId],
    queryFn: () => listItems("", tenantId!),
    enabled: Boolean(tenantId),
    retry: false,
  });

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-bold text-slate-900">Danh mục</h1>
      <p className="mt-1 text-sm text-slate-600">
        Đối tác, vật tư và định mức (BOM) của tổ chức đang chọn.
      </p>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để xem danh mục.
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
              <PartnerSection tenantId={tenantId} writable={writable} />
              <ItemSection tenantId={tenantId} writable={writable} />
              <BomSection tenantId={tenantId} writable={writable} items={items} />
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

function errorText(isError: boolean, message: string): React.ReactNode {
  return isError ? <p className="text-sm text-red-800">{message}</p> : null;
}

function PartnerSection({ tenantId, writable }: { tenantId: string; writable: boolean }) {
  const csrf = useCsrf();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Partner | null>(null);
  const {
    data: partners = [],
    isPending,
    isError,
  } = useQuery({
    queryKey: ["partners", tenantId],
    queryFn: () => listPartners("", tenantId),
    retry: false,
  });
  const form = useForm<PartnerForm>({
    resolver: zodResolver(partnerSchema),
    defaultValues: { type: "customer", name: "", code: "" },
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["partners", tenantId] });
  };
  const createMutation = useMutation({
    mutationFn: (values: PartnerForm) => createPartner("", tenantId, values, csrf!),
    onSuccess: () => {
      form.reset({ type: "customer", name: "", code: "" });
      invalidate();
    },
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, values }: { id: string; values: { name: string; code: string } }) =>
      updatePartner("", tenantId, id, values, csrf!),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => deletePartner("", tenantId, id, csrf!),
    onSuccess: invalidate,
  });

  return (
    <section className="mt-8">
      <h2 className="text-lg font-medium text-slate-900">Đối tác</h2>
      {isPending ? (
        <p className="mt-2 text-slate-600">Đang tải đối tác…</p>
      ) : isError ? (
        <p className="mt-2 text-sm text-red-800">Không tải được đối tác.</p>
      ) : partners.length === 0 ? (
        <p className="mt-2 text-slate-600">Chưa có đối tác nào.</p>
      ) : (
        <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Mã</th>
              <th className="border-b border-slate-200 px-4 py-2">Tên</th>
              <th className="border-b border-slate-200 px-4 py-2">Loại</th>
              {writable && <th className="border-b border-slate-200 px-4 py-2">Thao tác</th>}
            </tr>
          </thead>
          <tbody>
            {partners.map((p) => (
              <tr key={p.id} className="border-b border-slate-100 last:border-0">
                <td className="px-4 py-2 font-medium">{p.code}</td>
                <td className="px-4 py-2">{p.name}</td>
                <td className="px-4 py-2">
                  {p.type === "customer" ? "Khách hàng" : "Nhà cung cấp"}
                </td>
                {writable && (
                  <td className="px-4 py-2">
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => setEditing(p)}>
                        Sửa
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={deleteMutation.isPending}
                        onClick={() => {
                          if (window.confirm(`Xóa đối tác ${p.name}?`)) {
                            deleteMutation.mutate(p.id);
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
        <form
          className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
          onSubmit={form.handleSubmit((values) => createMutation.mutate(values))}
        >
          <h3 className="font-medium text-slate-900">Thêm đối tác</h3>
          <label className="block text-sm">
            <span className="text-slate-700">Loại</span>
            <select
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
              {...form.register("type")}
            >
              <option value="customer">Khách hàng</option>
              <option value="supplier">Nhà cung cấp</option>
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
          <Button type="submit" disabled={!csrf || createMutation.isPending}>
            Thêm đối tác
          </Button>
          {errorText(createMutation.isError, "Không thêm được đối tác.")}
        </form>
      )}
      {writable && editing && (
        <form
          className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            updateMutation.mutate({
              id: editing.id,
              values: {
                name: String(data.get("name") ?? editing.name),
                code: String(data.get("code") ?? editing.code),
              },
            });
          }}
        >
          <h3 className="font-medium text-slate-900">Sửa đối tác {editing.code}</h3>
          <label className="block text-sm">
            <span className="text-slate-700">Tên</span>
            <input
              name="name"
              defaultValue={editing.name}
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Mã</span>
            <input
              name="code"
              defaultValue={editing.code}
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
            />
          </label>
          <div className="flex gap-2">
            <Button type="submit" disabled={!csrf || updateMutation.isPending}>
              Lưu
            </Button>
            <Button type="button" variant="outline" onClick={() => setEditing(null)}>
              Hủy
            </Button>
          </div>
          {errorText(updateMutation.isError, "Không lưu được đối tác.")}
        </form>
      )}
    </section>
  );
}

function ItemSection({ tenantId, writable }: { tenantId: string; writable: boolean }) {
  const csrf = useCsrf();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Item | null>(null);
  const {
    data: items = [],
    isPending,
    isError,
  } = useQuery({
    queryKey: ["items", tenantId],
    queryFn: () => listItems("", tenantId),
    retry: false,
  });
  const form = useForm<ItemForm>({
    resolver: zodResolver(itemSchema),
    defaultValues: { code: "", name: "", baseUom: "cai" },
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["items", tenantId] });
  };
  const createMutation = useMutation({
    mutationFn: (values: ItemForm) => createItem("", tenantId, values, csrf!),
    onSuccess: () => {
      form.reset({ code: "", name: "", baseUom: "cai" });
      invalidate();
    },
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, values }: { id: string; values: { name: string; baseUom: string } }) =>
      updateItem("", tenantId, id, values, csrf!),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteItem("", tenantId, id, csrf!),
    onSuccess: invalidate,
  });

  return (
    <section className="mt-8">
      <h2 className="text-lg font-medium text-slate-900">Vật tư</h2>
      {isPending ? (
        <p className="mt-2 text-slate-600">Đang tải vật tư…</p>
      ) : isError ? (
        <p className="mt-2 text-sm text-red-800">Không tải được vật tư.</p>
      ) : items.length === 0 ? (
        <p className="mt-2 text-slate-600">Chưa có vật tư nào.</p>
      ) : (
        <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Mã</th>
              <th className="border-b border-slate-200 px-4 py-2">Tên</th>
              <th className="border-b border-slate-200 px-4 py-2">Đơn vị tính</th>
              {writable && <th className="border-b border-slate-200 px-4 py-2">Thao tác</th>}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="border-b border-slate-100 last:border-0">
                <td className="px-4 py-2 font-medium">{item.code}</td>
                <td className="px-4 py-2">{item.name}</td>
                <td className="px-4 py-2">{item.baseUom}</td>
                {writable && (
                  <td className="px-4 py-2">
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => setEditing(item)}>
                        Sửa
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={deleteMutation.isPending}
                        onClick={() => {
                          if (window.confirm(`Xóa vật tư ${item.name}?`)) {
                            deleteMutation.mutate(item.id);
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
        <form
          className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
          onSubmit={form.handleSubmit((values) => createMutation.mutate(values))}
        >
          <h3 className="font-medium text-slate-900">Thêm vật tư</h3>
          <label className="block text-sm">
            <span className="text-slate-700">Mã</span>
            <input
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
              {...form.register("code")}
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Tên</span>
            <input
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
              {...form.register("name")}
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Đơn vị tính gốc</span>
            <input
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
              {...form.register("baseUom")}
            />
          </label>
          <Button type="submit" disabled={!csrf || createMutation.isPending}>
            Thêm vật tư
          </Button>
          {errorText(createMutation.isError, "Không thêm được vật tư.")}
        </form>
      )}
      {writable && editing && (
        <form
          className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            updateMutation.mutate({
              id: editing.id,
              values: {
                name: String(data.get("name") ?? editing.name),
                baseUom: String(data.get("baseUom") ?? editing.baseUom),
              },
            });
          }}
        >
          <h3 className="font-medium text-slate-900">Sửa vật tư {editing.code}</h3>
          <label className="block text-sm">
            <span className="text-slate-700">Tên</span>
            <input
              name="name"
              defaultValue={editing.name}
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Đơn vị tính gốc</span>
            <input
              name="baseUom"
              defaultValue={editing.baseUom}
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
            />
          </label>
          <div className="flex gap-2">
            <Button type="submit" disabled={!csrf || updateMutation.isPending}>
              Lưu
            </Button>
            <Button type="button" variant="outline" onClick={() => setEditing(null)}>
              Hủy
            </Button>
          </div>
          {errorText(updateMutation.isError, "Không lưu được vật tư.")}
        </form>
      )}
    </section>
  );
}

function BomSection({
  tenantId,
  writable,
  items,
}: {
  tenantId: string;
  writable: boolean;
  items: Item[];
}) {
  const csrf = useCsrf();
  const queryClient = useQueryClient();
  const [selectedBomId, setSelectedBomId] = useState<string | null>(null);
  const [viewVersion, setViewVersion] = useState<number | "">("");
  const {
    data: boms = [],
    isPending,
    isError,
  } = useQuery({
    queryKey: ["boms", tenantId],
    queryFn: () => listBoms("", tenantId),
    retry: false,
  });
  const { data: latest } = useQuery({
    queryKey: ["bom", tenantId, selectedBomId],
    queryFn: () => getBom("", tenantId, selectedBomId!),
    enabled: Boolean(selectedBomId),
    retry: false,
  });
  const { data: oldVersion, isPending: oldPending } = useQuery({
    queryKey: ["bom-version", tenantId, selectedBomId, viewVersion],
    queryFn: () => getBomVersion("", tenantId, selectedBomId!, Number(viewVersion)),
    enabled: Boolean(selectedBomId) && viewVersion !== "" && Number(viewVersion) > 0,
    retry: false,
  });

  const itemName = (itemId: string): string => {
    const item = items.find((i) => i.id === itemId);
    return item ? `${item.name} (${item.code})` : itemId;
  };

  return (
    <section className="mt-8">
      <h2 className="text-lg font-medium text-slate-900">Định mức (BOM)</h2>
      {isPending ? (
        <p className="mt-2 text-slate-600">Đang tải BOM…</p>
      ) : isError ? (
        <p className="mt-2 text-sm text-red-800">Không tải được BOM.</p>
      ) : boms.length === 0 ? (
        <p className="mt-2 text-slate-600">Chưa có BOM nào.</p>
      ) : (
        <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="border-b border-slate-200 px-4 py-2">Vật tư</th>
              <th className="border-b border-slate-200 px-4 py-2">Phiên bản mới nhất</th>
              <th className="border-b border-slate-200 px-4 py-2">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {boms.map((bom) => (
              <tr key={bom.id} className="border-b border-slate-100 last:border-0">
                <td className="px-4 py-2 font-medium">{itemName(bom.itemId)}</td>
                <td className="px-4 py-2">v{bom.version}</td>
                <td className="px-4 py-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelectedBomId(bom.id);
                      setViewVersion("");
                    }}
                  >
                    Xem
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selectedBomId && latest && (
        <BomDetail
          bom={latest}
          items={items}
          writable={writable}
          tenantId={tenantId}
          csrf={csrf}
          viewVersion={viewVersion}
          setViewVersion={setViewVersion}
          oldVersion={oldVersion}
          oldPending={oldPending}
          itemName={itemName}
          onUpdated={() => {
            void queryClient.invalidateQueries({ queryKey: ["boms", tenantId] });
            void queryClient.invalidateQueries({
              queryKey: ["bom", tenantId, selectedBomId],
            });
          }}
        />
      )}

      {writable && (
        <CreateBomForm
          tenantId={tenantId}
          items={items}
          csrf={csrf}
          onCreated={() => {
            void queryClient.invalidateQueries({ queryKey: ["boms", tenantId] });
          }}
        />
      )}
    </section>
  );
}

function BomLinesView({ bom, itemName }: { bom: BomVersion; itemName: (id: string) => string }) {
  return (
    <table className="mt-2 w-full border-collapse rounded-md border border-slate-200 bg-white text-left text-sm">
      <thead>
        <tr className="bg-slate-100">
          <th className="border-b border-slate-200 px-4 py-2">Vật tư thành phần</th>
          <th className="border-b border-slate-200 px-4 py-2">Số lượng</th>
          <th className="border-b border-slate-200 px-4 py-2">Đơn vị</th>
        </tr>
      </thead>
      <tbody>
        {bom.lines.map((line, index) => (
          <tr
            key={`${line.componentItemId}-${index}`}
            className="border-b border-slate-100 last:border-0"
          >
            <td className="px-4 py-2">{itemName(line.componentItemId)}</td>
            <td className="px-4 py-2">{line.qty}</td>
            <td className="px-4 py-2">{line.uom}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function BomDetail({
  bom,
  items,
  writable,
  tenantId,
  csrf,
  viewVersion,
  setViewVersion,
  oldVersion,
  oldPending,
  itemName,
  onUpdated,
}: {
  bom: BomVersion;
  items: Item[];
  writable: boolean;
  tenantId: string;
  csrf: string | undefined;
  viewVersion: number | "";
  setViewVersion: (v: number | "") => void;
  oldVersion: BomVersion | undefined;
  oldPending: boolean;
  itemName: (id: string) => string;
  onUpdated: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const form = useForm<BomUpdateForm>({
    resolver: zodResolver(bomUpdateSchema),
    defaultValues: { lines: bom.lines },
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "lines" });
  const updateMutation = useMutation({
    mutationFn: (values: BomUpdateForm) => updateBom("", tenantId, bom.id, values, csrf!),
    onSuccess: () => {
      setEditing(false);
      onUpdated();
    },
  });

  return (
    <div className="mt-4 rounded-md border border-slate-200 bg-white p-4">
      <h3 className="font-medium text-slate-900">
        BOM của {itemName(bom.itemId)} — phiên bản mới nhất: v{bom.version}
      </h3>
      <BomLinesView bom={bom} itemName={itemName} />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <label htmlFor="bom-version" className="text-sm text-slate-700">
          Xem phiên bản cũ:
        </label>
        <input
          id="bom-version"
          type="number"
          min={1}
          max={Math.max(1, bom.version - 1)}
          placeholder="VD: 1"
          className="w-24 rounded-md border border-slate-300 px-2 py-1 text-sm"
          value={viewVersion}
          onChange={(event) => {
            const value = event.target.value;
            setViewVersion(value === "" ? "" : Number(value));
          }}
        />
        <span className="text-xs text-slate-500">Phiên bản cũ chỉ xem, không sửa được.</span>
      </div>
      {oldPending && <p className="mt-2 text-sm text-slate-600">Đang tải phiên bản…</p>}
      {oldVersion && (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm font-medium text-amber-900">
            Phiên bản v{oldVersion.version} (chỉ xem)
          </p>
          <BomLinesView bom={oldVersion} itemName={itemName} />
        </div>
      )}

      {writable && !editing && (
        <Button
          className="mt-4"
          size="sm"
          variant="outline"
          onClick={() => {
            form.reset({ lines: bom.lines });
            setEditing(true);
          }}
        >
          Sửa BOM (tạo phiên bản mới)
        </Button>
      )}
      {writable && editing && (
        <form
          className="mt-4 space-y-3"
          onSubmit={form.handleSubmit((values) => updateMutation.mutate(values))}
        >
          <p className="text-sm text-slate-600">
            Lưu sẽ tạo phiên bản v{bom.version + 1}; phiên bản cũ vẫn xem được.
          </p>
          {fields.map((field, index) => (
            <div key={field.id} className="flex flex-wrap items-end gap-2">
              <label className="block text-sm">
                <span className="text-slate-700">Vật tư thành phần</span>
                <select
                  className="mt-1 rounded-md border border-slate-300 px-2 py-1"
                  {...form.register(`lines.${index}.componentItemId` as const)}
                >
                  <option value="">— Chọn —</option>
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
                  step="any"
                  min={0}
                  className="mt-1 w-24 rounded-md border border-slate-300 px-2 py-1"
                  {...form.register(`lines.${index}.qty` as const, { valueAsNumber: true })}
                />
              </label>
              <label className="block text-sm">
                <span className="text-slate-700">Đơn vị</span>
                <input
                  className="mt-1 w-24 rounded-md border border-slate-300 px-2 py-1"
                  {...form.register(`lines.${index}.uom` as const)}
                />
              </label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={fields.length <= 1}
                onClick={() => remove(index)}
              >
                Xóa dòng
              </Button>
            </div>
          ))}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => append({ componentItemId: "", qty: 1, uom: "cai" })}
            >
              Thêm dòng
            </Button>
            <Button type="submit" size="sm" disabled={!csrf || updateMutation.isPending}>
              Lưu phiên bản mới
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing(false)}>
              Hủy
            </Button>
          </div>
          {updateMutation.isError && <p className="text-sm text-red-800">Không lưu được BOM.</p>}
        </form>
      )}
    </div>
  );
}

function CreateBomForm({
  tenantId,
  items,
  csrf,
  onCreated,
}: {
  tenantId: string;
  items: Item[];
  csrf: string | undefined;
  onCreated: () => void;
}) {
  const form = useForm<BomForm>({
    resolver: zodResolver(bomSchema),
    defaultValues: {
      itemId: "",
      lines: [{ componentItemId: "", qty: 1, uom: "cai" }],
    },
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "lines" });
  const createMutation = useMutation({
    mutationFn: (values: BomForm) => createBom("", tenantId, values, csrf!),
    onSuccess: () => {
      form.reset({ itemId: "", lines: [{ componentItemId: "", qty: 1, uom: "cai" }] });
      onCreated();
    },
  });
  return (
    <form
      className="mt-4 space-y-3 rounded-md border border-slate-200 bg-white p-4"
      onSubmit={form.handleSubmit((values) => createMutation.mutate(values))}
    >
      <h3 className="font-medium text-slate-900">Thêm BOM mới</h3>
      <label className="block text-sm">
        <span className="text-slate-700">Vật tư</span>
        <select
          className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
          {...form.register("itemId")}
        >
          <option value="">— Chọn vật tư —</option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.code})
            </option>
          ))}
        </select>
      </label>
      {fields.map((field, index) => (
        <div key={field.id} className="flex flex-wrap items-end gap-2">
          <label className="block text-sm">
            <span className="text-slate-700">Vật tư thành phần</span>
            <select
              className="mt-1 rounded-md border border-slate-300 px-2 py-1"
              {...form.register(`lines.${index}.componentItemId` as const)}
            >
              <option value="">— Chọn —</option>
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
              step="any"
              min={0}
              className="mt-1 w-24 rounded-md border border-slate-300 px-2 py-1"
              {...form.register(`lines.${index}.qty` as const, { valueAsNumber: true })}
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Đơn vị</span>
            <input
              className="mt-1 w-24 rounded-md border border-slate-300 px-2 py-1"
              {...form.register(`lines.${index}.uom` as const)}
            />
          </label>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={fields.length <= 1}
            onClick={() => remove(index)}
          >
            Xóa dòng
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => append({ componentItemId: "", qty: 1, uom: "cai" })}
        >
          Thêm dòng
        </Button>
        <Button type="submit" size="sm" disabled={!csrf || createMutation.isPending}>
          Thêm BOM
        </Button>
      </div>
      {createMutation.isError && <p className="text-sm text-red-800">Không thêm được BOM.</p>}
    </form>
  );
}
