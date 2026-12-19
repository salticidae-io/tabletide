import { createServer } from "node:http";
import { createCipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TOKEN_PURPOSE = "tabletide/token/v1";
const DEFAULT_TOKEN_LIFETIME_SECONDS = 600;
const MAX_TOKEN_LIFETIME_SECONDS = 86_400;

/**
 * @typedef {object} DemoConnection
 * @property {"inline"} kind
 * @property {"mysql" | "clickhouse"} engine
 * @property {string} host
 * @property {number} port
 * @property {string} user
 * @property {string} password
 * @property {string} database
 * @property {boolean} [tls]
 */

/**
 * @typedef {object} DemoTarget
 * @property {string} id
 * @property {string} label
 * @property {DemoConnection} connection
 */

/**
 * @typedef {object} DemoTokenPayload
 * @property {string} jti
 * @property {number} iat
 * @property {number} exp
 * @property {boolean} readOnly
 * @property {DemoConnection} target
 */

/**
 * @typedef {object} DemoPortalOptions
 * @property {string} secret
 * @property {string} appUrl
 * @property {ReadonlyArray<DemoTarget>} targets
 * @property {boolean} readOnly
 * @property {number} lifetimeSeconds
 */

/**
 * @param {DemoTokenPayload} payload
 * @param {string} secret
 */
export function mintDemoToken(payload, secret) {
  if (secret.length < 32) throw new Error("TOKEN_SECRET must contain at least 32 characters.");
  const key = Buffer.from(hkdfSync(
    "sha256",
    Buffer.from(secret, "utf8"),
    Buffer.alloc(0),
    TOKEN_PURPOSE,
    32,
  ));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return `tt1.${Buffer.concat([iv, ciphertext, cipher.getAuthTag()]).toString("base64url")}`;
}

function requiredValue(env, name) {
  const value = env[name];
  if (value === undefined || value.length === 0) throw new Error(`${name} is required when the corresponding demo host is set.`);
  return value;
}

function targetPort(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/u.test(raw)) throw new Error(`${name} must be an integer from 1 to 65535.`);
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${name} must be an integer from 1 to 65535.`);
  }
  return port;
}

function targetTls(env, name) {
  const raw = env[name];
  if (raw === undefined || raw === "") return undefined;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`${name} must be true or false.`);
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {DemoTarget[]}
 */
export function demoTargetsFromEnv(env = process.env) {
  /** @type {DemoTarget[]} */
  const targets = [];
  /** @type {Array<{prefix: string, id: "mysql" | "clickhouse", label: string, engine: "mysql" | "clickhouse", port: number}>} */
  const configs = [
    { prefix: "DEMO_MYSQL", id: "mysql", label: "MySQL", engine: "mysql", port: 3306 },
    { prefix: "DEMO_CLICKHOUSE", id: "clickhouse", label: "ClickHouse", engine: "clickhouse", port: 8123 },
  ];

  for (const config of configs) {
    const host = env[`${config.prefix}_HOST`];
    if (host === undefined || host.length === 0) continue;

    const database = requiredValue(env, `${config.prefix}_DATABASE`);
    const tls = targetTls(env, `${config.prefix}_TLS`);
    const password = env[`${config.prefix}_PASSWORD`];
    if (password === undefined) {
      throw new Error(`${config.prefix}_PASSWORD is required when the corresponding demo host is set.`);
    }
    /** @type {DemoConnection} */
    const connection = {
      kind: "inline",
      engine: config.engine,
      host,
      port: targetPort(env, `${config.prefix}_PORT`, config.port),
      user: requiredValue(env, `${config.prefix}_USER`),
      password,
      database,
      ...(tls === undefined ? {} : { tls }),
    };

    targets.push({
      id: config.id,
      label: `${config.label} · ${database}`,
      connection,
    });
  }

  return targets;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/gu, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case "\"": return "&quot;";
      case "'": return "&#39;";
      default: return character;
    }
  });
}

/** @param {import("node:http").ServerResponse} response */
function setSecurityHeaders(response, contentSecurityPolicy) {
  response.setHeader("Cache-Control", "no-store, private, max-age=0");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Content-Security-Policy", contentSecurityPolicy);
}

/**
 * @param {DemoPortalOptions} options
 * @returns {import("node:http").Server}
 */
export function createDemoPortal(options) {
  if (options.secret.length < 32) throw new Error("TOKEN_SECRET must contain at least 32 characters.");
  if (!Number.isInteger(options.lifetimeSeconds) || options.lifetimeSeconds < 30 || options.lifetimeSeconds > MAX_TOKEN_LIFETIME_SECONDS) {
    throw new Error(`Token lifetime must be an integer from 30 to ${MAX_TOKEN_LIFETIME_SECONDS} seconds.`);
  }

  const appUrl = new URL(options.appUrl);
  if ((appUrl.protocol !== "http:" && appUrl.protocol !== "https:") || appUrl.username || appUrl.password) {
    throw new Error("DEMO_APP_URL must be an HTTP(S) URL without embedded credentials.");
  }
  const appAction = `${options.appUrl.replace(/\/+$/u, "")}/auth`;
  const contentSecurityPolicy = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `form-action ${appUrl.origin}`,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

  return createServer((request, response) => {
    setSecurityHeaders(response, contentSecurityPolicy);
    const requestUrl = new URL(request.url ?? "/", "http://localhost");

    if (request.method !== "GET") {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }

    if (requestUrl.pathname === "/healthz") {
      response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("ok");
      return;
    }

    if (requestUrl.pathname !== "/") {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }

    const selectedId = requestUrl.searchParams.get("target");
    const selectedTarget = selectedId === null
      ? options.targets[0]
      : options.targets.find((candidate) => candidate.id === selectedId);
    if (selectedId !== null && selectedTarget === undefined) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Unknown demo database");
      return;
    }

    const targetLinks = options.targets.map((candidate) => {
      const current = candidate.id === selectedTarget?.id ? ' aria-current="page"' : "";
      return `<li><a href="/?target=${encodeURIComponent(candidate.id)}"${current}>${escapeHtml(candidate.label)}</a></li>`;
    }).join("");

    let tokenSection = "<p>No demo databases are configured.</p>";
    if (selectedTarget !== undefined) {
      const issuedAt = Math.floor(Date.now() / 1_000);
      const token = mintDemoToken({
        jti: randomUUID(),
        iat: issuedAt,
        exp: issuedAt + options.lifetimeSeconds,
        readOnly: options.readOnly,
        target: selectedTarget.connection,
      }, options.secret);
      tokenSection = `
        <h2>${escapeHtml(selectedTarget.label)}</h2>
        <p id="token-help">This single-use link expires in ${options.lifetimeSeconds} seconds. Keep it private.</p>
        <form method="get" action="${escapeHtml(appAction)}">
          <label for="auth-token">Authorization token</label>
          <textarea id="auth-token" name="token-preview" rows="4" readonly aria-describedby="token-help">${escapeHtml(token)}</textarea>
          <input type="hidden" name="token" value="${escapeHtml(token)}">
          <button type="submit">Open in tabletide</button>
        </form>`;
    }

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Tabletide demo</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0f172a; color: #f8fafc; }
    main { box-sizing: border-box; width: min(100% - 2rem, 42rem); padding: 2rem; border: 1px solid #475569; border-radius: 1rem; background: #1e293b; }
    a { color: #67e8f9; }
    nav ul { display: flex; flex-wrap: wrap; gap: 1rem; padding-left: 1.25rem; }
    label { display: block; margin: 1rem 0 0.5rem; font-weight: 600; }
    textarea { box-sizing: border-box; width: 100%; min-height: 7rem; padding: 0.75rem; border-radius: 0.5rem; font: 0.8rem ui-monospace, monospace; overflow-wrap: anywhere; }
    button { min-height: 2.75rem; margin-top: 1rem; padding: 0.5rem 1rem; border: 0; border-radius: 0.5rem; background: #06b6d4; color: #082f49; font: inherit; font-weight: 700; cursor: pointer; }
    :focus-visible { outline: 3px solid #facc15; outline-offset: 3px; }
  </style>
</head>
<body>
  <main>
    <h1>Tabletide demo</h1>
    <p>Explore a local database with sample data. This demo session is read-only.</p>
    ${options.targets.length > 1 ? `<nav aria-label="Demo databases"><h2>Choose a database</h2><ul>${targetLinks}</ul></nav>` : ""}
    ${tokenSection}
  </main>
</body>
</html>`;
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
  });
}

