import { z } from "zod";
import { getConfig } from "@/lib/config";
import { createDatabaseDriver } from "@/lib/db";
import { browseOperatorSchema } from "@/lib/db/types";
import { AppError, toErrorResponse } from "@/lib/errors";
import { assertJsonSameOrigin, requireCurrentSession } from "@/lib/http";

const browseRequestSchema = z.object({
  database: z.string().min(1).max(128),
  table: z.string().min(1).max(128),
  page: z.number().int().min(0).max(100_000),
  pageSize: z.number().int().min(1).max(500),
  sort: z.object({
    column: z.string().min(1).max(128),
    direction: z.enum(["asc", "desc"]),
  }).strict().optional(),
  filters: z.array(z.object({
    column: z.string().min(1).max(128),
    operator: browseOperatorSchema,
    value: z.string().max(10_000).optional(),
  }).strict()).max(20),
}).strict();

export async function POST(request: Request): Promise<Response> {
  try {
    assertJsonSameOrigin(request);
    const session = await requireCurrentSession();
    let body: unknown;
    try {
      body = await request.json();
    } catch (error) {
      throw new AppError(400, "INVALID_REQUEST", "The browse request must contain valid JSON.", { cause: error });
    }

    const parsed = browseRequestSchema.safeParse(body);
    if (!parsed.success) throw new AppError(400, "INVALID_REQUEST", "The browse request is invalid.");
    const maximumPageSize = Math.min(500, getConfig().maxRows);
    if (parsed.data.pageSize > maximumPageSize) {
      throw new AppError(400, "INVALID_REQUEST", "The requested page size exceeds the configured row limit.");
    }

    const result = await createDatabaseDriver(session.connection).browseTable(
      parsed.data.database,
      parsed.data.table,
      {
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        filters: parsed.data.filters,
        ...(parsed.data.sort === undefined ? {} : { sort: parsed.data.sort }),
      },
    );
    return Response.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}