import { AppError } from "../errors";
import type { BrowseRequest, ColumnDescription } from "./types";

const valueOperators = new Set(["=", "!=", "<", "<=", ">", ">=", "LIKE", "NOT LIKE"]);

export function validateBrowseRequest(columns: readonly ColumnDescription[], request: BrowseRequest): void {
  const columnNames = new Set(columns.map(({ name }) => name));

  if (request.sort !== undefined && !columnNames.has(request.sort.column)) {
    throw new AppError(400, "INVALID_BROWSE_REQUEST", "The requested sort column is not part of this table.");
  }

  for (const filter of request.filters) {
    if (!columnNames.has(filter.column)) {
      throw new AppError(400, "INVALID_BROWSE_REQUEST", "A requested filter column is not part of this table.");
    }
    const needsValue = valueOperators.has(filter.operator);
    if (needsValue !== (filter.value !== undefined)) {
      throw new AppError(400, "INVALID_BROWSE_REQUEST", "Filter values are required except for null checks.");
    }
  }
}