function configInteger(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/u.test(raw)) throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function startFromEnvironment() {
  const secret = process.env.TOKEN_SECRET;
  if (!secret || secret.length < 32) throw new Error("TOKEN_SECRET must contain at least 32 characters.");
  const server = createDemoPortal({
    secret,
    appUrl: process.env.DEMO_APP_URL ?? "http://localhost:3000",
    targets: demoTargetsFromEnv(),
    readOnly: true,
    lifetimeSeconds: configInteger("TOKEN_MAX_LIFETIME_SECONDS", DEFAULT_TOKEN_LIFETIME_SECONDS, 30, MAX_TOKEN_LIFETIME_SECONDS),
  });
  const port = configInteger("PORT", 3001, 1, 65_535);
  server.on("error", (error) => {
    process.stderr.write(`demo-portal: ${error.message}\n`);
    process.exitCode = 1;
  });
  server.listen(port, "0.0.0.0", () => {
    process.stdout.write(`Demo portal listening on port ${port}\n`);
  });
}

const entryPoint = process.argv[1];
if (entryPoint !== undefined && import.meta.url === pathToFileURL(resolve(entryPoint)).href) {
  try {
    startFromEnvironment();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to start demo portal.";
    process.stderr.write(`demo-portal: ${message}\n`);
    process.exitCode = 1;
  }
}