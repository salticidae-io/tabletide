import { createConnection, type Connection, type ConnectionOptions } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  configureTabletide,
  startMySqlFixture,
  uniqueTableName,
  type MySqlFixture,
} from "./helpers";

let fixture: MySqlFixture | undefined;
let credentialId = "";
let tokenId = "";
let tablesReady = false;
let closeCredentialPool: (() => Promise<void>) | undefined;

function currentFixture(): MySqlFixture {
  if (fixture === undefined) throw new Error("Credential-store integration fixture was not initialized.");
  return fixture;
}

function databaseName(): string {
  const database = currentFixture().connection.database;
  if (database === undefined) throw new Error("The MySQL integration URL must include a database.");
  return database;
}

async function withMySqlConnection<T>(callback: (connection: Connection) => Promise<T>): Promise<T> {
  const { connection: details } = currentFixture();
  const options: ConnectionOptions = {
    host: details.host,
    port: details.port,
    user: details.user,
    password: details.password,
    database: databaseName(),
    connectTimeout: 5_000,
    multipleStatements: false,
    ...(details.tls ? { ssl: { rejectUnauthorized: true } } : {}),
  };
  const connection = await createConnection(options);
  try {
    return await callback(connection);
  } finally {
    await connection.end();
  }
}

describe("MySQL credential and replay stores integration", () => {
  beforeAll(async () => {
    fixture = await startMySqlFixture();
    await configureTabletide(currentFixture().connection, currentFixture().url);
    credentialId = uniqueTableName();
    tokenId = uniqueTableName();

    await withMySqlConnection(async (connection) => {
      await connection.query(`
        CREATE TABLE IF NOT EXISTS tabletide_credentials (
          id VARCHAR(128) NOT NULL PRIMARY KEY,
          engine ENUM('mysql', 'clickhouse') NOT NULL,
          host VARCHAR(253) NOT NULL,
          port SMALLINT UNSIGNED NOT NULL,
          username VARCHAR(128) NOT NULL,
          password VARCHAR(1024) NOT NULL,
          database_name VARCHAR(128) NULL,
          tls BOOLEAN NOT NULL DEFAULT FALSE
        ) ENGINE=InnoDB
      `);
      await connection.query(`
        CREATE TABLE IF NOT EXISTS tabletide_used_tokens (
          jti VARCHAR(128) NOT NULL PRIMARY KEY,
          expires_at DATETIME(3) NOT NULL,
          KEY tabletide_used_tokens_expires_at (expires_at)
        ) ENGINE=InnoDB
      `);
      await connection.query(`
        CREATE TABLE IF NOT EXISTS tabletide_audit_log (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
          token_id VARCHAR(128) NOT NULL,
          target VARCHAR(4096) NOT NULL,
          action VARCHAR(32) NOT NULL,
          database_name VARCHAR(128) NULL,
          table_name VARCHAR(128) NULL,
          statement MEDIUMTEXT NOT NULL,
          details JSON NOT NULL,
          status ENUM('started', 'success', 'error') NOT NULL,
          affected_rows BIGINT NULL,
          duration_ms INT UNSIGNED NULL,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
      `);
      tablesReady = true;
      await connection.execute(
        `INSERT INTO tabletide_credentials (id, engine, host, port, username, password, database_name, tls)
         VALUES (?, 'clickhouse', 'db.example.test', 8123, 'integration-user', 'integration-password', NULL, TRUE)`,
        [credentialId],
      );
    });

    const { getCredentialPool } = await import("../../lib/credentialStore");
    closeCredentialPool = () => getCredentialPool().end();
  });

  afterAll(async () => {
    if (fixture !== undefined) {
      try {
        if (tablesReady) {
          await withMySqlConnection(async (connection) => {
            if (credentialId !== "") {
              await connection.execute("DELETE FROM tabletide_credentials WHERE id = ?", [credentialId]);
            }
            if (tokenId !== "") {
              await connection.execute("DELETE FROM tabletide_used_tokens WHERE jti = ?", [tokenId]);
            }
          });
        }
      } finally {
        try {
          if (closeCredentialPool !== undefined) await closeCredentialPool();
        } finally {
          await fixture.stop();
        }
      }
    }
  });

  it("loads stored connection details and returns null for an unknown credential", async () => {
    const { getStoredCredential } = await import("../../lib/credentialStore");

    await expect(getStoredCredential(credentialId)).resolves.toEqual({
      engine: "clickhouse",
      host: "db.example.test",
      port: 8123,
      user: "integration-user",
      password: "integration-password",
      tls: true,
    });
    await expect(getStoredCredential(`${credentialId}-missing`)).resolves.toBeNull();
  });

  it("atomically consumes a token ID only once", async () => {
    const { MySqlTokenStore } = await import("../../lib/tokenStore");
    const store = new MySqlTokenStore();
    const expiresAt = Math.floor(Date.now() / 1_000) + 3_600;

    await expect(store.consume(tokenId, expiresAt)).resolves.toBe(true);
    await expect(store.consume(tokenId, expiresAt)).resolves.toBe(false);
  });

  it("writes and finalizes an audited action in MySQL", async () => {
    const { withAudit } = await import("../../lib/audit");
    const auditToken = uniqueTableName();
    await withAudit({
      tokenId: auditToken,
      target: "mysql://integration-user@127.0.0.1:3306/test",
      action: "row_insert",
      database: databaseName(),
      table: "events",
      statement: "INSERT INTO events (id) VALUES (?)",
      details: { columns: ["id"] },
    }, async () => ({ affectedRows: 2 }));
    const [rows] = await withMySqlConnection(async (connection) => connection.execute(
      "SELECT token_id, action, status, affected_rows, details FROM tabletide_audit_log WHERE token_id = ?",
      [auditToken],
    ));

    expect(rows).toMatchObject([{ token_id: auditToken, action: "row_insert", status: "success", affected_rows: 2 }]);
  });
});