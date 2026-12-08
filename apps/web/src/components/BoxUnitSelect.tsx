import type { SelectHTMLAttributes } from "react";

/**
 * Per-line unit selector (Intervention 1): the item's base unit, or
 * "Thùng 10" (1 thùng = 10 đơn vị gốc; số lượng là số thùng, đơn giá
 * tính theo thùng). Spread react-hook-form's register() result onto it.
 */
export default function BoxUnitSelect(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <label className="block text-sm">
      <span className="text-slate-700">Đơn vị</span>
      <select className="mt-1 rounded-md border border-slate-300 px-2 py-1" {...props}>
        <option value="">Đơn vị gốc</option>
        <option value="box-of-10">Thùng 10</option>
      </select>
    </label>
  );
}
