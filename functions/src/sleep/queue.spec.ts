import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResponseBodyTooLargeError, type ResponseMetadata } from '../request-helper';
import type * as admin from 'firebase-admin';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER, QueueResult } from '../queue-utils';
import { SleepSyncQueueItemInterface } from '../queue/queue-item.interface';
import { buildHealthBackfillJobs } from '../scripts/health-backfill-plan';
import { getTokenCredentialSnapshot } from '../token-refresh-coordinator';
import { PROVIDER_MAX_RETRY_COUNT } from '../shared/queue-config';
import { notifyMorningCheckInAfterPersistence } from '../web-push/morning-check-in-admission';

vi.mock('../web-push/morning-check-in-admission', () => ({ notifyMorningCheckInAfterPersistence: vi.fn().mockResolvedValue(undefined) }));

const hoisted = vi.hoisted(() => ({
    docGet: vi.fn(),
    docSet: vi.fn(),
    transactionCreate: vi.fn(),
    docUpdate: vi.fn(),
    docIdValues: [] as string[],
    batchSet: vi.fn(),
    batchDelete: vi.fn(),
    batchCommit: vi.fn(),
    disabledProviders: ['GarminAPI', 'COROSAPI'] as string[],
    allowedUserIDs: ['test-user-uid'] as string[],
    tokenRootWhere: vi.fn(),
    tokenRootLimit: vi.fn(),
    tokenRootGet: vi.fn(),
    collectionGroupWhere: vi.fn(),
    collectionGroupLimit: vi.fn(),
    collectionGroupGet: vi.fn(),
    getTokenData: vi.fn(),
    requestGet: vi.fn(),
    markSleepSyncError: vi.fn(),
    updateSleepSyncState: vi.fn(),
    upsertSleepSessions: vi.fn(),
    buildSleepSessionDocumentId: vi.fn(),
    replaceHealthSourceRecord: vi.fn(),
    replaceHealthSourceRecords: vi.fn(),
    isHealthSourceRecordBatchSplittableError: vi.fn(() => false),
    updateHealthSyncState: vi.fn(),
    enqueueSleepSyncTask: vi.fn(),
    enqueueGarminHealthBackfillTask: vi.fn(),
    markQueueItemDispatchedIfUserActive: vi.fn(),
    shouldSkipQueueWorkForDeletedUser: vi.fn(),
    getUserDeletionGuardState: vi.fn(),
    getUserDeletionGuardStateInTransaction: vi.fn(),
    markQueueItemDeletedForUserCleanup: vi.fn(),
    transactionUpdate: vi.fn((ref: { update?: (data: unknown) => Promise<void> }, data: unknown) => ref.update?.(data)),
    runTransaction: vi.fn(),
    recursiveDelete: vi.fn(),
    getActiveCOROSTokenSnapshot: vi.fn(),
    checkCOROSBindingStateForUser: vi.fn(),
    getServiceConnectionMeta: vi.fn(),
    loggerWarn: vi.fn(),
    loggerError: vi.fn(),
    loggerInfo: vi.fn(),
    claimSleepQueueRevision: vi.fn(),
    releaseSleepQueueRevision: vi.fn(),
    captureSuuntoHealthWriteLifecycleGuards: vi.fn(),
    processSuuntoHealthQueueItem: vi.fn(),
    getSuuntoHealthFailureTelemetry: vi.fn(() => null),
    captureActiveSuuntoWebhookWriteLifecycleGuards: vi.fn(),
    captureCurrentSuuntoWebhookWriteLifecycleGuards: vi.fn(),
    ensureSuuntoWebhookAccountBindingForProviderVerifiedToken: vi.fn(),
    areSuuntoWebhookWriteLifecycleGuardsContinuous: vi.fn(),
    getSuuntoWebhookWriteLifecycleAuthorityDigest: vi.fn(),
    captureActiveGarminHealthWriteLifecycleGuards: vi.fn(),
    processGarminHealthQueueItem: vi.fn(),
}));

vi.mock('firebase-functions/logger', () => ({
    info: hoisted.loggerInfo,
    warn: hoisted.loggerWarn,
    error: hoisted.loggerError,
}));

vi.mock('firebase-admin/firestore', () => ({
    FieldValue: {
        delete: vi.fn(() => 'DELETE_SENTINEL'),
    },
    Timestamp: {
        fromDate: (date: Date) => ({ date }),
    },
}));

vi.mock('firebase-admin', () => {
    const tokenRootQuery: Record<string, unknown> = {
        where: hoisted.tokenRootWhere,
        limit: hoisted.tokenRootLimit,
        get: hoisted.tokenRootGet,
        select: vi.fn(() => tokenRootQuery),
        doc: vi.fn((id: string) => ({ id, __mockType: 'nested-document' })),
    };
    hoisted.tokenRootWhere.mockReturnValue(tokenRootQuery);
    hoisted.tokenRootLimit.mockReturnValue(tokenRootQuery);

    const collectionGroupQuery: Record<string, unknown> = {
        where: hoisted.collectionGroupWhere,
        limit: hoisted.collectionGroupLimit,
        get: hoisted.collectionGroupGet,
    };
    hoisted.collectionGroupWhere.mockReturnValue(collectionGroupQuery);
    hoisted.collectionGroupLimit.mockReturnValue(collectionGroupQuery);

    hoisted.runTransaction.mockImplementation(async (runner: (transaction: {
        get: (ref: { get?: () => Promise<unknown> }) => Promise<unknown>;
        set: typeof hoisted.batchSet;
        delete: typeof hoisted.batchDelete;
        update: typeof hoisted.transactionUpdate;
    }) => unknown) => runner({
        get: async (ref) => (
            typeof ref.get === 'function'
                ? ref.get()
                : {
                    exists: true,
                    data: () => ({
                        processed: false,
                        dateCreated: 1_700_000_000_000,
                        authorizationSource: 'oauth_callback',
                    }),
                }
        ),
        set: ((ref: { parent?: { id?: string }; set?: (...args: unknown[]) => unknown }, data: unknown, options?: unknown) => {
            if (ref.parent?.id === 'sleepSyncQueue' && typeof ref.set === 'function') {
                return ref.set(data, options);
            }
            return options === undefined
                ? hoisted.batchSet(ref, data)
                : hoisted.batchSet(ref, data, options);
        }) as typeof hoisted.batchSet,
        delete: hoisted.batchDelete,
        update: hoisted.transactionUpdate,
    }));

    const firestoreFn = vi.fn(() => ({
        collection: vi.fn((name: string) => ({
            id: name,
            doc: vi.fn((id: string) => {
                hoisted.docIdValues.push(id);
                return {
                    id,
                    parent: { id: name },
                    get: hoisted.docGet,
                    set: hoisted.docSet,
                    update: hoisted.docUpdate,
                    collection: vi.fn(() => tokenRootQuery),
                };
            }),
        })),
        collectionGroup: vi.fn(() => collectionGroupQuery),
        batch: vi.fn(() => ({
            set: hoisted.batchSet,
            delete: hoisted.batchDelete,
            commit: hoisted.batchCommit,
        })),
        runTransaction: hoisted.runTransaction,
        recursiveDelete: hoisted.recursiveDelete,
    }));
    Object.assign(firestoreFn, {
        FieldValue: {
            delete: vi.fn(() => 'DELETE_SENTINEL'),
        },
        Timestamp: {
            fromDate: (date: Date) => ({ date }),
        },
    });
    return {
        firestore: firestoreFn,
    };
});

vi.mock('./provider-flags', () => ({
    SLEEP_SYNC_DISABLED_PROVIDERS: hoisted.disabledProviders,
    SLEEP_SYNC_ALLOWED_USER_IDS: hoisted.allowedUserIDs,
    isSleepProviderEnabled: vi.fn((provider: string) => !hoisted.disabledProviders.includes(provider)),
    isSleepSyncUserAllowed: vi.fn((userID: string | null | undefined) => (
        hoisted.allowedUserIDs.length === 0
        || (typeof userID === 'string' && hoisted.allowedUserIDs.includes(userID))
    )),
}));

vi.mock('./writer', () => ({
    buildSleepSessionDocumentId: hoisted.buildSleepSessionDocumentId,
    markSleepSyncError: hoisted.markSleepSyncError,
    updateSleepSyncState: hoisted.updateSleepSyncState,
    upsertSleepSessions: hoisted.upsertSleepSessions,
}));

vi.mock('../health/writer', () => ({
    HEALTH_SOURCE_RECORD_TRANSACTION_BATCH_SIZE: 8,
    isHealthSourceRecordBatchSplittableError: hoisted.isHealthSourceRecordBatchSplittableError,
    replaceHealthSourceRecord: hoisted.replaceHealthSourceRecord,
    replaceHealthSourceRecords: hoisted.replaceHealthSourceRecords,
    updateHealthSyncState: hoisted.updateHealthSyncState,
}));

vi.mock('../tokens', () => {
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
            const errorHint = `${providerErrorCode || ''} ${providerErrorMessage || ''}`.toLowerCase();
            this.dlqContext = errorHint.includes('invalid_grant')
                ? 'INVALID_GRANT'
                : 'AUTH_RECONNECT_REQUIRED';
        }
    }

    class MockTokenRefreshSkippedForDeletedUserError extends Error {
        readonly name = 'TokenRefreshSkippedForDeletedUserError';

        constructor(
            public readonly firebaseUserID = 'test-user-uid',
            public readonly serviceName = ServiceNames.SuuntoApp,
            public readonly tokenDocumentID = 'token-1',
            public readonly phase = 'before_refresh',
        ) {
            super(`Skipping ${serviceName} token refresh for ${tokenDocumentID}`);
        }
    }

    return {
        getTokenData: hoisted.getTokenData,
        TerminalServiceAuthError: MockTerminalServiceAuthError,
        TokenRefreshSupersededError: class extends Error {
            readonly name = 'TokenRefreshSupersededError';
        },
        TokenRefreshSkippedForDeletedUserError: MockTokenRefreshSkippedForDeletedUserError,
    };
});

vi.mock('../request-helper', async importOriginal => ({
    ...await importOriginal<typeof import('../request-helper')>(),
    get: hoisted.requestGet,
}));

vi.mock('../utils', async () => {
    const actual = await vi.importActual<typeof import('../utils')>('../utils');
    return {
        ...actual,
        enqueueSleepSyncTask: hoisted.enqueueSleepSyncTask,
        enqueueGarminHealthBackfillTask: hoisted.enqueueGarminHealthBackfillTask,
    };
});

vi.mock('../queue/user-deletion-skip', () => ({
    shouldSkipQueueWorkForDeletedUser: hoisted.shouldSkipQueueWorkForDeletedUser,
}));

vi.mock('../queue/dispatch-marker', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../queue/dispatch-marker')>()),
    markQueueItemDispatchedIfUserActive: hoisted.markQueueItemDispatchedIfUserActive,
}));

vi.mock('../shared/user-deletion-guard', () => ({
    getUserDeletionGuardState: hoisted.getUserDeletionGuardState,
    getUserDeletionGuardStateInTransaction: hoisted.getUserDeletionGuardStateInTransaction,
    UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
        readonly name = 'UserDeletionGuardReadError';
        readonly code = 'unavailable';
        readonly statusCode = 503;

        constructor(
            public readonly uid: string,
            public readonly phase: string,
            public readonly originalError: unknown,
        ) {
            super(`Could not read deletion guard for user ${uid} during ${phase}.`);
        }
    },
}));

vi.mock('../queue/cleanup-tombstone', () => ({
    markQueueItemDeletedForUserCleanup: hoisted.markQueueItemDeletedForUserCleanup,
    getQueueCleanupTombstoneDocumentRef: vi.fn(() => ({
        get: vi.fn().mockResolvedValue({ exists: false, data: () => undefined }),
    })),
    QUEUE_CLEANUP_TOMBSTONE_REASONS: {
        UserDeletionGuard: 'user_deletion_guard',
    },
}));

vi.mock('./queue-revision', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./queue-revision')>()),
    claimSleepQueueRevision: hoisted.claimSleepQueueRevision,
    releaseSleepQueueRevision: hoisted.releaseSleepQueueRevision,
}));

vi.mock('../coros/account', async importOriginal => ({
    ...(await importOriginal<typeof import('../coros/account')>()),
    getActiveCOROSTokenSnapshot: (...args: unknown[]) => hoisted.getActiveCOROSTokenSnapshot(...args),
}));

vi.mock('../coros/binding-state', () => ({ checkCOROSBindingStateForUser: hoisted.checkCOROSBindingStateForUser }));

vi.mock('../service-connection-meta', () => ({
    getServiceConnectionMeta: (...args: unknown[]) => hoisted.getServiceConnectionMeta(...args),
}));

vi.mock('../suunto/health-sync', () => ({
    captureSuuntoHealthWriteLifecycleGuards: hoisted.captureSuuntoHealthWriteLifecycleGuards,
    processSuuntoHealthQueueItem: hoisted.processSuuntoHealthQueueItem,
    getSuuntoHealthFailureTelemetry: hoisted.getSuuntoHealthFailureTelemetry,
    sanitizeSuuntoHealthErrorForTelemetry: vi.fn(() => new Error('Suunto Health processing failed.')),
    suuntoCredentialFromSnapshot: vi.fn(() => ({
        accessToken: 'suunto-access-token',
        refreshToken: 'suunto-refresh-token',
        expiresAt: 2_000,
        dateCreated: 1_000,
        dateRefreshed: 1_000,
        credentialGeneration: 'suunto-credential-generation-1',
    })),
}));

vi.mock('../suunto/health-webhook-binding-lifecycle', () => ({
    captureActiveSuuntoWebhookWriteLifecycleGuards:
        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards,
    captureCurrentSuuntoWebhookWriteLifecycleGuards:
        hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards,
    ensureSuuntoWebhookAccountBindingForProviderVerifiedToken:
        hoisted.ensureSuuntoWebhookAccountBindingForProviderVerifiedToken,
    areSuuntoWebhookWriteLifecycleGuardsContinuous:
        hoisted.areSuuntoWebhookWriteLifecycleGuardsContinuous,
    getSuuntoWebhookWriteLifecycleAuthorityDigest:
        hoisted.getSuuntoWebhookWriteLifecycleAuthorityDigest,
}));

vi.mock('../garmin/health-flags', () => ({
    isGarminHealthSyncEnabled: vi.fn(() => true),
}));

vi.mock('../garmin/health-lifecycle', () => ({
    captureActiveGarminHealthWriteLifecycleGuards:
        hoisted.captureActiveGarminHealthWriteLifecycleGuards,
    GarminHealthAccountValidationError: class GarminHealthAccountValidationError extends Error {
        readonly name = 'GarminHealthAccountValidationError';
        readonly code = 'garmin_health_account_invalid';
    },
}));

vi.mock('../garmin/health-sync', async importOriginal => ({
    ...(await importOriginal<typeof import('../garmin/health-sync')>()),
    processGarminHealthQueueItem: hoisted.processGarminHealthQueueItem,
    sanitizeGarminHealthErrorForTelemetry: vi.fn(() => new Error('Garmin Health callback request failed.')),
    GarminHealthPermissionError: class GarminHealthPermissionError extends Error {
        readonly name = 'GarminHealthPermissionError';
        readonly code = 'garmin_health_permission_missing';

        constructor(public readonly userID: string) {
            super('Garmin Health permission is unavailable for this summary family.');
        }
    },
}));

import {
    addSleepSyncQueueItem,
    getMalformedSleepQueueItemReason,
    GARMIN_HEALTH_CONTINUATION_BUDGET_MS,
    GARMIN_HEALTH_WRITE_BATCH_SIZE,
    processSleepSyncQueueItem,
    resolveGarminPingFirebaseUserIDs,
} from './queue';
import { GarminHealthPermissionError, GarminHealthRequestError } from '../garmin/health-sync';
import { GarminHealthValidationError, mapGarminHealthSummaries } from '../garmin/health';
import { TerminalServiceAuthError, TokenRefreshSkippedForDeletedUserError } from '../tokens';
import { ProviderQueueUserDeletedOrDeletingError, ProviderQueueUserNotConnectedError } from '../queue/provider-queue-errors';

const SUUNTO_WEBHOOK_AUTHORITY_DIGEST = 'a'.repeat(64);

