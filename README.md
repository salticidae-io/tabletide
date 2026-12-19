tabletide is a web-based database manager for MySQL and ClickHouse. Access is granted through encrypted, single-use tokens; each session is restricted by a server-side database-host IP allow-list.

## Requirements and setup

- Node.js 20.9 or newer and npm.
- A strong `TOKEN_SECRET` (at least 32 characters) and a non-empty `ALLOWED_DB_NETWORKS` list containing the remote database addresses or CIDRs.
- Optionally, a separate MySQL credential-store database. Without it, inline credentials work and token replay protection is process-local (one app instance only).

Copy `.env.example` to `.env.local`, generate a secret, and set the allow-list to the exact database networks that this app may reach. Then start the app:

```bash
cp .env.example .env.local
openssl rand -base64 32
npm run dev
```

Open `http://localhost:3000`. The home page requires a valid session; open a newly minted access link to authenticate.

## Quick local demo

Start tabletide, a demo portal, and seeded MySQL and ClickHouse databases without creating an `.env` file:

```bash
docker compose -f compose.demo.yaml up --build -d
```

Open `http://localhost:3001`. Choose MySQL or ClickHouse, then select **Open in tabletide** to sign in with a freshly minted, read-only, single-use token. Both demo databases contain a `demo.events` table with sample rows. The app and portal are published only on loopback. The target network is internal, and tabletide's IP allow-list is pinned to the two demo database containers (`172.30.20.10` and `172.30.20.11`), so the demo cannot connect to other hosts on that network or use it for outbound access.

This stack uses known demo-only password defaults and is for local evaluation, not deployment. If you change `TABLETIDE_PORT`, also set `DEMO_APP_URL` to the matching browser URL (for example, `TABLETIDE_PORT=3100 DEMO_APP_URL=http://localhost:3100`). To stop and remove the demo containers and their database data:

```bash
docker compose -f compose.demo.yaml down -v
```

## Docker Compose

The Compose setup runs tabletide as a non-root production standalone container and a private MySQL credential store. The optional `demo` profile adds isolated MySQL and ClickHouse targets; they are not published on host ports. Compose enables MySQL RSA public-key retrieval only for the app-to-credential-store connection on its private network; use TLS or a trusted server key for credential databases on other networks.

Copy the example environment file and replace the `TOKEN_SECRET` placeholder and each database-password placeholder with a separate secret. Use URL-safe hex strings for the database passwords because the credential-store URL and initialization SQL consume them:

```bash
cp .env.example .env
openssl rand -hex 32  # Repeat separately for TOKEN_SECRET and each password.
docker compose up --build -d
```

The default Compose allow-list is only `172.29.10.0/24`, the demo-target subnet. Set `ALLOWED_DB_NETWORKS` in `.env` to the exact IPs/CIDRs of your real targets when using tabletide outside the demo profile. Do not use a broad private or public range just to make a connection work. To start the sample databases as well:

```bash
docker compose --profile demo up --build -d
```

Create a fresh, read-only demo access link from inside the app container (choose `demo-mysql` or `demo-clickhouse`). The link below uses the default port `3000`; use your configured `TABLETIDE_PORT` if you changed it:

```bash
TOKEN=$(printf '%s' '{"target":{"kind":"ref","ref":"demo-mysql"},"readOnly":true}' \
  | docker compose exec -T app node scripts/mint-token.mjs)
printf 'http://localhost:3000/auth?token=%s\n' "$TOKEN"
```

Open the printed link in a browser. Tokens are single-use; mint a new link for each sign-in. The credential-store initialization creates `demo-mysql` and `demo-clickhouse` references, but they only connect while the `demo` profile is running. `docker compose down` keeps the credential-store volume; `docker compose down -v` deletes it and all stored credentials, replay records, and audit entries. The initialization script runs only when that volume is first created.

