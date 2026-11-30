const { test, expect } = require('@playwright/test');
const SDocYaml = require('../cli/shared/sdocs-yaml.js');
const { mergeTargetRevision } = require('../lib/cloud-merge.js');

test.use({ serviceWorkers: 'block' });

// These module fixtures install their own Cloud source after resetting Sources.
// Strip the server's automatic copy so two independent save/poll loops cannot run.
const fixturePages = new WeakSet();
async function openFixtureDocument(page) {
  if (!fixturePages.has(page)) {
    fixturePages.add(page);
    await page.route('**/docs', async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/<script[^>]+src="[^"]*sdocs-cloud-prototype\.js[^"]*"[^>]*><\/script>/g, '');
      await route.fulfill({ response, body });
    });
  }
  await page.goto('/docs');
}


test('signed-out Cloud document links preserve the document while redirecting to sign in', async ({ page }) => {
  await page.route('**/api/cloud/v1/documents/restricted-document', route => route.fulfill({
    status: 401, json: { ok: false, error: 'login_required' },
  }));

  await openFixtureDocument(page);
  await page.evaluate(() => {
    window.SDocs.Sources._reset();
    history.replaceState(null, '', '/docs?cloud-document=restricted-document');
  });
  await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
  await page.evaluate(() => window.SDocs.Sources.select().load());
  await expect.poll(() => page.url()).toContain('/cloud/sign-in?return=');
  const returnTo = new URL(page.url()).searchParams.get('return');
  expect(returnTo).toBe('/docs?cloud-document=restricted-document');
});

test('signed-in users without access stay on a generic unavailable document page', async ({ page }) => {
  await page.route('**/api/cloud/v1/documents/restricted-document', route => route.fulfill({
    status: 404, json: { ok: false, error: 'resource_unavailable' },
  }));

  await openFixtureDocument(page);
  await page.evaluate(() => {
    window.SDocs.Sources._reset();
    history.replaceState(null, '', '/docs?cloud-document=restricted-document');
  });
  await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
  await page.evaluate(() => window.SDocs.Sources.select().load());
  await expect(page.locator('#_sd_status-text')).toHaveText('Could not open this Cloud document.');
  expect(new URL(page.url()).pathname).toBe('/docs');
  expect(new URL(page.url()).searchParams.get('cloud-document')).toBe('restricted-document');
  await expect(page.locator('body')).not.toContainText('permission_denied');
});

async function openUnsavedDocument(page) {
  await openFixtureDocument(page);
  await page.addScriptTag({ url: '/public/sdocs-cloud-account-selection.js' });
  await page.addStyleTag({ url: '/public/css/cloud-ui-lab.css' });
  await page.evaluate(() => {
    window.SDocs._isDefaultState = false;
    window.SDocs.loadText('# Library helper layout\n\nKeep this document.');
  });
  await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
}

function mockLibraryAccount(page, options = {}) {
  return page.route('**/api/cloud/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (options.onRequest) options.onRequest(request);
    if (path === '/api/cloud/v1/workspaces') {
      if (options.workspaces) return options.workspaces(route);
      return route.fulfill({ json: { ok: true, workspaces: [
        { id: 'personal-1', kind: 'personal', name: 'Personal', role: 'owner' },
      ], user: { id: 'user-1' } } });
    }
    if (path === '/api/cloud/v1/account') return route.fulfill({ json: { ok: true,
      account: { id: 'personal-1', kind: 'personal', can_write: true, ...options.account },
      accounts: [], user: { id: 'user-1' } } });
    if (path.endsWith('/members')) return route.fulfill({ json: { members: [] } });
    if (path.endsWith('/tags')) return route.fulfill({ json: { tags: [] } });
    return route.fulfill({ status: 404, json: { error: 'resource_unavailable' } });
  });
}

for (const width of [1440, 390, 320]) {
  test('signed-out Library row has signup and homepage links, with aligned actions at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockLibraryAccount(page, { workspaces: route => route.fulfill({
      status: 401, json: { error: 'login_required' },
    }) });
    await openUnsavedDocument(page);
    const row = page.locator('.fic-row-cloud');
    await expect(row.getByRole('link', { name: 'Sign up to save to your library', exact: true })).toHaveCount(2);
    await expect(row.getByRole('link', { name: 'Learn more about SmallDocs' })).toHaveAttribute('href', '/home');
    await expect(row).not.toContainText('paid feature');
    await expect(row).not.toContainText('Add to Cloud');
    const upload = await row.locator('.sdoc-cloud-lab-upload').boundingBox();
    const copy = await page.locator('[data-key="title"] .fic-copy').boundingBox();
    const label = await row.locator('.fic-label').boundingBox();
    const title = await page.locator('[data-key="title"] .fic-value').boundingBox();
    const action = await row.locator('.sdoc-cloud-lab-add-link').boundingBox();
    expect(Math.abs(upload.x - copy.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(upload.width - copy.width)).toBeLessThanOrEqual(1);
    expect(action.x).toBeGreaterThan(label.x + label.width);
    expect(Math.abs(action.x - title.x)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  });
}

for (const subscription of ['trial', 'active']) {
  test(subscription + ' users see Add to your library without a signup or paid-feature message', async ({ page }) => {
    await mockLibraryAccount(page, { account: { subscription_status: subscription } });
    await openUnsavedDocument(page);
    const row = page.locator('.fic-row-cloud');
    await expect(row.locator('.sdoc-cloud-lab-add-link')).toBeEnabled();
    await expect(row.getByRole('button', { name: 'Add to your library', exact: true })).toHaveCount(2);
    await expect(row).not.toContainText('Sign up');
    await expect(row).not.toContainText('paid feature');
    await expect(row.locator('.fic-cloud-learn')).toHaveCount(0);
  });
}

