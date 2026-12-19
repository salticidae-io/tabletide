import { AppError } from "../errors";
import type { ConnectionDetails, RowMutation, TableStructure } from "./types";

export function assertWritable(connection: Pick<ConnectionDetails, "readOnly">): void {
  if (connection.readOnly) {
    throw new AppError(403, "READ_ONLY_SESSION", "This database session is read-only.");
  }
}

function primaryKeyColumns(structure: TableStructure): readonly string[] {
  const index = structure.indexes.find((candidate) => candidate.primary);
  if (index !== undefined && index.columns.length > 0) return index.columns;
  return structure.columns.filter((column) => column.key === "PRI").map(({ name }) => name);
}

function assertKnownColumns(values: Readonly<Record<string, string | null>>, names: ReadonlySet<string>): void {
  const entries = Object.entries(values);
  if (entries.length === 0) throw new AppError(400, "INVALID_ROW_MUTATION", "Provide at least one column value.");
  if (entries.some(([name]) => !names.has(name))) {
    throw new AppError(400, "INVALID_ROW_MUTATION", "A row mutation contains an unknown column.");
  }
}

function assertExactKey(key: Readonly<Record<string, string | null>>, primaryKey: readonly string[]): void {
  if (primaryKey.length === 0) {
    throw new AppError(400, "PRIMARY_KEY_REQUIRED", "This table has no primary key; only row insertion is supported.");
  }
  const names = Object.keys(key).sort();
  if (names.length !== primaryKey.length || names.some((name, index) => name !== [...primaryKey].sort()[index])) {
    throw new AppError(400, "INVALID_ROW_KEY", "Update and delete operations must provide every primary-key column and no other columns.");
  }
  if (Object.values(key).some((value) => value === null)) {
    throw new AppError(400, "INVALID_ROW_KEY", "Primary-key values cannot be null.");
  }
}

export function validateRowMutation(structure: TableStructure, mutation: RowMutation): void {
  const names = new Set(structure.columns.map(({ name }) => name));
  const primaryKey = primaryKeyColumns(structure);

  if (mutation.kind === "insert") {
    assertKnownColumns(mutation.values, names);
    return;
  }

  assertExactKey(mutation.key, primaryKey);
  assertKnownColumns(mutation.key, names);
  if (mutation.kind === "update") {
    assertKnownColumns(mutation.values, names);
    if (Object.keys(mutation.values).some((name) => primaryKey.includes(name))) {
      throw new AppError(400, "INVALID_ROW_MUTATION", "Primary-key columns cannot be changed.");
    }
  }
}
