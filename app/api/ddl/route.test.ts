import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import { requireCurrentSession } from "@/lib/http";
import type { ConnectionDetails } from "@/lib/db/types";
import type { SessionData } from "@/lib/session";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  executeDdl: vi.fn(async () => {}),
  withAudit: vi.fn(async (_entry: unknown, operation: () => Promise<unknown>) => operation()),
}));
const { executeDdl, withAudit } = mocks;
vi.mock("@/lib/audit", () => ({ createAuditTarget: () => "mysql://test@127.0.0.1:3306/db", withAudit: mocks.withAudit }));
vi.mock("@/lib/db", () => ({ createDatabaseDriver: () => ({ executeDdl: mocks.executeDdl, listTables: async () => [], describeStructure: async () => ({ columns: [], indexes: [] }) }) }));
vi.mock("@/lib/http", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/http")>(), requireCurrentSession: vi.fn() }));

const connection: ConnectionDetails = {
  engine: "mysql", host: "127.0.0.1", port: 3306, user: "test", password: "secret", database: "db", tls: false, readOnly: false,
};
const session: SessionData = { tokenId: "token-3", connection, expiresAt: 1 };

function request(body: unknown): Request {
  return new Request("http://localhost/api/ddl", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.mocked(requireCurrentSession).mockResolvedValue(session);
  executeDdl.mockClear();
  withAudit.mockClear();
});

describe("POST /api/ddl", () => {
  const operation = { kind: "create_table", table: "new_events", columns: [{ name: "id", type: "INT", nullable: false }], primaryKey: ["id"] };

  it("returns a preview without applying DDL and allows preview for read-only sessions", async () => {
    vi.mocked(requireCurrentSession).mockResolvedValueOnce({ ...session, connection: { ...connection, readOnly: true } });
    const response = await POST(request({ mode: "preview", database: "db", operation }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { sql: expect.stringContaining("CREATE TABLE") } });
    expect(executeDdl).not.toHaveBeenCalled();
  });

  it("audits execution and rejects read-only or invalid operations", async () => {
    const response = await POST(request({ mode: "execute", database: "db", operation }));
    expect(response.status).toBe(200);
    expect(executeDdl).toHaveBeenCalledWith(expect.stringContaining("CREATE TABLE"));
    expect(withAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "ddl" }), expect.any(Function));

    vi.mocked(requireCurrentSession).mockResolvedValueOnce({ ...session, connection: { ...connection, readOnly: true } });
    expect((await POST(request({ mode: "execute", database: "db", operation }))).status).toBe(403);
    expect((await POST(request({ mode: "execute", database: "db", operation: { kind: "create_table", table: "t", columns: [] } }))).status).toBe(400);
  });

  it("rejects anonymous calls", async () => {
    vi.mocked(requireCurrentSession).mockRejectedValueOnce(new AppError(401, "UNAUTHENTICATED", "Sign in."));
    expect((await POST(request({ mode: "preview", database: "db", operation }))).status).toBe(401);
  });
});