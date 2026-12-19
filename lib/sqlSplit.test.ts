import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import { leadingKeyword, splitSqlStatements } from "./sqlSplit";

describe("splitSqlStatements", () => {
  it("splits statements but preserves semicolons inside quoted values and identifiers", () => {
    expect(splitSqlStatements("SELECT 'a;b'; SELECT \"c;d\"; SELECT `e;f`"))
      .toEqual(["SELECT 'a;b'", 'SELECT "c;d"', "SELECT `e;f`"]);
  });

  it("handles doubled quote delimiters and backslash escapes", () => {
    expect(splitSqlStatements("SELECT 'it''s; fine'; SELECT 'a\\';b'; SELECT `a``;b`"))
      .toEqual(["SELECT 'it''s; fine'", "SELECT 'a\\';b'", "SELECT `a``;b`"]);
  });

  it("uses dialect-specific backslash escaping for quoted identifiers", () => {
    expect(splitSqlStatements("SELECT `a\\`; SELECT 2", "mysql"))
      .toEqual(["SELECT `a\\`", "SELECT 2"]);
    expect(splitSqlStatements("SELECT `a\\`;b`; SELECT 2", "clickhouse"))
      .toEqual(["SELECT `a\\`;b`", "SELECT 2"]);
  });

  it("ignores semicolons in line and block comments", () => {
    expect(splitSqlStatements("-- ; comment\nSELECT 1; # ; another comment\nSELECT 2; /* ; block */ SELECT 3"))
      .toEqual(["-- ; comment\nSELECT 1", "# ; another comment\nSELECT 2", "/* ; block */ SELECT 3"]);
  });

  it("drops empty statements and allows a trailing semicolon", () => {
    expect(splitSqlStatements(" ; \n ; SELECT 'é'; ; ")).toEqual(["SELECT 'é'"]);
  });

  it.each(["SELECT 'unterminated", 'SELECT "unterminated', "SELECT `unterminated", "SELECT 1 /* unterminated"]) (
    "rejects malformed SQL quoting/comments: %s",
    (sql) => {
      expect(() => splitSqlStatements(sql)).toThrowError(AppError);
    },
  );
});

describe("leadingKeyword", () => {
  it("skips whitespace and leading comments", () => {
    expect(leadingKeyword(" /* note */ -- another note\nEXPLAIN SELECT 1")).toBe("EXPLAIN");
    expect(leadingKeyword("# note\nselect 1")).toBe("SELECT");
  });
});