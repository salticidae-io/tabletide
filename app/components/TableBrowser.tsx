"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { browseOperatorSchema, type BrowseFilter, type BrowseOperator, type BrowseResult, type CellValue, type ColumnDescription, type DatabaseEngine, type RowMutation, type RowValues, type TableStructure } from "@/lib/db/types";
import { toCellValue } from "@/lib/db/serialize";
import { formatNumber, interpolate, plural } from "@/lib/i18n/format";
import ExportControls from "./ExportControls";
import ResultTable from "./ResultTable";
import RowEditor from "./RowEditor";
import { translateApiError, useI18n } from "./I18nProvider";

const browseResponseSchema = z.object({
  data: z.object({
    columns: z.array(z.string()),
    rows: z.array(z.array(z.unknown())),
    page: z.number().int(),
    pageSize: z.number().int(),
    hasMore: z.boolean(),
  }).strict(),
}).strict();
const errorSchema = z.object({ error: z.object({ code: z.string().optional(), message: z.string() }) });
const mutationResponseSchema = z.object({ data: z.object({ affectedRows: z.number().nullable() }) });
const nullOperators = new Set<BrowseOperator>(["IS NULL", "IS NOT NULL"]);

type EditorState = { readonly mode: "insert" } | { readonly mode: "update"; readonly rowIndex: number; readonly row: readonly CellValue[] };
type DeleteState = { readonly rowIndex: number; readonly row: readonly CellValue[] };

type TableBrowserProps = {
  readonly engine: DatabaseEngine;
  readonly database: string;
  readonly table: string;
  readonly columns: readonly ColumnDescription[];
  readonly pageSize: number;
  readonly structure: TableStructure | null;
  readonly readOnly: boolean;
  readonly refreshToken: number;
};

