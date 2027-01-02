import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { calculateGracePeriodEnd } from '../../../shared/limits';

export interface SubscriptionSnapshotLike {
    id: string;
    data(): FirebaseFirestore.DocumentData;
}

export interface CanonicalEndingSubscription {
    subscriptionId: string;
    subscription: FirebaseFirestore.DocumentData;
    currentPeriodEndMs: number;
    scheduledGracePeriodUntil: Timestamp;
}

export function getTimestampMillis(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }

    if (value instanceof Date) {
        const time = value.getTime();

        return Number.isFinite(time) ? time : null;
    }

    if (value && typeof value === 'object' && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
        const time = (value as { toMillis: () => number }).toMillis();

        return Number.isFinite(time) ? time : null;
    }

    if (value && typeof value === 'object' && typeof (value as { toDate?: unknown }).toDate === 'function') {
        const time = (value as { toDate: () => Date }).toDate().getTime();

        return Number.isFinite(time) ? time : null;
    }

    if (value && typeof value === 'object' && 'seconds' in (value as Record<string, unknown>)) {
        const seconds = Number((value as Record<string, unknown>).seconds);
        const nanoseconds = Number((value as Record<string, unknown>).nanoseconds || 0);

        if (Number.isFinite(seconds) && Number.isFinite(nanoseconds)) {
            return Math.floor((seconds * 1000) + (nanoseconds / 1_000_000));
        }
    }

    return null;
}

/** Subscription snapshots supplied here have already been filtered to active/trialing. */
export function hasProSubscription(activeSubscriptions: readonly SubscriptionSnapshotLike[]): boolean {
    return activeSubscriptions.some(doc => doc.data().role === 'pro');
}

type StoredGraceDeadline = FirebaseFirestore.Timestamp | Date | number | string | boolean | FirebaseFirestore.DocumentData | null | undefined;

/** Invalid or out-of-range stored deadlines must not prevent grace recovery. */
export function getGraceDeadlineMillis(value: StoredGraceDeadline): number | null {
    try {
        if (value instanceof Object && 'seconds' in value) {
            const nanoseconds = value.nanoseconds === undefined ? 0 : value.nanoseconds;

            if (!Number.isSafeInteger(value.seconds) || !Number.isInteger(nanoseconds) || nanoseconds < 0 || nanoseconds >= 1_000_000_000) {
                return null;
            }
        }

        const millis = getTimestampMillis(value);

        // Firestore stores timestamps through year 9999; a deadline before the Unix epoch is invalid here.
        return millis !== null && millis >= 0 && millis <= Date.UTC(9999, 11, 31, 23, 59, 59, 999)
            ? Math.floor(millis)
            : null;
    } catch {
        return null;
    }
}

export function getGraceDeadline(value: StoredGraceDeadline): Timestamp | null {
    const millis = getGraceDeadlineMillis(value);

    return millis === null ? null : Timestamp.fromDate(new Date(millis));
}

export function newGracePeriodState(
    systemData: FirebaseFirestore.DocumentData | undefined,
    fallback: Timestamp,
) {
    return {
        gracePeriodUntil: getGraceDeadline(systemData?.scheduledGracePeriodUntil) ?? fallback,
        scheduledGracePeriodUntil: FieldValue.delete(),
        lastDowngradedAt: FieldValue.serverTimestamp(),
    };
}

export function activeSubscriptionGraceState(
    systemData: FirebaseFirestore.DocumentData | undefined,
    activeSubscriptions: readonly SubscriptionSnapshotLike[],
) {
    const scheduledGracePeriodUntil = getCanonicalEndingSubscription(activeSubscriptions)?.scheduledGracePeriodUntil ?? null;
    const storedScheduled = systemData?.scheduledGracePeriodUntil;

    const scheduledChanged = scheduledGracePeriodUntil === null
        ? storedScheduled !== undefined
        : getGraceDeadline(storedScheduled)?.toMillis() !== scheduledGracePeriodUntil.toMillis();

    const update = scheduledChanged || systemData?.gracePeriodUntil !== undefined || systemData?.lastDowngradedAt !== undefined
        ? {
            gracePeriodUntil: FieldValue.delete(),
            scheduledGracePeriodUntil: scheduledGracePeriodUntil ?? FieldValue.delete(),
            lastDowngradedAt: FieldValue.delete(),
            // Renewals must remain retryable until Auth acknowledges this status revision.
            claimsReconciliationPendingAt: FieldValue.serverTimestamp(),
        }
        : null;

    return { scheduledGracePeriodUntil, update };
}

export function isActiveSubscription(
    subscription: FirebaseFirestore.DocumentData | undefined,
): boolean {
    return !!subscription && ['active', 'trialing'].includes(subscription.status);
}

export function getGracePeriodUntilFromSubscriptionPeriodEnd(
    subscription: FirebaseFirestore.DocumentData | undefined,
): Timestamp | null {
    const currentPeriodEndMs = getTimestampMillis(subscription?.current_period_end);

    if (currentPeriodEndMs === null) {
        return null;
    }

    return Timestamp.fromDate(calculateGracePeriodEnd(currentPeriodEndMs));
}

export function getCanonicalEndingSubscription(
    activeSubscriptions: readonly SubscriptionSnapshotLike[],
): CanonicalEndingSubscription | null {
    if (activeSubscriptions.length === 0) {
        return null;
    }

    const endingSubscriptions: CanonicalEndingSubscription[] = [];

    for (const subscriptionDoc of activeSubscriptions) {
        const subscription = subscriptionDoc.data();

        if (subscription.role === 'basic') continue;

        if (!isActiveSubscription(subscription) || subscription.cancel_at_period_end !== true) {
            // At least one active subscription will continue, so the user's paid
            // entitlement is not scheduled to end.
            return null;
        }

        const currentPeriodEndMs = getTimestampMillis(subscription.current_period_end);
        const scheduledGracePeriodUntil = getGracePeriodUntilFromSubscriptionPeriodEnd(subscription);

        if (currentPeriodEndMs === null || !scheduledGracePeriodUntil) {
            // Without a valid end date we cannot promise a canonical deadline.
            return null;
        }

        endingSubscriptions.push({
            subscriptionId: subscriptionDoc.id,
            subscription,
            currentPeriodEndMs,
            scheduledGracePeriodUntil,
        });
    }

    if (endingSubscriptions.length === 0) return null;

    return endingSubscriptions.reduce((latest, candidate) => {
        if (candidate.currentPeriodEndMs !== latest.currentPeriodEndMs) {
            return candidate.currentPeriodEndMs > latest.currentPeriodEndMs ? candidate : latest;
        }

        // Firestore does not guarantee query order here. Use the ID as a stable
        // tie-breaker so every worker selects the same canonical subscription.
        return candidate.subscriptionId > latest.subscriptionId ? candidate : latest;
    });
}
