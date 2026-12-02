'use strict';

const crypto = require('crypto');

const SUPPORTED_SCOPES = ['smalldocs:read', 'smalldocs:write', 'offline_access'];
const DEFAULT_SCOPE = 'smalldocs:read smalldocs:write';
const CODE_TTL_MS = 5 * 60 * 1000;
const MAX_REDIRECT_URIS = 10;

class OAuthError extends Error {
  constructor(oauthError, description, status = 400) {
    super(description || oauthError);
    this.oauthError = oauthError;
    this.description = description || oauthError;
    this.status = status;
  }
}

function timingSafeEqualText(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function normalizeResource(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.hash || parsed.search || parsed.username || parsed.password) return '';
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return parsed.origin + (pathname === '/' ? '' : pathname);
  } catch (_) {
    return '';
  }
}

const DISALLOWED_CUSTOM_SCHEMES = new Set([
  'http:', 'https:', 'javascript:', 'data:', 'vbscript:',
  'file:', 'blob:', 'about:', 'mailto:', 'tel:', 'sms:',
]);

function validateRedirectUri(uri) {
  if (typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed;
  try { parsed = new URL(trimmed); } catch (_) { return null; }
  if (parsed.hash || parsed.username || parsed.password) return null;
  if (parsed.protocol === 'https:') {
    if (!parsed.hostname) return null;
    return trimmed;
  }
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return trimmed;
    return null;
  }
  // RFC 8252 native desktop custom URI schemes (e.g. cursor://..., vscode://...)
  if (/^[a-z][a-z0-9+.-]*:$/.test(parsed.protocol) && !DISALLOWED_CUSTOM_SCHEMES.has(parsed.protocol)) {
    if (trimmed.startsWith(parsed.protocol + '//') && (parsed.hostname || (parsed.pathname && parsed.pathname !== '/'))) {
      return trimmed;
    }
  }
  return null;
}

function normalizeScope(rawScope) {
  if (rawScope == null || String(rawScope).trim() === '') return DEFAULT_SCOPE;
  const requested = String(rawScope).trim().split(/\s+/).filter(Boolean);
  const granted = [];
  for (const token of requested) {
    if (SUPPORTED_SCOPES.includes(token) && !granted.includes(token)) granted.push(token);
  }
  if (!granted.some((s) => s === 'smalldocs:read' || s === 'smalldocs:write')) {
    granted.unshift('smalldocs:read', 'smalldocs:write');
  }
  return granted.join(' ');
}

function parseScopes(scopeText) {
  return new Set(String(scopeText || '').trim().split(/\s+/).filter(Boolean));
}

