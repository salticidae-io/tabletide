import { z } from "zod";
import { decrypt, encrypt } from "./crypto";
import { connectionDetailsSchema, type ConnectionDetails } from "./db/types";

const sessionSchema = z.object({
  expiresAt: z.number().int().positive(),
  tokenId: z.string().min(1).max(128).optional(),
  connection: connectionDetailsSchema,
}).strict();

export type SessionData = {
  readonly expiresAt: number;
  readonly tokenId?: string;
  readonly connection: ConnectionDetails;
};

const SESSION_PREFIX = "s1.";
const SESSION_PURPOSE = "tabletide/session/v1";

export function encodeSession(session: SessionData, secret: string): string {
  const validSession = sessionSchema.parse(session);
  return `${SESSION_PREFIX}${encrypt(JSON.stringify(validSession), secret, SESSION_PURPOSE)}`;
}

export function decodeSession(value: string, secret: string, now = Math.floor(Date.now() / 1_000)): SessionData | null {
  try {
    if (!value.startsWith(SESSION_PREFIX) || value.length > 8_192) return null;
    const plaintext = decrypt(value.slice(SESSION_PREFIX.length), secret, SESSION_PURPOSE);
    const session = sessionSchema.parse(JSON.parse(plaintext) as unknown);
    return session.expiresAt > now ? session : null;
  } catch {
    return null;
  }
}