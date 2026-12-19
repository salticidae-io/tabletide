import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseCsv } from "./csv";
import { toCsv } from "./export";

describe("parseCsv", () => {
  it("parses quoted fields, doubled quotes, CRLF, and a UTF-8 BOM", () => {
    expect(parseCsv('\uFEFFid,note\r\n1,"hello, ""world"""\r\n2,"line one\r\nline two"\r\n')).toEqual([
      ["id", "note"],
      ["1", 'hello, "world"'],
      ["2", "line one\r\nline two"],
    ]);
  });

  it("round-trips rectangular CSV data emitted by the result exporter", () => {
    fc.assert(fc.property(
      fc.array(fc.array(fc.string(), { minLength: 2, maxLength: 2 }), { minLength: 0, maxLength: 20 }),
      (rows) => {
        const csv = toCsv({ columns: ["first", "second"], rows });
        expect(parseCsv(csv)).toEqual([["first", "second"], ...rows]);
      },
    ));
  });

  it.each([
    'a,b\n1,"unterminated',
    'a,b\n1,2"bad',
    'a,b\n"1"x,2',
  ])("rejects malformed CSV %s", (input) => {
    expect(() => parseCsv(input)).toThrow();
  });

  it("rejects rows with inconsistent widths and input over configured limits", () => {
    expect(() => parseCsv("a,b\n1")).toThrow();
    expect(() => parseCsv("a\n1", { maxBytes: 2 })).toThrow();
    expect(() => parseCsv("a\n1\n2", { maxRows: 1 })).toThrow();
    expect(() => parseCsv("a,b\n1,2", { maxColumns: 1 })).toThrow();
  });
});