For deployment, supply secrets from a secret manager rather than a checked-in `.env`, set `ALLOWED_DB_NETWORKS` to the narrow target ranges, and put the app behind an HTTPS reverse proxy. Production cookies are marked `Secure`; plain HTTP should only be used for local testing, where browsers permit secure cookies on `localhost`. The app needs both the private credential-store network and the target network; only the app port is published. The demo MySQL service enables the deprecated `mysql_native_password` plugin solely for a simple local demo connection; do not reuse that setting for production database accounts.

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `TOKEN_SECRET` | Yes | High-entropy secret used to encrypt tokens and session cookies. Keep it private and stable while tokens/sessions are valid. |
| `ALLOWED_DB_NETWORKS` | Yes | Comma-separated IPs/CIDRs (IPv4 or IPv6). An empty list denies all target connections. Every DNS result must be allowed. |
| `CREDENTIAL_DB_URL` | No | `mysql://user:password@host:3306/database` for the credential store, persistent token replay records, and audit log. Append `?allowPublicKeyRetrieval=true` only on a trusted network if the server requires MySQL RSA key retrieval; prefer TLS or a trusted public key otherwise. |
| `TOKEN_MAX_LIFETIME_SECONDS` | No | Maximum token lifetime; defaults to `600` (10 minutes), accepted range `30`–`86400`. |
| `SESSION_TTL_SECONDS` | No | Session lifetime; defaults to `1800` (30 minutes), accepted range `60`–`86400`. |
| `MAX_ROWS` | No | Maximum rows returned to the browser; defaults to `1000`, accepted range `1`–`10000`. |
| `EXPORT_TIMEOUT_MS` | No | Maximum duration for a SQL dump query; defaults to `600000` (10 minutes), accepted range `250`–`3600000` (1 hour). |
| `DB_CONNECT_TIMEOUT_MS` | No | Target MySQL connection timeout; defaults to `5000`. |
| `QUERY_TIMEOUT_MS` | No | Target database query/request timeout; defaults to `30000`. |

The app validates environment variables when first needed. Do not use wildcard/public ranges in `ALLOWED_DB_NETWORKS` unless those destinations are intentionally accessible.

## Credential store and token replay schema

When `CREDENTIAL_DB_URL` is configured, apply these tables to that MySQL database. The MySQL account used by tabletide needs `SELECT` on `tabletide_credentials`, `INSERT` on `tabletide_used_tokens` (plus `DELETE` if you schedule expiry cleanup), `INSERT`/`UPDATE` on `tabletide_audit_log`, and `SELECT` on its `id` column to finalize audit rows by primary key.

```sql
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
```

Credential records contain target database passwords, so restrict database and operator access accordingly. Periodically remove expired replay records, for example:

```sql
DELETE FROM tabletide_used_tokens WHERE expires_at < UTC_TIMESTAMP(3);
```

Without `CREDENTIAL_DB_URL`, reference targets cannot be resolved and the in-memory replay store only prevents reuse within one running process. Use a single application instance in that mode.

## Minting single-use links

The token payload is encrypted using AES-256-GCM with a key derived from `TOKEN_SECRET`. It has a `tt1.` prefix and is not readable without the secret. Send a target description on standard input to `npm run mint-token`; the script adds a random token ID and configured issue/expiry times, then prints the token:

```bash
printf '%s\n' '{"target":{"kind":"ref","ref":"reporting-db"},"readOnly":true}' | npm run mint-token
```

Inline credentials use an `inline` target and are encrypted into the token:

```json
{
  "target": {
    "kind": "inline",
    "engine": "mysql",
    "host": "mysql.internal.example",
    "port": 3306,
    "user": "tabletide_reader",
    "password": "replace-with-a-database-password",
    "database": "reports",
    "tls": true
  },
  "readOnly": true
}
```

For ClickHouse use `"engine":"clickhouse"` and the HTTP(S) port (commonly `8123` or `8443`). A `ref` target contains only the credential row ID; the credentials are fetched from `tabletide_credentials`. Tokens are single-use, have a short expiry, and default to read-only sessions. `readOnly:false` permits writes only when the target account itself has write privileges.

An optional top-level `locale` hint (for example `"locale":"es-MX"`) selects the interface language when the link is opened. Supported tags map to the available locales (`es`/`es-MX` to Spanish, `pt`/`pt-BR` to Brazilian Portuguese, and `en` tags to English). A supported token hint replaces the browser's saved language cookie for one year; an unsupported but well-formed tag is ignored, leaving the usual cookie, then `Accept-Language`, then English selection in effect.

Treat the printed token as a secret. It appears in the authentication URL query and may be exposed by reverse-proxy/access logs; redact token queries from logs and only send links over HTTPS. The auth response sets `Referrer-Policy: no-referrer` and immediately redirects away from the token URL.

## Network and session security