export default function TableBrowser({ engine, database, table, columns, pageSize, structure, readOnly, refreshToken }: TableBrowserProps) {
  const { locale, dict } = useI18n();
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<{ readonly column: string; readonly direction: "asc" | "desc" } | null>(null);
  const [filters, setFilters] = useState<readonly BrowseFilter[]>([]);
  const [filterColumn, setFilterColumn] = useState("");
  const [filterOperator, setFilterOperator] = useState<BrowseOperator>("=");
  const [filterValue, setFilterValue] = useState("");
  const [result, setResult] = useState<BrowseResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DeleteState | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const primaryKey = structure?.indexes.find((index) => index.primary)?.columns ?? structure?.columns.filter((column) => column.key === "PRI").map(({ name }) => name) ?? [];

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const body = {
      database,
      table,
      page,
      pageSize,
      filters,
      ...(sort === null ? {} : { sort }),
    };

    void fetch("/api/browse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
    }).then(async (response) => {
      let payload: unknown;
      try {
        payload = await response.json();
      } catch (cause) {
        throw new Error(dict.errors.SERVER_INVALID_RESPONSE, { cause });
      }
      if (!response.ok) {
        const parsedError = errorSchema.safeParse(payload);
        throw new Error(parsedError.success
          ? translateApiError(dict, parsedError.data.error.code, parsedError.data.error.message)
          : dict.errors.BROWSE_FAILED);
      }
      const parsed = browseResponseSchema.safeParse(payload);
      if (!parsed.success) throw new Error(dict.errors.SERVER_UNEXPECTED_RESPONSE);
      const data: BrowseResult = {
        ...parsed.data.data,
        rows: parsed.data.data.rows.map((row) => row.map(toCellValue)),
      };
      if (active) setResult(data);
    }).catch((cause: unknown) => {
      if (active && !controller.signal.aborted) {
        const message = cause instanceof Error ? cause.message : dict.errors.BROWSE_FAILED;
        setError(message);
      }
    }).finally(() => {
      if (active) setLoading(false);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [database, table, page, pageSize, sort, filters, reloadVersion, refreshToken, dict]);

  async function saveRow(values: RowValues): Promise<void> {
    if (editor === null) return;
    let mutation: RowMutation;
    if (editor.mode === "insert") {
      mutation = { kind: "insert", values };
    } else {
      const keyEntries = primaryKey.flatMap((name) => {
        const index = result?.columns.indexOf(name) ?? -1;
        const value = index < 0 ? undefined : editor.row[index];
        if (value === undefined || value === null) return [];
        return [[name, String(value)] as const];
      });
      mutation = { kind: "update", key: Object.fromEntries(keyEntries), values };
    }
    await submitMutation(mutation);
  }

  async function submitMutation(mutation: RowMutation): Promise<void> {
    setError("");
    setLoading(true);
    try {
      const response = await fetch("/api/rows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ database, table, mutation }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        const parsedError = errorSchema.safeParse(payload);
        throw new Error(parsedError.success
          ? translateApiError(dict, parsedError.data.error.code, parsedError.data.error.message)
          : dict.errors.SAVE_ROW_FAILED);
      }
      if (!mutationResponseSchema.safeParse(payload).success) throw new Error(dict.errors.SERVER_UNEXPECTED_RESPONSE);
      setEditor(null);
      setPendingDelete(null);
      setReloadVersion((version) => version + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : dict.errors.SAVE_ROW_FAILED);
      setLoading(false);
    }
  }

  function rowKey(row: readonly CellValue[]): RowValues {
    return Object.fromEntries(primaryKey.flatMap((name) => {
      const index = result?.columns.indexOf(name) ?? -1;
      const value = index < 0 ? undefined : row[index];
      return value === undefined ? [] : [[name, value === null ? null : String(value)] as const];
    }));
  }

  function addFilter(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (filterColumn === "") return;
    setLoading(true);
    setError("");
    setFilters((current) => [...current, {
      column: filterColumn,
      operator: filterOperator,
      ...(nullOperators.has(filterOperator) ? {} : { value: filterValue }),
    }]);
    setPage(0);
    setFilterValue("");
  }

  function toggleSort(column: string): void {
    setLoading(true);
    setError("");
    setSort((current) => current?.column === column
      ? { column, direction: current.direction === "asc" ? "desc" : "asc" }
      : { column, direction: "asc" });
    setPage(0);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-400">{primaryKey.length === 0 ? dict.browser.noPrimaryKey : dict.browser.primaryKeyHelp}</p>
        {!readOnly ? (
          <button className="min-h-11 rounded-lg bg-cyan-400 px-4 text-sm font-semibold text-slate-950 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => setEditor({ mode: "insert" })} type="button">
            {dict.browser.insertRow}
          </button>
        ) : null}
      </div>
      {editor ? (
        <RowEditor
          key={`${editor.mode}-${editor.mode === "update" ? editor.rowIndex : "new"}`}
          columns={columns}
          mode={editor.mode}
          nullableColumns={structure?.columns.filter((column) => column.nullable).map(({ name }) => name) ?? []}
          onCancel={() => setEditor(null)}
          onSave={(values) => void saveRow(values)}
          primaryKey={primaryKey}
          row={editor.mode === "update" ? editor.row : undefined}
        />
      ) : null}
      {pendingDelete ? (
        <section aria-describedby="delete-row-description" aria-labelledby="delete-row-heading" aria-modal="true" className="rounded-xl border border-rose-800 bg-rose-950/50 p-4" role="alertdialog">
          <h3 className="font-semibold" id="delete-row-heading">{interpolate(dict.browser.deleteRowQuestion, { number: formatNumber(locale, pendingDelete.rowIndex + 1) })}</h3>
          <p className="mt-1 text-sm text-slate-300" id="delete-row-description">{dict.browser.deleteUndo}</p>
          <div className="mt-3 flex gap-2">
            <button className="min-h-11 rounded-lg bg-rose-700 px-4 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-white" onClick={() => void submitMutation({ kind: "delete", key: rowKey(pendingDelete.row) })} type="button">{dict.browser.deleteRow}</button>
            <button className="min-h-11 rounded-lg border border-slate-700 px-4 text-sm text-slate-100 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => setPendingDelete(null)} type="button">{dict.common.cancel}</button>
          </div>
        </section>
      ) : null}
      <form className="rounded-xl border border-slate-800 bg-slate-950/60 p-4" onSubmit={addFilter}>
        <h3 className="text-sm font-semibold">{dict.browser.filterRows}</h3>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-xs text-slate-400">
            {dict.browser.column}
            <select className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-950 px-3 text-base text-slate-200 sm:text-sm" onChange={(event) => setFilterColumn(event.target.value)} value={filterColumn}>
              <option value="">{dict.browser.chooseColumn}</option>
              {columns.map(({ name }) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-400">
            {dict.browser.operator}
            <select className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-950 px-3 text-base text-slate-200 sm:text-sm" onChange={(event) => setFilterOperator(browseOperatorSchema.parse(event.target.value))} value={filterOperator}>
              {browseOperatorSchema.options.map((operator) => <option key={operator} value={operator}>{operator}</option>)}
            </select>
          </label>
          {!nullOperators.has(filterOperator) ? (
            <label className="text-xs text-slate-400">
              {dict.browser.value}
              <input className="mt-1 block min-h-11 w-52 rounded-lg border border-slate-700 bg-slate-950 px-3 text-base text-slate-200 sm:text-sm" onChange={(event) => setFilterValue(event.target.value)} value={filterValue} />
            </label>
          ) : null}
          <button className="min-h-11 rounded-lg bg-slate-700 px-4 text-sm font-medium hover:bg-slate-600 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-cyan-300" disabled={columns.length === 0 || filterColumn === ""} type="submit">{dict.browser.addFilter}</button>
        </div>
        {filters.length > 0 ? (
          <ul aria-label={dict.browser.activeFilters} className="mt-3 flex flex-wrap gap-2">
            {filters.map((filter, index) => (
              <li className="flex items-center gap-2 rounded-full border border-slate-700 px-3 py-1 text-xs text-slate-300" key={`${filter.column}-${index}`}>
                <span>{filter.column} {filter.operator}{filter.value === undefined ? "" : ` ${filter.value}`}</span>
                <button aria-label={interpolate(dict.browser.removeFilter, { column: filter.column })} className="font-semibold text-cyan-300 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => {
                  setLoading(true);
                  setError("");
                  setFilters((current) => current.filter((_, filterIndex) => filterIndex !== index));
                  setPage(0);
                }} type="button">×</button>
              </li>
            ))}
          </ul>
        ) : null}
      </form>

      <section aria-labelledby="browse-results-heading" aria-busy={loading} className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div>
            <h3 id="browse-results-heading" className="text-sm font-medium">{dict.browser.tableRows}</h3>
            <p className="mt-1 text-xs text-slate-400">{interpolate(dict.browser.page, { number: formatNumber(locale, page + 1) })}{result ? ` · ${plural(locale, result.rows.length, dict.manager.rowCount)}` : ""}</p>
          </div>
          {result ? <ExportControls engine={engine} result={result} defaultTableName={table} filePrefix={`${table}-page-${page + 1}`} /> : null}
        </div>
        <p className={error ? "px-4 py-3 text-sm text-rose-200" : "sr-only"} role="alert">{error}</p>
        <p aria-live="polite" className="sr-only" role="status">{loading ? dict.browser.loadingRows : result ? plural(locale, result.rows.length, dict.browser.rowsLoaded) : ""}</p>
        {loading ? <p className="px-4 py-8 text-center text-sm text-slate-400">{dict.browser.loadingRows}</p> : error ? null : result && result.columns.length > 0 ? (
          <ResultTable
            columns={result.columns}
            label={dict.browser.browsedRows}
            onDeleteRow={!readOnly && primaryKey.length > 0 ? (rowIndex) => setPendingDelete({ rowIndex, row: result.rows[rowIndex] ?? [] }) : undefined}
            onEditRow={!readOnly && primaryKey.length > 0 ? (rowIndex) => setEditor({ mode: "update", rowIndex, row: result.rows[rowIndex] ?? [] }) : undefined}
            onSort={toggleSort}
            rows={result.rows}
            sort={sort}
          />
        ) : <p className="px-4 py-8 text-center text-sm text-slate-400">{dict.browser.noRows}</p>}
        <div className="flex items-center justify-between border-t border-slate-800 px-4 py-3">
          <button className="min-h-11 rounded-lg border border-slate-700 px-4 text-sm disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-cyan-300" disabled={page === 0 || loading} onClick={() => {
            setLoading(true);
            setError("");
            setPage((current) => Math.max(0, current - 1));
          }} type="button">{dict.browser.previousPage}</button>
          <button className="min-h-11 rounded-lg border border-slate-700 px-4 text-sm disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-cyan-300" disabled={!result?.hasMore || loading} onClick={() => {
            setLoading(true);
            setError("");
            setPage((current) => current + 1);
          }} type="button">{dict.browser.nextPage}</button>
        </div>
      </section>
    </div>
  );
}