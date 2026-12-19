import { createPool, type Pool, type PoolOptions, type RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { getConfig } from "./config";
import { databaseEngineSchema } from "./db/types";

const credentialRowSchema = z.object({
  engine: databaseEngineSchema,
  host: z.string().min(1).max(253),
  port: z.coerce.number().int().min(1).max(65_535),
  username: z.string().min(1).max(128),
  password: z.string().max(1_024),
  database_name: z.string().min(1).max(128).nullable(),
  tls: z.union([z.boolean(), z.literal(0), z.literal(1), z.literal("0"), z.literal("1")])
    .transform((value) => value === true || value === 1 || value === "1"),
});

export type StoredCredential = {
  readonly engine: "mysql" | "clickhouse";
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database?: string;
  readonly tls: boolean;
};

let credentialPool: Pool | undefined;

export function poolOptionsFromUrl(value: string): PoolOptions {
  const url = new URL(value);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  return {
    host: url.hostname,
    port: url.port === "" ? 3306 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ...(database === "" ? {} : { database }),
    connectionLimit: 4,
    connectTimeout: 5_000,
    timezone: "Z",
    multipleStatements: false,
    waitForConnections: true,
    ...(url.searchParams.get("allowPublicKeyRetrieval") === "true" ? { allowPublicKeyRetrieval: true } : {}),
  };
}

export function getCredentialPool(): Pool {
  const config = getConfig();
  if (!config.credentialDbUrl) throw new Error("Credential database is not configured");
  credentialPool ??= createPool(poolOptionsFromUrl(config.credentialDbUrl));
  return credentialPool;
}

export async function getStoredCredential(id: string): Promise<StoredCredential | null> {
  const [rows] = await getCredentialPool().execute<RowDataPacket[]>(
    "SELECT engine, host, port, username, password, database_name, tls FROM tabletide_credentials WHERE id = ? LIMIT 1",
    [id],
  );
  const row: unknown = rows[0];
  if (row === undefined) return null;
  const credential = credentialRowSchema.parse(row);

  return {
    engine: credential.engine,
    host: credential.host,
    port: credential.port,
    user: credential.username,
    password: credential.password,
    ...(credential.database_name === null ? {} : { database: credential.database_name }),
    tls: credential.tls,
  };
}