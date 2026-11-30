const { test, expect } = require('@playwright/test');
const { startFixture } = require('./cloud-onboarding-fixture');
test.use({ serviceWorkers: 'block' });
let f;
test.beforeEach(async () => { f = await startFixture({ singlePlan: true }); });
test.afterEach(async () => { await f.close(); });

async function document(markdown, source = { absolute_path: '/Users/alex/Work/<notes>&"/brief.md', relative_path: 'reports/brief.md' }) {
  const saved = await f.api('bob', '/api/cloud/v1/account/documents', 'POST', {
    account_id: f.team.workspaceId, filename: 'brief.md', markdown, source_file: source,
    idempotency_key: require('crypto').randomUUID() });
  expect(saved.status).toBe(201);
  f.store.setDocumentPermission({ userId: f.users.bob.id, documentId: saved.data.document.id, mode: 'everyone' });
  return { id: saved.data.document.id, source };
}
async function signIn(page, actor) {
  await page.context().addCookies([{ name: 'sdocs_cloud', value: f.users[actor].sessionToken, url: f.origin }]);
}

test('creator paths survive a fresh browser load without duplicate filename or local-only claims', async ({ page, browser }) => {
  const doc = await document('---\nfile: brief.md\n---\n# Brief\n\nShared content.\n');
  await signIn(page, 'bob');
  await page.goto(f.origin + '/docs?cloud-document=' + doc.id);
  const card = page.locator('#_sd_sdocs-file-info');
  await expect(page.locator('#_sd_rendered h1')).toHaveText('Brief');
  await expect(card.locator('[data-key="fullPath"] .fic-value')).toHaveText(doc.source.absolute_path);
  await expect(card.locator('[data-key="path"] .fic-value')).toHaveText(doc.source.relative_path);
  await expect(card.locator('.fic-row').first()).toHaveClass(/fic-row-cloud/);
  await expect(card.locator('[data-key="title"] .fic-value')).toHaveText('Brief');
  await expect(card.locator('[data-key="cloudId"] .fic-value')).toHaveText(doc.id);
  await expect(page.locator('#_sd_btn-metadata, #_sd_metadata-panel')).toHaveCount(0);
  await expect(card.locator('[data-key="file"]')).toHaveCount(0);
  await expect(card.locator('[data-key="fullPath"] .fic-local-tag')).toHaveCount(0);
  await expect(card.locator('.fic-privacy-note')).toBeHidden();
  expect(await page.evaluate(() => window.SDocs.localMeta)).toEqual({});
  expect(await page.evaluate(() => window.SDocs.currentMeta)).not.toHaveProperty('source_file');
  expect(await page.evaluate(() => window.SDocs.currentMarkdown?.() || window.SDocs.currentBody)).not.toContain(doc.source.absolute_path);
  await page.reload();
  await expect(card).toBeVisible();
  await expect(card.locator('[data-key="fullPath"] .fic-value')).toHaveText(doc.source.absolute_path);
  const fresh = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const other = await fresh.newPage(); await signIn(other, 'member');
    let payload;
    other.on('response', async response => { if (new URL(response.url()).pathname === '/api/cloud/v1/documents/' + doc.id) payload = await response.json(); });
    await other.goto(f.origin + '/docs?cloud-document=' + doc.id);
    await expect(other.locator('#_sd_rendered h1')).toHaveText('Brief');
    await expect(other.locator('#_sd_sdocs-file-info [data-key="file"]')).toContainText('brief.md');
    await expect(other.locator('#_sd_sdocs-file-info [data-key="cloudId"] .fic-value')).toHaveText(doc.id);
    await expect(other.locator('#_sd_sdocs-file-info [data-key="fullPath"], #_sd_sdocs-file-info [data-key="path"]')).toHaveCount(0);
    await expect.poll(() => !!payload).toBe(true);
    expect(payload.document).not.toHaveProperty('source_file');
    expect(JSON.stringify(payload)).not.toContain('/Users/alex');
    expect(await other.locator('body').innerHTML()).not.toContain('/Users/alex');
  } finally { await fresh.close(); }
});

