import assert from "node:assert/strict";
import { build } from "vite";
import { chromium } from "playwright";

// This entry is bundled in memory and never written to the public distribution.
const result = await build({
  logLevel: "error",
  build: {
    write: false,
    lib: {
      entry: "tests/controls.fixture.tsx",
      formats: ["iife"],
      name: "ControlFixture",
    },
  },
});
const script = (Array.isArray(result) ? result[0] : result).output.find(
  (x) => x.type === "chunk" && x.isEntry,
);
const browser = await chromium.launch({
  executablePath: process.env.CONVS_BROWSER_EXECUTABLE,
  headless: true,
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addScriptTag({ content: script.code });
  const tab = page.getByRole("tab", { name: "One" });
  assert.equal(await tab.getAttribute("tabindex"), "0");
  await tab.press("ArrowRight");
  assert.equal(
    await page.getByRole("tab", { name: "Two" }).getAttribute("aria-selected"),
    "true",
  );
  await page.keyboard.press("Home");
  assert.equal(await tab.evaluate((el) => el === document.activeElement), true);
  const launch = page.getByRole("button", { name: "Launch" });
  await launch.click();
  await page.keyboard.press("Escape");
  await page.locator("output").filter({ hasText: "1" }).waitFor();
  assert.equal(
    await launch.evaluate((el) => el === document.activeElement),
    true,
  );
  await launch.click();
  await page.getByRole("button", { name: "Close from owner" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Retry" }).click();
  assert.equal(await page.locator("output").textContent(), "2");
  assert.deepEqual(errors, []);
  console.log(
    "PASS: tab fallback and keyboard navigation, modal dismissal and focus, retry label",
  );
} finally {
  await browser.close();
}
