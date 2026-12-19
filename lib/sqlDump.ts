import type { DatabaseEngine } from "./db/types";

export type DumpContents = "both" | "schema" | "data";

export type DumpRequest = {
  readonly database: string;
  readonly table?: string;
  readonly contents: DumpContents;
};

export type DumpChunk = {
  readonly text: string;
  readonly rows?: number;
};

export function quoteIdentifier(identifier: string, engine: DatabaseEngine = "mysql"): string {
  const value = engine === "clickhouse" ? identifier.replaceAll("\\", "\\\\") : identifier;
  return `\`${value.replaceAll("`", "``")}\``;
}

function quoteString(value: string): string {
  return `'${value
    .replaceAll("\\", "\\\\")
    .replaceAll("\0", "\\0")
    .replaceAll("\b", "\\b")
    .replaceAll("\t", "\\t")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\u001a", "\\Z")
    .replaceAll("'", "\\'")}'`;
}

export function mysqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "bigint") return value.toString(10);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("A SQL dump cannot encode a non-finite number.");
    return String(value);
  }
  if (typeof value === "string") return quoteString(value);
  if (Buffer.isBuffer(value)) return `X'${value.toString("hex").toUpperCase()}'`;
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new TypeError("A SQL dump cannot encode an invalid date.");
    return quoteString(value.toISOString().replace("T", " ").replace("Z", ""));
  }
  if (Array.isArray(value) || typeof value === "object") {
    const json = JSON.stringify(value);
    if (json === undefined) throw new TypeError("A SQL dump value could not be serialized.");
    return quoteString(json);
  }
  return quoteString(String(value));
}

export function stripDefiner(createView: string): string {
  return createView.replace(
    /\s+DEFINER\s*=\s*(?:`(?:``|[^`])*`|'(?:''|[^'])*'|[^\s@]+)\s*@\s*(?:`(?:``|[^`])*`|'(?:''|[^'])*'|[^\s]+)\s*/i,
    " ",
  ).replace(/\s+/g, " ").trim();
}

export function dumpFileName(database: string, table?: string): string {
  const base = [database, ...(table === undefined ? [] : [table])]
    .join("-")
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 120);
  return `${base || "database"}.sql`;
}

export function dumpHeader(engine: DatabaseEngine, database: string, includeDatabase: boolean): string {
  if (engine === "mysql") {
    return [
      "-- tabletide SQL dump",
      "SET NAMES utf8mb4;",
      "SET TIME_ZONE = '+00:00';",
      "SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO';",
      "SET FOREIGN_KEY_CHECKS = 0;",
      ...(includeDatabase ? [`CREATE DATABASE IF NOT EXISTS ${quoteIdentifier(database, engine)};`] : []),
      `USE ${quoteIdentifier(database, engine)};`,
      "",
    ].join("\n");
  }
  return [
    "-- tabletide SQL dump",
    ...(includeDatabase ? [`CREATE DATABASE IF NOT EXISTS ${quoteIdentifier(database, engine)};`] : []),
    `USE ${quoteIdentifier(database, engine)};`,
    "",
  ].join("\n");
}

export function dumpFooter(engine: DatabaseEngine): string {
  return engine === "mysql" ? "\nSET SQL_MODE=@OLD_SQL_MODE;\nSET FOREIGN_KEY_CHECKS = 1;\n" : "\n";
}