// @ts-check
const { test, expect } = require('@playwright/test');

test.use({ serviceWorkers: 'block' });

test('homepage renders sections in the expected vertical order on desktop and stacks cleanly on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/home-grid');

  await expect(page.locator('body')).toHaveClass(/home-grid/);
  await expect(page.locator('.hg-title')).toHaveText('SmallDocs');
  await expect(page.locator('.hg-left')).toContainText('Switch AI providers and keep the same document format.');
  await expect(page.locator('[data-featured-sample]')).toHaveCount(3);
  await expect(page.locator('#start .homepage-google')).toBeVisible();
  await expect(page.locator('#homepage-video #videocard')).toBeVisible();
  await expect(page.locator('#praise .praise-card')).toHaveCount(6);
  await expect(page.locator('#switch-agents .hg-provider-item')).toHaveCount(12);
  await expect(page.locator('#switch-agents')).toContainText('Pi');
  await expect(page.locator('#switch-agents')).toContainText('Zed');
  await expect(page.locator('#plain-markdown [data-home-markdown]')).toBeVisible();
  await expect(page.locator('#cloud-library .hg-lib-row')).toHaveCount(6);
  await expect(page.locator('#sharing [data-home-share]')).toBeVisible();
  await expect(page.locator('#learn')).toBeVisible();
  await expect(page.locator('#learn .learn-item')).toHaveCount(14);
  await expect(page.locator('#start-footer .homepage-google')).toBeVisible();
  await expect(page.locator('#talk-to-sales #teamsForm')).toBeVisible();

  // Clicking GitHub inside the rolling proof bubble follows the link
  await page.context().route('https://github.com/**', route => route.fulfill({ status: 200, body: 'ok' }));
  const [ghPopup] = await Promise.all([
    page.waitForEvent('popup'),
    page.locator('.hg-sticker-github a').click(),
  ]);
  expect(ghPopup.url()).toBe('https://github.com/espressoplease/smalldocs');
  await ghPopup.close();

  const layout = await page.evaluate(() => {
    const selectors = [
      '.hg-stickers',
      '.hg-title',
      '#samples',
      '#start',
      '#homepage-video',
      '#switch-agents',
      '#plain-markdown',
      '#cloud-library',
      '#sharing',
      '#praise',
      '#learn',
      '#start-footer',
      '#talk-to-sales',
    ];
    const tops = selectors.map(sel => document.querySelector(sel).getBoundingClientRect().top);
    const s1 = document.querySelector('.hg-sticker-installs').getBoundingClientRect();
    const s2 = document.querySelector('.hg-sticker-github').getBoundingClientRect();
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      tops,
      ordered: tops.every((val, i) => i === 0 || val > tops[i - 1]),
      flatBaseDelta: Math.abs(s1.bottom - s2.bottom),
    };
  });

  expect(layout.overflowX).toBe(false);
  expect(layout.ordered).toBe(true);
  expect(layout.flatBaseDelta).toBeLessThanOrEqual(4);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(mobileOverflow).toBe(false);
});

