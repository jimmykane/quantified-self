import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { roleWithComplimentaryPro } from '../../../shared/complimentary-pro';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { deauthorizeServiceForSubscriptionEnforcement } from '../OAuth2';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { reconcileClaims } from '../stripe/claims';
import { activeSubscriptionGraceState, getGraceDeadline, hasProSubscription, newGracePeriodState } from '../stripe/subscription-state';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { TokenNotFoundError } from '../utils';
import {
    isServiceDisconnectPendingForUser,
    markServiceDisconnectPending,
} from '../service-disconnect-pending';

import { SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME } from '../suunto/constants';
import { COROSAPI_ACCESS_TOKENS_COLLECTION_NAME } from '../coros/constants';
import { GARMIN_API_TOKENS_COLLECTION_NAME } from '../garmin/constants';
import { GOOGLE_HEALTH_TOKENS } from '../google-health/constants';
import { WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME } from '../wahoo/constants';
import { calculateGracePeriodEnd } from '../../../shared/limits';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';

const USER_PROCESS_BATCH_SIZE = 10;
const USER_SCAN_PAGE_SIZE = 500;

const SERVICES_TO_DEAUTHORIZE: ReadonlyArray<ServiceNames> = [
    ServiceNames.SuuntoApp,
    ServiceNames.COROSAPI,
    ServiceNames.GarminAPI,
    ServiceNames.WahooAPI,
    ServiceNames.GoogleHealthAPI,
];

/**
 * Disconnects external services (Garmin, Suunto, COROS) for users who have no active pro subscription.
 * Iterates through all connected tokens to ensure strict enforcement.
 */
export const enforceSubscriptionLimits = onSchedule({
    region: FUNCTIONS_REGION,
    secrets: FUNCTION_SECRET_BINDINGS.enforceSubscriptionLimits,
    schedule: 'every 24 hours',
    memory: '1GiB',
    timeoutSeconds: 540,
}, async (_event) => {
    const connectedUserIds = await getConnectedUserIds();
    logger.info(`Found ${connectedUserIds.size} users with connected services.`);
    const pendingConnectedUserIds = new Set(connectedUserIds);

    let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;

    while (true) {
        let query = admin.firestore()
            .collection('users')
            .select('hasSubscribedOnce')
            .orderBy(FieldPath.documentId())
            .limit(USER_SCAN_PAGE_SIZE);

        if (cursor) {
            query = query.startAfter(cursor);
        }

        const snapshot = await query.get();

        if (snapshot.empty) {
            break;
        }

        const users = snapshot.docs.map((doc) => ({
            uid: doc.id,
            hasConnectedServices: connectedUserIds.has(doc.id),
            hasPaidHistory: doc.data()?.hasSubscribedOnce === true,
            userExists: true
        }));

        users.forEach((user) => pendingConnectedUserIds.delete(user.uid));

        for (let i = 0; i < users.length; i += USER_PROCESS_BATCH_SIZE) {
            const batch = users.slice(i, i + USER_PROCESS_BATCH_SIZE);
            await Promise.all(batch.map(async (user) => {
                try {
                    await processUser(user.uid, user.hasConnectedServices, user.hasPaidHistory, user.userExists);
                } catch (err) {
                    logger.error(`Error processing user ${user.uid}`, err);
                }
            }));
        }

        if (snapshot.docs.length < USER_SCAN_PAGE_SIZE) {
            break;
        }

        cursor = snapshot.docs[snapshot.docs.length - 1];
    }

    if (pendingConnectedUserIds.size > 0) {
        logger.info(`Found ${pendingConnectedUserIds.size} connected-service users without users/{uid} doc. Processing token cleanup.`);

        const orphanUsers = Array.from(pendingConnectedUserIds).map((uid) => ({
            uid,
            hasConnectedServices: true,
            hasPaidHistory: false,
            userExists: false
        }));

        for (let i = 0; i < orphanUsers.length; i += USER_PROCESS_BATCH_SIZE) {
            const batch = orphanUsers.slice(i, i + USER_PROCESS_BATCH_SIZE);
            await Promise.all(batch.map(async (user) => {
                try {
                    await processUser(user.uid, user.hasConnectedServices, user.hasPaidHistory, user.userExists);
                } catch (err) {
                    logger.error(`Error processing connected token cleanup for user ${user.uid}`, err);
                }
            }));
        }
    }
});

async function getConnectedUserIds(): Promise<Set<string>> {
    const userIDs = new Set<string>();

    const garminSnapshot = await admin.firestore().collection(GARMIN_API_TOKENS_COLLECTION_NAME).get();
    garminSnapshot.forEach(doc => userIDs.add(doc.id));

    const suuntoSnapshot = await admin.firestore().collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME).get();
    suuntoSnapshot.forEach(doc => userIDs.add(doc.id));

    const corosSnapshot = await admin.firestore().collection(COROSAPI_ACCESS_TOKENS_COLLECTION_NAME).get();
    corosSnapshot.forEach(doc => userIDs.add(doc.id));

    const wahooSnapshot = await admin.firestore().collection(WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME).get();
    wahooSnapshot.forEach(doc => userIDs.add(doc.id));
    const googleSnapshot = await admin.firestore().collection(GOOGLE_HEALTH_TOKENS).get();
    googleSnapshot.forEach(doc => userIDs.add(doc.id));

    return userIDs;
}

