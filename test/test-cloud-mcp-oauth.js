'use strict';

module.exports = function ({ test, assert }) {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const crypto = require('crypto');
  const { createAuthStore } = require('../lib/cloud-auth');
  const { CURRENT_TERMS_VERSION } = require('../lib/cloud-terms');
  const { CloudMcpOAuth, validateRedirectUri, pkceS256 } = require('../lib/cloud-mcp-oauth');
  const { mergeTagsIntoMarkdown } = require('../lib/cloud-mcp-server');

  function withOAuth(run) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdocs-mcp-oauth-'));
    let now = Date.UTC(2026, 10, 28, 12, 0, 0);
    const auth = createAuthStore({
      dbPath: path.join(dir, 'auth.db'),
      pepper: crypto.randomBytes(32).toString('hex'),
      now: () => now,
    });
    const oauth = new CloudMcpOAuth({ auth, origin: 'https://smalldocs.org', now: () => now });
    const user = auth.signInWithVerifiedEmail('alice@example.test').user;
    auth.updateUserProfile({ userId: user.id, firstName: 'Alice', lastName: 'Tester' });
    auth.acceptCurrentTerms({ userId: user.id, termsVersion: CURRENT_TERMS_VERSION });
    try {
      run({ auth, oauth, user, advance: (ms) => { now += ms; } });
    } finally {
      auth.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  test('MCP OAuth metadata advertises RFC 9728, RFC 8414, S256 PKCE, and DCR', () => withOAuth(({ oauth }) => {
    const prm = oauth.protectedResourceMetadata();
    assert.strictEqual(prm.resource, 'https://smalldocs.org/mcp');
    assert.deepStrictEqual(prm.authorization_servers, ['https://smalldocs.org']);
    assert.ok(prm.scopes_supported.includes('smalldocs:write'));

    const as = oauth.authorizationServerMetadata();
    assert.strictEqual(as.issuer, 'https://smalldocs.org');
    assert.strictEqual(as.authorization_endpoint, 'https://smalldocs.org/oauth/authorize');
    assert.strictEqual(as.token_endpoint, 'https://smalldocs.org/oauth/token');
    assert.strictEqual(as.registration_endpoint, 'https://smalldocs.org/oauth/register');
    assert.deepStrictEqual(as.code_challenge_methods_supported, ['S256']);
    assert.ok(oauth.wwwAuthenticateHeader().includes('resource_metadata="https://smalldocs.org/.well-known/oauth-protected-resource"'));
  }));

  test('MCP OAuth redirect URI validation allows https, loopback http, and native desktop schemes', () => {
    assert.strictEqual(validateRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect'), 'https://chatgpt.com/connector_platform_oauth_redirect');
    assert.strictEqual(validateRedirectUri('https://claude.ai/api/mcp/auth_callback'), 'https://claude.ai/api/mcp/auth_callback');
    assert.strictEqual(validateRedirectUri('http://127.0.0.1:4321/callback'), 'http://127.0.0.1:4321/callback');
    assert.strictEqual(validateRedirectUri('http://localhost:8080/cb'), 'http://localhost:8080/cb');
    assert.strictEqual(validateRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback'), 'cursor://anysphere.cursor-mcp/oauth/callback');
    assert.strictEqual(validateRedirectUri('vscode://vscode.mcp/oauth/callback'), 'vscode://vscode.mcp/oauth/callback');
    for (const bad of [
      'http://evil.example/cb',
      'javascript:alert(1)',
      'https://chatgpt.com/cb#frag',
      'https://user:pass@chatgpt.com/cb',
      'data:text/html,hi',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      'cursor://',
      '',
    ]) {
      assert.strictEqual(validateRedirectUri(bad), null, 'should reject ' + bad);
    }
  });

  test('MCP OAuth PKCE S256, code replay revocation, refresh rotation, and revoke', () => withOAuth(({ oauth, user }) => {
    const client = oauth.registerClient({
      client_name: 'ChatGPT',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      token_endpoint_auth_method: 'none',
    });
    assert.ok(client.client_id.startsWith('mcpc_'));
    assert.strictEqual(client.client_secret, undefined);

    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = pkceS256(verifier);

    // Unregistered redirect URI must throw (never redirect).
    assert.throws(() => oauth.validateAuthorizeParams({
      client_id: client.client_id,
      redirect_uri: 'https://evil.example/cb',
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }), (err) => err.oauthError === 'invalid_redirect_uri');

    // Wrong resource returns redirectError.
    const badRes = oauth.validateAuthorizeParams({
      client_id: client.client_id,
      redirect_uri: client.redirect_uris[0],
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: 'https://other.example/mcp',
    });
    assert.strictEqual(badRes.redirectError.error, 'invalid_target');

    const issued = oauth.issueAuthorizationCode({
      userId: user.id,
      params: {
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0],
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        resource: 'https://smalldocs.org/mcp',
        scope: 'smalldocs:read smalldocs:write',
        state: 'xyz',
      },
    });
    assert.strictEqual(issued.ok, true);

    // Wrong verifier fails without consuming code? Let's verify wrong verifier fails.
    assert.throws(() => oauth.exchangeAuthorizationCode({
      code: issued.code,
      redirectUri: client.redirect_uris[0],
      clientId: client.client_id,
      codeVerifier: crypto.randomBytes(32).toString('base64url'),
      resource: 'https://smalldocs.org/mcp',
    }), (err) => err.oauthError === 'invalid_grant');

    // Correct exchange succeeds.
    const exchanged = oauth.exchangeAuthorizationCode({
      code: issued.code,
      redirectUri: client.redirect_uris[0],
      clientId: client.client_id,
      codeVerifier: verifier,
      resource: 'https://smalldocs.org/mcp',
    });
    assert.strictEqual(exchanged.tokenResponse.token_type, 'Bearer');
    assert.ok(exchanged.tokenResponse.access_token);
    assert.ok(exchanged.tokenResponse.refresh_token);

    const authed = oauth.authenticateBearer(exchanged.tokenResponse.access_token);
    assert.strictEqual(authed.ok, true);
    assert.strictEqual(authed.user.id, user.id);
    assert.strictEqual(authed.resource, 'https://smalldocs.org/mcp');

    // Refresh rotates tokens and invalidates the previous access token.
    const refreshed = oauth.exchangeRefreshToken({
      refreshToken: exchanged.tokenResponse.refresh_token,
      clientId: client.client_id,
      resource: 'https://smalldocs.org/mcp',
    });
    assert.notStrictEqual(refreshed.tokenResponse.access_token, exchanged.tokenResponse.access_token);
    assert.strictEqual(oauth.authenticateBearer(exchanged.tokenResponse.access_token).ok, false);
    assert.strictEqual(oauth.authenticateBearer(refreshed.tokenResponse.access_token).ok, true);

    // Replaying the consumed authorization code revokes the minted credential immediately.
    assert.throws(() => oauth.exchangeAuthorizationCode({
      code: issued.code,
      redirectUri: client.redirect_uris[0],
      clientId: client.client_id,
      codeVerifier: verifier,
      resource: 'https://smalldocs.org/mcp',
    }), (err) => err.oauthError === 'invalid_grant');
    assert.strictEqual(oauth.authenticateBearer(refreshed.tokenResponse.access_token).ok, false);
  }));

  test('mergeTagsIntoMarkdown adds front matter tags cleanly and preserves existing metadata', () => {
    const plain = mergeTagsIntoMarkdown('# Title\n\nBody text.', ['finance', '#mortgage', 'finance']);
    assert.ok(plain.startsWith('---\n'));
    assert.ok(plain.includes('finance'));
    assert.ok(plain.includes('mortgage'));
    assert.ok(plain.includes('# Title'));

    const withMeta = mergeTagsIntoMarkdown('---\ntags:\n  - existing\n---\n# Heading\n', ['added', 'existing']);
    assert.ok(withMeta.includes('existing'));
    assert.ok(withMeta.includes('added'));
    assert.strictEqual(withMeta.match(/existing/g).length, 1);
  });
};
