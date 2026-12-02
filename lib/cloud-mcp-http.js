'use strict';

const path = require('path');

const MCP_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, MCP-Protocol-Version',
};

function escapeHtmlText(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function readFormOrJson(req, cloudAuthHttp, limit = 16 * 1024) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (contentType.includes('application/json')) return cloudAuthHttp.readJson(req, limit);
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let ended = false;
    req.on('data', (chunk) => {
      if (ended) return;
      size += chunk.length;
      if (size > limit) {
        ended = true;
        reject(Object.assign(new Error('payload_too_large'), { code: 'payload_too_large' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (ended) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      if (contentType.includes('application/x-www-form-urlencoded')) {
        const params = new URLSearchParams(raw);
        const obj = {};
        for (const [k, v] of params.entries()) obj[k] = v;
        return resolve(obj);
      }
      try { resolve(JSON.parse(raw)); }
      catch (_) {
        const params = new URLSearchParams(raw);
        const obj = {};
        for (const [k, v] of params.entries()) obj[k] = v;
        resolve(obj);
      }
    });
    req.on('error', reject);
  });
}

function oauthClientFromRequest(req, body) {
  const authHeader = String(req.headers.authorization || '');
  if (/^Basic\s+/i.test(authHeader)) {
    const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep >= 0) {
      const decodePart = (s) => { try { return decodeURIComponent(s.replace(/\+/g, '%20')); } catch (_) { return s; } };
      return { clientId: decodePart(decoded.slice(0, sep)), clientSecret: decodePart(decoded.slice(sep + 1)) };
    }
  }
  return {
    clientId: body && body.client_id ? String(body.client_id) : '',
    clientSecret: body && body.client_secret ? String(body.client_secret) : '',
  };
}

function redirectWithOAuthParams(res, redirectUri, params) {
  const target = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== '') target.searchParams.set(k, String(v));
  }
  res.writeHead(303, { Location: target.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  res.end();
}

function isMcpOrOAuthRoute(pathname) {
  return pathname === '/.well-known/oauth-protected-resource' ||
    pathname === '/.well-known/oauth-protected-resource/mcp' ||
    pathname === '/.well-known/oauth-authorization-server' ||
    pathname === '/.well-known/oauth-authorization-server/mcp' ||
    pathname === '/oauth/register' ||
    pathname === '/oauth/authorize' ||
    pathname === '/oauth/token' ||
    pathname === '/oauth/revoke' ||
    pathname === '/mcp';
}

function createMcpHttpHandler(deps) {
  const {
    publicOrigin,
    publicEnabled,
    singlePlanEnabled,
    cloudAuth,
    cloudAuthHttp,
    cloudAuthSession,
    cloudReferrals,
    cloudMcpOAuth,
    getCloudMcpServer,
    redirectForCloudTerms,
    verifiedCloudEmail,
    getClientIp,
    sendJson,
    serveHtmlWithRewrite,
    cloudDocumentJsonMaxBytes,
    publicDir,
  } = deps;

  return async function handleMcpAndOAuth(req, res, url) {
    const pathname = url.pathname;
    const mcpServer = getCloudMcpServer();
    if (!publicEnabled || !cloudMcpOAuth || !mcpServer) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }

    if (req.method === 'OPTIONS' && pathname !== '/oauth/authorize') {
      res.writeHead(204, { ...MCP_CORS_HEADERS, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') &&
        (pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/mcp')) {
      const payload = JSON.stringify(cloudMcpOAuth.protectedResourceMetadata());
      res.writeHead(200, { ...MCP_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      res.end(req.method === 'HEAD' ? '' : payload);
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') &&
        (pathname === '/.well-known/oauth-authorization-server' || pathname === '/.well-known/oauth-authorization-server/mcp')) {
      const payload = JSON.stringify(cloudMcpOAuth.authorizationServerMetadata());
      res.writeHead(200, { ...MCP_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      res.end(req.method === 'HEAD' ? '' : payload);
      return;
    }

    if (req.method === 'POST' && pathname === '/oauth/register') {
      try {
        const rate = cloudAuth.consumeRateLimit({
          action: 'mcp_oauth_register',
          key: getClientIp(req),
          limit: Number(process.env.CLOUD_OAUTH_REGISTER_LIMIT) || 30,
          windowMs: 60 * 60 * 1000,
        });
        if (!rate.allowed) {
          sendJson(res, 429, { error: 'too_many_requests', error_description: 'Too many client registrations. Try again later.' }, MCP_CORS_HEADERS);
          return;
        }
        const body = await cloudAuthHttp.readJson(req, 16 * 1024);
        const client = cloudMcpOAuth.registerClient(body);
        sendJson(res, 201, client, { ...MCP_CORS_HEADERS, Pragma: 'no-cache' });
      } catch (err) {
        const status = err.status || (err.code === 'payload_too_large' ? 413 : 400);
        sendJson(res, status, { error: err.oauthError || 'invalid_client_metadata', error_description: err.description || err.message }, MCP_CORS_HEADERS);
      }
      return;
    }

    if (pathname === '/oauth/authorize') {
      const secure = publicOrigin.startsWith('https://');
      const csrfCookieName = secure ? '__Host-sdocs_mcp_oauth_csrf' : 'sdocs_mcp_oauth_csrf';

      if (req.method === 'GET') {
        const params = Object.fromEntries(url.searchParams.entries());
        let checked;
        try {
          checked = cloudMcpOAuth.validateAuthorizeParams(params);
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
          res.end(err.description || 'Invalid OAuth authorization request.');
          return;
        }
        if (checked.redirectError) {
          redirectWithOAuthParams(res, checked.redirectError.redirectUri, {
            error: checked.redirectError.error,
            error_description: checked.redirectError.description,
            state: checked.redirectError.state,
          });
          return;
        }
        const authenticated = cloudAuthSession(req);
        if (!authenticated.ok) {
          res.writeHead(303, { Location: '/cloud/sign-in?return=' + encodeURIComponent(req.url), 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        if (redirectForCloudTerms(res, authenticated, req.url)) return;
        if (singlePlanEnabled && (!authenticated.user.firstName || !authenticated.user.lastName)) {
          res.writeHead(303, { Location: '/cloud/profile?return=' + encodeURIComponent(req.url), 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        const csrf = cloudAuthHttp.csrfToken();
        const scopeSet = new Set(checked.scope.split(/\s+/).filter(Boolean));
        const scopeItems = [];
        if (scopeSet.has('smalldocs:read') || scopeSet.has('smalldocs:write')) {
          scopeItems.push('<li>Read and search SmallDocs you can access</li>');
        }
        if (scopeSet.has('smalldocs:write')) {
          scopeItems.push('<li>Create, edit, and tag SmallDocs where you have editing permission</li>');
        }
        const userEmail = verifiedCloudEmail(authenticated.user.id);
        const userName = [authenticated.user.firstName, authenticated.user.lastName].filter(Boolean).join(' ');
        const userLabel = userName && userEmail ? userName + ' (' + userEmail + ')' : (userEmail || userName || authenticated.user.id);
        const cookieParts = [csrfCookieName + '=' + encodeURIComponent(csrf), 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=600'];
        if (secure) cookieParts.push('Secure');

      const parsedRedirect = new URL(checked.redirectUri);
      const formActionTarget = (parsedRedirect.protocol === 'https:' || parsedRedirect.protocol === 'http:')
        ? parsedRedirect.origin
        : parsedRedirect.protocol;

      serveHtmlWithRewrite(res, path.join(publicDir, 'cloud-oauth-authorize.html'), {
        '__OAUTH_CLIENT_NAME__': escapeHtmlText(checked.clientName),
        '__OAUTH_REDIRECT_HOST__': escapeHtmlText(checked.redirectHost),
        '__OAUTH_USER_LABEL__': escapeHtmlText(userLabel),
        '__OAUTH_SCOPE_ITEMS__': scopeItems.join(''),
        '__OAUTH_CSRF__': escapeHtmlText(csrf),
        '__OAUTH_CLIENT_ID__': escapeHtmlText(checked.clientId),
        '__OAUTH_REDIRECT_URI__': escapeHtmlText(checked.redirectUri),
        '__OAUTH_SCOPE__': escapeHtmlText(checked.scope),
        '__OAUTH_STATE__': escapeHtmlText(checked.state),
        '__OAUTH_CODE_CHALLENGE__': escapeHtmlText(checked.codeChallenge),
        '__OAUTH_RESOURCE__': escapeHtmlText(checked.resource),
      }, {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'same-origin',
        'Set-Cookie': cookieParts.join('; '),
        'Content-Security-Policy': "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; form-action 'self' " + formActionTarget + "; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
      });
        return;
      }

      if (req.method === 'POST') {
        if (!cloudAuthHttp.sameOrigin(req, publicOrigin)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end('Forbidden');
          return;
        }
        const authenticated = cloudAuthSession(req);
        if (!authenticated.ok) {
          res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end('Sign in required.');
          return;
        }
        let form;
        try { form = await readFormOrJson(req, cloudAuthHttp, 16 * 1024); }
        catch (_) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end('Invalid form submission.');
          return;
        }
        const cookies = cloudAuthHttp.parseCookies(req.headers.cookie);
        const cookieCsrf = cookies[csrfCookieName] || '';
        if (!cookieCsrf || !form.csrf || !cloudAuthHttp.timingSafeEqualString(cookieCsrf, String(form.csrf))) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end('Authorization session expired. Please restart connecting from your app.');
          return;
        }
        const clearCookieParts = [csrfCookieName + '=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
        if (secure) clearCookieParts.push('Secure');
        res.setHeader('Set-Cookie', clearCookieParts.join('; '));

        let checked;
        try { checked = cloudMcpOAuth.validateAuthorizeParams(form); }
        catch (err) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(err.description || 'Invalid OAuth authorization request.');
          return;
        }
        if (checked.redirectError) {
          redirectWithOAuthParams(res, checked.redirectError.redirectUri, {
            error: checked.redirectError.error,
            error_description: checked.redirectError.description,
            state: checked.redirectError.state,
          });
          return;
        }
        if (form.decision !== 'approve') {
          redirectWithOAuthParams(res, checked.redirectUri, {
            error: 'access_denied',
            error_description: 'The user declined the authorization request.',
            state: checked.state,
          });
          return;
        }
        try {
          const issued = cloudMcpOAuth.issueAuthorizationCode({ userId: authenticated.user.id, params: form });
          if (issued.redirectError) {
            redirectWithOAuthParams(res, issued.redirectError.redirectUri, {
              error: issued.redirectError.error,
              error_description: issued.redirectError.description,
              state: issued.redirectError.state,
            });
            return;
          }
          redirectWithOAuthParams(res, issued.redirectUri, { code: issued.code, state: issued.state });
        } catch (err) {
          redirectWithOAuthParams(res, checked.redirectUri, {
            error: 'access_denied',
            error_description: err.message || 'Could not authorize account.',
            state: checked.state,
          });
        }
        return;
      }

      res.writeHead(405, { Allow: 'GET, POST', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if (req.method === 'POST' && pathname === '/oauth/token') {
      try {
        const rate = cloudAuth.consumeRateLimit({
          action: 'mcp_oauth_token',
          key: getClientIp(req),
          limit: Number(process.env.CLOUD_OAUTH_TOKEN_LIMIT) || 120,
          windowMs: 15 * 60 * 1000,
        });
        if (!rate.allowed) {
          sendJson(res, 429, { error: 'too_many_requests', error_description: 'Rate limit exceeded.' }, MCP_CORS_HEADERS);
          return;
        }
        const body = await readFormOrJson(req, cloudAuthHttp, 16 * 1024);
        const { clientId, clientSecret } = oauthClientFromRequest(req, body);
        const grantType = String(body.grant_type || '').trim();
        let result;
        if (grantType === 'authorization_code') {
          result = cloudMcpOAuth.exchangeAuthorizationCode({
            code: body.code,
            redirectUri: body.redirect_uri,
            clientId,
            clientSecret,
            codeVerifier: body.code_verifier,
            resource: body.resource,
          });
          if (cloudReferrals) cloudReferrals.recordInstallation(result.userId);
        } else if (grantType === 'refresh_token') {
          result = cloudMcpOAuth.exchangeRefreshToken({
            refreshToken: body.refresh_token,
            clientId,
            clientSecret,
            resource: body.resource,
          });
        } else {
          sendJson(res, 400, { error: 'unsupported_grant_type', error_description: 'Supported grant types are authorization_code and refresh_token.' }, MCP_CORS_HEADERS);
          return;
        }
        sendJson(res, 200, result.tokenResponse, { ...MCP_CORS_HEADERS, Pragma: 'no-cache' });
      } catch (err) {
        const status = err.status || (err.code === 'payload_too_large' ? 413 : 400);
        sendJson(res, status, { error: err.oauthError || 'invalid_request', error_description: err.description || err.message }, { ...MCP_CORS_HEADERS, Pragma: 'no-cache' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/oauth/revoke') {
      try {
        const body = await readFormOrJson(req, cloudAuthHttp, 16 * 1024);
        const { clientId, clientSecret } = oauthClientFromRequest(req, body);
        cloudMcpOAuth.revokeToken({ token: body.token, clientId, clientSecret });
        res.writeHead(200, { ...MCP_CORS_HEADERS, 'Cache-Control': 'no-store' });
        res.end();
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.oauthError || 'invalid_request', error_description: err.description || err.message }, MCP_CORS_HEADERS);
      }
      return;
    }

    if (pathname === '/mcp') {
      const authHeader = String(req.headers.authorization || '');
      const bearer = /^Bearer\s+(.+)$/i.exec(authHeader);
      if (!bearer) {
        sendJson(res, 401, { error: 'unauthorized', error_description: 'Bearer access token required.' }, {
          ...MCP_CORS_HEADERS,
          'WWW-Authenticate': cloudMcpOAuth.wwwAuthenticateHeader(),
        });
        return;
      }
      const authResult = cloudMcpOAuth.authenticateBearer(bearer[1].trim());
      if (!authResult.ok) {
        if (authResult.reason === 'terms_acceptance_required') {
          sendJson(res, 403, { error: 'terms_acceptance_required', terms_url: publicOrigin + '/cloud/terms' }, MCP_CORS_HEADERS);
          return;
        }
        sendJson(res, 401, { error: 'invalid_token', error_description: 'Access token is invalid or expired.' }, {
          ...MCP_CORS_HEADERS,
          'WWW-Authenticate': cloudMcpOAuth.wwwAuthenticateHeader('invalid_token', 'Access token is invalid or expired.'),
        });
        return;
      }

      if (req.method === 'DELETE') {
        res.writeHead(204, { ...MCP_CORS_HEADERS, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (req.method === 'GET' || req.method !== 'POST') {
        res.writeHead(405, { ...MCP_CORS_HEADERS, Allow: 'POST, DELETE', 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      let payload;
      try {
        payload = await cloudAuthHttp.readJson(req, cloudDocumentJsonMaxBytes);
      } catch (err) {
        const status = err.code === 'payload_too_large' ? 413 : 400;
        sendJson(res, status, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, MCP_CORS_HEADERS);
        return;
      }

      try {
        const reply = await mcpServer.handleRpcPayload(payload, authResult, getClientIp(req));
        const protocolHeader = req.headers['mcp-protocol-version'] || '2025-06-18';
        if (reply.status === 202 || reply.body === null) {
          res.writeHead(202, { ...MCP_CORS_HEADERS, 'MCP-Protocol-Version': protocolHeader, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendJson(res, reply.status, reply.body, { ...MCP_CORS_HEADERS, 'MCP-Protocol-Version': protocolHeader });
      } catch (_) {
        sendJson(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } }, MCP_CORS_HEADERS);
      }
      return;
    }

    res.writeHead(405, { 'Cache-Control': 'no-store' });
    res.end();
  };
}

module.exports = { createMcpHttpHandler, isMcpOrOAuthRoute, MCP_CORS_HEADERS };
