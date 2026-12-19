import { Suspense } from "react";
import Manager from "@/app/components/Manager";
import AuthenticationRequired from "@/app/components/AuthenticationRequired";
import { getConfig } from "@/lib/config";
import { getCurrentSession } from "@/lib/http";
import { defaultLocale, isLocale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n";

async function Workspace() {
  const session = await getCurrentSession();
  if (!session) return <AuthenticationRequired />;
  const { engine, user, host, port, database } = session.connection;
  const connectionKey = [engine, user, host, port, database ?? ""]
    .map((part) => encodeURIComponent(String(part)))
    .join("|");
  return <Manager browsePageSize={Math.min(50, getConfig().maxRows)} connectionKey={connectionKey} engine={engine} readOnly={session.connection.readOnly} />;
}

export default async function Home({ params }: { readonly params: Promise<{ readonly lang: string }> }) {
  const { lang: routeLocale } = await params;
  const locale = isLocale(routeLocale) ? routeLocale : defaultLocale;
  const dict = getDictionary(locale);

  return (
    <Suspense fallback={
      <main className="min-h-dvh bg-slate-950" aria-busy="true">
        <p role="status" className="sr-only">{dict.manager.loadingDatabases}</p>
      </main>
    }>
      <Workspace />
    </Suspense>
  );
}
