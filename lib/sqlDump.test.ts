import { describe, expect, it } from "vitest";
import { dumpFileName, mysqlLiteral, quoteIdentifier, stripDefiner } from "./sqlDump";

describe("SQL dump helpers", () => {
  it("quotes identifiers and MySQL string values", () => {
    expect(quoteIdentifier("odd`name")).toBe("`odd``name`");
    expect(mysqlLiteral("line one\nline 'two'\\")).toBe("'line one\\nline \\'two\\'\\\\'");
    expect(mysqlLiteral(null)).toBe("NULL");
    expect(mysqlLiteral(true)).toBe("1");
    expect(mysqlLiteral(12.5)).toBe("12.5");
  });

  it("preserves large numeric, binary, date, and structured values", () => {
    expect(mysqlLiteral(BigInt("9007199254740993"))).toBe("9007199254740993");
    expect(mysqlLiteral(Buffer.from([0, 15, 255]))).toBe("X'000FFF'");
    expect(mysqlLiteral(new Date("2024-01-02T03:04:05.006Z"))).toBe("'2024-01-02 03:04:05.006'");
    expect(mysqlLiteral({ label: "a" })).toBe("'{\"label\":\"a\"}'");
  });

  it("removes a view DEFINER clause and sanitizes download filenames", () => {
    expect(stripDefiner("CREATE DEFINER=`admin`@`%` SQL SECURITY DEFINER VIEW `v` AS SELECT 1"))
      .toBe("CREATE SQL SECURITY DEFINER VIEW `v` AS SELECT 1");
    expect(dumpFileName("my db", "a/table")).toBe("my-db-a-table.sql");
    expect(dumpFileName("../private")).toBe("private.sql");
  });
});