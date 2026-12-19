"use client";

import { useI18n } from "./I18nProvider";
import LanguageSwitcher from "./LanguageSwitcher";

export default function AuthenticationRequired() {
  const { dict } = useI18n();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-950 px-4 py-8 text-slate-100 sm:px-6">
      <section className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center shadow-2xl shadow-black/20 sm:p-8">
        <div className="mb-5 flex justify-end"><LanguageSwitcher /></div>
        <div className="mx-auto flex size-12 items-center justify-center rounded-xl bg-cyan-400/10 font-mono text-xl text-cyan-300" aria-hidden="true">T</div>
        <h1 className="mt-5 text-xl font-semibold">{dict.auth.requiredTitle}</h1>
        <p className="mt-3 text-sm leading-6 text-slate-400">{dict.auth.requiredMessage}</p>
      </section>
    </main>
  );
}