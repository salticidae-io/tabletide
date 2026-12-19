import { createConnection, type Connection, type ConnectionOptions } from "mysql2/promise";
import { escapeId, type Connection as CoreConnection, type ExecuteValues } from "mysql2";
import { getConfig } from "../config";
import { resolveAllowedHost } from "../allowlist";
import { AppError } from "../errors";
import type {
  BrowseRequest,
  BrowseResult,
  ColumnDescription,
  ConnectionDetails,
  DatabaseDriver,
  QueryResult,
  MutationResult,
  RowMutation,
  StatementResult,
  TableStructure,
} from "./types";
import { validateBrowseRequest } from "./browse";
import { toCellValue } from "./serialize";
import { assertWritable, validateRowMutation } from "./mutations";
import { dumpFooter, dumpHeader, mysqlLiteral, quoteIdentifier, stripDefiner, type DumpChunk, type DumpRequest } from "../sqlDump";

type RowObject = Record<string, unknown>;

function rowsFromResult(result: unknown): readonly unknown[] {
  return Array.isArray(result) ? result : [];
}

function isRowObject(value: unknown): value is RowObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstString(row: unknown): string | undefined {
  if (!isRowObject(row)) return undefined;
  const value = Object.values(row)[0];
  return typeof value === "string" ? value : undefined;
}

function textProperty(row: unknown, property: string): string {
  if (!isRowObject(row)) return "";
  const value = row[property];
  return typeof value === "string" ? value : "";
}

function valueProperty(row: unknown, property: string): unknown {
  if (!isRowObject(row)) return undefined;
  return row[property];
}

function optionalText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint"
    ? String(value)
    : null;
}

function booleanProperty(row: unknown, property: string): boolean {
  const value = valueProperty(row, property);
  return value === true || value === 1 || value === "1";
}

function isMySqlStatementError(error: unknown): error is Error & { readonly code: string; readonly sqlMessage?: string } {
  return isRowObject(error) && error instanceof Error && typeof error.code === "string" && error.code.startsWith("ER_");
}

function mysqlStatementError(error: Error & { readonly sqlMessage?: string }): string {
  return typeof error.sqlMessage === "string" ? error.sqlMessage : error.message;
}

export class MySqlDriver implements DatabaseDriver {
  constructor(private readonly connection: ConnectionDetails) {}

  private async openConnection(
    database: string | undefined,
    connectionOptions: { readonly forExport?: boolean; readonly startReadOnly?: boolean } = {},
  ): Promise<Connection> {
    const config = getConfig();
    const resolved = await resolveAllowedHost(this.connection.host, config.allowedDbNetworks);
    const mysqlOptions: ConnectionOptions = {
      host: resolved.address,
      port: this.connection.port,
      user: this.connection.user,
      password: this.connection.password,
      ...(database ?? this.connection.database ? { database: database ?? this.connection.database } : {}),
      connectTimeout: config.dbConnectTimeoutMs,
      multipleStatements: false,
      enableKeepAlive: true,
      dateStrings: true,
      ...(connectionOptions.forExport ? { supportBigNumbers: true, bigNumberStrings: true } : {}),
      ...(this.connection.tls ? {
        ssl: {
          rejectUnauthorized: true,
          ...(this.connection.host === resolved.address ? {} : { servername: this.connection.host }),
        },
      } : {}),
    };

    const connection = await createConnection(mysqlOptions);
    if (connectionOptions.startReadOnly ?? this.connection.readOnly) {
      try {
        await connection.query("START TRANSACTION READ ONLY");
      } catch (error) {
        await connection.end();
        throw error;
      }
    }
    return connection;
  }

  private async withConnection<T>(database: string | undefined, callback: (connection: Connection) => Promise<T>): Promise<T> {
    const connection = await this.openConnection(database);
    try {
      return await callback(connection);
    } finally {
      await connection.end();
    }
  }

