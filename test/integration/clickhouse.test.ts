import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  configureTabletide,
  createConfiguredDriver,
  startClickHouseFixture,
  uniqueTableName,
  type ClickHouseFixture,
} from "./helpers";
import type { DatabaseDriver } from "../../lib/db/types";
import { buildDdl } from "../../lib/ddl";
import { splitSqlStatements } from "../../lib/sqlSplit";

let fixture: ClickHouseFixture | undefined;
let driver: DatabaseDriver | undefined;
let setupClient: ClickHouseClient | undefined;
let tableName = "";

function currentFixture(): ClickHouseFixture {
  if (fixture === undefined) throw new Error("ClickHouse integration fixture was not initialized.");
  return fixture;
}

function currentDriver(): DatabaseDriver {
  if (driver === undefined) throw new Error("ClickHouse integration driver was not initialized.");
  return driver;
}

function currentSetupClient(): ClickHouseClient {
  if (setupClient === undefined) throw new Error("ClickHouse setup client was not initialized.");
  return setupClient;
}

function databaseName(): string {
  const database = currentFixture().connection.database;
  if (database === undefined) throw new Error("The ClickHouse integration URL must include a database.");
  return database;
}

function clickHouseUrl(): string {
  const details = currentFixture().connection;
  const hostname = details.host.includes(":") ? `[${details.host}]` : details.host;
  const scheme = details.tls ? "https" : "http";
  return `${scheme}://${hostname}:${details.port}`;
}

