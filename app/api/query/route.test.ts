import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import { requireCurrentSession } from "@/lib/http";
import type { ConnectionDetails } from "@/lib/db/types";
import type { SessionData } from "@/lib/session";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  runScript: vi.fn(async (statements: readonly string[]) => statements.map((sql) => ({
    sql,
    ok: true as const,
    result: { columns: ["result"], rows: [[1]], rowCount: 1, limited: false },
  }))),
  withAudit: vi.fn(async (_entry: unknown, operation: () => Promise<unknown>) => operation()),
}));
const { runScript, withAudit } = mocks;

vi.mock("@/lib/config", () => ({ getConfig: () => ({ maxRows: 1000 }) }));
vi.mock("@/lib/audit", () => ({
  createAuditTarget: () => "mysql://test@127.0.0.1:3306/analytics",
  withAudit: mocks.withAudit,
}));
vi.mock("@/lib/db", () => ({
  createDatabaseDriver: () => ({ runScript: mocks.runScript }),
}));
vi.mock("@/lib/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/http")>();
  return { ...actual, requireCurrentSession: vi.fn() };
});

const connection: ConnectionDetails = {
  engine: "mysql",
  host: "127.0.0.1",
  port: 3306,
  user: "test",
  password: "test",
  database: "analytics",
  tls: false,
  readOnly: true,
};

function request(body: unknown): Request {
  return new Request("http://localhost/api/query", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost",
      host: "localhost",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  const session: SessionData = { connection, expiresAt: 1 };
  vi.mocked(requireCurrentSession).mockResolvedValue(session);
  runScript.mockClear();
  withAudit.mockClear();
});

describe("POST /api/query", () => {
  it("splits a script and delegates statements in order", async () => {
    const response = await POST(request({ sql: "SELECT 1; SELECT 'two; still two';" }));

    expect(response.status).toBe(200);
    expect(runScript).toHaveBeenCalledWith(["SELECT 1", "SELECT 'two; still two'"], undefined, 1000);
    expect(withAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "query", tokenId: "legacy-session" }), expect.any(Function));
    expect(await response.json()).toMatchObject({ data: { statements: [{ ok: true }, { ok: true }] } });
  });

  it("adds EXPLAIN to one statement", async () => {
    const response = await POST(request({ sql: "SELECT 1", mode: "explain" }));

    expect(response.status).toBe(200);
    expect(runScript).toHaveBeenCalledWith(["EXPLAIN SELECT 1"], undefined, 1000);
  });

  it("rejects explain mode with multiple statements or an existing explain keyword", async () => {
    const multiple = await POST(request({ sql: "SELECT 1; SELECT 2", mode: "explain" }));
    const existing = await POST(request({ sql: "/* comment */ EXPLAIN ANALYZE SELECT 1", mode: "explain" }));

    expect(multiple.status).toBe(400);
    expect(existing.status).toBe(400);
    expect(runScript).not.toHaveBeenCalled();
  });

  it("rejects scripts with more than fifty statements", async () => {
    const sql = Array.from({ length: 51 }, () => "SELECT 1").join(";");
    const response = await POST(request({ sql }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "TOO_MANY_STATEMENTS" } });
    expect(runScript).not.toHaveBeenCalled();
  });

  it("rejects an empty script", async () => {
    const response = await POST(request({ sql: " ; -- only a comment\n ; " }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_SQL" } });
  });

  it("requires an authenticated session", async () => {
    vi.mocked(requireCurrentSession).mockRejectedValue(new AppError(401, "UNAUTHENTICATED", "A valid session is required."));
    const response = await POST(request({ sql: "SELECT 1" }));

    expect(response.status).toBe(401);
    expect(runScript).not.toHaveBeenCalled();
  });
});