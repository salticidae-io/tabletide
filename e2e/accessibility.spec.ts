import { expect, test, type Page } from "@playwright/test";
import { expectNoA11yViolations, mockApi, signIn } from "./helpers";

async function openExplorerOnMobile(page: Page): Promise<void> {
  const showDatabasesButton = page.getByRole("button", { name: "Show databases" });
  if (await showDatabasesButton.isVisible()) await showDatabasesButton.click();
}

async function platformModifier(page: Page): Promise<"Control" | "Meta"> {
  return page.evaluate(() => navigator.platform.startsWith("Mac") ? "Meta" : "Control");
}

test("authentication-required screen has no WCAG violations", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Authentication required" })).toBeVisible();
  await expectNoA11yViolations(page);
});

test("Spanish locale cookie sets the document language and translated workspace", async ({ page }) => {
  await page.context().addCookies([{ name: "tabletide-locale", value: "es", url: "http://localhost:3100" }]);
  await mockApi(page);
  await signIn(page);

  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await expect(page.getByRole("heading", { level: 1, name: "Explora tus datos" })).toBeVisible();
  await expectNoA11yViolations(page);
});

test("language switcher stores the preference and reloads the localized workspace", async ({ page }) => {
  await mockApi(page);
  await signIn(page);
  await page.getByRole("combobox", { name: "Language" }).selectOption("es");

  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await expect(page.getByRole("heading", { level: 1, name: "Explora tus datos" })).toBeVisible();
  expect(await page.context().cookies()).toContainEqual(expect.objectContaining({ name: "tabletide-locale", value: "es" }));
});

test("workspace has accessible landmarks and no WCAG violations", async ({ page }) => {
  await mockApi(page);
  await signIn(page);
  await openExplorerOnMobile(page);

  await expect(page.getByRole("navigation", { name: "Databases" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Explorer" })).toBeVisible();
  await expectNoA11yViolations(page);
});

test("table selection and query results remain accessible", async ({ page }) => {
  await mockApi(page);
  await signIn(page);
  await openExplorerOnMobile(page);

  await page.getByRole("button", { name: "analytics" }).click();
  await page.getByRole("button", { name: "events" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "analytics.events" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Table rows" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "A representative row" })).toBeVisible();
  await page.getByRole("tab", { name: "Structure" }).click();
  await expect(page.getByRole("heading", { name: "Indexes and keys" })).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByRole("tab", { name: "Browse" }).click();
  await page.getByRole("button", { name: "Run query" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 row returned" })).toHaveText("1 row returned");
  await expect(page.getByRole("region", { name: "Scrollable result for statement 1" }).getByRole("table")).toBeVisible();
  await expectNoA11yViolations(page);
});

test("writable row editing, import, and DDL panels remain accessible", async ({ page }) => {
  await mockApi(page);
  await signIn(page, false);
  await openExplorerOnMobile(page);
  await page.getByRole("button", { name: "analytics" }).click();
  await page.getByRole("button", { name: "events" }).click();

  await expect(page.getByRole("button", { name: "Insert row" })).toBeVisible();
  await page.getByRole("button", { name: "Edit row 1" }).click();
  await page.getByLabel("note (String)").fill("edited value");
  await page.getByRole("button", { name: "Save row" }).click();
  await expect(page.getByRole("button", { name: "Edit row 1" })).toBeVisible();
  await page.getByRole("button", { name: "Delete row 1" }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Delete row", exact: true }).click();

  await page.getByRole("tab", { name: "Import" }).click();
  await expectNoA11yViolations(page);
  await page.getByLabel("Import file").setInputFiles({
    name: "rows.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("id,note\n2,imported"),
  });
  await page.getByRole("button", { name: "Import selected file" }).click();
  await expect(page.getByText("1 row imported.")).toBeVisible();

  await page.getByRole("tab", { name: "Design" }).click();
  await page.getByLabel("Column name").fill("description");
  await page.getByRole("button", { name: "Preview SQL" }).click();
  await expect(page.getByRole("heading", { name: "SQL preview" })).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByRole("button", { name: "Apply schema change" }).click();
  await expect(page.getByText("Schema change applied.")).toBeVisible();
});

test("query failures are announced in the alert region", async ({ page }) => {
  await mockApi(page, { queryFailure: true });
  await signIn(page);

  await page.getByLabel("SQL statement").fill("SELECT invalid");
  await page.getByRole("button", { name: "Run query" }).click();
  await expect(page.locator("#main-content").getByRole("alert")).toHaveText("Query rejected by the server.");
});

test("skip link is the first focus stop and moves focus to the query console", async ({ page }) => {
  await mockApi(page);
  await signIn(page);

  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Skip to query console" });
  await expect(skipLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
});

test("Ctrl/Cmd+Enter runs a query and announces its row count", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile-chromium", "Mobile emulation does not provide a hardware keyboard.");
  await mockApi(page);
  await signIn(page);

  const editor = page.getByLabel("SQL statement");
  await editor.fill("SELECT 1");
  await editor.press(`${await platformModifier(page)}+Enter`);
  await expect(page.getByRole("status").filter({ hasText: "1 row returned" })).toHaveText("1 row returned");
  await expect(page.getByRole("cell", { name: "A representative result row" })).toBeVisible();
});

test("scripts render separate results and the light theme passes axe", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("tabletide-theme", "dark"));
  await mockApi(page);
  await signIn(page);

  const editor = page.getByLabel("SQL statement");
  await editor.fill("SELECT 1; SELECT 2");
  await page.getByRole("button", { name: "Run query" }).click();
  await expect(page.getByRole("heading", { level: 3, name: "Statement 1" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Statement 2" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "2 statements completed" })).toBeVisible();
  await expectNoA11yViolations(page);

  const themeToggle = page.getByRole("button", { name: "Switch to light theme" });
  await themeToggle.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("button", { name: "Switch to dark theme" })).toHaveAttribute("aria-pressed", "true");
  await expectNoA11yViolations(page);
});

test("Tab leaves the SQL editor instead of trapping focus", async ({ page }) => {
  await mockApi(page);
  await signIn(page);

  const editor = page.getByLabel("SQL statement");
  await editor.focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Run query" })).toBeFocused();
});

test("mobile explorer controls are accessible and the page has no horizontal overflow", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-chromium", "Mobile-only layout checks");
  await mockApi(page);
  await signIn(page);

  const toggle = page.getByRole("button", { name: "Show databases" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#database-explorer")).toBeHidden();
  await toggle.click();
  await expect(page.getByRole("button", { name: "Hide databases" })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("navigation", { name: "Databases" })).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole("button", { name: "analytics" }).click();
  const tableButton = page.getByRole("button", { name: "events" });
  await expect(tableButton).toBeVisible();

  for (const button of [page.getByRole("button", { name: "Hide databases" }), page.getByRole("button", { name: "Sign out" }), page.getByRole("button", { name: "analytics" }), tableButton]) {
    const box = await button.boundingBox();
    expect(box, `Expected ${await button.innerText()} to have a rendered touch target`).not.toBeNull();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }

  await tableButton.click();
  await page.getByLabel("SQL statement").fill("SELECT 1");
  await page.getByRole("button", { name: "Run query" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 row returned" })).toHaveText("1 row returned");
  const hasNoHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
  );
  expect(hasNoHorizontalOverflow).toBe(true);
});

test("single-use authentication token cannot be replayed", async ({ page }) => {
  await mockApi(page);
  const token = await signIn(page);

  const response = await page.goto(`/auth?token=${encodeURIComponent(token)}`);
  expect(response?.status()).toBe(401);
});