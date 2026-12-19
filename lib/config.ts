import { z } from "zod";

const configSchema = z.object({
  TOKEN_SECRET: z.string().min(32),
  CREDENTIAL_DB_URL: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().url().optional().refine(
      (value) => value === undefined || new URL(value).protocol === "mysql:",
      "CREDENTIAL_DB_URL must use the mysql:// scheme",
    ),
  ),
  ALLOWED_DB_NETWORKS: z.string().default(""),
  TOKEN_MAX_LIFETIME_SECONDS: z.coerce.number().int().min(30).max(86_400).default(600),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(1_800),
  MAX_ROWS: z.coerce.number().int().min(1).max(10_000).default(1_000),
  EXPORT_TIMEOUT_MS: z.coerce.number().int().min(250).max(3_600_000).default(600_000),
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(250).max(60_000).default(5_000),
  QUERY_TIMEOUT_MS: z.coerce.number().int().min(250).max(300_000).default(30_000),
}).passthrough();

export type AppConfig = {
  readonly tokenSecret: string;
  readonly credentialDbUrl?: string;
  readonly allowedDbNetworks: readonly string[];
  readonly tokenMaxLifetimeSeconds: number;
  readonly sessionTtlSeconds: number;
  readonly maxRows: number;
  readonly exportTimeoutMs: number;
  readonly dbConnectTimeoutMs: number;
  readonly queryTimeoutMs: number;
};

let cachedConfig: AppConfig | undefined;

export function getConfig(): AppConfig {
  if (cachedConfig) return cachedConfig;

  const parsed = configSchema.parse(process.env);
  const allowedDbNetworks = parsed.ALLOWED_DB_NETWORKS
    .split(",")
    .map((network) => network.trim())
    .filter(Boolean);

  cachedConfig = {
    tokenSecret: parsed.TOKEN_SECRET,
    ...(parsed.CREDENTIAL_DB_URL === undefined ? {} : { credentialDbUrl: parsed.CREDENTIAL_DB_URL }),
    allowedDbNetworks,
    tokenMaxLifetimeSeconds: parsed.TOKEN_MAX_LIFETIME_SECONDS,
    sessionTtlSeconds: parsed.SESSION_TTL_SECONDS,
    maxRows: parsed.MAX_ROWS,
    exportTimeoutMs: parsed.EXPORT_TIMEOUT_MS,
    dbConnectTimeoutMs: parsed.DB_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: parsed.QUERY_TIMEOUT_MS,
  };

  return cachedConfig;
}