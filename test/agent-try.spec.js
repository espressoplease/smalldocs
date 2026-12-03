// @ts-check
const { test, expect } = require('@playwright/test');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

test.use({ serviceWorkers: 'block' });

function startIsolatedServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdocs-agent-try-'));
  const port = 4100 + Math.floor(Math.random() * 400);
  const origin = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      SDOCS_DEV: '1',
      ANALYTICS_ENABLED: '1',
      ANALYTICS_FLUSH_IMMEDIATE: '1',
      ANALYTICS_DB: path.join(dir, 'analytics.db'),
      SHORT_LINKS_DB: path.join(dir, 'short_links.db'),
      FEEDBACK_DB: path.join(dir, 'feedback.db'),
      CLOUD_SINGLE_PLAN_ENABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Server failed to start: ' + stderr)), 10000);
    proc.stdout.on('data', (chunk) => {
      if (String(chunk).includes('running at')) {
        clearTimeout(timer);
        resolve({
          origin,
          async close() {
            proc.kill('SIGTERM');
            await new Promise((r) => proc.once('exit', r));
            fs.rmSync(dir, { recursive: true, force: true });
          },
        });
      }
    });
    proc.stderr.on('data', (chunk) => { stderr += String(chunk); });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('Server exited early (' + code + '): ' + stderr));
    });
  });
}

test('full zero-install agent try flow: homepage copy -> guide -> curl upload -> open in browser -> analytics', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const srv = await startIsolatedServer();
  try {
    // 1. Main homepage renders the vertical grid layout without horizontal overflow
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(srv.origin + '/');
    await expect(page.locator('body')).toHaveClass(/home-grid/);
    await expect(page.locator('.hg-square-learn')).toBeVisible();
    await expect(page.locator('.hg-square-install')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    // 2. Navigate Learn More -> Try without installing, copy prompt, and post prompt_copy event
    await page.locator('.hg-square-learn').click();
    await page.locator('[data-hg-view="learn"] [data-hg-goto="learn-try"]').click();
    await expect(page.locator('#try [data-home-try]')).toBeVisible();
    const eventPromise = page.waitForResponse((r) => r.url().endsWith('/api/try/event') && r.status() === 204);
    await page.locator('#try [data-install-copy]').click();
    await eventPromise;
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain(srv.origin + '/api/try/guide');
    expect(copied).toContain(srv.origin + '/api/try?format=url');
    await expect(page.locator('#try [data-install-copy]')).toContainText('Copied');

    // 3. Agent fetches GET /api/try/guide
    const guideRes = await page.request.get(srv.origin + '/api/try/guide');
    expect(guideRes.status()).toBe(200);
    expect(guideRes.headers()['content-type']).toContain('text/markdown');
    const guideText = await guideRes.text();
    expect(guideText).toContain('/api/try?format=url');
    expect(guideText).toContain('/developers/authoring/cells.md');

    // 4. Agent POSTs raw Markdown with a spreadsheet and chart to POST /api/try
    const sampleDoc = [
      '# Agent Generated Brief',
      '',
      'Created via curl without installing the CLI.',
      '',
      '```cells',
      'Item,Price,Qty,Total',
      'Widget,12,4,=B2*C2',
      'Gadget,25,2,=B3*C3',
      'Grand Total,,,=SUM(D2:D3)',
      '```',
    ].join('\n');

    const createRes = await page.request.post(srv.origin + '/api/try', {
      headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
      data: sampleDoc,
    });
    expect(createRes.status()).toBe(201);
    const created = await createRes.json();
    expect(created.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(created.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{22}\?src=try#k=[A-Za-z0-9_-]+$/);
    expect(created.expires_in_days).toBe(365);

    // Also verify ?format=url and JSON body modes, plus invalid payloads
    const plainRes = await page.request.post(srv.origin + '/api/try?format=url', {
      headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
      data: '# Bare URL test\n',
    });
    expect(plainRes.status()).toBe(201);
    expect((await plainRes.text()).trim()).toMatch(/\/s\/[A-Za-z0-9_-]{22}\?src=try#k=/);

    const jsonRes = await page.request.post(srv.origin + '/api/try', {
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({ markdown: '# JSON body test\n' }),
    });
    expect(jsonRes.status()).toBe(201);

    const emptyRes = await page.request.post(srv.origin + '/api/try', {
      headers: { 'Content-Type': 'text/markdown' },
      data: '   ',
    });
    expect(emptyRes.status()).toBe(400);

    // 5. User opens the returned encrypted URL in the browser and sees the rendered SmallDoc
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(created.url);
    await expect(page.locator('#_sd_rendered h1')).toHaveText('Agent Generated Brief');
    await expect(page.locator('.sdoc-cells-grid')).toBeVisible();
    await expect(page.locator('.sdoc-cells-cell[data-r="3"][data-c="3"]')).toHaveText('98');
    expect(errors).toEqual([]);

    // 6. Verify analytics API and /analytics dashboard reflect all 4 funnel steps
    const dataRes = await page.request.get(srv.origin + '/analytics/data');
    expect(dataRes.status()).toBe(200);
    const analyticsData = await dataRes.json();
    expect(analyticsData.agentTry.totals).toEqual({
      prompt_copy: 1,
      guide_fetch: 1,
      doc_created: 3,
      doc_opened: 1,
    });

    await page.goto(srv.origin + '/analytics');
    await expect(page.locator('#agent-try-funnel')).toBeVisible();
    await expect(page.locator('#agent-try-summary')).toContainText('Prompts copied');
    await expect(page.locator('#agent-try-summary')).toContainText('Docs created');
    await expect(page.locator('#agent-try-days')).toBeVisible();
  } finally {
    await srv.close();
  }
});
