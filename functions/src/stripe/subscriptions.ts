import { hasComplimentaryPro } from '../../../shared/complimentary-pro';
/**
 * @fileoverview Stripe Subscription Firestore Triggers Module
 *
 * Contains Firestore triggers that respond to subscription document changes.
 * This module is the central orchestrator for subscription state changes,
 * coordinating claims updates, grace periods, and email notifications.
 *
 * ## Architecture Overview
 * ```
 * Stripe Webhook → firestore-stripe-payments extension → customers/{uid}/subscriptions/{id}
 *                                                                    ↓
 *                                                        onSubscriptionUpdated (this module)
 *                                                                    ↓
 *                                          ┌─────────────────────────┼─────────────────────────┐
 *                                          ↓                         ↓                         ↓
 *                                   reconcileClaims()        Grace Period Mgmt      checkAndSendSubscriptionEmails()
 *                                   (claims.ts)              (users/{uid}/system/status)    (email-triggers.ts)
 * ```
 *
 * ## Grace Period System
 * When a user's subscription becomes inactive, they are granted a grace period
 * (defined by `GRACE_PERIOD_DAYS`) before losing access to premium features.
 * This allows time for:
 * - Payment method issues to be resolved
 * - Subscription renewal decisions
 * - Data export before downgrade
 *
 * Grace period data is stored in `users/{uid}/system/status`:
 * - `gracePeriodUntil`: Timestamp when grace period expires
 * - `lastDowngradedAt`: Timestamp of when the downgrade was detected
 * - `scheduledGracePeriodUntil`: Exact future grace deadline promised when cancellation is scheduled
 *
 * ## Orphan Prevention
 * The trigger checks if the user document exists before processing. This prevents
 * creating orphaned subcollections when Stripe webhooks arrive for deleted users.
 *
 * @module stripe/subscriptions
 */

import { basicRetirementPath } from './complimentary-pro';
import { invalidateInactivityWarning } from '../users/inactivity-cancellation';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { reconcileClaims } from './claims';
import { checkAndSendSubscriptionEmails } from './email-triggers';
import {
    GRACE_PERIOD_DAYS,
} from '../../../shared/limits';
import {
    clearServiceDisconnectPending,
    isServiceDisconnectPendingForUser,
} from '../service-disconnect-pending';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import {
    getCanonicalEndingSubscription,
    getGracePeriodUntilFromSubscriptionPeriodEnd,
    getTimestampMillis,
} from './subscription-state';

const USER_DELETION_TOMBSTONES_COLLECTION = 'userDeletionTombstones';

const SUBSCRIPTION_ENFORCED_SERVICE_NAMES: ReadonlyArray<ServiceNames> = [
    ServiceNames.SuuntoApp,
    ServiceNames.COROSAPI,
    ServiceNames.GarminAPI,
    ServiceNames.WahooAPI,
    ServiceNames.GoogleHealthAPI,
];

const clearPendingServiceDisconnectsForRestoredEntitlement = async (
    uid: string,
    reason: 'active_pro_subscription' | 'active_grace_period' | 'complimentary_pro'
): Promise<void> => {
    await Promise.all(SUBSCRIPTION_ENFORCED_SERVICE_NAMES.map(async (serviceName) => {
        try {
            if (!(await isServiceDisconnectPendingForUser(uid, serviceName))) {
                return;
            }

            const clearResult = await clearServiceDisconnectPending(uid, serviceName);

            if (clearResult !== 'cleared' && clearResult !== 'no_pending') {
                logger.warn(`[onSubscriptionUpdated] Pending ${serviceName} disconnect was not cleared for ${uid}.`, {
                    uid,
                    serviceName,
                    reason,
                    clearResult,
                });

                return;
            }

            logger.info(`[onSubscriptionUpdated] Cleared pending ${serviceName} disconnect for ${uid} because entitlement is restored.`, {
                uid,
                serviceName,
                reason,
            });
        } catch (error) {
            logger.error(`[onSubscriptionUpdated] Failed to clear pending ${serviceName} disconnect for restored entitlement on ${uid}.`, error);
        }
    }));
};

