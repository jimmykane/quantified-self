import { randomUUID } from 'node:crypto';
import { Firestore, Query, Timestamp, Transaction } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItemInterface } from '../queue/queue-item.interface';
import { MAX_RETRY_COUNT, PROVIDER_MAX_RETRY_COUNT } from '../shared/queue-config';

const state = vi.hoisted(() => ({ db: null as unknown as Firestore, pro: vi.fn(), enqueue: vi.fn(), deliveryEnqueue: vi.fn() }));

vi.mock('../utils', async importOriginal => ({ ...await importOriginal<typeof import('../utils')>(),
    hasProAccess: state.pro, enqueueRouteSyncTask: state.enqueue, enqueueRouteDeliverySyncTask: state.deliveryEnqueue }));

vi.mock('firebase-admin', () => ({ firestore: () => state.db }));

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.unmock('@sports-alliance/sports-lib');

import { increaseRetryCountIfCurrentUserActive, moveToDeadLetterQueueIfCurrentUserActive, QueueResult, updateToProcessed } from '../queue-utils';
import { historyExecution, withHistoryQueueExecution } from '../connection-history/execution';
import { withHistoryExecution, assertHistoryWrite } from '../connection-history/context';
import { createHistoryRun } from '../connection-history/model';
import { enqueueRouteSyncQueueItem } from './route-sync-queue';
import { enqueueRouteDeliverySyncQueueItem } from '../route-delivery-sync/queue';
import { ROUTE_DELIVERY_SYNC_ROUTE_IDS } from '../../../shared/route-delivery-sync-routes';
import { observeRouteQueues, ROUTE_QUEUE_PROBE_LIMIT } from './monitoring-probe';
import { ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD } from '../token-refresh-coordinator';
import { SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME } from '../suunto/constants';
import { WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME } from '../wahoo/constants';
import { GARMIN_API_TOKENS_COLLECTION_NAME } from '../garmin/constants';
import { COROSAPI_ACCESS_TOKENS_COLLECTION_NAME } from '../coros/constants';

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('route observations with real isolated Firestore transitions', () => {
    const host = process.env.FIRESTORE_EMULATOR_HOST;

    if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Loopback emulator required.');
    beforeEach(async () => {
        vi.clearAllMocks(); state.pro.mockResolvedValue(true); state.enqueue.mockResolvedValue(false); state.deliveryEnqueue.mockResolvedValue(false);
        state.db = new Firestore({ projectId: `demo-route-monitor-${randomUUID().slice(0, 8)}` });
        state.db.settings({ ignoreUndefinedProperties: true });
        await state.db.doc('users/qa').set({ private: 'PRIVATE_OWNER' });
    });
    afterEach(async () => { vi.restoreAllMocks(); await state.db.terminate(); });
    const observed = () => vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[RouteQueue]');

    async function seed(collection = 'routeDeliverySyncQueue') {
        const ref = state.db.collection(collection).doc('qa');

        const data = { processed: false, retryCount: 0, totalRetryCount: 0, dateCreated: 1, errors: [],
            sourceServiceName: ServiceNames.SuuntoApp, destinationServiceName: ServiceNames.WahooAPI, routeId: 'SuuntoApp_to_WahooAPI',
            userID: 'qa', firebaseUserID: 'qa', savedRouteID: 'PRIVATE', sourceRevisionKey: 'PRIVATE', geometry: 'PRIVATE' };

        await ref.set(data);

        return { ...data, id: ref.id, ref } as unknown as QueueItemInterface;
    }

    const guard = (item: QueueItemInterface) => ({ queueItem: item, error: new Error('PRIVATE_PROVIDER'), userID: 'qa', phase: 'qa', logPrefix: 'qa',
        isCurrent: (row: Record<string, unknown>) => row.processed === false && row.dateCreated === item.dateCreated && row.retryCount === item.retryCount });

    it('counts a new durable DLQ and terminal replay blocker, but not its retained history', async () => {
        const item = await seed();
        expect(await moveToDeadLetterQueueIfCurrentUserActive({ ...guard(item), manualReconciliation: { additionalData: { destinationProviderRouteId: 'PRIVATE' } } })).toBe(QueueResult.MovedToDLQ);
        expect((await item.ref!.get()).get('resultStatus')).toBe('manual_reconciliation_required');
        expect((await state.db.doc('failed_jobs/qa').get()).exists).toBe(true);
        expect(observed().map(([, fields]) => fields.outcome)).toEqual(['dead_lettered', 'manual_reconciliation']);
        await moveToDeadLetterQueueIfCurrentUserActive({ ...guard(item), manualReconciliation: {} });
        expect(observed()).toHaveLength(2);
        expect(JSON.stringify(observed())).not.toContain('PRIVATE');
    });
    it('does not report stale replacement work as a new permanent failure', async () => {
        const item = await seed(); await item.ref!.update({ dateCreated: 2 });
        expect(await moveToDeadLetterQueueIfCurrentUserActive(guard(item))).toBe(QueueResult.Processed);
        expect((await item.ref!.get()).get('dateCreated')).toBe(2);
        expect((await state.db.doc('failed_jobs/qa').get()).exists).toBe(false);
        expect(observed()).toHaveLength(0);
    });
    it('account deletion fences prevent failure records and success claims', async () => {
        const item = await seed();
        await state.db.doc('userDeletionTombstones/qa').set({ expireAt: Timestamp.fromMillis(Date.now() + 60_000) });
        await moveToDeadLetterQueueIfCurrentUserActive(guard(item));
        expect((await state.db.doc('failed_jobs/qa').get()).exists).toBe(false);
        expect(observed()).toHaveLength(0);
    });
    it('failed persistence cannot emit a committed outcome', async () => {
        const item = await seed(); const before = await item.ref!.get();
        vi.spyOn(state.db, 'runTransaction').mockRejectedValueOnce(new Error('PRIVATE_FIRESTORE'));
        expect(await moveToDeadLetterQueueIfCurrentUserActive(guard(item))).toBe(QueueResult.Failed);
        expect((await item.ref!.get()).updateTime!.isEqual(before.updateTime!)).toBe(true);
        expect(observed()).toHaveLength(0);
    });
    it.each(['retry', 'expected_contention'])('emits only the committed %s transition', async outcome => {
        const item = await seed();
        const error = new Error('PRIVATE');

        if (outcome === 'expected_contention') error.name = 'TokenRefreshInProgressError';
        expect(await increaseRetryCountIfCurrentUserActive({ ...guard(item), error })).toBe(QueueResult.RetryIncremented);
        expect((await item.ref!.get()).get('retryCount')).toBe(1);
        expect(observed().map(([, fields]) => fields.outcome)).toEqual([outcome]);
        expect(JSON.stringify(observed())).not.toContain('PRIVATE');
    });
    it('keeps provider retries pending beyond the default internal retry budget', async () => {
        const item = await seed(); item.retryCount = MAX_RETRY_COUNT - 1;
        await item.ref!.update({ retryCount: item.retryCount });
        expect(await increaseRetryCountIfCurrentUserActive({ ...guard(item), manualReconciliation: {} })).toBe(QueueResult.RetryIncremented);
        expect((await item.ref!.get()).get('retryCount')).toBe(MAX_RETRY_COUNT);
        expect((await state.db.doc('failed_jobs/qa').get()).exists).toBe(false);
        expect(observed().map(([, fields]) => fields.outcome)).toEqual(['retry']);
    });
    it('retry exhaustion produces new DLQ and reconciliation, never route success', async () => {
        const item = await seed(); item.retryCount = PROVIDER_MAX_RETRY_COUNT - 1;
        await item.ref!.update({ retryCount: item.retryCount });
        expect(await increaseRetryCountIfCurrentUserActive({ ...guard(item), manualReconciliation: {} })).toBe(QueueResult.MovedToDLQ);
        expect((await state.db.doc('failed_jobs/qa').get()).get('retryCount')).toBe(PROVIDER_MAX_RETRY_COUNT);
        expect(observed().map(([, fields]) => fields.outcome)).toEqual(['dead_lettered', 'manual_reconciliation']);
    });
    it('legacy imports distinguish a persisted success from a skip', async () => {
        const item = await seed('routeSyncQueue');
        await updateToProcessed(item, undefined, { resultStatus: 'success' });
        await updateToProcessed({ ...item, ref: state.db.doc('routeSyncQueue/qa') }, undefined, { resultStatus: 'skipped' });
        expect(observed().map(([, fields]) => [fields.lane, fields.outcome])).toEqual([['import', 'success'], ['import', 'skipped']]);
    });

    async function seedProbe(destination = ServiceNames.WahooAPI) {
        const routeId = destination === ServiceNames.WahooAPI ? 'SuuntoApp_to_WahooAPI'
            : destination === ServiceNames.GarminAPI ? 'SuuntoApp_to_GarminAPI' : 'SuuntoApp_to_COROSAPI';

        await state.db.doc('users/qa/config/settings').set({ serviceSyncSettings: { routeDeliverySyncRoutes: { [routeId]: { enabled: true } } } });
        await state.db.doc(`users/qa/meta/${ServiceNames.SuuntoApp}`).set({ connectionState: 'connected', connectionStateGeneration: 'PRIVATE_CONNECTION' });
        await state.db.collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME).doc('qa').set({ [ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD]: 'PRIVATE_ROOT' });
        await state.db.collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME).doc('qa').collection('tokens').doc('PRIVATE_ACCOUNT').set({
            serviceName: ServiceNames.SuuntoApp, userName: 'PRIVATE_ACCOUNT', tokenCredentialGeneration: 'PRIVATE_TOKEN', accessToken: 'PRIVATE_SECRET' });
        await state.db.doc(`users/qa/meta/${destination}`).set({ connectionState: 'connected' });

        const destinationCollection = destination === ServiceNames.WahooAPI ? WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME
            : destination === ServiceNames.GarminAPI ? GARMIN_API_TOKENS_COLLECTION_NAME : COROSAPI_ACCESS_TOKENS_COLLECTION_NAME;

        await state.db.collection(destinationCollection).doc('qa').set({});
        await state.db.collection(destinationCollection).doc('qa').collection('tokens').doc('PRIVATE_DEST').set({
            serviceName: destination, wahooUserID: 'PRIVATE_DEST', userID: 'PRIVATE_DEST', openId: 'PRIVATE_DEST', permissions: ['COURSE_IMPORT'],
            scope: 'routes_read routes_write', accessToken: 'PRIVATE_SECRET' });
        await state.db.doc('users/qa/routes/PRIVATE_ROUTE').set({ sourceSummary: { sourceServiceName: ServiceNames.SuuntoApp,
            providerUserId: 'PRIVATE_ACCOUNT', providerRouteId: 'PRIVATE_ROUTE', modifiedAt: 123, name: 'PRIVATE_NAME' }, geometry: 'PRIVATE_GEOMETRY' });
        const now = Date.now();

        const data = { processed: false, retryCount: 0, dateCreated: now - 60_000, dispatchedToCloudTask: null, manual: false,
            sourceServiceName: ServiceNames.SuuntoApp, firebaseUserID: 'qa', providerUserId: 'PRIVATE_ACCOUNT', providerRouteId: 'PRIVATE_ROUTE',
            destinationServiceName: destination, routeId, userID: 'qa', savedRouteID: 'PRIVATE_ROUTE', sourceRevisionKey: `${ServiceNames.SuuntoApp}:PRIVATE_ROUTE:123`,
            sourceProviderUserId: 'PRIVATE_ACCOUNT', sourceProviderRouteId: 'PRIVATE_ROUTE', sourceConnectionStateGeneration: 'PRIVATE_CONNECTION',
            sourceTokenCredentialGeneration: 'PRIVATE_TOKEN', sourceRootOAuthCredentialGeneration: 'PRIVATE_ROOT', errors: ['PRIVATE_ERROR'] };

        const imported = state.db.doc('routeSyncQueue/qa'); const delivery = state.db.doc('routeDeliverySyncQueue/qa');
        await imported.set(data); await delivery.set(data);

        return { imported, delivery, data, now: Date.now() + 1_000, destinationCollection };
    }

    const samples = () => observed().filter(([, fields]) => fields.event === 'queue_sample');
    const sampleFor = (lane: string, destination: string) => samples().find(([, fields]) => fields.lane === lane && fields.destination === destination)?.[1];

    async function seedRouteHistory() {
        const seeded = await seedProbe();
        await state.db.collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME).doc('qa').update({ activeOAuthCredentialGeneration: 'PRIVATE_TOKEN' });

        const run = createHistoryRun('qa', ServiceNames.SuuntoApp, { requested: true, importRouteHistory: true, rangePreset: '30_days',
            runId: randomUUID(), providerUserId: 'PRIVATE_ACCOUNT', tokenPath: `${SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME}/qa/tokens/PRIVATE_ACCOUNT`,
            rootPath: `${SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME}/qa`, credentialGeneration: 'PRIVATE_TOKEN' }, 'PRIVATE_CONNECTION', Date.now());

        await state.db.doc(`connectionHistoryImports/${run.id}`).set(run);

        return { seeded, run };
    }

    it('keeps route history in the monitored import queue and preserves terminal children on checkpoint replay', async () => {
        const { run } = await seedRouteHistory(); const paths: string[] = []; const execution = historyExecution(run, paths);
        const params = { sourceServiceName: ServiceNames.SuuntoApp, providerUserId: run.providerUserId, providerRouteId: 'PRIVATE_ROUTE', manual: true, firebaseUserID: 'qa' };
        const result = await withHistoryExecution(execution, () => enqueueRouteSyncQueueItem(params));
        expect(paths).toEqual([`routeSyncQueue/${result.queueItemId}`]);
        const ref = state.db.doc(paths[0]); const child = (await ref.get()).data()!;
        expect(child.connectionHistoryRunId).toBe(run.id); expect(child.queueRevision).toBeTypeOf('string');
        await ref.update({ processed: true, resultStatus: 'success' }); const before = await ref.get();
        await withHistoryExecution(execution, () => enqueueRouteSyncQueueItem(params));
        expect((await ref.get()).updateTime!.isEqual(before.updateTime!)).toBe(true);
        expect(paths).toHaveLength(1);
    });
    it.each(['completed', 'restored', 'retry'])('leaves %s history children unchanged when an old dispatch marker arrives late', async change => {
        const { run } = await seedRouteHistory(); const execution = historyExecution(run, []);
        let changed: Awaited<ReturnType<FirebaseFirestore.DocumentReference['get']>>;
        state.enqueue.mockImplementationOnce(async (id: string) => {
            const ref = state.db.doc(`routeSyncQueue/${id}`);
            await ref.update(change === 'completed' ? { processed: true, resultStatus: 'success' }
                : change === 'restored' ? { queueRevision: 'PRIVATE_RESTORED', dateCreated: Date.now() + 1 }
                : { retryCount: 1, dispatchedToCloudTask: null });
            changed = await ref.get();

            return true;
        });

        const result = await withHistoryExecution(execution, () => enqueueRouteSyncQueueItem({
            sourceServiceName: ServiceNames.SuuntoApp, providerUserId: run.providerUserId, providerRouteId: 'PRIVATE_ROUTE',
            manual: true, firebaseUserID: 'qa',
        }));

        expect(result).toMatchObject({ enqueued: true });
        const after = await state.db.doc(`routeSyncQueue/${result.queueItemId}`).get();
        expect(after.updateTime!.isEqual(changed!.updateTime!)).toBe(true);
        expect(after.get('dispatchedToCloudTask')).toBeNull();
    });
    it.each(['replacement', 'pro'])('stops route history before queued work or route writes after %s changes', async change => {
        const { run } = await seedRouteHistory(); const paths: string[] = []; const execution = historyExecution(run, paths);
        const params = { sourceServiceName: ServiceNames.SuuntoApp, providerUserId: run.providerUserId, providerRouteId: 'PRIVATE_ROUTE', manual: true, firebaseUserID: 'qa' };
        const result = await withHistoryExecution(execution, () => enqueueRouteSyncQueueItem(params));
        const ref = state.db.doc(`routeSyncQueue/${result.queueItemId}`); const child = { ...(await ref.get()).data(), ref, id: ref.id } as QueueItemInterface;

        if (change === 'replacement') await state.db.doc(run.tokenPath).update({ tokenCredentialGeneration: 'PRIVATE_NEW' });
        else state.pro.mockResolvedValue(false);
        const operation = vi.fn(async () => QueueResult.Processed);
        expect(await withHistoryQueueExecution(child, operation)).toBe(QueueResult.Processed);
        expect(operation).not.toHaveBeenCalled();
        expect((await ref.get()).get('skippedReason')).toBe('connection_history_superseded');
        await expect(withHistoryExecution(execution, () => state.db.runTransaction(async tx => {
            await assertHistoryWrite(tx); tx.set(state.db.doc('users/qa/routes/new-route'), { private: 'PRIVATE' });
        }))).rejects.toThrow('earlier connection');
        expect((await state.db.doc('users/qa/routes/new-route').get()).exists).toBe(false);
    });
    it.each(['current', 'replacement', 'missing', 'pro'])('observes only eligible %s route-history admissions without exposing private run data', async change => {
        const { seeded, run } = await seedRouteHistory();
        await seeded.imported.update({ connectionHistoryRunId: run.id });

        if (change === 'replacement') await state.db.doc(`connectionHistoryImports/${run.id}`).update({ connectionGeneration: 'PRIVATE_OLD' });

        if (change === 'missing') await state.db.doc(`connectionHistoryImports/${run.id}`).delete(); // Synthetic leaf only.
        await observeRouteQueues(state.db, async () => change !== 'pro', seeded.now);
        expect(sampleFor('import', 'qs')).toMatchObject({ dueSample: change === 'current' ? 1 : 0, unknownSample: 0 });
        expect(JSON.stringify(observed())).not.toContain('PRIVATE'); expect(JSON.stringify(observed())).not.toContain(run.id);
    });
    it.each(['replacement', 'pro'])('fences follow-up deliveries after history %s changes inside real queue transactions', async change => {
        const { run } = await seedRouteHistory(); const execution = historyExecution(run, []);
        await execution.beforeRequest();

        if (change === 'replacement') await state.db.doc(run.tokenPath).update({ tokenCredentialGeneration: 'PRIVATE_NEW' });
        else state.pro.mockResolvedValue(false);
        const before = await state.db.collection('routeDeliverySyncQueue').get();
        await expect(withHistoryExecution(execution, () => enqueueRouteDeliverySyncQueueItem({
            routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI, userID: 'qa', savedRouteID: 'PRIVATE_ROUTE',
            sourceServiceName: ServiceNames.SuuntoApp, destinationServiceName: ServiceNames.WahooAPI,
            sourceRevisionKey: 'PRIVATE_NEW_REVISION', sourceProviderUserId: run.providerUserId, manual: false,
        }))).rejects.toThrow('earlier connection');
        const after = await state.db.collection('routeDeliverySyncQueue').get();
        expect(after.docs.map(doc => doc.id)).toEqual(before.docs.map(doc => doc.id));
        expect(after.docs[0].updateTime!.isEqual(before.docs[0].updateTime!)).toBe(true);
        expect(state.deliveryEnqueue).not.toHaveBeenCalled();
    });
    it.each([ServiceNames.WahooAPI, ServiceNames.GarminAPI, ServiceNames.COROSAPI])('observes eligible import and %s delivery without writes or private payload reads', async destination => {
        const seeded = await seedProbe(destination);
        const before = await seeded.delivery.get();
        const runTransaction = vi.spyOn(state.db, 'runTransaction');
        const getAll = vi.spyOn(Transaction.prototype, 'getAll');
        const select = vi.spyOn(Query.prototype, 'select');
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('import', 'qs')).toMatchObject({ dueSample: 1, unknownSample: 0, truncated: false });
        expect(sampleFor('delivery', destination === ServiceNames.WahooAPI ? 'wahoo' : destination === ServiceNames.GarminAPI ? 'garmin' : 'coros')).toMatchObject({ dueSample: 1, unknownSample: 0 });
        expect((await seeded.delivery.get()).updateTime!.isEqual(before.updateTime!)).toBe(true);
        expect(runTransaction.mock.calls.every(([, options]) => options?.readOnly === true)).toBe(true);
        expect(getAll.mock.calls.length).toBeGreaterThan(0);

        for (const call of getAll.mock.calls) {
            const fields = (call.at(-1) as { fieldMask: string[] }).fieldMask;
            expect(Array.isArray(fields)).toBe(true);
            expect(new Set(fields).size).toBe(fields.length);

            for (const forbidden of ['accessToken', 'refreshToken', 'errors', 'geometry', 'sourceSummary', 'sourceSummary.name', 'originalFiles']) expect(fields).not.toContain(forbidden);
        }

        expect(select.mock.calls.length).toBeGreaterThan(0);

        for (const fields of select.mock.calls) for (const forbidden of ['accessToken', 'refreshToken', 'errors', 'geometry', 'originalFiles']) expect(fields).not.toContain(forbidden);
        expect(JSON.stringify(observed())).not.toContain('PRIVATE');
    });
    it('accepts sub-millisecond Firestore update times and rounds age down to a lower bound', async () => {
        const seeded = await seedProbe();
        // Production commit timestamps can retain microseconds even when the emulator rounds to milliseconds.
        const toMillis = Timestamp.prototype.toMillis;
        vi.spyOn(Timestamp.prototype, 'toMillis').mockImplementation(function (this: Timestamp) {
            return Math.floor(toMillis.call(this)) + 0.125;
        });
        const timestamps = await Promise.all([seeded.imported.get(), seeded.delivery.get()]);
        await observeRouteQueues(state.db, async () => true, seeded.now);

        for (const [index, [lane, destination]] of [['import', 'qs'], ['delivery', 'wahoo']].entries()) {
            expect(sampleFor(lane, destination)).toMatchObject({ dueSample: 1, unknownSample: 0 });
            expect(sampleFor(lane, destination)?.ageLowerBoundMs).toBe(Math.floor(seeded.now - timestamps[index].updateTime!.toMillis()));
        }
    });
    it.each([0, false, 'wrong_account'])('does not accept a malformed or mismatched COROS token identity (%s)', async openId => {
        const seeded = await seedProbe(ServiceNames.COROSAPI);
        await state.db.collection(seeded.destinationCollection).doc('qa').collection('tokens').doc('PRIVATE_DEST').update({ openId });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'coros')).toMatchObject({ dueSample: 0, excludedSample: 1 });
    });
    it.each([null, ''])('retains the COROS legacy document-ID fallback only for an absent token identity (%s)', async openId => {
        const seeded = await seedProbe(ServiceNames.COROSAPI);
        await state.db.collection(seeded.destinationCollection).doc('qa').collection('tokens').doc('PRIVATE_DEST').update({ openId });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'coros')).toMatchObject({ dueSample: 1, unknownSample: 0 });
    });
    it.each(['deleted_owner', 'tombstone', 'disconnect', 'no_pro', 'source_token_identity', 'source_generation'])('excludes %s from eligible backlog', async reason => {
        const seeded = await seedProbe();

        if (reason === 'deleted_owner') await state.db.doc('users/qa').delete();

        if (reason === 'tombstone') await state.db.doc('userDeletionTombstones/qa').set({ expireAt: Timestamp.fromMillis(seeded.now + 60_000) });

        if (reason === 'disconnect') await state.db.doc(`users/qa/meta/${ServiceNames.SuuntoApp}`).update({ connectionState: 'disconnect_pending' });

        if (reason === 'source_token_identity') await state.db.collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME).doc('qa').collection('tokens').doc('PRIVATE_ACCOUNT').update({ userName: 'other_owner' });

        if (reason === 'source_generation') await state.db.doc(`users/qa/meta/${ServiceNames.SuuntoApp}`).update({ connectionStateGeneration: 'new_connection' });
        await observeRouteQueues(state.db, async () => reason !== 'no_pro', seeded.now);
        expect(sampleFor('delivery', 'wahoo')).toMatchObject({ dueSample: 0, excludedSample: 1 });

        if (reason !== 'source_generation' && reason !== 'no_pro') expect(sampleFor('import', 'qs')).toMatchObject({ dueSample: 0, excludedSample: 1 });

        if (reason === 'no_pro') expect(sampleFor('import', 'qs')).toMatchObject({ dueSample: 1 });
    });
    it.each(['disabled', 'stale_revision', 'wrong_source', 'permission', 'reconnect', 'lease', 'claimed'])('excludes delivery %s, retaining import independence', async reason => {
        const seeded = await seedProbe();

        if (reason === 'disabled') await state.db.doc('users/qa/config/settings').set({});

        if (reason === 'stale_revision') await state.db.doc('users/qa/routes/PRIVATE_ROUTE').update({ 'sourceSummary.modifiedAt': 124 });

        if (reason === 'wrong_source') await state.db.doc('users/qa/routes/PRIVATE_ROUTE').update({ 'sourceSummary.providerUserId': 'other_owner' });

        if (reason === 'permission') await state.db.collection(seeded.destinationCollection).doc('qa').collection('tokens').doc('PRIVATE_DEST').update({ scope: 'workouts_read' });

        if (reason === 'reconnect') await state.db.doc(`users/qa/meta/${ServiceNames.WahooAPI}`).update({ connectionState: 'reconnect_required' });

        if (reason === 'lease') await seeded.delivery.update({ processingLeaseExpiresAt: seeded.now + 60_000 });

        if (reason === 'claimed') await seeded.delivery.update({ destinationDeliveryAcceptedAt: seeded.now });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'wahoo')).toMatchObject({ dueSample: 0, excludedSample: 1 });
        expect(sampleFor('import', 'qs')).toMatchObject({ dueSample: 1 });
    });
    it('counts the current QS edit revision and excludes a superseded source-only row', async () => {
        const seeded = await seedProbe();
        const version = '001700000001.000000000';

        await state.db.doc('users/qa/routes/PRIVATE_ROUTE').update({ qsDeliveryRevision: { version, nameDigest: 'a'.repeat(64) } });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'wahoo')).toMatchObject({ dueSample: 0, excludedSample: 1 });
        vi.clearAllMocks();
        await seeded.delivery.update({ sourceRevisionKey: `${ServiceNames.SuuntoApp}:PRIVATE_ROUTE:123:qs:${version}` });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'wahoo')).toMatchObject({ dueSample: 1, excludedSample: 0, unknownSample: 0 });
    });
    it('a queue replacement between candidate query and transaction is not due', async () => {
        const seeded = await seedProbe();
        await observeRouteQueues(state.db, async () => {
            await seeded.delivery.update({ sourceRevisionKey: 'replacement' });

            return true;
        }, seeded.now);
        expect(sampleFor('delivery', 'wahoo')).toMatchObject({ unknownSample: 1 });
        expect(sampleFor('delivery', 'wahoo')).not.toHaveProperty('dueSample');
    });
    it('manual copies bypass direction settings but not connection or revision guards', async () => {
        const seeded = await seedProbe(); await state.db.doc('users/qa/config/settings').set({});
        await seeded.delivery.update({ manual: true });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'wahoo')).toMatchObject({ dueSample: 1 });
    });
    it.each([ServiceNames.SuuntoApp, ServiceNames.WahooAPI, ServiceNames.GarminAPI, ServiceNames.COROSAPI].flatMap(service =>
        [false, true].map(manual => ({ service, manual }))))('restoration on $service does not hide eligible work (manual=$manual)', async ({ service, manual }) => {
        const destination = service === ServiceNames.SuuntoApp ? ServiceNames.WahooAPI : service;
        const label = destination === ServiceNames.WahooAPI ? 'wahoo' : destination === ServiceNames.GarminAPI ? 'garmin' : 'coros';
        const seeded = await seedProbe(destination);
        await state.db.doc(`users/qa/meta/${service}`).update({ routeRestorePending: true });

        // Restoration only parks disabled automatic directions. Manual sends bypass
        // those settings, while an enabled direction can run before restoration finishes.
        if (manual) {
            await seeded.delivery.update({ manual: true });
            await state.db.doc('users/qa/config/settings').set({});
        }

        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('import', 'qs')).toMatchObject({ dueSample: 1, excludedSample: 0, unknownSample: 0 });
        expect(sampleFor('delivery', label)).toMatchObject({ dueSample: 1, excludedSample: 0, unknownSample: 0 });
        vi.clearAllMocks();
        await seeded.delivery.update({ manual: false });
        await state.db.doc('users/qa/config/settings').set({});
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', label)).toMatchObject({ dueSample: 0, excludedSample: 1 });
    });
    it.each([ServiceNames.WahooAPI, ServiceNames.COROSAPI])('fences %s pinned-account mismatch and credential rotation', async destination => {
        const seeded = await seedProbe(destination);
        const label = destination === ServiceNames.WahooAPI ? 'wahoo' : 'coros';
        const meta = state.db.doc(`users/qa/meta/${destination}`);
        await meta.update({ providerUserId: 'different_account' });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', label)).toMatchObject({ dueSample: 0, excludedSample: 1 });
        vi.clearAllMocks(); await meta.update({ providerUserId: 'PRIVATE_DEST' });
        await state.db.collection(seeded.destinationCollection).doc('qa').update({ [ACTIVE_OAUTH_CREDENTIAL_GENERATION_FIELD]: 'rotated' });
        await observeRouteQueues(state.db, async () => true, seeded.now);

        if (destination === ServiceNames.WahooAPI) {
            expect(sampleFor('delivery', label)).toMatchObject({ unknownSample: 1 });
            expect(sampleFor('delivery', label)).not.toHaveProperty('dueSample');
        } else expect(sampleFor('delivery', label)).toMatchObject({ dueSample: 0, excludedSample: 1 });
    });
    it('excludes Garmin permission loss without contacting the provider', async () => {
        const seeded = await seedProbe(ServiceNames.GarminAPI);
        await state.db.collection(seeded.destinationCollection).doc('qa').collection('tokens').doc('PRIVATE_DEST').update({ permissions: ['ACTIVITY_IMPORT'] });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'garmin')).toMatchObject({ dueSample: 0, excludedSample: 1 });
    });
    it('does not turn an incomplete destination-token prefix into healthy zero', async () => {
        const seeded = await seedProbe();

        for (let index = 0; index < 6; index++) await state.db.collection(seeded.destinationCollection).doc('qa').collection('tokens').doc(`extra-${index}`).set({ wahooUserID: `extra-${index}`, accessToken: 'PRIVATE' });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'wahoo')).toMatchObject({ unknownSample: 1 });
        expect(sampleFor('delivery', 'wahoo')).not.toHaveProperty('dueSample');
    });
    it('malformed or truncated prefixes do not emit healthy zero', async () => {
        const seeded = await seedProbe(); await seeded.delivery.update({ retryCount: 'PRIVATE_INVALID' });
        await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'wahoo')).toMatchObject({ unknownSample: 1 });
        expect(sampleFor('delivery', 'wahoo')).not.toHaveProperty('dueSample');
        vi.clearAllMocks();
        const batch = state.db.batch();

        for (let index = 0; index <= ROUTE_QUEUE_PROBE_LIMIT; index++) batch.set(state.db.doc(`routeDeliverySyncQueue/extra-${index}`), { ...seeded.data, dateCreated: 1, resultStatus: 'deferred' });
        await batch.commit(); await observeRouteQueues(state.db, async () => true, seeded.now);
        expect(sampleFor('delivery', 'wahoo')).toMatchObject({ truncated: true, sampled: ROUTE_QUEUE_PROBE_LIMIT });
        expect(sampleFor('delivery', 'wahoo')).not.toHaveProperty('dueSample');
    });
});
