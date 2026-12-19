import { ClickHouseError, createClient, type ClickHouseClient } from "@clickhouse/client";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { LookupAddress, LookupOptions } from "node:dns";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { z } from "zod";
import { getConfig } from "../config";
import { resolveAllowedHost } from "../allowlist";
import { AppError } from "../errors";
import type {
  BrowseRequest,
  BrowseResult,
  ColumnDescription,
  ConnectionDetails,
  DatabaseDriver,
  MutationResult,
  QueryResult,
  RowMutation,
  StatementResult,
  TableStructure,
} from "./types";
import { validateBrowseRequest } from "./browse";
import { toCellValue } from "./serialize";
import { assertWritable, validateRowMutation } from "./mutations";
import { dumpFooter, dumpHeader, quoteIdentifier as dumpQuoteIdentifier, type DumpChunk, type DumpRequest } from "../sqlDump";

const objectRowsSchema = z.array(z.record(z.string(), z.unknown()));

type PinnedAddress = {
  readonly address: string;
  readonly family: 4 | 6;
};

function createPinnedAgent(connection: ConnectionDetails, address: PinnedAddress): HttpAgent | HttpsAgent {
  const lookup = (
    _hostname: string,
    options: LookupOptions,
    callback: (error: NodeJS.ErrnoException | null, result: string | LookupAddress[], family: number) => void,
  ): void => {
    callback(
      null,
      options.all ? [{ address: address.address, family: address.family }] : address.address,
      address.family,
    );
  };

  return connection.tls
    ? new HttpsAgent({ keepAlive: false, lookup })
    : new HttpAgent({ keepAlive: false, lookup });
}

function objectValue(value: unknown, key: string): string {
  if (typeof value !== "object" || value === null || !(key in value)) return "";
  const property = Object.entries(value).find(([name]) => name === key)?.[1];
  return typeof property === "string" ? property : "";
}

function rawValue(value: Readonly<Record<string, unknown>> | undefined, key: string): unknown {
  return value?.[key];
}

function optionalText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint"
    ? String(value)
    : null;
}

