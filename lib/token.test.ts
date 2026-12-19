import { describe, expect, it } from "vitest";
import { mintToken, verifyToken } from "./token";

const secret = "this-is-a-test-secret-with-enough-entropy";
const payload = {
  jti: "single-use-token-id-1234",
  iat: 1_700_000_000,
  exp: 1_700_000_300,
  target: {
    kind: "inline" as const,
    engine: "mysql" as const,
    host: "db.example.test",
    port: 3306,
    user: "readonly",
    password: "secret-password",
    database: "app",
    tls: true,
  },
};

describe("single-use token encoding", () => {
  it("round-trips an authenticated encrypted token", () => {
    const token = mintToken(payload, secret);

    expect(verifyToken(token, secret, { now: payload.iat, maxLifetimeSeconds: 600 })).toEqual(payload);
    expect(token).not.toContain("secret-password");
  });

  it("round-trips an optional locale hint", () => {
    const localizedPayload = { ...payload, locale: "es-MX" };
    const token = mintToken(localizedPayload, secret);

    expect(verifyToken(token, secret, { now: payload.iat, maxLifetimeSeconds: 600 })).toEqual(localizedPayload);
  });

  it("rejects tampered tokens", () => {
    const token = mintToken(payload, secret);
    const replacement = token.endsWith("A") ? "B" : "A";

    expect(() => verifyToken(`${token.slice(0, -1)}${replacement}`, secret)).toThrow();
  });

  it("rejects expired tokens", () => {
    const token = mintToken(payload, secret);

    expect(() => verifyToken(token, secret, { now: payload.exp, maxLifetimeSeconds: 600 })).toThrow();
  });

  it("rejects tokens encrypted with a different secret", () => {
    const token = mintToken(payload, secret);

    expect(() => verifyToken(token, "a-different-secret-with-enough-entropy")).toThrow();
  });

  it("rejects invalid token payloads before encryption", () => {
    expect(() => mintToken({ ...payload, target: { kind: "unknown" } }, secret)).toThrow();
    expect(() => mintToken({ ...payload, locale: "es-MX; charset=utf-8" }, secret)).toThrow();
  });
});