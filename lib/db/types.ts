import { z } from "zod";
import type { DumpChunk, DumpRequest } from "../sqlDump";

export const databaseEngineSchema = z.enum(["mysql", "clickhouse"]);

export const connectionDetailsSchema = z.object({
  engine: databaseEngineSchema,
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65_535),
  user: z.string().min(1).max(128),
  password: z.string().max(1_024),
  database: z.string().min(1).max(128).optional(),
  tls: z.boolean(),
  readOnly: z.boolean(),
}).strict();

export type DatabaseEngine = z.infer<typeof databaseEngineSchema>;
export type ConnectionDetails = z.infer<typeof connectionDetailsSchema>;

export type ColumnDescription = {
  readonly name: string;
  readonly type: string;
};

export const browseOperatorSchema = z.enum(["=", "!=", "<", "<=", ">", ">=", "LIKE", "NOT LIKE", "IS NULL", "IS NOT NULL"]);

export type BrowseOperator = z.infer<typeof browseOperatorSchema>;

export type BrowseFilter = {
  readonly column: string;
  readonly operator: BrowseOperator;
  readonly value?: string;
};

export type BrowseRequest = {
  readonly page: number;
  readonly pageSize: number;
  readonly sort?: { readonly column: string; readonly direction: "asc" | "desc" };
  readonly filters: readonly BrowseFilter[];
};

export type BrowseResult = {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly CellValue[])[];
  readonly page: number;
  readonly pageSize: number;
  readonly hasMore: boolean;
};

export type TableStructure = {
  readonly columns: readonly {
    readonly name: string;
    readonly type: string;
    readonly nullable: boolean;
    readonly key: string;
    readonly default: string | null;
    readonly extra: string;
  }[];
  readonly indexes: readonly {
    readonly name: string;
    readonly columns: readonly string[];
    readonly unique: boolean;
    readonly primary: boolean;
    readonly type: string;
  }[];
  readonly info: {
    readonly engine: string | null;
    readonly rows: string | null;
    readonly sizeBytes: string | null;
    readonly comment: string | null;
  };
  readonly createStatement: string;
};

export type CellValue = string | number | boolean | null | ReadonlyArray<CellValue> | { readonly [key: string]: CellValue };

export type QueryResult = {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly CellValue[])[];
  readonly rowCount: number;
  readonly limited: boolean;
};

export type StatementResult =
  | { readonly sql: string; readonly ok: true; readonly result: QueryResult }
  | { readonly sql: string; readonly ok: false; readonly error: string };

export type RowValues = Readonly<Record<string, string | null>>;

export type RowMutation =
  | { readonly kind: "insert"; readonly values: RowValues }
  | { readonly kind: "update"; readonly key: RowValues; readonly values: RowValues }
  | { readonly kind: "delete"; readonly key: RowValues };

export type MutationResult = { readonly affectedRows: number | null };

export type DdlDefault =
  | { readonly kind: "none" }
  | { readonly kind: "null" }
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "current_timestamp" };

export type DdlColumn = {
  readonly name: string;
  readonly type: string;
  readonly nullable?: boolean;
  readonly default?: DdlDefault;
};

export type DdlOperation =
  | { readonly kind: "create_table"; readonly table: string; readonly columns: readonly DdlColumn[]; readonly primaryKey?: readonly string[]; readonly engine?: string; readonly orderBy?: readonly string[] }
  | { readonly kind: "add_column"; readonly table: string; readonly name: string; readonly type: string; readonly nullable?: boolean; readonly default?: DdlDefault }
  | { readonly kind: "drop_column"; readonly table: string; readonly name: string }
  | { readonly kind: "add_index"; readonly table: string; readonly name: string; readonly columns: readonly string[]; readonly unique?: boolean; readonly indexType?: "minmax" | "set" | "bloom_filter"; readonly granularity?: number }
  | { readonly kind: "drop_index"; readonly table: string; readonly name: string }
  | { readonly kind: "drop_table"; readonly table: string; readonly confirm: boolean };

export interface DatabaseDriver {
  listDatabases(): Promise<readonly string[]>;
  listTables(database: string): Promise<readonly string[]>;
  describeTable(database: string, table: string): Promise<readonly ColumnDescription[]>;
  describeStructure(database: string, table: string): Promise<TableStructure>;
  browseTable(database: string, table: string, request: BrowseRequest): Promise<BrowseResult>;
  query(sql: string, database: string | undefined, limit: number): Promise<QueryResult>;
  runScript(statements: readonly string[], database: string | undefined, limit: number): Promise<readonly StatementResult[]>;
  mutateRow(database: string, table: string, mutation: RowMutation): Promise<MutationResult>;
  importRows(database: string, table: string, columns: readonly string[], rows: readonly (readonly (string | null)[])[]): Promise<MutationResult>;
  executeDdl(sql: string): Promise<void>;
  dumpSql(request: DumpRequest): AsyncGenerator<DumpChunk>;
}