import { z } from "zod";
import { createAuditTarget, withAudit } from "@/lib/audit";
import { createDatabaseDriver } from "@/lib/db";
import { parseCsv } from "@/lib/csv";
import { getConfig } from "@/lib/config";
import { assertWritable } from "@/lib/db/mutations";
import { AppError, toErrorResponse } from "@/lib/errors";
import { assertJsonSameOrigin, readJsonBody, requireCurrentSession } from "@/lib/http";
import { splitSqlStatements } from "@/lib/sqlSplit";

const csvRequestSchema = z.object({
  format: z.literal("csv"),
  database: z.string().min(1).max(128),
  table: z.string().min(1).max(128),
  content: z.string(),
  emptyAsNull: z.boolean().optional(),
}).strict();
const sqlRequestSchema = z.object({
  format: z.literal("sql"),
  database: z.string().min(1).max(128),
  content: z.string(),
}).strict();
const requestSchema = z.discriminatedUnion("format", [csvRequestSchema, sqlRequestSchema]);
const MAX_IMPORT_BYTES = 5_000_000;
const MAX_SQL_STATEMENTS = 1_000;

export async function POST(request: Request): Promise<Response> {
  try {
    assertJsonSameOrigin(request);
    const session = await requireCurrentSession();
    assertWritable(session.connection);
    const body = await readJsonBody(request, MAX_IMPORT_BYTES + 100_000, "import");
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) throw new AppError(400, "INVALID_REQUEST", "The import request is invalid.");
    if (Buffer.byteLength(parsed.data.content, "utf8") > MAX_IMPORT_BYTES) {
      throw new AppError(413, "IMPORT_TOO_LARGE", "The import file exceeds the 5 MB limit.");
    }

    const driver = createDatabaseDriver(session.connection);
    if (parsed.data.format === "csv") {
      const csvRequest = parsed.data;
      const csvRows = parseCsv(csvRequest.content, { maxRows: 50_001 });
      const header = csvRows[0] ?? [];
      if (header.length === 0 || header.some((column) => column.trim() === "") || new Set(header).size !== header.length) {
        throw new AppError(400, "INVALID_CSV_HEADER", "The CSV header must contain unique, non-empty column names.");
      }
      const availableColumns = new Set((await driver.describeTable(csvRequest.database, csvRequest.table)).map(({ name }) => name));
      if (header.some((column) => !availableColumns.has(column))) {
        throw new AppError(400, "INVALID_CSV_HEADER", "The CSV header contains a column that does not exist in this table.");
      }
      const rows = csvRows.slice(1).map((row) => row.map((value) => csvRequest.emptyAsNull === true && value === "" ? null : value));
      if (rows.length === 0) throw new AppError(400, "INVALID_CSV", "The CSV file contains no data rows.");
      const result = await withAudit({
        tokenId: session.tokenId ?? "legacy-session",
        target: createAuditTarget(session.connection),
        action: "import_csv",
        database: csvRequest.database,
        table: csvRequest.table,
        statement: `CSV import into ${csvRequest.table} (${header.join(", ")})`,
        details: { rowCount: rows.length, columns: header, emptyAsNull: csvRequest.emptyAsNull === true },
      }, () => driver.importRows(csvRequest.database, csvRequest.table, header, rows));
      return Response.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
    }

    const statements = splitSqlStatements(parsed.data.content, session.connection.engine);
    if (statements.length === 0) throw new AppError(400, "INVALID_SQL", "The SQL import contains no statements.");
    if (statements.length > MAX_SQL_STATEMENTS) {
      throw new AppError(400, "TOO_MANY_STATEMENTS", `An SQL import may contain at most ${MAX_SQL_STATEMENTS} statements.`);
    }
    const results = await withAudit({
      tokenId: session.tokenId ?? "legacy-session",
      target: createAuditTarget(session.connection),
      action: "import_sql",
      database: parsed.data.database,
      statement: statements.join(";\n"),
      details: { statementCount: statements.length },
    }, () => driver.runScript(statements, parsed.data.database, getConfig().maxRows));
    return Response.json({ data: { statements: results } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}