describe("ClickHouse integration", () => {
  beforeAll(async () => {
    fixture = await startClickHouseFixture();
    await configureTabletide(currentFixture().connection);
    driver = await createConfiguredDriver(currentFixture().connection);
    tableName = uniqueTableName();
    setupClient = createClient({
      url: clickHouseUrl(),
      username: currentFixture().connection.user,
      password: currentFixture().connection.password,
      database: databaseName(),
      request_timeout: 10_000,
    });

    await currentSetupClient().command({
      query: `CREATE TABLE ${tableName} (id UInt32, label String, note Nullable(String)) ENGINE = MergeTree ORDER BY id`,
    });
    await currentSetupClient().insert({
      table: tableName,
      values: [
        { id: 1, label: "one" },
        { id: 2, label: "two" },
        { id: 3, label: "three" },
      ],
      format: "JSONEachRow",
    });
  });

  afterAll(async () => {
    if (fixture !== undefined) {
      try {
        if (setupClient !== undefined) {
          try {
            if (tableName !== "") {
              await setupClient.command({ query: `DROP TABLE IF EXISTS ${tableName}` });
            }
          } finally {
            await setupClient.close();
          }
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
      { name: "id", type: "UInt32" },
      { name: "label", type: "String" },
      { name: "note", type: "Nullable(String)" },
    ]);
  });

  it("reports table structure, primary key, engine, and create SQL", async () => {
    const structure = await currentDriver().describeStructure(databaseName(), tableName);

    expect(structure.columns[0]).toMatchObject({ name: "id", nullable: false, key: "PRI" });
    expect(structure.columns[2]).toMatchObject({ name: "note", nullable: true });
    expect(structure.indexes).toContainEqual(expect.objectContaining({ name: "PRIMARY", columns: ["id"], primary: true }));
    expect(structure.info.engine).toBe("MergeTree");
    expect(structure.createStatement).toContain(`CREATE TABLE ${databaseName()}.${tableName}`);
  });

  it("browses pages, sorts, and filters with bound values", async () => {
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

  it("limits result rows and reports the capped result", async () => {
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

  it("runs scripts in one session and stops after the first SQL error", async () => {
    const persisted = await currentDriver().runScript([
      "SET max_threads = 1",
      "SELECT getSetting('max_threads') AS value",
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
      { ok: true, result: { rows: [[1]], rowCount: 1 } },
    ]);
    expect(failed).toHaveLength(2);
    expect(failed[1]).toMatchObject({ ok: false, error: expect.stringContaining("missing_") });
    expect(explained[0]).toMatchObject({ ok: true });
    if (explained[0]?.ok) expect(explained[0].result.rowCount).toBeGreaterThan(0);
  });

  it("rejects writes when ClickHouse readonly mode is enabled", async () => {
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

  it("inserts, updates, and deletes exactly one primary-key row", async () => {
    const table = uniqueTableName();
    await currentSetupClient().command({
      query: `CREATE TABLE ${table} (id UInt32, label String) ENGINE = MergeTree ORDER BY id`,
    });
    try {
      await currentDriver().mutateRow(databaseName(), table, { kind: "insert", values: { id: "9", label: "a,\"quoted\"" } });
      await currentDriver().mutateRow(databaseName(), table, { kind: "update", key: { id: "9" }, values: { label: "updated" } });
      const selected = await currentDriver().query(`SELECT id, label FROM ${table}`, databaseName(), 10);
      expect(selected.rows).toEqual([[9, "updated"]]);
      await currentDriver().mutateRow(databaseName(), table, { kind: "delete", key: { id: "9" } });
      await expect(currentDriver().mutateRow(databaseName(), table, { kind: "delete", key: { id: "9" } }))
        .rejects.toMatchObject({ code: "ROW_NOT_FOUND", status: 409 });
    } finally {
      await currentSetupClient().command({ query: `DROP TABLE IF EXISTS ${table}` });
    }
  });

  it("imports CSV batches with nulls and applies generated table/index DDL", async () => {
    const importTable = uniqueTableName();
    const ddlTable = uniqueTableName();
    await currentSetupClient().command({
      query: `CREATE TABLE ${importTable} (id UInt32, note Nullable(String)) ENGINE = MergeTree ORDER BY id`,
    });
    try {
      await currentDriver().importRows(databaseName(), importTable, ["id", "note"], [["1", "a,\"quoted\""], ["2", null]]);
      const imported = await currentDriver().query(`SELECT id, note FROM ${importTable} ORDER BY id`, databaseName(), 10);
      expect(imported.rows).toEqual([[1, 'a,"quoted"'], [2, null]]);

      await currentDriver().executeDdl(buildDdl("clickhouse", databaseName(), {
        kind: "create_table", table: ddlTable, columns: [{ name: "id", type: "UInt32" }], engine: "MergeTree", orderBy: ["id"],
      }));
      await currentDriver().executeDdl(buildDdl("clickhouse", databaseName(), {
        kind: "add_column", table: ddlTable, name: "label", type: "String",
      }));
      await currentDriver().executeDdl(buildDdl("clickhouse", databaseName(), {
        kind: "add_index", table: ddlTable, name: "idx_label", columns: ["label"], indexType: "minmax", granularity: 1,
      }));
      const structure = await currentDriver().describeStructure(databaseName(), ddlTable);
      expect(structure.columns.map(({ name }) => name)).toContain("label");
      expect(structure.indexes.map(({ name }) => name)).toContain("idx_label");
      await currentDriver().executeDdl(buildDdl("clickhouse", databaseName(), { kind: "drop_index", table: ddlTable, name: "idx_label" }));
      await currentDriver().executeDdl(buildDdl("clickhouse", databaseName(), { kind: "drop_column", table: ddlTable, name: "label" }));
      await currentDriver().executeDdl(buildDdl("clickhouse", databaseName(), { kind: "drop_table", table: ddlTable, confirm: true }));
    } finally {
      await currentSetupClient().command({ query: `DROP TABLE IF EXISTS ${importTable}` });
      await currentSetupClient().command({ query: `DROP TABLE IF EXISTS ${ddlTable}` });
    }
  });

  it("blocks row mutations, imports, and DDL for read-only sessions", async () => {
    const readOnlyDriver = await createConfiguredDriver({ ...currentFixture().connection, readOnly: true });
    await expect(readOnlyDriver.mutateRow(databaseName(), tableName, { kind: "insert", values: { id: "10", label: "blocked" } }))
      .rejects.toMatchObject({ code: "READ_ONLY_SESSION", status: 403 });
    await expect(readOnlyDriver.importRows(databaseName(), tableName, ["id", "label"], [["10", "blocked"]]))
      .rejects.toMatchObject({ code: "READ_ONLY_SESSION", status: 403 });
    await expect(readOnlyDriver.executeDdl("CREATE TABLE never_created (id UInt32) ENGINE = Memory"))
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
    expect(tableDump).toContain(`CREATE TABLE ${databaseName()}.${tableName}`);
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

    const restoreDatabase = `${tableName}_restore`;
    const restoredDump = databaseChunks.join("")
      .replaceAll(`\`${databaseName()}\``, `\`${restoreDatabase}\``)
      .replaceAll(`${databaseName()}.`, `${restoreDatabase}.`);
    try {
      const restoreResults = await currentDriver().runScript(splitSqlStatements(restoredDump, "clickhouse"), undefined, 100);
      expect(restoreResults.filter((statement) => !statement.ok)).toEqual([]);
      const restored = await currentDriver().query(`SELECT id, label, note FROM ${tableName} ORDER BY id`, restoreDatabase, 100);
      expect(restored.rows).toEqual(original.rows);
    } finally {
      await currentSetupClient().command({ query: `DROP DATABASE IF EXISTS \`${restoreDatabase}\`` });
    }
  });
});