const hasActiveDeletionMarker = async (
    deletionMarkerRef: admin.firestore.DocumentReference,
    uid: string,
    logContext: string
): Promise<boolean> => {
    const markerDoc = await deletionMarkerRef.get();

    if (!markerDoc.exists) {
        return false;
    }

    const expireAtMs = getTimestampMillis(markerDoc.data()?.expireAt);

    if (expireAtMs !== null && expireAtMs <= Date.now()) {
        try {
            await deletionMarkerRef.delete();
            logger.info(`[${logContext}] Removed expired user deletion marker for ${uid}.`);
        } catch (error) {
            logger.warn(`[${logContext}] Failed to remove expired user deletion marker for ${uid}. Continuing.`, error);
        }

        return false;
    }

    return true;
};

/**
 * Firestore Trigger: onSubscriptionUpdated
 *
 * Triggered whenever a subscription document is created, updated, or deleted
 * in the `customers/{uid}/subscriptions/{subscriptionId}` collection.
 *
 * ## Trigger Path
 * `customers/{uid}/subscriptions/{subscriptionId}`
 *
 * ## Responsibilities
 * 1. **User Validation**: Verifies the user still exists to prevent orphaned data
 * 2. **Claims Sync**: Calls `reconcileClaims()` to update Firebase Auth custom claims
 * 3. **Grace Period Management**:
 *    - Sets `gracePeriodUntil` when no active subscriptions remain
 *    - Clears grace period when an active subscription is found
 * 4. **Email Notifications**: Delegates to `checkAndSendSubscriptionEmails()` for
 *    welcome, upgrade, downgrade, and cancellation emails
 *
 * ## Processing Flow
 * ```
 * Document Change Detected
 *         ↓
 * Check if user exists → No → Exit (prevent orphans)
 *         ↓ Yes
 * Call reconcileClaims()
 *         ↓
 * Query for active subscriptions
 *         ↓
 * ┌───────┴───────┐
 * ↓               ↓
 * Found        Not Found
 * ↓               ↓
 * Clear Grace    Set Grace Period
 * Period         (if not already set)
 * ↓               ↓
 * └───────┬───────┘
 *         ↓
 * Send Email Notifications
 * ```
 *
 * ## Error Handling
 * - **User Not Found**: Logs warning and exits gracefully
 * - **No Active Subscription**: Sets grace period and role to 'free'
 * - **State Write Errors**: Propagated so processing cannot continue from a partial grace-state update
 *
 * ## Configuration
 * - **Region**: europe-west3
 * - **Document Path**: customers/{uid}/subscriptions/{subscriptionId}
 *
 * @see reconcileClaims - Updates Firebase Auth custom claims
 * @see checkAndSendSubscriptionEmails - Handles email notifications
 * @see GRACE_PERIOD_DAYS - Configuration for grace period duration
 */
