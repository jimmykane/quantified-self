import { describe, it, expect, vi, beforeEach } from 'vitest';
import { COROSAPIAuth2ServiceTokenInterface, ServiceNames } from '@sports-alliance/sports-lib';
import { googleHealthAccountKey } from './google-health/auth/adapter';
import { ACTIVITY_SCOPE, LOCATION_SCOPE } from './google-health/client';

vi.unmock('@sports-alliance/sports-lib');

import {
    getTokenData,
    refreshTokens,
    refreshStaleTokens,
    TerminalServiceAuthError,
    TokenRefreshInProgressError,
    TokenRefreshSkippedForDeletedUserError,
    TokenUseSkippedForPendingDisconnectError,
} from './tokens';

const hoisted = vi.hoisted(() => ({
    getUserDeletionGuardState: vi.fn().mockResolvedValue({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
    }),
    getServiceDisconnectPendingData: vi.fn().mockResolvedValue({}),
    logger: {
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
    },
    claimTokenRefresh: vi.fn(),
    persistTokenRefresh: vi.fn(),
    releaseTokenRefreshClaim: vi.fn(),
    assertWahooConnectionAvailable: vi.fn(),
    assertWahooRefreshAllowed: vi.fn(),
    toWahooRefreshFailureError: vi.fn(),
    isOpaqueWahooRefreshFailure: vi.fn(),
}));

vi.mock('firebase-functions/logger', () => hoisted.logger);

vi.mock('firebase-functions', () => ({
    config: () => ({
        suuntoapp: { client_id: 'id', client_secret: 'secret' },
        corosapi: { client_id: 'id', client_secret: 'secret' },
        garminhealth: { consumer_key: 'key', consumer_secret: 'secret' },
    }),
    region: () => ({
        https: { onRequest: () => { } },
        runWith: () => ({
            https: { onRequest: () => { } },
            pubsub: { schedule: () => ({ onRun: () => { } }) },
        }),
    }),
}));

const firestoreMock = {
    collectionGroup: vi.fn(),
    collection: vi.fn((collectionName: string) => ({
        doc: vi.fn((documentID: string) => ({
            collection: vi.fn((subcollectionName: string) => ({
                doc: vi.fn((subdocumentID: string) => ({
                    path: `${collectionName}/${documentID}/${subcollectionName}/${subdocumentID}`,
                })),
            })),
        })),
    })),
};

vi.mock('firebase-admin', () => {
    const firestoreFn = () => firestoreMock;
    (firestoreFn as any).QueryDocumentSnapshot = class { };
    (firestoreFn as any).QuerySnapshot = class { };

    return {
        default: {
            firestore: firestoreFn,
        },
        firestore: firestoreFn,
    };
});

vi.mock('simple-oauth2', () => ({
    AuthorizationCode: class { },
}));

vi.mock('./auth/factory', () => ({
    getServiceAdapter: vi.fn(),
}));

vi.mock('./service-auth-lifecycle', () => {
    class MockTerminalServiceAuthError extends Error {
        readonly name = 'TerminalServiceAuthError';
        readonly dlqContext: 'INVALID_GRANT' | 'AUTH_RECONNECT_REQUIRED';

        constructor(
            public readonly serviceName: ServiceNames,
            public readonly firebaseUserID: string | null,
            public readonly providerUserId: string,
            public readonly statusCode: number | null,
            public readonly providerErrorCode: string | null,
            public readonly providerErrorMessage: string | null,
            public readonly originalError: unknown,
        ) {
            super(`${serviceName} connection requires reconnect`);
            this.dlqContext = `${providerErrorCode || ''} ${providerErrorMessage || ''}`.toLowerCase().includes('invalid_grant')
                ? 'INVALID_GRANT'
                : 'AUTH_RECONNECT_REQUIRED';
        }
    }

    const normalize = (value: unknown): string | null => {
        if (typeof value !== 'string') {
            return null;
        }
        const trimmed = value.trim();
        return trimmed.length ? trimmed : null;
    };

    return {
        TerminalServiceAuthError: MockTerminalServiceAuthError,
        extractRefreshFailureDetails: vi.fn((error: any) => {
            const statusCode = error?.statusCode || error?.output?.statusCode || null;
            const providerErrorCode = normalize(
                error?.data?.payload?.error
                || error?.data?.error
                || error?.error?.error,
            );
            const providerErrorMessage = normalize(
                error?.data?.payload?.error_description
                || error?.data?.payload?.message
                || error?.data?.error_description
                || error?.error?.error_description
                || error?.message
                || providerErrorCode,
            );
            const fragments = [providerErrorCode, providerErrorMessage, normalize(error?.message)]
                .filter((value): value is string => !!value)
                .map((value) => value.toLowerCase());
            const isInvalidGrant = fragments.some((value) => value.includes('invalid_grant'));
            return {
                statusCode,
                providerErrorCode,
                providerErrorMessage,
                isInvalidGrant,
                isTerminalAuthFailure: statusCode === 401 || isInvalidGrant,
                isTransientError: statusCode === 400
                    || statusCode === 401
                    || statusCode === 500
                    || statusCode === 502
                    || (statusCode === 406 && fragments.some((value) => value.includes('json compatible'))),
                logMessage: providerErrorMessage || providerErrorCode || 'Unknown token refresh failure',
            };
        }),
        isTerminalRefreshFailureForService: vi.fn((serviceName: ServiceNames, failure: {
            isInvalidGrant: boolean;
            isTerminalAuthFailure: boolean;
            statusCode: number | null;
        }) => !(serviceName === ServiceNames.SuuntoApp
            && failure.isInvalidGrant
            && failure.statusCode === 400)
            && failure.isTerminalAuthFailure),
        handleTerminalServiceAuthFailure: vi.fn(async (doc: any, serviceName: ServiceNames, serviceTokenData: any, failure: any, originalError: unknown) => ({
            kind: 'terminal_error',
            error: new MockTerminalServiceAuthError(
                serviceName,
                doc.ref.parent.parent?.id || null,
                serviceTokenData.userName || serviceTokenData.openId || serviceTokenData.userID || doc.id,
                failure.statusCode,
                failure.providerErrorCode,
                failure.providerErrorMessage,
                originalError,
            ),
        })),
    };
});

vi.mock('./shared/user-deletion-guard', () => ({
    getUserDeletionGuardState: hoisted.getUserDeletionGuardState,
}));

vi.mock('./service-disconnect-pending', () => ({
    getServiceDisconnectPendingData: hoisted.getServiceDisconnectPendingData,
}));

