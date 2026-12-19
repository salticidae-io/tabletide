"use client";

import { useState } from "react";
import { z } from "zod";
import { ddlOperationSchema } from "@/lib/ddl";
import type { DatabaseEngine, DdlOperation } from "@/lib/db/types";
import { translateApiError, useI18n } from "./I18nProvider";

const previewSchema = z.object({ data: z.object({ sql: z.string() }) });
const executeSchema = z.object({ data: z.object({ executed: z.literal(true) }) });
const errorSchema = z.object({ error: z.object({ code: z.string().optional(), message: z.string() }) });
const operationKindSchema = z.enum(["create_table", "add_column", "drop_column", "add_index", "drop_index", "drop_table"]);
const indexTypeSchema = z.enum(["minmax", "set", "bloom_filter"]);

type DdlEditorProps = {
  readonly engine: DatabaseEngine;
  readonly database: string;
  readonly table: string;
  readonly onChanged: () => void;
};

function listFromInput(value: string): string[] {
  return value.split(",").map((part) => part.trim()).filter((part) => part.length > 0);
}

export default function DdlEditor({ engine, database, table, onChanged }: DdlEditorProps) {
  const { dict } = useI18n();
  const [kind, setKind] = useState<z.infer<typeof operationKindSchema>>("add_column");
  const [targetTable, setTargetTable] = useState(table);
  const [newTable, setNewTable] = useState("");
  const [columns, setColumns] = useState([{ name: "id", type: engine === "mysql" ? "INT" : "UInt64", nullable: false }]);
  const [primaryKey, setPrimaryKey] = useState("id");
  const [engineName, setEngineName] = useState("MergeTree");
  const [columnName, setColumnName] = useState("");
  const [columnType, setColumnType] = useState(engine === "mysql" ? "VARCHAR(255)" : "String");
  const [indexName, setIndexName] = useState("");
  const [indexColumns, setIndexColumns] = useState("");
  const [uniqueIndex, setUniqueIndex] = useState(false);
  const [indexType, setIndexType] = useState<"minmax" | "set" | "bloom_filter">("minmax");
  const [dropConfirmed, setDropConfirmed] = useState(false);
  const [preview, setPreview] = useState("");
  const [previewSignature, setPreviewSignature] = useState("");
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const operationLabels: Readonly<Record<z.infer<typeof operationKindSchema>, string>> = {
    create_table: dict.ddl.createTable,
    add_column: dict.ddl.addColumn,
    drop_column: dict.ddl.dropColumn,
    add_index: dict.ddl.addIndex,
    drop_index: dict.ddl.dropIndex,
    drop_table: dict.ddl.dropTable,
  };

  function makeOperation(): DdlOperation {
    if (kind === "create_table") {
      const keys = listFromInput(primaryKey);
      if (engine === "mysql") {
        return { kind, table: newTable, columns, ...(keys.length === 0 ? {} : { primaryKey: keys }) };
      }
      if (["Memory", "Log", "TinyLog", "StripeLog"].includes(engineName)) {
        return { kind, table: newTable, columns, engine: engineName };
      }
      return { kind, table: newTable, columns, engine: engineName, ...(keys.length === 0 ? { orderBy: [] } : { orderBy: keys }) };
    }
    if (kind === "add_column") return { kind, table: targetTable, name: columnName, type: columnType, nullable: true };
    if (kind === "drop_column") return { kind, table: targetTable, name: columnName };
    if (kind === "add_index") {
      const names = listFromInput(indexColumns);
      return engine === "mysql"
        ? { kind, table: targetTable, name: indexName, columns: names, unique: uniqueIndex }
        : { kind, table: targetTable, name: indexName, columns: names, indexType, granularity: 1 };
    }
    if (kind === "drop_index") return { kind, table: targetTable, name: indexName };
    return { kind: "drop_table", table: targetTable, confirm: dropConfirmed };
  }

  async function send(mode: "preview" | "execute"): Promise<void> {
    setRunning(true);
    setError("");
    setMessage("");
    try {
      const operation = makeOperation();
      const parsedOperation = ddlOperationSchema.safeParse(operation);
      if (!parsedOperation.success) throw new Error(dict.errors.DDL_FIELDS_REQUIRED);
      const signature = JSON.stringify({ database, operation: parsedOperation.data });
      if (mode === "execute" && previewSignature !== signature) {
        throw new Error(dict.errors.DDL_PREVIEW_STALE);
      }
      const response = await fetch("/api/ddl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, database, operation: parsedOperation.data }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      const value: unknown = await response.json();
      if (!response.ok) {
        const parsedError = errorSchema.safeParse(value);
        throw new Error(parsedError.success
          ? translateApiError(dict, parsedError.data.error.code, parsedError.data.error.message)
          : dict.errors.DDL_FAILED);
      }
      if (mode === "preview") {
        const parsed = previewSchema.safeParse(value);
        if (!parsed.success) throw new Error(dict.errors.SERVER_UNEXPECTED_DDL_PREVIEW);
        setPreview(parsed.data.data.sql);
        setPreviewSignature(signature);
        setMessage(dict.ddl.previewReview);
      } else {
        if (!executeSchema.safeParse(value).success) throw new Error(dict.errors.SERVER_UNEXPECTED_DDL);
        setPreview("");
        setPreviewSignature("");
        setMessage(dict.ddl.applied);
        setDropConfirmed(false);
        onChanged();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : dict.errors.DDL_FAILED);
    } finally {
      setRunning(false);
    }
  }

  return (
    <section aria-labelledby="ddl-heading" className="space-y-4">
      <div>
        <h3 className="text-base font-semibold" id="ddl-heading">{dict.ddl.heading}</h3>
        <p className="mt-1 text-sm text-slate-400">{dict.ddl.instructions}</p>
      </div>
      <form className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4" onSubmit={(event) => { event.preventDefault(); void send("preview"); }}>
        <label className="block text-sm text-slate-300">
          {dict.ddl.operation}
          <select className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100 sm:text-sm" onChange={(event) => { setKind(operationKindSchema.parse(event.target.value)); setPreview(""); }} value={kind}>
            {operationKindSchema.options.map((operation) => <option key={operation} value={operation}>{operationLabels[operation]}</option>)}
          </select>
        </label>

        {kind === "create_table" ? (
          <div className="space-y-3 rounded-lg border border-slate-800 p-3">
            <label className="block text-sm text-slate-300">{dict.ddl.newTableName}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100 sm:text-sm" onChange={(event) => { setNewTable(event.target.value); setPreview(""); }} value={newTable} /></label>
            <h4 className="text-sm font-medium">{dict.ddl.columns}</h4>
            {columns.map((column, index) => (
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]" key={index}>
                <label className="text-xs text-slate-300">{dict.ddl.name}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setColumns((current) => current.map((item, currentIndex) => currentIndex === index ? { ...item, name: event.target.value } : item))} value={column.name} /></label>
                <label className="text-xs text-slate-300">{dict.ddl.type}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setColumns((current) => current.map((item, currentIndex) => currentIndex === index ? { ...item, type: event.target.value } : item))} value={column.type} /></label>
                <label className="flex min-h-11 items-center gap-2 text-xs text-slate-300"><input checked={column.nullable} onChange={(event) => setColumns((current) => current.map((item, currentIndex) => currentIndex === index ? { ...item, nullable: event.target.checked } : item))} type="checkbox" />{dict.ddl.nullable}</label>
                <button aria-label={dict.ddl.removeColumn.replace("{column}", column.name)} className="min-h-11 px-2 text-xs text-rose-300 disabled:opacity-40" disabled={columns.length === 1} onClick={() => setColumns((current) => current.filter((_, currentIndex) => currentIndex !== index))} type="button">{dict.ddl.remove}</button>
              </div>
            ))}
            <button className="min-h-11 rounded-lg border border-slate-700 px-3 text-sm text-slate-200" onClick={() => setColumns((current) => [...current, { name: "", type: engine === "mysql" ? "VARCHAR(255)" : "String", nullable: true }])} type="button">{dict.ddl.addColumnButton}</button>
            <label className="block text-sm text-slate-300">{engine === "mysql" ? dict.ddl.primaryKeyColumns : dict.ddl.orderByColumns}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setPrimaryKey(event.target.value)} value={primaryKey} /></label>
            {engine === "clickhouse" ? (
              <label className="block text-sm text-slate-300">{dict.ddl.clickhouseEngine}<select className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setEngineName(event.target.value)} value={engineName}><option>MergeTree</option><option>ReplacingMergeTree</option><option>SummingMergeTree</option><option>Memory</option><option>Log</option><option>TinyLog</option></select></label>
            ) : null}
          </div>
        ) : kind === "drop_table" ? (
          <div className="space-y-3">
            <label className="block text-sm text-slate-300">{dict.ddl.table}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setTargetTable(event.target.value)} value={targetTable} /></label>
            <label className="flex min-h-11 items-center gap-2 text-sm text-rose-200"><input checked={dropConfirmed} onChange={(event) => setDropConfirmed(event.target.checked)} type="checkbox" />{dict.ddl.confirmDrop}</label>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm text-slate-300">{dict.ddl.table}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setTargetTable(event.target.value)} value={targetTable} /></label>
            {kind === "add_column" || kind === "drop_column" ? <label className="block text-sm text-slate-300">{dict.ddl.columnName}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setColumnName(event.target.value)} value={columnName} /></label> : null}
            {kind === "add_column" ? <label className="block text-sm text-slate-300">{dict.ddl.columnType}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setColumnType(event.target.value)} value={columnType} /></label> : null}
            {kind === "add_index" || kind === "drop_index" ? <label className="block text-sm text-slate-300">{dict.ddl.indexName}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setIndexName(event.target.value)} value={indexName} /></label> : null}
            {kind === "add_index" ? <label className="block text-sm text-slate-300">{dict.ddl.indexColumns}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setIndexColumns(event.target.value)} value={indexColumns} /></label> : null}
            {kind === "add_index" && engine === "mysql" ? <label className="flex min-h-11 items-center gap-2 text-sm text-slate-300"><input checked={uniqueIndex} onChange={(event) => setUniqueIndex(event.target.checked)} type="checkbox" />{dict.ddl.uniqueIndex}</label> : null}
            {kind === "add_index" && engine === "clickhouse" ? <label className="block text-sm text-slate-300">{dict.ddl.indexType}<select className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100 sm:text-sm" onChange={(event) => setIndexType(indexTypeSchema.parse(event.target.value))} value={indexType}><option value="minmax">minmax</option><option value="set">set</option><option value="bloom_filter">bloom_filter</option></select></label> : null}
          </div>
        )}

        <button className="min-h-11 rounded-lg bg-cyan-400 px-4 text-sm font-semibold text-slate-950 disabled:opacity-50" disabled={running} type="submit">{running ? dict.ddl.preparing : dict.ddl.previewSql}</button>
      </form>
      {preview && previewSignature === JSON.stringify({ database, operation: makeOperation() }) ? (
        <div className="space-y-3 rounded-xl border border-amber-800/70 bg-amber-950/20 p-4">
          <h4 className="text-sm font-semibold">{dict.ddl.previewHeading}</h4>
          <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-slate-950/60 p-3 font-mono text-xs text-slate-200">{preview}</pre>
          <button className="min-h-11 rounded-lg bg-rose-700 px-4 text-sm font-semibold text-white disabled:opacity-50" disabled={running} onClick={() => void send("execute")} type="button">{running ? dict.ddl.applying : dict.ddl.applyChange}</button>
        </div>
      ) : null}
      <p aria-live="polite" className="text-sm text-emerald-300" role="status">{message}</p>
      <p className={error ? "text-sm text-rose-200" : "sr-only"} role="alert">{error}</p>
    </section>
  );
}