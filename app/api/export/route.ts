import { z } from "zod";
import { createAuditTarget, withAudit } from "@/lib/audit";
import { createDatabaseDriver } from "@/lib/db";
import type { DumpChunk } from "@/lib/sqlDump";
import { dumpFileName } from "@/lib/sqlDump";
import { AppError, toErrorResponse } from "@/lib/errors";
import { requireCurrentSession } from "@/lib/http";

const exportRequestSchema = z.object({
  database: z.string().trim().min(1).max(128),
  table: z.string().min(1).max(128).optional(),
  contents: z.enum(["both", "schema", "data"]).default("both"),
}).strict();

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function queryValue(url: URL, name: string): string | undefined {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) throw new AppError(400, "INVALID_EXPORT_REQUEST", "Do not repeat SQL dump options.");
  return values[0];
}

function errorResponse(error: unknown): Response {
  if (error instanceof AppError) return toErrorResponse(error);
  return toErrorResponse(new AppError(500, "EXPORT_FAILED", "The SQL dump could not be generated.", { cause: error }));
}

export async function GET(request: Request): Promise<Response> {
  let iterator: AsyncGenerator<DumpChunk> | undefined;
  let auditCompletion: ReturnType<typeof deferred<{ readonly affectedRows: number }>> | undefined;
  let auditTask: Promise<unknown> | undefined;
  let auditStarted = false;

  try {
    if (request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site") {
      throw new AppError(403, "CROSS_SITE_REQUEST", "Cross-site SQL dump requests are not allowed.");
    }
    const session = await requireCurrentSession();
    const url = new URL(request.url);
    const tableValue = queryValue(url, "table");
    const contentsValue = queryValue(url, "contents");
    const parsed = exportRequestSchema.safeParse({
      database: queryValue(url, "database"),
      ...(tableValue === undefined ? {} : { table: tableValue }),
      ...(contentsValue === undefined ? {} : { contents: contentsValue }),
    });
    if (!parsed.success) throw new AppError(400, "INVALID_EXPORT_REQUEST", "The SQL dump request is invalid.");

    const { database, table, contents } = parsed.data;
    const driver = createDatabaseDriver(session.connection);
    iterator = driver.dumpSql({ database, ...(table === undefined ? {} : { table }), contents });
    auditCompletion = deferred<{ readonly affectedRows: number }>();
    const auditReady = deferred<void>();
    const auditEntry = {
      tokenId: session.tokenId ?? "legacy-session",
      target: createAuditTarget(session.connection),
      action: "export" as const,
      database,
      ...(table === undefined ? {} : { table }),
      statement: "-- SQL dump export",
      details: { contents },
    };
    auditTask = withAudit(auditEntry, async () => {
      auditStarted = true;
      auditReady.resolve();
      return auditCompletion?.promise;
    });
    void auditTask.catch((error: unknown) => {
      if (!auditStarted) auditReady.reject(error);
    });
    await auditReady.promise;

    let firstChunk: IteratorResult<DumpChunk>;
    try {
      firstChunk = await iterator.next();
    } catch (error) {
      auditCompletion.reject(error);
      await auditTask.catch((auditError: unknown) => { throw auditError; });
      throw error;
    }

    const filename = dumpFileName(database, table);
    const fallbackFilename = filename.replace(/[^\x20-\x7e]/g, "_");
    const encodedFilename = encodeURIComponent(filename).replaceAll("'", "%27");
    let firstPending = true;
    let rows = 0;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const item = firstPending ? firstChunk : await iterator?.next();
          firstPending = false;
          if (item === undefined || item.done) {
            auditCompletion?.resolve({ affectedRows: rows });
            await auditTask;
            controller.close();
            return;
          }
          rows += item.value.rows ?? 0;
          controller.enqueue(encoder.encode(item.value.text));
        } catch (error) {
          auditCompletion?.reject(error);
          try {
            await auditTask;
          } catch {
            // The stream already has an incomplete-dump marker for the client.
          }
          controller.enqueue(encoder.encode("\n-- ERROR: SQL dump aborted; this file is incomplete.\n"));
          controller.close();
        }
      },
      async cancel(reason) {
        auditCompletion?.reject(reason instanceof Error ? reason : new Error("The SQL dump client disconnected."));
        try {
          await iterator?.return(undefined);
        } finally {
          await auditTask?.catch(() => undefined);
        }
      },
    });
    return new Response(body, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="${fallbackFilename}"; filename*=UTF-8''${encodedFilename}`,
        "Content-Type": "application/sql; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (auditStarted) auditCompletion?.reject(error);
    if (iterator !== undefined) await iterator.return(undefined).catch(() => undefined);
    if (auditTask !== undefined) await auditTask.catch(() => undefined);
    return errorResponse(error);
  }
}