  private async selectRows(sql: string, database?: string, parameters?: readonly ExecuteValues[]): Promise<readonly unknown[]> {
    return this.withConnection(database, async (connection) => {
      const [rows] = parameters === undefined
        ? await connection.query({ sql, timeout: getConfig().queryTimeoutMs })
        : await connection.execute({ sql, timeout: getConfig().queryTimeoutMs }, [...parameters]);
      return rowsFromResult(rows);
    });
  }

  private async primaryKeyColumns(database: string, table: string): Promise<readonly string[]> {
    const rows = await this.selectRows(
      `SHOW INDEX FROM ${escapeId(table)} FROM ${escapeId(database)}`,
      database,
    );
    return rows
      .filter((row) => textProperty(row, "Key_name") === "PRIMARY")
      .sort((left, right) => Number(valueProperty(left, "Seq_in_index") ?? 0) - Number(valueProperty(right, "Seq_in_index") ?? 0))
      .map((row) => textProperty(row, "Column_name"))
      .filter((column) => column !== "");
  }

  async listDatabases(): Promise<readonly string[]> {
    const rows = await this.selectRows("SHOW DATABASES");
    return rows.flatMap((row) => {
      const name = firstString(row);
      return name === undefined ? [] : [name];
    });
  }

  async listTables(database: string): Promise<readonly string[]> {
    const rows = await this.selectRows(`SHOW TABLES FROM ${escapeId(database)}`, database);
    return rows.flatMap((row) => {
      const name = firstString(row);
      return name === undefined ? [] : [name];
    });
  }

  async describeTable(database: string, table: string): Promise<readonly ColumnDescription[]> {
    const sql = `SHOW FULL COLUMNS FROM ${escapeId(table)} FROM ${escapeId(database)}`;
    const rows = await this.selectRows(sql, database);
    return rows.flatMap((row) => {
      const name = textProperty(row, "Field");
      return name === "" ? [] : [{ name, type: textProperty(row, "Type") }];
    });
  }

  async describeStructure(database: string, table: string): Promise<TableStructure> {
    const columnRows = await this.selectRows(
      `SHOW FULL COLUMNS FROM ${escapeId(table)} FROM ${escapeId(database)}`,
      database,
    );
    if (columnRows.length === 0) {
      throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
    }

    const columns = columnRows.flatMap((row) => {
      const name = textProperty(row, "Field");
      if (name === "") return [];
      return [{
        name,
        type: textProperty(row, "Type"),
        nullable: textProperty(row, "Null") === "YES",
        key: textProperty(row, "Key"),
        default: optionalText(valueProperty(row, "Default")),
        extra: textProperty(row, "Extra"),
      }];
    });

    const indexRows = await this.selectRows(
      `SHOW INDEX FROM ${escapeId(table)} FROM ${escapeId(database)}`,
      database,
    );
    const groupedIndexes = new Map<string, { parts: { sequence: number; column: string }[]; unique: boolean; type: string }>();
    for (const row of indexRows) {
      const name = textProperty(row, "Key_name");
      const column = textProperty(row, "Column_name");
      if (name === "" || column === "") continue;
      const current = groupedIndexes.get(name) ?? { parts: [], unique: !booleanProperty(row, "Non_unique"), type: textProperty(row, "Index_type") };
      current.parts.push({ sequence: Number(valueProperty(row, "Seq_in_index") ?? 0), column });
      groupedIndexes.set(name, current);
    }
    const indexes = Array.from(groupedIndexes, ([name, index]) => ({
      name,
      columns: index.parts.sort((left, right) => left.sequence - right.sequence).map(({ column }) => column),
      unique: index.unique,
      primary: name === "PRIMARY",
      type: index.type,
    }));

    const tableRows = await this.selectRows(
      "SELECT ENGINE, TABLE_ROWS, DATA_LENGTH + INDEX_LENGTH AS SIZE_BYTES, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
      database,
      [database, table],
    );
    const tableInfo = tableRows[0];
    const createRows = await this.selectRows(
      `SHOW CREATE TABLE ${escapeId(database)}.${escapeId(table)}`,
      database,
    );
    const createStatement = textProperty(createRows[0], "Create Table");
    if (createStatement === "") {
      throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
    }

    return {
      columns,
      indexes,
      info: {
        engine: optionalText(valueProperty(tableInfo, "ENGINE")),
        rows: optionalText(valueProperty(tableInfo, "TABLE_ROWS")),
        sizeBytes: optionalText(valueProperty(tableInfo, "SIZE_BYTES")),
        comment: optionalText(valueProperty(tableInfo, "TABLE_COMMENT")),
      },
      createStatement,
    };
  }

