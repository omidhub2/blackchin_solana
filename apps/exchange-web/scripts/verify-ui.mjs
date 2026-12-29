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
  await click("Language");
  await page.locator('a[href="#deposit"]').click();
  await click("Enable demo MFA");
  await expect(page.locator("dialog .primary")).toBeDisabled();
  await confirm();
  await click("Close");
  await page.getByLabel("Amount").fill("100000");
  await page.getByLabel("Source account").selectOption({ index: 1 });
  await click("PAYA");
  await page.getByLabel("Demo MFA").fill("DEMO");
  await click("Confirm simulation");
  await expect(page.locator(".transfer-history li")).toHaveCount(1);
  await click("Crypto");
  async function getId(coin, chain) {
    await page.getByLabel("Asset").selectOption(coin);
    await page.getByLabel("Network").selectOption(chain);
    await page.getByLabel("Demo MFA").fill("DEMO");
    await click("Get demo deposit ID");
    return page.locator(".transfer-result code").innerText();
  }
  const id = await getId("USDT", "bsc");
  expect(await getId("BNB", "bsc")).toBe(id);
  expect(await getId("USDT", "ethereum")).not.toBe(id);
  await page.locator('a[href="#withdraw"]').click();
  await page.getByLabel("Destination IBAN").selectOption({ index: 1 });
  await page.getByLabel("Demo MFA").fill("DEMO");
  await click("100,000,000");
  await expect(
    page.getByRole("button", { name: "Confirm simulation" }),
  ).toBeDisabled();
  await click("1,000,000");
  await page.getByLabel("Demo MFA").fill("DEMO");
  await click("Confirm simulation");
  await expect(page.locator(".transfer-history li")).toHaveCount(1);
  await page.screenshot({
    path: "test-artifacts/withdraw.png",
    fullPage: true,
  });
  await page.locator('a[href="#home"]').click();
  await click("Theme");
  await page.getByLabel("Quantity").fill("0.01");
  await expect(
    page.getByRole("button", { name: "Review buy ETH", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("Order network").selectOption("ethereum");
  await click("Review buy ETH");
  await confirm();
  await page.locator('a[href="#trade"]').click();
  await page.getByRole("button", { name: "5m", exact: true }).click();
  await page
    .locator(".chart-canvas canvas")
    .first()
    .waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Line chart", exact: true }).click();
  await page.getByRole("button", { name: "MA 20", exact: true }).click();
  await page.getByRole("button", { name: "Candles", exact: true }).click();
  await page.getByRole("button", { name: "Expand chart", exact: true }).click();
  await expect(page.locator(".chart-expanded")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".chart-expanded")).toHaveCount(0);

  for (const indicator of ["EMA 50", "BB 20", "RSI 14", "MACD"]) {
    await page.getByRole("button", { name: indicator, exact: true }).click();
    await expect(
      page.getByRole("button", { name: indicator, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  }
  await page
    .getByRole("button", { name: "Horizontal line", exact: true })
    .click();
  await page
    .locator(".chart-stage .chart-canvas")
    .click({ position: { x: 120, y: 140 } });
  await expect(
    page.getByRole("button", { name: "Undo drawing", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Trend line", exact: true }).click();
  await page
    .locator(".chart-stage .chart-canvas")
    .click({ position: { x: 110, y: 140 } });
  await expect(
    page.getByText("Choose the second point.", { exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(500);
  await page
    .locator(".chart-stage .chart-canvas")
    .click({ position: { x: 200, y: 170 } });
  await expect(page.locator(".chart-settings")).toContainText("2 drawings");
  await page.getByRole("button", { name: "Undo drawing", exact: true }).click();
  await expect(page.locator(".chart-settings")).toContainText("1 drawings");
  await page
    .getByRole("button", { name: "Clear drawings", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Undo drawing", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Chart cursor", exact: true }).click();
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Save chart image", exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe("ETH-chart.png");
  await click("Market depth");
  await expect(page.locator(".depth-plot svg")).toBeVisible();
  await click("Price");
  await click("Recent trades");
  await expect(page.locator(".recent-trade")).toHaveCount(16);
  await click("Order book");
  await page
    .locator(".book-filter")
    .getByRole("button", { name: "Bids", exact: true })
    .click();
  await expect(page.locator(".professional-depth button.down")).toHaveCount(0);
  await page
    .locator(".book-filter")
    .getByRole("button", { name: "Both", exact: true })
    .click();
  await page.locator(".professional-depth button.down").first().click();
  await expect(page.getByLabel("Limit price")).not.toHaveValue("");

  await page.setViewportSize({ width: 1680, height: 1000 });
  const positions = await Promise.all(
    [
      ".chart-panel",
      ".professional-depth",
      ".professional-terminal > .trade",
    ].map((selector) => page.locator(selector).boundingBox()),
  );
  expect(positions[0].x + positions[0].width).toBeLessThanOrEqual(
    positions[1].x,
  );
  expect(positions[1].x + positions[1].width).toBeLessThanOrEqual(
    positions[2].x,
  );
  await page.getByRole("button", { name: "Pause ticker", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Play ticker", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Play ticker", exact: true }).click();
  await page.screenshot({
    path: "test-artifacts/trading-layout.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.getByLabel("Order network").selectOption("ethereum");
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
  await expect(page.getByLabel("Asset")).toHaveValue("USDT");
  await expect(page.getByLabel("Network")).toHaveValue("ton");
  await page.locator('a[href="#wallet"]').click();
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
  await page.locator('a[href="#profile"]').click();
  await page.getByLabel("Display name").fill("Demo trader");
  await click("Save changes");
  await expect(page.locator(".account-banner h2")).toHaveText("Demo trader");
  await page
    .locator(".account-tabs")
    .getByRole("button", { name: "Verification", exact: true })
    .click();
  await page.getByRole("checkbox").check();
  await click("Continue");
  await page.locator('input[type="file"]').setInputFiles({
    name: "sample.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 demo"),
  });
  await click("Continue");
  await click("Submit demo verification");
  await expect(page.locator(".verification-status")).toContainText("pending");
  await page.locator('a[href="#security"]').click();
  await page
    .getByRole("button", { name: "Manage", exact: true })
    .nth(1)
    .click();
  await page.getByLabel("Security confirmation").fill("DEMO");
  await click("Confirm");
  await expect(page.getByText("WALWEL-DEMO", { exact: true })).toBeVisible();
  await page.screenshot({
    path: "test-artifacts/security.png",
    fullPage: true,
  });
  await page.locator('a[href="#help"]').click();
  await click("New ticket");
  await page
    .getByLabel("Subject", { exact: true })
    .fill("Deposit confirmation");
  await page
    .getByLabel("Message", { exact: true })
    .fill("Sample transfer needs checking.");
  await click("Create demo ticket");
  await expect(page.locator(".ticket-message")).toHaveCount(1);
  await page
    .getByLabel("Message", { exact: true })
    .fill("Additional sample detail.");
  await click("Send message");
  await expect(page.locator(".ticket-message")).toHaveCount(2);
  await click("Close ticket");
  await expect(page.getByLabel("Message", { exact: true })).toHaveCount(0);
  await click("Reopen ticket");
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-artifacts/ticket.png", fullPage: true });
  await click("Ticket list");
  await page.getByLabel("Search tickets").fill("Deposit");
  await expect(page.locator(".ticket-list li")).toHaveCount(1);
  for (const width of [375, 768, 1100]) {
    await page.setViewportSize({ width, height: 830 });
    for (const route of [
      "trade",
      "wallet",
      "markets",
      "home",
      "deposit",
      "withdraw",
      "profile",
      "security",
      "help",
    ]) {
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

  await page.setViewportSize({ width: 1440, height: 950 });
  await expect(page.locator("aside .brand-wordmark img")).toHaveAttribute(
    "src",
    "/brand/wordmark.png",
  );
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Preview session ended" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
  console.log("Exchange demo browser checks passed");
} finally {
  await browser.close();
}
