import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { decrypt, encrypt } from "../lib/crypto";
import { decodeSession, encodeSession, type SessionData } from "../lib/session";
import { loadCorpus } from "./support";

const secret = "fuzz-suite-secret-with-at-least-thirty-two-characters";
const connection = {
  engine: "mysql" as const,
  host: "127.0.0.1",
  port: 3306,
  user: "fuzzer",
  password: "not-a-real-password",
  tls: false,
  readOnly: true,
};

describe("session and crypto fuzz properties", () => {
  it("decodes arbitrary and corpus cookie values without escaping its nullable result contract", () => {
    const values = [...loadCorpus("session"), ...loadCorpus("session-mutation")];
    for (const value of values) expect(decodeSession(value, secret, 100)).toBeNull();
    fc.assert(fc.property(fc.string({ maxLength: 2_048 }), (value) => {
      const decoded = decodeSession(value, secret, 100);
      expect(decoded === null || (decoded.expiresAt > 100 && decoded.connection.engine === "mysql")).toBe(true);
    }));
  });

  it("round-trips and rejects tampered session ciphertext", () => {
    const sessions = fc.record({
      expiresAt: fc.integer({ min: 101, max: 1_000_000 }),
      tokenId: fc.option(fc.string({ minLength: 1, maxLength: 128 }), { nil: undefined }),
    });
    fc.assert(fc.property(sessions, ({ expiresAt, tokenId }) => {
      const session: SessionData = { expiresAt, ...(tokenId === undefined ? {} : { tokenId }), connection };
      const encoded = encodeSession(session, secret);
      expect(decodeSession(encoded, secret, 100)).toEqual(session);

      const packed = Buffer.from(encoded.slice(3), "base64url");
      packed[12] = (packed[12] ?? 0) ^ 1;
      expect(decodeSession(`s1.${packed.toString("base64url")}`, secret, 100)).toBeNull();
    }));
  });

  it("limits raw decryption failures to ordinary Error subclasses", () => {
    fc.assert(fc.property(fc.string({ maxLength: 512 }), (encoded) => {
      try {
        decrypt(encoded, secret, "tabletide/fuzz");
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }));
  });

  it("round-trips encrypted arbitrary UTF-8 plaintext", () => {
    fc.assert(fc.property(fc.string({ maxLength: 512 }), (plaintext) => {
      expect(decrypt(encrypt(plaintext, secret, "tabletide/fuzz"), secret, "tabletide/fuzz")).toBe(plaintext);
    }));
  });
});