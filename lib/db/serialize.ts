import type { CellValue } from "./types";

export function toCellValue(value: unknown, depth = 0): CellValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return value.toString();
  if (Buffer.isBuffer(value)) return value.toString("base64");
  if (value instanceof Date) return value.toISOString();
  if (depth >= 8) return "[nested value omitted]";
  if (Array.isArray(value)) return value.map((item) => toCellValue(item, depth + 1));

  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, toCellValue(item, depth + 1)]),
    );
  }

  return String(value);
}