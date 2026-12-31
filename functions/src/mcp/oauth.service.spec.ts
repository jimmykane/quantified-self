import type { LookupAddress } from 'node:dns';
import {
  generateKeyPairSync,
  sign as signJwt,
} from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  AccessTokenRecord,
  AuthorizationCodeRecord,
  AuthorizationRequestRecord,
  buildMcpLogicalConnectionId,
  buildMcpRateLimitBucketId,
  ClientMetadata,
  ClientJwks,
  createPinnedAddressLookup,
  createMcpOAuthService,
  createPkceChallenge,
  fetchClientMetadataDocument,
  fetchClientJwksDocument,
  hasValidMcpScopeDependencies,
  hashOpaqueValue,
  authorizationCodeClientAuthMatches,
  authorizationConnectionClientAuthMatches,
  isPrivateAddress,
  McpConnection,
  McpOAuthAuthorizationRedirectError,
  McpOAuthClientAuthenticationError,
  McpOAuthError,
  McpOAuthStore,
  MCP_OAUTH_SCOPES,
  normalizeOAuthScopes,
  RefreshTokenRecord,
  validateClientMetadataDocument,
  validateClientJwksDocument,
} from './oauth.service';

function createMemoryStore(): McpOAuthStore & {
  requests: Map<string, AuthorizationRequestRecord>;
  codes: Map<string, AuthorizationCodeRecord>;
  accessTokens: Map<string, AccessTokenRecord>;
  refreshTokens: Map<string, RefreshTokenRecord & { active: boolean }>;
  connections: Map<string, McpConnection>;
  clientAssertions: Set<string>;
} {
  const requests = new Map<string, AuthorizationRequestRecord>();
  const codes = new Map<string, AuthorizationCodeRecord>();
  const accessTokens = new Map<string, AccessTokenRecord>();
  const refreshTokens = new Map<string, RefreshTokenRecord & { active: boolean }>();
  const connections = new Map<string, McpConnection>();
  const clientAssertions = new Set<string>();
  const connectionKey = (uid: string, connectionId: string) => `${uid}:${connectionId}`;

  return {
    requests,
    codes,
    accessTokens,
    refreshTokens,
    connections,
    clientAssertions,
    async consumeAuthorizationStartRateLimit() {
      return;
    },
    async consumeRevocationRateLimit() {
      return;
    },
    async consumeClientAssertion(input) {
      if (clientAssertions.has(input.assertionId)) {
        throw new McpOAuthError('invalid_client', 'invalid client authentication');
      }

      clientAssertions.add(input.assertionId);
    },
    async saveAuthorizationRequest(record) {
      requests.set(record.requestId, record);
    },
    async getAuthorizationRequest(requestId) {
      return requests.get(requestId) || null;
    },
    async approveAuthorization(input) {
      const request = requests.get(input.requestId);

      if (!request || request.status !== 'pending' || request.expiresAtMs <= input.nowMs) {
        throw new McpOAuthError('invalid_request', 'invalid request');
      }

      const key = connectionKey(input.uid, input.connection.connectionId);
      const existingConnection = connections.get(key);

      if (
        existingConnection
        && existingConnection.clientId !== input.connection.clientId
      ) {
        throw new McpOAuthError('invalid_request', 'connection identity conflict');
      }

      requests.set(input.requestId, { ...request, status: 'approved' });
      codes.set(input.codeHash, input.codeRecord);

      if (
        !existingConnection
        || (
          existingConnection.revokedAtMs === null
          && existingConnection.lastUsedAtMs === null
          && (
            existingConnection.status === 'pending'
            || existingConnection.status === undefined
          )
        )
      ) {
        connections.set(key, {
          ...input.connection,
          status: 'pending',
          pendingAuthorizationCodeHash: input.codeHash,
          pendingAuthorizationApprovedAtMs: input.nowMs,
          pendingAuthorizationExpiresAtMs: input.codeRecord.expiresAtMs,
        });
      } else {
        connections.set(key, {
          ...existingConnection,
          pendingAuthorizationCodeHash: input.codeHash,
          pendingAuthorizationApprovedAtMs: input.nowMs,
          pendingAuthorizationExpiresAtMs: input.codeRecord.expiresAtMs,
        });
      }

      return request;
    },
    async denyAuthorization(requestId, nowMs) {
      const request = requests.get(requestId);

      if (!request || request.status !== 'pending' || request.expiresAtMs <= nowMs) {
        throw new McpOAuthError('invalid_request', 'invalid request');
      }

      requests.set(requestId, { ...request, status: 'denied' });

      return request;
    },
    async getAuthorizationCode(codeHash) {
      return codes.get(codeHash) || null;
    },
    async getRefreshToken(tokenHash) {
      return refreshTokens.get(tokenHash) || null;
    },
    async exchangeAuthorizationCode(input) {
      const code = codes.get(input.codeHash);

      if (
        !code
        || code.expiresAtMs <= input.nowMs
        || code.clientId !== input.clientId
        || code.redirectUri !== input.redirectUri
        || code.audience !== input.audience
        || code.codeChallenge !== input.codeChallenge
        || !authorizationCodeClientAuthMatches(code, input.clientAuth)
      ) {
        throw new McpOAuthError('invalid_grant', 'invalid code');
      }

      const key = connectionKey(code.uid, code.connectionId);
      const connection = connections.get(key);

      const isLogicalConnection = code.connectionId
        === buildMcpLogicalConnectionId(code.clientId);

      if (
        !connection
        || connection.clientId !== code.clientId
        || !authorizationConnectionClientAuthMatches(connection, code, input.clientAuth)
        || (
          isLogicalConnection
            ? (
              connection.pendingAuthorizationCodeHash !== input.codeHash
              || Number(connection.pendingAuthorizationExpiresAtMs || 0) <= input.nowMs
            )
            : (
              connection.revokedAtMs !== null
              || !(
                connection.lastUsedAtMs === null
                && (connection.status === 'pending' || connection.status === undefined)
              )
            )
        )
      ) {
        throw new McpOAuthError('invalid_grant', 'connection unavailable');
      }

      const grantId = input.refreshTokenRecord.familyId;
      codes.delete(input.codeHash);
      accessTokens.set(input.accessTokenHash, {
        ...input.accessTokenRecord,
        uid: code.uid,
        connectionId: code.connectionId,
        grantId,
        scopes: code.scopes,
      });
      refreshTokens.set(input.refreshTokenHash, {
        ...input.refreshTokenRecord,
        uid: code.uid,
        connectionId: code.connectionId,
        scopes: code.scopes,
        clientAuth: input.clientAuth,
        active: true,
      });
      connections.set(key, {
        ...connection,
        clientName: code.clientName || connection.clientName,
        redirectHost: code.redirectHost || connection.redirectHost,
        scopes: code.scopes,
        audience: code.audience,
        grantId,
        clientAuth: input.clientAuth,
        supersedesLegacy: isLogicalConnection || connection.supersedesLegacy === true,
        createdAtMs: input.nowMs,
        status: 'active',
        lastUsedAtMs: input.nowMs,
        revokedAtMs: null,
        pendingAuthorizationCodeHash: undefined,
        pendingAuthorizationApprovedAtMs: undefined,
        pendingAuthorizationExpiresAtMs: undefined,
      });

      return code;
    },
    async exchangeRefreshToken(input) {
      const refresh = refreshTokens.get(input.refreshTokenHash);

      if (
        !refresh
        || refresh.expiresAtMs <= input.nowMs
        || refresh.clientId !== input.clientId
        || refresh.audience !== input.audience
        || (
          refresh.clientAuth !== undefined
          && JSON.stringify(refresh.clientAuth) !== JSON.stringify(input.clientAuth)
        )
      ) {
        throw new McpOAuthError('invalid_grant', 'invalid refresh token');
      }

      const key = connectionKey(refresh.uid, refresh.connectionId);
      const connection = connections.get(key);
      const logicalConnectionId = buildMcpLogicalConnectionId(refresh.clientId);

      const logicalConnection = refresh.connectionId === logicalConnectionId
        ? connection
        : connections.get(connectionKey(refresh.uid, logicalConnectionId));

      if (
        connection?.clientId !== refresh.clientId
        || (
          connection?.clientAuth !== undefined
          && JSON.stringify(connection.clientAuth) !== JSON.stringify(input.clientAuth)
        )
        || (
          logicalConnection
          && logicalConnection.clientId !== refresh.clientId
        )
      ) {
        throw new McpOAuthError('invalid_grant', 'invalid client binding');
      }

      if (
        logicalConnection?.supersedesLegacy === true
        && logicalConnection.connectionId !== refresh.connectionId
      ) {
        throw new McpOAuthError('invalid_grant', 'superseded connection');
      }

      if (
        !connection
        || connection.revokedAtMs !== null
        || !(
          connection.status === 'active'
          || (
            (connection.status === undefined || connection.status === 'pending')
            && connection.lastUsedAtMs !== null
          )
        )
      ) {
        throw new McpOAuthError('invalid_grant', 'inactive connection');
      }

      if (
        (
          refresh.connectionId === logicalConnectionId
          || connection.supersedesLegacy === true
        )
          ? (
            typeof connection.grantId !== 'string'
            || connection.grantId.length === 0
            || connection.grantId !== refresh.familyId
          )
          : (
            connection.grantId !== undefined
            && connection.grantId !== refresh.familyId
          )
      ) {
        throw new McpOAuthError('invalid_grant', 'superseded grant');
      }

      if (!refresh.active) {
        connections.set(key, {
          ...connection,
          status: 'revoked',
          revokedAtMs: input.nowMs,
        });
        throw new McpOAuthError('invalid_grant', 'refresh-token reuse');
      }

      if (input.requestedScopes?.some(scope => !refresh.scopes.includes(scope))) {
        throw new McpOAuthError('invalid_scope', 'scope exceeds grant');
      }

      refresh.active = false;
      const scopes = input.requestedScopes || refresh.scopes;
      accessTokens.set(input.nextAccessTokenHash, {
        ...input.nextAccessTokenRecord,
        uid: refresh.uid,
        connectionId: refresh.connectionId,
        grantId: refresh.familyId,
        scopes,
      });
      refreshTokens.set(input.nextRefreshTokenHash, {
        ...input.nextRefreshTokenRecord,
        uid: refresh.uid,
        connectionId: refresh.connectionId,
        scopes,
        familyId: refresh.familyId,
        clientAuth: input.clientAuth,
        active: true,
      });
      connections.set(key, {
        ...connection,
        status: 'active',
        scopes,
        clientAuth: input.clientAuth,
        lastUsedAtMs: input.nowMs,
      });

      return refresh;
    },
    async getAccessToken(tokenHash) {
      return accessTokens.get(tokenHash) || null;
    },
    async getConnection(uid, connectionId) {
      return connections.get(connectionKey(uid, connectionId)) || null;
    },
    async recordAuthorizedRequest(token, nowMs) {
      const key = connectionKey(token.uid, token.connectionId);
      const connection = connections.get(key);
      const logicalConnectionId = buildMcpLogicalConnectionId(token.clientId);

      const logicalConnection = token.connectionId === logicalConnectionId
        ? connection
        : connections.get(connectionKey(token.uid, logicalConnectionId));

      if (
        connection?.clientId !== token.clientId
        || (
          logicalConnection
          && logicalConnection.clientId !== token.clientId
        )
      ) {
        throw new McpOAuthError('invalid_grant', 'invalid client binding', 401);
      }

      if (
        logicalConnection?.supersedesLegacy === true
        && logicalConnection.connectionId !== token.connectionId
      ) {
        throw new McpOAuthError('invalid_grant', 'superseded connection', 401);
      }

      if (
        !connection
        || connection.revokedAtMs !== null
        || !(
          connection.status === 'active'
          || (
            (connection.status === undefined || connection.status === 'pending')
            && connection.lastUsedAtMs !== null
          )
        )
      ) {
        throw new McpOAuthError('invalid_grant', 'inactive connection', 401);
      }

      if (
        (
          token.connectionId === logicalConnectionId
          || connection.supersedesLegacy === true
        )
          ? (
            typeof connection.grantId !== 'string'
            || connection.grantId.length === 0
            || connection.grantId !== token.grantId
          )
          : (
            connection.grantId !== undefined
            && connection.grantId !== token.grantId
          )
      ) {
        throw new McpOAuthError('invalid_grant', 'superseded grant', 401);
      }

      if (token.scopes.some(scope => !connection.scopes.includes(scope))) {
        throw new McpOAuthError('invalid_grant', 'scope no longer authorized', 401);
      }

      connections.set(key, {
        ...connection,
        status: 'active',
        lastUsedAtMs: nowMs,
      });
    },
    async listConnections(uid) {
      return [...connections.entries()]
        .filter(([key]) => key.startsWith(`${uid}:`))
        .map(([, connection]) => connection);
    },
    async revokeConnection(target, nowMs) {
      let uid: string;
      let connectionId: string;
      let expectedClientId: string | null = null;
      let matchedToken: AccessTokenRecord | (RefreshTokenRecord & { active: boolean }) | null = null;

      if (target.kind === 'token') {
        const accessToken = accessTokens.get(target.tokenHash);
        const refreshToken = refreshTokens.get(target.tokenHash);

        const candidates = target.tokenTypeHint === 'refresh_token'
          ? [refreshToken, accessToken]
          : [accessToken, refreshToken];

        const token = candidates.find(candidate => (
          candidate
          && candidate.clientId === target.clientId
          && candidate.expiresAtMs > nowMs
        ));

        if (!token) {
          return;
        }

        uid = token.uid;
        connectionId = token.connectionId;
        expectedClientId = target.clientId;
        matchedToken = token;
      } else {
        uid = target.uid;
        connectionId = target.connectionId;
      }

      const key = connectionKey(uid, connectionId);
      const connection = connections.get(key);

      if (!connection || (expectedClientId !== null && connection.clientId !== expectedClientId)) {
        return;
      }

      if (target.kind === 'token') {
        if (connection.revokedAtMs !== null || connection.status === 'revoked') {
          return;
        }

        const tokenGrantId = matchedToken && 'familyId' in matchedToken
          ? matchedToken.familyId
          : matchedToken?.grantId;

        const logicalConnectionId = buildMcpLogicalConnectionId(connection.clientId);

        const requiresGrantId = connectionId === logicalConnectionId
          || connection.supersedesLegacy === true;

        if (
          requiresGrantId
            ? (
              typeof connection.grantId !== 'string'
              || connection.grantId.length === 0
              || connection.grantId !== tokenGrantId
            )
            : (
              connection.grantId !== undefined
              && connection.grantId !== tokenGrantId
            )
        ) {
          return;
        }

        connections.set(key, {
          ...connection,
          status: 'revoked',
          revokedAtMs: nowMs,
        });

        return;
      }

      const logicalConnectionId = buildMcpLogicalConnectionId(connection.clientId);
      const logicalKey = connectionKey(uid, logicalConnectionId);
      const logicalConnection = connections.get(logicalKey);

      if (logicalConnection && logicalConnection.clientId !== connection.clientId) {
        throw new McpOAuthError('invalid_grant', 'connection identity conflict');
      }

      connections.set(key, {
        ...connection,
        status: 'revoked',
        revokedAtMs: connection.revokedAtMs ?? nowMs,
        pendingAuthorizationCodeHash: undefined,
        pendingAuthorizationApprovedAtMs: undefined,
        pendingAuthorizationExpiresAtMs: undefined,
      });
      connections.set(logicalKey, {
        ...(logicalConnection || connection),
        connectionId: logicalConnectionId,
        status: 'revoked',
        revokedAtMs: logicalConnection?.revokedAtMs ?? nowMs,
        supersedesLegacy: true,
        pendingAuthorizationCodeHash: undefined,
        pendingAuthorizationApprovedAtMs: undefined,
        pendingAuthorizationExpiresAtMs: undefined,
      });
    },
  };
}

