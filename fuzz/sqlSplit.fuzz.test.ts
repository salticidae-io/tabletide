import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { AppError } from "../lib/errors";
import { leadingKeyword, splitSqlStatements } from "../lib/sqlSplit";
import { expectOnly, loadCorpus, sqlTextArbitrary } from "./support";

describe("SQL splitter fuzz properties", () => {
  it("returns only trimmed non-empty statements or the documented syntax error", () => {
    const inputs = [...loadCorpus("sql"), ...loadCorpus("sql-split")];
    for (const sql of inputs) {
      const outcome = expectOnly(() => splitSqlStatements(sql), ["INVALID_SQL"]);
      if (outcome.ok) expect(outcome.value.every((statement) => statement.trim() === statement && statement.length > 0)).toBe(true);
    }

    fc.assert(fc.property(sqlTextArbitrary, fc.constantFrom("mysql" as const, "clickhouse" as const), (sql, dialect) => {
      const outcome = expectOnly(() => splitSqlStatements(sql, dialect), ["INVALID_SQL"]);
      if (outcome.ok) {
        expect(outcome.value.every((statement) => statement.trim() === statement && statement.length > 0)).toBe(true);
        const joined = outcome.value.join("\n;\n");
        if (!outcome.value.includes("--")) expect(splitSqlStatements(joined, dialect)).toEqual(outcome.value);
      } else {
        expect(outcome.error).toBeInstanceOf(AppError);
      }
      expect(() => leadingKeyword(sql)).not.toThrow();
    }));
  });
});