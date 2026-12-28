import { createHash, randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_SYNC_ROUTE_IDS } from '../../../shared/activity-sync-routes';
import { createCOROSActivityFITFixture } from '../../test-utils/coros-activity-fit';
import { createCOROSGenericRetryFIT } from '../coros/activity-fit';
import type { ActivitySyncQueueItemInterface } from '../queue/queue-item.interface';
import { PROVIDER_MAX_RETRY_COUNT } from '../shared/queue-config';
import { ProviderOperationError } from '../shared/provider-operation-error';

const io = vi.hoisted(() => ({ download: vi.fn(), upload: vi.fn(), status: vi.fn(), fingerprint: vi.fn() }));

vi.unmock('@sports-alliance/sports-lib');

vi.mock('firebase-admin', async original => {
    const actual = await original<{ default: typeof admin }>();
    return { ...actual, apps: [], initializeApp: actual.default.initializeApp, firestore: actual.default.firestore,
        storage: () => ({ bucket: () => ({ file: () => ({ download: io.download }) }) }) };
});

vi.mock('../utils', async original => ({ ...await original<typeof import('../utils')>(), hasProAccess: async () => true }));

vi.mock('./settings', () => ({ isActivitySyncRouteEnabledForUser: async () => true }));

vi.mock('./metadata', () => ({
    setActivitySyncProcessingMetadata: vi.fn(), setActivitySyncSuccessMetadata: vi.fn(),
    setActivitySyncSkippedMetadata: vi.fn(), setActivitySyncRetryingMetadata: vi.fn(),
    setActivitySyncRetryingMetadataIfQueueItemDeferred: vi.fn(), setActivitySyncFailedMetadata: vi.fn(),
    toActivitySyncMetadataError: () => ({ code: 'synthetic', message: 'Synthetic rejection' }),
}));

vi.mock('./outbound-fingerprint', () => ({ recordActivitySyncOutboundFingerprint: io.fingerprint }));

vi.mock('../coros/activities', () => ({ uploadActivityFileToCOROS: io.upload, getCOROSActivityUploadStatus: io.status }));

vi.mock('../coros/account', () => ({ getActiveCOROSTokenSnapshot: async () => ({ id: 'same-coros-account' }) }));

