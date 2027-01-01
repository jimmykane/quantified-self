import { PUBLIC_MCP_TOOL_NAMES } from './tool-output-schemas';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request } from 'firebase-functions/v2/https';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  DEFAULT_NEGOTIATED_PROTOCOL_VERSION,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MCP_OAUTH_SCOPES, McpBearerAuthenticationError, McpOAuthClientAuthenticationError, McpOAuthError } from './oauth.service';
import { McpTrainingPreviewLoopGuardError } from './training-preview-loop-guard';
import { mcpApi } from './server';

const { authenticateBearer, exchangeAuthorizationCode, exchangeRefreshToken, consumeInvalidTrainingPreviewAttempt, warn, logError, info } = vi.hoisted(() => ({
  authenticateBearer: vi.fn(),
  exchangeAuthorizationCode: vi.fn(),
  exchangeRefreshToken: vi.fn(),
  consumeInvalidTrainingPreviewAttempt: vi.fn(),
  warn: vi.fn(),
  logError: vi.fn(),
  info: vi.fn(),
}));

vi.mock('./oauth.service', async importOriginal => ({
  ...await importOriginal<typeof import('./oauth.service')>(),
  createMcpOAuthService: () => ({ authenticateBearer, exchangeAuthorizationCode, exchangeRefreshToken }),
}));

vi.mock('./training-preview-loop-guard', async importOriginal => ({
  ...await importOriginal<typeof import('./training-preview-loop-guard')>(),
  consumeInvalidTrainingPreviewAttempt,
}));

vi.mock('firebase-functions/logger', () => ({ warn, error: logError, info }));

const VERSION = '2026-07-28';

function modernRequest(method = 'server/discover', args: Record<string, unknown> = {}) {
  return {
    jsonrpc: '2.0', id: 1, method,
    params: {
      ...args,
      _meta: {
        [PROTOCOL_VERSION_META_KEY]: VERSION,
        [CLIENT_INFO_META_KEY]: { name: 'protocol-test', version: '1.0.0' },
        [CLIENT_CAPABILITIES_META_KEY]: {},
      },
    },
  };
}

