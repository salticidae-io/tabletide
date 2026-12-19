"use client";

import { useSyncExternalStore } from "react";
import { useI18n } from "./I18nProvider";

type Theme = "light" | "dark";
const THEME_CHANGE_EVENT = "tabletide-theme-change";

function subscribeTheme(onStoreChange: () => void): () => void {
  window.addEventListener(THEME_CHANGE_EVENT, onStoreChange);
  return () => window.removeEventListener(THEME_CHANGE_EVENT, onStoreChange);
}

function getThemeSnapshot(): Theme {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function getServerThemeSnapshot(): Theme {
  return "dark";
}

export default function ThemeToggle() {
  const { dict } = useI18n();
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getServerThemeSnapshot);

  function toggleTheme(): void {
    const nextTheme: Theme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
    try {
      window.localStorage.setItem("tabletide-theme", nextTheme);
    } catch {
      // The current page theme still changes when storage is unavailable.
    }
  }

  return (
    <button
      aria-label={theme === "dark" ? dict.theme.switchToLight : dict.theme.switchToDark}
      aria-pressed={theme === "light"}
      className="min-h-11 rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300 transition hover:border-slate-500 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300"
      onClick={toggleTheme}
      type="button"
    >
      <span className="sm:hidden">{dict.theme.label}</span>
      <span className="hidden sm:inline">{theme === "dark" ? dict.theme.light : dict.theme.dark}</span>
    </button>
  );
}