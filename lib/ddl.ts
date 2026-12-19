import { z } from "zod";
import { AppError } from "./errors";
import type { DdlDefault, DdlOperation } from "./db/types";

const defaultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("null") }).strict(),
  z.object({ kind: z.literal("literal"), value: z.string().max(1_000) }).strict(),
  z.object({ kind: z.literal("current_timestamp") }).strict(),
]);

const columnSchema = z.object({
  name: z.string().min(1).max(128),
  type: z.string().min(1).max(256),
  nullable: z.boolean().optional(),
  default: defaultSchema.optional(),
}).strict();

const identifier = z.string().min(1).max(128);
const identifierList = z.array(identifier).min(1).max(64);

export const ddlOperationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create_table"), table: identifier, columns: z.array(columnSchema).min(1).max(128),
    primaryKey: identifierList.optional(), engine: z.string().max(64).optional(), orderBy: identifierList.optional(),
  }).strict(),
  z.object({ kind: z.literal("add_column"), table: identifier, name: identifier, type: z.string().min(1).max(256), nullable: z.boolean().optional(), default: defaultSchema.optional() }).strict(),
  z.object({ kind: z.literal("drop_column"), table: identifier, name: identifier }).strict(),
  z.object({
    kind: z.literal("add_index"), table: identifier, name: identifier, columns: identifierList,
    unique: z.boolean().optional(), indexType: z.enum(["minmax", "set", "bloom_filter"]).optional(),
    granularity: z.number().int().min(1).max(8192).optional(),
  }).strict(),
  z.object({ kind: z.literal("drop_index"), table: identifier, name: identifier }).strict(),
  z.object({ kind: z.literal("drop_table"), table: identifier, confirm: z.boolean() }).strict(),
]);

export type { DdlOperation };

function quoteIdentifier(value: string, engine: "mysql" | "clickhouse" = "mysql"): string {
  const identifier = engine === "clickhouse" ? value.replaceAll("\\", "\\\\") : value;
  return `\`${identifier.replaceAll("`", "``")}\``;
}

function quoteClickHouseIdentifier(value: string): string {
  return quoteIdentifier(value, "clickhouse");
}

