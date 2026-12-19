import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { ddlOperationSchema, buildDdl } from "../lib/ddl";
import { splitSqlStatements } from "../lib/sqlSplit";
import { expectOnly, loadCorpus, sqlTextArbitrary } from "./support";

describe("DDL builder fuzz properties", () => {
  it("safely parses arbitrary JSON-shaped operations", () => {
    fc.assert(fc.property(fc.jsonValue(), (value) => {
      expect(() => ddlOperationSchema.safeParse(value)).not.toThrow();
    }));
  });

  it("rejects unsafe type expressions with AppError and emits one quoted SQL statement otherwise", () => {
    const types = [...loadCorpus("ddl"), ...loadCorpus("ddl-types")];
    fc.assert(fc.property(
      fc.constantFrom("mysql" as const, "clickhouse" as const),
      fc.oneof(sqlTextArbitrary, fc.constantFrom(...types)),
      fc.string({ maxLength: 128 }),
      (engine, type, name) => {
        const operation = { kind: "add_column" as const, table: name || "t", name: "new_column", type };
        const outcome = expectOnly(() => buildDdl(engine, "database", operation), ["INVALID_DDL"]);
        if (outcome.ok) {
          expect(splitSqlStatements(outcome.value, engine)).toHaveLength(1);
          expect(outcome.value.endsWith("; ")).toBe(false);
        }
      },
    ));
  });
});