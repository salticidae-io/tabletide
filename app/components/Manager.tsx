"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import type { CellValue, TableStructure } from "@/lib/db/types";
import { toCellValue } from "@/lib/db/serialize";
import {
  deleteSavedQuery,
  loadQueryHistory,
  recordRecentQuery,
  saveQuery,
  type QueryHistory,
  type QueryHistoryStorage,
} from "@/lib/queryHistory";
import ExportControls from "./ExportControls";
import QueryHistoryPanel from "./QueryHistory";
import ResultTable from "./ResultTable";
import SqlEditor from "./SqlEditor";
import TablePanel from "./TablePanel";
import DumpExport from "./DumpExport";
import ThemeToggle from "./ThemeToggle";

const databaseListSchema = z.object({ data: z.array(z.string()) });
const tableListSchema = z.object({ data: z.array(z.string()) });
const columnListSchema = z.object({ data: z.array(z.object({ name: z.string(), type: z.string() })) });
const queryResponseSchema = z.object({
  data: z.object({
    statements: z.array(z.discriminatedUnion("ok", [
      z.object({
        sql: z.string(),
        ok: z.literal(true),
        result: z.object({
          columns: z.array(z.string()),
          rows: z.array(z.array(z.unknown())),
          rowCount: z.number(),
          limited: z.boolean(),
        }),
      }),
      z.object({ sql: z.string(), ok: z.literal(false), error: z.string() }),
    ])),
  }),
});
const structureResponseSchema = z.object({
  data: z.object({
    columns: z.array(z.object({
      name: z.string(),
      type: z.string(),
      nullable: z.boolean(),
      key: z.string(),
      default: z.string().nullable(),
      extra: z.string(),
    })),
    indexes: z.array(z.object({
      name: z.string(),
      columns: z.array(z.string()),
      unique: z.boolean(),
      primary: z.boolean(),
      type: z.string(),
    })),
    info: z.object({
      engine: z.string().nullable(),
      rows: z.string().nullable(),
      sizeBytes: z.string().nullable(),
      comment: z.string().nullable(),
    }),
    createStatement: z.string(),
  }),
});
const errorSchema = z.object({ error: z.object({ message: z.string() }) });

type QueryResult = {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly CellValue[])[];
  readonly rowCount: number;
  readonly limited: boolean;
};
type StatementResult =
  | { readonly sql: string; readonly ok: true; readonly result: QueryResult }
  | { readonly sql: string; readonly ok: false; readonly error: string };
type Column = z.infer<typeof columnListSchema>["data"][number];

function browserStorage(): QueryHistoryStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

async function fetchJson<T>(url: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  let value: unknown;
  try {
    value = await response.json();
  } catch (error) {
    throw new Error("The server returned an invalid response.", { cause: error });
  }

  if (!response.ok) {
    const parsedError = errorSchema.safeParse(value);
    throw new Error(parsedError.success ? parsedError.data.error.message : "The request could not be completed.");
  }

  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error("The server returned an unexpected response.");
  return parsed.data;
}

function quoteIdentifier(value: string): string {
  return `\`${value.replaceAll("`", "``")}\``;
}

type ManagerProps = {
  readonly engine?: "mysql" | "clickhouse";
  readonly connectionKey?: string;
  readonly browsePageSize?: number;
  readonly readOnly?: boolean;
};

