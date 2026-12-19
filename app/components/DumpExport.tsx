"use client";

import { useId, useState } from "react";
import { useI18n } from "./I18nProvider";

type DumpContents = "both" | "schema" | "data";

type DumpExportProps = {
  readonly database: string;
  readonly table?: string;
};

export default function DumpExport({ database, table }: DumpExportProps) {
  const { dict } = useI18n();
  const selectId = useId();
  const [contents, setContents] = useState<DumpContents>("both");
  const params = new URLSearchParams({ database, contents });
  if (table !== undefined) params.set("table", table);
  const downloadLabel = table === undefined ? dict.dump.downloadDatabase : dict.dump.downloadTable;

  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-sm text-slate-300" htmlFor={selectId}>
        {dict.dump.contents}
        <select
          className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100 sm:text-sm"
          id={selectId}
          onChange={(event) => setContents(event.target.value as DumpContents)}
          value={contents}
        >
          <option value="both">{dict.dump.structureData}</option>
          <option value="schema">{dict.dump.structureOnly}</option>
          <option value="data">{dict.dump.dataOnly}</option>
        </select>
      </label>
      <a
        className="inline-flex min-h-11 items-center rounded-lg border border-cyan-700 bg-cyan-950/50 px-4 py-2 text-sm font-medium text-cyan-100 hover:bg-cyan-900/60 focus-visible:outline-2 focus-visible:outline-cyan-300"
        download
        href={`/api/export?${params.toString()}`}
      >
        {downloadLabel}
      </a>
    </div>
  );
}