function flag(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

function quoteIdentifier(identifier: string): string {
  return `\`${identifier.replaceAll("\\", "\\\\").replaceAll("`", "``")}\``;
}

function comparisonType(type: string): string | undefined {
  const scalar = type.replace(/^(?:Nullable|LowCardinality)\((.*)\)$/, "$1");
  if (/^U?Int(?:8|16|32|64|128|256)$/.test(scalar) || /^Float(?:32|64)$/.test(scalar)) return scalar;
  if (/^Decimal\(\d+,\s*\d+\)$/.test(scalar)) return scalar;
  if (/^DateTime(?:64)?(?:\(|$)/.test(scalar)) return "DateTime";
  if (scalar === "Date" || scalar === "Date32") return "Date";
  return undefined;
}

function filterCondition(
  filter: BrowseRequest["filters"][number],
  column: ColumnDescription,
  index: number,
  params: Record<string, unknown>,
): string {
  const identifier = quoteIdentifier(filter.column);
  if (filter.operator === "IS NULL" || filter.operator === "IS NOT NULL") {
    return `${identifier} ${filter.operator}`;
  }

  const param = `p${index}`;
  params[param] = filter.value ?? "";
  if (filter.operator === "LIKE" || filter.operator === "NOT LIKE") {
    return `toString(${identifier}) ${filter.operator} {${param}:String}`;
  }
  const type = comparisonType(column.type);
  return type === undefined
    ? `toString(${identifier}) ${filter.operator} {${param}:String}`
    : `${identifier} ${filter.operator} accurateCastOrNull({${param}:String}, '${type}')`;
}

function queryReturnsRows(sql: string): boolean {
  const statement = sql.replace(/^(?:\s+|\/\*[\s\S]*?\*\/|--[^\r\n]*(?:\r?\n|$)|#[^\r\n]*(?:\r?\n|$))*/, "");
  return /^(?:SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN|EXISTS)\b/i.test(statement);
}

export class ClickHouseDriver implements DatabaseDriver {
  constructor(private readonly connection: ConnectionDetails) {}

  private async withClient<T>(
    database: string | undefined,
    callback: (client: ClickHouseClient) => Promise<T>,
    sessionId?: string,
    timeoutMs?: number,
  ): Promise<T> {
    const config = getConfig();
    const resolved = await resolveAllowedHost(this.connection.host, config.allowedDbNetworks);
    const hostname = this.connection.host.includes(":") ? `[${this.connection.host}]` : this.connection.host;
    const scheme = this.connection.tls ? "https" : "http";
    const url = `${scheme}://${hostname}:${this.connection.port}`;
    const agent = createPinnedAgent(this.connection, resolved);
    const client = createClient({
      url,
      username: this.connection.user,
      password: this.connection.password,
      database: database ?? this.connection.database,
      ...(sessionId === undefined ? {} : { session_id: sessionId }),
      request_timeout: timeoutMs ?? config.queryTimeoutMs,
      max_open_connections: 1,
      http_agent: agent,
      clickhouse_settings: {
        ...(this.connection.readOnly ? { readonly: "1" } : {}),
        max_execution_time: Math.max(1, Math.ceil((timeoutMs ?? config.queryTimeoutMs) / 1_000)),
      },
    });

    try {
      return await callback(client);
    } finally {
      try {
        await client.close();
      } finally {
        agent.destroy();
      }
    }
  }

  private async queryRows(
    sql: string,
    params: Readonly<Record<string, unknown>> = {},
    database?: string,
    timeoutMs?: number,
  ): Promise<readonly Record<string, unknown>[]> {
    const timeout = timeoutMs ?? getConfig().queryTimeoutMs;
    return this.withClient(database, async (client) => {
      const result = await client.query({
        query: sql,
        format: "JSONEachRow",
        query_params: params,
        abort_signal: AbortSignal.timeout(timeout),
      });
      const rows: unknown = await result.json<unknown>();
      return objectRowsSchema.parse(rows);
    }, undefined, timeout);
  }

  private async queryRowsWithClient(
    client: ClickHouseClient,
    sql: string,
    params: Readonly<Record<string, unknown>> = {},
  ): Promise<readonly Record<string, unknown>[]> {
    const result = await client.query({
      query: sql,
      format: "JSONEachRow",
      query_params: { ...params },
      abort_signal: AbortSignal.timeout(getConfig().queryTimeoutMs),
    });
    const rows: unknown = await result.json<unknown>();
    return objectRowsSchema.parse(rows);
  }

  async listDatabases(): Promise<readonly string[]> {
    const rows = await this.queryRows("SELECT name FROM system.databases ORDER BY name");
    return rows.flatMap((row) => {
      const name = objectValue(row, "name");
      return name === "" ? [] : [name];
    });
  }

  async listTables(database: string): Promise<readonly string[]> {
    const rows = await this.queryRows(
      "SELECT name FROM system.tables WHERE database = {database:String} ORDER BY name",
      { database },
      database,
    );
    return rows.flatMap((row) => {
      const name = objectValue(row, "name");
      return name === "" ? [] : [name];
    });
  }

  async describeTable(database: string, table: string): Promise<readonly ColumnDescription[]> {
    const rows = await this.queryRows(
      "SELECT name, type FROM system.columns WHERE database = {database:String} AND table = {table:String} ORDER BY position",
      { database, table },
      database,
    );
    return rows.flatMap((row) => {
      const name = objectValue(row, "name");
      return name === "" ? [] : [{ name, type: objectValue(row, "type") }];
    });
  }

  async describeStructure(database: string, table: string): Promise<TableStructure> {
    const columnRows = await this.queryRows(
      "SELECT name, type, default_kind, default_expression, is_in_primary_key, is_in_sorting_key FROM system.columns WHERE database = {database:String} AND table = {table:String} ORDER BY position",
      { database, table },
      database,
    );
    if (columnRows.length === 0) {
      throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
    }

    const columns = columnRows.flatMap((row) => {
      const name = objectValue(row, "name");
      if (name === "") return [];
      const defaultKind = objectValue(row, "default_kind");
      const defaultExpression = objectValue(row, "default_expression");
      const primary = flag(rawValue(row, "is_in_primary_key"));
      const sorting = flag(rawValue(row, "is_in_sorting_key"));
      return [{
        name,
        type: objectValue(row, "type"),
        nullable: objectValue(row, "type").startsWith("Nullable("),
        key: primary ? "PRI" : sorting ? "MUL" : "",
        default: defaultExpression === "" ? null : defaultExpression,
        extra: defaultKind,
      }];
    });
    const primaryColumns = columnRows
      .filter((row) => flag(rawValue(row, "is_in_primary_key")))
      .map((row) => objectValue(row, "name"));

    const [indexRows, tableRows] = await Promise.all([
      this.queryRows(
        "SELECT name, expr, type FROM system.data_skipping_indices WHERE database = {database:String} AND table = {table:String} ORDER BY name",
        { database, table },
        database,
      ),
      this.queryRows(
        "SELECT engine, total_rows, total_bytes, comment, create_table_query FROM system.tables WHERE database = {database:String} AND name = {table:String}",
        { database, table },
        database,
      ),
    ]);
    const indexes = [
      ...(primaryColumns.length > 0 ? [{ name: "PRIMARY", columns: primaryColumns, unique: false, primary: true, type: "primary key" }] : []),
      ...indexRows.flatMap((row) => {
        const name = objectValue(row, "name");
        const expression = objectValue(row, "expr");
        return name === "" ? [] : [{
          name,
          columns: expression === "" ? [] : [expression],
          unique: false,
          primary: false,
          type: objectValue(row, "type"),
        }];
      }),
    ];
    const tableInfo = tableRows[0];
    const createStatement = objectValue(tableInfo, "create_table_query");
    if (createStatement === "") {
      throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
    }

    return {
      columns,
      indexes,
      info: {
        engine: optionalText(rawValue(tableInfo, "engine")),
        rows: optionalText(rawValue(tableInfo, "total_rows")),
        sizeBytes: optionalText(rawValue(tableInfo, "total_bytes")),
        comment: optionalText(rawValue(tableInfo, "comment")),
      },
      createStatement,
    };
  }

  async browseTable(database: string, table: string, request: BrowseRequest): Promise<BrowseResult> {
    const columns = await this.describeTable(database, table);
    if (columns.length === 0) throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
    validateBrowseRequest(columns, request);

    const params: Record<string, unknown> = {
      p_limit: request.pageSize + 1,
      p_offset: request.page * request.pageSize,
    };
    const columnLookup = new Map(columns.map((column) => [column.name, column]));
    const conditions = request.filters.map((filter, index) => {
      const column = columnLookup.get(filter.column);
      if (column === undefined) throw new AppError(400, "INVALID_BROWSE_REQUEST", "A requested filter column is not part of this table.");
      return filterCondition(filter, column, index, params);
    });
    const orderBy = request.sort === undefined
      ? ""
      : ` ORDER BY ${quoteIdentifier(request.sort.column)} ${request.sort.direction.toUpperCase()}`;
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT * FROM ${quoteIdentifier(database)}.${quoteIdentifier(table)}${where}${orderBy} LIMIT {p_limit:UInt64} OFFSET {p_offset:UInt64}`;
    const resultRows = await this.queryRows(sql, params, database);
    const selectedRows = resultRows.slice(0, request.pageSize);
    const resultColumns = columns.map(({ name }) => name);
    return {
      columns: resultColumns,
      rows: selectedRows.map((row) => resultColumns.map((column) => toCellValue(row[column]))),
      page: request.page,
      pageSize: request.pageSize,
      hasMore: resultRows.length > request.pageSize,
    };
  }

  private async executeStatement(client: ClickHouseClient, sql: string, limit: number): Promise<QueryResult> {
    const config = getConfig();
    const clickhouseSettings = {
      ...(this.connection.readOnly ? { readonly: "1" } : {}),
      max_execution_time: Math.max(1, Math.ceil(config.queryTimeoutMs / 1_000)),
    };

    if (!queryReturnsRows(sql)) {
      await client.command({
        query: sql,
        abort_signal: AbortSignal.timeout(config.queryTimeoutMs),
        clickhouse_settings: clickhouseSettings,
      });
      return { columns: [], rows: [], rowCount: 0, limited: false };
    }

    const result = await client.query({
      query: sql,
      format: "JSONEachRow",
      abort_signal: AbortSignal.timeout(config.queryTimeoutMs),
      clickhouse_settings: {
        ...clickhouseSettings,
        max_result_rows: String(limit),
        result_overflow_mode: "break",
      },
    });
    const values: unknown = await result.json<unknown>();
    const rows = objectRowsSchema.parse(values);
    const columns = rows[0] === undefined ? [] : Object.keys(rows[0]);
    return {
      columns,
      rows: rows.slice(0, limit).map((row) => columns.map((column) => toCellValue(row[column]))),
      rowCount: Math.min(rows.length, limit),
      limited: rows.length >= limit,
    };
  }

  async runScript(statements: readonly string[], database: string | undefined, limit: number): Promise<readonly StatementResult[]> {
    return this.withClient(database, async (client) => {
      const results: StatementResult[] = [];
      for (const sql of statements) {
        try {
          results.push({ sql, ok: true, result: await this.executeStatement(client, sql, limit) });
        } catch (error) {
          if (!(error instanceof ClickHouseError)) throw error;
          results.push({ sql, ok: false, error: error.message });
          break;
        }
      }
      return results;
    }, randomUUID());
  }

  async query(sql: string, database: string | undefined, limit: number): Promise<QueryResult> {
    return this.withClient(database, (client) => this.executeStatement(client, sql, limit));
  }

  private typeLiteral(type: string): string {
    return type.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
  }

  private keyCondition(
    key: Readonly<Record<string, string | null>>,
    columns: readonly ColumnDescription[],
    params: Record<string, unknown>,
  ): string {
    const columnLookup = new Map(columns.map((column) => [column.name, column]));
    return Object.entries(key).map(([name, value], index) => {
      const column = columnLookup.get(name);
      if (column === undefined || value === null) {
        throw new AppError(400, "INVALID_ROW_KEY", "The primary-key value is invalid.");
      }
      const param = `key_${index}`;
      params[param] = value;
      return `toString(${quoteIdentifier(name)}) = toString(accurateCastOrNull({${param}:String}, '${this.typeLiteral(column.type)}'))`;
    }).join(" AND ");
  }

  private async countMatchingRows(
    client: ClickHouseClient,
    database: string,
    table: string,
    key: Readonly<Record<string, string | null>>,
    columns: readonly ColumnDescription[],
  ): Promise<number> {
    const params: Record<string, unknown> = {};
    const condition = this.keyCondition(key, columns, params);
    const rows = await this.queryRowsWithClient(
      client,
      `SELECT count() AS matches FROM ${quoteIdentifier(database)}.${quoteIdentifier(table)} WHERE ${condition}`,
      params,
    );
    const count = Number(optionalText(rawValue(rows[0], "matches")) ?? "NaN");
    if (!Number.isSafeInteger(count) || count !== 1) {
      throw new AppError(409, count === 0 ? "ROW_NOT_FOUND" : "ROW_NOT_UNIQUE", "A row update or delete must match exactly one row.");
    }
    return count;
  }

  async mutateRow(database: string, table: string, mutation: RowMutation): Promise<MutationResult> {
    assertWritable(this.connection);
    const structure = await this.describeStructure(database, table);
    validateRowMutation(structure, mutation);
    const qualified = `${quoteIdentifier(database)}.${quoteIdentifier(table)}`;
    const columnLookup = new Map(structure.columns.map((column) => [column.name, column]));

    return this.withClient(database, async (client) => {
      if (mutation.kind === "insert") {
        const entries = Object.entries(mutation.values);
        const params: Record<string, unknown> = {};
        const columns: string[] = [];
        const expressions = entries.map(([name, value], index) => {
          const column = columnLookup.get(name);
          if (column === undefined) throw new AppError(400, "INVALID_ROW_MUTATION", "A row mutation contains an unknown column.");
          const param = `value_${index}`;
          columns.push(quoteIdentifier(name));
          if (value === null) return `CAST(NULL, '${this.typeLiteral(column.type)}')`;
          params[param] = value;
          return `CAST({${param}:String}, '${this.typeLiteral(column.type)}')`;
        });
        const sql = `INSERT INTO ${qualified} (${columns.join(", ")}) SELECT ${expressions.join(", ")}`;
        await client.command({
          query: sql,
          query_params: params,
          abort_signal: AbortSignal.timeout(getConfig().queryTimeoutMs),
        });
        return { affectedRows: 1 };
      }

      await this.countMatchingRows(client, database, table, mutation.key, structure.columns);
      const params: Record<string, unknown> = {};
      const condition = this.keyCondition(mutation.key, structure.columns, params);
      if (mutation.kind === "delete") {
        await client.command({
          query: `DELETE FROM ${qualified} WHERE ${condition}`,
          query_params: params,
          abort_signal: AbortSignal.timeout(getConfig().queryTimeoutMs),
          clickhouse_settings: { mutations_sync: "1" },
        });
        return { affectedRows: 1 };
      }

      const assignments = Object.entries(mutation.values).map(([name, value], index) => {
        const column = columnLookup.get(name);
        if (column === undefined) throw new AppError(400, "INVALID_ROW_MUTATION", "A row mutation contains an unknown column.");
        const param = `value_${index}`;
        if (value === null) return `${quoteIdentifier(name)} = CAST(NULL, '${this.typeLiteral(column.type)}')`;
        params[param] = value;
        return `${quoteIdentifier(name)} = CAST({${param}:String}, '${this.typeLiteral(column.type)}')`;
      });
      await client.command({
        query: `ALTER TABLE ${qualified} UPDATE ${assignments.join(", ")} WHERE ${condition}`,
        query_params: params,
        abort_signal: AbortSignal.timeout(getConfig().queryTimeoutMs),
        clickhouse_settings: { mutations_sync: "1" },
      });
      return { affectedRows: 1 };
    });
  }

  private csvField(value: string | null): string {
    return value === null ? "\\N" : `"${value.replaceAll('"', '""')}"`;
  }

  async importRows(
    database: string,
    table: string,
    columns: readonly string[],
    rows: readonly (readonly (string | null)[])[],
  ): Promise<MutationResult> {
    assertWritable(this.connection);
    const existingColumns = await this.describeTable(database, table);
    const names = new Set(existingColumns.map(({ name }) => name));
    if (columns.length === 0 || new Set(columns).size !== columns.length || columns.some((column) => !names.has(column))) {
      throw new AppError(400, "INVALID_IMPORT", "The import contains an unknown or duplicate column.");
    }
    if (rows.length === 0 || rows.some((row) => row.length !== columns.length)) {
      throw new AppError(400, "INVALID_IMPORT", "The import must contain rows with the same number of values as columns.");
    }

    return this.withClient(database, async (client) => {
      for (let offset = 0; offset < rows.length; offset += 500) {
        const batch = rows.slice(offset, offset + 500);
        const data = batch.map((row) => row.map((value) => this.csvField(value)).join(",")).join("\n");
        const [firstColumn, ...remainingColumns] = columns.map(quoteIdentifier);
        if (firstColumn === undefined) throw new AppError(400, "INVALID_IMPORT", "Choose at least one import column.");
        await client.insert({
          table: `${quoteIdentifier(database)}.${quoteIdentifier(table)}`,
          columns: [firstColumn, ...remainingColumns],
          values: Readable.from([`${data}\n`], { objectMode: false }),
          format: "CSV",
          abort_signal: AbortSignal.timeout(getConfig().queryTimeoutMs),
        });
      }
      return { affectedRows: rows.length };
    });
  }

  async executeDdl(sql: string): Promise<void> {
    assertWritable(this.connection);
    await this.withClient(undefined, async (client) => {
      await client.command({ query: sql, abort_signal: AbortSignal.timeout(getConfig().queryTimeoutMs) });
    });
  }

  private async *streamValues(database: string, sql: string): AsyncGenerator<string> {
    const config = getConfig();
    const resolved = await resolveAllowedHost(this.connection.host, config.allowedDbNetworks);
    const hostname = this.connection.host.includes(":") ? `[${this.connection.host}]` : this.connection.host;
    const scheme = this.connection.tls ? "https" : "http";
    const agent = createPinnedAgent(this.connection, resolved);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("The SQL dump exceeded its time limit.")), config.exportTimeoutMs);
    const url = `${scheme}://${hostname}:${this.connection.port}/?database=${encodeURIComponent(database)}&readonly=1&max_execution_time=${Math.max(1, Math.ceil(config.exportTimeoutMs / 1_000))}`;
    let response: IncomingMessage | undefined;

    try {
      response = await new Promise<IncomingMessage>((resolve, reject) => {
        const onResponse = (incoming: IncomingMessage): void => resolve(incoming);
        const request = this.connection.tls
          ? httpsRequest(url, {
            method: "POST",
            agent: agent as HttpsAgent,
            signal: controller.signal,
            headers: {
              "X-ClickHouse-User": this.connection.user,
              "X-ClickHouse-Key": this.connection.password,
              "Content-Type": "text/plain; charset=utf-8",
            },
          }, onResponse)
          : httpRequest(url, {
            method: "POST",
            agent: agent as HttpAgent,
            signal: controller.signal,
            headers: {
              "X-ClickHouse-User": this.connection.user,
              "X-ClickHouse-Key": this.connection.password,
              "Content-Type": "text/plain; charset=utf-8",
            },
          }, onResponse);
        request.on("error", reject);
        request.end(sql);
      });

      if (response.statusCode !== 200) {
        throw new AppError(502, "DATABASE_EXPORT_FAILED", "The database could not produce the SQL dump.");
      }

      for await (const chunk of response) {
        yield Buffer.isBuffer(chunk) ? chunk.toString("utf8") : Buffer.from(chunk).toString("utf8");
      }
    } finally {
      clearTimeout(timeout);
      response?.destroy();
      agent.destroy();
    }
  }

  async *dumpSql(request: DumpRequest): AsyncGenerator<DumpChunk> {
    const tableRows = await this.queryRows(
      "SELECT name, engine, create_table_query FROM system.tables WHERE database = {database:String} ORDER BY name",
      { database: request.database },
      request.database,
      getConfig().exportTimeoutMs,
    );
    const objects = tableRows.flatMap((row) => {
      const name = objectValue(row, "name");
      if (name === "") return [];
      return [{
        name,
        engine: objectValue(row, "engine"),
        create: objectValue(row, "create_table_query"),
      }];
    });
    const selected = request.table === undefined
      ? objects
      : objects.filter(({ name }) => name === request.table);
    if (request.table !== undefined && selected.length === 0) {
      throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
    }

    const includeSchema = request.contents !== "data";
    const includeData = request.contents !== "schema";
    yield { text: dumpHeader("clickhouse", request.database, request.table === undefined && includeSchema) };

    if (includeSchema) {
      const tables = selected.filter(({ engine }) => !/View$/.test(engine));
      const views = selected.filter(({ engine }) => /View$/.test(engine));
      for (const object of [...tables, ...views]) {
        if (object.create.trim() === "") {
          throw new AppError(500, "DUMP_SCHEMA_UNAVAILABLE", "The database did not provide a create statement for an object.");
        }
        const create = object.create.trim().replace(/;\s*$/, "");
        const drop = object.engine === "View" ? "DROP VIEW" : "DROP TABLE";
        yield { text: `${drop} IF EXISTS ${dumpQuoteIdentifier(request.database, "clickhouse")}.${dumpQuoteIdentifier(object.name, "clickhouse")};\n${create};\n\n` };
      }
    }

    if (includeData) {
      for (const object of selected) {
        if (/View$/.test(object.engine)) continue;
        if (!/(?:MergeTree|Memory|Log)$/.test(object.engine)) {
          throw new AppError(400, "DUMP_UNSUPPORTED_ENGINE", `Data export is not supported for the ${object.engine || "unknown"} table engine.`);
        }

        const columnRows = await this.queryRows(
          "SELECT name, default_kind FROM system.columns WHERE database = {database:String} AND table = {table:String} ORDER BY position",
          { database: request.database, table: object.name },
          request.database,
          getConfig().exportTimeoutMs,
        );
        const columns = columnRows
          .filter((row) => !["MATERIALIZED", "ALIAS", "EPHEMERAL"].includes(objectValue(row, "default_kind").toUpperCase()))
          .map((row) => objectValue(row, "name"))
          .filter((name) => name !== "");
        if (columns.length === 0) continue;

        const selectedColumns = columns.map((column) => dumpQuoteIdentifier(column, "clickhouse")).join(", ");
        const qualified = `${dumpQuoteIdentifier(request.database, "clickhouse")}.${dumpQuoteIdentifier(object.name, "clickhouse")}`;
        const sql = `SELECT ${selectedColumns} FROM ${qualified} FORMAT Values`;
        const values = this.streamValues(request.database, sql);
        const valuesIterator = values[Symbol.asyncIterator]();
        try {
          let buffered = "";
          while (true) {
            const next = await valuesIterator.next();
            if (next.done) break;
            buffered += next.value;
            if (buffered.trim() !== "") break;
          }
          if (buffered.trim() === "") continue;

          const rowCountIn = (text: string, previousCharacter: string): number => {
            let count = 0;
            let lineStart = previousCharacter === "" || previousCharacter === "\n" || previousCharacter === "\r";
            for (const character of text) {
              if (character === "(" && lineStart) count += 1;
              if (character === "\n" || character === "\r") lineStart = true;
              else if (!lineStart || !/\s/.test(character)) lineStart = false;
            }
            return count;
          };
          let previousCharacter = "";
          const prefix = `INSERT INTO ${qualified} (${selectedColumns}) VALUES `;
          yield { text: `${prefix}${buffered}`, rows: rowCountIn(buffered, previousCharacter) };
          previousCharacter = buffered.at(-1) ?? "";
          while (true) {
            const next = await valuesIterator.next();
            if (next.done) break;
            yield { text: next.value, rows: rowCountIn(next.value, previousCharacter) };
            previousCharacter = next.value.at(-1) ?? previousCharacter;
          }
          yield { text: ";\n\n" };
        } finally {
          await valuesIterator.return?.(undefined);
        }
      }
    }

    yield { text: dumpFooter("clickhouse") };
  }
}