// Exercise the real Function boundary and Node adapter, including Firebase's
// already-consumed body. Only OAuth persistence is replaced with a fixture.
describe('MCP Function protocol compatibility', () => {
  const httpServer = createServer(async (incoming, outgoing) => {
    try {
      const chunks: Buffer[] = [];

      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown = raw;

      try { body = JSON.parse(raw); } catch { /* Preserve malformed JSON. */ }

      const request = Object.assign(incoming, {
        body,
        get(name: string) { return incoming.headers[name.toLowerCase()]; },
      }) as Request;

      const response = Object.assign(outgoing, {
        set(name: string, value: string) {
          outgoing.setHeader(name, value);

          return response;
        },
        status(code: number) {
          outgoing.statusCode = code;

          return response;
        },
        json(value: unknown) {
          outgoing.setHeader('content-type', 'application/json');
          outgoing.end(JSON.stringify(value));

          return response;
        },
      });

      await mcpApi(request, response as Parameters<typeof mcpApi>[1]);
    } catch {
      outgoing.statusCode = 500;
      outgoing.end('Harness failure');
    }
  });

  let url: string;
  beforeAll(async () => {
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) => httpServer.close(error => error ? reject(error) : resolve()));
  });
  beforeEach(() => {
    vi.clearAllMocks();

    const tokens = { access_token: 'private-access-canary', refresh_token: 'private-refresh-canary',
      token_type: 'Bearer', expires_in: 3600, scope: 'metrics:read' };

    exchangeAuthorizationCode.mockReset().mockResolvedValue(tokens);
    exchangeRefreshToken.mockReset().mockResolvedValue(tokens);
    authenticateBearer.mockResolvedValue({
      uid: 'protocol-user', clientId: 'https://client.example/client.json',
      connectionId: 'protocol-connection', scopes: Object.values(MCP_OAUTH_SCOPES),
    });
    consumeInvalidTrainingPreviewAttempt.mockResolvedValue(undefined);
  });

  function post(body: unknown, headers: Record<string, string | null> = {}) {
    const record = body as { method?: string; params?: { name?: string } };

    const requestHeaders = new Headers({
      authorization: 'Bearer fixture-token',
      'user-agent': 'Claude-User',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': VERSION,
      'mcp-method': record.method ?? '',
      ...(record.params?.name ? { 'mcp-name': record.params.name } : {}),
    });

    for (const [name, value] of Object.entries(headers)) {
      if (value === null) requestHeaders.delete(name);
      else requestHeaders.set(name, value);
    }

    return fetch(url, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify(body),
    });
  }

  const tokenParams = {
    grant_type: 'refresh_token', refresh_token: 'private-refresh-canary',
    client_id: 'https://client.example/private-client-canary',
    resource: 'https://quantified-self.io/mcp',
  };

  function tokenRequest(body = new URLSearchParams(tokenParams).toString(), contentType = 'application/x-www-form-urlencoded') {
    return fetch(url.replace(/\/mcp$/, '/oauth/token'), {
      method: 'POST', headers: { 'content-type': contentType, 'user-agent': 'Grok' }, body,
    });
  }

  function expectPrivateTokenLogs() {
    expect(JSON.stringify([...info.mock.calls, ...warn.mock.calls, ...logError.mock.calls]))
      .not.toMatch(/private-.*canary|client\.example|quantified-self\.io/);
  }

  it.each(['authorization_code', 'refresh_token'])('logs safe successful %s exchanges without changing the token response', async grantType => {
    const response = await tokenRequest(new URLSearchParams({ ...tokenParams, grant_type: grantType,
      code: 'private-code-canary', code_verifier: 'private-verifier-canary',
      client_assertion: 'private-assertion-canary' }).toString());

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ access_token: 'private-access-canary', refresh_token: 'private-refresh-canary' });
    expect(info).toHaveBeenCalledExactlyOnceWith('[MCP OAuth] Token request served', {
      clientFamily: 'grok', grantType, resourceStatus: 'matches', elapsedMs: expect.any(Number), statusCode: 200,
    });
    expect(grantType === 'refresh_token' ? exchangeRefreshToken : exchangeAuthorizationCode).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
    expectPrivateTokenLogs();
  });

  it('logs inactive connection refreshes at INFO with the same OAuth rejection', async () => {
    exchangeRefreshToken.mockRejectedValueOnce(new McpOAuthError(
      'invalid_grant', 'The MCP connection is no longer active.', 400, 'inactive_connection',
    ));
    const response = await tokenRequest();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'invalid_grant', error_description: 'The MCP connection is no longer active.',
    });
    expect(info).toHaveBeenCalledExactlyOnceWith('[MCP OAuth] Token request rejected', {
      clientFamily: 'grok', grantType: 'refresh_token', resourceStatus: 'matches', elapsedMs: expect.any(Number),
      statusCode: 400, errorCode: 'invalid_grant', reason: 'inactive_connection', connectionRevoked: false,
    });
    expect(warn).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
    expectPrivateTokenLogs();
  });

  it('reports a revoked refresh-reuse grant without exposing the error message or credentials', async () => {
    exchangeRefreshToken.mockRejectedValueOnce(new McpOAuthError(
      'invalid_grant', 'private-error-canary', 400, 'refresh_token_reuse',
    ));
    const response = await tokenRequest();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_grant', error_description: 'private-error-canary' });
    expect(warn).toHaveBeenCalledExactlyOnceWith('[MCP OAuth] Token request rejected', {
      clientFamily: 'grok', grantType: 'refresh_token', resourceStatus: 'matches', elapsedMs: expect.any(Number),
      statusCode: 400, errorCode: 'invalid_grant', reason: 'refresh_token_reuse', connectionRevoked: true,
    });
    expect(info).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
    expectPrivateTokenLogs();
  });

  it.each([
    { resource: undefined, resourceStatus: 'missing_or_invalid' },
    { resource: 'https://private-resource-canary.example/mcp', resourceStatus: 'mismatch' },
  ])('classifies a rejected audience as $resourceStatus without logging its value', async ({ resource, resourceStatus }) => {
    exchangeRefreshToken.mockRejectedValueOnce(new McpOAuthError('invalid_grant', 'The token audience is invalid.', 400, 'invalid_audience'));
    const params: Record<string, string> = { ...tokenParams };

    if (resource === undefined) delete params.resource;
    else params.resource = resource;
    expect((await tokenRequest(new URLSearchParams(params).toString())).status).toBe(400);
    expect(warn).toHaveBeenCalledExactlyOnceWith('[MCP OAuth] Token request rejected', expect.objectContaining({
      reason: 'invalid_audience', resourceStatus, connectionRevoked: false,
    }));
    expectPrivateTokenLogs();
  });

  it.each([
    { body: JSON.stringify(tokenParams), contentType: 'application/json', statusCode: 400, reason: 'unsupported_content_type' },
    { body: 'private-body-canary'.repeat(4096), contentType: 'application/x-www-form-urlencoded', statusCode: 413, reason: 'request_body_too_large' },
    { body: new URLSearchParams(tokenParams) + '&grant_type=refresh_token', contentType: 'application/x-www-form-urlencoded', statusCode: 400, reason: 'repeated_parameters' },
    { body: 'grant_type=private-grant-canary', contentType: 'application/x-www-form-urlencoded', statusCode: 400, reason: 'unsupported_grant_type' },
    { body: 'refresh_token=private-refresh-canary', contentType: 'application/x-www-form-urlencoded', statusCode: 400, reason: 'invalid_request' },
  ])('logs $reason before any credential exchange, preserving HTTP $statusCode', async ({ body, contentType, statusCode, reason }) => {
    const response = await tokenRequest(body, contentType);
    expect(response.status).toBe(statusCode);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toHaveProperty('error', reason === 'unsupported_grant_type' ? reason : 'invalid_request');
    expect(warn).toHaveBeenCalledExactlyOnceWith('[MCP OAuth] Token request rejected', expect.objectContaining({
      reason, statusCode, connectionRevoked: false,
    }));
    expect(exchangeRefreshToken).not.toHaveBeenCalled();
    expect(exchangeAuthorizationCode).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
    expectPrivateTokenLogs();
  });

  it('keeps one fixed private-client authentication stage diagnostic', async () => {
    exchangeRefreshToken.mockRejectedValueOnce(new McpOAuthClientAuthenticationError('replay'));
    expect((await tokenRequest()).status).toBe(400);
    expect(warn).toHaveBeenCalledExactlyOnceWith('[MCP OAuth] Token request rejected', expect.objectContaining({
      reason: 'invalid_client_authentication', errorCode: 'invalid_client', stage: 'replay', connectionRevoked: false,
    }));
    expectPrivateTokenLogs();
  });

  it('logs only fixed assertion parameter indicators and preserves the generic client error', async () => {
    const assertionParameters = {
      assertionTypePresent: true,
      assertionTypeMatches: false,
      assertionPresent: true,
      assertionIsString: true,
      assertionEmpty: false,
      assertionTooLong: false,
      clientSecretPresent: true,
    };

    exchangeAuthorizationCode.mockRejectedValueOnce(new McpOAuthClientAuthenticationError('parameters', assertionParameters));

    const response = await tokenRequest(new URLSearchParams({ ...tokenParams, grant_type: 'authorization_code',
      client_assertion: 'private-assertion-canary', client_assertion_type: 'private-type-canary',
      client_secret: 'private-secret-canary' }).toString());

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_client', error_description: 'The client authentication is invalid.' });
    expect(warn).toHaveBeenCalledExactlyOnceWith('[MCP OAuth] Token request rejected', expect.objectContaining({
      reason: 'invalid_client_authentication', stage: 'parameters', assertionParameters,
    }));
    expectPrivateTokenLogs();
  });

  it('logs unexpected token failures as ERROR and preserves the generic 503 response', async () => {
    exchangeRefreshToken.mockRejectedValueOnce(new Error('private-backend-canary'));
    const response = await tokenRequest();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'temporarily_unavailable', error_description: 'The authorization service is unavailable.' });
    expect(logError).toHaveBeenCalledExactlyOnceWith('[MCP OAuth] Token request rejected', expect.objectContaining({
      reason: 'unexpected_error', errorCode: 'temporarily_unavailable', statusCode: 503, connectionRevoked: null,
    }));
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expectPrivateTokenLogs();
  });

  it('serves discovery and stateless tool calls for 2026 without initialize or warnings', async () => {
    const discovery = await post(modernRequest());
    expect(discovery.status).toBe(200);
    expect(discovery.headers.get('content-type')).toContain('application/json');
    expect(discovery.headers.get('mcp-session-id')).toBeNull();
    expect(discovery.headers.get('cache-control')).toBe('no-store');
    expect(await discovery.json()).toMatchObject({ id: 1, result: {
      supportedVersions: [VERSION], resultType: 'complete', ttlMs: 0, cacheScope: 'private',
      capabilities: { tools: { listChanged: false } },
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'quantified-self' } },
    } });
    const tools = await post(modernRequest('tools/list'));
    const listing = await tools.json() as { result: { tools: Array<{ name: string; execution?: unknown }> } };
    expect(listing.result.tools).toHaveLength(PUBLIC_MCP_TOOL_NAMES.length);
    expect(listing.result.tools.every(tool => tool.execution === undefined)).toBe(true);
    const call = await post(modernRequest('tools/call', { name: 'list_activity_types', arguments: {} }));
    expect(call.status).toBe(200);
    expect(call.headers.get('cache-control')).toBe('no-store');
    expect(await call.json()).toMatchObject({ result: { structuredContent: { activityTypes: expect.any(Array) } } });
    expect(authenticateBearer).toHaveBeenCalledTimes(3);
    expect(warn).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(3);
    expect(info).toHaveBeenCalledWith('[MCP] Streamable HTTP request served', {
      clientFamily: 'claude', protocolVersion: VERSION, protocolVersionSource: 'sdk',
    });
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/fixture-token|protocol-user|protocol-connection|protocol-test/);
  });

  it.each(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'])('keeps %s legacy initialize and JSON calls working', async version => {
    const initialization = await post({
      jsonrpc: '2.0', id: 2, method: 'initialize',
      params: { protocolVersion: version, clientInfo: { name: 'legacy', version: '1' }, capabilities: {} },
    }, { 'mcp-protocol-version': version });

    expect(initialization.status).toBe(200);
    expect(initialization.headers.get('content-type')).toContain('application/json');
    expect(await initialization.json()).toMatchObject({ result: { protocolVersion: version } });

    const call = await post({
      jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_activity_types', arguments: {} },
    }, { 'mcp-protocol-version': version });

    expect(call.status).toBe(200);
    expect(await call.json()).toHaveProperty('result.structuredContent');
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenNthCalledWith(1, '[MCP] Streamable HTTP request served', {
      clientFamily: 'claude', protocolVersion: version, protocolVersionSource: 'sdk',
    });
    expect(info).toHaveBeenNthCalledWith(2, '[MCP] Streamable HTTP request served', {
      clientFamily: 'claude', protocolVersion: version, protocolVersionSource: 'request_header',
    });
  });

  it('logs the actual legacy initialize result when the requested version is unsupported', async () => {
    const response = await post({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2099-01-01', clientInfo: { name: 'legacy', version: '1' }, capabilities: {} },
    }, { 'mcp-protocol-version': null });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { protocolVersion: '2025-11-25' } });
    expect(info).toHaveBeenCalledExactlyOnceWith('[MCP] Streamable HTTP request served', {
      clientFamily: 'claude', protocolVersion: '2025-11-25', protocolVersionSource: 'sdk',
    });
  });

  it('logs modern envelope negotiation without copying client-controlled metadata', async () => {
    const body = modernRequest('server/discover', { privatePayload: 'private-payload-canary' });
    body.params._meta[CLIENT_INFO_META_KEY].name = 'private-client-canary';

    const response = await post(body, {
      'mcp-protocol-version': null, 'user-agent': 'private-agent-canary',
    });

    expect(response.status).toBe(200);
    expect(info).toHaveBeenCalledExactlyOnceWith('[MCP] Streamable HTTP request served', {
      clientFamily: 'other', protocolVersion: VERSION, protocolVersionSource: 'sdk',
    });
    expect(JSON.stringify(info.mock.calls)).not.toContain('canary');
  });

  it('labels the legacy default explicitly when a stateless call omits the version header', async () => {
    const response = await post({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_activity_types', arguments: {} },
    }, { 'mcp-protocol-version': null });

    expect(response.status).toBe(200);
    expect(info).toHaveBeenCalledExactlyOnceWith('[MCP] Streamable HTTP request served', {
      clientFamily: 'claude', protocolVersion: DEFAULT_NEGOTIATED_PROTOCOL_VERSION,
      protocolVersionSource: 'legacy_default',
    });
  });

  it('does not claim a successful protocol negotiation for an invalid initialize', async () => {
    const response = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, {
      'mcp-protocol-version': '2025-11-25',
    });

    expect(await response.json()).toHaveProperty('error');
    expect(info).not.toHaveBeenCalled();
  });

  it.each(['server/discover', 'tools/list', 'tools/call'])('authenticates modern %s before transport work', async method => {
    const response = await post(modernRequest(method), { authorization: '' });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('resource_metadata=');
    expect(authenticateBearer).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledExactlyOnceWith('[MCP] Bearer authentication challenge', {
      reason: 'missing_bearer', clientFamily: 'claude',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('uses an informational challenge for a Grok request without credentials', async () => {
    const response = await fetch(url, { method: 'GET', headers: { 'user-agent': 'Grok' } });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('resource_metadata=');
    expect(authenticateBearer).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledExactlyOnceWith('[MCP] Bearer authentication challenge', {
      reason: 'missing_bearer', clientFamily: 'grok',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['Basic private-secret', 'Bearer private secret'])('warns on malformed credentials without logging them', async authorization => {
    const response = await post(modernRequest(), {
      authorization, 'user-agent': 'grok-connectors-manager/0.1.0',
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('resource_metadata=');
    expect(authenticateBearer).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith('[MCP] Bearer authentication rejected', {
      reason: 'malformed_bearer', clientFamily: 'grok',
    });
    expect(info).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private-secret');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private secret');
  });

  it('keeps superseded grants as warnings and leaves the 401 challenge unchanged', async () => {
    authenticateBearer.mockRejectedValueOnce(new McpBearerAuthenticationError(
      'superseded_grant', 'The MCP authorization grant was superseded.',
    ));

    const response = await post(modernRequest(), {
      'user-agent': 'grok-connectors-manager/0.1.0',
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"');
    expect(warn).toHaveBeenCalledExactlyOnceWith('[MCP] Bearer authentication rejected', {
      reason: 'superseded_grant', clientFamily: 'grok',
    });
    expect(info).not.toHaveBeenCalled();
  });

  it('preserves revoked-token, rate-limit, and scope rejection responses', async () => {
    authenticateBearer.mockRejectedValueOnce(new McpOAuthError('invalid_grant', 'revoked', 401));
    expect((await post(modernRequest())).status).toBe(401);
    authenticateBearer.mockRejectedValueOnce(new McpOAuthError('temporarily_unavailable', 'limited', 429));
    const limited = await post(modernRequest());
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    authenticateBearer.mockResolvedValueOnce({ scopes: [MCP_OAUTH_SCOPES.ActivityDetailsRead] });

    const denied = await post(modernRequest('tools/call', {
      name: 'get_activity_chart_data', arguments: { includeLocation: true },
    }));

    expect(denied.status).toBe(403);
    expect(denied.headers.get('www-authenticate')).toContain('activity-location:read');
    expect(await denied.json()).toEqual({
      error: 'insufficient_scope',
      error_description: 'The required Quantified Self permission is not granted. Reconnect or authorize this app again, approve the requested permission, then refresh tools or start a new chat.',
    });
    expect(info).not.toHaveBeenCalled();
  });

  it.each(['preview_training_changes', 'preview_planned_workout_v3_changes'])(
    'completes repeated malformed %s calls as bounded tool errors', async toolName => {
    const malformed = modernRequest('tools/call', {
      name: toolName,
      arguments: { expectedScheduleRevision: 1, changes: [{ kind: 'invented-operation' }] },
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await post(malformed);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ result: { isError: true } });
    }

    consumeInvalidTrainingPreviewAttempt.mockRejectedValueOnce(
      new McpTrainingPreviewLoopGuardError(600),
    );
    const blocked = await post(malformed);
    expect(blocked.status).toBe(200);
    expect(blocked.headers.get('retry-after')).toBeNull();
    const blockedBody = await blocked.json();
    expect(blockedBody).toMatchObject({
      id: 1,
      result: {
        isError: true,
        content: [{ type: 'text', text: expect.any(String) }],
      },
    });
    expect(blockedBody).not.toHaveProperty('error');
    const blockedText = JSON.parse(blockedBody.result.content[0].text);
    expect(blockedText).toMatchObject({
      error: 'invalid_arguments',
      message: expect.stringMatching(/Do not retry it unchanged.*one fresh preview/),
      validationIssues: expect.arrayContaining([
        expect.objectContaining({ path: ['changes', 0, 'kind'] }),
      ]),
    });
    expect(JSON.stringify(blockedBody)).not.toContain('invented-operation');
    expect(blockedText.message).toContain('Do not turn an edit into a create');
    expect(blockedText.message).not.toContain('preview_create_planned_workout');
    expect(warn).toHaveBeenCalledWith('[MCP] Repeated invalid Training preview blocked', {
      toolName,
      validationIssues: expect.arrayContaining([
        expect.objectContaining({ path: ['changes', 0, 'kind'] }),
      ]),
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/protocol-user|protocol-connection|invented-operation/);

    consumeInvalidTrainingPreviewAttempt.mockRejectedValueOnce(
      new McpTrainingPreviewLoopGuardError(599, false),
    );
    const stillBlocked = await post(malformed);
    expect(await stillBlocked.json()).toMatchObject({ result: { isError: true } });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([[MCP_OAUTH_SCOPES.ActivityDetailsRead], [MCP_OAUTH_SCOPES.ActivityDescriptionsRead]])(
    'rejects description requests without both grants before dispatch: %s', async scope => {
      authenticateBearer.mockResolvedValueOnce({ scopes: [scope] });

      const response = await post(modernRequest('tools/call', {
        name: 'get_activity_description', arguments: { activityRef: 'opaque-ref' },
      }));

      expect(response.status).toBe(403);
      expect(response.headers.get('www-authenticate')).toContain('activity-descriptions:read');
      expect(info).not.toHaveBeenCalled();
    });

  it.each(['list_benchmark_comparisons', 'get_benchmark_comparison', 'get_benchmark_metric'])(
    'denies %s without benchmark access before dispatch', async name => {
      authenticateBearer.mockResolvedValueOnce({ scopes: [MCP_OAUTH_SCOPES.ActivityDetailsRead] });

      const response = await post(modernRequest('tools/call', { name, arguments: {} }));

      expect(response.status).toBe(403);
      expect(response.headers.get('www-authenticate')).toContain('benchmarks:read');
      expect(info).not.toHaveBeenCalled();
    });

  it.each(['create_benchmark_comparison', 'generate_benchmark_analysis', 'get_benchmark_analysis_status'])('denies %s with the read grant alone', async name => {
    authenticateBearer.mockResolvedValueOnce({ scopes: [MCP_OAUTH_SCOPES.BenchmarksRead] });

    const response = await post(modernRequest('tools/call', { name, arguments: {} }));

    expect(response.status).toBe(403);
    expect(response.headers.get('www-authenticate')).toContain('benchmarks:write');
    expect(info).not.toHaveBeenCalled();
  });

  it('rejects ungranted Health and body-composition reads before transport dispatch', async () => {
    authenticateBearer.mockResolvedValueOnce({ scopes: [MCP_OAUTH_SCOPES.SleepRead] });

    const notesDenied = await post(modernRequest('tools/call', { name: 'query_timeline_notes', arguments: {
      startDate: '2026-09-01', endDate: '2026-09-02',
    } }));

    expect(notesDenied.status).toBe(403);
    expect(notesDenied.headers.get('www-authenticate')).toContain('timeline-notes:read');
    authenticateBearer.mockResolvedValueOnce({ scopes: [MCP_OAUTH_SCOPES.MetricsRead] });
    const healthDenied = await post(modernRequest('tools/call', { name: 'list_health_metrics', arguments: {} }));
    expect(healthDenied.status).toBe(403);
    expect(healthDenied.headers.get('www-authenticate')).toContain('health:read');
    authenticateBearer.mockResolvedValueOnce({ scopes: [MCP_OAUTH_SCOPES.HealthRead] });

    const measurementsDenied = await post(modernRequest('tools/call', {
      name: 'query_health_metric', arguments: { metricId: 'body_fat', startDate: '2026-09-01', endDate: '2026-09-02' },
    }));

    expect(measurementsDenied.status).toBe(403);
    expect(measurementsDenied.headers.get('www-authenticate')).toContain('measurements:read');
    expect(info).not.toHaveBeenCalled();
  });

  it('rejects unknown revisions without downgrading and logs only the sanitized version', async () => {
    const body = modernRequest();
    body.params._meta[PROTOCOL_VERSION_META_KEY] = '2099-01-01';
    const response = await post(body, { 'mcp-protocol-version': '2099-01-01' });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32022 } });
    expect(warn).toHaveBeenCalledWith('[MCP] Streamable HTTP request rejected', {
      reason: 'unsupported_protocol_version', clientFamily: 'claude', protocolVersion: '2099-01-01',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/fixture-token|protocol-user|protocol-connection/);
    expect(info).not.toHaveBeenCalled();
  });

  it('rejects missing envelopes and mismatched protocol or method headers', async () => {
    const missing = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(missing.status).toBe(400);

    const mismatches: Array<Record<string, string>> = [
      { 'mcp-protocol-version': '2025-11-25' }, { 'mcp-method': 'tools/list' },
    ];

    for (const headers of mismatches) {
      const response = await post(modernRequest(), headers);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: -32020 } });
    }

    expect(warn).toHaveBeenCalledWith('[MCP] Streamable HTTP request rejected', {
      reason: 'invalid_protocol_envelope', clientFamily: 'claude',
      headerProtocolVersion: VERSION, envelopeProtocolVersion: 'missing',
    });
    expect(warn).toHaveBeenCalledWith('[MCP] Streamable HTTP request rejected', {
      reason: 'invalid_protocol_envelope', clientFamily: 'claude',
      headerProtocolVersion: '2025-11-25', envelopeProtocolVersion: VERSION,
    });
    expect(warn).toHaveBeenCalledWith('[MCP] Streamable HTTP request rejected', {
      reason: 'invalid_protocol_envelope', clientFamily: 'claude',
    });
    expect(logError).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('redacts malformed protocol headers in mismatch warnings', async () => {
    const response = await post(modernRequest(), {
      'mcp-protocol-version': 'private-version-canary',
    });

    expect(response.status).toBe(400);
    expect(warn).toHaveBeenCalledExactlyOnceWith('[MCP] Streamable HTTP request rejected', {
      reason: 'invalid_protocol_envelope', clientFamily: 'claude',
      headerProtocolVersion: 'invalid_or_absent', envelopeProtocolVersion: VERSION,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private-version-canary|fixture-token|protocol-user/);
  });

  it('logs safe rejected envelope versions when the optional protocol header is absent', async () => {
    const body = modernRequest();
    body.params._meta[PROTOCOL_VERSION_META_KEY] = '2099-01-01';

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer fixture-token', 'user-agent': 'Claude-User',
        accept: 'application/json, text/event-stream', 'content-type': 'application/json',
        'mcp-method': 'server/discover',
      },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(400);
    expect(warn).toHaveBeenCalledWith('[MCP] Streamable HTTP request rejected', {
      reason: 'unsupported_protocol_version', clientFamily: 'claude', protocolVersion: '2099-01-01',
    });
  });

  it('keeps request-size, content-type, and session-method limits', async () => {
    expect((await post(modernRequest('tools/list', { padding: 'x'.repeat(65 * 1024) }))).status).toBe(413);
    expect((await post(modernRequest(), { 'content-type': 'text/plain' })).status).toBe(415);

    for (const method of ['GET', 'DELETE']) {
      const response = await fetch(url, { method, headers: { authorization: 'Bearer fixture-token' } });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }

    const subscription = await post(modernRequest('subscriptions/listen', { notifications: { toolsListChanged: true } }));
    expect(subscription.headers.get('content-type')).not.toContain('text/event-stream');
    expect(await subscription.json()).toMatchObject({ error: { message: 'Subscription limit reached' } });
  });

  it.each([
    { label: 'invalid message', body: { jsonrpc: '1.0', method: 'tools/list', id: 1 } },
    { label: 'empty batch', body: [] },
    { label: 'invalid batch member', body: [null] },
    { label: 'modern batch member', body: [modernRequest()] },
  ])('distinguishes $label from protocol-envelope failures', async ({ body }) => {
    const response = await post(body, { 'mcp-protocol-version': '2025-11-25' });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32600 } });
    expect(logError).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('[MCP] Streamable HTTP request rejected', {
      reason: 'invalid_json_rpc', clientFamily: 'claude',
    });
  });

  it('keeps Zod input refinements on modern calls and hides tools without their grants', async () => {
    const invalid = await post(modernRequest('tools/call', {
      name: 'query_activities', arguments: { relativePeriod: 'today' },
    }));

    expect(await invalid.json()).toMatchObject({ result: { isError: true } });
    authenticateBearer.mockResolvedValueOnce({
      uid: 'protocol-user', clientId: 'https://client.example/client.json',
      connectionId: 'protocol-connection', scopes: [],
    });
    const response = await post(modernRequest('tools/list'));
    const body = await response.json() as { result: { tools: Array<{ name: string }> } };
    expect(body.result.tools.map(tool => tool.name)).toEqual(['list_activity_types']);
  });
});
