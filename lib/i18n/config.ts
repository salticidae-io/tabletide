export const locales = ["en", "es", "pt-BR"] as const;
export type Locale = (typeof locales)[number];

export const defaultLocale: Locale = "en";
export const LOCALE_COOKIE = "tabletide-locale";
export const LANGUAGE_TAG_PATTERN = /^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*$/;

export function isLocale(value: string): value is Locale {
  return locales.some((locale) => locale === value);
}

function localeForLanguageTag(tag: string): Locale | undefined {
  const normalized = tag.trim().replaceAll("_", "-").toLowerCase();
  if (normalized === "") return undefined;
  if (normalized === "pt" || normalized.startsWith("pt-")) return "pt-BR";
  if (normalized === "es" || normalized.startsWith("es-")) return "es";
  if (normalized === "en" || normalized.startsWith("en-")) return "en";
  return undefined;
}

export function localeFromHint(tag: string): Locale | undefined {
  return localeForLanguageTag(tag);
}

export function negotiateLocale(cookieValue: string | null | undefined, acceptLanguage: string | null | undefined): Locale {
  if (cookieValue !== null && cookieValue !== undefined && isLocale(cookieValue)) {
    return locales.find((locale) => locale.toLowerCase() === cookieValue.toLowerCase()) ?? defaultLocale;
  }

  if (acceptLanguage === null || acceptLanguage === undefined) return defaultLocale;

  const candidates = acceptLanguage.split(",").flatMap((entry, index) => {
    const [tagPart, ...parameters] = entry.trim().split(";");
    const tag = tagPart?.trim() ?? "";
    let quality = 1;
    for (const parameter of parameters) {
      if (!/^\s*q\s*=/i.test(parameter)) continue;
      const match = /^\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*$/i.exec(parameter);
      quality = match === null ? 0 : Number(match[1]);
    }
    const locale = localeForLanguageTag(tag);
    return quality > 0 && locale !== undefined ? [{ locale, quality, index }] : [];
  });

  candidates.sort((left, right) => right.quality - left.quality || left.index - right.index);
  return candidates[0]?.locale ?? defaultLocale;
}