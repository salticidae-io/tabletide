import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { localeFromHint, locales, negotiateLocale } from "../lib/i18n/config";
import "./support";

describe("i18n locale negotiation fuzz properties", () => {
  it("always resolves arbitrary Accept-Language values to a supported locale", () => {
    fc.assert(fc.property(fc.string({ maxLength: 1024 }), (header) => {
      expect(locales).toContain(negotiateLocale(undefined, header));
    }));
  });

  it("maps arbitrary token hints to a supported locale or no preference", () => {
    fc.assert(fc.property(fc.string({ maxLength: 128 }), (hint) => {
      const locale = localeFromHint(hint);
      expect(locale === undefined || locales.includes(locale)).toBe(true);
    }));
  });
});