import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { ConnectionDetails, TableStructure } from "../lib/db/types";
import { requireCurrentSession } from "../lib/http";
import { POST as browsePost } from "../app/api/browse/route";
import { POST as ddlPost } from "../app/api/ddl/route";
import { POST as importPost } from "../app/api/import/route";
import { POST as queryPost } from "../app/api/query/route";
import { POST as rowsPost } from "../app/api/rows/route";
import { loadCorpus } from "./support";

const mocks = vi.hoisted(() => ({
  browseTable: vi.fn(async () => ({ columns: ["id"], rows: [[1]], page: 0, pageSize: 1, hasMore: false })),
  describeTable: vi.fn(async () => [{ name: "id", type: "INT" }, { name: "label", type: "TEXT" }]),
  describeStructure: vi.fn(async (): Promise<TableStructure> => ({
    columns: [
      { name: "id", type: "INT", nullable: false, key: "PRI", default: null, extra: "" },
      { name: "label", type: "TEXT", nullable: true, key: "", default: null, extra: "" },
    ],
    indexes: [{ name: "PRIMARY", columns: ["id"], unique: true, primary: true, type: "BTREE" }],
    info: { engine: "InnoDB", rows: null, sizeBytes: null, comment: null },
    createStatement: "CREATE TABLE events (id INT PRIMARY KEY, label TEXT)",
  })),
  executeDdl: vi.fn(async () => undefined),
  importRows: vi.fn(async (_database: string, _table: string, _columns: readonly string[], rows: readonly (readonly (string | null)[])[]) => ({ affectedRows: rows.length })),
  listTables: vi.fn(async () => [] as readonly string[]),
  mutateRow: vi.fn(async () => ({ affectedRows: 1 })),
  runScript: vi.fn(async (statements: readonly string[]) => statements.map((sql) => ({
    sql, ok: true as const, result: { columns: [], rows: [], rowCount: 0, limited: false },
  }))),
  withAudit: vi.fn(async (_entry: unknown, operation: () => Promise<unknown>) => operation()),
}));

vi.mock("@/lib/config", () => ({ getConfig: () => ({ maxRows: 1_000 }) }));
vi.mock("@/lib/audit", () => ({ createAuditTarget: () => "mysql://fuzz@127.0.0.1:3306/db", withAudit: mocks.withAudit }));
vi.mock("@/lib/db", () => ({ createDatabaseDriver: () => mocks }));
vi.mock("@/lib/http", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/http")>(),
  requireCurrentSession: vi.fn(),
}));

const connection: ConnectionDetails = {
  engine: "mysql", host: "127.0.0.1", port: 3306, user: "fuzz", password: "unused", database: "db", tls: false, readOnly: false,
};
const session = { tokenId: "fuzz-token-id", connection, expiresAt: 1 };
const validDdlOperation = { kind: "create_table", table: "new_events", columns: [{ name: "id", type: "INT" }], primaryKey: ["id"] };
const routeSeeds: readonly unknown[] = [
  ...loadCorpus("http-json").map((value) => JSON.parse(value) as unknown),
  { database: "db", table: "events", page: 0, pageSize: 1, filters: [] },
  { mode: "preview", database: "db", operation: validDdlOperation },
  { mode: "execute", database: "db", operation: validDdlOperation },
  { format: "csv", database: "db", table: "events", content: "id,label\n1,test" },
  { format: "sql", database: "db", content: "SELECT 1" },
  { sql: "SELECT 1" },
  { database: "db", table: "events", mutation: { kind: "insert", values: { label: "test" } } },
];

function request(path: string, body: unknown): Request {
  return new Request(`http://localhost/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost" },
    body: JSON.stringify(body),
  });
}

async function assertResponseIsNotServerError(response: Response): Promise<void> {
  expect(response.status).toBeLessThan(500);
  if (response.status >= 400) {
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({ error: { code: expect.any(String), message: expect.any(String) } });
  }
}

beforeEach(() => {
  vi.mocked(requireCurrentSession).mockResolvedValue(session);
  mocks.browseTable.mockClear();
  mocks.describeTable.mockClear();
  mocks.describeStructure.mockClear();
  mocks.executeDdl.mockClear();
  mocks.importRows.mockClear();
  mocks.listTables.mockClear();
  mocks.mutateRow.mockClear();
  mocks.runScript.mockClear();
  mocks.withAudit.mockClear();
});

describe("JSON route fuzz properties", () => {
  it("keeps all JSON API handlers out of 5xx for arbitrary structured bodies", async () => {
    await fc.assert(fc.asyncProperty(fc.oneof(fc.jsonValue(), fc.constantFrom(...routeSeeds)), async (body) => {
      const responses = await Promise.all([
        browsePost(request("browse", body)),
        ddlPost(request("ddl", body)),
        importPost(request("import", body)),
        queryPost(request("query", body)),
        rowsPost(request("rows", body)),
      ]);
      for (const response of responses) await assertResponseIsNotServerError(response);
      if (responses[0].status !== 200) expect(mocks.browseTable).not.toHaveBeenCalled();
      if (responses[1].status >= 400) expect(mocks.executeDdl).not.toHaveBeenCalled();
      if (responses[2].status >= 400) {
        expect(mocks.importRows).not.toHaveBeenCalled();
      }
      if (responses[2].status >= 400 && responses[3].status >= 400) expect(mocks.runScript).not.toHaveBeenCalled();
      if (responses[4].status >= 400) expect(mocks.mutateRow).not.toHaveBeenCalled();
      mocks.browseTable.mockClear();
      mocks.executeDdl.mockClear();
      mocks.importRows.mockClear();
      mocks.runScript.mockClear();
      mocks.mutateRow.mockClear();
    }));
  });
});