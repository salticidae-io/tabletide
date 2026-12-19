import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import { buildDdl, type DdlOperation } from "./ddl";

describe("buildDdl", () => {
  it("quotes identifiers and creates engine-specific table definitions", () => {
    const operation: DdlOperation = {
      kind: "create_table",
      table: "events`archive",
      columns: [{ name: "id", type: "INT", nullable: false }],
      primaryKey: ["id"],
    };

    expect(buildDdl("mysql", "analytics", operation)).toContain("CREATE TABLE `analytics`.`events``archive`");
    expect(buildDdl("clickhouse", "analytics", {
      ...operation,
      table: "events",
      engine: "MergeTree",
      orderBy: ["id"],
    })).toContain("ENGINE = MergeTree ORDER BY (`id`)");
  });

  it("supports add/drop columns and indexes and requires drop-table confirmation", () => {
    expect(buildDdl("mysql", "db", { kind: "add_column", table: "t", name: "note", type: "VARCHAR(64)" }))
      .toContain("ADD COLUMN `note` VARCHAR(64)");
    expect(buildDdl("clickhouse", "db", {
      kind: "add_index", table: "t", name: "idx_note", columns: ["note"], indexType: "bloom_filter", granularity: 4,
    })).toContain("TYPE bloom_filter GRANULARITY 4");
    expect(buildDdl("mysql", "db", { kind: "drop_column", table: "t", name: "note" })).toContain("DROP COLUMN `note`");
    expect(buildDdl("clickhouse", "db", { kind: "drop_index", table: "t", name: "idx_note" })).toContain("DROP INDEX `idx_note`");
    expect(() => buildDdl("mysql", "db", { kind: "drop_table", table: "t", confirm: false })).toThrow(AppError);
    expect(buildDdl("mysql", "db", { kind: "drop_table", table: "t", confirm: true })).toContain("DROP TABLE `db`.`t`");
  });

  it.each([
    "INT); DROP TABLE users; --",
    "String/*comment*/",
    "VARCHAR(64) `evil`",
    "Enum('safe','; DROP TABLE x')",
    "INT, leaked_column VARCHAR(100)",
  ])("rejects unsafe type expressions: %s", (type) => {
    expect(() => buildDdl("mysql", "db", {
      kind: "add_column", table: "t", name: "note", type,
    })).toThrow(AppError);
  });

  it("requires a supported ClickHouse engine and order key", () => {
    expect(() => buildDdl("clickhouse", "db", {
      kind: "create_table", table: "t", columns: [{ name: "id", type: "UInt64" }], engine: "File", orderBy: ["id"],
    })).toThrow(AppError);
    expect(() => buildDdl("clickhouse", "db", {
      kind: "create_table", table: "t", columns: [{ name: "id", type: "UInt64" }], engine: "MergeTree", orderBy: [],
    })).toThrow(AppError);
  });
});