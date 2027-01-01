'use strict';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { inspect } from 'node:util';
import * as utils from '../../utils';
import * as oauth2 from '../../OAuth2';
import { ServiceNames } from '@sports-alliance/sports-lib';
import * as serviceOAuthAccess from '../../service-oauth-access';

const hoisted = vi.hoisted(() => ({
    callableOptions: new Map<unknown, { memory?: string; maxInstances?: number }>(),
    logger: {
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
    },
}));

vi.mock('firebase-functions/logger', () => hoisted.logger);

// Mock firebase-functions/v2/https
vi.mock('firebase-functions/v2/https', () => {
    return {
        onCall: (options: any, handler: any) => {
            hoisted.callableOptions.set(handler, options);
            return handler;
        },
        HttpsError: class HttpsError extends Error {
            code: string;
            details?: unknown;
            constructor(code: string, message: string, details?: unknown) {
                super(message);
                this.code = code;
                this.details = details;
                this.name = 'HttpsError';
            }
        }
    };
});

vi.mock('../../utils', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../utils')>();
    return {
        ...actual,
        hasProAccess: vi.fn().mockResolvedValue(true),
    };
});

vi.mock('../../OAuth2', () => ({
    disconnectServiceForUser: vi.fn().mockResolvedValue({}),
    getAndSetServiceOAuth2AccessTokenForUser: vi.fn().mockResolvedValue({}),
    getServiceOAuth2CodeRedirectAndSaveStateToUser: vi.fn().mockResolvedValue('https://mock-redirect.com'),
    isOAuthFlowContextMismatchError: (error: unknown) => (error as { name?: string } | null)?.name === 'OAuthFlowContextMismatchError',
    isServiceDisconnectInProgressError: (error: unknown) => (error as { name?: string } | null)?.name === 'ServiceDisconnectInProgressError',
    validateOAuth2State: vi.fn().mockResolvedValue(true)
}));

vi.mock('../../service-oauth-access', () => ({
    hasServiceOAuthConnectAccess: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../service-auth-lifecycle', () => ({
    extractRefreshFailureDetails: vi.fn((error: any) => {
        const statusCode = error?.statusCode || error?.output?.statusCode || null;
        const providerErrorCode = error?.data?.payload?.error || null;
        const providerErrorMessage = error?.data?.payload?.error_description || error?.message || null;
        const isInvalidGrant = [providerErrorCode, providerErrorMessage, error?.message]
            .filter(Boolean)
            .some(value => `${value}`.toLowerCase().includes('invalid_grant'));
        return {
            statusCode,
            providerErrorCode,
            providerErrorMessage,
            isInvalidGrant,
            isTerminalAuthFailure: statusCode === 401 || isInvalidGrant,
            isTransientError: [400, 401, 500, 502].includes(statusCode),
            logMessage: providerErrorMessage || providerErrorCode || 'Unknown token exchange failure',
        };
    }),
}));

// Import AFTER mocks
import {
    getSuuntoAPIAuthRequestTokenRedirectURI,
    requestAndSetSuuntoAPIAccessToken,
    handleDeauthorizeSuuntoApp as deauthorizeSuuntoApp
} from './wrapper';

// Helper to create mock request
function createMockRequest(overrides: Partial<{
    auth: { uid: string } | null;
    app: { appId: string } | null;
    data: any;
}> = {}) {
    return {
        auth: overrides.auth !== undefined ? overrides.auth : { uid: 'testUserID' },
        app: overrides.app !== undefined ? overrides.app : { appId: 'test-app' },
        data: overrides.data ?? {},
    };
}

