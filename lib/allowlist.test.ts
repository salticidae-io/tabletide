import { describe, expect, it } from "vitest";
import { resolveAllowedHost } from "./allowlist";

describe("remote database IP allow-list", () => {
  it("allows IPv4 and IPv6 addresses within configured CIDRs", async () => {
    await expect(resolveAllowedHost("10.12.0.4", ["10.12.0.0/16"])).resolves.toMatchObject({
      address: "10.12.0.4",
      family: 4,
    });
    await expect(resolveAllowedHost("2001:db8::8", ["2001:db8::/32"])).resolves.toMatchObject({
      address: "2001:db8::8",
      family: 6,
    });
  });

  it("rejects a hostname that resolves outside the allow-list", async () => {
    const lookup = async () => [{ address: "203.0.113.8", family: 4 as const }];

    await expect(resolveAllowedHost("db.example.test", ["10.0.0.0/8"], lookup)).rejects.toThrow();
  });

  it("rejects hostnames with mixed allowed and disallowed answers", async () => {
    const lookup = async () => [
      { address: "10.0.0.8", family: 4 as const },
      { address: "203.0.113.8", family: 4 as const },
    ];

    await expect(resolveAllowedHost("db.example.test", ["10.0.0.0/8"], lookup)).rejects.toThrow();
  });

  it("denies all connections when the allow-list is empty", async () => {
    await expect(resolveAllowedHost("10.0.0.1", [])).rejects.toThrow();
  });

  it("rejects invalid CIDR entries", async () => {
    await expect(resolveAllowedHost("10.0.0.1", ["10.0.0.0/99"])).rejects.toThrow();
    await expect(resolveAllowedHost("10.0.0.1", ["10.0.0.0/"])).rejects.toThrow();
    await expect(resolveAllowedHost("10.0.0.1", ["10.0.0.0/+8"])).rejects.toThrow();
  });
});