- `ALLOWED_DB_NETWORKS` is checked on every target connection. Hostnames are resolved with all IPv4/IPv6 answers checked; a mixed allowed/disallowed response is denied.
- Connections use the validated IP address to avoid DNS rebinding. ClickHouse HTTPS retains the original hostname for certificate verification/SNI while pinning the socket lookup to the checked address.
- The session cookie is encrypted, `HttpOnly`, `SameSite=Strict`, path-wide, and `Secure` in production. Cookie-authenticated POST requests require JSON content type and a same-origin `Origin` header.
- When deployed behind a reverse proxy, configure it to overwrite `X-Forwarded-Host` and `X-Forwarded-Proto` with the public request host and scheme.
- Use a persistent credential/replay database for multiple app instances. The in-memory replay store is intentionally single-process only.

## Browsing, structure, exports, and query history

Selecting a table opens a paginated row browser and a structure view. Browse results can be sorted by a column and filtered with equality/inequality, comparison, `LIKE`/`NOT LIKE`, and null checks. Column names are checked against live table metadata and quoted by the server; filter values are bound parameters. The page size is at most 50 rows and never exceeds `MAX_ROWS`.

The structure view reports columns, nullability, defaults, keys/indexes, engine, estimated row count and size, comments, and the engine's create-table statement. Row estimates and size information are database metadata and can be approximate or unavailable.

Use the CSV, JSON, or SQL INSERT download controls to export the currently loaded rows only: the current browser page, or the capped result of the SQL editor. SQL INSERT downloads let you choose the destination table name; review that target before executing the exported file.

Use **Download table SQL dump** in the selected table panel or **Download database SQL dump** after selecting a database to download a mysqldump-style `.sql` file. Choose **Structure and data**, **Structure only**, or **Data only**. Dumps are streamed by the server, so they are not capped by `MAX_ROWS`; they work in read-only sessions and are recorded as `export` audit actions. MySQL exports use a consistent snapshot for transactional tables and normalize timestamps to UTC. ClickHouse exports stream `MergeTree`-family, `Memory`, and `Log`-family table data; materialized, alias, and ephemeral columns are left out of insert statements, and unsupported table engines produce an error rather than a silently incomplete data dump. Views are included after table definitions when structure is requested, with MySQL view definers removed. The download can be large; `EXPORT_TIMEOUT_MS` limits individual database requests, and a client disconnect closes the active stream.

Recent and named saved queries are kept in this browser's `localStorage`, scoped to the current engine/user/host/port/database identity. Tabletide does not send this history to the server. Query text can contain sensitive data, so avoid saving secrets in SQL statements and clear browser storage on shared devices.

## SQL scripts, editor, and appearance

The SQL editor uses CodeMirror with MySQL or ClickHouse-oriented syntax highlighting and schema completion for the selected database and table. Press `Ctrl+Enter` (or `Cmd+Enter` on macOS) to run the editor contents; the editor's `Tab` key moves focus to the next control.

Scripts may contain up to 50 semicolon-separated statements. Each statement produces its own result or error, and execution stops at the first SQL error. Script splitting handles single/double-quoted strings, backtick identifiers, doubled quote delimiters, backslash escapes, and SQL comments; MySQL `DELIMITER` directives and stored-procedure body parsing are not supported. In writable sessions, statements share a connection so session settings persist. In read-only sessions, each statement gets a fresh read-only transaction connection so transaction control cannot carry write permission into a later statement.

Use **Explain** to run `EXPLAIN` for one statement. It rejects multiple statements and statements already starting with `EXPLAIN`, `ANALYZE`, `DESCRIBE`, or `DESC`. The theme toggle switches between dark and light appearance and stores the preference in this browser's `localStorage`; otherwise, the initial theme follows the device preference.

## Writable sessions: auditing, rows, imports, and DDL

Read-only sessions display a `Read-only` badge and do not show write controls. The server independently rejects row mutations, imports, and DDL execution for read-only sessions. Writable sessions can insert rows in tables without a primary key; editing and deleting require every primary-key value and only affect that key. ClickHouse may not enforce primary-key uniqueness, so tabletide checks for exactly one matching row before update/delete; a concurrent change can still race with that check. ClickHouse `Memory`/`Log` family tables do not support all mutation operations, and the engine error is returned without pretending the edit succeeded.

