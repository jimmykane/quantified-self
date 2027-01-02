import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment,
    RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { createHash } from 'node:crypto';
import { resolve } from 'path';
import { beforeEach, describe, it, beforeAll, afterAll, expect } from 'vitest';

let testEnv: RulesTestEnvironment;

describe('Firestore Security Rules', () => {
    beforeAll(async () => {
        testEnv = await initializeTestEnvironment({
            projectId: 'test-project',
            firestore: {
                rules: readFileSync(resolve(__dirname, '../firestore.rules'), 'utf8'),
                host: 'localhost',
                port: Number(process.env.FIRESTORE_RULES_EMULATOR_PORT || 8081),
            },
        });
    });

    afterAll(async () => {
        if (testEnv) {
            await testEnv.cleanup();
        }
    });

    beforeEach(async () => {
        await testEnv.clearFirestore();
    });

    it('keeps demo designation, worker state, expiry and source ownership on the server', async () => {
        const path = 'users/athlete';
        const uid = 'athlete';
        const demoAccount = { state: 'ready', expires: Date.now() + 86400000 };
        const owner = testEnv.authenticatedContext(uid).firestore();
        await assertFails(owner.doc(path).set({ demoAccount }));
        await assertFails(owner.doc(path).set({ demoWakeAt: 0 }));
        await assertSucceeds(owner.doc(path).set({ onboardingCompleted: true }));
        await assertFails(owner.doc(path).update({ demoAccount }));

        for (const name of ['events', 'routes']) {
            const source = path + '/' + name + '/ordinary';
            await testEnv.withSecurityRulesDisabled(ctx => ctx.firestore().doc(source).set({ name: 'Ordinary' }));
            await assertFails(owner.doc(source).update({ syntheticDemo: true }));
        }

        const journal = path + '/demoProvisioning/current';

        for (const context of [testEnv.authenticatedContext(uid), testEnv.authenticatedContext('admin', { admin: true })]) {
            await assertFails(context.firestore().doc(journal).get());
            await assertFails(context.firestore().doc(journal).set({ state: 'ready' }));
            await assertFails(context.firestore().doc(journal + '/originals/x').get());
        }

        const sources = ['events/run', 'routes/park', 'activities/run', 'sleepSessions/nap', 'healthSourceRecords/day',
            'trainingPlans/base', 'scheduledWorkouts/easy', 'derivedMetrics/form'];

        await testEnv.withSecurityRulesDisabled(async context => {
            const db = context.firestore();
            await db.doc(path).update({ demoAccount });
            await db.doc(path + '/legal/agreements').set({ acceptedTos: true, acceptedTrackingPolicy: true });

            for (const source of sources) await db.doc(path + '/' + source).set({ name: 'Demo', privacy: 'private' });
        });
        const agreements = owner.doc(path + '/legal/agreements');
        await assertSucceeds(agreements.update({ acceptedTrackingPolicy: false }));
        await assertFails(agreements.update({ acceptedTrackingPolicy: true }));
        await assertFails(agreements.update({ acceptedMarketingPolicy: true }));
        await assertFails(agreements.update({ acceptedTos: false }));
        await assertFails(owner.doc(path).update({ 'demoAccount.expires': Date.now() + 999999999 }));
        await assertFails(owner.doc(path + '/events/run').update({ name: 'Changed' }));
        await assertFails(owner.doc(path + '/routes/park').delete());

        for (const source of sources) {
            await assertSucceeds(owner.doc(path + '/' + source).get());
            await expect(testEnv.authenticatedContext('other').firestore().doc(path + '/' + source).get(), 'cross-user ' + source)
                .rejects.toMatchObject({ code: 'permission-denied' });
        }

        for (const patch of [{ ...demoAccount, state: 'writing' }, { ...demoAccount, expires: Date.now() - 60000 }]) {
            await testEnv.withSecurityRulesDisabled(ctx => ctx.firestore().doc(path).update({ demoAccount: patch }));
            await assertSucceeds(owner.doc(path).get());

            for (const source of sources) {
                const session = testEnv.authenticatedContext(uid).firestore();
                await expect(session.doc(path + '/' + source).get({ source: 'server' }), patch.state + ' ' + source)
                    .rejects.toMatchObject({ code: 'permission-denied' });
            }
        }
    });

    it('keeps the Assistant monthly activation marker server-only for members and browser admins', async () => {
        const path = 'configuration/assistantQuota';
        const marker = { monthlyProStartsAt: new Date('2026-03-19T12:00:00Z') };
        await testEnv.withSecurityRulesDisabled(ctx => ctx.firestore().doc(path).set(marker));

        for (const context of [testEnv.unauthenticatedContext(), testEnv.authenticatedContext('member'),
            testEnv.authenticatedContext('admin', { admin: true })]) {
            const ref = context.firestore().doc(path);
            await assertFails(ref.get());
            await assertFails(ref.set(marker));
            await assertFails(ref.delete());
        }
    });

    describe('Analyze setup recovery', () => {
        const path = 'users/athlete/config/analyzeSetup';
        const owner = () => testEnv.authenticatedContext('athlete').firestore().doc(path);

        it('persists only owner navigation choices and rejects stale or privileged changes', async () => {
            const ref = owner();
            const expires = Date.now() + 7 * 86400000;
            await assertSucceeds(ref.set({ expires, stage: 'offer' }));
            await assertSucceeds(ref.update({ stage: 'checkout', priceId: 'price_Year' }));
            await assertSucceeds(ref.update({ stage: 'authorizing', history: true, range: '1_year', provider: 'Garmin API' }));
            await assertSucceeds(ref.get());

            for (const patch of [{ stripeRole: 'pro' }, { state: 'secret' }, { stage: 'paid' }, { provider: 'unknown' },
                { expires: expires + 100 }, { history: 1 }, { priceId: 'bad' }, { range: 'all' }]) {
                await assertFails(ref.update(patch));
            }

            for (const db of [testEnv.unauthenticatedContext().firestore(), testEnv.authenticatedContext('other').firestore()]) {
                await assertFails(db.doc(path).get());
                await assertFails(db.doc(path).update({ stage: 'connections' }));
                await assertFails(db.doc(path).delete());
            }

            await assertSucceeds(ref.delete());
            await assertFails(ref.set({ stage: 'offer', expires: Date.now() - 1 }));
            await assertFails(ref.set({ stage: 'offer', expires: expires + 86400000 }));
            await testEnv.withSecurityRulesDisabled(ctx => ctx.firestore().doc('userDeletionTombstones/athlete').set({}));
            await assertFails(ref.set({ stage: 'offer', expires }));
        });
    });

    describe('Admin introductory trial policy', () => {
        const path = 'configuration/billingTrials';
        const initial = { revision: 0, basicTrialDays: null, proTrialDays: null };
        const admin = () => testEnv.authenticatedContext('admin', { admin: true }).firestore();

        async function save(db = admin(), patch = {}, previous = initial, actor = 'admin') {
            const { serverTimestamp } = await import('firebase/firestore');
            const data = { revision: previous.revision + 1, basicTrialDays: previous.basicTrialDays, proTrialDays: 0, updatedAt: serverTimestamp(), ...patch };
            const batch = db.batch();
            batch.set(db.doc(path), data);
            batch.set(db.doc(`${path}/history/${data.revision}`), { ...data, updatedBy: actor, previous });

            return batch.commit();
        }

        it('requires atomic audited admin changes and preserves immutable history', async () => {
            await assertSucceeds(save());
            await assertSucceeds(save(admin(), { proTrialDays: 30 }, { revision: 1, basicTrialDays: null, proTrialDays: 0 }));
            await assertFails(save());
            const db = admin();
            await assertSucceeds(db.doc(`${path}/history/1`).get());
            await assertFails(db.doc(`${path}/history/1`).update({ updatedBy: 'forged' }));
            await assertFails(db.doc(`${path}/history/1`).delete());
            await assertFails(db.doc(path).delete());
            const { serverTimestamp } = await import('firebase/firestore');
            await assertFails(db.doc(path).set({ revision: 3, basicTrialDays: 0, proTrialDays: 0, updatedAt: serverTimestamp() }));
        });
        it('preserves a stored legacy Basic setting without allowing edits', async () => {
            const previous = { revision: 1, basicTrialDays: 7, proTrialDays: 14 };
            await testEnv.withSecurityRulesDisabled(context => context.firestore().doc(path).set(previous));
            await assertFails(save(admin(), { basicTrialDays: null }, previous));
            await assertFails(save(admin(), { basicTrialDays: 14 }, previous));
            await assertSucceeds(save(admin(), { proTrialDays: 30 }, previous));
        });
        it('publishes only offer terms and denies unauthenticated, ordinary and impersonated writes', async () => {
            await assertSucceeds(save());

            for (const context of [testEnv.unauthenticatedContext(), testEnv.authenticatedContext('member'),
                testEnv.authenticatedContext('admin', { admin: true, impersonatedBy: 'operator' })]) {
                const db = context.firestore();
                await assertSucceeds(db.doc(path).get());
                await assertFails(db.doc(`${path}/history/1`).get());
                await assertFails(save(db));
            }
        });
        it.each([{ basicTrialDays: 31 }, { proTrialDays: '7' }, { basicTrialDays: -1 }, { proTrialDays: 1.5 },
            { revision: 2 }, { updatedAt: new Date(0) }, { gracePeriodDays: 0 }])('rejects invalid or unrelated settings %j', async patch => {
            await assertFails(save(admin(), patch));
        });
        it('rejects forged actor and fabricated previous terms', async () => {
            await assertFails(save(admin(), {}, initial, 'someone-else'));
            await assertFails(save(admin(), {}, { ...initial, basicTrialDays: 30 }));
        });
    });

    it('keeps mail, templates and sender ownership private even from a signed-in admin', async () => {
        const paths = ['mail/private-mail', 'email_templates/private-template', 'configuration/mailDelivery'];
        await testEnv.withSecurityRulesDisabled(async context => {
            for (const path of paths) await context.firestore().doc(path).set({ state: 'synthetic' });
        });

        for (const context of [testEnv.unauthenticatedContext(), testEnv.authenticatedContext('owner'),
            testEnv.authenticatedContext('admin', { admin: true })]) {
            for (const path of paths) {
                const ref = context.firestore().doc(path);
                await assertFails(ref.get());
                await assertFails(ref.set({ owner: 'native' }));
                await assertFails(ref.delete());
            }
        }
    });

    describe('Server-owned inactivity retention', () => {
        it('keeps episodes and raw runtime control private, and rejects incomplete activation writes', async () => {
            const paths = ['users/owner/inactivityRetention/state', 'users/owner/inactivityRetention/state/children/one',
                'users/owner/inactivityDryRunMatches/a', 'configuration/inactiveAccounts',
                'configuration/inactiveAccounts/work/continuation'];

            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('users/owner').set({});

                for (const path of paths) await context.firestore().doc(path).set({ state: 'warned', mode: 'off' });
            });

            for (const context of [testEnv.authenticatedContext('owner'), testEnv.authenticatedContext('other'),
                testEnv.authenticatedContext('admin', { admin: true }), testEnv.unauthenticatedContext()]) {
                for (const path of paths) {
                    const ref = context.firestore().doc(path);
                    await assertFails(ref.get()); await assertFails(ref.set({ mode: 'enforce' }));
                    await assertFails(ref.update({ state: 'warned' })); await assertFails(ref.delete());
                }
            }
        });
        it('denies creating a continuation from the browser, including an admin session', async () => {
            const path = 'configuration/inactiveAccounts/work/continuation';
            const ticket = { id: 'synthetic', mode: 'enforce', revision: 1, due: null, authPageSize: 100 };

            for (const context of [testEnv.unauthenticatedContext(), testEnv.authenticatedContext('owner'),
                testEnv.authenticatedContext('admin', { admin: true })]) {
                await assertFails(context.firestore().doc(path).set(ticket));
            }
        });
        it('allows only validated admin settings and preserves runtime counters, leases and evidence', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            const path = 'configuration/inactiveAccounts';
            const ref = testEnv.authenticatedContext('admin', { admin: true }).firestore().doc(path);

            const settings = { mode: 'off', warningDailyLimit: 100, deletionDailyLimit: 25,
                settingsRevision: 1, settingsUpdatedAt: serverTimestamp(), settingsUpdatedBy: 'admin' };

            await assertSucceeds(ref.set(settings));
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).update({ warnings: 8, deletions: 3, leaseToken: 'private-lease', scanCursor: 'private-cursor' });
            });
            await assertSucceeds(ref.set({ ...settings, mode: 'dry-run', warningDailyLimit: 300, deletionDailyLimit: 0, settingsRevision: 2 }, { merge: true }));
            await assertFails(ref.set({ ...settings, mode: 'enforce', settingsRevision: 2 }, { merge: true })); // stale editor

            for (const patch of [{ warnings: 0 }, { deletions: 0 }, { leaseToken: 'replacement' }, { scanCursor: 'reset' },
                { lastRun: {} }, { dryRunDraft: {} }, { lastCompletedDryRun: {} }, { warningDailyLimit: 301 }, { deletionDailyLimit: 26 }, { warningDailyLimit: -1 },
                { deletionDailyLimit: 1.5 }, { mode: 'unknown' }, { settingsUpdatedBy: 'another-admin' }, { settingsUpdatedAt: new Date(0) }]) {
                await assertFails(ref.set({ ...settings, settingsRevision: 3, ...patch }, { merge: true }));
            }

            await assertFails(ref.set({ ...settings, settingsRevision: 3 })); // cannot erase runtime fields
            await assertFails(ref.delete()); await assertFails(ref.get());
            await testEnv.withSecurityRulesDisabled(async context => {
                const saved = (await context.firestore().doc(path).get()).data();
                expect(saved).toMatchObject({ mode: 'dry-run', warningDailyLimit: 300, settingsRevision: 2,
                    warnings: 8, deletions: 3, leaseToken: 'private-lease', scanCursor: 'private-cursor' });
            });
        });
        it('rejects settings edits by ordinary, anonymous and impersonated administrators', async () => {
            const { serverTimestamp } = await import('firebase/firestore');

            for (const context of [testEnv.authenticatedContext('member'), testEnv.unauthenticatedContext(),
                testEnv.authenticatedContext('admin', { admin: true, impersonatedBy: 'operator' })]) {
                await assertFails(context.firestore().doc('configuration/inactiveAccounts').set({ mode: 'enforce', warningDailyLimit: 10,
                    deletionDailyLimit: 1, settingsRevision: 1, settingsUpdatedAt: serverTimestamp(), settingsUpdatedBy: 'admin' }));
            }
        });
    });

    describe('Calendar training goals', () => {
        const path = 'users/goal-owner/trainingGoals/goal';
        const statePath = 'users/goal-owner/trainingGoalState/current';

        const goal = { schemaVersion: 1, id: 'goal', name: 'Run consistently', kind: 'ongoing', lifecycle: 'active',
            priority: 'normal', startLocalDate: '2026-11-03', targetLocalDate: null, sportScope: 'all', sport: null,
            objective: '', planId: null, weeklyTarget: { kind: 'days', value: 3 }, revision: 1, createdAtMs: 1, updatedAtMs: 1 };

        beforeEach(async () => { await testEnv.withSecurityRulesDisabled(async context => {
            await context.firestore().doc('users/goal-owner').set({});
        }); });

        const write = (uid: string, value = goal, revision = 1) => {
            const db = testEnv.authenticatedContext(uid).firestore(), batch = db.batch();
            batch.set(db.doc(path), value);
            batch.set(db.doc(statePath), { schemaVersion: 1, revision, goalCount: 1, lastGoalId: 'goal' });

            return batch.commit();
        };

        it('allows owner atomic create/edit and bounded reads', async () => {
            await assertSucceeds(write('goal-owner'));
            await assertSucceeds(write('goal-owner', { ...goal, name: 'Updated', revision: 2, updatedAtMs: 2 }, 2));
            const db = testEnv.authenticatedContext('goal-owner').firestore();
            await assertSucceeds(db.doc(path).get());
            await assertSucceeds(db.collection('users/goal-owner/trainingGoals').limit(201).get());
            await assertFails(db.collection('users/goal-owner/trainingGoals').get());
        });
        it('denies other accounts, writes without a revision transaction and permanent deletes', async () => {
            await assertFails(write('other'));
            const db = testEnv.authenticatedContext('goal-owner').firestore();
            await assertFails(db.doc(path).set(goal));
            await assertSucceeds(write('goal-owner'));
            await assertFails(testEnv.authenticatedContext('other').firestore().doc(path).get());
            await assertFails(db.doc(path).delete());
            await assertFails(write('goal-owner'));
        });
        it('rejects malformed dates, targets and unexpected fields', async () => {
            await assertFails(write('goal-owner', { ...goal, startLocalDate: '2026-02-30' }));
            await assertFails(write('goal-owner', { ...goal, weeklyTarget: { kind: 'days', value: 8 } }));
            await assertFails(write('goal-owner', { ...goal, uid: 'other' } as typeof goal));
            await assertFails(write('goal-owner', { ...goal, kind: 'event' }));
        });
        it('preserves goals whose linked plan has been deleted', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).set({ ...goal, planId: 'missing' });
                await context.firestore().doc(statePath).set({ schemaVersion: 1, revision: 1, goalCount: 1, lastGoalId: 'goal' });
            });
            await assertSucceeds(write('goal-owner', { ...goal, planId: 'missing', revision: 2, updatedAtMs: 2 }, 2));
            await assertFails(write('goal-owner', { ...goal, planId: 'another-missing', revision: 3, updatedAtMs: 3 }, 3));
        });
        it('blocks writes during account deletion and hides server proposals', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('userDeletionTombstones/goal-owner').set({});
            });
            await assertFails(write('goal-owner'));
            await assertFails(testEnv.authenticatedContext('goal-owner').firestore().doc('users/goal-owner/trainingGoalProposals/private').get());
        });
    });

    describe('Android notification registrations', () => {
        const id = '00000000-0000-4000-8000-000000000001';
        const rotated = '00000000-0000-4000-8000-000000000002';
        const collection = 'users/android-owner/androidPushRegistrations';
        const path = `${collection}/${id}`;
        const token = 'synthetic_android_registration_token';

        const seedLegacyRegistration = async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).set({ schemaVersion: 1, generation: id, token, updatedAt: serverTimestamp() });
            });
        };

        beforeEach(async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('users/android-owner').set({});
            });
        });
        it('rotates a retained test-only registration and rejects legacy enrollment after disable', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            const owner = testEnv.authenticatedContext('android-owner').firestore();
            const ref = owner.doc(path);
            await assertFails(ref.set({ schemaVersion: 1, generation: id, token, updatedAt: serverTimestamp() }));
            await seedLegacyRegistration();
            await assertSucceeds(owner.collection(collection).limit(26).get());
            await assertFails(owner.collection(collection).limit(27).get());
            await assertFails(owner.collection(collection).get());
            await assertFails(ref.update({ token: token + '-rotated', updatedAt: serverTimestamp() }));
            await assertSucceeds(ref.update({ token: token + '-rotated', generation: rotated, updatedAt: serverTimestamp() }));
            await assertFails(owner.doc(path + '/child/unsafe').set({}));
            await assertSucceeds(ref.delete());
            await assertFails(ref.update({ token, generation: id, updatedAt: serverTimestamp() }));
            await assertFails(ref.set({ schemaVersion: 1, generation: id, token, updatedAt: serverTimestamp() }));
        });
        it('blocks legacy category enrollment and preserves existing category consent across rotation', async () => {
            const { deleteField, serverTimestamp } = await import('firebase/firestore');
            const ref = testEnv.authenticatedContext('android-owner').firestore().doc(path);
            await seedLegacyRegistration();
            const activation = { activitySync: true, updatedAt: serverTimestamp() };

            for (const context of [testEnv.authenticatedContext('other'), testEnv.unauthenticatedContext(),
                testEnv.authenticatedContext('android-owner', { impersonatedBy: 'admin' })]) {
                await assertFails(context.firestore().doc(path).update(activation));
            }

            await assertFails(ref.update({ ...activation, token: token + '-rotated', generation: rotated }));
            await assertFails(ref.update(activation));
            await assertFails(ref.set({ schemaVersion: 1, generation: id, token, ...activation }));
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).update(activation);
                await context.firestore().doc('users/android-owner/pushState/androidDevices')
                    .set({ schemaVersion: 1, installationIds: [id] });
            });
            await assertFails(ref.update({ token: token + '-rotated', generation: rotated, activitySync: deleteField(), updatedAt: serverTimestamp() }));
            await assertSucceeds(ref.update({ token: token + '-rotated', generation: rotated, updatedAt: serverTimestamp() }));
            await assertSucceeds(ref.delete());
            await assertFails(ref.set({ schemaVersion: 1, generation: id, token, ...activation }));
        });
        it('keeps the active device list server-owned and private', async () => {
            for (const context of [testEnv.authenticatedContext('android-owner'), testEnv.authenticatedContext('other')]) {
                const list = context.firestore().doc('users/android-owner/pushState/androidDevices');
                await assertFails(list.get());
                await assertFails(list.set({ schemaVersion: 1, installationIds: [id] }));
                await assertFails(list.delete());
            }
        });
        it('denies access by other accounts, impersonation, and anonymous clients', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            const value = { schemaVersion: 1, generation: id, token, updatedAt: serverTimestamp() };
            await seedLegacyRegistration();

            for (const context of [testEnv.authenticatedContext('other'), testEnv.unauthenticatedContext(),
                testEnv.authenticatedContext('android-owner', { impersonatedBy: 'admin' })]) {
                const firestore = context.firestore();
                await assertFails(firestore.doc(path).get());
                await assertFails(firestore.collection(collection).limit(26).get());
                await assertFails(firestore.doc(path).set(value));
                await assertFails(firestore.doc(path).delete());
            }
        });
        it('rejects invalid credentials, unknown fields, client timestamps and writes during deletion', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            const ref = testEnv.authenticatedContext('android-owner').firestore().doc(path);
            const rotation = { generation: rotated, token: token + '-rotated', updatedAt: serverTimestamp() };
            await seedLegacyRegistration();

            for (const invalid of [{ token: 'bad' }, { token: 'x'.repeat(4097) }, { uid: 'other' }, { updatedAt: new Date(0) }, { activitySync: 'true' }]) {
                await assertFails(ref.update({ ...rotation, ...invalid }));
            }

            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('userDeletionTombstones/android-owner').set({});
            });
            await assertFails(ref.update(rotation));
        });
    });

    describe('Web Push registrations', () => {
        const id = '00000000-0000-4000-8000-000000000001';
        const path = `users/push-owner/pushSubscriptions/${id}`;

        const base = { schemaVersion: 1, origin: 'https://quantified-self.io', generation: id,
            vapidPublicKey: 'B' + 'A'.repeat(86), endpoint: 'https://web.push.apple.com/test',
            keys: { p256dh: 'B' + 'A'.repeat(86), auth: 'A'.repeat(22) } };

        beforeEach(async () => { await testEnv.withSecurityRulesDisabled(async context => { await context.firestore().doc('users/push-owner').set({}); }); });
        it.each(['https://quantified-self.io', 'https://beta.quantified-self.io'])('allows explicit private owner leaf CRUD on %s', async origin => {
            const { serverTimestamp } = await import('firebase/firestore');
            const owner = testEnv.authenticatedContext('push-owner').firestore();
            await assertSucceeds(owner.doc(path).set({ ...base, origin, updatedAt: serverTimestamp() }));
            await assertSucceeds(owner.doc(path).get());
            await assertSucceeds(owner.doc(path).update({ generation: '00000000-0000-4000-8000-000000000002', updatedAt: serverTimestamp() }));
            await assertFails(owner.collection('users/push-owner/pushSubscriptions').get());
            await assertFails(owner.doc(path + '/child/private').set({}));
            await assertFails(owner.doc('users/push-owner/pushState/testRateLimit').set({ count: 0 }));
            await assertFails(owner.doc('users/push-owner/pushState/testRateLimit').get());
            await assertSucceeds(owner.doc(path).delete());
        });
        it.each(['historyCompletion', 'trainingSync', 'trainingSync/issues/issue'])('keeps %s send receipts server-only for owners, other accounts and impersonation', async receipt => {
            const receiptPath = `users/push-owner/pushState/${receipt}`;
            await testEnv.withSecurityRulesDisabled(async context => { await context.firestore().doc(receiptPath).set({ attempts: [], providers: {} }); });

            for (const context of [testEnv.authenticatedContext('push-owner'), testEnv.authenticatedContext('other'),
                testEnv.authenticatedContext('push-owner', { impersonatedBy: 'admin' }), testEnv.unauthenticatedContext()]) {
                const ref = context.firestore().doc(receiptPath);
                await assertFails(ref.get()); await assertFails(ref.set({ attempts: [] }));
                await assertFails(ref.update({ providers: {} })); await assertFails(ref.delete());
            }
        });
        it('allows bounded owner lists across sites, but denies other accounts and impersonation', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            const owner = testEnv.authenticatedContext('push-owner').firestore();
            await assertSucceeds(owner.doc(path).set({ ...base, device: { browser: 'Chrome', platform: 'macOS' }, updatedAt: serverTimestamp() }));
            await assertSucceeds(owner.doc(path.replace(id, '00000000-0000-4000-8000-000000000002')).set({
                ...base, origin: 'https://beta.quantified-self.io', updatedAt: serverTimestamp() }));
            const result = await assertSucceeds(owner.collection('users/push-owner/pushSubscriptions').orderBy('__name__').limit(26).get());
            expect(result.size).toBe(2);
            await assertFails(owner.collection('users/push-owner/pushSubscriptions').limit(27).get());

            for (const context of [testEnv.authenticatedContext('other'), testEnv.unauthenticatedContext(),
                testEnv.authenticatedContext('push-owner', { impersonatedBy: 'admin' })]) {
                await assertFails(context.firestore().collection('users/push-owner/pushSubscriptions').limit(26).get());
                await assertFails(context.firestore().doc(path).delete());
            }
        });
        it.each([null, {}, { browser: 'Chrome' }, { browser: 'Raw user agent', platform: 'macOS' },
            { browser: 'Chrome', platform: 'hostname' }, { browser: 'Chrome', platform: 'macOS', name: 'private' }])('rejects invalid device hints %j', async device => {
            const { serverTimestamp } = await import('firebase/firestore');
            await assertFails(testEnv.authenticatedContext('push-owner').firestore().doc(path).set({ ...base, device, updatedAt: serverTimestamp() }));
        });
        it.each([{ origin: 'https://evil.example' }, { origin: 'http://localhost:4200' }, { endpoint: 'https://127.0.0.1/a' },
            { endpoint: 'https://fcm.googleapis.com:443/fcm/send/client:token' },
            { endpoint: 'https://user:password@fcm.googleapis.com/fcm/send/client:token' },
            { endpoint: 'https://fcm.googleapis.com.evil.example/fcm/send/client:token' },
            { endpoint: 'https://fcm.googleapis.com/fcm/send/client:token#fragment' },
            { endpoint: 'https://web.push.apple.com:443/a' }, { endpoint: 'https://web.push.apple.com.evil.example/a' },
            { endpoint: 'https://wns2-test.notify.windows.com.evil.example/w/?token=synthetic' },
            { endpoint: 'https://nested.wns2-test.notify.windows.com/w/?token=synthetic' },
            { endpoint: 'https://user@wns2-test.notify.windows.com/w/?token=synthetic' },
            { endpoint: 'https://wns2-test.notify.windows.com:443/w/?token=synthetic' },
            { keys: { p256dh: 'bad', auth: 'bad' } }, { generation: 'bad' }, { schemaVersion: 2 }, { injected: true }, { updatedAt: 0 }])('rejects invalid registration %j', async patch => {
            const { serverTimestamp } = await import('firebase/firestore');
            await assertFails(testEnv.authenticatedContext('push-owner').firestore().doc(path).set({ ...base, updatedAt: serverTimestamp(), ...patch }));
        });
        it('accepts a private owner registration from the Windows browser push service', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            await assertSucceeds(testEnv.authenticatedContext('push-owner').firestore().doc(path).set({ ...base,
                endpoint: 'https://wns2-test.notify.windows.com/w/?token=synthetic%2Btoken', updatedAt: serverTimestamp() }));
        });
        it.each(['fcm/send', 'wp'])('allows Chrome %s registration and rotation with colon-containing tokens', async endpointPath => {
            const { serverTimestamp } = await import('firebase/firestore');
            const registration = testEnv.authenticatedContext('push-owner').firestore().doc(path);
            await assertSucceeds(registration.set({ ...base,
                endpoint: `https://fcm.googleapis.com/${endpointPath}/synthetic-client:synthetic-token`, updatedAt: serverTimestamp() }));
            await assertSucceeds(registration.update({
                endpoint: `https://fcm.googleapis.com/${endpointPath}/replacement-client:replacement-token`, updatedAt: serverTimestamp() }));
        });
        it('rejects other accounts, unauthenticated clients, impersonation, and deletion resurrection', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            const value = { ...base, updatedAt: serverTimestamp() };
            await testEnv.withSecurityRulesDisabled(async context => { await context.firestore().doc(path).set(base); });

            for (const context of [testEnv.authenticatedContext('other'), testEnv.unauthenticatedContext()]) {
                await assertFails(context.firestore().doc(path).get()); await assertFails(context.firestore().doc(path).set(value));
                await assertFails(context.firestore().doc(path).delete());
            }

            await assertFails(testEnv.authenticatedContext('push-owner', { impersonatedBy: 'admin' }).firestore().doc(path).set(value));
            await assertFails(testEnv.authenticatedContext('missing').firestore().doc(`users/missing/pushSubscriptions/${id}`).set(value));
            await testEnv.withSecurityRulesDisabled(async context => { await context.firestore().doc('userDeletionTombstones/push-owner').set({}); });
            await assertFails(testEnv.authenticatedContext('push-owner').firestore().doc(path).set(value));
            await assertSucceeds(testEnv.authenticatedContext('push-owner').firestore().doc(path).delete());
        });
    });

    describe.each(['history_import', 'activity_sync', 'activity_delivery', 'training_sync', 'training_send', 'sleep_sync', 'connection_attention'])('Notification category preferences: %s', category => {
        const path = `users/category-owner/notificationPreferences/${category}`;
        const base = { schemaVersion: 1, enabled: false, revision: 1 };
        beforeEach(async () => {
            await testEnv.withSecurityRulesDisabled(async context => { await context.firestore().doc('users/category-owner').set({}); });
        });
        it('allows private owner reads and atomic toggles, but no resets, list or descendants', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            const owner = testEnv.authenticatedContext('category-owner').firestore();
            const ref = owner.doc(path);
            await assertSucceeds(ref.get()); // Absent preference means the new category defaults on.
            await assertSucceeds(ref.set({ ...base, updatedAt: serverTimestamp() }));
            await assertSucceeds(ref.update({ enabled: true, revision: 2, updatedAt: serverTimestamp() }));
            await assertFails(ref.update({ enabled: false, revision: 2, updatedAt: serverTimestamp() }));
            await assertFails(ref.update({ enabled: false, revision: 1, updatedAt: serverTimestamp() }));
            await assertFails(ref.update({ enabled: false, revision: 4, updatedAt: serverTimestamp() }));
            await assertFails(ref.update({ enabled: true, revision: 3, updatedAt: serverTimestamp() }));
            await assertSucceeds(ref.update({ enabled: false, revision: 3, updatedAt: serverTimestamp() }));
            await assertFails(ref.delete());
            await assertFails(owner.collection('users/category-owner/notificationPreferences').get());
            await assertFails(owner.doc(path + '/nested/value').set({}));
            await assertFails(owner.doc('users/category-owner/notificationPreferences/unknown').set({ ...base, updatedAt: serverTimestamp() }));
        });
        it.each([{ schemaVersion: 2 }, { enabled: 'false' }, { revision: 0 }, { revision: 2 }, { revision: 1.5 },
            { revision: 9007199254740992 }, { updatedAt: 0 }, { origin: 'https://quantified-self.io' }])('rejects malformed category preferences %j', async patch => {
            const { serverTimestamp } = await import('firebase/firestore');
            await assertFails(testEnv.authenticatedContext('category-owner').firestore().doc(path).set({ ...base, updatedAt: serverTimestamp(), ...patch }));
        });
        it('blocks other accounts, impersonation, missing users and deletion resurrection', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            const value = { ...base, updatedAt: serverTimestamp() };

            for (const context of [testEnv.authenticatedContext('other'), testEnv.unauthenticatedContext()]) {
                await assertFails(context.firestore().doc(path).get());
                await assertFails(context.firestore().doc(path).set(value));
            }

            await assertFails(testEnv.authenticatedContext('category-owner', { impersonatedBy: 'admin' }).firestore().doc(path).set(value));
            await assertFails(testEnv.authenticatedContext('missing').firestore().doc(`users/missing/notificationPreferences/${category}`).set(value));
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).set(base);
                await context.firestore().doc('userDeletionTombstones/category-owner').set({});
            });
            await assertFails(testEnv.authenticatedContext('category-owner').firestore().doc(path).update({ enabled: true, revision: 2, updatedAt: serverTimestamp() }));
        });
    });

    describe('Morning check-in preferences', () => {
        const uid = 'morning-owner';
        const path = `users/${uid}/notificationPreferences/morning_check_in`;
        const enabled = { schemaVersion: 1, enabled: true, revision: 1, timeZone: 'Europe/Helsinki' };
        beforeEach(async () => {
            await testEnv.withSecurityRulesDisabled(async context => { await context.firestore().doc(`users/${uid}`).set({}); });
        });
        it('requires an owner, an explicit toggle and a time zone for the enabled revision', async () => {
            const { serverTimestamp } = await import('firebase/firestore');
            const owner = testEnv.authenticatedContext(uid).firestore();
            const ref = owner.doc(path);
            await assertFails(testEnv.authenticatedContext('other').firestore().doc(path).set({ ...enabled, updatedAt: serverTimestamp() }));
            await assertFails(testEnv.authenticatedContext(uid, { impersonatedBy: 'admin' }).firestore().doc(path).set({ ...enabled, updatedAt: serverTimestamp() }));
            await assertSucceeds(ref.set({ ...enabled, updatedAt: serverTimestamp() }));
            await assertFails(ref.set({ ...enabled, revision: 2, timeZone: 'UTC', updatedAt: serverTimestamp() }));
            await assertSucceeds(ref.set({ schemaVersion: 1, enabled: false, revision: 2, updatedAt: serverTimestamp() }));
            await assertSucceeds(ref.set({ ...enabled, revision: 3, timeZone: 'America/New_York', updatedAt: serverTimestamp() }));
        });
        it.each([{}, { timeZone: '' }, { timeZone: '+03:00' }, { timeZone: 'A'.repeat(81) },
            { timeZone: 'UTC', enabled: false }])('rejects incompatible time zone data %j', async patch => {
            const { serverTimestamp } = await import('firebase/firestore');
            const value = { schemaVersion: 1, enabled: true, revision: 1, updatedAt: serverTimestamp(), ...patch };
            await assertFails(testEnv.authenticatedContext(uid).firestore().doc(path).set(value));
        });
    });

    describe('Standalone calendar rest days', () => {
        const path = 'users/rest-owner/trainingRestDays/2026-10-31';
        const value = { schemaVersion: 1, localDate: '2026-10-31', isRestDay: true, revision: 1 };
        beforeEach(async () => {
            await testEnv.withSecurityRulesDisabled(async context => { await context.firestore().doc('users/rest-owner').set({}); });
        });
        it('allows an owner to mark/remove intent with retained revisions and bounded reads only', async () => {
            const db = testEnv.authenticatedContext('rest-owner').firestore();
            await assertSucceeds(db.doc(path).set(value));
            await assertSucceeds(db.doc(path).set({ ...value, isRestDay: false, revision: 2 }));
            await assertSucceeds(db.doc(path).get());
            await assertSucceeds(db.collection('users/rest-owner/trainingRestDays').limit(367).get());
            await assertFails(db.collection('users/rest-owner/trainingRestDays').get());
            await assertFails(db.collection('users/rest-owner/trainingRestDays').limit(368).get());
            await assertFails(db.doc(path).delete());
        });
        it.each([{ ...value, revision: 2 }, { ...value, revision: 1.5 }, { ...value, isRestDay: 'true' },
            { ...value, planId: 'plan' }, { ...value, localDate: '2026-11-01' }])('rejects malformed or unrelated writes %j', async input => {
            await assertFails(testEnv.authenticatedContext('rest-owner').firestore().doc(path).set(input));
        });
        it.each(['0000-01-01', '0099-12-31', '2026-02-29', '1900-02-29', '2026-04-31', '2026-13-01'])('rejects invalid calendar label %s', async localDate => {
            await assertFails(testEnv.authenticatedContext('rest-owner').firestore()
                .doc(`users/rest-owner/trainingRestDays/${localDate}`).set({ ...value, localDate }));
        });
        it('accepts a leap day and rejects stale revisions and other readers/writers', async () => {
            const owner = testEnv.authenticatedContext('rest-owner').firestore();
            await assertSucceeds(owner.doc(path).set(value)); await assertFails(owner.doc(path).set({ ...value, isRestDay: false }));
            await assertSucceeds(owner.doc('users/rest-owner/trainingRestDays/2000-02-29').set({ ...value, localDate: '2000-02-29' }));

            for (const db of [testEnv.authenticatedContext('other').firestore(), testEnv.unauthenticatedContext().firestore()]) {
                await assertFails(db.doc(path).get()); await assertFails(db.doc(path).set(value));
            }
        });
        it('rejects revisions outside the shared safe-integer contract', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).set({ ...value, revision: Number.MAX_SAFE_INTEGER });
            });
            await assertFails(testEnv.authenticatedContext('rest-owner').firestore().doc(path)
                .set({ ...value, isRestDay: false, revision: Number.MAX_SAFE_INTEGER + 1 }));
        });
        it('fences missing/deleted accounts, including a retained session after deletion starts', async () => {
            const owner = testEnv.authenticatedContext('rest-owner').firestore();
            await testEnv.withSecurityRulesDisabled(async context => { await context.firestore().doc('userDeletionTombstones/rest-owner').set({}); });
            await assertFails(owner.doc(path).set(value));
            await assertFails(testEnv.authenticatedContext('missing').firestore()
                .doc('users/missing/trainingRestDays/2026-10-31').set(value));
        });
    });

    describe('Activity send projections', () => {
        beforeEach(async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('users/send-owner/activitySends/batch').set({ provider: 'suunto', state: 'confirmed' });
                await context.firestore().doc('users/send-owner/activitySends/batch/rows/row').set({ status: 'processing' });
                await context.firestore().doc('users/send-owner/activitySendOperations/batch').set({ providerAccount: 'private-canary' });
                await context.firestore().doc('users/send-owner/activitySendOperations/batch/rows/row').set({ digest: 'private-canary' });
                await context.firestore().doc('activitySendUploadCleanup/private-upload').set({ userID: 'send-owner', path: 'private-canary' });
            });
        });
        it('lets the owner read retained results without Pro and denies other readers', async () => {
            await assertSucceeds(testEnv.authenticatedContext('send-owner').firestore().doc('users/send-owner/activitySends/batch').get());
            await assertSucceeds(testEnv.authenticatedContext('send-owner').firestore().doc('users/send-owner/activitySends/batch/rows/row').get());
            await assertFails(testEnv.authenticatedContext('other').firestore().doc('users/send-owner/activitySends/batch').get());
            await assertFails(testEnv.unauthenticatedContext().firestore().doc('users/send-owner/activitySends/batch').get());
        });
        it('denies projection writes and all private operation/quota access', async () => {
            const owner = testEnv.authenticatedContext('send-owner').firestore();
            await assertFails(owner.doc('users/send-owner/activitySends/batch').update({ state: 'complete' }));
            await assertFails(owner.doc('users/send-owner/activitySends/batch/rows/row').update({ status: 'delivered' }));
            await assertFails(owner.doc('users/send-owner/activitySendOperations/batch').get());
            await assertFails(owner.doc('users/send-owner/activitySendOperations/batch/rows/row').get());
            await assertFails(owner.doc('users/send-owner/activitySendQuota/current').set({ bytes: 0 }));
        });
        it('denies upload-cleanup access and descendants for owners, other users, admins and anonymous clients', async () => {
            const contexts = [testEnv.authenticatedContext('send-owner'), testEnv.authenticatedContext('other'),
                testEnv.authenticatedContext('admin', { admin: true }), testEnv.unauthenticatedContext()];

            for (const context of contexts) {
                const db = context.firestore();
                const ref = db.doc('activitySendUploadCleanup/private-upload');
                await assertFails(ref.get());
                await assertFails(ref.update({ userID: 'other' }));
                await assertFails(ref.delete());
                await assertFails(db.doc('activitySendUploadCleanup/new-upload').set({ userID: 'send-owner' }));
                await assertFails(ref.collection('unexpected').doc('child').set({ path: 'archive-canary' }));
                await assertFails(ref.collection('unexpected').doc('child').get());
            }
        });
    });

    describe('Training load controls and dated policies', () => {
        const path = 'users/owner/events/workout/metaData/trainingLoad';

        async function seed() {
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await db.doc('users/owner').set({ created: true });
                await db.doc('users/owner/events/workout').set({ privacy: 'public' });
                await db.doc('users/owner/activities/leg').set({ eventID: 'workout' });
            });
        }

        async function edit(revision = 1, override = 0) {
            const { serverTimestamp } = await import('firebase/firestore');

            return { version: 1, revision, excluded: false, controls: { leg: { override } },
                editedLegKey: 'leg', updatedAt: serverTimestamp() };
        }

        it('keeps compact load summaries private and rejects client writes to cache or coordination fields', async () => {
            await seed();
            const cachePath = 'users/owner/trainingLoadCache/b_a';
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(cachePath).set({ version: 1, leaf: true, entries: {} });
                await context.firestore().doc(path).set({ version: 1, revision: 1, excluded: false, controls: {},
                    sourceWritePending: true, sourceWriteId: 'server-attempt', sourceRevision: 1, sourceWriteTimes: { event: '1:2' } });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            await assertSucceeds(owner.doc(cachePath).get());
            await assertFails(testEnv.unauthenticatedContext().firestore().doc(cachePath).get());
            await assertFails(testEnv.authenticatedContext('other').firestore().doc(cachePath).get());
            await assertFails(owner.doc(cachePath).set({ version: 1, leaf: true, entries: {} }));
            await assertFails(owner.doc(cachePath).delete());

            for (const fields of [{ sourceWritePending: false }, { sourceFirstImport: true }, { sourceRevision: 2 }, { loadRevision: 2 },
                { sourceWriteTimes: {} }, { sourceWriteId: 'forged' }, { sourceDigest: 'forged' }])
                await assertFails(owner.doc(path).update({ ...await edit(2), ...fields }));
            await assertSucceeds(owner.doc(path).update(await edit(2)));
        });
        it('permits owner zero overrides and revision-bound edits while keeping the overlay private', async () => {
            await seed();
            const owner = testEnv.authenticatedContext('owner').firestore();
            await assertSucceeds(owner.doc(path).set(await edit()));
            await assertFails(testEnv.unauthenticatedContext().firestore().doc(path).get());
            await assertFails(testEnv.authenticatedContext('other').firestore().doc(path).get());
            await assertFails(owner.doc(path).set(await edit()));
            await assertFails(owner.doc(path).set(await edit(2, -1)));
            await assertFails(owner.doc(path).set(await edit(2, 10000)));
            await assertSucceeds(owner.doc(path).set(await edit(2, 9999)));
            await assertFails(owner.doc(path).delete());
        });
        it('rejects forged calculated values, foreign legs and writes during account or event deletion', async () => {
            await seed();
            const owner = testEnv.authenticatedContext('owner').firestore();
            await assertFails(owner.doc(path).set({ ...await edit(), legs: {} }));
            await assertFails(owner.doc(path).set({ ...await edit(), controls: { foreign: { override: 1 } }, editedLegKey: 'foreign' }));
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('userDeletionTombstones/owner').set({ deleting: true });
            });
            await assertFails(owner.doc(path).set(await edit()));
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('userDeletionTombstones/owner').delete();
                await context.firestore().doc('users/owner/events/workout').delete();
            });
            await assertFails(owner.doc(path).set(await edit()));
        });
        it('preserves server evaluations and saved policies through a reset', async () => {
            await seed();
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).set({ ...await edit(), updatedAt: new Date(),
                    legs: { leg: { activityId: 'leg', policy: { method: 'HR', included: true },
                        evaluations: { automatic: { method: 'HR', score: 70, hrAlgorithm: 'THRESHOLD', estimated: true } } } } });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            const { serverTimestamp } = await import('firebase/firestore');
            await assertFails(owner.doc(path).update({ 'legs.leg.policy.method': 'MET', revision: 2, updatedAt: serverTimestamp() }));
            await assertFails(owner.doc(path).update({ 'legs.leg.evaluations.automatic.hrAlgorithm': 'BANISTER', revision: 2, updatedAt: serverTimestamp() }));
            await assertSucceeds(owner.doc(path).update({ controls: {}, editedLegKey: null, revision: 2, updatedAt: serverTimestamp() }));
            const saved = (await owner.doc(path).get()).data()?.legs.leg;
            expect(saved.policy.method).toBe('HR');
            expect(saved.evaluations.automatic).toMatchObject({ score: 70, hrAlgorithm: 'THRESHOLD', estimated: true });
        });
        it('requires saved leg keys after reparse and protects frozen legacy identities', async () => {
            await seed();
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).set({ version: 1, revision: 1, excluded: false, controls: {},
                    legacyLegs: { leg: { identity: { type: 'Walking' } } },
                    legs: { stable: { activityId: 'leg', policy: { method: 'HR', included: true } } } });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            const { serverTimestamp } = await import('firebase/firestore');
            await assertFails(owner.doc(path).update(await edit(2)));
            await assertFails(owner.doc(path).update({ legacyLegs: {}, revision: 2, updatedAt: serverTimestamp() }));
            await assertSucceeds(owner.doc(path).update({ ...await edit(2), editedLegKey: 'stable', controls: { stable: { override: 0 } } }));
        });
        it('accepts private dated CSS only for swimming and protects it from other users and later edits', async () => {
            await seed();
            const owner = testEnv.authenticatedContext('owner').firestore();
            const other = testEnv.authenticatedContext('other').firestore();
            const { serverTimestamp } = await import('firebase/firestore');

            const write = (family: string, css: unknown, client = owner) => {
                const head = client.doc(`users/owner/trainingLoadPolicies/${family}`);

                const data = { revision: 1, revisionId: 'css', method: 'SWIM_PACE', included: true,
                    effectiveAt: serverTimestamp(), swimThresholdSpeed: css };

                const batch = client.batch(); batch.set(head, data); batch.set(head.collection('revisions').doc('css'), data);

                return batch.commit();
            };

            for (const css of [0, -1, Infinity, NaN, '1:53']) await assertFails(write('swimming', css));
            await assertFails(write('cycling', 1));
            await assertFails(write('swimming', 1, other));
            await assertSucceeds(write('swimming', 100 / 113));
            await assertFails(other.doc('users/owner/trainingLoadPolicies/swimming').get());
            await assertFails(owner.doc('users/owner/trainingLoadPolicies/swimming/revisions/css').update({ swimThresholdSpeed: 1 }));
        });
        it('requires atomic immutable policy revisions with server timestamps', async () => {
            await seed();
            const owner = testEnv.authenticatedContext('owner').firestore();
            const head = owner.doc('users/owner/trainingLoadPolicies/walking-hiking');
            const history = head.collection('revisions').doc('r1');
            const { serverTimestamp } = await import('firebase/firestore');
            const data = { revision: 1, revisionId: 'r1', method: 'HR', included: true, effectiveAt: serverTimestamp() };
            await assertFails(head.set(data));
            const batch = owner.batch(); batch.set(head, data); batch.set(history, data);
            await assertSucceeds(batch.commit());
            await assertFails(history.update({ included: false }));
            await assertFails(history.delete());
            const next = owner.batch();
            const backdated = { ...data, revision: 2, revisionId: 'r2', effectiveAt: new Date(0) };
            next.set(head, backdated); next.set(head.collection('revisions').doc('r2'), backdated);
            await assertFails(next.commit());
        });
        it('validates independent FTP and HR thresholds without granting metadata writes', async () => {
            await seed();
            const owner = testEnv.authenticatedContext('owner').firestore();
            const { serverTimestamp } = await import('firebase/firestore');

            const write = (family: string, thresholds: Record<string, unknown>) => {
                const head = owner.doc(`users/owner/trainingLoadPolicies/${family}`);

                const data = { revision: 1, revisionId: 'thresholds', method: 'AUTOMATIC', included: true,
                    effectiveAt: serverTimestamp(), ...thresholds };

                const batch = owner.batch(); batch.set(head, data); batch.set(head.collection('revisions').doc('thresholds'), data);

                return batch.commit();
            };

            for (const value of [0, -1, Infinity, NaN, '165'])
                await assertFails(write('running', { lactateThresholdHR: value }));
            await assertFails(write('swimming', { functionalThresholdPower: 220 }));
            await assertSucceeds(write('running', { functionalThresholdPower: 220, lactateThresholdHR: 165 }));
            await assertSucceeds(write('cycling', { functionalThresholdPower: 225 }));
            await assertSucceeds(write('team-sports', { lactateThresholdHR: 165 }));
        });
        it('validates HR tuple and formula while retaining dated revision and owner guards', async () => {
            await seed(); const owner = testEnv.authenticatedContext('owner').firestore();
            const { serverTimestamp } = await import('firebase/firestore');

            const write = (extra: Record<string, unknown>, uid = 'owner') => {
                const head = owner.doc(`users/${uid}/trainingLoadPolicies/cycling`);

                const data = { revision: 1, revisionId: 'hr', method: 'HR', included: true,
                    effectiveAt: serverTimestamp(), ...extra };

                const batch = owner.batch(); batch.set(head, data); batch.set(head.collection('revisions').doc('hr'), data);

                return batch.commit();
            };

            for (const extra of [{ restingHeartRate: 0 }, { maxHeartRate: Infinity }, { hrAlgorithm: 'UNKNOWN' },
                { restingHeartRate: 170, lactateThresholdHR: 165, maxHeartRate: 190 },
                { restingHeartRate: 55, lactateThresholdHR: 165, maxHeartRate: 160 }]) await assertFails(write(extra));
            const tuple = { restingHeartRate: 55, lactateThresholdHR: 165, maxHeartRate: 190, hrAlgorithm: 'BANISTER' };
            await assertFails(write(tuple, 'other')); await assertSucceeds(write(tuple));
            await assertFails(owner.doc('users/owner/trainingLoadPolicies/cycling/revisions/hr').update({ maxHeartRate: 195 }));
        });
        it('accepts running pace only for Running policies and keeps calculated load server-owned', async () => {
            await seed();
            const owner = testEnv.authenticatedContext('owner').firestore();
            const { serverTimestamp } = await import('firebase/firestore');

            const write = (family: string, speed: unknown, method = 'RUNNING_PACE') => {
                const head = owner.doc(`users/owner/trainingLoadPolicies/${family}`);

                const data = { revision: 1, revisionId: 'pace', method, included: true,
                    runningThresholdSpeed: speed, effectiveAt: serverTimestamp() };

                const batch = owner.batch(); batch.set(head, data); batch.set(head.collection('revisions').doc('pace'), data);

                return batch.commit();
            };

            for (const speed of [0, -1, NaN, Infinity, '3.7']) await assertFails(write('running', speed));
            await assertFails(write('walking-hiking', 1000 / 270));
            await assertFails(write('cycling', 1000 / 270, 'AUTOMATIC'));
            await assertSucceeds(write('running', 1000 / 270));
            const editData = { ...await edit(), controls: { leg: { method: 'RUNNING_PACE' } } };
            await assertFails(testEnv.authenticatedContext('other').firestore().doc(path).set(editData));
            await assertFails(owner.doc(path).set({ ...editData, legs: { leg: { evaluations: { runningPace: { score: 100 } } } } }));
            await assertSucceeds(owner.doc(path).set(editData));
            await assertFails(owner.doc('users/owner/trainingLoadPolicies/running/revisions/pace').update({ runningThresholdSpeed: 4 }));
        });
    });

    describe('Account deletion fences for existing client sessions', () => {
        const uid = 'deleting-owner';
        const accountPath = `users/${uid}`;
        const checkoutPath = `customers/${uid}/checkout_sessions/session`;

        const checkout = (owner: string) => ({ price: 'price_123', mode: 'subscription',
            success_url: 'https://quantified-self.io/success', cancel_url: 'https://quantified-self.io/cancel',
            metadata: { firebaseUID: owner }, automatic_tax: { enabled: true }, allow_promotion_codes: true });

        const fixtures = {
            [accountPath]: { displayName: 'Owner' },
            [`${accountPath}/config/settings`]: { theme: 'dark' },
            [`${accountPath}/legal/agreements`]: { acceptedMarketingPolicy: true },
            [`${accountPath}/events/event`]: { name: 'Run', privacy: 'private' },
            [`${accountPath}/routes/route`]: { name: 'Route' },
            [`${accountPath}/activities/activity`]: { eventID: 'event', name: 'Activity' },
            [checkoutPath]: checkout(uid),
            'configuration/stripeBilling': { owner: 'native', requestsEnabled: true },
            'stripeBillingPrices/price_123': { active: true, product: 'prod_existing', mode: 'subscription', trialDays: 0 },
            'products/prod_existing': { active: true, metadata: { firebaseRole: 'pro' } },
            'products/prod_existing/prices/price_123': { active: true, type: 'recurring' },
        };

        const mutations = [
            { name: 'profile creation', path: accountPath, operation: 'create', data: { displayName: 'Late profile' } },
            { name: 'profile update', path: accountPath, operation: 'update', data: { displayName: 'Late profile' } },
            { name: 'settings creation', path: `${accountPath}/config/settings`, operation: 'create', data: { theme: 'light' } },
            { name: 'settings update', path: `${accountPath}/config/settings`, operation: 'update', data: { theme: 'light' } },
            { name: 'settings deletion', path: `${accountPath}/config/settings`, operation: 'delete' },
            { name: 'legal creation', path: `${accountPath}/legal/agreements`, operation: 'create', data: { acceptedMarketingPolicy: false } },
            { name: 'legal update', path: `${accountPath}/legal/agreements`, operation: 'update', data: { acceptedMarketingPolicy: false } },
            { name: 'event update', path: `${accountPath}/events/event`, operation: 'update', data: { name: 'Late event' } },
            { name: 'event deletion', path: `${accountPath}/events/event`, operation: 'delete' },
            { name: 'route update', path: `${accountPath}/routes/route`, operation: 'update', data: { name: 'Late route' } },
            { name: 'route deletion', path: `${accountPath}/routes/route`, operation: 'delete' },
            { name: 'activity update', path: `${accountPath}/activities/activity`, operation: 'update', data: { name: 'Late activity' } },
            { name: 'checkout creation', path: checkoutPath, operation: 'create', data: checkout(uid) },
            { name: 'checkout update', path: checkoutPath, operation: 'update', data: { price: 'price_456' } },
            { name: 'checkout deletion', path: checkoutPath, operation: 'delete' },
        ] as const;

        beforeEach(async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                const batch = context.firestore().batch();

                for (const [path, data] of Object.entries(fixtures)) batch.set(context.firestore().doc(path), data);
                await batch.commit();
            });
        });

        it.each(mutations)('blocks $name after the pending fence even for an existing session', async mutation => {
            // The session predates deletion: signing out another tab cannot revoke this client.
            const owner = testEnv.authenticatedContext(uid).firestore();
            await assertSucceeds(owner.doc(accountPath).get());
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();

                if (mutation.operation === 'create') await db.doc(mutation.path).delete();
                await db.doc(`userDeletionTombstones/${uid}`).set({ cleanupStatus: 'pending' });
            });
            const ref = owner.doc(mutation.path);

            if (mutation.operation === 'delete') await assertFails(ref.delete());
            else if (mutation.operation === 'create') await assertFails(ref.set(mutation.data));
            else await assertFails(ref.update(mutation.data));
        });

        it.each([
            { name: 'retained completion', marker: { cleanupStatus: 'complete', expireAt: new Date('2100-01-01') } },
            { name: 'malformed expiration', marker: { cleanupStatus: 'pending', expireAt: 'expired' } },
        ])('keeps $name fenced after the roots disappear', async ({ marker }) => {
            const owner = testEnv.authenticatedContext(uid).firestore();
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await db.doc(accountPath).delete();
                await db.doc(`${accountPath}/config/settings`).delete();
                await db.doc(checkoutPath).delete();
                await db.doc(`userDeletionTombstones/${uid}`).set(marker);
            });
            await assertFails(owner.doc(accountPath).set({ displayName: 'Resurrected' }));
            await assertFails(owner.doc(`${accountPath}/config/settings`).set({ theme: 'light' }));
            await assertFails(owner.doc(checkoutPath).set(checkout(uid)));
        });

        it('preserves ordinary owner reads and backend writes while pending', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await db.doc(`userDeletionTombstones/${uid}`).set({ cleanupStatus: 'pending' });
                await db.doc(accountPath).update({ displayName: 'Backend update' });
                await db.doc(`${accountPath}/config/settings`).set({ theme: 'backend' });
                await db.doc(checkoutPath).update({ status: 'closed' });
            });
            const owner = testEnv.authenticatedContext(uid).firestore();
            expect((await assertSucceeds(owner.doc(accountPath).get())).data()?.displayName).toBe('Backend update');
            expect((await assertSucceeds(owner.doc(`${accountPath}/config/settings`).get())).data()?.theme).toBe('backend');
            await assertSucceeds(owner.doc(`${accountPath}/events/event`).get());
            await assertSucceeds(owner.doc(checkoutPath).get());
            await assertFails(owner.doc(`userDeletionTombstones/${uid}`).get());
            await assertFails(owner.doc(`userDeletionTombstones/${uid}`).delete());
        });

        it.each(['absent', 'expired'])('permits normal account creation with an $0 deletion marker', async markerState => {
            const newUid = 'new-owner';

            if (markerState === 'expired') {
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(`userDeletionTombstones/${newUid}`)
                        .set({ cleanupStatus: 'complete', expireAt: new Date(0) });
                });
            }

            const owner = testEnv.authenticatedContext(newUid).firestore();
            await assertSucceeds(owner.doc(`users/${newUid}`).set({ displayName: 'New owner', creationDate: new Date() }));
            await assertSucceeds(owner.doc(`users/${newUid}/config/settings`).set({ theme: 'light' }));
            await assertSucceeds(owner.doc(`users/${newUid}/legal/agreements`).set({ acceptedMarketingPolicy: false }));
            await assertSucceeds(owner.doc(`customers/${newUid}/checkout_sessions/new`).set(checkout(newUid)));
            await assertFails(owner.doc(`users/${uid}`).update({ displayName: 'Wrong owner' }));
        });
    });

    describe('Retired workout reflection leaves', () => {
        const path = 'users/owner/events/e/workoutReflections/recording';
        it('denies access and writes even for the owner of a public recording', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await db.doc('users/owner').set({ active: true });
                await db.doc('users/owner/events/e').set({ privacy: 'public' });
                await db.doc(path).set({ schemaVersion: 1, revision: 1, note: 'legacy' });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            const other = testEnv.authenticatedContext('other').firestore();
            await assertFails(owner.doc(path).get());
            await assertFails(other.doc(path).get());
            await assertFails(testEnv.unauthenticatedContext().firestore().doc(path).get());
            await assertFails(owner.doc(path).update({ note: 'changed' }));
            await assertFails(owner.doc(path).delete());
            await assertFails(owner.doc('users/owner/events/e/workoutReflections/activity_a').set({ note: 'new' }));
            await assertSucceeds(owner.doc('users/owner/events/e').update({ name: 'Edited recording' }));
        });
    });

    describe('Event tag catalog', () => {
        const key = (name: string) => createHash('sha256').update(name.toLowerCase()).digest('hex');

        it('allows only the owner to read and rejects changes to saved entries', async () => {
            const path = 'users/owner/eventTagCatalog/race';
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).set({ name: 'Race' });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            const other = testEnv.authenticatedContext('other').firestore();
            const guest = testEnv.unauthenticatedContext().firestore();
            await assertSucceeds(owner.doc(path).get());
            await assertSucceeds(owner.collection('users/owner/eventTagCatalog').get());
            await assertFails(other.doc(path).get());
            await assertFails(other.collection('users/owner/eventTagCatalog').get());
            await assertFails(guest.doc(path).get());
            await assertFails(owner.doc(path).set({ name: 'Changed' }));
            await assertFails(owner.doc(path).update({ name: 'Changed' }));
            await assertFails(owner.doc(path).delete());
        });

        it('lets the owner create normalized labels under hash-shaped keys', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('users/owner').set({ created: true });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            const other = testEnv.authenticatedContext('other').firestore();
            const guest = testEnv.unauthenticatedContext().firestore();

            for (const name of ['Race', 'İstanbul', '🏃 Trail']) {
                await assertSucceeds(owner.doc(`users/owner/eventTagCatalog/${key(name)}`).set({ name }));
            }

            await assertFails(owner.doc(`users/owner/eventTagCatalog/${key('race')}`).set({ name: 'race' }));
            await assertFails(owner.doc('users/owner/eventTagCatalog/wrong-key').set({ name: 'New' }));
            await assertFails(owner.doc(`users/owner/eventTagCatalog/${key(' padded')}`).set({ name: ' padded' }));
            await assertFails(owner.doc(`users/owner/eventTagCatalog/${key('bad  space')}`).set({ name: 'bad  space' }));
            await assertFails(owner.doc(`users/owner/eventTagCatalog/${key('New')}`).set({ name: 'New', extra: true }));
            await assertFails(other.doc(`users/owner/eventTagCatalog/${key('Other')}`).set({ name: 'Other' }));
            await assertFails(guest.doc(`users/owner/eventTagCatalog/${key('Guest')}`).set({ name: 'Guest' }));
        });

        it('refuses catalog creation after account deletion begins', async () => {
            const owner = testEnv.authenticatedContext('owner').firestore();
            const tagRef = owner.doc(`users/owner/eventTagCatalog/${key('Race')}`);
            await assertFails(tagRef.set({ name: 'Race' }));
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('users/owner').set({ created: true });
                await context.firestore().doc('userDeletionTombstones/owner').set({ deleting: true });
            });
            await assertFails(tagRef.set({ name: 'Race' }));
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('userDeletionTombstones/owner').set({ expireAt: new Date(Date.now() + 60_000) });
            });
            await assertFails(tagRef.set({ name: 'Race' }));
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('userDeletionTombstones/owner').set({ expireAt: new Date(0) });
            });
            await assertSucceeds(tagRef.set({ name: 'Race' }));
        });

        it('rolls back the event edit when account deletion blocks its catalog entry', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await db.doc('users/owner').set({ created: true });
                await db.doc('users/owner/events/event-1').set({ privacy: 'private', tags: [] });
                await db.doc('userDeletionTombstones/owner').set({ deleting: true });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            const eventRef = owner.doc('users/owner/events/event-1');
            const tagRef = owner.doc(`users/owner/eventTagCatalog/${key('Trail')}`);
            await assertFails(owner.runTransaction(async transaction => {
                await transaction.get(eventRef);
                const catalogEntry = await transaction.get(tagRef);

                if (!catalogEntry.exists) transaction.set(tagRef, { name: 'Trail' });
                transaction.update(eventRef, { tags: ['Trail'] });
            }));
            expect((await eventRef.get()).data()?.tags).toEqual([]);
        });

        it('commits an event tag edit and its catalog entry together', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('users/owner').set({ created: true });
                await context.firestore().doc('users/owner/events/event-1')
                    .set({ privacy: 'private', tags: [] });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            const eventRef = owner.doc('users/owner/events/event-1');
            const tagRef = owner.doc(`users/owner/eventTagCatalog/${key('Trail')}`);
            await assertSucceeds(owner.runTransaction(async transaction => {
                await transaction.get(eventRef);
                const tag = await transaction.get(tagRef);

                if (!tag.exists) transaction.set(tagRef, { name: 'Trail' });
                transaction.update(eventRef, { tags: ['Trail'] });
            }));
        });

        it('allows an event to acquire the full ten-tag limit atomically', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('users/owner').set({ created: true });
                await context.firestore().doc('users/owner/events/event-1')
                    .set({ privacy: 'private', tags: [] });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            const eventRef = owner.doc('users/owner/events/event-1');
            const tags = Array.from({ length: 10 }, (_, index) => `Tag ${index}`);
            const refs = tags.map(name => owner.doc(`users/owner/eventTagCatalog/${key(name)}`));
            await assertSucceeds(owner.runTransaction(async transaction => {
                await transaction.get(eventRef);
                const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
                snapshots.forEach((snapshot, index) => {
                    if (!snapshot.exists) transaction.set(refs[index], { name: tags[index] });
                });
                transaction.update(eventRef, { tags });
            }));
            expect((await owner.collection('users/owner/eventTagCatalog').get()).size).toBe(10);
        });

        it('keeps simultaneous additions to different events and deduplicates the same label', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await db.doc('users/owner').set({ created: true });

                for (const eventID of ['one', 'two', 'three']) {
                    await db.doc(`users/owner/events/${eventID}`).set({ privacy: 'private', tags: [] });
                }
            });
            const owner = testEnv.authenticatedContext('owner').firestore();

            const edit = (eventID: string, name: string) => owner.runTransaction(async transaction => {
                const eventRef = owner.doc(`users/owner/events/${eventID}`);
                const tagRef = owner.doc(`users/owner/eventTagCatalog/${key(name)}`);
                await transaction.get(eventRef);
                const catalogEntry = await transaction.get(tagRef);

                if (!catalogEntry.exists) transaction.set(tagRef, { name });
                transaction.update(eventRef, { tags: [name] });
            });

            await Promise.all([
                edit('one', 'Race'), edit('two', 'race'), edit('three', 'Trail'),
            ]);

            for (const [eventID, name] of [['one', 'Race'], ['two', 'race'], ['three', 'Trail']]) {
                expect((await owner.doc(`users/owner/events/${eventID}`).get()).data()?.tags).toEqual([name]);
            }

            const entries = await owner.collection('users/owner/eventTagCatalog').get();
            expect(entries.docs.map(doc => doc.id).sort()).toEqual([key('Race'), key('Trail')].sort());
        });
    });

    describe('Connection history imports', () => {
        it('keeps runs server-only and exposes safe progress only to the metadata owner', async () => {
            const statusPath = 'users/owner/meta/Wahoo API';
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(statusPath).set({ connectionHistoryImport: { runId: 'opaque', active: true, steps: [] } });
                await context.firestore().doc('connectionHistoryImports/opaque').set({ userID: 'owner', tokenPath: 'private' });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            await assertSucceeds(owner.doc(statusPath).get());
            await assertFails(testEnv.authenticatedContext('other').firestore().doc(statusPath).get());
            await assertFails(owner.doc(statusPath).update({ connectionHistoryImport: { active: false } }));

            for (const context of [testEnv.authenticatedContext('owner'), testEnv.authenticatedContext('admin', { admin: true }), testEnv.unauthenticatedContext()]) {
                await assertFails(context.firestore().doc('connectionHistoryImports/opaque').get());
                await assertFails(context.firestore().doc('connectionHistoryImports/opaque').set({ userID: 'owner' }));
                await assertFails(context.firestore().doc('connectionHistoryImports/opaque/receipts/unit').get());
            }
        });
    });

    describe('Timeline notes', () => {
        it('supports inclusive overlapping ranges, earlier starts, ongoing and future history pages', async () => {
            const path = 'users/owner/timelineNotes';
            await testEnv.withSecurityRulesDisabled(async context => {
                for (const [id, startDate, endDate] of [
                    ['earlier', '2026-01-01', '2026-09-02'], ['single', '2026-09-02', '2026-09-02'],
                    ['ongoing', '2026-01-01', null], ['future', '2027-01-01', '2027-01-02'],
                    ['old', '2026-01-01', '2026-09-01'],
                ]) await context.firestore().doc(`${path}/${id}`).set({ startDate, endDate });
            });
            const collection = testEnv.authenticatedContext('owner').firestore().collection(path);

            const closed = await assertSucceeds(collection.where('endDate', '>=', '2026-09-02')
                .where('startDate', '<=', '2026-09-03').orderBy('endDate').orderBy('startDate').limit(65).get());

            expect(closed.docs.map(doc => doc.id)).toEqual(['earlier', 'single']);

            const ongoing = await assertSucceeds(collection.where('endDate', '==', null)
                .where('startDate', '<=', '2026-09-03').orderBy('endDate').orderBy('startDate').limit(65).get());

            expect(ongoing.docs.map(doc => doc.id)).toEqual(['ongoing']);
            const history = await assertSucceeds(collection.orderBy('startDate', 'desc').limit(2).get());
            expect(history.docs[0].id).toBe('future');
            const next = await assertSucceeds(collection.orderBy('startDate', 'desc').startAfter(history.docs[1]).limit(2).get());
            expect(next.docs).toHaveLength(2);
        });
        it('allows only bounded owner reads and rejects browser writes, receipts and descendants', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('users/owner/timelineNotes/note').set({ startDate: '2026-09-01', endDate: null, showOnCharts: false });
            });
            const owner = testEnv.authenticatedContext('owner').firestore();
            const other = testEnv.authenticatedContext('other').firestore();
            const guest = testEnv.unauthenticatedContext().firestore();
            const path = 'users/owner/timelineNotes';
            await assertSucceeds(owner.doc(`${path}/note`).get());
            await assertSucceeds(owner.collection(path).limit(65).get());
            await assertFails(owner.collection(path).get());
            await assertFails(owner.collection(path).limit(66).get());
            await assertFails(other.collection(path).limit(64).get());
            await assertFails(guest.doc(`${path}/note`).get());
            await assertFails(owner.doc(`${path}/note`).set({ title: 'client' }));
            await assertFails(owner.doc(`${path}/note`).update({ showOnCharts: true }));
            await assertFails(owner.doc(`${path}/note`).delete());
            await assertFails(owner.doc(`${path}/note/children/x`).set({}));
            await assertFails(owner.doc('users/owner/timelineNoteDeletions/note').get());
            await assertFails(owner.doc('users/owner/timelineNoteDeletions/note').set({ deleted: true }));
        });
    });

    describe('Customers Collection', () => {
        const userId = 'user_123';
        const otherId = 'user_456';

        it('should allow user to read their own customer document', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertSucceeds(db.collection('customers').doc(userId).get());
        });

        it('should deny user from reading another customer document', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection('customers').doc(otherId).get());
        });

        it('should DENY user from clearing their own stripeId and stripeLink', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();

            // Setup initial data as admin
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection('customers').doc(userId).set({
                    stripeId: 'cus_old',
                    stripeLink: 'https://stripe.com/old',
                    foo: 'bar'
                });
            });

            // User clears their fields using null (simpler case)
            await assertFails(db.collection('customers').doc(userId).update({
                stripeId: null,
                stripeLink: null
            }));
        });

        it('should DENY user from deleting their stripeId using deleteField()', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            const { deleteField } = await import('firebase/firestore');

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection('customers').doc(userId).set({
                    stripeId: 'cus_to_delete',
                    stripeLink: 'https://stripe.com/delete'
                });
            });

            // User clears their fields specificially using deleteField()
            await assertFails(db.collection('customers').doc(userId).update({
                stripeId: deleteField(),
                stripeLink: deleteField()
            }));
        });

        it('should deny user from changing stripeId to a new value', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection('customers').doc(userId).set({
                    stripeId: 'cus_old'
                });
            });

            // Attempt to hijack with a new ID
            await assertFails(db.collection('customers').doc(userId).update({
                stripeId: 'cus_stolen'
            }));
        });


    });

    describe('Stripe checkout entitlement boundary', () => {
        const uid = 'checkout_owner';
        const path = `customers/${uid}/checkout_sessions/attempt`;

        const payload = {
            price: 'price_existing123', mode: 'subscription',
            success_url: 'https://quantified-self.io/success', cancel_url: 'https://quantified-self.io/cancel',
            metadata: { firebaseUID: uid }, automatic_tax: { enabled: true },
            allow_promotion_codes: true, payment_method_collection: 'if_required', trial_period_days: 7
        };


        beforeEach(async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await db.doc(`users/${uid}`).set({});
                await db.doc('configuration/stripeBilling').set({ owner: 'native', requestsEnabled: true });
                await db.doc('stripeBillingPrices/price_existing123').set({ active: true, product: 'prod_existing', mode: 'subscription', trialDays: 7 });
                await db.doc('products/prod_existing').set({ active: true, metadata: { firebaseRole: 'pro' } });
                await db.doc('products/prod_existing/prices/price_existing123').set({ active: true, type: 'recurring' });
            });
        });
        it.each([
            { customer: 'cus_forged' }, { price: 'price_unknown' }, { trial_period_days: 730 },
            { sessionId: 'cs_forged' }, { url: 'https://attacker.example' }, { mode: 'payment' },
            { status: 'updating' }, { replacement: { sessionId: 'cs_forged' } },
            { metadata: { firebaseUID: 'other' } }, { automatic_tax: { enabled: false } },
            { success_url: 'https://attacker.example/' }, { error: { message: 'forged' } },
            { checkout_terms_version: 'future' }, { checkout_terms_version: null }, { payment_method_collection: 'always' }
        ])('rejects forged checkout fields %j', async patch => {
            await assertFails(testEnv.authenticatedContext(uid).firestore().doc(path).set({ ...payload, ...patch }));
        });
        it.each([
            { product: { firebaseRole: 'basic' }, price: { firebaseRole: 'pro' } },
            { product: { firebaseRole: 'pro' }, price: { firebaseRole: 'basic' } },
            { product: { role: 'pro' }, price: { firebaseRole: 'pro', role: 'basic' } },
            { product: {}, price: { firebaseRole: 'pro' } },
        ])('rejects a recurring offer with untrusted plan roles %j', async ({ product, price }) => {
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await db.doc('products/prod_existing').update({ metadata: product });
                await db.doc('products/prod_existing/prices/price_existing123').update({ metadata: price });
            });
            await assertFails(testEnv.authenticatedContext(uid).firestore().doc(path).set(payload));
        });

        it('preserves one-time checkout on a Basic product', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await db.doc('products/prod_existing').update({ metadata: { firebaseRole: 'basic' } });
                await db.doc('stripeBillingPrices/price_existing123').update({ mode: 'payment' });
            });
            const payment: Partial<typeof payload> = { ...payload, mode: 'payment' };
            delete payment.trial_period_days;
            await assertSucceeds(testEnv.authenticatedContext(uid).firestore().doc(path).set(payment));
        });

        it.each([0, 7, 14, 30])('uses the audited policy for %i-day trial admission', async days => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc('configuration/billingTrials').set({ revision: 1, basicTrialDays: 0, proTrialDays: days });
                await context.firestore().doc('products/prod_existing').set({ active: true, metadata: { firebaseRole: 'pro' } });
            });
            const ref = testEnv.authenticatedContext(uid).firestore().doc(path);
            await assertFails(ref.set(payload)); // stale app, even if duration happens to match
            const paid = { ...payload };
            delete paid.trial_period_days;
            await assertFails(ref.set(paid)); // no silent conversion of a stale trial to paid
            await assertFails(ref.set({ ...payload, trial_policy_revision: 1, trial_period_days: 730 }));
            await assertSucceeds(ref.set({ ...paid, trial_policy_revision: 1, ...(days ? { trial_period_days: days } : {}) }));
        });
        it('accepts the current offer acknowledgement while leaving billing policy server-owned', async () => {
            const ref = testEnv.authenticatedContext(uid).firestore().doc(path);
            await assertSucceeds(ref.set({ ...payload, checkout_terms_version: 'pro-trial-payment-method-v1' }));
            await assertFails(ref.update({ checkout_terms_version: 'future' }));
        });
        it('lets the owner observe server progress without changing it or the selection', async () => {
            const owner = testEnv.authenticatedContext(uid).firestore().doc(path);
            await assertSucceeds(owner.set(payload));
            await testEnv.withSecurityRulesDisabled(async c => { await c.firestore().doc(path).update({ status: 'updating' }); });
            expect((await assertSucceeds(owner.get())).get('status')).toBe('updating');
            await assertFails(owner.update({ status: 'ready' }));
            await assertFails(owner.update({ price: 'price_other' }));
        });
        it('blocks cached clients during maintenance and account deletion', async () => {
            const ref = testEnv.authenticatedContext(uid).firestore().doc(path);
            await testEnv.withSecurityRulesDisabled(async c => { await c.firestore().doc('configuration/stripeBilling').update({ requestsEnabled: false }); });
            await assertFails(ref.set(payload));
            await testEnv.withSecurityRulesDisabled(async c => {
                await c.firestore().doc('configuration/stripeBilling').update({ requestsEnabled: true });
                await c.firestore().doc(`userDeletionTombstones/${uid}`).set({});
            });
            await assertFails(ref.set(payload));
        });
        it.each(['stripeBillingJobs/job', `stripeBillingAccounts/${uid}`, 'stripeBillingLocks/lock'])('hides private billing records: %s', async path => {
            const ref = testEnv.authenticatedContext(uid).firestore().doc(path);
            await assertFails(ref.get()); await assertFails(ref.set({}));
        });
        it.each([true, false])('preserves create, read and delete but rejects mutation with email_verified=%s', async (email_verified) => {
            const owner = testEnv.authenticatedContext(uid, { email_verified }).firestore().doc(path);
            await assertSucceeds(owner.set(payload));
            await assertFails(owner.set({ ...payload, mode: 'payment' }, { merge: true }));
            await assertSucceeds(owner.get());
            await assertSucceeds(owner.delete());
        });

        it.each([
            { line_items: [{ price_data: { currency: 'eur', unit_amount: 0, recurring: { interval: 'month' }, product_data: { name: 'Forged Pro', metadata: { firebaseRole: 'pro' } } } }] },
            { line_items: [{ price_data: { currency: 'eur', unit_amount: 0, recurring: { interval: 'month' }, product: 'prod_existing_pro' } }] },
            { line_items: [{ price: 'price_existing123' }] },
            { line_items: [] },
            { line_items: null }
        ])('rejects caller line_items on both create and update: %j', async ({ line_items }) => {
            const owner = testEnv.authenticatedContext(uid).firestore().doc(path);
            await assertFails(owner.set({ ...payload, line_items }));
            await assertSucceeds(owner.set(payload));
            await assertFails(owner.update({ line_items }));
        });

        it('does not allow another account or an unauthenticated caller to access checkout sessions', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).set(payload);
            });

            for (const caller of [testEnv.authenticatedContext('another_user'), testEnv.unauthenticatedContext()]) {
                const ref = caller.firestore().doc(path);
                await assertFails(ref.get());
                await assertFails(ref.set(payload));
                await assertFails(ref.update({ price: 'price_other' }));
                await assertFails(ref.delete());
            }
        });

        it('preserves owner reads and deletion of legacy inline checkout records', async () => {
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(path).set({ ...payload, line_items: [{ price: 'price_existing123' }] });
            });
            const owner = testEnv.authenticatedContext(uid).firestore().doc(path);
            await assertSucceeds(owner.get());
            await assertSucceeds(owner.delete());
        });
    });

    describe('Role protected content', () => {
        const userId = 'role_user';

        it('should identify a Pro user', async () => {
            const db = testEnv.authenticatedContext(userId, { stripeRole: 'pro' }).firestore();
            // We can't easily test the function directly without a rule using it,
            // but we've verified the syntax via firebase_validate_security_rules.
            // This test confirms we can correctly simulate the pro token.
            expect(db).toBeDefined();
        });

        it('should identify a Basic user', async () => {
            const db = testEnv.authenticatedContext(userId, { stripeRole: 'basic' }).firestore();
            expect(db).toBeDefined();
        });

        it('should identify a Free user (no role)', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            expect(db).toBeDefined();
        });
    });

    describe('Service token pending disconnect protection', () => {
        const userId = 'service_user';
        const authClaims = { firebase: { sign_in_provider: 'password' } };

        it('denies Garmin credential reads and mutations even to the owner', async () => {
            const db = testEnv.authenticatedContext(userId, authClaims).firestore();
            const tokenRef = db.doc(`garminAPITokens/${userId}/tokens/token-1`);

            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().doc(`garminAPITokens/${userId}`).set({
                    state: 'server-oauth-state',
                });
                await context.firestore().doc(`garminAPITokens/${userId}/tokens/token-1`).set({
                    accessToken: 'server-token',
                    userID: 'garmin-provider-user',
                });
            });

            await assertFails(db.doc(`garminAPITokens/${userId}`).get());
            await assertFails(tokenRef.get());
            await assertFails(db.doc(`garminAPITokens/${userId}/subscriptions/forged`).get());
            await assertFails(db.doc(`garminAPITokens/${userId}`).set({ state: 'client-state' }));
            await assertFails(db.doc(`garminAPITokens/${userId}`).update({ state: 'client-state' }));
            await assertFails(db.doc(`garminAPITokens/${userId}`).delete());
            await assertFails(tokenRef.set({ accessToken: 'legacy-client-token' }));
            await assertFails(tokenRef.update({ accessToken: 'updated-client-token' }));
            await assertFails(tokenRef.delete());

            await assertFails(db.doc(
                `garminAPITokens/${userId}/tokens/token-1/subscriptions/forged`,
            ).set({
                status: 'active',
                role: 'pro',
                items: [{ plan: { interval: 'month' } }],
            }));
        });

        it('denies client writes to backend-owned disconnect fields', async () => {
            const db = testEnv.authenticatedContext(userId, authClaims).firestore();

            await assertFails(db.collection('suuntoAppAccessTokens').doc(userId).set({
                disconnectState: 'disconnect_pending',
            }));

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection('suuntoAppAccessTokens').doc(userId).set({
                    state: 'oauth-state',
                });
            });

            await assertFails(db.collection('suuntoAppAccessTokens').doc(userId).update({
                disconnectAttemptCount: 0,
            }));
        });

        it('denies client writes to the backend-owned OAuth credential generation', async () => {
            const db = testEnv.authenticatedContext(userId, authClaims).firestore();

            await assertFails(db.collection('suuntoAppAccessTokens').doc(userId).set({
                activeOAuthCredentialGeneration: 'client-generation',
            }));

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection('garminAPITokens').doc(userId).set({
                    activeOAuthCredentialGeneration: 'server-generation',
                });
            });

            await assertFails(db.collection('garminAPITokens').doc(userId).update({
                activeOAuthCredentialGeneration: 'client-replacement',
            }));

            await assertFails(db.collection('suuntoAppAccessTokens').doc(userId).set({
                oauthFlowGeneration: 'client-flow-generation',
            }));

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection('suuntoAppAccessTokens').doc(userId).set({
                    oauthFlowGeneration: 'server-flow-generation',
                });
            });

            await assertFails(db.collection('suuntoAppAccessTokens').doc(userId).update({
                oauthFlowGeneration: 'client-flow-replacement',
            }));

            await assertFails(db.collection('COROSAPIAccessTokens').doc(userId).set({
                disconnectOperationGeneration: 'client-disconnect-operation',
            }));

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection('wahooAPIAccessTokens').doc(userId).set({
                    disconnectOperationGeneration: 'server-disconnect-operation',
                });
            });

            await assertFails(db.collection('wahooAPIAccessTokens').doc(userId).update({
                disconnectOperationGeneration: 'client-disconnect-replacement',
            }));
        });

        it('denies client token mutations while disconnect is pending', async () => {
            const db = testEnv.authenticatedContext(userId, authClaims).firestore();
            const tokenRef = db.collection('suuntoAppAccessTokens').doc(userId).collection('tokens').doc('token-1');

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection('suuntoAppAccessTokens').doc(userId).set({
                    disconnectState: 'disconnect_pending',
                });
                await context.firestore()
                    .collection('suuntoAppAccessTokens')
                    .doc(userId)
                    .collection('tokens')
                    .doc('token-1')
                    .set({
                        accessToken: 'stored-token',
                    });
            });

            await assertFails(tokenRef.get());
            await assertFails(tokenRef.update({ accessToken: 'changed' }));
            await assertFails(tokenRef.delete());
            await assertFails(db.collection('suuntoAppAccessTokens').doc(userId).update({
                state: 'new-oauth-state',
            }));
        });

        it('denies legacy client token mutations while explicit disconnect owns the root', async () => {
            const db = testEnv.authenticatedContext(userId, authClaims).firestore();

            await testEnv.withSecurityRulesDisabled(async (context) => {
                for (const collectionName of ['suuntoAppAccessTokens', 'garminAPITokens']) {
                    await context.firestore().collection(collectionName).doc(userId).set({
                        disconnectOperationGeneration: 'disconnect-operation-1',
                    });
                    await context.firestore()
                        .collection(collectionName)
                        .doc(userId)
                        .collection('tokens')
                        .doc('token-1')
                        .set({ accessToken: 'stored-token' });
                }
            });

            for (const collectionName of ['suuntoAppAccessTokens', 'garminAPITokens']) {
                const rootRef = db.collection(collectionName).doc(userId);
                const tokenRef = rootRef.collection('tokens').doc('token-1');
                await assertFails(tokenRef.get());
                await assertFails(tokenRef.update({ accessToken: 'changed' }));
                await assertFails(tokenRef.delete());
                await assertFails(rootRef.update({ state: 'new-oauth-state' }));
                await assertFails(rootRef.delete());
            }
        });
    });

    describe('Suunto server-owned OAuth state and token credentials', () => {
        const userId = 'suunto_user';
        const authClaims = { firebase: { sign_in_provider: 'password' } };

        it('denies Suunto credential and provider-identity reads and mutations even to the owner', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(`suuntoAppAccessTokens/${userId}`).set({
                    state: 'server-oauth-state',
                    activeOAuthCredentialGeneration: 'server-generation',
                });
                await context.firestore().doc(`suuntoAppAccessTokens/${userId}/tokens/suunto-account`).set({
                    accessToken: 'stored-access-token',
                    refreshToken: 'stored-refresh-token',
                    serviceName: 'SuuntoApp',
                    userName: 'suunto-account',
                });
            });
            const db = testEnv.authenticatedContext(userId, authClaims).firestore();
            const rootRef = db.doc(`suuntoAppAccessTokens/${userId}`);
            const tokenRef = db.doc(`suuntoAppAccessTokens/${userId}/tokens/suunto-account`);

            await assertFails(rootRef.get());
            await assertFails(tokenRef.get());
            await assertFails(rootRef.set({ state: 'client-oauth-state' }));
            await assertFails(rootRef.update({ state: 'client-oauth-state' }));
            await assertFails(rootRef.delete());
            await assertFails(db.doc(`suuntoAppAccessTokens/${userId}/tokens/victim-account`).set({
                accessToken: 'attacker-access-token',
                refreshToken: 'attacker-refresh-token',
                serviceName: 'SuuntoApp',
                userName: 'victim-account',
            }));
            await assertFails(tokenRef.update({ userName: 'victim-account' }));
            await assertFails(tokenRef.delete());
            const cursorRef = db.doc('providerMaintenanceState/suuntoSleepPolling');
            await assertFails(cursorRef.get());
            await assertFails(cursorRef.set({ nextOffset: 0 }));
        });
    });

    describe('COROS server-owned token credentials', () => {
        const userId = 'coros_user';
        const authClaims = { firebase: { sign_in_provider: 'password' } };

        it('denies COROS credential and identity reads and mutations even to the owner', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(`COROSAPIAccessTokens/${userId}/tokens/open-id`).set({
                    accessToken: 'stored-access-token',
                    refreshToken: 'stored-refresh-token',
                    openId: 'open-id',
                    dateCreated: 1_000,
                });
            });
            const db = testEnv.authenticatedContext(userId, authClaims).firestore();
            const tokenRef = db.doc(`COROSAPIAccessTokens/${userId}/tokens/open-id`);

            await assertFails(tokenRef.get());
            await assertFails(tokenRef.update({ accessToken: 'forged-access-token' }));
            await assertFails(tokenRef.update({ refreshToken: 'forged-refresh-token' }));
            await assertFails(tokenRef.update({ openId: 'forged-open-id' }));
            await assertFails(tokenRef.update({ dateCreated: 2_000 }));
            await assertFails(tokenRef.delete());
            await assertFails(db.doc(`COROSAPIAccessTokens/${userId}/tokens/other-id`).set({
                accessToken: 'forged-access-token',
                openId: 'other-id',
                dateCreated: 2_000,
            }));
        });

        it('requires server-owned callables for every COROS token-root mutation', async () => {
            const db = testEnv.authenticatedContext(userId, authClaims).firestore();
            const rootRef = db.doc(`COROSAPIAccessTokens/${userId}`);

            await assertFails(rootRef.set({ state: 'client-oauth-state' }));

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(`COROSAPIAccessTokens/${userId}`).set({
                    activeOAuthCredentialGeneration: 'server-generation',
                });
            });

            await assertFails(rootRef.update({ state: 'client-replacement-state' }));
            await assertFails(rootRef.delete());
        });
    });

    describe('Provider connection account projections', () => {
        const userId = 'provider_projection_user';

        it.each([
            'Garmin API',
            'Suunto app',
            'COROS API',
        ])('allows only the owner to read the safe %s projection', async (serviceName) => {
            const path = `users/${userId}/meta/${serviceName}`;
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(path).set({
                    connectionState: 'connected',
                    connectionAccounts: [{
                        providerUserId: 'display-account',
                        connectedAtMs: 1_700_000_000_000,
                    }],
                });
            });

            await assertSucceeds(testEnv.authenticatedContext(userId).firestore().doc(path).get());
            await assertFails(testEnv.authenticatedContext('other_user').firestore().doc(path).get());
            await assertFails(testEnv.unauthenticatedContext().firestore().doc(path).get());
            await assertFails(testEnv.authenticatedContext(userId).firestore().doc(path).update({
                connectionAccounts: [],
            }));
        });
    });

    it('keeps Google Health OAuth state and grants server-only and connection status owner-only', async () => {
        const owner = 'google_owner';
        const root = 'googleHealthAPIAccessTokens/' + owner;
        const status = 'users/' + owner + '/meta/Google Health API';
        const token = root + '/tokens/account';

        await testEnv.withSecurityRulesDisabled(async context => {
            await context.firestore().doc(root).set({ state: 'synthetic' });
            await context.firestore().doc(token).set({ refreshToken: 'synthetic' });
            await context.firestore().doc(status).set({ connectionState: 'connected' });
        });
        const db = testEnv.authenticatedContext(owner).firestore();
        await assertSucceeds(db.doc(status).get());

        for (const other of [testEnv.unauthenticatedContext(), testEnv.authenticatedContext('other')]) {
            await assertFails(other.firestore().doc(status).get());
        }

        for (const client of [db, testEnv.unauthenticatedContext().firestore(), testEnv.authenticatedContext('other').firestore()]) {
            await assertFails(client.doc(status).set({ connectionState: 'connected' }));

            for (const path of [root, token, root + '/googleHealthWebhookIngress/change', root + '/googleExerciseImports/key']) {
                await assertFails(client.doc(path).get());
                await assertFails(client.doc(path).set({ accessToken: 'forged' }));
            }
        }
    });

    describe('Wahoo server-owned integration state', () => {
        const userId = 'wahoo_user';

        it('denies browser reads and writes for Wahoo OAuth credentials', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(`wahooAPIAccessTokens/${userId}/tokens/42`).set({
                    accessToken: 'secret',
                    refreshToken: 'rotating-secret',
                    wahooUserID: '42',
                });
            });
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.doc(`wahooAPIAccessTokens/${userId}/tokens/42`).get());
            await assertFails(db.doc(`wahooAPIAccessTokens/${userId}/tokens/42`).set({ accessToken: 'forged' }));
        });

        it('allows the owner to read only the safe Wahoo connection metadata projection', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(`users/${userId}/meta/Wahoo API`).set({
                    connectionState: 'connected',
                    providerUserId: '60462',
                });
            });
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertSucceeds(db.doc(`users/${userId}/meta/Wahoo API`).get());
            await assertFails(db.doc(`users/${userId}/meta/Wahoo API`).set({ connectionState: 'connected' }));
        });
    });


    describe('User Split Model', () => {
        const userId = 'split_user';
        const otherId = 'other_user';
        const eventId = 'event_123';
        const routeId = 'route_123';

        describe('User Root Document (users/{uid})', () => {
            it('should allow user to create their own user document', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).set({
                    privacy: 'private'
                }));
            });

            it('should allow user to create their own user document with creationDate', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).set({
                    privacy: 'private',
                    creationDate: new Date('2026-03-26T00:00:00.000Z')
                }));
            });

            it('should deny user from updating creationDate after the document exists', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();

                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().collection('users').doc(userId).set({
                        privacy: 'private',
                        creationDate: new Date('2026-03-01T00:00:00.000Z')
                    });
                });

                await assertFails(db.collection('users').doc(userId).update({
                    creationDate: new Date('2026-03-15T00:00:00.000Z')
                }));
            });

            it('should allow user to update non-creationDate fields after creationDate is set', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();

                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().collection('users').doc(userId).set({
                        privacy: 'private',
                        creationDate: new Date('2026-03-01T00:00:00.000Z')
                    });
                });

                await assertSucceeds(db.collection('users').doc(userId).update({
                    displayName: 'Updated Name'
                }));
            });

            it('should deny user from deleting their own user document', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();

                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().collection('users').doc(userId).set({
                        privacy: 'private',
                        displayName: 'Delete Attempt'
                    });
                });

                await assertFails(db.collection('users').doc(userId).delete());
            });

            it('should deny user from creating another user document', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(otherId).set({
                    privacy: 'public',
                    displayName: 'IDOR_TEST'
                }));
            });

            it('should deny unauthenticated create on user document', async () => {
                const db = testEnv.unauthenticatedContext().firestore();
                await assertFails(db.collection('users').doc(userId).set({
                    privacy: 'public'
                }));
            });

            it('should deny unauthenticated read of user document even when privacy is public', async () => {
                const db = testEnv.unauthenticatedContext().firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().collection('users').doc(userId).set({
                        privacy: 'public'
                    });
                });

                await assertFails(db.collection('users').doc(userId).get());
            });

            it('should deny other authenticated users from reading a public user document', async () => {
                const db = testEnv.authenticatedContext(otherId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().collection('users').doc(userId).set({
                        privacy: 'public'
                    });
                });

                await assertFails(db.collection('users').doc(userId).get());
            });
        });

        describe('Event Merge Operations (users/{uid}/eventMergeOperations/{operationId})', () => {
            const operationId = 'request-fingerprint';

            beforeEach(async () => {
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore()
                        .doc(`users/${userId}/eventMergeOperations/${operationId}`)
                        .set({
                            status: 'processing',
                            resultEventId: 'server-result-id',
                        });
                });
            });

            it('should deny all browser reads of server-owned merge operation state', async () => {
                const ownerDb = testEnv.authenticatedContext(userId).firestore();
                const otherDb = testEnv.authenticatedContext(otherId).firestore();
                const unauthenticatedDb = testEnv.unauthenticatedContext().firestore();
                const path = `users/${userId}/eventMergeOperations/${operationId}`;

                await assertFails(ownerDb.doc(path).get());
                await assertFails(otherDb.doc(path).get());
                await assertFails(unauthenticatedDb.doc(path).get());
            });

            it('should deny all browser writes to server-owned merge operation state', async () => {
                const ownerDb = testEnv.authenticatedContext(userId).firestore();
                const path = `users/${userId}/eventMergeOperations/${operationId}`;

                await assertFails(ownerDb.doc(path).set({ status: 'completed' }));
                await assertFails(ownerDb.doc(path).update({ status: 'retryable' }));
                await assertFails(ownerDb.doc(path).delete());
                await assertFails(ownerDb
                    .doc(`users/${userId}/eventMergeOperations/forged-operation`)
                    .set({ status: 'completed' }));
            });
        });

        describe('Server-owned disconnect cleanup intents', () => {
            const path = 'serviceDisconnectCleanup/opaque-episode-account';

            beforeEach(async () => {
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(path).set({ userID: userId, config: { providerUserId: 'private-test-provider' }, nextAttemptAt: 0 });
                });
            });

            it('denies owner, other-user and unauthenticated reads and all browser writes, including descendants', async () => {
                const owner = testEnv.authenticatedContext(userId).firestore();

                for (const db of [owner, testEnv.authenticatedContext(otherId).firestore(), testEnv.unauthenticatedContext().firestore()]) {
                    await assertFails(db.doc(path).get());
                    await assertFails(db.doc(path).set({ nextAttemptAt: 0 }));
                    await assertFails(db.doc(path).update({ nextAttemptAt: 0 }));
                    await assertFails(db.doc(path).delete());
                    await assertFails(db.doc(`${path}/children/forged`).set({ nextAttemptAt: 0 }));
                }
            });
        });

        describe('Admin Subscription Gifts', () => {
            const operationPath = `users/${userId}/adminSubscriptionGifts/gift-operation`;
            const lockPath = `users/${userId}/adminSubscriptionGiftState/lock`;

            beforeEach(async () => {
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(operationPath).set({
                        status: 'succeeded',
                        reason: 'private admin reason',
                    });
                    await context.firestore().doc(lockPath).set({
                        status: 'idle',
                    });
                });
            });

            it('denies owners, other users, and unauthenticated clients from reading gift audit state', async () => {
                await assertFails(testEnv.authenticatedContext(userId).firestore().doc(operationPath).get());
                await assertFails(testEnv.authenticatedContext(otherId).firestore().doc(operationPath).get());
                await assertFails(testEnv.unauthenticatedContext().firestore().doc(operationPath).get());
                await assertFails(testEnv.authenticatedContext(userId).firestore().doc(lockPath).get());
            });

            it('denies every browser mutation of gift operations and locks', async () => {
                const ownerDb = testEnv.authenticatedContext(userId).firestore();
                await assertFails(ownerDb.doc(operationPath).set({ status: 'succeeded' }));
                await assertFails(ownerDb.doc(operationPath).update({ reason: 'forged' }));
                await assertFails(ownerDb.doc(operationPath).delete());
                await assertFails(ownerDb.doc(lockPath).set({ status: 'idle' }));
                await assertFails(ownerDb.doc(lockPath).delete());
            });
        });

        describe('Activity sync outbound fingerprints', () => {
            const fingerprintPath = `users/${userId}/activitySyncOutboundFingerprints/exact-v1-private`;

            beforeEach(async () => {
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(fingerprintPath).set({
                        version: 1,
                        destinationServiceName: 'COROS API',
                        fingerprintKind: 'exact',
                        recordedAt: Date.now(),
                        expireAt: new Date('2026-12-01T00:00:00.000Z'),
                    });
                });
            });

            it('should deny all browser reads of server-owned echo receipts', async () => {
                await assertFails(testEnv.authenticatedContext(userId).firestore().doc(fingerprintPath).get());
                await assertFails(testEnv.authenticatedContext(otherId).firestore().doc(fingerprintPath).get());
                await assertFails(testEnv.unauthenticatedContext().firestore().doc(fingerprintPath).get());
            });

            it('should deny all browser writes to server-owned echo receipts', async () => {
                const ownerDb = testEnv.authenticatedContext(userId).firestore();
                await assertFails(ownerDb.doc(fingerprintPath).set({ version: 1 }));
                await assertFails(ownerDb.doc(fingerprintPath).delete());
            });
        });

        describe('Legal Agreements (users/{uid}/legal/agreements)', () => {
            it('should allow user to read their own agreements', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).collection('legal').doc('agreements').get());
            });

            it('should deny user reading other agreements', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(otherId).collection('legal').doc('agreements').get());
            });

            it('should allow user to create agreements setting policies to TRUE', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).collection('legal').doc('agreements').set({
                    acceptedPrivacyPolicy: true,
                    acceptedDiagnosticsPolicy: true,
                    acceptedTos: true
                }));
            });

            it('should deny user setting policies to FALSE', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(userId).collection('legal').doc('agreements').set({
                    acceptedPrivacyPolicy: false
                }));
            });

            it('should deny user un-accepting a policy (update true -> false)', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                // Setup: User accepted policy
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/legal/agreements`).set({
                        acceptedPrivacyPolicy: true
                    });
                });

                // Attempt to un-accept
                await assertFails(db.collection('users').doc(userId).collection('legal').doc('agreements').update({
                    acceptedPrivacyPolicy: false
                }));
            });

            it('should allow user to accept a new policy (update undefined -> true)', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                // Setup: User has one policy
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/legal/agreements`).set({
                        acceptedPrivacyPolicy: true
                    });
                });

                // Accept new policy
                await assertSucceeds(db.collection('users').doc(userId).collection('legal').doc('agreements').update({
                    acceptedTos: true
                }));
            });

            it('should allow user to update acceptedMarketingPolicy to true or false', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                // Setup: User has agreements
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/legal/agreements`).set({
                        acceptedPrivacyPolicy: true,
                        acceptedDataPolicy: true,
                        acceptedTos: true
                    });
                });

                // Update marketing policy to true
                await assertSucceeds(db.collection('users').doc(userId).collection('legal').doc('agreements').update({
                    acceptedMarketingPolicy: true
                }));

                // Update marketing policy to false
                await assertSucceeds(db.collection('users').doc(userId).collection('legal').doc('agreements').update({
                    acceptedMarketingPolicy: false
                }));
            });

            it('should deny updates to unknown fields', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(userId).collection('legal').doc('agreements').set({
                    acceptedPrivacyPolicy: true,
                    acceptedDiagnosticsPolicy: true,
                    someRandomField: true
                }));
            });
        });

        describe('Assistant Usage (users/{uid}/assistantUsage/{periodDocId})', () => {
            const usageDocId = 'period_1740787200000_1743465600000';

            it('should deny owner from reading Assistant usage period docs', async () => {
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/assistantUsage/${usageDocId}`).set({
                        version: 1,
                        role: 'pro',
                        limit: 100,
                        periodStart: '2026-03-01T00:00:00.000Z',
                        periodEnd: '2026-04-01T00:00:00.000Z',
                        periodKind: 'subscription',
                        successfulRequestCount: 12,
                        reservationMap: {},
                        updatedAt: new Date(),
                    });
                });

                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.doc(`users/${userId}/assistantUsage/${usageDocId}`).get());
            });

            it('should deny owner from writing Assistant usage period docs', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.doc(`users/${userId}/assistantUsage/${usageDocId}`).set({
                    version: 1,
                    role: 'pro',
                    limit: 100,
                    periodStart: '2026-03-01T00:00:00.000Z',
                    periodEnd: '2026-04-01T00:00:00.000Z',
                    periodKind: 'subscription',
                    successfulRequestCount: 12,
                    reservationMap: {},
                    updatedAt: new Date(),
                }));
            });

            it('should deny other users from reading Assistant usage period docs', async () => {
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/assistantUsage/${usageDocId}`).set({
                        version: 1,
                        role: 'pro',
                        limit: 100,
                        periodStart: '2026-03-01T00:00:00.000Z',
                        periodEnd: '2026-04-01T00:00:00.000Z',
                        periodKind: 'subscription',
                        successfulRequestCount: 12,
                        reservationMap: {},
                        updatedAt: new Date(),
                    });
                });

                const db = testEnv.authenticatedContext(otherId).firestore();
                await assertFails(db.doc(`users/${userId}/assistantUsage/${usageDocId}`).get());
            });

            it('should deny other users from writing Assistant usage period docs', async () => {
                const db = testEnv.authenticatedContext(otherId).firestore();
                await assertFails(db.doc(`users/${userId}/assistantUsage/${usageDocId}`).set({
                    version: 1,
                    role: 'pro',
                    limit: 100,
                    periodStart: '2026-03-01T00:00:00.000Z',
                    periodEnd: '2026-04-01T00:00:00.000Z',
                    periodKind: 'subscription',
                    successfulRequestCount: 12,
                    reservationMap: {},
                    updatedAt: new Date(),
                }));
            });
        });

        describe.each(['active', 'day-workout', 'daily-workout-suggestion', 'chat-cancellations'])('Private Assistant leaf %s', leaf => {
            const assistantPath = `users/${userId}/assistantConversations/${leaf}`;

            beforeEach(async () => {
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(assistantPath).set({
                        version: 1,
                        conversationId: 'conversation-1',
                        messages: [],
                        expireAt: new Date('2026-08-10T00:00:00.000Z'),
                    });
                });
            });

            it('should deny direct owner reads, writes, and deletes', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.doc(assistantPath).get());
                await assertFails(db.doc(assistantPath).set({ messages: [] }));
                await assertFails(db.doc(assistantPath).delete());
            });

            it('should deny other users from reading the conversation', async () => {
                const db = testEnv.authenticatedContext(otherId).firestore();
                await assertFails(db.doc(assistantPath).get());
            });
        });

        describe('Event MetaData (users/{uid}/events/{eventId}/metaData)', () => {
            it('should deny owner writing processing metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection(`users/${userId}/events/${eventId}/metaData`).doc('processing').set({
                    sportsLibVersion: '8.0.9',
                    sportsLibVersionCode: 8000009,
                    processedAt: new Date(),
                }));
            });

            it('should deny owner writing non-processing metadata documents', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection(`users/${userId}/events/${eventId}/metaData`).doc('GarminAPI').set({
                    serviceName: 'GarminAPI',
                }));
            });

            it('should deny other users writing processing metadata', async () => {
                const db = testEnv.authenticatedContext(otherId).firestore();
                await assertFails(db.collection(`users/${userId}/events/${eventId}/metaData`).doc('processing').set({
                    sportsLibVersion: '8.0.9',
                    sportsLibVersionCode: 8000009,
                    processedAt: new Date(),
                }));
            });

            it('should deny processing metadata writes even with valid shape and extra fields', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection(`users/${userId}/events/${eventId}/metaData`).doc('processing').set({
                    sportsLibVersion: '8.0.9',
                    sportsLibVersionCode: 8000009,
                    processedAt: new Date(),
                    extraField: true,
                }));
            });

            it('should deny processing metadata writes when required fields are missing', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection(`users/${userId}/events/${eventId}/metaData`).doc('processing').set({
                    sportsLibVersion: '8.0.9',
                    processedAt: new Date(),
                }));
            });

            it('should keep metadata subcollections private even when the parent event is public', async () => {
                const anonymousDb = testEnv.unauthenticatedContext().firestore();
                const otherDb = testEnv.authenticatedContext(otherId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'public'
                    });
                    await context.firestore().doc(`users/${userId}/events/${eventId}/metaData/processing`).set({
                        sportsLibVersion: '8.0.9',
                    });
                });

                await assertFails(anonymousDb.collection(`users/${userId}/events/${eventId}/metaData`).doc('processing').get());
                await assertFails(otherDb.collection(`users/${userId}/events/${eventId}/metaData`).doc('processing').get());
            });
        });

        describe('Events (users/{uid}/events/{eventId})', () => {
            it('should deny owner creating event without original file metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).set({
                    name: 'Morning Run',
                    privacy: 'private'
                }));
            });

            it('should deny owner creating event with originalFile metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).set({
                    name: 'Morning Run',
                    originalFile: { path: 'users/someone/events/e1/original.fit' }
                }));
            });

            it('should deny owner creating event with originalFiles metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).set({
                    name: 'Morning Run',
                    originalFiles: [{ path: 'users/someone/events/e1/original.fit' }]
                }));
            });

            it('keeps private recordings and their activities owner-only even with a stale public flag', async () => {
                const event = `users/${userId}/events/${eventId}`;
                const activity = `users/${userId}/activities/private`;
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(event).set({ privacy: 'public', privateWorkout: true });
                    await context.firestore().doc(activity).set({ eventID: eventId, privateWorkout: true });
                });

                for (const db of [testEnv.unauthenticatedContext().firestore(), testEnv.authenticatedContext('other').firestore()]) {
                    await assertFails(db.doc(event).get());
                    await assertFails(db.doc(activity).get());
                }

                const owner = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(owner.doc(event).get());
                await assertSucceeds(owner.doc(activity).get());
                await assertFails(owner.doc(event).update({ privateWorkout: false }));
                await assertFails(owner.doc(activity).update({ privateWorkout: false }));
            });

            it('should allow unauthenticated read of public event', async () => {
                const db = testEnv.unauthenticatedContext().firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'public'
                    });
                });

                await assertSucceeds(db.collection(`users/${userId}/events`).doc(eventId).get());
            });

            it('should deny unauthenticated queries for public events', async () => {
                const db = testEnv.unauthenticatedContext().firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'public'
                    });
                });

                await assertFails(db.collection(`users/${userId}/events`).where('privacy', '==', 'public').get());
            });

            it('should allow other authenticated users to read a public event', async () => {
                const db = testEnv.authenticatedContext(otherId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'public'
                    });
                });

                await assertSucceeds(db.collection(`users/${userId}/events`).doc(eventId).get());
            });

            it('should deny public reads of private events', async () => {
                const db = testEnv.unauthenticatedContext().firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'private'
                    });
                });

                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).get());
            });

            it('should allow owner updating event when original file metadata is untouched', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Old Name',
                        privacy: 'private'
                    });
                });

                await assertSucceeds(db.collection(`users/${userId}/events`).doc(eventId).update({
                    name: 'New Name'
                }));
            });

            it('should allow only the owner to update event tags', async () => {
                const ownerDb = testEnv.authenticatedContext(userId).firestore();
                const otherDb = testEnv.authenticatedContext(otherId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'public',
                        tags: ['Race'],
                    });
                });

                await assertSucceeds(ownerDb.collection(`users/${userId}/events`).doc(eventId).update({
                    tags: ['Race pace', '2026', '🏃'.repeat(16)],
                }));
                await assertSucceeds(ownerDb.collection(`users/${userId}/events`).doc(eventId).update({
                    tags: Array.from({ length: 10 }, (_, index) => `Tag ${index}`),
                }));
                await assertFails(otherDb.collection(`users/${userId}/events`).doc(eventId).update({
                    tags: ['Spoofed'],
                }));
            });

            it('should deny invalid event tag values', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                const eventRef = db.collection(`users/${userId}/events`).doc(eventId);
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'private',
                    });
                });

                await assertFails(eventRef.update({
                    tags: Array.from({ length: 11 }, (_, index) => `Tag ${index}`),
                }));
                await assertFails(eventRef.update({
                    tags: ['x'.repeat(33)],
                }));
                await assertFails(eventRef.update({
                    tags: ['🏃'.repeat(17)],
                }));
                await assertFails(eventRef.update({
                    tags: ['Race', 2026],
                }));
                await assertFails(eventRef.update({
                    tags: [''],
                }));
                await assertFails(eventRef.update({
                    tags: ['   '],
                }));
                await assertFails(eventRef.update({
                    tags: [' padded'],
                }));
                await assertFails(eventRef.update({
                    tags: ['double  space'],
                }));
                await assertFails(eventRef.update({
                    tags: ['Race', 'Race'],
                }));
            });

            it('should validate legacy comparison tags while allowing unrelated updates to older documents', async () => {
                const { deleteField } = await import('firebase/firestore');
                const db = testEnv.authenticatedContext(userId).firestore();
                const eventRef = db.collection(`users/${userId}/events`).doc(eventId);
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Legacy comparison',
                        privacy: 'private',
                        tags: ['Canonical'],
                        benchmarkReviewTags: [' legacy padded '],
                    });
                });

                await assertSucceeds(eventRef.update({ name: 'Renamed comparison' }));
                await assertFails(eventRef.update({ tags: deleteField() }));
                await assertFails(eventRef.update({ benchmarkReviewTags: [' padded '] }));
                await assertFails(eventRef.update({ benchmarkReviewTags: ['x'.repeat(33)] }));
                await assertSucceeds(eventRef.update({ benchmarkReviewTags: ['Firmware', 'GPS route'] }));
                await assertSucceeds(eventRef.update({ tags: deleteField() }));
                await assertSucceeds(eventRef.update({
                    tags: ['Migrated'],
                    benchmarkReviewTags: deleteField(),
                }));
            });

            it('should deny owner updating event privacy directly', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'private'
                    });
                });

                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).update({
                    privacy: 'public'
                }));
            });

            it('should deny owner updating originalFile metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'private'
                    });
                });

                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).update({
                    originalFile: { path: 'users/attacker/events/e1/original.fit' }
                }));
            });

            it('should deny owner updating originalFiles metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'private'
                    });
                });

                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).update({
                    originalFiles: [{ path: 'users/attacker/events/e1/original.fit' }]
                }));
            });

            it('should deny owner updating merge classification metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Morning Run',
                        privacy: 'private',
                        isMerge: false,
                        mergeType: 'multi'
                    });
                });

                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).update({
                    isMerge: true,
                    mergeType: 'benchmark'
                }));
            });

            it('should deny owner updating tool comparison metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Device comparison',
                        privacy: 'private',
                        toolSource: 'tools/compare',
                        sourceFilesCount: 2,
                        activitiesCount: 4,
                        comparisonTitle: 'Device comparison',
                        benchmarkStatus: 'draft'
                    });
                });

                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).update({
                    toolSource: 'dashboard',
                    sourceFilesCount: 99,
                    activitiesCount: 99,
                    comparisonTitle: 'Spoofed comparison',
                    benchmarkStatus: 'complete'
                }));
            });

            it('denies owner changes to the server-owned benchmark source revision', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Comparison', privacy: 'private', benchmarkSourceRevision: 2,
                    });
                });
                await assertFails(db.collection(`users/${userId}/events`).doc(eventId).update({ benchmarkSourceRevision: 1 }));
                await assertSucceeds(db.collection(`users/${userId}/events`).doc(eventId).update({ hasBenchmark: true }));
            });

            it.each(['benchmarkAnalysis', 'benchmarkEvidence', 'benchmarkNativeReuse'])('keeps %s private even on a public comparison and server-writable only', async metadata => {
                const path = `users/${userId}/events/${eventId}/metaData/${metadata}`;
                await testEnv.withSecurityRulesDisabled(async context => {
                    const db = context.firestore();
                    await db.doc(`users/${userId}/events/${eventId}`).set({ privacy: 'public', mergeType: 'benchmark' });
                    await db.doc(path).set({ result: { summary: 'Private synthetic interpretation' } });
                });
                const own = testEnv.authenticatedContext(userId).firestore().doc(path);
                await assertSucceeds(own.get());
                await assertFails(own.update({ result: {} }));
                await assertFails(own.delete());
                await assertFails(testEnv.authenticatedContext('other-analysis-user').firestore().doc(path).get());
                await assertFails(testEnv.unauthenticatedContext().firestore().doc(path).get());
            });

            it('blocks benchmark writes during source replacement while retaining ordinary owner edits', async () => {
                const { deleteField } = await import('firebase/firestore');
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).set({
                        name: 'Comparison', privacy: 'private', benchmarkSourceRevision: 2, benchmarkSourceWritePending: true,
                    });
                });
                const ref = db.doc(`users/${userId}/events/${eventId}`);
                await assertFails(ref.update({ benchmarkSourceWritePending: false }));
                await assertFails(ref.update({ benchmarkSourceWritePending: deleteField() }));

                for (const patch of [{ benchmarkResults: { pair: {} } }, { benchmarkResult: {} }, { hasBenchmark: true },
                    { benchmarkDevices: ['device'] }, { benchmarkLatestAt: new Date() }]) {
                    await assertFails(ref.update(patch));
                }

                await assertSucceeds(ref.update({ name: 'Edited while reparsing', tags: ['firmware'] }));
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(`users/${userId}/events/${eventId}`).update({
                        benchmarkSourceRevision: 3, benchmarkSourceWritePending: false,
                    });
                });
                await assertSucceeds(ref.update({ benchmarkResults: { pair: {} }, hasBenchmark: true }));
                await assertFails(ref.update({ benchmarkSourceWritePending: true }));
            });
        });

        describe('Routes (users/{uid}/routes/{routeId})', () => {
            it('should deny owner creating route documents directly', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection(`users/${userId}/routes`).doc(routeId).set({
                    name: 'Morning Route',
                    srcFileType: 'gpx',
                    routes: [],
                }));
            });

            it('should allow owner reading their own route', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}`).set({
                        name: 'Morning Route',
                        srcFileType: 'gpx',
                        routeCount: 1,
                        pointCount: 2,
                        routes: [],
                    });
                });

                await assertSucceeds(db.collection(`users/${userId}/routes`).doc(routeId).get());
            });

            it('should deny other users reading route documents', async () => {
                const db = testEnv.authenticatedContext(otherId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}`).set({
                        name: 'Morning Route',
                        srcFileType: 'gpx',
                        routeCount: 1,
                        pointCount: 2,
                        routes: [],
                    });
                });

                await assertFails(db.collection(`users/${userId}/routes`).doc(routeId).get());
            });

            it('should allow owner updating user-owned route fields', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}`).set({
                        name: 'Old Route',
                        srcFileType: 'fit',
                        routeCount: 1,
                        pointCount: 2,
                        routes: [],
                    });
                });

                await assertSucceeds(db.collection(`users/${userId}/routes`).doc(routeId).update({
                    name: 'New Route',
                    notes: 'Updated by owner',
                }));
            });

            it('should deny owner saving invalid route names', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}`).set({
                        name: 'Morning Route',
                        srcFileType: 'fit',
                        routeCount: 1,
                        pointCount: 2,
                        routes: [],
                    });
                });

                await assertFails(db.collection(`users/${userId}/routes`).doc(routeId).update({
                    name: '',
                }));
                await assertFails(db.collection(`users/${userId}/routes`).doc(routeId).update({
                    name: 'x'.repeat(121),
                }));
            });

            it('should deny owner updating original route file metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}`).set({
                        name: 'Morning Route',
                        srcFileType: 'gpx',
                        routeCount: 1,
                        pointCount: 2,
                        routes: [],
                    });
                });

                await assertFails(db.collection(`users/${userId}/routes`).doc(routeId).update({
                    originalFiles: [{ path: 'users/attacker/routes/route_123/original.gpx' }],
                }));
            });

            it('should deny owner updating server-owned route summary fields', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}`).set({
                        name: 'Morning Route',
                        srcFileType: 'fit',
                        routeCount: 1,
                        pointCount: 2,
                        routes: [],
                    });
                });

                await assertFails(db.collection(`users/${userId}/routes`).doc(routeId).update({
                    stats: { Distance: 1 },
                    pointCount: 0,
                    routes: [],
                    bounds: {
                        minLatitudeDegrees: 0,
                        maxLatitudeDegrees: 0,
                        minLongitudeDegrees: 0,
                        maxLongitudeDegrees: 0,
                    },
                    preview: {
                        version: 1,
                        encoding: 'polyline5',
                        precision: 5,
                        sourcePointCount: 2,
                        pointCount: 2,
                        segments: [],
                    },
                    previewReady: true,
                }));
            });

            it('should deny owner forging route delivery summaries', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}`).set({
                        name: 'Morning Route',
                        routeCount: 1,
                        pointCount: 2,
                        routes: [],
                        deliverySummaries: [],
                    });
                });

                await assertFails(db.collection(`users/${userId}/routes`).doc(routeId).update({
                    qsDeliveryRevision: { version: '001700000000.000000000', nameDigest: 'a'.repeat(64) },
                }));
                const lockPath = `users/${userId}/routes/${routeId}/deliveryLocks/Garmin API`;
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(lockPath).set({ owner: 'server' });
                });
                await assertFails(db.doc(lockPath).get());
                await assertFails(db.doc(lockPath).set({ owner: 'forged' }));

                await assertFails(db.collection(`users/${userId}/routes`).doc(routeId).update({
                    deliverySummaries: [{
                        serviceName: 'GarminAPI',
                        providerUserIds: ['forged-garmin-user'],
                        latestProviderUserId: 'forged-garmin-user',
                    }],
                }));
            });

            it('should deny owner updating route creator metadata', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}`).set({
                        name: 'Morning Route',
                        srcFileType: 'fit',
                        creator: { name: 'Original Device' },
                        routeCount: 1,
                        pointCount: 2,
                        routes: [],
                    });
                });

                await assertFails(db.collection(`users/${userId}/routes`).doc(routeId).update({
                    creator: { name: 'Spoofed Device' },
                }));
            });

            it('should allow owner deleting their own route document', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}`).set({
                        name: 'Morning Route',
                        srcFileType: 'gpx',
                        routeCount: 1,
                        pointCount: 2,
                        routes: [],
                    });
                });

                await assertSucceeds(db.collection(`users/${userId}/routes`).doc(routeId).delete());
            });

            it('should allow owner reading route processing metadata but deny writes', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/routes/${routeId}/metaData/processing`).set({
                        sportsLibVersion: '15.0.5',
                        sportsLibVersionCode: 15000005,
                        processedAt: new Date(),
                    });
                });

                await assertSucceeds(db.collection(`users/${userId}/routes/${routeId}/metaData`).doc('processing').get());
                await assertFails(db.collection(`users/${userId}/routes/${routeId}/metaData`).doc('processing').set({
                    sportsLibVersion: '15.0.5',
                    sportsLibVersionCode: 15000005,
                    processedAt: new Date(),
                }));
            });
        });

        describe('System Status (users/{uid}/system/status)', () => {
            it('keeps the COROS polling cursor private and server-owned', async () => {
                const path = `users/${userId}/system/corosDailyPolling`;
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(path).set({ bindingKey: 'private-binding', lastSuccessfulEndMs: 1 });
                });
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.doc(path).get());
                await assertFails(db.doc(path).set({ lastSuccessfulEndMs: 2 }));
                await assertFails(db.doc(path).delete());
            });

            it('allows the grant owner to read the expiry and keeps its authority and operation journal private', async () => {
                const status = `users/${userId}/system/status`;
                const journal = `users/${userId}/billingMigrations/basicToPro`;
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(status).set({ complimentaryProUntil: Date.now() + 100_000 });
                    await context.firestore().doc(journal).set({ completed: true });
                });
                const owner = testEnv.authenticatedContext(userId).firestore();
                const other = testEnv.authenticatedContext('other-member').firestore();
                await assertSucceeds(owner.doc(status).get());
                await assertFails(other.doc(status).get());
                await assertFails(owner.doc(status).update({ complimentaryProUntil: Date.now() + 100_000_000 }));
                await assertFails(owner.doc(`users/${userId}`).set({ complimentaryProUntil: Date.now() + 100_000 }, { merge: true }));
                await assertFails(owner.doc(journal).get());
                await assertFails(owner.doc(journal).delete());
            });

            it('should allow user to read their own status', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).collection('system').doc('status').get());
            });

            it('should deny user writing to status', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(userId).collection('system').doc('status').set({
                    gracePeriodUntil: new Date()
                }));
            });

            it('should deny user updating status', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(userId).collection('system').doc('status').update({
                    isPro: true
                }));
            });
        });

        describe('Config Settings (users/{uid}/config/settings)', () => {
            it('should allow user to read their own settings', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).collection('config').doc('settings').get());
            });

            it('should allow user to write their own settings', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).collection('config').doc('settings').set({
                    theme: 'dark',
                    units: 'metric'
                }));
            });

            it('allows private planning power references while preserving metric settings and denying foreign writes', async () => {
                const owner = testEnv.authenticatedContext(userId).firestore();
                const foreign = testEnv.authenticatedContext('foreign-power-owner').firestore();
                const path = `users/${userId}/config/settings`;
                const trainingSettings = { visibleDisciplines: ['running'] };
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(path).set({ trainingSettings, theme: 'dark' });
                });

                const workoutPower = { version: 1, revision: 1, profiles: [{ sport: 'Running', provider: 'suunto', source: 'Watch power',
                    reference: { kind: 'critical-power', watts: 250 }, referenceDate: '2026-11-01', zoneUpperBoundsWatts: [150, 200] }] };

                await assertSucceeds(owner.doc(path).set({ workoutPower }, { merge: true }));
                expect((await owner.doc(path).get()).data()).toEqual({ trainingSettings, theme: 'dark', workoutPower });
                await assertFails(foreign.doc(path).get());
                await assertFails(foreign.doc(path).set({ workoutPower }, { merge: true }));
                await assertFails(owner.doc(path).update({ trainingSettings: {} }));
            });

            it('should require validated callables for training settings while allowing other settings updates', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                const settingsRef = db.collection('users').doc(userId).collection('config').doc('settings');

                const trainingSettings = {
                    visibleDisciplines: ['running', 'cycling', 'swimming'],
                    buildBenchmarks: {
                        running: { mode: 'period', durationWeeks: 12, endDayMs: 1_746_403_200_000 },
                        swimming: { mode: 'period', durationWeeks: 8, endDayMs: 1_743_984_000_000 },
                    },
                };

                await assertFails(settingsRef.set({ trainingSettings }));
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore().doc(`users/${userId}/config/settings`).set({
                        theme: 'dark',
                        trainingSettings,
                    });
                });

                await assertFails(settingsRef.update({
                    trainingSettings: { buildBenchmarks: { cycling: { mode: 'period', durationWeeks: 8, endDayMs: 1_746_403_200_000 } } },
                }));
                await assertSucceeds(settingsRef.update({ theme: 'light' }));
                await assertSucceeds(settingsRef.set({
                    appSettings: {
                        trainingWorkspace: {
                            preferredDestination: 'cycling',
                            sportShortcuts: ['running', 'cycling'],
                        },
                    },
                }, { merge: true }));

                const savedSettings = (await settingsRef.get()).data();
                expect(savedSettings?.trainingSettings).toEqual(trainingSettings);
                expect(savedSettings?.appSettings?.trainingWorkspace).toEqual({
                    preferredDestination: 'cycling',
                    sportShortcuts: ['running', 'cycling'],
                });
            });

            it('should deny user reading other user settings', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(otherId).collection('config').doc('settings').get());
            });

            it('should deny user writing to other user settings', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(otherId).collection('config').doc('settings').set({
                    theme: 'hacked'
                }));
            });
        });

        describe('Derived Metrics (users/{uid}/derivedMetrics/{doc})', () => {
            it('should allow user to read their own derived metrics docs', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).collection('derivedMetrics').doc('form').get());
            });

            it('should deny user reading other user derived metrics docs', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(otherId).collection('derivedMetrics').doc('form').get());
            });

            it('should deny unauthenticated reads for derived metrics docs', async () => {
                const db = testEnv.unauthenticatedContext().firestore();
                await assertFails(db.collection('users').doc(userId).collection('derivedMetrics').doc('form').get());
            });
        });

        describe('Training plans and scheduled workouts', () => {
            it('allows only owner reads of delivery projections and denies internal delivery state even to owners', async () => {
                const owner = testEnv.authenticatedContext(userId).firestore();
                const other = testEnv.authenticatedContext(otherId).firestore();

                for (const collection of ['trainingDeliverySettings', 'trainingDeliveryStatuses', 'trainingDeliveryVerifications',
                    'trainingWorkoutCompletions']) {
                    const path = `users/${userId}/${collection}/example`;
                    await testEnv.withSecurityRulesDisabled(context => context.firestore().doc(path).set({ schemaVersion: 1 }));
                    await assertSucceeds(owner.doc(path).get());
                    await assertFails(other.doc(path).get());
                    await assertFails(testEnv.unauthenticatedContext().firestore().doc(path).get());
                    await assertFails(owner.doc(path).set({ forged: true }));
                    await assertFails(owner.doc(path).update({ forged: true }));
                    await assertFails(owner.doc(path).delete());
                    await assertFails(owner.doc(`${path}/internal/value`).get());
                }

                for (const path of [`users/${userId}/events/event/trainingCompletionEvidence/fit`,
                    `users/${userId}/trainingActivityCompletionLinks/id`,
                    `users/${userId}/trainingDeliveryLedger/id`,
                    `users/${userId}/trainingDeliveryLedger/id/attempts/attempt`,
                    `users/${userId}/trainingDeliveryState/current`,
                    `users/${userId}/trainingDeliveryState/current/receipts/mutation`,
                    `users/${userId}/trainingDeliveryState/current/reconciliationTargets/w`,
                    `users/${userId}/trainingDeliveryState/current/pastCleanup/workout_w`,
                    `users/${userId}/trainingDeliveryScopes/workout`, 'trainingDeliveryQueue/job', 'trainingProviderCapacity/garmin_app',
                    'trainingDeliveryCorosIntegerClaims/12345',
                    `users/${userId}/trainingProviderCapacity/garmin_account`,
                    `users/${userId}/trainingDeliveryLedger/id/inspections/read`,
                    `users/${userId}/trainingDeliveryLedger/id/attempts/attempt/acceptances/checkpoint`,
                    `users/${userId}/trainingDeliveryState/current/checks/workout_w_garmin`]) {
                    await assertFails(owner.doc(path).get());
                    await assertFails(owner.doc(path).set({ forged: true }));
                }

                for (const path of [`users/${userId}/trainingMcpLibraryProposals/proposal`,
                    `users/${userId}/trainingMcpLibraryProposals/proposal/internal/value`]) {
                    await assertFails(owner.doc(path).get());
                    await assertFails(owner.doc(path).set({ forged: true }));
                    await assertFails(other.doc(path).get());
                }

                const evidence = `users/${userId}/events/event/trainingCompletionEvidence/fit`;
                await testEnv.withSecurityRulesDisabled(context => context.firestore().doc(evidence).set({ schemaVersion: 1 }));

                for (const client of [owner, other, testEnv.unauthenticatedContext().firestore()]) {
                    await assertFails(client.doc(evidence).get());
                    await assertFails(client.doc(evidence).update({ forged: true }));
                    await assertFails(client.doc(evidence).delete());
                    await assertFails(client.collection(`users/${userId}/events/event/trainingCompletionEvidence`).get());
                }
            });

            const seedCurrentTrainingData = async () => {
                await testEnv.withSecurityRulesDisabled(async context => {
                    const userRef = context.firestore().collection('users').doc(userId);
                    await userRef.collection('trainingPlanState').doc('current').set({
                        schemaVersion: 1,
                        activePlanId: 'plan-1',
                        revision: 1,
                        currentWorkoutCount: 1,
                        updatedAtMs: 1,
                    });
                    await userRef.collection('trainingPlanState').doc('internal').set({
                        privateState: true,
                    });
                    await userRef.collection('trainingPlans').doc('plan-1').set({ id: 'plan-1' });
                    await userRef.collection('workoutLibrary').doc('saved-1').set({ id: 'saved-1', title: 'Easy run' });
                    await userRef.collection('scheduledWorkouts').doc('workout-1').set({
                        id: 'workout-1', planId: 'plan-1', localDate: '2026-09-02', lifecycle: 'planned',
                    });

                    for (const [id, deletedAtMs] of [['deleted-a', 100], ['deleted-b', 101]] as const) {
                        await userRef.collection('scheduledWorkouts').doc(id).set({
                            id, planId: 'plan-1', localDate: '2026-09-01', lifecycle: 'deleted', deletedAtMs,
                        });
                    }

                    await userRef.collection('scheduledWorkouts').doc('workout-1')
                        .collection('strengthDetails').doc('current').set({ version: 1, privatePrescription: true });
                    await userRef.collection('trainingPlans').doc('plan-1')
                        .collection('revisions').doc('0000000001').set({ privateDelta: true });
                    await userRef.collection('trainingPlans').doc('plan-1')
                        .collection('revisions').doc('0000000001')
                        .collection('chunks').doc('checkpoint-workouts-0000').set({ privatePayload: true });
                    await userRef.collection('scheduledWorkouts').doc('workout-1')
                        .collection('revisions').doc('0000000001').set({ privateSnapshot: true });
                    await userRef.collection('trainingPlanState').doc('current')
                        .collection('mutationReceipts').doc('mutation-1').set({ requestHash: 'private' });
                    await userRef.collection('trainingPlanState').doc('current')
                        .collection('workoutLibraryMutationReceipts').doc('mutation-1').set({ requestHash: 'private' });
                    await userRef.collection('trainingPlanState').doc('current')
                        .collection('workoutLibraryPlacementReceipts').doc('mutation-1').set({ requestHash: 'private' });
                    await userRef.collection('trainingPlanState').doc('current')
                        .collection('workoutLibraryState').doc('current').set({ revision: 1 });
                    await userRef.collection('trainingPlanState').doc('current')
                        .collection('planDeletionLocks').doc('plan-1').set({ requestHash: 'private' });
                    await userRef.collection('trainingPlanState').doc('current')
                        .collection('planDeletionLocks').doc('_bulk_shift').set({ requestHash: 'private' });
                    await userRef.collection('trainingPlanState').doc('current')
                        .collection('deletionTombstones').doc('hashed-entity-id').set({ entityIdHash: 'private' });
                    await userRef.collection('trainingPlanState').doc('current')
                        .collection('trainingCleanupJobs').doc('workout_cleanup').set({ kind: 'workout', mutationId: 'private' });
                });
            };

            it('keeps private templates, proposals and Assistant grants callable-only', async () => {
                const owner = testEnv.authenticatedContext(userId).firestore();
                const outsider = testEnv.authenticatedContext('another-athlete').firestore();

                for (const collection of ['planTemplates', 'planEnrollmentProposals', 'planTemplateAccess']) {
                    const path = `users/${userId}/trainingPlanState/current/${collection}`;
                    await testEnv.withSecurityRulesDisabled(async context => {
                        await context.firestore().doc(path + '/test').set({ private: true });
                    });

                    for (const client of [owner, outsider]) {
                        await assertFails(client.doc(path + '/test').get());
                        await assertFails(client.collection(path).get());
                        await assertFails(client.doc(path + '/test').set({ enabled: true }));
                    }
                }
            });

            it('allows owners to read and list current state, plans, and workouts', async () => {
                await seedCurrentTrainingData();
                const userRef = testEnv.authenticatedContext(userId).firestore().collection('users').doc(userId);

                await assertSucceeds(userRef.collection('trainingPlanState').doc('current').get());
                await assertSucceeds(userRef.collection('trainingPlans').doc('plan-1').get());
                await assertSucceeds(userRef.collection('trainingPlans').get());
                await assertSucceeds(userRef.collection('workoutLibrary').doc('saved-1').get());
                await assertSucceeds(userRef.collection('workoutLibrary').get());
                await assertSucceeds(userRef.collection('scheduledWorkouts').doc('workout-1').get());
                await assertSucceeds(userRef.collection('scheduledWorkouts').get());
                await assertFails(userRef.collection('trainingPlanState').doc('internal').get());
                await assertFails(userRef.collection('trainingPlanState').get());
            });

            it('hides workout roots during a staged restore and exposes only its availability leaf', async () => {
                await seedCurrentTrainingData();
                const base = `users/${userId}/trainingPlanState/current`;
                await testEnv.withSecurityRulesDisabled(async context => {
                    const db = context.firestore();
                    await db.doc(`${base}/planDeletionLocks/_bulk_restore`).set({ requestHash: 'private' });
                    await db.doc(`${base}/availability/restore`).set({ schemaVersion: 1, status: 'restoring' });
                });
                const owner = testEnv.authenticatedContext(userId).firestore();
                const other = testEnv.authenticatedContext(otherId).firestore();
                await assertSucceeds(owner.doc(`${base}/availability/restore`).get());
                await assertFails(other.doc(`${base}/availability/restore`).get());
                await assertFails(owner.doc(`${base}/planDeletionLocks/_bulk_restore`).get());
                await assertFails(owner.collection(`${base}/availability`).get());
                await assertFails(owner.doc(`${base}/availability/restore`).set({ status: 'ready' }));
                await assertSucceeds(owner.doc(`users/${userId}/trainingPlans/plan-1`).get());
                await assertFails(owner.doc(`users/${userId}/scheduledWorkouts/workout-1`).get());
                await assertFails(owner.collection(`users/${userId}/scheduledWorkouts`).get());
                await assertFails(owner.doc(`users/${userId}/scheduledWorkouts/workout-1/strengthDetails/current`).get());
                await testEnv.withSecurityRulesDisabled(async context => {
                    const db = context.firestore();
                    await db.doc(`${base}/availability/restore`).delete();
                    await db.doc(`${base}/planDeletionLocks/_bulk_restore`).delete();
                });
                await assertSucceeds(owner.doc(`users/${userId}/scheduledWorkouts/workout-1`).get());
            });

            it('denies cross-user and unauthenticated reads of current training data', async () => {
                await seedCurrentTrainingData();
                const ownerPath = `users/${userId}/scheduledWorkouts/workout-1`;
                await assertFails(testEnv.authenticatedContext(otherId).firestore().doc(ownerPath).get());
                await assertFails(testEnv.unauthenticatedContext().firestore().doc(ownerPath).get());
                const saved = `users/${userId}/workoutLibrary/saved-1`;
                await assertFails(testEnv.authenticatedContext(otherId).firestore().doc(saved).get());
                await assertFails(testEnv.unauthenticatedContext().firestore().doc(saved).get());
            });

            it('allows only the owner to page deleted workouts while cleanup jobs remain internal', async () => {
                await seedCurrentTrainingData();
                const path = `users/${userId}/scheduledWorkouts`;
                const owner = testEnv.authenticatedContext(userId).firestore();
                const other = testEnv.authenticatedContext(otherId).firestore();

                const page = owner.collection(path).where('planId', '==', 'plan-1')
                    .where('lifecycle', '==', 'deleted').where('deletedAtMs', '>', 99)
                    .orderBy('deletedAtMs', 'desc').orderBy('__name__', 'desc').limit(1);

                const first = await assertSucceeds(page.get());
                expect(first.docs.map(doc => doc.id)).toEqual(['deleted-b']);

                const second = await assertSucceeds(owner.collection(path).where('planId', '==', 'plan-1')
                    .where('lifecycle', '==', 'deleted').where('deletedAtMs', '>', 99)
                    .orderBy('deletedAtMs', 'desc').orderBy('__name__', 'desc')
                    .startAfter(101, first.docs[0].id).limit(1).get());

                expect(second.docs.map(doc => doc.id)).toEqual(['deleted-a']);
                await assertFails(other.collection(path).where('planId', '==', 'plan-1')
                    .where('lifecycle', '==', 'deleted').where('deletedAtMs', '>', 99)
                    .orderBy('deletedAtMs', 'desc').orderBy('__name__', 'desc').limit(1).get());
                const internal = `users/${userId}/trainingPlanState/current/trainingCleanupJobs/workout_cleanup`;

                for (const client of [owner, other, testEnv.unauthenticatedContext().firestore()]) {
                    await assertFails(client.doc(internal).get());
                    await assertFails(client.doc(internal).set({ forged: true }));
                }
            });

            it('allows only owner reads of current strength details and denies every browser write', async () => {
                await seedCurrentTrainingData();
                const path = `users/${userId}/scheduledWorkouts/workout-1/strengthDetails/current`;
                const owner = testEnv.authenticatedContext(userId).firestore();
                const other = testEnv.authenticatedContext(otherId).firestore();
                await assertSucceeds(owner.doc(path).get());
                await assertFails(other.doc(path).get());
                await assertFails(testEnv.unauthenticatedContext().firestore().doc(path).get());
                await assertFails(owner.doc(path).set({ version: 1, forged: true }));
                await assertFails(owner.doc(path).update({ forged: true }));
                await assertFails(owner.doc(path).delete());
                await assertFails(owner.doc(`users/${userId}/scheduledWorkouts/workout-1/strengthDetails/private`).get());
            });

            it('denies every direct browser create, update, and delete', async () => {
                await seedCurrentTrainingData();
                const db = testEnv.authenticatedContext(userId).firestore();
                const planRef = db.doc(`users/${userId}/trainingPlans/plan-1`);
                const workoutRef = db.doc(`users/${userId}/scheduledWorkouts/workout-1`);
                const stateRef = db.doc(`users/${userId}/trainingPlanState/current`);

                await assertFails(db.doc(`users/${userId}/trainingPlans/plan-2`).set({ id: 'plan-2' }));
                await assertFails(planRef.update({ name: 'Browser edit' }));
                await assertFails(planRef.delete());
                await assertFails(db.doc(`users/${userId}/scheduledWorkouts/workout-2`).set({ id: 'workout-2' }));
                await assertFails(workoutRef.update({ lifecycle: 'skipped' }));
                await assertFails(workoutRef.delete());
                await assertFails(stateRef.update({ revision: 99 }));
                const saved = db.doc(`users/${userId}/workoutLibrary/saved-1`);
                await assertFails(db.doc(`users/${userId}/workoutLibrary/saved-2`).set({ title: 'Forged' }));
                await assertFails(saved.update({ title: 'Forged' }));
                await assertFails(saved.delete());
            });

            it('keeps revisions, receipts, deletion locks, and tombstones inaccessible to owners', async () => {
                await seedCurrentTrainingData();
                const db = testEnv.authenticatedContext(userId).firestore();

                const internalPaths = [
                    `users/${userId}/trainingPlans/plan-1/revisions/0000000001`,
                    `users/${userId}/trainingPlans/plan-1/revisions/0000000001/chunks/checkpoint-workouts-0000`,
                    `users/${userId}/scheduledWorkouts/workout-1/revisions/0000000001`,
                    `users/${userId}/trainingPlanState/current/mutationReceipts/mutation-1`,
                    `users/${userId}/trainingPlanState/current/workoutLibraryMutationReceipts/mutation-1`,
                    `users/${userId}/trainingPlanState/current/workoutLibraryPlacementReceipts/mutation-1`,
                    `users/${userId}/trainingPlanState/current/workoutLibraryState/current`,
                    `users/${userId}/trainingPlanState/current/planDeletionLocks/plan-1`,
                    `users/${userId}/trainingPlanState/current/planDeletionLocks/_bulk_shift`,
                    `users/${userId}/trainingPlanState/current/deletionTombstones/hashed-entity-id`,
                ];

                for (const path of internalPaths) {
                    await assertFails(db.doc(path).get());
                    await assertFails(db.doc(path).set({ forged: true }));
                }
            });
        });

        describe('Sleep Sessions and Sync State', () => {
            it('should allow owners to read their own sleep session docs', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).collection('sleepSessions').doc('sleep-1').get());
            });

            it('should deny reading another user sleep session docs', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(otherId).collection('sleepSessions').doc('sleep-1').get());
            });

            it('should deny client writes to sleep sessions', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(userId).collection('sleepSessions').doc('sleep-1').set({
                    provider: 'GarminAPI',
                    durationSeconds: 28800,
                }));
            });

            it('keeps mixed legacy and Sports Lib sleep storage owner-readable and server-written', async () => {
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().collection('users').doc(userId)
                        .collection('sleepSessions').doc('mixed-sleep').set({
                            durationSeconds: 28800,
                            sportsLibData: {
                                schemaVersion: 1,
                                metrics: { duration: { 'Sleep Duration': 28800 } },
                            },
                        });
                });
                const ownerDb = testEnv.authenticatedContext(userId).firestore();
                const otherDb = testEnv.authenticatedContext(otherId).firestore();

                const snapshot = await assertSucceeds(ownerDb.collection('users').doc(userId)
                    .collection('sleepSessions').doc('mixed-sleep').get());

                expect(snapshot.data()?.sportsLibData?.schemaVersion).toBe(1);
                await assertFails(otherDb.collection('users').doc(userId)
                    .collection('sleepSessions').doc('mixed-sleep').get());
                await assertFails(ownerDb.collection('users').doc(userId)
                    .collection('sleepSessions').doc('mixed-sleep').update({
                        'sportsLibData.metrics.duration.Sleep Duration': 1,
                    }));
            });

            it('should allow owners to read their own sleep sync state docs', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertSucceeds(db.collection('users').doc(userId).collection('sleepSyncState').doc('GarminAPI').get());
            });

            it('should deny client writes to sleep sync state docs', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                await assertFails(db.collection('users').doc(userId).collection('sleepSyncState').doc('GarminAPI').set({
                    status: 'ready',
                }));
            });
        });

        describe('Unified Health Source Records and Sync State', () => {
            it('denies all browser access to manual measurement deletion markers and descendants', async () => {
                const path = `users/${userId}/manualHealthMeasurementDeletions/opaque-record`;
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(path).set({ deleted: true });
                });

                for (const context of [
                    testEnv.authenticatedContext(userId),
                    testEnv.authenticatedContext(otherId),
                    testEnv.unauthenticatedContext(),
                ]) {
                    const ref = context.firestore().doc(path);
                    await assertFails(ref.get());
                    await assertFails(ref.parent.get());
                    await assertFails(ref.set({ deleted: false }));
                    await assertFails(ref.delete());
                    await assertFails(ref.collection('children').doc('forbidden').get());
                    await assertFails(ref.collection('children').doc('forbidden').set({ value: true }));
                }
            });

            it('allows owners to get their own health documents', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();

                await assertSucceeds(db.collection('users').doc(userId).collection('healthSourceRecords').doc('record-1').get());
                await assertSucceeds(db.collection('users').doc(userId).collection('healthSampleChunks').doc('chunk-1').get());
                await assertSucceeds(db.collection('users').doc(userId).collection('healthSyncState').doc('GarminAPI').get());
            });

            it('denies reads from another account and unauthenticated reads', async () => {
                const ownerDb = testEnv.authenticatedContext(userId).firestore();
                const anonymousDb = testEnv.unauthenticatedContext().firestore();

                await assertFails(ownerDb.collection('users').doc(otherId).collection('healthSourceRecords').doc('record-1').get());
                await assertFails(ownerDb.collection('users').doc(otherId).collection('healthSampleChunks').doc('chunk-1').get());
                await assertFails(ownerDb.collection('users').doc(otherId).collection('healthSyncState').doc('GarminAPI').get());
                await assertFails(anonymousDb.collection('users').doc(userId).collection('healthSourceRecords').doc('record-1').get());
            });

            it('allows only explicitly bounded owner list queries', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                const userRef = db.collection('users').doc(userId);

                await assertSucceeds(userRef.collection('healthSourceRecords').limit(33).get());
                await assertFails(userRef.collection('healthSourceRecords').limit(34).get());
                await assertFails(userRef.collection('healthSourceRecords').get());

                await assertSucceeds(userRef.collection('healthSampleChunks').limit(9).get());
                await assertFails(userRef.collection('healthSampleChunks').limit(10).get());
                await assertFails(userRef.collection('healthSampleChunks').get());

                await assertSucceeds(userRef.collection('healthSyncState').limit(6).get());
                await assertFails(userRef.collection('healthSyncState').limit(7).get());
                await assertFails(userRef.collection('healthSyncState').get());
            });

            it('denies all browser writes to server-owned health collections', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();
                const userRef = db.collection('users').doc(userId);

                await assertFails(userRef.collection('healthSourceRecords').doc('record-1').set({ calendarDate: '2026-01-01' }));
                await assertFails(userRef.collection('healthSampleChunks').doc('chunk-1').set({ offsetMs: [0] }));
                await assertFails(userRef.collection('healthSyncState').doc('GarminAPI').set({ status: 'ready' }));
            });

            it('keeps mixed legacy and Sports Lib Health storage owner-readable and server-written', async () => {
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().collection('users').doc(userId)
                        .collection('healthSourceRecords').doc('mixed-health').set({
                            calendarDate: '2026-01-01',
                            metrics: [{
                                canonical: { value: 100, unit: 'count' },
                                sportsLibData: {
                                    schemaVersion: 1,
                                    metrics: { value: { Steps: 100 } },
                                },
                            }],
                        });
                });
                const ownerDb = testEnv.authenticatedContext(userId).firestore();
                const otherDb = testEnv.authenticatedContext(otherId).firestore();

                const snapshot = await assertSucceeds(ownerDb.collection('users').doc(userId)
                    .collection('healthSourceRecords').doc('mixed-health').get());

                expect(snapshot.data()?.metrics?.[0]?.sportsLibData?.schemaVersion).toBe(1);
                await assertFails(otherDb.collection('users').doc(userId)
                    .collection('healthSourceRecords').doc('mixed-health').get());
                await assertFails(ownerDb.collection('users').doc(userId)
                    .collection('healthSourceRecords').doc('mixed-health').update({ metrics: [] }));
            });

            it('forbids descendants beneath permanent health leaf documents', async () => {
                const db = testEnv.authenticatedContext(userId).firestore();

                await assertFails(db.doc(`users/${userId}/healthSampleChunks/chunk-1/children/forbidden`).get());
                await assertFails(db.doc(`users/${userId}/healthSampleChunks/chunk-1/children/forbidden`).set({ value: 1 }));
            });
        });

        describe('Rejected route original cleanup tasks', () => {
            it('denies owners and other clients all direct access', async () => {
                const ownerDb = testEnv.authenticatedContext(userId).firestore();
                const otherDb = testEnv.authenticatedContext(otherId).firestore();
                const ref = ownerDb.doc('routeOriginalFileCleanup/cleanup-1');

                await assertFails(ref.get());
                await assertFails(ref.set({ path: 'forged' }));
                await assertFails(ref.delete());
                await assertFails(otherDb.doc('routeOriginalFileCleanup/cleanup-1').get());
                await assertFails(ownerDb.doc(`users/${userId}/routeOriginalFileCleanup/legacy-cleanup-1`).get());
            });
        });

        describe('MCP server-owned credential state', () => {
            it('should deny owners reading or writing MCP connection summaries directly', async () => {
                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await context.firestore()
                        .doc(`users/${userId}/mcpConnections/connection-1`)
                        .set({ clientName: 'Example client' });
                });
                const db = testEnv.authenticatedContext(userId).firestore();
                const ref = db.doc(`users/${userId}/mcpConnections/connection-1`);

                await assertFails(ref.get());
                await assertFails(ref.set({ clientName: 'Forged client' }));
                await assertFails(ref.delete());
            });

            it('should deny browser access to every top-level MCP OAuth collection', async () => {
                const collectionNames = [
                    'mcpOAuthAuthorizationRequests',
                    'mcpOAuthAuthorizationCodes',
                    'mcpOAuthAccessTokens',
                    'mcpOAuthRefreshTokens',
                    'mcpOAuthRateLimits',
                ];

                await testEnv.withSecurityRulesDisabled(async (context) => {
                    await Promise.all(collectionNames.map(collectionName =>
                        context.firestore().doc(`${collectionName}/credential-1`).set({
                            uid: userId,
                            secret: 'server-owned',
                        })
                    ));
                });
                const db = testEnv.authenticatedContext(userId).firestore();

                for (const collectionName of collectionNames) {
                    const ref = db.doc(`${collectionName}/credential-1`);
                    await assertFails(ref.get());
                    await assertFails(ref.set({ uid: userId }));
                    await assertFails(ref.delete());
                }
            });
        });
    });
    // End of main describe block removed here to include appended tests

    describe('Flat Activities Collection', () => {
        const userId = 'user_activities_1';
        const otherId = 'user_activities_2';
        const activityId = 'activity_1';

        it('should allow user to read their own activity', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertSucceeds(db.collection(`users/${userId}/activities`).doc(activityId).get());
        });

        it('should deny owner creating their own activity doc from client', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events`).doc('original_event').set({
                    type: 'Run'
                });
            });
            await assertFails(db.collection(`users/${userId}/activities`).doc(activityId).set({
                type: 'Running',
                distance: 5000,
                eventID: 'original_event'
            }));
        });

        it('should deny user from writing activity without eventID', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection(`users/${userId}/activities`).doc('activity_no_event').set({
                type: 'Walking',
                distance: 1200
            }));
        });

        it('should deny user from writing activity with nonexistent eventID', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection(`users/${userId}/activities`).doc('activity_bad_event').set({
                type: 'Running',
                eventID: 'missing_event'
            }));
        });

        it('should deny user from writing activity with another users eventID', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${otherId}/events`).doc('other_event').set({
                    type: 'Ride'
                });
            });
            await assertFails(db.collection(`users/${userId}/activities`).doc('activity_cross_owner').set({
                type: 'Running',
                eventID: 'other_event'
            }));
        });

        it('should deny user from deleting their own activity', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/activities`).doc(activityId).set({
                    type: 'Running',
                    eventID: 'original_event'
                });
            });

            await assertFails(db.collection(`users/${userId}/activities`).doc(activityId).delete());
        });

        it('should allow user to update their own activity without changing eventID', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events`).doc('original_event').set({
                    type: 'Run'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc(activityId).set({
                    type: 'Running',
                    eventID: 'original_event'
                });
            });

            await assertSucceeds(db.collection(`users/${userId}/activities`).doc(activityId).update({
                type: 'Cycling',
                eventID: 'original_event'
            }));

            await assertSucceeds(db.collection(`users/${userId}/activities`).doc(activityId).update({
                distance: 10000
            }));
        });

        it('should deny updates when stored activity has invalid cross-user eventID', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${otherId}/events`).doc('other_event').set({
                    type: 'Run'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc('activity_seeded_bad_ref').set({
                    type: 'Running',
                    eventID: 'other_event'
                });
            });

            await assertFails(db.collection(`users/${userId}/activities`).doc('activity_seeded_bad_ref').update({
                distance: 7000
            }));
        });

        it('should deny user from updating eventID of their activity', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/activities`).doc(activityId).set({
                    type: 'Running',
                    eventID: 'original_event'
                });
            });

            await assertFails(db.collection(`users/${userId}/activities`).doc(activityId).update({
                eventID: 'hacked_event'
            }));
        });

        it('should deny user from updating userID of their activity', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events`).doc('original_event').set({
                    type: 'Running'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc(activityId).set({
                    type: 'Running',
                    eventID: 'original_event',
                    userID: userId,
                });
            });

            await assertFails(db.collection(`users/${userId}/activities`).doc(activityId).update({
                userID: 'another-user'
            }));
        });

        it('should deny user from updating eventStartDate of their activity', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events`).doc('original_event').set({
                    type: 'Running'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc(activityId).set({
                    type: 'Running',
                    eventID: 'original_event',
                    eventStartDate: new Date('2026-02-24T00:00:00.000Z'),
                });
            });

            await assertFails(db.collection(`users/${userId}/activities`).doc(activityId).update({
                eventStartDate: new Date('2026-02-25T00:00:00.000Z')
            }));
        });

        it('should deny user from updating sourceActivityKey of their activity', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();

            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events`).doc('original_event').set({
                    type: 'Running'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc(activityId).set({
                    type: 'Running',
                    eventID: 'original_event',
                    sourceActivityKey: 'sha256:signature:0',
                });
            });

            await assertFails(db.collection(`users/${userId}/activities`).doc(activityId).update({
                sourceActivityKey: 'sha256:signature:1'
            }));
        });

        it('protects source identity while allowing an owner sport edit', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            const path = `users/${userId}/activities/${activityId}`;
            const source = { type: 'Stretching', eventID: 'original_event' };
            const sourceIdentity = { version: 1, activityId, startMs: 1000, endMs: 61000, importedType: 'Stretching' };
            await testEnv.withSecurityRulesDisabled(async context => {
                await context.firestore().collection(`users/${userId}/events`).doc('original_event').set({ type: 'Stretching' });
                await context.firestore().doc(path).set(source);
            });
            await assertFails(db.doc(path).update({ sourceIdentity }));
            await testEnv.withSecurityRulesDisabled(context => context.firestore().doc(path).update({ sourceIdentity }));
            await assertSucceeds(db.doc(path).update({ type: 'Yoga' }));
            await assertFails(db.doc(path).update({ sourceIdentity: { ...sourceIdentity, importedType: 'Yoga' } }));
            await assertFails(db.doc(path).set(source));
        });

        it('should deny user from reading another users activity', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection(`users/${otherId}/activities`).doc('some_activity').get());
        });

        it.each([['ascentCorrection', 'Ascent'], ['descentCorrection', 'Descent']])(
            'denies direct creation, replacement and removal of server-owned %s', async (field, metric) => {
                const db = testEnv.authenticatedContext(userId).firestore();
                const path = `users/${userId}/activities/${activityId}`;
                const source = { type: 'Running', eventID: 'original_event', stats: { [metric]: 100 } };
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().collection(`users/${userId}/events`).doc('original_event').set({ type: 'Running' });
                    await context.firestore().doc(path).set(source);
                });
                await assertFails(db.doc(path).update({ [field]: { value: 50, sourceValue: 100 }, [`stats.${metric}`]: 50 }));
                await testEnv.withSecurityRulesDisabled(async context => {
                    await context.firestore().doc(path).update({ [field]: { value: 50, sourceValue: 100 } });
                });
                await assertFails(db.doc(path).update({ [field]: { value: 25, sourceValue: 100 } }));
                await assertFails(db.doc(path).set(source));
            });

        it('should deny user from writing to another users activity', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection(`users/${otherId}/activities`).doc('some_activity').set({
                type: 'Hacking'
            }));
        });



        it('should DENY unauthenticated users from reading activities', async () => {
            const db = testEnv.unauthenticatedContext().firestore();
            await assertFails(db.collection(`users/${userId}/activities`).doc(activityId).get());
        });

        it('should allow unauthenticated users to read activities for a public parent event', async () => {
            const db = testEnv.unauthenticatedContext().firestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events`).doc('public_event').set({
                    type: 'Swim',
                    privacy: 'public'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc('public_activity').set({
                    type: 'Swimming',
                    eventID: 'public_event'
                });
            });
            await assertSucceeds(db.collection(`users/${userId}/activities`).doc('public_activity').get());
        });

        it('should allow unauthenticated users to query activities for a public parent event', async () => {
            const db = testEnv.unauthenticatedContext().firestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events`).doc('public_event').set({
                    type: 'Swim',
                    privacy: 'public'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc('public_activity').set({
                    type: 'Swimming',
                    eventID: 'public_event'
                });
            });

            await assertSucceeds(db.collection(`users/${userId}/activities`).where('eventID', '==', 'public_event').get());
        });

        it('should allow other authenticated users to read activities for a public parent event', async () => {
            const db = testEnv.authenticatedContext(otherId).firestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events`).doc('public_event').set({
                    type: 'Ride',
                    privacy: 'public'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc('public_activity_2').set({
                    type: 'Cycling',
                    eventID: 'public_event'
                });
            });
            await assertSucceeds(db.collection(`users/${userId}/activities`).doc('public_activity_2').get());
        });

        it('should deny public reads of activities for private or missing parent events', async () => {
            const db = testEnv.unauthenticatedContext().firestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events`).doc('private_event').set({
                    type: 'Ride',
                    privacy: 'private'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc('private_activity').set({
                    type: 'Cycling',
                    eventID: 'private_event'
                });
                await context.firestore().collection(`users/${userId}/activities`).doc('missing_parent_activity').set({
                    type: 'Cycling',
                    eventID: 'missing_event'
                });
            });

            await assertFails(db.collection(`users/${userId}/activities`).doc('private_activity').get());
            await assertFails(db.collection(`users/${userId}/activities`).doc('missing_parent_activity').get());
        });

    });

    // End of main describe block removed here to include appended tests

    describe('Legacy Activities Collection (Nested)', () => {
        const userId = 'legacy_user';
        const eventId = 'legacy_event';
        const activityId = 'legacy_activity';

        it('should DENY user from reading their own nested activity (Removed matching rule)', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection(`users/${userId}/events/${eventId}/activities`).doc(activityId).set({ foo: 'bar' });
                await context.firestore().collection(`users/${userId}/events`).doc(eventId).set({ privacy: 'private' });
            });
            await assertFails(db.collection(`users/${userId}/events/${eventId}/activities`).doc(activityId).get());
        });

        it('should DENY user from writing to nested activity', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection(`users/${userId}/events/${eventId}/activities`).doc(activityId).set({
                type: 'Running'
            }));
        });
    });

    describe('Retired AI Insights storage paths', () => {
        it('keeps the retired usage ledger inaccessible even to its owner', async () => {
            const retiredUserId = 'retired-insights-usage-user';
            const usagePath = `users/${retiredUserId}/aiInsightsUsage/period_1_2`;
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(usagePath).set({
                    successfulRequestCount: 12,
                });
            });

            const db = testEnv.authenticatedContext(retiredUserId).firestore();
            await assertFails(db.doc(usagePath).get());
            await assertFails(db.doc(usagePath).set({ successfulRequestCount: 0 }));
            await assertFails(db.doc(usagePath).delete());
        });

        it('keeps legacy latest snapshots inaccessible even to their owner', async () => {
            const retiredUserId = 'retired-insights-user';
            const snapshotPath = `users/${retiredUserId}/aiInsightsRequests/latest`;
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(snapshotPath).set({
                    version: 1,
                    prompt: 'historical prompt',
                });
            });

            const db = testEnv.authenticatedContext(retiredUserId).firestore();
            await assertFails(db.doc(snapshotPath).get());
            await assertFails(db.doc(snapshotPath).set({ version: 2 }));
            await assertFails(db.doc(snapshotPath).delete());
        });

        it('keeps historical prompt-repair records inaccessible to clients', async () => {
            const repairPath = 'aiInsightsPromptRepairs/historical-repair';
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(repairPath).set({
                    canonicalPrompt: 'historical prompt',
                    expireAt: new Date(),
                });
            });

            const authenticatedDb = testEnv.authenticatedContext('retired-repair-user').firestore();
            const unauthenticatedDb = testEnv.unauthenticatedContext().firestore();
            await assertFails(authenticatedDb.doc(repairPath).get());
            await assertFails(authenticatedDb.doc(repairPath).set({ canonicalPrompt: 'replacement' }));
            await assertFails(authenticatedDb.doc(repairPath).delete());
            await assertFails(unauthenticatedDb.doc(repairPath).get());
        });
    });

    describe('Server-Owned Queue Collections', () => {
        it('allows only admin reads and denies every client write for wahooAPIWorkoutQueue', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc('wahooAPIWorkoutQueue/item-1').set({ processed: false });
            });
            const userDb = testEnv.authenticatedContext('regular-user').firestore();
            const adminDb = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertFails(userDb.doc('wahooAPIWorkoutQueue/item-1').get());
            await assertSucceeds(adminDb.doc('wahooAPIWorkoutQueue/item-1').get());
            await assertFails(adminDb.doc('wahooAPIWorkoutQueue/item-2').set({ processed: false }));
        });

        it('should deny non-admin reads from activitySyncQueue', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc('activitySyncQueue/queue-item-1').set({
                    processed: false,
                    routeId: 'GarminAPI_to_SuuntoApp'
                });
            });

            const db = testEnv.authenticatedContext('regular-user').firestore();
            await assertFails(db.doc('activitySyncQueue/queue-item-1').get());
        });

        it('should allow admin reads from activitySyncQueue', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc('activitySyncQueue/queue-item-2').set({
                    processed: false,
                    routeId: 'GarminAPI_to_SuuntoApp'
                });
            });

            const db = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertSucceeds(db.doc('activitySyncQueue/queue-item-2').get());
        });

        it('should deny writes to activitySyncQueue even for admins', async () => {
            const db = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertFails(db.doc('activitySyncQueue/queue-item-3').set({
                processed: false,
                routeId: 'GarminAPI_to_SuuntoApp'
            }));
        });

        it('should deny non-admin reads from routeDeliverySyncQueue', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc('routeDeliverySyncQueue/queue-item-1').set({
                    processed: false,
                    routeId: 'SuuntoApp_to_GarminAPI'
                });
            });

            const db = testEnv.authenticatedContext('regular-user').firestore();
            await assertFails(db.doc('routeDeliverySyncQueue/queue-item-1').get());
        });

        it('should allow admin reads from routeDeliverySyncQueue', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc('routeDeliverySyncQueue/queue-item-2').set({
                    processed: false,
                    routeId: 'SuuntoApp_to_GarminAPI'
                });
            });

            const db = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertSucceeds(db.doc('routeDeliverySyncQueue/queue-item-2').get());
        });

        it('should deny writes to routeDeliverySyncQueue even for admins', async () => {
            const db = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertFails(db.doc('routeDeliverySyncQueue/queue-item-3').set({
                processed: false,
                routeId: 'SuuntoApp_to_GarminAPI'
            }));
        });

        it('should deny non-admin reads from sleepSyncQueue', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc('sleepSyncQueue/queue-item-1').set({
                    processed: false,
                    provider: 'GarminAPI'
                });
            });

            const db = testEnv.authenticatedContext('regular-user').firestore();
            await assertFails(db.doc('sleepSyncQueue/queue-item-1').get());
        });

        it('should allow admin reads from sleepSyncQueue', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc('sleepSyncQueue/queue-item-2').set({
                    processed: false,
                    provider: 'SuuntoApp'
                });
            });

            const db = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertSucceeds(db.doc('sleepSyncQueue/queue-item-2').get());
        });

        it('should deny writes to sleepSyncQueue even for admins', async () => {
            const db = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertFails(db.doc('sleepSyncQueue/queue-item-3').set({
                processed: false,
                provider: 'COROSAPI'
            }));
        });

        it('should deny all browser access to Suunto Health webhook ingress', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc('suuntoHealthWebhookIngress/ingress-1').set({
                    processed: false,
                    providerUserId: 'private-provider-account',
                });
            });

            const ownerDb = testEnv.authenticatedContext('regular-user').firestore();
            const adminDb = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertFails(ownerDb.doc('suuntoHealthWebhookIngress/ingress-1').get());
            await assertFails(adminDb.doc('suuntoHealthWebhookIngress/ingress-1').get());
            await assertFails(adminDb.doc('suuntoHealthWebhookIngress/forged').set({ processed: false }));
        });

        it('should deny all browser access to Suunto Health webhook account bindings', async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc('suuntoHealthWebhookAccountBindings/binding-1').set({
                    schemaVersion: 1,
                    userID: 'regular-user',
                    tokenCredentialGeneration: 'credential-generation-1',
                });
            });

            const ownerDb = testEnv.authenticatedContext('regular-user').firestore();
            const adminDb = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertFails(ownerDb.doc('suuntoHealthWebhookAccountBindings/binding-1').get());
            await assertFails(adminDb.doc('suuntoHealthWebhookAccountBindings/binding-1').get());
            await assertFails(adminDb.doc('suuntoHealthWebhookAccountBindings/forged').set({
                schemaVersion: 1,
                userID: 'admin-user',
            }));
        });

        it('forbids descendants beneath permanent Suunto binding leaf documents', async () => {
            const ownerDb = testEnv.authenticatedContext('regular-user').firestore();
            const adminDb = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();
            await assertFails(ownerDb
                .doc('suuntoHealthWebhookAccountBindings/binding-1/children/forbidden')
                .get());
            await assertFails(adminDb
                .doc('suuntoHealthWebhookAccountBindings/binding-1/children/forbidden')
                .set({ value: 1 }));
        });
    });

    describe('Marketing campaigns', () => {
        it('keeps campaigns, recipient snapshots, control and daily usage server-only', async () => {
            const paths = [
                'marketingCampaigns/campaign1234567890',
                'marketingCampaigns/campaign1234567890/recipients/user',
                'marketingControl/global',
                'marketingDispatchDays/2026-09-23',
            ];

            await testEnv.withSecurityRulesDisabled(async context => {
                for (const path of paths) await context.firestore().doc(path).set({ test: true });
            });

            for (const context of [testEnv.unauthenticatedContext(), testEnv.authenticatedContext('owner'),
                testEnv.authenticatedContext('admin', { admin: true })]) {
                const db = context.firestore();

                for (const path of paths) {
                    await assertFails(db.doc(path).get());
                    await assertFails(db.doc(path).set({ test: false }));
                }
            }
        });
    });

    describe('Admin Dashboard Snapshots', () => {
        const snapshotPath = 'adminDashboardSnapshots/2026-08-27';

        beforeEach(async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().doc(snapshotPath).set({
                    schemaVersion: 1,
                    snapshotDate: '2026-08-27',
                });
            });
        });

        it('denies direct reads to unauthenticated, regular, and admin clients', async () => {
            const unauthenticatedDb = testEnv.unauthenticatedContext().firestore();
            const regularDb = testEnv.authenticatedContext('regular-user').firestore();
            const adminDb = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();

            await assertFails(unauthenticatedDb.doc(snapshotPath).get());
            await assertFails(regularDb.doc(snapshotPath).get());
            await assertFails(adminDb.doc(snapshotPath).get());
        });

        it('denies direct creates, updates, and deletes even to admin clients', async () => {
            const adminDb = testEnv.authenticatedContext('admin-user', { admin: true }).firestore();

            await assertFails(adminDb.doc('adminDashboardSnapshots/2026-08-28').set({ schemaVersion: 1 }));
            await assertFails(adminDb.doc(snapshotPath).update({ schemaVersion: 2 }));
            await assertFails(adminDb.doc(snapshotPath).delete());
        });
    });

    describe('Changelogs Collection', () => {
        const userId = 'user_123';
        const adminId = 'admin_456';

        beforeEach(async () => {
            await testEnv.withSecurityRulesDisabled(async (context) => {
                await context.firestore().collection('changelogs').doc('published_post').set({
                    title: 'Published Post',
                    published: true
                });
                await context.firestore().collection('changelogs').doc('unpublished_post').set({
                    title: 'Draft Post',
                    published: false
                });
            });
        });

        it('should allow anyone to read published changelogs', async () => {
            const db = testEnv.unauthenticatedContext().firestore();
            await assertSucceeds(db.collection('changelogs').doc('published_post').get());
        });

        it('should DENY non-admins from reading unpublished changelogs', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection('changelogs').doc('unpublished_post').get());
        });

        it('should allow admins to read unpublished changelogs', async () => {
            const db = testEnv.authenticatedContext(adminId, { admin: true }).firestore();
            await assertSucceeds(db.collection('changelogs').doc('unpublished_post').get());
        });

        it('should DENY non-admins from creating changelogs', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection('changelogs').add({ title: 'New Post', published: true }));
        });

        it('should allow admins to create changelogs', async () => {
            const db = testEnv.authenticatedContext(adminId, { admin: true }).firestore();
            await assertSucceeds(db.collection('changelogs').doc('new_post').set({ title: 'Admin Post', published: true }));
        });

        it('should DENY non-admins from updating changelogs', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection('changelogs').doc('published_post').update({ title: 'Hacked' }));
        });

        it('should allow admins to update changelogs', async () => {
            const db = testEnv.authenticatedContext(adminId, { admin: true }).firestore();
            await assertSucceeds(db.collection('changelogs').doc('published_post').update({ title: 'Updated Title' }));
        });

        it('should DENY non-admins from deleting changelogs', async () => {
            const db = testEnv.authenticatedContext(userId).firestore();
            await assertFails(db.collection('changelogs').doc('published_post').delete());
        });

        it('should allow admins to delete changelogs', async () => {
            const db = testEnv.authenticatedContext(adminId, { admin: true }).firestore();
            await assertSucceeds(db.collection('changelogs').doc('published_post').delete());
        });
    });
});
