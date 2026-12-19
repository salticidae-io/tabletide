"use client";

import { useState } from "react";
import { z } from "zod";

const responseSchema = z.object({
  data: z.union([
    z.object({ affectedRows: z.number().nullable() }),
    z.object({ statements: z.array(z.object({ sql: z.string(), ok: z.boolean() })) }),
  ]),
});
const errorSchema = z.object({ error: z.object({ message: z.string() }) });

type ImportPanelProps = {
  readonly database: string;
  readonly table: string;
  readonly onChanged: () => void;
};

function readFileText(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Unable to read the selected file."));
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("The selected file did not contain text."));
    };
    reader.readAsText(file);
  });
}

export default function ImportPanel({ database, table, onChanged }: ImportPanelProps) {
  const [format, setFormat] = useState<"csv" | "sql">("csv");
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [emptyAsNull, setEmptyAsNull] = useState(false);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function selectFile(file: File | undefined): Promise<void> {
    if (file === undefined) return;
    if (file.size > 5_000_000) {
      setError("The selected file exceeds the 5 MB limit.");
      setContent("");
      return;
    }
    setFileName(file.name);
    try {
      setContent(await readFileText(file));
      setFormat(file.name.toLowerCase().endsWith(".sql") ? "sql" : "csv");
      setError("");
      setMessage("");
    } catch (cause) {
      setContent("");
      setError(cause instanceof Error ? `Unable to read the selected file: ${cause.message}` : "Unable to read the selected file.");
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setRunning(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(format === "csv"
          ? { format, database, table, content, emptyAsNull }
          : { format, database, content }),
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      });
      const value: unknown = await response.json();
      if (!response.ok) {
        const parsedError = errorSchema.safeParse(value);
        throw new Error(parsedError.success ? parsedError.data.error.message : "The import could not be completed.");
      }
      const parsed = responseSchema.safeParse(value);
      if (!parsed.success) throw new Error("The server returned an unexpected import response.");
      if ("affectedRows" in parsed.data.data) {
        setMessage(`${parsed.data.data.affectedRows ?? 0} rows imported.`);
      } else {
        const failures = parsed.data.data.statements.filter((statement) => !statement.ok).length;
        setMessage(`${parsed.data.data.statements.length - failures} of ${parsed.data.data.statements.length} SQL statements completed.`);
      }
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The import could not be completed.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <section aria-labelledby="import-heading" className="space-y-4">
      <div>
        <h3 className="text-base font-semibold" id="import-heading">Import data</h3>
        <p className="mt-1 text-sm text-slate-400">CSV imports are limited to 5 MB and 50,000 rows. SQL scripts stop after their first database error.</p>
      </div>
      <form className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4" onSubmit={(event) => void submit(event)}>
        <label className="block text-sm text-slate-300">
          Import file
          <input
            accept=".csv,.sql,text/csv,application/sql"
            className="mt-2 block min-h-11 w-full text-sm text-slate-300 file:mr-3 file:min-h-11 file:rounded-lg file:border-0 file:bg-slate-700 file:px-4 file:text-sm file:text-white"
            onChange={(event) => void selectFile(event.currentTarget.files?.[0])}
            type="file"
          />
        </label>
        {fileName ? <p className="text-xs text-slate-400">Selected: {fileName}</p> : null}
        <label className="block text-sm text-slate-300">
          Format
          <select className="mt-1 block min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-base text-slate-100 sm:text-sm" onChange={(event) => setFormat(event.target.value === "sql" ? "sql" : "csv")} value={format}>
            <option value="csv">CSV</option>
            <option value="sql">SQL script</option>
          </select>
        </label>
        {format === "csv" ? (
          <label className="flex min-h-11 items-center gap-2 text-sm text-slate-300">
            <input checked={emptyAsNull} onChange={(event) => setEmptyAsNull(event.target.checked)} type="checkbox" />
            Treat empty CSV fields as NULL
          </label>
        ) : null}
        <button className="min-h-11 rounded-lg bg-cyan-400 px-4 text-sm font-semibold text-slate-950 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-cyan-300" disabled={running || content.length === 0} type="submit">
          {running ? "Importing…" : "Import selected file"}
        </button>
      </form>
      <p aria-live="polite" className="text-sm text-emerald-300" role="status">{message}</p>
      <p className={error ? "text-sm text-rose-200" : "sr-only"} role="alert">{error}</p>
    </section>
  );
}