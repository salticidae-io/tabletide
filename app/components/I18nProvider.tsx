"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n";

type I18nContextValue = { readonly locale: Locale; readonly dict: Dictionary };

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ locale, dict, children }: I18nContextValue & { readonly children: ReactNode }) {
  return <I18nContext.Provider value={{ locale, dict }}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (context === null) throw new Error("useI18n must be rendered inside I18nProvider.");
  return context;
}

export function translateApiError(dict: Dictionary, code: string | undefined, fallback: string): string {
  if (code === undefined) return fallback;
  return Object.entries(dict.errors).find(([knownCode]) => knownCode === code)?.[1] ?? fallback;
}