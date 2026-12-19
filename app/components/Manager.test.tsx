import axe from "axe-core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import AuthenticationRequired from "./AuthenticationRequired";
import { getDictionary } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";
import { I18nProvider } from "./I18nProvider";
import Manager from "./Manager";

let failQuery = false;
let failQueryCode: string | undefined;
const queryBodySchema = z.object({ sql: z.string(), mode: z.enum(["run", "explain"]).optional() });

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderWithI18n(children: ReactNode, locale: Locale = "en") {
  return render(<I18nProvider locale={locale} dict={getDictionary(locale)}>{children}</I18nProvider>);
}

beforeEach(() => {
  failQuery = false;
  failQueryCode = undefined;
  window.localStorage.clear();
  document.documentElement.dataset.theme = "dark";
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/schema" && url.searchParams.get("type") === "databases") {
      return jsonResponse({ data: ["analytics"] });
    }
    if (url.pathname === "/api/schema" && url.searchParams.get("type") === "tables") {
      return jsonResponse({ data: ["events"] });
    }
    if (url.pathname === "/api/schema" && url.searchParams.get("type") === "columns") {
      return jsonResponse({ data: [{ name: "id", type: "UInt64" }, { name: "label", type: "String" }, { name: "note", type: "String" }] });
    }
    if (url.pathname === "/api/schema" && url.searchParams.get("type") === "structure") {
      return jsonResponse({ data: {
        columns: [
          { name: "id", type: "UInt64", nullable: false, key: "PRI", default: null, extra: "" },
          { name: "label", type: "String", nullable: false, key: "", default: null, extra: "" },
          { name: "note", type: "String", nullable: true, key: "", default: null, extra: "" },
        ],
        indexes: [{ name: "PRIMARY", columns: ["id"], unique: true, primary: true, type: "primary key" }],
        info: { engine: "Memory", rows: "2", sizeBytes: "128", comment: null },
        createStatement: "CREATE TABLE events (id UInt64)",
      } });
    }
    if (url.pathname === "/api/browse") {
      return jsonResponse({ data: {
        columns: ["id", "label", "note"],
        rows: [[1, "one", null]],
        page: 0,
        pageSize: 50,
        hasMore: true,
      } });
    }
    if (url.pathname === "/api/rows") return jsonResponse({ data: { affectedRows: 1 } });
    if (url.pathname === "/api/import") return jsonResponse({ data: { affectedRows: 1 } });
    if (url.pathname === "/api/ddl") {
      const body = JSON.parse(String(init?.body)) as { readonly mode?: string };
      return body.mode === "preview"
        ? jsonResponse({ data: { sql: "ALTER TABLE `events` ADD COLUMN `note` String" } })
        : jsonResponse({ data: { executed: true } });
    }
    if (url.pathname === "/api/query") {
      if (failQuery) return jsonResponse({ error: { ...(failQueryCode === undefined ? {} : { code: failQueryCode }), message: "Query rejected by the server." } }, 400);
      const body = queryBodySchema.parse(JSON.parse(String(init?.body)));
      const statements = body.sql.split(";").map((statement) => statement.trim()).filter((statement) => statement !== "");
      return jsonResponse({ data: { statements: statements.map((sql) => ({
        sql: body.mode === "explain" ? `EXPLAIN ${sql}` : sql,
        ok: true,
        result: { columns: ["id"], rows: [[1], [2]], rowCount: 2, limited: false },
      })) } });
    }
    return jsonResponse({ error: { message: "Unexpected request." } }, 404);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Manager accessibility and mobile controls", () => {
  it("has accessible landmarks and no axe violations", async () => {
    renderWithI18n(<Manager />);
    expect(await screen.findByRole("heading", { level: 1, name: "Explore your data" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Explorer" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Databases" })).toBeTruthy();
    const main = screen.getByRole("main");
    expect(Array.from(main.querySelectorAll("h1, h2"), ({ tagName }) => tagName)).toEqual(["H1", "H2", "H2", "H2"]);

    const results = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it("toggles the mobile explorer and closes it after a table is selected", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Manager />);

    const showDatabases = await screen.findByRole("button", { name: "Show databases" });
    expect(showDatabases.getAttribute("aria-expanded")).toBe("false");
    await user.click(showDatabases);
    const hideDatabases = screen.getByRole("button", { name: "Hide databases" });
    expect(hideDatabases.getAttribute("aria-expanded")).toBe("true");
    expect(hideDatabases.getAttribute("aria-controls")).toBe("database-explorer");

    await user.click(screen.getByRole("button", { name: "analytics" }));
    await user.click(await screen.findByRole("button", { name: "events" }));
    expect(screen.getByRole("button", { name: "Show databases" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("selects a table and uses Ctrl+Enter to run a query with an announced row count", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Manager />);

    await user.click(await screen.findByRole("button", { name: "analytics" }));
    const table = await screen.findByRole("button", { name: "events" });
    await user.click(table);
    expect(table.getAttribute("aria-current")).toBe("true");
    const editor = screen.getByRole("textbox", { name: "SQL statement" });
    await waitFor(() => expect(editor.textContent).toBe("SELECT * FROM `events` LIMIT 100"));
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(screen.getAllByRole("status").some((status) => status.textContent === "2 rows returned")).toBe(true));
    expect(screen.getByRole("region", { name: "Scrollable result for statement 1" })).toBeTruthy();
  });

  it("renders each statement result, supports EXPLAIN, and toggles themes", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("tabletide-query-history:script-test", JSON.stringify({
      recent: [],
      saved: [
        { id: "script", name: "Two statements", sql: "SELECT 1; SELECT 2", updatedAt: 1 },
        { id: "explain", name: "Explain test", sql: "SELECT 1", updatedAt: 2 },
      ],
    }));
    renderWithI18n(<Manager connectionKey="script-test" />);

    await user.click(await screen.findByRole("button", { name: "Two statements" }));
    await user.click(screen.getByRole("button", { name: "Run query" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Statement 1" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Statement 2" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("2 statements completed");

    await user.click(screen.getByRole("button", { name: "Explain test" }));
    await user.click(screen.getByRole("button", { name: "Explain" }));
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/query").at(-1);
      expect(request?.[1]?.body).toContain('"mode":"explain"');
    });
    const themeButton = screen.getByRole("button", { name: "Switch to light theme" });
    await user.click(themeButton);
    expect(themeButton.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("tabletide-theme")).toBe("light");
  });

  it("loads table structure and offers sortable paginated browsing and exports", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Manager connectionKey="component-test" />);

    await user.click(await screen.findByRole("button", { name: "analytics" }));
    await user.click(await screen.findByRole("button", { name: "events" }));
    await screen.findByRole("heading", { level: 3, name: "Table rows" });
    expect(await screen.findByRole("button", { name: "Download CSV" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "id" }));
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/browse").at(-1);
      expect(request?.[1]?.body).toContain('"sort":{"column":"id","direction":"asc"}');
    });
    expect(screen.getByRole("columnheader", { name: /id/ }).getAttribute("aria-sort")).toBe("ascending");
    await user.selectOptions(screen.getByLabelText("Column"), "id");
    await user.selectOptions(screen.getByLabelText("Operator"), ">");
    await user.type(screen.getByLabelText("Value"), "1");
    await user.click(screen.getByRole("button", { name: "Add filter" }));
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/browse").at(-1);
      expect(request?.[1]?.body).toContain('"filters":[{"column":"id","operator":">","value":"1"}]');
    });
    await user.selectOptions(screen.getByLabelText("Operator"), "=");
    await user.clear(screen.getByLabelText("Value"));
    await user.click(screen.getByRole("button", { name: "Add filter" }));
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/browse").at(-1);
      expect(request?.[1]?.body).toContain('"value":""');
    });
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() => {
      const requests = vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/browse");
      expect(requests.some(([, init]) => init?.body?.toString().includes('"page":1'))).toBe(true);
    });

    await user.click(screen.getByRole("tab", { name: "Structure" }));
    expect(await screen.findByRole("heading", { name: "Indexes and keys" })).toBeTruthy();
    expect(screen.getByText("CREATE TABLE events (id UInt64)")).toBeTruthy();
  });

  it("edits and inserts rows with accessible forms and confirms deletes", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Manager />);

    await user.click(await screen.findByRole("button", { name: "analytics" }));
    await user.click(await screen.findByRole("button", { name: "events" }));
    await user.click(await screen.findByRole("button", { name: "Edit row 1" }));
    expect(screen.getByRole("checkbox", { name: "Set NULL" }).matches(":checked")).toBe(true);
    await user.clear(screen.getByLabelText(/label/));
    await user.type(screen.getByLabelText(/label/), "changed");
    await user.click(screen.getByRole("button", { name: "Save row" }));
    await waitFor(() => {
      const calls = vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/rows");
      expect(calls.at(-1)?.[1]?.body).toContain('"kind":"update"');
      expect(calls.at(-1)?.[1]?.body).toContain('"label":"changed"');
      expect(calls.at(-1)?.[1]?.body).toContain('"note":null');
    });

    await user.click(screen.getByRole("button", { name: "Insert row" }));
    await user.type(screen.getByLabelText(/id/), "2");
    await user.type(screen.getByLabelText(/label/), "two");
    await user.click(screen.getByRole("button", { name: "Save row" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/rows")).toHaveLength(2));

    await user.click(await screen.findByRole("button", { name: "Delete row 1" }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Delete row$/ }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/rows")).toHaveLength(3));
  });

  it("imports CSV and previews DDL before applying it", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Manager />);

    await user.click(await screen.findByRole("button", { name: "analytics" }));
    await user.click(await screen.findByRole("button", { name: "events" }));
    await user.click(screen.getByRole("tab", { name: "Import" }));
    const file = new File(["id,label\n2,two"], "rows.csv", { type: "text/csv" });
    await user.upload(screen.getByLabelText("Import file"), file);
    await user.click(screen.getByRole("button", { name: "Import selected file" }));
    expect(await screen.findByText("1 row imported.")).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input) === "/api/import")).toBe(true);
    expect((await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);

    await user.click(screen.getByRole("tab", { name: "Design" }));
    await user.type(screen.getByLabelText("Column name"), "note");
    await user.click(screen.getByRole("button", { name: "Preview SQL" }));
    expect(await screen.findByRole("heading", { name: "SQL preview" })).toBeTruthy();
    await user.type(screen.getByLabelText("Column name"), "_edited");
    expect(screen.queryByRole("heading", { name: "SQL preview" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Preview SQL" }));
    expect(await screen.findByRole("heading", { name: "SQL preview" })).toBeTruthy();
    expect((await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Apply schema change" }));
    expect(await screen.findByText("Schema change applied.")).toBeTruthy();
  });

  it("offers database and table SQL dump links with selectable contents", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Manager />);

    await user.click(await screen.findByRole("button", { name: "analytics" }));
    expect(screen.getByRole("heading", { name: "Database export" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Download database SQL dump" }).getAttribute("href"))
      .toBe("/api/export?database=analytics&contents=both");

    await user.click(await screen.findByRole("button", { name: "events" }));
    const tableDump = screen.getByRole("link", { name: "Download table SQL dump" });
    expect(tableDump.getAttribute("href")).toBe("/api/export?database=analytics&contents=both&table=events");
    const dumpSelectors = screen.getAllByLabelText("Dump contents");
    await user.selectOptions(dumpSelectors[1]!, "schema");
    expect(tableDump.getAttribute("href")).toBe("/api/export?database=analytics&contents=schema&table=events");
  });

  it("hides every write control for read-only sessions", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Manager readOnly />);
    expect(await screen.findByText("Read-only")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "analytics" }));
    await user.click(await screen.findByRole("button", { name: "events" }));
    expect(screen.queryByRole("button", { name: "Insert row" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit row 1" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Import" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Design" })).toBeNull();
  });

  it("stores recent and saved queries in browser history", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Manager connectionKey="history-test" />);
    await user.click(await screen.findByRole("button", { name: "Run query" }));
    expect(await screen.findByRole("button", { name: "SELECT 1" })).toBeTruthy();

    await user.type(screen.getByLabelText("Saved query name"), "Summary");
    await user.click(screen.getByRole("button", { name: "Save current query" }));
    expect(await screen.findByRole("button", { name: "Summary" })).toBeTruthy();
    expect(window.localStorage.getItem("tabletide-query-history:history-test")).toContain("Summary");
  });

  it("announces server errors in the alert region", async () => {
    const user = userEvent.setup();
    failQuery = true;
    renderWithI18n(<Manager />);

    await user.click(await screen.findByRole("button", { name: "Run query" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Query rejected by the server.");
  });

  it("keeps the authentication-required screen accessible", async () => {
    renderWithI18n(<AuthenticationRequired />);
    expect(screen.getByRole("heading", { level: 1, name: "Authentication required" })).toBeTruthy();

    const results = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it("localizes Spanish headings, the language switcher, and known API errors", async () => {
    const user = userEvent.setup();
    failQuery = true;
    failQueryCode = "READ_ONLY_SESSION";
    renderWithI18n(<Manager />, "es");

    expect(await screen.findByRole("heading", { level: 1, name: "Explora tus datos" })).toBeTruthy();
    const languageSelect = screen.getByRole("combobox", { name: "Idioma" });
    expect(languageSelect instanceof HTMLSelectElement && languageSelect.value === "es").toBe(true);
    await user.click(screen.getByRole("button", { name: "Ejecutar consulta" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Esta sesión es de solo lectura y no puede realizar cambios.");

    const results = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});