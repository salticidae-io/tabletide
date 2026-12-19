import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function deriveKey(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), Buffer.alloc(0), purpose, 32));
}

export function encrypt(plaintext: string, secret: string, purpose: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret, purpose), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const packed = Buffer.concat([iv, ciphertext, cipher.getAuthTag()]);
  return packed.toString("base64url");
}

export function decrypt(encoded: string, secret: string, purpose: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error("Invalid encrypted data");

  const packed = Buffer.from(encoded, "base64url");
  if (packed.toString("base64url") !== encoded || packed.length < IV_LENGTH + TAG_LENGTH) {
    throw new Error("Invalid encrypted data");
  }

  const iv = packed.subarray(0, IV_LENGTH);
  const tag = packed.subarray(packed.length - TAG_LENGTH);
  const ciphertext = packed.subarray(IV_LENGTH, packed.length - TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(secret, purpose), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}