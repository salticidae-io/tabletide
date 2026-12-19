import { randomUUID } from "node:crypto";
import { getConfig } from "./config";
import { getCredentialPool } from "./credentialStore";
import { AppError } from "./errors";
import type { ConnectionDetails } from "./db/types";

export type AuditAction =
  | "query"
  | "explain"
  | "row_insert"
  | "row_update"
  | "row_delete"
  | "import_csv"
  | "import_sql"
  | "ddl"
  | "export";

export type AuditEntry = {
  readonly tokenId: string;
  readonly target: string;
  readonly action: AuditAction;
  readonly database?: string;
  readonly table?: string;
  readonly statement: string;
  readonly details?: Readonly<Record<string, unknown>>;
};

export type AuditFinish = {
  readonly status: "success" | "error";
  readonly affectedRows: number | null;
  readonly durationMs: number;
};

export interface AuditSink {
  start(entry: AuditEntry): Promise<string>;
  finish(id: string, result: AuditFinish): Promise<void>;
}

const MAX_STATEMENT_BYTES = 64 * 1024;

function truncateStatement(statement: string): string {
  const bytes = Buffer.from(statement, "utf8");
  if (bytes.byteLength <= MAX_STATEMENT_BYTES) return statement;
  for (let length = MAX_STATEMENT_BYTES; length >= MAX_STATEMENT_BYTES - 4; length -= 1) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
    } catch {
      continue;
    }
  }
  return "";
}

function serializeDetails(details: Readonly<Record<string, unknown>> | undefined): string {
  try {
    return JSON.stringify(details ?? {});
  } catch (cause) {
    throw new AppError(400, "INVALID_AUDIT_DETAILS", "Audit details must be JSON serializable.", { cause });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function affectedRows(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.trunc(value));
  if (Array.isArray(value)) {
    const counts = value.flatMap((item) => {
      const object = objectValue(item);
      if (object?.ok === false) return [];
      return object === undefined ? [] : [affectedRows(object.result) ?? affectedRows(object)];
    }).filter((count): count is number => count !== null);
    return counts.length === 0 ? null : counts.reduce((total, count) => total + count, 0);
  }
  const object = objectValue(value);
  if (object === undefined) return null;
  if (typeof object.affectedRows === "number") return Math.max(0, Math.trunc(object.affectedRows));
  if (typeof object.rowCount === "number") return Math.max(0, Math.trunc(object.rowCount));
  if (Array.isArray(object.statements)) return affectedRows(object.statements);
  return null;
}

function operationSucceeded(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.every((item) => {
      const object = objectValue(item);
      return object?.ok !== false;
    });
  }
  const object = objectValue(value);
  return object?.ok !== false && (!Array.isArray(object?.statements) || operationSucceeded(object.statements));
}

export function createStdoutAuditSink(logLine: (line: string) => void = (line) => console.log(line)): AuditSink {
  return {
    async start(entry) {
      const id = randomUUID();
      logLine(JSON.stringify({ type: "tabletide_audit", id, ...entry, status: "started" }));
      return id;
    },
    async finish(id, result) {
      logLine(JSON.stringify({ type: "tabletide_audit", id, ...result }));
    },
  };
}

const mysqlAuditSink: AuditSink = {
  async start(entry) {
    const details = serializeDetails(entry.details);
    const [result] = await getCredentialPool().execute<import("mysql2").ResultSetHeader>(
      `INSERT INTO tabletide_audit_log
       (token_id, target, action, database_name, table_name, statement, details, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'started')`,
      [entry.tokenId, entry.target, entry.action, entry.database ?? null, entry.table ?? null, entry.statement, details],
    );
    return String(result.insertId);
  },
  async finish(id, result) {
    await getCredentialPool().execute(
      `UPDATE tabletide_audit_log
       SET status = ?, affected_rows = ?, duration_ms = ?
       WHERE id = ?`,
      [result.status, result.affectedRows, result.durationMs, id],
    );
  },
};

export function createAuditTarget(connection: ConnectionDetails): string {
  const hostname = connection.host.includes(":") ? `[${connection.host}]` : connection.host;
  const database = connection.database === undefined ? "" : `/${encodeURIComponent(connection.database)}`;
  return `${connection.engine}://${encodeURIComponent(connection.user)}@${hostname}:${connection.port}${database}`;
}

function defaultAuditSink(): AuditSink {
  return getConfig().credentialDbUrl === undefined ? createStdoutAuditSink() : mysqlAuditSink;
}

export async function withAudit<T>(entry: AuditEntry, operation: () => Promise<T>, sink?: AuditSink): Promise<T> {
  const normalizedEntry: AuditEntry = {
    ...entry,
    statement: truncateStatement(entry.statement),
    details: entry.details ?? {},
  };
  let activeSink: AuditSink;
  try {
    activeSink = sink ?? defaultAuditSink();
  } catch (cause) {
    throw new AppError(500, "AUDIT_UNAVAILABLE", "Audit logging is unavailable; the operation was not executed.", { cause });
  }

  let id: string;
  try {
    id = await activeSink.start(normalizedEntry);
  } catch (cause) {
    throw new AppError(500, "AUDIT_UNAVAILABLE", "Audit logging is unavailable; the operation was not executed.", { cause });
  }

  const startedAt = Date.now();
  const finish = async (result: AuditFinish): Promise<void> => {
    try {
      await activeSink.finish(id, result);
    } catch (cause) {
      throw new AppError(500, "AUDIT_UNAVAILABLE", "The operation ran but its audit record could not be finalized.", { cause });
    }
  };

  let result: T;
  try {
    result = await operation();
  } catch (error) {
    try {
      await finish({ status: "error", affectedRows: null, durationMs: Math.max(0, Date.now() - startedAt) });
    } catch (auditError) {
      throw auditError;
    }
    throw error;
  }

  await finish({
    status: operationSucceeded(result) ? "success" : "error",
    affectedRows: affectedRows(result),
    durationMs: Math.max(0, Date.now() - startedAt),
  });
  return result;
}
