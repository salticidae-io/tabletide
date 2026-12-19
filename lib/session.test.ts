import { describe, expect, it } from "vitest";
import { decodeSession, encodeSession } from "./session";

const secret = "this-is-a-test-secret-with-enough-entropy";
const session = {
  expiresAt: 2_000,
  connection: {
    engine: "mysql" as const,
    host: "db.example.test",
    port: 3306,
    user: "readonly",
    password: "private-password",
    tls: false,
    readOnly: true,
  },
};

describe("encrypted sessions", () => {
  it("round-trips connection details without exposing the password", () => {
    const encoded = encodeSession(session, secret);

    expect(encoded).not.toContain("private-password");
    expect(decodeSession(encoded, secret, 1_999)).toEqual(session);
  });

  it("rejects expired sessions", () => {
    const encoded = encodeSession(session, secret);

    expect(decodeSession(encoded, secret, 2_000)).toBeNull();
  });

  it("rejects sessions authenticated with the wrong secret", () => {
    const encoded = encodeSession(session, secret);

    expect(decodeSession(encoded, "another-test-secret-with-enough-entropy", 1_999)).toBeNull();
  });
});