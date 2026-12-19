import { randomUUID, createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { z } from "zod";

const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd());

const databaseEngineSchema = z.enum(["mysql", "clickhouse"]);
const LANGUAGE_TAG_PATTERN = /^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*$/;
const targetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ref"),
    ref: z.string().min(1).max(128),
  }).strict(),
  z.object({
    kind: z.literal("inline"),
    engine: databaseEngineSchema,
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65_535),
    user: z.string().min(1).max(128),
    password: z.string().max(1_024),
    database: z.string().min(1).max(128).optional(),
    tls: z.boolean().optional(),
  }).strict(),
]);
const inputSchema = z.object({
  target: targetSchema,
  readOnly: z.boolean().optional(),
  locale: z.string().max(35).regex(LANGUAGE_TAG_PATTERN).optional(),
}).strict();
const payloadSchema = z.object({
  jti: z.string().min(16).max(128),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  readOnly: z.boolean().optional(),
  locale: z.string().max(35).regex(LANGUAGE_TAG_PATTERN).optional(),
  target: targetSchema,
}).strict().refine((value) => value.exp > value.iat);

function configInteger(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function encrypt(payload, secret) {
  const key = Buffer.from(hkdfSync(
    "sha256",
    Buffer.from(secret, "utf8"),
    Buffer.alloc(0),
    "tabletide/token/v1",
    32,
  ));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return `tt1.${Buffer.concat([iv, ciphertext, cipher.getAuthTag()]).toString("base64url")}`;
}

try {
  if (process.argv.length > 2) throw new Error("Pass the JSON target on standard input; no command-line arguments are accepted.");
  const secret = process.env.TOKEN_SECRET;
  if (!secret || secret.length < 32) throw new Error("TOKEN_SECRET must contain at least 32 characters.");

  const input = inputSchema.parse(JSON.parse(await readStdin()));
  const issuedAt = Math.floor(Date.now() / 1_000);
  const lifetime = configInteger("TOKEN_MAX_LIFETIME_SECONDS", 600, 30, 86_400);
  const payload = payloadSchema.parse({
    jti: randomUUID(),
    iat: issuedAt,
    exp: issuedAt + lifetime,
    ...input,
  });

  process.stdout.write(`${encrypt(payload, secret)}\n`);
} catch (error) {
  const message = error instanceof Error ? error.message : "Unable to mint token.";
  process.stderr.write(`mint-token: ${message}\n`);
  process.exitCode = 1;
}