describe('Suunto Auth Wrapper', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(utils.hasProAccess).mockResolvedValue(true);
        vi.mocked(serviceOAuthAccess.hasServiceOAuthConnectAccess).mockResolvedValue(true);
    });

    it.each([
        ['getSuuntoAPIAuthRequestTokenRedirectURI', getSuuntoAPIAuthRequestTokenRedirectURI],
        ['requestAndSetSuuntoAPIAccessToken', requestAndSetSuuntoAPIAccessToken],
    ])('configures %s with 512 MiB while preserving its instance limit', (_name, callable) => {
        expect(hoisted.callableOptions.get(callable)).toMatchObject({
            memory: '512MiB',
            maxInstances: 10,
        });
    });

    describe('getSuuntoAPIAuthRequestTokenRedirectURI', () => {
        it('should return redirect URI for pro user', async () => {
            const request = createMockRequest({
                data: { redirectUri: 'https://app.com/callback', importRecentHistory: true, importHistoryRange: 'maximum', importRouteHistory: true }
            });

            const result = await getSuuntoAPIAuthRequestTokenRedirectURI(request as any);

            expect(serviceOAuthAccess.hasServiceOAuthConnectAccess).toHaveBeenCalledWith('testUserID', ServiceNames.SuuntoApp);
            expect(oauth2.getServiceOAuth2CodeRedirectAndSaveStateToUser).toHaveBeenCalledWith(
                'testUserID',
                ServiceNames.SuuntoApp,
                'https://app.com/callback',
                true,
                'maximum',
                true
            );
            expect(result).toEqual({ redirect_uri: 'https://mock-redirect.com' });
        });

        it('should throw error when OAuth connect access is denied', async () => {
            vi.mocked(serviceOAuthAccess.hasServiceOAuthConnectAccess).mockResolvedValue(false);

            const request = createMockRequest({
                data: { redirectUri: 'https://app.com/callback' }
            });

            await expect(getSuuntoAPIAuthRequestTokenRedirectURI(request as any))
                .rejects.toThrow();

            try {
                await getSuuntoAPIAuthRequestTokenRedirectURI(request as any);
            } catch (e: any) {
                expect(e.code).toBe('permission-denied');
            }
        });

        it('should throw error if App Check fails', async () => {
            const request = createMockRequest({
                app: null,
                data: { redirectUri: 'https://app.com/callback' }
            });

            await expect(getSuuntoAPIAuthRequestTokenRedirectURI(request as any))
                .rejects.toThrow('App Check verification failed.');
        });

        it('should throw error if not authenticated', async () => {
            const request = createMockRequest({
                auth: null,
                data: { redirectUri: 'https://app.com/callback' }
            });

            await expect(getSuuntoAPIAuthRequestTokenRedirectURI(request as any))
                .rejects.toThrow('User must be authenticated.');
        });

        it('returns a retryable callable error when a disconnect still owns a token', async () => {
            const details = {
                reason: 'service_disconnect_in_progress',
                blocker: 'disconnect_operation',
                retryAt: Date.now() + 2_000,
                retryDeadlineAt: Date.now() + 60_000,
            };

            vi.mocked(oauth2.getServiceOAuth2CodeRedirectAndSaveStateToUser).mockRejectedValueOnce(
                Object.assign(new Error('Suunto app is already being disconnected. Please retry shortly.'), {
                    name: 'ServiceDisconnectInProgressError',
                    details,
                }),
            );

            await expect(getSuuntoAPIAuthRequestTokenRedirectURI(createMockRequest({
                data: { redirectUri: 'https://app.com/callback' },
            }) as any)).rejects.toMatchObject({
                name: 'HttpsError',
                code: 'unavailable',
                message: 'Suunto app is already being disconnected. Please retry shortly.',
                details,
            });
        });
    });

    describe('requestAndSetSuuntoAPIAccessToken', () => {
        it('should validate state and set tokens', async () => {
            vi.mocked(oauth2.getAndSetServiceOAuth2AccessTokenForUser).mockResolvedValueOnce({
                connected: true,
                outcome: 'connected',
            });

            const request = createMockRequest({
                data: {
                    state: 'validState',
                    code: 'validCode',
                    redirectUri: 'https://app.com/callback'
                }
            });

            await expect(requestAndSetSuuntoAPIAccessToken(request as any)).resolves.toEqual({
                connected: true,
                outcome: 'connected',
            });

            expect(serviceOAuthAccess.hasServiceOAuthConnectAccess).toHaveBeenCalledWith('testUserID', ServiceNames.SuuntoApp);
            expect(oauth2.validateOAuth2State).toHaveBeenCalledWith('testUserID', ServiceNames.SuuntoApp, 'validState');
            expect(oauth2.getAndSetServiceOAuth2AccessTokenForUser).toHaveBeenCalledWith(
                'testUserID',
                ServiceNames.SuuntoApp,
                'https://app.com/callback',
                'validCode',
                'validState',
            );
        });

        it.each([
            { status: 400, providerError: 'invalid_grant', callableCode: 'failed-precondition', level: 'warn', outcome: 'restart_oauth' },
            { status: 502, providerError: 'temporarily_unavailable', callableCode: 'unavailable', level: 'warn', outcome: 'retry_later' },
            { status: 500, providerError: 'server_error', callableCode: 'internal', level: 'error', outcome: undefined },
            { status: 403, providerError: 'access_denied', callableCode: 'permission-denied', level: undefined, outcome: undefined },
        ] as const)('keeps OAuth URL credentials out of all logs for provider status $status', async ({
            status, providerError, callableCode, level, outcome,
        }) => {
            // Synthetic values only. Punctuation makes raw and URL-encoded leaks distinct.
            const credentials = {
                code: 'synthetic-code+/=DO-NOT-LOG',
                state: 'synthetic-state+/=DO-NOT-LOG',
                access_token: 'synthetic-access+/=DO-NOT-LOG',
                refresh_token: 'synthetic-refresh+/=DO-NOT-LOG',
                client_secret: 'synthetic-client-secret+/=DO-NOT-LOG',
            };

            const callback = new URL('https://app.example.invalid/callback');
            const provider = new URL('https://oauth.example.invalid/token');

            for (const [key, value] of Object.entries(credentials)) {
                callback.searchParams.set(key, value);
                provider.searchParams.set(key, value);
            }

            provider.hash = new URLSearchParams(credentials).toString();
            const providerMessage = `OAuth exchange failed: ${provider.href}; redirect_uri=${encodeURIComponent(callback.href)}`;

            const error = Object.assign(new Error(providerMessage), {
                statusCode: status,
                data: { payload: { error: providerError, error_description: providerMessage } },
                request: { url: provider.href },
                response: { body: providerMessage },
            });

            vi.mocked(oauth2.validateOAuth2State).mockResolvedValueOnce(true);
            vi.mocked(oauth2.getAndSetServiceOAuth2AccessTokenForUser).mockRejectedValueOnce(error);

            await expect(requestAndSetSuuntoAPIAccessToken(createMockRequest({
                data: { state: credentials.state, code: credentials.code, redirectUri: callback.href },
            }) as any)).rejects.toMatchObject({ code: callableCode });

            expect(oauth2.getAndSetServiceOAuth2AccessTokenForUser).toHaveBeenCalledWith(
                'testUserID', ServiceNames.SuuntoApp, callback.href, credentials.code, credentials.state,
            );

            if (level) {
                expect(hoisted.logger[level]).toHaveBeenCalledTimes(1);
                expect(hoisted.logger[level]).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                    serviceName: ServiceNames.SuuntoApp,
                    phase: 'authorization_code_exchange',
                    providerStatus: status,
                    ...(outcome ? { terminal: false, outcome } : { errorName: 'Error' }),
                }));
            }

            for (const [name, logger] of Object.entries(hoisted.logger)) {
                if (name !== level) {
                    expect(logger).not.toHaveBeenCalled();
                }
            }

            // inspect includes Error messages and nested properties that JSON.stringify can omit.
            const capturedLogs = inspect(Object.values(hoisted.logger).map(logger => logger.mock.calls), {
                depth: null,
                maxStringLength: null,
            });

            expect(capturedLogs).not.toContain(provider.href);
            expect(capturedLogs).not.toContain(callback.href);

            for (const value of Object.values(credentials)) {
                expect(capturedLogs).not.toContain(value);
                expect(capturedLogs).not.toContain(encodeURIComponent(value));
                expect(capturedLogs).not.toContain(encodeURIComponent(encodeURIComponent(value)));
            }
        });

        it.each(['form', 'lowercase-percent', 'double-encoded'] as const)(
            'keeps %s credentials out of captured logs', async encoding => {
                // Spaces, literal plus, percent and Unicode distinguish these encodings.
                const sentinel = 'synthetic secret+/%=雪';
                const percentEncoded = encodeURIComponent(sentinel);
                const formEncoded = new URLSearchParams({ token: sentinel }).toString().slice('token='.length);

                const encoded = encoding === 'form' ? formEncoded
                    : encoding === 'lowercase-percent' ? percentEncoded.replace(/%[0-9A-F]{2}/g, part => part.toLowerCase())
                    : encodeURIComponent(percentEncoded);

                const providerUrl = `https://oauth.example.invalid/token?access_token=${encoded}#refresh_token=${encoded}`;

                const error = Object.assign(new Error(`Provider rejected ${providerUrl}`), {
                    statusCode: 502,
                    response: { body: { error_description: providerUrl } },
                });

                expect(providerUrl).toContain(encoded);
                expect(providerUrl).not.toContain(sentinel);
                expect(formEncoded).not.toBe(percentEncoded);
                vi.mocked(oauth2.validateOAuth2State).mockResolvedValueOnce(true);
                vi.mocked(oauth2.getAndSetServiceOAuth2AccessTokenForUser).mockRejectedValueOnce(error);

                await expect(requestAndSetSuuntoAPIAccessToken(createMockRequest({
                    data: { state: 'validState', code: 'validCode', redirectUri: 'https://app.example.invalid/callback' },
                }) as any)).rejects.toMatchObject({ code: 'unavailable' });

                expect(hoisted.logger.warn).toHaveBeenCalledTimes(1);
                expect(hoisted.logger.warn).toHaveBeenCalledWith(expect.any(String), {
                    serviceName: ServiceNames.SuuntoApp,
                    phase: 'authorization_code_exchange',
                    providerStatus: 502,
                    terminal: false,
                    outcome: 'retry_later',
                });
                expect(hoisted.logger.info).not.toHaveBeenCalled();
                expect(hoisted.logger.error).not.toHaveBeenCalled();

                const capturedLogs = inspect(Object.values(hoisted.logger).map(logger => logger.mock.calls), {
                    depth: null, maxStringLength: null, maxArrayLength: null, showHidden: true,
                });

                expect(capturedLogs).not.toContain(encoded);
                expect(capturedLogs).not.toContain(sentinel);
                expect(capturedLogs).not.toContain(providerUrl);
            },
        );

        it.each([
            { status: 500, callableCode: 'internal', level: 'error' },
            { status: 502, callableCode: 'unavailable', level: 'warn' },
        ] as const)('does not serialize nested Error causes for status $status', async ({ status, callableCode, level }) => {
            const rawSentinel = 'synthetic-nested-secret-DO-NOT-LOG';
            const encodedSentinel = encodeURIComponent('synthetic nested+/=%雪');
            const callback = `https://app.example.invalid/callback?code=${encodedSentinel}`;

            const cause = Object.assign(new Error(`Nested provider failure: ${rawSentinel}`), {
                request: { options: { url: callback, headers: { authorization: `Bearer ${rawSentinel}` } } },
                response: { body: { tokens: [{ refresh_token: rawSentinel }] } },
            });

            // Non-enumerable Error.cause and stack are lost by JSON.stringify.
            const error = Object.assign(new Error('Token exchange failed'), {
                output: { statusCode: status },
            });

            Object.defineProperty(error, 'cause', { value: cause, enumerable: false });
            Object.defineProperty(cause, 'cause', {
                value: new Error(`Nested redirect: ${callback}`), enumerable: false,
            });
            expect(JSON.stringify(error)).not.toContain(rawSentinel);
            const inspectedFixture = inspect(error, { depth: null, showHidden: true, maxStringLength: null });
            expect(inspectedFixture).toContain(rawSentinel);
            expect(inspectedFixture).toContain(encodedSentinel);
            vi.mocked(oauth2.validateOAuth2State).mockResolvedValueOnce(true);
            vi.mocked(oauth2.getAndSetServiceOAuth2AccessTokenForUser).mockRejectedValueOnce(error);

            await expect(requestAndSetSuuntoAPIAccessToken(createMockRequest({
                data: { state: 'validState', code: 'validCode', redirectUri: 'https://app.example.invalid/callback' },
            }) as any)).rejects.toMatchObject({ code: callableCode });

            expect(hoisted.logger[level]).toHaveBeenCalledTimes(1);
            expect(hoisted.logger[level]).toHaveBeenCalledWith(expect.any(String), {
                serviceName: ServiceNames.SuuntoApp,
                phase: 'authorization_code_exchange',
                providerStatus: status,
                ...(level === 'error' ? { errorName: 'Error' } : { terminal: false, outcome: 'retry_later' }),
            });

            for (const [name, logger] of Object.entries(hoisted.logger)) {
                if (name !== level) expect(logger).not.toHaveBeenCalled();
            }

            const capturedLogs = inspect(Object.values(hoisted.logger).map(logger => logger.mock.calls), {
                depth: null, maxStringLength: null, maxArrayLength: null, showHidden: true,
            });

            expect(capturedLogs).not.toContain(rawSentinel);
            expect(capturedLogs).not.toContain(encodedSentinel);
            expect(capturedLogs).not.toContain(callback);
        });

        it('should report Suunto invalid_grant as non-terminal without logging the authorization code', async () => {
            const error: any = new Error('Response Error: 400 Bad Request');
            error.statusCode = 400;
            error.data = {
                payload: {
                    error: 'invalid_grant',
                    error_description: 'Invalid authorization code: secret-authorization-code',
                },
            };
            vi.mocked(oauth2.getAndSetServiceOAuth2AccessTokenForUser).mockRejectedValue(error);

            const request = createMockRequest({
                data: {
                    state: 'validState',
                    code: 'secret-authorization-code',
                    redirectUri: 'https://app.com/callback'
                }
            });

            await expect(requestAndSetSuuntoAPIAccessToken(request as any)).rejects.toMatchObject({
                code: 'failed-precondition',
                message: 'Suunto could not complete sign-in. Start the connection again using your Suunto email and password instead of Facebook.',
                details: { reason: 'suunto_oauth_restart_required' },
            });

            expect(hoisted.logger.error).not.toHaveBeenCalled();
            expect(hoisted.logger.warn).toHaveBeenCalledWith(
                '[SuuntoAuth] Authorization code exchange was rejected with a non-terminal invalid_grant.',
                {
                    serviceName: ServiceNames.SuuntoApp,
                    phase: 'authorization_code_exchange',
                    providerStatus: 400,
                    providerErrorCode: 'invalid_grant',
                    terminal: false,
                    outcome: 'restart_oauth',
                },
            );
            expect(JSON.stringify([
                hoisted.logger.warn.mock.calls,
                hoisted.logger.error.mock.calls,
            ])).not.toContain('secret-authorization-code');
        });

        it('should throw error if state is invalid', async () => {
            vi.mocked(oauth2.validateOAuth2State).mockResolvedValue(false);

            const request = createMockRequest({
                data: {
                    state: 'invalidState',
                    code: 'validCode',
                    redirectUri: 'https://app.com/callback'
                }
            });

            await expect(requestAndSetSuuntoAPIAccessToken(request as any))
                .rejects.toThrow('Invalid OAuth state');
        });

        it('should throw error if App Check fails', async () => {
            const request = createMockRequest({
                app: null,
                data: {
                    state: 'validState',
                    code: 'validCode',
                    redirectUri: 'https://app.com/callback'
                }
            });

            await expect(requestAndSetSuuntoAPIAccessToken(request as any))
                .rejects.toThrow('App Check verification failed.');
        });
    });

    describe('deauthorizeSuuntoApp', () => {
        it('should call deauthorize and return result', async () => {
            const request = createMockRequest({
                data: {}
            });

            const result = await deauthorizeSuuntoApp(request);

            expect(oauth2.disconnectServiceForUser).toHaveBeenCalledWith('testUserID', ServiceNames.SuuntoApp);
            expect(result).toEqual({ result: 'Deauthorized' });
        });

        it('should throw error if App Check fails', async () => {
            const request = createMockRequest({
                app: null,
                data: {}
            });

            await expect(deauthorizeSuuntoApp(request))
                .rejects.toThrow('App Check verification failed.');
        });

        it('should throw error on deauthorization failure', async () => {
            vi.mocked(oauth2.disconnectServiceForUser).mockRejectedValue(new Error('API Error'));

            const request = createMockRequest({
                data: {}
            });

            await expect(deauthorizeSuuntoApp(request))
                .rejects.toThrow('Deauthorization Error');
        });

        it('returns a retryable error when token refresh blocks disconnect', async () => {
            const details = {
                reason: 'service_disconnect_in_progress',
                blocker: 'token_refresh',
                retryAt: Date.now() + 1_000,
                retryDeadlineAt: Date.now() + 90_000,
            };

            vi.mocked(oauth2.disconnectServiceForUser).mockRejectedValue(
                Object.assign(new Error('Suunto credentials are being refreshed.'), {
                    name: 'ServiceDisconnectInProgressError',
                    details,
                }),
            );

            await expect(deauthorizeSuuntoApp(createMockRequest())).rejects.toMatchObject({
                code: 'unavailable',
                details,
            });
        });
    });
});
