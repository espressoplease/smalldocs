'use strict';

// End-to-end Playwright + CLI test for live Cloud feedback:
// - browser shows live "Agent waiting" + "Send to agent" bar via SSE when `sdoc cloud wait` attaches
// - form submission wakes `sdoc cloud wait` automatically with structured JSON diff
// - editing a textbox and clicking "Send to agent" flushes autosave and wakes `sdoc cloud wait`
// - one-shot `sdoc cloud feedback --since` returns the same structured diff without blocking

const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFixture } = require('./cloud-onboarding-fixture');
const credentials = require('../cli/lib/cloud-credentials');

const CLI_BIN = path.join(__dirname, '..', 'cli', 'bin', 'sdocs-dev.js');

test.use({ serviceWorkers: 'block' });

let f;
let tmpHome;

test.beforeEach(async () => {
  f = await startFixture({ singlePlan: true });
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sdoc-live-fb-'));
});

test.afterEach(async () => {
  if (f) await f.close();
  if (tmpHome) fs.rmSync(tmpHome, { recursive: true, force: true });
});

async function signIn(page, actor) {
  await page.context().clearCookies({ name: 'sdocs_cloud' });
  await page.context().addCookies([{ name: 'sdocs_cloud', value: f.users[actor].sessionToken, url: f.origin }]);
}

function setupCliEnv(actor) {
  const issued = f.auth._createCliCredential(f.users[actor].id, 'Live feedback test', Date.now());
  const sdocsHome = path.join(tmpHome, '.sdocs');
  fs.mkdirSync(sdocsHome, { recursive: true });
  const env = {
    ...process.env,
    HOME: tmpHome,
    SDOCS_HOME: sdocsHome,
    SDOCS_CLOUD_URL: f.origin,
    SDOCS_CLOUD_FILE_CREDENTIALS: '1',
    NO_UPDATE_NOTIFIER: '1',
    SDOCS_NO_SETUP: '1',
    SDOCS_NO_REFRESH: '1',
  };
  const prevHome = process.env.SDOCS_HOME;
  const prevFile = process.env.SDOCS_CLOUD_FILE_CREDENTIALS;
  process.env.SDOCS_HOME = sdocsHome;
  process.env.SDOCS_CLOUD_FILE_CREDENTIALS = '1';
  try {
    credentials.save(f.origin, {
      credential_id: issued.credentialId,
      user_id: f.users[actor].id,
      access_token: issued.accessToken,
      access_token_expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
      refresh_token: issued.refreshToken,
    });
  } finally {
    if (prevHome === undefined) delete process.env.SDOCS_HOME; else process.env.SDOCS_HOME = prevHome;
    if (prevFile === undefined) delete process.env.SDOCS_CLOUD_FILE_CREDENTIALS; else process.env.SDOCS_CLOUD_FILE_CREDENTIALS = prevFile;
  }
  return env;
}

function spawnCli(args, env) {
  const child = spawn(process.execPath, [CLI_BIN, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  const done = new Promise((resolve) => {
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  return { child, done, getStderr: () => stderr };
}

test('live Cloud feedback wakes CLI on form Submit and on Send to agent button', async ({ page }) => {
  const actor = 'bob';
  const env = setupCliEnv(actor);
  const initialMd = [
    '---',
    'title: Live feedback review',
    '---',
    '',
    '# Live feedback review',
    '',
    '```form',
    'id: launch-check',
    'fields:',
    '  - name: verdict',
    '    type: radio',
    '    label: Ship decision',
    '    options: [Ship, Hold]',
    '    default: Ship',
    '  - name: notes',
    '    type: textarea',
    '    label: Notes',
    '    rows: 3',
    'buttons:',
    '  - name: submit_review',
    '    label: Submit review',
    '```',
    '',
  ].join('\n');

  const created = await f.api(actor, '/api/cloud/v1/account/documents', 'POST', {
    account_id: f.team.workspaceId,
    filename: 'live-feedback.md',
    markdown: initialMd,
    idempotency_key: crypto.randomUUID(),
  });
  expect(created.status).toBe(201);
  const docId = created.data.document.id;
  const rev1 = created.data.document.current_revision_id;

  await signIn(page, actor);
  await page.goto(f.origin + '/docs?cloud-document=' + encodeURIComponent(docId));
  await expect(page.locator('#_sd_rendered h1')).toContainText('Live feedback review');
  // No agent watching yet -> waiting bar is absent or hidden.
  await expect(page.locator('#_sd_cloud-watch-bar')).toBeHidden();

  // 1. Start `sdoc cloud wait` -> browser receives SSE watch_status and displays waiting bar.
  const wait1 = spawnCli(['cloud', 'wait', docId, '--message', 'Pick one option', '--timeout', '30s', '--json'], env);
  const bar = page.locator('#_sd_cloud-watch-bar');
  await expect(bar).toBeVisible({ timeout: 8000 });
  await expect(bar).toContainText('Agent waiting: Pick one option');

  // Capture a quick visual screenshot of the live waiting bar for inspection.
  const shotPath = '/Users/mac/.gemini/antigravity/brain/33f472c1-b70b-4ee7-8ffd-53d7306d220d/scratch/cloud-watch-bar.png';
  if (fs.existsSync(path.dirname(shotPath))) {
    await page.screenshot({ path: shotPath });
  }

  // Fill in the textarea and click form Submit -> CLI wakes up automatically.
  await page.locator('.sdoc-form textarea').fill('Ready to ship after QA.');
  await page.locator('.sdoc-form button.sdoc-form-submit').click();

  const res1 = await wait1.done;
  expect(res1.code, res1.stderr).toBe(0);
  const payload1 = JSON.parse(res1.stdout);
  expect(payload1.ok).toBe(true);
  expect(payload1.event).toBe('form_submit');
  expect(payload1.form_id).toBe('launch-check');
  expect(payload1.button).toBe('submit_review');
  expect(payload1.forms[0].answers.notes).toContain('Ready to ship after QA.');
  expect(payload1.forms[0].new_submissions).toHaveLength(1);

  // Once the single-shot CLI exits, the bar hides automatically.
  await expect(bar).toBeHidden({ timeout: 8000 });

  // 2. Start a second `sdoc cloud wait` -> edit textarea WITHOUT submitting form, click "Send to agent".
  const wait2 = spawnCli(['cloud', 'wait', docId, '--timeout', '30s', '--json'], env);
  await expect(bar).toBeVisible({ timeout: 8000 });
  await page.locator('.sdoc-form textarea').fill('Actually hold until Monday.');
  await bar.locator('[data-cloud-handoff-btn]').click();

  const res2 = await wait2.done;
  expect(res2.code, res2.stderr).toBe(0);
  const payload2 = JSON.parse(res2.stdout);
  expect(payload2.ok).toBe(true);
  expect(payload2.event).toBe('done');
  expect(payload2.forms[0].changed_fields).toContain('notes');
  expect(payload2.forms[0].answers.notes).toContain('Actually hold until Monday.');

  // 3. One-shot `sdoc cloud feedback --since rev1 --json` returns full accumulated diff without blocking.
  const oneShotOut = execFileSync(process.execPath, [CLI_BIN, 'cloud', 'feedback', docId, '--since', rev1, '--json'], {
    env, encoding: 'utf8',
  });
  const oneShot = JSON.parse(oneShotOut);
  expect(oneShot.ok).toBe(true);
  expect(oneShot.has_changes).toBe(true);
  expect(oneShot.forms[0].answers.notes).toContain('Actually hold until Monday.');
  expect(oneShot.forms[0].new_submissions).toHaveLength(1);
});
