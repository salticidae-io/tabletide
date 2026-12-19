import { describe, expect, it, vi } from "vitest";
import { AppError } from "./errors";
import { createAuditTarget, createStdoutAuditSink, withAudit, type AuditEntry, type AuditSink } from "./audit";

const entry: AuditEntry = {
  tokenId: "token-123",
  target: "mysql://reader@127.0.0.1:3306/analytics",
  action: "query",
  database: "analytics",
  statement: "SELECT 1",
};

describe("audit logging", () => {
  it("fails closed when the start record cannot be written", async () => {
    const operation = vi.fn(async () => "done");
    const sink: AuditSink = {
      start: vi.fn(async () => { throw new Error("offline"); }),
      finish: vi.fn(async () => {}),
    };

    await expect(withAudit(entry, operation, sink)).rejects.toMatchObject({ code: "AUDIT_UNAVAILABLE", status: 500 });
    expect(operation).not.toHaveBeenCalled();
    expect(sink.finish).not.toHaveBeenCalled();
  });

  it("writes structured start/finish JSON lines and marks statement errors", async () => {
    const lines: string[] = [];
    const sink = createStdoutAuditSink((line) => lines.push(line));
    const result = await withAudit(entry, async () => [{ sql: "SELECT 1", ok: false, error: "bad query" }], sink);

    expect(result).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ type: "tabletide_audit", tokenId: "token-123", status: "started" });
    expect(JSON.parse(lines[1] ?? "{}")).toMatchObject({ type: "tabletide_audit", status: "error" });
  });

  it("truncates the recorded statement to 64 KiB and updates row counts", async () => {
    const start = vi.fn(async (recordedEntry: AuditEntry) => {
      expect(recordedEntry.statement).toBe("a".repeat(65_535));
      return "audit-id";
    });
    const finish = vi.fn(async () => {});
    const sink: AuditSink = { start, finish };
    const statement = `${"a".repeat(65_535)}é`;

    await withAudit({ ...entry, statement }, async () => ({ affectedRows: 3 }), sink);

    expect(Buffer.byteLength(start.mock.calls[0]?.[0].statement ?? "", "utf8")).toBeLessThanOrEqual(64 * 1024);
    expect(finish).toHaveBeenCalledWith("audit-id", expect.objectContaining({ status: "success", affectedRows: 3 }));
  });

  it("records operation failures before rethrowing them", async () => {
    const finish = vi.fn(async () => {});
    const sink: AuditSink = { start: async () => "audit-id", finish };
    const failure = new AppError(400, "SQL_ERROR", "invalid SQL");

    await expect(withAudit(entry, async () => { throw failure; }, sink)).rejects.toBe(failure);
    expect(finish).toHaveBeenCalledWith("audit-id", expect.objectContaining({ status: "error" }));
  });

  it("formats a target without including its password", () => {
    expect(createAuditTarget({
      engine: "mysql", host: "::1", port: 3306, user: "user@name", password: "secret", database: "analytics", tls: false, readOnly: false,
    })).toBe("mysql://user%40name@[::1]:3306/analytics");
  });
});