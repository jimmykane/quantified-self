import { Timestamp } from 'firebase-admin/firestore';

/**
 * Global Time-To-Live (TTL) configuration for the project.
 * All values are specified in DAYS.
 */
export const TTL_CONFIG = {
    MAIL_IN_DAYS: 90,
    QUEUE_ITEM_IN_DAYS: 7,
    ACTIVITY_SEND_QUEUE_IN_DAYS: 30,
    MANUAL_RECONCILIATION_IN_DAYS: 30,
    EVENT_MERGE_OPERATION_IN_DAYS: 7,
    PENDING_DISCONNECT_QUEUE_ITEM_IN_DAYS: 35,
    ORPHANED_TOKEN_IN_DAYS: 90,
    FAILED_JOBS_IN_DAYS: 30,
    SPORTS_LIB_REPARSE_JOBS_IN_DAYS: 30,
    ASSISTANT_CONVERSATIONS_IN_DAYS: 7,
    ACTIVITY_SYNC_OUTBOUND_FINGERPRINT_IN_DAYS: 120,
} as const;


/**
 * Helper to calculate a Firestore Timestamp for expiration based on days from now.
 * @param days - Number of days from now when the document should expire
 * @returns Firestore Timestamp
 */
export function getExpireAtTimestamp(days: number, nowMs = Date.now()): Timestamp {
    const expiresAt = new Date(nowMs + days * 24 * 60 * 60 * 1000);

    return Timestamp.fromDate(expiresAt);
}

export function manualReconciliationRetention(nowMs = Date.now()) {
    return {
        manualReconciliationRequiredAt: nowMs,
        expireAt: getExpireAtTimestamp(TTL_CONFIG.MANUAL_RECONCILIATION_IN_DAYS, nowMs),
    };
}

/** Restore expiry on completed legacy rows while preserving valid admission deadlines. */
export function missingQueueExpiryFields(expireAt: Timestamp | Date | undefined, days: number) {
    if (expireAt instanceof Date || typeof expireAt?.toMillis === 'function') return {};

    return { expireAt: getExpireAtTimestamp(days) };
}
