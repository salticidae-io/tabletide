import { describe, expect, it } from "vitest";
import { toCsv, toJson, toSqlInsert } from "./export";

describe("result exports", () => {
  const result = {
    columns: ["id", "description", "payload"],
    rows: [
      [1, "two, three\nsaid \"hi\"", { enabled: true }],
      [null, "éclair", null],
    ],
  } as const;

  it("encodes CSV fields with RFC 4180 quoting", () => {
    expect(toCsv(result)).toBe('id,description,payload\r\n1,"two, three\nsaid ""hi""","{""enabled"":true}"\r\n,éclair,\r\n');
  });

  it("encodes JSON rows as objects using the column names", () => {
    expect(JSON.parse(toJson(result))).toEqual([
      { id: 1, description: "two, three\nsaid \"hi\"", payload: { enabled: true } },
      { id: null, description: "éclair", payload: null },
    ]);
  });

  it("quotes identifiers and escapes SQL strings and null values", () => {
    expect(toSqlInsert("odd`table", result)).toBe(
      "INSERT INTO `odd``table` (`id`, `description`, `payload`) VALUES\n(1, 'two, three\\nsaid \"hi\"', '{\"enabled\":true}'),\n(NULL, 'éclair', NULL);",
    );
  });
});