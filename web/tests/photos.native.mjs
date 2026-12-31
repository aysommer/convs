import { chromium } from "playwright";
import { resolve, sep, extname } from "node:path";
import assert from "node:assert/strict";

/** Load the built UI on the disposable API origin, leaving every API call live. */
export async function testPhotoBrowser({ base, a, png }) {
  const browser = await chromium.launch({
    executablePath: process.env.CONVS_BROWSER_EXECUTABLE,
    headless: true,
    args: ["--disable-dev-shm-usage"],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    page.setDefaultTimeout(7500);
    page.on("pageerror", (error) => console.error(error.message));
    await page
      .context()
      .addCookies([
        {
          url: base.replace("http:", "https:"),
          name: a.split("=")[0],
          value: a.split("=")[1],
          secure: true,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
    const dist = resolve("web/dist");
    await page.route(base + "/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.startsWith("/api/")) return route.continue();
      const file = resolve(
        dist,
        extname(pathname) ? "." + pathname : "index.html",
      );
      if (!file.startsWith(dist + sep)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.goto(base + "/photos");
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.getByText("New album", { exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill("Weekend");
    await button("Create album").click();
    await page.getByRole("heading", { name: "Weekend" }).waitFor();
    const image = { name: "sample.png", mimeType: "image/png", buffer: png };
    await page
      .locator('input[type="file"]')
      .setInputFiles([
        image,
        { ...image, name: "broken.png", buffer: Buffer.from("invalid") },
        { ...image, name: "next.png" },
      ]);
    await page.getByText("Failed", { exact: true }).waitFor();
    await button("Open photo").nth(1).waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      true,
    );
    await button("Open photo").first().click();
    await button("Next").waitFor();
    await page.keyboard.press("ArrowRight");
    await button("Enlarge").click();
    await page.getByLabel("Caption", { exact: true }).fill("Morning");
    await page.getByLabel("Alternative text", { exact: true }).fill("Blue sky");
    await button("Save details").click();
    await page
      .locator("dialog")
      .getByText("Morning", { exact: true })
      .waitFor();
    await page.getByText("Set portrait", { exact: true }).click();
    await page.getByLabel("Horizontal crop").fill("25");
    const saved = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" && r.url() === base + "/api/v1/photos",
    );
    await button("Use portrait").click();
    assert.equal((await saved).status(), 200);
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "hidden" });
    await button("Blue sky").click();
    await button("Move to trash").click();
    await page.locator("dialog").waitFor({ state: "hidden" });
    await button("Trash").click();
    await button("Restore").click();
    await page.getByText("No photos here yet.").waitFor();
    await button("Weekend").click();
    await button("Blue sky").waitFor();
    console.log(
      "PASS: live photo browser, mobile layout, mixed batch, keyboard, captions, portrait, trash and restore",
    );
  } finally {
    await browser.close();
  }
}