function checkedType(type: string): string {
  const valid = /^[A-Za-z0-9_(),=.\s'-]+$/.test(type)
    && !/[#]|--|\/\*|\*\//.test(type)
    && !/\\/.test(type);
  let depth = 0;
  let inLiteral = false;
  let invalidSyntax = false;
  for (let index = 0; valid && index < type.length; index += 1) {
    const character = type[index];
    if (character === "'") {
      if (depth === 0) {
        inLiteral = !inLiteral;
        if (inLiteral) {
          invalidSyntax = true;
          break;
        }
      } else {
        inLiteral = !inLiteral;
      }
    } else if (!inLiteral && character === "(") {
      depth += 1;
    } else if (!inLiteral && character === ")") {
      depth -= 1;
      if (depth < 0) break;
    } else if (!inLiteral && character === "," && depth === 0) {
      invalidSyntax = true;
      break;
    }
  }
  if (!valid || invalidSyntax || inLiteral || depth !== 0 || type.trim() === "") {
    throw new AppError(400, "INVALID_DDL", "The column type contains unsupported or unsafe syntax.");
  }
  return type.trim();
}

function sqlDefault(value: DdlDefault | undefined): string {
  if (value === undefined || value.kind === "none") return "";
  if (value.kind === "null") return " DEFAULT NULL";
  if (value.kind === "current_timestamp") return " DEFAULT CURRENT_TIMESTAMP";
  return ` DEFAULT '${value.value.replaceAll("'", "''")}'`;
}

function columnDefinition(column: { readonly name: string; readonly type: string; readonly nullable?: boolean; readonly default?: DdlDefault }, engine: "mysql" | "clickhouse"): string {
  const name = quoteIdentifier(column.name, engine);
  const type = checkedType(column.type);
  const nullable = column.nullable === false ? " NOT NULL" : column.nullable === true && engine === "mysql" ? " NULL" : "";
  const defaultValue = sqlDefault(column.default);
  return `${name} ${type}${nullable}${defaultValue}`;
}

const CLICKHOUSE_ENGINES = new Set([
  "MergeTree", "ReplacingMergeTree", "SummingMergeTree", "AggregatingMergeTree", "CollapsingMergeTree",
  "VersionedCollapsingMergeTree", "GraphiteMergeTree", "Memory", "Log", "TinyLog", "StripeLog",
]);
const MERGETREE_ENGINES = new Set([
  "MergeTree", "ReplacingMergeTree", "SummingMergeTree", "AggregatingMergeTree", "CollapsingMergeTree",
  "VersionedCollapsingMergeTree", "GraphiteMergeTree",
]);

function buildCreate(engine: "mysql" | "clickhouse", database: string, operation: Extract<DdlOperation, { kind: "create_table" }>): string {
  if (new Set(operation.columns.map(({ name }) => name)).size !== operation.columns.length) {
    throw new AppError(400, "INVALID_DDL", "Column names must be unique.");
  }
  if (engine === "mysql") {
    const definitions = operation.columns.map((column) => columnDefinition(column, engine));
    if (operation.primaryKey !== undefined) {
      if (operation.primaryKey.some((name) => !operation.columns.some((column) => column.name === name))) {
        throw new AppError(400, "INVALID_DDL", "The primary key must reference columns in the new table.");
      }
      definitions.push(`PRIMARY KEY (${operation.primaryKey.map((name) => quoteIdentifier(name)).join(", ")})`);
    }
    return `CREATE TABLE ${quoteIdentifier(database)}.${quoteIdentifier(operation.table)} (${definitions.join(", ")})`;
  }

  const clickhouseEngine = operation.engine;
  if (clickhouseEngine === undefined || !CLICKHOUSE_ENGINES.has(clickhouseEngine)) {
    throw new AppError(400, "INVALID_DDL", "Choose a supported ClickHouse table engine.");
  }
  const definitions = operation.columns.map((column) => columnDefinition(column, engine));
  if (MERGETREE_ENGINES.has(clickhouseEngine)) {
    const orderBy = operation.orderBy ?? operation.primaryKey;
    if (orderBy === undefined || orderBy.length === 0 || orderBy.some((name) => !operation.columns.some((column) => column.name === name))) {
      throw new AppError(400, "INVALID_DDL", "MergeTree tables require an ORDER BY key made from defined columns.");
    }
    return `CREATE TABLE ${quoteClickHouseIdentifier(database)}.${quoteClickHouseIdentifier(operation.table)} (${definitions.join(", ")}) ENGINE = ${clickhouseEngine} ORDER BY (${orderBy.map(quoteClickHouseIdentifier).join(", ")})`;
  }
  if (operation.orderBy !== undefined || operation.primaryKey !== undefined) {
    throw new AppError(400, "INVALID_DDL", "This ClickHouse engine does not support an ORDER BY key.");
  }
  return `CREATE TABLE ${quoteClickHouseIdentifier(database)}.${quoteClickHouseIdentifier(operation.table)} (${definitions.join(", ")}) ENGINE = ${clickhouseEngine}`;
}

export function buildDdl(engine: "mysql" | "clickhouse", database: string, operation: DdlOperation): string {
  const table = quoteIdentifier(operation.table, engine);
  const qualified = `${quoteIdentifier(database, engine)}.${table}`;
  switch (operation.kind) {
    case "create_table":
      return buildCreate(engine, database, operation);
    case "add_column":
      return `ALTER TABLE ${qualified} ADD COLUMN ${columnDefinition(operation, engine)}`;
    case "drop_column":
      return `ALTER TABLE ${qualified} DROP COLUMN ${quoteIdentifier(operation.name, engine)}`;
    case "add_index": {
      const columns = operation.columns.map((column) => quoteIdentifier(column, engine)).join(", ");
      if (engine === "mysql") {
        return `ALTER TABLE ${qualified} ADD ${operation.unique ? "UNIQUE " : ""}INDEX ${quoteIdentifier(operation.name, engine)} (${columns})`;
      }
      const type = operation.indexType ?? "minmax";
      const granularity = operation.granularity ?? 1;
      if (type === "set") {
        return `ALTER TABLE ${qualified} ADD INDEX ${quoteIdentifier(operation.name, engine)} (${columns}) TYPE set(100) GRANULARITY ${granularity}`;
      }
      return `ALTER TABLE ${qualified} ADD INDEX ${quoteIdentifier(operation.name, engine)} (${columns}) TYPE ${type} GRANULARITY ${granularity}`;
    }
    case "drop_index":
      return engine === "mysql"
        ? `ALTER TABLE ${qualified} DROP INDEX ${quoteIdentifier(operation.name, engine)}`
        : `ALTER TABLE ${qualified} DROP INDEX ${quoteIdentifier(operation.name, engine)}`;
    case "drop_table":
      if (!operation.confirm) throw new AppError(400, "DDL_CONFIRMATION_REQUIRED", "Confirm dropping this table before continuing.");
      return `DROP TABLE ${qualified}`;
    default: {
      const exhaustive: never = operation;
      return exhaustive;
    }
  }
}