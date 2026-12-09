// @ts-check
const { test, expect } = require('@playwright/test');

test.use({ serviceWorkers: 'block' });

test('grid homepage keeps vertical layout on desktop and stacks cleanly on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/home-grid');

  await expect(page.locator('body')).toHaveClass(/home-grid/);
  await expect(page.locator('.hg-title')).toHaveText('SmallDocs');
  await expect(page.locator('[data-featured-sample]')).toHaveCount(3);
  await expect(page.locator('.hg-square-learn')).toBeVisible();
  await expect(page.locator('.hg-square-learn .hg-square-dots > span')).toHaveCount(5);
  await expect(page.locator('.hg-square-install')).toBeVisible();

  // Clicking GitHub inside the rolling proof bubble follows the link
  await page.context().route('https://github.com/**', route => route.fulfill({ status: 200, body: 'ok' }));
  const [ghPopup] = await Promise.all([
    page.waitForEvent('popup'),
    page.locator('.hg-sticker-github a').click(),
  ]);
  expect(ghPopup.url()).toBe('https://github.com/espressoplease/smalldocs');
  await ghPopup.close();

  const layout = await page.evaluate(() => {
    const left = document.querySelector('.hg-left').getBoundingClientRect();
    const stage = document.querySelector('.hg-stage').getBoundingClientRect();
    const showcase = document.querySelector('.hg-showcase').getBoundingClientRect();
    const sq1 = document.querySelector('.hg-square-learn').getBoundingClientRect();
    const sq2 = document.querySelector('.hg-square-install').getBoundingClientRect();
    const s1 = document.querySelector('.hg-sticker-installs').getBoundingClientRect();
    const s2 = document.querySelector('.hg-sticker-github').getBoundingClientRect();
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      verticalStack: stage.top >= left.bottom - 1,
      showcaseAboveSquares: showcase.bottom <= sq1.top + 1,
      sideBySideSquares: Math.abs(sq1.top - sq2.top) < 4 && sq2.left > sq1.right,
      flatBaseDelta: Math.abs(s1.bottom - s2.bottom),
    };
  });

  expect(layout.overflowX).toBe(false);
  expect(layout.verticalStack).toBe(true);
  expect(layout.showcaseAboveSquares).toBe(true);
  expect(layout.sideBySideSquares).toBe(true);
  expect(layout.flatBaseDelta).toBeLessThanOrEqual(4);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(mobileOverflow).toBe(false);
});

test('drill-down navigation, Install Now shortcut, Escape, and no scroll jump', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto('/home-grid');

  // Scroll slightly before clicking and confirm navigation does not jump scroll position
  await page.locator('.hg-square-learn').scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo({ top: Math.max(window.scrollY, 180), behavior: 'instant' }));
  const yBefore = await page.evaluate(() => window.scrollY);
  expect(yBefore).toBeGreaterThan(0);

  await page.locator('.hg-square-learn').click();
  await expect(page.locator('[data-hg-view="learn"]')).toBeVisible();
  await expect(page.locator('[data-hg-view="learn"] .hg-install-pill')).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(yBefore);

  // Why SmallDocs interactive carousel
  await page.locator('[data-hg-goto="learn-why"]').click();
  await expect(page.locator('[data-hg-view="learn-why"]')).toBeVisible();
  await expect(page.locator('[data-why-counter]')).toHaveText('1 of 8');
  await expect(page.locator('[data-why-slide="0"]')).toBeVisible();
  await page.locator('[data-why-next]').click();
  await expect(page.locator('[data-why-counter]')).toHaveText('2 of 8');
  await expect(page.locator('[data-why-slide="1"]')).toContainText('Make documents frequently.');
  await page.locator('[data-why-dot="3"]').click();
  await expect(page.locator('[data-why-slide="3"]')).toBeVisible();
  await expect(page.locator('[data-why-slide="3"] .learn-item')).toHaveCount(2);
  await page.locator('[data-why-dot="4"]').click();
  await expect(page.locator('[data-why-slide="4"] .learn-item')).toHaveCount(2);
  await page.locator('[data-why-dot="7"]').click();
  await expect(page.locator('[data-why-next]')).toHaveText('Back to Learn More');
  await expect(page.locator('[data-hg-view="learn-why"] .hg-install-pill')).toBeVisible();
  await page.locator('[data-why-next]').click();
  await expect(page.locator('[data-hg-view="learn"]')).toBeVisible();

  // Sample documents
  await page.locator('[data-hg-view="learn"] [data-hg-goto="learn-samples"]').click();
  await expect(page.locator('[data-hg-view="learn-samples"] .learn-item')).toHaveCount(14);
  await expect(page.locator('[data-hg-view="learn-samples"] .hg-install-pill')).toBeVisible();

  // Escape steps back to Learn More
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-hg-view="learn"]')).toBeVisible();

  // Praise from Hacker News
  await page.locator('[data-hg-goto="learn-praise"]').click();
  await expect(page.locator('[data-hg-view="learn-praise"] .praise-card')).toHaveCount(6);
  await expect(page.locator('[data-hg-view="learn-praise"] .hg-install-pill')).toBeVisible();

  // Blue Install Now pill jumps straight to Install Now screen
  await page.locator('[data-hg-view="learn-praise"] .hg-install-pill').click();
  await expect(page.locator('[data-hg-view="install"]')).toBeVisible();
  await expect(page.locator('[data-hg-view="install"] .homepage-google')).toBeVisible();
  await expect(page.locator('[data-hg-view="install"] [data-install-form]')).toBeVisible();
  await expect(page.locator('[data-hg-view="install"] .homepage-direct:not(.homepage-mcp) > summary')).toBeVisible();

  // Separate top-level Install MCP option sits directly beside Install directly
  const mcpMethod = page.locator('[data-hg-view="install"] .homepage-mcp');
  await expect(mcpMethod).toBeVisible();
  await mcpMethod.locator('> summary').click();
  await expect(mcpMethod.locator('[data-install-field="mcp-prompt"]')).toContainText('Connect SmallDocs Cloud to this agent via MCP.');
  await expect(mcpMethod.locator('[data-install-field="mcp-url"]')).toContainText('/mcp');
  await expect(mcpMethod.locator('[data-install-field="mcp-claude"]')).toContainText('claude mcp add --transport http smalldocs');
  await expect(mcpMethod.locator('[data-install-field="mcp-codex"]')).toContainText('codex mcp add smalldocs --url');
  await expect(mcpMethod.locator('[data-install-field="mcp-antigravity"]')).toContainText('"mcpServers":{"smalldocs":{"url":');

  // Talk to sales and back
  await page.locator('[data-hg-view="install"] [data-hg-goto="sales"]').click();
  await expect(page.locator('[data-hg-view="sales"] #teamsForm')).toBeVisible();
  await page.locator('[data-hg-view="sales"] .hg-back').click();
  await expect(page.locator('[data-hg-view="install"]')).toBeVisible();
});

test('referral link opens Install Now view directly and forwards referral code', async ({ page }) => {
  const code = 'AbCdEfGhIjKlMnOpQrStUvWx';
  await page.goto('/home-grid?ref=' + code);
  await expect(page.locator('[data-hg-view="install"]')).toBeVisible();
  await expect(page.locator('[data-hg-view="install"] .homepage-google')).toHaveAttribute('href', new RegExp('ref=' + code));
});
