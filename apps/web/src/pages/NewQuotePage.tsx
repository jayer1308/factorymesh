import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { createQuote, listItems, listPartners } from "@factorymesh/api-client";
import { Button } from "@factorymesh/ui";
import { canCreateSales, selectedRole, useAuthMe, useCsrfToken } from "../lib/session.js";
import TenantSelector from "../components/TenantSelector.js";
import BoxUnitSelect from "../components/BoxUnitSelect.js";
import { toLineInput } from "../lib/box-unit.js";

const quoteLineSchema = z.object({
  itemId: z.string().min(1, "Chọn vật tư."),
  qty: z.number().int().positive("Số lượng phải lớn hơn 0."),
  // "" = đơn vị gốc; "box-of-10" = thùng 10 (qty là số thùng, đơn giá/thùng).
  uom: z.enum(["", "box-of-10"]),
  unitPrice: z.number().nonnegative("Đơn giá không được âm."),
});
const quoteSchema = z.object({
  partnerId: z.string().min(1, "Chọn khách hàng."),
  lines: z.array(quoteLineSchema).min(1, "Báo giá cần ít nhất một dòng."),
});
type QuoteForm = z.infer<typeof quoteSchema>;

export default function NewQuotePage() {
  const { data: me, isPending: mePending } = useAuthMe();
  const tenantId = me?.selectedTenantId ?? null;
  const role = selectedRole(me);
  const canCreate = canCreateSales(me);
  const { data: csrf } = useCsrfToken(Boolean(me?.authenticated));
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: partners = [] } = useQuery({
    queryKey: ["partners", tenantId],
    queryFn: () => listPartners("", tenantId!),
    enabled: Boolean(tenantId),
    retry: false,
  });
  const { data: items = [] } = useQuery({
    queryKey: ["items", tenantId],
    queryFn: () => listItems("", tenantId!),
    enabled: Boolean(tenantId),
    retry: false,
  });

  const form = useForm<QuoteForm>({
    resolver: zodResolver(quoteSchema),
    defaultValues: { partnerId: "", lines: [{ itemId: "", qty: 1, uom: "", unitPrice: 0 }] },
  });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "lines" });

  const createMutation = useMutation({
    mutationFn: (values: QuoteForm) =>
      createQuote(
        "",
        tenantId!,
        { partnerId: values.partnerId, lines: values.lines.map(toLineInput) },
        csrf!,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["quotes", tenantId] });
      void navigate("/sales");
    },
  });

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-2xl font-bold text-slate-900">Tạo báo giá mới</h1>
      <p className="mt-1 text-sm text-slate-600">
        Báo giá được xác nhận rồi chuyển thành đơn hàng.
      </p>

      {mePending ? (
        <p className="mt-6 text-slate-600">Đang tải…</p>
      ) : !me || !me.authenticated ? (
        <p className="mt-6 text-sm text-slate-700">
          Vui lòng{" "}
          <Link to="/login" className="text-slate-900 underline">
            đăng nhập
          </Link>{" "}
          để tạo báo giá.
        </p>
      ) : !tenantId ? (
        <div className="mt-4">
          <TenantSelector me={me} />
          <p className="mt-6 text-sm text-slate-700">Vui lòng chọn một tổ chức.</p>
        </div>
      ) : !canCreate ? (
        <>
          <div className="mt-4">
            <TenantSelector me={me} />
          </div>
          <p className="mt-6 text-sm text-slate-700">
            Vai trò {role} chỉ xem, không được tạo báo giá.
          </p>
        </>
      ) : (
        <>
          <div className="mt-4">
            <TenantSelector me={me} />
          </div>
          <form
            className="mt-6 space-y-3 rounded-md border border-slate-200 bg-white p-4"
            onSubmit={form.handleSubmit((values) => createMutation.mutate(values))}
          >
            <label className="block text-sm">
              <span className="text-slate-700">Khách hàng</span>
              <select
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1"
                {...form.register("partnerId")}
              >
                <option value="">— Chọn khách hàng —</option>
                {partners
                  .filter((p) => p.type === "customer")
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.code})
                    </option>
                  ))}
              </select>
              {form.formState.errors.partnerId && (
                <span className="text-xs text-red-800">
                  {form.formState.errors.partnerId.message}
                </span>
              )}
            </label>
            {fields.map((field, index) => (
              <div key={field.id} className="flex flex-wrap items-end gap-2">
                <label className="block text-sm">
                  <span className="text-slate-700">Vật tư</span>
                  <select
                    className="mt-1 rounded-md border border-slate-300 px-2 py-1"
                    {...form.register(`lines.${index}.itemId` as const)}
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
                    min={1}
                    className="mt-1 w-24 rounded-md border border-slate-300 px-2 py-1"
                    {...form.register(`lines.${index}.qty` as const, { valueAsNumber: true })}
                  />
                </label>
                <BoxUnitSelect
                  data-testid={`quote-line-uom-${index}`}
                  {...form.register(`lines.${index}.uom` as const)}
                />
                <label className="block text-sm">
                  <span className="text-slate-700">Đơn giá</span>
                  <input
                    type="number"
                    min={0}
                    className="mt-1 w-32 rounded-md border border-slate-300 px-2 py-1"
                    {...form.register(`lines.${index}.unitPrice` as const, {
                      valueAsNumber: true,
                    })}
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
                onClick={() => append({ itemId: "", qty: 1, uom: "", unitPrice: 0 })}
              >
                Thêm dòng
              </Button>
              <Button type="submit" size="sm" disabled={!csrf || createMutation.isPending}>
                Tạo báo giá
              </Button>
              <Link to="/sales" className="text-sm text-slate-700 underline self-center">
                Hủy
              </Link>
            </div>
            {createMutation.isError && (
              <p className="text-sm text-red-800">Không tạo được báo giá.</p>
            )}
          </form>
        </>
      )}
    </main>
  );
}
