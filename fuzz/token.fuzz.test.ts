import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { AppError } from "../lib/errors";
import { mintToken, verifyToken } from "../lib/token";
import { expectOnly, loadCorpus } from "./support";

const secret = "fuzz-suite-secret-with-at-least-thirty-two-characters";
const now = 1_800_000_000;
const inlineTargetArbitrary = fc.record({
  kind: fc.constant("inline" as const),
  engine: fc.constantFrom("mysql" as const, "clickhouse" as const),
  host: fc.string({ minLength: 1, maxLength: 64 }),
  port: fc.integer({ min: 1, max: 65_535 }),
  user: fc.string({ minLength: 1, maxLength: 64 }),
  password: fc.string({ maxLength: 128 }),
  database: fc.option(fc.string({ minLength: 1, maxLength: 64 }), { nil: null }),
  tls: fc.boolean(),
}).map(({ database, ...target }) => database === null ? target : { ...target, database });
const localeHintArbitrary = fc.tuple(
  fc.constantFrom("en", "es", "pt", "fr", "zh"),
  fc.option(fc.constantFrom("US", "MX", "BR", "CA", "Hant", "Latn"), { nil: null }),
).map(([language, region]) => region === null ? language : `${language}-${region}`);
const tokenPayloadArbitrary = fc.record({
  jti: fc.string({ minLength: 16, maxLength: 64 }),
  iat: fc.constant(now),
  exp: fc.constant(now + 60),
  readOnly: fc.boolean(),
  locale: fc.option(localeHintArbitrary, { nil: null }),
  target: fc.oneof(
    fc.record({ kind: fc.constant("ref" as const), ref: fc.string({ minLength: 1, maxLength: 64 }) }),
    inlineTargetArbitrary,
  ),
}).map(({ locale, ...payload }) => locale === null ? payload : { ...payload, locale });

describe("token fuzz properties", () => {
  it("round-trips generated valid payloads and rejects an authenticated-byte mutation", () => {
    fc.assert(fc.property(tokenPayloadArbitrary, (payload) => {
      const token = mintToken(payload, secret);
      expect(verifyToken(token, secret, { now, maxLifetimeSeconds: 600 })).toEqual(payload);

      const packed = Buffer.from(token.slice(4), "base64url");
      packed[12] = (packed[12] ?? 0) ^ 1;
      const tampered = `tt1.${packed.toString("base64url")}`;
      const outcome = expectOnly(() => verifyToken(tampered, secret, { now }), ["INVALID_TOKEN"]);
      expect(outcome.ok).toBe(false);
    }));
  });

  it("accepts only documented token errors for arbitrary and corpus inputs", () => {
    const inputs = [...loadCorpus("token"), ...loadCorpus("token-mutation")];
    for (const token of inputs) {
      const outcome = expectOnly(() => verifyToken(token, secret, { now }), ["INVALID_TOKEN"]);
      if (!outcome.ok) expect(outcome.error).toBeInstanceOf(AppError);
    }
    fc.assert(fc.property(fc.string({ maxLength: 2_048 }), (token) => {
      const outcome = expectOnly(() => verifyToken(token, secret, { now }), ["INVALID_TOKEN"]);
      if (!outcome.ok) expect(outcome.error.code).toBe("INVALID_TOKEN");
    }));
  });
});