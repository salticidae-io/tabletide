import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionData } from "@/lib/session";
import { LOCALE_COOKIE } from "@/lib/i18n/config";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  authenticateTokenWithHints: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ authenticateTokenWithHints: mocks.authenticateTokenWithHints }));
vi.mock("@/lib/allowlist", () => ({ assertConfiguredHostAllowed: vi.fn() }));
vi.mock("@/lib/config", () => ({
  getConfig: () => ({ tokenSecret: "test-secret-with-more-than-thirty-two-characters", sessionTtlSeconds: 1_800, tokenMaxLifetimeSeconds: 600 }),
}));
vi.mock("@/lib/credentialStore", () => ({ getStoredCredential: vi.fn() }));
vi.mock("@/lib/tokenStore", () => ({ getTokenStore: () => ({ consume: vi.fn() }) }));
vi.mock("@/lib/session", () => ({ encodeSession: () => "encoded-session" }));

const session: SessionData = {
  expiresAt: 1_800,
  connection: {
    engine: "mysql",
    host: "127.0.0.1",
    port: 3306,
    user: "test",
    password: "secret",
    tls: false,
    readOnly: true,
  },
};

function request(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/auth?token=single-use-token", { headers });
}

function localeCookie(response: Response): string | undefined {
  return response.headers.get("set-cookie")?.match(new RegExp(`${LOCALE_COOKIE}=[\\s\\S]*?; SameSite=Lax`, "i"))?.[0];
}

beforeEach(() => {
  mocks.authenticateTokenWithHints.mockReset();
  mocks.authenticateTokenWithHints.mockResolvedValue({ session, localeHint: undefined });
});

describe("GET /auth locale hint", () => {
  it("sets the persistent locale cookie for a supported hint", async () => {
    mocks.authenticateTokenWithHints.mockResolvedValue({ session, localeHint: "es-MX" });

    const response = await GET(request({ cookie: `${LOCALE_COOKIE}=en` }));

    expect(response.status).toBe(303);
    const cookie = localeCookie(response);
    expect(cookie).toContain(`${LOCALE_COOKIE}=es`);
    expect(cookie).toContain("Max-Age=31536000");
    expect(cookie).toContain("Path=/");
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toMatch(/HttpOnly/i);
  });

  it.each([undefined, "fr"])("does not set a locale cookie for hint %s", async (localeHint) => {
    mocks.authenticateTokenWithHints.mockResolvedValue({ session, localeHint });

    const response = await GET(request());

    expect(response.status).toBe(303);
    expect(localeCookie(response)).toBeUndefined();
  });
});