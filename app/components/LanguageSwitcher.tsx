"use client";

import { useRouter } from "next/navigation";
import { isLocale, LOCALE_COOKIE, locales, type Locale } from "@/lib/i18n/config";
import { useI18n } from "./I18nProvider";

export default function LanguageSwitcher() {
  const router = useRouter();
  const { locale, dict } = useI18n();
  const labels: Readonly<Record<Locale, string>> = {
    en: dict.language.english,
    es: dict.language.spanish,
    "pt-BR": dict.language.portuguese,
  };

  function changeLanguage(nextLocale: Locale): void {
    document.cookie = `${LOCALE_COOKIE}=${encodeURIComponent(nextLocale)}; Max-Age=31536000; Path=/; SameSite=Lax`;
    if (window.location.pathname === "/") window.location.reload();
    else router.push("/");
  }

  return (
    <label className="inline-flex items-center gap-2 text-sm text-slate-400">
      <span>{dict.language.label}</span>
      <select
        aria-label={dict.language.label}
        className="min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-2 text-base text-slate-100 sm:text-sm"
        onChange={(event) => {
          if (isLocale(event.target.value)) changeLanguage(event.target.value);
        }}
        value={locale}
      >
        {locales.map((option) => <option key={option} value={option}>{labels[option]}</option>)}
      </select>
    </label>
  );
}