vi.mock('./token-refresh-coordinator', () => ({
    TOKEN_REFRESH_REQUEST_TIMEOUT_MS: 60_000,
    claimTokenRefresh: hoisted.claimTokenRefresh,
    persistTokenRefresh: hoisted.persistTokenRefresh,
    releaseTokenRefreshClaim: hoisted.releaseTokenRefreshClaim,
    doesOAuthCredentialGenerationAuthorizeToken: vi.fn((rootData: Record<string, unknown> | null | undefined, generation: unknown) => {
        if (rootData === null || rootData === undefined) return false;
        const normalize = (value: unknown) => typeof value === 'string' && value.trim().length > 0
            ? value.trim()
            : null;
        return normalize(rootData.activeOAuthCredentialGeneration) === normalize(generation);
    }),
    getTokenCredentialSnapshot: vi.fn((data: any) => ({
        accessToken: data?.accessToken || '',
        refreshToken: data?.refreshToken || '',
        expiresAt: Number(data?.expiresAt || 0),
        dateCreated: Number(data?.dateCreated || 0),
        dateRefreshed: Number(data?.dateRefreshed || 0),
        credentialGeneration: data?.tokenCredentialGeneration || null,
    })),
    areTokenCredentialSnapshotsEqual: vi.fn((left: any, right: any) => JSON.stringify(left) === JSON.stringify(right)),
}));

vi.mock('./wahoo/refresh-recovery', () => ({
    assertWahooConnectionAvailable: hoisted.assertWahooConnectionAvailable,
    assertWahooRefreshAllowed: hoisted.assertWahooRefreshAllowed,
    isOpaqueWahooRefreshFailure: hoisted.isOpaqueWahooRefreshFailure,
    toWahooRefreshFailureError: hoisted.toWahooRefreshFailureError,
}));

import { getServiceAdapter } from './auth/factory';
import { handleTerminalServiceAuthFailure } from './service-auth-lifecycle';

