import type { CellValue } from "@/lib/db/types";
import { formatNumber, interpolate } from "@/lib/i18n/format";
import { useI18n } from "./I18nProvider";

type SortState = { readonly column: string; readonly direction: "asc" | "desc" } | null;

type ResultTableProps = {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly CellValue[])[];
  readonly label: string;
  readonly sort?: SortState;
  readonly onSort?: (column: string) => void;
  readonly onEditRow?: (rowIndex: number) => void;
  readonly onDeleteRow?: (rowIndex: number) => void;
};

export function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? String(value);
}

export default function ResultTable({ columns, rows, label, sort = null, onSort, onEditRow, onDeleteRow }: ResultTableProps) {
  const { locale, dict } = useI18n();
  return (
    <div className="max-h-[55dvh] overflow-auto" role="region" aria-label={label} tabIndex={0}>
      <table className="min-w-full border-collapse text-left text-sm">
        <thead className="sticky top-0 bg-slate-950 text-xs uppercase tracking-wide text-slate-400">
          <tr>
            {columns.map((column) => {
              const direction = sort?.column === column ? sort.direction : undefined;
              return (
                <th
                  aria-sort={direction === undefined ? undefined : direction === "asc" ? "ascending" : "descending"}
                  className="whitespace-nowrap border-b border-slate-800 px-4 py-3 font-medium"
                  key={column}
                  scope="col"
                >
                  {onSort === undefined ? column : (
                    <button className="min-h-8 rounded px-1 text-left hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => onSort(column)} type="button">
                      {column}{direction === undefined ? "" : direction === "asc" ? " ↑" : " ↓"}
                    </button>
                  )}
                </th>
              );
            })}
            {onEditRow !== undefined && onDeleteRow !== undefined ? <th className="whitespace-nowrap border-b border-slate-800 px-4 py-3 font-medium" scope="col">{dict.browser.rowActions}</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr className="border-b border-slate-800/70 last:border-0" key={rowIndex}>
              {columns.map((column, columnIndex) => (
                <td className="max-w-[12rem] truncate px-4 py-3 font-mono text-xs text-slate-300 sm:max-w-[32rem]" key={`${column}-${columnIndex}`} title={displayValue(row[columnIndex])}>
                  {displayValue(row[columnIndex])}
                </td>
              ))}
              {onEditRow !== undefined && onDeleteRow !== undefined ? (
                <td className="whitespace-nowrap px-4 py-2">
                  <div className="flex gap-2">
                    <button className="min-h-11 rounded px-2 text-xs text-cyan-300 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => onEditRow(rowIndex)} type="button">
                      {interpolate(dict.browser.editRow, { number: formatNumber(locale, rowIndex + 1) })}
                    </button>
                    <button className="min-h-11 rounded px-2 text-xs text-rose-300 focus-visible:outline-2 focus-visible:outline-rose-300" onClick={() => onDeleteRow(rowIndex)} type="button">
                      {interpolate(dict.browser.deleteRowNumber, { number: formatNumber(locale, rowIndex + 1) })}
                    </button>
                  </div>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}