import { expect, test } from "@playwright/test";
import { type Harness, startHarness } from "./support/harness.ts";
import { rejectStoredX25519 } from "./support/safe/reject-x25519.ts";

let harness: Harness | undefined;
test.beforeEach(async ({ browserName }) => {
  test.skip(browserName !== "chromium", "The other browser suites use their native IndexedDB.");
  harness = await startHarness();
});
test.afterEach(async () => {
  await harness?.close();
});

test("a browser that cannot clone X25519 keys stays linked after reloading", async ({ page }) => {
  const address = await harness?.consoleAddress();
  expect(typeof address).toBe("string");
  if (address === undefined) return;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await page.addInitScript(rejectStoredX25519);
  const opened = await page.goto(address).then(
    () => true,
    () => false,
  );
  // Report navigation failures without including the one-time address.
  expect(opened, "opened the one-time console address").toBe(true);
  const home = page.getByTestId("field-surface");
  await expect(home).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("rejected-x25519"))).toBe("1");
  await page.reload();
  await expect(home).toBeVisible();
  expect(errors).toEqual([]);
});