test('Library row waits for authentication without flashing a signup offer', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await mockLibraryAccount(page, { workspaces: async route => {
    await gate;
    return route.fulfill({ json: { workspaces: [], user: { id: 'user-1' } } });
  } });
  try {
    await openUnsavedDocument(page);
    const row = page.locator('.fic-row-cloud');
    await expect(row).toHaveAttribute('aria-busy', 'true');
    await expect(row.locator('.sdoc-cloud-lab-add-link')).toBeDisabled();
    await expect(row).not.toContainText('Sign up');
    await expect(row.locator('.fic-cloud-learn')).toHaveCount(0);
    release();
    await expect(row).toHaveAttribute('aria-busy', 'false');
    await expect(row.locator('.sdoc-cloud-lab-add-link')).toBeEnabled();
    await expect(row).not.toContainText('Sign up');
    await expect(row.locator('.fic-cloud-learn')).toHaveCount(0);
  } finally { release(); }
});

test('temporary discovery errors allow retry instead of treating the user as signed out', async ({ page }) => {
  await mockLibraryAccount(page, { workspaces: route => route.fulfill({
    status: 503, json: { error: 'temporarily_unavailable' },
  }) });
  await openUnsavedDocument(page);
  const row = page.locator('.fic-row-cloud');
  await expect(row.locator('.sdoc-cloud-lab-add-link')).toBeEnabled();
  await expect(row).not.toContainText('Sign up');
  await expect(row.locator('.fic-cloud-learn')).toHaveCount(0);
  await row.locator('.sdoc-cloud-lab-add-link').click();
  await expect(page.getByRole('heading', { name: 'Cloud unavailable' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/docs');
});

test('a signed-in user without a library is sent to setup with the document preserved', async ({ page }) => {
  await mockLibraryAccount(page, { workspaces: route => route.fulfill({
    json: { workspaces: [], user: { id: 'user-1' } },
  }) });
  await page.route('**/cloud/start?return=*', route => route.fulfill({
    contentType: 'text/html', body: '<title>Library setup</title>',
  }));
  await openUnsavedDocument(page);
  await page.locator('.sdoc-cloud-lab-add-link').click();
  await expect(page).toHaveURL(/cloud\/start\?return=/);
  expect(new URL(page.url()).searchParams.get('return')).toBe('/docs?sdocs_resume=1');
  expect(await page.evaluate(() => sessionStorage.getItem('sdocs-cloud-sign-in-return-v1'))).toContain('#md=');
});

test('missing editing permission does not send an already entitled user to payment', async ({ page }) => {
  const writes = [];
  await mockLibraryAccount(page, { account: { can_write: false, write_entitlement: true },
    onRequest: request => { if (request.method() === 'POST') writes.push(request.url()); } });
  await openUnsavedDocument(page);
  await page.locator('.sdoc-cloud-lab-add-link').click();
  await expect(page.getByRole('heading', { name: 'Cannot add to this library' })).toBeVisible();
  await expect(page.locator('.sdoc-cloud-proto-dialog')).toContainText('You need editing access');
  expect(new URL(page.url()).pathname).toBe('/docs');
  expect(writes).toEqual([]);
});

for (const control of ['.sdoc-cloud-lab-add-link', '.sdoc-cloud-lab-upload']) {
  test('signup via ' + control + ' preserves the document without putting it in authentication requests', async ({ page }) => {
    await mockLibraryAccount(page, { workspaces: route => route.fulfill({
      status: 401, json: { error: 'login_required' },
    }) });
    await openUnsavedDocument(page);
    await page.evaluate(() => SDocs.updateDocumentLocationNow());
    const before = new URL(page.url());
    await expect(page.locator('.fic-row-cloud ' + control)).toHaveAttribute('href', /cloud\/sign-in/);
    await page.locator('.fic-row-cloud ' + control).click();
    await expect(page).toHaveURL(/cloud\/sign-in\?return=/);
    expect(new URL(page.url()).searchParams.get('return')).toBe('/docs?sdocs_resume=1');
    expect(page.url()).not.toContain('md=');
    expect(await page.evaluate(() => sessionStorage.getItem('sdocs-cloud-sign-in-return-v1')))
      .toBe(before.pathname + before.search + before.hash);
    await page.goto('/docs?sdocs_resume=1');
    await expect(page.locator('#_sd_rendered h1')).toHaveText('Library helper layout');
    await expect(page.locator('#_sd_rendered')).toContainText('Keep this document.');
  });
}

test('an expired session during Add to your library uses the shared Google and email sign-in flow', async ({ page }) => {
  let expired = false;
  await mockLibraryAccount(page, { workspaces: route => route.fulfill(expired
    ? { status: 401, json: { error: 'login_required' } }
    : { json: { workspaces: [{ id: 'personal-1', kind: 'personal' }], user: { id: 'user-1' } } }) });
  await openUnsavedDocument(page);
  await expect(page.locator('.sdoc-cloud-lab-add-link')).toBeEnabled();
  await page.evaluate(() => SDocs.updateDocumentLocationNow());
  expired = true;
  await page.locator('.sdoc-cloud-lab-add-link').click();
  await expect(page).toHaveURL(/cloud\/sign-in\?return=/);
  expect(new URL(page.url()).searchParams.get('return')).toBe('/docs?sdocs_resume=1');
  expect(await page.evaluate(() => sessionStorage.getItem('sdocs-cloud-sign-in-return-v1'))).toContain('#md=');
});

test('Cloud identity canonicalizes a new-document URL without carrying its snapshot', async ({ page }) => {
  await page.goto('/new');
  await page.evaluate(async () => {
    window.SDocs._isDefaultState = false;
    window.SDocs.currentBody = '# New Cloud document';
    window.SDocs.currentMode = 'write';
    history.replaceState(null, '', '/new#md=stale-local-snapshot&present=0');
    window.SDocs.cloudDocument = { id: 'doc canonical' };
    await window.SDocs.updateDocumentLocationNow();
  });
  const url = new URL(page.url());
  expect(url.pathname).toBe('/docs');
  expect(url.searchParams.get('cloud-document')).toBe('doc canonical');
  expect(url.hash).not.toContain('md=');
  expect(new URLSearchParams(url.hash.slice(1)).get('mode')).toBe('write');
  expect(new URLSearchParams(url.hash.slice(1)).get('present')).toBe('0');
});

test('real Cloud document controls save, share, tag, and remove through account APIs', async ({ page }) => {
  const calls = [];
  let revision = 1;
  let releaseRemovalSave = null;
  let heldRemovalSave = false;
  let tags = [];
  let permission = { id: 'group-1', account_id: 'acct-1', document_id: 'doc-1',
    mode: 'custom', member_user_ids: ['usr-1'], owner_user_id: 'usr-1', can_manage: true };
  await page.route('**/api/cloud/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    calls.push({ method: request.method(), path,
      body: request.method() === 'GET' ? null : request.postDataJSON() });
    if (path === '/api/cloud/v1/workspaces') return route.fulfill({ json: { ok: true,
      workspaces: [{ id: 'acct-1', kind: 'team', name: 'SmallDocs', role: 'admin' }],
      user: { id: 'usr-1', first_name: 'Josh', last_name: 'Summers' } } });
    if (path === '/api/cloud/v1/account') return route.fulfill({ json: { ok: true,
      account: { id: 'acct-1', kind: 'team', name: 'SmallDocs', role: 'admin', can_write: true },
      accounts: [], user: { id: 'usr-1', email: 'josh@example.com',
        first_name: 'Josh', last_name: 'Summers' } } });
    if (path === '/api/cloud/v1/account/members') return route.fulfill({ json: { ok: true,
      account_id: 'acct-1', members: [
        { user_id: 'usr-1', email: 'josh@example.com', name: 'Josh', initials: 'JS', is_you: true },
        { user_id: 'usr-2', email: 'tom@example.com', name: 'Tom Smith', initials: 'TS', is_you: false },
      ] } });
    if (path === '/api/cloud/v1/account/tags') return route.fulfill({ json: { ok: true,
      account_id: 'acct-1', tags: [
        { tag: 'september', count: 20 }, { tag: 'fringe', count: 2 },
        { tag: 'fridge', count: 4 }, { tag: 'new-fridge', count: 7 },
        { tag: 'october', count: 12 }, { tag: 'planning', count: 4 },
        ...Array.from({ length: 8 }, (_, i) => ({ tag: 'extra-' + i, count: 1 })),
      ] } });
    if (path === '/api/cloud/v1/account/documents') {
      const created = SDocYaml.parseFrontMatter(request.postDataJSON().markdown);
      tags = Array.isArray(created.meta.tags) ? created.meta.tags.map(String) : [];
      return route.fulfill({ status: 201, json: {
        ok: true, account: { id: 'acct-1', kind: 'team', name: 'SmallDocs' },
        document: { id: 'doc-1', filename: 'sdoc.md', title: 'SmallDocs', tags,
          current_revision_id: 'rev-1', revision_number: 1, workspace_id: 'acct-1' }, permission } });
    }
    if (path === '/api/cloud/v1/documents/doc-1/permission') {
      const body = request.postDataJSON();
      permission = Object.assign({}, permission, { mode: body.mode,
        member_user_ids: body.mode === 'everyone' ? ['usr-1'] : ['usr-1'].concat(body.member_user_ids || []) });
      return route.fulfill({ json: { ok: true, permission } });
    }
    if (path === '/api/cloud/v1/documents/doc-1/tags') {
      tags = request.postDataJSON().tags;
      revision += 1;
      return route.fulfill({ json: { ok: true, document: { id: 'doc-1', filename: 'sdoc.md',
        title: 'SmallDocs', tags, current_revision_id: 'rev-' + revision, revision_number: revision } } });
    }
    if (path === '/api/cloud/v1/documents/doc-1/revisions') {
      const body = request.postDataJSON();
      if (!heldRemovalSave && body.markdown.includes('First edit before removal.')) {
        heldRemovalSave = true;
        await new Promise(resolve => { releaseRemovalSave = resolve; });
      }
      revision += 1;
      return route.fulfill({ status: 201, json: { ok: true, document: {
        id: 'doc-1', filename: 'sdoc.md', title: 'SmallDocs', tags,
        current_revision_id: 'rev-' + revision, revision_number: revision,
        workspace_id: 'acct-1' } } });
    }
    if (path === '/api/cloud/v1/documents/doc-1' && request.method() === 'DELETE') {
      return route.fulfill({ json: { ok: true, document: { id: 'doc-1' } } });
    }
    return route.fulfill({ status: 404, json: { ok: false, error: 'resource_unavailable' } });
  });

  await openFixtureDocument(page);
  await page.addStyleTag({ url: '/public/css/cloud-ui-lab.css' });
  await page.evaluate(() => {
    window.SDocs._isDefaultState = false;
    window.SDocs.currentMeta.tags = ['local-one', 'local-two', 'local-three', 'local-four'];
    window.SDocs.currentBody += '\n\nLocal upload marker.';
    window.SDocs.syncAll('write');
    window.SDocs.renderFileInfoCard();
  });
  await expect.poll(() => new URL(page.url()).hash).toContain('md=');
  await page.addScriptTag({ url: '/public/sdocs-cloud-account-selection.js' });
  await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
  await expect(page.locator('.sdoc-cloud-lab-add-link')).toBeVisible();
  await expect(page.locator('[data-key="cloudId"]')).toHaveCount(0);
  await expect(page.locator('.fic-row-tags .fic-tag-chip')).toHaveCount(4);
  await expect.poll(() => calls.some(call => call.path === '/api/cloud/v1/account')).toBe(true);
  await expect(page.locator('.fic-row-cloud')).not.toContainText('paid feature');
  await page.locator('.sdoc-cloud-lab-add-link').click();
  await expect(page.locator('[data-cloud-open="access"]')).toContainText('You');
  await expect(page.locator('[data-key="cloudId"] .fic-value')).toHaveText('doc-1');
  await expect(page.locator('.fic-row-tags')).toHaveCount(0);
  await expect(page.locator('.fic-row-cloud .sdoc-cloud-lab-tag')).toHaveCount(4);
  await expect(page.locator('.fic-row-cloud .sdoc-cloud-lab-tag:visible')).toHaveCount(4);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.fic-row-cloud .sdoc-cloud-lab-tag:visible')).toHaveCount(4);
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(calls.some(call => call.method === 'POST' &&
    call.path === '/api/cloud/v1/account/documents')).toBe(true);
  await expect.poll(() => page.url()).toContain('/docs?cloud-document=doc-1');
  expect(new URL(page.url()).hash).not.toContain('md=');

  await page.getByRole('button', { name: 'Comment mode' }).click();
  await expect(page.locator('#_sd_comment-pref-author')).toHaveValue('Josh Summers');
  await expect(page.locator('#_sd_comment-pref-author')).toHaveAttribute('readonly', '');
  await page.evaluate(() => {
    var prefs = window.SDocs.commentsUi.readPrefs();
    var result = window.SDocComments.addBlockComment(window.SDocs.currentMeta || {},
      { block: 'p:0', block_text: 'SmallDocs' },
      { text: 'Cloud comment', author: prefs.author, color: prefs.color,
        at: '2026-08-20T15:30:00.000Z' });
    window.SDocs.currentMeta = result.meta;
    window.SDocs.syncAll('comment');
  });
  await expect.poll(() => calls.filter(call =>
    call.path === '/api/cloud/v1/documents/doc-1/revisions').length).toBe(1);
  const createCall = calls.find(call => call.path === '/api/cloud/v1/account/documents');
  expect(SDocYaml.parseFrontMatter(createCall.body.markdown).meta.tags)
    .toEqual(['local-one', 'local-two', 'local-three', 'local-four']);
  const commentCall = calls.find(call =>
    call.path === '/api/cloud/v1/documents/doc-1/revisions');
  const savedComment = commentCall.body.markdown;
  expect(commentCall.body.target_markdown).toBe(createCall.body.markdown);
  expect(savedComment).toContain('author: "Josh Summers"');
  expect(savedComment).toContain('at: "2026-08-20T15:30:00.000Z"');
  expect(savedComment).toContain('text: "Cloud comment"');
  const savedFrontMatter = savedComment.slice(0, savedComment.indexOf('\n---\n', 4));
  expect(savedFrontMatter).not.toContain('baseFontSize: 16');

  await page.evaluate(() => {
    window.SDocs.currentBody += '\n\nCloud body edit.';
    window.SDocs.syncAll('write');
  });
  await expect.poll(() => calls.filter(call =>
    call.path === '/api/cloud/v1/documents/doc-1/revisions').length).toBe(2);
  const savedBody = calls.filter(call =>
    call.path === '/api/cloud/v1/documents/doc-1/revisions')[1].body.markdown;
  expect(savedBody).toContain('Cloud body edit.');
  expect(calls.filter(call =>
    call.path === '/api/cloud/v1/documents/doc-1/revisions')[1]
    .body.target_revision_id).toBe('rev-2');
  expect(calls.filter(call =>
    call.path === '/api/cloud/v1/documents/doc-1/revisions')[1]
    .body.target_markdown).toBe(savedComment);

  await page.locator('[data-cloud-open="access"]').click();
  await expect(page.getByRole('textbox', { name: 'Company email domain' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Email address' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Everyone' }).click();
  await expect(page.locator('[data-cloud-open="access"]')).toContainText('Everyone');

  await page.getByRole('button', { name: 'Edit Cloud tags' }).click();
  const tagSuggestions = page.locator('[data-cloud-add-tag]');
  const tagInput = page.getByRole('textbox', { name: 'New Cloud tag' });
  await expect(tagSuggestions).toHaveCount(14);
  await tagInput.fill('FRI');
  await expect(tagSuggestions).toHaveCount(3);
  expect(await tagSuggestions.evaluateAll(buttons => buttons.map(button =>
    button.getAttribute('data-cloud-add-tag')))).toEqual(['new-fridge', 'fridge', 'fringe']);
  expect(await tagSuggestions.locator('mark').allTextContents()).toEqual(['fri', 'fri', 'fri']);
  await expect(tagInput).toBeFocused();
  await expect(tagInput).toHaveValue('FRI');
  await tagInput.fill('<script>');
  await expect(tagSuggestions).toHaveCount(0);
  await tagInput.fill('');
  await expect(tagSuggestions).toHaveCount(14);
  await tagInput.fill('release');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('.fic-row-cloud')).toContainText('#release');
  const tagCall = calls.find(call => call.path === '/api/cloud/v1/documents/doc-1/tags');
  expect(tagCall.body.target_revision_id).toBe('rev-3');
  expect(tagCall.body.target_markdown).toBe(savedBody);
  expect(tagCall.body.expected_head_revision_id).toBeUndefined();

  await page.evaluate(() => {
    window.SDocs.currentBody += '\n\nFirst edit before removal.';
    window.SDocs.syncAll('write');
  });
  await expect.poll(() => typeof releaseRemovalSave).toBe('function');
  await page.evaluate(() => {
    window.SDocs.currentBody += '\n\nSecond edit while the first save is in flight.';
    window.SDocs.syncAll('write');
  });
  await page.locator('.sdoc-cloud-lab-saved').click();
  releaseRemovalSave();
  await expect(page.locator('.sdoc-cloud-lab-add-link')).toBeVisible();
  await expect(page.locator('[data-key="cloudId"]')).toHaveCount(0);
  await expect(page.locator('.fic-row-tags .fic-tag-chip')).toHaveCount(5);
  await expect(page.locator('.fic-row-cloud .sdoc-cloud-lab-tag')).toHaveCount(0);
  const finalRevisionIndex = calls.findLastIndex(call =>
    call.path === '/api/cloud/v1/documents/doc-1/revisions');
  const deleteIndex = calls.findIndex(call => call.method === 'DELETE' &&
    call.path === '/api/cloud/v1/documents/doc-1');
  expect(finalRevisionIndex).toBeGreaterThan(-1);
  expect(deleteIndex).toBeGreaterThan(finalRevisionIndex);
  expect(calls[finalRevisionIndex].body.markdown)
    .toContain('Second edit while the first save is in flight.');
  expect(calls[deleteIndex].body.expected_head_revision_id).toBe('rev-6');
  const localUrl = new URL(page.url());
  expect(localUrl.searchParams.has('cloud-document')).toBe(false);
  expect(localUrl.hash).toContain('md=');
  await page.reload();
  await expect(page.locator('#_sd_rendered')).toContainText('Cloud body edit.');
  await expect(page.locator('#_sd_rendered'))
    .toContainText('Second edit while the first save is in flight.');
});

