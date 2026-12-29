import { hydrated } from "./helpers";
import { expect, test } from "./test";

test("follows the device's theme until one is chosen", async ({ page }) => {
  const root = page.locator("html");
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await hydrated(page);
  await expect(root).toContainClass("light");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toContainClass("dark");
  await expect(root).not.toContainClass("light");

  await page.getByTestId("settings-button").click();
  await page.getByTestId("theme-light").click();
  await expect(root).toContainClass("light");

  await page.emulateMedia({ colorScheme: "light" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => matchMedia("(prefers-color-scheme: dark)").matches);
  await expect(root).toContainClass("light");
  await expect(root).not.toContainClass("dark");

  await page.getByTestId("theme-system").click();
  await expect(root).toContainClass("dark");
});
