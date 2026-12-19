import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import { requireCurrentSession } from "@/lib/http";
import type { ConnectionDetails } from "@/lib/db/types";
import type { SessionData } from "@/lib/session";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  importRows: vi.fn(async (_database: string, _table: string, _columns: readonly string[], rows: readonly (readonly (string | null)[])[]) => ({ affectedRows: rows.length })),
  runScript: vi.fn(async (statements: readonly string[]) => statements.map((sql) => ({
    sql, ok: true as const, result: { columns: [], rows: [], rowCount: 0, limited: false },
  }))),
  withAudit: vi.fn(async (_entry: unknown, operation: () => Promise<unknown>) => operation()),
}));
const { importRows, runScript, withAudit } = mocks;
vi.mock("@/lib/config", () => ({ getConfig: () => ({ maxRows: 1000 }) }));
vi.mock("@/lib/audit", () => ({ createAuditTarget: () => "mysql://test@127.0.0.1:3306/db", withAudit: mocks.withAudit }));
vi.mock("@/lib/db", () => ({ createDatabaseDriver: () => ({ importRows: mocks.importRows, runScript: mocks.runScript, describeTable: async () => [{ name: "id", type: "int" }, { name: "note", type: "text" }] }) }));
vi.mock("@/lib/http", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/http")>(), requireCurrentSession: vi.fn() }));

const connection: ConnectionDetails = {
  engine: "mysql", host: "127.0.0.1", port: 3306, user: "test", password: "secret", database: "db", tls: false, readOnly: false,
};
const session: SessionData = { tokenId: "token-2", connection, expiresAt: 1 };

function request(body: unknown): Request {
  return new Request("http://localhost/api/import", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.mocked(requireCurrentSession).mockResolvedValue(session);
  importRows.mockClear();
  runScript.mockClear();
  withAudit.mockClear();
});

describe("POST /api/import", () => {
  it("parses CSV headers and optionally maps empty fields to null", async () => {
    const response = await POST(request({ format: "csv", database: "db", table: "events", content: "id,note\r\n1,\r\n2,\"hello, world\"", emptyAsNull: true }));

    expect(response.status).toBe(200);
    expect(importRows).toHaveBeenCalledWith("db", "events", ["id", "note"], [["1", null], ["2", "hello, world"]]);
    expect(withAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "import_csv", table: "events" }), expect.any(Function));
  });

  it("runs bounded SQL imports and rejects invalid/read-only requests", async () => {
    const sql = await POST(request({ format: "sql", database: "db", content: "CREATE TABLE a (id INT); SELECT 1" }));
    expect(sql.status).toBe(200);
    expect(runScript).toHaveBeenCalledWith(["CREATE TABLE a (id INT)", "SELECT 1"], "db", 1000);

    const tooMany = await POST(request({ format: "sql", database: "db", content: Array.from({ length: 1_001 }, () => "SELECT 1").join(";") }));
    expect(tooMany.status).toBe(400);
    vi.mocked(requireCurrentSession).mockResolvedValueOnce({ ...session, connection: { ...connection, readOnly: true } });
    expect((await POST(request({ format: "csv", database: "db", table: "events", content: "id\n1" }))).status).toBe(403);
    expect(importRows).not.toHaveBeenCalled();
  });

  it("rejects unknown headers and unauthenticated requests", async () => {
    expect((await POST(request({ format: "csv", database: "db", table: "events", content: "unknown\nx" }))).status).toBe(400);
    vi.mocked(requireCurrentSession).mockRejectedValueOnce(new AppError(401, "UNAUTHENTICATED", "Sign in."));
    expect((await POST(request({ format: "csv", database: "db", table: "events", content: "id\nx" }))).status).toBe(401);
    expect(importRows).not.toHaveBeenCalled();
  });
});