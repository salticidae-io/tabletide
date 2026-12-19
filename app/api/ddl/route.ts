import { z } from "zod";
import { createAuditTarget, withAudit } from "@/lib/audit";
import { createDatabaseDriver } from "@/lib/db";
import { assertWritable } from "@/lib/db/mutations";
import { ddlOperationSchema, buildDdl } from "@/lib/ddl";
import { AppError, toErrorResponse } from "@/lib/errors";
import { assertJsonSameOrigin, readJsonBody, requireCurrentSession } from "@/lib/http";

const requestSchema = z.object({
  mode: z.enum(["preview", "execute"]),
  database: z.string().min(1).max(128),
  operation: z.unknown(),
}).strict();

async function validateTarget(
  driver: ReturnType<typeof createDatabaseDriver>,
  database: string,
  operation: z.infer<typeof ddlOperationSchema>,
): Promise<void> {
  if (operation.kind === "create_table") {
    if ((await driver.listTables(database)).includes(operation.table)) {
      throw new AppError(409, "DDL_OBJECT_EXISTS", "A table with that name already exists.");
    }
    return;
  }

  const structure = await driver.describeStructure(database, operation.table);
  const columns = new Set(structure.columns.map(({ name }) => name));
  const indexes = new Set(structure.indexes.map(({ name }) => name));
  if (operation.kind === "add_column" && columns.has(operation.name)) {
    throw new AppError(409, "DDL_OBJECT_EXISTS", "A column with that name already exists.");
  }
  if (operation.kind === "drop_column" && !columns.has(operation.name)) {
    throw new AppError(400, "INVALID_DDL_TARGET", "The selected column does not exist.");
  }
  if (operation.kind === "add_index") {
    if (indexes.has(operation.name)) throw new AppError(409, "DDL_OBJECT_EXISTS", "An index with that name already exists.");
    if (operation.columns.some((column) => !columns.has(column))) {
      throw new AppError(400, "INVALID_DDL_TARGET", "The index references a column that does not exist.");
    }
  }
  if (operation.kind === "drop_index" && (!indexes.has(operation.name) || operation.name === "PRIMARY")) {
    throw new AppError(400, "INVALID_DDL_TARGET", "The selected index does not exist or cannot be dropped.");
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    assertJsonSameOrigin(request);
    const session = await requireCurrentSession();
    const body = await readJsonBody(request, 1_000_000, "DDL");
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) throw new AppError(400, "INVALID_REQUEST", "The DDL request is invalid.");
    const parsedOperation = ddlOperationSchema.safeParse(parsed.data.operation);
    if (!parsedOperation.success) throw new AppError(400, "INVALID_DDL", "The DDL operation is invalid.");
    if (parsed.data.mode === "execute") assertWritable(session.connection);

    const driver = createDatabaseDriver(session.connection);
    const operation = parsedOperation.data;
    await validateTarget(driver, parsed.data.database, operation);
    const sql = buildDdl(session.connection.engine, parsed.data.database, operation);
    if (parsed.data.mode === "preview") {
      const result = await withAudit({
        tokenId: session.tokenId ?? "legacy-session",
        target: createAuditTarget(session.connection),
        action: "ddl",
        database: parsed.data.database,
        table: operation.table,
        statement: sql,
        details: { mode: "preview" },
      }, async () => ({ sql }));
      return Response.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
    }

    await withAudit({
      tokenId: session.tokenId ?? "legacy-session",
      target: createAuditTarget(session.connection),
      action: "ddl",
      database: parsed.data.database,
      table: operation.table,
      statement: sql,
      details: { mode: "execute", operation: operation.kind },
    }, async () => {
      await driver.executeDdl(sql);
      return { affectedRows: 0 };
    });
    return Response.json({ data: { executed: true } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}