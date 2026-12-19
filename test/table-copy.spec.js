const { test, expect } = require('@playwright/test');

const TABLE = [
  '| Name | Notes |',
  '|---|---|',
  '| Ada | Hello, world |',
  '| Grace | Said "yes" |',
].join('\n');

async function loadTable(page) {
  await page.addInitScript(() => {
    window.__copiedText = null;
    window.__copiedPngPart = null;
    window.ClipboardItem = function (parts) { this.parts = parts; };
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text) => { window.__copiedText = text; return Promise.resolve(); },
        write: (items) => {
          window.__copiedPngPart = items[0].parts['image/png'];
          return Promise.resolve();
        }
      },
      configurable: true,
    });
  });
  await page.goto('/docs');
  await page.waitForSelector('#_sd_rendered');
  await page.evaluate((markdown) => window.SDocs.loadText(markdown, 'table-copy-test.md'), TABLE);
}

async function copiedText(page) {
  return page.evaluate(() => window.__copiedText);
}

async function copiedPngInfo(page) {
  return page.evaluate(async () => {
    const bitmap = await createImageBitmap(window.__copiedPngPart);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const colors = new Set();
    for (let i = 0; i < pixels.length; i += Math.max(4, Math.floor(pixels.length / 400 / 4) * 4)) {
      colors.add(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]},${pixels[i + 3]}`);
    }
    bitmap.close();
    return { width: canvas.width, height: canvas.height, colors: colors.size };
  });
}

test('markdown tables expose one persistent copy control above the table', async ({ page }) => {
  await loadTable(page);
  const wrap = page.locator('#_sd_rendered .md-table-scroll');
  const toolbar = wrap.locator(':scope > .md-table-toolbar');
  const csvCopy = toolbar.locator('.table-copy-csv-btn');
  const pngCopy = toolbar.locator('.table-copy-png-btn');
  await expect(toolbar).toHaveCount(1);
  await expect(toolbar.locator('.table-copy-btn')).toHaveCount(2);
  await expect(csvCopy).toHaveAttribute('aria-label', 'Copy table as CSV');
  await expect(pngCopy).toHaveAttribute('aria-label', 'Copy table as PNG');
  await expect(csvCopy.locator('.table-copy-label')).toHaveText('CSV');
  await expect(pngCopy.locator('.table-copy-label')).toHaveText('PNG');
  await expect(csvCopy).toHaveCSS('opacity', '0.7');
  await expect(toolbar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(toolbar).toHaveCSS('border-top-left-radius', '6px');
  await expect(toolbar).toHaveCSS('border-top-right-radius', '6px');
  await expect(csvCopy).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(pngCopy).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('table colors and copy chrome switch between light and dark defaults', async ({ page }) => {
  await loadTable(page);
  await page.evaluate(() => window.SDocs.switchThemeAndUpdate('light'));
  await page.locator('#_sd_btn-theme').click();
  await expect(page.locator('#_sd_rendered thead th').first()).toHaveCSS('background-color', 'rgb(44, 41, 38)');
  await expect(page.locator('#_sd_rendered tbody tr').first().locator('td').first()).toHaveCSS('background-color', 'rgb(44, 42, 38)');
  await expect(page.locator('#_sd_rendered tbody tr').nth(1).locator('td').first()).toHaveCSS('background-color', 'rgb(36, 34, 32)');
  await expect(page.locator('#_sd_rendered tbody td').first()).toHaveCSS('color', 'rgb(231, 229, 226)');
  await expect(page.locator('.md-table-toolbar')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('.table-copy-csv-btn')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('.table-copy-png-btn')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  await page.locator('#_sd_btn-theme').click();
  await expect(page.locator('#_sd_rendered thead th').first()).toHaveCSS('background-color', 'rgb(244, 241, 237)');
  await expect(page.locator('#_sd_rendered tbody tr').first().locator('td').first()).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.locator('#_sd_rendered tbody tr').nth(1).locator('td').first()).toHaveCSS('background-color', 'rgb(250, 250, 248)');
  await expect(page.locator('#_sd_rendered tbody td').first()).toHaveCSS('color', 'rgb(28, 25, 23)');
});

test('table colors retain separate light and dark overrides', async ({ page }) => {
  await loadTable(page);
  await page.evaluate(() => {
    window.SDocs.switchThemeAndUpdate('light');
    const header = document.getElementById('_sd_ctrl-table-header-bg');
    header.value = '#123456';
    header.dispatchEvent(new Event('input', { bubbles: true }));
  });

  await page.locator('#_sd_btn-theme').click();
  await page.evaluate(() => {
    const header = document.getElementById('_sd_ctrl-table-header-bg');
    header.value = '#abcdef';
    header.dispatchEvent(new Event('input', { bubbles: true }));
  });

  await page.locator('#_sd_btn-theme').click();
  await expect(page.locator('#_sd_rendered thead th').first()).toHaveCSS('background-color', 'rgb(18, 52, 86)');
  await page.locator('#_sd_btn-theme').click();
  await expect(page.locator('#_sd_rendered thead th').first()).toHaveCSS('background-color', 'rgb(171, 205, 239)');
});

test('table copy writes CSV and uses tick feedback', async ({ page }) => {
  await loadTable(page);
  const copy = page.locator('.table-copy-csv-btn');
  await copy.click();
  await expect.poll(() => copiedText(page)).toBe(
    'Name,Notes\nAda,"Hello, world"\nGrace,"Said ""yes"""'
  );
  await expect(copy.locator('polyline')).toHaveCount(1);
  await page.waitForTimeout(1600);
  await expect(copy.locator('polyline')).toHaveCount(0);
});

test('table PNG copy writes a rendered image and uses tick feedback', async ({ page }) => {
  await loadTable(page);
  const copy = page.locator('.table-copy-png-btn');
  await copy.click();
  await expect.poll(() => page.evaluate(() => ({
    type: window.__copiedPngPart && window.__copiedPngPart.type,
    size: window.__copiedPngPart && window.__copiedPngPart.size
  }))).toEqual({ type: 'image/png', size: expect.any(Number) });
  expect(await page.evaluate(() => window.__copiedPngPart.size)).toBeGreaterThan(0);
  const image = await copiedPngInfo(page);
  expect(image.width).toBeGreaterThan(200);
  expect(image.height).toBeGreaterThan(100);
  expect(image.colors).toBeGreaterThan(2);
  await expect(copy.locator('polyline')).toHaveCount(1);
  await expect(copy.locator('.table-copy-label')).toHaveText('PNG');
  await page.waitForTimeout(1600);
  await expect(copy.locator('polyline')).toHaveCount(0);
});

test('combined in-cell copy controls highlight without moving the table', async ({ page }) => {
  await loadTable(page);
  const wrapper = page.locator('#_sd_rendered .md-table-scroll');
  const table = wrapper.locator('table');
  const before = await wrapper.boundingBox();
  const header = table.locator('th').last();
  await header.hover();
  const column = header.getByRole('button', { name: 'Copy column', exact: true });
  await column.hover();
  await expect(column.locator('svg')).toHaveAttribute('viewBox', '0 0 40 24');
  await expect(column.locator('path').last()).toHaveAttribute('d', 'M31 6v12m5-5-5 5-5-5');
  await expect(table.locator('.sdoc-table-copy-preview')).toHaveCount(3);
  expect(await wrapper.boundingBox()).toEqual(before);
  await column.click();
  await expect.poll(() => copiedText(page)).toBe('Notes\n"Hello, world"\n"Said ""yes"""');
  await expect(column.locator('svg')).toHaveAttribute('viewBox', '0 0 40 24', { timeout: 3000 });
  await table.locator('td').first().hover();
  const row = table.locator('tbody tr').first().getByRole('button', { name: 'Copy row', exact: true });
  await row.focus();
  await expect(table.locator('.sdoc-table-copy-preview')).toHaveCount(2);
  await expect(row.locator('svg')).toHaveAttribute('viewBox', '0 0 40 24');
  expect(await wrapper.boundingBox()).toEqual(before);
  const inside = await table.locator('.table-part-copy-btn').evaluateAll(buttons => buttons.every(button => {
    const cell = button.closest('th, td').getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    return rect.left >= cell.left && rect.right <= cell.right && rect.top >= cell.top && rect.bottom <= cell.bottom;
  }));
  expect(inside).toBe(true);
  const layout = await table.evaluate(el => {
    const cells = Array.from(el.querySelectorAll('th, td'));
    const controls = Array.from(el.querySelectorAll('.table-part-copy-btn'));
    return {
      normalPadding: cells.every(cell => getComputedStyle(cell).paddingRight === '12px'),
      topRight: controls.every(btn => getComputedStyle(btn).top === '4px'),
    };
  });
  expect(layout).toEqual({ normalPadding: true, topRight: true });
});

test('table copy controls yield to table comment controls in comment mode', async ({ page }) => {
  await loadTable(page);
  await page.evaluate(() => window.SDocs.setMode('comment'));
  const copies = page.locator('.table-copy-btn');
  await expect(copies).toHaveCount(2);
  await expect(copies.first()).toHaveCSS('opacity', '0');
  await expect(copies.first()).toHaveCSS('pointer-events', 'none');
  await expect(copies.last()).toHaveCSS('opacity', '0');
  await expect(copies.last()).toHaveCSS('pointer-events', 'none');
  await expect(page.locator('.md-table-toolbar')).toHaveCSS('height', '0px');
  await expect(page.locator('.sdoc-table-table-add')).toHaveCount(1);
});

test('hover and keyboard copy a cell, row or column without changing source or including controls', async ({ page }) => {
  await loadTable(page);
  const cell = page.locator('tbody tr').first().locator('td').nth(1);
  await expect(cell.getByRole('button', { name: 'Copy cell', exact: true })).toHaveCSS('opacity', '0');
  await cell.hover({ position: { x: 10, y: 12 } });
  const copyCell = cell.getByRole('button', { name: 'Copy cell', exact: true });
  await expect(copyCell).toHaveCSS('opacity', '0.45');
  await copyCell.hover();
  await expect(copyCell).toHaveCSS('opacity', '1');
  await copyCell.click();
  await expect.poll(() => copiedText(page)).toBe('"Hello, world"');
  await expect(copyCell.locator('polyline')).toHaveCount(1);
  const row = page.locator('tbody tr').first();
  await row.locator('td').first().hover();
  const copyRow = row.getByRole('button', { name: 'Copy row', exact: true });
  await copyRow.hover();
  await expect(row.locator('.sdoc-table-copy-preview')).toHaveCount(2);
  await copyRow.click();
  await expect.poll(() => copiedText(page)).toBe('Ada,"Hello, world"');
  const copyColumn = page.locator('thead th').last().getByRole('button', { name: 'Copy column', exact: true });
  await copyColumn.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => copiedText(page)).toBe('Notes\n"Hello, world"\n"Said ""yes"""');
  expect(await page.evaluate(() => SDocs.currentBody)).toBe(TABLE);
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => SDocs.setMode('comment'));
    await expect(page.locator('.table-part-copy-btn').first()).toHaveCSS('visibility', 'hidden');
    await page.evaluate(() => SDocs.setMode('read'));
    await expect(page.locator('.table-part-copy-btn')).toHaveCount(11);
  }
  await page.locator('.table-copy-csv-btn').click();
  await expect.poll(() => copiedText(page)).toBe('Name,Notes\nAda,"Hello, world"\nGrace,"Said ""yes"""');
});

test('formatted values, empty cells and horizontally scrolled table parts copy on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loadTable(page);
  const markdown = '| **Service** | Region | Long ownership label | Notes |\n|---|---|---|---|\n| [API](https://example.org) | Europe | Platform | Check `input` and \\| values |\n| Worker | America | Operations | |\n';
  await page.evaluate(body => { SDocs.loadText(body); SDocs.setAllSectionsOpen(true); }, markdown);
  await page.locator('.md-table-scroll').evaluate(el => { el.scrollLeft = el.scrollWidth; });
  const cell = page.locator('tbody tr').first().locator('td').last();
  await cell.hover(); await cell.getByRole('button', { name: 'Copy cell', exact: true }).click();
  await expect.poll(() => copiedText(page)).toBe('Check input and | values');
  const empty = page.locator('tbody tr').last().locator('td').last();
  await empty.hover(); await empty.getByRole('button', { name: 'Copy cell', exact: true }).click();
  await expect.poll(() => copiedText(page)).toBe('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => SDocs.currentBody)).toBe(markdown);
});

test('failed part copies report failure without a success tick or source mutation', async ({ page }) => {
  await loadTable(page);
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('Denied')); });
  const cell = page.locator('tbody td').first(); await cell.hover();
  const copy = cell.locator('.table-copy-cell-btn');
  await copy.click();
  await expect(copy).toHaveAttribute('title', 'Copy failed. Try again.');
  await expect(page.getByRole('status').filter({ hasText: 'Copy failed. Try again.' })).toBeVisible();
  await expect(copy.locator('polyline')).toHaveCount(0);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }));
  await copy.click();
  await expect(page.getByRole('status').filter({ hasText: 'Not supported' })).toBeVisible();
  expect(await page.evaluate(() => SDocs.currentBody)).toBe(TABLE);
});

test.describe('touch table copies', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test('a header tap reaches its in-cell column copy control', async ({ page }) => {
    await loadTable(page);
    await page.evaluate(markdown => SDocs.loadText(markdown + '\n\nAfter the table.'), TABLE);
    const toolbar = page.locator('#_sd_rendered .md-table-toolbar');
    await expect(toolbar).toHaveCSS('height', '35px');
    await page.locator('thead th').last().tap();
    await expect(toolbar).toHaveCSS('height', '35px');
    await page.locator('thead th').last().getByRole('button', { name: 'Copy column', exact: true }).tap();
    await expect.poll(() => copiedText(page)).toBe('Notes\n"Hello, world"\n"Said ""yes"""');
    await page.locator('#_sd_rendered p').filter({ hasText: 'After the table.' }).tap();
    await expect(toolbar).toHaveCSS('height', '35px');
  });
});

test('table columns keep short values unwrapped without bloating narrow columns', async ({ page }) => {
  await loadTable(page);
  const md = [
    '| # | Service | Region | p95 | Error rate | Notes |',
    '|---|---|---|---|---|---|',
    '| 1 | API gateway | eu-west | 18 ms | 0.02% | Handles auth and rate limits for all clients |',
    '| 2 | Worker queue | us-east | 42 ms | 0.11% | Retries webhook deliveries with backoff |',
  ].join('\n');
  await page.evaluate(body => { window.SDocs.loadText(body, 'wide-table.md'); window.SDocs.setAllSectionsOpen(true); }, md);
  const stats = await page.locator('#_sd_rendered table').evaluate(table => {
    const headerRow = Array.from(table.rows[0].cells);
    const bodyRow = Array.from(table.rows[1].cells);
    const singleLine = cell => {
      const range = document.createRange();
      range.selectNodeContents(cell.firstChild);
      return range.getClientRects().length === 1;
    };
    const td0 = bodyRow[0];
    const td0Rect = td0.getBoundingClientRect();
    const rowBtnRect = td0.querySelector('.table-copy-row-btn').getBoundingClientRect();
    const cornerRowBtnRect = headerRow[0].querySelector('.table-copy-row-btn').getBoundingClientRect();
    const tableRect = table.getBoundingClientRect();
    return {
      indexColWidth: headerRow[0].getBoundingClientRect().width,
      notesWidth: headerRow[5].getBoundingClientRect().width,
      regionSingleLine: singleLine(bodyRow[2]),
      p95SingleLine: singleLine(bodyRow[3]),
      errorHeaderSingleLine: singleLine(headerRow[4]),
      rowBtnInsideCell: rowBtnRect.left >= td0Rect.left && rowBtnRect.right <= td0Rect.right,
      cornerRowBtnNotClipped: cornerRowBtnRect.left >= tableRect.left,
    };
  });
  expect(stats.indexColWidth).toBeGreaterThanOrEqual(62);
  expect(stats.indexColWidth).toBeLessThan(76);
  expect(stats.notesWidth).toBeGreaterThanOrEqual(150);
  expect(stats.regionSingleLine).toBe(true);
  expect(stats.p95SingleLine).toBe(true);
  expect(stats.errorHeaderSingleLine).toBe(true);
  expect(stats.rowBtnInsideCell).toBe(true);
  expect(stats.cornerRowBtnNotClipped).toBe(true);
});
