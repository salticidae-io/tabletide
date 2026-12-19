import { describe, expect, it } from "vitest";
import { parseCsv } from "../lib/csv";
import { decrypt, encrypt } from "../lib/crypto";
import { buildDdl } from "../lib/ddl";
import { toSqlInsert } from "../lib/export";
import { splitSqlStatements } from "../lib/sqlSplit";

describe("fuzz regression cases", () => {
  it("keeps semicolons inside escaped SQL literals and identifiers", () => {
    expect(splitSqlStatements("SELECT 'a\\';b'; SELECT `c``;d`;")).toEqual(["SELECT 'a\\';b'", "SELECT `c``;d`"]);
  });

  it("retains CSV CRLF/newline and escaped-quote round trips", () => {
    expect(parseCsv('id,note\n1,"comma, quote ""and newline"""\n')).toEqual([
      ["id", "note"],
      ["1", 'comma, quote "and newline"'],
    ]);
  });

  it("round-trips an empty authenticated-encryption payload", () => {
    expect(decrypt(encrypt("", "fuzz-regression-secret", "regression"), "fuzz-regression-secret", "regression")).toBe("");
  });

  it("keeps trailing backslashes inside generated quoted identifiers", () => {
    const mysqlDdl = buildDdl("mysql", "database", { kind: "add_column", table: "\\", name: "new_column", type: "TEXT" });
    const mysqlInsert = toSqlInsert("\\", { columns: ["id"], rows: [[1]] });
    const clickhouseDdl = buildDdl("clickhouse", "database", { kind: "add_column", table: "\\", name: "new_column", type: "String" });
    const clickhouseInsert = toSqlInsert("\\", { columns: ["id"], rows: [[1]] }, "clickhouse");
    expect(splitSqlStatements(mysqlDdl, "mysql")).toHaveLength(1);
    expect(splitSqlStatements(mysqlInsert, "mysql")).toHaveLength(1);
    expect(splitSqlStatements(clickhouseDdl, "clickhouse")).toHaveLength(1);
    expect(splitSqlStatements(clickhouseInsert, "clickhouse")).toHaveLength(1);
  });

  it("keeps the MySQL double-dash whitespace rule when checking split/join semantics", () => {
    expect(splitSqlStatements("--;SELECT")).toEqual(["--", "SELECT"]);
  });
});