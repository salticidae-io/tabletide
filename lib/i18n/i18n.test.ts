import { describe, expect, it } from "vitest";
import { defaultLocale, isLocale, localeFromHint, locales, negotiateLocale } from "./config";
import { getDictionary } from "./index";
import { formatInteger, formatNumber, interpolate, plural } from "./format";

function flattenStrings(value: unknown, path = ""): ReadonlyMap<string, string> {
  if (typeof value === "string") return new Map([[path, value]]);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return new Map();
  return new Map(Object.entries(value).flatMap(([key, child]) => [...flattenStrings(child, path === "" ? key : `${path}.${key}`)]));
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1] ?? "").sort();
}

describe("locale negotiation", () => {
  it("prefers a valid locale cookie", () => {
    expect(negotiateLocale("es", "pt-BR, en;q=0.8")).toBe("es");
    expect(negotiateLocale("pt-BR", "es")).toBe("pt-BR");
  });

  it("chooses the highest-quality supported language and matches regional tags", () => {
    expect(negotiateLocale(undefined, "fr-CA, es-MX;q=0.8, pt-PT;q=0.9")).toBe("pt-BR");
    expect(negotiateLocale(undefined, "es-MX, en;q=0.8")).toBe("es");
    expect(negotiateLocale(undefined, "pt;q=0.7")).toBe("pt-BR");
  });

  it("falls back to English for invalid or excluded preferences", () => {
    expect(negotiateLocale("invalid", "fr-CA")).toBe(defaultLocale);
    expect(negotiateLocale(undefined, "es;q=0, pt;q=bogus")).toBe(defaultLocale);
    expect(isLocale("pt-BR")).toBe(true);
    expect(isLocale("pt-br")).toBe(false);
  });

  it("maps token locale hints to supported locales", () => {
    expect(localeFromHint("es-MX")).toBe("es");
    expect(localeFromHint("pt")).toBe("pt-BR");
    expect(localeFromHint("fr")).toBeUndefined();
    expect(localeFromHint("")).toBeUndefined();
  });
});

describe("translation dictionaries", () => {
  it("have identical string keys and interpolation placeholders", () => {
    const source = flattenStrings(getDictionary("en"));
    for (const locale of locales) {
      const translated = flattenStrings(getDictionary(locale));
      expect([...translated.keys()].sort(), locale).toEqual([...source.keys()].sort());
      for (const [key, template] of source) {
        expect(placeholders(translated.get(key) ?? ""), `${locale}:${key}`).toEqual(placeholders(template));
      }
    }
  });

  it("interpolates safely, pluralizes, and formats counts for each locale", () => {
    expect(interpolate("{count} rows for {database}", { count: 2, database: "analytics" })).toBe("2 rows for analytics");
    expect(plural("en", 1, getDictionary("en").manager.rowCount)).toBe("1 row");
    expect(plural("es", 2, getDictionary("es").manager.rowCount)).toBe("2 filas");
    expect(formatNumber("en", 1_234_567)).toBe("1,234,567");
    expect(formatNumber("es", 1_234_567)).toBe("1.234.567");
    expect(formatNumber("pt-BR", 1_234_567)).toBe("1.234.567");
    expect(formatInteger("en", "12345678901234567890")).toBe("12,345,678,901,234,567,890");
    expect(formatInteger("es", null)).toBe("—");
  });
});