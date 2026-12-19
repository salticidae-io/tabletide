import { describe, expect, it } from "vitest";
import { readJsonBody } from "./http";

describe("readJsonBody", () => {
  it("parses a bounded JSON request body", async () => {
    const request = new Request("http://localhost/api/test", { method: "POST", body: '{"value":"ok"}' });
    await expect(readJsonBody(request, 32, "test")).resolves.toEqual({ value: "ok" });
  });

  it("rejects oversized and malformed JSON payloads", async () => {
    const oversized = new Request("http://localhost/api/test", { method: "POST", body: '{"value":"too long"}' });
    await expect(readJsonBody(oversized, 8, "test")).rejects.toMatchObject({ status: 413, code: "REQUEST_TOO_LARGE" });
    const malformed = new Request("http://localhost/api/test", { method: "POST", body: "not-json" });
    await expect(readJsonBody(malformed, 32, "test")).rejects.toMatchObject({ status: 400, code: "INVALID_REQUEST" });
  });
});