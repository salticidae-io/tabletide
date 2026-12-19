import type { ConnectionDetails, DatabaseDriver } from "./types";
import { ClickHouseDriver } from "./clickhouse";
import { MySqlDriver } from "./mysql";

export function createDatabaseDriver(connection: ConnectionDetails): DatabaseDriver {
  switch (connection.engine) {
    case "mysql":
      return new MySqlDriver(connection);
    case "clickhouse":
      return new ClickHouseDriver(connection);
    default: {
      const exhaustive: never = connection.engine;
      throw new Error(`Unsupported database engine: ${exhaustive}`);
    }
  }
}