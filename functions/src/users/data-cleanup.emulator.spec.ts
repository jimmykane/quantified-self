import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as admin from 'firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { CONNECTION_HISTORY_COLLECTION } from '../connection-history/model';
import { sendUploadCleanupRef } from '../activity-send/upload-cleanup';
import { GARMIN_API_WORKOUT_QUEUE_COLLECTION_NAME } from '../garmin/constants';
import { WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME } from '../wahoo/constants';
import {
    assertAccountCleanupQueryEmpty, assertAccountFirestoreRootAbsent, beginAccountDataCleanup,
    checkpointAccountDeletionIdentifiers, checkpointAccountDeletionTarget, completeAccountDataCleanup, deleteAccountFirestoreRoot,
} from './data-cleanup';
import { getUserDeletionGuardStateInTransaction, isUserDeletionTombstoneActive } from '../shared/user-deletion-guard';

// Full owner-handler cases use real Firestore and cleanup guards; external I/O
// is replaced before imports so no provider, Storage or Extension can be invoked.
vi.unmock('@sports-alliance/sports-lib');

vi.unmock('firebase-functions/v1');

vi.mock('../OAuth2', () => ({ getServiceConfig: (service: string) => ({ tokenCollectionName: `${service}TestTokens` }) }));

vi.mock('../service-auth-lifecycle', () => ({
    SERVICE_AUTH_CLEANUP_REASONS: { AccountDeletion: 'account_deletion' },
    cleanupServiceConnectionForUser: vi.fn(async () => undefined),
}));

vi.mock('../admin/marketing/cleanup', () => ({ cleanupMarketingCampaignRecipients: vi.fn(async () => 0) }));

vi.mock('../routes/rejected-original-cleanup', () => ({
    REJECTED_ROUTE_ORIGINAL_CLEANUP_COLLECTION_NAME: 'routeOriginalFileCleanup',
    cleanupRejectedRouteOriginalFilesForUser: vi.fn(async () => undefined),
}));

vi.mock('../service-disconnect-cleanup', () => ({
    SERVICE_DISCONNECT_CLEANUP_COLLECTION: 'serviceDisconnectCleanup',
    cleanupServiceDisconnectTasksForUser: vi.fn(async () => undefined),
}));

vi.mock('./data-cleanup', async importOriginal => ({
    ...await importOriginal<typeof import('./data-cleanup')>(),
    deleteAccountStorageFiles: vi.fn(async () => undefined),
    assertAccountStorageAbsent: vi.fn(async () => undefined),
}));

import { cleanupUserAccounts as cleanupUserAccountsHandler } from './cleanup';
import * as dataCleanup from './data-cleanup';

vi.unmock('firebase-admin');

vi.unmock('firebase-admin/firestore');

const host = process.env.FIRESTORE_EMULATOR_HOST;
const cleanupUserAccounts = (user: admin.auth.UserRecord) => cleanupUserAccountsHandler.run(user, { timestamp: '2026-10-23T00:00:00Z' } as never);