async function getUserEntitlementState(uid: string, transaction?: FirebaseFirestore.Transaction) {
    const db = admin.firestore();
    const systemRef = db.doc(`users/${uid}/system/status`);

    const activeSubscriptionsQuery = db.collection(`customers/${uid}/subscriptions`)
        .where('status', 'in', ['active', 'trialing']);

    const [systemDoc, activeSubSnapshot] = await Promise.all([
        transaction ? transaction.get(systemRef) : systemRef.get(),
        transaction ? transaction.get(activeSubscriptionsQuery) : activeSubscriptionsQuery.get(),
    ]);

    const systemData = systemDoc.data();
    const activeSubscriptions = activeSubSnapshot.docs;
    const hasActiveSubscription = hasProSubscription(activeSubscriptions);

    return {
        systemData,
        activeSubscriptions,
        hasActiveSubscription,
        isPro: roleWithComplimentaryPro(hasActiveSubscription ? 'pro' : 'free', systemData) === 'pro',
    };
}

type EntitlementState = Awaited<ReturnType<typeof getUserEntitlementState>>;

type EnforcementPlan = {
    action: 'skip' | 'reconcile' | 'disconnect';
    update?: FirebaseFirestore.DocumentData;
};

function planEnforcement(
    state: EntitlementState,
    hasConnectedServices: boolean,
    hasPaidHistory: boolean,
    userExists: boolean,
): EnforcementPlan {
    const { systemData, activeSubscriptions, hasActiveSubscription, isPro } = state;
    const claimsPending = userExists && systemData?.claimsReconciliationPendingAt !== undefined;

    if (isPro) {
        // A missed renewal event may have left an old grace deadline behind.
        // Recompute only when grace state already exists; ordinary Pro users need no write.
        if (userExists && hasActiveSubscription && (systemData?.gracePeriodUntil !== undefined
            || systemData?.scheduledGracePeriodUntil !== undefined || systemData?.lastDowngradedAt !== undefined)) {
            const { update } = activeSubscriptionGraceState(systemData, activeSubscriptions);

            if (update) return { action: 'reconcile', update };
        }

        // A previous renewal committed its grace cleanup but has not finished Auth reconciliation.
        if (claimsPending && hasActiveSubscription) return { action: 'reconcile' };

        return { action: 'skip' };
    }

    const gracePeriodUntil = getGraceDeadline(systemData?.gracePeriodUntil);
    const now = Date.now();

    if (gracePeriodUntil) {
        if (gracePeriodUntil.toMillis() > now) return { action: 'reconcile' };
        // Keep the expired deadline as evidence this downgrade already received grace.
        // Clearing it would initialize a new grace period on the next daily run.

        if (hasConnectedServices) return { action: 'disconnect' };

        return { action: claimsPending ? 'reconcile' : 'skip' };
    }

    const scheduledDeadline = getGraceDeadline(systemData?.scheduledGracePeriodUntil);
    const eligibleForFallback = systemData?.basicRetirementCompleted !== true && (hasConnectedServices || hasPaidHistory);

    if (userExists && (scheduledDeadline || eligibleForFallback)) {
        const update = newGracePeriodState(systemData, Timestamp.fromDate(calculateGracePeriodEnd(now)));

        return {
            action: update.gracePeriodUntil.toMillis() > now || !hasConnectedServices ? 'reconcile' : 'disconnect',
            update,
        };
    }

    if (hasConnectedServices) return { action: 'disconnect' };

    return { action: claimsPending ? 'reconcile' : 'skip' };
}

function isAuthUserNotFoundError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
        return false;
    }

    const authError = error as {
        code?: string;
        errorInfo?: {
            code?: string;
        };
    };

    return authError.code === 'auth/user-not-found' || authError.errorInfo?.code === 'auth/user-not-found';
}

function isTokenNotFoundError(error: unknown): boolean {
    if (error instanceof TokenNotFoundError) {
        return true;
    }

    if (!error || typeof error !== 'object') {
        return false;
    }

    return (error as { name?: string }).name === 'TokenNotFoundError';
}

async function deauthorizeConnectedServicesBestEffort(uid: string): Promise<void> {
    for (const serviceName of SERVICES_TO_DEAUTHORIZE) {
        try {
            if (await isServiceDisconnectPendingForUser(uid, serviceName)) {
                logger.info(`[enforceSubscriptionLimits] ${serviceName} disconnect already pending for ${uid}; waiting for retry worker.`);
                continue;
            }

            const outcome = await deauthorizeServiceForSubscriptionEnforcement(uid, serviceName);
            const retryableFailure = outcome.retryableDisconnectFailures?.[0];

            if (retryableFailure) {
                const didMarkPending = await markServiceDisconnectPending(uid, serviceName, retryableFailure);

                if (!didMarkPending) {
                    logger.warn(`[enforceSubscriptionLimits] Skipped pending ${serviceName} disconnect mark for ${uid} because the user is missing or deletion is in progress.`);
                    continue;
                }

                logger.warn(`[enforceSubscriptionLimits] ${serviceName} disconnect pending for ${uid} after retryable partner failure.`, {
                    serviceName,
                    uid,
                    tokenID: retryableFailure.tokenID,
                    statusCode: retryableFailure.statusCode,
                });
            }
        } catch (error) {
            if (isTokenNotFoundError(error)) {
                logger.info(`[enforceSubscriptionLimits] No ${serviceName} tokens found for ${uid} during cleanup.`);
                continue;
            }

            logger.error(`[enforceSubscriptionLimits] Error deauthorizing ${serviceName} for ${uid}`, error);
        }
    }
}

