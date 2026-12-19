import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { AppError } from "../lib/errors";
import { resolveAllowedHost } from "../lib/allowlist";

const ipv4Tuple = fc.tuple(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }));
const ipv4Text = (octets: readonly number[]) => octets.join(".");
const asInteger = (octets: readonly number[]) => octets.reduce((value, octet) => (value << BigInt(8)) | BigInt(octet), BigInt(0));
const ipv6Groups = fc.array(fc.integer({ min: 0, max: 65_535 }), { minLength: 8, maxLength: 8 });
const ipv6Text = (groups: readonly number[]) => groups.map((group) => group.toString(16)).join(":");
const asIpv6Integer = (groups: readonly number[]) => groups.reduce((value, group) => (value << BigInt(16)) | BigInt(group), BigInt(0));

describe("database allow-list fuzz properties", () => {
  it("matches an independent IPv4 CIDR membership model", async () => {
    await fc.assert(fc.asyncProperty(ipv4Tuple, ipv4Tuple, fc.integer({ min: 0, max: 32 }), async (network, address, prefix) => {
      const allBits = BigInt("4294967295");
      const mask = prefix === 0 ? BigInt(0) : (allBits << BigInt(32 - prefix)) & allBits;
      const expectedAllowed = (asInteger(network) & mask) === (asInteger(address) & mask);
      const host = ipv4Text(address);
      const resolver = async () => [{ address: host, family: 4 as const }];
      try {
        await resolveAllowedHost("db.fuzz.invalid", [`${ipv4Text(network)}/${prefix}`], resolver);
        expect(expectedAllowed).toBe(true);
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "DATABASE_HOST_DENIED") throw error;
        expect(expectedAllowed).toBe(false);
      }
    }));
  });

  it("matches an independent IPv6 CIDR membership model", async () => {
    await fc.assert(fc.asyncProperty(ipv6Groups, ipv6Groups, fc.integer({ min: 0, max: 128 }), async (network, address, prefix) => {
      const allBits = (BigInt(1) << BigInt(128)) - BigInt(1);
      const mask = prefix === 0 ? BigInt(0) : (allBits << BigInt(128 - prefix)) & allBits;
      const expectedAllowed = (asIpv6Integer(network) & mask) === (asIpv6Integer(address) & mask);
      const host = ipv6Text(address);
      const resolver = async () => [{ address: host, family: 6 as const }];
      try {
        await resolveAllowedHost("db.fuzz.invalid", [`${ipv6Text(network)}/${prefix}`], resolver);
        expect(expectedAllowed).toBe(true);
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "DATABASE_HOST_DENIED") throw error;
        expect(expectedAllowed).toBe(false);
      }
    }));
  });

  it("rejects generated out-of-range CIDR prefixes only as configuration errors", async () => {
    await fc.assert(fc.asyncProperty(ipv4Tuple, fc.integer({ min: 33, max: 255 }), async (address, prefix) => {
      try {
        await resolveAllowedHost(ipv4Text(address), [`${ipv4Text(address)}/${prefix}`]);
        throw new Error("An out-of-range prefix was accepted.");
      } catch (error) {
        expect(error).toBeInstanceOf(AppError);
        expect(error).toMatchObject({ code: "INVALID_ALLOW_LIST" });
      }
    }));
  });
});