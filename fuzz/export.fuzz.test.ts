import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { toCsv, toJson, toSqlInsert } from "../lib/export";
import { mysqlLiteral, quoteIdentifier, dumpFileName, stripDefiner } from "../lib/sqlDump";
import { splitSqlStatements } from "../lib/sqlSplit";
import { decodeQuotedIdentifier, decodeSqlStringLiteral, loadCorpus } from "./support";

describe("export and SQL dump serializer fuzz properties", () => {
  it("round-trips string literals and quoted identifiers", () => {
    fc.assert(fc.property(
      fc.string({ maxLength: 512 }),
      fc.string({ maxLength: 128 }),
      fc.constantFrom("mysql" as const, "clickhouse" as const),
      (value, identifier, engine) => {
        expect(decodeSqlStringLiteral(mysqlLiteral(value))).toBe(value);
        expect(decodeQuotedIdentifier(quoteIdentifier(identifier, engine), engine)).toBe(identifier);
      },
    ));
  });

  it("preserves JSON-export rows and produces single-statement INSERT dumps", () => {
    const cell = fc.oneof(fc.string({ maxLength: 100 }), fc.integer(), fc.boolean(), fc.constant(null));
    fc.assert(fc.property(
      fc.array(fc.array(cell, { minLength: 3, maxLength: 3 }), { maxLength: 20 }),
      fc.string({ maxLength: 100 }),
      fc.constantFrom("mysql" as const, "clickhouse" as const),
      (rows, table, engine) => {
        const result = { columns: ["id", "note", "enabled"], rows };
        expect(JSON.parse(toJson(result)) as unknown).toEqual(rows.map(([id, note, enabled]) => ({ id, note, enabled })));
        const insert = toSqlInsert(table || "t", result, engine);
        if (rows.length > 0) expect(splitSqlStatements(insert, engine)).toHaveLength(1);
        expect(toCsv(result)).toContain("\r\n");
      },
    ));
  });

  it("round-trips string literals emitted by the result INSERT exporter", () => {
    fc.assert(fc.property(fc.string({ maxLength: 512 }), (value) => {
      const insert = toSqlInsert("target", { columns: ["value"], rows: [[value]] });
      const literal = /VALUES\n\(([\s\S]*)\);$/.exec(insert)?.[1];
      expect(literal).toBeDefined();
      expect(decodeSqlStringLiteral(literal ?? "")).toBe(value);
    }));
  });

  it("keeps dump filenames safe and DEFINER removal idempotent for corpus and generated input", () => {
    const samples = [...loadCorpus("sql-dump"), "CREATE DEFINER=`user`@`host` VIEW `v` AS SELECT 1"];
    for (const sample of samples) {
      expect(stripDefiner(stripDefiner(sample))).toBe(stripDefiner(sample));
    }
    fc.assert(fc.property(fc.string({ maxLength: 256 }), (viewSql) => {
      expect(stripDefiner(stripDefiner(viewSql))).toBe(stripDefiner(viewSql));
    }));
    fc.assert(fc.property(fc.string({ maxLength: 256 }), fc.option(fc.string({ maxLength: 256 }), { nil: undefined }), (database, table) => {
      const filename = dumpFileName(database, table);
      expect(filename.endsWith(".sql")).toBe(true);
      expect(filename).not.toContain("/");
      expect(filename).not.toContain("\\");
      expect(filename).not.toMatch(/^\./);
    }));
  });
});