import { processActivitySyncQueueItem } from './process-queue-item';
import { QueueResult } from '../queue-utils';

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('COROS Generic restart in isolated Firestore', () => {
    if (process.env.FIRESTORE_EMULATOR_HOST && !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST)) {
        throw new Error('Loopback Firestore emulator required.');
    }

    let db: admin.firestore.Firestore;
    const account = 'same-coros-account';
    const originalID = '9223372036854775806';
    const fallbackID = '9223372036854775807';
    const original = createCOROSActivityFITFixture({ sport: 41, withGPS: false });
    const digest = createHash('sha256').update(original).digest('hex');

    beforeAll(() => {
        admin.initializeApp({ projectId: `demo-coros-restart-${randomUUID().slice(0, 8)}` });
        db = admin.firestore();
        // Match bootstrap.ts: dead-letter records omit undefined fields.
        db.settings({ ignoreUndefinedProperties: true });
    });
    afterAll(async () => { if (db) await db.terminate(); });
    beforeEach(() => {
        vi.clearAllMocks();
        io.download.mockResolvedValue([original]);
        io.fingerprint.mockResolvedValue({ exactFingerprintId: 'generic-fingerprint' });
        io.status.mockImplementation(async (_uid, id) => {
            if (id === originalID) throw new ProviderOperationError({
                serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_status', disposition: 'retryable',
                retryMode: 'restart', code: 'provider-processing-failed', message: 'Synthetic rejection',
                providerStatus: -1, providerUserId: account, providerOperationId: id, dlqContext: 'COROS_ACTIVITY_UPLOAD_FAILED',
            });

            if (id !== fallbackID) throw new Error('Unexpected synthetic upload ID');

            return { status: 'success', uploadId: id, providerUserId: account };
        });
        io.upload.mockImplementation(async (_uid, _bytes, options) => {
            expect(options.expectedProviderUserId).toBe(account);
            expect(options.reconcileUncertainPost).toBe(true);
            await options.beforeProviderRequest();

            return { status: 'pending', uploadId: fallbackID, providerUserId: account };
        });
    });

    async function readItem(ref: admin.firestore.DocumentReference) {
        const snap = await ref.get();

        return { ...snap.data(), id: snap.id, ref } as ActivitySyncQueueItemInterface;
    }

    async function seed(retryCount: number) {
        const uid = `user-${randomUUID()}`;
        await db.doc(`users/${uid}`).set({ stripeRole: 'pro' });
        const ref = db.collection('activitySyncQueue').doc();
        await ref.set({ userID: uid, eventID: 'event', sourceActivityID: 'activity', manual: false,
            routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI, sourceServiceName: ServiceNames.GarminAPI,
            destinationServiceName: ServiceNames.COROSAPI, originalFile: { path: `users/${uid}/events/event/original.fit`, extension: 'fit' },
            processed: false, dateCreated: Date.now(), dispatchedToCloudTask: null, retryCount, totalRetryCount: retryCount,
            outboundFingerprintID: 'original-fingerprint', destinationUploadID: originalID, destinationProviderUserID: account,
            corosUploadVariant: 'original_v1', corosOriginalFITSHA256: digest, corosSourceFIT: { sport: 41, subSport: null },
        });

        return readItem(ref);
    }

    it('commits one guarded selection and one POST across contending workers', async () => {
        const originalAttempt = await seed(1);
        const ref = originalAttempt.ref!;
        const selected = await Promise.allSettled([originalAttempt, { ...originalAttempt }].map(item => processActivitySyncQueueItem(item)));
        expect(selected.filter(result => result.status === 'fulfilled' && result.value === QueueResult.RetryIncremented)).toHaveLength(1);
        expect(io.status).toHaveBeenCalledTimes(1);
        expect(io.upload).not.toHaveBeenCalled();
        const ready = await readItem(ref);
        expect(ready).toMatchObject({ corosUploadVariant: 'generic_v1', corosOriginalFITSHA256: digest, retryCount: 2,
            totalRetryCount: 2, destinationUploadID: null, destinationProviderUserID: null,
            destinationRestartProviderUserID: account, providerOperationStartedAt: null, errors: [expect.anything()],
        });
        expect(ready.dispatchedToCloudTask).toBeGreaterThan(Date.now());

        // The task handler's unit tests cover early redeliveries. Now simulate the due delivery.
        const sent = await Promise.allSettled([ready, { ...ready }].map(item => processActivitySyncQueueItem(item)));
        expect(sent.filter(result => result.status === 'fulfilled' && result.value === QueueResult.ProviderStatusPending)).toHaveLength(1);
        expect(io.upload).toHaveBeenCalledExactlyOnceWith(ready.userID, createCOROSGenericRetryFIT(original), expect.anything());
        const accepted = await readItem(ref);
        expect(accepted).toMatchObject({ destinationUploadID: fallbackID, destinationProviderUserID: account,
            corosUploadVariant: 'generic_v1', outboundFingerprintID: 'generic-fingerprint', retryCount: 3 });

        expect(await processActivitySyncQueueItem(accepted)).toBe(QueueResult.Processed);
        expect(io.status).toHaveBeenLastCalledWith(ready.userID, fallbackID, account, expect.anything());
        expect(io.upload).toHaveBeenCalledTimes(1);
        expect(await readItem(ref)).toMatchObject({ processed: true, resultStatus: 'success', destinationUploadID: fallbackID });
    }, 30_000);

    it('retains the original upload ID and cannot select a variant at exhaustion', async () => {
        const item = await seed(PROVIDER_MAX_RETRY_COUNT - 1);
        const outcome = await processActivitySyncQueueItem(item);
        expect(outcome, vi.mocked(logger.error).mock.calls.map(args => args.map(String).join(' ')).join('\n')).toBe(QueueResult.MovedToDLQ);

        const retainedState = { destinationUploadID: originalID, destinationProviderUserID: account,
            corosUploadVariant: 'original_v1', retryCount: PROVIDER_MAX_RETRY_COUNT };

        expect(await readItem(item.ref!)).toMatchObject({ ...retainedState, processed: true,
            resultStatus: 'manual_reconciliation_required' });
        expect((await db.doc(`failed_jobs/${item.id}`).get()).data()).toMatchObject({ ...retainedState,
            context: 'COROS_ACTIVITY_UPLOAD_FAILED' });
        expect(io.upload).not.toHaveBeenCalled();
        expect(io.download).not.toHaveBeenCalled();
    });
});
