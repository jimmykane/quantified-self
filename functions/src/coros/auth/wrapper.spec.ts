import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as utils from '../../utils';
import * as oauth2 from '../../OAuth2';
import { SERVICE_NAME } from '../constants';
import * as serviceOAuthAccess from '../../service-oauth-access';

const hoisted = vi.hoisted(() => ({
    callableOptions: new Map<unknown, { memory?: string }>(),
}));

// Mock dependencies
vi.mock('firebase-functions/v1', () => ({
    region: () => ({
        https: {
            onCall: (handler: any) => handler
        }
    }),
    runWith: (options: { memory?: string }) => ({
        region: () => ({
            https: {
                onCall: (handler: unknown) => {
                    hoisted.callableOptions.set(handler, options);
                    return handler;
                },
            }
        })
    }),
    https: {
        HttpsError: class HttpsError extends Error {
            constructor(public code: string, message: string, public details?: unknown) {
                super(message);
                this.name = 'HttpsError';
            }
        }
    }
}));

vi.mock('../../utils', () => ({
    hasProAccess: vi.fn().mockResolvedValue(true),
    PRO_REQUIRED_MESSAGE: 'Service sync is a Pro feature.'
}));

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

// Import AFTER mocks
import {
    getCOROSAPIAuthRequestTokenRedirectURI,
    requestAndSetCOROSAPIAccessToken,
    deauthorizeCOROSAPI
} from './wrapper';

describe('COROS Auth Wrapper', () => {
    let context: any;
    let data: any;

    it.each([
        ['getCOROSAPIAuthRequestTokenRedirectURI', getCOROSAPIAuthRequestTokenRedirectURI],
        ['requestAndSetCOROSAPIAccessToken', requestAndSetCOROSAPIAccessToken],
        ['deauthorizeCOROSAPI', deauthorizeCOROSAPI],
    ])('configures %s with 512 MiB', (_name, callable) => {
        expect(hoisted.callableOptions.get(callable)).toMatchObject({ memory: '512MB' });
    });

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(utils.hasProAccess).mockResolvedValue(true);
        vi.mocked(serviceOAuthAccess.hasServiceOAuthConnectAccess).mockResolvedValue(true);

        context = {
            app: { appId: 'test-app' },
            auth: { uid: 'testUserID' }
        };
        data = {
            redirectUri: 'https://app.com/callback'
        };
    });

    describe('getCOROSAPIAuthRequestTokenRedirectURI', () => {
        it('should return redirect URI for pro user', async () => {
            data.importRecentHistory = true;
            data.importHistoryRange = 'maximum';
            const result = await getCOROSAPIAuthRequestTokenRedirectURI(data, context);

            expect(serviceOAuthAccess.hasServiceOAuthConnectAccess).toHaveBeenCalledWith('testUserID', SERVICE_NAME);
            expect(oauth2.getServiceOAuth2CodeRedirectAndSaveStateToUser).toHaveBeenCalledWith(
                'testUserID',
                SERVICE_NAME,
                'https://app.com/callback',
                true,
                'maximum'
            );
            expect(result).toEqual({ redirect_uri: 'https://mock-redirect.com' });
        });

        it('should throw error when OAuth connect access is denied', async () => {
            vi.mocked(serviceOAuthAccess.hasServiceOAuthConnectAccess).mockResolvedValue(false);

            await expect(getCOROSAPIAuthRequestTokenRedirectURI(data, context))
                .rejects.toThrow('Service sync is a Pro feature.');
        });

        it('should throw error if App Check fails', async () => {
            context.app = null;

            await expect(getCOROSAPIAuthRequestTokenRedirectURI(data, context))
                .rejects.toThrow('App Check verification failed.');
        });

        it('should throw error if not authenticated', async () => {
            context.auth = null;

            await expect(getCOROSAPIAuthRequestTokenRedirectURI(data, context))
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
                Object.assign(new Error('COROS API is already being disconnected. Please retry shortly.'), {
                    name: 'ServiceDisconnectInProgressError',
                    details,
                }),
            );

            await expect(getCOROSAPIAuthRequestTokenRedirectURI(data, context)).rejects.toMatchObject({
                code: 'unavailable',
                message: 'COROS API is already being disconnected. Please retry shortly.',
                details,
            });
        });
    });

    describe('requestAndSetCOROSAPIAccessToken', () => {
        beforeEach(() => {
            data = {
                state: 'validState',
                code: 'validCode',
                redirectUri: 'https://app.com/callback'
            };
        });

        it('should validate state and set tokens', async () => {
            vi.mocked(oauth2.getAndSetServiceOAuth2AccessTokenForUser).mockResolvedValueOnce({
                connected: true,
                outcome: 'connected',
            });

            await expect(requestAndSetCOROSAPIAccessToken(data, context)).resolves.toEqual({
                connected: true,
                outcome: 'connected',
            });

            expect(serviceOAuthAccess.hasServiceOAuthConnectAccess).toHaveBeenCalledWith('testUserID', SERVICE_NAME);
            expect(oauth2.validateOAuth2State).toHaveBeenCalledWith('testUserID', SERVICE_NAME, 'validState');
            expect(oauth2.getAndSetServiceOAuth2AccessTokenForUser).toHaveBeenCalledWith(
                'testUserID',
                SERVICE_NAME,
                'https://app.com/callback',
                'validCode',
                'validState',
            );
        });

        it('should throw error if state is invalid', async () => {
            vi.mocked(oauth2.validateOAuth2State).mockResolvedValue(false);

            await expect(requestAndSetCOROSAPIAccessToken(data, context))
                .rejects.toThrow('Invalid OAuth state');
        });

        it('should throw error if App Check fails', async () => {
            context.app = null;

            await expect(requestAndSetCOROSAPIAccessToken(data, context))
                .rejects.toThrow('App Check verification failed.');
        });
    });

    describe('deauthorizeCOROSAPI', () => {
        it('should call deauthorize and return result', async () => {
            const result = await deauthorizeCOROSAPI({}, context);

            expect(oauth2.disconnectServiceForUser).toHaveBeenCalledWith('testUserID', SERVICE_NAME);
            expect(result).toEqual({ result: 'Deauthorized' });
        });

        it('should throw error if App Check fails', async () => {
            context.app = null;

            await expect(deauthorizeCOROSAPI({}, context))
                .rejects.toThrow('App Check verification failed.');
        });

        it('should throw error on deauthorization failure', async () => {
            vi.mocked(oauth2.disconnectServiceForUser).mockRejectedValue(new Error('API Error'));

            await expect(deauthorizeCOROSAPI({}, context))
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
                Object.assign(new Error('COROS credentials are being refreshed.'), {
                    name: 'ServiceDisconnectInProgressError',
                    details,
                }),
            );

            await expect(deauthorizeCOROSAPI({}, context)).rejects.toMatchObject({
                code: 'unavailable',
                details,
            });
        });
    });
});