async function cleanupOrphanedUserRoots(uid: string): Promise<void> {
    const db = admin.firestore();

    const roots = [
        db.doc(`users/${uid}`),
        db.doc(`customers/${uid}`)
    ];

    for (const root of roots) {
        try {
            await db.recursiveDelete(root);
            logger.info(`[enforceSubscriptionLimits] Recursively deleted orphaned path ${root.path} for missing Auth user ${uid}.`);
        } catch (error) {
            logger.error(`[enforceSubscriptionLimits] Error recursively deleting orphaned path ${root.path} for ${uid}`, error);
        }
    }
}

async function reconcileClaimsWithMissingAuthCleanup(uid: string, hasConnectedServices: boolean): Promise<boolean> {
    try {
        await reconcileClaims(uid);

        return true;
    } catch (error) {
        if (!isAuthUserNotFoundError(error)) {
            throw error;
        }

        logger.warn(`[enforceSubscriptionLimits] Auth user ${uid} not found during claim reconciliation. Cleaning orphaned Firestore roots.`);

        if (hasConnectedServices) {
            await deauthorizeConnectedServicesBestEffort(uid);
        }

        await cleanupOrphanedUserRoots(uid);

        return false;
    }
}

async function ensureAuthUserExistsForEnforcement(uid: string, hasConnectedServices: boolean): Promise<boolean> {
    try {
        await admin.auth().getUser(uid);

        return true;
    } catch (error) {
        if (!isAuthUserNotFoundError(error)) {
            throw error;
        }

        logger.warn(`[enforceSubscriptionLimits] Auth user ${uid} not found before enforcement. Cleaning orphaned Firestore roots.`);

        if (hasConnectedServices) {
            await deauthorizeConnectedServicesBestEffort(uid);
        }

        await cleanupOrphanedUserRoots(uid);

        return false;
    }
}

async function processUser(uid: string, hasConnectedServices: boolean, hasPaidHistory: boolean, userExists: boolean) {
    const db = admin.firestore();
    const state = await getUserEntitlementState(uid);
    let plan = planEnforcement(state, hasConnectedServices, hasPaidHistory, userExists);

    if (userExists && (plan.update || plan.action === 'disconnect')) {
        let authUserExists = false;

        try {
            authUserExists = await ensureAuthUserExistsForEnforcement(uid, hasConnectedServices);

            if (!authUserExists) return;
        } catch (error) {
            if (plan.update) throw error;
            logger.error(`Error reading claims for ${uid}`, error);
        }

        // Only accounts requiring a state change or disconnection pay for a re-read.
        // Recheck the latest subscription set, status and deletion guard together.
        plan = await db.runTransaction(async transaction => {
            const [guard, latestState] = await Promise.all([
                getUserDeletionGuardStateInTransaction(db, transaction, uid),
                getUserEntitlementState(uid, transaction),
            ]);

            if (guard.shouldSkip) return { action: 'skip' };

            const latestPlan = planEnforcement(latestState, hasConnectedServices, hasPaidHistory, true);

            if (latestPlan.update) {
                if (!authUserExists) return { action: 'skip' };
                transaction.set(db.doc(`users/${uid}/system/status`), latestPlan.update, { merge: true });
            }

            return latestPlan;
        });

        if (plan.action === 'disconnect' && authUserExists) {
            try {
                // The transaction may have waited or retried. Preserve claims as they exist at the write boundary.
                const authUser = await admin.auth().getUser(uid);
                const { gracePeriodUntil: _expiredGrace, ...claims } = authUser.customClaims ?? {};
                await admin.auth().setCustomUserClaims(uid, { ...claims, stripeRole: 'free' });
            } catch (error) {
                if (isAuthUserNotFoundError(error)) {
                    logger.warn(`[enforceSubscriptionLimits] Auth user ${uid} not found while clearing claims. Cleaning orphaned Firestore roots.`);
                    await cleanupOrphanedUserRoots(uid);
                } else {
                    logger.error(`Error clearing claims for ${uid}`, error);
                }
            }
        }
    }

    if (plan.action === 'reconcile') {
        await reconcileClaimsWithMissingAuthCleanup(uid, hasConnectedServices);
    } else if (plan.action === 'disconnect') {
        logger.info(`Disconnecting services for user ${uid} (No active pro status and grace period expired).`);
        await deauthorizeConnectedServicesBestEffort(uid);
    }

    // Event pruning disabled: we retain historical events after grace-period expiry.
}
