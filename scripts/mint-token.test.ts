import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { verifyToken } from "../lib/token";

const secret = "cli-test-secret-with-more-than-thirty-two-characters";

describe("mint-token CLI", () => {
  it("reads JSON from stdin and emits a token accepted by the application", () => {
    const result = spawnSync(process.execPath, ["scripts/mint-token.mjs"], {
      input: JSON.stringify({ target: { kind: "ref", ref: "credential-1" }, readOnly: true, locale: "pt-BR" }),
      encoding: "utf8",
      env: { ...process.env, TOKEN_SECRET: secret, TOKEN_MAX_LIFETIME_SECONDS: "300" },
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(verifyToken(result.stdout.trim(), secret)).toMatchObject({
      target: { kind: "ref", ref: "credential-1" },
      locale: "pt-BR",
    });
  });

  it("rejects malformed targets without emitting a token", () => {
    const result = spawnSync(process.execPath, ["scripts/mint-token.mjs"], {
      input: JSON.stringify({ target: { kind: "ref" } }),
      encoding: "utf8",
      env: { ...process.env, TOKEN_SECRET: secret },
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("mint-token:");
  });
});