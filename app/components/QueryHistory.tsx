"use client";

import type { QueryHistory } from "@/lib/queryHistory";
import { interpolate } from "@/lib/i18n/format";
import { useI18n } from "./I18nProvider";

type QueryHistoryProps = {
  readonly history: QueryHistory;
  readonly onLoad: (sql: string) => void;
  readonly onSave: (name: string) => void;
  readonly onDelete: (id: string) => void;
};

export default function QueryHistoryPanel({ history, onLoad, onSave, onDelete }: QueryHistoryProps) {
  const { dict } = useI18n();
  return (
    <section aria-labelledby="query-history-heading" className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="query-history-heading" className="text-sm font-semibold">{dict.history.heading}</h2>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const value = new FormData(form).get("query-name");
            if (typeof value === "string" && value.trim() !== "") {
              onSave(value.trim());
              form.reset();
            }
          }}
        >
          <label className="sr-only" htmlFor="saved-query-name">{dict.history.savedName}</label>
          <input id="saved-query-name" className="min-h-10 w-44 rounded-lg border border-slate-700 bg-slate-950 px-3 text-base sm:text-sm" name="query-name" maxLength={120} placeholder={dict.history.namePlaceholder} />
          <button className="min-h-10 rounded-lg border border-slate-700 px-3 text-sm hover:border-slate-500 focus-visible:outline-2 focus-visible:outline-cyan-300" type="submit">{dict.history.saveCurrent}</button>
        </form>
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">{dict.history.recent}</h3>
          {history.recent.length === 0 ? <p className="mt-2 text-sm text-slate-400">{dict.history.noRecent}</p> : (
            <ul className="mt-2 space-y-1">
              {history.recent.map((entry, index) => (
                <li key={`${entry.timestamp}-${index}`}>
                  <button className="min-h-10 w-full truncate rounded-md px-2 text-left font-mono text-xs text-slate-300 hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => onLoad(entry.sql)} type="button" title={entry.sql}>{entry.sql}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">{dict.history.saved}</h3>
          {history.saved.length === 0 ? <p className="mt-2 text-sm text-slate-400">{dict.history.noSaved}</p> : (
            <ul className="mt-2 space-y-2">
              {history.saved.map((query) => (
                <li className="flex items-center gap-2 rounded-md border border-slate-800 px-2" key={query.id}>
                  <button className="min-h-10 min-w-0 flex-1 truncate text-left text-sm text-slate-200 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => onLoad(query.sql)} title={query.sql} type="button">{query.name}</button>
                  <button aria-label={interpolate(dict.history.deleteSaved, { name: query.name })} className="min-h-10 px-2 text-xs text-rose-300 hover:text-rose-200 focus-visible:outline-2 focus-visible:outline-cyan-300" onClick={() => onDelete(query.id)} type="button">{dict.common.delete}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <p className="mt-3 text-xs text-slate-400">{dict.history.storedLocally}</p>
    </section>
  );
}