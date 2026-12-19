import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseCsv } from "../lib/csv";
import { AppError } from "../lib/errors";
import { toCsv } from "../lib/export";
import { expectOnly, loadCorpus, csvTextArbitrary } from "./support";

describe("CSV parser fuzz properties", () => {
  it("returns rectangular bounded data or a documented parse/size error", () => {
    for (const input of loadCorpus("csv")) {
      const outcome = expectOnly(() => parseCsv(input), ["INVALID_CSV", "IMPORT_TOO_LARGE"]);
      if (outcome.ok) {
        const width = outcome.value[0]?.length ?? 0;
        expect(outcome.value.every((row) => row.length === width)).toBe(true);
      }
    }
    fc.assert(fc.property(csvTextArbitrary, (input) => {
      const outcome = expectOnly(() => parseCsv(input, { maxBytes: 4_096, maxRows: 100, maxColumns: 32 }), ["INVALID_CSV", "IMPORT_TOO_LARGE"]);
      if (outcome.ok) {
        const width = outcome.value[0]?.length ?? 0;
        expect(outcome.value.every((row) => row.length === width)).toBe(true);
        expect(outcome.value.length).toBeLessThanOrEqual(100);
        expect(width).toBeLessThanOrEqual(32);
      } else {
        expect(outcome.error).toBeInstanceOf(AppError);
      }
    }));
  });

  it("round-trips rectangular Unicode records through the CSV exporter", () => {
    fc.assert(fc.property(
      fc.array(fc.tuple(fc.string({ maxLength: 100 }), fc.string({ maxLength: 100 })), { maxLength: 30 }),
      (rows) => {
        expect(parseCsv(toCsv({ columns: ["first", "second"], rows })).slice(1)).toEqual(rows);
      },
    ));
  });
});