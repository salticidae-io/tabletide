import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import { validateBrowseRequest } from "./browse";
import type { BrowseRequest, ColumnDescription } from "./types";

const columns: readonly ColumnDescription[] = [
  { name: "id", type: "UInt64" },
  { name: "label", type: "String" },
];

const request: BrowseRequest = {
  page: 0,
  pageSize: 25,
  filters: [],
};

describe("validateBrowseRequest", () => {
  it("rejects columns that are not in the live table metadata", () => {
    expect(() => validateBrowseRequest(columns, {
      ...request,
      sort: { column: "id; DROP TABLE events", direction: "asc" },
    })).toThrowError(AppError);
  });

  it("rejects filters without a value except for null checks", () => {
    expect(() => validateBrowseRequest(columns, {
      ...request,
      filters: [{ column: "label", operator: "=", value: undefined }],
    })).toThrowError(AppError);
    expect(() => validateBrowseRequest(columns, {
      ...request,
      filters: [{ column: "label", operator: "IS NULL" }],
    })).not.toThrow();
  });

  it("rejects values for null checks and unknown filter columns", () => {
    expect(() => validateBrowseRequest(columns, {
      ...request,
      filters: [{ column: "label", operator: "IS NULL", value: "unexpected" }],
    })).toThrowError(AppError);
    expect(() => validateBrowseRequest(columns, {
      ...request,
      filters: [{ column: "missing", operator: "=", value: "x" }],
    })).toThrowError(AppError);
  });
});