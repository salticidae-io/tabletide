import { describe, expect, it } from "vitest";
import { MemoryTokenStore } from "./tokenStore";

describe("MemoryTokenStore", () => {
  it("allows a token identifier to be consumed only once", async () => {
    const store = new MemoryTokenStore(() => 1_000);

    await expect(store.consume("jti-1", 2_000)).resolves.toBe(true);
    await expect(store.consume("jti-1", 2_000)).resolves.toBe(false);
  });

  it("refuses expired identifiers", async () => {
    const store = new MemoryTokenStore(() => 2_000);

    await expect(store.consume("expired", 1_999)).resolves.toBe(false);
  });
});