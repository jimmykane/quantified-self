import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirestoreRouteJSON } from '../../../shared/app-route.interface';
import { enqueueSavedRouteNameEdit } from '../route-delivery-sync/saved-route-edits';
import { getRouteDeliveryNameDigest } from '../route-delivery-sync/revision';
import { hasSuccessfulSavedRouteDelivery } from '../route-delivery-sync/delivery-metadata';
import { withSavedRouteDeliveryLock } from './saved-route-delivery-lock';
import { setRouteDeliveryMetadata, getRouteDeliveryMetadataRef } from './route-persistence';
import { ROUTE_DELIVERY_SYNC_ROUTE_IDS } from '../../../shared/route-delivery-sync-routes';
import { SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME } from '../suunto/constants';
import { ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME } from '../route-delivery-sync/constants';
import { PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER } from '../queue-utils';

vi.unmock('firebase-admin');

vi.unmock('@sports-alliance/sports-lib');

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('saved-route edit admission and delivery coordination', () => {
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) throw new Error('Loopback Firestore emulator required.');

    let db: admin.firestore.Firestore;
    let userID: string;
    let routeRef: admin.firestore.DocumentReference;
    const routeID = 'route-1';
    const providerRouteId = 'provider-route';
    const providerUserId = 'provider-user';
    const version = '001700000001.000000000';
    const enqueue = vi.fn(async () => ({ queued: 3, skippedByReason: {} }));

    function route(name: string): FirestoreRouteJSON {
        return {
            id: routeID, userID, name, srcFileType: 'gpx', createdAt: null, routeCount: 1,
            routes: [], waypointCount: 0, pointCount: 10, activityTypes: [], streamTypes: [],
            sourceSummary: { sourceType: 'service_sync', sourceServiceName: ServiceNames.SuuntoApp, providerRouteId, providerUserId, modifiedAt: 1700000000000 },
        };
    }

    beforeAll(() => {
        admin.initializeApp({ projectId: `demo-route-edits-${randomUUID().slice(0, 8)}` });
        db = admin.firestore();
    });
    afterAll(async () => { if (db) await db.terminate(); });
    beforeEach(async () => {
        userID = randomUUID();
        routeRef = db.doc(`users/${userID}/routes/${routeID}`);
        enqueue.mockClear();
        const root = db.collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME).doc(userID);

        await Promise.all([
            db.doc(`users/${userID}`).set({}),
            routeRef.set(route('B')),
            db.doc(`users/${userID}/meta/${ServiceNames.SuuntoApp}`).set({ connectionState: 'connected', connectionStateGeneration: 'c' }),
            root.set({ activeOAuthCredentialGeneration: 'r' }),
            root.collection('tokens').doc(providerUserId).set({ serviceName: ServiceNames.SuuntoApp, userName: providerUserId, tokenCredentialGeneration: 't' }),
        ]);
    });

    function admit(before: FirestoreRouteJSON, after: FirestoreRouteJSON, editVersion = version) {
        return enqueueSavedRouteNameEdit({ userID, routeID, before, after, version: editVersion }, enqueue);
    }

    it('records a server revision, fans out through the existing pipeline and reuses the event revision on retry', async () => {
        await admit(route('A'), route('B'));
        await admit(route('A'), route('B'));
        expect((await routeRef.get()).get('qsDeliveryRevision')).toEqual({ version, nameDigest: getRouteDeliveryNameDigest('B') });
        expect(enqueue).toHaveBeenCalledTimes(2);
        expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ sourceProviderUserId: providerUserId, sourceRevisionKey: expect.stringContaining(`:qs:${version}`), skipExistingSuccessfulDeliveryCheck: true }));
    });

    it('ignores normalized no-ops, metadata-only writes, provider revisions and stale events', async () => {
        await admit(route('A'), route(' A '));
        const providerRoute = route('B');
        providerRoute.sourceSummary = { sourceType: 'service_sync', sourceServiceName: ServiceNames.SuuntoApp, providerRouteId, providerUserId, modifiedAt: 1700000000001 };
        await admit(route('A'), providerRoute);
        await routeRef.update({ name: 'C' });
        await admit(route('A'), route('B'));
        expect((await routeRef.get()).get('qsDeliveryRevision')).toBeUndefined();
        expect(enqueue).not.toHaveBeenCalled();
    });

    it('rejects a delayed rename after a newer Suunto import with the same name', async () => {
        await routeRef.update({ 'sourceSummary.modifiedAt': 1700000000001 });

        await admit(route('A'), route('B'));

        const current = await routeRef.get();
        expect(current.get('name')).toBe('B');
        expect(current.get('sourceSummary.modifiedAt')).toBe(1700000000001);
        expect(current.get('qsDeliveryRevision')).toBeUndefined();
        expect(enqueue).not.toHaveBeenCalled();
    });

    it('advances a reverted name and blocks older events and deleted users', async () => {
        await admit(route('A'), route('B'));
        await routeRef.update({ name: 'A' });
        const reverted = '001700000002.000000000';

        await admit(route('B'), route('A'), reverted);
        await admit(route('A'), route('B'));
        expect((await routeRef.get()).get('qsDeliveryRevision.version')).toBe(reverted);
        expect(enqueue).toHaveBeenCalledTimes(2);
        await db.doc(`userDeletionTombstones/${userID}`).set({});
        await routeRef.update({ name: 'C' });
        await admit(route('A'), route('C'), '001700000003.000000000');
        expect(enqueue).toHaveBeenCalledTimes(2);
    });

    it('uses the protected matching source receipt for a legacy saved route missing the account in its summary', async () => {
        const before = route('A');
        const after = route('B');
        const source = routeRef.collection('metaData').doc('source');

        if (!before.sourceSummary || !after.sourceSummary) throw new Error('Expected seeded Suunto provenance');
        before.sourceSummary.providerUserId = null;
        after.sourceSummary.providerUserId = null;
        await routeRef.set(after);
        await source.set({ sourceServiceName: ServiceNames.SuuntoApp, providerRouteId, providerUserId });
        await admit(before, after);
        expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ sourceProviderUserId: providerUserId, sourceRevisionKey: expect.stringContaining(version) }));
        enqueue.mockClear();
        await source.update({ providerRouteId: 'other-route' });
        await admit(before, after);
        expect(enqueue).not.toHaveBeenCalled();
    });

    it('does not enqueue a pending source disconnect', async () => {
        await db.doc(`users/${userID}/meta/${ServiceNames.SuuntoApp}`).update({ connectionState: 'disconnect_pending' });
        await admit(route('A'), route('B'));
        expect(enqueue).not.toHaveBeenCalled();
    });

    it('serializes queue revisions and manual sends for one destination while allowing a different destination', async () => {
        const params = { userID, routeID, destination: ServiceNames.GarminAPI, queueItemID: 'queue-old' };
        let release!: () => void;
        let started!: () => void;
        const active = new Promise<void>(resolve => { started = resolve; });
        const inFlight = new Promise<void>(resolve => { release = resolve; });
        const older = withSavedRouteDeliveryLock(params, async () => { started(); await inFlight; });

        await active;
        const newer = vi.fn(async () => 'newest');

        try {
            await expect(withSavedRouteDeliveryLock({ ...params, queueItemID: 'queue-new' }, newer)).rejects.toMatchObject({ name: 'ProviderOperationStillInFlightError' });
            await expect(withSavedRouteDeliveryLock({ ...params, queueItemID: undefined }, newer)).rejects.toMatchObject({ name: 'ProviderOperationStillInFlightError' });
            expect(newer).not.toHaveBeenCalled();
            await expect(withSavedRouteDeliveryLock({ ...params, destination: ServiceNames.COROSAPI }, async () => 'independent')).resolves.toBe('independent');
        } finally {
            release();
            await older;
        }

        await expect(withSavedRouteDeliveryLock({ ...params, queueItemID: 'queue-new' }, newer)).resolves.toBe('newest');
    });

    it('lets the previous queue revision reconcile a crashed lease before a newer revision starts', async () => {
        const params = { userID, routeID, destination: ServiceNames.GarminAPI, queueItemID: `old-${userID}` };
        const lock = routeRef.collection('deliveryLocks').doc(params.destination);

        await lock.set({ owner: 'crashed', startedAt: 1, expiresAt: 1, queueItemID: params.queueItemID });
        await db.collection(ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME).doc(params.queueItemID).set({ processed: false });
        await expect(withSavedRouteDeliveryLock({ ...params, queueItemID: 'queue-new' }, async () => 'new')).rejects.toMatchObject({ name: 'ProviderOperationStillInFlightError' });
        await expect(withSavedRouteDeliveryLock(params, async () => 'reconciled')).resolves.toBe('reconciled');
        await expect(withSavedRouteDeliveryLock({ ...params, queueItemID: 'queue-new' }, async () => 'new')).resolves.toBe('new');
    });

    it.each([
        { destinationDeliveryAcceptedAt: 1700000000000 },
        { dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER },
        { destinationProviderRouteId: 'accepted-course' },
    ])('blocks newer and manual sends until the previous released lease reconciles provider state %j', async providerState => {
        const params = { userID, routeID, destination: ServiceNames.GarminAPI, queueItemID: `acceptance-${userID}` };
        const previous = db.collection(ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME).doc(params.queueItemID);

        await withSavedRouteDeliveryLock(params, async () => { await previous.set({ processed: false, ...providerState }); });
        const send = vi.fn(async () => 'new');

        await expect(withSavedRouteDeliveryLock({ ...params, queueItemID: 'queue-new' }, send)).rejects.toMatchObject({ name: 'ProviderOperationStillInFlightError' });
        await expect(withSavedRouteDeliveryLock({ ...params, queueItemID: undefined }, send)).rejects.toMatchObject({ name: 'ProviderOperationStillInFlightError' });
        expect(send).not.toHaveBeenCalled();
        await withSavedRouteDeliveryLock(params, async () => { await previous.update({ processed: true, resultStatus: 'success' }); });
        await expect(withSavedRouteDeliveryLock({ ...params, queueItemID: 'queue-new' }, send)).resolves.toBe('new');
    });

    it('preserves a previous ambiguous provider result for manual reconciliation across newer revisions', async () => {
        const params = { userID, routeID, destination: ServiceNames.GarminAPI, queueItemID: `uncertain-${userID}` };
        await withSavedRouteDeliveryLock(params, async () => {
            await db.collection(ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME).doc(params.queueItemID).set({ processed: true, resultStatus: 'manual_reconciliation_required' });
        });
        const send = vi.fn(async () => 'new');

        await expect(withSavedRouteDeliveryLock({ ...params, queueItemID: 'queue-new' }, send)).rejects.toMatchObject({ name: 'ProviderOperationStillInFlightError' });
        expect(send).not.toHaveBeenCalled();
    });

    it('keeps a successful current delivery receipt when a superseded queue row reports a skip', async () => {
        await admit(route('A'), route('B'));
        const currentKey = `${ServiceNames.SuuntoApp}:${providerRouteId}:1700000000000:qs:${version}`;
        const routeSyncRouteId = ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI;

        await setRouteDeliveryMetadata({ userID, routeID, deliveryMetadata: { serviceName: ServiceNames.WahooAPI, status: 'success', routeSyncRouteId, sourceRevisionKey: currentKey, providerRouteId: 'wahoo-route' } });
        await setRouteDeliveryMetadata({ userID, routeID, deliveryMetadata: { serviceName: ServiceNames.WahooAPI, status: 'skipped', routeSyncRouteId, sourceRevisionKey: `${ServiceNames.SuuntoApp}:${providerRouteId}:1700000000000`, skippedReason: 'stale_source_revision' } });
        const receipt = await getRouteDeliveryMetadataRef(db, userID, routeID, ServiceNames.WahooAPI).get();

        expect(receipt.data()).toMatchObject({ status: 'success', sourceRevisionKey: currentKey, providerRouteId: 'wahoo-route' });
    });

    it('never sends unlocked work after a route or its user is deleted', async () => {
        const params = { userID, routeID, destination: ServiceNames.GarminAPI, queueItemID: 'queue-old' };
        await routeRef.delete();
        const send = vi.fn(async () => 'sent');

        await expect(withSavedRouteDeliveryLock(params, send)).rejects.toMatchObject({ reason: 'NOT_FOUND' });
        await db.doc(`userDeletionTombstones/${userID}`).set({});
        await expect(withSavedRouteDeliveryLock(params, send)).rejects.toMatchObject({ name: 'RouteSendSkippedForDeletedUserError' });
        expect(send).not.toHaveBeenCalled();
    });

    it('matches durable same-revision receipts only for the selected destination account', async () => {
        const sourceRevisionKey = `${ServiceNames.SuuntoApp}:${providerRouteId}:1700000000000`;
        const routeId = ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI;
        const params = { userID, savedRouteID: routeID, routeId, destinationServiceName: ServiceNames.COROSAPI, sourceRevisionKey };
        const receipt = { serviceName: ServiceNames.COROSAPI, status: 'success', routeSyncRouteId: routeId, sourceRevisionKey, providerRouteId: 'remote-route' };
        await getRouteDeliveryMetadataRef(db, userID, routeID, ServiceNames.COROSAPI, 'account-A').set({ ...receipt, providerUserId: 'account-A' });
        await getRouteDeliveryMetadataRef(db, userID, routeID, ServiceNames.COROSAPI, 'account-B').set(receipt);
        expect(await hasSuccessfulSavedRouteDelivery({ ...params, providerUserId: 'account-A' })).toBe(true);
        expect(await hasSuccessfulSavedRouteDelivery({ ...params, providerUserId: 'account-B' })).toBe(false);
        await getRouteDeliveryMetadataRef(db, userID, routeID, ServiceNames.COROSAPI, 'account-A').update({ providerRouteId: null });
        expect(await hasSuccessfulSavedRouteDelivery({ ...params, providerUserId: 'account-A' })).toBe(false);
    });

});
