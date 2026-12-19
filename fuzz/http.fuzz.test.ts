import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { AppError } from "../lib/errors";
import { assertJsonSameOrigin, readJsonBody } from "../lib/http";

describe("HTTP boundary fuzz properties", () => {
  it("accepts only matching JSON origins or documented origin/media errors", () => {
    fc.assert(fc.property(
      fc.option(fc.stringMatching(/[A-Za-z0-9:/._-]{0,80}/), { nil: undefined }),
      fc.option(fc.constantFrom("application/json", "application/json; charset=utf-8", "text/plain", ""), { nil: undefined }),
      (origin, contentType) => {
        const headers = new Headers();
        if (origin !== undefined) headers.set("origin", origin);
        if (contentType !== undefined) headers.set("content-type", contentType);
        const request = new Request("http://localhost/api/fuzz", { method: "POST", headers });
        try {
          assertJsonSameOrigin(request);
          expect(contentType?.split(";", 1)[0]?.trim().toLowerCase()).toBe("application/json");
          expect(origin).toBe("http://localhost");
        } catch (error) {
          expect(error).toBeInstanceOf(AppError);
          expect((error as AppError).code).toMatch(/^(INVALID_ORIGIN|UNSUPPORTED_MEDIA_TYPE)$/);
        }
      },
    ));
  });

  it("parses bounded byte bodies or returns only 400/413 request errors", async () => {
    await fc.assert(fc.asyncProperty(fc.uint8Array({ maxLength: 2_048 }), async (bytes) => {
      const request = new Request("http://localhost/api/fuzz", { method: "POST", body: Buffer.from(bytes) });
      try {
        const result = await readJsonBody(request, 1_024, "fuzz");
        expect(result).toEqual(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown);
      } catch (error) {
        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).code).toMatch(/^(INVALID_REQUEST|REQUEST_TOO_LARGE)$/);
      }
    }));
  });
});