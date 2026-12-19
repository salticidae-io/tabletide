import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import { requireCurrentSession } from "@/lib/http";
import type { ConnectionDetails } from "@/lib/db/types";
import type { SessionData } from "@/lib/session";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  mutateRow: vi.fn(async () => ({ affectedRows: 1 })),
  withAudit: vi.fn(async (_entry: unknown, operation: () => Promise<unknown>) => operation()),
}));
const { mutateRow, withAudit } = mocks;
vi.mock("@/lib/audit", () => ({ createAuditTarget: () => "mysql://test@127.0.0.1:3306/db", withAudit: mocks.withAudit }));
vi.mock("@/lib/db", () => ({ createDatabaseDriver: () => ({ mutateRow: mocks.mutateRow }) }));
vi.mock("@/lib/http", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/http")>(),
  requireCurrentSession: vi.fn(),
}));

const connection: ConnectionDetails = {
  engine: "mysql", host: "127.0.0.1", port: 3306, user: "test", password: "secret", database: "db", tls: false, readOnly: false,
};
const session: SessionData = { tokenId: "token-1", connection, expiresAt: 1 };

function request(body: unknown): Request {
  return new Request("http://localhost/api/rows", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.mocked(requireCurrentSession).mockResolvedValue(session);
  mutateRow.mockClear();
  withAudit.mockClear();
});

describe("POST /api/rows", () => {
  it("audits and applies a primary-key-scoped update request", async () => {
    const response = await POST(request({ database: "db", table: "events", mutation: { kind: "update", key: { id: "1" }, values: { label: "changed" } } }));

    expect(response.status).toBe(200);
    expect(mutateRow).toHaveBeenCalledWith("db", "events", { kind: "update", key: { id: "1" }, values: { label: "changed" } });
    expect(withAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "row_update", table: "events" }), expect.any(Function));
  });

  it("rejects unauthenticated, read-only, and malformed requests", async () => {
    vi.mocked(requireCurrentSession).mockRejectedValueOnce(new AppError(401, "UNAUTHENTICATED", "Sign in."));
    expect((await POST(request({}))).status).toBe(401);
    vi.mocked(requireCurrentSession).mockResolvedValueOnce({ ...session, connection: { ...connection, readOnly: true } });
    expect((await POST(request({ database: "db", table: "events", mutation: { kind: "delete", key: { id: "1" } } }))).status).toBe(403);
    expect((await POST(request({ database: "db", table: "events", mutation: { kind: "unknown" } }))).status).toBe(400);
    expect(mutateRow).not.toHaveBeenCalled();
  });

  it("does not execute when the audit start fails", async () => {
    withAudit.mockRejectedValueOnce(new AppError(500, "AUDIT_UNAVAILABLE", "Audit unavailable."));
    const response = await POST(request({ database: "db", table: "events", mutation: { kind: "insert", values: { label: "new" } } }));

    expect(response.status).toBe(500);
    expect(mutateRow).not.toHaveBeenCalled();
  });
});