test('Add to Cloud asks before uploading when several accounts have no saved choice', async ({ page }) => {
  await page.addInitScript(() => localStorage.clear());
  const calls = [];
  await page.route('**/api/cloud/v1/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    calls.push({ method: request.method(), path: url.pathname, query: url.search });
    if (url.pathname === '/api/cloud/v1/workspaces') return route.fulfill({ json: { ok: true,
      workspaces: [
        { id: 'personal-1', kind: 'personal', name: 'Personal', role: 'owner' },
        { id: 'team-1', kind: 'team', name: 'SmallDocs', role: 'owner' },
      ], user: { id: 'user-1', first_name: 'Josh', last_name: 'Summers' } } });
    if (url.pathname === '/api/cloud/v1/account') return route.fulfill({ json: { ok: true,
      account: { id: 'team-1', kind: 'team', name: 'SmallDocs', role: 'owner', can_write: true },
      accounts: [], user: { id: 'user-1', first_name: 'Josh', last_name: 'Summers' } } });
    if (url.pathname === '/api/cloud/v1/account/members') {
      return route.fulfill({ json: { ok: true, members: [] } });
    }
    if (url.pathname === '/api/cloud/v1/account/tags') {
      return route.fulfill({ json: { ok: true, tags: [] } });
    }
    if (url.pathname === '/api/cloud/v1/account/documents') return route.fulfill({ status: 201,
      json: { ok: true, account: { id: 'team-1', kind: 'team', name: 'SmallDocs' },
        document: { id: 'doc-2', filename: 'sdoc.md', title: 'SmallDocs', tags: [],
          current_revision_id: 'rev-1', revision_number: 1, workspace_id: 'team-1' },
        permission: { mode: 'custom', member_user_ids: [] } } });
    return route.fulfill({ status: 404, json: { ok: false, error: 'resource_unavailable' } });
  });

  await openFixtureDocument(page);
  await page.addStyleTag({ url: '/public/css/cloud-ui-lab.css' });
  await page.evaluate(() => { window.SDocs._isDefaultState = false; });
  await page.addScriptTag({ url: '/public/sdocs-cloud-account-selection.js' });
  await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
  await page.locator('.sdoc-cloud-lab-add-link').click();

  await expect(page.getByRole('heading', { name: 'Choose a library' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Personal', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'SmallDocs' })).toBeVisible();
  expect(calls.some(call => call.path === '/api/cloud/v1/account/documents')).toBe(false);

  await page.getByRole('button', { name: 'SmallDocs' }).click();
  await expect(page.locator('[data-cloud-open="access"]')).toBeVisible();
  expect(calls.some(call => call.path === '/api/cloud/v1/account'
    && call.query === '?account_id=team-1')).toBe(true);
  expect(calls.some(call => call.path === '/api/cloud/v1/account/documents')).toBe(true);
});

test('Add to Cloud releases a live bridge before later Cloud autosaves', async ({ page }) => {
  const calls = [];
  await page.route('**/api/cloud/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    calls.push({ method: request.method(), path });
    if (path === '/api/cloud/v1/workspaces') return route.fulfill({ json: { ok: true,
      workspaces: [{ id: 'acct-1', kind: 'personal', name: 'Personal', role: 'owner' }],
      user: { id: 'usr-1', first_name: 'Josh', last_name: 'Summers' } } });
    if (path === '/api/cloud/v1/account') return route.fulfill({ json: { ok: true,
      account: { id: 'acct-1', kind: 'personal', name: 'Personal', role: 'owner', can_write: true },
      accounts: [], user: { id: 'usr-1', first_name: 'Josh', last_name: 'Summers' } } });
    if (path === '/api/cloud/v1/account/members') {
      return route.fulfill({ json: { ok: true, members: [] } });
    }
    if (path === '/api/cloud/v1/account/tags') {
      return route.fulfill({ json: { ok: true, tags: [] } });
    }
    if (path === '/api/cloud/v1/account/documents') return route.fulfill({ status: 201,
      json: { ok: true, account: { id: 'acct-1', kind: 'personal', name: 'Personal' },
        document: { id: 'doc-bridge', filename: 'bridge.md', title: 'Bridge', tags: [],
          current_revision_id: 'rev-1', revision_number: 1, workspace_id: 'acct-1' },
        permission: { mode: 'custom', member_user_ids: [] } } });
    if (path === '/api/cloud/v1/documents/doc-bridge/revisions') {
      return route.fulfill({ status: 201, json: { ok: true, document: {
        id: 'doc-bridge', filename: 'bridge.md', title: 'Bridge', tags: [],
        current_revision_id: 'rev-2', revision_number: 2, workspace_id: 'acct-1' } } });
    }
    return route.fulfill({ status: 404, json: { ok: false, error: 'resource_unavailable' } });
  });

  await openFixtureDocument(page);
  await page.addStyleTag({ url: '/public/css/cloud-ui-lab.css' });
  await page.evaluate(() => {
    window.SDocs._isDefaultState = false;
    window.SDocs.currentBody = '# Bridge document\n\nBefore Cloud.';
    window.SDocs.localMeta = { fullPath: '/tmp/bridge.md', path: './bridge.md' };
    sessionStorage.setItem('sdocs.localMeta', JSON.stringify(window.SDocs.localMeta));
    window.SDocs.syncAll('write');
  });
  await page.addScriptTag({ url: '/public/sdocs-cloud-account-selection.js' });
  await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
  await page.evaluate(() => {
    const bridge = new window.SDocs.bridgeInternals.BridgeSource({
      addr: '127.0.0.1:1', token: 'test', file: 'bridge.md', md: null,
    });
    bridge._connected = true;
    bridge._helloed = true;
    bridge._ws = {
      readyState: 1,
      sent: [],
      closed: false,
      send(value) { this.sent.push(value); },
      close() { this.closed = true; },
    };
    bridge._lastWritten = bridge._currentDocument();
    bridge._installAutoSaveHook();
    window._testBridge = bridge;
  });

  await page.locator('.sdoc-cloud-lab-add-link').click();
  await expect.poll(() => page.url()).toContain('cloud-document=doc-bridge');
  const released = await page.evaluate(() => ({
    released: window._testBridge._releasedToCloud,
    canSave: window._testBridge.capabilities.canSave,
    closed: window._testBridge._ws.closed,
    sent: window._testBridge._ws.sent.length,
    activeBridge: window.SDocs.bridge,
    localMeta: window.SDocs.localMeta,
    storedLocalMeta: sessionStorage.getItem('sdocs.localMeta'),
  }));
  expect(released).toEqual({ released: true, canSave: false, closed: true, sent: 0,
    activeBridge: null, localMeta: {}, storedLocalMeta: null });
  await expect(page.locator('.fic-row-bridge')).toHaveCount(0);

  await page.evaluate(() => {
    window.SDocs.currentBody += '\n\nCloud-only edit.';
    window.SDocs.syncAll('write');
  });
  await expect.poll(() => calls.filter(call =>
    call.path === '/api/cloud/v1/documents/doc-bridge/revisions').length).toBe(1);
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window._testBridge._ws.sent.length)).toBe(0);
});

