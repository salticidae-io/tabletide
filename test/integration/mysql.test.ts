import { createConnection, type Connection, type ConnectionOptions } from "mysql2/promise";
import { isIP } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  configureTabletide,
  createConfiguredDriver,
  startMySqlFixture,
  uniqueTableName,
  type MySqlFixture,
} from "./helpers";
import type { DatabaseDriver } from "../../lib/db/types";
import { buildDdl } from "../../lib/ddl";
import { splitSqlStatements } from "../../lib/sqlSplit";

let fixture: MySqlFixture | undefined;
let driver: DatabaseDriver | undefined;
let tableName = "";

function currentFixture(): MySqlFixture {
  if (fixture === undefined) throw new Error("MySQL integration fixture was not initialized.");
  return fixture;
}

function currentDriver(): DatabaseDriver {
  if (driver === undefined) throw new Error("MySQL integration driver was not initialized.");
  return driver;
}

function databaseName(): string {
  const database = currentFixture().connection.database;
  if (database === undefined) throw new Error("The MySQL integration URL must include a database.");
  return database;
}

async function withMySqlConnection<T>(callback: (connection: Connection) => Promise<T>): Promise<T> {
  const { connection: details } = currentFixture();
  const options: ConnectionOptions = {
    host: details.host,
    port: details.port,
    user: details.user,
    password: details.password,
    database: databaseName(),
    connectTimeout: 5_000,
    multipleStatements: false,
    ...(details.tls ? {
      ssl: {
        rejectUnauthorized: true,
        ...(isIP(details.host) === 0 ? { servername: details.host } : {}),
      },
    } : {}),
  };
  const connection = await createConnection(options);
  try {
    return await callback(connection);
  } finally {
    await connection.end();
  }
}

