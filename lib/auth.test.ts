import { describe, expect, it } from "vitest";
import { authenticateToken, authenticateTokenWithHints } from "./auth";
import { MemoryTokenStore } from "./tokenStore";
import { mintToken } from "./token";

const secret = "this-is-a-test-secret-with-enough-entropy";
const now = 1_700_000_000;
const basePayload = {
  jti: "auth-test-jti-123456",
  iat: now,
  exp: now + 300,
};

describe("token authentication", () => {
  it("resolves inline credentials and enforces the host check", async () => {
    let checkedHost = "";
    const token = mintToken({
      ...basePayload,
      target: {
        kind: "inline",
        engine: "clickhouse",
        host: "ch.example.test",
        port: 8443,
        user: "analyst",
        password: "inline-password",
        tls: true,
      },
    }, secret);

    const result = await authenticateToken(token, {
      tokenSecret: secret,
      tokenStore: new MemoryTokenStore(() => now),
      credentialStore: { get: async () => null },
      assertHostAllowed: async (host) => { checkedHost = host; },
      now: () => now,
      sessionTtlSeconds: 600,
      maxTokenLifetimeSeconds: 600,
    });

    expect(checkedHost).toBe("ch.example.test");
    expect(result.tokenId).toBe(basePayload.jti);
    expect(result.connection.password).toBe("inline-password");
    expect(result.connection.engine).toBe("clickhouse");
  });

  it("resolves credentials by reference", async () => {
    const token = mintToken({
      ...basePayload,
      target: { kind: "ref", ref: "credential-1" },
    }, secret);
    const result = await authenticateToken(token, {
      tokenSecret: secret,
      tokenStore: new MemoryTokenStore(() => now),
      credentialStore: {
        get: async () => ({
          engine: "mysql",
          host: "mysql.example.test",
          port: 3306,
          user: "analyst",
          password: "stored-password",
          database: "app",
          tls: false,
        }),
      },
      assertHostAllowed: async () => {},
      now: () => now,
      sessionTtlSeconds: 600,
      maxTokenLifetimeSeconds: 600,
    });

    expect(result.connection.password).toBe("stored-password");
    expect(result.connection.database).toBe("app");
  });

  it("returns the locale hint alongside the session", async () => {
    const token = mintToken({
      ...basePayload,
      locale: "es-MX",
      target: {
        kind: "inline",
        engine: "mysql",
        host: "mysql.example.test",
        port: 3306,
        user: "analyst",
        password: "inline-password",
      },
    }, secret);

    const result = await authenticateTokenWithHints(token, {
      tokenSecret: secret,
      tokenStore: new MemoryTokenStore(() => now),
      credentialStore: { get: async () => null },
      assertHostAllowed: async () => {},
      now: () => now,
      sessionTtlSeconds: 600,
      maxTokenLifetimeSeconds: 600,
    });

    expect(result.localeHint).toBe("es-MX");
    expect(result.session.tokenId).toBe(basePayload.jti);
  });

  it("rejects replays", async () => {
    const token = mintToken({
      ...basePayload,
      target: {
        kind: "inline",
        engine: "mysql",
        host: "mysql.example.test",
        port: 3306,
        user: "analyst",
        password: "inline-password",
      },
    }, secret);
    const dependencies = {
      tokenSecret: secret,
      tokenStore: new MemoryTokenStore(() => now),
      credentialStore: { get: async () => null },
      assertHostAllowed: async () => {},
      now: () => now,
      sessionTtlSeconds: 600,
      maxTokenLifetimeSeconds: 600,
    };

    await authenticateToken(token, dependencies);
    await expect(authenticateToken(token, dependencies)).rejects.toThrow();
  });
});