describe.skipIf(!host)('native account deletion (loopback Firestore emulator)', () => {
    let db: admin.firestore.Firestore;
    const owners: string[] = [];

    const owner = () => {
        const uid = `deletion-test-${randomUUID()}`;
        owners.push(uid);

        return uid;
    };

    const expireCleanupLease = (uid: string) => db.doc(`userDeletionTombstones/${uid}`)
        .update({ cleanupLeaseUntil: Timestamp.fromMillis(0) });

    const emptyIdentifiers = { suuntoUserNames: [], corosOpenIds: [], garminUserIDs: [], wahooUserIDs: [] };
    beforeAll(() => {
        if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Loopback emulator required.');
        admin.initializeApp({ projectId: 'demo-account-deletion' });
        db = admin.firestore();
    });
    afterAll(async () => {
        for (const uid of owners) {
            await db.recursiveDelete(db.doc(`users/${uid}`));
            await db.recursiveDelete(db.doc(`customers/${uid}`));
            await db.recursiveDelete(db.doc(`userDeletionTombstones/${uid}`));
        }

        await admin.app().delete();
    });

    it('durably captures native Stripe deletion before removing the customer root', async () => {
        const uid = owner();
        const customerId = `cus_${uid.replaceAll('-', '')}`;
        await db.doc('configuration/stripeBilling').set({ owner: 'native', nativeSince: Timestamp.fromMillis(1) });
        await db.doc(`users/${uid}`).set({ synthetic: true });
        await db.doc(`customers/${uid}`).set({ stripeId: customerId });

        try {
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await db.doc(`customers/${uid}`).get()).exists).toBe(false);
            expect((await db.doc(`stripeBillingAccounts/${uid}`).get()).data()).toMatchObject({ deleting: true, deleteIds: [customerId] });
            const jobs = await db.collection('stripeBillingJobs').where('uid', '==', uid).get();
            expect(jobs.docs.map(doc => doc.data())).toMatchObject([{ kind: 'delete', state: 'pending' }]);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).get('cleanupStatus')).toBe('complete');
        } finally {
            await db.doc('configuration/stripeBilling').delete();
            await db.recursiveDelete(db.doc(`stripeBillingAccounts/${uid}`));
            const jobs = await db.collection('stripeBillingJobs').where('uid', '==', uid).get();

            for (const job of jobs.docs) await db.recursiveDelete(job.ref);
        }
    }, 30_000);

    it('retries full-handler partial queue deletion with retained identifiers, recursive roots and account isolation', async () => {
        const uid = owner();
        const other = owner();
        const provider = `synthetic-provider-${uid}`;
        const queue = db.collection('suuntoAppWorkoutQueue');
        const uidRow = queue.doc(`${uid}-uid`);
        const legacyRow = queue.doc(`${uid}-provider-only`);
        const otherRow = queue.doc(`${uid}-other`);
        await db.doc(`users/${uid}`).set({ synthetic: true });
        await db.doc(`users/${uid}/healthSampleChunks/retained-until-cleanup`).set({ synthetic: true });
        await uidRow.set({ firebaseUserID: uid, userName: provider });
        await legacyRow.set({ userName: provider });
        await legacyRow.collection('attempts').doc('nested').set({ synthetic: true });
        await otherRow.set({ firebaseUserID: other, userName: provider });
        const remove = db.recursiveDelete.bind(db);
        let fail = true;

        const interruption = vi.spyOn(db, 'recursiveDelete').mockImplementation(async (ref, writer) => {
            if (ref.path === legacyRow.path && fail) {
                await legacyRow.delete(); // Fault injection: root gone, descendants still exist.
                throw new Error('synthetic queue interruption');
            }

            return remove(ref, writer);
        });

        try {
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow('interruption');
            fail = false;
            expect((await legacyRow.get()).exists).toBe(false);
            expect((await legacyRow.collection('attempts').get()).empty).toBe(false);
            expect((await uidRow.get()).exists).toBe(false);
            expect((await db.doc(`users/${uid}`).get()).exists).toBe(false);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.cleanupStatus).toBe('pending');
            await expireCleanupLease(uid);
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await legacyRow.get()).exists).toBe(false);
            expect((await legacyRow.collection('attempts').get()).empty).toBe(true);
            expect((await otherRow.get()).exists).toBe(true);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.cleanupStatus).toBe('complete');
        } finally {
            interruption.mockRestore();
            await remove(otherRow);
        }
    }, 30_000);

    it('preserves a shared queue tree reassigned after selection and does not tombstone the new owner', async () => {
        const uid = owner();
        const other = owner();
        const root = db.doc(`${GARMIN_API_WORKOUT_QUEUE_COLLECTION_NAME}/${uid}-reassigned`);
        const child = root.collection('attempts').doc('owned');
        const tombstone = db.doc(`queueCleanupTombstones/${GARMIN_API_WORKOUT_QUEUE_COLLECTION_NAME}__${root.id}`);
        await root.set({ firebaseUserID: uid, userID: `provider-${uid}`, activityFileID: 'synthetic' });
        await child.set({ owner: uid });
        const remove = db.recursiveDelete.bind(db);
        let changed = false;

        const intercept = vi.spyOn(db, 'recursiveDelete').mockImplementation(async (ref, writer) => {
            if (ref.path === root.path && !changed) {
                changed = true;
                const batch = db.batch();
                batch.update(root, { firebaseUserID: other });
                batch.set(child, { owner: other });
                await batch.commit();
            }

            return remove(ref, writer);
        });

        try {
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow();
            expect(changed).toBe(true);
            expect((await root.get()).get('firebaseUserID')).toBe(other);
            expect((await child.get()).get('owner')).toBe(other);
            expect((await tombstone.get()).exists).toBe(false);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).get('cleanupStatus')).toBe('pending');
        } finally { intercept.mockRestore(); await remove(root); await tombstone.delete(); }
    }, 30_000);

    it('recursively deletes an operational tree beyond the SDK stream page with guarded transactions', async () => {
        const uid = owner();
        const root = db.doc(`activitySyncQueue/${uid}-large-tree`);
        const children = root.collection('attempts');
        await root.set({ userID: uid });

        for (let offset = 0; offset < 5001; offset += 400) {
            const batch = db.batch();

            for (let index = offset; index < Math.min(offset + 400, 5001); index++) {
                batch.set(children.doc(String(index).padStart(5, '0')), { synthetic: true });
            }

            await batch.commit();
        }

        try {
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await root.get()).exists).toBe(false);
            expect((await children.limit(1).get()).empty).toBe(true);
            expect((await db.doc(`queueCleanupTombstones/activitySyncQueue__${root.id}`).get()).exists).toBe(true);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).get('cleanupStatus')).toBe('complete');
        } finally { await db.recursiveDelete(root); }
    }, 120_000);

    it('preserves an orphaned provider-only tree when the provider reconnects before recovery', async () => {
        const uid = owner();
        const other = owner();
        const provider = `provider-${uid}`;
        const root = db.doc(`suuntoAppWorkoutQueue/${uid}-reconnected`);
        const source = db.doc(`suuntoAppWorkoutQueue/${uid}-source`);
        const token = db.doc(`SuuntoAppTestTokens/${other}/tokens/connected`);
        const child = root.collection('attempts').doc('retained');
        await source.set({ firebaseUserID: uid, userName: provider });
        await root.set({ userName: provider });
        await child.set({ synthetic: true });
        const remove = db.recursiveDelete.bind(db);

        const intercept = vi.spyOn(db, 'recursiveDelete').mockImplementation(async (ref, writer) => {
            if (ref.path === root.path) {
                await root.delete();
                throw new Error('synthetic orphan interruption');
            }

            return remove(ref, writer);
        });

        try {
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow();
            intercept.mockRestore();
            await token.set({ serviceName: 'Suunto app', userName: provider });
            await expireCleanupLease(uid);
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow();
            expect((await child.get()).exists).toBe(true);
            expect((await token.get()).exists).toBe(true);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).get('cleanupStatus')).toBe('pending');
        } finally { intercept.mockRestore(); await remove(root); await remove(source); await token.delete(); }
    }, 30_000);

    it('discovers UID-owned mail after an email change and preserves conflicting ownership', async () => {
        const uid = owner();
        const other = owner();
        const email = `${uid}@example.invalid`;
        const owned = db.doc(`mail/${uid}-old-address`);
        const foreign = db.doc(`mail/${uid}-reused-address`);
        const conflict = db.doc(`mail/${uid}-conflict`);
        await owned.set({ uid, to: `old-${email}` });
        await foreign.set({ uid: other, to: email });
        await conflict.set({ uid: other, toUids: [uid], marketing: { uid } });

        try {
            await cleanupUserAccounts({ uid, email } as admin.auth.UserRecord);
            expect((await owned.get()).exists).toBe(false);
            expect((await foreign.get()).get('uid')).toBe(other);
            expect((await conflict.get()).get('uid')).toBe(other);
        } finally { await owned.delete(); await foreign.delete(); await conflict.delete(); }
    }, 30_000);

    it('refuses full-handler completion while an acknowledged reconciler retains a deferred lease', async () => {
        const uid = owner();
        const intent = db.doc(`routeOriginalFileCleanup/${uid}`);
        await intent.set({ userID: uid, syntheticLease: true });

        try {
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow('remains');
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.expireAt).toBeUndefined();
            await db.recursiveDelete(intent);
            await expireCleanupLease(uid);
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.cleanupStatus).toBe('complete');
        } finally { await db.recursiveDelete(intent); }
    }, 30_000);

    it('deletes 801 UID-owned messages and completes while retaining email-only mail regardless of TTL', async () => {
        const uid = owner();
        const other = owner();
        const email = `${uid}@example.invalid`;
        const mail = db.collection('mail');
        const retained = mail.doc(`${uid}-other`);
        const confirmation = mail.doc(`account_deleted_confirmation_${uid}`);
        await retained.set({ to: email, marketing: { uid: other } });
        await confirmation.set({ uid, to: email, template: { name: 'account_deleted_confirmation' } });

        const legacyPayloads = [
            { to: email, expireAt: Timestamp.fromMillis(Date.now() + 90 * 24 * 60 * 60 * 1000) },
            { to: email }, // Historical campaign mail without UID or TTL is intentionally out of scope.
            { to: email, uid: null, marketing: { uid: null } },
            { to: email, uid: '', marketing: { uid: '' }, toUids: [] },
        ];

        const legacy = legacyPayloads.map((_, index) => mail.doc(`${uid}-legacy-${index}`));
        await Promise.all(legacy.map((ref, index) => ref.set(legacyPayloads[index])));

        for (let offset = 0; offset < 801; offset += 400) {
            const batch = db.batch();

            for (let index = offset; index < Math.min(offset + 400, 801); index++) {
                batch.set(mail.doc(`${uid}-${index}`), { to: email, marketing: { uid } });
            }

            await batch.commit();
        }

        try {
            await cleanupUserAccounts({ uid, email } as admin.auth.UserRecord);
            expect((await mail.where('marketing.uid', '==', uid).get()).empty).toBe(true);
            expect((await mail.where('to', '==', email).get()).docs.map(doc => doc.id).sort()).toEqual(
                [retained.id, confirmation.id, ...legacy.map(ref => ref.id)].sort(),
            );

            for (let index = 0; index < legacy.length; index++) {
                expect((await legacy[index].get()).data()).toEqual(legacyPayloads[index]);
            }

            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).get('cleanupStatus')).toBe('complete');
        } finally {
            // Synthetic leaf Trigger Email records have no descendants.
            const remaining = await mail.where('to', '==', email).get();

            for (const doc of remaining.docs) await doc.ref.delete();
        }
    }, 30_000);

    it('retries stale mail deletion without erasing a record reassigned after its query', async () => {
        const uid = owner();
        const other = owner();
        const email = `${uid}@example.invalid`;
        const mail = db.doc(`mail/${uid}`);
        await mail.set({ to: email, marketing: { uid } });
        const makeBatch = db.batch.bind(db);
        let changed = false;

        const interception = vi.spyOn(db, 'batch').mockImplementation(() => {
            const batch = makeBatch();
            const commit = batch.commit.bind(batch);
            batch.commit = async () => {
                if (!changed) {
                    changed = true;
                    await mail.update({ 'marketing.uid': other });
                }

                return commit();
            };

            return batch;
        });

        try {
            await expect(cleanupUserAccounts({ uid, email } as admin.auth.UserRecord)).rejects.toThrow();
            expect(changed).toBe(true);
            expect((await mail.get()).get('marketing.uid')).toBe(other);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).get('cleanupStatus')).toBe('pending');
            await expireCleanupLease(uid);
            await cleanupUserAccounts({ uid, email } as admin.auth.UserRecord);
            expect((await mail.get()).get('marketing.uid')).toBe(other);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).get('cleanupStatus')).toBe('complete');
        } finally { interception.mockRestore(); await mail.delete(); }
    }, 30_000);

    it('recursively removes notification registrations and rate-state leaves while preserving another owner', async () => {
        const uid = owner(); const other = owner();
        await db.doc(`users/${uid}`).set({ synthetic: true });
        await db.doc(`users/${uid}/pushSubscriptions/device`).set({ synthetic: true });
        await db.doc(`users/${uid}/androidPushRegistrations/device`).set({ synthetic: true });
        await db.doc(`users/${uid}/pushState/testRateLimit`).set({ synthetic: true });
        await db.doc(`users/${uid}/pushState/androidDevices`).set({ schemaVersion: 1, installationIds: [] });
        await db.doc(`users/${other}/pushSubscriptions/device`).set({ synthetic: true });
        await db.doc(`users/${other}/androidPushRegistrations/device`).set({ synthetic: true });
        await db.doc(`users/${other}/pushState/androidDevices`).set({ schemaVersion: 1, installationIds: [] });
        await beginAccountDataCleanup(db, uid);
        await deleteAccountFirestoreRoot(db, uid, 'users');
        await assertAccountFirestoreRootAbsent(db, uid, 'users');
        expect((await db.doc(`users/${uid}/pushSubscriptions/device`).get()).exists).toBe(false);
        expect((await db.doc(`users/${uid}/pushState/testRateLimit`).get()).exists).toBe(false);
        expect((await db.doc(`users/${uid}/pushState/androidDevices`).get()).exists).toBe(false);
        expect((await db.doc(`users/${uid}/androidPushRegistrations/device`).get()).exists).toBe(false);
        expect((await db.doc(`users/${other}/pushSubscriptions/device`).get()).exists).toBe(true);
        expect((await db.doc(`users/${other}/androidPushRegistrations/device`).get()).exists).toBe(true);
        expect((await db.doc(`users/${other}/pushState/androidDevices`).get()).exists).toBe(true);
    }, 30_000);

    it('removes 4,955 deep Health/Sleep/reservation descendants, including absent parents, without crossing owners', async () => {
        const uid = owner();
        const other = owner();
        await db.doc(`users/${other}/healthSourceRecords/retained`).set({ synthetic: true });
        await db.doc(`customers/${other}/subscriptions/retained`).set({ synthetic: true });
        await db.doc(`users/${uid}`).set({ synthetic: true });
        await db.doc(`customers/${uid}/subscriptions/one/invoices/missing/lines/one`).set({ synthetic: true });

        for (let offset = 0; offset < 4955; offset += 400) {
            const batch = db.batch();

            for (let index = offset; index < Math.min(offset + 400, 4955); index++) {
                const domain = ['healthSourceRecords', 'healthSampleChunks', 'sleepSessions', 'importReservations'][index % 4];
                // Both intermediate documents intentionally absent.
                batch.set(db.doc(`users/${uid}/${domain}/missing/revisions/missing/samples/${index}`), { synthetic: index });
            }

            await batch.commit();
        }

        await beginAccountDataCleanup(db, uid);
        await expect(assertAccountFirestoreRootAbsent(db, uid, 'customers')).rejects.toThrow('descendants remain');
        await deleteAccountFirestoreRoot(db, uid, 'users');
        await deleteAccountFirestoreRoot(db, uid, 'customers');
        await assertAccountFirestoreRootAbsent(db, uid, 'users');
        await assertAccountFirestoreRootAbsent(db, uid, 'customers');
        expect((await db.doc(`users/${other}/healthSourceRecords/retained`).get()).exists).toBe(true);
        expect((await db.doc(`customers/${other}/subscriptions/retained`).get()).exists).toBe(true);
        // Repeated/overlapping extension cleanup sees the same idempotent native targets.
        await Promise.all([deleteAccountFirestoreRoot(db, uid, 'users'), deleteAccountFirestoreRoot(db, uid, 'users')]);
    }, 120_000);

    it('keeps an unfinished fence and identifiers through interruption, repeated reads and concurrent checkpoints', async () => {
        const uid = owner();
        await db.doc(`users/${uid}`).set({ synthetic: true });
        const marker = db.doc(`userDeletionTombstones/${uid}`);
        await marker.set({ expireAt: Timestamp.fromMillis(Date.now() - 1) });
        const { attemptId } = (await beginAccountDataCleanup(db, uid))!;
        await checkpointAccountDeletionIdentifiers(db, uid, emptyIdentifiers, attemptId);
        // Both transactions contend on the same marker; allow bounded emulator lock waits and SDK backoff.
        await Promise.all(['synthetic-provider-one', 'synthetic-provider-two'].map(id =>
            checkpointAccountDeletionIdentifiers(db, uid, { ...emptyIdentifiers, suuntoUserNames: [id] }, attemptId)));
        await db.doc(`users/${uid}/sleepSessions/one`).set({ synthetic: true });
        await db.doc(`users/${uid}/healthSourceRecords/two`).set({ synthetic: true });
        const remove = db.recursiveDelete.bind(db);

        const interrupted = vi.spyOn(db, 'recursiveDelete').mockImplementationOnce(async () => {
            await remove(db.doc(`users/${uid}/sleepSessions/one`));
            throw new Error('synthetic interruption');
        });

        await expect(deleteAccountFirestoreRoot(db, uid, 'users')).rejects.toThrow('interruption');
        interrupted.mockRestore();
        const pending = (await marker.get()).data()!;
        expect(pending.expireAt).toBeUndefined();
        expect(isUserDeletionTombstoneActive(pending, Date.now() + 30 * 86400_000)).toBe(true);
        await expireCleanupLease(uid);
        const restored = (await beginAccountDataCleanup(db, uid))!;
        expect(restored.suuntoUserNames.sort()).toEqual(['synthetic-provider-one', 'synthetic-provider-two']);
        await deleteAccountFirestoreRoot(db, uid, 'users');
        await assertAccountFirestoreRootAbsent(db, uid, 'users');
        await completeAccountDataCleanup(db, uid, restored.attemptId);
        const complete = (await marker.get()).data()!;
        expect(complete.cleanupStatus).toBe('complete');
        expect(complete.expireAt.toMillis() - Date.now()).toBeGreaterThan(6 * 86400_000);
        // Keep lookup identities for duplicate Auth events throughout completed retention.
        expect(complete.providerIdentifiers.suuntoUserNames).toHaveLength(2);
    }, 30_000);

    it('prevents concurrent deletion, then recovers an expired attempt without reopening completion', async () => {
        const uid = owner();
        const attempts = await Promise.allSettled([beginAccountDataCleanup(db, uid), beginAccountDataCleanup(db, uid)]);
        expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        expect(attempts.filter(result => result.status === 'rejected')).toEqual([
            expect.objectContaining({ reason: expect.objectContaining({ message: 'Account cleanup is already in progress.' }) }),
        ]);
        const first = attempts.find(result => result.status === 'fulfilled')!.value!;
        await expireCleanupLease(uid);
        const second = (await beginAccountDataCleanup(db, uid))!;
        await expect(completeAccountDataCleanup(db, uid, first.attemptId)).rejects.toThrow('superseded');
        await expect(checkpointAccountDeletionIdentifiers(db, uid, emptyIdentifiers, first.attemptId)).rejects.toThrow('superseded');

        const target = await checkpointAccountDeletionTarget(db, uid, second.attemptId, {
            path: `activitySyncQueue/${uid}`, fieldName: 'userID', value: uid, providerKeyed: false,
        });

        await expect(completeAccountDataCleanup(db, uid, second.attemptId)).rejects.toThrow('targets remain');
        expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.expireAt).toBeUndefined();
        await target.delete(); // Synthetic leaf checkpoint.
        await completeAccountDataCleanup(db, uid, second.attemptId);
        await expect(beginAccountDataCleanup(db, uid)).resolves.toBeNull();
    }, 30_000);

    it('preserves a different provider with the same ID string and no connected credentials', async () => {
        const uid = owner();
        const sharedId = `synthetic-shared-${uid}`;
        const owned = db.doc(`suuntoAppWorkoutQueue/${uid}`);
        const foreign = db.doc(`sleepSyncQueue/${uid}`);
        await owned.set({ firebaseUserID: uid, userName: sharedId });
        await foreign.set({ provider: 'COROSAPI', providerUserId: sharedId });
        const conflicted = db.doc(`activitySyncQueue/${uid}`);
        await conflicted.set({ userID: uid, firebaseUserID: owner() });
        const foreignProvider = `synthetic-foreign-${uid}`;
        const foreignSource = db.doc(`sleepSyncQueue/${uid}-foreign-source`);
        const foreignLegacy = db.doc(`suuntoAppWorkoutQueue/${uid}-foreign-legacy`);
        await foreignSource.set({ userID: uid, firebaseUserID: owner(), provider: 'SuuntoApp', providerUserId: foreignProvider });
        await foreignLegacy.set({ userName: foreignProvider });

        try {
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await owned.get()).exists).toBe(false);
            expect((await foreign.get()).exists).toBe(true);
            expect((await conflicted.get()).exists).toBe(true);
            expect((await foreignSource.get()).exists).toBe(true);
            expect((await foreignLegacy.get()).exists).toBe(true);
        } finally { await db.recursiveDelete(foreign); await db.recursiveDelete(conflicted); await db.recursiveDelete(foreignSource); await db.recursiveDelete(foreignLegacy); }
    }, 30_000);

    it('retries the real MCP owner cleanup after recursive deletion removes a parent and fails on descendants', async () => {
        const uid = owner();
        const root = db.doc(`mcpOAuthAccessTokens/${uid}`);
        await root.set({ uid });
        await root.collection('unknown').doc('retained').set({ synthetic: true });
        const remove = db.recursiveDelete.bind(db);
        let fail = true;

        const interruption = vi.spyOn(db, 'recursiveDelete').mockImplementation(async (ref, writer) => {
            if (ref.path === root.path && fail) {
                await root.delete(); // Fault injection into real account cleanup.
                throw new Error('synthetic MCP interruption');
            }

            return remove(ref, writer);
        });

        try {
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow('MCP interruption');
            expect((await root.get()).exists).toBe(false);
            expect((await root.collection('unknown').get()).empty).toBe(false);
            fail = false;
            await expireCleanupLease(uid);
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await root.collection('unknown').get()).empty).toBe(true);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.cleanupStatus).toBe('complete');
        } finally { interruption.mockRestore(); await remove(root); }
    }, 30_000);

    it('recovers an MCP parent lost before interruption and refuses a reassigned checkpoint target', async () => {
        const uid = owner();
        const other = owner();
        const attempt = (await beginAccountDataCleanup(db, uid))!;
        const root = db.doc(`mcpOAuthAccessTokens/${uid}`);
        await root.collection('unknown').doc('retained').set({ synthetic: true });
        await checkpointAccountDeletionTarget(db, uid, attempt.attemptId, {
            path: root.path, fieldName: 'uid', value: uid, providerKeyed: false,
        });
        const reassigned = db.doc(`activitySyncQueue/${uid}`);
        await reassigned.set({ userID: other });

        const checkpoint = await checkpointAccountDeletionTarget(db, uid, attempt.attemptId, {
            path: reassigned.path, fieldName: 'userID', value: uid, providerKeyed: false,
        });

        try {
            await expireCleanupLease(uid);
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow('ownership changed');
            expect((await root.collection('unknown').get()).empty).toBe(true);
            expect((await reassigned.get()).data()?.userID).toBe(other);
            expect((await checkpoint.get()).exists).toBe(true);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.expireAt).toBeUndefined();
        } finally { await db.recursiveDelete(reassigned); }
    }, 30_000);

    it('rejects checkpoint paths outside operational roots without deleting another account', async () => {
        const uid = owner();
        const other = owner();
        await db.doc(`users/${other}`).set({ synthetic: true });
        const attempt = (await beginAccountDataCleanup(db, uid))!;
        await checkpointAccountDeletionTarget(db, uid, attempt.attemptId, {
            path: `users/${other}`, fieldName: 'uid', value: uid, providerKeyed: false,
        });
        await expireCleanupLease(uid);
        await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow('outside the configured scope');
        expect((await db.doc(`users/${other}`).get()).exists).toBe(true);
        expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.expireAt).toBeUndefined();
    }, 30_000);

    it('detects late token descendants below missing parents and completes only after a recursive retry', async () => {
        const uid = owner();
        const root = db.doc(`garminAPITokens/${uid}`);
        const child = root.collection('tokens').doc('missing').collection('unknown').doc('late');
        const remove = db.recursiveDelete.bind(db);
        let lateWrite = true;

        const writer = vi.spyOn(db, 'recursiveDelete').mockImplementation(async (ref, writer) => {
            await remove(ref, writer);

            if (ref.path === root.path && lateWrite) {
                lateWrite = false;
                await child.set({ synthetic: true });
            }
        });

        try {
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow('descendants remain');
            expect((await root.collection('tokens').get()).empty).toBe(true);
            expect((await child.get()).exists).toBe(true);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.expireAt).toBeUndefined();
            await expireCleanupLease(uid);
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await child.get()).exists).toBe(false);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.cleanupStatus).toBe('complete');
        } finally { writer.mockRestore(); await remove(root); }
    }, 30_000);

    it('pages scoped queue cleanup and removes Wahoo provider-only dead letters without touching other owners', async () => {
        const uid = owner();
        const other = owner();
        const providerId = '60462';
        const batch = db.batch();
        const owned = [];
        const foreign = [];

        for (let index = 0; index < 101; index++) {
            const ref = db.doc(`activitySyncQueue/${uid}-owned-${index}`);
            owned.push(ref);
            batch.set(ref, { userID: uid });
            batch.set(ref.collection('unknown').doc('child'), { synthetic: true });
            const retained = db.doc(`activitySyncQueue/${uid}-foreign-${index}`);
            foreign.push(retained);
            batch.set(retained, { userID: uid, firebaseUserID: other });
        }

        const source = db.doc(`${WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME}/${uid}`);
        const deadLetter = db.doc(`failed_jobs/${uid}`);
        batch.set(source, { firebaseUserID: uid, wahooUserID: providerId });
        batch.set(deadLetter, { originalCollection: WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME, wahooUserID: Number(providerId) });
        await batch.commit();

        try {
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);

            for (const ref of owned) {
                expect((await ref.get()).exists).toBe(false);
                expect((await ref.collection('unknown').get()).empty).toBe(true);
            }

            expect((await source.get()).exists).toBe(false);
            expect((await deadLetter.get()).exists).toBe(false);

            for (const ref of foreign) expect((await ref.get()).exists).toBe(true);
        } finally { for (const ref of [...owned, ...foreign, source, deadLetter]) await db.recursiveDelete(ref); }
    }, 60_000);

    it('recovers paged UID-owned campaign tracking after parent loss while preserving other owners and historical receipts', async () => {
        const uid = owner();
        const other = owner();
        const collection = db.collection('development_update_email_tracking');
        const owned = Array.from({ length: 101 }, (_, index) => collection.doc(`${uid}-${String(index).padStart(3, '0')}`));
        const foreign = collection.doc(`${uid}-foreign`);
        const historical = collection.doc(`${uid}-historical`);
        const batch = db.batch();

        for (const ref of owned) {
            batch.set(ref, { uid, email: 'synthetic@example.invalid' });
            batch.set(ref.collection('unknown').doc('child'), { synthetic: true });
        }

        batch.set(foreign, { uid: other, email: 'synthetic@example.invalid' });
        batch.set(historical, { email: 'synthetic@example.invalid' });
        await batch.commit();
        const remove = db.recursiveDelete.bind(db);
        let fail = true;

        const interruption = vi.spyOn(db, 'recursiveDelete').mockImplementation(async (ref, writer) => {
            if (ref.path === owned[0].path && fail) {
                await owned[0].delete();
                throw new Error('synthetic tracking interruption');
            }

            return remove(ref, writer);
        });

        try {
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow('tracking interruption');
            expect((await owned[0].get()).exists).toBe(false);
            expect((await owned[0].collection('unknown').get()).empty).toBe(false);
            const marker = db.doc(`userDeletionTombstones/${uid}`);
            expect((await marker.get()).get('cleanupStatus')).toBe('pending');
            const checkpoints = await marker.collection('operationalTargets').get();
            expect(checkpoints.size).toBe(1);
            expect(checkpoints.docs[0].data()).toMatchObject({ path: owned[0].path, ownerUid: uid });
            expect(checkpoints.docs[0].data()).not.toHaveProperty('email');
            fail = false;
            await expireCleanupLease(uid);
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);

            for (const ref of owned) {
                expect((await ref.get()).exists).toBe(false);
                expect((await ref.collection('unknown').get()).empty).toBe(true);
            }

            expect((await foreign.get()).get('uid')).toBe(other);
            expect((await historical.get()).exists).toBe(true);
            expect((await marker.collection('operationalTargets').get()).empty).toBe(true);
            expect((await marker.get()).get('cleanupStatus')).toBe('complete');
            expect((await db.doc(`queueCleanupTombstones/${collection.id}__${owned[0].id}`).get()).exists).toBe(false);
        } finally {
            interruption.mockRestore();

            for (const ref of [...owned, foreign, historical]) await remove(ref);
        }
    }, 60_000);

    it('preserves literal custom UIDs during queue discovery, deletion and readback', async () => {
        const other = owner();
        const uid = ` ${other} `;
        owners.push(uid);
        const owned = db.doc(`activitySyncQueue/${other}-literal-uid`);
        const foreign = db.doc(`activitySyncQueue/${other}-trimmed-uid`);
        await db.doc(`users/${uid}`).set({ synthetic: true });
        await db.doc(`users/${other}`).set({ synthetic: true });
        await owned.set({ userID: uid });
        await foreign.set({ userID: other });

        try {
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await owned.get()).exists).toBe(false);
            expect((await foreign.get()).exists).toBe(true);
            expect((await db.doc(`users/${other}`).get()).exists).toBe(true);
            expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.cleanupStatus).toBe('complete');
        } finally { await db.recursiveDelete(owned); await db.recursiveDelete(foreign); }
    }, 30_000);

    it('recovers provider attribution from connection history and retries its missing parent recursively', async () => {
        const uid = owner();
        const other = owner();
        const provider = `history-provider-${uid}`;
        const history = db.collection(CONNECTION_HISTORY_COLLECTION).doc(uid);
        const foreign = db.collection(CONNECTION_HISTORY_COLLECTION).doc(other);
        const legacy = db.collection('suuntoAppWorkoutQueue').doc(`${uid}-history-only`);
        await history.set({ userID: uid, serviceName: ServiceNames.SuuntoApp, providerUserId: provider });
        await history.collection('receipts').doc('child').set({ synthetic: true });
        await foreign.set({ userID: other, serviceName: ServiceNames.SuuntoApp, providerUserId: `other-${provider}` });
        await legacy.set({ userName: provider });
        const remove = db.recursiveDelete.bind(db);
        let fail = true;

        const interruption = vi.spyOn(db, 'recursiveDelete').mockImplementation(async (ref, writer) => {
            if (ref.path === history.path && fail) {
                await history.delete();
                throw new Error('synthetic history interruption');
            }

            return remove(ref, writer);
        });

        try {
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow('history interruption');
            expect((await legacy.get()).exists).toBe(false);
            const receipt = db.doc(`userDeletionTombstones/${uid}`);
            expect((await receipt.get()).data()?.providerIdentifiers.suuntoUserNames).toContain(provider);
            expect((await receipt.get()).data()?.cleanupStatus).toBe('pending');
            fail = false;
            await expireCleanupLease(uid);
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await history.collection('receipts').get()).empty).toBe(true);
            expect((await receipt.collection('operationalTargets').get()).empty).toBe(true);
            expect((await receipt.get()).data()?.cleanupStatus).toBe('complete');
            expect((await foreign.get()).exists).toBe(true);
        } finally { interruption.mockRestore(); await remove(history); await remove(foreign); await remove(legacy); }
    }, 30_000);

    it('keeps completion pending for a leased upload reservation after the user tree disappears', async () => {
        const uid = owner();
        const other = owner();
        const path = `users/${uid}/activitySendSources/batch/row.fit`;
        const reservation = sendUploadCleanupRef(path);
        const foreign = sendUploadCleanupRef(`users/${other}/activitySendSources/batch/row.fit`);
        const now = Date.now();

        const data = { version: 1, userID: uid, batchID: 'batch', rowID: 'row', path,
            digest: 'a'.repeat(64), cleanupAfter: Timestamp.fromMillis(now - 1),
            leaseID: 'active-cleaner', leaseUntil: Timestamp.fromMillis(now + 30 * 60_000) };

        await reservation.set(data);
        await foreign.set({ ...data, userID: other, path: `users/${other}/activitySendSources/batch/row.fit` });
        await db.doc(`users/${uid}/activitySendOperations/batch/rows/row`).set({ synthetic: true });

        try {
            await expect(cleanupUserAccounts({ uid } as admin.auth.UserRecord)).rejects.toThrow('cleanup remains');
            const receipt = db.doc(`userDeletionTombstones/${uid}`);
            expect((await receipt.get()).data()?.cleanupStatus).toBe('pending');
            expect((await receipt.get()).data()).not.toHaveProperty('expireAt');
            expect((await reservation.get()).data()).toEqual(data);
            await assertAccountFirestoreRootAbsent(db, uid, 'users');
            // Simulate the existing lease owner finishing; account cleanup cannot erase its claim early.
            await reservation.delete();
            await expireCleanupLease(uid);
            await cleanupUserAccounts({ uid } as admin.auth.UserRecord);
            expect((await receipt.get()).data()?.cleanupStatus).toBe('complete');
            expect((await foreign.get()).exists).toBe(true);
        } finally { await db.recursiveDelete(reservation); await db.recursiveDelete(foreign); }
    }, 30_000);

    it('keeps one owner for overlapping Auth events and preserves its completed receipt', async () => {
        const uid = owner();
        const other = owner();
        await db.doc(`users/${uid}/unknown/missing/deep/owned`).set({ synthetic: true });
        await db.doc(`users/${other}`).set({ synthetic: true });
        let paused!: () => void;
        let resume!: () => void;
        const ready = new Promise<void>(resolve => { paused = resolve; });
        const resumed = new Promise<void>(resolve => { resume = resolve; });
        const checkpoint = dataCleanup.checkpointAccountDeletionIdentifiers;

        const spy = vi.spyOn(dataCleanup, 'checkpointAccountDeletionIdentifiers').mockImplementationOnce(async (...args) => {
            paused();
            await resumed;

            return checkpoint(...args);
        });

        // SAFETY: The handler reads uid and optional tenant and email fields from this default-project fixture.
        const deletedUser = { uid } as admin.auth.UserRecord;
        const olderAttempt = cleanupUserAccounts(deletedUser);
        // Attach immediately: a failure must never become an unhandled rejection.
        const olderAttemptResult = olderAttempt.then(() => null, error => error);

        try {
            await ready;
            await expect(cleanupUserAccounts(deletedUser)).rejects.toThrow('already in progress');
            const pending = (await db.doc(`userDeletionTombstones/${uid}`).get()).data()!;
            expect(pending.cleanupStatus).toBe('pending');
            resume();
            expect(await olderAttemptResult).toBeNull();
            const receipt = (await db.doc(`userDeletionTombstones/${uid}`).get()).data()!;
            expect(receipt.cleanupStatus).toBe('complete');
            expect(receipt.cleanupAttemptId).toBe(pending.cleanupAttemptId);
            await cleanupUserAccounts(deletedUser);
            const after = (await db.doc(`userDeletionTombstones/${uid}`).get()).data()!;
            expect(after.cleanupStatus).toBe('complete');
            expect(after.cleanupAttemptId).toBe(receipt.cleanupAttemptId);
            expect(after.completedAt.isEqual(receipt.completedAt)).toBe(true);
            await assertAccountFirestoreRootAbsent(db, uid, 'users');
            expect((await db.doc(`users/${other}`).get()).exists).toBe(true);
        } finally {
            resume();
            await olderAttemptResult;
            spy.mockRestore();
        }
    }, 30_000);

    it('orders a competing transaction-owned writer behind the deletion marker', async () => {
        const uid = owner();
        await db.doc(`users/${uid}`).set({ synthetic: true });
        let read!: () => void;
        let resume!: () => void;
        const readDone = new Promise<void>(resolve => { read = resolve; });
        const resumed = new Promise<void>(resolve => { resume = resolve; });
        let firstAttempt = true;

        const writer = db.runTransaction(async transaction => {
            const guard = await getUserDeletionGuardStateInTransaction(db, transaction, uid);

            if (firstAttempt) { firstAttempt = false; read(); await resumed; }

            if (guard.shouldSkip) return false;
            transaction.set(db.doc(`users/${uid}/healthSourceRecords/late`), { synthetic: true });

            return true;
        });

        await readDone;
        // Firestore transactions can lock reads. Write the fence concurrently,
        // then release the writer; either order must be swept/fenced safely.
        const fence = beginAccountDataCleanup(db, uid);
        resume();
        await writer;
        await fence;
        await deleteAccountFirestoreRoot(db, uid, 'users');

        const lateWriter = await db.runTransaction(async transaction => {
            const guard = await getUserDeletionGuardStateInTransaction(db, transaction, uid);

            if (guard.shouldSkip) return false;
            transaction.set(db.doc(`users/${uid}/healthSourceRecords/late`), { synthetic: true });

            return true;
        });

        expect(lateWriter).toBe(false);
        await assertAccountFirestoreRootAbsent(db, uid, 'users');
    }, 30_000);

    it('detects a late unguarded descendant and verifies top-level owned rows rather than an acknowledgement', async () => {
        const uid = owner();
        await beginAccountDataCleanup(db, uid);
        await deleteAccountFirestoreRoot(db, uid, 'users');
        await db.doc(`users/${uid}/unknown/missing/deep/late`).set({ synthetic: true });
        await expect(assertAccountFirestoreRootAbsent(db, uid, 'users')).rejects.toThrow('descendants remain');
        const ref = db.doc(`activitySyncQueue/${uid}`);
        await ref.set({ userID: uid });
        const query = db.collection('activitySyncQueue').where('userID', '==', uid);
        await expect(assertAccountCleanupQueryEmpty(query)).rejects.toThrow('remains');
        await db.recursiveDelete(ref);
        await assertAccountCleanupQueryEmpty(query);
        expect((await db.doc(`userDeletionTombstones/${uid}`).get()).data()?.cleanupStatus).toBe('pending');
    });
});
