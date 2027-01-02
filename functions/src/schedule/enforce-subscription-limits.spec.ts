import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as admin from 'firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import type { ScheduledEvent } from 'firebase-functions/v2/scheduler';

// Mock dependencies using vi.hoisted for top-level access
const {
    mockGetUser,
    mockSetCustomUserClaims,
    mockRecursiveDelete,
    mockFirestoreInstance,
    mockAuthInstance,
    mockIsServiceDisconnectPendingForUser,
    mockMarkServiceDisconnectPending
} = vi.hoisted(() => {
    const auth = {
        getUser: vi.fn().mockResolvedValue({ customClaims: {} }),
        setCustomUserClaims: vi.fn().mockResolvedValue(undefined)
    };

    const fs: any = {
        collection: vi.fn(),
        doc: vi.fn(),
        recursiveDelete: vi.fn().mockResolvedValue(undefined),
        runTransaction: vi.fn(),
    };

    return {
        mockGetUser: auth.getUser,
        mockSetCustomUserClaims: auth.setCustomUserClaims,
        mockAuthInstance: auth,
        mockRecursiveDelete: fs.recursiveDelete,
        mockFirestoreInstance: fs,
        mockIsServiceDisconnectPendingForUser: vi.fn().mockResolvedValue(false),
        mockMarkServiceDisconnectPending: vi.fn().mockResolvedValue(undefined)
    };
});

const modularFirestoreStatics = vi.hoisted(() => ({
    Timestamp: {
        now: () => ({
            toMillis: () => Date.now(),
            toDate: () => new Date(),
            toISOString: () => new Date().toISOString()
        }),
        fromDate: (d: Date) => ({
            toDate: () => d,
            toMillis: () => d.getTime(),
            toISOString: () => d.toISOString()
        })
    },
    FieldValue: {
        serverTimestamp: () => 'SERVER_TIMESTAMP',
        delete: () => 'DELETE_SENTINEL'
    },
    FieldPath: {
        documentId: vi.fn(() => '__name__')
    },
}));

// Mock firebase-admin
vi.mock('firebase-admin', () => {
    const authMock = vi.fn(() => mockAuthInstance);
    const firestoreMock = vi.fn(() => mockFirestoreInstance);
    Object.assign(firestoreMock, mockFirestoreInstance);
    return {
        auth: authMock,
        firestore: firestoreMock
    };
});

vi.mock('firebase-admin/firestore', () => modularFirestoreStatics);

// Mock firebase-functions
vi.mock('firebase-functions/v2/scheduler', () => ({
    onSchedule: (opts: any, handler: any) => handler
}));

vi.mock('../service-disconnect-pending', () => ({
    isServiceDisconnectPendingForUser: mockIsServiceDisconnectPendingForUser,
    markServiceDisconnectPending: mockMarkServiceDisconnectPending,
}));

// Import AFTER mocks
import { enforceSubscriptionLimits } from './enforce-subscription-limits';
import * as OAuth2 from '../OAuth2';
import * as Claims from '../stripe/claims';
import * as DeletionGuard from '../shared/user-deletion-guard';

import { ServiceNames } from '@sports-alliance/sports-lib';
import { GARMIN_API_TOKENS_COLLECTION_NAME } from '../garmin/constants';

const { Timestamp: ActualTimestamp } = await vi.importActual<typeof import('firebase-admin/firestore')>('firebase-admin/firestore');

