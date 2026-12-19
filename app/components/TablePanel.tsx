"use client";

import { useState } from "react";
import type { ColumnDescription, TableStructure } from "@/lib/db/types";
import StructureView from "./StructureView";
import TableBrowser from "./TableBrowser";
import ImportPanel from "./ImportPanel";
import DdlEditor from "./DdlEditor";
import DumpExport from "./DumpExport";
import type { DatabaseEngine } from "@/lib/db/types";
import { plural } from "@/lib/i18n/format";
import { useI18n } from "./I18nProvider";

type TablePanelProps = {
  readonly database: string;
  readonly table: string;
  readonly columns: readonly ColumnDescription[];
  readonly pageSize: number;
  readonly engine: DatabaseEngine;
  readonly readOnly: boolean;
  readonly refreshToken: number;
  readonly onRefresh: () => void;
  readonly structure: TableStructure | null;
  readonly structureLoading: boolean;
  readonly onLoadStructure: () => void;
};

type PanelTab = "browse" | "structure" | "import" | "design";

export default function TablePanel({ database, table, columns, pageSize, engine, readOnly, refreshToken, onRefresh, structure, structureLoading, onLoadStructure }: TablePanelProps) {
  const { locale, dict } = useI18n();
  const [tab, setTab] = useState<PanelTab>("browse");
  const tabs: readonly PanelTab[] = readOnly ? ["browse", "structure"] : ["browse", "structure", "import", "design"];

  function selectTab(nextTab: PanelTab): void {
    setTab(nextTab);
    if (nextTab === "structure" && structure === null) onLoadStructure();
  }

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const currentIndex = tabs.indexOf(tab);
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.length - 1
        : (currentIndex + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    const nextTab = tabs[nextIndex] ?? "browse";
    selectTab(nextTab);
    document.getElementById(`table-${nextTab}-tab`)?.focus();
  }

  return (
    <section aria-labelledby="selected-table-heading" className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="selected-table-heading" className="text-sm font-medium text-slate-200">{database}.{table}</h2>
          <span className="text-xs text-slate-400">{plural(locale, columns.length, dict.tablePanel.columns)}</span>
        </div>
        <DumpExport database={database} table={table} />
      </div>
      <div aria-label={dict.tablePanel.views} className="mb-4 flex gap-2 border-b border-slate-800" role="tablist" onKeyDown={handleTabKeyDown}>
        {tabs.map((current) => (
          <button
            aria-controls="table-view-panel"
            aria-selected={tab === current}
            className={`min-h-11 border-b-2 px-4 text-sm focus-visible:outline-2 focus-visible:outline-cyan-300 ${tab === current ? "border-cyan-300 text-cyan-200" : "border-transparent text-slate-400 hover:text-slate-200"}`}
            id={`table-${current}-tab`}
            key={current}
            onClick={() => selectTab(current)}
            role="tab"
            tabIndex={tab === current ? 0 : -1}
            type="button"
          >
            {current === "browse" ? dict.tablePanel.browse : current === "structure" ? dict.tablePanel.structure : current === "import" ? dict.tablePanel.import : dict.tablePanel.design}
          </button>
        ))}
      </div>
      <div aria-labelledby={`table-${tab}-tab`} id="table-view-panel" role="tabpanel" tabIndex={0}>
        {tab === "browse" ? (
          <TableBrowser engine={engine} database={database} pageSize={pageSize} table={table} columns={columns} structure={structure} readOnly={readOnly} refreshToken={refreshToken} />
        ) : structureLoading ? (
          <p role="status" className="py-8 text-center text-sm text-slate-400">{dict.tablePanel.loadingStructure}</p>
        ) : tab === "import" ? (
          <ImportPanel database={database} table={table} onChanged={onRefresh} />
        ) : tab === "design" ? (
          <DdlEditor engine={engine} database={database} table={table} onChanged={onRefresh} />
        ) : structure ? (
          <StructureView structure={structure} />
        ) : (
          <p className="py-8 text-center text-sm text-slate-400">{dict.tablePanel.unavailableStructure}</p>
        )}
      </div>
    </section>
  );
}