test('Cloud checks apply remote updates when clean and merge them with local edits', async ({ page }) => {
  const revisionCalls = [];
  let serverDocument = { id: 'doc-shared', filename: 'shared.md', title: 'Shared', tags: [],
    current_revision_id: 'rev-1', revision_number: 1, workspace_id: 'acct-1',
    markdown: '# Shared\n\nInitial.' };
  await page.route('**/api/cloud/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/cloud/v1/workspaces') return route.fulfill({ json: { ok: true,
      workspaces: [{ id: 'acct-1', kind: 'personal', name: 'Personal', role: 'owner' }],
      user: { id: 'usr-1', first_name: 'Josh', last_name: 'Summers' } } });
    if (path === '/api/cloud/v1/account') return route.fulfill({ json: { ok: true,
      account: { id: 'acct-1', kind: 'personal', name: 'Personal', role: 'owner', can_write: true },
      accounts: [], user: { id: 'usr-1', first_name: 'Josh', last_name: 'Summers' } } });
    if (path === '/api/cloud/v1/account/members') {
      return route.fulfill({ json: { ok: true, members: [] } });
    }
    if (path === '/api/cloud/v1/account/tags') {
      return route.fulfill({ json: { ok: true, tags: [] } });
    }
    if (path === '/api/cloud/v1/documents/doc-shared/head') {
      return route.fulfill({ json: { ok: true, document: {
        id: serverDocument.id, current_revision_id: serverDocument.current_revision_id,
        revision_number: serverDocument.revision_number, updated_at: '2026-08-21T12:00:00.000Z',
      } } });
    }
    if (path === '/api/cloud/v1/documents/doc-shared' && request.method() === 'GET') {
      return route.fulfill({ json: { ok: true, document: serverDocument,
        permission: { mode: 'custom', member_user_ids: ['usr-1'] } } });
    }
    if (path === '/api/cloud/v1/documents/doc-shared/revisions') {
      const body = request.postDataJSON();
      revisionCalls.push(body);
      if (revisionCalls.length === 1) {
        serverDocument = Object.assign({}, serverDocument, {
          current_revision_id: 'rev-2', revision_number: 2, markdown: body.markdown,
        });
      } else {
        serverDocument = Object.assign({}, serverDocument, {
          current_revision_id: 'rev-5', revision_number: 5,
          markdown: '# Shared\n\nInitial local.\n\nRemote while editing.\n\nLocal dirty edit.',
          combined: true,
        });
      }
      return route.fulfill({ status: 201, json: { ok: true, document: serverDocument } });
    }
    return route.fulfill({ status: 404, json: { ok: false, error: 'resource_unavailable' } });
  });

  await openFixtureDocument(page);
  await page.addStyleTag({ url: '/public/css/cloud-ui-lab.css' });
  await page.addScriptTag({ url: '/public/sdocs-cloud-account-selection.js' });
  await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
  await page.evaluate(() => {
    window.SDocs.cloudDocument = { id: 'doc-shared', filename: 'shared.md',
      current_revision_id: 'rev-1', revision_number: 1, workspace_id: 'acct-1' };
    window.SDocs._loadingDocument = false;
    window.SDocs.currentBody = '# Shared\n\nInitial local.';
    window.SDocs.syncAll('write');
  });
  await expect.poll(() => revisionCalls.length).toBe(1);
  expect(revisionCalls[0].target_revision_id).toBe('rev-1');

  serverDocument = Object.assign({}, serverDocument, {
    current_revision_id: 'rev-3', revision_number: 3,
    markdown: '# Shared\n\nInitial local.\n\nRemote clean update.',
  });
  await page.evaluate(() => window.SDocs.checkCloudNow());
  await expect.poll(() => page.evaluate(() => window.SDocs.currentBody))
    .toContain('Remote clean update.');

  await page.evaluate(() => {
    window.SDocs.currentBody += '\n\nLocal dirty edit.';
    window.SDocs.syncAll('write');
  });
  serverDocument = Object.assign({}, serverDocument, {
    current_revision_id: 'rev-4', revision_number: 4,
    markdown: '# Shared\n\nInitial local.\n\nRemote while editing.',
  });
  await page.evaluate(() => window.SDocs.checkCloudNow());
  await expect.poll(() => revisionCalls.length).toBe(2);
  expect(revisionCalls[1].target_revision_id).toBe('rev-3');
  await expect.poll(() => page.evaluate(() => window.SDocs.currentBody))
    .toContain('Remote while editing.');
  expect(await page.evaluate(() => window.SDocs.currentBody)).toContain('Local dirty edit.');
  await expect(page.locator('#_sd_status-text')).toContainText('combined');
});

