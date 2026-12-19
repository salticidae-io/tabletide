import { Suspense } from "react";
import Manager from "@/app/components/Manager";
import { getConfig } from "@/lib/config";
import { getCurrentSession } from "@/lib/http";

export function AuthenticationRequired() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-950 px-4 py-8 text-slate-100 sm:px-6">
      <section className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center shadow-2xl shadow-black/20 sm:p-8">
        <div className="mx-auto flex size-12 items-center justify-center rounded-xl bg-cyan-400/10 font-mono text-xl text-cyan-300" aria-hidden="true">T</div>
        <h1 className="mt-5 text-xl font-semibold">Authentication required</h1>
        <p className="mt-3 text-sm leading-6 text-slate-400">
          Open the single-use access link provided by your administrator to start a database session.
        </p>
      </section>
    </main>
  );
}

async function Workspace() {
  const session = await getCurrentSession();
  if (!session) return <AuthenticationRequired />;
  const { engine, user, host, port, database } = session.connection;
  const connectionKey = [engine, user, host, port, database ?? ""]
    .map((part) => encodeURIComponent(String(part)))
    .join("|");
  return <Manager browsePageSize={Math.min(50, getConfig().maxRows)} connectionKey={connectionKey} engine={engine} readOnly={session.connection.readOnly} />;
}

export default function Home() {
  return (
    <Suspense fallback={
      <main className="min-h-dvh bg-slate-950" aria-busy="true">
        <p role="status" className="sr-only">Loading workspace…</p>
      </main>
    }>
      <Workspace />
    </Suspense>
  );
}
