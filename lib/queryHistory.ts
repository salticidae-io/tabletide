import { z } from "zod";

const queryEntrySchema = z.object({
  sql: z.string().max(100_000),
  timestamp: z.number().finite(),
}).strict();
const savedQuerySchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  sql: z.string().min(1).max(100_000),
  updatedAt: z.number().finite(),
}).strict();
const queryHistorySchema = z.object({
  recent: z.array(queryEntrySchema).max(50),
  saved: z.array(savedQuerySchema).max(100),
}).strict();

export type QueryHistory = z.infer<typeof queryHistorySchema>;
export type QueryHistoryStorage = Pick<Storage, "getItem" | "setItem">;

const HISTORY_LIMIT = 50;
const SAVED_LIMIT = 100;
const memoryHistory = new Map<string, QueryHistory>();

function storageKey(connectionKey: string): string {
  return `tabletide-query-history:${connectionKey}`;
}

function emptyHistory(): QueryHistory {
  return { recent: [], saved: [] };
}

export function loadQueryHistory(storage: QueryHistoryStorage | undefined, connectionKey: string): QueryHistory {
  const key = storageKey(connectionKey);
  if (storage !== undefined) {
    try {
      const raw = storage.getItem(key);
      if (raw === null) return memoryHistory.get(key) ?? emptyHistory();
      const parsed = queryHistorySchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        memoryHistory.set(key, parsed.data);
        return parsed.data;
      }
    } catch {
      return memoryHistory.get(key) ?? emptyHistory();
    }
  }
  return memoryHistory.get(key) ?? emptyHistory();
}

function persist(storage: QueryHistoryStorage | undefined, connectionKey: string, history: QueryHistory): QueryHistory {
  const key = storageKey(connectionKey);
  memoryHistory.set(key, history);
  if (storage !== undefined) {
    try {
      storage.setItem(key, JSON.stringify(history));
    } catch {
      return history;
    }
  }
  return history;
}

export function recordRecentQuery(
  storage: QueryHistoryStorage | undefined,
  connectionKey: string,
  sql: string,
  timestamp = Date.now(),
): QueryHistory {
  const history = loadQueryHistory(storage, connectionKey);
  const recent = [{ sql, timestamp }, ...history.recent.filter((entry) => entry.sql !== sql)].slice(0, HISTORY_LIMIT);
  return persist(storage, connectionKey, { ...history, recent });
}

export function saveQuery(
  storage: QueryHistoryStorage | undefined,
  connectionKey: string,
  name: string,
  sql: string,
  id: string,
  updatedAt = Date.now(),
): QueryHistory {
  const history = loadQueryHistory(storage, connectionKey);
  const saved = [{ id, name, sql, updatedAt }, ...history.saved.filter((query) => query.id !== id)].slice(0, SAVED_LIMIT);
  return persist(storage, connectionKey, { ...history, saved });
}

export function deleteSavedQuery(
  storage: QueryHistoryStorage | undefined,
  connectionKey: string,
  id: string,
): QueryHistory {
  const history = loadQueryHistory(storage, connectionKey);
  return persist(storage, connectionKey, {
    ...history,
    saved: history.saved.filter((query) => query.id !== id),
  });
}