test('Cloud comments sync across people, reopen cleanly, and stop after access removal',
  async ({ browser }) => {
    test.setTimeout(30000);
    const initialMarkdown = '# Review\n\nShared paragraph.\n';
    const shared = {
      markdown: initialMarkdown,
      revisionNumber: 1,
      revisionId: 'rev-1',
      revisions: new Map([['rev-1', initialMarkdown]]),
      deniedUsers: new Set(),
      writes: [],
    };
    const people = [
      { id: 'usr-ana', first_name: 'Ana', last_name: 'Bell', email: 'ana@example.com' },
      { id: 'usr-josh', first_name: 'Josh', last_name: 'Summers', email: 'josh@example.com' },
    ];

    async function createSession(user) {
      const context = await browser.newContext({ baseURL: test.info().project.use.baseURL || 'http://localhost:3000',
        serviceWorkers: 'block' });
      await context.route('**/api/cloud/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname;
        const denied = shared.deniedUsers.has(user.id);
        if (path === '/api/cloud/v1/workspaces') return route.fulfill({ json: { ok: true,
          workspaces: [{ id: 'acct-1', kind: 'team', name: 'Review team', role: 'member' }],
          user } });
        if (path === '/api/cloud/v1/account') return route.fulfill({ json: { ok: true,
          account: { id: 'acct-1', kind: 'team', name: 'Review team', role: 'member',
            can_write: !denied }, accounts: [], user } });
        if (path === '/api/cloud/v1/account/members') return route.fulfill({ json: { ok: true,
          account_id: 'acct-1', members: people.map(person => ({
            user_id: person.id, email: person.email,
            name: person.first_name + ' ' + person.last_name,
            initials: person.first_name[0] + person.last_name[0],
            is_you: person.id === user.id,
          })) } });
        if (path === '/api/cloud/v1/account/tags') return route.fulfill({ json: { ok: true,
          account_id: 'acct-1', tags: [] } });
        if (path === '/api/cloud/v1/documents/doc-comments/head') {
          if (denied) return route.fulfill({ status: 404,
            json: { ok: false, error: 'resource_unavailable' } });
          return route.fulfill({ json: { ok: true, document: {
            id: 'doc-comments', current_revision_id: shared.revisionId,
            revision_number: shared.revisionNumber,
            updated_at: '2026-08-21T14:00:00.000Z',
          } } });
        }
        if (path === '/api/cloud/v1/documents/doc-comments' && request.method() === 'GET') {
          if (denied) return route.fulfill({ status: 404,
            json: { ok: false, error: 'resource_unavailable' } });
          return route.fulfill({ json: { ok: true, document: {
            id: 'doc-comments', filename: 'review.md', title: 'Review', tags: [],
            current_revision_id: shared.revisionId, revision_number: shared.revisionNumber,
            workspace_id: 'acct-1', markdown: shared.markdown,
          }, permission: { mode: 'everyone', member_user_ids: people.map(person => person.id) } } });
        }
        if (path === '/api/cloud/v1/documents/doc-comments/revisions') {
          if (denied) return route.fulfill({ status: 404,
            json: { ok: false, error: 'resource_unavailable' } });
          const body = request.postDataJSON();
          const target = shared.revisions.get(body.target_revision_id) || body.target_markdown;
          const merged = mergeTargetRevision(target, shared.markdown, body.markdown);
          shared.revisionNumber += 1;
          shared.revisionId = 'rev-' + shared.revisionNumber;
          shared.markdown = merged.markdown;
          shared.revisions.set(shared.revisionId, shared.markdown);
          shared.writes.push({ user_id: user.id, body, merged });
          return route.fulfill({ status: 201, json: { ok: true, document: {
            id: 'doc-comments', filename: 'review.md', title: 'Review', tags: [],
            current_revision_id: shared.revisionId, revision_number: shared.revisionNumber,
            workspace_id: 'acct-1', markdown: shared.markdown,
            combined: merged.combined, comment_id_remaps: merged.comment_id_remaps,
          } } });
        }
        return route.fulfill({ status: 404,
          json: { ok: false, error: 'resource_unavailable' } });
      });
      const page = await context.newPage();
      return { context, page };
    }

    async function openDocument(page, accessible = true) {
      await openFixtureDocument(page);
      await page.evaluate(() => {
        window.SDocs.Sources._reset();
        history.replaceState(null, '', '/docs?cloud-document=doc-comments');
      });
      await page.addStyleTag({ url: '/public/css/cloud-ui-lab.css' });
      await page.addScriptTag({ url: '/public/sdocs-cloud-account-selection.js' });
      await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
      await page.evaluate(() => window.SDocs.Sources.select().load());
      if (!accessible) return;
      await expect.poll(() => page.evaluate(() => window.SDocs.cloudDocument &&
        window.SDocs.cloudDocument.current_revision_id)).toBe(shared.revisionId);
      await expect.poll(() => page.evaluate(() => window.SDocs.cloudCommentIdentity()))
        .not.toBeNull();
    }

    const anaSession = await createSession(people[0]);
    const joshSession = await createSession(people[1]);
    try {
      await Promise.all([openDocument(anaSession.page), openDocument(joshSession.page)]);
      await expect.poll(() => anaSession.page.evaluate(() => window.SDocs.cloudCommentIdentity()))
        .toBe('Ana Bell');
      await expect.poll(() => joshSession.page.evaluate(() => window.SDocs.cloudCommentIdentity()))
        .toBe('Josh Summers');

      await Promise.all([
        anaSession.page.evaluate(() => {
          const result = window.SDocComments.addBlockComment(window.SDocs.currentMeta || {},
            { block: 'p:0', block_text: 'Shared paragraph.' },
            { text: 'Ana note', author: window.SDocs.cloudCommentIdentity(), color: '#2f6feb',
              at: '2026-08-21T14:01:00.000Z' });
          window.SDocs.currentMeta = result.meta;
          window.SDocs.syncAll('comment');
        }),
        joshSession.page.evaluate(() => {
          const result = window.SDocComments.addBlockComment(window.SDocs.currentMeta || {},
            { block: 'p:0', block_text: 'Shared paragraph.' },
            { text: 'Josh note', author: window.SDocs.cloudCommentIdentity(), color: '#0a8f45',
              at: '2026-08-21T14:01:01.000Z' });
          window.SDocs.currentMeta = result.meta;
          window.SDocs.syncAll('comment');
        }),
      ]);
      await expect.poll(() => shared.writes.length).toBe(2);
      let savedComments = SDocYaml.parseFrontMatter(shared.markdown).meta.comments;
      expect(savedComments.map(comment => comment.author).sort()).toEqual(['Ana Bell', 'Josh Summers']);
      expect(new Set(savedComments.map(comment => comment.id)).size).toBe(2);

      await Promise.all([
        anaSession.page.evaluate(() => window.SDocs.checkCloudNow()),
        joshSession.page.evaluate(() => window.SDocs.checkCloudNow()),
      ]);
      await expect.poll(() => anaSession.page.evaluate(() => window.SDocs.currentMeta.comments.length))
        .toBe(2);
      await expect.poll(() => joshSession.page.evaluate(() => window.SDocs.currentMeta.comments.length))
        .toBe(2);

      await anaSession.page.evaluate(() => {
        const comment = window.SDocs.currentMeta.comments.find(item => item.author === 'Ana Bell');
        window.SDocs.currentMeta = window.SDocComments.updateComment(window.SDocs.currentMeta,
          comment.id, { text: 'Ana note edited' });
        window.SDocs.syncAll('comment');
      });
      await expect.poll(() => shared.writes.length).toBe(3);
      await joshSession.page.evaluate(() => window.SDocs.checkCloudNow());
      await expect.poll(() => joshSession.page.evaluate(() =>
        window.SDocs.currentMeta.comments.some(comment => comment.text === 'Ana note edited')))
        .toBe(true);

      await joshSession.page.evaluate(() => {
        const comment = window.SDocs.currentMeta.comments.find(item => item.author === 'Josh Summers');
        window.SDocs.currentMeta = window.SDocComments.removeComment(window.SDocs.currentMeta,
          comment.id);
        window.SDocs.syncAll('comment');
      });
      await expect.poll(() => shared.writes.length).toBe(4);
      await anaSession.page.evaluate(() => window.SDocs.checkCloudNow());
      savedComments = SDocYaml.parseFrontMatter(shared.markdown).meta.comments;
      expect(savedComments).toHaveLength(1);
      expect(savedComments[0]).toMatchObject({ author: 'Ana Bell', text: 'Ana note edited' });

      await openDocument(anaSession.page);
      await expect.poll(() => anaSession.page.evaluate(() => window.SDocs.currentMeta.comments))
        .toEqual([expect.objectContaining({ author: 'Ana Bell', text: 'Ana note edited' })]);

      shared.deniedUsers.add('usr-josh');
      const markdownBeforeDeniedSave = shared.markdown;
      await joshSession.page.evaluate(() => {
        const result = window.SDocComments.addBlockComment(window.SDocs.currentMeta || {},
          { block: 'p:0', block_text: 'Shared paragraph.' },
          { text: 'Denied note', author: 'Josh Summers', color: '#0a8f45' });
        window.SDocs.currentMeta = result.meta;
        window.SDocs.syncAll('comment');
      });
      await expect(joshSession.page.locator('#_sd_status-text'))
        .toContainText('Changes were not saved to Cloud.');
      expect(shared.markdown).toBe(markdownBeforeDeniedSave);

      const deniedPage = await joshSession.context.newPage();
      await openDocument(deniedPage, false);
      await expect(deniedPage.locator('#_sd_status-text'))
        .toHaveText('Could not open this Cloud document.');
      await expect(deniedPage.locator('body')).not.toContainText('Ana note edited');
    } finally {
      await Promise.all([anaSession.context.close(), joshSession.context.close()]);
    }
  });

