import { z } from "zod";
import { createDatabaseDriver } from "@/lib/db";
import { AppError, toErrorResponse } from "@/lib/errors";
import { requireCurrentSession } from "@/lib/http";

const schemaRequestSchema = z.object({
  type: z.enum(["databases", "tables", "columns", "structure"]),
  database: z.string().min(1).max(128).optional(),
  table: z.string().min(1).max(128).optional(),
}).strict();

function parseSchemaRequest(request: Request): z.infer<typeof schemaRequestSchema> {
  const url = new URL(request.url);
  const allowedKeys = new Set(["type", "database", "table"]);
  for (const key of url.searchParams.keys()) {
    if (!allowedKeys.has(key) || url.searchParams.getAll(key).length !== 1) {
      throw new AppError(400, "INVALID_REQUEST", "The schema request is invalid.");
    }
  }

  const parsed = schemaRequestSchema.safeParse({
    type: url.searchParams.get("type") ?? undefined,
    database: url.searchParams.get("database") ?? undefined,
    table: url.searchParams.get("table") ?? undefined,
  });
  if (!parsed.success) throw new AppError(400, "INVALID_REQUEST", "The schema request is invalid.");
  if (parsed.data.type === "tables" && !parsed.data.database) {
    throw new AppError(400, "INVALID_REQUEST", "A database is required to list tables.");
  }
  if ((parsed.data.type === "columns" || parsed.data.type === "structure") && (!parsed.data.database || !parsed.data.table)) {
    throw new AppError(400, "INVALID_REQUEST", "A database and table are required to inspect a table.");
  }
  return parsed.data;
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireCurrentSession();
    const params = parseSchemaRequest(request);
    const driver = createDatabaseDriver(session.connection);

    if (params.type === "databases") {
      return Response.json({ data: await driver.listDatabases() }, { headers: { "Cache-Control": "no-store" } });
    }
    if (params.type === "tables") {
      return Response.json(
        { data: await driver.listTables(params.database ?? "") },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (params.type === "columns") {
      return Response.json(
        { data: await driver.describeTable(params.database ?? "", params.table ?? "") },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    return Response.json(
      { data: await driver.describeStructure(params.database ?? "", params.table ?? "") },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}