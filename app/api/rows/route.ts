import { z } from "zod";
import { createAuditTarget, withAudit } from "@/lib/audit";
import { createDatabaseDriver } from "@/lib/db";
import type { RowMutation } from "@/lib/db/types";
import { assertWritable } from "@/lib/db/mutations";
import { AppError, toErrorResponse } from "@/lib/errors";
import { assertJsonSameOrigin, readJsonBody, requireCurrentSession } from "@/lib/http";

const valuesSchema = z.record(z.string().min(1).max(128), z.string().max(10_000).nullable())
  .refine((value) => Object.keys(value).length <= 128);
const mutationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("insert"), values: valuesSchema }).strict(),
  z.object({ kind: z.literal("update"), key: valuesSchema, values: valuesSchema }).strict(),
  z.object({ kind: z.literal("delete"), key: valuesSchema }).strict(),
]);
const requestSchema = z.object({
  database: z.string().min(1).max(128),
  table: z.string().min(1).max(128),
  mutation: mutationSchema,
}).strict();

export async function POST(request: Request): Promise<Response> {
  try {
    assertJsonSameOrigin(request);
    const session = await requireCurrentSession();
    assertWritable(session.connection);
    const body = await readJsonBody(request, 1_000_000, "row mutation");
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) throw new AppError(400, "INVALID_REQUEST", "The row mutation request is invalid.");
    const mutation: RowMutation = parsed.data.mutation;
    const action = mutation.kind === "insert" ? "row_insert" : mutation.kind === "update" ? "row_update" : "row_delete";
    const result = await withAudit({
      tokenId: session.tokenId ?? "legacy-session",
      target: createAuditTarget(session.connection),
      action,
      database: parsed.data.database,
      table: parsed.data.table,
      statement: JSON.stringify(mutation),
      details: { kind: mutation.kind, columns: Object.keys(mutation.kind === "delete" ? mutation.key : mutation.values) },
    }, () => createDatabaseDriver(session.connection).mutateRow(parsed.data.database, parsed.data.table, mutation));
    return Response.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return toErrorResponse(error);
  }
}