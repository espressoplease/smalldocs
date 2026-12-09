const { test, expect } = require('@playwright/test');
const crypto = require('crypto');
const http = require('http');
const { startFixture } = require('./cloud-onboarding-fixture');

test.use({ serviceWorkers: 'block' });

let f;
test.beforeAll(async () => {
  f = await startFixture({ singlePlan: true, analytics: true });
  await f.api('bob', '/api/cloud/v1/onboarding/complete', 'POST', {});
});
test.afterAll(async () => { if (f) await f.close(); });

function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}

async function mcpRpc(token, body, extraHeaders = {}) {
  const res = await fetch(f.origin + '/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
}

test('OAuth 2.1 discovery, DCR, browser consent, MCP CRUD tools, refresh, and revocation', async ({ page }) => {
  // 1. Unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate header.
  const unauth = await fetch(f.origin + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  });
  expect(unauth.status).toBe(401);
  const wwwAuth = unauth.headers.get('www-authenticate') || '';
  expect(wwwAuth).toContain('Bearer ');
  expect(wwwAuth).toContain('resource_metadata="' + f.origin + '/.well-known/oauth-protected-resource"');

  // 2. Discovery metadata endpoints (root + path-appended + AS metadata).
  const prm = await (await fetch(f.origin + '/.well-known/oauth-protected-resource')).json();
  const prmPath = await (await fetch(f.origin + '/.well-known/oauth-protected-resource/mcp')).json();
  expect(prm).toEqual(prmPath);
  expect(prm.resource).toBe(f.origin + '/mcp');
  expect(prm.authorization_servers).toEqual([f.origin]);

  const asMeta = await (await fetch(f.origin + '/.well-known/oauth-authorization-server')).json();
  expect(asMeta.code_challenge_methods_supported).toContain('S256');
  expect(asMeta.authorization_endpoint).toBe(f.origin + '/oauth/authorize');
  expect(asMeta.token_endpoint).toBe(f.origin + '/oauth/token');
  expect(asMeta.registration_endpoint).toBe(f.origin + '/oauth/register');

  // 3. Dynamic Client Registration (RFC 7591) with a real local callback receiver.
  const callbacks = [];
  const cbServer = http.createServer((req, res) => {
    callbacks.push(new URL(req.url, 'http://127.0.0.1'));
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('callback received');
  });
  await new Promise((resolve) => cbServer.listen(0, '127.0.0.1', resolve));
  const redirectUri = 'http://127.0.0.1:' + cbServer.address().port + '/oauth-callback';
  try {
  const regRes = await fetch(asMeta.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'ChatGPT',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
    }),
  });
  expect(regRes.status).toBe(201);
  const client = await regRes.json();
  expect(client.client_id).toMatch(/^mcpc_/);

  // 4. Unauthenticated /oauth/authorize redirects to /cloud/sign-in.
  const { verifier, challenge } = pkce();
  const authUrl = new URL(asMeta.authorization_endpoint);
  authUrl.searchParams.set('client_id', client.client_id);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'smalldocs:read smalldocs:write');
  authUrl.searchParams.set('state', 'state-abc-123');
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('resource', f.origin + '/mcp');

  const unauthAuthorize = await fetch(authUrl.toString(), { redirect: 'manual' });
  expect(unauthAuthorize.status).toBe(303);
  expect(unauthAuthorize.headers.get('location')).toContain('/cloud/sign-in?return=');

  // 5. Sign in as bob and inspect the consent screen in Playwright.
  await page.context().addCookies([{ name: 'sdocs_cloud', value: f.users.bob.sessionToken, url: f.origin }]);
  await page.goto(authUrl.toString());
  await expect(page.getByRole('heading', { name: 'Connect ChatGPT' })).toBeVisible();
  await expect(page.locator('.auth-card')).toContainText('127.0.0.1');
  await expect(page.locator('.auth-card')).toContainText(f.users.bob.email);

  // Test Cancel flow first.
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => callbacks.length).toBe(1);
  expect(callbacks[0].searchParams.get('error')).toBe('access_denied');
  expect(callbacks[0].searchParams.get('state')).toBe('state-abc-123');

  // Now approve access.
  await page.goto(authUrl.toString());
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect.poll(() => callbacks.length).toBe(2);
  const code = callbacks[1].searchParams.get('code');
  expect(code).toMatch(/^mcpcode_/);
  expect(callbacks[1].searchParams.get('state')).toBe('state-abc-123');

  // 6. Exchange authorization code + PKCE verifier at /oauth/token (form-encoded).
  const tokenRes = await fetch(asMeta.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: verifier,
      resource: f.origin + '/mcp',
    }),
  });
  expect(tokenRes.status).toBe(200);
  const tokens = await tokenRes.json();
  expect(tokens.token_type).toBe('Bearer');
  expect(tokens.access_token).toBeTruthy();
  expect(tokens.refresh_token).toBeTruthy();

  // Connected machines lists the MCP client so the user can revoke it.
  const creds = await f.api('bob', '/api/cloud/v1/cli/credentials');
  expect(creds.status).toBe(200);
  const mcpCred = creds.data.credentials.find((c) => c.displayName === 'ChatGPT (MCP)');
  expect(mcpCred).toBeTruthy();

  // 7. MCP Streamable HTTP lifecycle.
  const getMcp = await fetch(f.origin + '/mcp', { headers: { Authorization: 'Bearer ' + tokens.access_token } });
  expect(getMcp.status).toBe(405);
  expect(getMcp.headers.get('allow')).toContain('POST');

  const init = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'chatgpt', version: '1.0' } },
  });
  expect(init.status).toBe(200);
  expect(init.json.result.protocolVersion).toBe('2025-06-18');
  expect(init.json.result.serverInfo.name).toBe('smalldocs');
  expect(init.json.result.instructions).toContain('get_authoring_guide');
  expect(init.json.result.instructions).toContain('create_library');

  const notif = await mcpRpc(tokens.access_token, { jsonrpc: '2.0', method: 'notifications/initialized' });
  expect(notif.status).toBe(202);

  const toolsList = await mcpRpc(tokens.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const toolNames = toolsList.json.result.tools.map((t) => t.name);
  expect(toolNames).toEqual(expect.arrayContaining(['list_libraries', 'create_library', 'list_tags', 'get_authoring_guide', 'create_document', 'search', 'list_documents', 'fetch', 'edit_document', 'update_tags', 'list_comments']));

  // Create a new Team library via MCP, verify it appears in list_libraries, and save a doc into it.
  const emptyLib = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 201, method: 'tools/call',
    params: { name: 'create_library', arguments: { name: '   ' } },
  });
  expect(emptyLib.json.result.isError).toBe(true);

  const createdLib = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 202, method: 'tools/call',
    params: { name: 'create_library', arguments: { name: 'Agent Team Library' } },
  });
  const libData = createdLib.json.result.structuredContent;
  expect(libData.ok).toBe(true);
  expect(libData.library.name).toBe('Agent Team Library');
  expect(libData.library.kind).toBe('team');
  expect(libData.library.role).toBe('owner');
  expect(libData.library.can_write).toBe(true);
  expect(libData.url).toBe(f.origin + '/library?scope=cloud&workspace=' + encodeURIComponent(libData.library.id));

  const listedLibs = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 203, method: 'tools/call',
    params: { name: 'list_libraries', arguments: {} },
  });
  expect(listedLibs.json.result.structuredContent.libraries.some((l) => l.id === libData.library.id && l.name === 'Agent Team Library')).toBe(true);

  const docInNewLib = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 204, method: 'tools/call',
    params: {
      name: 'create_document',
      arguments: {
        library_id: libData.library.id,
        title: 'Team Kickoff',
        tags: ['team'],
        markdown: '# Team Kickoff\n\nCreated directly in the agent-created library.\n',
      },
    },
  });
  expect(docInNewLib.json.result.structuredContent.ok).toBe(true);
  expect(docInNewLib.json.result.structuredContent.library.id).toBe(libData.library.id);

  // Read authoring guide via tool and via MCP resource.
  const guide = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_authoring_guide', arguments: { topic: 'charts' } },
  });
  expect(guide.json.result.content[0].text).toContain('chart');

  const resource = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'smalldocs://authoring/diagrams' },
  });
  expect(resource.json.result.contents[0].text).toContain('mermaid');

  // Create a tagged SmallDoc via MCP.
  const created = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: {
      name: 'create_document',
      arguments: {
        title: 'Mortgage Breakdown',
        tags: ['finance', 'mortgage'],
        markdown: '# Mortgage Breakdown\n\n## Monthly Payment\n\nPrincipal plus interest equals 2,150 per month.\n',
      },
    },
  });
  const createdData = created.json.result.structuredContent;
  expect(createdData.ok).toBe(true);
  expect(createdData.tags).toEqual(expect.arrayContaining(['finance', 'mortgage']));
  expect(createdData.url).toBe(f.origin + '/docs?cloud-document=' + createdData.document_id);

  // Verify opening the returned Cloud URL in the browser renders the document!
  await page.goto(createdData.url);
  await expect(page.locator('#_sd_rendered h1')).toHaveText('Mortgage Breakdown');

  // Search finds the created SmallDoc.
  const searched = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: { name: 'search', arguments: { query: 'Mortgage' } },
  });
  expect(searched.json.result.structuredContent.results[0].id).toBe(createdData.document_id);

  // Fetch outline + full content.
  const fetched = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: { name: 'fetch', arguments: { id: createdData.document_id } },
  });
  expect(fetched.json.result.structuredContent.markdown).toContain('2,150 per month');

  // Targeted edit with base_revision_id + reason.
  const edited = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 8, method: 'tools/call',
    params: {
      name: 'edit_document',
      arguments: {
        document_id: createdData.document_id,
        base_revision_id: fetched.json.result.structuredContent.revision_id,
        reason: 'Update monthly payment figure after rate change',
        edits: [{ old_text: '2,150 per month', new_text: '2,040 per month' }],
      },
    },
  });
  expect(edited.json.result.structuredContent.ok).toBe(true);

  const fetchedAfterEdit = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 9, method: 'tools/call',
    params: { name: 'fetch', arguments: { id: createdData.document_id } },
  });
  expect(fetchedAfterEdit.json.result.structuredContent.markdown).toContain('2,040 per month');

  // Update tags.
  const retagged = await mcpRpc(tokens.access_token, {
    jsonrpc: '2.0', id: 10, method: 'tools/call',
    params: {
      name: 'update_tags',
      arguments: {
        document_id: createdData.document_id,
        tags: ['finance', 'mortgage', 'home-buying'],
        base_revision_id: fetchedAfterEdit.json.result.structuredContent.revision_id,
        reason: 'Add home-buying tag for easier lookup',
      },
    },
  });
  expect(retagged.json.result.structuredContent.tags).toEqual(expect.arrayContaining(['home-buying']));

  // 8. Refresh token works and old access token stops working.
  const refreshRes = await fetch(asMeta.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
      resource: f.origin + '/mcp',
    }),
  });
  expect(refreshRes.status).toBe(200);
  const refreshed = await refreshRes.json();
  expect((await mcpRpc(tokens.access_token, { jsonrpc: '2.0', id: 11, method: 'ping' })).status).toBe(401);
  expect((await mcpRpc(refreshed.access_token, { jsonrpc: '2.0', id: 12, method: 'ping' })).status).toBe(200);

  // 9. Revoking the credential in Connected machines immediately blocks MCP access.
  const del = await f.api('bob', '/api/cloud/v1/cli/credentials/' + mcpCred.id, 'DELETE');
  expect(del.status).toBe(200);
  expect((await mcpRpc(refreshed.access_token, { jsonrpc: '2.0', id: 13, method: 'ping' })).status).toBe(401);
  } finally {
    await new Promise((resolve) => cbServer.close(resolve));
  }
});
