import { chromium, expect } from "@playwright/test";
const browser = await chromium.launch({ channel: "chromium" });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 950 },
  });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:3110/", { waitUntil: "networkidle" });
  const click = (s) =>
    page.getByRole("button", { name: s, exact: true }).click();
  const confirm = async () => {
    await page.getByLabel("Demo MFA").fill("DEMO");
    await page.locator("dialog .primary").click();
  };
  await page.screenshot({ path: "test-artifacts/home.png", fullPage: true });
  await click("واریز");
  await expect(page.locator("dialog .primary")).toBeDisabled();
  await confirm();
  async function deposit(coin, chain) {
    await page.locator("dialog select").first().selectOption(coin);
    await page.locator("dialog select").last().selectOption(chain);
    await confirm();
    const id = await page.locator("code").innerText();
    await click("Close");
    return id;
  }
  const id = await deposit("USDT", "bsc");
  await click("واریز");
  expect(await deposit("BNB", "bsc")).toBe(id);
  await click("واریز");
  expect(await deposit("USDT", "ethereum")).not.toBe(id);
  await click("Language");
  await click("Theme");
  await page.getByLabel("Quantity").fill("0.01");
  await click("Review buy ETH");
  await confirm();
  await page.locator('a[href="#trade"]').click();
  await click("Limit");
  await page.getByLabel("Limit price").fill("1000");
  await page.getByLabel("Quantity").fill("1");
  await click("Review buy ETH");
  await confirm();
  await click("Cancel");
  await expect(page.locator(".order")).toHaveCount(2);
  await page.screenshot({ path: "test-artifacts/trade.png", fullPage: true });
  await page.locator('a[href="#wallet"]').click();
  await page.locator('.network-tile[data-chain="ton"]').click();
  await expect(page.locator(".asset-tile")).toHaveCount(2);
  await page.getByLabel("Hide zero balances").check();
  await expect(page.locator(".asset-tile")).toHaveCount(1);
  await page
    .locator(".asset-tile")
    .getByRole("button", { name: "Deposit" })
    .click();
  await expect(page.locator("dialog select").first()).toHaveValue("USDT");
  await expect(page.locator("dialog select").last()).toHaveValue("ton");
  await click("Close");
  await page.getByLabel("Hide zero balances").uncheck();
  await page.screenshot({ path: "test-artifacts/wallet.png", fullPage: true });
  await page.locator('a[href="#trade"]').click();
  await expect(page.getByLabel("Asset")).toHaveValue("TON");
  await expect(page.getByLabel("Asset").locator("option")).toHaveCount(2);
  await page.getByLabel("Quantity").fill("0.1");
  await click("Review buy TON");
  await expect(
    page.getByRole("dialog").getByText("TON", { exact: true }),
  ).toBeVisible();
  await confirm();
  await expect(page.locator(".order").first()).toContainText("TON");
  await page.locator('.network-tile[data-chain=""]').click();
  for (const width of [375, 768, 1100]) {
    await page.setViewportSize({ width, height: 830 });
    for (const route of ["trade", "wallet", "markets", "home"]) {
      await page.evaluate((r) => (location.hash = r), route);
      await page.waitForTimeout(170);
      if (route === "home" && width === 375)
        await page.screenshot({
          path: "test-artifacts/mobile.png",
          fullPage: true,
        });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        route + " " + width,
      ).toBeLessThanOrEqual(width);
    }
  }
  expect(errors).toEqual([]);
  console.log("Exchange demo browser checks passed");
} finally {
  await browser.close();
}
