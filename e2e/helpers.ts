import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";
import { mintToken } from "../lib/token";
import { E2E_TOKEN_SECRET } from "./constants";

type MockApiOptions = {
  readonly queryFailure?: boolean;
};

const queryRequestSchema = z.object({ sql: z.string(), mode: z.enum(["run", "explain"]).optional() });
const ddlRequestSchema = z.object({
  mode: z.string().optional(),
  operation: z.object({ kind: z.string().optional(), table: z.string().optional() }).optional(),
});

export async function signIn(page: Page, readOnly = true): Promise<string> {
  const now = Math.floor(Date.now() / 1_000);
  const token = mintToken({
    jti: randomUUID(),
    iat: now,
    exp: now + 300,
    readOnly,
    target: {
      kind: "inline",
      engine: "mysql",
      host: "127.0.0.1",
      port: 3306,
      user: "e2e",
      password: "e2e",
      database: "e2e",
    },
  }, E2E_TOKEN_SECRET);

  await page.goto(`/auth?token=${encodeURIComponent(token)}`);
  await expect(page.getByRole("heading", { level: 1, name: /Explore your data|Explora tus datos/ })).toBeVisible();
  return token;
}

export async function mockApi(page: Page, options: MockApiOptions = {}): Promise<void> {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());

    if (url.pathname === "/api/schema") {
      const type = url.searchParams.get("type");
      const data = type === "databases"
        ? ["analytics"]
        : type === "tables"
          ? ["events"]
          : type === "columns"
            ? [{ name: "id", type: "UInt64" }, { name: "note", type: "String" }]
            : type === "structure"
              ? {
                  columns: [
                    { name: "id", type: "UInt64", nullable: false, key: "PRI", default: null, extra: "" },
                    { name: "note", type: "String", nullable: false, key: "", default: null, extra: "" },
                  ],
                  indexes: [{ name: "PRIMARY", columns: ["id"], unique: false, primary: true, type: "primary key" }],
                  info: { engine: "MergeTree", rows: "1", sizeBytes: "64", comment: null },
                  createStatement: "CREATE TABLE events (id UInt64, note String)",
                }
            : null;

      await route.fulfill({
        status: data === null ? 400 : 200,
        contentType: "application/json",
        body: JSON.stringify(data === null ? { error: { message: "Unsupported schema request." } } : { data }),
      });
      return;
    }

    if (url.pathname === "/api/browse") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            columns: ["id", "note"],
            rows: [[1, "A representative row"]],
            page: 0,
            pageSize: 50,
            hasMore: false,
          },
        }),
      });
      return;
    }

    if (url.pathname === "/api/query") {
      const requestBody = route.request().postDataJSON();
      const parsed = queryRequestSchema.safeParse(requestBody);
      if (!parsed.success) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: { message: "Invalid mocked query." } }),
        });
        return;
      }

      const statements = parsed.data.sql.split(";").map((statement) => statement.trim()).filter((statement) => statement !== "");
      await route.fulfill(options.queryFailure
        ? {
            status: 400,
            contentType: "application/json",
            body: JSON.stringify({ error: { message: "Query rejected by the server." } }),
          }
        : {
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              data: { statements: statements.map((sql) => ({
                sql: parsed.data.mode === "explain" ? `EXPLAIN ${sql}` : sql,
                ok: true,
                result: {
                  columns: ["id", "note"],
                  rows: [[1, "A representative result row"]],
                  rowCount: 1,
                  limited: false,
                },
              })) },
            }),
          });
      return;
    }

    if (url.pathname === "/api/rows") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { affectedRows: 1 } }) });
      return;
    }

    if (url.pathname === "/api/import") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { affectedRows: 1 } }) });
      return;
    }

    if (url.pathname === "/api/ddl") {
      const request = ddlRequestSchema.parse(route.request().postDataJSON());
      const body = request.mode === "preview"
        ? { data: { sql: `ALTER TABLE \`${request.operation?.table ?? "events"}\` ${request.operation?.kind ?? "DDL"}` } }
        : { data: { executed: true } };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      return;
    }

    if (url.pathname === "/api/logout") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true }),
      });
      return;
    }

    await route.continue();
  });
}

export async function expectNoA11yViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}