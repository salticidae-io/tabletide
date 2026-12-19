import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import type { TableStructure } from "./types";
import { assertWritable, validateRowMutation } from "./mutations";

const structure: TableStructure = {
  columns: [
    { name: "id", type: "int", nullable: false, key: "PRI", default: null, extra: "" },
    { name: "label", type: "varchar(64)", nullable: false, key: "", default: null, extra: "" },
  ],
  indexes: [{ name: "PRIMARY", columns: ["id"], unique: true, primary: true, type: "BTREE" }],
  info: { engine: "InnoDB", rows: "1", sizeBytes: "64", comment: null },
  createStatement: "CREATE TABLE events (id INT PRIMARY KEY, label VARCHAR(64))",
};

describe("row mutation validation", () => {
  it("accepts known inserts and primary-key scoped updates/deletes", () => {
    expect(() => validateRowMutation(structure, { kind: "insert", values: { label: "a" } })).not.toThrow();
    expect(() => validateRowMutation(structure, { kind: "update", key: { id: "1" }, values: { label: "b" } })).not.toThrow();
    expect(() => validateRowMutation(structure, { kind: "delete", key: { id: "1" } })).not.toThrow();
  });

  it("rejects unknown columns, incomplete keys, and key-column updates", () => {
    expect(() => validateRowMutation(structure, { kind: "insert", values: { injected: "x" } })).toThrow(AppError);
    expect(() => validateRowMutation(structure, { kind: "update", key: {}, values: { label: "x" } })).toThrow(AppError);
    expect(() => validateRowMutation(structure, { kind: "update", key: { id: "1" }, values: { id: "2" } })).toThrow(AppError);
  });

  it("only permits inserts for tables without primary keys", () => {
    const noPrimary = { ...structure, columns: structure.columns.map((column) => ({ ...column, key: "" })), indexes: [] };
    expect(() => validateRowMutation(noPrimary, { kind: "insert", values: { label: "x" } })).not.toThrow();
    expect(() => validateRowMutation(noPrimary, { kind: "delete", key: { id: "1" } })).toThrow(AppError);
  });

  it("blocks writes for read-only sessions", () => {
    expect(() => assertWritable({ readOnly: true })).toThrowError(expect.objectContaining({ code: "READ_ONLY_SESSION" }));
    expect(() => assertWritable({ readOnly: false })).not.toThrow();
  });
});