describe('sleep queue', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.docIdValues.length = 0;
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI', 'COROSAPI');
        hoisted.allowedUserIDs.splice(0, hoisted.allowedUserIDs.length, 'test-user-uid');
        hoisted.docGet.mockResolvedValue({ exists: false, data: () => undefined });
        hoisted.docSet.mockResolvedValue(undefined);
        hoisted.transactionCreate.mockReset();
        hoisted.batchCommit.mockResolvedValue(undefined);
        hoisted.tokenRootGet.mockResolvedValue({ docs: [], empty: true });
        hoisted.collectionGroupGet.mockResolvedValue({ docs: [], empty: true });
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'garmin-access-token',
            permissions: ['HEALTH_EXPORT'],
        });
        hoisted.requestGet.mockResolvedValue({ sleeps: [] });
        hoisted.checkCOROSBindingStateForUser.mockReset().mockResolvedValue({ status: 'stale', bound: null });
        hoisted.markSleepSyncError.mockResolvedValue(true);
        hoisted.updateSleepSyncState.mockResolvedValue(true);
        hoisted.upsertSleepSessions.mockResolvedValue({ written: 0, skipped: 0 });
        hoisted.buildSleepSessionDocumentId.mockResolvedValue('b'.repeat(64));
        hoisted.replaceHealthSourceRecord.mockResolvedValue({
            status: 'written',
            sourceRecordId: 'health-record-id',
            sourceRecord: null,
            chunksWritten: 0,
            chunksDeleted: 0,
        });
        hoisted.replaceHealthSourceRecords.mockImplementation(async (
            _userID: string,
            values: readonly unknown[],
        ) => values.map((_, index) => ({
            status: 'written',
            sourceRecordId: `health-record-id-${index}`,
            sourceRecord: null,
            chunksWritten: 0,
            chunksDeleted: 0,
        })));
        hoisted.isHealthSourceRecordBatchSplittableError.mockReset().mockReturnValue(false);
        hoisted.updateHealthSyncState.mockResolvedValue(true);
        hoisted.claimSleepQueueRevision.mockResolvedValue('claimed');
        hoisted.releaseSleepQueueRevision.mockResolvedValue(undefined);
        hoisted.enqueueSleepSyncTask.mockResolvedValue(true);
        hoisted.enqueueGarminHealthBackfillTask.mockResolvedValue(true);
        hoisted.shouldSkipQueueWorkForDeletedUser.mockResolvedValue(false);
        hoisted.getUserDeletionGuardState.mockReset().mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.getUserDeletionGuardStateInTransaction.mockReset().mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.markQueueItemDeletedForUserCleanup.mockReset().mockResolvedValue(true);
        hoisted.markQueueItemDispatchedIfUserActive.mockReset().mockImplementation(async (params: {
            queueItemDocument: { update: (data: unknown) => Promise<void> };
            dispatchedAtMs: number;
        }) => {
            await params.queueItemDocument.update({
                dispatchedToCloudTask: params.dispatchedAtMs,
            });

            return 'marked';
        });
        hoisted.transactionUpdate.mockClear();
        hoisted.getActiveCOROSTokenSnapshot.mockRejectedValue(Object.assign(new Error('No active COROS token'), {
            code: 'unauthenticated',
        }));
        hoisted.getServiceConnectionMeta.mockResolvedValue({
            providerUserId: 'coros-user-1',
            connectionState: 'connected',
            connectionStateGeneration: 'coros-generation-1',
        });
        hoisted.runTransaction.mockClear();
        hoisted.recursiveDelete.mockResolvedValue(undefined);
        hoisted.captureSuuntoHealthWriteLifecycleGuards.mockResolvedValue({
            requiredExistingDocumentRef: { path: 'suunto-token' },
            requiredExistingTokenCredential: { accessToken: 'suunto-access-token' },
            requiredDocumentFieldValues: { expectedFields: { connectionStateGeneration: 'suunto-generation-1' } },
            additionalRequiredDocumentFieldValues: [],
        });
        hoisted.processSuuntoHealthQueueItem.mockResolvedValue({
            healthResults: [],
            lifecycleGuards: {
                requiredExistingDocumentRef: { path: 'suunto-token' },
                requiredExistingTokenCredential: { accessToken: 'suunto-access-token' },
                requiredDocumentFieldValues: { expectedFields: { connectionStateGeneration: 'suunto-generation-1' } },
                additionalRequiredDocumentFieldValues: [],
            },
        });

        const suuntoAuthorityGuards = {
            requiredExistingDocumentRef: { path: 'suunto-token' },
            requiredExistingTokenCredential: { accessToken: 'suunto-access-token' },
            requiredDocumentFieldValues: {
                documentRef: { path: 'suunto-binding' },
                expectedFields: { authorizationSource: 'oauth_callback' },
            },
            additionalRequiredDocumentFieldValues: [],
        };

        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards
            .mockResolvedValue(suuntoAuthorityGuards);
        hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards
            .mockResolvedValue(suuntoAuthorityGuards);
        hoisted.getSuuntoWebhookWriteLifecycleAuthorityDigest.mockReturnValue('a'.repeat(64));
        hoisted.ensureSuuntoWebhookAccountBindingForProviderVerifiedToken.mockResolvedValue('current');
        hoisted.areSuuntoWebhookWriteLifecycleGuardsContinuous.mockReturnValue(true);

        const garminHealthGuards = {
            requiredExistingDocumentRef: { path: 'garmin-token' },
            requiredExistingTokenCredential: {
                accessToken: 'garmin-access-token',
                credentialGeneration: 'garmin-token-generation-1',
            },
            requiredDocumentFieldValues: {
                documentRef: { path: 'garmin-meta' },
                expectedFields: {
                    connectionState: 'connected',
                    connectionStateGeneration: 'garmin-connection-generation-1',
                },
            },
            additionalRequiredDocumentFieldValues: [{
                documentRef: { path: 'garmin-root' },
                expectedFields: {
                    activeOAuthCredentialGeneration: 'garmin-root-generation-1',
                },
            }],
            providerUserId: 'garmin-user-1',
            providerIdentityPinned: true,
            tokenCredentialGeneration: 'garmin-token-generation-1',
            rootOAuthCredentialGeneration: 'garmin-root-generation-1',
            connectionStateGeneration: 'garmin-connection-generation-1',
        };

        hoisted.captureActiveGarminHealthWriteLifecycleGuards
            .mockResolvedValue(garminHealthGuards);
        hoisted.processGarminHealthQueueItem.mockResolvedValue({
            healthResults: [],
            lifecycleGuards: garminHealthGuards,
            continuation: {
                payloadDigest: 'c'.repeat(64),
                receivedAtMs: 1_777_424_460_000,
                startIndex: 0,
                recordsWritten: 0,
                recordsUnchanged: 0,
                recordsStale: 0,
            },
        });
    });

    it('uses deterministic queue ids for duplicated webhook or poll payloads', async () => {
        const input = {
            type: 'suunto_webhook' as const,
            morningCheckInOrigin: 'live' as const,
            provider: 'SuuntoApp' as const,
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            payload: { samples: [{ SleepId: 123 }] },
            dedupeKey: 'suunto-user-1:123',
        };

        await addSleepSyncQueueItem(input);
        await addSleepSyncQueueItem(input);

        expect(hoisted.docIdValues).toHaveLength(2);
        expect(hoisted.docIdValues[0]).toBe(hoisted.docIdValues[1]);
        expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
            id: hoisted.docIdValues[0],
            processed: false,
            retryCount: 0,
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            providerUserId: 'suunto-user-1',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            morningCheckInOrigin: 'live',
            payload: { samples: [{ SleepId: 123 }] },
        }), { merge: false });
        expect(hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards)
            .toHaveBeenCalledWith(
                expect.anything(),
                'test-user-uid',
                'suunto-user-1',
                expect.any(Number),
            );
    });

    it('does not label an explicit sleep history job as live notification work', async () => {
        await addSleepSyncQueueItem({ type: 'suunto_webhook', provider: 'SuuntoApp', userID: 'test-user-uid',
            morningCheckInOrigin: 'live',
            providerUserId: 'suunto-user-1', payload: { samples: [{ SleepId: 123 }] },
            connectionHistoryRunId: 'history-run', dedupeKey: 'history-sleep' });
        expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({ connectionHistoryRunId: 'history-run' }), { merge: false });
        expect(hoisted.docSet.mock.calls.at(-1)?.[0].morningCheckInOrigin).toBeUndefined();
    });

    it('leaves unmarked administrative or legacy sleep jobs silent even when their type matches live polling', async () => {
        await addSleepSyncQueueItem({ type: 'suunto_poll', provider: 'SuuntoApp', userID: 'test-user-uid',
            providerUserId: 'suunto-user-1', rangeStartMs: 1000, rangeEndMs: 2000, dedupeKey: 'admin-recovery' });
        expect(hoisted.docSet).toHaveBeenCalled();
        expect(hoisted.docSet.mock.calls.at(-1)?.[0].morningCheckInOrigin).toBeUndefined();
    });

    it.each([false, true])('preserves an existing admin polling job transactionally (processed=%s)', async processed => {
        hoisted.docGet.mockResolvedValueOnce({
            exists: true,
            data: () => ({ processed, retryCount: 4, queueRevision: 'original', dateCreated: 123 }),
        });
        await addSleepSyncQueueItem({
            type: 'suunto_health_poll', provider: 'SuuntoApp', userID: 'test-user-uid',
            providerUserId: 'suunto-user-1', rangeStartMs: 1000, rangeEndMs: 2000,
            dedupeKey: 'admin-fixed-id', preserveExisting: true, dispatchImmediately: false,
        });
        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it.each([false, true])('does not reset or accelerate a retained immediate history job (processed=%s)', async processed => {
        // The first read checks for duplicate immediate work; the transaction
        // must still preserve an undispatched retry after an earlier enqueue failure.
        hoisted.docGet.mockResolvedValue({
            exists: true,
            data: () => ({ processed, retryCount: 4, queueRevision: 'original', dateCreated: 123,
                dispatchedToCloudTask: null }),
        });
        await addSleepSyncQueueItem({
            type: 'suunto_health_poll', provider: 'SuuntoApp', userID: 'test-user-uid',
            providerUserId: 'suunto-user-1', rangeStartMs: 1000, rangeEndMs: 2000,
            connectionHistoryRunId: 'history-run',
            dedupeKey: 'history-fixed-id', preserveExisting: true, dispatchImmediately: true,
        });
        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('preserves a deterministic dead letter when its live queue row is missing', async () => {
        hoisted.docGet.mockResolvedValueOnce({ exists: false, data: () => undefined })
            .mockResolvedValueOnce({ exists: true, data: () => ({ originalCollection: 'sleepSyncQueue' }) });
        await addSleepSyncQueueItem({
            type: 'coros_poll', provider: 'COROSAPI', userID: 'test-user-uid',
            providerUserId: 'account', rangeStartMs: 1000, rangeEndMs: 2000,
            dedupeKey: 'fixed-id', preserveExisting: true,
        });
        expect(hoisted.docGet).toHaveBeenCalledTimes(2);
        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it.each([
        { corosTokenCredentialGeneration: 'credential' },
        { corosTokenCredentialGeneration: '', corosRootOAuthCredentialGeneration: null, corosConnectionStateGeneration: null },
        { corosTokenCredentialGeneration: null, corosRootOAuthCredentialGeneration: ' padded ', corosConnectionStateGeneration: null },
        { corosTokenCredentialGeneration: null, corosRootOAuthCredentialGeneration: null, corosConnectionStateGeneration: 'x'.repeat(129) },
    ])('rejects partial or malformed COROS lifecycle fences (%j)', async fields => {
        const job = buildHealthBackfillJobs('COROSAPI', 'test-user-uid', 'account', 1000, 2000, 'campaign')[0];
        expect(getMalformedSleepQueueItemReason({ ...job.input, ...fields, id: job.queueId,
            dateCreated: 1, processed: false, retryCount: 0, dispatchedToCloudTask: null }))
            .toBe('invalid COROS poll lifecycle fence');
        await expect(addSleepSyncQueueItem({ ...job.input, ...fields })).rejects.toThrow('Invalid COROS poll lifecycle fence');
        expect(hoisted.docSet).not.toHaveBeenCalled();
    });

    it.each([null, 'generation'])('accepts complete COROS lifecycle fences (%s)', value => {
        const job = buildHealthBackfillJobs('COROSAPI', 'test-user-uid', 'account', 1000, 2000, 'campaign')[0];
        expect(getMalformedSleepQueueItemReason({ ...job.input, corosTokenCredentialGeneration: value,
            corosRootOAuthCredentialGeneration: value, corosConnectionStateGeneration: value,
            id: job.queueId, dateCreated: 1, processed: false, retryCount: 0, dispatchedToCloudTask: null })).toBeNull();
    });

    it.each(['GarminAPI', 'SuuntoApp', 'COROSAPI'] as const)('accepts the admin catch-up job shape for %s', provider => {
        const jobs = buildHealthBackfillJobs(provider, 'test-user-uid', 'provider-account',
            Date.parse('2026-07-01'), Date.parse('2026-09-01'), 'campaign');

        expect(jobs.length).toBeGreaterThan(0);

        for (const job of jobs) {
            expect(getMalformedSleepQueueItemReason({
                ...job.input, id: job.queueId, dateCreated: Date.now(),
                processed: false, retryCount: 0, dispatchedToCloudTask: null,
            })).toBeNull();
        }
    });

    it('resolves Garmin Ping accounts in one bounded collection-group batch', async () => {
        const garminTokenRoot = {
            id: 'test-user-uid',
            parent: { id: 'garminAPITokens' },
        };

        hoisted.collectionGroupGet.mockResolvedValueOnce({
            docs: [{
                data: () => ({ serviceName: ServiceNames.GarminAPI, userID: 'garmin-user-1' }),
                ref: { parent: { id: 'tokens', parent: garminTokenRoot } },
            }],
        });

        const result = await resolveGarminPingFirebaseUserIDs([
            'garmin-user-1',
            'garmin-user-1',
        ]);

        expect(result).toEqual(new Map([['garmin-user-1', 'test-user-uid']]));
        expect(hoisted.collectionGroupWhere).toHaveBeenCalledTimes(1);
        expect(hoisted.collectionGroupWhere).toHaveBeenCalledWith(
            'userID',
            'in',
            ['garmin-user-1'],
        );
    });

    it('does not route ambiguous Garmin provider accounts', async () => {
        hoisted.collectionGroupGet.mockResolvedValueOnce({
            docs: ['user-a', 'user-b'].map(firebaseUserID => ({
                data: () => ({ serviceName: ServiceNames.GarminAPI, userID: 'shared-garmin-user' }),
                ref: {
                    parent: {
                        id: 'tokens',
                        parent: {
                            id: firebaseUserID,
                            parent: { id: 'garminAPITokens' },
                        },
                    },
                },
            })),
        });

        await expect(resolveGarminPingFirebaseUserIDs(['shared-garmin-user']))
            .resolves.toEqual(new Map());
    });

    it('can dispatch webhook queue items immediately after writing the queue document', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-06T05:30:00.000Z'));

        try {
            await addSleepSyncQueueItem({
                type: 'suunto_webhook',
                provider: 'SuuntoApp',
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                payload: { samples: [{ SleepId: 123 }] },
                suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
                dedupeKey: 'suunto-user-1:123',
                dispatchImmediately: true,
            });

            expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledWith(
                hoisted.docIdValues[0],
                Date.now(),
                undefined,
                {
                    queueRevision: expect.any(String),
                    queueDateCreated: Date.now(),
                },
            );
            expect(hoisted.docUpdate).toHaveBeenCalledWith({
                dispatchedToCloudTask: Date.now(),
            });
            expect(hoisted.docSet.mock.invocationCallOrder[0])
                .toBeLessThan(hoisted.enqueueSleepSyncTask.mock.invocationCallOrder[0]);
            expect(hoisted.enqueueSleepSyncTask.mock.invocationCallOrder[0])
                .toBeLessThan(hoisted.docUpdate.mock.invocationCallOrder[0]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('captures lifecycle fences and uses the dedicated task for production-wide Garmin Health backfill', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-06T05:30:00.000Z'));

        try {
            const tokenRef = {
                parent: { parent: { id: 'production-garmin-user' } },
                get: vi.fn().mockResolvedValue({
                    exists: true,
                    data: () => ({
                        serviceName: ServiceNames.GarminAPI,
                        userID: 'garmin-user-1',
                        tokenCredentialGeneration: 'garmin-token-generation-1',
                    }),
                }),
            };

            hoisted.tokenRootGet.mockResolvedValueOnce({
                docs: [{
                    ref: tokenRef,
                    exists: true,
                    data: () => ({ serviceName: ServiceNames.GarminAPI, userID: 'garmin-user-1' }),
                }],
                empty: false,
            });
            hoisted.captureActiveGarminHealthWriteLifecycleGuards.mockResolvedValueOnce({
                requiredExistingDocumentRef: tokenRef,
                requiredExistingTokenCredential: {
                    accessToken: 'garmin-access-token',
                    credentialGeneration: 'garmin-token-generation-1',
                },
                requiredDocumentFieldValues: {
                    documentRef: {
                        get: vi.fn().mockResolvedValue({
                            exists: true,
                            data: () => ({
                                connectionState: 'connected',
                                connectionStateGeneration: 'garmin-connection-generation-1',
                            }),
                        }),
                    },
                    expectedFields: {
                        connectionState: 'connected',
                        connectionStateGeneration: 'garmin-connection-generation-1',
                    },
                },
                additionalRequiredDocumentFieldValues: [{
                    documentRef: {
                        get: vi.fn().mockResolvedValue({
                            exists: true,
                            data: () => ({
                                activeOAuthCredentialGeneration: 'garmin-root-generation-1',
                            }),
                        }),
                    },
                    expectedFields: {
                        activeOAuthCredentialGeneration: 'garmin-root-generation-1',
                    },
                }],
                providerUserId: 'garmin-user-1',
                providerIdentityPinned: true,
                tokenCredentialGeneration: 'garmin-token-generation-1',
                rootOAuthCredentialGeneration: 'garmin-root-generation-1',
                connectionStateGeneration: 'garmin-connection-generation-1',
            });
            const rangeStartMs = Date.parse('2016-01-01T00:00:00.000Z');
            const rangeEndMs = Date.parse('2016-03-01T00:00:00.000Z');

            await addSleepSyncQueueItem({
                type: 'garmin_health_backfill',
                provider: 'GarminAPI',
                userID: 'production-garmin-user',
                providerUserId: 'garmin-user-1',
                rangeStartMs,
                rangeEndMs,
                healthTrigger: 'backfill',
                garminHealthBackfillSummaryIndex: 0,
                garminHealthBackfillNextStartMs: rangeStartMs,
                garminHealthBackfillWindowsCompleted: 0,
                garminHealthBackfillWindowsTotal: 10,
                dedupeKey: 'garmin-health-backfill:production-garmin-user',
                dispatchImmediately: true,
            });

            expect(hoisted.enqueueGarminHealthBackfillTask).toHaveBeenCalledWith(
                expect.any(String),
                Date.now(),
                undefined,
                {
                    queueRevision: expect.any(String),
                    queueDateCreated: Date.now(),
                },
            );
            expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
            expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
                type: 'garmin_health_backfill',
                garminHealthTokenCredentialGeneration: 'garmin-token-generation-1',
                garminHealthRootOAuthCredentialGeneration: 'garmin-root-generation-1',
                garminHealthConnectionStateGeneration: 'garmin-connection-generation-1',
            }), { merge: false });
        } finally {
            vi.useRealTimers();
        }
    });

    it('writes Suunto Health webhook queue work only while every captured lifecycle document still matches', async () => {
        const bindingRef = {
            get: vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({ userID: 'test-user-uid', tokenCredentialGeneration: 'token-generation-1' }),
            }),
        };

        await addSleepSyncQueueItem({
            type: 'suunto_health_poll',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            healthTrigger: 'webhook',
            dedupeKey: 'suunto-health-webhook:fenced',
            suuntoHealthTokenCredentialGeneration: 'token-generation-1',
            suuntoHealthRootOAuthCredentialGeneration: 'root-generation-2',
            suuntoHealthConnectionStateGeneration: 'connection-generation-1',
            requiredDocumentFieldValues: [{
                documentRef: bindingRef as unknown as admin.firestore.DocumentReference,
                expectedFields: {
                    userID: 'test-user-uid',
                    tokenCredentialGeneration: 'token-generation-1',
                },
            }],
        });

        expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
            suuntoHealthTokenCredentialGeneration: 'token-generation-1',
            suuntoHealthRootOAuthCredentialGeneration: 'root-generation-2',
            suuntoHealthConnectionStateGeneration: 'connection-generation-1',
        }), { merge: false });
    });

    it('delays a coalesced Health webhook and reuses its scheduled queue row', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-26T11:02:00.000Z'));

        try {
            const dispatchAfterMs = Date.now() + 180_000;

            const input = {
                type: 'suunto_health_poll' as const,
                provider: 'SuuntoApp' as const,
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                rangeStartMs: 1_777_392_000_000,
                rangeEndMs: 1_777_478_400_000,
                healthTrigger: 'webhook' as const,
                suuntoHealthWebhookFeedMask: 1 as const,
                dedupeKey: 'suunto-health-webhook:bucket',
                dispatchImmediately: true,
                dispatchAfterMs,
                lateArrivalKey: 'a'.repeat(64),
            };

            await addSleepSyncQueueItem(input);
            expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
                dispatchAfterMs,
                suuntoHealthDispatchIngressId: input.lateArrivalKey,
            }), { merge: false });
            expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledWith(
                expect.any(String), Date.now(), 180,
                expect.objectContaining({ queueRevision: expect.any(String) }),
            );

            hoisted.docSet.mockClear();
            hoisted.enqueueSleepSyncTask.mockClear();
            hoisted.docGet.mockResolvedValue({
                exists: true,
                data: () => ({ ...input, dispatchedToCloudTask: Date.now(), processed: false }),
            });
            await addSleepSyncQueueItem({ ...input, suuntoHealthWebhookFeedMask: 2,
                lateArrivalKey: 'b'.repeat(64) });
            expect(hoisted.docSet).not.toHaveBeenCalled();
            expect(hoisted.docUpdate).toHaveBeenCalledWith({ suuntoHealthWebhookFeedMask: 3 });
            expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        { owner: 'a'.repeat(64), markedDuringAdmission: false, shouldDispatch: false, scenario: 'another ingress owns dispatch' },
        { owner: 'b'.repeat(64), markedDuringAdmission: false, shouldDispatch: true, scenario: 'the admitting ingress retries' },
        { owner: undefined, markedDuringAdmission: false, shouldDispatch: true, scenario: 'a legacy row has no dispatch owner' },
        { owner: 'a'.repeat(64), markedDuringAdmission: true, shouldDispatch: false, scenario: 'the original dispatch marker wins the race' },
    ])('unions feed masks on the same revision when $scenario', async ({ owner, markedDuringAdmission, shouldDispatch }) => {
        const createdAtMs = Date.now() - 1_000;

        const input = {
            type: 'suunto_health_poll' as const,
            provider: 'SuuntoApp' as const,
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            healthTrigger: 'webhook' as const,
            dispatchImmediately: true,
            dispatchAfterMs: Date.now() + 180_000,
            lateArrivalKey: 'b'.repeat(64),
            dedupeKey: 'suunto-health-webhook:bucket',
            suuntoHealthWebhookFeedMask: 2 as const,
        };

        const existing = {
            ...input, suuntoHealthWebhookFeedMask: 1,
            suuntoHealthDispatchIngressId: owner,
            dateCreated: createdAtMs, queueRevision: 'original',
            processed: false, dispatchedToCloudTask: null,
        };

        hoisted.docGet.mockResolvedValueOnce({ exists: true, data: () => existing });
        hoisted.docGet.mockResolvedValue({ exists: true, data: () => ({
            ...existing, dispatchedToCloudTask: markedDuringAdmission ? Date.now() : null,
        }) });

        await addSleepSyncQueueItem(input);

        expect(hoisted.docGet).toHaveBeenCalledTimes(2);
        expect(hoisted.runTransaction).toHaveBeenCalledOnce();
        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.transactionUpdate).toHaveBeenCalledTimes(1);
        expect(hoisted.docUpdate).toHaveBeenCalledWith({ suuntoHealthWebhookFeedMask: 3 });

        if (shouldDispatch) {
            expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledExactlyOnceWith(
                expect.any(String), createdAtMs, expect.any(Number),
                expect.objectContaining({ queueRevision: 'original' }),
            );
        } else {
            expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
            expect(hoisted.markQueueItemDispatchedIfUserActive).not.toHaveBeenCalled();
        }
    });

    it('does not add a transaction for a duplicate notification already in the feed mask', async () => {
        const input = {
            type: 'suunto_health_poll' as const,
            provider: 'SuuntoApp' as const,
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            healthTrigger: 'webhook' as const,
            dispatchImmediately: true,
            dispatchAfterMs: Date.now() + 180_000,
            lateArrivalKey: 'b'.repeat(64),
            dedupeKey: 'suunto-health-webhook:bucket',
            suuntoHealthWebhookFeedMask: 1 as const,
        };

        hoisted.docGet.mockResolvedValue({ exists: true, data: () => ({
            ...input, suuntoHealthWebhookFeedMask: 3,
            processed: false, dispatchedToCloudTask: Date.now(),
        }) });

        await addSleepSyncQueueItem(input);

        expect(hoisted.runTransaction).not.toHaveBeenCalled();
        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it.each(['undispatched', 'dispatched', 'processing', 'processed', 'processed during admission'] as const)(
        'preserves the admitting ingress row when it retries after the bucket closes: %s', async state => {
            const createdAtMs = Date.now() - 180_000;

            const input = {
                type: 'suunto_health_poll' as const,
                provider: 'SuuntoApp' as const,
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                rangeStartMs: 1_777_392_000_000,
                rangeEndMs: 1_777_478_400_000,
                healthTrigger: 'webhook' as const,
                suuntoHealthWebhookFeedMask: 1 as const,
                dedupeKey: 'suunto-health-webhook:closed-bucket',
                dispatchImmediately: true,
                dispatchAfterMs: Date.now() - 1_000,
                lateArrivalKey: 'a'.repeat(64),
            };

            const row = {
                ...input, suuntoHealthDispatchIngressId: input.lateArrivalKey,
                dateCreated: createdAtMs, queueRevision: 'original',
                processed: state === 'processed',
                dispatchedToCloudTask: state === 'dispatched' ? createdAtMs : null,
                processingOwner: state === 'processing' ? 'worker' : undefined,
                processingRevision: state === 'processing' ? 'original' : undefined,
                processingLeaseExpiresAt: state === 'processing' ? Date.now() + 60_000 : undefined,
            };

            hoisted.docGet.mockResolvedValueOnce({ exists: true, data: () => row });
            hoisted.docGet.mockResolvedValue({ exists: true, data: () => ({
                ...row, processed: state === 'processed during admission' || row.processed,
            }) });

            await addSleepSyncQueueItem(input);

            expect(new Set(hoisted.docIdValues).size).toBe(1);
            expect(hoisted.docSet).not.toHaveBeenCalled();
            expect(hoisted.transactionUpdate).not.toHaveBeenCalled();

            if (state === 'undispatched') {
                expect(hoisted.docGet).toHaveBeenCalledTimes(2);
                expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledExactlyOnceWith(
                    expect.any(String), createdAtMs, 1,
                    expect.objectContaining({ queueRevision: 'original' }),
                );
            } else {
                expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
                expect(hoisted.docGet).toHaveBeenCalledTimes(state === 'processed during admission' ? 2 : 1);
            }
        },
    );

    it('does not merge a feed mask after account deletion starts', async () => {
        const input = {
            type: 'suunto_health_poll' as const,
            provider: 'SuuntoApp' as const,
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            healthTrigger: 'webhook' as const,
            dispatchImmediately: true,
            dispatchAfterMs: Date.now() + 180_000,
            lateArrivalKey: 'b'.repeat(64),
            dedupeKey: 'suunto-health-webhook:bucket',
            suuntoHealthWebhookFeedMask: 2 as const,
        };

        hoisted.docGet.mockResolvedValue({ exists: true, data: () => ({
            ...input, suuntoHealthWebhookFeedMask: 1,
            processed: false, dispatchedToCloudTask: Date.now(),
        }) });
        hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValueOnce({ shouldSkip: true });

        await expect(addSleepSyncQueueItem(input)).rejects.toBeInstanceOf(
            ProviderQueueUserDeletedOrDeletingError,
        );
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('still merges a mixed-feed notification just before dispatch', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-26T11:04:57.000Z'));

        try {
            const input = {
                type: 'suunto_health_poll' as const,
                provider: 'SuuntoApp' as const,
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                rangeStartMs: 1_777_392_000_000,
                rangeEndMs: 1_777_478_400_000,
                healthTrigger: 'webhook' as const,
                dispatchImmediately: true,
                dispatchAfterMs: Date.now() + 4_000,
                lateArrivalKey: 'b'.repeat(64),
                dedupeKey: 'suunto-health-webhook:bucket',
                suuntoHealthWebhookFeedMask: 2 as const,
            };

            const original = { ...input, suuntoHealthWebhookFeedMask: 1,
                processed: false, dispatchedToCloudTask: Date.now() };

            hoisted.docGet.mockResolvedValue({ exists: true, data: () => original });

            await addSleepSyncQueueItem(input);

            expect(hoisted.docUpdate).toHaveBeenCalledWith({ suuntoHealthWebhookFeedMask: 3 });
            expect(hoisted.runTransaction).toHaveBeenCalledOnce();
            expect(hoisted.docSet).not.toHaveBeenCalled();
            expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a follow-up if dispatch starts during the feed-mask transaction', async () => {
        vi.useFakeTimers();
        const startedAtMs = Date.parse('2026-09-26T11:02:00.000Z');
        vi.setSystemTime(startedAtMs);

        try {
            const input = {
                type: 'suunto_health_poll' as const,
                provider: 'SuuntoApp' as const,
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                rangeStartMs: 1_777_392_000_000,
                rangeEndMs: 1_777_478_400_000,
                healthTrigger: 'webhook' as const,
                dispatchImmediately: true,
                dispatchAfterMs: startedAtMs + 180_000,
                lateArrivalKey: 'b'.repeat(64),
                dedupeKey: 'suunto-health-webhook:bucket',
                suuntoHealthWebhookFeedMask: 2 as const,
            };

            const original = { ...input, suuntoHealthWebhookFeedMask: 1,
                processed: false, dispatchedToCloudTask: startedAtMs };

            hoisted.docGet.mockResolvedValueOnce({ exists: true, data: () => original })
                .mockResolvedValueOnce({ exists: true, data: () => original })
                .mockResolvedValue({ exists: false, data: () => undefined });
            hoisted.getUserDeletionGuardStateInTransaction.mockImplementationOnce(async () => {
                vi.setSystemTime(startedAtMs + 180_000);

                return { shouldSkip: false };
            });

            await addSleepSyncQueueItem(input);

            expect(hoisted.docUpdate).not.toHaveBeenCalledWith({ suuntoHealthWebhookFeedMask: 3 });
            expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
                suuntoHealthWebhookFeedMask: 2,
            }), { merge: false });
            expect(hoisted.runTransaction).toHaveBeenCalledTimes(2);
            expect(new Set(hoisted.docIdValues).size).toBe(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['claimed', 'processed', 'bucket closed', 'follow-up already created'] as const)(
        'creates only the distinct late follow-up when the admission race is %s', async state => {
            vi.useFakeTimers();
            const nowMs = Date.parse('2026-09-26T11:02:00.000Z');

            vi.setSystemTime(nowMs);

            try {
                const input = {
                    type: 'suunto_health_poll' as const,
                    provider: 'SuuntoApp' as const,
                    userID: 'test-user-uid',
                    providerUserId: 'suunto-user-1',
                    rangeStartMs: 1_777_392_000_000,
                    rangeEndMs: 1_777_478_400_000,
                    healthTrigger: 'webhook' as const,
                    suuntoHealthWebhookFeedMask: 2 as const,
                    dedupeKey: 'suunto-health-webhook:bucket',
                    dispatchImmediately: true,
                    dispatchAfterMs: nowMs + 180_000,
                    lateArrivalKey: 'b'.repeat(64),
                };

                const original = {
                    ...input, suuntoHealthWebhookFeedMask: 1,
                    suuntoHealthDispatchIngressId: 'a'.repeat(64),
                    dateCreated: nowMs - 1_000, queueRevision: 'claimed-original',
                    retryCount: 4, processed: false, dispatchedToCloudTask: null,
                };

                const claimed = state === 'claimed' || state === 'follow-up already created';

                const current = {
                    ...original, processed: state === 'processed',
                    processingOwner: claimed ? 'worker' : undefined,
                    processingRevision: claimed ? original.queueRevision : undefined,
                    processingLeaseExpiresAt: claimed ? nowMs + 600_000 : undefined,
                };

                hoisted.docGet.mockResolvedValueOnce({ exists: true, data: () => original });
                hoisted.docGet.mockResolvedValue({ exists: true, data: () => current });

                const runTransaction = hoisted.runTransaction.getMockImplementation();

                if (!runTransaction) throw new Error('Missing Firestore transaction test fixture.');

                hoisted.runTransaction.mockImplementationOnce(runner => runTransaction((transaction: admin.firestore.Transaction) => runner({
                    ...transaction, create: hoisted.transactionCreate,
                })));

                if (state === 'bucket closed') {
                    hoisted.getUserDeletionGuardStateInTransaction.mockImplementationOnce(async () => {
                        vi.setSystemTime(input.dispatchAfterMs);

                        return { shouldSkip: false };
                    });
                }

                if (state === 'follow-up already created') {
                    hoisted.transactionCreate.mockImplementationOnce(() => {
                        throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
                    });

                    await expect(addSleepSyncQueueItem(input)).rejects.toThrow('ALREADY_EXISTS');
                    expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
                } else {
                    await addSleepSyncQueueItem(input);
                }

                const [originalId, followupId] = hoisted.docIdValues;

                expect(followupId).not.toBe(originalId);
                expect(hoisted.docGet).toHaveBeenCalledTimes(2);
                expect(hoisted.runTransaction).toHaveBeenCalledOnce();
                expect(hoisted.docSet).not.toHaveBeenCalled();
                expect(hoisted.transactionUpdate).not.toHaveBeenCalled();
                expect(hoisted.transactionCreate).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ id: followupId }),
                    expect.objectContaining({
                        id: followupId, retryCount: 0, processed: false, dispatchedToCloudTask: null,
                        suuntoHealthWebhookFeedMask: 2, suuntoHealthDispatchIngressId: input.lateArrivalKey,
                    }),
                );

                if (state !== 'follow-up already created') {
                    expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledExactlyOnceWith(
                        followupId, nowMs, expect.any(Number),
                        expect.objectContaining({ queueRevision: expect.any(String) }),
                    );
                    expect(hoisted.markQueueItemDispatchedIfUserActive).toHaveBeenCalledWith(
                        expect.objectContaining({ queueItemId: followupId }),
                    );
                } else {
                    hoisted.docGet.mockResolvedValueOnce({ exists: true, data: () => current });
                    hoisted.docGet.mockResolvedValueOnce({ exists: true, data: () => input });

                    const reused = await addSleepSyncQueueItem(input);

                    expect(reused.id).toBe(followupId);
                    expect(hoisted.transactionCreate).toHaveBeenCalledOnce();
                    expect(hoisted.docSet).not.toHaveBeenCalled();
                    expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
                }
            } finally {
                vi.useRealTimers();
            }
        },
    );

    it('queues a distinct deterministic follow-up for a webhook arriving after its bucket starts', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-26T11:05:02.000Z'));

        try {
            const input = {
                type: 'suunto_health_poll' as const,
                provider: 'SuuntoApp' as const,
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                rangeStartMs: 1_777_392_000_000,
                rangeEndMs: 1_777_478_400_000,
                healthTrigger: 'webhook' as const,
                dedupeKey: 'suunto-health-webhook:old-bucket',
                dispatchImmediately: true,
                dispatchAfterMs: Date.now() - 1_000,
                lateArrivalKey: 'a'.repeat(64),
            };

            hoisted.docGet
                .mockResolvedValueOnce({ exists: true, data: () => ({
                    ...input, suuntoHealthDispatchIngressId: 'b'.repeat(64), processed: false,
                }) })
                .mockResolvedValueOnce({ exists: false, data: () => undefined });
            await addSleepSyncQueueItem(input);
            expect(hoisted.docIdValues[0]).not.toBe(hoisted.docIdValues[1]);
            expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
                id: hoisted.docIdValues[1],
                dispatchAfterMs: input.dispatchAfterMs,
            }), { merge: false });
            expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledWith(
                hoisted.docIdValues[1], Date.now(), 1,
                expect.objectContaining({ queueRevision: expect.any(String) }),
            );

            hoisted.docSet.mockClear();
            hoisted.enqueueSleepSyncTask.mockClear();
            hoisted.docGet
                .mockResolvedValueOnce({ exists: true, data: () => ({ processed: true }) })
                .mockResolvedValueOnce({ exists: true, data: () => input });
            await addSleepSyncQueueItem(input);
            expect(hoisted.docSet).not.toHaveBeenCalled();
            expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
            expect(hoisted.loggerInfo).toHaveBeenCalledWith(
                '[HealthSync][Suunto] Reused late webhook refetch.',
                { duplicateIngressWindows: 1 },
            );
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a follow-up when an earlier bucket task is already processing before its due time', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-26T11:02:00.000Z'));

        try {
            const input = {
                type: 'suunto_health_poll' as const,
                provider: 'SuuntoApp' as const,
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                rangeStartMs: 1_777_392_000_000,
                rangeEndMs: 1_777_478_400_000,
                healthTrigger: 'webhook' as const,
                dedupeKey: 'suunto-health-webhook:early-worker',
                dispatchImmediately: true,
                dispatchAfterMs: Date.now() + 180_000,
                lateArrivalKey: 'a'.repeat(64),
            };

            hoisted.docGet
                .mockResolvedValueOnce({
                    exists: true,
                    data: () => ({
                        processed: false,
                        processingOwner: 'earlier-worker',
                        processingRevision: 'revision:earlier-revision',
                        processingLeaseExpiresAt: Date.now() + 60_000,
                    }),
                })
                .mockResolvedValueOnce({ exists: false, data: () => undefined });
            await addSleepSyncQueueItem(input);
            expect(hoisted.docIdValues[0]).not.toBe(hoisted.docIdValues[1]);
            expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
                id: hoisted.docIdValues[1],
            }), { merge: false });
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a follow-up when queue admission crosses the bucket deadline', async () => {
        vi.useFakeTimers();
        const admissionStartedAtMs = new Date('2026-09-26T11:04:59.000Z').getTime();
        vi.setSystemTime(admissionStartedAtMs);

        try {
            const input = {
                type: 'suunto_health_poll' as const,
                provider: 'SuuntoApp' as const,
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                rangeStartMs: 1_777_392_000_000,
                rangeEndMs: 1_777_478_400_000,
                healthTrigger: 'webhook' as const,
                dedupeKey: 'suunto-health-webhook:boundary',
                dispatchImmediately: true,
                dispatchAfterMs: admissionStartedAtMs + 2_000,
                lateArrivalKey: 'b'.repeat(64),
            };

            hoisted.docGet
                .mockImplementationOnce(async () => {
                    vi.setSystemTime(admissionStartedAtMs + 3_000);

                    return {
                        exists: true,
                        data: () => ({ dispatchedToCloudTask: admissionStartedAtMs }),
                    };
                })
                .mockResolvedValueOnce({ exists: false, data: () => undefined });

            await addSleepSyncQueueItem(input);

            expect(hoisted.docIdValues[0]).not.toBe(hoisted.docIdValues[1]);
            expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
                id: hoisted.docIdValues[1],
            }), { merge: false });
        } finally {
            vi.useRealTimers();
        }
    });

    it('rejects Suunto Health webhook queue creation when a captured lifecycle document changed', async () => {
        const staleBindingRef = {
            get: vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({ userID: 'replacement-user', tokenCredentialGeneration: 'replacement-generation' }),
            }),
        };

        await expect(addSleepSyncQueueItem({
            type: 'suunto_health_poll',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            healthTrigger: 'webhook',
            dedupeKey: 'suunto-health-webhook:stale',
            requiredDocumentFieldValues: [{
                documentRef: staleBindingRef as unknown as admin.firestore.DocumentReference,
                expectedFields: {
                    userID: 'test-user-uid',
                    tokenCredentialGeneration: 'token-generation-1',
                },
            }],
        })).rejects.toBeInstanceOf(ProviderQueueUserNotConnectedError);

        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('rejects oversized Suunto Health lifecycle fences before queue persistence', async () => {
        await expect(addSleepSyncQueueItem({
            type: 'suunto_health_poll',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            healthTrigger: 'webhook',
            dedupeKey: 'suunto-health-webhook:invalid-fence',
            suuntoHealthTokenCredentialGeneration: 'x'.repeat(129),
        })).rejects.toThrow('Invalid Suunto Health queue lifecycle fences.');

        expect(hoisted.docSet).not.toHaveBeenCalled();
    });

    it('does not reset an already processed immediate queue item for a duplicate webhook', async () => {
        hoisted.docGet.mockResolvedValueOnce({
            exists: true,
            data: () => ({
                type: 'suunto_webhook',
                provider: 'SuuntoApp',
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                payload: { samples: [{ SleepId: 123 }] },
                suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
                processed: true,
                dispatchedToCloudTask: 1_777_000_000_000,
            }),
        });

        await addSleepSyncQueueItem({
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            payload: { samples: [{ SleepId: 123 }] },
            dedupeKey: 'suunto-user-1:123',
            dispatchImmediately: true,
        });

        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('does not reset an in-flight immediate queue item for a duplicate webhook', async () => {
        hoisted.docGet.mockResolvedValueOnce({
            exists: true,
            data: () => ({
                type: 'suunto_webhook',
                provider: 'SuuntoApp',
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                payload: { samples: [{ SleepId: 123 }] },
                suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
                processed: false,
                dispatchedToCloudTask: 1_777_000_000_000,
            }),
        });

        await addSleepSyncQueueItem({
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            payload: { samples: [{ SleepId: 123 }] },
            dedupeKey: 'suunto-user-1:123',
            dispatchImmediately: true,
        });

        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('queues a deterministic immediate revision when a processed webhook payload changes under the same provider key', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-06T05:30:00.000Z'));

        try {
            hoisted.docGet
                .mockResolvedValueOnce({
                    exists: true,
                    data: () => ({
                        type: 'suunto_webhook',
                        provider: 'SuuntoApp',
                        userID: 'test-user-uid',
                        providerUserId: 'suunto-user-1',
                        payload: { samples: [{ SleepId: 123, Duration: 1200 }] },
                        processed: true,
                        dispatchedToCloudTask: 1_777_000_000_000,
                    }),
                })
                .mockResolvedValueOnce({ exists: false, data: () => undefined });

            await addSleepSyncQueueItem({
                type: 'suunto_webhook',
                provider: 'SuuntoApp',
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                payload: { samples: [{ SleepId: 123, Duration: 2400 }] },
                dedupeKey: 'suunto-user-1:123',
                dispatchImmediately: true,
            });

            expect(hoisted.docIdValues).toHaveLength(2);
            expect(hoisted.docIdValues[1]).not.toBe(hoisted.docIdValues[0]);
            expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
                id: hoisted.docIdValues[1],
                processed: false,
                dispatchedToCloudTask: null,
                type: 'suunto_webhook',
                provider: 'SuuntoApp',
                providerUserId: 'suunto-user-1',
                payload: { samples: [{ SleepId: 123, Duration: 2400 }] },
            }), { merge: false });
            expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledWith(
                hoisted.docIdValues[1],
                Date.now(),
                undefined,
                {
                    queueRevision: expect.any(String),
                    queueDateCreated: Date.now(),
                },
            );
        } finally {
            vi.useRealTimers();
        }
    });

    it('reuses a processed immediate revision for an exact duplicate provider update payload', async () => {
        hoisted.docGet
            .mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    type: 'suunto_webhook',
                    provider: 'SuuntoApp',
                    userID: 'test-user-uid',
                    providerUserId: 'suunto-user-1',
                    payload: { samples: [{ SleepId: 123, Duration: 1200 }] },
                    suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
                    processed: true,
                    dispatchedToCloudTask: 1_777_000_000_000,
                }),
            })
            .mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    type: 'suunto_webhook',
                    provider: 'SuuntoApp',
                    userID: 'test-user-uid',
                    providerUserId: 'suunto-user-1',
                    payload: { samples: [{ SleepId: 123, Duration: 2400 }] },
                    suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
                    processed: true,
                    dispatchedToCloudTask: 1_777_000_010_000,
                }),
            });

        await addSleepSyncQueueItem({
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            payload: { samples: [{ SleepId: 123, Duration: 2400 }] },
            dedupeKey: 'suunto-user-1:123',
            dispatchImmediately: true,
        });

        expect(hoisted.docIdValues).toHaveLength(2);
        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('keeps a replacement undispatched while the older revision holds its processing lease', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-06T05:30:00.000Z'));

        try {
            hoisted.docGet.mockResolvedValue({
                exists: true,
                data: () => ({
                    type: 'suunto_webhook',
                    provider: 'SuuntoApp',
                    userID: 'test-user-uid',
                    providerUserId: 'suunto-user-1',
                    payload: { samples: [{ SleepId: 123, Duration: 1200 }] },
                    processed: false,
                    dispatchedToCloudTask: null,
                    queueRevision: 'revision-1',
                    processingOwner: 'worker-r1',
                    processingRevision: 'revision:revision-1',
                    processingLeaseExpiresAt: Date.now() + 60_000,
                }),
            });

            await addSleepSyncQueueItem({
                type: 'suunto_webhook',
                provider: 'SuuntoApp',
                userID: 'test-user-uid',
                providerUserId: 'suunto-user-1',
                payload: { samples: [{ SleepId: 123, Duration: 2400 }] },
                dedupeKey: 'suunto-user-1:123',
                dispatchImmediately: true,
            });

            expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
                processed: false,
                dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
                queueRevision: expect.not.stringMatching(/^revision-1$/),
                processingOwner: 'worker-r1',
                processingRevision: 'revision:revision-1',
                processingLeaseExpiresAt: Date.now() + 60_000,
            }), { merge: false });
            expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('still rewrites deterministic non-immediate queue items for polling and backfill retries', async () => {
        await addSleepSyncQueueItem({
            type: 'suunto_poll',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            dedupeKey: 'suunto-user-1:poll',
        });

        expect(hoisted.docGet).toHaveBeenCalledOnce();
        expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
            type: 'suunto_poll',
            provider: 'SuuntoApp',
            providerUserId: 'suunto-user-1',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
        }), { merge: false });
    });

    it('rejects provider-only enqueue without creating a queue doc when no local token resolves', async () => {
        hoisted.collectionGroupGet.mockResolvedValueOnce({
            docs: [],
            empty: true,
        });

        await expect(addSleepSyncQueueItem({
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            providerUserId: 'unknown-suunto-user',
            payload: { samples: [{ SleepId: 123 }] },
            dedupeKey: 'unknown-suunto-user:123',
            dispatchImmediately: true,
        })).rejects.toBeInstanceOf(ProviderQueueUserNotConnectedError);

        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it.each([
        {
            provider: 'GarminAPI' as const,
            serviceName: ServiceNames.GarminAPI,
            tokenField: 'userID',
            type: 'garmin_ping' as const,
            extraInput: { callbackURL: 'https://apis.garmin.com/wellness-api/rest/sleeps?uploadStartTimeInSeconds=1777424400' },
        },
        {
            provider: 'COROSAPI' as const,
            serviceName: ServiceNames.COROSAPI,
            tokenField: 'openId',
            type: 'coros_poll' as const,
            extraInput: { rangeStartMs: 1_777_392_000_000, rangeEndMs: 1_777_478_400_000 },
        },
    ])('resolves provider-only $provider queue items using canonical serviceName token docs', async ({ provider, serviceName, tokenField, type, extraInput }) => {
        hoisted.collectionGroupGet.mockResolvedValueOnce({
            docs: [{
                id: 'provider-token-1',
                ref: {
                    parent: {
                        parent: {
                            id: 'resolved-firebase-user',
                        },
                    },
                },
                data: () => ({
                    serviceName,
                    [tokenField]: 'provider-user-1',
                }),
            }],
            empty: false,
        });

        await addSleepSyncQueueItem({
            type,
            provider,
            providerUserId: 'provider-user-1',
            dedupeKey: `${provider}:provider-user-1`,
            ...extraInput,
        });

        expect(hoisted.collectionGroupWhere).toHaveBeenCalledWith('serviceName', '==', serviceName);
        expect(hoisted.collectionGroupWhere).toHaveBeenCalledWith(tokenField, '==', 'provider-user-1');
        expect(hoisted.docSet).toHaveBeenCalledWith(expect.objectContaining({
            provider,
            providerUserId: 'provider-user-1',
            userID: 'resolved-firebase-user',
        }), { merge: false });
    });

    it('rejects enqueue without creating a queue doc when deletion is active before write', async () => {
        hoisted.getUserDeletionGuardState.mockResolvedValueOnce({
            userExists: true,
            deletionInProgress: true,
            shouldSkip: true,
        });

        await expect(addSleepSyncQueueItem({
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            payload: { samples: [{ SleepId: 123 }] },
            dedupeKey: 'suunto-user-1:123',
            dispatchImmediately: true,
        })).rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('deletes a written queue doc and skips dispatch when deletion starts after write', async () => {
        hoisted.getUserDeletionGuardState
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

        await expect(addSleepSyncQueueItem({
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            payload: { samples: [{ SleepId: 123 }] },
            dedupeKey: 'suunto-user-1:123',
            dispatchImmediately: true,
        })).rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

        expect(hoisted.docSet).toHaveBeenCalled();
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            id: hoisted.docIdValues[0],
        }));
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('preserves a written queue doc when deletion starts after write but tombstone write fails', async () => {
        hoisted.getUserDeletionGuardState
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
        hoisted.markQueueItemDeletedForUserCleanup.mockResolvedValueOnce(false);

        await expect(addSleepSyncQueueItem({
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            payload: { samples: [{ SleepId: 123 }] },
            dedupeKey: 'suunto-user-1:123',
            dispatchImmediately: true,
        })).rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

        expect(hoisted.docSet).toHaveBeenCalled();
        expect(hoisted.recursiveDelete).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('does not write the dispatch marker when deletion starts after Cloud Task enqueue', async () => {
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
            });
        hoisted.markQueueItemDispatchedIfUserActive.mockImplementationOnce(async (params: {
            queueItemDocument: unknown;
        }) => {
            await hoisted.recursiveDelete(params.queueItemDocument);

            return 'skipped_deleted_user';
        });

        await expect(addSleepSyncQueueItem({
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            payload: { samples: [{ SleepId: 123 }] },
            dedupeKey: 'suunto-user-1:123',
            dispatchImmediately: true,
        })).rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

        expect(hoisted.docSet).toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledWith(
            hoisted.docIdValues[0],
            expect.any(Number),
            undefined,
            {
                queueRevision: expect.any(String),
                queueDateCreated: expect.any(Number),
            },
        );
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            id: hoisted.docIdValues[0],
        }));
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('deletes a non-dispatched queue doc when deletion starts after write', async () => {
        hoisted.getUserDeletionGuardState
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

        await expect(addSleepSyncQueueItem({
            type: 'suunto_poll',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            dedupeKey: 'suunto-user-1:poll',
        })).rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

        expect(hoisted.docSet).toHaveBeenCalled();
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            id: hoisted.docIdValues[0],
        }));
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('fails retryably without queue write when the enqueue deletion guard cannot be read', async () => {
        hoisted.getUserDeletionGuardState.mockRejectedValueOnce(new Error('guard unavailable'));

        await expect(addSleepSyncQueueItem({
            type: 'suunto_webhook',
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            payload: { samples: [{ SleepId: 123 }] },
            dedupeKey: 'suunto-user-1:123',
            dispatchImmediately: true,
        })).rejects.toMatchObject({
            name: 'UserDeletionGuardReadError',
            code: 'unavailable',
        });

        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('marks disabled provider queue items processed without resolving tokens', async () => {
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'garmin-sleep-disabled',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'GarminAPI',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_push',
            payload: { sleeps: [{ summaryId: 'summary-1' }] },
            ref: {
                id: 'garmin-sleep-disabled',
                parent: { id: 'sleepSyncQueue' },
                update,
            } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'provider_disabled',
            providerDisabled: true,
            sessionsWritten: 0,
            sessionsSkipped: 0,
        }));
        expect(hoisted.tokenRootGet).not.toHaveBeenCalled();
        expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('records Garmin ping queue successes as webhook sync activity', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-29T06:00:00.000Z'));

        try {
            hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'COROSAPI');
            const createdSessions = [{ id: 'canonical-sleep' }];
            hoisted.upsertSleepSessions.mockResolvedValue({ written: 1, skipped: 0, createdSessions });
            hoisted.requestGet.mockResolvedValue({
                sleeps: [{
                    summaryId: 'summary-1',
                    calendarDate: '2026-04-29',
                    startTimeInSeconds: 1_777_424_400,
                    durationInSeconds: 28_800,
                }],
            });
            hoisted.tokenRootGet.mockResolvedValue({
                docs: [{
                    id: 'garmin-token-1',
                    data: () => ({
                        serviceName: 'GarminAPI',
                        userID: 'garmin-user-1',
                    }),
                    ref: {
                        parent: {
                            parent: {
                                id: 'test-user-uid',
                            },
                        },
                    },
                }],
                empty: false,
            });
            const update = vi.fn().mockResolvedValue(undefined);
            const callbackURL = 'https://apis.garmin.com/wellness-api/rest/sleeps?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token';

            const result = await processSleepSyncQueueItem({
                id: 'garmin-sleep-ping',
                dateCreated: 1_700_000_000_000,
                dispatchedToCloudTask: 1_700_000_000_500,
                processed: false,
                provider: 'GarminAPI',
                userID: 'test-user-uid',
                providerUserId: 'garmin-user-1',
                retryCount: 0,
                type: 'garmin_ping',
                callbackURL,
                ref: {
                    update,
                } as unknown as admin.firestore.DocumentReference,
            });

            expect(result).toBe(QueueResult.Processed);
            expect(notifyMorningCheckInAfterPersistence).toHaveBeenCalledWith('test-user-uid',
                expect.objectContaining({ id: 'garmin-sleep-ping' }), createdSessions);
            expect(hoisted.requestGet).toHaveBeenCalledWith(expect.objectContaining({
                url: callbackURL,
                headers: {
                    Authorization: 'Bearer garmin-access-token',
                },
                json: true,
                maxResponseBytes: 10 * 1024 * 1024,
                timeout: 30_000,
            }));
            expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith('test-user-uid', 'GarminAPI', {
                status: 'ready',
                lastSyncedAtMs: Date.now(),
                lastPollAtMs: undefined,
                lastWebhookAtMs: Date.now(),
                lastError: null,
            });
            expect(update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'success',
                sessionsWritten: 1,
                sessionsSkipped: 0,
            }));
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps Garmin Sleep callback credentials out of retry error telemetry and logs', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'COROSAPI');
        hoisted.requestGet.mockRejectedValue(new Error(
            'request failed for https://apis.garmin.com/wellness-api/rest/sleeps?token=secret-token',
        ));
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'garmin-token-1',
                data: () => ({
                    serviceName: 'GarminAPI',
                    userID: 'garmin-user-1',
                }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            }],
            empty: false,
        });
        const callbackURL = 'https://apis.garmin.com/wellness-api/rest/sleeps?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=secret-token';
        const storedJob = { callbackURL };

        const update = vi.fn(async (patch: Partial<SleepSyncQueueItemInterface>) => {
            Object.assign(storedJob, patch);
        });

        const result = await processSleepSyncQueueItem({
            id: 'garmin-sleep-failed-ping',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'GarminAPI',
            userID: 'test-user-uid',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_ping',
            callbackURL,
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.RetryIncremented);

        const retryUpdate = update.mock.calls
            .map(call => call[0] as Record<string, unknown>)
            .find(value => Array.isArray(value.errors));

        expect(retryUpdate).toBeDefined();
        expect(JSON.stringify(retryUpdate?.errors)).toContain('Garmin sleep callback request failed.');
        expect(JSON.stringify(retryUpdate)).not.toContain('secret-token');
        expect(retryUpdate).not.toHaveProperty('callbackURL');
        expect(storedJob.callbackURL).toBe(callbackURL);
        expect(JSON.stringify(hoisted.loggerError.mock.calls)).not.toContain('secret-token');
    });

    it('writes Garmin Health records with lifecycle guards and never writes Sleep state', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-29T06:00:00.000Z'));

        try {
            const tokenRef = {
                get: vi.fn(),
                parent: { parent: { id: 'test-user-uid' } },
            };

            hoisted.tokenRootGet.mockResolvedValue({
                docs: [{
                    id: 'garmin-token-1',
                    data: () => ({ serviceName: 'GarminAPI', userID: 'garmin-user-1' }),
                    ref: tokenRef,
                }],
                empty: false,
            });

            const [{ input: healthInput }] = mapGarminHealthSummaries('dailies', [{
                summaryId: 'synthetic-daily',
                calendarDate: '2026-04-29',
                startTimeInSeconds: 1_777_424_400,
                durationInSeconds: 60,
                steps: 123,
                timeOffsetHeartRateSamples: { 15: 70, 60: 72, 72: 80 },
            }], 'garmin-user-1', 1_777_424_460_000, Date.now());

            expect(healthInput.sampleSeries[0].offsetMs).toEqual([15_000, 60_000]);
            hoisted.processGarminHealthQueueItem.mockResolvedValue({
                healthResults: [{ input: healthInput, observedAtMs: 1_777_424_400_000 }],
                lifecycleGuards: await hoisted.captureActiveGarminHealthWriteLifecycleGuards(),
                continuation: {
                    payloadDigest: 'c'.repeat(64),
                    receivedAtMs: 1_777_424_460_000,
                    startIndex: 0,
                    recordsWritten: 0,
                    recordsUnchanged: 0,
                    recordsStale: 0,
                },
            });
            const update = vi.fn().mockResolvedValue(undefined);

            const result = await processSleepSyncQueueItem({
                id: 'garmin-health-ping',
                dateCreated: 1_700_000_000_000,
                dispatchedToCloudTask: 1_700_000_000_500,
                processed: false,
                provider: 'GarminAPI',
                userID: 'test-user-uid',
                providerUserId: 'garmin-user-1',
                retryCount: 0,
                type: 'garmin_ping',
                garminSummaryType: 'dailies',
                garminHealthTokenCredentialGeneration: 'garmin-token-generation-1',
                garminHealthRootOAuthCredentialGeneration: 'garmin-root-generation-1',
                garminHealthConnectionStateGeneration: 'garmin-connection-generation-1',
                callbackURL: 'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token',
                ref: { update } as unknown as admin.firestore.DocumentReference,
            });

            expect(result).toBe(QueueResult.Processed);
            expect(hoisted.processGarminHealthQueueItem).toHaveBeenCalled();
            expect(hoisted.replaceHealthSourceRecord).toHaveBeenCalledWith(
                'test-user-uid',
                healthInput,
                Date.now(),
                expect.objectContaining({ providerUserId: 'garmin-user-1' }),
            );
            expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
            expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
            expect(hoisted.loggerError).not.toHaveBeenCalled();
            expect(hoisted.batchSet).not.toHaveBeenCalledWith(
                expect.objectContaining({ parent: { id: 'failed_jobs' } }), expect.anything(),
            );
            expect(hoisted.updateHealthSyncState).toHaveBeenCalledWith(
                'test-user-uid',
                'GarminAPI',
                expect.objectContaining({
                    status: 'ready',
                    lastWebhookAtMs: Date.now(),
                }),
                Date.now(),
                expect.objectContaining({ providerUserId: 'garmin-user-1' }),
            );
            expect(update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'success',
                sessionsWritten: 0,
                healthRecordsWritten: 1,
                callbackURL: 'DELETE_SENTINEL',
            }));
        } finally {
            vi.useRealTimers();
        }
    });

    it('checkpoints and completes a Garmin Health callback above 128 summaries', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-29T06:00:00.000Z'));

        try {
            const tokenRef = {
                get: vi.fn(),
                parent: { parent: { id: 'test-user-uid' } },
            };

            hoisted.tokenRootGet.mockResolvedValue({
                docs: [{
                    id: 'garmin-token-1',
                    data: () => ({ serviceName: 'GarminAPI', userID: 'garmin-user-1' }),
                    ref: tokenRef,
                }],
                empty: false,
            });

            const healthResults = Array.from({ length: 129 }, (_, index) => ({
                input: {
                    sourceRecordType: 'garmin_body_composition',
                    sourceRecordKey: `body-${index}`,
                    revision: {
                        order: 1_777_424_460_000,
                        token: `${index}`.padStart(64, '0'),
                    },
                },
                observedAtMs: 1_777_424_400_000 + index,
            }));

            hoisted.processGarminHealthQueueItem.mockResolvedValue({
                healthResults,
                lifecycleGuards: await hoisted.captureActiveGarminHealthWriteLifecycleGuards(),
                continuation: {
                    payloadDigest: 'd'.repeat(64),
                    receivedAtMs: 1_777_424_460_000,
                    startIndex: 0,
                    recordsWritten: 0,
                    recordsUnchanged: 0,
                    recordsStale: 0,
                },
            });

            const queueState: Record<string, unknown> = {
                id: 'garmin-health-large-callback',
                queueRevision: 'garmin-health-revision-1',
                dateCreated: 1_700_000_000_000,
                dispatchedToCloudTask: 1_700_000_000_500,
                processed: false,
                provider: 'GarminAPI',
                userID: 'test-user-uid',
                providerUserId: 'garmin-user-1',
                retryCount: 0,
                type: 'garmin_ping',
                garminSummaryType: 'bodyComps',
                callbackURL: 'https://apis.garmin.com/wellness-api/rest/bodyComps?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token',
            };

            const update = vi.fn(async (data: Record<string, unknown>) => {
                Object.assign(queueState, data);
            });

            const queueRef = {
                parent: { id: 'sleepSyncQueue' },
                get: vi.fn(async () => ({
                    exists: true,
                    data: () => ({ ...queueState }),
                })),
                update,
            };

            const queueItem = {
                ...queueState,
                ref: queueRef,
            } as unknown as SleepSyncQueueItemInterface;

            hoisted.claimSleepQueueRevision.mockImplementationOnce(async (
                _item: SleepSyncQueueItemInterface,
                _userID: string,
                processingOwner: string,
            ) => {
                queueState.processingOwner = processingOwner;
                queueState.processingRevision = `revision:${queueState.queueRevision}`;
                queueState.processingLeaseExpiresAt = Date.now() + (20 * 60 * 1000);

                return 'claimed';
            });

            const result = await processSleepSyncQueueItem(queueItem);

            expect(result).toBe(QueueResult.Processed);
            expect(hoisted.replaceHealthSourceRecord).toHaveBeenCalledTimes(129);
            expect(update.mock.calls
                .map(call => call[0].garminHealthWriteCursor)
                .filter(cursor => cursor !== undefined)).toEqual([32, 64, 96, 128]);
            expect(update).toHaveBeenLastCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'success',
                healthRecordsWritten: 129,
                callbackURL: 'DELETE_SENTINEL',
            }));
            expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('hands a slow Garmin Health callback to a new durable queue revision', async () => {
        vi.useFakeTimers();
        const startedAtMs = Date.parse('2026-04-29T06:00:00.000Z');
        vi.setSystemTime(startedAtMs);

        try {
            const tokenRef = {
                get: vi.fn(),
                parent: { parent: { id: 'test-user-uid' } },
            };

            hoisted.tokenRootGet.mockResolvedValue({
                docs: [{
                    id: 'garmin-token-1',
                    data: () => ({ serviceName: 'GarminAPI', userID: 'garmin-user-1' }),
                    ref: tokenRef,
                }],
                empty: false,
            });

            const healthResults = Array.from({ length: 65 }, (_, index) => ({
                input: {
                    sourceRecordType: 'garmin_blood_pressure',
                    sourceRecordKey: `blood-pressure-${index}`,
                    revision: {
                        order: 1_777_424_460_000,
                        token: `${index}`.padStart(64, '0'),
                    },
                },
                observedAtMs: 1_777_424_400_000 + index,
            }));

            hoisted.processGarminHealthQueueItem.mockResolvedValue({
                healthResults,
                lifecycleGuards: await hoisted.captureActiveGarminHealthWriteLifecycleGuards(),
                continuation: {
                    payloadDigest: 'e'.repeat(64),
                    receivedAtMs: 1_777_424_460_000,
                    startIndex: 0,
                    recordsWritten: 0,
                    recordsUnchanged: 0,
                    recordsStale: 0,
                },
            });
            let writes = 0;
            hoisted.replaceHealthSourceRecord.mockImplementation(async () => {
                writes += 1;

                if (writes === GARMIN_HEALTH_WRITE_BATCH_SIZE) {
                    vi.setSystemTime(startedAtMs + GARMIN_HEALTH_CONTINUATION_BUDGET_MS);
                }

                return {
                    status: 'written',
                    sourceRecordId: `health-record-${writes}`,
                    sourceRecord: null,
                    chunksWritten: 0,
                    chunksDeleted: 0,
                };
            });

            const queueState: Record<string, unknown> = {
                id: 'garmin-health-slow-callback',
                queueRevision: 'garmin-health-revision-1',
                dateCreated: 1_700_000_000_000,
                dispatchedToCloudTask: 1_700_000_000_500,
                processed: false,
                provider: 'GarminAPI',
                userID: 'test-user-uid',
                providerUserId: 'garmin-user-1',
                retryCount: 0,
                type: 'garmin_ping',
                garminSummaryType: 'bloodPressures',
                callbackURL: 'https://apis.garmin.com/wellness-api/rest/bloodPressures?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token',
            };

            const update = vi.fn(async (data: Record<string, unknown>) => {
                Object.assign(queueState, data);
            });

            const queueRef = {
                parent: { id: 'sleepSyncQueue' },
                get: vi.fn(async () => ({
                    exists: true,
                    data: () => ({ ...queueState }),
                })),
                update,
            };

            const queueItem = {
                ...queueState,
                ref: queueRef,
            } as unknown as SleepSyncQueueItemInterface;

            hoisted.claimSleepQueueRevision.mockImplementationOnce(async (
                _item: SleepSyncQueueItemInterface,
                _userID: string,
                processingOwner: string,
            ) => {
                queueState.processingOwner = processingOwner;
                queueState.processingRevision = `revision:${queueState.queueRevision}`;
                queueState.processingLeaseExpiresAt = startedAtMs + (20 * 60 * 1000);

                return 'claimed';
            });

            const result = await processSleepSyncQueueItem(queueItem);

            expect(result).toBe(QueueResult.HealthContinuationScheduled);
            expect(hoisted.replaceHealthSourceRecord).toHaveBeenCalledTimes(32);
            expect(queueState).toMatchObject({
                garminHealthWriteCursor: 32,
                garminHealthPayloadDigest: 'e'.repeat(64),
                garminHealthRecordsWritten: 32,
                processed: false,
            });
            expect(queueState.queueRevision).not.toBe('garmin-health-revision-1');
            expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledWith(
                'garmin-health-slow-callback',
                1_700_000_000_000,
                undefined,
                {
                    queueRevision: queueState.queueRevision,
                    queueDateCreated: 1_700_000_000_000,
                },
            );
            expect(hoisted.updateHealthSyncState).not.toHaveBeenCalled();
            expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ processed: true }));

            hoisted.processGarminHealthQueueItem.mockResolvedValueOnce({
                healthResults,
                lifecycleGuards: await hoisted.captureActiveGarminHealthWriteLifecycleGuards(),
                continuation: {
                    payloadDigest: 'e'.repeat(64),
                    receivedAtMs: 1_777_424_460_000,
                    startIndex: 32,
                    recordsWritten: 32,
                    recordsUnchanged: 0,
                    recordsStale: 0,
                },
            });
            hoisted.claimSleepQueueRevision.mockImplementationOnce(async (
                _item: SleepSyncQueueItemInterface,
                _userID: string,
                processingOwner: string,
            ) => {
                queueState.processingOwner = processingOwner;
                queueState.processingRevision = `revision:${queueState.queueRevision}`;
                queueState.processingLeaseExpiresAt = Date.now() + (20 * 60 * 1000);

                return 'claimed';
            });

            const continuedResult = await processSleepSyncQueueItem({
                ...queueState,
                ref: queueRef,
            } as unknown as SleepSyncQueueItemInterface);

            expect(continuedResult).toBe(QueueResult.Processed);
            expect(hoisted.replaceHealthSourceRecord).toHaveBeenCalledTimes(65);
            expect(update).toHaveBeenLastCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'success',
                healthRecordsWritten: 65,
                callbackURL: 'DELETE_SENTINEL',
            }));
        } finally {
            vi.useRealTimers();
        }
    });

    it('immediately dispatches a durable Garmin Ping batch fan-out and removes its callback credentials', async () => {
        const callbackURLs = [
            'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token-1',
            'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424460&uploadEndTimeInSeconds=1777424520&token=garmin-token-2',
        ];

        const tokenRef = {
            parent: { parent: { id: 'test-user-uid' } },
            get: vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({
                    serviceName: ServiceNames.GarminAPI,
                    userID: 'garmin-user-1',
                }),
            }),
        };

        const tokenSnapshot = {
            id: 'garmin-token-1',
            data: () => ({
                serviceName: ServiceNames.GarminAPI,
                userID: 'garmin-user-1',
            }),
            ref: tokenRef,
        };

        hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });
        hoisted.captureActiveGarminHealthWriteLifecycleGuards.mockResolvedValue({
            requiredExistingDocumentRef: tokenRef,
            requiredExistingTokenCredential: { accessToken: 'garmin-access-token' },
            requiredDocumentFieldValues: undefined,
            additionalRequiredDocumentFieldValues: [],
            providerUserId: 'garmin-user-1',
            providerIdentityPinned: true,
            tokenCredentialGeneration: null,
            rootOAuthCredentialGeneration: null,
            connectionStateGeneration: null,
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'garmin-health-ping-batch',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'GarminAPI',
            userID: 'test-user-uid',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_ping_batch',
            garminSummaryType: 'dailies',
            garminCallbackURLs: callbackURLs,
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.docSet).toHaveBeenCalledTimes(2);
        expect(hoisted.docSet.mock.calls).toEqual(expect.arrayContaining(
            callbackURLs.map(callbackURL => [expect.objectContaining({
                type: 'garmin_ping',
                callbackURL,
                userID: 'test-user-uid',
            }), { merge: false }]),
        ));
        expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledTimes(2);
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'success',
            callbacksQueued: 2,
            garminCallbackURLs: 'DELETE_SENTINEL',
        }));
    });

    it.each(['TokenRefreshInProgressError', 'TokenRefreshSupersededError'])('logs Garmin %s as INFO and keeps the normal retry', async name => {
        hoisted.tokenRootGet.mockResolvedValue({ docs: [{ id: 'garmin-token-1',
            data: () => ({ serviceName: ServiceNames.GarminAPI, userID: 'garmin-user-1' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        }], empty: false });
        hoisted.processGarminHealthQueueItem.mockImplementationOnce(async (_item, _token, _user, _guards, _onGuards, onStage: (stage: string) => void) => {
            onStage('token_refresh');
            throw Object.assign(new Error('private-refresh-token'), { name });
        });
        const update = vi.fn().mockResolvedValue(undefined);
        const id = 'garmin-refresh-contention';

        const row = {
            id, dateCreated: 1_700_000_000_000, dispatchedToCloudTask: 1_700_000_000_500,
            processed: false, provider: 'GarminAPI' as const, userID: 'test-user-uid', providerUserId: 'garmin-user-1',
            retryCount: 0, type: 'garmin_ping' as const, garminSummaryType: 'dailies' as const,
            callbackURL: 'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=private-callback-token',
        };

        // SAFETY: the stub implements the queue collection identity, live snapshot read and update used by the guarded retry.
        const ref = { parent: { id: 'sleepSyncQueue' }, get: async () => ({ exists: true, data: () => ({ ...row }) }), update } as admin.firestore.DocumentReference;

        const result = await processSleepSyncQueueItem({ ...row, ref });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.loggerInfo).toHaveBeenCalledWith(
            `[SleepSync] Queue item ${id} encountered token refresh contention`, {
                queueItemId: id, provider: 'GarminAPI', errorName: name, errorCode: 'garmin_health_processing_failed',
                failureStage: 'token_refresh', failureCategory: 'expected_contention', processingElapsedMs: expect.any(Number),
            },
        );
        expect(hoisted.loggerError).not.toHaveBeenCalledWith(`[SleepSync] Queue item ${id} failed`, expect.anything());
        expect(JSON.stringify(hoisted.loggerInfo.mock.calls)).not.toContain('private-refresh-token');
        expect(hoisted.loggerInfo).toHaveBeenCalledWith('[HealthSleep]', expect.objectContaining({
            provider: 'GarminAPI', event: 'retry_transition', outcome: 'expected_contention',
        }));
        expect(hoisted.loggerInfo).not.toHaveBeenCalledWith('[HealthSleep]', expect.objectContaining({ event: 'retry_transition', outcome: 'retry' }));
        expect(update).toHaveBeenCalledWith(expect.objectContaining({ retryCount: 1, dispatchedToCloudTask: null,
            errors: [expect.objectContaining({ error: 'Garmin Health callback request failed.' })] }));
        expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ processed: true }));
    });

    it.each(['callback_request', 'health_write', 'sync_state_write'] as const)(
        'logs the original Garmin %s failure separately from a failure-state write error and still retries', async stage => {
            hoisted.tokenRootGet.mockResolvedValue({ docs: [{ id: 'garmin-token-1',
                data: () => ({ serviceName: ServiceNames.GarminAPI, userID: 'garmin-user-1' }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            }], empty: false });

            const primaryError = stage === 'callback_request' ? new GarminHealthRequestError(503)
                : Object.assign(new Error('private-primary-token/path'), { code: 10 });

            if (stage === 'callback_request') {
                hoisted.processGarminHealthQueueItem.mockImplementationOnce(async (...args: unknown[]) => {
                    (args[5] as (stage: string) => void)(stage);
                    throw primaryError;
                });
            } else if (stage === 'health_write') {
                hoisted.processGarminHealthQueueItem.mockResolvedValueOnce({
                    healthResults: [{ input: { sourceRecordKind: 'daily_summary', metrics: [] }, observedAtMs: 1_777_424_400_000 }],
                    lifecycleGuards: await hoisted.captureActiveGarminHealthWriteLifecycleGuards(),
                    continuation: null,
                });
                hoisted.replaceHealthSourceRecord.mockRejectedValueOnce(primaryError);
            } else {
                hoisted.updateHealthSyncState.mockRejectedValueOnce(primaryError);
            }

            hoisted.updateHealthSyncState.mockRejectedValueOnce(Object.assign(
                new Error('private-secondary-health/path'), { code: 14, details: 'private-details', cause: primaryError },
            ));
            const update = vi.fn().mockResolvedValue(undefined);
            const id = 'garmin-diagnostics-' + stage;

            const result = await processSleepSyncQueueItem({
                id, dateCreated: 1_700_000_000_000, dispatchedToCloudTask: 1_700_000_000_500,
                processed: false, provider: 'GarminAPI', userID: 'test-user-uid', providerUserId: 'garmin-user-1',
                retryCount: 0, type: 'garmin_ping', garminSummaryType: 'dailies',
                callbackURL: 'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=private-callback-token',
                ref: { update } as unknown as admin.firestore.DocumentReference,
            });

            expect(result).toBe(QueueResult.RetryIncremented);
            expect(hoisted.loggerError).toHaveBeenCalledWith(
                '[HealthSync] Failed to record provider Health sync failure.', expect.objectContaining({
                    queueItemId: id, provider: 'GarminAPI', failure: 'garmin_health_state_write_failed',
                    failureStage: 'failure_state_write', failureCategory: 'rpc_error', rpcStatusCode: 14,
                }),
            );
            const primaryLog = hoisted.loggerError.mock.calls.find(([message]) => message === `[SleepSync] Queue item ${id} failed`);
            expect(primaryLog?.[1]).toMatchObject({ queueItemId: id, provider: 'GarminAPI', failureStage: stage,
                ...(stage === 'callback_request' ? { failureCategory: 'provider_http_error', providerStatusCode: 503 }
                    : { failureCategory: 'rpc_error', rpcStatusCode: 10 }), processingElapsedMs: expect.any(Number) });

            if (stage !== 'callback_request') expect(primaryLog?.[1]).not.toHaveProperty('providerStatusCode');
            expect(update).toHaveBeenCalledWith(expect.objectContaining({ retryCount: 1,
                dispatchedToCloudTask: null, errors: [expect.objectContaining({ error: 'Garmin Health callback request failed.' })] }));
            expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ processed: true }));
            expect(hoisted.processGarminHealthQueueItem).toHaveBeenCalledOnce();
            expect(hoisted.releaseSleepQueueRevision).toHaveBeenCalledOnce();
            expect(JSON.stringify(hoisted.loggerError.mock.calls)).not.toContain('private');
        },
    );

    it('uses refreshed Garmin lifecycle guards when recording callback permission failure', async () => {
        const tokenRef = { parent: { parent: { id: 'test-user-uid' } } };
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'garmin-token-1',
                data: () => ({ serviceName: ServiceNames.GarminAPI, userID: 'garmin-user-1' }),
                ref: tokenRef,
            }],
            empty: false,
        });
        const initialGuards = await hoisted.captureActiveGarminHealthWriteLifecycleGuards();

        const refreshedGuards = {
            ...initialGuards,
            requiredExistingTokenCredential: {
                ...initialGuards.requiredExistingTokenCredential,
                accessToken: 'refreshed-garmin-access-token',
            },
        };

        hoisted.processGarminHealthQueueItem.mockImplementationOnce(
            async (...args: unknown[]) => {
                (args[4] as (guards: unknown) => void)(refreshedGuards);
                throw new GarminHealthPermissionError('test-user-uid');
            },
        );
        const update = vi.fn().mockResolvedValue(undefined);

        await processSleepSyncQueueItem({
            id: 'garmin-health-refreshed-permission',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'GarminAPI',
            userID: 'test-user-uid',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_ping',
            garminSummaryType: 'dailies',
            callbackURL: 'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token',
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(hoisted.updateHealthSyncState).toHaveBeenCalledWith(
            'test-user-uid',
            'GarminAPI',
            expect.objectContaining({ status: 'permission_missing' }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingTokenCredential:
                    refreshedGuards.requiredExistingTokenCredential,
                additionalRequiredDocumentFieldValues: expect.arrayContaining([
                    expect.objectContaining({
                        expectedFields: expect.objectContaining({
                            processed: false,
                            userID: 'test-user-uid',
                            dateCreated: 1_700_000_000_000,
                            processingOwner: expect.any(String),
                            processingRevision: 'legacy-date:1700000000000',
                        }),
                    }),
                ]),
            }),
        );
    });

    it.each([
        undefined,
        {
            summaryType: 'dailies', summaryIndex: 2, field: 'averageStressLevel',
            reason: 'out_of_range', valueType: 'number', numericValue: -2,
            valueDisposition: 'included', sampleOffsetSeconds: null,
        },
        {
            summaryType: 'dailies', summaryIndex: 1, field: 'maxStressLevel',
            reason: 'out_of_range', valueType: 'number', numericValue: -1,
            valueDisposition: 'included', sampleOffsetSeconds: null,
        },
        {
            summaryType: 'stressDetails', summaryIndex: 6, field: 'timeOffsetStressLevelValues',
            reason: 'unsupported_stress_code', valueType: 'number', numericValue: 0,
            valueDisposition: 'included', sampleOffsetSeconds: 180,
        },
        {
            summaryType: 'skinTemp', summaryIndex: 0, field: 'durationInSeconds',
            reason: 'negative_duration', valueType: 'number', numericValue: -16_920,
            valueDisposition: 'included', sampleOffsetSeconds: null,
        },
    ] as const)('logs only safe diagnostics and records a lifecycle-guarded Health failure before DLQ (%#)', async diagnostic => {
        const tokenRef = { parent: { parent: { id: 'test-user-uid' } } };
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'garmin-token-1',
                data: () => ({ serviceName: ServiceNames.GarminAPI, userID: 'garmin-user-1' }),
                ref: tokenRef,
            }],
            empty: false,
        });
        const initialGuards = await hoisted.captureActiveGarminHealthWriteLifecycleGuards();

        const refreshedGuards = {
            ...initialGuards,
            requiredExistingTokenCredential: {
                ...initialGuards.requiredExistingTokenCredential,
                accessToken: 'refreshed-garmin-access-token',
            },
        };

        hoisted.processGarminHealthQueueItem.mockImplementationOnce(
            async (...args: unknown[]) => {
                (args[4] as (guards: unknown) => void)(refreshedGuards);
                throw Object.assign(new GarminHealthValidationError('Invalid Garmin Health response.', diagnostic), {
                    response: { accessToken: 'must-not-appear-in-logs' },
                });
            },
        );
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'garmin-health-invalid-response',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'GarminAPI',
            userID: 'test-user-uid',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_ping',
            garminSummaryType: diagnostic?.summaryType ?? 'bodyComps',
            callbackURL: `https://apis.garmin.com/wellness-api/rest/${diagnostic?.summaryType ?? 'bodyComps'}?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token`,
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[HealthSync][Garmin] Queue item garmin-health-invalid-response contains an invalid provider response; moving to DLQ',
            {
                queueItemId: 'garmin-health-invalid-response',
                code: 'garmin_health_invalid_response',
                validation: diagnostic ?? null,
            },
        );
        const loggedWarnings = JSON.stringify(hoisted.loggerWarn.mock.calls);
        expect(loggedWarnings).not.toContain('must-not-appear-in-logs');
        expect(loggedWarnings).not.toContain('refreshed-garmin-access-token');
        expect(loggedWarnings).not.toContain('https://apis.garmin.com');
        expect(hoisted.updateHealthSyncState).toHaveBeenCalledWith(
            'test-user-uid',
            'GarminAPI',
            {
                status: 'failed',
                lastErrorCode: 'garmin_health_invalid_response',
            },
            expect.any(Number),
            expect.objectContaining({
                requiredExistingTokenCredential:
                    refreshedGuards.requiredExistingTokenCredential,
                additionalRequiredDocumentFieldValues: expect.arrayContaining([
                    expect.objectContaining({
                        expectedFields: expect.objectContaining({
                            processed: false,
                            userID: 'test-user-uid',
                            dateCreated: 1_700_000_000_000,
                            processingOwner: expect.any(String),
                            processingRevision: 'legacy-date:1700000000000',
                        }),
                    }),
                ]),
            }),
        );
        expect(hoisted.updateHealthSyncState.mock.invocationCallOrder[0])
            .toBeLessThan(hoisted.batchSet.mock.invocationCallOrder[0]);
    });

    it('skips an invalid Garmin response when its Health lifecycle guard is stale', async () => {
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'garmin-token-1',
                data: () => ({ serviceName: ServiceNames.GarminAPI, userID: 'garmin-user-1' }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            }],
            empty: false,
        });
        hoisted.processGarminHealthQueueItem.mockRejectedValueOnce(
            new GarminHealthValidationError('Invalid Garmin Health response.'),
        );
        hoisted.updateHealthSyncState.mockResolvedValueOnce(false);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'garmin-health-invalid-response-stale-lifecycle',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'GarminAPI',
            userID: 'test-user-uid',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_ping',
            garminSummaryType: 'bodyComps',
            callbackURL: 'https://apis.garmin.com/wellness-api/rest/bodyComps?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token',
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
        }));
        expect(hoisted.batchSet).not.toHaveBeenCalled();
    });

    it('skips superseded Garmin Health OAuth generations instead of deferring them as disconnects', async () => {
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'garmin-token-1',
                data: () => ({ serviceName: ServiceNames.GarminAPI, userID: 'garmin-user-1' }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            }],
            empty: false,
        });
        hoisted.processGarminHealthQueueItem.mockRejectedValueOnce(Object.assign(
            new Error('Inactive credential.'),
            {
                name: 'TokenUseSkippedForPendingDisconnectError',
                firebaseUserID: 'test-user-uid',
                serviceName: ServiceNames.GarminAPI,
                reason: 'inactive_oauth_credential',
            },
        ));
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'garmin-health-stale-oauth-generation',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'GarminAPI',
            userID: 'test-user-uid',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_ping',
            garminSummaryType: 'dailies',
            callbackURL: 'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token',
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
        }));
    });

    it('skips stale Garmin Health queue fences before provider I/O', async () => {
        hoisted.captureActiveGarminHealthWriteLifecycleGuards.mockResolvedValueOnce({
            ...(await hoisted.captureActiveGarminHealthWriteLifecycleGuards()),
            connectionStateGeneration: 'new-connection-generation',
        });
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'garmin-token-1',
                data: () => ({ serviceName: 'GarminAPI', userID: 'garmin-user-1' }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            }],
            empty: false,
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'stale-garmin-health-ping',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'GarminAPI',
            userID: 'test-user-uid',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_ping',
            garminSummaryType: 'dailies',
            garminHealthConnectionStateGeneration: 'old-connection-generation',
            callbackURL: 'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token',
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.processGarminHealthQueueItem).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
        }));
    });

    it('prefixes Suunto sleep poll access tokens with Bearer', async () => {
        const initialGuards = {
            requiredExistingDocumentRef: { path: 'suunto-token' },
            requiredExistingTokenCredential: {
                accessToken: 'expired-suunto-access-token',
                credentialGeneration: 'credential-generation-1',
            },
            requiredDocumentFieldValues: {
                documentRef: { path: 'suunto-binding' },
                expectedFields: { authorizationSource: 'oauth_callback' },
            },
            additionalRequiredDocumentFieldValues: [],
        };

        const refreshedGuards = {
            ...initialGuards,
            requiredExistingTokenCredential: {
                accessToken: 'raw-suunto-access-token',
                credentialGeneration: 'credential-generation-1',
            },
        };

        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards
            .mockResolvedValueOnce(initialGuards)
            .mockResolvedValueOnce(refreshedGuards);
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'raw-suunto-access-token',
            userName: 'suunto-user-1',
        });
        hoisted.requestGet.mockResolvedValue({ samples: [] });
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-user-1',
                data: () => ({
                    serviceName: 'SuuntoApp',
                    userName: 'suunto-user-1',
                }),
                ref: {
                    parent: {
                        parent: {
                            id: 'test-user-uid',
                        },
                    },
                },
            }],
            empty: false,
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-poll',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: {
                update,
            } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.requestGet).toHaveBeenCalledWith(expect.objectContaining({
            url: 'https://cloudapi.suunto.com/247samples/sleep?from=1777392000000&to=1777478400000',
            headers: expect.objectContaining({
                Authorization: 'Bearer raw-suunto-access-token',
            }),
            json: true,
        }));
        expect(hoisted.upsertSleepSessions).toHaveBeenCalledWith(
            'test-user-uid',
            [],
            expect.any(Number),
            refreshedGuards,
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'success',
        }));
    });

    it.each(['401', '403', 'persistent_403', 'refresh_403', 'changed_lifecycle'] as const)(
        'bounds Suunto Sleep OAuth recovery and fences persistence (%s)', async scenario => {
            const tokenSnapshot = {
                id: 'suunto-user-1',
                data: () => ({ serviceName: ServiceNames.SuuntoApp, userName: 'suunto-user-1' }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            };

            hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });
            const initialGuards = await hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards();
            hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockClear();

            const rotatedGuards = { ...initialGuards, requiredExistingTokenCredential: {
                ...initialGuards.requiredExistingTokenCredential, accessToken: 'new-token',
            } };

            hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(rotatedGuards)
                .mockResolvedValueOnce(initialGuards).mockResolvedValueOnce(initialGuards);
            hoisted.getTokenData.mockResolvedValueOnce({ accessToken: 'old-token', userName: 'suunto-user-1' })
                .mockResolvedValue({ accessToken: 'new-token', userName: 'suunto-user-1' });
            const statusCode = scenario === '401' ? 401 : 403;
            hoisted.requestGet.mockRejectedValueOnce(Object.assign(new Error('resource rejected'), { statusCode }))
                .mockResolvedValue({ samples: [] });

            if (scenario === 'persistent_403') hoisted.requestGet.mockRejectedValue(Object.assign(new Error('rejected again'), { statusCode: 403 }));

            if (scenario === 'refresh_403') hoisted.getTokenData.mockRejectedValueOnce(Object.assign(new Error('refresh rejected'), { statusCode: 403 }));

            if (scenario === 'changed_lifecycle') hoisted.areSuuntoWebhookWriteLifecycleGuardsContinuous
                .mockReturnValueOnce(true).mockReturnValue(false);
            const update = vi.fn().mockResolvedValue(undefined);

            const result = await processSleepSyncQueueItem({
                id: 'suunto-auth-recovery', dateCreated: 1_700_000_000_000,
                processed: false, provider: 'SuuntoApp', userID: 'test-user-uid', providerUserId: 'suunto-user-1',
                retryCount: 0, type: 'suunto_poll', rangeStartMs: 1_777_392_000_000, rangeEndMs: 1_777_478_400_000,
                ref: { update } as unknown as admin.firestore.DocumentReference,
            });

            expect(hoisted.getTokenData).toHaveBeenCalledTimes(2);
            expect(hoisted.getTokenData).toHaveBeenNthCalledWith(2, tokenSnapshot, ServiceNames.SuuntoApp, true);
            const success = scenario === '401' || scenario === '403';
            expect(hoisted.requestGet).toHaveBeenCalledTimes(scenario === 'refresh_403' || scenario === 'changed_lifecycle' ? 1 : 2);

            if (success) {
                expect(result).toBe(QueueResult.Processed);
                expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, expect.objectContaining({
                    headers: expect.objectContaining({ Authorization: 'Bearer new-token' }),
                }));
                expect(hoisted.upsertSleepSessions).toHaveBeenCalledWith('test-user-uid', [], expect.any(Number), rotatedGuards);
                expect(update).toHaveBeenCalledWith(expect.objectContaining({ processed: true, resultStatus: 'success' }));
            } else {
                expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
                expect(result).toBe(scenario === 'changed_lifecycle' ? QueueResult.Processed : QueueResult.RetryIncremented);
                expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ resultStatus: 'success' }));
            }
        });

    it('rebases a same-generation Suunto credential rotation before finalizing an embedded Sleep webhook', async () => {
        const tokenSnapshot = {
            id: 'suunto-user-1',
            data: () => ({
                serviceName: ServiceNames.SuuntoApp,
                userName: 'suunto-user-1',
            }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        const initialGuards = {
            requiredExistingDocumentRef: tokenSnapshot.ref,
            requiredExistingTokenCredential: {
                accessToken: 'old-access-token',
                credentialGeneration: 'credential-generation-1',
            },
            requiredDocumentFieldValues: {
                documentRef: { path: 'suunto-binding' },
                expectedFields: { authorizationSource: 'oauth_callback' },
            },
            additionalRequiredDocumentFieldValues: [],
        };

        const rotatedGuards = {
            ...initialGuards,
            requiredExistingTokenCredential: {
                accessToken: 'rotated-access-token',
                credentialGeneration: 'credential-generation-1',
            },
        };

        hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });
        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(initialGuards);
        hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(rotatedGuards);
        hoisted.upsertSleepSessions
            .mockResolvedValueOnce({ written: 0, skipped: 0, lifecycleGuardSkipped: true })
            .mockResolvedValueOnce({ written: 1, skipped: 0 });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-rotated-webhook',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_webhook',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            payload: { samples: [] },
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.upsertSleepSessions).toHaveBeenCalledTimes(2);
        expect(hoisted.upsertSleepSessions).toHaveBeenLastCalledWith(
            'test-user-uid',
            [],
            expect.any(Number),
            rotatedGuards,
        );
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith(
            'test-user-uid',
            'SuuntoApp',
            expect.objectContaining({ status: 'ready' }),
            expect.any(Number),
            rotatedGuards,
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'success',
        }));
    });

    it('drops an embedded Sleep webhook when account authority changed after admission', async () => {
        const tokenSnapshot = {
            id: 'suunto-user-1',
            data: () => ({
                serviceName: ServiceNames.SuuntoApp,
                userName: 'suunto-user-1',
            }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });
        hoisted.getSuuntoWebhookWriteLifecycleAuthorityDigest.mockReturnValue('b'.repeat(64));
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-superseded-webhook-authority',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_webhook',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            payload: { samples: [{ SleepId: 123 }] },
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
        }));
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
    });

    it('does not call the provider after a Sleep queue revision is superseded', async () => {
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-token-1',
                data: () => ({
                    serviceName: 'SuuntoApp',
                    userName: 'suunto-user-1',
                }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            }],
            empty: false,
        });
        hoisted.claimSleepQueueRevision.mockResolvedValueOnce('superseded');

        await expect(processSleepSyncQueueItem({
            id: 'suunto-superseded-revision',
            dateCreated: 1_700_000_000_000,
            queueRevision: 'revision-1',
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: { parent: { id: 'sleepSyncQueue' } } as unknown as admin.firestore.DocumentReference,
        })).resolves.toBe(QueueResult.Processed);

        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.releaseSleepQueueRevision).not.toHaveBeenCalled();
    });

    it('fails retryably while another worker owns the Sleep queue revision', async () => {
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-token-1',
                data: () => ({
                    serviceName: 'SuuntoApp',
                    userName: 'suunto-user-1',
                }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            }],
            empty: false,
        });
        hoisted.claimSleepQueueRevision.mockResolvedValueOnce('busy');

        await expect(processSleepSyncQueueItem({
            id: 'suunto-busy-revision',
            dateCreated: 1_700_000_000_000,
            queueRevision: 'revision-1',
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: { parent: { id: 'sleepSyncQueue' } } as unknown as admin.firestore.DocumentReference,
        })).rejects.toMatchObject({
            name: 'ProviderOperationStillInFlightError',
            code: 'unavailable',
        });

        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.releaseSleepQueueRevision).not.toHaveBeenCalled();
    });

    it('does not inherit another worker lease from the queue snapshot', async () => {
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-token-1',
                data: () => ({
                    serviceName: 'SuuntoApp',
                    userName: 'suunto-user-1',
                }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            }],
            empty: false,
        });
        hoisted.claimSleepQueueRevision.mockResolvedValueOnce('busy');

        const queueItem = {
            id: 'suunto-busy-persisted-lease',
            dateCreated: 1_700_000_000_000,
            queueRevision: 'revision-1',
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false as const,
            provider: 'SuuntoApp' as const,
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_poll' as const,
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            processingOwner: 'other-worker',
            processingRevision: 'revision:revision-1',
            processingLeaseExpiresAt: Date.now() + 60_000,
            ref: { parent: { id: 'sleepSyncQueue' } } as unknown as admin.firestore.DocumentReference,
        };

        await expect(processSleepSyncQueueItem(queueItem)).rejects.toMatchObject({
            name: 'ProviderOperationStillInFlightError',
        });

        expect(hoisted.claimSleepQueueRevision).toHaveBeenCalledWith(
            expect.not.objectContaining({
                processingOwner: 'other-worker',
                processingRevision: 'revision:revision-1',
            }),
            'test-user-uid',
            expect.any(String),
        );
    });

    it('keeps the fullest Suunto sample when a poll returns interim and final records for the same sleep id', async () => {
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'raw-suunto-access-token',
            userName: 'suunto-user-1',
        });
        hoisted.requestGet.mockResolvedValue([
            {
                timestamp: '2026-04-28T21:51:00.000+03:00',
                entryData: {
                    SleepId: 1777402260,
                    DateTime: '2026-04-28T21:51:00.000+03:00',
                    IsNap: true,
                    Duration: 2040,
                    DeepSleepDuration: 0,
                    LightSleepDuration: 0,
                    REMSleepDuration: 0,
                    WakeAfterSleepOnsetDuration: 0,
                },
            },
            {
                timestamp: '2026-04-28T21:51:00.000+03:00',
                entryData: {
                    SleepId: 1777402260,
                    DateTime: '2026-04-28T21:51:00.000+03:00',
                    IsNap: false,
                    Duration: 34260,
                    DeepSleepDuration: 6210,
                    LightSleepDuration: 20070,
                    REMSleepDuration: 7020,
                    WakeAfterSleepOnsetDuration: 960,
                    SleepQualityScore: 67,
                },
            },
        ]);
        hoisted.upsertSleepSessions.mockResolvedValue({ written: 1, skipped: 0 });
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-token-1',
                data: () => ({
                    serviceName: 'SuuntoApp',
                    userName: 'suunto-user-1',
                }),
                ref: {
                    parent: {
                        parent: {
                            id: 'test-user-uid',
                        },
                    },
                },
            }],
            empty: false,
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-poll-with-duplicates',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: {
                update,
            } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.upsertSleepSessions).toHaveBeenCalledWith(
            'test-user-uid',
            [
                expect.objectContaining({
                    sourceSessionKey: '1777402260',
                    session: expect.objectContaining({
                        isNap: false,
                        durationSeconds: 33300,
                        inBedDurationSeconds: 34260,
                        stageDurationsSeconds: expect.objectContaining({
                            deep: 6210,
                            light: 20070,
                            rem: 7020,
                            awake: 960,
                        }),
                        score: expect.objectContaining({
                            value: 67,
                        }),
                    }),
                }),
            ],
            expect.any(Number),
            expect.objectContaining({
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: { authorizationSource: 'oauth_callback' },
                }),
            }),
        );
    });

    it('moves Garmin ping queue items with untrusted callback URLs to DLQ without resolving tokens', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'COROSAPI');

        const queueRef = {
            parent: { id: 'sleepSyncQueue' },
        };

        const result = await processSleepSyncQueueItem({
            id: 'garmin-sleep-bad-callback',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'GarminAPI',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_ping',
            callbackURL: 'https://attacker.example/wellness-api/rest/sleeps?token=garmin-token',
            ref: queueRef as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.objectContaining({
            id: 'garmin-sleep-bad-callback',
        }), expect.objectContaining({
            originalCollection: 'sleepSyncQueue',
            context: 'INVALID_GARMIN_CALLBACK_URL',
            error: expect.stringContaining('Untrusted Garmin callback URL'),
        }));
        expect(hoisted.batchDelete).toHaveBeenCalledWith(queueRef);
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('moves Garmin push queue items to DLQ without persisting payload data', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'COROSAPI');

        const queueRef = {
            parent: { id: 'sleepSyncQueue' },
        };

        const result = await processSleepSyncQueueItem({
            id: 'garmin-sleep-push',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'GarminAPI',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_push',
            payload: { sleeps: [{ summaryId: 'summary-1', startTimeInSeconds: 1760000000 }] },
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.objectContaining({
            id: 'garmin-sleep-push',
        }), expect.objectContaining({
            originalCollection: 'sleepSyncQueue',
            context: 'UNSUPPORTED_GARMIN_PUSH_PAYLOAD',
            error: expect.stringContaining('Garmin push sleep payloads are not accepted'),
        }));
        expect(hoisted.batchDelete).toHaveBeenCalledWith(queueRef);
        expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
    });

    it('marks out-of-scope user queue items processed without resolving tokens', async () => {
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-other-user',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'other-user',
            providerUserId: 'suunto-user-2',
            retryCount: 0,
            type: 'suunto_webhook',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            payload: { samples: [{ SleepId: 123 }] },
            ref: {
                update,
            } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'user_not_allowed',
            userAllowed: false,
            sessionsWritten: 0,
            sessionsSkipped: 0,
        }));
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('moves queue items with unresolved provider users to DLQ instead of retrying Cloud Tasks', async () => {
        hoisted.allowedUserIDs.splice(0, hoisted.allowedUserIDs.length);
        hoisted.collectionGroupGet.mockResolvedValue({
            docs: [],
            empty: true,
        });

        const queueRef = {
            parent: { id: 'sleepSyncQueue' },
        };

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-no-token',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            providerUserId: 'unknown-suunto-user',
            retryCount: 0,
            type: 'suunto_webhook',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            payload: { samples: [{ SleepId: 123 }] },
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.objectContaining({
            id: 'suunto-sleep-no-token',
        }), expect.objectContaining({
            originalCollection: 'sleepSyncQueue',
            context: 'NO_TOKEN_FOUND',
            error: 'No SuuntoApp token found',
        }));
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[SleepSync] Skipping provider work for queue item suunto-sleep-no-token: no matching connected SuuntoApp token; moving to failed_jobs (NO_TOKEN_FOUND).',
        );
        expect(hoisted.loggerWarn.mock.calls.flat().join(' ')).not.toContain('unknown-suunto-user');
        expect(hoisted.batchDelete).toHaveBeenCalledWith(queueRef);
        expect(hoisted.docUpdate).not.toHaveBeenCalled();
    });

    it('describes missing-token Suunto Health work as skipped without changing its DLQ outcome', async () => {
        const queueRef = { parent: { id: 'sleepSyncQueue' } };

        const result = await processSleepSyncQueueItem({
            id: 'suunto-health-no-token',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'private-suunto-account',
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger: 'webhook',
            rangeStartMs: 1_700_000_000_000,
            rangeEndMs: 1_700_086_400_000,
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.loggerWarn).toHaveBeenCalledWith(
            '[SleepSync] Skipping provider work for queue item suunto-health-no-token: no matching connected SuuntoApp token; moving to failed_jobs (NO_TOKEN_FOUND).',
        );
        expect(hoisted.loggerWarn.mock.calls.flat().join(' ')).not.toContain('private-suunto-account');
        expect(hoisted.processSuuntoHealthQueueItem).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
            context: 'NO_TOKEN_FOUND',
            processed: false,
        }));
        expect(hoisted.batchDelete).toHaveBeenCalledWith(queueRef);
    });

    it('drops a previously queued embedded Suunto webhook when its provider-authorized binding is absent', async () => {
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'victim-provider-id',
                data: () => ({
                    userName: 'victim-provider-id',
                    serviceName: ServiceNames.SuuntoApp,
                }),
                ref: {
                    parent: {
                        parent: {
                            id: 'test-user-uid',
                        },
                    },
                },
            }],
            empty: false,
        });
        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(null);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-untrusted-binding',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'victim-provider-id',
            retryCount: 0,
            type: 'suunto_webhook',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            payload: { samples: [{ SleepId: 123 }] },
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards).toHaveBeenCalledWith(
            expect.any(Object),
            'test-user-uid',
            'victim-provider-id',
            expect.objectContaining({ id: 'victim-provider-id' }),
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
            skippedContext: 'USER_OR_PROVIDER_LIFECYCLE_GUARD',
        }));
        expect(hoisted.claimSleepQueueRevision).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.ensureSuuntoWebhookAccountBindingForProviderVerifiedToken).not.toHaveBeenCalled();
    });

    it('provider-verifies legacy Suunto poll work before allowing provider I/O', async () => {
        const tokenSnapshot = {
            id: 'suunto-user-1',
            data: () => ({
                userName: 'suunto-user-1',
                serviceName: ServiceNames.SuuntoApp,
            }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });

        const authorizedGuards = {
            requiredExistingDocumentRef: tokenSnapshot.ref,
            requiredExistingTokenCredential: {
                accessToken: 'raw-suunto-access-token',
                credentialGeneration: 'credential-generation-1',
            },
            requiredDocumentFieldValues: {
                documentRef: { path: 'suunto-binding' },
                expectedFields: { authorizationSource: 'provider_refresh' },
            },
            additionalRequiredDocumentFieldValues: [],
        };

        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards
            .mockResolvedValueOnce(null)
            .mockResolvedValue(authorizedGuards);
        hoisted.ensureSuuntoWebhookAccountBindingForProviderVerifiedToken.mockResolvedValueOnce('created');
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'raw-suunto-access-token',
            userName: 'suunto-user-1',
        });
        hoisted.requestGet.mockResolvedValue({ samples: [] });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-legacy-poll',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: { update } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.ensureSuuntoWebhookAccountBindingForProviderVerifiedToken).toHaveBeenCalledWith(
            expect.any(Object),
            'test-user-uid',
            tokenSnapshot,
        );
        expect(hoisted.requestGet).toHaveBeenCalledOnce();
        expect(hoisted.upsertSleepSessions).toHaveBeenCalledWith(
            'test-user-uid',
            [],
            expect.any(Number),
            authorizedGuards,
        );
    });

    it('moves malformed queue items to DLQ without writing sleep state', async () => {
        hoisted.allowedUserIDs.splice(0, hoisted.allowedUserIDs.length);

        const queueRef = {
            parent: { id: 'sleepSyncQueue' },
        };

        const result = await processSleepSyncQueueItem({
            id: 'malformed-sleep-item',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: undefined,
            providerUserId: undefined,
            retryCount: 0,
            type: 'suunto_webhook',
            userID: 'test-user-uid',
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        } as unknown as SleepSyncQueueItemInterface);

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.objectContaining({
            id: 'malformed-sleep-item',
        }), expect.objectContaining({
            originalCollection: 'sleepSyncQueue',
            context: 'INVALID_SLEEP_QUEUE_ITEM',
            error: 'Malformed sleep sync queue item malformed-sleep-item: invalid provider missing',
        }));
        expect(hoisted.batchDelete).toHaveBeenCalledWith(queueRef);
        expect(hoisted.shouldSkipQueueWorkForDeletedUser).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
    });

    it('rejects partial Garmin Health continuation state before provider I/O', async () => {
        hoisted.allowedUserIDs.splice(0, hoisted.allowedUserIDs.length);
        const queueRef = { parent: { id: 'sleepSyncQueue' } };

        const result = await processSleepSyncQueueItem({
            id: 'malformed-garmin-health-progress',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'GarminAPI',
            providerUserId: 'garmin-user-1',
            retryCount: 0,
            type: 'garmin_ping',
            garminSummaryType: 'bodyComps',
            garminHealthWriteCursor: 32,
            callbackURL: 'https://apis.garmin.com/wellness-api/rest/bodyComps?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-token',
            userID: 'test-user-uid',
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
            context: 'INVALID_SLEEP_QUEUE_ITEM',
            error: expect.stringContaining('invalid write progress'),
        }));
        expect(hoisted.processGarminHealthQueueItem).not.toHaveBeenCalled();
        expect(hoisted.tokenRootGet).not.toHaveBeenCalled();
        expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
    });

    it('rejects Suunto Health queue work without a recognized trigger', async () => {
        const queueRef = { parent: { id: 'sleepSyncQueue' } };

        const result = await processSleepSyncQueueItem({
            id: 'malformed-suunto-health-trigger',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'SuuntoApp',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_health_poll',
            userID: 'suunto-health-user',
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
            context: 'INVALID_SLEEP_QUEUE_ITEM',
            error: expect.stringContaining('invalid trigger'),
        }));
        expect(hoisted.processSuuntoHealthQueueItem).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
    });

    it('rejects malformed Suunto Health ranges before token resolution', async () => {
        const queueRef = { parent: { id: 'sleepSyncQueue' } };

        const result = await processSleepSyncQueueItem({
            id: 'malformed-suunto-health-range',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'SuuntoApp',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger: 'poll',
            rangeStartMs: 1_700_000_000_000,
            rangeEndMs: 1_700_000_000_000,
            userID: 'suunto-health-user',
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
            context: 'INVALID_SLEEP_QUEUE_ITEM',
            error: expect.stringContaining('invalid range'),
        }));
        expect(hoisted.processSuuntoHealthQueueItem).not.toHaveBeenCalled();
        expect(hoisted.tokenRootGet).not.toHaveBeenCalled();
        expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
    });

    it('rejects oversized Suunto Health provider identifiers before token resolution', async () => {
        const queueRef = { parent: { id: 'sleepSyncQueue' } };

        const result = await processSleepSyncQueueItem({
            id: 'malformed-suunto-health-account',
            dateCreated: 1_700_000_000_000,
            processed: false,
            provider: 'SuuntoApp',
            providerUserId: 'a'.repeat(513),
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger: 'poll',
            rangeStartMs: 1_700_000_000_000,
            rangeEndMs: 1_700_086_400_000,
            userID: 'suunto-health-user',
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
            context: 'INVALID_SLEEP_QUEUE_ITEM',
            error: expect.stringContaining('invalid provider account identifier'),
        }));
        expect(hoisted.processSuuntoHealthQueueItem).not.toHaveBeenCalled();
        expect(hoisted.tokenRootGet).not.toHaveBeenCalled();
        expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
    });

    it('does not let an unclaimed duplicate move an actively leased Sleep revision to DLQ', async () => {
        hoisted.allowedUserIDs.splice(0, hoisted.allowedUserIDs.length);

        const queueRef = {
            parent: { id: 'sleepSyncQueue' },
            get: vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({
                    queueRevision: 'revision-2',
                    dateCreated: 1_700_000_000_000,
                    processed: false,
                    processingOwner: 'active-worker',
                    processingRevision: 'revision:revision-2',
                    processingLeaseExpiresAt: Number.MAX_SAFE_INTEGER,
                }),
            }),
        };

        const result = await processSleepSyncQueueItem({
            id: 'malformed-sleep-active-lease',
            queueRevision: 'revision-2',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: undefined,
            providerUserId: undefined,
            retryCount: 0,
            type: 'suunto_webhook',
            userID: 'test-user-uid',
            processingOwner: 'active-worker',
            processingRevision: 'revision:revision-2',
            processingLeaseExpiresAt: Number.MAX_SAFE_INTEGER,
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        } as unknown as SleepSyncQueueItemInterface);

        expect(result).toBe(QueueResult.Processed);
        expect(queueRef.get).toHaveBeenCalledOnce();
        expect(hoisted.batchSet).not.toHaveBeenCalled();
        expect(hoisted.batchDelete).not.toHaveBeenCalled();
    });

    it('skips malformed user-scoped queue items before DLQ when account deletion is active', async () => {
        hoisted.allowedUserIDs.splice(0, hoisted.allowedUserIDs.length);
        hoisted.shouldSkipQueueWorkForDeletedUser.mockResolvedValue(true);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'malformed-sleep-deleted-user',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'not_a_sleep_type',
            userID: 'test-user-uid',
            ref: {
                update,
            } as unknown as admin.firestore.DocumentReference,
        } as unknown as SleepSyncQueueItemInterface);

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.shouldSkipQueueWorkForDeletedUser).toHaveBeenCalledWith(
            'test-user-uid',
            'suuntoApp',
            'malformed-sleep-deleted-user',
            'before_sleep_token_resolution',
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'skipped',
            skippedReason: 'user_deleted_or_deleting',
        }));
        expect(hoisted.batchSet).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
    });

    it('skips user-scoped queue items before token resolution when account deletion is active', async () => {
        hoisted.shouldSkipQueueWorkForDeletedUser.mockResolvedValue(true);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-deleted-user',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_webhook',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            payload: { samples: [{ SleepId: 123 }] },
            ref: {
                update,
            } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'skipped',
            skippedReason: 'user_deleted_or_deleting',
            sessionsWritten: 0,
            sessionsSkipped: 0,
        }));
        expect(hoisted.tokenRootGet).not.toHaveBeenCalled();
        expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
        expect(hoisted.getTokenData).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
    });

    it('skips all-user queue items after token resolution but before provider sync when account deletion is active', async () => {
        hoisted.allowedUserIDs.splice(0, hoisted.allowedUserIDs.length);
        hoisted.shouldSkipQueueWorkForDeletedUser.mockResolvedValue(true);
        hoisted.collectionGroupGet.mockResolvedValue({
            docs: [{
                id: 'suunto-token-1',
                data: () => ({
                    userName: 'suunto-user-1',
                    serviceName: 'SuuntoApp',
                }),
                ref: {
                    parent: {
                        parent: {
                            id: 'deleted-user-id',
                        },
                    },
                },
            }],
            empty: false,
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-deleted-user-all',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_webhook',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            payload: { samples: [{ SleepId: 123 }] },
            ref: {
                update,
            } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.collectionGroupGet).toHaveBeenCalled();
        expect(hoisted.getTokenData).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_deleted_or_deleting',
        }));
    });

    it('marks TokenRefreshSkippedForDeletedUserError as skipped instead of retrying', async () => {
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-token-1',
                data: () => ({
                    userName: 'suunto-user-1',
                    serviceName: 'SuuntoApp',
                }),
                ref: {
                    parent: {
                        parent: {
                            id: 'test-user-uid',
                        },
                    },
                },
            }],
            empty: false,
        });
        hoisted.getTokenData.mockRejectedValueOnce(new TokenRefreshSkippedForDeletedUserError(
            'test-user-uid',
            ServiceNames.SuuntoApp,
            'suunto-token-1',
            'before_refresh',
        ));
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-refresh-deleted-user',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: {
                update,
            } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_deleted_or_deleting',
        }));
    });

    it('defers pending-disconnect token use without marking processed or incrementing retries', async () => {
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-token-1',
                data: () => ({
                    userName: 'suunto-user-1',
                    serviceName: 'SuuntoApp',
                }),
                ref: {
                    parent: {
                        parent: {
                            id: 'test-user-uid',
                        },
                    },
                },
            }],
            empty: false,
        });
        hoisted.docGet.mockResolvedValue({
            exists: true,
            data: () => ({
                disconnectState: 'disconnect_pending',
                disconnectGeneration: 'suunto-pending-generation',
            }),
        });

        const pendingDisconnectError = Object.assign(new Error('service disconnect is pending'), {
            name: 'TokenUseSkippedForPendingDisconnectError',
            firebaseUserID: 'test-user-uid',
            serviceName: ServiceNames.SuuntoApp,
        });

        hoisted.getTokenData.mockRejectedValueOnce(pendingDisconnectError);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-pending-disconnect',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: {
                update,
            } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Deferred);
        expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'deferred',
            deferredReason: 'service_disconnect_pending',
            dispatchedToCloudTask: expect.any(Number),
            serviceDisconnectPendingDeferredAt: expect.any(Number),
            sessionsWritten: 0,
            sessionsSkipped: 0,
        }));
        expect(update).not.toHaveBeenCalledWith(expect.objectContaining({
            retryCount: expect.any(Number),
        }));
    });

    it('resolves all-user Suunto queue items with an indexed userName and serviceName token query', async () => {
        hoisted.allowedUserIDs.splice(0, hoisted.allowedUserIDs.length);
        hoisted.collectionGroupGet.mockResolvedValue({
            docs: [{
                id: 'suunto-token-1',
                data: () => ({
                    userName: 'suunto-user-1',
                    serviceName: 'Suunto app',
                }),
                ref: {
                    parent: {
                        parent: {
                            id: 'user-id',
                            parent: {
                                id: 'suuntoAppAccessTokens',
                            },
                        },
                    },
                },
            }],
            empty: false,
        });
        hoisted.upsertSleepSessions.mockResolvedValue({ written: 1, skipped: 0 });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-token',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_webhook',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            payload: {
                samples: [{
                    entryData: {
                        SleepId: 123,
                        DateTime: '2026-04-28T21:51:00.000+03:00',
                        Duration: 28_800,
                    },
                }],
            },
            ref: {
                update,
            } as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.collectionGroupWhere).toHaveBeenCalledWith('userName', '==', 'suunto-user-1');
        expect(hoisted.collectionGroupWhere).toHaveBeenCalledWith('serviceName', '==', ServiceNames.SuuntoApp);
        expect(hoisted.collectionGroupLimit).toHaveBeenCalledWith(1);
        expect(hoisted.upsertSleepSessions).toHaveBeenCalledWith(
            'user-id',
            expect.any(Array),
            expect.any(Number),
            expect.objectContaining({
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: { authorizationSource: 'oauth_callback' },
                }),
            }),
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'success',
            sessionsWritten: 1,
        }));
        expect(hoisted.batchSet).not.toHaveBeenCalled();
    });

    it('moves Suunto queue items to DLQ immediately on terminal invalid_grant without retrying', async () => {
        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-token-1',
                data: () => ({
                    userName: 'suunto-user-1',
                    serviceName: 'SuuntoApp',
                }),
                ref: {
                    parent: {
                        parent: {
                            id: 'test-user-uid',
                        },
                    },
                },
            }],
            empty: false,
        });
        hoisted.getTokenData.mockRejectedValueOnce(new TerminalServiceAuthError(
            ServiceNames.SuuntoApp,
            'test-user-uid',
            'suunto-user-1',
            400,
            'invalid_grant',
            'User no longer active/connected with the partner',
            new Error('400 invalid_grant'),
        ));

        const queueRef = {
            parent: { id: 'sleepSyncQueue' },
            update: vi.fn(),
        };

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-invalid-grant',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.markSleepSyncError).toHaveBeenCalledWith(
            'test-user-uid',
            'SuuntoApp',
            expect.objectContaining({
                dlqContext: 'INVALID_GRANT',
            }),
            expect.any(Number),
            expect.objectContaining({
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: { authorizationSource: 'oauth_callback' },
                }),
            }),
        );
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.objectContaining({
            id: 'suunto-sleep-invalid-grant',
        }), expect.objectContaining({
            originalCollection: 'sleepSyncQueue',
            context: 'INVALID_GRANT',
        }));
        expect(hoisted.batchDelete).toHaveBeenCalledWith(queueRef);
        expect(queueRef.update).not.toHaveBeenCalled();
    });

    it('does not let a COROS terminal queue failure overwrite the authoritative lifecycle state', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({
                openId: 'coros-user-1',
                accessToken: 'coros-access-token',
                tokenCredentialGeneration: 'credential-generation-1',
            }),
            ref: {
                parent: {
                    parent: {
                        id: 'test-user-uid',
                    },
                },
            },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockRejectedValueOnce(new TerminalServiceAuthError(
            ServiceNames.COROSAPI,
            'test-user-uid',
            'coros-user-1',
            401,
            'invalid_grant',
            'private provider detail token=must-not-persist',
            new Error('401 invalid_grant'),
        ));

        const queueRef = {
            parent: { id: 'sleepSyncQueue' },
            update: vi.fn(),
        };

        const result = await processSleepSyncQueueItem({
            id: 'coros-sleep-invalid-grant',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: queueRef as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.updateHealthSyncState).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({
                name: 'COROSDailyReconnectRequiredError',
                message: 'COROS connection requires reconnect.',
            }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: activeToken.ref,
                requiredExistingTokenCredential: expect.objectContaining({
                    accessToken: 'coros-access-token',
                }),
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: expect.objectContaining({
                        providerUserId: 'coros-user-1',
                        connectionStateGeneration: 'coros-generation-1',
                    }),
                }),
            }),
        );
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.objectContaining({
            id: 'coros-sleep-invalid-grant',
        }), expect.objectContaining({
            context: 'INVALID_GRANT',
            error: 'COROS connection requires reconnect.',
        }));
        expect(JSON.stringify(hoisted.markSleepSyncError.mock.calls))
            .not.toContain('private provider detail');
        expect(JSON.stringify(hoisted.batchSet.mock.calls))
            .not.toContain('private provider detail');
    });

    it('does not resolve another users token when an allowed queue item has mismatched provider user id', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI', 'COROSAPI');

        const queueRef = {
            parent: { id: 'sleepSyncQueue' },
        };

        const result = await processSleepSyncQueueItem({
            id: 'suunto-sleep-provider-mismatch',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: 'test-user-uid',
            providerUserId: 'other-suunto-user',
            retryCount: 0,
            type: 'suunto_webhook',
            suuntoWebhookAuthorityDigest: SUUNTO_WEBHOOK_AUTHORITY_DIGEST,
            payload: { samples: [{ SleepId: 123 }] },
            ref: queueRef as unknown as admin.firestore.DocumentReference,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.tokenRootWhere).toHaveBeenCalledWith('userName', '==', 'other-suunto-user');
        expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.objectContaining({
            id: 'suunto-sleep-provider-mismatch',
        }), expect.objectContaining({
            originalCollection: 'sleepSyncQueue',
            context: 'NO_TOKEN_FOUND',
        }));
        expect(hoisted.batchDelete).toHaveBeenCalledWith(queueRef);
    });

    describe('owned Suunto work after completed disconnect', () => {
        const disconnectedMeta = {
            connectionStateGeneration: 'cleared-generation',
            connectionAccountsRevisionKey: 'empty-accounts-revision',
            connectionAccounts: [],
        };

        const queueRef = { parent: { id: 'sleepSyncQueue' }, get: vi.fn(), update: vi.fn() };
        let item: SleepSyncQueueItemInterface;

        const committedLogs = () => hoisted.loggerInfo.mock.calls.filter(([message, data]) =>
            message === '[HealthSleep]' && data?.event === 'committed');

        beforeEach(() => {
            hoisted.getServiceConnectionMeta.mockResolvedValue(disconnectedMeta);
            item = {
                id: 'suunto-disconnected-work', dateCreated: 1_700_000_000_000,
                dispatchedToCloudTask: 1_700_000_000_500, queueRevision: 'original-revision',
                processed: false, provider: 'SuuntoApp', userID: 'test-user-uid',
                providerUserId: 'old-suunto-account', retryCount: 0, type: 'suunto_health_poll',
                healthTrigger: 'poll',
                rangeStartMs: 1_777_392_000_000, rangeEndMs: 1_777_478_400_000,
                ref: queueRef as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
            };
            queueRef.get.mockReset().mockImplementation(async () => ({ exists: true, data: () => ({ ...item }) }));
            queueRef.update.mockReset().mockResolvedValue(undefined);
        });

        it.each(['suunto_poll', 'suunto_webhook', 'suunto_health_poll'] as const)('commits an INFO skip for %s without domain writes or DLQ', async type => {
            item.type = type;

            if (type !== 'suunto_health_poll') item.healthTrigger = undefined;

            if (type === 'suunto_webhook') {
                item.payload = { samples: [{ SleepId: 123 }] };
                item.suuntoWebhookAuthorityDigest = SUUNTO_WEBHOOK_AUTHORITY_DIGEST;
            }

            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Processed);
            expect(queueRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true, resultStatus: 'skipped', skippedReason: 'service_disconnected',
                skippedContext: 'SERVICE_DISCONNECTED',
            }));
            expect(committedLogs()).toEqual([[expect.any(String), expect.objectContaining({ provider: 'SuuntoApp', outcome: 'skipped' })]]);
            expect(hoisted.loggerWarn).not.toHaveBeenCalled();
            expect(hoisted.loggerError).not.toHaveBeenCalled();
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
            expect(hoisted.getTokenData).not.toHaveBeenCalled();
            expect(hoisted.requestGet).not.toHaveBeenCalled();
            expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
            expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
            expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
            expect(hoisted.updateHealthSyncState).not.toHaveBeenCalled();
        });

        it.each([null, {}, { ...disconnectedMeta, connectionState: 'connected' },
            { ...disconnectedMeta, connectionState: 'reconnect_required' },
            { ...disconnectedMeta, connectionState: 'disconnect_pending' },
        ])('retains missing-token DLQ handling without a confirmed disconnect: %j', async meta => {
            hoisted.getServiceConnectionMeta.mockResolvedValue(meta);
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.MovedToDLQ);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(hoisted.batchSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ context: 'NO_TOKEN_FOUND' }));
        });

        it('leaves legacy unowned work unchanged', async () => {
            item.userID = undefined;
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.MovedToDLQ);
            expect(hoisted.getServiceConnectionMeta).not.toHaveBeenCalled();
        });

        it('does not mistake a missing exact account for a completed service disconnect', async () => {
            hoisted.tokenRootGet.mockResolvedValueOnce({ docs: [], empty: true })
                .mockResolvedValueOnce({ docs: [{}], empty: false });
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.MovedToDLQ);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
            expect(hoisted.getTokenData).not.toHaveBeenCalled();
        });

        it.each(['replaced', 'processed', 'removed', 'leased'])('does not write or count a %s row', async state => {
            queueRef.get.mockResolvedValue({ exists: state !== 'removed', data: () => ({ ...item,
                ...(state === 'replaced' ? { queueRevision: 'new-revision' }
                    : state === 'leased' ? { processingOwner: 'another-worker', processingRevision: 'revision:original-revision', processingLeaseExpiresAt: Date.now() + 60_000 }
                    : { processed: true }),
            }) });
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Processed);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(committedLogs()).toEqual([]);
        });

        it('does not write or count a skip after account deletion wins', async () => {
            hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValue({ shouldSkip: true });
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Processed);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(committedLogs()).toEqual([]);
        });

        it.each(['metadata', 'credentials'])('propagates %s read failure instead of making a terminal decision', async stage => {
            const error = new Error('temporary Firestore failure');

            if (stage === 'metadata') hoisted.getServiceConnectionMeta.mockRejectedValueOnce(error);
            else hoisted.tokenRootGet.mockResolvedValueOnce({ docs: [], empty: true }).mockRejectedValueOnce(error);
            await expect(processSleepSyncQueueItem(item)).rejects.toBe(error);
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(committedLogs()).toEqual([]);
        });

        it('keeps a failed completion retryable', async () => {
            hoisted.runTransaction.mockRejectedValueOnce(new Error('temporary commit failure'));
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Failed);
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(committedLogs()).toEqual([]);
        });
    });

    describe('COROS daily authorization recovery', () => {
        const tokenData = { openId: 'coros-user-1', accessToken: 'first-token', dateCreated: 100 };
        const queueRef = { parent: { id: 'sleepSyncQueue' }, get: vi.fn(), update: vi.fn() };
        const tokenRef = { parent: { parent: { id: 'test-user-uid' } }, get: vi.fn() };
        let item: SleepSyncQueueItemInterface;

        beforeEach(() => {
            hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
            hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue({ id: 'coros-user-1', data: () => tokenData, ref: tokenRef });
            tokenRef.get.mockReset().mockResolvedValue({ exists: true, id: 'coros-user-1', data: () => tokenData, ref: tokenRef });
            hoisted.getTokenData.mockResolvedValue(tokenData);
            item = {
                id: 'coros-authority-recovery', dateCreated: 1_700_000_000_000, queueRevision: 'current-revision',
                dispatchedToCloudTask: 1_700_000_000_500, processed: false, provider: 'COROSAPI', userID: 'test-user-uid',
                providerUserId: 'coros-user-1', retryCount: 6, type: 'coros_poll',
                rangeStartMs: 1_777_392_000_000, rangeEndMs: 1_777_478_400_000,
                ref: queueRef as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
            };
            queueRef.get.mockReset().mockImplementation(async () => ({ exists: true, data: () => item }));
            queueRef.update.mockReset().mockResolvedValue(undefined);
        });

        function rejectDailyRequest(status: number) {
            hoisted.requestGet.mockImplementationOnce(async ({ onResponseMetadata }) => {
                onResponseMetadata({ statusCode: status, contentType: null });
                throw new Error('private provider error');
            });
        }

        it('commits a skip without a refresh or dead letter after a confirmed unbind on HTTP 401', async () => {
            rejectDailyRequest(401);
            hoisted.checkCOROSBindingStateForUser.mockResolvedValueOnce({ status: 'unbound', bound: false });

            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Processed);
            expect(hoisted.checkCOROSBindingStateForUser).toHaveBeenCalledExactlyOnceWith('test-user-uid', expect.any(Number), {
                providerUserId: 'coros-user-1', connectionGeneration: 'coros-generation-1',
                credential: expect.objectContaining({ accessToken: 'first-token' }),
            });
            expect(queueRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true, resultStatus: 'skipped', skippedReason: 'provider_auth_required', skippedContext: 'COROS_ACCOUNT_UNBOUND',
            }));
            expect(hoisted.loggerInfo).toHaveBeenCalledWith('[HealthSleep]', expect.objectContaining({ event: 'committed', outcome: 'skipped' }));
            expect(hoisted.getTokenData).toHaveBeenCalledOnce();
            expect(hoisted.requestGet).toHaveBeenCalledOnce();
            expect(hoisted.loggerError).not.toHaveBeenCalled();
            expect(hoisted.batchSet).not.toHaveBeenCalled();
        });

        it('settles a later delivery when the matching connection already recorded the unbind', async () => {
            hoisted.getActiveCOROSTokenSnapshot.mockRejectedValueOnce(Object.assign(new Error('Reconnect'), { code: 'unauthenticated' }));
            hoisted.getServiceConnectionMeta.mockResolvedValueOnce({
                providerUserId: 'coros-user-1', connectionState: 'reconnect_required', connectionStateGeneration: 'coros-generation-1',
                providerBindingState: 'unbound', lastAuthFailureCode: 'coros_unbound',
            });
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Processed);
            expect(queueRef.update).toHaveBeenCalledWith(expect.objectContaining({ processed: true, skippedReason: 'provider_auth_required' }));
            expect(hoisted.checkCOROSBindingStateForUser).not.toHaveBeenCalled();
            expect(hoisted.getTokenData).not.toHaveBeenCalled();
            expect(hoisted.requestGet).not.toHaveBeenCalled();
        });

        it.each([true, false])('refreshes once when still bound after result 5006, then settles the one retry (success: %s)', async shouldSucceed => {
            const updatedToken = { ...tokenData, accessToken: 'refreshed-token', dateRefreshed: 200 };
            hoisted.requestGet.mockResolvedValueOnce({ result: '5006' });

            if (shouldSucceed) hoisted.requestGet.mockResolvedValueOnce({ result: '0000', message: 'OK', data: {} });
            else rejectDailyRequest(401);
            hoisted.checkCOROSBindingStateForUser.mockResolvedValueOnce({ status: 'bound', bound: true });
            hoisted.getTokenData.mockResolvedValueOnce(tokenData).mockImplementationOnce(async (_snapshot, _service, _force, options) => {
                await options.beforeRefreshRequest();
                hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue({ id: 'coros-user-1', data: () => updatedToken, ref: tokenRef });

                return updatedToken;
            });

            await expect(processSleepSyncQueueItem(item)).resolves.toBe(shouldSucceed ? QueueResult.Processed : QueueResult.RetryIncremented);
            expect(hoisted.checkCOROSBindingStateForUser).toHaveBeenCalledOnce();
            expect(hoisted.getTokenData).toHaveBeenCalledTimes(2);
            expect(hoisted.getTokenData).toHaveBeenNthCalledWith(2, expect.anything(), ServiceNames.COROSAPI, true, expect.objectContaining({
                opaqueTelemetry: true, recoverTerminalAuthFailure: false, allowSupersededSnapshotRetry: false,
            }));
            expect(hoisted.requestGet).toHaveBeenCalledTimes(2);
            expect(hoisted.requestGet.mock.calls.map(([options]) => new URL(options.url).searchParams.get('token')))
                .toEqual(['first-token', 'refreshed-token']);
            const result = shouldSucceed ? { processed: true, resultStatus: 'success' } : { retryCount: 7, dispatchedToCloudTask: null };
            expect(queueRef.update).toHaveBeenCalledWith(expect.objectContaining(result));
        });

        it.each([401, 403, 500])('keeps backoff on HTTP %i when there is no confirmed binding decision', async status => {
            rejectDailyRequest(status);
            hoisted.checkCOROSBindingStateForUser.mockRejectedValueOnce(new Error('temporary binding failure'));

            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.RetryIncremented);
            expect(hoisted.checkCOROSBindingStateForUser).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
            expect(hoisted.getTokenData).toHaveBeenCalledOnce();
            expect(queueRef.update).toHaveBeenCalledWith(expect.objectContaining({ retryCount: 7, dispatchedToCloudTask: null }));
        });

        it('leaves the poll pending if another refresh wins before the repeat request', async () => {
            rejectDailyRequest(401);
            hoisted.checkCOROSBindingStateForUser.mockResolvedValueOnce({ status: 'bound', bound: true });
            hoisted.getTokenData.mockResolvedValueOnce(tokenData).mockImplementationOnce(async () => {
                const concurrentToken = { ...tokenData, dateRefreshed: 300 };
                hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue({ id: item.providerUserId, data: () => concurrentToken, ref: tokenRef });

                return { ...tokenData, dateRefreshed: 200 };
            });
            hoisted.markSleepSyncError.mockResolvedValue(false);

            await expect(processSleepSyncQueueItem(item)).rejects.toMatchObject({ name: 'TokenRefreshSupersededError' });
            expect(hoisted.getTokenData).toHaveBeenCalledTimes(2);
            expect(hoisted.requestGet).toHaveBeenCalledOnce();
            expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
            expect(queueRef.update).not.toHaveBeenCalled();
        });

        it.each(['sleep', 'health'] as const)('leaves the poll pending when a concurrent refresh rejects the %s state write', async state => {
            rejectDailyRequest(401);
            const refreshedToken = { ...tokenData, dateRefreshed: 200 };
            tokenRef.get.mockResolvedValue({ exists: true, id: item.providerUserId, data: () => refreshedToken, ref: tokenRef });

            if (state === 'sleep') {
                hoisted.checkCOROSBindingStateForUser.mockResolvedValueOnce({ status: 'stale', bound: null });
                hoisted.markSleepSyncError.mockResolvedValueOnce(false);
            } else {
                hoisted.checkCOROSBindingStateForUser.mockResolvedValueOnce({ status: 'bound', bound: true });
                hoisted.updateHealthSyncState.mockResolvedValueOnce(false);
            }

            await expect(processSleepSyncQueueItem(item)).rejects.toMatchObject({ name: 'TokenRefreshSupersededError' });
            expect(hoisted.getTokenData).toHaveBeenCalledOnce();
            expect(hoisted.requestGet).toHaveBeenCalledOnce();
            expect(hoisted.updateHealthSyncState).toHaveBeenCalledTimes(state === 'health' ? 1 : 0);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(hoisted.batchSet).not.toHaveBeenCalled();
        });

        it.each([
            { tokenCredentialGeneration: 'new-grant' },
            { dateCreated: 200 },
            { openId: 'another-account' },
        ])('settles obsolete work without borrowing a replacement credential (%j)', async replacement => {
            rejectDailyRequest(401);
            hoisted.checkCOROSBindingStateForUser.mockResolvedValueOnce({ status: 'bound', bound: true });
            tokenRef.get.mockResolvedValue({
                exists: true, id: item.providerUserId, data: () => ({ ...tokenData, ...replacement }), ref: tokenRef,
            });
            hoisted.markSleepSyncError.mockResolvedValueOnce(false);

            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Processed);
            expect(queueRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true, skippedReason: 'user_or_provider_lifecycle_changed',
            }));
            expect(hoisted.getTokenData).toHaveBeenCalledOnce();
            expect(hoisted.requestGet).toHaveBeenCalledOnce();
        });

        it('preserves backoff if a bound account rejects the forced refresh', async () => {
            rejectDailyRequest(401);
            hoisted.checkCOROSBindingStateForUser.mockResolvedValueOnce({ status: 'bound', bound: true });
            hoisted.getTokenData.mockResolvedValueOnce(tokenData).mockRejectedValueOnce(new TerminalServiceAuthError(
                ServiceNames.COROSAPI, 'test-user-uid', 'coros-user-1', 401, '5006', null, new Error('private provider detail'),
            ));

            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.RetryIncremented);
            expect(hoisted.getTokenData).toHaveBeenCalledTimes(2);
            expect(hoisted.requestGet).toHaveBeenCalledOnce();
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(JSON.stringify(hoisted.loggerError.mock.calls)).not.toContain('private provider detail');
        });
    });

    describe('COROS polls after completed disconnect', () => {
        const disconnectedMeta = {
            connectionStateGeneration: 'cleared-generation',
            connectionAccountsRevisionKey: 'confirmed-empty-accounts',
            connectionAccounts: [],
        };

        const queueRef = { parent: { id: 'sleepSyncQueue' }, get: vi.fn(), update: vi.fn() };
        let item: SleepSyncQueueItemInterface;

        const committedLogs = () => hoisted.loggerInfo.mock.calls.filter(([message, data]) =>
            message === '[HealthSleep]' && data?.event === 'committed');

        beforeEach(() => {
            hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
            hoisted.getServiceConnectionMeta.mockResolvedValue(disconnectedMeta);
            item = {
                id: 'coros-disconnected-poll', dateCreated: 1_700_000_000_000,
                dispatchedToCloudTask: 1_700_000_000_500, queueRevision: 'original-revision',
                processed: false, provider: 'COROSAPI', userID: 'test-user-uid',
                providerUserId: 'old-coros-account', retryCount: 0, type: 'coros_poll',
                rangeStartMs: 1_777_392_000_000, rangeEndMs: 1_777_478_400_000,
                ref: queueRef as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
            };
            queueRef.get.mockReset().mockImplementation(async () => ({ exists: true, data: () => item }));
            queueRef.update.mockReset().mockResolvedValue(undefined);
        });

        it.each([undefined, 'original-revision'])('commits an INFO-only skip through existing completion guards (revision: %s)', async revision => {
            item.queueRevision = revision;
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Processed);
            expect(queueRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true, resultStatus: 'skipped', skippedReason: 'service_disconnected',
                skippedContext: 'SERVICE_DISCONNECTED',
            }));
            expect(hoisted.loggerInfo).toHaveBeenCalledWith('[SleepSync][COROS] Skipping poll after completed disconnect.', {
                queueItemId: item.id, reason: 'service_disconnected',
            });
            expect(committedLogs()).toEqual([[expect.any(String), expect.objectContaining({
                provider: 'COROSAPI', workload: 'sleep_sync', outcome: 'skipped',
            })]]);
            expect(hoisted.loggerWarn).not.toHaveBeenCalled();
            expect(hoisted.loggerError).not.toHaveBeenCalled();
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(hoisted.batchDelete).not.toHaveBeenCalled();
            expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
            expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenCalledWith(item.userID, item.providerUserId);
            expect(hoisted.getTokenData).not.toHaveBeenCalled();
            expect(hoisted.requestGet).not.toHaveBeenCalled();
            expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
            expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
            expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
            expect(hoisted.updateHealthSyncState).not.toHaveBeenCalled();
        });

        it.each([
            null, {},
            { ...disconnectedMeta, connectionState: 'connected' },
            { ...disconnectedMeta, connectionState: 'reconnect_required' },
            { ...disconnectedMeta, connectionState: 'disconnect_pending' },
            { ...disconnectedMeta, connectionStateGeneration: undefined },
            { ...disconnectedMeta, connectionStateGeneration: 42 },
            { ...disconnectedMeta, connectionStateGeneration: ' ' },
            { ...disconnectedMeta, connectionAccountsRevisionKey: undefined },
            { ...disconnectedMeta, connectionAccountsRevisionKey: 42 },
            { ...disconnectedMeta, connectionAccounts: undefined },
            { ...disconnectedMeta, connectionAccounts: [{ providerUserId: 'another-account' }] },
        ])('preserves missing-token failures without confirmed disconnect evidence: %j', async meta => {
            hoisted.getServiceConnectionMeta.mockResolvedValue(meta);
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.MovedToDLQ);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(hoisted.batchSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ context: 'NO_TOKEN_FOUND' }));
            expect(committedLogs()).toEqual([[expect.any(String), expect.objectContaining({ outcome: 'dead_lettered' })]]);
        });

        it('preserves mismatch failures when a token root still exists despite an empty account projection', async () => {
            hoisted.docGet.mockResolvedValue({ exists: true, data: () => ({}) });
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.MovedToDLQ);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(hoisted.batchSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ context: 'NO_TOKEN_FOUND' }));
            expect(hoisted.collectionGroupGet).not.toHaveBeenCalled();
        });

        it('does not infer disconnect for a legacy poll without a recorded owner', async () => {
            item.userID = undefined;
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.MovedToDLQ);
            expect(hoisted.getServiceConnectionMeta).not.toHaveBeenCalled();
            expect(queueRef.update).not.toHaveBeenCalled();
        });

        it.each(['replaced', 'processed', 'removed', 'leased'])('does not count or overwrite a %s queue row', async state => {
            queueRef.get.mockResolvedValue({
                exists: state !== 'removed',
                data: () => ({ ...item, ...(state === 'replaced'
                    ? { queueRevision: 'new-revision' }
                    : state === 'leased' ? {
                        processingOwner: 'another-worker', processingRevision: 'revision:original-revision',
                        processingLeaseExpiresAt: Date.now() + 60_000,
                    } : { processed: true }) }),
            });
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Processed);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(committedLogs()).toEqual([]);
        });

        it('rechecks account deletion before committing a skip', async () => {
            hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValue({ shouldSkip: true });
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Processed);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(committedLogs()).toEqual([]);
        });

        it.each(['metadata', 'root'])('keeps %s read failures retryable without inventing a skip or DLQ', async stage => {
            const error = new Error('temporary Firestore failure');

            if (stage === 'metadata') hoisted.getServiceConnectionMeta.mockRejectedValueOnce(error);
            else hoisted.docGet.mockRejectedValueOnce(error);
            await expect(processSleepSyncQueueItem(item)).rejects.toBe(error);
            expect(queueRef.update).not.toHaveBeenCalled();
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(committedLogs()).toEqual([]);
        });

        it('keeps failed completion retryable and does not count an uncommitted skip', async () => {
            hoisted.runTransaction.mockRejectedValueOnce(new Error('temporary commit failure'));
            await expect(processSleepSyncQueueItem(item)).resolves.toBe(QueueResult.Failed);
            expect(hoisted.batchSet).not.toHaveBeenCalled();
            expect(committedLogs()).toEqual([]);
        });
    });

    it('does not process a COROS sleep queue item for an inactive legacy account', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
        hoisted.getActiveCOROSTokenSnapshot.mockRejectedValue(Object.assign(
            new Error('The COROS account changed.'),
            { code: 'unauthenticated' },
        ));
        const queueRef = { parent: { id: 'sleepSyncQueue' } };

        const result = await processSleepSyncQueueItem({
            id: 'coros-inactive-account-sleep',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'old-coros-user',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: queueRef as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenCalledWith(
            'test-user-uid',
            'old-coros-user',
        );
        expect(hoisted.getTokenData).not.toHaveBeenCalled();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.batchSet).toHaveBeenCalledWith(expect.objectContaining({
            id: 'coros-inactive-account-sleep',
        }), expect.objectContaining({
            context: 'NO_TOKEN_FOUND',
        }));
    });

    it.each([false, true])('revalidates the active COROS account and bounds the daily sleep request (fenced=%s)', async fenced => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({
                openId: 'coros-user-1',
                accessToken: 'coros-access-token',
                tokenCredentialGeneration: 'credential-generation-1',
            }),
            ref: {
                parent: {
                    parent: {
                        id: 'test-user-uid',
                    },
                },
            },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'coros-access-token',
            tokenCredentialGeneration: 'credential-generation-1',
        });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { dailyList: [] },
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-bounded-sleep-request',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            ...(fenced ? { corosTokenCredentialGeneration: 'credential-generation-1',
                corosRootOAuthCredentialGeneration: 'credential-generation-1',
                corosConnectionStateGeneration: 'coros-generation-1' } : {}),
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenNthCalledWith(
            1,
            'test-user-uid',
            'coros-user-1',
        );
        expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenNthCalledWith(
            2,
            'test-user-uid',
            'coros-user-1',
        );
        expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenNthCalledWith(
            3,
            'test-user-uid',
            'coros-user-1',
        );
        expect(hoisted.requestGet).toHaveBeenCalledWith(expect.objectContaining({
            json: true,
            timeout: 30_000,
            maxResponseBytes: 4 * 1024 * 1024,
            url: expect.stringContaining('openId=coros-user-1'),
        }));
        expect(hoisted.updateHealthSyncState).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({
                status: 'ready',
                lastPollAtMs: expect.any(Number),
                lastWebhookAtMs: undefined,
                lastErrorCode: null,
            }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: activeToken.ref,
                additionalRequiredDocumentFieldValues: [expect.objectContaining({
                    expectedFields: {
                        activeOAuthCredentialGeneration: 'credential-generation-1',
                    },
                })],
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: {
                        providerUserId: 'coros-user-1',
                        connectionState: 'connected',
                        connectionStateGeneration: 'coros-generation-1',
                    },
                }),
            }),
        );
    });

    it('rejects an old COROS credential after a same-account reconnect', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
        const tokenRef = { parent: { parent: { id: 'test-user-uid' } } };

        const oldToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'old-access-token' }),
            ref: tokenRef,
        };

        const replacementToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'replacement-access-token' }),
            ref: tokenRef,
        };

        hoisted.getActiveCOROSTokenSnapshot
            .mockResolvedValueOnce(oldToken)
            .mockResolvedValueOnce(replacementToken);
        hoisted.getServiceConnectionMeta.mockResolvedValue({
            providerUserId: 'coros-user-1',
            connectionState: 'connected',
            connectionStateGeneration: 'replacement-generation',
        });
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'old-access-token' });
        hoisted.markSleepSyncError.mockResolvedValueOnce(false);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-same-account-reconnect',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({ message: 'COROS account validation failed.' }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: tokenRef,
                requiredExistingTokenCredential: expect.objectContaining({
                    accessToken: 'old-access-token',
                }),
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: expect.objectContaining({
                        connectionStateGeneration: 'replacement-generation',
                    }),
                }),
            }),
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
            skippedContext: 'USER_OR_PROVIDER_LIFECYCLE_GUARD',
        }));
    });

    it('does not let an old queue task adopt a replacement OAuth credential generation', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
        const tokenRef = { parent: { parent: { id: 'test-user-uid' } } };

        const initialToken = {
            id: 'coros-user-1',
            data: () => ({
                openId: 'coros-user-1',
                accessToken: 'old-access-token',
                tokenCredentialGeneration: 'credential-generation-old',
            }),
            ref: tokenRef,
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(initialToken);
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'replacement-access-token',
            tokenCredentialGeneration: 'credential-generation-new',
        });
        hoisted.markSleepSyncError.mockResolvedValueOnce(false);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-replaced-credential-generation',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenCalledOnce();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({ message: 'COROS account validation failed.' }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingTokenCredential: expect.objectContaining({
                    accessToken: 'old-access-token',
                    credentialGeneration: 'credential-generation-old',
                }),
            }),
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'skipped',
            skippedContext: 'USER_OR_PROVIDER_LIFECYCLE_GUARD',
        }));
    });

    it('does not let an old queue task adopt a replacement connection generation', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
        const tokenRef = { parent: { parent: { id: 'test-user-uid' } } };

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({
                openId: 'coros-user-1',
                accessToken: 'coros-access-token',
                tokenCredentialGeneration: 'credential-generation-1',
            }),
            ref: tokenRef,
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getServiceConnectionMeta
            .mockResolvedValueOnce({
                providerUserId: 'coros-user-1',
                connectionState: 'connected',
                connectionStateGeneration: 'connection-generation-old',
            })
            .mockResolvedValueOnce({
                providerUserId: 'coros-user-1',
                connectionState: 'connected',
                connectionStateGeneration: 'connection-generation-new',
            });
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'coros-access-token',
            tokenCredentialGeneration: 'credential-generation-1',
        });
        hoisted.markSleepSyncError.mockResolvedValueOnce(false);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-replaced-connection-generation',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.getActiveCOROSTokenSnapshot).toHaveBeenCalledOnce();
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({ message: 'COROS account validation failed.' }),
            expect.any(Number),
            expect.objectContaining({
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: expect.objectContaining({
                        connectionStateGeneration: 'connection-generation-old',
                    }),
                }),
            }),
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'skipped',
            skippedContext: 'USER_OR_PROVIDER_LIFECYCLE_GUARD',
        }));
    });

    it('retries when service metadata fails after COROS refresh resolves a new credential fence', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
        const tokenRef = { parent: { parent: { id: 'test-user-uid' } } };

        const initialToken = {
            id: 'coros-user-1',
            data: () => ({
                openId: 'coros-user-1',
                accessToken: 'coros-access-token',
                expiresAt: 1_000,
                dateRefreshed: 1_000,
                tokenCredentialGeneration: 'credential-generation-1',
            }),
            ref: tokenRef,
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(initialToken);
        hoisted.getServiceConnectionMeta
            .mockResolvedValueOnce({
                providerUserId: 'coros-user-1',
                connectionState: 'connected',
                connectionStateGeneration: 'coros-generation-1',
            })
            .mockRejectedValueOnce(new Error('transient metadata read failure'));
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'coros-access-token',
            expiresAt: 2_000,
            dateRefreshed: 2_000,
            tokenCredentialGeneration: 'credential-generation-1',
        });
        const storedJob = { processed: false, retryCount: 0 };

        const update = vi.fn(async (patch: Partial<SleepSyncQueueItemInterface>) => {
            Object.assign(storedJob, patch);
        });

        const result = await processSleepSyncQueueItem({
            id: 'coros-refreshed-credential-metadata-failure',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({ message: 'COROS account validation failed.' }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: tokenRef,
                requiredExistingTokenCredential: expect.objectContaining({
                    accessToken: 'coros-access-token',
                    expiresAt: 2_000,
                    dateRefreshed: 2_000,
                    credentialGeneration: 'credential-generation-1',
                }),
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: expect.objectContaining({
                        providerUserId: 'coros-user-1',
                        connectionStateGeneration: 'coros-generation-1',
                    }),
                }),
            }),
        );
        expect(update).toHaveBeenCalledExactlyOnceWith({
            dispatchedToCloudTask: null,
            errors: expect.any(Array),
            retryCount: 1,
            totalRetryCount: 1,
        });
        expect(storedJob).toMatchObject({ processed: false, retryCount: 1 });
    });

    it('writes COROS Sleep before normalized daily Health and records both outcomes', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-29T12:00:00.000Z'));

        try {
            hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

            const activeToken = {
                id: 'coros-user-1',
                data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
                ref: { parent: { parent: { id: 'test-user-uid' } } },
            };

            hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
            hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
            hoisted.requestGet.mockResolvedValue({
                result: '0000',
                message: 'OK',
                data: {
                    dailyList: [{
                        happenDay: '20260428',
                        sleepStartTime: '2026-04-27 22:15:00',
                        sleepEndTime: '2026-04-28 06:45:00',
                        step: 9_876,
                        calorie: 955,
                        rhr: 56,
                        ppgHrv: 50,
                        sleepAvgHr: 58,
                        hrvList: [{
                            hrv: 25,
                            hr: 60,
                            timestamp: Date.parse('2026-04-28T03:00:00.000Z') / 1000,
                        }],
                    }],
                },
            });
            hoisted.upsertSleepSessions.mockResolvedValue({ written: 1, skipped: 0 });
            const update = vi.fn().mockResolvedValue(undefined);

            const result = await processSleepSyncQueueItem({
                id: 'coros-daily-health',
                dateCreated: 1_700_000_000_000,
                dispatchedToCloudTask: 1_700_000_000_500,
                processed: false,
                provider: 'COROSAPI',
                userID: 'test-user-uid',
                providerUserId: 'coros-user-1',
                retryCount: 0,
                type: 'coros_poll',
                rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
                rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
                ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
            });

            expect(result).toBe(QueueResult.Processed);
            expect(hoisted.buildSleepSessionDocumentId).toHaveBeenCalledWith(
                'test-user-uid',
                'COROSAPI',
                '20260428:2026-04-27 22:15:00:2026-04-28 06:45:00',
            );
            expect(hoisted.upsertSleepSessions).toHaveBeenCalledBefore(hoisted.replaceHealthSourceRecord);
            expect(hoisted.replaceHealthSourceRecord).toHaveBeenCalledWith(
                'test-user-uid',
                expect.objectContaining({
                    sourceRecordType: 'coros_daily',
                    sourceRecordKey: '20260428',
                    providerAccountId: 'coros-user-1',
                    sampleSeries: expect.arrayContaining([
                        expect.objectContaining({ nativeMetric: 'hrvList.hrv' }),
                        expect.objectContaining({ nativeMetric: 'hrvList.hr' }),
                    ]),
                }),
                expect.any(Number),
                expect.objectContaining({
                    requiredExistingDocumentRef: activeToken.ref,
                    requiredExistingTokenCredential: expect.objectContaining({
                        accessToken: 'coros-access-token',
                    }),
                    requiredDocumentFieldValues: expect.objectContaining({
                        expectedFields: expect.objectContaining({
                            providerUserId: 'coros-user-1',
                            connectionStateGeneration: 'coros-generation-1',
                        }),
                    }),
                }),
            );
            expect(hoisted.updateHealthSyncState).toHaveBeenCalledAfter(hoisted.replaceHealthSourceRecord);
            expect(update).toHaveBeenCalledWith(expect.objectContaining({
                resultStatus: 'success',
                sessionsWritten: 1,
                sessionsSkipped: 0,
                healthRecordsWritten: 1,
                healthRecordsUnchanged: 0,
                healthRecordsStale: 0,
            }));
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a no-sleep COROS day and lets the final duplicate row replace earlier content', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: {
                dailyList: [
                    { happenDay: '20260428', step: 1 },
                    { happenDay: '20260428', step: 2 },
                ],
            },
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-no-sleep-duplicate-day',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.upsertSleepSessions).toHaveBeenCalledWith(
            'test-user-uid',
            [],
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: activeToken.ref,
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: expect.objectContaining({
                        providerUserId: 'coros-user-1',
                        connectionStateGeneration: 'coros-generation-1',
                    }),
                }),
            }),
        );
        expect(hoisted.replaceHealthSourceRecord).toHaveBeenCalledTimes(1);
        expect(hoisted.replaceHealthSourceRecord).toHaveBeenCalledWith(
            'test-user-uid',
            expect.objectContaining({
                sourceRecordKey: '20260428',
                metrics: [expect.objectContaining({
                    metricId: 'steps',
                    canonical: { value: 2, unit: 'count' },
                })],
            }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: activeToken.ref,
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: expect.objectContaining({
                        providerUserId: 'coros-user-1',
                        connectionStateGeneration: 'coros-generation-1',
                    }),
                }),
            }),
        );
    });

    it('stops the queue transition when the active COROS token disappears before Health writes', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { dailyList: [{ happenDay: '20260428', step: 1_000 }] },
        });
        hoisted.replaceHealthSourceRecord.mockResolvedValueOnce({
            status: 'skipped_lifecycle_guard',
            sourceRecordId: 'health-record-id',
            sourceRecord: null,
            chunksWritten: 0,
            chunksDeleted: 0,
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-token-removed-before-health-write',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.updateHealthSyncState).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'provider_disconnected_during_sync',
            skippedContext: 'PROVIDER_LIFECYCLE_GUARD',
        }));
    });

    it('stops before Health when the COROS token disappears inside the Sleep write transaction', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: {
                dailyList: [{
                    happenDay: '20260428',
                    sleepStartTime: '2026-04-27 22:00:00',
                    sleepEndTime: '2026-04-28 06:00:00',
                    step: 1_000,
                }],
            },
        });
        hoisted.upsertSleepSessions.mockResolvedValueOnce({
            written: 0,
            skipped: 1,
            lifecycleGuardSkipped: true,
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-token-removed-inside-sleep-write',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(hoisted.updateHealthSyncState).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'provider_disconnected_during_sync',
            skippedContext: 'PROVIDER_LIFECYCLE_GUARD',
            sessionsWritten: 0,
            sessionsSkipped: 1,
        }));
    });

    it('does not mark Sleep ready when the token disappears before the final Health state guard', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { dailyList: [] },
        });
        hoisted.updateHealthSyncState.mockResolvedValueOnce(false);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-token-removed-before-ready-state',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
            skippedContext: 'USER_OR_PROVIDER_LIFECYCLE_GUARD',
        }));
    });

    it('does not mark a stale COROS queue successful when the final Sleep state lifecycle guard fails', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { dailyList: [] },
        });
        hoisted.updateSleepSyncState.mockResolvedValueOnce(false);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-generation-changed-before-sleep-ready-state',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.updateHealthSyncState).toHaveBeenCalledOnce();
        expect(hoisted.updateSleepSyncState).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({ status: 'ready' }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: activeToken.ref,
                requiredDocumentFieldValues: expect.objectContaining({
                    expectedFields: expect.objectContaining({
                        providerUserId: 'coros-user-1',
                        connectionStateGeneration: 'coros-generation-1',
                    }),
                }),
            }),
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
            skippedContext: 'USER_OR_PROVIDER_LIFECYCLE_GUARD',
        }));
    });

    it('rejects a COROS response beyond the 30-row provider boundary', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { dailyList: Array.from({ length: 31 }, () => ({})) },
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-too-many-daily-rows',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-01T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-30T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            errors: [expect.objectContaining({
                error: 'COROS daily response exceeds the bounded record count.',
            })],
        }));
    });

    it('accepts the live COROS empty success envelope without recording data', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({ result: '0000', message: 'OK', data: {} });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-malformed-daily-shape',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.upsertSleepSessions).toHaveBeenCalledWith(
            'test-user-uid',
            [],
            expect.any(Number),
            expect.any(Object),
        );
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(hoisted.updateHealthSyncState).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({
                status: 'ready',
                lastPollAtMs: expect.any(Number),
                lastErrorCode: null,
            }),
            expect.any(Number),
            expect.any(Object),
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
        }));
    });

    it('rejects a non-empty unrecognized COROS response data shape', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { unexpectedList: [] },
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-malformed-daily-shape',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            errors: [expect.objectContaining({
                error: 'COROS daily response must contain a dailyList array.',
            })],
        }));
    });

    it.each([
        { providerResult: undefined, diagnosticResult: 'unknown' },
        { providerResult: '12345678901234567890', diagnosticResult: 'invalid' },
    ])('rejects a COROS daily response with a $diagnosticResult result code', async ({ providerResult, diagnosticResult }) => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({ result: providerResult, message: 'OK', data: { dailyList: [] } });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-missing-daily-result',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(hoisted.loggerError).toHaveBeenCalledWith('[SleepSync] Queue item coros-missing-daily-result failed',
            expect.objectContaining({ failureCategory: 'invalid_response' }));
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            errors: [expect.objectContaining({
                error: `COROS daily data request failed with result ${diagnosticResult}.`,
            })],
        }));
    });

    it('rejects a COROS daily row outside the requested provider date range', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { dailyList: [{ happenDay: '20260429', step: 1_000 }] },
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-out-of-range-daily-row',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            errors: [expect.objectContaining({
                error: 'COROS daily response contains a date outside the requested range.',
            })],
        }));
    });

    it('rejects a COROS daily row without a valid provider date', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: {
                dailyList: [{
                    sleepStartTime: '2025-01-01 22:00:00',
                    sleepEndTime: '2025-01-02 06:00:00',
                }],
            },
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-missing-daily-row-date',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            errors: [expect.objectContaining({
                error: 'COROS daily response contains a row without a valid provider date.',
            })],
        }));
    });

    it('rejects a COROS poll range beyond 30 inclusive calendar dates before the request', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-too-wide-daily-range',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-01T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-05-01T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            errors: [expect.objectContaining({
                error: 'COROS daily poll range exceeds the bounded daily range.',
            })],
        }));
    });

    it('retries instead of recording success when COROS daily data returns a failure result', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: {
                parent: {
                    parent: {
                        id: 'test-user-uid',
                    },
                },
            },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(activeToken);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({ result: '5006', message: 'Token expired' });
        hoisted.updateHealthSyncState.mockRejectedValueOnce(new Error('Health state unavailable'));
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-failed-daily-response',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.loggerError).toHaveBeenCalledWith('[SleepSync] Queue item coros-failed-daily-response failed',
            expect.objectContaining({ failureCategory: 'provider_result_error', providerResultCode: '5006' }));
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            retryCount: 1,
            dispatchedToCloudTask: null,
            errors: [expect.objectContaining({
                error: 'COROS daily data request failed with result 5006.',
            })],
        }));
    });

    it('defers a COROS sleep poll when disconnect starts after token refresh', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: {
                parent: {
                    parent: {
                        id: 'test-user-uid',
                    },
                },
            },
        };

        const pendingDisconnectError = Object.assign(new Error('COROS disconnect is pending.'), {
            name: 'TokenUseSkippedForPendingDisconnectError',
            code: 'failed-precondition',
            firebaseUserID: 'test-user-uid',
            serviceName: ServiceNames.COROSAPI,
        });

        hoisted.docGet.mockResolvedValue({
            exists: true,
            data: () => ({
                disconnectState: 'disconnect_pending',
                disconnectGeneration: 'coros-pending-generation',
            }),
        });
        hoisted.getActiveCOROSTokenSnapshot
            .mockResolvedValueOnce(activeToken)
            .mockRejectedValueOnce(pendingDisconnectError);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-disconnect-race-sleep',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: 1_777_392_000_000,
            rangeEndMs: 1_777_478_400_000,
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Deferred);
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'deferred',
            deferredReason: 'service_disconnect_pending',
        }));
    });

    it('defers COROS without persisting when disconnect starts during the daily request', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({ openId: 'coros-user-1', accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        const pendingDisconnectError = Object.assign(new Error('COROS disconnect is pending.'), {
            name: 'TokenUseSkippedForPendingDisconnectError',
            code: 'failed-precondition',
            firebaseUserID: 'test-user-uid',
            serviceName: ServiceNames.COROSAPI,
        });

        hoisted.docGet.mockResolvedValue({
            exists: true,
            data: () => ({
                disconnectState: 'disconnect_pending',
                disconnectGeneration: 'coros-pending-generation',
            }),
        });
        hoisted.getActiveCOROSTokenSnapshot
            .mockResolvedValueOnce(activeToken)
            .mockResolvedValueOnce(activeToken)
            .mockRejectedValueOnce(pendingDisconnectError);
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { dailyList: [{ happenDay: '20260428', step: 1_000 }] },
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-disconnect-during-request',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Deferred);
        expect(hoisted.requestGet).toHaveBeenCalledOnce();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'deferred',
            deferredReason: 'service_disconnect_pending',
        }));
    });

    it('keeps the raw COROS account id out of error telemetry when the account changes during the daily request', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
        const privateProviderUserId = 'private-coros-account-id';

        const activeToken = {
            id: privateProviderUserId,
            data: () => ({ openId: privateProviderUserId, accessToken: 'coros-access-token' }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot
            .mockResolvedValueOnce(activeToken)
            .mockResolvedValueOnce(activeToken)
            .mockRejectedValueOnce(Object.assign(new Error('The COROS account changed.'), {
                code: 'unauthenticated',
            }));
        hoisted.getServiceConnectionMeta.mockResolvedValue({
            providerUserId: privateProviderUserId,
            connectionState: 'connected',
            connectionStateGeneration: 'private-coros-generation',
        });
        hoisted.getTokenData.mockResolvedValue({ accessToken: 'coros-access-token' });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { dailyList: [{ happenDay: '20260428', step: 1_000 }] },
        });
        const queueRef = { parent: { id: 'sleepSyncQueue' } };

        const result = await processSleepSyncQueueItem({
            id: 'coros-account-change-during-request',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: privateProviderUserId,
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: queueRef as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(hoisted.requestGet).toHaveBeenCalledOnce();
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({ message: 'No COROSAPI token found' }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: activeToken.ref,
                requiredDocumentFieldValues: expect.any(Object),
            }),
        );
        const failedItem = hoisted.batchSet.mock.calls[0]?.[1] as Record<string, unknown>;
        expect(failedItem).toMatchObject({
            context: 'NO_TOKEN_FOUND',
            error: 'No COROSAPI token found',
            providerUserId: privateProviderUserId,
        });
        expect(`${failedItem.error}`).not.toContain(privateProviderUserId);
        expect(hoisted.loggerWarn.mock.calls.flat().join(' ')).not.toContain(privateProviderUserId);
    });

    it('does not recreate a failed job when deletion starts during a COROS daily request', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');

        const activeToken = {
            id: 'coros-user-1',
            data: () => ({
                openId: 'coros-user-1',
                accessToken: 'coros-access-token',
                tokenCredentialGeneration: 'credential-generation-1',
            }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot
            .mockResolvedValueOnce(activeToken)
            .mockResolvedValueOnce(activeToken)
            .mockRejectedValueOnce(Object.assign(new Error('Token root deleted'), {
                code: 'unauthenticated',
            }));
        hoisted.getTokenData.mockResolvedValue({
            accessToken: 'coros-access-token',
            tokenCredentialGeneration: 'credential-generation-1',
        });
        hoisted.requestGet.mockResolvedValue({
            result: '0000',
            message: 'OK',
            data: { dailyList: [{ happenDay: '20260428', step: 1_000 }] },
        });
        hoisted.markSleepSyncError.mockResolvedValueOnce(false);
        hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
            userExists: true,
            deletionInProgress: true,
            shouldSkip: true,
        });
        const queueRef = { parent: { id: 'sleepSyncQueue' } };

        const result = await processSleepSyncQueueItem({
            id: 'coros-deletion-during-request',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: 'coros-user-1',
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: queueRef as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.requestGet).toHaveBeenCalledOnce();
        expect(hoisted.batchSet).not.toHaveBeenCalled();
        expect(hoisted.docSet).not.toHaveBeenCalled();
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(queueRef);
    });

    it.each([
        { category: 'provider_http_error', status: 503, makeError: (message: string) => new Error(message) },
        { category: 'timeout', makeError: (message: string) => new DOMException(message, 'AbortError') },
        { category: 'timeout', makeError: (message: string) => new TypeError(message, { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }) },
        { category: 'transport_error', makeError: (message: string) => new TypeError(message, { cause: { code: 'ECONNRESET' } }) },
        { category: 'invalid_response', status: 200, makeError: (message: string) => new SyntaxError(message) },
        { category: 'response_byte_limit', status: 200, makeError: () => new ResponseBodyTooLargeError(16, 17) },
        { category: 'provider_request_unknown', status: 600, makeError: (message: string) => new Error(message) },
    ])('reports COROS $category safely and keeps normal retry accounting', async ({ category, status, makeError }) => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
        const privateProviderUserId = 'private-coros-account-id';
        const privateAccessToken = 'private-coros-access-token';
        const privateResponseDetail = 'private-provider-response-detail';

        const initialToken = {
            id: privateProviderUserId,
            data: () => ({
                openId: privateProviderUserId,
                accessToken: privateAccessToken,
                expiresAt: 1_000,
                dateRefreshed: 1_000,
                tokenCredentialGeneration: 'private-credential-generation',
            }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        const refreshedToken = {
            ...initialToken,
            data: () => ({
                openId: privateProviderUserId,
                accessToken: privateAccessToken,
                expiresAt: 2_000,
                dateRefreshed: 2_000,
                tokenCredentialGeneration: 'private-credential-generation',
            }),
        };

        hoisted.getActiveCOROSTokenSnapshot
            .mockResolvedValueOnce(initialToken)
            .mockResolvedValueOnce(refreshedToken);
        hoisted.getServiceConnectionMeta.mockResolvedValue({
            providerUserId: privateProviderUserId,
            connectionState: 'connected',
            connectionStateGeneration: 'private-coros-generation',
        });
        hoisted.getTokenData.mockResolvedValue({
            accessToken: privateAccessToken,
            expiresAt: 2_000,
            dateRefreshed: 2_000,
            tokenCredentialGeneration: 'private-credential-generation',
        });
        const privateUrl = `https://open.coros.com/coros/daily/query?token=${privateAccessToken}`;

        const rawError = Object.assign(makeError(`Failed to read ${privateUrl}`), {
            error: { message: privateResponseDetail },
        });

        hoisted.requestGet.mockImplementationOnce(async (options: { onResponseMetadata: (meta: ResponseMetadata) => void }) => {
            if (status !== undefined) options.onResponseMetadata({ statusCode: status, contentType: privateResponseDetail });
            throw rawError;
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-private-provider-error',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: privateProviderUserId,
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.markSleepSyncError).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({ message: 'COROS daily data request failed.' }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: refreshedToken.ref,
                requiredExistingTokenCredential: expect.objectContaining({
                    expiresAt: 2_000,
                    dateRefreshed: 2_000,
                    credentialGeneration: 'private-credential-generation',
                }),
                requiredDocumentFieldValues: expect.any(Object),
            }),
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            retryCount: 1,
            dispatchedToCloudTask: null,
            errors: [expect.objectContaining({
                error: 'COROS daily data request failed.',
            })],
        }));
        expect(hoisted.loggerError).toHaveBeenCalledWith('[SleepSync] Queue item coros-private-provider-error failed', {
            provider: 'COROSAPI',
            errorName: 'COROSDailyRequestError',
            errorCode: 'coros_daily_request_failed',
            failureStage: 'daily_request',
            failureCategory: category,
            ...(status !== undefined && status < 600 ? { providerStatusCode: status } : {}),
        });

        const diagnostics = JSON.stringify([
            hoisted.loggerError.mock.calls,
            hoisted.markSleepSyncError.mock.calls[0]?.[2],
            update.mock.calls.map(([write]) => write.errors),
        ]);

        for (const value of [privateProviderUserId, privateAccessToken, privateResponseDetail, privateUrl]) {
            expect(diagnostics).not.toContain(value);
        }
    });

    it('keeps COROS token-refresh and datastore details out of durable error telemetry', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
        const privateProviderUserId = 'private-coros-account-id';
        const privateAccessToken = 'private-coros-access-token';
        const privateRefreshDetail = `Refresh failed at COROSAPIAccessTokens/test-user-uid/tokens/${privateProviderUserId} with ${privateAccessToken}`;

        const activeToken = {
            id: privateProviderUserId,
            data: () => ({
                openId: privateProviderUserId,
                accessToken: privateAccessToken,
                refreshToken: 'private-coros-refresh-token',
                expiresAt: 1_000,
                dateRefreshed: 1_000,
                tokenCredentialGeneration: 'private-credential-generation',
            }),
            ref: { parent: { parent: { id: 'test-user-uid' } } },
        };

        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValueOnce(activeToken);
        hoisted.getServiceConnectionMeta.mockResolvedValue({
            providerUserId: privateProviderUserId,
            connectionState: 'connected',
            connectionStateGeneration: 'private-coros-generation',
        });
        hoisted.getTokenData.mockRejectedValueOnce(new Error(privateRefreshDetail));
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-private-token-refresh-error',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: privateProviderUserId,
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).toHaveBeenCalledWith(
            'test-user-uid',
            'COROSAPI',
            expect.objectContaining({ message: 'COROS daily synchronization failed.' }),
            expect.any(Number),
            expect.objectContaining({
                requiredExistingDocumentRef: activeToken.ref,
                requiredDocumentFieldValues: expect.any(Object),
            }),
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            errors: [expect.objectContaining({
                error: 'COROS daily synchronization failed.',
            })],
        }));

        const durableTelemetry = [
            ...hoisted.markSleepSyncError.mock.calls.flat(),
            ...hoisted.loggerError.mock.calls.flat(),
            ...update.mock.calls.flat(),
        ].join(' ');

        expect(durableTelemetry).not.toContain(privateProviderUserId);
        expect(durableTelemetry).not.toContain(privateAccessToken);
        expect(durableTelemetry).not.toContain(privateRefreshDetail);
    });

    it('keeps token-document paths out of retry telemetry when account validation fails', async () => {
        hoisted.disabledProviders.splice(0, hoisted.disabledProviders.length, 'GarminAPI');
        const privateProviderUserId = 'private-coros-account-id';
        hoisted.getActiveCOROSTokenSnapshot.mockRejectedValueOnce(new Error(
            `Firestore read failed at corosAPIAccessTokens/test-user-uid/tokens/${privateProviderUserId}`,
        ));
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'coros-private-account-validation-error',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'COROSAPI',
            userID: 'test-user-uid',
            providerUserId: privateProviderUserId,
            retryCount: 0,
            type: 'coros_poll',
            rangeStartMs: Date.parse('2026-04-28T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-04-28T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.requestGet).not.toHaveBeenCalled();
        expect(hoisted.markSleepSyncError).not.toHaveBeenCalled();
        expect(hoisted.updateHealthSyncState).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            errors: [expect.objectContaining({ error: 'COROS account validation failed.' })],
        }));
        expect(hoisted.loggerError.mock.calls.flat().join(' ')).not.toContain(privateProviderUserId);
    });

    it.each([
        {
            healthTrigger: 'webhook' as const,
            expectedLastPollAtMs: undefined,
            expectedLastWebhookAtMs: expect.any(Number),
        },
        {
            healthTrigger: 'backfill' as const,
            expectedLastPollAtMs: undefined,
            expectedLastWebhookAtMs: undefined,
        },
    ])('writes Suunto Health for a $healthTrigger trigger without creating or updating Sleep records', async ({
        healthTrigger,
        expectedLastPollAtMs,
        expectedLastWebhookAtMs,
    }) => {
        const healthUserID = 'suunto-health-user';

        const tokenRef = {
            path: `suuntoAppAccessTokens/${healthUserID}/tokens/suunto-user-1`,
            parent: { parent: { id: healthUserID } },
        };

        const tokenSnapshot = {
            id: 'suunto-user-1',
            data: () => ({
                userName: 'suunto-user-1',
                accessToken: 'suunto-access-token',
                refreshToken: 'suunto-refresh-token',
                tokenCredentialGeneration: 'suunto-credential-generation-1',
            }),
            ref: tokenRef,
        };

        hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });

        const lifecycleGuards = {
            requiredExistingDocumentRef: tokenRef,
            requiredExistingTokenCredential: {
                accessToken: 'suunto-access-token',
                credentialGeneration: 'suunto-credential-generation-1',
            },
            requiredDocumentFieldValues: {
                documentRef: { path: 'suuntoHealthWebhookAccountBindings/binding-1' },
                expectedFields: {
                    schemaVersion: 3,
                    authorizationSource: 'oauth_callback',
                    userID: healthUserID,
                    providerAccountDigest: 'opaque-account-digest',
                    tokenCredentialGeneration: 'suunto-credential-generation-1',
                },
            },
            additionalRequiredDocumentFieldValues: [{
                documentRef: tokenRef,
                expectedFields: {
                    userName: 'suunto-user-1',
                    serviceName: ServiceNames.SuuntoApp,
                    tokenCredentialGeneration: 'suunto-credential-generation-1',
                },
            }, {
                documentRef: { path: `suuntoAppAccessTokens/${healthUserID}` },
                expectedFields: {
                    activeOAuthCredentialGeneration: 'root-generation-1',
                    disconnectState: undefined,
                    disconnectOperationGeneration: undefined,
                },
            }, {
                documentRef: { path: `users/${healthUserID}/meta/${ServiceNames.SuuntoApp}` },
                expectedFields: {
                    connectionState: 'connected',
                    connectionStateGeneration: 'suunto-generation-1',
                },
            }],
        };

        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(lifecycleGuards);
        hoisted.processSuuntoHealthQueueItem.mockResolvedValue({
            healthResults: [{
                input: {
                    provider: 'SuuntoApp',
                    sourceRecordType: 'suunto_247_activity',
                    sourceRecordKey: '2026-08-26:0',
                },
                observedAtMs: Date.parse('2026-08-26T12:00:00.000Z'),
            }, {
                input: {
                    provider: 'SuuntoApp',
                    sourceRecordType: 'suunto_247_recovery',
                    sourceRecordKey: '2026-08-26:0',
                },
                observedAtMs: Date.parse('2026-08-26T13:00:00.000Z'),
            }],
            lifecycleGuards,
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: `suunto-health-${healthTrigger}`,
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: healthUserID,
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger,
            ...(healthTrigger === 'webhook' ? { suuntoHealthWebhookFeedMask: 1 } : {}),
            rangeStartMs: Date.parse('2026-08-26T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-08-27T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.processSuuntoHealthQueueItem).toHaveBeenCalled();
        expect(hoisted.replaceHealthSourceRecords).toHaveBeenCalledOnce();
        expect(hoisted.replaceHealthSourceRecords).toHaveBeenCalledWith(
            healthUserID,
            [
                expect.objectContaining({ sourceRecordType: 'suunto_247_activity' }),
                expect.objectContaining({ sourceRecordType: 'suunto_247_recovery' }),
            ],
            expect.any(Number),
            expect.objectContaining({ ...lifecycleGuards, additionalRequiredDocumentFieldValues:
                expect.arrayContaining([...lifecycleGuards.additionalRequiredDocumentFieldValues,
                    expect.objectContaining({ expectedFields: expect.objectContaining({
                        processed: false, userID: healthUserID, processingOwner: expect.any(String),
                    }) }),
                ]) }),
        );
        expect(hoisted.updateHealthSyncState).toHaveBeenCalledWith(
            healthUserID,
            'SuuntoApp',
            expect.objectContaining({
                status: 'ready',
                lastPollAtMs: expectedLastPollAtMs,
                lastWebhookAtMs: expectedLastWebhookAtMs,
                lastErrorCode: null,
            }),
            expect.any(Number),
            expect.objectContaining({ ...lifecycleGuards, additionalRequiredDocumentFieldValues:
                expect.arrayContaining(lifecycleGuards.additionalRequiredDocumentFieldValues) }),
        );
        expect(hoisted.upsertSleepSessions).not.toHaveBeenCalled();
        expect(hoisted.updateSleepSyncState).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'success',
            sessionsWritten: 0,
            healthRecordsWritten: 2,
        }));
        expect(hoisted.loggerInfo).toHaveBeenCalledWith('[HealthSync][Suunto] Feed telemetry',
            expect.objectContaining({
                healthTrigger,
                webhookFeedMask: healthTrigger === 'webhook' ? 1 : 0,
                feeds: expect.objectContaining({
                    activity: expect.objectContaining({ written: 1 }),
                    recovery: expect.objectContaining({ written: 1 }),
                }),
            }));
    });

    it('rebases only the uncommitted half when a split Suunto Health batch sees credential rotation', async () => {
        const healthUserID = 'suunto-health-user';

        const tokenRef = {
            path: `suuntoAppAccessTokens/${healthUserID}/tokens/suunto-user-1`,
            parent: { parent: { id: healthUserID } },
        };

        const tokenSnapshot = {
            id: 'suunto-user-1',
            data: () => ({
                userName: 'suunto-user-1',
                accessToken: 'suunto-access-token',
                tokenCredentialGeneration: 'suunto-credential-generation-1',
            }),
            ref: tokenRef,
        };

        const lifecycleGuards = {
            requiredExistingDocumentRef: tokenRef,
            requiredExistingTokenCredential: {
                accessToken: 'suunto-access-token',
                credentialGeneration: 'suunto-credential-generation-1',
            },
            requiredDocumentFieldValues: {
                documentRef: { path: 'suuntoHealthWebhookAccountBindings/binding-1' },
                expectedFields: { authorizationSource: 'oauth_callback' },
            },
            additionalRequiredDocumentFieldValues: [],
        };

        const rotatedGuards = {
            ...lifecycleGuards,
            requiredExistingTokenCredential: {
                accessToken: 'rotated-access-token',
                credentialGeneration: 'suunto-credential-generation-1',
            },
        };

        const healthResults = [{
            input: {
                provider: 'SuuntoApp',
                sourceRecordType: 'suunto_247_activity',
                sourceRecordKey: '2026-08-26:0',
            },
            observedAtMs: Date.parse('2026-08-26T12:00:00.000Z'),
        }, {
            input: {
                provider: 'SuuntoApp',
                sourceRecordType: 'suunto_247_recovery',
                sourceRecordKey: '2026-08-26:0',
            },
            observedAtMs: Date.parse('2026-08-26T13:00:00.000Z'),
        }];

        const writeResult = (sourceRecordId: string, status: 'written' | 'skipped_lifecycle_guard') => ({
            status,
            sourceRecordId,
            sourceRecord: null,
            chunksWritten: 0,
            chunksDeleted: 0,
        });

        const splitRequired = new Error('split required');
        hoisted.isHealthSourceRecordBatchSplittableError.mockImplementation(error => error === splitRequired);
        hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });
        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(lifecycleGuards);
        hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(rotatedGuards);
        hoisted.processSuuntoHealthQueueItem.mockResolvedValue({ healthResults, lifecycleGuards });
        hoisted.replaceHealthSourceRecords
            .mockRejectedValueOnce(splitRequired)
            .mockResolvedValueOnce([writeResult('activity', 'written')])
            .mockResolvedValueOnce([writeResult('recovery', 'skipped_lifecycle_guard')])
            .mockResolvedValueOnce([writeResult('recovery', 'written')]);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-health-split-credential-rotation',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: healthUserID,
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger: 'webhook',
            rangeStartMs: Date.parse('2026-08-26T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-08-27T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.replaceHealthSourceRecords.mock.calls.map(call => (
            (call[1] as Array<{ sourceRecordType: string }>).map(input => input.sourceRecordType)
        ))).toEqual([
            ['suunto_247_activity', 'suunto_247_recovery'],
            ['suunto_247_activity'],
            ['suunto_247_recovery'],
            ['suunto_247_recovery'],
        ]);
        expect(hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards).toHaveBeenCalledOnce();
        expect(hoisted.replaceHealthSourceRecords.mock.calls[3]?.[3]).toEqual(expect.objectContaining({
            requiredExistingTokenCredential: rotatedGuards.requiredExistingTokenCredential,
        }));
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'success',
            healthRecordsWritten: 2,
            healthRecordsUnchanged: 0,
        }));
    });

    it.each(['success', 'enqueue_rejected', 'enqueue_failure', 'marker_deleted', 'marker_stale', 'marker_failure', 'write_failure', 'checkpoint_failure'])(
        'durably hands off Suunto windows and resumes safely after %s', async failure => {
            const start = Date.parse('2026-08-01T00:00:00Z');
            const day = 86_400_000;

            const tokenData = { serviceName: ServiceNames.SuuntoApp, userName: 'suunto-user-1',
                accessToken: 'suunto-access-token', tokenCredentialGeneration: 'generation' };

            const tokenRef = { path: 'token', parent: { parent: { id: 'test-user-uid' } },
                get: async () => ({ exists: true, data: () => tokenData }) };

            const guards = { requiredExistingDocumentRef: tokenRef,
                requiredExistingTokenCredential: getTokenCredentialSnapshot(tokenData),
                requiredDocumentFieldValues: { documentRef: { path: 'binding',
                    get: async () => ({ exists: true, data: () => ({ generation: 'one' }) }) },
                expectedFields: { generation: 'one' } }, additionalRequiredDocumentFieldValues: [] };

            hoisted.tokenRootGet.mockResolvedValue({ docs: [{ id: 'suunto-user-1', ref: tokenRef,
                data: () => tokenData }], empty: false });
            hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(guards);
            hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(guards);
            const continuation = { nextStartMs: start + day, targetWindowMs: day, authorityDigest: 'a'.repeat(64) };
            hoisted.processSuuntoHealthQueueItem.mockResolvedValue({ lifecycleGuards: guards, continuation,
                healthResults: [{ input: { sourceRecordType: 'suunto_247_activity', sourceRecordKey: 'opaque' },
                    observedAtMs: start + 3_600_000 }] });

            const state: Record<string, unknown> = { id: 'suunto-continuation', dateCreated: 1_700_000_000_000,
                queueRevision: 'original', type: 'suunto_health_poll', provider: 'SuuntoApp',
                providerUserId: 'suunto-user-1', userID: 'test-user-uid', healthTrigger: 'backfill',
                rangeStartMs: start, rangeEndMs: start + 2 * day, processed: false, retryCount: 7,
                dispatchedToCloudTask: 1_700_000_000_500 };

            const update = vi.fn(async (data: Record<string, unknown>) => { Object.assign(state, data); });

            const ref = { path: 'sleepSyncQueue/suunto-continuation', parent: { id: 'sleepSyncQueue' }, update,
                get: async () => ({ exists: true, data: () => ({ ...state }) }) };

            hoisted.claimSleepQueueRevision.mockImplementation(async (_item, _user, owner) => {
                state.processingOwner = owner;
                state.processingRevision = `revision:${state.queueRevision}`;

                return 'claimed';
            });

            if (failure === 'enqueue_rejected') hoisted.enqueueSleepSyncTask.mockResolvedValueOnce(false);

            if (failure === 'enqueue_failure') hoisted.enqueueSleepSyncTask.mockRejectedValueOnce(Error('unavailable'));

            if (failure === 'marker_deleted') hoisted.markQueueItemDispatchedIfUserActive.mockResolvedValueOnce('skipped_deleted_user');

            if (failure === 'marker_stale') hoisted.markQueueItemDispatchedIfUserActive.mockResolvedValueOnce('not_current');

            if (failure === 'marker_failure') hoisted.markQueueItemDispatchedIfUserActive.mockRejectedValueOnce(Error('unavailable'));

            if (failure === 'write_failure') hoisted.replaceHealthSourceRecords.mockRejectedValueOnce(Error('unavailable'));

            if (failure === 'checkpoint_failure') hoisted.transactionUpdate.mockImplementationOnce(() => { throw Error('unavailable'); });

            const result = await processSleepSyncQueueItem({ ...state, ref } as unknown as SleepSyncQueueItemInterface);

            if (failure === 'write_failure' || failure === 'checkpoint_failure') {
                expect(state.suuntoHealthProgress).toBeUndefined();
                expect(state.queueRevision).toBe('original');
                expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
                expect(state.processed).toBe(false);

                return;
            }

            expect(result).toBe(failure === 'success' ? QueueResult.HealthContinuationScheduled
                : failure === 'marker_deleted' ? QueueResult.Processed : QueueResult.Deferred);
            expect(state).toMatchObject({ processed: false, retryCount: 0,
                suuntoHealthProgress: { ...continuation, recordsWritten: 1, lastObservedAtMs: start + 3_600_000 } });
            expect(state.queueRevision).not.toBe('original');
            expect(hoisted.updateHealthSyncState).not.toHaveBeenCalled();
            expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledWith('suunto-continuation', state.dateCreated,
                undefined, { queueRevision: state.queueRevision, queueDateCreated: state.dateCreated });
            // The next task (or dispatcher recovery) reads the durable cursor.
            hoisted.processSuuntoHealthQueueItem.mockResolvedValueOnce({ lifecycleGuards: guards,
                continuation: null, healthResults: [] });
            const final = await processSleepSyncQueueItem({ ...state, ref } as unknown as SleepSyncQueueItemInterface);
            expect(final).toBe(QueueResult.Processed);
            expect(hoisted.processSuuntoHealthQueueItem).toHaveBeenLastCalledWith(
                expect.objectContaining({ suuntoHealthProgress: expect.objectContaining(continuation) }),
                expect.anything(), 'test-user-uid', expect.anything(), expect.any(Function), expect.any(Function),
                expect.any(Function));
            expect(state).toMatchObject({ processed: true, resultStatus: 'success', healthRecordsWritten: 1 });
            expect(hoisted.updateHealthSyncState).toHaveBeenCalledWith('test-user-uid', 'SuuntoApp',
                expect.objectContaining({ lastObservedAtMs: start + 3_600_000 }), expect.any(Number), expect.anything());
        },
    );

    it.each([
        ['GarminAPI', 'pending'], ['SuuntoApp', 'pending'], ['COROSAPI', 'pending'],
        ['GarminAPI', 'exhausted'], ['SuuntoApp', 'exhausted'], ['COROSAPI', 'exhausted'],
        ['GarminAPI', 'refreshed'], ['SuuntoApp', 'refreshed'], ['COROSAPI', 'refreshed'],
        ['GarminAPI', 'replaced'], ['SuuntoApp', 'replaced'], ['COROSAPI', 'replaced'],
        ['GarminAPI', 'read_failed'], ['SuuntoApp', 'read_failed'], ['COROSAPI', 'read_failed'],
    ] as const)('reports %s Health retries from the existing queue transition: %s', async (provider, outcome) => {
        hoisted.disabledProviders.splice(0);
        const account = `${provider}-account`;
        const accountField = provider === 'GarminAPI' ? 'userID' : provider === 'SuuntoApp' ? 'userName' : 'openId';
        const tokenData = { [accountField]: account, accessToken: 'original-token', tokenCredentialGeneration: 'original-generation' };
        let tokenReadFailed = false;

        const tokenRef = { path: `${provider}/test-user-uid/tokens/account`, parent: { parent: { id: 'test-user-uid' } },
            get: async () => {
                if (tokenReadFailed) throw new Error('PRIVATE_TOKEN_DOCUMENT_PATH');

                return { exists: true, data: () => tokenData };
            } };

        const token = { id: account, exists: true, ref: tokenRef, data: () => tokenData };

        const guards = { requiredExistingDocumentRef: tokenRef,
            requiredExistingTokenCredential: getTokenCredentialSnapshot(tokenData),
            requiredDocumentFieldValues: { documentRef: { path: 'connection' }, expectedFields: { connectionStateGeneration: 'connection-1' } },
            additionalRequiredDocumentFieldValues: [] };

        hoisted.tokenRootGet.mockResolvedValue({ docs: [token], empty: false });
        hoisted.getActiveCOROSTokenSnapshot.mockResolvedValue(token);
        hoisted.getServiceConnectionMeta.mockResolvedValue({ providerUserId: account, connectionState: 'connected', connectionStateGeneration: 'connection-1' });
        hoisted.captureActiveGarminHealthWriteLifecycleGuards.mockResolvedValue(guards);
        hoisted.captureSuuntoHealthWriteLifecycleGuards.mockResolvedValue(guards);
        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(guards);
        hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(guards);

        if (provider === 'GarminAPI') hoisted.processGarminHealthQueueItem.mockRejectedValue(new Error('provider unavailable'));
        else if (provider === 'SuuntoApp') hoisted.processSuuntoHealthQueueItem.mockRejectedValue(new Error('provider unavailable'));
        else hoisted.requestGet.mockRejectedValue(new Error('provider unavailable'));
        hoisted.updateHealthSyncState.mockImplementationOnce(async () => {
            if (outcome === 'refreshed') tokenData.accessToken = 'refreshed-token';

            if (outcome === 'replaced') tokenData.tokenCredentialGeneration = 'replacement-generation';

            if (outcome === 'read_failed') tokenReadFailed = true;

            return true;
        });

        const state: Record<string, unknown> = {
            provider, providerUserId: account, userID: 'test-user-uid', dateCreated: 1_700_000_000_000,
            processed: false, queueRevision: 'retry-status', retryCount: outcome === 'pending' ? 0 : PROVIDER_MAX_RETRY_COUNT - 1,
            type: provider === 'GarminAPI' ? 'garmin_ping' : provider === 'SuuntoApp' ? 'suunto_health_poll' : 'coros_poll',
            ...(provider === 'GarminAPI' ? { garminSummaryType: 'dailies',
                callbackURL: 'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=fixture-token',
            } : { ...(provider === 'SuuntoApp' ? { healthTrigger: 'poll' } : {}),
                rangeStartMs: Date.parse('2026-04-28T00:00:00Z'), rangeEndMs: Date.parse('2026-04-29T00:00:00Z'),
            }),
        };

        let claimedOwner = '';
        hoisted.claimSleepQueueRevision.mockImplementation(async (_item, _uid, owner) => {
            claimedOwner = owner;
            Object.assign(state, { processingOwner: owner, processingRevision: 'revision:retry-status' });

            return 'claimed';
        });

        const ref = { parent: { id: 'sleepSyncQueue' }, update: async (patch: object) => { Object.assign(state, patch); },
            get: async () => ({ exists: true, data: () => ({ ...state }) }) };

        // The live transaction, not this stale input count, owns exhaustion.
        if (outcome === 'pending') delete state.userID; // Legacy durable row; the worker has resolved its owner.
        const result = await processSleepSyncQueueItem({ ...state, userID: 'test-user-uid', retryCount: 0, id: 'health-retry', ref } as unknown as SleepSyncQueueItemInterface);
        expect(result, JSON.stringify(hoisted.loggerWarn.mock.calls)).toBe(outcome === 'pending' ? QueueResult.RetryIncremented
            : outcome === 'read_failed' ? QueueResult.Failed : QueueResult.MovedToDLQ);
        expect(hoisted.updateHealthSyncState.mock.calls[0][2]).toMatchObject({ status: 'failed', retryPending: true });
        expect(hoisted.updateHealthSyncState.mock.calls[0][4].additionalRequiredDocumentFieldValues).toContainEqual({
            documentRef: ref, expectedFields: { processed: false, queueRevision: 'retry-status',
                processingOwner: claimedOwner, processingRevision: 'revision:retry-status' },
        });

        if (outcome === 'pending' || outcome === 'replaced' || outcome === 'read_failed') {
            expect(hoisted.updateHealthSyncState).toHaveBeenCalledOnce();

            if (outcome === 'read_failed') {
                expect(hoisted.batchDelete).not.toHaveBeenCalled();
                expect(JSON.stringify(hoisted.loggerError.mock.calls)).not.toContain('PRIVATE_TOKEN_DOCUMENT_PATH');
            }
        } else {
            expect(hoisted.updateHealthSyncState).toHaveBeenCalledTimes(2);
            expect(hoisted.updateHealthSyncState.mock.calls[1][2]).toMatchObject({ status: 'failed', retryPending: false });
            expect(hoisted.updateHealthSyncState.mock.calls[1][4]).toMatchObject({
                transaction: expect.anything(), requiredExistingTokenCredential: getTokenCredentialSnapshot(tokenData),
            });
            expect(hoisted.updateHealthSyncState.mock.calls[1][3]).toBe(hoisted.updateHealthSyncState.mock.calls[0][3]);
        }
    });

    it('rebases a credential-only rotation before recording a Suunto Health failure', async () => {
        const healthUserID = 'suunto-health-user';

        const tokenRef = {
            path: `suuntoAppAccessTokens/${healthUserID}/tokens/suunto-user-1`,
            parent: { parent: { id: healthUserID } },
        };

        const tokenSnapshot = {
            id: 'suunto-user-1',
            data: () => ({
                userName: 'suunto-user-1',
                accessToken: 'old-access-token',
                refreshToken: 'suunto-refresh-token',
                tokenCredentialGeneration: 'credential-generation-1',
            }),
            ref: tokenRef,
        };

        const initialGuards = {
            requiredExistingDocumentRef: tokenRef,
            requiredExistingTokenCredential: {
                accessToken: 'old-access-token',
                credentialGeneration: 'credential-generation-1',
            },
            requiredDocumentFieldValues: {
                documentRef: { path: 'suuntoHealthWebhookAccountBindings/binding-1' },
                expectedFields: { authorizationSource: 'oauth_callback' },
            },
            additionalRequiredDocumentFieldValues: [],
        };

        const rotatedGuards = {
            ...initialGuards,
            requiredExistingTokenCredential: {
                accessToken: 'rotated-access-token',
                credentialGeneration: 'credential-generation-1',
            },
        };

        hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });
        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(initialGuards);
        hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(rotatedGuards);
        const originalError = new Error('private-provider-error');
        hoisted.processSuuntoHealthQueueItem.mockImplementationOnce(async (_item, _token, _uid, _guards, _onGuards, onStage) => {
            onStage('statistics_request');
            throw originalError;
        });
        hoisted.getSuuntoHealthFailureTelemetry.mockReturnValueOnce({
            errorName: 'SuuntoHealthRequestError',
            errorCode: 'suunto_health_request_failed',
            providerStatusCode: 429,
        });
        hoisted.updateHealthSyncState
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-health-failure-after-credential-rotation',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: healthUserID,
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger: 'poll',
            rangeStartMs: Date.parse('2026-08-26T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-08-27T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.RetryIncremented);
        expect(hoisted.getSuuntoHealthFailureTelemetry).toHaveBeenCalledWith(
            originalError, 'statistics_request', expect.any(Number),
        );
        expect(hoisted.updateHealthSyncState).toHaveBeenCalledTimes(2);
        expect(hoisted.updateHealthSyncState).toHaveBeenNthCalledWith(
            1,
            healthUserID,
            'SuuntoApp',
            expect.objectContaining({
                status: 'failed',
                lastErrorCode: 'suunto_health_sync_failed',
            }),
            expect.any(Number),
            { ...initialGuards, additionalRequiredDocumentFieldValues: [{
                documentRef: expect.objectContaining({ update }), expectedFields: {
                    processed: false, dateCreated: 1_700_000_000_000,
                    processingOwner: expect.any(String), processingRevision: expect.any(String),
                },
            }] },
        );
        expect(hoisted.updateHealthSyncState).toHaveBeenNthCalledWith(
            2,
            healthUserID,
            'SuuntoApp',
            expect.objectContaining({
                status: 'failed',
                lastErrorCode: 'suunto_health_sync_failed',
            }),
            expect.any(Number),
            { ...rotatedGuards, additionalRequiredDocumentFieldValues: [{
                documentRef: expect.objectContaining({ update }), expectedFields: {
                    processed: false, dateCreated: 1_700_000_000_000,
                    processingOwner: expect.any(String), processingRevision: expect.any(String),
                },
            }] },
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            retryCount: 1,
            dispatchedToCloudTask: null,
        }));
        expect(hoisted.loggerError).toHaveBeenCalledWith(
            expect.stringContaining('Queue item suunto-health-failure-after-credential-rotation failed'),
            {
                errorName: 'SuuntoHealthRequestError',
                errorCode: 'suunto_health_request_failed',
                providerStatusCode: 429,
            },
        );
    });

    it('skips a failed Suunto Health item when rebasing finds changed account authority', async () => {
        const healthUserID = 'suunto-health-user';

        const tokenRef = {
            path: `suuntoAppAccessTokens/${healthUserID}/tokens/suunto-user-1`,
            parent: { parent: { id: healthUserID } },
        };

        const tokenSnapshot = {
            id: 'suunto-user-1',
            data: () => ({
                userName: 'suunto-user-1',
                accessToken: 'old-access-token',
                refreshToken: 'suunto-refresh-token',
                tokenCredentialGeneration: 'credential-generation-1',
            }),
            ref: tokenRef,
        };

        const initialGuards = {
            requiredExistingDocumentRef: tokenRef,
            requiredExistingTokenCredential: {
                accessToken: 'old-access-token',
                credentialGeneration: 'credential-generation-1',
            },
            requiredDocumentFieldValues: {
                documentRef: { path: 'suuntoHealthWebhookAccountBindings/binding-1' },
                expectedFields: { authorizationSource: 'oauth_callback' },
            },
            additionalRequiredDocumentFieldValues: [],
        };

        hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });
        hoisted.captureActiveSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(initialGuards);
        hoisted.captureCurrentSuuntoWebhookWriteLifecycleGuards.mockResolvedValue(null);
        hoisted.processSuuntoHealthQueueItem.mockRejectedValueOnce(new Error('provider unavailable'));
        hoisted.updateHealthSyncState.mockResolvedValueOnce(false);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-health-failure-after-authority-change',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: healthUserID,
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger: 'poll',
            rangeStartMs: Date.parse('2026-08-26T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-08-27T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.updateHealthSyncState).toHaveBeenCalledOnce();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
        }));
        expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ retryCount: 1 }));
    });

    it('skips a webhook queue item before provider I/O when its captured connection generation changed', async () => {
        const healthUserID = 'suunto-health-user';

        const tokenRef = {
            path: `suuntoAppAccessTokens/${healthUserID}/tokens/suunto-user-1`,
            parent: { parent: { id: healthUserID } },
        };

        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-user-1',
                data: () => ({
                    userName: 'suunto-user-1',
                    accessToken: 'suunto-access-token',
                    tokenCredentialGeneration: 'suunto-credential-generation-1',
                }),
                ref: tokenRef,
            }],
            empty: false,
        });
        hoisted.captureSuuntoHealthWriteLifecycleGuards.mockResolvedValue({
            requiredExistingDocumentRef: tokenRef,
            requiredExistingTokenCredential: {
                accessToken: 'suunto-access-token',
                credentialGeneration: 'suunto-credential-generation-1',
            },
            requiredDocumentFieldValues: {
                expectedFields: { connectionStateGeneration: 'connection-generation-new' },
            },
            additionalRequiredDocumentFieldValues: [],
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-health-stale-webhook-generation',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: healthUserID,
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger: 'webhook',
            suuntoHealthTokenCredentialGeneration: 'suunto-credential-generation-1',
            suuntoHealthConnectionStateGeneration: 'connection-generation-old',
            rangeStartMs: Date.parse('2026-08-26T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-08-27T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.processSuuntoHealthQueueItem).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
        }));
    });

    it('skips webhook work before provider I/O when its captured token-root revision changed', async () => {
        const healthUserID = 'suunto-health-user';

        const tokenRef = {
            path: `suuntoAppAccessTokens/${healthUserID}/tokens/suunto-user-1`,
            parent: { parent: { id: healthUserID } },
        };

        hoisted.tokenRootGet.mockResolvedValue({
            docs: [{
                id: 'suunto-user-1',
                data: () => ({
                    userName: 'suunto-user-1',
                    accessToken: 'suunto-access-token',
                    tokenCredentialGeneration: 'suunto-credential-generation-1',
                }),
                ref: tokenRef,
            }],
            empty: false,
        });
        hoisted.captureSuuntoHealthWriteLifecycleGuards.mockResolvedValue({
            requiredExistingDocumentRef: tokenRef,
            requiredExistingTokenCredential: {
                accessToken: 'suunto-access-token',
                credentialGeneration: 'suunto-credential-generation-1',
            },
            requiredDocumentFieldValues: {
                expectedFields: { connectionStateGeneration: 'connection-generation-1' },
            },
            additionalRequiredDocumentFieldValues: [{
                expectedFields: { activeOAuthCredentialGeneration: 'root-generation-new' },
            }],
        });
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-health-stale-root-generation',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: healthUserID,
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger: 'webhook',
            suuntoHealthTokenCredentialGeneration: 'suunto-credential-generation-1',
            suuntoHealthRootOAuthCredentialGeneration: 'root-generation-old',
            suuntoHealthConnectionStateGeneration: 'connection-generation-1',
            rangeStartMs: Date.parse('2026-08-26T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-08-27T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.processSuuntoHealthQueueItem).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
        }));
    });

    it('skips stale Suunto Health work when its OAuth root generation is no longer active', async () => {
        const healthUserID = 'suunto-health-user';

        const tokenRef = {
            path: `suuntoAppAccessTokens/${healthUserID}/tokens/suunto-user-1`,
            parent: { parent: { id: healthUserID } },
        };

        const tokenSnapshot = {
            id: 'suunto-user-1',
            data: () => ({
                userName: 'suunto-user-1',
                accessToken: 'stale-suunto-access-token',
                tokenCredentialGeneration: 'stale-suunto-credential-generation',
            }),
            ref: tokenRef,
        };

        const lifecycleGuards = {
            requiredExistingDocumentRef: tokenRef,
            requiredExistingTokenCredential: { accessToken: 'stale-suunto-access-token' },
            requiredDocumentFieldValues: {
                expectedFields: { connectionStateGeneration: 'stale-suunto-generation' },
            },
            additionalRequiredDocumentFieldValues: [],
        };

        const inactiveCredentialError = Object.assign(new Error('Inactive credential.'), {
            name: 'TokenUseSkippedForPendingDisconnectError',
            firebaseUserID: healthUserID,
            serviceName: ServiceNames.SuuntoApp,
            reason: 'inactive_oauth_credential',
        });

        hoisted.tokenRootGet.mockResolvedValue({ docs: [tokenSnapshot], empty: false });
        hoisted.captureSuuntoHealthWriteLifecycleGuards.mockResolvedValue(lifecycleGuards);
        hoisted.processSuuntoHealthQueueItem.mockRejectedValueOnce(inactiveCredentialError);
        const update = vi.fn().mockResolvedValue(undefined);

        const result = await processSleepSyncQueueItem({
            id: 'suunto-health-stale-oauth-generation',
            dateCreated: 1_700_000_000_000,
            dispatchedToCloudTask: 1_700_000_000_500,
            processed: false,
            provider: 'SuuntoApp',
            userID: healthUserID,
            providerUserId: 'suunto-user-1',
            retryCount: 0,
            type: 'suunto_health_poll',
            healthTrigger: 'poll',
            rangeStartMs: Date.parse('2026-08-26T00:00:00.000Z'),
            rangeEndMs: Date.parse('2026-08-27T00:00:00.000Z'),
            ref: { update } as unknown as NonNullable<SleepSyncQueueItemInterface['ref']>,
        });

        expect(result).toBe(QueueResult.Processed);
        expect(hoisted.replaceHealthSourceRecord).not.toHaveBeenCalled();
        expect(hoisted.updateHealthSyncState).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledWith(expect.objectContaining({
            resultStatus: 'skipped',
            skippedReason: 'user_or_provider_lifecycle_changed',
            skippedContext: 'USER_OR_PROVIDER_LIFECYCLE_GUARD',
        }));
    });
});
