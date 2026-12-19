import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import { requireCurrentSession } from "@/lib/http";
import type { ConnectionDetails } from "@/lib/db/types";
import type { SessionData } from "@/lib/session";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  dumpSql: vi.fn(),
  withAudit: vi.fn(async (_entry: unknown, operation: () => Promise<unknown>) => operation()),
}));
const { dumpSql, withAudit } = mocks;
vi.mock("@/lib/config", () => ({ getConfig: () => ({ exportTimeoutMs: 600_000 }) }));
vi.mock("@/lib/audit", () => ({ createAuditTarget: () => "mysql://test@127.0.0.1:3306/db", withAudit: mocks.withAudit }));
vi.mock("@/lib/db", () => ({ createDatabaseDriver: () => ({ dumpSql: mocks.dumpSql }) }));
vi.mock("@/lib/http", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/http")>(),
  requireCurrentSession: vi.fn(),
}));

const connection: ConnectionDetails = {
  engine: "mysql", host: "127.0.0.1", port: 3306, user: "test", password: "secret", database: "db", tls: false, readOnly: true,
};
const session: SessionData = { tokenId: "token-export", connection, expiresAt: 1 };

function request(query = "database=db", headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost/api/export?${query}`, { headers: { host: "localhost", ...headers } });
}

async function* chunks(): AsyncGenerator<{ text: string; rows?: number }> {
  yield { text: "-- dump\n" };
  yield { text: "INSERT INTO events VALUES (1);\n", rows: 1 };
}

beforeEach(() => {
  vi.mocked(requireCurrentSession).mockResolvedValue(session);
  dumpSql.mockReset();
  dumpSql.mockImplementation(() => chunks());
  withAudit.mockClear();
});

describe("GET /api/export", () => {
  it("streams SQL with attachment headers and audits read-only exports", async () => {
    const response = await GET(request("database=db&table=events&contents=both"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/sql");
    expect(response.headers.get("content-disposition")).toContain("db-events.sql");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toContain("INSERT INTO events");
    expect(dumpSql).toHaveBeenCalledWith({ database: "db", table: "events", contents: "both" });
    expect(withAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "export", table: "events", tokenId: "token-export" }), expect.any(Function));
  });

  it("rejects unauthenticated, malformed, and cross-site downloads", async () => {
    vi.mocked(requireCurrentSession).mockRejectedValueOnce(new AppError(401, "UNAUTHENTICATED", "Sign in."));
    expect((await GET(request())).status).toBe(401);
    expect((await GET(request("table=events"))).status).toBe(400);
    expect((await GET(request("database=db", { "sec-fetch-site": "cross-site" }))).status).toBe(403);
    expect(dumpSql).not.toHaveBeenCalled();
  });

  it("returns JSON errors when the driver fails before the response starts", async () => {
    dumpSql.mockImplementationOnce(async function* () {
      throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
    });
    const response = await GET(request("database=db&table=missing"));

    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("TABLE_NOT_FOUND");
  });

  it("fails closed if the audit record cannot start and marks mid-stream failures", async () => {
    let iterated = false;
    dumpSql.mockImplementationOnce(() => (async function* () {
      iterated = true;
      yield { text: "-- partial dump\n" };
      throw new Error("connection dropped");
    })());
    withAudit.mockRejectedValueOnce(new AppError(500, "AUDIT_UNAVAILABLE", "Audit unavailable."));

    const unavailable = await GET(request());
    expect(unavailable.status).toBe(500);
    expect(iterated).toBe(false);

    dumpSql.mockImplementationOnce(() => (async function* () {
      yield { text: "-- partial dump\n" };
      throw new Error("connection dropped");
    })());
    const midStreamFailure = await GET(request());
    expect(midStreamFailure.status).toBe(200);
    expect(await midStreamFailure.text()).toContain("-- ERROR: SQL dump aborted; this file is incomplete.");
  });
});