export const onSubscriptionUpdated = onDocumentWritten({
    document: 'customers/{uid}/subscriptions/{subscriptionId}',
    secrets: FUNCTION_SECRET_BINDINGS.onSubscriptionUpdated,
    region: 'europe-west3',
    memory: '512MiB',
    concurrency: 5,
    retry: true,
}, async (event) => {
    const uid = event.params.uid;
    const firestore = admin.firestore();
    const userDocRef = firestore.collection('users').doc(uid);
    const deletionMarkerRef = firestore.collection(USER_DELETION_TOMBSTONES_COLLECTION).doc(uid);
    const systemStatusRef = firestore.doc(`users/${uid}/system/status`);
    const beforeSubscription = event.data?.before.data();
    const afterSubscription = event.data?.after.data();

    logger.info(`[onSubscriptionUpdated] Change detected for user ${uid}. Reconciling claims...`);

    // Check if the user document exists before proceeding
    // This prevents creating orphaned subcollections when a user has been deleted
    if (await hasActiveDeletionMarker(deletionMarkerRef, uid, 'onSubscriptionUpdated')) {
        logger.info(`[onSubscriptionUpdated] User ${uid} is marked for deletion. Skipping subscription processing.`);

        return;
    }

    const userDoc = await userDocRef.get();

    if (!userDoc.exists) {
        logger.warn(`[onSubscriptionUpdated] User ${uid} no longer exists in Firestore. Skipping to prevent orphaned subcollections.`);

        return;
    }

    // A brief restored membership between daily scans must invalidate the old notice.
    if (event.data) {
        const changedAt = event.data.after.updateTime?.toMillis() ?? Date.parse(event.time);

        if (!Number.isFinite(changedAt)) throw new Error('subscription_event_time_unavailable');
        await invalidateInactivityWarning(firestore, uid, changedAt);
    }

    let latestReconciledRole: string | null = null;

    try {
        const claimsResult = await reconcileClaims(uid);
        latestReconciledRole = typeof claimsResult?.role === 'string' ? claimsResult.role : null;
    } catch (error: any) {
        if (error.code === 'auth/user-not-found' || error.code === 'not-found' || error.message?.includes('No active subscription found')) {
            logger.info(`[onSubscriptionUpdated] reconcileClaims skipped or failed gracefully for ${uid}: ${error.message || 'not found'}`);
        } else {
            logger.error(`[onSubscriptionUpdated] Initial reconcileClaims failed for ${uid}; retrying the subscription event.`, error);
            throw error;
        }
    }

    // Claims still reconcile against Stripe. The migration cancellation and
    // historical billing events cannot start a second grace period or email.
    const changed = afterSubscription ?? beforeSubscription;

    if (changed?.role === 'basic' || changed?.status === 'canceled') {
        const status = (await systemStatusRef.get()).data();

        if (typeof status?.complimentaryProUntil === 'number') {
            const retirement = await firestore.doc(basicRetirementPath(uid)).get();

            const canceledForMigration = changed.status === 'canceled'
                && retirement.get('terms.subscriptionId') === event.params.subscriptionId;

            const endedAt = getTimestampMillis(changed.ended_at ?? changed.canceled_at);

            const historical = retirement.get('completed') === true
                && (changed.role === 'basic' || endedAt !== null && endedAt <= retirement.get('startedAt'));

            if (canceledForMigration || historical) {
                if (hasComplimentaryPro(status)) {
                    await clearPendingServiceDisconnectsForRestoredEntitlement(uid, 'complimentary_pro');
                }

                return;
            }
        }
    }

    // Historical Basic events still reconcile claims but cannot start or alter grace.
    if (changed?.role === 'basic') return;

    const subscriptionsRef = firestore.collection(`customers/${uid}/subscriptions`);

    const activeSubscriptionsQuery = subscriptionsRef
        .where('status', 'in', ['active', 'trialing']);

    const eventCancellationSubscription = [afterSubscription, beforeSubscription]
        .find(subscription => subscription?.cancel_at_period_end === true);

    const fallbackGracePeriodUntil = getGracePeriodUntilFromSubscriptionPeriodEnd(
        eventCancellationSubscription,
    ) || Timestamp.fromDate(
        new Date(Date.now() + GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000)
    );

    const gracePeriodResult = await firestore.runTransaction(async (transaction) => {
        const deletionGuardPromise = getUserDeletionGuardStateInTransaction(
            firestore,
            transaction,
            uid,
        );

        const [deletionGuard, latestActiveSnapshot, systemDoc] = await Promise.all([
            deletionGuardPromise,
            transaction.get(activeSubscriptionsQuery),
            transaction.get(systemStatusRef),
        ]);

        if (deletionGuard.shouldSkip) {
            return deletionGuard.deletionInProgress
                ? { status: 'skip-deleted-user' as const }
                : { status: 'skip-missing-user' as const };
        }

        const currentSubscriptions = latestActiveSnapshot.empty
            ? [] : latestActiveSnapshot.docs.filter(doc => doc.data().role !== 'basic');

        if (currentSubscriptions.length > 0) {
            const scheduledGracePeriodUntil = getCanonicalEndingSubscription(
                currentSubscriptions,
            )?.scheduledGracePeriodUntil || null;

            transaction.set(systemStatusRef, {
                gracePeriodUntil: FieldValue.delete(),
                scheduledGracePeriodUntil: scheduledGracePeriodUntil
                    || FieldValue.delete(),
                lastDowngradedAt: FieldValue.delete(),
            }, { merge: true });

            return {
                status: 'active' as const,
                scheduledGracePeriodUntil,
            };
        }

        const existingGracePeriodUntil = systemDoc.data()?.gracePeriodUntil;

        if (existingGracePeriodUntil) {
            return {
                status: 'already-set' as const,
                gracePeriodUntil: existingGracePeriodUntil,
            };
        }

        const scheduledGracePeriodUntilMs = getTimestampMillis(systemDoc.data()?.scheduledGracePeriodUntil);

        const gracePeriodUntil = scheduledGracePeriodUntilMs === null
            ? fallbackGracePeriodUntil
            : Timestamp.fromDate(new Date(scheduledGracePeriodUntilMs));

        transaction.set(systemStatusRef, {
            gracePeriodUntil,
            scheduledGracePeriodUntil: FieldValue.delete(),
            lastDowngradedAt: FieldValue.serverTimestamp()
        }, { merge: true });

        return { status: 'set' as const, gracePeriodUntil };
    });

    if (gracePeriodResult.status === 'skip-deleted-user') {
        logger.warn(`[onSubscriptionUpdated] User ${uid} was marked for deletion before updating grace state. Skipping follow-up processing.`);

        return;
    }

    if (gracePeriodResult.status === 'skip-missing-user') {
        logger.warn(`[onSubscriptionUpdated] User ${uid} no longer exists before updating grace state. Skipping to prevent orphaned subcollections.`);

        return;
    }

    if (gracePeriodResult.status === 'active') {
        if (gracePeriodResult.scheduledGracePeriodUntil) {
            logger.info(`[onSubscriptionUpdated] All active subscriptions for ${uid} are scheduled to end. Preserving canonical grace deadline ${gracePeriodResult.scheduledGracePeriodUntil.toDate().toISOString()}.`);
        } else {
            logger.info(`[onSubscriptionUpdated] Continuing active subscription found. Clearing grace state for ${uid}.`);
        }

        const claimsResult = await reconcileClaims(uid);
        latestReconciledRole = typeof claimsResult?.role === 'string' ? claimsResult.role : latestReconciledRole;

        if (latestReconciledRole === 'pro') {
            await clearPendingServiceDisconnectsForRestoredEntitlement(uid, 'active_pro_subscription');
        }
    } else {
        if (gracePeriodResult.status === 'set') {
            logger.info(`[onSubscriptionUpdated] Setting gracePeriodUntil: ${gracePeriodResult.gracePeriodUntil.toDate().toISOString()} for user ${uid}`);
            const claimsResult = await reconcileClaims(uid);
            latestReconciledRole = typeof claimsResult?.role === 'string' ? claimsResult.role : latestReconciledRole;
        }

        const gracePeriodUntilMs = getTimestampMillis(gracePeriodResult.gracePeriodUntil);

        if (gracePeriodUntilMs !== null && gracePeriodUntilMs > Date.now()) {
            await clearPendingServiceDisconnectsForRestoredEntitlement(uid, 'active_grace_period');
        }
    }

    // Check for email triggers (Welcome, Upgrade, Downgrade, Cancellation)
    // using the specific change that triggered this event.
    if (event.data) {
        if (await hasActiveDeletionMarker(deletionMarkerRef, uid, 'onSubscriptionUpdated')) {
            logger.warn(`[onSubscriptionUpdated] User ${uid} was marked for deletion before email processing. Skipping email triggers.`);

            return;
        }

        await checkAndSendSubscriptionEmails(
            uid,
            event.params.subscriptionId,
            beforeSubscription,
            afterSubscription,
            event.id
        );
    }
});
