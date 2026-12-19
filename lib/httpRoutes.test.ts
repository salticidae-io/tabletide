import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as authenticate } from "../app/auth/route";
import { POST as logout } from "../app/api/logout/route";
import { POST as query } from "../app/api/query/route";
import { GET as schema } from "../app/api/schema/route";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn<() => Promise<{ get: (name: string) => { value: string } | undefined }>>(),
}));

vi.mock("next/headers", () => ({ cookies: mocks.cookies }));

beforeEach(() => {
  mocks.cookies.mockResolvedValue({ get: () => undefined });
});

describe("HTTP route authorization and request checks", () => {
  it("rejects unauthenticated schema requests", async () => {
    const response = await schema(new Request("http://localhost/api/schema?type=databases"));
    const body: unknown = await response.json();

    expect(response.status).toBe(401);
    expect(body).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
  });

  it("rejects unauthenticated query requests even when their JSON is valid", async () => {
    const response = await query(new Request("http://localhost/api/query", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost" },
      body: JSON.stringify({ sql: "SELECT 1" }),
    }));

    expect(response.status).toBe(401);
  });

  it("rejects cross-origin cookie-authenticated POST requests", async () => {
    const response = await query(new Request("http://localhost/api/query", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://attacker.example" },
      body: JSON.stringify({ sql: "SELECT 1" }),
    }));

    expect(response.status).toBe(403);
  });

  it("checks the forwarded public origin rather than Next's internal URL", async () => {
    const response = await query(new Request("http://next-internal/api/query", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://db.example.test",
        Host: "next-internal",
        "X-Forwarded-Host": "db.example.test",
        "X-Forwarded-Proto": "https",
      },
      body: JSON.stringify({ sql: "SELECT 1" }),
    }));

    expect(response.status).toBe(401);
  });

  it("requires JSON for logout and clears the session for same-origin requests", async () => {
    const unsupported = await logout(new Request("http://localhost/api/logout", {
      method: "POST",
      headers: { "Content-Type": "text/plain", Origin: "http://localhost" },
    }));
    expect(unsupported.status).toBe(415);

    const response = await logout(new Request("http://localhost/api/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost" },
      body: "{}",
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("tabletide_session=");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("rejects auth requests without exactly one token", async () => {
    const response = await authenticate(new Request("http://localhost/auth"));

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});