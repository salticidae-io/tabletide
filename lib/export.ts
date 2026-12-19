import type { CellValue, DatabaseEngine } from "./db/types";

type ExportResult = {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly CellValue[])[];
};

function valueText(value: CellValue): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

function csvField(value: CellValue): string {
  const text = valueText(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(result: ExportResult): string {
  const lines = [result.columns.map((column) => csvField(column)).join(",")];
  for (const row of result.rows) {
    lines.push(result.columns.map((_, index) => csvField(row[index] ?? null)).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function toJson(result: ExportResult): string {
  return JSON.stringify(result.rows.map((row) => Object.fromEntries(
    result.columns.map((column, index) => [column, row[index] ?? null]),
  )), null, 2);
}

function quoteIdentifier(identifier: string, engine: DatabaseEngine): string {
  const value = engine === "clickhouse" ? identifier.replaceAll("\\", "\\\\") : identifier;
  return `\`${value.replaceAll("`", "``")}\``;
}

function sqlLiteral(value: CellValue): string {
  if (value === null) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "null";
  const escaped = text
    .replaceAll("\\", "\\\\")
    .replaceAll("\0", "\\0")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\u001a", "\\Z")
    .replaceAll("'", "''");
  return `'${escaped}'`;
}

export function toSqlInsert(table: string, result: ExportResult, engine: DatabaseEngine = "mysql"): string {
  if (result.columns.length === 0 || result.rows.length === 0) return "";
  const columns = result.columns.map((column) => quoteIdentifier(column, engine)).join(", ");
  const values = result.rows.map((row) => `(${result.columns.map((_, index) => sqlLiteral(row[index] ?? null)).join(", ")})`);
  return `INSERT INTO ${quoteIdentifier(table, engine)} (${columns}) VALUES\n${values.join(",\n")};`;
}