describe("MySQL integration", () => {
  beforeAll(async () => {
    fixture = await startMySqlFixture();
    await configureTabletide(currentFixture().connection, currentFixture().url);
    driver = await createConfiguredDriver(currentFixture().connection);
    tableName = uniqueTableName();

    await withMySqlConnection(async (connection) => {
      await connection.query(
        `CREATE TABLE ${tableName} (id INT NOT NULL PRIMARY KEY, label VARCHAR(64) NOT NULL, note VARCHAR(64) NULL)`,
      );
      for (const [id, label] of [[1, "one"], [2, "two"], [3, "three"]] as const) {
        await connection.execute(`INSERT INTO ${tableName} (id, label) VALUES (?, ?)`, [id, label]);
      }
    });
  });

  afterAll(async () => {
    if (fixture !== undefined) {
      try {
        if (tableName !== "") {
          await withMySqlConnection(async (connection) => {
            await connection.query(`DROP TABLE IF EXISTS ${tableName}`);
          });
        }
      } finally {
        await fixture.stop();
      }
    }
  });

  it("lists databases, tables, and column descriptions", async () => {
    expect(await currentDriver().listDatabases()).toContain(databaseName());
    expect(await currentDriver().listTables(databaseName())).toContain(tableName);
    expect(await currentDriver().describeTable(databaseName(), tableName)).toEqual([
      { name: "id", type: "int" },
      { name: "label", type: "varchar(64)" },
      { name: "note", type: "varchar(64)" },
    ]);
  });

  it("reports table structure, primary indexes, engine, and create SQL", async () => {
    const structure = await currentDriver().describeStructure(databaseName(), tableName);

    expect(structure.columns[0]).toMatchObject({ name: "id", nullable: false, key: "PRI" });
    expect(structure.columns[2]).toMatchObject({ name: "note", nullable: true });
    expect(structure.indexes).toContainEqual(expect.objectContaining({ name: "PRIMARY", columns: ["id"], primary: true, unique: true }));
    expect(structure.info.engine).toBe("InnoDB");
    expect(structure.createStatement).toContain(`CREATE TABLE \`${tableName}\``);
  });

  it("browses deterministic pages and supports safe sorting and filters", async () => {
    const firstPage = await currentDriver().browseTable(databaseName(), tableName, {
      page: 0,
      pageSize: 2,
      filters: [],
    });
    const secondPage = await currentDriver().browseTable(databaseName(), tableName, {
      page: 1,
      pageSize: 2,
      filters: [],
    });
    const descending = await currentDriver().browseTable(databaseName(), tableName, {
      page: 0,
      pageSize: 1,
      sort: { column: "id", direction: "desc" },
      filters: [],
    });
    const filtered = await currentDriver().browseTable(databaseName(), tableName, {
      page: 0,
      pageSize: 10,
      filters: [
        { column: "id", operator: ">", value: "1" },
        { column: "label", operator: "LIKE", value: "t%" },
      ],
    });
    const nullRows = await currentDriver().browseTable(databaseName(), tableName, {
      page: 0,
      pageSize: 10,
      filters: [{ column: "note", operator: "IS NULL" }],
    });
    const injectedValue = await currentDriver().browseTable(databaseName(), tableName, {
      page: 0,
      pageSize: 10,
      filters: [{ column: "label", operator: "=", value: "' OR 1=1 --" }],
    });

    expect(firstPage.rows.map((row) => row[0])).toEqual([1, 2]);
    expect(firstPage.hasMore).toBe(true);
    expect(secondPage.rows.map((row) => row[0])).toEqual([3]);
    expect(secondPage.hasMore).toBe(false);
    expect(descending.rows.map((row) => row[0])).toEqual([3]);
    expect(filtered.rows.map((row) => row[0])).toEqual([2, 3]);
    expect(nullRows.rows).toHaveLength(3);
    expect(injectedValue.rows).toEqual([]);
    await expect(currentDriver().browseTable(databaseName(), tableName, {
      page: 0,
      pageSize: 10,
      filters: [{ column: "id; DROP TABLE events", operator: "=", value: "1" }],
    })).rejects.toMatchObject({ code: "INVALID_BROWSE_REQUEST" });
  });

  it("returns only the requested number of rows and reports truncation", async () => {
    const result = await currentDriver().query(
      `SELECT id, label FROM ${tableName} ORDER BY id`,
      databaseName(),
      2,
    );

    expect(result).toEqual({
      columns: ["id", "label"],
      rows: [[1, "one"], [2, "two"]],
      rowCount: 2,
      limited: true,
    });
  });

  it("runs scripts on one connection and stops after the first SQL error", async () => {
    const persisted = await currentDriver().runScript([
      "SET @tabletide_script_value := 42",
      "SELECT @tabletide_script_value AS value",
    ], databaseName(), 10);
    const failed = await currentDriver().runScript([
      "SELECT 1",
      `SELECT * FROM missing_${tableName}`,
      "SELECT 3",
    ], databaseName(), 10);
    const explained = await currentDriver().runScript([
      `EXPLAIN SELECT id FROM ${tableName} WHERE id = 1`,
    ], databaseName(), 10);

    expect(persisted).toMatchObject([
      { ok: true },
      { ok: true, result: { rows: [[42]], rowCount: 1 } },
    ]);
    expect(failed).toHaveLength(2);
    expect(failed[1]).toMatchObject({ ok: false, error: expect.stringContaining("missing_") });
    expect(explained[0]).toMatchObject({ ok: true, result: { rowCount: 1 } });
  });

  it("starts each read-only script statement in a fresh read-only transaction", async () => {
    const readOnlyDriver = await createConfiguredDriver({
      ...currentFixture().connection,
      readOnly: true,
    });
    const results = await readOnlyDriver.runScript([
      "COMMIT",
      `INSERT INTO ${tableName} (id, label) VALUES (10, 'readonly-script')`,
    ], databaseName(), 10);
    const rows = await currentDriver().query(
      `SELECT id FROM ${tableName} WHERE id = 10`,
      databaseName(),
      10,
    );

    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[1]).toMatchObject({ ok: false });
    expect(rows.rows).toEqual([]);
  });

  it("rejects writes in read-only mode", async () => {
    const readOnlyDriver = await createConfiguredDriver({
      ...currentFixture().connection,
      readOnly: true,
    });

    await expect(readOnlyDriver.query(
      `INSERT INTO ${tableName} (id, label) VALUES (10, 'readonly')`,
      databaseName(),
      10,
    )).rejects.toThrow();
  });

  it("allows writes when read-only mode is disabled", async () => {
    await currentDriver().query(
      `INSERT INTO ${tableName} (id, label) VALUES (4, 'four')`,
      databaseName(),
      10,
    );

    const result = await currentDriver().query(
      `SELECT id, label FROM ${tableName} WHERE id = 4`,
      databaseName(),
      10,
    );
    expect(result.rows).toEqual([[4, "four"]]);
  });

  it("inserts, updates, and deletes rows using bound primary-key values", async () => {
    const table = uniqueTableName();
    await withMySqlConnection(async (connection) => {
      await connection.query(`CREATE TABLE ${table} (id INT NOT NULL PRIMARY KEY, label VARCHAR(64) NOT NULL)`);
    });
    try {
      await expect(currentDriver().mutateRow(databaseName(), table, { kind: "insert", values: { id: "9", label: "a'quoted value" } }))
        .resolves.toEqual({ affectedRows: 1 });
      await currentDriver().mutateRow(databaseName(), table, { kind: "update", key: { id: "9" }, values: { label: "changed" } });
      const selected = await currentDriver().query(`SELECT id, label FROM ${table}`, databaseName(), 10);
      expect(selected.rows).toEqual([[9, "changed"]]);
      await currentDriver().mutateRow(databaseName(), table, { kind: "delete", key: { id: "9" } });
      await expect(currentDriver().mutateRow(databaseName(), table, { kind: "delete", key: { id: "9" } }))
        .rejects.toMatchObject({ code: "ROW_NOT_FOUND", status: 409 });
    } finally {
      await withMySqlConnection(async (connection) => { await connection.query(`DROP TABLE IF EXISTS ${table}`); });
    }
  });

  it("preserves date primary-key values when editing rows", async () => {
    const table = uniqueTableName();
    await withMySqlConnection(async (connection) => {
      await connection.query(`CREATE TABLE ${table} (id DATE NOT NULL PRIMARY KEY, label VARCHAR(64) NOT NULL)`);
    });
    try {
      await currentDriver().mutateRow(databaseName(), table, { kind: "insert", values: { id: "2026-01-02", label: "before" } });
      await currentDriver().mutateRow(databaseName(), table, {
        kind: "update", key: { id: "2026-01-02" }, values: { label: "after" },
      });
      const result = await currentDriver().query(`SELECT id, label FROM ${table}`, databaseName(), 10);
      expect(result.rows).toEqual([["2026-01-02", "after"]]);
    } finally {
      await withMySqlConnection(async (connection) => { await connection.query(`DROP TABLE IF EXISTS ${table}`); });
    }
  });

  it("imports CSV-shaped rows transactionally and applies generated DDL", async () => {
    const importTable = uniqueTableName();
    const ddlTable = uniqueTableName();
    await withMySqlConnection(async (connection) => {
      await connection.query(`CREATE TABLE ${importTable} (id INT NOT NULL PRIMARY KEY, note VARCHAR(64) NULL)`);
    });
    try {
      await currentDriver().importRows(databaseName(), importTable, ["id", "note"], [["1", "a,\"quoted\""], ["2", null]]);
      const imported = await currentDriver().query(`SELECT id, note FROM ${importTable} ORDER BY id`, databaseName(), 10);
      expect(imported.rows).toEqual([[1, 'a,"quoted"'], [2, null]]);

      await currentDriver().executeDdl(buildDdl("mysql", databaseName(), {
        kind: "create_table", table: ddlTable, columns: [{ name: "id", type: "INT", nullable: false }], primaryKey: ["id"],
      }));
      await currentDriver().executeDdl(buildDdl("mysql", databaseName(), {
        kind: "add_column", table: ddlTable, name: "label", type: "VARCHAR(64)", nullable: true,
      }));
      await currentDriver().executeDdl(buildDdl("mysql", databaseName(), {
        kind: "add_index", table: ddlTable, name: "idx_label", columns: ["label"],
      }));
      const structure = await currentDriver().describeStructure(databaseName(), ddlTable);
      expect(structure.columns.map(({ name }) => name)).toContain("label");
      expect(structure.indexes.map(({ name }) => name)).toContain("idx_label");
      await currentDriver().executeDdl(buildDdl("mysql", databaseName(), { kind: "drop_index", table: ddlTable, name: "idx_label" }));
      await currentDriver().executeDdl(buildDdl("mysql", databaseName(), { kind: "drop_column", table: ddlTable, name: "label" }));
      await currentDriver().executeDdl(buildDdl("mysql", databaseName(), { kind: "drop_table", table: ddlTable, confirm: true }));
    } finally {
      await withMySqlConnection(async (connection) => {
        await connection.query(`DROP TABLE IF EXISTS ${importTable}`);
        await connection.query(`DROP TABLE IF EXISTS ${ddlTable}`);
      });
    }
  });

  it("blocks row writes for read-only sessions", async () => {
    const readOnlyDriver = await createConfiguredDriver({ ...currentFixture().connection, readOnly: true });
    await expect(readOnlyDriver.mutateRow(databaseName(), tableName, { kind: "insert", values: { label: "blocked" } }))
      .rejects.toMatchObject({ code: "READ_ONLY_SESSION", status: 403 });
    await expect(readOnlyDriver.importRows(databaseName(), tableName, ["id", "label"], [["10", "blocked"]]))
      .rejects.toMatchObject({ code: "READ_ONLY_SESSION", status: 403 });
    await expect(readOnlyDriver.executeDdl("CREATE TABLE never_created (id INT)"))
      .rejects.toMatchObject({ code: "READ_ONLY_SESSION", status: 403 });
  });

  it("rejects hosts outside the configured IP allow-list", async () => {
    const deniedDriver = await createConfiguredDriver({
      ...currentFixture().connection,
      host: "192.0.2.1",
    });

    await expect(deniedDriver.listDatabases()).rejects.toMatchObject({ code: "DATABASE_HOST_DENIED" });
  });

  it("fails to connect with an incorrect password", async () => {
    const invalidDriver = await createConfiguredDriver({
      ...currentFixture().connection,
      password: `${currentFixture().connection.password}-incorrect`,
    });

    await expect(invalidDriver.listDatabases()).rejects.toThrow();
  });

  it("streams table and database SQL dumps and restores the database dump", async () => {
    const readOnlyDriver = await createConfiguredDriver({ ...currentFixture().connection, readOnly: true });
    const original = await currentDriver().query(`SELECT id, label, note FROM ${tableName} ORDER BY id`, databaseName(), 100);
    const tableChunks: string[] = [];
    for await (const chunk of readOnlyDriver.dumpSql({ database: databaseName(), table: tableName, contents: "both" })) {
      tableChunks.push(chunk.text);
    }
    const tableDump = tableChunks.join("");
    expect(tableDump).toContain(`CREATE TABLE \`${tableName}\``);
    expect(tableDump).toContain(`INSERT INTO \`${databaseName()}\`.\`${tableName}\``);

    const schemaChunks: string[] = [];
    for await (const chunk of readOnlyDriver.dumpSql({ database: databaseName(), table: tableName, contents: "schema" })) {
      schemaChunks.push(chunk.text);
    }
    expect(schemaChunks.join("")).toContain("CREATE TABLE");
    expect(schemaChunks.join("")).not.toContain("INSERT INTO");
    await expect(readOnlyDriver.dumpSql({ database: databaseName(), table: "missing_table", contents: "both" }).next())
      .rejects.toMatchObject({ code: "TABLE_NOT_FOUND", status: 404 });

    const databaseChunks: string[] = [];
    for await (const chunk of readOnlyDriver.dumpSql({ database: databaseName(), contents: "both" })) {
      databaseChunks.push(chunk.text);
    }
    expect(databaseChunks.join("")).toContain(`CREATE DATABASE IF NOT EXISTS \`${databaseName()}\``);
    expect(databaseChunks.join("")).toContain(`INSERT INTO \`${databaseName()}\`.\`${tableName}\``);

    const rootConnection = currentFixture().rootConnection;
    const executeAdminQuery = currentFixture().executeAdminQuery;
    if (rootConnection !== undefined && executeAdminQuery !== undefined) {
      const restoreDatabase = `${tableName}_restore`;
      const restoredDump = databaseChunks.join("").replaceAll(`\`${databaseName()}\``, `\`${restoreDatabase}\``);
      try {
        const restoreDriver = await createConfiguredDriver(rootConnection);
        const restoreResults = await restoreDriver.runScript(splitSqlStatements(restoredDump), undefined, 100);
        expect(restoreResults.filter((statement) => !statement.ok)).toEqual([]);
        const restored = await restoreDriver.query(`SELECT id, label, note FROM ${tableName} ORDER BY id`, restoreDatabase, 100);
        expect(restored.rows).toEqual(original.rows);
      } finally {
        await executeAdminQuery(`DROP DATABASE IF EXISTS \`${restoreDatabase}\``);
      }
    } else {
      const restoredTable = `${tableName}_restore`;
      const restoredDump = tableDump.replaceAll(`\`${tableName}\``, `\`${restoredTable}\``);
      try {
        const restoreResults = await currentDriver().runScript(splitSqlStatements(restoredDump), undefined, 100);
        expect(restoreResults.filter((statement) => !statement.ok)).toEqual([]);
        const restored = await currentDriver().query(`SELECT id, label, note FROM ${restoredTable} ORDER BY id`, databaseName(), 100);
        expect(restored.rows).toEqual(original.rows);
      } finally {
        await withMySqlConnection(async (connection) => {
          await connection.query(`DROP TABLE IF EXISTS \`${restoredTable}\``);
        });
      }
    }
  });
});