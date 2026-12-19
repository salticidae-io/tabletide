import { lookup } from "node:dns/promises";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { ClickHouseContainer } from "@testcontainers/clickhouse";
import { MySqlContainer } from "@testcontainers/mysql";
import { vi } from "vitest";
import type { ConnectionDetails } from "../../lib/db/types";

const MYSQL_IMAGE = "mysql:8.4";
const CLICKHOUSE_IMAGE = "clickhouse/clickhouse-server:24.8";
const TEST_DATABASE = "tabletide_it";

export type MySqlFixture = {
  readonly connection: ConnectionDetails;
  readonly rootConnection?: ConnectionDetails;
  readonly executeAdminQuery?: (sql: string) => Promise<void>;
  readonly url: string;
  readonly stop: () => Promise<void>;
};

export type ClickHouseFixture = {
  readonly connection: ConnectionDetails;
  readonly stop: () => Promise<void>;
};

function normalizedHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "");
}

function databaseFromUrl(url: URL, engine: string): string {
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (database === "") {
    throw new Error(`${engine} integration URL must include a database path.`);
  }
  return database;
}

function mysqlConnectionFromUrl(value: string): ConnectionDetails {
  const url = new URL(value);
  if (url.protocol !== "mysql:") {
    throw new Error("TABLETIDE_IT_MYSQL_URL must use the mysql:// scheme.");
  }

  return {
    engine: "mysql",
    host: normalizedHostname(url.hostname),
    port: url.port === "" ? 3306 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: databaseFromUrl(url, "MySQL"),
    tls: url.searchParams.get("tls") === "true" || url.searchParams.get("ssl") === "true",
    readOnly: false,
  };
}

function clickHouseConnectionFromUrl(value: string): ConnectionDetails {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("TABLETIDE_IT_CLICKHOUSE_URL must use http:// or https://.");
  }

  return {
    engine: "clickhouse",
    host: normalizedHostname(url.hostname),
    port: url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: databaseFromUrl(url, "ClickHouse"),
    tls: url.protocol === "https:",
    readOnly: false,
  };
}

export async function startMySqlFixture(): Promise<MySqlFixture> {
  const externalUrl = process.env.TABLETIDE_IT_MYSQL_URL;
  if (externalUrl !== undefined && externalUrl !== "") {
    return {
      connection: mysqlConnectionFromUrl(externalUrl),
      url: externalUrl,
      stop: async () => {},
    };
  }

  const container = await new MySqlContainer(MYSQL_IMAGE)
    .withCommand(["--mysql-native-password=ON"])
    .withDatabase(TEST_DATABASE)
    .withUsername("tabletide_it")
    .withUserPassword("tabletide_it_password")
    .withRootPassword("tabletide_it_root_password")
    .start();
  try {
    await container.executeQuery(
      "ALTER USER 'tabletide_it'@'%' IDENTIFIED WITH mysql_native_password BY 'tabletide_it_password'",
      [],
      true,
    );
  } catch (error) {
    await container.stop();
    throw error;
  }
  const url = container.getConnectionUri();

  return {
    connection: mysqlConnectionFromUrl(url),
    rootConnection: {
      ...mysqlConnectionFromUrl(url),
      user: "root",
      password: "tabletide_it_root_password",
    },
    executeAdminQuery: async (sql) => {
      await container.executeQuery(sql, [], true);
    },
    url,
    stop: async () => {
      await container.stop();
    },
  };
}

export async function startClickHouseFixture(): Promise<ClickHouseFixture> {
  const externalUrl = process.env.TABLETIDE_IT_CLICKHOUSE_URL;
  if (externalUrl !== undefined && externalUrl !== "") {
    return {
      connection: clickHouseConnectionFromUrl(externalUrl),
      stop: async () => {},
    };
  }

  const container = await new ClickHouseContainer(CLICKHOUSE_IMAGE)
    .withDatabase(TEST_DATABASE)
    .withUsername("tabletide_it")
    .withPassword("tabletide_it_password")
    .start();

  return {
    connection: {
      engine: "clickhouse",
      host: container.getHost(),
      port: container.getHttpPort(),
      user: container.getUsername(),
      password: container.getPassword(),
      database: container.getDatabase(),
      tls: false,
      readOnly: false,
    },
    stop: async () => {
      await container.stop();
    },
  };
}

export async function configureTabletide(connection: ConnectionDetails, credentialDbUrl?: string): Promise<void> {
  const addresses = isIP(connection.host) === 0
    ? (await lookup(connection.host, { all: true, verbatim: true })).map(({ address }) => address)
    : [connection.host];
  if (addresses.length === 0) {
    throw new Error(`Could not resolve integration database host: ${connection.host}`);
  }

  process.env.TOKEN_SECRET = "integration-tests-only-secret-with-sufficient-length";
  process.env.CREDENTIAL_DB_URL = credentialDbUrl ?? "";
  process.env.ALLOWED_DB_NETWORKS = Array.from(new Set(addresses)).join(",");
  process.env.TOKEN_MAX_LIFETIME_SECONDS = "600";
  process.env.SESSION_TTL_SECONDS = "1800";
  process.env.MAX_ROWS = "1000";
  process.env.DB_CONNECT_TIMEOUT_MS = "5000";
  process.env.QUERY_TIMEOUT_MS = "10000";
  vi.resetModules();
}

export async function createConfiguredDriver(connection: ConnectionDetails) {
  const { createDatabaseDriver } = await import("../../lib/db");
  return createDatabaseDriver(connection);
}

export function uniqueTableName(): string {
  return `tabletide_it_${randomBytes(6).toString("hex")}`;
}