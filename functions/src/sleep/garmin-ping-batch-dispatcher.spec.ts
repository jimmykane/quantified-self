import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as admin from 'firebase-admin';
import { QueueDispatchMarkerResult } from '../queue/dispatch-marker';
import { SleepSyncQueueItemInterface } from '../queue/queue-item.interface';

const hoisted = vi.hoisted(() => ({
    onDocumentWritten: vi.fn((_options: unknown, handler: unknown) => handler),
    getUserDeletionGuardState: vi.fn(),
    deleteSleepQueueRevisionWithTombstone: vi.fn(),
    markQueueItemDispatchedIfUserActive: vi.fn(),
    enqueueSleepSyncTask: vi.fn(),
    loggerInfo: vi.fn(),
    loggerWarn: vi.fn(),
}));

vi.mock('firebase-admin', () => ({
    firestore: vi.fn(() => ({})),
}));

vi.mock('firebase-functions/logger', () => ({
    info: hoisted.loggerInfo,
    warn: hoisted.loggerWarn,
    error: vi.fn(),
}));

vi.mock('firebase-functions/v2/firestore', () => ({
    onDocumentWritten: hoisted.onDocumentWritten,
}));

vi.mock('../shared/user-deletion-guard', () => ({
    getUserDeletionGuardState: hoisted.getUserDeletionGuardState,
}));

vi.mock('../queue/dispatch-marker', async importOriginal => ({
    ...(await importOriginal<typeof import('../queue/dispatch-marker')>()),
    markQueueItemDispatchedIfUserActive: hoisted.markQueueItemDispatchedIfUserActive,
}));

vi.mock('./queue-revision', async importOriginal => ({
    ...(await importOriginal<typeof import('./queue-revision')>()),
    deleteSleepQueueRevisionWithTombstone: hoisted.deleteSleepQueueRevisionWithTombstone,
}));

vi.mock('../utils', () => ({
    enqueueSleepSyncTask: hoisted.enqueueSleepSyncTask,
}));

import {
    dispatchGarminPingBatchOnWrite,
    dispatchGarminPingBatchQueueRevision,
    shouldDispatchGarminPingBatchWrite,
} from './garmin-ping-batch-dispatcher';

const registeredTriggerOptions = hoisted.onDocumentWritten.mock.calls[0]?.[0];

function queueItem(overrides: Partial<SleepSyncQueueItemInterface> = {}): SleepSyncQueueItemInterface {
    return {
        id: 'batch-1',
        dateCreated: 1_700_000_000_000,
        queueRevision: 'revision-1',
        retryCount: 0,
        processed: false,
        dispatchedToCloudTask: null,
        type: 'garmin_ping_batch',
        provider: 'GarminAPI',
        userID: 'uid-1',
        providerUserId: 'garmin-user-1',
        garminSummaryType: 'dailies',
        garminCallbackURLs: ['https://apis.garmin.com/wellness-api/rest/dailies?token=opaque'],
        ...overrides,
    };
}

