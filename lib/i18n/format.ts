import type { Locale } from "./config";

export type PluralForms = { readonly one: string; readonly other: string };

export function interpolate(template: string, variables: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (placeholder, key: string) => {
    const value = variables[key];
    return value === undefined ? placeholder : String(value);
  });
}

export function plural(
  locale: Locale,
  count: number,
  forms: PluralForms,
  variables: Readonly<Record<string, string | number>> = {},
): string {
  const category = new Intl.PluralRules(locale).select(count);
  return interpolate(category === "one" ? forms.one : forms.other, { ...variables, count: formatNumber(locale, count) });
}

export function formatNumber(locale: Locale, value: number): string {
  return new Intl.NumberFormat(locale).format(value);
}

export function formatInteger(locale: Locale, value: string | null): string {
  if (value === null || !/^-?\d+$/.test(value)) return value ?? "—";
  return new Intl.NumberFormat(locale).format(BigInt(value));
}