test('an expired target preserves the local edit and offers copy recovery', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const revisionCalls = [];
  await page.route('**/api/cloud/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/cloud/v1/documents/doc-conflict/revisions') {
      revisionCalls.push(request.postDataJSON());
      return route.fulfill({ status: 409, json: { ok: false, error: 'target_too_old',
        document_id: 'doc-conflict', target_revision_id: 'rev-1',
        current_revision_id: 'rev-remote' } });
    }
    return route.fulfill({ status: 404, json: { ok: false, error: 'resource_unavailable' } });
  });

  await openFixtureDocument(page);
  await page.addStyleTag({ url: '/public/css/cloud-ui-lab.css' });
  await page.addScriptTag({ url: '/public/sdocs-cloud-account-selection.js' });
  await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
  await page.evaluate(() => {
    window.SDocs.cloudDocument = { id: 'doc-conflict', filename: 'draft.md',
      current_revision_id: 'rev-1', revision_number: 1 };
    window.SDocs._loadingDocument = false;
    window.SDocs.currentBody = '# Draft\n\nMy unsaved edit.';
    window.SDocs.syncAll('write');
  });

  await expect.poll(() => revisionCalls.length).toBe(1);
  expect(revisionCalls[0].target_revision_id).toBe('rev-1');
  await expect(page.locator('#_sd_status-text')).toContainText('not saved to Cloud');
  await expect(page.getByRole('heading', { name: 'Cloud could not combine your edits' })).toBeVisible();
  expect(await page.evaluate(() => window.SDocs.currentBody)).toContain('My unsaved edit.');

  await page.evaluate(() => {
    window.SDocs.currentBody += '\n\nA second local edit.';
    window.SDocs.syncAll('write');
  });
  await page.waitForTimeout(1000);
  expect(revisionCalls).toHaveLength(1);
  expect(await page.evaluate(() => window.SDocs.currentBody)).toContain('A second local edit.');
  await page.getByRole('button', { name: 'Copy my edits' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('A second local edit.');
});

test('local comments do not create Cloud documents or revisions', async ({ page }) => {
  const mutationCalls = [];
  await page.route('**/api/cloud/v1/**', async route => {
    if (route.request().method() !== 'GET') mutationCalls.push({
      method: route.request().method(), path: new URL(route.request().url()).pathname });
    return route.fulfill({ status: 404, json: { ok: false, error: 'resource_unavailable' } });
  });

  await openFixtureDocument(page);
  await page.addStyleTag({ url: '/public/css/cloud-ui-lab.css' });
  await page.addScriptTag({ url: '/public/sdocs-cloud-account-selection.js' });
  await page.addScriptTag({ url: '/public/sdocs-cloud-prototype.js' });
  await page.evaluate(() => {
    var result = window.SDocComments.addBlockComment(window.SDocs.currentMeta || {},
      { block: 'p:0', block_text: 'SmallDocs' },
      { text: 'Local only', author: 'Local reader', color: '#ffbb00' });
    window.SDocs.currentMeta = result.meta;
    window.SDocs.syncAll('comment');
  });
  await page.waitForTimeout(250);
  expect(mutationCalls).toEqual([]);
});