export default function Manager({ engine = "mysql", connectionKey = "default-connection", browsePageSize = 50, readOnly = false }: ManagerProps) {
  const router = useRouter();
  const [databases, setDatabases] = useState<readonly string[]>([]);
  const [tables, setTables] = useState<readonly string[]>([]);
  const [columns, setColumns] = useState<readonly Column[]>([]);
  const [structure, setStructure] = useState<TableStructure | null>(null);
  const [structureLoading, setStructureLoading] = useState(false);
  const [history, setHistory] = useState<QueryHistory>({ recent: [], saved: [] });
  const [selectedDatabase, setSelectedDatabase] = useState("");
  const [selectedTable, setSelectedTable] = useState("");
  const [sql, setSql] = useState("SELECT 1");
  const [results, setResults] = useState<readonly StatementResult[] | null>(null);
  const [message, setMessage] = useState("");
  const [loadingSchema, setLoadingSchema] = useState(true);
  const [runningQuery, setRunningQuery] = useState(false);
  const [mobileExplorerOpen, setMobileExplorerOpen] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  const statusMessage = loadingSchema
    ? "Loading databases…"
    : runningQuery
      ? "Running query…"
      : results
        ? results.length === 1 && results[0]?.ok
          ? `${results[0].result.rowCount} rows returned`
          : `${results.filter((statement) => statement.ok).length} statements completed · ${results.reduce((count, statement) => count + (statement.ok ? statement.result.rowCount : 0), 0)} rows`
        : "";

  useEffect(() => {
    let active = true;
    void fetchJson("/api/schema?type=databases", databaseListSchema)
      .then(({ data }) => {
        if (active) setDatabases(data);
      })
      .catch((error: unknown) => {
        if (active) setMessage(error instanceof Error ? error.message : "Unable to load databases.");
      })
      .finally(() => {
        if (active) setLoadingSchema(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setHistory(loadQueryHistory(browserStorage(), connectionKey));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [connectionKey]);

  async function selectDatabase(database: string): Promise<void> {
    setSelectedDatabase(database);
    setSelectedTable("");
    setTables([]);
    setColumns([]);
    setStructure(null);
    setMessage("");
    try {
      const { data } = await fetchJson(
        `/api/schema?type=tables&database=${encodeURIComponent(database)}`,
        tableListSchema,
      );
      setTables(data);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to load tables.");
    }
  }

  async function selectTable(table: string): Promise<void> {
    if (!selectedDatabase) return;
    setSelectedTable(table);
    setStructure(null);
    setStructureLoading(false);
    setMobileExplorerOpen(false);
    setMessage("");
    setStructureLoading(true);
    try {
      const [columnResult, structureResult] = await Promise.all([
        fetchJson(`/api/schema?type=columns&database=${encodeURIComponent(selectedDatabase)}&table=${encodeURIComponent(table)}`, columnListSchema),
        fetchJson(`/api/schema?type=structure&database=${encodeURIComponent(selectedDatabase)}&table=${encodeURIComponent(table)}`, structureResponseSchema),
      ]);
      setColumns(columnResult.data);
      setStructure(structureResult.data);
      setSql(`SELECT * FROM ${quoteIdentifier(table)} LIMIT 100`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to load table columns.");
    } finally {
      setStructureLoading(false);
    }
  }

  async function runQuery(mode: "run" | "explain" = "run"): Promise<void> {
    setRunningQuery(true);
    setMessage("");
    setResults(null);
    setHistory(recordRecentQuery(browserStorage(), connectionKey, sql));
    try {
      const { data } = await fetchJson("/api/query", queryResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql, mode, ...(selectedDatabase ? { database: selectedDatabase } : {}) }),
      });
      const statementResults: readonly StatementResult[] = data.statements.map((statement) => statement.ok
        ? {
            ...statement,
            result: {
              ...statement.result,
              rows: statement.result.rows.map((row) => row.map(toCellValue)),
            },
          }
        : statement);
      setResults(statementResults);
      const failedIndex = statementResults.findIndex((statement) => !statement.ok);
      const failedStatement = statementResults[failedIndex];
      if (failedStatement !== undefined && !failedStatement.ok) {
        setMessage(`Statement ${failedIndex + 1} failed: ${failedStatement.error}`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The query could not be completed.");
    } finally {
      setRunningQuery(false);
    }
  }

  async function loadStructure(): Promise<void> {
    if (!selectedDatabase || !selectedTable || structureLoading) return;
    setStructureLoading(true);
    try {
      const { data } = await fetchJson(
        `/api/schema?type=structure&database=${encodeURIComponent(selectedDatabase)}&table=${encodeURIComponent(selectedTable)}`,
        structureResponseSchema,
      );
      setStructure(data);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to load table structure.");
    } finally {
      setStructureLoading(false);
    }
  }

  async function refreshWorkspace(): Promise<void> {
    setRefreshToken((version) => version + 1);
    if (!selectedDatabase) return;
    try {
      const { data: nextTables } = await fetchJson(
        `/api/schema?type=tables&database=${encodeURIComponent(selectedDatabase)}`,
        tableListSchema,
      );
      setTables(nextTables);
      if (!nextTables.includes(selectedTable)) {
        setSelectedTable("");
        setColumns([]);
        setStructure(null);
        return;
      }
      const [columnResult, structureResult] = await Promise.all([
        fetchJson(`/api/schema?type=columns&database=${encodeURIComponent(selectedDatabase)}&table=${encodeURIComponent(selectedTable)}`, columnListSchema),
        fetchJson(`/api/schema?type=structure&database=${encodeURIComponent(selectedDatabase)}&table=${encodeURIComponent(selectedTable)}`, structureResponseSchema),
      ]);
      setColumns(columnResult.data);
      setStructure(structureResult.data);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to refresh the selected table.");
    }
  }

  function saveCurrentQuery(name: string): void {
    if (sql.trim() === "") return;
    setHistory(saveQuery(browserStorage(), connectionKey, name, sql, crypto.randomUUID()));
  }

  function removeSavedQuery(id: string): void {
    setHistory(deleteSavedQuery(browserStorage(), connectionKey, id));
  }

  async function logout(): Promise<void> {
    try {
      await fetchJson("/api/logout", z.object({ ok: z.literal(true) }), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      router.replace("/");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to log out.");
    }
  }

  return (
    <div className="min-h-dvh bg-slate-950 text-slate-100">
      <a
        className="sr-only rounded-lg bg-cyan-300 px-4 py-3 font-semibold text-slate-950 focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:outline-2 focus:outline-offset-2 focus:outline-white"
        href="#main-content"
      >
        Skip to query console
      </a>
      <header className="flex min-h-16 flex-wrap items-center justify-between gap-y-2 border-b border-slate-800 px-4 py-2 sm:px-5 lg:px-8">
        <div className="flex items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-xl bg-cyan-400/10 text-cyan-300" aria-hidden="true">
            <span className="font-mono text-lg">T</span>
          </div>
          <div>
            <p className="text-sm font-semibold tracking-wide">tabletide</p>
            <p className="text-xs text-slate-400">Database workspace</p>
          </div>
          {readOnly ? <span className="rounded-full border border-amber-700/70 bg-amber-950/40 px-2.5 py-1 text-xs font-medium text-amber-200">Read-only</span> : null}
        </div>
        <div className="flex items-center gap-2">
          <button
            aria-controls="database-explorer"
            aria-expanded={mobileExplorerOpen}
            className="min-h-11 rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300 transition hover:border-slate-500 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 lg:hidden"
            onClick={() => setMobileExplorerOpen((open) => !open)}
            type="button"
          >
            {mobileExplorerOpen ? "Hide databases" : "Show databases"}
          </button>
          <button
            className="min-h-11 rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300 transition hover:border-slate-500 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300"
            onClick={() => void logout()}
            type="button"
          >
            Sign out
          </button>
          <ThemeToggle />
        </div>
      </header>

      <div className="grid min-h-[calc(100dvh-4rem)] lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside
          id="database-explorer"
          className={`${mobileExplorerOpen ? "block" : "hidden lg:block"} border-b border-slate-800 bg-slate-900/45 p-4 lg:border-r lg:border-b-0`}
        >
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Explorer</h2>
            <span className="rounded-md bg-slate-800 px-2 py-1 text-[10px] uppercase tracking-wider text-slate-400">Live</span>
          </div>
          {loadingSchema ? <p className="text-sm text-slate-400">Loading databases…</p> : null}
          {!loadingSchema && databases.length === 0 ? <p className="text-sm text-slate-400">No databases found.</p> : null}
          <nav aria-label="Databases" className="space-y-1">
            {databases.map((database, index) => {
              const tableListId = `database-tables-${index}`;
              const expanded = selectedDatabase === database;

              return (
                <div key={database}>
                  <button
                    aria-controls={tableListId}
                    aria-expanded={expanded}
                    className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition focus-visible:outline-2 focus-visible:outline-cyan-300 lg:min-h-0 ${expanded ? "bg-slate-800 text-white" : "text-slate-300 hover:bg-slate-800/70"}`}
                    onClick={() => void selectDatabase(database)}
                    type="button"
                  >
                    <span className="text-cyan-400" aria-hidden="true">▤</span>
                    <span className="truncate">{database}</span>
                  </button>
                  <ul id={tableListId} className="ml-4 mt-1 space-y-0.5 border-l border-slate-700 pl-3" hidden={!expanded}>
                    {tables.map((table) => (
                      <li key={table}>
                        <button
                          aria-current={selectedTable === table ? "true" : undefined}
                          className={`min-h-11 w-full truncate rounded-md px-2 py-1.5 text-left text-xs transition focus-visible:outline-2 focus-visible:outline-cyan-300 lg:min-h-0 ${selectedTable === table ? "text-cyan-300" : "text-slate-400 hover:text-slate-200"}`}
                          onClick={() => void selectTable(table)}
                          type="button"
                        >
                          {table}
                        </button>
                      </li>
                    ))}
                    {expanded && tables.length === 0 ? <li className="px-2 py-1.5 text-xs text-slate-400">No tables</li> : null}
                  </ul>
                </div>
              );
            })}
          </nav>
        </aside>

        <main id="main-content" tabIndex={-1} className="min-w-0 p-4 outline-none focus-visible:outline-none sm:p-6 lg:p-8">
          <div className="mx-auto max-w-6xl space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-xs uppercase tracking-[0.18em] text-cyan-400">Query console</p>
                <h1 className="mt-1 text-2xl font-semibold tracking-tight">Explore your data</h1>
              </div>
              <p className="text-xs text-slate-400">Results are limited by the server configuration</p>
            </div>

            <div
              role="alert"
              className={message ? "rounded-lg border border-rose-900/70 bg-rose-950/50 px-4 py-3 text-sm text-rose-200" : "sr-only"}
            >
              {message}
            </div>
            <p role="status" aria-live="polite" className="sr-only">{statusMessage}</p>

            {selectedDatabase ? (
              <section aria-labelledby="database-export-heading" className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <h2 className="text-sm font-medium text-slate-200" id="database-export-heading">Database export</h2>
                    <p className="mt-1 text-xs text-slate-400">Download a SQL dump of every table in {selectedDatabase}.</p>
                  </div>
                  <DumpExport database={selectedDatabase} />
                </div>
              </section>
            ) : null}

            {selectedTable ? (
              <TablePanel
                key={`${selectedDatabase}.${selectedTable}`}
                columns={columns}
                database={selectedDatabase}
                engine={engine}
                onRefresh={() => void refreshWorkspace()}
                pageSize={browsePageSize}
                onLoadStructure={() => void loadStructure()}
                readOnly={readOnly}
                refreshToken={refreshToken}
                structure={structure}
                structureLoading={structureLoading}
                table={selectedTable}
              />
            ) : null}

            <section aria-labelledby="sql-editor-heading" className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900 shadow-xl shadow-black/10">
              <div className="flex h-11 items-center justify-between border-b border-slate-800 px-4">
                <h2 id="sql-editor-heading" className="text-xs font-medium text-slate-400">SQL editor</h2>
                <span className="font-mono text-[11px] text-slate-400">SQL</span>
              </div>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void runQuery();
                }}
              >
                <SqlEditor
                  columns={columns}
                  engine={engine}
                  onChange={setSql}
                  onRun={() => void runQuery()}
                  selectedTable={selectedTable}
                  tables={tables}
                  value={sql}
                />
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-4 py-3">
                  <div className="space-y-1">
                    <p className="text-xs text-slate-400">{selectedDatabase ? `Database: ${selectedDatabase}` : "Choose a database or use a fully qualified name"}</p>
                    <p id="sql-editor-hint" className="text-xs text-slate-400">Press Ctrl+Enter or ⌘+Enter to run the query.</p>
                  </div>
                  <button
                    className="min-h-11 rounded-lg bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-wait disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300"
                    disabled={runningQuery || sql.trim().length === 0}
                    type="submit"
                  >
                    {runningQuery ? "Running…" : "Run query"}
                  </button>
                  <button
                    className="min-h-11 rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 transition hover:border-slate-500 hover:text-white disabled:cursor-wait disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300"
                    disabled={runningQuery || sql.trim().length === 0}
                    onClick={() => void runQuery("explain")}
                    type="button"
                  >
                    Explain
                  </button>
                </div>
              </form>
            </section>

            <section aria-labelledby="query-results-heading" aria-busy={runningQuery} className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
              <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
                <h2 id="query-results-heading" className="text-sm font-medium">Results</h2>
              </div>
              {!results ? (
                <p className="px-4 py-8 text-center text-sm text-slate-400">Run a query to see results here.</p>
              ) : (
                <div className="divide-y divide-slate-800">
                  {results.map((statement, index) => (
                    <section key={`${index}-${statement.sql}`} aria-labelledby={`statement-${index + 1}-heading`} className="space-y-3 p-4">
                      <h3 id={`statement-${index + 1}-heading`} className="text-sm font-medium text-slate-200">Statement {index + 1}</h3>
                      <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-slate-950/40 p-3 font-mono text-xs text-slate-300">{statement.sql}</pre>
                      {statement.ok ? (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <span className="text-xs text-slate-400">
                              {statement.result.rowCount} rows{statement.result.limited ? " · result cap reached" : ""}
                            </span>
                            {statement.result.columns.length > 0 && statement.result.rows.length > 0 ? (
                              <ExportControls engine={engine} result={statement.result} defaultTableName={selectedTable || "query_result"} filePrefix={`query-results-${index + 1}`} />
                            ) : null}
                          </div>
                          {statement.result.columns.length === 0 ? (
                            <p className="py-4 text-center text-sm text-slate-400">The statement completed without tabular rows.</p>
                          ) : (
                            <ResultTable columns={statement.result.columns} label={`Scrollable result for statement ${index + 1}`} rows={statement.result.rows} />
                          )}
                        </>
                      ) : (
                        <p className="rounded-lg border border-rose-900/70 bg-rose-950/50 px-3 py-2 text-sm text-rose-200">Statement failed: {statement.error}</p>
                      )}
                    </section>
                  ))}
                </div>
              )}
            </section>

            <QueryHistoryPanel
              history={history}
              onDelete={removeSavedQuery}
              onLoad={setSql}
              onSave={saveCurrentQuery}
            />
          </div>
        </main>
      </div>
    </div>
  );
}