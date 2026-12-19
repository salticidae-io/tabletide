import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { deleteSavedQuery, loadQueryHistory, recordRecentQuery, saveQuery } from "../lib/queryHistory";
import { loadCorpus } from "./support";

function storageWith(raw: string): Storage {
  return {
    getItem: () => raw,
    setItem: () => undefined,
    clear: () => undefined,
    key: () => null,
    removeItem: () => undefined,
    get length() { return 1; },
  };
}

describe("query history fuzz properties", () => {
  it("loads arbitrary stored strings and prototype-like JSON keys without throwing", () => {
    for (const raw of [...loadCorpus("query-history"), '{"__proto__":{"polluted":true},"recent":[],"saved":[]}']) {
      expect(() => loadQueryHistory(storageWith(raw), "corpus-key")).not.toThrow();
    }
    fc.assert(fc.property(fc.string({ maxLength: 2_048 }), (raw) => {
      const loaded = loadQueryHistory(storageWith(raw), `fuzz-${raw.length}`);
      expect(Array.isArray(loaded.recent)).toBe(true);
      expect(Array.isArray(loaded.saved)).toBe(true);
    }));
    fc.assert(fc.property(fc.dictionary(fc.string({ maxLength: 20 }), fc.jsonValue(), { maxKeys: 8 }), (value) => {
      const loaded = loadQueryHistory(storageWith(JSON.stringify(value)), `json-${Object.keys(value).length}`);
      expect(Array.isArray(loaded.recent)).toBe(true);
      expect(Array.isArray(loaded.saved)).toBe(true);
    }));
  });

  it("maintains recent-query and saved-query cap, dedupe, and newest-first invariants", () => {
    fc.assert(fc.property(fc.array(fc.string({ maxLength: 20 }), { minLength: 1, maxLength: 120 }), (queries) => {
      const items = new Map<string, string>();
      const storageData = new Map<string, string>();
      const connectionKey = JSON.stringify(queries);
      const storage = {
        getItem: (key: string) => storageData.get(key) ?? null,
        setItem: (key: string, value: string) => storageData.set(key, value),
      };
      for (let index = 0; index < queries.length; index += 1) {
        const query = queries[index] ?? "";
        items.delete(query);
        items.set(query, query);
        recordRecentQuery(storage, connectionKey, query, index);
      }
      const history = loadQueryHistory(storage, connectionKey);
      const expected = [...items.keys()].reverse().slice(0, 50);
      expect(history.recent.map(({ sql }) => sql)).toEqual(expected);
      expect(history.recent.length).toBeLessThanOrEqual(50);

      let saved = history;
      for (let index = 0; index < Math.min(queries.length, 110); index += 1) {
        const query = queries[index] ?? "";
        saved = saveQuery(storage, connectionKey, `query-${index % 5}`, query, `id-${index % 7}`, index);
      }
      expect(saved.saved.length).toBeLessThanOrEqual(100);
      expect(new Set(saved.saved.map(({ id }) => id)).size).toBe(saved.saved.length);
      if (saved.saved.length > 0) {
        const firstId = saved.saved[0]?.id;
        expect(deleteSavedQuery(storage, connectionKey, firstId ?? "missing").saved.some(({ id }) => id === firstId)).toBe(false);
      }
    }));
  });
});