describe('tokens', () => {
    let mockDoc: any;
    let mockToken: any;
    let mockOAuthClient: any;

    beforeEach(() => {
        vi.clearAllMocks();
        firestoreMock.collectionGroup.mockReset();
        hoisted.getUserDeletionGuardState.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.getServiceDisconnectPendingData.mockResolvedValue({});
        hoisted.assertWahooConnectionAvailable.mockResolvedValue(undefined);
        hoisted.assertWahooRefreshAllowed.mockResolvedValue(undefined);
        hoisted.toWahooRefreshFailureError.mockResolvedValue(new Error('Wahoo refresh unavailable'));
        hoisted.isOpaqueWahooRefreshFailure.mockReturnValue(false);
        (handleTerminalServiceAuthFailure as any).mockReset().mockImplementation(async (doc: any, serviceName: ServiceNames, serviceTokenData: any, failure: any, originalError: unknown) => ({
            kind: 'terminal_error',
            error: new TerminalServiceAuthError(
                serviceName,
                doc.ref.parent.parent?.id || null,
                serviceTokenData.userName || serviceTokenData.openId || serviceTokenData.userID || doc.id,
                failure.statusCode,
                failure.providerErrorCode,
                failure.providerErrorMessage,
                originalError,
            ),
        }));

        mockDoc = {
            id: 'user-123',
            data: vi.fn().mockReturnValue({
                accessToken: 'old-access',
                refreshToken: 'old-refresh',
                expiresAt: Date.now() + 3600000,
                serviceName: ServiceNames.SuuntoApp,
                userName: 'suunto-user',
                dateCreated: 1000,
                dateRefreshed: 1000,
            }),
            ref: {
                update: vi.fn(() => Promise.resolve()),
                get: vi.fn(() => Promise.resolve(mockDoc)),
                delete: vi.fn(() => Promise.resolve()),
                parent: { parent: { id: 'firebase-user-123' } },
            },
        };
        mockDoc.ref.__snapshot = mockDoc;

        mockToken = {
            expired: vi.fn().mockReturnValue(false),
            refresh: vi.fn().mockResolvedValue({
                token: {
                    access_token: 'default-access',
                    refresh_token: 'default-refresh',
                    expires_at: new Date(),
                    user: 'suunto-user',
                    token_type: 'Bearer',
                    scope: 'default-scope',
                }
            }),
            token: {
                access_token: 'new-access',
            },
        };

        mockOAuthClient = {
            createToken: vi.fn().mockReturnValue(mockToken),
        };

        vi.mocked(getServiceAdapter, { partial: true }).mockReturnValue({
            getOAuth2Client: vi.fn().mockReturnValue(mockOAuthClient),
            tokenCollectionName: 'test-collection',
        });
        hoisted.claimTokenRefresh.mockImplementation(async (ref: unknown, credential: unknown) => {
            const tokenRef = ref as {
                get?: ReturnType<typeof vi.fn>;
                __snapshot: typeof mockDoc;
            };

            const get = tokenRef.get || vi.fn();
            tokenRef.get = get;
            get.mockResolvedValue({
                id: tokenRef.__snapshot.id,
                exists: true,
                data: () => ({
                    ...tokenRef.__snapshot.data(),
                    tokenRefreshLeaseOwner: 'refresh-lease',
                }),
                ref: tokenRef,
            });

            return {
                kind: 'owner',
                leaseOwner: 'refresh-lease',
                snapshot: tokenRef.__snapshot,
                credential,
            };
        });
        hoisted.persistTokenRefresh.mockImplementation(async (ref: any, _leaseOwner: string, _credential: any, tokenData: any) => {
            await ref.update(tokenData);

            return { kind: 'persisted' };
        });
        hoisted.releaseTokenRefreshClaim.mockResolvedValue(undefined);
    });

    describe('refreshStaleTokens', () => {
        it('should query for stale and missing date tokens and refresh them', async () => {
            const mockSnapshot = {
                size: 1,
                docs: [mockDoc],
            };

            const getMock = vi.fn().mockResolvedValue(mockSnapshot);
            const limitMock = vi.fn().mockReturnValue({ get: getMock });
            const whereMock = vi.fn();
            whereMock.mockReturnValue({ where: whereMock, limit: limitMock });

            firestoreMock.collectionGroup.mockReturnValue({ where: whereMock });
            mockToken.expired.mockReturnValue(true);

            await refreshStaleTokens(ServiceNames.SuuntoApp, 123456);

            expect(firestoreMock.collectionGroup).toHaveBeenCalledWith('tokens');
            expect(whereMock).toHaveBeenCalledTimes(4);
            expect(whereMock).toHaveBeenCalledWith('serviceName', '==', ServiceNames.SuuntoApp);
            expect(whereMock).toHaveBeenCalledWith('dateRefreshed', '<=', 123456);
            expect(whereMock).toHaveBeenCalledWith('dateRefreshed', '==', null);
        });
    });

    describe('getTokenData', () => {
        it('never sends raw Google token errors to a caller or the logger', async () => {
            const service = ServiceNames.GoogleHealthAPI;
            const healthUserId = 'synthetic-owner';
            mockDoc.id = googleHealthAccountKey(healthUserId);
            mockDoc.data.mockReturnValue({
                serviceName: service, healthUserId, googleHealthAccountKey: mockDoc.id,
                accessToken: 'expired', refreshToken: 'retained', tokenType: 'Bearer',
                expiresAt: 1, dateCreated: 1, dateRefreshed: 1, tokenCredentialGeneration: 'current',
            });
            hoisted.getServiceDisconnectPendingData.mockResolvedValue({ activeOAuthCredentialGeneration: 'current' });
            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockRejectedValue(new Error('private upstream content'));
            await expect(getTokenData(mockDoc, service)).rejects.toThrow('Google Health refresh failed.');
            expect(JSON.stringify(hoisted.logger.warn.mock.calls)).not.toContain('private upstream content');
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it.each([true, false])('guards Google Health refresh by active credential generation (current = %s)', async current => {
            const service = ServiceNames.GoogleHealthAPI;
            const healthUserId = 'synthetic-owner';
            mockDoc.id = googleHealthAccountKey(healthUserId);
            const scope = ACTIVITY_SCOPE + ' ' + LOCATION_SCOPE;
            mockDoc.data.mockReturnValue({
                serviceName: service, healthUserId, googleHealthAccountKey: mockDoc.id,
                accessToken: 'expired', refreshToken: 'retained', tokenType: 'Bearer', scope,
                expiresAt: 1, dateCreated: 1, dateRefreshed: 1, tokenCredentialGeneration: 'current',
            });
            hoisted.getServiceDisconnectPendingData.mockResolvedValue({
                activeOAuthCredentialGeneration: current ? 'current' : 'different',
            });
            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({ token: { access_token: 'replacement', expires_in: 3600 } });

            if (current) {
                await expect(getTokenData(mockDoc, service)).resolves.toMatchObject({
                    serviceName: service, accessToken: 'replacement', refreshToken: 'retained', scope, healthUserId,
                });
                expect(mockDoc.ref.update).toHaveBeenCalledWith(expect.objectContaining({
                    accessToken: 'replacement', googleHealthAccountKey: mockDoc.id,
                }));
                expect(JSON.stringify(hoisted.logger.info.mock.calls)).not.toContain(mockDoc.id);
            } else {
                await expect(getTokenData(mockDoc, service)).rejects.toMatchObject({ reason: 'inactive_oauth_credential' });
                expect(mockToken.refresh).not.toHaveBeenCalled();
                expect(mockDoc.ref.update).not.toHaveBeenCalled();
            }
        });

        it('should return existing token if valid and not forced', async () => {
            mockToken.expired.mockReturnValue(false);

            const result = await getTokenData(mockDoc, ServiceNames.SuuntoApp, false);

            expect(result.accessToken).toBe('old-access');
            expect(mockToken.refresh).not.toHaveBeenCalled();
        });

        it('omits raw token identifiers from opt-in opaque telemetry', async () => {
            mockDoc.id = 'raw-provider-account-id';
            mockToken.expired.mockReturnValue(false);

            await getTokenData(mockDoc, ServiceNames.SuuntoApp, false, {
                opaqueTelemetry: true,
            });

            expect(hoisted.logger.info).toHaveBeenCalledWith(
                '[ServiceAuth] Provider token is unexpired; provider access has not been verified.',
                { serviceName: ServiceNames.SuuntoApp },
            );
            expect(JSON.stringify(hoisted.logger.info.mock.calls))
                .not.toContain('raw-provider-account-id');
        });

        it('preserves the credential generation on a non-expired COROS token projection', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'coros-access',
                refreshToken: 'coros-refresh',
                expiresAt: Date.now() + 3600000,
                serviceName: ServiceNames.COROSAPI,
                openId: 'coros-user',
                dateCreated: 1_000,
                dateRefreshed: 2_000,
                tokenCredentialGeneration: 'credential-generation-1',
            });
            hoisted.getServiceDisconnectPendingData.mockResolvedValue({
                activeOAuthCredentialGeneration: 'credential-generation-1',
            });
            mockToken.expired.mockReturnValue(false);

            const result = await getTokenData(mockDoc, ServiceNames.COROSAPI, false);

            expect(result as COROSAPIAuth2ServiceTokenInterface & {
                tokenCredentialGeneration?: string;
            }).toEqual(expect.objectContaining({
                accessToken: 'coros-access',
                tokenCredentialGeneration: 'credential-generation-1',
            }));
            expect(mockToken.refresh).not.toHaveBeenCalled();
        });

        it('does not use an orphaned COROS token when its parent root is missing', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'orphan-access',
                refreshToken: 'orphan-refresh',
                expiresAt: Date.now() + 3600000,
                serviceName: ServiceNames.COROSAPI,
                openId: 'coros-user',
                dateCreated: 1_000,
                dateRefreshed: 2_000,
                tokenCredentialGeneration: 'credential-generation-1',
            });
            hoisted.getServiceDisconnectPendingData.mockResolvedValueOnce(null);
            mockToken.expired.mockReturnValue(false);

            await expect(getTokenData(mockDoc, ServiceNames.COROSAPI, false))
                .rejects.toMatchObject({
                    name: 'TokenUseSkippedForPendingDisconnectError',
                    phase: 'before_return',
                });

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(hoisted.claimTokenRefresh).not.toHaveBeenCalled();
            expect(JSON.stringify(hoisted.logger.warn.mock.calls)).not.toContain(mockDoc.id);
        });

        it('does not refresh a COROS token replaced by another root credential generation', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'stale-access',
                refreshToken: 'stale-refresh',
                expiresAt: 1_000,
                serviceName: ServiceNames.COROSAPI,
                openId: 'coros-user',
                dateCreated: 1_000,
                dateRefreshed: 2_000,
                tokenCredentialGeneration: 'credential-generation-old',
            });
            hoisted.getServiceDisconnectPendingData.mockResolvedValueOnce({
                activeOAuthCredentialGeneration: 'credential-generation-new',
            });
            mockToken.expired.mockReturnValue(true);

            await expect(getTokenData(mockDoc, ServiceNames.COROSAPI, false))
                .rejects.toMatchObject({
                    name: 'TokenUseSkippedForPendingDisconnectError',
                    phase: 'before_refresh',
                });

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(hoisted.claimTokenRefresh).not.toHaveBeenCalled();
        });

        it('fails explicitly fenced Suunto token use after the root credential generation changes', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'stale-suunto-access',
                refreshToken: 'stale-suunto-refresh',
                expiresAt: Date.now() + 3_600_000,
                serviceName: ServiceNames.SuuntoApp,
                userName: 'suunto-user',
                dateCreated: 1_000,
                dateRefreshed: 2_000,
                tokenCredentialGeneration: 'credential-generation-old',
            });
            hoisted.getServiceDisconnectPendingData.mockResolvedValueOnce({
                activeOAuthCredentialGeneration: 'credential-generation-new',
            });
            mockToken.expired.mockReturnValue(false);

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false, {
                expectedActiveOAuthCredentialGeneration: 'credential-generation-old',
            })).rejects.toMatchObject({
                name: 'TokenUseSkippedForPendingDisconnectError',
                phase: 'before_return',
            });

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(hoisted.claimTokenRefresh).not.toHaveBeenCalled();
        });

        it('allows a Suunto account token fenced to the current root revision of another account', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'older-account-access',
                refreshToken: 'older-account-refresh',
                expiresAt: Date.now() + 3_600_000,
                serviceName: ServiceNames.SuuntoApp,
                userName: 'older-suunto-account',
                dateCreated: 1_000,
                dateRefreshed: 2_000,
                tokenCredentialGeneration: 'credential-generation-account-1',
            });
            hoisted.getServiceDisconnectPendingData.mockResolvedValueOnce({
                activeOAuthCredentialGeneration: 'credential-generation-account-2',
            });
            mockToken.expired.mockReturnValue(false);

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false, {
                expectedActiveOAuthCredentialGeneration: 'credential-generation-account-2',
            })).resolves.toEqual(expect.objectContaining({
                accessToken: 'older-account-access',
                userName: 'older-suunto-account',
            }));

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(hoisted.claimTokenRefresh).not.toHaveBeenCalled();
        });

        it('lets the exact disconnect owner use a generated COROS orphan for provider cleanup', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'orphan-access',
                refreshToken: 'orphan-refresh',
                expiresAt: Date.now() + 3_600_000,
                serviceName: ServiceNames.COROSAPI,
                openId: 'coros-user',
                dateCreated: 1_000,
                dateRefreshed: 2_000,
                tokenCredentialGeneration: 'credential-generation-old',
            });
            hoisted.getServiceDisconnectPendingData.mockResolvedValueOnce({
                disconnectOperationGeneration: 'disconnect-operation-1',
                disconnectOperationLeaseExpiresAt: Date.now() + 60_000,
            });
            mockToken.expired.mockReturnValue(false);

            await expect(getTokenData(mockDoc, ServiceNames.COROSAPI, false, {
                expectedDisconnectOperationGeneration: 'disconnect-operation-1',
            })).resolves.toEqual(expect.objectContaining({
                accessToken: 'orphan-access',
                tokenCredentialGeneration: 'credential-generation-old',
            }));

            expect(mockToken.refresh).not.toHaveBeenCalled();
        });

        it('should not return an existing valid token when user deletion is in progress', async () => {
            mockToken.expired.mockReturnValue(false);
            hoisted.getUserDeletionGuardState.mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toMatchObject({
                    name: 'TokenRefreshSkippedForDeletedUserError',
                    phase: 'before_return',
                });

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it('should not return an existing valid token when service disconnect is pending', async () => {
            mockToken.expired.mockReturnValue(false);
            hoisted.getServiceDisconnectPendingData.mockResolvedValueOnce({
                disconnectState: 'disconnect_pending',
            });

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toBeInstanceOf(TokenUseSkippedForPendingDisconnectError);

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it('should allow pending-disconnect token use when explicitly requested', async () => {
            mockToken.expired.mockReturnValue(false);

            const result = await getTokenData(mockDoc, ServiceNames.SuuntoApp, false, {
                allowDisconnectPendingTokenUse: true,
            });

            expect(result.accessToken).toBe('old-access');
            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(hoisted.getServiceDisconnectPendingData).toHaveBeenCalled();
        });

        it('should reject ordinary token use while an explicit disconnect operation owns the lifecycle', async () => {
            mockToken.expired.mockReturnValue(false);
            hoisted.getServiceDisconnectPendingData.mockResolvedValueOnce({
                disconnectOperationGeneration: 'disconnect-operation-1',
                disconnectOperationLeaseExpiresAt: Date.now() + 60_000,
            });

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toBeInstanceOf(TokenUseSkippedForPendingDisconnectError);

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it('should allow only the matching explicit-disconnect owner to use the fenced token', async () => {
            mockToken.expired.mockReturnValue(false);
            hoisted.getServiceDisconnectPendingData.mockResolvedValueOnce({
                disconnectOperationGeneration: 'disconnect-operation-1',
                disconnectOperationLeaseExpiresAt: Date.now() + 60_000,
            });

            const result = await getTokenData(mockDoc, ServiceNames.SuuntoApp, false, {
                expectedDisconnectOperationGeneration: 'disconnect-operation-1',
            });

            expect(result.accessToken).toBe('old-access');
            expect(mockToken.refresh).not.toHaveBeenCalled();
        });

        it('should refresh token if forced', async () => {
            mockToken.expired.mockReturnValue(false);
            mockToken.refresh.mockResolvedValue({
                token: {
                    access_token: 'new-access',
                    refresh_token: 'new-refresh',
                    expires_at: new Date(Date.now() + 3600000),
                    user: 'suunto-user',
                    token_type: 'Bearer',
                    scope: 'workout',
                },
            });

            const result = await getTokenData(mockDoc, ServiceNames.SuuntoApp, true);

            expect(mockToken.refresh).toHaveBeenCalled();
            expect(mockToken.refresh).toHaveBeenCalledWith({}, { timeout: 60_000 });
            expect(result.accessToken).toBe('new-access');
            expect(mockDoc.ref.update).toHaveBeenCalled();
            expect(hoisted.getUserDeletionGuardState).toHaveBeenCalledTimes(3);
        });

        it('persists Suunto identity from the refreshed access-token claim when raw user is absent', async () => {
            mockToken.expired.mockReturnValue(false);

            const accessToken = [
                Buffer.from('{}').toString('base64url'),
                Buffer.from(JSON.stringify({ user: 'suunto-user' })).toString('base64url'),
                'signature',
            ].join('.');

            mockToken.refresh.mockResolvedValue({
                token: {
                    access_token: accessToken,
                    refresh_token: 'new-refresh',
                    expires_at: new Date(Date.now() + 3600000),
                    token_type: 'Bearer',
                    scope: 'workout',
                },
            });

            const result = await getTokenData(mockDoc, ServiceNames.SuuntoApp, true);

            expect(result.userName).toBe('suunto-user');
            expect(mockDoc.ref.update).toHaveBeenCalledWith(expect.objectContaining({
                userName: 'suunto-user',
                accessToken,
            }));
        });

        it('does not persist a refreshed Suunto token when raw and claim identities disagree', async () => {
            mockToken.expired.mockReturnValue(false);

            const accessToken = [
                Buffer.from('{}').toString('base64url'),
                Buffer.from(JSON.stringify({ user: 'suunto-user' })).toString('base64url'),
                'signature',
            ].join('.');

            mockToken.refresh.mockResolvedValue({
                token: {
                    access_token: accessToken,
                    refresh_token: 'new-refresh',
                    expires_at: new Date(Date.now() + 3600000),
                    user: 'different-user',
                    token_type: 'Bearer',
                    scope: 'workout',
                },
            });

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, true))
                .rejects.toMatchObject({ name: 'SuuntoTokenIdentityError' });

            expect(mockDoc.ref.update).not.toHaveBeenCalled();
            expect(hoisted.releaseTokenRefreshClaim).toHaveBeenCalledOnce();
        });

        it('should not call provider refresh when user deletion is in progress before refresh', async () => {
            mockToken.expired.mockReturnValue(true);
            hoisted.getUserDeletionGuardState.mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toBeInstanceOf(TokenRefreshSkippedForDeletedUserError);

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it('should not persist a refreshed token when user deletion starts before save', async () => {
            mockToken.expired.mockReturnValue(true);
            hoisted.getUserDeletionGuardState
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: false,
                    shouldSkip: false,
                })
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: false,
                    shouldSkip: false,
                })
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: true,
                    shouldSkip: true,
                });
            mockToken.refresh.mockResolvedValue({
                token: {
                    access_token: 'new-access',
                    refresh_token: 'new-refresh',
                    expires_at: new Date(Date.now() + 3600000),
                    user: 'suunto-user',
                    token_type: 'Bearer',
                    scope: 'workout',
                },
            });

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toMatchObject({
                    name: 'TokenRefreshSkippedForDeletedUserError',
                    phase: 'before_persist',
                });

            expect(mockToken.refresh).toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it('should refresh token if expired', async () => {
            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({
                token: {
                    access_token: 'new-access-exp',
                    refresh_token: 'new-refresh-exp',
                    expires_at: new Date(Date.now() + 3600000),
                    user: 'suunto-user',
                    token_type: 'Bearer',
                    scope: 'workout',
                },
            });

            const result = await getTokenData(mockDoc, ServiceNames.SuuntoApp, false);

            expect(mockToken.refresh).toHaveBeenCalled();
            expect(result.accessToken).toBe('new-access-exp');
        });

        it('defers a competing refresh while the stored credential is unchanged', async () => {
            mockToken.expired.mockReturnValue(true);
            hoisted.claimTokenRefresh.mockResolvedValueOnce({ kind: 'busy' });

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toBeInstanceOf(TokenRefreshInProgressError);

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(mockDoc.ref.get).toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it('parks a refresh when an explicit disconnect commits after the preliminary check', async () => {
            mockToken.expired.mockReturnValue(true);
            // The claim transaction is the atomic fence: model disconnect
            // winning after the earlier root check but before this lease.
            hoisted.claimTokenRefresh.mockResolvedValueOnce({
                kind: 'skipped_service_disconnect',
                reason: 'service_disconnect',
            });

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toBeInstanceOf(TokenUseSkippedForPendingDisconnectError);

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it('reports a root-revision race separately from a pending disconnect', async () => {
            mockToken.expired.mockReturnValue(true);
            hoisted.getServiceDisconnectPendingData.mockResolvedValue({
                activeOAuthCredentialGeneration: 'root-generation-1',
            });
            hoisted.claimTokenRefresh.mockResolvedValueOnce({
                kind: 'skipped_service_disconnect',
                reason: 'inactive_oauth_credential',
            });

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false, {
                expectedActiveOAuthCredentialGeneration: 'root-generation-1',
            })).rejects.toMatchObject({
                name: 'TokenUseSkippedForPendingDisconnectError',
                reason: 'inactive_oauth_credential',
                phase: 'before_refresh',
            });

            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it('forwards the explicit-disconnect owner generation into the atomic refresh claim', async () => {
            mockToken.expired.mockReturnValue(true);
            hoisted.getServiceDisconnectPendingData.mockResolvedValue({
                disconnectOperationGeneration: 'disconnect-operation-1',
                disconnectOperationLeaseExpiresAt: Date.now() + 60_000,
            });

            await getTokenData(mockDoc, ServiceNames.SuuntoApp, false, {
                expectedDisconnectOperationGeneration: 'disconnect-operation-1',
            });

            expect(hoisted.claimTokenRefresh).toHaveBeenCalledWith(
                mockDoc.ref,
                expect.any(Object),
                { expectedDisconnectOperationGeneration: 'disconnect-operation-1' },
            );
            expect(mockToken.refresh).toHaveBeenCalled();
        });

        it('uses the newer credential snapshot when guarded refresh persistence is superseded', async () => {
            const latestDoc = {
                id: 'user-123',
                exists: true,
                data: vi.fn().mockReturnValue({
                    accessToken: 'reauthorized-access',
                    refreshToken: 'reauthorized-refresh',
                    expiresAt: Date.now() + 3600000,
                    serviceName: ServiceNames.SuuntoApp,
                    userName: 'suunto-user',
                    dateCreated: 2_000,
                    dateRefreshed: 2_000,
                    tokenCredentialGeneration: 'generation-2',
                }),
                ref: { parent: { parent: { id: 'firebase-user-123' } } },
            } as any;

            mockToken.expired.mockReturnValueOnce(true).mockReturnValue(false);
            hoisted.persistTokenRefresh.mockResolvedValueOnce({
                kind: 'superseded',
                snapshot: latestDoc,
            });

            const result = await getTokenData(mockDoc, ServiceNames.SuuntoApp, false);

            expect(result.accessToken).toBe('reauthorized-access');
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
            expect(hoisted.releaseTokenRefreshClaim).toHaveBeenCalled();
        });

        it('turns an opaque Wahoo refresh 400 into durable per-account recovery state', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'old-wahoo',
                refreshToken: 'old-wahoo-refresh',
                serviceName: ServiceNames.WahooAPI,
                wahooUserID: 'wahoo-user',
                expiresAt: 1_000,
                dateCreated: 500,
                dateRefreshed: 500,
            });
            mockToken.expired.mockReturnValue(true);
            const providerError = Object.assign(new Error('Bad request'), { statusCode: 400 });

            const recoveryError = Object.assign(new Error('Wahoo token refresh is temporarily paused.'), {
                name: 'WahooRefreshBackoffError',
            });

            mockToken.refresh.mockRejectedValueOnce(providerError);
            hoisted.isOpaqueWahooRefreshFailure.mockReturnValueOnce(true);
            hoisted.toWahooRefreshFailureError.mockResolvedValueOnce(recoveryError);

            await expect(getTokenData(mockDoc, ServiceNames.WahooAPI, false)).rejects.toBe(recoveryError);

            expect(hoisted.toWahooRefreshFailureError).toHaveBeenCalledWith('firebase-user-123', expect.objectContaining({
                tokenRef: mockDoc.ref,
                leaseOwner: 'refresh-lease',
                credential: expect.objectContaining({
                    accessToken: 'old-wahoo',
                    refreshToken: 'old-wahoo-refresh',
                }),
            }));
            expect(hoisted.releaseTokenRefreshClaim).toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
            expect(JSON.stringify(hoisted.logger.error.mock.calls)).not.toContain('old-wahoo-refresh');
        });

        it('should apply 600s buffer to expiresAt for Suunto tokens', async () => {
            const mockExpiresAt = new Date(Date.now() + 86400000);
            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({
                token: {
                    access_token: 'new-access',
                    refresh_token: 'new-refresh',
                    expires_at: mockExpiresAt,
                    user: 'suunto-user',
                    token_type: 'Bearer',
                    scope: 'workout',
                },
            });

            await getTokenData(mockDoc, ServiceNames.SuuntoApp, false);

            const updateArg = mockDoc.ref.update.mock.calls[0][0];
            expect(updateArg.expiresAt).toBe(mockExpiresAt.getTime() - 600000);
        });

        it('should apply 600s buffer to expiresAt for Garmin tokens', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'old-garmin',
                refreshToken: 'old-garmin-refresh',
                expiresAt: Date.now() + 3600000,
                serviceName: ServiceNames.GarminAPI,
                userID: 'garmin-user-id',
                dateCreated: 1000,
                dateRefreshed: 1000,
            });

            const mockExpiresAt = new Date(Date.now() + 86400000);
            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({
                token: {
                    access_token: 'new-garmin-access',
                    refresh_token: 'new-garmin-refresh',
                    expires_at: mockExpiresAt,
                    token_type: 'Bearer',
                    scope: 'workout',
                },
            });

            await getTokenData(mockDoc, ServiceNames.GarminAPI, false);

            const updateArg = mockDoc.ref.update.mock.calls[0][0];
            expect(updateArg.expiresAt).toBe(mockExpiresAt.getTime() - 600000);
        });

        it('should include permissions in the returned Garmin token data', async () => {
            const permissions = ['ACTIVITY_EXPORT', 'HEALTH_EXPORT'];
            mockDoc.data.mockReturnValue({
                accessToken: 'old-garmin',
                refreshToken: 'old-garmin-refresh',
                expiresAt: Date.now() + 3600000,
                serviceName: ServiceNames.GarminAPI,
                userID: 'garmin-user-id',
                permissions,
                dateCreated: 1000,
                dateRefreshed: 1000,
            });

            mockToken.expired.mockReturnValue(false);

            const result: any = await getTokenData(mockDoc, ServiceNames.GarminAPI, false);

            expect(result.permissions).toEqual(permissions);
        });

        it('should handle COROS token refresh', async () => {
            const storedToken = {
                accessToken: 'old-coros',
                refreshToken: 'old-coros-refresh',
                serviceName: ServiceNames.COROSAPI,
                openId: 'coros-user',
                expiresAt: 1000,
                dateCreated: 500,
                dateRefreshed: 750,
            };

            mockDoc.data.mockReturnValue(storedToken);

            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({
                token: {
                    access_token: 'new-coros',
                    result: '0000',
                    message: 'OK',
                },
            });

            const beforeRefreshMs = Date.now();
            const result = await getTokenData(mockDoc, ServiceNames.COROSAPI, false);
            const afterRefreshMs = Date.now();

            expect(result.accessToken).toBe('old-coros');
            expect(result.refreshToken).toBe('old-coros-refresh');
            expect((result as COROSAPIAuth2ServiceTokenInterface).openId).toBe('coros-user');
            expect(result.dateCreated).toBe(500);
            expect(result.dateRefreshed).toBeGreaterThanOrEqual(beforeRefreshMs);
            expect(result.dateRefreshed).toBeLessThanOrEqual(afterRefreshMs);
            expect(result.expiresAt).toBeGreaterThanOrEqual(beforeRefreshMs + (30 * 24 * 60 * 60 * 1000) - (5 * 60 * 1000));
            expect(result.expiresAt).toBeLessThanOrEqual(afterRefreshMs + (30 * 24 * 60 * 60 * 1000) - (5 * 60 * 1000));
            expect(mockDoc.ref.update).toHaveBeenCalledWith(result);
            expect(storedToken).toEqual(expect.objectContaining({
                expiresAt: 1000,
                dateRefreshed: 750,
            }));
        });

        it('releases refresh admission without HTTP or auth cleanup when caller capacity is deferred', async () => {
            mockDoc.data.mockReturnValue({ accessToken: 'old', refreshToken: 'refresh',
                serviceName: ServiceNames.COROSAPI, openId: 'coros-user', expiresAt: 1000, dateCreated: 500 });
            mockToken.expired.mockReturnValue(true);
            const deferred = new Error('capacity-deferred');
            await expect(getTokenData(mockDoc, ServiceNames.COROSAPI, false, {
                beforeRefreshRequest: async () => { throw deferred; },
            })).rejects.toBe(deferred);
            expect(mockToken.refresh).not.toHaveBeenCalled();
            expect(handleTerminalServiceAuthFailure).not.toHaveBeenCalled();
        });

        it('routes COROS invalid-authorization refresh results through reconnect handling', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'old-coros',
                refreshToken: 'old-coros-refresh',
                serviceName: ServiceNames.COROSAPI,
                openId: 'coros-user',
                expiresAt: 1000,
                dateCreated: 500,
                dateRefreshed: 750,
            });
            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({
                token: {
                    result: '5006',
                },
            });

            await expect(getTokenData(mockDoc, ServiceNames.COROSAPI, false))
                .rejects.toBeInstanceOf(TerminalServiceAuthError);
            expect(handleTerminalServiceAuthFailure).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: 'user-123',
                    ref: mockDoc.ref,
                    data: expect.any(Function),
                }),
                ServiceNames.COROSAPI,
                expect.objectContaining({ openId: 'coros-user' }),
                expect.objectContaining({
                    statusCode: 401,
                    providerErrorCode: '5006',
                    isTerminalAuthFailure: true,
                }),
                expect.objectContaining({ name: 'COROSTokenRefreshRejectedError' }),
            );
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
            expect(vi.mocked(handleTerminalServiceAuthFailure).mock.calls[0][0].data())
                .toEqual(expect.objectContaining({ tokenRefreshLeaseOwner: 'refresh-lease' }));
        });

        it('does not mark other COROS refresh rejections as terminal', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'old-coros',
                refreshToken: 'old-coros-refresh',
                serviceName: ServiceNames.COROSAPI,
                openId: 'coros-user',
                expiresAt: 1000,
                dateCreated: 500,
                dateRefreshed: 750,
            });
            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({
                token: {
                    result: '5001',
                    message: 'Parameter error',
                },
            });

            await expect(getTokenData(mockDoc, ServiceNames.COROSAPI, false))
                .rejects.toMatchObject({ name: 'COROSTokenRefreshRejectedError' });
            expect(handleTerminalServiceAuthFailure).not.toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
        });

        it('should persist Wahoo rotating tokens with the exact provider expiry and stable user ID', async () => {
            mockDoc.data.mockReturnValue({
                accessToken: 'old-wahoo',
                refreshToken: 'old-wahoo-refresh',
                serviceName: ServiceNames.WahooAPI,
                wahooUserID: 'wahoo-user',
                expiresAt: 1000,
                dateCreated: 500,
                dateRefreshed: 500,
            });
            const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({
                token: {
                    access_token: 'new-wahoo',
                    refresh_token: 'new-wahoo-refresh',
                    expires_at: expiresAt,
                    token_type: 'Bearer',
                    scope: 'user_read workouts_read offline_data',
                },
            });

            const result: any = await getTokenData(mockDoc, ServiceNames.WahooAPI, false);

            expect(result).toEqual(expect.objectContaining({
                accessToken: 'new-wahoo',
                refreshToken: 'new-wahoo-refresh',
                expiresAt: expiresAt.getTime(),
                wahooUserID: 'wahoo-user',
            }));
            expect(mockDoc.ref.update).toHaveBeenCalledWith(expect.objectContaining({ expiresAt: expiresAt.getTime() }));
            expect(hoisted.persistTokenRefresh).toHaveBeenCalledWith(
                mockDoc.ref,
                'refresh-lease',
                expect.any(Object),
                expect.objectContaining({
                    accessToken: 'new-wahoo',
                    refreshToken: 'new-wahoo-refresh',
                }),
                expect.objectContaining({
                    companionWrites: [expect.objectContaining({
                        ref: expect.objectContaining({
                            path: `users/firebase-user-123/meta/${ServiceNames.WahooAPI}`,
                        }),
                        data: expect.objectContaining({
                            wahooRefreshFailureCount: expect.anything(),
                            wahooRefreshRetryAt: expect.anything(),
                        }),
                    })],
                }),
            );
        });

        it('should delegate 401 Boom errors to the terminal auth lifecycle', async () => {
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('Unauthorized');
            error.output = { statusCode: 401 };
            mockToken.refresh.mockRejectedValue(error);

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toBeInstanceOf(TerminalServiceAuthError);

            expect(handleTerminalServiceAuthFailure).toHaveBeenCalled();
        });

        it('should delegate standard 401 errors to the terminal auth lifecycle', async () => {
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('Unauthorized');
            error.statusCode = 401;
            mockToken.refresh.mockRejectedValue(error);

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toBeInstanceOf(TerminalServiceAuthError);

            expect(handleTerminalServiceAuthFailure).toHaveBeenCalled();
        });

        it('passes opaque telemetry through terminal Suunto refresh handling', async () => {
            mockDoc.id = 'raw-provider-account-id';
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('sensitive provider response');
            error.statusCode = 401;
            mockToken.refresh.mockRejectedValue(error);

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false, {
                opaqueTelemetry: true,
            })).rejects.toBeInstanceOf(TerminalServiceAuthError);

            expect(handleTerminalServiceAuthFailure).toHaveBeenCalledWith(
                expect.any(Object),
                ServiceNames.SuuntoApp,
                expect.any(Object),
                expect.any(Object),
                error,
                { opaqueTelemetry: true },
            );

            const serializedLogs = JSON.stringify([
                ...hoisted.logger.info.mock.calls,
                ...hoisted.logger.warn.mock.calls,
                ...hoisted.logger.error.mock.calls,
            ]);

            expect(serializedLogs).not.toContain('raw-provider-account-id');
            expect(serializedLogs).not.toContain('sensitive provider response');
        });

        it('should treat Suunto 400 invalid_grant refresh errors as retryable while preserving the token', async () => {
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('invalid_grant');
            error.statusCode = 400;
            mockToken.refresh.mockRejectedValue(error);

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toThrow('invalid_grant');

            expect(handleTerminalServiceAuthFailure).not.toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
            expect(mockDoc.ref.delete).not.toHaveBeenCalled();
            expect(hoisted.logger.error).not.toHaveBeenCalled();
            expect(hoisted.logger.warn).toHaveBeenCalledWith(
                '[ServiceAuth] Provider token refresh rejected with a known non-terminal error.',
                {
                    serviceName: ServiceNames.SuuntoApp,
                    phase: 'token_refresh',
                    providerStatus: 400,
                    providerErrorCode: 'invalid_grant',
                    terminal: false,
                    outcome: 'retry',
                },
            );
        });

        it('should delegate non-Suunto invalid_grant errors to the terminal auth lifecycle', async () => {
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('invalid_grant');
            error.statusCode = 400;
            mockToken.refresh.mockRejectedValue(error);

            await expect(getTokenData(mockDoc, ServiceNames.GarminAPI, false))
                .rejects.toMatchObject({
                    name: 'TerminalServiceAuthError',
                    dlqContext: 'INVALID_GRANT',
                });

            expect(handleTerminalServiceAuthFailure).toHaveBeenCalled();
        });

        it('should retry once with a newer stored snapshot when terminal auth cleanup reports the token was superseded', async () => {
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('Unauthorized');
            error.statusCode = 401;

            const replacementDoc = {
                id: 'user-123',
                exists: true,
                data: vi.fn().mockReturnValue({
                    accessToken: 'replacement-access',
                    refreshToken: 'replacement-refresh',
                    expiresAt: Date.now() + 3600000,
                    serviceName: ServiceNames.SuuntoApp,
                    userName: 'suunto-user',
                    dateCreated: 1000,
                    dateRefreshed: 2000,
                }),
                ref: {
                    update: vi.fn(() => Promise.resolve()),
                    delete: vi.fn(() => Promise.resolve()),
                    parent: { parent: { id: 'firebase-user-123' } },
                },
            };

            (replacementDoc.ref as any).__snapshot = replacementDoc;

            mockToken.refresh
                .mockRejectedValueOnce(error)
                .mockResolvedValueOnce({
                    token: {
                        access_token: 'recovered-access',
                        refresh_token: 'recovered-refresh',
                        expires_at: new Date(Date.now() + 3600000),
                        user: 'suunto-user',
                        token_type: 'Bearer',
                        scope: 'workout',
                    },
                });
            (handleTerminalServiceAuthFailure as any).mockResolvedValueOnce({
                kind: 'retry_with_latest_snapshot',
                latestSnapshot: replacementDoc,
            });

            const result = await getTokenData(mockDoc, ServiceNames.SuuntoApp, false);

            expect(handleTerminalServiceAuthFailure).toHaveBeenCalledTimes(1);
            expect(mockToken.refresh).toHaveBeenCalledTimes(2);
            expect(result.accessToken).toBe('recovered-access');
            expect(replacementDoc.ref.update).toHaveBeenCalled();
        });

        it('should keep Suunto nested invalid_grant provider payloads retryable', async () => {
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('Response Error: 400 Bad Request');
            error.statusCode = 400;
            error.data = {
                payload: {
                    error: 'invalid_grant',
                    error_description: 'Invalid refresh credential: secret-refresh-value',
                },
            };
            mockToken.refresh.mockRejectedValue(error);

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toThrow('Response Error: 400 Bad Request');

            expect(handleTerminalServiceAuthFailure).not.toHaveBeenCalled();
            expect(mockDoc.ref.update).not.toHaveBeenCalled();
            expect(mockDoc.ref.delete).not.toHaveBeenCalled();
            expect(hoisted.logger.error).not.toHaveBeenCalled();
            expect(JSON.stringify(hoisted.logger.warn.mock.calls)).not.toContain('secret-refresh-value');
        });

        it('should detect non-Suunto invalid_grant from nested provider payloads as terminal', async () => {
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('Response Error: 400 Bad Request');
            error.statusCode = 400;
            error.data = {
                payload: {
                    error: 'invalid_grant',
                    error_description: 'User no longer active/connected with the partner',
                },
            };
            mockToken.refresh.mockRejectedValue(error);

            await expect(getTokenData(mockDoc, ServiceNames.GarminAPI, false))
                .rejects.toMatchObject({
                    name: 'TerminalServiceAuthError',
                    providerErrorCode: 'invalid_grant',
                    providerErrorMessage: 'User no longer active/connected with the partner',
                    dlqContext: 'INVALID_GRANT',
                });

            expect(handleTerminalServiceAuthFailure).toHaveBeenCalled();
        });

        it('should NOT trigger terminal cleanup on generic 500 error', async () => {
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('Server Error');
            error.statusCode = 500;
            mockToken.refresh.mockRejectedValue(error);

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toThrow('Server Error');

            expect(mockDoc.ref.delete).not.toHaveBeenCalled();
            expect(handleTerminalServiceAuthFailure).not.toHaveBeenCalled();
        });

        it('should NOT trigger terminal cleanup on 406 JSON compatibility errors', async () => {
            mockToken.expired.mockReturnValue(true);
            const error: any = new Error('The content-type is not JSON compatible');
            error.statusCode = 406;
            mockToken.refresh.mockRejectedValue(error);

            await expect(getTokenData(mockDoc, ServiceNames.SuuntoApp, false))
                .rejects.toThrow('The content-type is not JSON compatible');

            expect(mockDoc.ref.delete).not.toHaveBeenCalled();
            expect(handleTerminalServiceAuthFailure).not.toHaveBeenCalled();
        });
    });

    describe('refreshTokens', () => {
        it('should process all docs in snapshot', async () => {
            const mockQuerySnapshot = {
                size: 2,
                docs: [mockDoc, { ...mockDoc, id: 'user-456' }],
            };

            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({
                token: { access_token: 'new', expires_at: new Date() },
            });

            await refreshTokens(mockQuerySnapshot as any, ServiceNames.SuuntoApp);

            expect(mockToken.refresh).toHaveBeenCalledTimes(2);
        });

        it('should process the provided snapshot without Suunto-specific serviceName exceptions', async () => {
            const mixedDocs = [
                {
                    id: 'suunto-doc',
                    data: () => ({ serviceName: ServiceNames.SuuntoApp, accessToken: 'a', refreshToken: 'b', expiresAt: Date.now() - 1 }),
                    ref: { update: vi.fn(), parent: { parent: { id: 'user-a' } } },
                },
                {
                    id: 'other-doc',
                    data: () => ({ serviceName: 'OtherService', accessToken: 'a', refreshToken: 'b', expiresAt: Date.now() - 1 }),
                    ref: { update: vi.fn(), parent: { parent: { id: 'user-b' } } },
                },
            ];

            const mockQuerySnapshot = {
                size: 2,
                docs: mixedDocs,
            };

            mockToken.expired.mockReturnValue(true);
            mockToken.refresh.mockResolvedValue({
                token: { access_token: 'new', refresh_token: 'next', expires_at: new Date(), user: 'u', token_type: 'Bearer', scope: 'workout' },
            });

            await refreshTokens(mockQuerySnapshot as any, ServiceNames.SuuntoApp);

            expect(getServiceAdapter).toHaveBeenCalledTimes(2);
        });
    });
});
