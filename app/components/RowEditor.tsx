"use client";

import { useState } from "react";
import type { CellValue, ColumnDescription, RowValues } from "@/lib/db/types";
import { displayValue } from "./ResultTable";
import { useI18n } from "./I18nProvider";

type RowEditorProps = {
  readonly mode: "insert" | "update";
  readonly columns: readonly ColumnDescription[];
  readonly nullableColumns: readonly string[];
  readonly primaryKey: readonly string[];
  readonly row?: readonly CellValue[];
  readonly onCancel: () => void;
  readonly onSave: (values: RowValues) => void;
};

function valueAsText(value: CellValue | undefined): string | null {
  if (value === null || value === undefined) return null;
  return displayValue(value);
}

export default function RowEditor({ mode, columns, nullableColumns, primaryKey, row, onCancel, onSave }: RowEditorProps) {
  const { dict } = useI18n();
  const [values, setValues] = useState<readonly (string | null)[]>(() => columns.map((_, index) => {
    const value = row?.[index];
    return value === null ? null : valueAsText(value) ?? "";
  }));

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const entries = columns.flatMap(({ name }, index) => {
      if (mode === "update" && primaryKey.includes(name)) return [];
      const value = values[index];
      return value === undefined ? [] : [[name, value] as const];
    });
    onSave(Object.fromEntries(entries));
  }

  return (
    <form className="space-y-4 rounded-xl border border-cyan-900/70 bg-slate-950/60 p-4" onSubmit={submit}>
      <div>
        <h4 className="text-sm font-semibold">{mode === "insert" ? dict.rowEditor.insertRow : dict.rowEditor.editRow}</h4>
        <p className="mt-1 text-xs text-slate-400">{dict.rowEditor.primaryKeyHelp}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {columns.map(({ name, type }, index) => {
          const value = values[index];
          const isNull = value === null;
          const locked = mode === "update" && primaryKey.includes(name);
          const nullable = nullableColumns.includes(name);
          return (
            <div className="space-y-1" key={name}>
              <label className="block text-xs font-medium text-slate-300" htmlFor={`row-value-${index}`}>
                {name} <span className="font-normal text-slate-400">({type})</span>
              </label>
              <input
                className="min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100 disabled:opacity-70 sm:text-sm"
                disabled={locked || isNull}
                id={`row-value-${index}`}
                onChange={(event) => setValues((current) => current.map((item, itemIndex) => itemIndex === index ? event.target.value : item))}
                value={typeof value === "string" ? value : ""}
              />
              {nullable ? (
                <label className="inline-flex min-h-11 items-center gap-2 text-sm text-slate-300">
                  <input
                    checked={isNull}
                    disabled={locked}
                    onChange={(event) => setValues((current) => current.map((item, itemIndex) => itemIndex === index ? event.target.checked ? null : "" : item))}
                    type="checkbox"
                  />
                  {dict.rowEditor.setNull}
                </label>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="min-h-11 rounded-lg bg-cyan-400 px-4 text-sm font-semibold text-slate-950 focus-visible:outline-2 focus-visible:outline-cyan-300" type="submit">
          {dict.rowEditor.saveRow}
        </button>
        <button className="min-h-11 rounded-lg border border-slate-700 px-4 text-sm text-slate-200 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={onCancel} type="button">
          {dict.rowEditor.cancel}
        </button>
      </div>
    </form>
  );
}