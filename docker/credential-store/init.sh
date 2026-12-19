#!/bin/sh

require_url_safe_secret() {
  case "$1" in
    ''|*[!A-Za-z0-9_-]*)
      printf '%s must be a non-empty URL-safe secret containing only letters, numbers, _ or -.\n' "$2" >&2
      exit 1
      ;;
  esac
}

require_url_safe_secret "$CREDENTIAL_DB_PASSWORD" CREDENTIAL_DB_PASSWORD
require_url_safe_secret "$DEMO_MYSQL_PASSWORD" DEMO_MYSQL_PASSWORD
require_url_safe_secret "$DEMO_CLICKHOUSE_PASSWORD" DEMO_CLICKHOUSE_PASSWORD

MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --user=root "$MYSQL_DATABASE" <<SQL
CREATE TABLE tabletide_credentials (
  id            VARCHAR(128) NOT NULL PRIMARY KEY,
  engine        ENUM('mysql', 'clickhouse') NOT NULL,
  host          VARCHAR(253) NOT NULL,
  port          SMALLINT UNSIGNED NOT NULL,
  username      VARCHAR(128) NOT NULL,
  password      VARCHAR(1024) NOT NULL,
  database_name VARCHAR(128) NULL,
  tls           BOOLEAN NOT NULL DEFAULT FALSE
) ENGINE=InnoDB;

CREATE TABLE tabletide_used_tokens (
  jti        VARCHAR(128) NOT NULL PRIMARY KEY,
  expires_at DATETIME(3) NOT NULL,
  KEY tabletide_used_tokens_expires_at (expires_at)
) ENGINE=InnoDB;

CREATE TABLE tabletide_audit_log (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  token_id      VARCHAR(128) NOT NULL,
  target        VARCHAR(4096) NOT NULL,
  action        VARCHAR(32) NOT NULL,
  database_name VARCHAR(128) NULL,
  table_name    VARCHAR(128) NULL,
  statement     MEDIUMTEXT NOT NULL,
  details       JSON NOT NULL,
  status        ENUM('started', 'success', 'error') NOT NULL,
  affected_rows BIGINT NULL,
  duration_ms   INT UNSIGNED NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE USER 'tabletide'@'%' IDENTIFIED BY '${CREDENTIAL_DB_PASSWORD}';
GRANT SELECT ON tabletide.tabletide_credentials TO 'tabletide'@'%';
GRANT INSERT ON tabletide.tabletide_used_tokens TO 'tabletide'@'%';
GRANT INSERT, UPDATE ON tabletide.tabletide_audit_log TO 'tabletide'@'%';
GRANT SELECT (id) ON tabletide.tabletide_audit_log TO 'tabletide'@'%';

INSERT INTO tabletide_credentials (id, engine, host, port, username, password, database_name, tls)
VALUES
  ('demo-mysql', 'mysql', 'demo-mysql', 3306, 'tabletide_demo', '${DEMO_MYSQL_PASSWORD}', 'demo', FALSE),
  ('demo-clickhouse', 'clickhouse', 'demo-clickhouse', 8123, 'tabletide_demo', '${DEMO_CLICKHOUSE_PASSWORD}', 'demo', FALSE);
SQL