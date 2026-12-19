import { z } from "zod";
import { createAuditTarget, withAudit } from "@/lib/audit";
import { getConfig } from "@/lib/config";
import { createDatabaseDriver } from "@/lib/db";
import { AppError, toErrorResponse } from "@/lib/errors";
import { assertJsonSameOrigin, requireCurrentSession } from "@/lib/http";
import { leadingKeyword, splitSqlStatements } from "@/lib/sqlSplit";

const queryRequestSchema = z.object({
  sql: z.string().trim().min(1).max(100_000),
  database: z.string().min(1).max(128).optional(),
  mode: z.enum(["run", "explain"]).optional(),
}).strict();

const MAX_STATEMENTS = 50;
const EXPLAIN_KEYWORDS = new Set(["EXPLAIN", "ANALYZE", "DESCRIBE", "DESC"]);

export async function POST(request: Request): Promise<Response> {
  try {
    assertJsonSameOrigin(request);
    const session = await requireCurrentSession();
    let body: unknown;
    try {
      body = await request.json();
    } catch (error) {
      throw new AppError(400, "INVALID_REQUEST", "The query request must contain valid JSON.", { cause: error });
    }

    const parsed = queryRequestSchema.safeParse(body);
    if (!parsed.success) throw new AppError(400, "INVALID_REQUEST", "The query request is invalid.");

    const statements = splitSqlStatements(parsed.data.sql, session.connection.engine);
    if (statements.length === 0) throw new AppError(400, "INVALID_SQL", "Enter at least one SQL statement.");
    if (statements.length > MAX_STATEMENTS) {
      throw new AppError(400, "TOO_MANY_STATEMENTS", `A script may contain at most ${MAX_STATEMENTS} statements.`);
    }

    const explain = parsed.data.mode === "explain";
    if (explain && statements.length !== 1) {
      throw new AppError(400, "INVALID_EXPLAIN_REQUEST", "Explain mode requires exactly one SQL statement.");
    }
    if (explain && EXPLAIN_KEYWORDS.has(leadingKeyword(statements[0] ?? "") ?? "")) {
      throw new AppError(400, "INVALID_EXPLAIN_REQUEST", "Explain mode cannot be used with an existing EXPLAIN, ANALYZE, or DESCRIBE statement.");
    }

    const requestedStatements = explain ? [`EXPLAIN ${statements[0] ?? ""}`] : statements;
    const results = await withAudit({
      tokenId: session.tokenId ?? "legacy-session",
      target: createAuditTarget(session.connection),
      action: explain ? "explain" : "query",
      ...(parsed.data.database === undefined ? {} : { database: parsed.data.database }),
      statement: requestedStatements.join(";\n"),
      details: { mode: explain ? "explain" : "run", statementCount: requestedStatements.length },
    }, () => createDatabaseDriver(session.connection).runScript(
      requestedStatements,
      parsed.data.database,
      getConfig().maxRows,
    ));
    return Response.json({ data: { statements: results } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}