test('whole-file code views use the same creator-only paths', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const doc = await document('```javascript\nconst answer = 42;\n```\n');
  await signIn(page, 'bob');
  await page.goto(f.origin + '/docs?cloud-document=' + doc.id);
  await expect(page.locator('#_sd_rendered pre')).toContainText('const answer = 42;');
  await page.evaluate(() => window.SDocs.codeFocus.open(window.SDocs.renderedEl.querySelector('pre')));
  const fileInfo = page.locator('.sdoc-cf-fileinfo');
  await expect(fileInfo).toBeVisible();
  await expect(fileInfo).toContainText(doc.id);
  await fileInfo.getByRole('button', { name: 'Copy cloud id', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('SmallDocs Cloud ID: ' + doc.id);
  await expect(fileInfo).toContainText(doc.source.absolute_path);
  await expect(fileInfo).toContainText(doc.source.relative_path);
  await expect(fileInfo.locator('.sdoc-cf-localtag')).toHaveCount(0);
  await expect(fileInfo.locator('.sdoc-cf-filabel', { hasText: 'Filename' })).toHaveCount(0);
});

for (const width of [1440, 390, 320]) {
  test('file information wraps and copies complete paths and title at ' + width, async ({ page, context }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const title = 'A complete title with <angle brackets> & symbols ' + 'and more detail '.repeat(12).trim();
    const source = { absolute_path: '/Users/alex/Work/' + 'UnbrokenFolderName'.repeat(12) + '/<notes>&"/brief.md', relative_path: 'reports/Research notes/brief.md' };
    const doc = await document('---\ntitle: Different front matter title\nfile: brief.md\n---\n# ' + title.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '\n\nShared content.\n', source);
    await signIn(page, 'bob');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(f.origin + '/docs?cloud-document=' + doc.id);
    await expect(page.locator('#_sd_rendered h1')).toContainText('A complete title');
    const panel = page.locator('#_sd_sdocs-file-info');
    await expect(panel.locator('.fic-row').first()).toHaveClass(/fic-row-cloud/);
    await expect(panel.locator('.fic-row-cloud > .fic-label')).toHaveText('Library');
    const starts = await panel.evaluate(el => [el.querySelector('.sdoc-cloud-lab-pills'), el.querySelector('[data-key="title"] .fic-value')].map(value => value.getBoundingClientRect().left));
    expect(Math.abs(starts[0] - starts[1])).toBeLessThan(1);
    for (const [label, displayed, copied] of [
      ['document title', title, title],
      ['Cloud ID', doc.id, 'SmallDocs Cloud ID: ' + doc.id],
      ['absolute path', source.absolute_path, source.absolute_path],
      ['relative path', source.relative_path, source.relative_path],
    ]) {
      const copy = panel.getByRole('button', { name: 'Copy ' + label, exact: true });
      await expect(copy.locator('..').locator('.fic-value')).toHaveText(displayed);
      await copy.click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(copied);
      await expect(copy.locator('svg polyline')).toHaveAttribute('points', '20 6 9 17 4 12');
    }
    const geometry = await panel.locator('[data-key="fullPath"] .fic-value').evaluate(el => {
      const box = el.getBoundingClientRect(), style = getComputedStyle(el);
      return { height: box.height, lineHeight: parseFloat(style.lineHeight), client: el.clientWidth, scroll: el.scrollWidth, right: box.right };
    });
    expect(geometry.height).toBeGreaterThan(geometry.lineHeight * 2);
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
    expect(geometry.right).toBeLessThan(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('file-info-' + width + '.png') });
    await page.getByRole('button', { name: 'Share document', exact: true }).click();
    await expect(panel.locator('[data-key="title"] .fic-value')).toHaveText(title);
    expect(errors).toEqual([]);
  });
}

test('file information follows remote edits and leaves document access controls usable', async ({ page }) => {
  const doc = await document('# First title\n\nA passage.\n');
  await signIn(page, 'bob');
  await page.goto(f.origin + '/docs?cloud-document=' + doc.id);
  await expect(page.locator('#_sd_rendered h1')).toHaveText('First title');
  const current = await f.api('bob', '/api/cloud/v1/documents/' + doc.id + '/head');
  const saved = await f.api('bob', '/api/cloud/v1/documents/' + doc.id + '/revisions', 'POST', {
    markdown: '# Revised title\n\nA revised passage.\n', expected_head_revision_id: current.data.document.current_revision_id,
    idempotency_key: require('crypto').randomUUID(),
  });
  expect(saved.status).toBe(201);
  await page.evaluate(() => SDocs.checkCloudNow());
  await expect(page.getByRole('button', { name: 'Copy document title', exact: true }).locator('..').locator('.fic-value')).toHaveText('Revised title');
  await page.locator('[data-cloud-open="access"]').click();
  await expect(page.locator('body')).toHaveClass(/cloud-lab-mode/);
  await expect(page.locator('[data-key="title"] .fic-value')).toHaveText('Revised title');
  await page.getByRole('button', { name: 'Share document', exact: true }).click();
  await expect(page.locator('body')).not.toHaveClass(/cloud-lab-mode/);
  await expect(page.locator('#_sd_share-panel')).toBeVisible();
});

test('private copies omit the creator paths from file information, including in the creator tab', async ({ page, browser }) => {
  const doc = await document('# Shareable title\n\nA passage.\n');
  await signIn(page, 'bob');
  await page.goto(f.origin + '/docs?cloud-document=' + doc.id);
  await expect(page.getByRole('button', { name: 'Copy absolute path', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Share document', exact: true }).click();
  await page.getByRole('button', { name: 'Private link', exact: true }).click();
  await page.getByRole('button', { name: 'Create private link', exact: true }).click();
  const privateUrl = await page.getByRole('group', { name: 'Private URL', exact: true }).locator('.sdoc-panel-value-text').textContent();
  const guest = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const reader = await guest.newPage();
    for (const target of [reader, page]) {
      await target.goto(privateUrl);
      await expect(target.locator('#_sd_rendered h1')).toHaveText('Shareable title');
      await expect(target.getByRole('button', { name: 'Copy document title', exact: true }).locator('..').locator('.fic-value')).toHaveText('Shareable title');
      await expect(target.locator('[data-key="cloudId"]')).toHaveCount(0);
      await expect(target.locator('[data-key="fullPath"], [data-key="path"]')).toHaveCount(0);
      expect(await target.locator('body').innerHTML()).not.toContain('/Users/alex');
    }
  } finally { await guest.close(); }
});

test('file information falls back to the saved title and reports copy failures', async ({ page }) => {
  const doc = await document('---\ntitle: A saved title\n---\nA passage without a heading.\n', {});
  await signIn(page, 'bob');
  await page.goto(f.origin + '/docs?cloud-document=' + doc.id);
  await expect(page.locator('#_sd_rendered')).toContainText('A passage without a heading.');
  const title = page.getByRole('button', { name: 'Copy document title', exact: true });
  await expect(title.locator('..').locator('.fic-value')).toHaveText('A saved title');
  await page.evaluate(() => { SDocs.copyWithIconFeedback = () => Promise.reject(new Error('Clipboard unavailable')); });
  await title.click();
  await expect(page.locator('#_sd_sdocs-file-info .fic-copy-status')).toHaveText('Could not copy. Select the text to copy it.');
});
