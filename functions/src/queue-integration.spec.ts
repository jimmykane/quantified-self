import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import * as admin from 'firebase-admin';

// Mock firebase-functions
vi.mock('firebase-functions', () => ({
    config: () => ({
        suuntoapp: { subscription_key: 'test-key' }
    }),
    region: () => ({
        runWith: () => ({
            pubsub: { schedule: () => ({ onRun: () => { } }) }
        })
    })
}));

// Setup Firestore Mocks
const mockUpdate = vi.fn(() => Promise.resolve());
const mockRef = { update: mockUpdate, parent: { id: 'some-collection' } };

vi.mock('firebase-functions/logger', () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
}));

vi.mock('firebase-admin', () => {
    const mockFirestore = {
        collectionGroup: vi.fn(),
        collection: vi.fn(() => ({
            doc: vi.fn(() => ({
                get: vi.fn(),
                set: vi.fn(),
                delete: vi.fn(),
                update: vi.fn(),
            })),
            where: vi.fn().mockReturnThis(),
            get: vi.fn(),
        })),
        batch: vi.fn(() => ({
            set: vi.fn(),
            delete: vi.fn(),
            commit: vi.fn().mockResolvedValue(undefined),
        })),
    };
    const mockTimestamp = {
        fromDate: vi.fn((date) => ({ toDate: () => date })),
        now: vi.fn(() => ({ toDate: () => new Date() })),
    };
    const firestoreFunc = vi.fn(() => mockFirestore);
    (firestoreFunc as any).collectionGroup = mockFirestore.collectionGroup;
    (firestoreFunc as any).collection = mockFirestore.collection;
    (firestoreFunc as any).batch = mockFirestore.batch;
    (firestoreFunc as any).Timestamp = mockTimestamp;

    return {
        firestore: firestoreFunc
    };
});

// Mock dependencies
// Mock dependencies
const {
    mockMoveToDeadLetterQueue,
    mockGetTokenData,
    mockShouldSkipQueueWorkForDeletedUser,
} = vi.hoisted(() => ({
    mockMoveToDeadLetterQueue: vi.fn(),
    mockGetTokenData: vi.fn(),
    mockShouldSkipQueueWorkForDeletedUser: vi.fn(),
}));

vi.mock('./tokens', () => ({
    getTokenData: mockGetTokenData,
    TokenRefreshInProgressError: class TokenRefreshInProgressError extends Error {
        readonly name = 'TokenRefreshInProgressError';
    },
    TokenRefreshSkippedForDeletedUserError: class TokenRefreshSkippedForDeletedUserError extends Error {
        readonly name = 'TokenRefreshSkippedForDeletedUserError';
    },
    TerminalServiceAuthError: class TerminalServiceAuthError extends Error {},
}));

vi.mock('./queue/user-deletion-skip', () => ({
    shouldSkipQueueWorkForDeletedUser: mockShouldSkipQueueWorkForDeletedUser,
}));

vi.mock('./queue-utils', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        moveToDeadLetterQueue: mockMoveToDeadLetterQueue,
    };
});

vi.mock('./request-helper', () => ({
    get: vi.fn(),
    getBinaryResponse: vi.fn(),
}));

vi.mock('@sports-alliance/sports-lib', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        EventImporterFIT: {
            getFromArrayBuffer: vi.fn(() => ({
                startDate: new Date(),
                getID: () => 'event-123',
                getActivities: () => [],
            }))
        }
    };
});

vi.mock('./utils', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        generateIDFromParts: vi.fn(() => 'id123'),
        setEvent: vi.fn(() => Promise.resolve())
    };
});

vi.mock('./queue/provider-event-id', () => ({
    resolveProviderImportEventID: vi.fn().mockResolvedValue('event-123'),
}));

vi.mock('./activity-sync/outbound-fingerprint', () => ({
    isActivitySyncOutboundEcho: vi.fn().mockResolvedValue(false),
}));

import { parseWorkoutQueueItemForServiceName } from './queue';
import { getTokenData } from './tokens';
import * as requestHelper from './request-helper';

function createSyntheticFitResponse() {
    const fit = Buffer.alloc(32);
    fit.writeUInt8(14, 0);
    fit.writeUInt8(0x20, 1);
    fit.writeUInt32LE(16, 4);
    fit.write('.FIT', 8, 'ascii');

    return {
        body: fit,
        statusCode: 200,
        contentType: 'application/octet-stream',
        contentLength: fit.length,
    };
}