describe('Garmin Ping batch Firestore dispatcher', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.getUserDeletionGuardState.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.enqueueSleepSyncTask.mockResolvedValue(true);
        hoisted.markQueueItemDispatchedIfUserActive
            .mockResolvedValue(QueueDispatchMarkerResult.Marked);
        hoisted.deleteSleepQueueRevisionWithTombstone.mockResolvedValue(true);
    });

    function writeEvent(beforeItem: SleepSyncQueueItemInterface | undefined, afterItem: SleepSyncQueueItemInterface | undefined,
        currentItem = afterItem) {
        const ref = {
            get: vi.fn().mockResolvedValue({ exists: !!currentItem, data: () => currentItem }),
        } as unknown as admin.firestore.DocumentReference;

        const event = {
            data: {
                before: { exists: !!beforeItem, data: () => beforeItem },
                after: { exists: !!afterItem, data: () => afterItem, ref, id: 'batch-1' },
            },
            params: { queueItemId: 'batch-1' }, id: 'private-event-id',
        };

        const run = () => (dispatchGarminPingBatchOnWrite as unknown as (value: typeof event) => Promise<void>)(event);

        return { run, ref, event };
    }

    it.each([
        ['another queue type', queueItem({ type: 'garmin_ping' }), undefined],
        ['a processed batch', queueItem({ processed: true }), undefined],
        ['a marked batch', queueItem({ dispatchedToCloudTask: 1234 }), undefined],
        ['the same revision', queueItem({ retryCount: 1 }), queueItem()],
        ['an invalid revision', queueItem({ queueRevision: undefined, dateCreated: NaN }), queueItem()],
    ] as const)('acknowledges %s without querying or enqueueing', async (_label, after, before) => {
        const { run, ref } = writeEvent(before, after);
        await run();

        expect(ref.get).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('acknowledges missing data and deletes without reading a deleted snapshot or enqueueing', async () => {
        const { run, event, ref } = writeEvent(queueItem(), undefined);
        const beforeData = vi.fn(() => queueItem());
        event.data.before.data = beforeData;
        await expect(run()).resolves.toBeUndefined();
        const handler = dispatchGarminPingBatchOnWrite as unknown as (event: { params: object }) => Promise<void>;
        await expect(handler({ params: {} })).resolves.toBeUndefined();

        expect(beforeData).not.toHaveBeenCalled();
        expect(ref.get).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it.each([
        ['a new document', undefined],
        ['a replacement revision', queueItem()],
    ] as const)('acknowledges a confirmed dispatch of %s with revision-bound task identity', async (_label, before) => {
        const { run, ref } = writeEvent(before, queueItem({ queueRevision: 'revision-2' }));
        await expect(run()).resolves.toBeUndefined();

        expect(ref.get).toHaveBeenCalledOnce();
        expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledExactlyOnceWith('batch-1', 1_700_000_000_000, undefined, {
            queueRevision: 'revision-2', queueDateCreated: 1_700_000_000_000,
            recoveryTaskKey: 'firestore-private-event-id',
        });
        expect(hoisted.markQueueItemDispatchedIfUserActive).toHaveBeenCalledOnce();
        expect(hoisted.loggerInfo.mock.calls.map(([message]) => message))
            .not.toContain('[GarminPingBatchDispatcher] Invocation summary');
    });

    it('acknowledges a confirmed task when its revision is replaced before the marker write', async () => {
        const replacement = queueItem({ queueRevision: 'revision-2' });
        hoisted.markQueueItemDispatchedIfUserActive.mockImplementationOnce(async ({ isCurrent }) => {
            expect(isCurrent(replacement)).toBe(false);

            return QueueDispatchMarkerResult.NotCurrent;
        });

        await expect(writeEvent(undefined, queueItem()).run()).resolves.toBeUndefined();
        expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledOnce();
        expect(hoisted.markQueueItemDispatchedIfUserActive).toHaveBeenCalledOnce();
        expect(hoisted.deleteSleepQueueRevisionWithTombstone).not.toHaveBeenCalled();
    });

    it('propagates the original marker error after a confirmed task', async () => {
        const error = new Error('marker unavailable');
        hoisted.markQueueItemDispatchedIfUserActive.mockRejectedValueOnce(error);

        await expect(writeEvent(undefined, queueItem()).run()).rejects.toBe(error);
        expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledOnce();
    });

    it.each([
        ['the event snapshot', true, 0],
        ['the current snapshot', false, 1],
    ] as const)('acknowledges an active processing lease in %s without enqueueing', async (_label, leaseInEvent, expectedReads) => {
        const leasedItem = queueItem({
            processingOwner: 'private-worker', processingRevision: 'revision:revision-1',
            processingLeaseExpiresAt: Date.now() + 60_000,
        });

        const { run, ref } = writeEvent(undefined, leaseInEvent ? leasedItem : queueItem(), leasedItem);

        await expect(run()).resolves.toBeUndefined();
        expect(ref.get).toHaveBeenCalledTimes(expectedReads);
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(hoisted.markQueueItemDispatchedIfUserActive).not.toHaveBeenCalled();
    });

    it('propagates an enqueue exception without marking the revision', async () => {
        const error = new Error('Cloud Tasks unavailable');
        hoisted.enqueueSleepSyncTask.mockRejectedValueOnce(error);

        await expect(writeEvent(undefined, queueItem()).run()).rejects.toBe(error);
        expect(hoisted.markQueueItemDispatchedIfUserActive).not.toHaveBeenCalled();
    });

    it('registers a retryable queue-write trigger outside the webhook handler', () => {
        expect(registeredTriggerOptions).toEqual(expect.objectContaining({
            document: 'sleepSyncQueue/{queueItemId}',
            region: 'europe-west2',
            memory: '512MiB',
            maxInstances: 100,
            concurrency: 10,
            retry: true,
        }));
        expect(dispatchGarminPingBatchOnWrite).toBeTypeOf('function');
    });

    it('dispatches creates and genuinely new queue revisions', () => {
        const firstRevision = queueItem();

        const secondRevision = queueItem({
            queueRevision: 'revision-2',
            retryCount: 0,
            dispatchedToCloudTask: null,
        });

        expect(shouldDispatchGarminPingBatchWrite(
            false,
            undefined,
            firstRevision,
        )).toBe(true);
        expect(shouldDispatchGarminPingBatchWrite(
            true,
            firstRevision,
            secondRevision,
        )).toBe(true);
    });

    it('does not redispatch retry-state writes for the same queue revision', () => {
        const dispatchedRevision = queueItem({
            dispatchedToCloudTask: 1_700_000_000_500,
        });

        const retryState = queueItem({
            retryCount: 1,
            dispatchedToCloudTask: null,
        });

        expect(shouldDispatchGarminPingBatchWrite(
            true,
            dispatchedRevision,
            retryState,
        )).toBe(false);
    });

    it('leaves same-revision retry writes to the existing Cloud Task backoff', async () => {
        const ref = {
            get: vi.fn(),
        } as unknown as admin.firestore.DocumentReference;

        const handler = dispatchGarminPingBatchOnWrite as unknown as (event: {
            data: {
                before: { exists: boolean; data: () => SleepSyncQueueItemInterface };
                after: {
                    exists: boolean;
                    data: () => SleepSyncQueueItemInterface;
                    ref: admin.firestore.DocumentReference;
                    id: string;
                };
            };
            params: { queueItemId: string };
            id: string;
        }) => Promise<void>;

        await handler({
            data: {
                before: {
                    exists: true,
                    data: () => queueItem({
                        dispatchedToCloudTask: 1_700_000_000_500,
                    }),
                },
                after: {
                    exists: true,
                    data: () => queueItem({
                        retryCount: 1,
                        dispatchedToCloudTask: null,
                    }),
                    ref,
                    id: 'batch-1',
                },
            },
            params: { queueItemId: 'batch-1' },
            id: 'retry-write-event',
        });

        expect(ref.get).not.toHaveBeenCalled();
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('uses the creation timestamp to distinguish legacy queue revisions', () => {
        const firstRevision = queueItem({ queueRevision: undefined });

        const retryState = queueItem({
            queueRevision: undefined,
            retryCount: 1,
        });

        const replacement = queueItem({
            queueRevision: undefined,
            dateCreated: firstRevision.dateCreated + 1,
        });

        expect(shouldDispatchGarminPingBatchWrite(
            true,
            firstRevision,
            retryState,
        )).toBe(false);
        expect(shouldDispatchGarminPingBatchWrite(
            true,
            firstRevision,
            replacement,
        )).toBe(true);
    });

    it('dispatches the current batch revision and guards the marker write', async () => {
        const item = queueItem();

        const ref = {
            get: vi.fn().mockResolvedValue({ exists: true, data: () => item }),
            parent: { id: 'sleepSyncQueue' },
        } as unknown as admin.firestore.DocumentReference;

        const result = await dispatchGarminPingBatchQueueRevision(
            item.id,
            ref,
            item,
            'event-1',
            1_700_000_001_000,
        );

        expect(result).toBe('dispatched');
        expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledWith(
            'batch-1',
            1_700_000_000_000,
            undefined,
            {
                queueRevision: 'revision-1',
                queueDateCreated: 1_700_000_000_000,
                recoveryTaskKey: 'firestore-event-1',
            },
        );
        const markerParams = hoisted.markQueueItemDispatchedIfUserActive.mock.calls[0][0];
        expect(markerParams.cleanupOnDeletedUser).toBe(false);
        expect(markerParams.isCurrent(item)).toBe(true);
        expect(markerParams.isCurrent(queueItem({ queueRevision: 'revision-2' }))).toBe(false);
        expect(markerParams.isCurrent(queueItem({ queueRevision: undefined }))).toBe(false);
    });

    it('does not dispatch a stale event snapshot after the queue revision changes', async () => {
        const eventItem = queueItem();

        const ref = {
            get: vi.fn().mockResolvedValue({
                exists: true,
                data: () => queueItem({ queueRevision: 'revision-2' }),
            }),
        } as unknown as admin.firestore.DocumentReference;

        await expect(dispatchGarminPingBatchQueueRevision(
            eventItem.id,
            ref,
            eventItem,
            'event-1',
        )).resolves.toBe('stale');
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('revision-guards cleanup when deletion begins after task creation', async () => {
        const item = queueItem();

        const ref = {
            get: vi.fn().mockResolvedValue({ exists: true, data: () => item }),
            parent: { id: 'sleepSyncQueue' },
        } as unknown as admin.firestore.DocumentReference;

        hoisted.markQueueItemDispatchedIfUserActive
            .mockResolvedValueOnce(QueueDispatchMarkerResult.SkippedDeletedUser);

        await expect(dispatchGarminPingBatchQueueRevision(
            item.id,
            ref,
            item,
            'event-1',
        )).resolves.toBe('deleted');
        expect(hoisted.enqueueSleepSyncTask).toHaveBeenCalledOnce();
        expect(hoisted.deleteSleepQueueRevisionWithTombstone).toHaveBeenCalledWith(
            ref,
            item.id,
            { queueRevision: item.queueRevision, dateCreated: item.dateCreated },
            'sleepSyncQueue',
            'user_deletion_guard',
        );
    });

    it('guards a legacy batch marker with its exact creation timestamp', async () => {
        const item = queueItem({ queueRevision: undefined });

        const ref = {
            get: vi.fn().mockResolvedValue({ exists: true, data: () => item }),
            parent: { id: 'sleepSyncQueue' },
        } as unknown as admin.firestore.DocumentReference;

        await expect(dispatchGarminPingBatchQueueRevision(
            item.id,
            ref,
            item,
            'event-legacy',
        )).resolves.toBe('dispatched');

        const markerParams = hoisted.markQueueItemDispatchedIfUserActive.mock.calls[0][0];
        expect(markerParams.isCurrent(item)).toBe(true);
        expect(markerParams.isCurrent(queueItem({
            queueRevision: undefined,
            dateCreated: item.dateCreated + 1,
        }))).toBe(false);
    });

    it('cleans up instead of dispatching after account deletion begins', async () => {
        const item = queueItem();

        const ref = {
            get: vi.fn().mockResolvedValue({ exists: true, data: () => item }),
            parent: { id: 'sleepSyncQueue' },
        } as unknown as admin.firestore.DocumentReference;

        hoisted.getUserDeletionGuardState.mockResolvedValue({
            userExists: true,
            deletionInProgress: true,
            shouldSkip: true,
        });

        await expect(dispatchGarminPingBatchQueueRevision(
            item.id,
            ref,
            item,
            'event-1',
        )).resolves.toBe('deleted');
        expect(hoisted.deleteSleepQueueRevisionWithTombstone).toHaveBeenCalledWith(
            ref,
            item.id,
            item,
            'sleepSyncQueue',
            'user_deletion_guard',
        );
        expect(hoisted.enqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('retries the Firestore event when Cloud Task creation is not confirmed', async () => {
        hoisted.enqueueSleepSyncTask.mockResolvedValueOnce(false);

        await expect(writeEvent(undefined, queueItem()).run())
            .rejects.toThrow('Garmin Ping batch Cloud Task dispatch was not confirmed.');
        expect(hoisted.markQueueItemDispatchedIfUserActive).not.toHaveBeenCalled();
        expect(hoisted.loggerWarn).toHaveBeenCalledExactlyOnceWith(
            '[GarminPingBatchDispatcher] Cloud Task state was ambiguous; leaving batch for scheduled reconciliation.',
            { queueItemId: 'batch-1' },
        );
        expect(hoisted.loggerInfo.mock.calls.map(([message]) => message))
            .not.toContain('[GarminPingBatchDispatcher] Invocation summary');
    });

    it('ignores non-batch and already-dispatched writes', async () => {
        const ref = { get: vi.fn() } as unknown as admin.firestore.DocumentReference;

        await expect(dispatchGarminPingBatchQueueRevision(
            'sleep-1',
            ref,
            queueItem({ type: 'garmin_ping' }),
            'event-1',
        )).resolves.toBe('ignored');
        await expect(dispatchGarminPingBatchQueueRevision(
            'batch-1',
            ref,
            queueItem({ dispatchedToCloudTask: 1_700_000_000_500 }),
            'event-2',
        )).resolves.toBe('ignored');
        expect(ref.get).not.toHaveBeenCalled();
    });
});
