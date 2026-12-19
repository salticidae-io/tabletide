import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { validateBrowseRequest } from "../lib/db/browse";
import { validateRowMutation } from "../lib/db/mutations";
import type { BrowseOperator, BrowseRequest, ColumnDescription, RowMutation, TableStructure } from "../lib/db/types";
import { expectOnly } from "./support";

const columns: readonly ColumnDescription[] = [{ name: "id", type: "INT" }, { name: "label", type: "TEXT" }];
const structure: TableStructure = {
  columns: [
    { name: "id", type: "INT", nullable: false, key: "PRI", default: null, extra: "" },
    { name: "label", type: "TEXT", nullable: true, key: "", default: null, extra: "" },
  ],
  indexes: [{ name: "PRIMARY", columns: ["id"], unique: true, primary: true, type: "BTREE" }],
  info: { engine: "InnoDB", rows: null, sizeBytes: null, comment: null },
  createStatement: "CREATE TABLE fuzz (id INT PRIMARY KEY, label TEXT)",
};
const operator: fc.Arbitrary<BrowseOperator> = fc.constantFrom("=", "!=", "<", "<=", ">", ">=", "LIKE", "NOT LIKE", "IS NULL", "IS NOT NULL");
const rowValues = fc.dictionary(fc.constantFrom("id", "label", "unknown", "__proto__"), fc.option(fc.string({ maxLength: 24 }), { nil: null }), { maxKeys: 3 });

describe("browse and row-mutation validators fuzz properties", () => {
  it("matches the independent browse metadata/value requirement model", () => {
    fc.assert(fc.property(
      fc.option(fc.record({ column: fc.string({ maxLength: 24 }), direction: fc.constantFrom("asc" as const, "desc" as const) }), { nil: undefined }),
      fc.array(fc.record({ column: fc.string({ maxLength: 24 }), operator, value: fc.option(fc.string({ maxLength: 24 }), { nil: undefined }) }), { maxLength: 8 }),
      (sort, filters) => {
        const request: BrowseRequest = { page: 0, pageSize: 10, filters, ...(sort === undefined ? {} : { sort }) };
        const expected = (sort !== undefined && !columns.some(({ name }) => name === sort.column))
          || filters.some((filter) => {
            const needsValue = !filter.operator.startsWith("IS ");
            return !columns.some(({ name }) => name === filter.column) || needsValue !== (filter.value !== undefined);
          });
        const outcome = expectOnly(() => validateBrowseRequest(columns, request), ["INVALID_BROWSE_REQUEST"]);
        expect(outcome.ok).toBe(!expected);
      },
    ));
  });

  it("matches primary-key and known-column mutation validation rules", () => {
    const mutationArbitrary: fc.Arbitrary<RowMutation> = fc.oneof(
      rowValues.map((values) => ({ kind: "insert" as const, values })),
      fc.tuple(rowValues, rowValues).map(([key, values]) => ({ kind: "update" as const, key, values })),
      rowValues.map((key) => ({ kind: "delete" as const, key })),
    );
    fc.assert(fc.property(mutationArbitrary, (mutation) => {
      const allowed = new Set(["id", "label"]);
      const entriesKnown = (value: Readonly<Record<string, string | null>>) => Object.keys(value).length > 0 && Object.keys(value).every((name) => allowed.has(name));
      const keyValid = mutation.kind === "insert"
        || (Object.keys(mutation.key).length === 1 && Object.hasOwn(mutation.key, "id") && mutation.key.id !== null);
      const valueValid = mutation.kind !== "update"
        || (entriesKnown(mutation.values) && !Object.hasOwn(mutation.values, "id"));
      const valuesKnown = mutation.kind === "delete" ? true : entriesKnown(mutation.values);
      const expectedValid = keyValid && valuesKnown && valueValid;
      const outcome = expectOnly(() => validateRowMutation(structure, mutation), ["INVALID_ROW_MUTATION", "PRIMARY_KEY_REQUIRED", "INVALID_ROW_KEY"]);
      expect(outcome.ok).toBe(expectedValid);
    }));
  });
});