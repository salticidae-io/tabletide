"use client";

import { useState } from "react";
import { z } from "zod";
import { ddlOperationSchema } from "@/lib/ddl";
import type { DatabaseEngine, DdlOperation } from "@/lib/db/types";

const previewSchema = z.object({ data: z.object({ sql: z.string() }) });
const executeSchema = z.object({ data: z.object({ executed: z.literal(true) }) });
const errorSchema = z.object({ error: z.object({ message: z.string() }) });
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
      if (!parsedOperation.success) throw new Error("Complete the required DDL fields before continuing.");
      const signature = JSON.stringify({ database, operation: parsedOperation.data });
      if (mode === "execute" && previewSignature !== signature) {
        throw new Error("The form changed after the preview; generate and review a new preview first.");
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
        throw new Error(parsedError.success ? parsedError.data.error.message : "Unable to process the DDL operation.");
      }
      if (mode === "preview") {
        const parsed = previewSchema.safeParse(value);
        if (!parsed.success) throw new Error("The server returned an unexpected DDL preview.");
        setPreview(parsed.data.data.sql);
        setPreviewSignature(signature);
        setMessage("Review the preview before applying the schema change.");
      } else {
        if (!executeSchema.safeParse(value).success) throw new Error("The server returned an unexpected DDL response.");
        setPreview("");
        setPreviewSignature("");
        setMessage("Schema change applied.");
        setDropConfirmed(false);
        onChanged();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to process the DDL operation.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <section aria-labelledby="ddl-heading" className="space-y-4">
      <div>
        <h3 className="text-base font-semibold" id="ddl-heading">Design table</h3>
        <p className="mt-1 text-sm text-slate-400">Review the generated SQL carefully before applying a schema change.</p>
      </div>
      <form className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4" onSubmit={(event) => { event.preventDefault(); void send("preview"); }}>
        <label className="block text-sm text-slate-300">
          Operation
          <select className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100 sm:text-sm" onChange={(event) => { setKind(operationKindSchema.parse(event.target.value)); setPreview(""); }} value={kind}>
            <option value="create_table">Create table</option>
            <option value="add_column">Add column</option>
            <option value="drop_column">Drop column</option>
            <option value="add_index">Add index</option>
            <option value="drop_index">Drop index</option>
            <option value="drop_table">Drop table</option>
          </select>
        </label>

        {kind === "create_table" ? (
          <div className="space-y-3 rounded-lg border border-slate-800 p-3">
            <label className="block text-sm text-slate-300">New table name<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100 sm:text-sm" onChange={(event) => { setNewTable(event.target.value); setPreview(""); }} value={newTable} /></label>
            <h4 className="text-sm font-medium">Columns</h4>
            {columns.map((column, index) => (
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]" key={index}>
                <label className="text-xs text-slate-300">Name<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setColumns((current) => current.map((item, currentIndex) => currentIndex === index ? { ...item, name: event.target.value } : item))} value={column.name} /></label>
                <label className="text-xs text-slate-300">Type<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setColumns((current) => current.map((item, currentIndex) => currentIndex === index ? { ...item, type: event.target.value } : item))} value={column.type} /></label>
                <label className="flex min-h-11 items-center gap-2 text-xs text-slate-300"><input checked={column.nullable} onChange={(event) => setColumns((current) => current.map((item, currentIndex) => currentIndex === index ? { ...item, nullable: event.target.checked } : item))} type="checkbox" />Nullable</label>
                <button aria-label={`Remove column ${column.name}`} className="min-h-11 px-2 text-xs text-rose-300 disabled:opacity-40" disabled={columns.length === 1} onClick={() => setColumns((current) => current.filter((_, currentIndex) => currentIndex !== index))} type="button">Remove</button>
              </div>
            ))}
            <button className="min-h-11 rounded-lg border border-slate-700 px-3 text-sm text-slate-200" onClick={() => setColumns((current) => [...current, { name: "", type: engine === "mysql" ? "VARCHAR(255)" : "String", nullable: true }])} type="button">Add column</button>
            <label className="block text-sm text-slate-300">{engine === "mysql" ? "Primary key columns" : "ORDER BY columns"}<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setPrimaryKey(event.target.value)} value={primaryKey} /></label>
            {engine === "clickhouse" ? (
              <label className="block text-sm text-slate-300">ClickHouse engine<select className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setEngineName(event.target.value)} value={engineName}><option>MergeTree</option><option>ReplacingMergeTree</option><option>SummingMergeTree</option><option>Memory</option><option>Log</option><option>TinyLog</option></select></label>
            ) : null}
          </div>
        ) : kind === "drop_table" ? (
          <div className="space-y-3">
            <label className="block text-sm text-slate-300">Table<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setTargetTable(event.target.value)} value={targetTable} /></label>
            <label className="flex min-h-11 items-center gap-2 text-sm text-rose-200"><input checked={dropConfirmed} onChange={(event) => setDropConfirmed(event.target.checked)} type="checkbox" />I understand this permanently drops the table.</label>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm text-slate-300">Table<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setTargetTable(event.target.value)} value={targetTable} /></label>
            {kind === "add_column" || kind === "drop_column" ? <label className="block text-sm text-slate-300">Column name<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setColumnName(event.target.value)} value={columnName} /></label> : null}
            {kind === "add_column" ? <label className="block text-sm text-slate-300">Column type<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setColumnType(event.target.value)} value={columnType} /></label> : null}
            {kind === "add_index" || kind === "drop_index" ? <label className="block text-sm text-slate-300">Index name<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setIndexName(event.target.value)} value={indexName} /></label> : null}
            {kind === "add_index" ? <label className="block text-sm text-slate-300">Index columns (comma-separated)<input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setIndexColumns(event.target.value)} value={indexColumns} /></label> : null}
            {kind === "add_index" && engine === "mysql" ? <label className="flex min-h-11 items-center gap-2 text-sm text-slate-300"><input checked={uniqueIndex} onChange={(event) => setUniqueIndex(event.target.checked)} type="checkbox" />Unique index</label> : null}
            {kind === "add_index" && engine === "clickhouse" ? <label className="block text-sm text-slate-300">Index type<select className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base sm:text-sm" onChange={(event) => setIndexType(indexTypeSchema.parse(event.target.value))} value={indexType}><option value="minmax">minmax</option><option value="set">set</option><option value="bloom_filter">bloom_filter</option></select></label> : null}
          </div>
        )}

        <button className="min-h-11 rounded-lg bg-cyan-400 px-4 text-sm font-semibold text-slate-950 disabled:opacity-50" disabled={running} type="submit">{running ? "Preparing…" : "Preview SQL"}</button>
      </form>
      {preview && previewSignature === JSON.stringify({ database, operation: makeOperation() }) ? (
        <div className="space-y-3 rounded-xl border border-amber-800/70 bg-amber-950/20 p-4">
          <h4 className="text-sm font-semibold">SQL preview</h4>
          <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-slate-950/60 p-3 font-mono text-xs text-slate-200">{preview}</pre>
          <button className="min-h-11 rounded-lg bg-rose-700 px-4 text-sm font-semibold text-white disabled:opacity-50" disabled={running} onClick={() => void send("execute")} type="button">{running ? "Applying…" : "Apply schema change"}</button>
        </div>
      ) : null}
      <p aria-live="polite" className="text-sm text-emerald-300" role="status">{message}</p>
      <p className={error ? "text-sm text-rose-200" : "sr-only"} role="alert">{error}</p>
    </section>
  );
}