describe('enforceSubscriptionLimits', () => {
    let deauthorizeServiceSpy: any;

    beforeEach(() => {
        vi.clearAllMocks();

        mockGetUser.mockResolvedValue({ customClaims: {} });
        mockSetCustomUserClaims.mockReset().mockResolvedValue(undefined);
        mockFirestoreInstance.runTransaction.mockImplementation(async <Result>(callback: (transaction: {
            get: (ref: { get: () => Promise<FirebaseFirestore.DocumentSnapshot | FirebaseFirestore.QuerySnapshot> }) => Promise<FirebaseFirestore.DocumentSnapshot | FirebaseFirestore.QuerySnapshot>;
            set: (ref: { set: (data: FirebaseFirestore.DocumentData, options: FirebaseFirestore.SetOptions) => void }, data: FirebaseFirestore.DocumentData, options: FirebaseFirestore.SetOptions) => void;
        }) => Promise<Result>) => callback({
            get: ref => ref.get(),
            set: (ref, data, options) => ref.set(data, options),
        }));
        vi.spyOn(DeletionGuard, 'getUserDeletionGuardStateInTransaction').mockResolvedValue({
            userExists: true, deletionInProgress: false, shouldSkip: false,
        });
        mockIsServiceDisconnectPendingForUser.mockResolvedValue(false);
        mockMarkServiceDisconnectPending.mockResolvedValue(undefined);
        deauthorizeServiceSpy = vi.spyOn(OAuth2, 'deauthorizeServiceForSubscriptionEnforcement').mockResolvedValue({
            reason: 'subscription_enforcement',
            tokenCount: 0,
            deletedTokenCount: 0,
            preservedTokenCount: 0,
            partnerDeauthorizeAttempted: 0,
            partnerDeauthorizeFailed: 0,
            localCleanupStatus: 'completed',
            connectionStateUpdate: 'unchanged',
            fallbackTokenRootCleanupPerformed: false,
            retryableDisconnectFailures: [],
        });
        vi.spyOn(Claims, 'reconcileClaims').mockResolvedValue({ role: 'free' });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    // Helper to create mock query results
    const mockQuery = (docs: any[], count = 0) => ({
        select: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        orderBy: vi.fn().mockReturnThis(),
        startAfter: vi.fn().mockReturnThis(),
        get: vi.fn().mockResolvedValue({
            empty: docs.length === 0,
            docs: docs,
            forEach: (cb: any) => docs.forEach(cb),
            data: () => ({ count })
        }),
        count: vi.fn().mockReturnValue({
            get: vi.fn().mockResolvedValue({ data: () => ({ count }) })
        })
    });

    // Helper to create mock documents
    const mockDoc = (data: any = {}) => ({
        get: vi.fn().mockResolvedValue({
            exists: Object.keys(data).length > 0,
            data: () => data
        }),
        set: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({}),
        ref: { id: 'mockId' }
    });

    const mockUserDoc = (id: string, data: any = {}) => ({
        id,
        data: () => data
    });

    it('should skip if no users are found in any token collection', async () => {
        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === 'users') return mockQuery([]);

            return mockQuery([]);
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(mockFirestoreInstance.doc).not.toHaveBeenCalled();
    });

    it('should process connected-token users even when users/{uid} does not exist', async () => {
        const orphanSystemDoc = mockDoc({});

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'orphan1' }]);

            if (path === 'users') return mockQuery([]);

            if (path.includes('subscriptions')) return mockQuery([]);

            if (path.includes('events')) return mockQuery([], 0);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/orphan1/system/status') return orphanSystemDoc;

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('orphan1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('orphan1', ServiceNames.COROSAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('orphan1', ServiceNames.GarminAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('orphan1', ServiceNames.WahooAPI);

        expect(orphanSystemDoc.set).not.toHaveBeenCalled();
        expect(mockSetCustomUserClaims).not.toHaveBeenCalled();
        expect(Claims.reconcileClaims).not.toHaveBeenCalled();
    });

    it('should skip cleanup if user is within grace period', async () => {
        const futureDate = new Date(Date.now() + 100000);

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1')]);

            return mockQuery([]);
        });

        // Mock system doc fetch for grace period
        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return mockDoc({ gracePeriodUntil: Timestamp.fromDate(futureDate) });

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(mockSetCustomUserClaims).not.toHaveBeenCalled();

        // VERIFY: We now expect reconcileClaims to be called even if doc exists
        expect(Claims.reconcileClaims).toHaveBeenCalledWith('user1');
    });

    it('should handle reconcileClaims failures gracefully', async () => {
        const futureDate = new Date(Date.now() + 100000);

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }, { id: 'user2' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1'), mockUserDoc('user2')]);

            return mockQuery([]);
        });

        // Mock system docs
        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path.includes('system/status')) return mockDoc({ gracePeriodUntil: Timestamp.fromDate(futureDate) });

            return mockDoc({});
        });

        // Make reconcileClaims fail for user1
        vi.spyOn(Claims, 'reconcileClaims')
            .mockRejectedValueOnce(new Error('Sync Error')) // user1 fail
            .mockResolvedValue({ role: 'free' });           // user2 pass

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        // Expect user2 to still be processed (Claims.reconcileClaims called twice)
        expect(Claims.reconcileClaims).toHaveBeenCalledTimes(2);
        expect(Claims.reconcileClaims).toHaveBeenCalledWith('user1');
        expect(Claims.reconcileClaims).toHaveBeenCalledWith('user2');

        // Verify logs contain error for user1 (implicitly handled by the catch block in the function)
    });

    it('should clean orphaned roots when reconcileClaims fails with auth/user-not-found in grace period', async () => {
        const futureDate = new Date(Date.now() + 100000);

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1')]);

            if (path.includes('subscriptions')) return mockQuery([]);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return mockDoc({ gracePeriodUntil: Timestamp.fromDate(futureDate) });

            return mockDoc({});
        });

        vi.spyOn(Claims, 'reconcileClaims').mockRejectedValueOnce({ code: 'auth/user-not-found' });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(mockFirestoreInstance.doc).toHaveBeenCalledWith('users/user1');
        expect(mockFirestoreInstance.doc).toHaveBeenCalledWith('customers/user1');
        expect(mockRecursiveDelete).toHaveBeenCalledTimes(2);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.COROSAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.WahooAPI);
    });

    it('should initialize grace period if missing (Fail-safe)', async () => {
        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1')]);

            return mockQuery([]);
        });

        const systemDocSetSpy = vi.fn().mockResolvedValue({});

        const systemDocMock = {
            get: vi.fn().mockResolvedValue({ exists: false, data: () => ({}) }),
            set: systemDocSetSpy,
            ref: { id: 'status' }
        };

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return systemDocMock;

            return mockDoc({});
        });



        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(mockFirestoreInstance.doc).toHaveBeenCalledWith('users/user1/system/status');
        expect(systemDocSetSpy).toHaveBeenCalledWith(expect.objectContaining({
            gracePeriodUntil: expect.anything(),
            lastDowngradedAt: 'SERVER_TIMESTAMP'
        }), { merge: true });

        // Verify reconcileClaims is called
        expect(Claims.reconcileClaims).toHaveBeenCalledWith('user1');
    });

    const runScan = async () => {
        // SAFETY: the existing onSchedule mock returns the original event handler directly.
        const handler = enforceSubscriptionLimits as typeof enforceSubscriptionLimits & ((event: ScheduledEvent) => Promise<void>);
        await handler({ scheduleTime: new Date().toISOString() });
    };

    interface GraceScanStatus {
        gracePeriodUntil?: Timestamp;
        scheduledGracePeriodUntil?: Timestamp | string | number | { seconds: string };
        lastDowngradedAt?: string;
        complimentaryProUntil?: number;
        basicRetirementCompleted?: boolean;
        claimsUpdatedAt?: Timestamp;
        claimsReconciliationPendingAt?: Timestamp;
    }

    interface ActiveSubscriptionFixture {
        role: string;
        status: 'active' | 'trialing';
        cancel_at_period_end?: boolean;
        current_period_end?: number;
    }

    function setupGraceScan(systemData: GraceScanStatus, subscriptions: ActiveSubscriptionFixture[] = []) {
        let connected = true;
        let currentSubscriptions = subscriptions;
        // Firestore revisions can advance within one millisecond, while toMillis() floors them.
        const revisionSeconds = Math.floor(Date.now() / 1000);
        let revision = 0;
        const revisionTimestamp = () => new ActualTimestamp(revisionSeconds, revision * 1000);
        const systemDoc = mockDoc(systemData);
        systemDoc.get.mockImplementation(async () => ({
            exists: true,
            updateTime: revisionTimestamp(),
            data: () => ({ ...systemData }),
        }));
        systemDoc.set.mockImplementation(async (update: FirebaseFirestore.DocumentData) => {
            revision++;
            Object.assign(systemData, update);

            if (update.claimsUpdatedAt === 'SERVER_TIMESTAMP') systemData.claimsUpdatedAt = revisionTimestamp();

            if (update.claimsReconciliationPendingAt === 'SERVER_TIMESTAMP') systemData.claimsReconciliationPendingAt = revisionTimestamp();

            if (update.claimsReconciliationPendingAt === 'DELETE_SENTINEL') delete systemData.claimsReconciliationPendingAt;

            if (update.gracePeriodUntil === 'DELETE_SENTINEL') delete systemData.gracePeriodUntil;

            if (update.scheduledGracePeriodUntil === 'DELETE_SENTINEL') delete systemData.scheduledGracePeriodUntil;

            if (update.lastDowngradedAt === 'DELETE_SENTINEL') delete systemData.lastDowngradedAt;
        });
        const subscriptionQuery = mockQuery([]);
        subscriptionQuery.get.mockImplementation(async () => ({
            empty: currentSubscriptions.length === 0,
            docs: currentSubscriptions.map((sub, index) => ({ id: `sub-${index}`, data: () => sub })),
            readTime: revisionTimestamp(),
        }));
        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery(connected ? [{ id: 'user1' }] : []);

            if (path === 'users') return mockQuery([mockUserDoc('user1', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) return subscriptionQuery;

            if (path === 'userDeletionTombstones') return { doc: () => mockDoc({}) };

            return mockQuery([]);
        });
        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return systemDoc;

            if (path === 'users/user1') return mockDoc({ hasSubscribedOnce: true });

            return mockDoc({});
        });

        return {
            systemDoc, subscriptionQuery, revisionTimestamp, disconnect: () => { connected = false; },
            renew: (nextSubscriptions: ActiveSubscriptionFixture[]) => { currentSubscriptions = nextSubscriptions; },
        };
    }

    it('promotes the promised future deadline once and preserves it on the next scan', async () => {
        const deadline = new Date(Date.now() + 10 * 86_400_000);
        const status: GraceScanStatus = { scheduledGracePeriodUntil: Timestamp.fromDate(deadline) };
        const { systemDoc } = setupGraceScan(status);

        await runScan();
        expect(systemDoc.set).toHaveBeenCalledExactlyOnceWith({
            gracePeriodUntil: expect.anything(),
            scheduledGracePeriodUntil: 'DELETE_SENTINEL',
            lastDowngradedAt: 'SERVER_TIMESTAMP',
        }, { merge: true });
        expect(status.gracePeriodUntil?.toMillis()).toBe(deadline.getTime());
        expect(Claims.reconcileClaims).toHaveBeenCalledWith('user1');
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
        expect(DeletionGuard.getUserDeletionGuardStateInTransaction).toHaveBeenCalledTimes(1);

        await runScan();
        expect(systemDoc.set).toHaveBeenCalledTimes(1);
        expect(mockFirestoreInstance.runTransaction).toHaveBeenCalledTimes(1);
    });

    it('enforces an expired promised deadline immediately and never starts another grace period', async () => {
        const deadline = new Date(Date.now() - 10_000);
        const status: GraceScanStatus = { scheduledGracePeriodUntil: Timestamp.fromDate(deadline) };
        const { systemDoc, disconnect } = setupGraceScan(status);

        await runScan();
        expect(systemDoc.set).toHaveBeenCalledTimes(1);
        expect(status.gracePeriodUntil?.toMillis()).toBe(deadline.getTime());
        expect(status.scheduledGracePeriodUntil).toBeUndefined();
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
        expect(mockSetCustomUserClaims).toHaveBeenCalledWith('user1', { stripeRole: 'free' });

        disconnect();
        await runScan();
        expect(systemDoc.set).toHaveBeenCalledTimes(1);
        expect(mockFirestoreInstance.runTransaction).toHaveBeenCalledTimes(1);
        expect(Claims.reconcileClaims).not.toHaveBeenCalled();
    });

    it.each(['invalid', Number.MAX_SAFE_INTEGER, { seconds: '' }])('falls back to 30 days when the scheduled deadline is malformed (%s)', async scheduledGracePeriodUntil => {
        const status: GraceScanStatus = { scheduledGracePeriodUntil };
        setupGraceScan(status);
        const before = Date.now();
        await runScan();
        const deadline = status.gracePeriodUntil?.toMillis();
        expect(deadline).toBeGreaterThanOrEqual(before + 30 * 86_400_000);
        expect(deadline).toBeLessThanOrEqual(Date.now() + 30 * 86_400_000);
        expect(status.scheduledGracePeriodUntil).toBeUndefined();
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
    });

    it('clears stale grace state when any Pro subscription continues, regardless of query order', async () => {
        const status = {
            scheduledGracePeriodUntil: Timestamp.fromDate(new Date(Date.now() - 10_000)),
            gracePeriodUntil: Timestamp.fromDate(new Date(Date.now() - 20_000)),
        };

        const { systemDoc } = setupGraceScan(status, [
            { role: 'basic', status: 'active' },
            { role: 'pro', status: 'active', cancel_at_period_end: true, current_period_end: Date.now() + 86_400_000 },
            { role: 'pro', status: 'trialing', cancel_at_period_end: false },
        ]);

        await runScan();
        expect(systemDoc.set).toHaveBeenCalledExactlyOnceWith({
            gracePeriodUntil: 'DELETE_SENTINEL',
            scheduledGracePeriodUntil: 'DELETE_SENTINEL',
            lastDowngradedAt: 'DELETE_SENTINEL',
            claimsReconciliationPendingAt: 'SERVER_TIMESTAMP',
        }, { merge: true });
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
        expect(Claims.reconcileClaims).toHaveBeenCalledWith('user1');
    });

    it('retries renewal claims after grace cleanup commits and reconciliation fails', async () => {
        const status: GraceScanStatus = {
            gracePeriodUntil: Timestamp.fromDate(new Date(Date.now() - 10_000)),
            lastDowngradedAt: 'SERVER_TIMESTAMP',
            claimsUpdatedAt: Timestamp.fromDate(new Date(Date.now() - 20_000)),
        };

        const { systemDoc } = setupGraceScan(status, [
            { role: 'pro', status: 'active', cancel_at_period_end: false },
        ]);

        const reconcile = vi.mocked(Claims.reconcileClaims);
        reconcile.mockRejectedValueOnce(new Error('Transient Auth failure'));
        reconcile.mockImplementationOnce(async () => {
            // Successful reconciliation publishes the claimsUpdatedAt timestamp.
            status.claimsUpdatedAt = Timestamp.now();
            delete status.claimsReconciliationPendingAt;

            return { role: 'pro' };
        });

        await runScan();
        expect(status.gracePeriodUntil).toBeUndefined();
        expect(status.lastDowngradedAt).toBeUndefined();
        expect(status.claimsReconciliationPendingAt).toBeDefined();
        expect(reconcile).toHaveBeenCalledTimes(1);
        expect(systemDoc.set).toHaveBeenCalledTimes(1);

        await runScan();
        expect(reconcile).toHaveBeenCalledTimes(2);
        expect(status.claimsReconciliationPendingAt).toBeUndefined();
        expect(systemDoc.set).toHaveBeenCalledTimes(1);
        expect(mockFirestoreInstance.runTransaction).toHaveBeenCalledTimes(1);

        await runScan();
        expect(reconcile).toHaveBeenCalledTimes(2);
        expect(systemDoc.set).toHaveBeenCalledTimes(1);
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
    });

    it.each(['failed', 'completed', 'acknowledgement delayed'])(
        'keeps a newer renewal pending when an older Free Auth write resumes (renewal: %s)',
        async renewal => {
            const status: GraceScanStatus = {
                gracePeriodUntil: Timestamp.fromDate(new Date(Date.now() - 10_000)),
                lastDowngradedAt: 'SERVER_TIMESTAMP',
                claimsUpdatedAt: Timestamp.fromDate(new Date(Date.now() - 20_000)),
            };

            const { systemDoc, renew, revisionTimestamp } = setupGraceScan(status, [{ role: 'basic', status: 'active' }]);
            // Use the real Auth reconciliation for both the older event and the daily scan.
            vi.mocked(Claims.reconcileClaims).mockRestore();
            const freeStarted = Promise.withResolvers<void>();
            const resumeFree = Promise.withResolvers<void>();
            const paidAckStarted = Promise.withResolvers<void>();
            const resumePaidAck = Promise.withResolvers<void>();
            let failPaidWrite = renewal === 'failed';
            let holdPaidAck = renewal === 'acknowledgement delayed';
            let role = 'free';
            mockSetCustomUserClaims.mockImplementation(async (_uid: string, claims: { stripeRole: string }) => {
                if (claims.stripeRole === 'free') {
                    freeStarted.resolve();
                    await resumeFree.promise;
                } else if (failPaidWrite) {
                    failPaidWrite = false;
                    throw new Error('Transient renewal Auth failure');
                } else if (holdPaidAck) {
                    holdPaidAck = false;
                    const readStatus = systemDoc.get.getMockImplementation();

                    if (!readStatus) throw new Error('Missing status reader');

                    systemDoc.get.mockImplementationOnce(async () => {
                        paidAckStarted.resolve();
                        await resumePaidAck.promise;

                        return readStatus();
                    });
                }

                role = claims.stripeRole;
            });
            const oldRevision = revisionTimestamp();
            const older = Claims.reconcileClaims('user1');
            await Promise.race([freeStarted.promise, older.then(() => { throw new Error('Free reconciliation did not pause'); })]);
            let renewalScan: Promise<void> | undefined;

            try {
                renew([{ role: 'pro', status: 'active', cancel_at_period_end: false }]);
                renewalScan = runScan();

                if (renewal === 'acknowledgement delayed') {
                    await Promise.race([paidAckStarted.promise, renewalScan.then(() => { throw new Error('Paid acknowledgement did not pause'); })]);
                } else {
                    await renewalScan;
                }

                const newerRevision = revisionTimestamp();
                expect(newerRevision.toMillis()).toBe(oldRevision.toMillis());
                expect(newerRevision.nanoseconds).toBeGreaterThan(oldRevision.nanoseconds);
                expect(status.gracePeriodUntil).toBeUndefined();
                expect(status.claimsReconciliationPendingAt !== undefined).toBe(renewal !== 'completed');
            } finally {
                resumeFree.resolve();
                await older;
                resumePaidAck.resolve();
                await renewalScan;
            }

            expect(role).toBe('free');
            expect(status.claimsReconciliationPendingAt).toBeDefined();
            const writesBeforeRetry = systemDoc.set.mock.calls.length;
            await runScan();
            expect(role).toBe('pro');
            expect(status.claimsReconciliationPendingAt).toBeUndefined();
            expect(systemDoc.set).toHaveBeenCalledTimes(writesBeforeRetry + 1);
            await runScan();
            expect(systemDoc.set).toHaveBeenCalledTimes(writesBeforeRetry + 1);
            expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
        },
    );

    it('repairs pending claims for an expired account without connected services', async () => {
        const { systemDoc, disconnect } = setupGraceScan({
            gracePeriodUntil: Timestamp.fromDate(new Date(Date.now() - 10_000)),
            claimsReconciliationPendingAt: Timestamp.now(),
        });

        disconnect();
        await runScan();
        expect(Claims.reconcileClaims).toHaveBeenCalledWith('user1');
        expect(systemDoc.set).not.toHaveBeenCalled();
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
    });

    it('does not rewrite a valid scheduled deadline while paid access is still ending', async () => {
        const periodEnd = Date.now() + 86_400_000;
        const deadline = Timestamp.fromDate(new Date(periodEnd + 30 * 86_400_000));

        const { systemDoc } = setupGraceScan({ scheduledGracePeriodUntil: deadline }, [
            { role: 'pro', status: 'active', cancel_at_period_end: true, current_period_end: periodEnd },
        ]);

        await runScan();
        expect(systemDoc.set).not.toHaveBeenCalled();
        expect(mockFirestoreInstance.runTransaction).not.toHaveBeenCalled();
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
    });

    it('protects complimentary Pro without rewriting a scheduled grace deadline', async () => {
        const { systemDoc } = setupGraceScan({
            complimentaryProUntil: Date.now() + 86_400_000,
            scheduledGracePeriodUntil: Timestamp.fromDate(new Date(Date.now() - 10_000)),
        });

        await runScan();
        expect(systemDoc.set).not.toHaveBeenCalled();
        expect(mockFirestoreInstance.runTransaction).not.toHaveBeenCalled();
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
    });

    it('rechecks entitlement before promoting an expired deadline if renewal races the scan', async () => {
        const deadline = Timestamp.fromDate(new Date(Date.now() - 10_000));
        const { systemDoc, subscriptionQuery } = setupGraceScan({ scheduledGracePeriodUntil: deadline });
        subscriptionQuery.get.mockResolvedValueOnce({ docs: [], empty: true }).mockResolvedValueOnce({
            docs: [{ id: 'renewed', data: () => ({ role: 'pro', status: 'active', cancel_at_period_end: false }) }], empty: false,
        });
        await runScan();
        expect(systemDoc.set).toHaveBeenCalledExactlyOnceWith({
            gracePeriodUntil: 'DELETE_SENTINEL', scheduledGracePeriodUntil: 'DELETE_SENTINEL', lastDowngradedAt: 'DELETE_SENTINEL', claimsReconciliationPendingAt: 'SERVER_TIMESTAMP',
        }, { merge: true });
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
        expect(mockSetCustomUserClaims).not.toHaveBeenCalled();
    });

    it.each([true, false])('does not write or disconnect when the deletion guard skips the account (root exists: %s)', async userExists => {
        const { systemDoc } = setupGraceScan({ scheduledGracePeriodUntil: Timestamp.fromDate(new Date(Date.now() - 10_000)) });
        vi.mocked(DeletionGuard.getUserDeletionGuardStateInTransaction).mockResolvedValueOnce({
            userExists, deletionInProgress: userExists, shouldSkip: true,
        });
        await runScan();
        expect(systemDoc.set).not.toHaveBeenCalled();
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
        expect(Claims.reconcileClaims).not.toHaveBeenCalled();
    });

    it('should skip fail-safe writes and clean orphaned roots when auth user is missing', async () => {
        mockGetUser.mockRejectedValueOnce({ code: 'auth/user-not-found' });

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) return mockQuery([]);

            return mockQuery([]);
        });

        const systemDocSetSpy = vi.fn().mockResolvedValue({});

        const systemDocMock = {
            get: vi.fn().mockResolvedValue({ exists: false, data: () => ({}) }),
            set: systemDocSetSpy,
            ref: { id: 'status' }
        };

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return systemDocMock;

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(systemDocSetSpy).not.toHaveBeenCalled();
        expect(Claims.reconcileClaims).not.toHaveBeenCalled();
        expect(mockFirestoreInstance.doc).toHaveBeenCalledWith('users/user1');
        expect(mockFirestoreInstance.doc).toHaveBeenCalledWith('customers/user1');
        expect(mockRecursiveDelete).toHaveBeenCalledTimes(2);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.COROSAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
    });

    it('should disconnect and clear claims when grace period has expired (free user)', async () => {
        const pastDate = new Date(Date.now() - 100000);
        const systemDoc = mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) });

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1')]);

            if (path.includes('subscriptions')) return mockQuery([]); // No active subs = Free

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return systemDoc;

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        // Expect deauthorize calls
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.COROSAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
        expect(mockSetCustomUserClaims).toHaveBeenCalledWith('user1', { stripeRole: 'free' });
        expect(systemDoc.set).not.toHaveBeenCalled();
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
    });

    it('should disconnect basic users when grace period has expired', async () => {
        const pastDate = new Date(Date.now() - 100000);

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) {
                // Return Basic subscription
                return mockQuery([{ data: () => ({ role: 'basic' }) }]);
            }

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') {
                return mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) });
            }

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        // Should disconnect because grace period expired (Basic is not Pro)
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.COROSAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
    });

    it('should mark subscription-enforcement disconnect pending for retryable partner failures', async () => {
        const pastDate = new Date(Date.now() - 100000);

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) return mockQuery([]);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') {
                return mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) });
            }

            return mockDoc({});
        });

        deauthorizeServiceSpy.mockImplementation(async (_uid: string, serviceName: ServiceNames) => ({
            reason: 'subscription_enforcement',
            tokenCount: 1,
            deletedTokenCount: 0,
            preservedTokenCount: serviceName === ServiceNames.SuuntoApp ? 1 : 0,
            partnerDeauthorizeAttempted: 1,
            partnerDeauthorizeFailed: serviceName === ServiceNames.SuuntoApp ? 1 : 0,
            localCleanupStatus: 'completed',
            connectionStateUpdate: 'unchanged',
            fallbackTokenRootCleanupPerformed: false,
            retryableDisconnectFailures: serviceName === ServiceNames.SuuntoApp
                ? [{ tokenID: 'suunto-token-id', statusCode: 504, errorMessage: 'gateway timeout' }]
                : [],
        }));

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(mockMarkServiceDisconnectPending).toHaveBeenCalledWith(
            'user1',
            ServiceNames.SuuntoApp,
            { tokenID: 'suunto-token-id', statusCode: 504, errorMessage: 'gateway timeout' },
        );
    });

    it('should not reset disconnect retry state when service disconnect is already pending', async () => {
        const pastDate = new Date(Date.now() - 100000);

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) return mockQuery([]);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') {
                return mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) });
            }

            return mockDoc({});
        });

        mockIsServiceDisconnectPendingForUser.mockImplementation(async (_uid: string, serviceName: ServiceNames) => (
            serviceName === ServiceNames.SuuntoApp
        ));

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(deauthorizeServiceSpy).not.toHaveBeenCalledWith('user1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.COROSAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
        expect(mockMarkServiceDisconnectPending).not.toHaveBeenCalled();
    });

    it('should skip deauthorization and event cleanup for Pro users', async () => {
        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) {
                return mockQuery([{ data: () => ({ role: 'pro' }) }]);
            }

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation(() => mockDoc({}));

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
    });

    it('should skip disconnect/claim rewrites for non-connected free users', async () => {
        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === 'users') return mockQuery([mockUserDoc('user2')]);

            if (path.includes('subscriptions')) return mockQuery([]);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user2/system/status') return mockDoc({});

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
        expect(mockSetCustomUserClaims).not.toHaveBeenCalled();
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
    });

    it('should initialize grace period for non-connected users with paid history and no active subscription', async () => {
        const systemDocSetSpy = vi.fn().mockResolvedValue({});

        const systemDocMock = {
            get: vi.fn().mockResolvedValue({ exists: false, data: () => ({}) }),
            set: systemDocSetSpy,
            ref: { id: 'status' }
        };

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === 'users') return mockQuery([mockUserDoc('user3', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) return mockQuery([]);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user3/system/status') return systemDocMock;

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(systemDocSetSpy).toHaveBeenCalledWith(expect.objectContaining({
            gracePeriodUntil: expect.anything(),
            lastDowngradedAt: 'SERVER_TIMESTAMP'
        }), { merge: true });
        expect(Claims.reconcileClaims).toHaveBeenCalledWith('user3');
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
        expect(deauthorizeServiceSpy).not.toHaveBeenCalled();
    });

    it('should paginate across users with document-id cursors', async () => {
        const startAfterSpy = vi.fn().mockReturnThis();
        const firstPageUsers = Array.from({ length: 500 }, (_, index) => mockUserDoc(`user${index}`));
        const secondPageUsers = [mockUserDoc('user500')];
        let userPageCalls = 0;

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === 'users') {
                return {
                    select: vi.fn().mockReturnThis(),
                    orderBy: vi.fn().mockReturnThis(),
                    limit: vi.fn().mockReturnThis(),
                    startAfter: startAfterSpy,
                    get: vi.fn().mockImplementation(async () => {
                        userPageCalls += 1;

                        if (userPageCalls === 1) {
                            return {
                                empty: false,
                                docs: firstPageUsers,
                                forEach: (cb: any) => firstPageUsers.forEach(cb),
                                data: () => ({ count: 0 })
                            };
                        }

                        return {
                            empty: false,
                            docs: secondPageUsers,
                            forEach: (cb: any) => secondPageUsers.forEach(cb),
                            data: () => ({ count: 0 })
                        };
                    })
                };
            }

            if (path.includes('subscriptions')) return mockQuery([]);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation(() => mockDoc({}));

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(startAfterSpy).toHaveBeenCalledTimes(1);
    });

    it('should not query events collection for over-limit free users', async () => {
        const pastDate = new Date(Date.now() - 100000);
        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) return mockQuery([]);

            if (path.includes('events')) throw new Error('events query should not be called');

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') {
                return mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) });
            }

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(mockRecursiveDelete).not.toHaveBeenCalled();
    });

    it('should handle errors gracefully during user processing', async () => {
        // Setup 2 users, one fails
        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }, { id: 'user2' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1'), mockUserDoc('user2')]);

            return mockQuery([]);
        });

        // Mock doc fetch to throw for user1
        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path.includes('user1')) throw new Error('Firestore Error');

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        // user2 should still process (triggering fail-safe setup as fallback for no data)
        expect(mockFirestoreInstance.doc).toHaveBeenCalledWith('users/user2/system/status');
    });

    it('should handle errors during deauthorization steps', async () => {
        const pastDate = new Date(Date.now() - 100000);

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1')]);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation(() =>
            mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) })
        );

        // Make one deauth fail
        deauthorizeServiceSpy.mockImplementation(async (uid: string, service: string) => {
            if (service === ServiceNames.SuuntoApp) throw new Error('Deauth Error');

            return Promise.resolve();
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        // Should have called all deauths despite error
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.COROSAPI);
    });

    it('should continue disconnection when reading expired grace claims fails', async () => {
        const pastDate = new Date(Date.now() - 100000);

        const systemDoc = {
            get: vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({ gracePeriodUntil: Timestamp.fromDate(pastDate) })
            }),
            set: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            ref: { id: 'status' }
        };

        mockGetUser.mockRejectedValueOnce(new Error('auth getUser failed'));

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) return mockQuery([]);

            if (path.includes('events')) return mockQuery([], 10);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return systemDoc;

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(systemDoc.set).not.toHaveBeenCalled();
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.COROSAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
    });

    it('should clean orphaned roots and continue deauthorization when clearing claims hits auth/user-not-found', async () => {
        const pastDate = new Date(Date.now() - 100000);
        const systemDoc = mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) });

        mockGetUser.mockResolvedValueOnce({ customClaims: {} }).mockRejectedValueOnce({ code: 'auth/user-not-found' });

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1', { hasSubscribedOnce: true })]);

            if (path.includes('subscriptions')) return mockQuery([]);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return systemDoc;

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(mockFirestoreInstance.doc).toHaveBeenCalledWith('users/user1');
        expect(mockFirestoreInstance.doc).toHaveBeenCalledWith('customers/user1');
        expect(mockRecursiveDelete).toHaveBeenCalledTimes(2);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.COROSAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
    });

    it('refreshes Auth claims after the expiry transaction to preserve concurrent claim changes', async () => {
        const deadline = Timestamp.fromDate(new Date(Date.now() - 10_000));
        setupGraceScan({ gracePeriodUntil: deadline });
        mockGetUser.mockResolvedValue({
            customClaims: { admin: true, gracePeriodUntil: deadline.toMillis(), feature: 'old', removed: true },
        });
        vi.mocked(DeletionGuard.getUserDeletionGuardStateInTransaction).mockImplementationOnce(async () => {
            mockGetUser.mockResolvedValue({
                customClaims: { admin: false, gracePeriodUntil: deadline.toMillis(), feature: 'updated', added: true },
            });

            return { userExists: true, deletionInProgress: false, shouldSkip: false };
        });

        await runScan();
        expect(mockGetUser).toHaveBeenCalledTimes(2);
        expect(mockSetCustomUserClaims).toHaveBeenCalledExactlyOnceWith('user1', {
            admin: false, feature: 'updated', added: true, stripeRole: 'free',
        });
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
    });

    it('should preserve unrelated claims while clearing subscription access', async () => {
        const pastDate = new Date(Date.now() - 100000);
        const systemDoc = mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) });

        mockGetUser.mockResolvedValue({
            customClaims: {
                admin: true,
                gracePeriodUntil: pastDate.getTime() + 1000,
                someOtherClaim: 'keep-me'
            }
        });

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1')]);

            if (path.includes('subscriptions')) return mockQuery([]);

            if (path.includes('events')) return mockQuery([], 10);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return systemDoc;

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(mockSetCustomUserClaims).toHaveBeenCalledWith('user1', {
            admin: true,
            someOtherClaim: 'keep-me',
            stripeRole: 'free'
        });
        expect(systemDoc.set).not.toHaveBeenCalled();
    });

    it('should fall back to empty claims when the auth user has no custom claims', async () => {
        const pastDate = new Date(Date.now() - 100000);
        const systemDoc = mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) });

        mockGetUser.mockResolvedValue({
            uid: 'user1'
        });

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1')]);

            if (path.includes('subscriptions')) return mockQuery([]);

            if (path.includes('events')) return mockQuery([], 10);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') return systemDoc;

            return mockDoc({});
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(mockSetCustomUserClaims).toHaveBeenCalledWith('user1', {
            stripeRole: 'free'
        });
    });

    it('should continue deauthorization when COROS and Garmin deauth fail', async () => {
        const pastDate = new Date(Date.now() - 100000);

        mockFirestoreInstance.collection.mockImplementation((path: string) => {
            if (path === GARMIN_API_TOKENS_COLLECTION_NAME) return mockQuery([{ id: 'user1' }]);

            if (path === 'users') return mockQuery([mockUserDoc('user1')]);

            if (path.includes('subscriptions')) return mockQuery([]);

            if (path.includes('events')) return mockQuery([], 10);

            return mockQuery([]);
        });

        mockFirestoreInstance.doc.mockImplementation((path: string) => {
            if (path === 'users/user1/system/status') {
                return mockDoc({ gracePeriodUntil: Timestamp.fromDate(pastDate) });
            }

            return mockDoc({});
        });

        deauthorizeServiceSpy.mockImplementation(async (uid: string, service: string) => {
            if (service === ServiceNames.COROSAPI || service === ServiceNames.GarminAPI) {
                throw new Error(`Deauth Error: ${service}`);
            }

            return Promise.resolve();
        });

        const wrapped = enforceSubscriptionLimits as any;
        await wrapped({});

        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.SuuntoApp);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.COROSAPI);
        expect(deauthorizeServiceSpy).toHaveBeenCalledWith('user1', ServiceNames.GarminAPI);
    });
});