function metadata(): ClientMetadata {
  return {
    client_id: 'https://client.example/mcp.json',
    client_name: 'Example MCP Client',
    redirect_uris: ['https://client.example/oauth/callback'],
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

function authorizationParams(verifier: string) {
  return {
    response_type: 'code',
    client_id: 'https://client.example/mcp.json',
    redirect_uri: 'https://client.example/oauth/callback',
    code_challenge: createPkceChallenge(verifier),
    code_challenge_method: 'S256',
    state: 'client-state',
    scope: 'metrics:read sleep:read',
    resource: 'https://quantified-self.io/mcp',
  };
}

function privateClientMetadata(): ClientMetadata {
  return {
    ...metadata(),
    client_id: 'https://chatgpt.com/oauth/test-client/client.json',
    client_name: 'ChatGPT',
    redirect_uris: ['https://chatgpt.com/connector/oauth/test-client'],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_signing_alg: 'RS256',
    jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
  };
}

function privateAuthorizationParams(verifier: string) {
  const client = privateClientMetadata();

  return {
    ...authorizationParams(verifier),
    client_id: client.client_id,
    redirect_uri: client.redirect_uris[0],
  };
}

function createClientAssertion(
  privateKey: KeyObject,
  input: {
    clientId: string;
    audience: string;
    nowMs: number;
    jti?: string;
    issuer?: string;
    subject?: string;
    expiresAtMs?: number;
    issuedAtMs?: number;
    omitIssuedAt?: boolean;
  },
): string {
  const encodedHeader = Buffer.from(JSON.stringify({
    alg: 'RS256',
    typ: 'JWT',
    kid: 'test-key',
  })).toString('base64url');

  const encodedPayload = Buffer.from(JSON.stringify({
    iss: input.issuer || input.clientId,
    sub: input.subject || input.clientId,
    aud: input.audience,
    exp: Math.floor((input.expiresAtMs ?? input.nowMs + 5 * 60 * 1000) / 1000),
    ...(input.omitIssuedAt
      ? {}
      : { iat: Math.floor((input.issuedAtMs ?? input.nowMs) / 1000) }),
    ...(input.jti === undefined ? {} : { jti: input.jti }),
  })).toString('base64url');

  const signingInput = `${encodedHeader}.${encodedPayload}`;

  return `${signingInput}.${signJwt(
    'RSA-SHA256',
    Buffer.from(signingInput, 'ascii'),
    privateKey,
  ).toString('base64url')}`;
}

function clientAssertionParams(assertion: string) {
  return {
    client_assertion_type:
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: assertion,
  };
}

describe('MCP OAuth service', () => {
  it('requires the read parent for device comparison creation', () => {
    expect(normalizeOAuthScopes('benchmarks:read')).toEqual([MCP_OAUTH_SCOPES.BenchmarksRead]);
    expect(normalizeOAuthScopes('benchmarks:read benchmarks:write')).toEqual([MCP_OAUTH_SCOPES.BenchmarksRead, MCP_OAUTH_SCOPES.BenchmarksWrite]);
    expect(() => normalizeOAuthScopes('benchmarks:write')).toThrow('Dependent permissions');
  });

  it('accepts the public ChatGPT plugin authorization scopes and retains explicit user consent', async () => {
    const submission = JSON.parse(readFileSync(
      new URL('../../../plugins/quantified-self/mcp.submission.json', import.meta.url),
      'utf8',
    ));

    const server = submission.mcpServers['quantified-self'];
    const auth = server.extensions['com.openai'].auth;
    const requestedScopes = [...auth.baseScopes, ...auth.defaultScopes];

    expect(server).toMatchObject({ type: 'streamable-http', url: 'https://quantified-self.io/mcp' });
    expect(auth).toMatchObject({
      type: 'oauth',
      authorizationUrl: 'https://quantified-self.io/oauth/authorize',
      tokenUrl: 'https://quantified-self.io/oauth/token',
      client: { mode: 'cimd' },
      resource: server.url,
      baseScopes: [MCP_OAUTH_SCOPES.MetricsRead],
    });
    expect(requestedScopes.slice().sort()).toEqual(Object.values(MCP_OAUTH_SCOPES).sort());

    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: async () => privateClientMetadata(),
      now: () => 1000,
      randomToken: () => 'request-id',
    });

    const params = privateAuthorizationParams('v'.repeat(43));

    const started = await service.startAuthorization({
      ...params,
      scope: requestedScopes.join(' '),
      resource: auth.resource,
    }, 'https://quantified-self.io');

    expect(started.consentUrl).toContain('/mcp/authorize?request_id=');
    expect(store.requests.get(started.requestId)).toMatchObject({ scopes: requestedScopes, status: 'pending' });
    expect(store.connections.size).toBe(0);
    expect(store.accessTokens.size).toBe(0);
  });

  it.each([
    {
      clientId: 'https://chatgpt.com/oauth/test-client/client.json',
      redirectUri: 'https://chatgpt.com/connector/oauth/test-client',
    },
    {
      clientId: 'https://chatgpt.com/oauth/client.json',
      redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    },
  ])('requires explicit consent when the verified ChatGPT client $clientId omits scope', async ({ clientId, redirectUri }) => {
    const origin = 'https://quantified-self.io';
    const store = createMemoryStore();
    const client = { ...privateClientMetadata(), client_id: clientId, redirect_uris: [redirectUri] };
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const publicJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', use: 'sig', alg: 'RS256' };
    let nextToken = 0;

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: async () => client,
      fetchClientJwks: async () => ({ keys: [publicJwk] }),
      now: () => 1000,
      randomToken: () => `fallback-token-${nextToken++}`,
    });

    const verifier = 'v'.repeat(43);
    const state = `${'a'.repeat(762)}+/=`;

    const started = await service.startAuthorization({
      ...authorizationParams(verifier),
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: undefined,
      state,
      ui_locales: 'en',
    }, origin);

    expect(started.consentUrl).toContain('/mcp/authorize?request_id=');
    expect(await service.getConsentDetails(started.requestId)).toMatchObject({
      scopes: Object.values(MCP_OAUTH_SCOPES),
      redirectUri,
    });
    expect(store.requests.get(started.requestId)).toMatchObject({
      status: 'pending',
      requiresExplicitScopeSelection: true,
      state,
    });
    expect(store.codes.size).toBe(0);
    expect(store.connections.size).toBe(0);
    expect(store.accessTokens.size).toBe(0);
    await expect(service.decideAuthorization({ uid: 'user-1', requestId: started.requestId, approved: true }))
      .rejects.toMatchObject({ code: 'invalid_scope' });
    expect(store.codes.size).toBe(0);
    await expect(service.decideAuthorization({ uid: 'user-1', requestId: started.requestId, approved: true, grantedScopes: [] }))
      .rejects.toMatchObject({ code: 'invalid_scope' });
    expect(store.codes.size).toBe(0);

    const grantedScopes = [MCP_OAUTH_SCOPES.MetricsRead, MCP_OAUTH_SCOPES.SleepRead];

    const approved = await service.decideAuthorization({
      uid: 'user-1', requestId: started.requestId, approved: true, grantedScopes,
    });

    const callback = new URL(approved.redirectUri);
    expect(callback.searchParams.get('state')).toBe(state);
    const code = callback.searchParams.get('code');

    const exchange = {
      grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri,
      code_verifier: verifier, resource: `${origin}/mcp`,
    };

    await expect(service.exchangeAuthorizationCode(exchange, origin))
      .rejects.toMatchObject({ code: 'invalid_client' });

    const tokens = await service.exchangeAuthorizationCode({
      ...exchange,
      ...clientAssertionParams(createClientAssertion(privateKey, { clientId, audience: origin, nowMs: 1000 })),
    }, origin);

    expect(tokens.scope).toBe(grantedScopes.join(' '));
    expect(store.accessTokens.get(hashOpaqueValue(tokens.access_token))?.scopes).toEqual(grantedScopes);

    const refreshed = await service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      resource: `${origin}/mcp`,
      ...clientAssertionParams(createClientAssertion(privateKey, {
        clientId, audience: `${origin}/oauth/token`, nowMs: 1000, jti: 'refresh',
      })),
    }, origin);

    expect(refreshed.scope).toBe(grantedScopes.join(' '));
    expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);
  });

  it.each([
    { name: 'another CIMD client', client: metadata() },
    { name: 'lookalike domain', client: { ...privateClientMetadata(), client_id: 'https://chatgpt.com.example/oauth/test-client/client.json' } },
    { name: 'unmatched callback', client: { ...privateClientMetadata(), redirect_uris: ['https://chatgpt.com/connector/oauth/another-client'] } },
    { name: 'public client', client: { ...privateClientMetadata(), token_endpoint_auth_method: 'none' } },
    { name: 'unbound signing keys', client: { ...privateClientMetadata(), jwks_uri: 'https://other.example/jwks.json' } },
  ])('rejects omitted scopes from $name', async ({ client }) => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: async () => client,
      now: () => 1000,
      randomToken: () => 'request-id',
    });

    await expect(service.startAuthorization({
      ...authorizationParams('v'.repeat(43)),
      client_id: client.client_id,
      redirect_uri: client.redirect_uris[0],
      scope: undefined,
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_scope' });
    await expect(service.startAuthorization({
      ...authorizationParams('v'.repeat(43)),
      client_id: client.client_id,
      redirect_uri: client.redirect_uris[0],
      state: 's'.repeat(513),
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_request' });
    expect(store.requests.size).toBe(0);
  });

  it.each([
    {
      clientId: 'https://chatgpt.com/oauth/test-client/client.json',
      redirectUri: 'https://chatgpt.com/connector/oauth/test-client',
    },
    {
      clientId: 'https://chatgpt.com/oauth/client.json',
      redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    },
  ])('negotiates the public PKCE method for a newly approved dual-method ChatGPT client $clientId', async ({ clientId, redirectUri }) => {
    const origin = 'https://quantified-self.io';
    const store = createMemoryStore();

    const client = validateClientMetadataDocument({
      ...privateClientMetadata(),
      client_id: clientId,
      redirect_uris: [redirectUri],
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    }, clientId);

    const fetchClientJwks = vi.fn();
    let nextToken = 0;

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: async () => client,
      fetchClientJwks,
      now: () => 1000,
      randomToken: () => `negotiated-token-${nextToken++}`,
    });

    const verifier = 'v'.repeat(43);
    const state = `${'a'.repeat(762)}+/=`;

    const started = await service.startAuthorization({
      ...authorizationParams(verifier), client_id: clientId, redirect_uri: redirectUri,
      scope: undefined, state, ui_locales: 'en',
    }, origin);

    expect(store.requests.get(started.requestId)).toMatchObject({
      allowsPublicClientExchange: true, requiresExplicitScopeSelection: true,
      clientAuth: { method: 'private_key_jwt' },
    });
    await expect(service.decideAuthorization({ uid: 'user-1', requestId: started.requestId, approved: true }))
      .rejects.toMatchObject({ code: 'invalid_scope' });
    const grantedScopes = [MCP_OAUTH_SCOPES.MetricsRead, MCP_OAUTH_SCOPES.SleepRead];

    const approved = await service.decideAuthorization({
      uid: 'user-1', requestId: started.requestId, approved: true, grantedScopes,
    });

    const callback = new URL(approved.redirectUri);
    expect(callback.searchParams.get('state')).toBe(state);
    const code = callback.searchParams.get('code')!;

    expect(store.codes.get(hashOpaqueValue(code))).toMatchObject({ allowsPublicClientExchange: true });

    const exchange = {
      grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri,
      code_verifier: verifier, resource: `${origin}/mcp`,
    };

    await expect(service.exchangeAuthorizationCode({ ...exchange, code_verifier: 'w'.repeat(43) }, origin))
      .rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(service.exchangeAuthorizationCode({ ...exchange, client_assertion: '' }, origin))
      .rejects.toMatchObject({ code: 'invalid_client' });
    await expect(service.exchangeAuthorizationCode({ ...exchange, ...clientAssertionParams('not-a-jwt') }, origin))
      .rejects.toMatchObject({ code: 'invalid_client', stage: 'encoding' });
    await expect(service.exchangeAuthorizationCode({ ...exchange, client_secret: 'unexpected-secret' }, origin))
      .rejects.toMatchObject({ code: 'invalid_client' });

    const tokens = await service.exchangeAuthorizationCode(exchange, origin);

    expect(tokens.scope).toBe(grantedScopes.join(' '));
    expect(store.connections.values().next().value?.clientAuth).toEqual({ method: 'none' });
    expect(store.refreshTokens.get(hashOpaqueValue(tokens.refresh_token))?.clientAuth).toEqual({ method: 'none' });
    expect(fetchClientJwks).not.toHaveBeenCalled();
    await expect(service.exchangeAuthorizationCode(exchange, origin)).rejects.toMatchObject({ code: 'invalid_grant' });

    const refresh = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId, resource: `${origin}/mcp` };

    await expect(service.exchangeRefreshToken({ ...refresh, ...clientAssertionParams('unexpected-assertion') }, origin))
      .rejects.toMatchObject({ code: 'invalid_client' });

    const rotated = await service.exchangeRefreshToken(refresh, origin);

    expect(rotated.scope).toBe(grantedScopes.join(' '));
    expect(store.refreshTokens.get(hashOpaqueValue(rotated.refresh_token))?.clientAuth).toEqual({ method: 'none' });
    expect(fetchClientJwks).not.toHaveBeenCalled();
  });

  it('pins the signed method for dual-method ChatGPT refreshes and only replaces it after another approved code exchange', async () => {
    const origin = 'https://quantified-self.io';
    const client = { ...privateClientMetadata(), token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] };
    const store = createMemoryStore();
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const publicJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', use: 'sig', alg: 'RS256' };
    let nextToken = 0;

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: async () => client,
      fetchClientJwks: async () => ({ keys: [publicJwk] }),
      now: () => 1000,
      randomToken: () => `negotiated-signed-${nextToken++}`,
    });

    const verifier = 'v'.repeat(43);
    const requestedScopes = [MCP_OAUTH_SCOPES.MetricsRead];
    const authorization = { ...privateAuthorizationParams(verifier), scope: requestedScopes.join(' ') };
    const started = await service.startAuthorization(authorization, origin);

    await expect(service.decideAuthorization({ uid: 'user-1', requestId: started.requestId, approved: true }))
      .rejects.toMatchObject({ code: 'invalid_scope' });

    const approved = await service.decideAuthorization({
      uid: 'user-1', requestId: started.requestId, approved: true, grantedScopes: requestedScopes,
    });

    const exchange = {
      grant_type: 'authorization_code', code: new URL(approved.redirectUri).searchParams.get('code'),
      client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: verifier, resource: `${origin}/mcp`,
    };

    const signed = await service.exchangeAuthorizationCode({
      ...exchange,
      ...clientAssertionParams(createClientAssertion(privateKey, { clientId: client.client_id, audience: origin, nowMs: 1000, jti: 'exchange' })),
    }, origin);

    const refresh = { grant_type: 'refresh_token', refresh_token: signed.refresh_token, client_id: client.client_id, resource: `${origin}/mcp` };
    expect(store.refreshTokens.get(hashOpaqueValue(signed.refresh_token))?.clientAuth?.method).toBe('private_key_jwt');
    await expect(service.exchangeRefreshToken(refresh, origin)).rejects.toMatchObject({ code: 'invalid_client' });

    const rotated = await service.exchangeRefreshToken({
      ...refresh,
      ...clientAssertionParams(createClientAssertion(privateKey, { clientId: client.client_id, audience: origin, nowMs: 1000, jti: 'refresh' })),
    }, origin);

    expect(store.refreshTokens.get(hashOpaqueValue(rotated.refresh_token))?.clientAuth?.method).toBe('private_key_jwt');

    const next = await service.startAuthorization(authorization, origin);

    const approvedNext = await service.decideAuthorization({
      uid: 'user-1', requestId: next.requestId, approved: true, grantedScopes: requestedScopes,
    });

    expect(store.connections.values().next().value?.clientAuth?.method).toBe('private_key_jwt');

    const publicTokens = await service.exchangeAuthorizationCode({
      ...exchange, code: new URL(approvedNext.redirectUri).searchParams.get('code'),
    }, origin);

    expect(store.refreshTokens.get(hashOpaqueValue(publicTokens.refresh_token))?.clientAuth).toEqual({ method: 'none' });
    await expect(service.authenticateBearer(rotated.access_token, `${origin}/mcp`))
      .rejects.toMatchObject({ code: 'invalid_grant', reason: 'superseded_grant' });
    await expect(service.exchangeRefreshToken({
      ...refresh,
      refresh_token: rotated.refresh_token,
      ...clientAssertionParams(createClientAssertion(privateKey, { clientId: client.client_id, audience: origin, nowMs: 1000, jti: 'superseded' })),
    }, origin)).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('replaces an existing public ChatGPT grant with a fresh signed grant after metadata becomes private-only', async () => {
    const origin = 'https://quantified-self.io';
    const client = { ...privateClientMetadata(), token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] };
    const store = createMemoryStore();
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const publicJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', use: 'sig', alg: 'RS256' };
    let nextToken = 0;

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: async () => validateClientMetadataDocument(client, client.client_id),
      fetchClientJwks: async () => ({ keys: [publicJwk] }),
      now: () => 1000,
      randomToken: () => `signed-reauthorization-${nextToken++}`,
    });

    const verifier = 'v'.repeat(43);
    const grantedScopes = [MCP_OAUTH_SCOPES.MetricsRead];
    const authorization = { ...privateAuthorizationParams(verifier), scope: grantedScopes.join(' ') };
    const started = await service.startAuthorization(authorization, origin);

    expect(store.requests.get(started.requestId)?.allowsPublicClientExchange).toBe(true);

    const approved = await service.decideAuthorization({ uid: 'user-1', requestId: started.requestId, approved: true, grantedScopes });

    const exchange = {
      grant_type: 'authorization_code', code: new URL(approved.redirectUri).searchParams.get('code'),
      client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: verifier, resource: `${origin}/mcp`,
    };

    const publicTokens = await service.exchangeAuthorizationCode(exchange, origin);

    expect(store.connections.values().next().value?.clientAuth).toEqual({ method: 'none' });

    client.token_endpoint_auth_methods_supported = ['private_key_jwt'];

    const refresh = { grant_type: 'refresh_token', client_id: client.client_id, resource: `${origin}/mcp` };
    const rotated = await service.exchangeRefreshToken({ ...refresh, refresh_token: publicTokens.refresh_token }, origin);

    expect(store.refreshTokens.get(hashOpaqueValue(rotated.refresh_token))?.clientAuth).toEqual({ method: 'none' });

    const reauthorization = await service.startAuthorization(authorization, origin);

    expect(store.requests.get(reauthorization.requestId)?.allowsPublicClientExchange).toBeUndefined();

    const approvedSigned = await service.decideAuthorization({
      uid: 'user-1', requestId: reauthorization.requestId, approved: true, grantedScopes,
    });

    expect(store.connections.values().next().value?.clientAuth).toEqual({ method: 'none' });

    const signedExchange = { ...exchange, code: new URL(approvedSigned.redirectUri).searchParams.get('code') };

    await expect(service.exchangeAuthorizationCode(signedExchange, origin)).rejects.toMatchObject({ code: 'invalid_client' });

    const signedTokens = await service.exchangeAuthorizationCode({
      ...signedExchange,
      ...clientAssertionParams(createClientAssertion(privateKey, { clientId: client.client_id, audience: origin, nowMs: 1000, jti: 'upgrade' })),
    }, origin);

    expect(store.connections.values().next().value?.clientAuth?.method).toBe('private_key_jwt');
    expect(store.refreshTokens.get(hashOpaqueValue(signedTokens.refresh_token))?.clientAuth?.method).toBe('private_key_jwt');
    await expect(service.authenticateBearer(rotated.access_token, `${origin}/mcp`))
      .rejects.toMatchObject({ code: 'invalid_grant', reason: 'superseded_grant' });
    await expect(service.exchangeRefreshToken({ ...refresh, refresh_token: rotated.refresh_token }, origin))
      .rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(service.exchangeRefreshToken({ ...refresh, refresh_token: signedTokens.refresh_token }, origin))
      .rejects.toMatchObject({ code: 'invalid_client' });
  });

  it.each([
    { name: 'private-only metadata', client: { ...privateClientMetadata(), token_endpoint_auth_methods_supported: ['private_key_jwt'] } },
    { name: 'lookalike client', client: { ...privateClientMetadata(), client_id: 'https://chatgpt.com.example/oauth/test-client/client.json',
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] } },
    { name: 'unmatched callback', client: { ...privateClientMetadata(), redirect_uris: ['https://chatgpt.com/connector/oauth/another-client'],
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] } },
    { name: 'unbound signing keys', client: { ...privateClientMetadata(), jwks_uri: 'https://other.example/jwks.json',
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] } },
  ])('does not negotiate public authentication for $name', async ({ client }) => {
    const origin = 'https://quantified-self.io';
    const store = createMemoryStore();
    let nextToken = 0;

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: async () => client,
      now: () => 1000,
      randomToken: () => `private-only-token-${nextToken++}`,
    });

    const verifier = 'v'.repeat(43);

    const started = await service.startAuthorization({
      ...authorizationParams(verifier), client_id: client.client_id, redirect_uri: client.redirect_uris[0],
    }, origin);

    expect(store.requests.get(started.requestId)?.allowsPublicClientExchange).toBeUndefined();

    const approved = await service.decideAuthorization({
      uid: 'user-1', requestId: started.requestId, approved: true, grantedScopes: [MCP_OAUTH_SCOPES.MetricsRead],
    });

    const code = new URL(approved.redirectUri).searchParams.get('code')!;

    expect(store.codes.get(hashOpaqueValue(code))?.allowsPublicClientExchange).toBeUndefined();
    await expect(service.exchangeAuthorizationCode({
      grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: client.redirect_uris[0],
      code_verifier: verifier, resource: `${origin}/mcp`,
    }, origin)).rejects.toMatchObject({ code: 'invalid_client' });
    expect(store.accessTokens.size).toBe(0);
  });

  it('accepts and echoes the bounded ChatGPT state on denial with explicit scopes', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: async () => privateClientMetadata(),
      now: () => 1000,
      randomToken: () => 'request-id',
    });

    const state = `${'s'.repeat(4092)} +/=`;

    const started = await service.startAuthorization({
      ...privateAuthorizationParams('v'.repeat(43)), state,
    }, 'https://quantified-self.io');

    expect(store.requests.get(started.requestId)?.state).toBe(state);

    const denied = await service.decideAuthorization({ uid: 'user-1', requestId: started.requestId, approved: false });
    const callback = new URL(denied.redirectUri);
    expect(callback.searchParams.get('state')).toBe(state);
    expect(callback.searchParams.get('error')).toBe('access_denied');
    expect(store.codes.size).toBe(0);
  });

  it.each(['s'.repeat(4097), 's\n', 's\u0000', 's\u2603', ['first', 'second']])(
    'rejects oversized, non-printable or repeated ChatGPT state', async state => {
      const store = createMemoryStore();

      const service = createMcpOAuthService({
        store,
        fetchClientMetadata: async () => privateClientMetadata(),
        now: () => 1000,
        randomToken: () => 'request-id',
      });

      await expect(service.startAuthorization({
        ...privateAuthorizationParams('v'.repeat(43)), state,
      }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_request' });
      expect(store.requests.size).toBe(0);
    },
  );

  it.each(['', null, 'unsupported:scope'])('rejects explicitly invalid ChatGPT scopes (%s)', async scope => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: async () => privateClientMetadata(),
      now: () => 1000,
      randomToken: () => 'request-id',
    });

    await expect(service.startAuthorization({
      ...privateAuthorizationParams('v'.repeat(43)), scope,
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_scope' });
    expect(store.requests.size).toBe(0);
  });

  it.each(['authorization_code', 'refresh_token'])('retains safe rejection reasons for the %s token grant', async grantType => {
    const service = createMcpOAuthService({
      store: createMemoryStore(), now: () => 1000,
      fetchClientMetadata: async () => metadata(), randomToken: () => 'unused-token',
    });

    const exchange = grantType === 'authorization_code'
      ? service.exchangeAuthorizationCode : service.exchangeRefreshToken;

    const params: Record<string, unknown> = {
      code: 'private-code-canary', refresh_token: 'private-refresh-canary',
      client_id: metadata().client_id, redirect_uri: metadata().redirect_uris[0],
      code_verifier: 'a'.repeat(43), resource: 'https://quantified-self.io/mcp',
    };

    await expect(exchange({ ...params, resource: undefined }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_request', statusCode: 400, diagnosticReason: 'invalid_parameters',
    });
    await expect(exchange({ ...params, resource: 'https://other.example/mcp' }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_grant', statusCode: 400, diagnosticReason: 'invalid_audience',
    });
    await expect(exchange({ ...params, resource: [params.resource] }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_request', statusCode: 400, diagnosticReason: 'repeated_parameters',
    });
    await expect(exchange(params, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_grant', statusCode: 400,
      diagnosticReason: grantType === 'authorization_code'
        ? 'invalid_or_expired_authorization_code' : 'invalid_or_expired_refresh_token',
    });
  });

  it('drops retired reflection permissions while preserving valid grants', () => {
    expect(normalizeOAuthScopes('activity-details:read workout-reflections:read workout-reflections:write metrics:read'))
      .toEqual(['activity-details:read', 'metrics:read']);
    expect(() => normalizeOAuthScopes('workout-reflections:read')).toThrow(expect.objectContaining({ code: 'invalid_scope' }));
  });

  it('enforces the complete parent and location scope dependency matrix', () => {
    const states = [false, true];

    for (const activityDetails of states) {
      for (const activityLocation of states) {
        for (const routes of states) {
          for (const routeLocation of states) {
            const scopes = [
              ...(activityDetails ? [MCP_OAUTH_SCOPES.ActivityDetailsRead] : []),
              ...(activityLocation ? [MCP_OAUTH_SCOPES.ActivityLocationRead] : []),
              ...(routes ? [MCP_OAUTH_SCOPES.RoutesRead] : []),
              ...(routeLocation ? [MCP_OAUTH_SCOPES.RouteLocationRead] : []),
            ];

            expect(hasValidMcpScopeDependencies(scopes)).toBe(
              (!activityLocation || activityDetails)
              && (!routeLocation || routes),
            );
          }
        }
      }
    }

    expect(hasValidMcpScopeDependencies([MCP_OAUTH_SCOPES.TrainingPlansRead])).toBe(true);
    expect(hasValidMcpScopeDependencies([
      MCP_OAUTH_SCOPES.TrainingPlansRead,
      MCP_OAUTH_SCOPES.TrainingPlansWrite,
    ])).toBe(true);
    expect(hasValidMcpScopeDependencies([
      MCP_OAUTH_SCOPES.TrainingPlansRead,
      MCP_OAUTH_SCOPES.TrainingDeliveryWrite,
    ])).toBe(true);
    expect(hasValidMcpScopeDependencies([MCP_OAUTH_SCOPES.TrainingPlansWrite])).toBe(false);
    expect(hasValidMcpScopeDependencies([MCP_OAUTH_SCOPES.TrainingDeliveryWrite])).toBe(false);
    expect(hasValidMcpScopeDependencies([MCP_OAUTH_SCOPES.TimelineNotesWrite])).toBe(false);
    expect(hasValidMcpScopeDependencies([
      MCP_OAUTH_SCOPES.TimelineNotesRead,
      MCP_OAUTH_SCOPES.TimelineNotesWrite,
    ])).toBe(true);
    expect(hasValidMcpScopeDependencies([MCP_OAUTH_SCOPES.EventsWrite])).toBe(false);
    expect(hasValidMcpScopeDependencies([
      MCP_OAUTH_SCOPES.ActivityDetailsRead,
      MCP_OAUTH_SCOPES.EventsWrite,
    ])).toBe(true);
    expect(() => normalizeOAuthScopes(MCP_OAUTH_SCOPES.EventsWrite)).toThrow(
      'Dependent permissions require their matching parent read permission.',
    );
    expect(() => normalizeOAuthScopes('activity-details:read activity-tags:write')).toThrow(
      'Only metrics:read',
    );
  });

  it('accepts each independent read scope', () => {
    expect(normalizeOAuthScopes(
      'metrics:read health:read measurements:read activity-details:read activity-location:read routes:read route-location:read sleep:read',
    )).toEqual([
      MCP_OAUTH_SCOPES.MetricsRead,
      MCP_OAUTH_SCOPES.HealthRead,
      MCP_OAUTH_SCOPES.MeasurementsRead,
      MCP_OAUTH_SCOPES.ActivityDetailsRead,
      MCP_OAUTH_SCOPES.ActivityLocationRead,
      MCP_OAUTH_SCOPES.RoutesRead,
      MCP_OAUTH_SCOPES.RouteLocationRead,
      MCP_OAUTH_SCOPES.SleepRead,
    ]);
    expect(() => normalizeOAuthScopes('activity-details:write')).toThrow(
      expect.objectContaining({ code: 'invalid_scope' }),
    );
    expect(() => normalizeOAuthScopes('activity-location:read')).toThrow(
      expect.objectContaining({ code: 'invalid_scope' }),
    );
    expect(() => normalizeOAuthScopes('route-location:read')).toThrow(
      expect.objectContaining({ code: 'invalid_scope' }),
    );
  });

  it('pins every validated DNS address using the callback shape requested by Node', async () => {
    const pinnedLookup = createPinnedAddressLookup([
      { address: '2001:4860:4860::8888', family: 6 },
      { address: '8.8.8.8', family: 4 },
    ]);

    const lookupWith = (
      options: Parameters<typeof pinnedLookup>[1],
    ): Promise<{
      address: string | LookupAddress[];
      family: number | undefined;
    }> => new Promise((resolve, reject) => {
      pinnedLookup('client.example', options, (error, address, family) => {
        if (error) {
          reject(error);

          return;
        }

        resolve({ address, family });
      });
    });

    await expect(lookupWith({ all: true })).resolves.toEqual({
      address: [
        { address: '2001:4860:4860::8888', family: 6 },
        { address: '8.8.8.8', family: 4 },
      ],
      family: undefined,
    });
    await expect(lookupWith({ family: 4 })).resolves.toEqual({
      address: '8.8.8.8',
      family: 4,
    });
    await expect(lookupWith({ all: true, family: 4 })).resolves.toEqual({
      address: [
        { address: '8.8.8.8', family: 4 },
      ],
      family: undefined,
    });
  });

  it('accepts only schema-valid Client ID Metadata array fields', () => {
    expect(validateClientMetadataDocument({
      ...metadata(),
      client_name: '  Example MCP Client  ',
    }, metadata().client_id)).toEqual({
      ...metadata(),
      client_name: 'Example MCP Client',
    });
    expect(() => validateClientMetadataDocument({
      ...metadata(),
      grant_types: 'authorization_code',
    }, metadata().client_id)).toThrow(expect.objectContaining({
      code: 'invalid_client',
    }));
    expect(() => validateClientMetadataDocument({
      ...metadata(),
      redirect_uris: ['https://client.example/oauth/callback', 42],
    }, metadata().client_id)).toThrow(expect.objectContaining({
      code: 'invalid_client',
    }));
    expect(() => validateClientMetadataDocument({
      ...metadata(),
      redirect_uris: [' https://client.example/oauth/callback '],
    }, metadata().client_id)).toThrow(expect.objectContaining({
      code: 'invalid_client',
    }));
    expect(() => validateClientMetadataDocument({
      ...metadata(),
      token_endpoint_auth_method: '',
    }, metadata().client_id)).toThrow(expect.objectContaining({
      code: 'invalid_client',
    }));
    expect(() => validateClientMetadataDocument({
      ...metadata(),
      token_endpoint_auth_methods_supported: 'none',
    }, metadata().client_id)).toThrow(expect.objectContaining({
      code: 'invalid_client',
    }));
    expect(() => validateClientMetadataDocument({
      ...metadata(),
      token_endpoint_auth_methods_supported: ['private_key_jwt'],
    }, metadata().client_id)).toThrow(expect.objectContaining({
      code: 'invalid_client',
    }));
  });

  it('accepts the current ChatGPT confidential-client and Claude public-client metadata shapes', () => {
    const chatGpt = {
      ...privateClientMetadata(),
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    };

    expect(validateClientMetadataDocument(chatGpt, chatGpt.client_id)).toEqual(chatGpt);

    const claudeClientId = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
    expect(validateClientMetadataDocument({
      client_id: claudeClientId,
      client_name: 'Claude',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      grant_types: [
        'authorization_code',
        'refresh_token',
        'urn:ietf:params:oauth:grant-type:jwt-bearer',
      ],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }, claudeClientId)).toEqual({
      client_id: claudeClientId,
      client_name: 'Claude',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      grant_types: [
        'authorization_code',
        'refresh_token',
        'urn:ietf:params:oauth:grant-type:jwt-bearer',
      ],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  });

  it('requires bounded public RS256 key metadata for private_key_jwt clients', () => {
    const privateClient = privateClientMetadata();

    for (const override of [
      { jwks_uri: undefined },
      { jwks_uri: 'https://127.0.0.1/jwks.json' },
      { token_endpoint_auth_signing_alg: 'ES256' },
      { token_endpoint_auth_method: 'client_secret_basic' },
    ]) {
      expect(() => validateClientMetadataDocument({
        ...privateClient,
        ...override,
      }, privateClient.client_id)).toThrow(expect.objectContaining({
        code: 'invalid_client',
      }));
    }

    expect(validateClientJwksDocument({
      keys: [{ kty: 'RSA', kid: 'one' }],
    }).keys).toHaveLength(1);
    expect(() => validateClientJwksDocument({ keys: [] })).toThrow(
      expect.objectContaining({ code: 'invalid_client' }),
    );
    expect(() => validateClientJwksDocument({
      keys: Array.from({ length: 11 }, (_, index) => ({
        kty: 'RSA',
        kid: `${index}`,
      })),
    })).toThrow(expect.objectContaining({ code: 'invalid_client' }));
  });

  it('shares one request-rate bucket across access tokens for a connection', () => {
    const windowStartMs = 60_000;

    expect(buildMcpRateLimitBucketId({
      uid: 'user-1',
      connectionId: 'connection-1',
    }, windowStartMs)).toBe(buildMcpRateLimitBucketId({
      uid: 'user-1',
      connectionId: 'connection-1',
    }, windowStartMs));
    expect(buildMcpRateLimitBucketId({
      uid: 'user-1',
      connectionId: 'connection-1',
    }, windowStartMs)).not.toBe(buildMcpRateLimitBucketId({
      uid: 'user-1',
      connectionId: 'connection-2',
    }, windowStartMs));
  });

  it('derives a stable logical connection only from the exact verified client identity', () => {
    const clientId = metadata().client_id;
    const logicalConnectionId = buildMcpLogicalConnectionId(clientId);

    expect(logicalConnectionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(buildMcpLogicalConnectionId(clientId)).toBe(logicalConnectionId);
    expect(buildMcpLogicalConnectionId('https://client.example/MCP.json')).not.toBe(
      logicalConnectionId,
    );
    expect(buildMcpLogicalConnectionId(`${clientId}/`)).not.toBe(logicalConnectionId);
  });

  it('rejects malformed document IDs before accessing OAuth state', async () => {
    const store = createMemoryStore();
    const getAuthorizationRequest = vi.spyOn(store, 'getAuthorizationRequest');
    const denyAuthorization = vi.spyOn(store, 'denyAuthorization');
    const revokeConnection = vi.spyOn(store, 'revokeConnection');

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 1000,
      randomToken: () => 'unused',
    });

    await expect(service.getConsentDetails('request/child')).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(service.decideAuthorization({
      uid: 'user-1',
      requestId: 'request/child',
      approved: false,
    })).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(() => service.revokeConnection(
      'user-1',
      'connection/child',
    )).toThrow(expect.objectContaining({
      code: 'invalid_request',
    }));

    expect(getAuthorizationRequest).not.toHaveBeenCalled();
    expect(denyAuthorization).not.toHaveBeenCalled();
    expect(revokeConnection).not.toHaveBeenCalled();
  });

  it('rate-limits authorization starts before fetching client metadata or saving state', async () => {
    const store = createMemoryStore();

    const consumeAuthorizationStartRateLimit = vi
      .spyOn(store, 'consumeAuthorizationStartRateLimit')
      .mockRejectedValueOnce(new McpOAuthError(
        'temporarily_unavailable',
        'authorization rate limit exceeded',
        429,
      ));

    const saveAuthorizationRequest = vi.spyOn(store, 'saveAuthorizationRequest');
    const fetchClientMetadata = vi.fn().mockResolvedValue(metadata());

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata,
      now: () => 61_000,
      randomToken: () => 'request-id',
    });

    await expect(service.startAuthorization(
      authorizationParams('v'.repeat(43)),
      'https://quantified-self.io',
      { requesterKey: '203.0.113.10' },
    )).rejects.toMatchObject({
      code: 'temporarily_unavailable',
      statusCode: 429,
    });

    expect(consumeAuthorizationStartRateLimit).toHaveBeenCalledWith({
      clientId: metadata().client_id,
      requesterKey: '203.0.113.10',
      nowMs: 61_000,
    });
    expect(fetchClientMetadata).not.toHaveBeenCalled();
    expect(saveAuthorizationRequest).not.toHaveBeenCalled();
  });

  it('requires PKCE, the exact MCP resource, and an exact registered redirect', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 1000,
      randomToken: () => 'request-id',
    });

    const verifier = 'v'.repeat(43);

    const responseTypeError = await service.startAuthorization({
      ...authorizationParams(verifier),
      response_type: 'token',
    }, 'https://quantified-self.io').then(
      () => null,
      error => error as { code: string; redirectUri: string },
    );

    expect(responseTypeError).toMatchObject({
      code: 'unsupported_response_type',
      redirectUri: expect.stringContaining('error=unsupported_response_type'),
    });
    expect(new URL(responseTypeError!.redirectUri).searchParams.get('state'))
      .toBe('client-state');

    await expect(service.startAuthorization({
      ...authorizationParams(verifier),
      code_challenge_method: 'plain',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_request' });

    await expect(service.startAuthorization({
      ...authorizationParams(verifier),
      code_challenge: 'a'.repeat(44),
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_request' });

    await expect(service.startAuthorization({
      ...authorizationParams(verifier),
      resource: 'https://other.example/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_request' });

    const invalidRedirectError = await service.startAuthorization({
      ...authorizationParams(verifier),
      redirect_uri: 'https://evil.example/callback',
    }, 'https://quantified-self.io').then(() => null, error => error);

    expect(invalidRedirectError).toMatchObject({ code: 'invalid_client' });
    expect(invalidRedirectError).not.toBeInstanceOf(McpOAuthAuthorizationRedirectError);

    await expect(service.startAuthorization({
      ...authorizationParams(verifier),
      redirect_uri: ` ${metadata().redirect_uris[0]} `,
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_client' });

    await expect(service.startAuthorization({
      ...authorizationParams(verifier),
      scope: ['metrics:read', 'sleep:read'],
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_request' });

    await expect(service.startAuthorization({
      ...authorizationParams(verifier),
      response_type: '',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('preserves optional OAuth state exactly in authorization responses', async () => {
    const verifier = 'v'.repeat(43);
    const exactState = ' state with leading and trailing spaces ';
    const withStateStore = createMemoryStore();

    const withStateService = createMcpOAuthService({
      store: withStateStore,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 1000,
      randomToken: () => 'request-with-state',
    });

    const withState = await withStateService.startAuthorization({
      ...authorizationParams(verifier),
      state: exactState,
    }, 'https://quantified-self.io');

    expect(withStateStore.requests.get(withState.requestId)?.state).toBe(exactState);

    const approvedWithState = await withStateService.decideAuthorization({
      uid: 'user-1',
      requestId: withState.requestId,
      approved: true,
    });

    const approvalParams = new URL(approvedWithState.redirectUri).searchParams;
    expect(approvalParams.get('state')).toBe(exactState);
    expect(approvalParams.get('code')).toEqual(expect.any(String));

    const withoutStateStore = createMemoryStore();
    let requestCounter = 0;

    const withoutStateService = createMcpOAuthService({
      store: withoutStateStore,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 1000,
      randomToken: () => `request-without-state-${++requestCounter}`,
    });

    const withoutState = await withoutStateService.startAuthorization({
      ...authorizationParams(verifier),
      state: undefined,
    }, 'https://quantified-self.io');

    expect(withoutStateStore.requests.get(withoutState.requestId)?.state).toBeNull();

    const deniedWithoutState = await withoutStateService.decideAuthorization({
      uid: 'user-1',
      requestId: withoutState.requestId,
      approved: false,
    });

    expect(new URL(deniedWithoutState.redirectUri).searchParams.has('state')).toBe(false);

    const withValuelessState = await withoutStateService.startAuthorization({
      ...authorizationParams(verifier),
      state: '',
    }, 'https://quantified-self.io');

    expect(withoutStateStore.requests.get(withValuelessState.requestId)?.state).toBeNull();

    const deniedWithValuelessState = await withoutStateService.decideAuthorization({
      uid: 'user-1',
      requestId: withValuelessState.requestId,
      approved: false,
    });

    expect(new URL(deniedWithValuelessState.redirectUri).searchParams.has('state')).toBe(false);

    await expect(withoutStateService.startAuthorization({
      ...authorizationParams(verifier),
      state: 'line one\nline two',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(withoutStateService.startAuthorization({
      ...authorizationParams(verifier),
      state: 'unicode-\u2603',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('issues one-time opaque tokens, rotates refresh tokens, and enforces audience binding', async () => {
    const store = createMemoryStore();
    let nowMs = 1000;

    const randomValues = [
      'request-id',
      'authorization-code',
      'access-token-1',
      'refresh-token-1',
      'family-id',
      'access-token-2',
      'refresh-token-2',
      'reused-access-token',
      'reused-refresh-token',
      'replay-detected-access-token',
      'replay-detected-refresh-token',
      'final-replay-access-token',
      'final-replay-refresh-token',
    ];

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => nowMs,
      randomToken: () => randomValues.shift()!,
    });

    const verifier = 'correct-verifier-value-with-at-least-43-characters';

    const started = await service.startAuthorization(
      authorizationParams(verifier),
      'https://quantified-self.io',
    );

    expect(started.requestId).toBe('request-id');

    const approved = await service.decideAuthorization({
      uid: 'user-1',
      requestId: started.requestId,
      approved: true,
      grantedScopes: [MCP_OAUTH_SCOPES.MetricsRead, MCP_OAUTH_SCOPES.SleepRead],
    });

    const code = new URL(approved.redirectUri).searchParams.get('code')!;
    const logicalConnectionId = buildMcpLogicalConnectionId(metadata().client_id);
    expect(store.connections.get(`user-1:${logicalConnectionId}`)).toEqual(expect.objectContaining({
      status: 'pending',
      lastUsedAtMs: null,
    }));
    await expect(service.listConnections('user-1')).resolves.toEqual([]);

    const tokens = await service.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      code,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io');

    expect(tokens).toEqual(expect.objectContaining({
      access_token: 'access-token-1',
      refresh_token: 'refresh-token-1',
      scope: 'metrics:read sleep:read',
    }));
    expect(store.accessTokens.has(hashOpaqueValue(tokens.access_token))).toBe(true);
    expect(store.codes.size).toBe(0);
    expect(store.connections.get(`user-1:${logicalConnectionId}`)).toEqual(expect.objectContaining({
      status: 'active',
      lastUsedAtMs: 1000,
    }));
    await expect(service.listConnections('user-1')).resolves.toHaveLength(1);

    await expect(service.exchangeAuthorizationCode({
      code,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_grant' });

    nowMs += 100;

    const rotated = await service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: metadata().client_id,
      scope: 'metrics:read',
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io');

    expect(rotated).toEqual(expect.objectContaining({
      access_token: 'access-token-2',
      refresh_token: 'refresh-token-2',
      scope: 'metrics:read',
    }));
    expect(store.refreshTokens.get(hashOpaqueValue(tokens.refresh_token))?.active).toBe(false);
    await expect(service.authenticateBearer(
      tokens.access_token,
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({
      code: 'invalid_grant',
      statusCode: 401,
    });

    await expect(service.authenticateBearer(
      rotated.access_token,
      'https://other.example/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });

    await expect(service.authenticateBearer(
      rotated.access_token,
      'https://quantified-self.io/mcp',
    )).resolves.toEqual(expect.objectContaining({
      uid: 'user-1',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
    }));

    const retainedScope = await service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: rotated.refresh_token,
      client_id: metadata().client_id,
      scope: '',
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io');

    expect(retainedScope).toEqual(expect.objectContaining({
      access_token: 'reused-access-token',
      refresh_token: 'reused-refresh-token',
      scope: 'metrics:read',
    }));
    expect(store.refreshTokens.get(hashOpaqueValue(rotated.refresh_token))?.active).toBe(false);
    expect(store.refreshTokens.get(hashOpaqueValue(retainedScope.refresh_token))?.active).toBe(true);

    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: retainedScope.refresh_token,
      client_id: metadata().client_id,
      scope: ['metrics:read'],
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(store.refreshTokens.get(hashOpaqueValue(retainedScope.refresh_token))?.active).toBe(true);

    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: retainedScope.refresh_token,
      client_id: metadata().client_id,
      scope: 'metrics:read sleep:read',
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_scope',
    });

    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: metadata().client_id,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_grant',
    });
    await expect(service.authenticateBearer(
      retainedScope.access_token,
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
  });

  it('authenticates ChatGPT-style private_key_jwt clients and rejects invalid or replayed assertions', async () => {
    const store = createMemoryStore();
    const nowMs = 1_800_000_000_000;

    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });

    const { privateKey: wrongPrivateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });

    const publicJwk = publicKey.export({ format: 'jwk' });

    const jwks: ClientJwks = {
      keys: [{
        ...publicJwk,
        kid: 'test-key',
        alg: 'RS256',
        use: 'sig',
        key_ops: ['verify'],
      }],
    };

    const randomValues = [
      'private-request',
      'private-code',
      'private-access',
      'private-refresh',
      'private-family',
      'rotated-access',
      'rotated-refresh',
    ];

    const fetchClientJwks = vi.fn().mockResolvedValue(jwks);

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(privateClientMetadata()),
      fetchClientJwks,
      now: () => nowMs,
      randomToken: () => randomValues.shift()!,
    });

    const verifier = 'private-client-verifier-with-at-least-43-characters';

    const started = await service.startAuthorization(
      privateAuthorizationParams(verifier),
      'https://quantified-self.io',
    );

    const approved = await service.decideAuthorization({
      uid: 'private-user',
      requestId: started.requestId,
      approved: true,
    });

    const code = new URL(approved.redirectUri).searchParams.get('code')!;
    const clientId = privateClientMetadata().client_id;

    const baseExchange = {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: privateClientMetadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    };

    await expect(service.exchangeAuthorizationCode(
      baseExchange,
      'https://quantified-self.io',
    )).rejects.toMatchObject({
      code: 'invalid_client',
      stage: 'parameters',
      assertionParameters: {
        assertionTypePresent: false,
        assertionTypeMatches: false,
        assertionPresent: false,
        assertionIsString: false,
        assertionEmpty: false,
        assertionTooLong: false,
        clientSecretPresent: false,
      },
    } satisfies Partial<McpOAuthClientAuthenticationError>);

    const invalidAssertionParameters = [
      { params: { client_assertion_type: 'private-type-canary', client_assertion: 'private-assertion-canary' },
        expected: { assertionTypePresent: true, assertionTypeMatches: false, assertionPresent: true, assertionIsString: true } },
      { params: clientAssertionParams(''), expected: { assertionTypeMatches: true, assertionEmpty: true } },
      { params: { ...clientAssertionParams(''), client_assertion: 123 }, expected: { assertionPresent: true, assertionIsString: false } },
      { params: clientAssertionParams('s'.repeat(16 * 1024 + 1)), expected: { assertionTooLong: true } },
      { params: { client_secret: 'private-secret-canary' }, expected: { assertionPresent: false, clientSecretPresent: true } },
    ];

    for (const { params, expected } of invalidAssertionParameters) {
      await expect(service.exchangeAuthorizationCode({ ...baseExchange, ...params }, 'https://quantified-self.io'))
        .rejects.toMatchObject({ code: 'invalid_client', stage: 'parameters', assertionParameters: expected });
      expect(fetchClientJwks).not.toHaveBeenCalled();
    }

    for (const [assertion, stage] of [
      [createClientAssertion(privateKey, {
        clientId,
        audience: 'https://other.example/oauth/token',
        nowMs,
        jti: 'wrong-audience',
      }), 'claims'],
      [createClientAssertion(privateKey, {
        clientId,
        audience: 'https://quantified-self.io',
        nowMs,
        expiresAtMs: nowMs - 2 * 60 * 1000,
        issuedAtMs: nowMs - 7 * 60 * 1000,
        jti: 'expired',
      }), 'claims'],
      [createClientAssertion(privateKey, {
        clientId,
        issuer: 'https://attacker.example/client.json',
        audience: 'https://quantified-self.io',
        nowMs,
        jti: 'wrong-issuer',
      }), 'claims'],
      [createClientAssertion(wrongPrivateKey, {
        clientId,
        audience: 'https://quantified-self.io',
        nowMs,
        jti: 'wrong-signature',
      }), 'signature'],
    ]) {
      await expect(service.exchangeAuthorizationCode({
        ...baseExchange,
        ...clientAssertionParams(assertion),
      }, 'https://quantified-self.io')).rejects.toMatchObject({
        code: 'invalid_client',
        stage,
      });
    }

    const shortModulus = Buffer.from(publicJwk.n!, 'base64url').subarray(-128);
    fetchClientJwks.mockResolvedValueOnce({
      keys: [{
        ...publicJwk,
        n: Buffer.concat([
          Buffer.alloc(128),
          shortModulus,
        ]).toString('base64url'),
        kid: 'test-key',
        alg: 'RS256',
        use: 'sig',
        key_ops: ['verify'],
      }],
    });
    await expect(service.exchangeAuthorizationCode({
      ...baseExchange,
      ...clientAssertionParams(createClientAssertion(privateKey, {
        clientId,
        audience: 'https://quantified-self.io',
        nowMs,
        jti: 'padded-short-modulus',
      })),
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_client',
      stage: 'jwks',
    });

    const authorizationAssertion = createClientAssertion(privateKey, {
      clientId,
      // The MCP SDK defaults private_key_jwt to the advertised issuer.
      audience: 'https://quantified-self.io',
      nowMs,
      jti: 'authorization-code-exchange',
    });

    const tokens = await service.exchangeAuthorizationCode({
      ...baseExchange,
      ...clientAssertionParams(authorizationAssertion),
    }, 'https://quantified-self.io');

    expect(tokens).toEqual(expect.objectContaining({
      access_token: 'private-access',
      refresh_token: 'private-refresh',
    }));
    expect(fetchClientJwks).toHaveBeenCalledWith(
      privateClientMetadata().jwks_uri,
    );
    expect(store.refreshTokens.get(hashOpaqueValue(tokens.refresh_token)))
      .toEqual(expect.objectContaining({
        clientAuth: {
          method: 'private_key_jwt',
          jwksUri: privateClientMetadata().jwks_uri,
          signingAlg: 'RS256',
        },
      }));

    const refreshBase = {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      resource: 'https://quantified-self.io/mcp',
    };

    await expect(service.exchangeRefreshToken({
      ...refreshBase,
      ...clientAssertionParams(authorizationAssertion),
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_client',
      stage: 'replay',
    });
    expect(store.refreshTokens.get(hashOpaqueValue(tokens.refresh_token))?.active)
      .toBe(true);

    const rotated = await service.exchangeRefreshToken({
      ...refreshBase,
      ...clientAssertionParams(createClientAssertion(privateKey, {
        clientId,
        audience: 'https://quantified-self.io/oauth/token',
        nowMs,
        omitIssuedAt: true,
      })),
    }, 'https://quantified-self.io');

    expect(rotated).toEqual(expect.objectContaining({
      access_token: 'rotated-access',
      refresh_token: 'rotated-refresh',
    }));
  });

  it('does not accept client assertions for Claude-style public clients', async () => {
    const store = createMemoryStore();
    const randomValues = ['public-request', 'public-code'];

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 1000,
      randomToken: () => randomValues.shift()!,
    });

    const verifier = 'public-client-verifier-with-at-least-43-characters';

    const started = await service.startAuthorization(
      authorizationParams(verifier),
      'https://quantified-self.io',
    );

    const approved = await service.decideAuthorization({
      uid: 'public-user',
      requestId: started.requestId,
      approved: true,
    });

    await expect(service.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      code: new URL(approved.redirectUri).searchParams.get('code'),
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
      client_assertion_type:
        'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: 'unexpected',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_client',
    });
  });

  it('upgrades a legacy ChatGPT refresh grant to its current verified private binding', async () => {
    const store = createMemoryStore();
    const nowMs = 1_800_000_000_000;

    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });

    const publicJwk = publicKey.export({ format: 'jwk' });
    const clientId = privateClientMetadata().client_id;
    const connectionId = buildMcpLogicalConnectionId(clientId);
    const legacyRefresh = 'legacy-chatgpt-refresh';
    store.refreshTokens.set(hashOpaqueValue(legacyRefresh), {
      uid: 'legacy-user',
      connectionId,
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      familyId: 'legacy-family',
      createdAtMs: nowMs - 1000,
      expiresAtMs: nowMs + 100_000,
      active: true,
    });
    store.connections.set(`legacy-user:${connectionId}`, {
      connectionId,
      clientId,
      clientName: 'ChatGPT',
      redirectHost: 'chatgpt.com',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      grantId: 'legacy-family',
      supersedesLegacy: true,
      createdAtMs: nowMs - 1000,
      lastUsedAtMs: nowMs - 1000,
      revokedAtMs: null,
      status: 'active',
    });
    const fetchClientMetadata = vi.fn().mockResolvedValue(privateClientMetadata());

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata,
      fetchClientJwks: vi.fn().mockResolvedValue({
        keys: [{
          ...publicJwk,
          kid: 'test-key',
          alg: 'RS256',
          use: 'sig',
        }],
      }),
      now: () => nowMs,
      randomToken: vi.fn()
        .mockReturnValueOnce('upgraded-access')
        .mockReturnValueOnce('upgraded-refresh'),
    });

    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: legacyRefresh,
      client_id: clientId,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_client',
    });

    const upgraded = await service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: legacyRefresh,
      client_id: clientId,
      resource: 'https://quantified-self.io/mcp',
      ...clientAssertionParams(createClientAssertion(privateKey, {
        clientId,
        audience: 'https://quantified-self.io',
        nowMs,
        jti: 'legacy-upgrade',
      })),
    }, 'https://quantified-self.io');

    expect(fetchClientMetadata).toHaveBeenCalledWith(clientId);
    expect(upgraded.refresh_token).toBe('upgraded-refresh');
    expect(store.refreshTokens.get(hashOpaqueValue(upgraded.refresh_token)))
      .toEqual(expect.objectContaining({
        clientAuth: {
          method: 'private_key_jwt',
          jwksUri: privateClientMetadata().jwks_uri,
          signingAlg: 'RS256',
        },
      }));
  });

  it('fails closed when a stored client-auth binding is malformed', async () => {
    const store = createMemoryStore();
    const nowMs = 5_000;
    const clientId = metadata().client_id;
    store.refreshTokens.set(hashOpaqueValue('malformed-binding-refresh'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      familyId: 'family-1',
      clientAuth: {
        method: 'private_key_jwt',
        jwksUri: 'http://client.example/jwks.json',
        signingAlg: 'RS256',
      } as unknown as RefreshTokenRecord['clientAuth'],
      createdAtMs: 1,
      expiresAtMs: 10_000,
      active: true,
    });
    const fetchClientMetadata = vi.fn().mockResolvedValue(metadata());

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata,
      now: () => nowMs,
      randomToken: () => 'unused',
    });

    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: 'malformed-binding-refresh',
      client_id: clientId,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_grant',
    });
    expect(fetchClientMetadata).not.toHaveBeenCalled();
  });

  it('requires explicit description consent and preserves its dependent grant through the OAuth lifecycle', async () => {
    const store = createMemoryStore();
    let sequence = 0;

    const service = createMcpOAuthService({ store, fetchClientMetadata: async () => metadata(),
      now: () => 1_000, randomToken: () => `descriptions-fixture-${++sequence}` });

    const origin = 'https://quantified-self.io';
    const resource = `${origin}/mcp`;
    const verifier = 'correct-verifier-value-with-at-least-43-characters';
    const parent = MCP_OAUTH_SCOPES.ActivityDetailsRead;
    const child = MCP_OAUTH_SCOPES.ActivityDescriptionsRead;
    expect(() => normalizeOAuthScopes(child)).toThrow(expect.objectContaining({ code: 'invalid_scope' }));
    expect(hasValidMcpScopeDependencies([child])).toBe(false);
    expect(hasValidMcpScopeDependencies([parent, child])).toBe(true);

    const authorize = async (selected?: string[]) => {
      const start = await service.startAuthorization({ ...authorizationParams(verifier), scope: `${parent} ${child}` }, origin);

      const approval = await service.decideAuthorization({ uid: 'user-1', requestId: start.requestId,
        approved: true, ...(selected ? { grantedScopes: selected } : {}) });

      return service.exchangeAuthorizationCode({ grant_type: 'authorization_code',
        code: new URL(approval.redirectUri).searchParams.get('code')!, client_id: metadata().client_id,
        redirect_uri: metadata().redirect_uris[0], code_verifier: verifier, resource }, origin);
    };

    await expect(authorize([child])).rejects.toMatchObject({ code: 'invalid_scope' });
    const legacy = await authorize();
    expect((await service.authenticateBearer(legacy.access_token, resource)).scopes).toEqual([parent]);

    const refresh = (refresh_token: string, scope?: string) => service.exchangeRefreshToken({
      grant_type: 'refresh_token', refresh_token, client_id: metadata().client_id, resource,
      ...(scope ? { scope } : {}),
    }, origin);

    await expect(refresh(legacy.refresh_token, `${parent} ${child}`)).rejects.toMatchObject({ code: 'invalid_scope' });
    const consented = await authorize([parent, child]);
    await expect(service.authenticateBearer(legacy.access_token, resource)).rejects.toMatchObject({ code: 'invalid_grant' });
    const refreshed = await refresh(consented.refresh_token);
    const auth = await service.authenticateBearer(refreshed.access_token, resource);
    expect(auth.scopes).toEqual([parent, child]);
    await expect(refresh(refreshed.refresh_token, child)).rejects.toMatchObject({ code: 'invalid_scope' });
    const narrowed = await refresh(refreshed.refresh_token, parent);
    expect((await service.authenticateBearer(narrowed.access_token, resource)).scopes).toEqual([parent]);
    await expect(service.authenticateBearer(refreshed.access_token, resource)).rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(refresh(narrowed.refresh_token, `${parent} ${child}`)).rejects.toMatchObject({ code: 'invalid_scope' });
    const restored = await authorize([parent, child]);
    await service.revokeConnection('user-1', auth.connectionId);
    await expect(service.authenticateBearer(restored.access_token, resource)).rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(refresh(restored.refresh_token)).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('preserves explicit content-write consent and never expands it through refresh', async () => {
    for (const [parent, child] of [
      [MCP_OAUTH_SCOPES.ActivityDetailsRead, MCP_OAUTH_SCOPES.EventsWrite],
      [MCP_OAUTH_SCOPES.TimelineNotesRead, MCP_OAUTH_SCOPES.TimelineNotesWrite],
    ] as const) {
      const store = createMemoryStore();
      let sequence = 0;

      const service = createMcpOAuthService({ store, fetchClientMetadata: async () => metadata(),
        now: () => 1_000, randomToken: () => `content-write-fixture-${++sequence}` });

      const origin = 'https://quantified-self.io';
      const resource = `${origin}/mcp`;
      const verifier = 'correct-verifier-value-with-at-least-43-characters';

      const start = await service.startAuthorization({
        ...authorizationParams(verifier), scope: `${parent} ${child}`,
      }, origin);

      const approval = await service.decideAuthorization({
        uid: 'user-1', requestId: start.requestId, approved: true, grantedScopes: [parent, child],
      });

      const granted = await service.exchangeAuthorizationCode({
        grant_type: 'authorization_code',
        code: new URL(approval.redirectUri).searchParams.get('code')!,
        client_id: metadata().client_id,
        redirect_uri: metadata().redirect_uris[0],
        code_verifier: verifier,
        resource,
      }, origin);

      const authenticatedGrant = await service.authenticateBearer(granted.access_token, resource);
      expect(authenticatedGrant.scopes).toEqual([parent, child]);
      expect(authenticatedGrant.grantId).toEqual(expect.any(String));

      const narrowed = await service.exchangeRefreshToken({
        grant_type: 'refresh_token', refresh_token: granted.refresh_token,
        client_id: metadata().client_id, resource, scope: parent,
      }, origin);

      expect((await service.authenticateBearer(narrowed.access_token, resource)).scopes).toEqual([parent]);
      await expect(service.exchangeRefreshToken({
        grant_type: 'refresh_token', refresh_token: narrowed.refresh_token,
        client_id: metadata().client_id, resource, scope: `${parent} ${child}`,
      }, origin)).rejects.toMatchObject({ code: 'invalid_scope' });
    }
  });

  it('supports a notes-only reauthorization, preserves its scope on refresh and enforces revocation', async () => {
    const store = createMemoryStore();
    let sequence = 0;

    const service = createMcpOAuthService({ store, fetchClientMetadata: async () => metadata(),
      now: () => 1_000, randomToken: () => `notes-fixture-${++sequence}` });

    const origin = 'https://quantified-self.io';
    const resource = `${origin}/mcp`;
    const verifier = 'correct-verifier-value-with-at-least-43-characters';

    const authorize = async (scope: string) => {
      const start = await service.startAuthorization({ ...authorizationParams(verifier), scope }, origin);

      const approval = await service.decideAuthorization({ uid: 'user-1', requestId: start.requestId,
        approved: true, grantedScopes: [scope] });

      return service.exchangeAuthorizationCode({ grant_type: 'authorization_code',
        code: new URL(approval.redirectUri).searchParams.get('code')!, client_id: metadata().client_id,
        redirect_uri: metadata().redirect_uris[0], code_verifier: verifier, resource }, origin);
    };

    const previous = await authorize(MCP_OAUTH_SCOPES.MetricsRead);
    const notes = await authorize(MCP_OAUTH_SCOPES.TimelineNotesRead);
    const auth = await service.authenticateBearer(notes.access_token, resource);
    expect(auth.scopes).toEqual([MCP_OAUTH_SCOPES.TimelineNotesRead]);
    await expect(service.authenticateBearer(previous.access_token, resource)).rejects.toMatchObject({ code: 'invalid_grant' });

    const refreshed = await service.exchangeRefreshToken({ grant_type: 'refresh_token',
      refresh_token: notes.refresh_token, client_id: metadata().client_id, resource }, origin);

    await expect(service.authenticateBearer(refreshed.access_token, resource)).resolves.toMatchObject({
      uid: 'user-1', connectionId: auth.connectionId, scopes: [MCP_OAUTH_SCOPES.TimelineNotesRead],
    });
    await service.revokeConnection('user-1', auth.connectionId);
    await expect(service.authenticateBearer(refreshed.access_token, resource)).rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(service.exchangeRefreshToken({ grant_type: 'refresh_token', refresh_token: refreshed.refresh_token,
      client_id: metadata().client_id, resource }, origin)).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('does not implicitly grant Timeline notes when a legacy consent request omits its selected scopes', async () => {
    const store = createMemoryStore();
    let sequence = 0;

    const service = createMcpOAuthService({ store, fetchClientMetadata: async () => metadata(),
      now: () => 1_000, randomToken: () => `legacy-notes-${++sequence}` });

    const start = await service.startAuthorization({ ...authorizationParams('a'.repeat(43)),
      scope: 'metrics:read timeline-notes:read' }, 'https://quantified-self.io');

    const approval = await service.decideAuthorization({ uid: 'user-1', requestId: start.requestId, approved: true });
    const code = new URL(approval.redirectUri).searchParams.get('code')!;
    expect(store.codes.get(hashOpaqueValue(code))?.scopes).toEqual([MCP_OAUTH_SCOPES.MetricsRead]);

    const notesOnly = await service.startAuthorization({ ...authorizationParams('a'.repeat(43)),
      scope: 'timeline-notes:read' }, 'https://quantified-self.io');

    await expect(service.decideAuthorization({ uid: 'user-1', requestId: notesOnly.requestId, approved: true }))
      .rejects.toMatchObject({ code: 'invalid_scope' });
  });

  it('never adds note or event changes through legacy consent fallback', async () => {
    const store = createMemoryStore();
    let sequence = 0;

    const service = createMcpOAuthService({ store, fetchClientMetadata: async () => metadata(),
      now: () => 1_000, randomToken: () => `legacy-content-write-${++sequence}` });

    const start = await service.startAuthorization({ ...authorizationParams('c'.repeat(43)),
      scope: 'metrics:read timeline-notes:read timeline-notes:write activity-details:read events:write measurements:write' },
    'https://quantified-self.io');

    const approval = await service.decideAuthorization({
      uid: 'user-1', requestId: start.requestId, approved: true,
    });

    const code = new URL(approval.redirectUri).searchParams.get('code')!;
    expect(store.codes.get(hashOpaqueValue(code))?.scopes).toEqual([
      MCP_OAUTH_SCOPES.MetricsRead,
      MCP_OAUTH_SCOPES.ActivityDetailsRead,
    ]);
  });

  it('supports a Training-plans-only reauthorization, preserves its scope on refresh and enforces revocation', async () => {
    const store = createMemoryStore();
    let sequence = 0;

    const service = createMcpOAuthService({ store, fetchClientMetadata: async () => metadata(),
      now: () => 1_000, randomToken: () => `training-fixture-${++sequence}` });

    const origin = 'https://quantified-self.io';
    const resource = `${origin}/mcp`;
    const verifier = 'correct-verifier-value-with-at-least-43-characters';

    const authorize = async (scope: string) => {
      const start = await service.startAuthorization({ ...authorizationParams(verifier), scope }, origin);

      const approval = await service.decideAuthorization({ uid: 'user-1', requestId: start.requestId,
        approved: true, grantedScopes: [scope] });

      return service.exchangeAuthorizationCode({ grant_type: 'authorization_code',
        code: new URL(approval.redirectUri).searchParams.get('code')!, client_id: metadata().client_id,
        redirect_uri: metadata().redirect_uris[0], code_verifier: verifier, resource }, origin);
    };

    const previous = await authorize(MCP_OAUTH_SCOPES.MetricsRead);
    const notes = await authorize(MCP_OAUTH_SCOPES.TrainingPlansRead);
    const auth = await service.authenticateBearer(notes.access_token, resource);
    expect(auth.scopes).toEqual([MCP_OAUTH_SCOPES.TrainingPlansRead]);
    await expect(service.authenticateBearer(previous.access_token, resource)).rejects.toMatchObject({ code: 'invalid_grant' });

    const refreshed = await service.exchangeRefreshToken({ grant_type: 'refresh_token',
      refresh_token: notes.refresh_token, client_id: metadata().client_id, resource }, origin);

    await expect(service.authenticateBearer(refreshed.access_token, resource)).resolves.toMatchObject({
      uid: 'user-1', connectionId: auth.connectionId, scopes: [MCP_OAUTH_SCOPES.TrainingPlansRead],
    });
    await service.revokeConnection('user-1', auth.connectionId);
    await expect(service.authenticateBearer(refreshed.access_token, resource)).rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(service.exchangeRefreshToken({ grant_type: 'refresh_token', refresh_token: refreshed.refresh_token,
      client_id: metadata().client_id, resource }, origin)).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('does not implicitly grant Training plans when a legacy consent request omits its selected scopes', async () => {
    const store = createMemoryStore();
    let sequence = 0;

    const service = createMcpOAuthService({ store, fetchClientMetadata: async () => metadata(),
      now: () => 1_000, randomToken: () => `legacy-training-${++sequence}` });

    const start = await service.startAuthorization({ ...authorizationParams('a'.repeat(43)),
      scope: 'metrics:read training-plans:read' }, 'https://quantified-self.io');

    const approval = await service.decideAuthorization({ uid: 'user-1', requestId: start.requestId, approved: true });
    const code = new URL(approval.redirectUri).searchParams.get('code')!;
    expect(store.codes.get(hashOpaqueValue(code))?.scopes).toEqual([MCP_OAUTH_SCOPES.MetricsRead]);

    const notesOnly = await service.startAuthorization({ ...authorizationParams('a'.repeat(43)),
      scope: 'training-plans:read' }, 'https://quantified-self.io');

    await expect(service.decideAuthorization({ uid: 'user-1', requestId: notesOnly.requestId, approved: true }))
      .rejects.toMatchObject({ code: 'invalid_scope' });
  });

  it('never adds Training write or delivery scopes through legacy consent fallback', async () => {
    const store = createMemoryStore();
    let sequence = 0;

    const service = createMcpOAuthService({ store, fetchClientMetadata: async () => metadata(),
      now: () => 1_000, randomToken: () => `legacy-training-write-${++sequence}` });

    const start = await service.startAuthorization({ ...authorizationParams('b'.repeat(43)),
      scope: 'metrics:read training-plans:read training-plans:write training-delivery:write' }, 'https://quantified-self.io');

    const approval = await service.decideAuthorization({ uid: 'user-1', requestId: start.requestId, approved: true });
    const code = new URL(approval.redirectUri).searchParams.get('code')!;
    expect(store.codes.get(hashOpaqueValue(code))?.scopes).toEqual([MCP_OAUTH_SCOPES.MetricsRead]);
  });

  it('reuses one logical connection and cuts over only when reauthorization succeeds', async () => {
    const store = createMemoryStore();
    let nowMs = 1_000;

    const randomValues = [
      'request-1',
      'code-1',
      'access-1',
      'refresh-1',
      'family-1',
      'request-2',
      'code-2',
      'access-2',
      'refresh-2',
      'family-2',
      'stale-refresh-access',
      'stale-refresh-token',
    ];

    const fetchClientMetadata = vi.fn()
      .mockResolvedValueOnce(metadata())
      .mockResolvedValueOnce({
        ...metadata(),
        client_name: 'Renamed MCP Client',
      });

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata,
      now: () => nowMs,
      randomToken: () => randomValues.shift()!,
    });

    const verifier = 'correct-verifier-value-with-at-least-43-characters';
    const logicalConnectionId = buildMcpLogicalConnectionId(metadata().client_id);

    const firstStart = await service.startAuthorization(
      authorizationParams(verifier),
      'https://quantified-self.io',
    );

    const firstApproval = await service.decideAuthorization({
      uid: 'user-1',
      requestId: firstStart.requestId,
      approved: true,
    });

    const firstCode = new URL(firstApproval.redirectUri).searchParams.get('code')!;

    const firstTokens = await service.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      code: firstCode,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io');

    nowMs = 2_000;

    const secondStart = await service.startAuthorization(
      authorizationParams(verifier),
      'https://quantified-self.io',
    );

    const secondApproval = await service.decideAuthorization({
      uid: 'user-1',
      requestId: secondStart.requestId,
      approved: true,
      grantedScopes: [MCP_OAUTH_SCOPES.MetricsRead],
    });

    const secondCode = new URL(secondApproval.redirectUri).searchParams.get('code')!;
    const pendingCutover = store.connections.get(`user-1:${logicalConnectionId}`);

    expect(pendingCutover).toEqual(expect.objectContaining({
      clientName: metadata().client_name,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead, MCP_OAUTH_SCOPES.SleepRead],
      grantId: 'family-1',
      status: 'active',
      pendingAuthorizationCodeHash: hashOpaqueValue(secondCode),
    }));
    await expect(service.authenticateBearer(
      firstTokens.access_token,
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({ connectionId: logicalConnectionId });
    await expect(service.listConnections('user-1')).resolves.toHaveLength(1);

    // Revoking the old live grant must not cancel an independently approved
    // replacement that has not completed its code exchange yet.
    await service.revokeToken({
      token: firstTokens.access_token,
      token_type_hint: 'access_token',
      client_id: metadata().client_id,
    });
    expect(store.connections.get(`user-1:${logicalConnectionId}`)).toEqual(
      expect.objectContaining({
        status: 'revoked',
        pendingAuthorizationCodeHash: hashOpaqueValue(secondCode),
      }),
    );

    const secondTokens = await service.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      code: secondCode,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io');

    expect(secondTokens).toEqual(expect.objectContaining({
      access_token: 'access-2',
      refresh_token: 'refresh-2',
      scope: 'metrics:read',
    }));
    expect(store.connections.size).toBe(1);
    expect(store.connections.get(`user-1:${logicalConnectionId}`)).toEqual(
      expect.objectContaining({
        clientName: 'Renamed MCP Client',
        scopes: [MCP_OAUTH_SCOPES.MetricsRead],
        grantId: 'family-2',
        status: 'active',
        revokedAtMs: null,
        supersedesLegacy: true,
      }),
    );

    await expect(service.authenticateBearer(
      firstTokens.access_token,
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: firstTokens.refresh_token,
      client_id: metadata().client_id,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_grant' });

    // A late RFC 7009 request for the old grant is a successful no-op and
    // cannot revoke the replacement.
    await service.revokeToken({
      token: firstTokens.access_token,
      token_type_hint: 'access_token',
      client_id: metadata().client_id,
    });
    await expect(service.authenticateBearer(
      secondTokens.access_token,
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({
      connectionId: logicalConnectionId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
    });
    await expect(service.listConnections('user-1')).resolves.toHaveLength(1);
  });

  it('lets only the latest approved code activate a logical connection', async () => {
    const store = createMemoryStore();

    const randomValues = [
      'request-1',
      'code-1',
      'request-2',
      'code-2',
      'rejected-access',
      'rejected-refresh',
      'rejected-family',
      'accepted-access',
      'accepted-refresh',
      'accepted-family',
    ];

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 1_000,
      randomToken: () => randomValues.shift()!,
    });

    const verifier = 'correct-verifier-value-with-at-least-43-characters';

    const firstStart = await service.startAuthorization(
      authorizationParams(verifier),
      'https://quantified-self.io',
    );

    const firstApproval = await service.decideAuthorization({
      uid: 'user-1',
      requestId: firstStart.requestId,
      approved: true,
      grantedScopes: [MCP_OAUTH_SCOPES.MetricsRead],
    });

    const secondStart = await service.startAuthorization(
      authorizationParams(verifier),
      'https://quantified-self.io',
    );

    const secondApproval = await service.decideAuthorization({
      uid: 'user-1',
      requestId: secondStart.requestId,
      approved: true,
      grantedScopes: [MCP_OAUTH_SCOPES.MetricsRead, MCP_OAUTH_SCOPES.SleepRead],
    });

    const firstCode = new URL(firstApproval.redirectUri).searchParams.get('code')!;
    const secondCode = new URL(secondApproval.redirectUri).searchParams.get('code')!;

    await expect(service.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      code: firstCode,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(service.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      code: secondCode,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).resolves.toMatchObject({
      access_token: 'accepted-access',
      scope: 'metrics:read sleep:read',
    });
    await expect(service.listConnections('user-1')).resolves.toHaveLength(1);
  });

  it('does not let refresh replay cancel a pending or replacement grant', async () => {
    const store = createMemoryStore();

    const randomValues = [
      'request-1',
      'code-1',
      'access-1',
      'refresh-1',
      'family-1',
      'rotated-access',
      'rotated-refresh',
      'request-2',
      'code-2',
      'replay-access',
      'replay-refresh',
      'access-2',
      'refresh-2',
      'family-2',
      'late-replay-access',
      'late-replay-refresh',
    ];

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 1_000,
      randomToken: () => randomValues.shift()!,
    });

    const verifier = 'correct-verifier-value-with-at-least-43-characters';
    const logicalConnectionId = buildMcpLogicalConnectionId(metadata().client_id);

    const firstStart = await service.startAuthorization(
      authorizationParams(verifier),
      'https://quantified-self.io',
    );

    const firstApproval = await service.decideAuthorization({
      uid: 'user-1',
      requestId: firstStart.requestId,
      approved: true,
    });

    const firstTokens = await service.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      code: new URL(firstApproval.redirectUri).searchParams.get('code')!,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io');

    await service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: firstTokens.refresh_token,
      client_id: metadata().client_id,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io');

    const secondStart = await service.startAuthorization(
      authorizationParams(verifier),
      'https://quantified-self.io',
    );

    const secondApproval = await service.decideAuthorization({
      uid: 'user-1',
      requestId: secondStart.requestId,
      approved: true,
    });

    const secondCode = new URL(secondApproval.redirectUri).searchParams.get('code')!;

    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: firstTokens.refresh_token,
      client_id: metadata().client_id,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_grant' });
    expect(store.connections.get(`user-1:${logicalConnectionId}`)).toEqual(
      expect.objectContaining({
        status: 'revoked',
        pendingAuthorizationCodeHash: hashOpaqueValue(secondCode),
      }),
    );

    const replacement = await service.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      code: secondCode,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io');

    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: firstTokens.refresh_token,
      client_id: metadata().client_id,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(service.authenticateBearer(
      replacement.access_token,
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({
      connectionId: logicalConnectionId,
    });
  });

  it('rejects private and loopback client metadata targets before fetching', async () => {
    await expect(fetchClientMetadataDocument(
      'https://127.0.0.1/client.json',
    )).rejects.toMatchObject({ code: 'invalid_client' });
    await expect(fetchClientMetadataDocument(
      'https://localhost/client.json',
    )).rejects.toMatchObject({ code: 'invalid_client' });
    await expect(fetchClientJwksDocument(
      'https://169.254.169.254/jwks.json',
    )).rejects.toMatchObject({ code: 'invalid_client' });

    expect(isPrivateAddress('100.64.0.1')).toBe(true);
    expect(isPrivateAddress('169.254.169.254')).toBe(true);
    expect(isPrivateAddress('::ffff:172.16.0.1')).toBe(true);
    expect(isPrivateAddress('::ffff:7f00:1')).toBe(true);
    expect(isPrivateAddress('::127.0.0.1')).toBe(true);
    expect(isPrivateAddress('::10.0.0.1')).toBe(true);
    expect(isPrivateAddress('::169.254.169.254')).toBe(true);
    expect(isPrivateAddress('fc00::1')).toBe(true);
    expect(isPrivateAddress('fec0::1')).toBe(true);
    expect(isPrivateAddress('2001:db8::1')).toBe(true);
    expect(isPrivateAddress('2002:7f00:1::')).toBe(true);
    expect(isPrivateAddress('not-an-ip')).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    expect(isPrivateAddress('2606:4700:4700::1111')).toBe(false);
  });

  it('revokes a connection and makes its access token unusable', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5000,
      randomToken: () => 'unused',
    });

    store.connections.set('user-1:connection-1', {
      connectionId: 'connection-1',
      clientId: metadata().client_id,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: null,
      revokedAtMs: null,
      status: 'active',
    });
    store.accessTokens.set(hashOpaqueValue('access-token'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId: metadata().client_id,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10000,
    });

    await service.revokeConnection('user-1', 'connection-1');

    await expect(service.listConnections('user-1')).resolves.toEqual([]);
    await expect(service.authenticateBearer(
      'access-token',
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
  });

  it('revokes the complete token family through RFC 7009 without affecting another connection', async () => {
    const store = createMemoryStore();
    const consumeRevocationRateLimit = vi.spyOn(store, 'consumeRevocationRateLimit');
    const revokeConnection = vi.spyOn(store, 'revokeConnection');
    const fetchClientMetadata = vi.fn().mockResolvedValue(metadata());

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata,
      now: () => 5_000,
      randomToken: () => 'unused-next-token',
    });

    const clientId = metadata().client_id;

    const baseConnection: McpConnection = {
      connectionId: 'connection-1',
      clientId,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1,
      revokedAtMs: null,
      status: 'active',
    };

    store.connections.set('user-1:connection-1', baseConnection);
    store.connections.set('user-1:connection-2', {
      ...baseConnection,
      connectionId: 'connection-2',
    });
    store.accessTokens.set(hashOpaqueValue('access-token-1'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10_000,
    });
    store.refreshTokens.set(hashOpaqueValue('refresh-token-1'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      familyId: 'family-1',
      createdAtMs: 1,
      expiresAtMs: 10_000,
      active: true,
    });
    store.accessTokens.set(hashOpaqueValue('access-token-2'), {
      uid: 'user-1',
      connectionId: 'connection-2',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10_000,
    });

    await expect(service.authenticateBearer(
      'access-token-1',
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({ connectionId: 'connection-1' });

    await service.revokeToken({
      token: 'access-token-1',
      token_type_hint: 'refresh_token',
      client_id: clientId,
    }, {
      requesterKey: '203.0.113.10',
    });

    expect(consumeRevocationRateLimit).toHaveBeenCalledWith({
      clientId,
      requesterKey: '203.0.113.10',
      nowMs: 5_000,
    });
    expect(revokeConnection).toHaveBeenCalledWith({
      kind: 'token',
      tokenHash: hashOpaqueValue('access-token-1'),
      tokenTypeHint: 'refresh_token',
      clientId,
    }, 5_000);
    expect(JSON.stringify(revokeConnection.mock.calls)).not.toContain('access-token-1');
    expect(fetchClientMetadata).not.toHaveBeenCalled();
    expect(store.connections.get('user-1:connection-1')).toEqual(
      expect.objectContaining({
        status: 'revoked',
        revokedAtMs: 5_000,
      }),
    );
    expect(store.accessTokens.has(hashOpaqueValue('access-token-1'))).toBe(true);
    expect(store.refreshTokens.has(hashOpaqueValue('refresh-token-1'))).toBe(true);
    await expect(service.authenticateBearer(
      'access-token-1',
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-token-1',
      client_id: clientId,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_grant',
    });
    await expect(service.authenticateBearer(
      'access-token-2',
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({ connectionId: 'connection-2' });
  });

  it('keeps RFC 7009 responses private, idempotent, and bound to the public client', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5_000,
      randomToken: () => 'unused',
    });

    const clientId = metadata().client_id;
    const otherClientId = 'https://other-client.example/mcp.json';
    store.connections.set('user-1:connection-1', {
      connectionId: 'connection-1',
      clientId,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1,
      revokedAtMs: null,
      status: 'active',
    });
    store.accessTokens.set(hashOpaqueValue('access-token'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10_000,
    });
    store.accessTokens.set(hashOpaqueValue('expired-token'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 4_000,
    });

    await expect(service.revokeToken({
      token: 'unknown-token',
      client_id: clientId,
    })).resolves.toBeUndefined();
    await expect(service.revokeToken({
      token: 'expired-token',
      client_id: clientId,
    })).resolves.toBeUndefined();
    await expect(service.revokeToken({
      token: 'access-token',
      client_id: otherClientId,
    })).resolves.toBeUndefined();
    expect(store.connections.get('user-1:connection-1')?.status).toBe('active');

    await expect(service.revokeToken({
      token: 'access-token',
      token_type_hint: 'an-unregistered-hint',
      client_id: clientId,
    })).resolves.toBeUndefined();
    const terminalState = store.connections.get('user-1:connection-1');
    await expect(service.revokeToken({
      token: 'access-token',
      token_type_hint: 'access_token',
      client_id: clientId,
    })).resolves.toBeUndefined();
    expect(store.connections.get('user-1:connection-1')).toEqual(terminalState);
  });

  it('revokes descendants when a submitted refresh token was concurrently rotated', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5_000,
      randomToken: () => 'unused',
    });

    const clientId = metadata().client_id;
    store.connections.set('user-1:connection-1', {
      connectionId: 'connection-1',
      clientId,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1,
      revokedAtMs: null,
      status: 'active',
    });
    store.refreshTokens.set(hashOpaqueValue('rotated-refresh-token'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      familyId: 'family-1',
      createdAtMs: 1,
      expiresAtMs: 10_000,
      active: false,
    });
    store.accessTokens.set(hashOpaqueValue('descendant-access-token'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 2,
      expiresAtMs: 10_000,
    });

    await expect(service.authenticateBearer(
      'descendant-access-token',
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({ connectionId: 'connection-1' });
    await service.revokeToken({
      token: 'rotated-refresh-token',
      token_type_hint: 'refresh_token',
      client_id: clientId,
    });
    await expect(service.authenticateBearer(
      'descendant-access-token',
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
  });

  it('rate-limits token revocation before hashed-token state lookup', async () => {
    const store = createMemoryStore();
    vi.spyOn(store, 'consumeRevocationRateLimit').mockRejectedValueOnce(
      new McpOAuthError(
        'temporarily_unavailable',
        'revocation rate limit exceeded',
        429,
      ),
    );
    const revokeConnection = vi.spyOn(store, 'revokeConnection');

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5_000,
      randomToken: () => 'unused',
    });

    await expect(service.revokeToken({
      token: 'raw-secret-token',
      client_id: metadata().client_id,
    }, {
      requesterKey: '203.0.113.10',
    })).rejects.toMatchObject({
      code: 'temporarily_unavailable',
      statusCode: 429,
    });
    expect(revokeConnection).not.toHaveBeenCalled();
  });

  it('requires an HTTPS public CIMD client identity before revocation state access', async () => {
    const store = createMemoryStore();
    const consumeRevocationRateLimit = vi.spyOn(store, 'consumeRevocationRateLimit');
    const revokeConnection = vi.spyOn(store, 'revokeConnection');

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5_000,
      randomToken: () => 'unused',
    });

    for (const clientId of [
      '',
      'client-id',
      'http://client.example/mcp.json',
      'https://client.example',
      'https://127.0.0.1/mcp.json',
    ]) {
      await expect(service.revokeToken({
        token: 'opaque-token',
        client_id: clientId,
      })).rejects.toBeInstanceOf(McpOAuthError);
    }

    expect(consumeRevocationRateLimit).not.toHaveBeenCalled();
    expect(revokeConnection).not.toHaveBeenCalled();
  });

  it('uses the same terminal state for dashboard and token revocation', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5_000,
      randomToken: () => 'unused',
    });

    const connection: McpConnection = {
      connectionId: 'dashboard-connection',
      clientId: metadata().client_id,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1,
      revokedAtMs: null,
      status: 'active',
    };

    store.connections.set('user-1:dashboard-connection', connection);
    store.connections.set('user-1:client-connection', {
      ...connection,
      connectionId: 'client-connection',
    });
    store.refreshTokens.set(hashOpaqueValue('refresh-token'), {
      uid: 'user-1',
      connectionId: 'client-connection',
      clientId: metadata().client_id,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      familyId: 'family-1',
      createdAtMs: 1,
      expiresAtMs: 10_000,
      active: true,
    });

    await service.revokeConnection('user-1', 'dashboard-connection');
    await service.revokeToken({
      token: 'refresh-token',
      token_type_hint: 'refresh_token',
      client_id: metadata().client_id,
    });

    expect(store.connections.get('user-1:dashboard-connection')).toEqual(
      expect.objectContaining({
        status: 'revoked',
        revokedAtMs: 5_000,
      }),
    );
    expect(store.connections.get('user-1:client-connection')).toEqual(
      expect.objectContaining({
        status: 'revoked',
        revokedAtMs: 5_000,
      }),
    );
  });

  it('does not exchange an authorization code after its connection is revoked', async () => {
    const store = createMemoryStore();

    const randomValues = [
      'request-id',
      'authorization-code',
      'access-token',
      'refresh-token',
      'family-id',
    ];

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 5000,
      randomToken: () => randomValues.shift()!,
    });

    const verifier = 'correct-verifier-value-with-at-least-43-characters';

    const started = await service.startAuthorization(
      authorizationParams(verifier),
      'https://quantified-self.io',
    );

    const approved = await service.decideAuthorization({
      uid: 'user-1',
      requestId: started.requestId,
      approved: true,
    });

    const code = new URL(approved.redirectUri).searchParams.get('code')!;
    const logicalConnectionId = buildMcpLogicalConnectionId(metadata().client_id);
    await service.revokeConnection('user-1', logicalConnectionId);

    await expect(service.exchangeAuthorizationCode({
      code,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({
      code: 'invalid_grant',
    });
    expect(store.accessTokens.size).toBe(0);
    expect(store.refreshTokens.size).toBe(0);
  });

  it.each([MCP_OAUTH_SCOPES.HealthRead, MCP_OAUTH_SCOPES.TimelineNotesRead, MCP_OAUTH_SCOPES.TrainingPlansRead, MCP_OAUTH_SCOPES.MeasurementsWrite])('does not add %s to existing grants through token refresh', async scope => {
    const store = createMemoryStore();
    const clientId = metadata().client_id;

    const service = createMcpOAuthService({
      store, fetchClientMetadata: vi.fn().mockResolvedValue(metadata()), now: () => 5_000,
      randomToken: vi.fn().mockReturnValueOnce('rejected-access').mockReturnValueOnce('rejected-refresh')
        .mockReturnValueOnce('rotated-access').mockReturnValueOnce('rotated-refresh'),
    });

    store.connections.set('user-1:existing-connection', {
      connectionId: 'existing-connection', clientId, clientName: metadata().client_name,
      redirectHost: 'client.example', scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1, lastUsedAtMs: 1, revokedAtMs: null, status: 'active',
    });
    store.refreshTokens.set(hashOpaqueValue('existing-refresh'), {
      uid: 'user-1', connectionId: 'existing-connection', clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead], audience: 'https://quantified-self.io/mcp',
      familyId: 'existing-family', createdAtMs: 1, expiresAtMs: 10_000, active: true,
    });

    const request = { grant_type: 'refresh_token', refresh_token: 'existing-refresh', client_id: clientId,
      resource: 'https://quantified-self.io/mcp' };

    await expect(service.exchangeRefreshToken({ ...request, scope: `metrics:read ${scope}` },
      'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_scope' });
    expect(store.refreshTokens.get(hashOpaqueValue('existing-refresh'))?.active).toBe(true);
    const rotated = await service.exchangeRefreshToken(request, 'https://quantified-self.io');
    expect(rotated.scope).toBe('metrics:read');
    expect(store.accessTokens.get(hashOpaqueValue(rotated.access_token))?.scopes).toEqual([MCP_OAUTH_SCOPES.MetricsRead]);
  });

  it('activates an in-flight legacy authorization created before lifecycle statuses', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 5000,
      randomToken: vi.fn()
        .mockReturnValueOnce('access-token')
        .mockReturnValueOnce('refresh-token')
        .mockReturnValueOnce('family-id'),
    });

    const verifier = 'correct-verifier-value-with-at-least-43-characters';
    const code = 'legacy-authorization-code';
    store.codes.set(hashOpaqueValue(code), {
      uid: 'user-1',
      connectionId: 'legacy-connection',
      clientId: metadata().client_id,
      redirectUri: metadata().redirect_uris[0],
      codeChallenge: createPkceChallenge(verifier),
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 4000,
      expiresAtMs: 6000,
    });
    store.connections.set('user-1:legacy-connection', {
      connectionId: 'legacy-connection',
      clientId: metadata().client_id,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 4000,
      lastUsedAtMs: null,
      revokedAtMs: null,
    });

    await expect(service.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      code,
      client_id: metadata().client_id,
      redirect_uri: metadata().redirect_uris[0],
      code_verifier: verifier,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).resolves.toEqual(expect.objectContaining({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
    }));
    expect(store.connections.get('user-1:legacy-connection')).toEqual(
      expect.objectContaining({
        status: 'active',
        lastUsedAtMs: 5000,
      }),
    );
  });

  it('keeps a legacy grant usable during pending migration and suppresses it after activation', async () => {
    const store = createMemoryStore();

    const randomValues = [
      'legacy-rotated-access',
      'legacy-rotated-refresh',
      'rejected-access',
      'rejected-refresh',
    ];

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 5_000,
      randomToken: () => randomValues.shift()!,
    });

    const clientId = metadata().client_id;
    const logicalConnectionId = buildMcpLogicalConnectionId(clientId);

    const legacyConnection: McpConnection = {
      connectionId: 'legacy-connection',
      clientId,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1,
      revokedAtMs: null,
      status: 'active',
    };

    store.connections.set('user-1:legacy-connection', legacyConnection);
    store.connections.set(`user-1:${logicalConnectionId}`, {
      ...legacyConnection,
      connectionId: logicalConnectionId,
      lastUsedAtMs: null,
      status: 'pending',
      pendingAuthorizationCodeHash: 'pending-code',
      pendingAuthorizationExpiresAtMs: 10_000,
    });
    store.accessTokens.set(hashOpaqueValue('legacy-access'), {
      uid: 'user-1',
      connectionId: 'legacy-connection',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10_000,
    });
    store.refreshTokens.set(hashOpaqueValue('legacy-refresh'), {
      uid: 'user-1',
      connectionId: 'legacy-connection',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      familyId: 'legacy-family',
      createdAtMs: 1,
      expiresAtMs: 10_000,
      active: true,
    });

    await expect(service.authenticateBearer(
      'legacy-access',
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({ connectionId: 'legacy-connection' });

    const rotatedLegacy = await service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: 'legacy-refresh',
      client_id: clientId,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io');

    await expect(service.listConnections('user-1')).resolves.toEqual([
      expect.objectContaining({ connectionId: 'legacy-connection' }),
    ]);

    store.connections.set(`user-1:${logicalConnectionId}`, {
      ...legacyConnection,
      connectionId: logicalConnectionId,
      grantId: 'canonical-family',
      supersedesLegacy: true,
      status: 'active',
      lastUsedAtMs: 5_000,
    });
    store.accessTokens.set(hashOpaqueValue('canonical-access'), {
      uid: 'user-1',
      connectionId: logicalConnectionId,
      clientId,
      grantId: 'canonical-family',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 5_000,
      expiresAtMs: 10_000,
    });

    await expect(service.authenticateBearer(
      'legacy-access',
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: rotatedLegacy.refresh_token,
      client_id: clientId,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_grant' });
    await expect(service.authenticateBearer(
      'canonical-access',
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({ connectionId: logicalConnectionId });
    await expect(service.listConnections('user-1')).resolves.toEqual([
      expect.objectContaining({ connectionId: logicalConnectionId }),
    ]);
  });

  it('fails closed when a canonical connection is missing its grant generation', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 5_000,
      randomToken: vi.fn()
        .mockReturnValueOnce('unused-access')
        .mockReturnValueOnce('unused-refresh'),
    });

    const clientId = metadata().client_id;
    const logicalConnectionId = buildMcpLogicalConnectionId(clientId);
    store.connections.set(`user-1:${logicalConnectionId}`, {
      connectionId: logicalConnectionId,
      clientId,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1,
      revokedAtMs: null,
      status: 'active',
      supersedesLegacy: true,
    });
    store.accessTokens.set(hashOpaqueValue('canonical-access'), {
      uid: 'user-1',
      connectionId: logicalConnectionId,
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10_000,
    });
    store.refreshTokens.set(hashOpaqueValue('canonical-refresh'), {
      uid: 'user-1',
      connectionId: logicalConnectionId,
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      familyId: 'family-1',
      createdAtMs: 1,
      expiresAtMs: 10_000,
      active: true,
    });

    await expect(service.authenticateBearer(
      'canonical-access',
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: 'canonical-refresh',
      client_id: clientId,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_grant' });
    await service.revokeToken({
      token: 'canonical-access',
      token_type_hint: 'access_token',
      client_id: clientId,
    });
    expect(store.connections.get(`user-1:${logicalConnectionId}`)).toEqual(
      expect.objectContaining({
        status: 'active',
        revokedAtMs: null,
      }),
    );
  });

  it('rejects credentials when stored token and connection client bindings differ', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn().mockResolvedValue(metadata()),
      now: () => 5_000,
      randomToken: vi.fn()
        .mockReturnValueOnce('unused-access')
        .mockReturnValueOnce('unused-refresh'),
    });

    const clientId = metadata().client_id;
    store.connections.set('user-1:legacy-connection', {
      connectionId: 'legacy-connection',
      clientId: 'https://other-client.example/mcp.json',
      clientName: 'Other MCP Client',
      redirectHost: 'other-client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1,
      revokedAtMs: null,
      status: 'active',
    });
    store.accessTokens.set(hashOpaqueValue('mismatched-access'), {
      uid: 'user-1',
      connectionId: 'legacy-connection',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10_000,
    });
    store.refreshTokens.set(hashOpaqueValue('mismatched-refresh'), {
      uid: 'user-1',
      connectionId: 'legacy-connection',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      familyId: 'family-1',
      createdAtMs: 1,
      expiresAtMs: 10_000,
      active: true,
    });

    await expect(service.authenticateBearer(
      'mismatched-access',
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.exchangeRefreshToken({
      grant_type: 'refresh_token',
      refresh_token: 'mismatched-refresh',
      client_id: clientId,
      resource: 'https://quantified-self.io/mcp',
    }, 'https://quantified-self.io')).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('uses a canonical tombstone when disconnecting an already-revoked legacy duplicate', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5_000,
      randomToken: () => 'unused',
    });

    const clientId = metadata().client_id;
    const logicalConnectionId = buildMcpLogicalConnectionId(clientId);

    const baseConnection: McpConnection = {
      connectionId: 'legacy-a',
      clientId,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1,
      revokedAtMs: 3_000,
      status: 'revoked',
    };

    store.connections.set('user-1:legacy-a', baseConnection);
    store.connections.set('user-1:legacy-b', {
      ...baseConnection,
      connectionId: 'legacy-b',
      revokedAtMs: null,
      status: 'active',
    });
    store.accessTokens.set(hashOpaqueValue('legacy-b-access'), {
      uid: 'user-1',
      connectionId: 'legacy-b',
      clientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10_000,
    });

    const otherClientId = 'https://other-client.example/mcp.json';
    store.connections.set('user-1:other-connection', {
      ...baseConnection,
      connectionId: 'other-connection',
      clientId: otherClientId,
      clientName: 'Other MCP Client',
      revokedAtMs: null,
      status: 'active',
    });
    store.accessTokens.set(hashOpaqueValue('other-access'), {
      uid: 'user-1',
      connectionId: 'other-connection',
      clientId: otherClientId,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10_000,
    });

    await service.revokeConnection('user-1', 'legacy-a');

    expect(store.connections.get(`user-1:${logicalConnectionId}`)).toEqual(
      expect.objectContaining({
        connectionId: logicalConnectionId,
        clientId,
        status: 'revoked',
        revokedAtMs: 5_000,
        supersedesLegacy: true,
      }),
    );
    expect(store.connections.get('user-1:legacy-a')?.revokedAtMs).toBe(3_000);
    await expect(service.listConnections('user-1')).resolves.toEqual([
      expect.objectContaining({
        connectionId: 'other-connection',
        clientId: otherClientId,
      }),
    ]);
    await expect(service.authenticateBearer(
      'legacy-b-access',
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.authenticateBearer(
      'other-access',
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({ connectionId: 'other-connection' });
  });

  it('does not authenticate a bearer token against a pending connection', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5000,
      randomToken: () => 'unused',
    });

    store.connections.set('user-1:connection-1', {
      connectionId: 'connection-1',
      clientId: metadata().client_id,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: null,
      revokedAtMs: null,
      status: 'pending',
    });
    store.accessTokens.set(hashOpaqueValue('access-token'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId: metadata().client_id,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10_000,
    });

    await expect(service.authenticateBearer(
      'access-token',
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({
      code: 'invalid_grant',
      statusCode: 401,
    });
  });

  it('repairs a mixed-revision connection completed by the previous server version', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5000,
      randomToken: () => 'unused',
    });

    store.connections.set('user-1:connection-1', {
      connectionId: 'connection-1',
      clientId: metadata().client_id,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 4000,
      revokedAtMs: null,
      status: 'pending',
    });
    store.accessTokens.set(hashOpaqueValue('access-token'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId: metadata().client_id,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 4000,
      expiresAtMs: 10_000,
    });

    await expect(service.listConnections('user-1')).resolves.toHaveLength(1);
    await expect(service.authenticateBearer(
      'access-token',
      'https://quantified-self.io/mcp',
    )).resolves.toMatchObject({
      uid: 'user-1',
      connectionId: 'connection-1',
    });
    expect(store.connections.get('user-1:connection-1')).toEqual(
      expect.objectContaining({
        status: 'active',
        lastUsedAtMs: 5000,
      }),
    );
  });

  it('fails closed when a connection is revoked during bearer authentication', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5000,
      randomToken: () => 'unused',
    });

    const connection: McpConnection = {
      connectionId: 'connection-1',
      clientId: metadata().client_id,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: null,
      revokedAtMs: null,
      status: 'active',
    };

    store.connections.set('user-1:connection-1', connection);
    store.accessTokens.set(hashOpaqueValue('access-token'), {
      uid: 'user-1',
      connectionId: 'connection-1',
      clientId: metadata().client_id,
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      audience: 'https://quantified-self.io/mcp',
      createdAtMs: 1,
      expiresAtMs: 10000,
    });
    store.getConnection = vi.fn().mockResolvedValue(connection);
    store.recordAuthorizedRequest = vi.fn().mockRejectedValue(
      new McpOAuthError('invalid_grant', 'revoked connection', 401),
    );

    await expect(service.authenticateBearer(
      'access-token',
      'https://quantified-self.io/mcp',
    )).rejects.toMatchObject({ statusCode: 401 });
  });

  it('shows legacy completed connections but hides legacy abandoned approvals', async () => {
    const store = createMemoryStore();

    const service = createMcpOAuthService({
      store,
      fetchClientMetadata: vi.fn(),
      now: () => 5000,
      randomToken: () => 'unused',
    });

    const baseConnection: McpConnection = {
      connectionId: 'legacy-active',
      clientId: metadata().client_id,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1000,
      revokedAtMs: null,
      audience: 'https://quantified-self.io/mcp',
      grantId: 'legacy-family',
      supersedesLegacy: false,
      pendingAuthorizationCodeHash: 'internal-code-hash',
      pendingAuthorizationApprovedAtMs: 500,
      pendingAuthorizationExpiresAtMs: 2_000,
    };

    store.connections.set('user-1:legacy-active', baseConnection);
    store.connections.set('user-1:legacy-abandoned', {
      ...baseConnection,
      connectionId: 'legacy-abandoned',
      lastUsedAtMs: null,
    });
    store.connections.set('user-1:pending', {
      ...baseConnection,
      connectionId: 'pending',
      lastUsedAtMs: null,
      status: 'pending',
    });

    const listedConnections = await service.listConnections('user-1');
    expect(listedConnections).toEqual([{
      connectionId: 'legacy-active',
      clientId: metadata().client_id,
      clientName: metadata().client_name,
      redirectHost: 'client.example',
      scopes: [MCP_OAUTH_SCOPES.MetricsRead],
      createdAtMs: 1,
      lastUsedAtMs: 1000,
    }]);
    expect(JSON.stringify(listedConnections)).not.toMatch(
      /grantId|supersedesLegacy|pendingAuthorization|revokedAtMs|status|audience/,
    );
  });
});
