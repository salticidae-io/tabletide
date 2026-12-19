import { describe, expect, it } from "vitest";
import {
  deleteSavedQuery,
  loadQueryHistory,
  recordRecentQuery,
  saveQuery,
  type QueryHistoryStorage,
} from "./queryHistory";

class MemoryStorage implements QueryHistoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe("query history", () => {
  it("deduplicates recent queries and caps the list", () => {
    const storage = new MemoryStorage();
    let history = recordRecentQuery(storage, "connection-a", "SELECT 1", 1);
    history = recordRecentQuery(storage, "connection-a", "SELECT 2", 2);
    history = recordRecentQuery(storage, "connection-a", "SELECT 1", 3);

    expect(history.recent.map(({ sql }) => sql)).toEqual(["SELECT 1", "SELECT 2"]);
    for (let index = 0; index < 55; index += 1) {
      history = recordRecentQuery(storage, "connection-a", `SELECT ${index}`, index + 10);
    }
    expect(history.recent).toHaveLength(50);
  });

  it("keeps saved queries connection-scoped and supports deletion", () => {
    const storage = new MemoryStorage();
    const saved = saveQuery(storage, "connection-a", "Reports", "SELECT 1", "saved-1", 2);

    expect(loadQueryHistory(storage, "connection-a").saved).toEqual(saved.saved);
    expect(loadQueryHistory(storage, "connection-b").saved).toEqual([]);
    expect(deleteSavedQuery(storage, "connection-a", "saved-1").saved).toEqual([]);
  });

  it("recovers from corrupted storage", () => {
    const storage = new MemoryStorage();
    storage.setItem("tabletide-query-history:broken", "not json");
    expect(loadQueryHistory(storage, "broken")).toEqual({ recent: [], saved: [] });
  });

  it("keeps an in-memory copy if browser storage is unavailable", () => {
    const unavailableStorage: QueryHistoryStorage = {
      getItem: () => { throw new Error("Storage is unavailable"); },
      setItem: () => { throw new Error("Storage is unavailable"); },
    };

    recordRecentQuery(unavailableStorage, "memory-fallback", "SELECT 1", 1);
    expect(loadQueryHistory(unavailableStorage, "memory-fallback").recent).toEqual([
      { sql: "SELECT 1", timestamp: 1 },
    ]);
  });
});