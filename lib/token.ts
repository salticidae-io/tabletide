import { z } from "zod";
import { decrypt, encrypt } from "./crypto";
import { AppError } from "./errors";
import { databaseEngineSchema } from "./db/types";
import { LANGUAGE_TAG_PATTERN } from "./i18n/config";

const inlineTargetSchema = z.object({
  kind: z.literal("inline"),
  engine: databaseEngineSchema,
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65_535),
  user: z.string().min(1).max(128),
  password: z.string().max(1_024),
  database: z.string().min(1).max(128).optional(),
  tls: z.boolean().optional(),
}).strict();

const referenceTargetSchema = z.object({
  kind: z.literal("ref"),
  ref: z.string().min(1).max(128),
}).strict();

export const tokenPayloadSchema = z.object({
  jti: z.string().min(16).max(128),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  readOnly: z.boolean().optional(),
  locale: z.string().max(35).regex(LANGUAGE_TAG_PATTERN).optional(),
  target: z.discriminatedUnion("kind", [referenceTargetSchema, inlineTargetSchema]),
}).strict().refine((value) => value.exp > value.iat, "Token expiry must be after issue time");

export type TokenPayload = z.infer<typeof tokenPayloadSchema>;

const TOKEN_PREFIX = "tt1.";
const TOKEN_PURPOSE = "tabletide/token/v1";

export function mintToken(payload: unknown, secret: string): string {
  const validPayload = tokenPayloadSchema.parse(payload);
  const encrypted = encrypt(JSON.stringify(validPayload), secret, TOKEN_PURPOSE);
  return `${TOKEN_PREFIX}${encrypted}`;
}

export function verifyToken(
  token: string,
  secret: string,
  options: { readonly now?: number; readonly maxLifetimeSeconds?: number } = {},
): TokenPayload {
  const now = options.now ?? Math.floor(Date.now() / 1_000);
  const maxLifetimeSeconds = options.maxLifetimeSeconds ?? 600;

  try {
    if (!token.startsWith(TOKEN_PREFIX) || token.length > 8_192) throw new Error("Invalid token");
    const plaintext = decrypt(token.slice(TOKEN_PREFIX.length), secret, TOKEN_PURPOSE);
    const payload = tokenPayloadSchema.parse(JSON.parse(plaintext) as unknown);
    if (
      payload.exp <= now
      || payload.iat > now + 60
      || payload.exp - payload.iat > maxLifetimeSeconds
    ) {
      throw new Error("Expired or invalid token");
    }
    return payload;
  } catch (error) {
    throw new AppError(401, "INVALID_TOKEN", "Invalid or expired authentication token.", { cause: error });
  }
}