  async browseTable(database: string, table: string, request: BrowseRequest): Promise<BrowseResult> {
    const columns = await this.describeTable(database, table);
    if (columns.length === 0) throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
    validateBrowseRequest(columns, request);

    const parameters: ExecuteValues[] = [];
    const conditions = request.filters.map((filter) => {
      const column = escapeId(filter.column);
      if (filter.operator === "IS NULL" || filter.operator === "IS NOT NULL") {
        return `${column} ${filter.operator}`;
      }
      parameters.push(filter.value ?? "");
      return `${column} ${filter.operator} ?`;
    });
    const primaryKey = request.sort === undefined ? await this.primaryKeyColumns(database, table) : [];
    const orderBy = request.sort === undefined
      ? primaryKey.map((column) => `${escapeId(column)} ASC`)
      : [`${escapeId(request.sort.column)} ${request.sort.direction.toUpperCase()}`];
    const offset = request.page * request.pageSize;
    const sql = [
      `SELECT * FROM ${escapeId(database)}.${escapeId(table)}`,
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "",
      orderBy.length > 0 ? `ORDER BY ${orderBy.join(", ")}` : "",
      "LIMIT ? OFFSET ?",
    ].filter(Boolean).join(" ");
    parameters.push(request.pageSize + 1, offset);

    const resultRows = await this.withConnection(database, async (connection) => {
      const [rows] = await connection.execute({ sql, timeout: getConfig().queryTimeoutMs }, parameters);
      return rowsFromResult(rows).filter(isRowObject);
    });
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

  private async executeStatement(connection: Connection, sql: string, limit: number): Promise<QueryResult> {
    const [result] = await connection.query({ sql, timeout: getConfig().queryTimeoutMs });
    const rows = rowsFromResult(result).filter(isRowObject);
    const selectedRows = rows.slice(0, limit);
    const columns = selectedRows[0] === undefined ? [] : Object.keys(selectedRows[0]);

    return {
      columns,
      rows: selectedRows.map((row) => columns.map((column) => toCellValue(row[column]))),
      rowCount: selectedRows.length,
      limited: rows.length > limit,
    };
  }

  private async runOnConnection(
    connection: Connection,
    statements: readonly string[],
    limit: number,
  ): Promise<readonly StatementResult[]> {
    const results: StatementResult[] = [];
    for (const sql of statements) {
      try {
        results.push({ sql, ok: true, result: await this.executeStatement(connection, sql, limit) });
      } catch (error) {
        if (!isMySqlStatementError(error)) throw error;
        results.push({ sql, ok: false, error: mysqlStatementError(error) });
        break;
      }
    }
    return results;
  }

  async runScript(statements: readonly string[], database: string | undefined, limit: number): Promise<readonly StatementResult[]> {
    if (!this.connection.readOnly) {
      return this.withConnection(database, (connection) => this.runOnConnection(connection, statements, limit));
    }

    const results: StatementResult[] = [];
    for (const sql of statements) {
      const statementResults = await this.withConnection(
        database,
        (connection) => this.runOnConnection(connection, [sql], limit),
      );
      results.push(...statementResults);
      if (statementResults.some((statement) => !statement.ok)) break;
    }
    return results;
  }

  async query(sql: string, database: string | undefined, limit: number): Promise<QueryResult> {
    return this.withConnection(database, (connection) => this.executeStatement(connection, sql, limit));
  }

  private async mutationHeader(connection: Connection, sql: string, values: readonly (string | null)[]): Promise<MutationResult> {
    const [result] = await connection.execute({ sql, timeout: getConfig().queryTimeoutMs }, [...values]);
    const affectedRows = isRowObject(result) && typeof result.affectedRows === "number" ? result.affectedRows : null;
    if (affectedRows === 0) throw new AppError(409, "ROW_NOT_FOUND", "The requested row was not changed.");
    return { affectedRows };
  }

  async mutateRow(database: string, table: string, mutation: RowMutation): Promise<MutationResult> {
    assertWritable(this.connection);
    const structure = await this.describeStructure(database, table);
    validateRowMutation(structure, mutation);
    const qualified = `${escapeId(database)}.${escapeId(table)}`;

    return this.withConnection(database, async (connection) => {
      if (mutation.kind === "insert") {
        const columns = Object.keys(mutation.values);
        const values = Object.values(mutation.values);
        const columnSql = columns.length === 0 ? "" : ` (${columns.map((column) => escapeId(column)).join(", ")})`;
        const valueSql = columns.length === 0 ? "()" : `(${columns.map(() => "?").join(", ")})`;
        return this.mutationHeader(connection, `INSERT INTO ${qualified}${columnSql} VALUES ${valueSql}`, values);
      }

      const keyEntries = Object.entries(mutation.key);
      const where = keyEntries.map(([column]) => `${escapeId(column)} = ?`).join(" AND ");
      const keyValues = keyEntries.map(([, value]) => value);
      if (mutation.kind === "delete") {
        return this.mutationHeader(connection, `DELETE FROM ${qualified} WHERE ${where} LIMIT 1`, keyValues);
      }

      const valueEntries = Object.entries(mutation.values);
      const assignments = valueEntries.map(([column]) => `${escapeId(column)} = ?`).join(", ");
      return this.mutationHeader(
        connection,
        `UPDATE ${qualified} SET ${assignments} WHERE ${where} LIMIT 1`,
        [...valueEntries.map(([, value]) => value), ...keyValues],
      );
    });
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

    return this.withConnection(database, async (connection) => {
      await connection.beginTransaction();
      try {
        let affectedRows = 0;
        const rowsPerBatch = Math.max(1, Math.min(500, Math.floor(60_000 / columns.length)));
        for (let offset = 0; offset < rows.length; offset += rowsPerBatch) {
          const batch = rows.slice(offset, offset + rowsPerBatch);
          const placeholders = batch.map(() => `(${columns.map(() => "?").join(", ")})`).join(", ");
          const values = batch.flatMap((row) => [...row]);
          const sql = `INSERT INTO ${escapeId(database)}.${escapeId(table)} (${columns.map((column) => escapeId(column)).join(", ")}) VALUES ${placeholders}`;
          const [result] = await connection.execute({ sql, timeout: getConfig().queryTimeoutMs }, values);
          if (isRowObject(result) && typeof result.affectedRows === "number") affectedRows += result.affectedRows;
        }
        await connection.commit();
        return { affectedRows };
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    });
  }

  async executeDdl(sql: string): Promise<void> {
    assertWritable(this.connection);
    await this.withConnection(undefined, async (connection) => {
      await connection.query({ sql, timeout: getConfig().queryTimeoutMs });
    });
  }

  async *dumpSql(request: DumpRequest): AsyncGenerator<DumpChunk> {
    const config = getConfig();
    const connection = await this.openConnection(request.database, { forExport: true, startReadOnly: false });
    let completed = false;
    try {
      await connection.query({ sql: "SET time_zone = '+00:00'", timeout: config.exportTimeoutMs });
      await connection.query({ sql: "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY", timeout: config.exportTimeoutMs });

      const [tableResult] = await connection.query({
        sql: `SHOW FULL TABLES FROM ${escapeId(request.database)}`,
        timeout: config.exportTimeoutMs,
      });
      const objects = rowsFromResult(tableResult).flatMap((row) => {
        const name = firstString(row);
        if (name === undefined) return [];
        return [{ name, view: textProperty(row, "Table_type").toUpperCase() === "VIEW" }];
      });
      const selected = request.table === undefined
        ? objects
        : objects.filter(({ name }) => name === request.table);
      if (request.table !== undefined && selected.length === 0) {
        throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
      }

      const schema = request.contents === "data" ? [] : await Promise.all(selected.map(async ({ name, view }) => {
        const qualified = `${escapeId(request.database)}.${escapeId(name)}`;
        const [result] = await connection.query({
          sql: view ? `SHOW CREATE VIEW ${qualified}` : `SHOW CREATE TABLE ${qualified}`,
          timeout: config.exportTimeoutMs,
        });
        const create = textProperty(rowsFromResult(result)[0], view ? "Create View" : "Create Table");
        if (create === "") throw new AppError(404, "TABLE_NOT_FOUND", "The requested table was not found.");
        return { name, view, create: view ? stripDefiner(create) : create };
      }));

      yield { text: dumpHeader("mysql", request.database, request.table === undefined) };

      for (const object of schema.filter(({ view }) => !view)) {
        yield { text: `DROP TABLE IF EXISTS ${quoteIdentifier(object.name)};\n${object.create};\n\n` };
      }
      for (const object of schema.filter(({ view }) => view)) {
        yield { text: `DROP VIEW IF EXISTS ${quoteIdentifier(object.name)};\n${object.create};\n\n` };
      }

      if (request.contents !== "schema") {
        const core = (connection as unknown as { readonly connection: CoreConnection }).connection;
        for (const object of selected.filter(({ view }) => !view)) {
          const [columnResult] = await connection.query({
            sql: `SHOW FULL COLUMNS FROM ${escapeId(object.name)} FROM ${escapeId(request.database)}`,
            timeout: config.exportTimeoutMs,
          });
          const columns = rowsFromResult(columnResult)
            .filter((row) => !/GENERATED/i.test(textProperty(row, "Extra")))
            .map((row) => textProperty(row, "Field"))
            .filter((column) => column !== "");
          if (columns.length === 0) continue;

          const query = core.query({
            sql: `SELECT ${columns.map((column) => escapeId(column)).join(", ")} FROM ${escapeId(request.database)}.${escapeId(object.name)}`,
            timeout: config.exportTimeoutMs,
          });
          const rows = query.stream({ highWaterMark: 32 });
          let batch: string[] = [];
          let batchBytes = 0;
          let batchRows = 0;
          const tableName = `${escapeId(request.database)}.${escapeId(object.name)}`;
          const flush = (): DumpChunk => {
            const chunk = {
              text: `INSERT INTO ${tableName} (${columns.map((column) => escapeId(column)).join(", ")}) VALUES\n${batch.join(",\n")};\n\n`,
              rows: batchRows,
            };
            batch = [];
            batchBytes = 0;
            batchRows = 0;
            return chunk;
          };

          for await (const rawRow of rows as AsyncIterable<unknown>) {
            if (!isRowObject(rawRow)) continue;
            const tuple = `(${columns.map((column) => mysqlLiteral(rawRow[column])).join(", ")})`;
            const tupleBytes = Buffer.byteLength(tuple, "utf8");
            if (batch.length > 0 && (batchRows >= 100 || batchBytes + tupleBytes > 1_000_000)) {
              yield flush();
            }
            batch.push(tuple);
            batchBytes += tupleBytes;
            batchRows += 1;
          }
          if (batch.length > 0) yield flush();
        }
      }

      yield { text: dumpFooter("mysql") };
      await connection.commit();
      completed = true;
    } finally {
      if (completed) await connection.end();
      else connection.destroy();
    }
  }
}