describe('Queue Integration Logic', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetTokenData.mockReset();
        mockMoveToDeadLetterQueue.mockReset();
        mockShouldSkipQueueWorkForDeletedUser.mockReset();
        mockShouldSkipQueueWorkForDeletedUser.mockResolvedValue(false);
        vi.mocked(requestHelper.get).mockReset();
        vi.mocked(requestHelper.getBinaryResponse).mockReset();
    });

    it('should move to Dead Letter Queue (fail fast) if no tokens are found', async () => {
        const { moveToDeadLetterQueue } = await import('./queue-utils');

        vi.mocked(admin.firestore().collectionGroup, { partial: true }).mockReturnValue({
            where: vi.fn().mockReturnThis(),
            get: vi.fn().mockResolvedValue({ size: 0, docs: [] })
        });

        const queueItem = {
            id: 'item-123',
            retryCount: 0,
            ref: mockRef
        };

        await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, queueItem as any);

        expect(moveToDeadLetterQueue).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'item-123' }),
            expect.any(Error),
            undefined, // bulkWriter is not passed
            'NO_TOKEN_FOUND'
        );
    });

    it('should exit early and mark as processed on the first successful import', async () => {
        // Mock 2 tokens
        vi.mocked(admin.firestore().collectionGroup, { partial: true }).mockReturnValue({
            where: vi.fn().mockReturnThis(),
            get: vi.fn().mockResolvedValue({
                size: 2,
                docs: [
                    { id: 'token-1', ref: { parent: { parent: { id: 'user-1' } } }, data: () => ({}) },
                    { id: 'token-2', ref: { parent: { parent: { id: 'user-1' } } }, data: () => ({}) }
                ]
            })
        });

        // First token succeeds
        vi.mocked(getTokenData, { partial: true }).mockResolvedValueOnce({ accessToken: 'valid-1' });
        vi.mocked(requestHelper.getBinaryResponse).mockResolvedValueOnce(createSyntheticFitResponse());

        const queueItem = {
            id: 'item-123',
            retryCount: 0,
            ref: mockRef,
            userName: 'test-user'
        };

        await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, queueItem as any);

        // Verification
        expect(getTokenData).toHaveBeenCalledTimes(1); // Should only try the first token
        expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
            processed: true
        }));
    });

    it('should try subsequent tokens if the first one fails to refresh', async () => {
        // Mock 2 tokens
        vi.mocked(admin.firestore().collectionGroup, { partial: true }).mockReturnValue({
            where: vi.fn().mockReturnThis(),
            get: vi.fn().mockResolvedValue({
                size: 2,
                docs: [
                    { id: 'token-1', ref: { parent: { parent: { id: 'user-1' } } }, data: () => ({}) },
                    { id: 'token-2', ref: { parent: { parent: { id: 'user-1' } } }, data: () => ({}) }
                ]
            })
        });

        // First token refresh fails
        vi.mocked(getTokenData).mockRejectedValueOnce(new Error('Refresh failed'));
        // Second token succeeds
        vi.mocked(getTokenData, { partial: true }).mockResolvedValueOnce({ accessToken: 'valid-2' });
        vi.mocked(requestHelper.getBinaryResponse).mockResolvedValueOnce(createSyntheticFitResponse());

        const queueItem = {
            id: 'item-123',
            retryCount: 0,
            ref: mockRef,
            userName: 'test-user'
        };

        await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, queueItem as any);

        // Verification
        expect(getTokenData).toHaveBeenCalledTimes(2); // Should try both
        expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
            processed: true
        }));
    });

    it('should increment retry count if all tokens fail', async () => {
        // Mock 1 token
        vi.mocked(admin.firestore().collectionGroup, { partial: true }).mockReturnValue({
            where: vi.fn().mockReturnThis(),
            get: vi.fn().mockResolvedValue({
                size: 1,
                docs: [{ id: 'token-1', ref: { parent: { parent: { id: 'user-1' } } }, data: () => ({}) }]
            })
        });

        // All tokens fail
        vi.mocked(getTokenData).mockRejectedValue(new Error('All Refresh failed'));

        const queueItem = {
            id: 'item-123',
            retryCount: 0,
            ref: mockRef,
            userName: 'test-user'
        };

        await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, queueItem as any);

        // Verification
        expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
            retryCount: 1,
            errors: expect.arrayContaining([
                expect.objectContaining({ error: 'All Refresh failed' })
            ])
        }));
    });
});