function pkceS256(verifier) {
  return crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

class CloudMcpOAuth {
  constructor({ auth, origin, now }) {
    if (!auth || !auth.db) throw new Error('CloudMcpOAuth requires an initialized CloudAuthStore');
    this.auth = auth;
    this.db = auth.db;
    this.origin = String(origin || '').replace(/\/+$/, '');
    this.mcpResource = this.origin + '/mcp';
    this.now = now || (() => auth.now());
    this._createSchema();
  }

  _createSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cloud_oauth_clients (
        client_id TEXT PRIMARY KEY,
        client_name TEXT NOT NULL,
        redirect_uris_json TEXT NOT NULL,
        grant_types_json TEXT NOT NULL,
        token_endpoint_auth_method TEXT NOT NULL,
        client_secret_hash TEXT,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cloud_oauth_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES cloud_oauth_clients(client_id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        scope TEXT NOT NULL,
        resource TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        code_challenge_method TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        consumed_at_ms INTEGER,
        credential_id TEXT
      );
      CREATE INDEX IF NOT EXISTS cloud_oauth_codes_expires_idx
        ON cloud_oauth_codes(expires_at_ms);

      CREATE TABLE IF NOT EXISTS cloud_oauth_grants (
        credential_id TEXT PRIMARY KEY REFERENCES cloud_cli_credentials(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        resource TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
    `);
  }

  _hash(purpose, value) {
    return this.auth._hash('mcp-oauth:' + purpose, value);
  }

  protectedResourceMetadata() {
    return {
      resource: this.mcpResource,
      authorization_servers: [this.origin],
      scopes_supported: ['smalldocs:read', 'smalldocs:write'],
      bearer_methods_supported: ['header'],
      resource_documentation: this.origin + '/sdoc.md',
    };
  }

  authorizationServerMetadata() {
    return {
      issuer: this.origin,
      authorization_endpoint: this.origin + '/oauth/authorize',
      token_endpoint: this.origin + '/oauth/token',
      registration_endpoint: this.origin + '/oauth/register',
      revocation_endpoint: this.origin + '/oauth/revoke',
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: SUPPORTED_SCOPES.slice(),
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    };
  }

  wwwAuthenticateHeader(error, description) {
    const parts = [
      'resource_metadata="' + this.origin + '/.well-known/oauth-protected-resource"',
      'scope="smalldocs:read smalldocs:write"',
    ];
    if (error) parts.push('error="' + String(error).replace(/"/g, '') + '"');
    if (description) parts.push('error_description="' + String(description).replace(/"/g, '') + '"');
    return 'Bearer ' + parts.join(', ');
  }

  registerClient(input) {
    input = input || {};
    const rawUris = input.redirect_uris;
    if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > MAX_REDIRECT_URIS) {
      throw new OAuthError('invalid_redirect_uri', 'Provide between 1 and 10 valid redirect_uris.');
    }
    const redirectUris = [];
    for (const raw of rawUris) {
      const valid = validateRedirectUri(raw);
      if (!valid) {
        throw new OAuthError('invalid_redirect_uri', 'Redirect URIs must use https or loopback http without fragments.');
      }
      if (!redirectUris.includes(valid)) redirectUris.push(valid);
    }

    const authMethod = input.token_endpoint_auth_method == null
      ? 'none' : String(input.token_endpoint_auth_method).trim();
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(authMethod)) {
      throw new OAuthError('invalid_client_metadata', 'Unsupported token_endpoint_auth_method.');
    }

    const requestedGrants = Array.isArray(input.grant_types) && input.grant_types.length
      ? input.grant_types.map(String)
      : ['authorization_code', 'refresh_token'];
    const grantTypes = requestedGrants.filter((g) => g === 'authorization_code' || g === 'refresh_token');
    if (!grantTypes.includes('authorization_code')) {
      throw new OAuthError('invalid_client_metadata', 'grant_types must include authorization_code.');
    }

    const requestedResponses = Array.isArray(input.response_types) && input.response_types.length
      ? input.response_types.map(String)
      : ['code'];
    if (!requestedResponses.includes('code')) {
      throw new OAuthError('invalid_client_metadata', 'response_types must include code.');
    }

    const fallbackHost = new URL(redirectUris[0]).hostname;
    const rawName = typeof input.client_name === 'string' ? input.client_name.trim() : '';
    const clientName = (rawName || fallbackHost).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) || 'Connected app';

    const now = this.now();
    const clientId = 'mcpc_' + crypto.randomBytes(16).toString('base64url');
    let clientSecret = null;
    let clientSecretHash = null;
    if (authMethod !== 'none') {
      clientSecret = 'mcps_' + crypto.randomBytes(32).toString('base64url');
      clientSecretHash = this._hash('client-secret', clientSecret);
    }

    this.db.prepare(`
      INSERT INTO cloud_oauth_clients
        (client_id, client_name, redirect_uris_json, grant_types_json, token_endpoint_auth_method, client_secret_hash, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(clientId, clientName, JSON.stringify(redirectUris), JSON.stringify(grantTypes), authMethod, clientSecretHash, now);

    const response = {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: authMethod,
      client_id_issued_at: Math.floor(now / 1000),
    };
    if (clientSecret) {
      response.client_secret = clientSecret;
      response.client_secret_expires_at = 0;
    }
    return response;
  }

  getClient(clientId) {
    if (typeof clientId !== 'string' || !clientId) return null;
    const row = this.db.prepare('SELECT * FROM cloud_oauth_clients WHERE client_id = ?').get(clientId);
    if (!row) return null;
    return {
      clientId: row.client_id,
      clientName: row.client_name,
      redirectUris: JSON.parse(row.redirect_uris_json),
      grantTypes: JSON.parse(row.grant_types_json),
      tokenEndpointAuthMethod: row.token_endpoint_auth_method,
      clientSecretHash: row.client_secret_hash,
      createdAtMs: row.created_at_ms,
    };
  }

  validateAuthorizeParams(params) {
    const clientId = String(params.client_id || '').trim();
    const redirectUri = String(params.redirect_uri || '').trim();
    const client = this.getClient(clientId);
    if (!client) {
      throw new OAuthError('invalid_client', 'Unknown OAuth client.');
    }
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      throw new OAuthError('invalid_redirect_uri', 'Redirect URI does not match the registered client.');
    }

    const state = params.state != null ? String(params.state) : '';
    const responseType = String(params.response_type || '').trim();
    if (responseType !== 'code') {
      return {
        redirectError: { redirectUri, state, error: 'unsupported_response_type', description: 'Only response_type=code is supported.' },
      };
    }

    const codeChallenge = String(params.code_challenge || '').trim();
    const codeChallengeMethod = String(params.code_challenge_method || '').trim();
    if (codeChallengeMethod !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      return {
        redirectError: { redirectUri, state, error: 'invalid_request', description: 'PKCE with code_challenge_method=S256 is required.' },
      };
    }

    let resource = this.mcpResource;
    if (params.resource != null && String(params.resource).trim() !== '') {
      const normalized = normalizeResource(String(params.resource));
      if (normalized !== this.mcpResource && normalized !== this.origin) {
        return {
          redirectError: { redirectUri, state, error: 'invalid_target', description: 'Resource indicator must match ' + this.mcpResource + '.' },
        };
      }
      resource = this.mcpResource;
    }

    const scope = normalizeScope(params.scope);
    const parsedRedirect = new URL(redirectUri);
    const redirectHost = parsedRedirect.hostname || parsedRedirect.protocol.replace(/:$/, '');
    return {
      ok: true,
      client,
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri,
      redirectHost,
      state,
      scope,
      resource,
      codeChallenge,
      codeChallengeMethod: 'S256',
    };
  }

  issueAuthorizationCode({ userId, params }) {
    const checked = this.validateAuthorizeParams(params);
    if (checked.redirectError) return checked;
    this.auth._getActiveUser(userId);
    this.auth._requireCurrentTerms(userId);
    const now = this.now();
    const code = 'mcpcode_' + crypto.randomBytes(32).toString('base64url');
    const codeHash = this._hash('auth-code', code);
    this.db.prepare('DELETE FROM cloud_oauth_codes WHERE expires_at_ms <= ?').run(now - 60 * 60 * 1000);
    this.db.prepare(`
      INSERT INTO cloud_oauth_codes
        (code_hash, client_id, user_id, redirect_uri, scope, resource, code_challenge, code_challenge_method, created_at_ms, expires_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      codeHash, checked.clientId, userId, checked.redirectUri,
      checked.scope, checked.resource, checked.codeChallenge, checked.codeChallengeMethod,
      now, now + CODE_TTL_MS
    );
    return { ok: true, code, redirectUri: checked.redirectUri, state: checked.state };
  }

  _authenticateClient(clientId, clientSecret) {
    const client = this.getClient(clientId);
    if (!client) throw new OAuthError('invalid_client', 'Unknown OAuth client.', 401);
    if (client.tokenEndpointAuthMethod !== 'none') {
      if (!clientSecret || !client.clientSecretHash ||
          !timingSafeEqualText(this._hash('client-secret', clientSecret), client.clientSecretHash)) {
        throw new OAuthError('invalid_client', 'Client authentication failed.', 401);
      }
    }
    return client;
  }

  exchangeAuthorizationCode({ code, redirectUri, clientId, clientSecret, codeVerifier, resource }) {
    if (!code || typeof code !== 'string') {
      throw new OAuthError('invalid_request', 'Authorization code is required.');
    }
    if (!codeVerifier || typeof codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) {
      throw new OAuthError('invalid_grant', 'Valid PKCE code_verifier is required.');
    }
    const client = this._authenticateClient(clientId, clientSecret);
    const codeHash = this._hash('auth-code', code);
    const now = this.now();

    const outcome = this.db.transaction(() => {
      const row = this.db.prepare('SELECT * FROM cloud_oauth_codes WHERE code_hash = ?').get(codeHash);
      if (!row) return { error: new OAuthError('invalid_grant', 'Authorization code is invalid.') };
      if (row.consumed_at_ms != null) {
        if (row.credential_id) {
          this.db.prepare('UPDATE cloud_cli_credentials SET revoked_at_ms = ? WHERE id = ? AND revoked_at_ms IS NULL')
            .run(now, row.credential_id);
          this.db.prepare('UPDATE cloud_cli_access_tokens SET revoked_at_ms = ? WHERE credential_id = ? AND revoked_at_ms IS NULL')
            .run(now, row.credential_id);
        }
        return { error: new OAuthError('invalid_grant', 'Authorization code has already been used.') };
      }
      if (row.expires_at_ms <= now) {
        return { error: new OAuthError('invalid_grant', 'Authorization code has expired.') };
      }
      if (row.client_id !== client.clientId) {
        return { error: new OAuthError('invalid_grant', 'Authorization code does not belong to this client.') };
      }
      if (String(redirectUri || '') !== row.redirect_uri) {
        return { error: new OAuthError('invalid_grant', 'redirect_uri mismatch.') };
      }
      if (resource != null && String(resource).trim() !== '') {
        const normalized = normalizeResource(String(resource));
        if (normalized !== row.resource && normalized !== this.origin) {
          return { error: new OAuthError('invalid_target', 'Resource indicator mismatch.') };
        }
      }
      if (!timingSafeEqualText(pkceS256(codeVerifier), row.code_challenge)) {
        return { error: new OAuthError('invalid_grant', 'PKCE verification failed.') };
      }

      try {
        this.auth._getActiveUser(row.user_id);
        this.auth._requireCurrentTerms(row.user_id);
      } catch (err) {
        return { error: new OAuthError('access_denied', err.message || 'Account cannot be authorized.') };
      }

      const displayName = (client.clientName + ' (MCP)').slice(0, 120);
      const credential = this.auth._createCliCredential(row.user_id, displayName, now);
      this.db.prepare(`
        INSERT INTO cloud_oauth_grants (credential_id, client_id, scope, resource, created_at_ms)
        VALUES (?, ?, ?, ?, ?)
      `).run(credential.credentialId, client.clientId, row.scope, row.resource, now);
      this.db.prepare('UPDATE cloud_oauth_codes SET consumed_at_ms = ?, credential_id = ? WHERE code_hash = ?')
        .run(now, credential.credentialId, codeHash);

      return {
        ok: true,
        userId: row.user_id,
        credentialId: credential.credentialId,
        tokenResponse: {
          access_token: credential.accessToken,
          token_type: 'Bearer',
          expires_in: Math.max(1, Math.floor((credential.accessExpiresAtMs - now) / 1000)),
          refresh_token: credential.refreshToken,
          scope: row.scope,
        },
      };
    }).immediate();

    if (outcome.error) throw outcome.error;
    return outcome;
  }

  exchangeRefreshToken({ refreshToken, clientId, clientSecret, resource }) {
    if (!refreshToken || typeof refreshToken !== 'string') {
      throw new OAuthError('invalid_request', 'refresh_token is required.');
    }
    const client = this._authenticateClient(clientId, clientSecret);
    const refreshHash = this.auth._hash('cli-refresh', refreshToken);
    const cred = this.db.prepare(`
      SELECT c.id, g.client_id, g.scope, g.resource
      FROM cloud_cli_credentials c
      JOIN cloud_oauth_grants g ON g.credential_id = c.id
      WHERE c.refresh_token_hash = ? OR c.previous_refresh_token_hash = ?
    `).get(refreshHash, refreshHash);
    if (!cred) {
      // Check consumed refresh tokens for reuse revocation.
      const consumed = this.db.prepare(`
        SELECT h.credential_id, g.client_id
        FROM cloud_cli_consumed_refresh_tokens h
        JOIN cloud_oauth_grants g ON g.credential_id = h.credential_id
        WHERE h.token_hash = ?
      `).get(refreshHash);
      if (consumed && consumed.client_id === client.clientId) {
        try { this.auth.refreshCliCredential({ refreshToken }); } catch (_) {}
      }
      throw new OAuthError('invalid_grant', 'Refresh token is invalid or revoked.');
    }
    if (cred.client_id !== client.clientId) {
      throw new OAuthError('invalid_grant', 'Refresh token does not belong to this client.');
    }
    if (resource != null && String(resource).trim() !== '') {
      const normalized = normalizeResource(String(resource));
      if (normalized !== cred.resource && normalized !== this.origin) {
        throw new OAuthError('invalid_target', 'Resource indicator mismatch.');
      }
    }
    let refreshed;
    try {
      refreshed = this.auth.refreshCliCredential({ refreshToken });
    } catch (err) {
      throw new OAuthError('invalid_grant', err.message || 'Refresh token could not be refreshed.');
    }
    const now = this.now();
    return {
      ok: true,
      userId: refreshed.userId,
      credentialId: refreshed.credentialId,
      tokenResponse: {
        access_token: refreshed.accessToken,
        token_type: 'Bearer',
        expires_in: Math.max(1, Math.floor((refreshed.accessExpiresAtMs - now) / 1000)),
        refresh_token: refreshed.refreshToken,
        scope: cred.scope,
      },
    };
  }

  revokeToken({ token, clientId, clientSecret }) {
    if (typeof token !== 'string' || !token) return { ok: true };
    if (clientId) {
      const client = this.getClient(clientId);
      if (client && client.tokenEndpointAuthMethod !== 'none') {
        if (!clientSecret || !client.clientSecretHash ||
            !timingSafeEqualText(this._hash('client-secret', clientSecret), client.clientSecretHash)) {
          throw new OAuthError('invalid_client', 'Client authentication failed.', 401);
        }
      }
    }
    const accessHash = this.auth._hash('cli-access', token);
    const refreshHash = this.auth._hash('cli-refresh', token);
    const row = this.db.prepare(`
      SELECT c.id AS credential_id, c.user_id, g.client_id
      FROM cloud_cli_access_tokens a
      JOIN cloud_cli_credentials c ON c.id = a.credential_id
      JOIN cloud_oauth_grants g ON g.credential_id = c.id
      WHERE a.token_hash = ?
      UNION
      SELECT c.id AS credential_id, c.user_id, g.client_id
      FROM cloud_cli_credentials c
      JOIN cloud_oauth_grants g ON g.credential_id = c.id
      WHERE c.refresh_token_hash = ?
      LIMIT 1
    `).get(accessHash, refreshHash);
    if (!row) return { ok: true };
    if (clientId && row.client_id !== clientId) return { ok: true };
    try {
      this.auth.revokeCliCredential({ userId: row.user_id, credentialId: row.credential_id });
    } catch (_) {}
    return { ok: true };
  }

  authenticateBearer(token) {
    const result = this.auth.authenticateAccessToken(token);
    if (!result.ok) return { ok: false, reason: result.reason };
    const grant = this.db.prepare('SELECT client_id, scope, resource FROM cloud_oauth_grants WHERE credential_id = ?')
      .get(result.credential.id);
    if (!grant || grant.resource !== this.mcpResource) {
      return { ok: false, reason: 'invalid_token' };
    }
    if (!this.auth.hasAcceptedCurrentTerms(result.user.id)) {
      return { ok: false, reason: 'terms_acceptance_required' };
    }
    return {
      ok: true,
      user: result.user,
      credential: result.credential,
      clientId: grant.client_id,
      scope: grant.scope,
      scopes: parseScopes(grant.scope),
      resource: grant.resource,
    };
  }
}

module.exports = {
  CloudMcpOAuth,
  OAuthError,
  SUPPORTED_SCOPES,
  DEFAULT_SCOPE,
  normalizeResource,
  validateRedirectUri,
  pkceS256,
};
