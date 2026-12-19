import type { TableStructure } from "@/lib/db/types";

type StructureViewProps = {
  readonly structure: TableStructure;
};

export default function StructureView({ structure }: StructureViewProps) {
  return (
    <div className="space-y-5">
      <section aria-labelledby="table-info-heading" className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
        <h3 id="table-info-heading" className="text-sm font-semibold">Table information</h3>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Engine", structure.info.engine],
            ["Estimated rows", structure.info.rows],
            ["Size in bytes", structure.info.sizeBytes],
            ["Comment", structure.info.comment],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-slate-400">{label}</dt>
              <dd className="mt-1 break-words text-slate-200">{value ?? "—"}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="columns-heading" className="overflow-hidden rounded-xl border border-slate-800">
        <h3 id="columns-heading" className="bg-slate-950 px-4 py-3 text-sm font-semibold">Columns</h3>
        <div className="overflow-x-auto" role="region" aria-label="Scrollable column structure" tabIndex={0}>
          <table className="min-w-full text-left text-sm">
            <thead className="text-xs text-slate-400"><tr>{["Name", "Type", "Nullable", "Key", "Default", "Extra"].map((heading) => <th className="px-4 py-2" key={heading} scope="col">{heading}</th>)}</tr></thead>
            <tbody>
              {structure.columns.map((column) => (
                <tr className="border-t border-slate-800" key={column.name}>
                  <th className="px-4 py-2 font-medium text-slate-200" scope="row">{column.name}</th>
                  <td className="px-4 py-2 font-mono text-xs">{column.type}</td>
                  <td className="px-4 py-2">{column.nullable ? "Yes" : "No"}</td>
                  <td className="px-4 py-2">{column.key || "—"}</td>
                  <td className="px-4 py-2">{column.default ?? "—"}</td>
                  <td className="px-4 py-2">{column.extra || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="indexes-heading" className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
        <h3 id="indexes-heading" className="text-sm font-semibold">Indexes and keys</h3>
        {structure.indexes.length === 0 ? <p className="mt-2 text-sm text-slate-400">No indexes reported.</p> : (
          <ul className="mt-3 space-y-2">
            {structure.indexes.map((index) => (
              <li className="rounded-lg border border-slate-800 p-3 text-sm" key={`${index.name}-${index.type}`}>
                <span className="font-medium text-slate-200">{index.name}</span>
                <span className="ml-2 text-slate-400">{index.primary ? "Primary" : index.unique ? "Unique" : "Index"}{index.type ? ` · ${index.type}` : ""}</span>
                <p className="mt-1 break-words font-mono text-xs text-slate-300">{index.columns.join(", ") || "—"}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <details className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
        <summary className="cursor-pointer text-sm font-semibold focus-visible:outline-2 focus-visible:outline-cyan-300">SHOW CREATE TABLE</summary>
        <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-300">{structure.createStatement}</pre>
      </details>
    </div>
  );
}