test('examples toggle, Install directly, Install MCP, and Talk to Sales all work inline', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/home-grid');

  // More examples link jumps to the full 14-sample block below Cloud library
  await page.locator('#all-samples-toggle').click();
  await expect(page).toHaveURL(/#learn$/);
  await expect(page.locator('#learn')).toBeVisible();
  await expect(page.locator('#learn .learn-item')).toHaveCount(14);

  // Both CTA blocks expose Google, email, Install directly, and Install MCP
  await expect(page.locator('[data-install-form]')).toHaveCount(2);
  await expect(page.locator('.homepage-mcp')).toHaveCount(2);

  const mcpMethod = page.locator('#start .homepage-mcp');
  await mcpMethod.locator('> summary').click();
  await expect(mcpMethod.locator('[data-install-field="mcp-prompt"]')).toContainText('Connect SmallDocs Cloud to this agent via MCP.');
  await expect(mcpMethod.locator('[data-install-field="mcp-url"]')).toContainText('/mcp');
  await expect(mcpMethod.locator('[data-install-field="mcp-claude"]')).toContainText('claude mcp add --transport http smalldocs');
  await expect(mcpMethod.locator('[data-install-field="mcp-codex"]')).toContainText('codex mcp add smalldocs --url');
  await expect(mcpMethod.locator('[data-install-field="mcp-antigravity"]')).toContainText('"mcpServers":{"smalldocs":{"url":');

  const directMethod = page.locator('#start .homepage-direct:not(.homepage-mcp):not(.homepage-try-disclosure)');
  await directMethod.locator('> summary').click();
  await expect(directMethod.locator('[data-home-install]')).toBeVisible();

  // Plain Markdown / Git diff toggle works interactively
  await expect(page.locator('[data-md-panel="source"]')).toBeVisible();
  await expect(page.locator('[data-md-panel="diff"]')).toBeHidden();
  await page.locator('[data-md-tab="diff"]').click();
  await expect(page.locator('[data-md-panel="diff"]')).toBeVisible();
  await expect(page.locator('[data-md-panel="source"]')).toBeHidden();

  // Interactive Cloud library: search, library switch, tag chip, and sharing popover
  await page.locator('[data-lib-search]').fill('oauth');
  await expect(page.locator('#cloud-library .hg-lib-row')).toHaveCount(1);
  await expect(page.locator('#cloud-library .hg-lib-row-title')).toHaveText('OAuth token refresh architecture');
  await page.locator('[data-lib-clear]').click();
  await expect(page.locator('#cloud-library .hg-lib-row')).toHaveCount(6);

  await page.locator('[data-lib-ws-btn]').click();
  await page.locator('[data-lib-ws="Engineering"]').click();
  await expect(page.locator('#cloud-library .hg-lib-row')).toHaveCount(2);
  await page.locator('[data-lib-clear]').click();

  await page.locator('[data-lib-tag="finance"]').click();
  await expect(page.locator('#cloud-library .hg-lib-row')).toHaveCount(3);
  await page.locator('[data-lib-clear]').click();

  await page.locator('[data-toggle-share="hiring"]').click();
  await page.locator('[data-set-access="hiring"][data-access-val="Public page"]').click();
  await expect(page.locator('[data-toggle-share="hiring"]')).toContainText('Public page');

  // Interactive Sharing block: switch team access, toggle member, verify public and private links visible
  await expect(page.locator('[data-share-public-box]')).toBeVisible();
  await expect(page.locator('[data-share-private-box]')).toBeVisible();
  await expect(page.locator('[data-share-self]')).toBeVisible();
  // Selecting the last remaining teammate automatically switches to Everyone
  await page.locator('[data-share-member="Alex Rivera"]').click();
  await expect(page.locator('[data-share-member="Alex Rivera"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-share-team="everyone"]')).toHaveAttribute('aria-checked', 'true');
  // Switching to Only you keeps Me visible and deselects all teammates
  await page.locator('[data-share-team="only-you"]').click();
  await expect(page.locator('[data-share-self]')).toBeVisible();
  await expect(page.locator('[data-share-member="Maya Patel"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-share-member="Sam Chen"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-share-member="Alex Rivera"]')).toHaveAttribute('aria-pressed', 'false');
  // Switching to Everyone highlights all teammates
  await page.locator('[data-share-team="everyone"]').click();
  await expect(page.locator('[data-share-member="Maya Patel"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-share-member="Sam Chen"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-share-member="Alex Rivera"]')).toHaveAttribute('aria-pressed', 'true');
});

test('referral link forwards referral code to both Google sign-in buttons', async ({ page }) => {
  const code = 'AbCdEfGhIjKlMnOpQrStUvWx';
  await page.goto('/home-grid?ref=' + code);
  const links = page.locator('.homepage-google');
  await expect(links).toHaveCount(2);
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('href', new RegExp('ref=' + code));
  }
});
