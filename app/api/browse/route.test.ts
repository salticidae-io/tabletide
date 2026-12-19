import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import { requireCurrentSession } from "@/lib/http";
import type { ConnectionDetails } from "@/lib/db/types";
import type { SessionData } from "@/lib/session";
import { POST } from "./route";

const browseTable = vi.fn(async () => ({
  columns: ["id"],
  rows: [[1]],
  page: 0,
  pageSize: 1,
  hasMore: false,
}));

vi.mock("@/lib/config", () => ({ getConfig: () => ({ maxRows: 1000 }) }));
vi.mock("@/lib/db", () => ({
  createDatabaseDriver: () => ({ browseTable }),
}));
vi.mock("@/lib/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/http")>();
  return { ...actual, requireCurrentSession: vi.fn() };
});

const connection: ConnectionDetails = {
  engine: "mysql",
  host: "127.0.0.1",
  port: 3306,
  user: "test",
  password: "test",
  database: "analytics",
  tls: false,
  readOnly: true,
};

function request(body: unknown, headers: HeadersInit = {}): Request {
  return new Request("http://localhost/api/browse", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost",
      host: "localhost",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const validBody = {
  database: "analytics",
  table: "events",
  page: 0,
  pageSize: 1,
  filters: [],
};

beforeEach(() => {
  const session: SessionData = { connection, expiresAt: 1 };
  vi.mocked(requireCurrentSession).mockResolvedValue(session);
  browseTable.mockClear();
});

describe("POST /api/browse", () => {
  it("requires an authenticated session", async () => {
    vi.mocked(requireCurrentSession).mockRejectedValue(new AppError(401, "UNAUTHENTICATED", "A valid session is required."));
    const response = await POST(request(validBody));

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
  });

  it("rejects requests from a different origin", async () => {
    const response = await POST(request(validBody, { origin: "https://attacker.example" }));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_ORIGIN" } });
  });

  it("requires JSON content type", async () => {
    const response = await POST(request(validBody, { "content-type": "text/plain" }));

    expect(response.status).toBe(415);
    expect(await response.json()).toMatchObject({ error: { code: "UNSUPPORTED_MEDIA_TYPE" } });
  });

  it("validates and delegates an authenticated browse request", async () => {
    const response = await POST(request(validBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { page: 0, pageSize: 1, hasMore: false } });
    expect(browseTable).toHaveBeenCalledWith("analytics", "events", {
      page: 0,
      pageSize: 1,
      filters: [],
    });
  });

  it("rejects a page size above the configured cap", async () => {
    const response = await POST(request({ ...validBody, pageSize: 501 }));

    expect(response.status).toBe(400);
    expect(browseTable).not.toHaveBeenCalled();
  });
});