"use client";

import { useState } from "react";
import type { CellValue, DatabaseEngine } from "@/lib/db/types";
import { toCsv, toJson, toSqlInsert } from "@/lib/export";
import { useI18n } from "./I18nProvider";

type ExportResult = {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly CellValue[])[];
};

type ExportControlsProps = {
  readonly result: ExportResult;
  readonly defaultTableName: string;
  readonly filePrefix: string;
  readonly engine: DatabaseEngine;
};

export default function ExportControls({ result, defaultTableName, filePrefix, engine }: ExportControlsProps) {
  const { dict } = useI18n();
  const [tableName, setTableName] = useState(defaultTableName);

  function download(format: "csv" | "json" | "sql"): void {
    const contents = format === "csv" ? toCsv(result) : format === "json" ? toJson(result) : toSqlInsert(tableName, result, engine);
    const mimeType = format === "json" ? "application/json" : format === "sql" ? "application/sql" : "text/csv";
    const blob = new Blob([contents], { type: `${mimeType};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${filePrefix}.${format}`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-xs text-slate-400">
        {dict.export.insertTarget}
        <input
          className="mt-1 block min-h-10 w-48 rounded-lg border border-slate-700 bg-slate-950 px-3 text-base text-slate-200 sm:text-sm"
          maxLength={128}
          onChange={(event) => setTableName(event.target.value)}
          value={tableName}
        />
      </label>
      <button className="min-h-10 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:border-slate-500 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => download("csv")} type="button">{dict.export.csv}</button>
      <button className="min-h-10 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:border-slate-500 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => download("json")} type="button">{dict.export.json}</button>
      <button className="min-h-10 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:border-slate-500 focus-visible:outline-2 focus-visible:outline-cyan-300" disabled={tableName.trim() === ""} onClick={() => download("sql")} type="button">{dict.export.sqlInsert}</button>
    </div>
  );
}