The Import tab accepts CSV files up to 5 MB and 50,000 data rows, with a header that must match existing columns. Empty fields can optionally become `NULL`. MySQL imports are batched in one transaction; ClickHouse imports are batched but are not atomic. SQL imports accept up to 1,000 statements and stop at the first SQL error. Do not upload untrusted SQL unless the target account's privileges are appropriately restricted.

The Design tab creates tables, adds or drops columns and indexes, and drops tables only after an explicit confirmation. It always previews the generated SQL before execution; identifiers are quoted, column types pass a restrictive syntax check, and altered objects are checked against live metadata. ClickHouse create-table forms support MergeTree-family, Memory, and Log-family engines; MergeTree-family tables require an `ORDER BY` key.

Every query, explain, row mutation, import, DDL preview/execution, and SQL dump is audited before the database operation begins. If `CREDENTIAL_DB_URL` is configured, `tabletide_audit_log` is the persistent sink and must exist; a failed audit insert blocks the operation. Without it, structured JSON lines are written to stdout, which is not durable unless the deployment captures those logs. Audit records include the token ID, target without its password, action, database/table, status, duration, and affected-row count. SQL statements and row values can contain sensitive data; audit statement text is capped at 64 KiB, but may still contain literals, so protect audit storage and logs accordingly.

## Development checks

```bash
npm test
npm run test:integration
npx playwright install chromium
npm run test:e2e
npm run typecheck
npm run lint
npm run build
```

## Languages

The interface is available in English, Spanish, and Brazilian Portuguese. When a token has a supported `locale` hint, it overrides the saved preference once when the link is opened. Otherwise tabletide chooses the language from the `tabletide-locale` cookie first, then the browser's `Accept-Language` preferences, and falls back to English. Use the language selector on the sign-in-required screen or in the workspace header; the choice is stored in that browser for one year. Spanish regional tags (such as `es-MX`) map to Spanish, and Portuguese tags map to Brazilian Portuguese.

To add a language, add its locale to `lib/i18n/config.ts`, create a matching dictionary in `lib/i18n/dictionaries/`, register it in `lib/i18n/index.ts`, and update the locale tests.

`npm test` runs the unit, component, and quick fuzz/property suites. `npm run test:integration` runs the MySQL and ClickHouse suites against Testcontainers images (`mysql:8.4` and `clickhouse/clickhouse-server:24.8`); a Docker-compatible container runtime is required. The integration suites also accept existing test databases through `TABLETIDE_IT_MYSQL_URL` (`mysql://user:password@host:3306/database`) and `TABLETIDE_IT_CLICKHOUSE_URL` (`http://user:password@host:8123/database` or `https://...`). When either URL is set, that service is used instead of starting its container.

For Podman environments where Ryuk cannot start, run `TESTCONTAINERS_RYUK_DISABLED=true npm run test:integration`; the suites stop their containers during teardown.

The MySQL integration account must be able to create and drop tables and insert, select, and delete rows in its selected database. The ClickHouse integration account must be able to create and drop tables and insert and select rows in its selected database. Use disposable databases for external services; tests create temporary tables and credential-store tables, and clean up their own records. Integration setup resolves the configured test host and constructs an exact IP allow-list for the run.

`npm run test:e2e` builds and starts a production Next.js server on port `3100`, then runs Playwright accessibility checks in desktop and Pixel 7 Chromium projects. The tests mock database API responses and mint single-use inline tokens, so no database service is needed. Install the Chromium browser once with `npx playwright install chromium` before the first run; reports and test artifacts are written to ignored directories.

## Fuzz and property tests

`npm test` includes a fast-check property suite for token/session decoding, SQL and CSV parsing, DDL and SQL serialization, query history, input validators, allow-list CIDRs, HTTP boundaries, and JSON API routes. Run only these properties with `npm run test:fuzz`; run 20,000 generated cases per property with `npm run fuzz`, or time-box each property with `npm run fuzz:long`.

Runs use the committed `fuzz/corpus/<target>/` seed files and are reproducible. To replay a minimized finding, set `FUZZ_SEED` and `FUZZ_PATH` from the failure and run the affected file, for example `FUZZ_SEED=123456 FUZZ_PATH='0:1' npx vitest run --config vitest.config.mts --project fuzz fuzz/token.fuzz.test.ts`. Override the normal 100 cases with `FUZZ_RUNS`; keep minimized findings as corpus inputs and add a named regression in `fuzz/regressions.test.ts`. These are deterministic property-based tests rather than coverage-guided fuzzing; they need no database or container runtime.

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
