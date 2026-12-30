import { createHash } from 'node:crypto';
import type { UserRecord } from 'firebase-admin/auth';
import { INACTIVITY_MONTHS, LEGACY_INACTIVITY_MONTHS, type InactivityMonths, type InactivityMode } from '../../../shared/admin-inactivity';

export const INACTIVITY_DAY_MS = 86_400_000;
export const INACTIVITY_NOTICE_MS = 30 * INACTIVITY_DAY_MS;
export const INACTIVITY_REMINDER_MS = 7 * INACTIVITY_DAY_MS;
export const INACTIVITY_CONTROL = 'configuration/inactiveAccounts';
export const INACTIVITY_COLLECTION = 'inactivityRetention';
export const INACTIVITY_TEMPLATE = 'account_inactivity_warning';
export const INACTIVITY_REMINDER_TEMPLATE = 'account_inactivity_final_reminder';
export const INACTIVITY_CONTINUATION = `${INACTIVITY_CONTROL}/work/continuation`;
export const INACTIVITY_PAGE_SIZE = 100;
export const INACTIVITY_BUDGET_MS = 240_000;

export type { InactivityMode } from '../../../shared/admin-inactivity';

export function inactivityMode(value: unknown): InactivityMode {
    return value === 'dry-run' || value === 'warnings-only' || value === 'enforce' ? value : 'off';
}

/** Preserve existing notices whose original six-month policy predates the stored field. */
export function parseNoticeInactivityMonths(record: { inactivityMonths?: unknown }): InactivityMonths | null {
    const value = record.inactivityMonths;

    if (value === undefined) return LEGACY_INACTIVITY_MONTHS;

    return value === LEGACY_INACTIVITY_MONTHS || value === INACTIVITY_MONTHS ? value : null;
}

/** Calendar months in UTC, clamping to the destination month's last day. */
export function monthsAfter(time: number, months: InactivityMonths): number {
    const date = new Date(time);
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + months);
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, lastDay));

    return date.getTime();
}

export function timestampMillis(value: unknown): number | null {
    try {
        const n = value && typeof (value as { toMillis?: unknown }).toMillis === 'function'
            ? (value as { toMillis(): number }).toMillis() : NaN;

        // Accept bounded milliseconds, including timestamp adapters that retain
        // submillisecond precision.
        return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
    } catch { return null; }
}

/** The queue time anchors the billing-history check. Acceptance anchors the grace period. */
export function acceptedNoticeDeadline(episode: Record<string, unknown>, now: number): number | null {
    const queued = timestampMillis(episode.queuedAt);
    const accepted = timestampMillis(episode.acceptedAt);
    const deadline = timestampMillis(episode.deleteAfter);

    if (queued === null || accepted === null || queued > accepted || accepted > now
        || deadline === null || deadline < accepted + INACTIVITY_NOTICE_MS) return null;

    return deadline;
}

export function finalReminderDue(episode: Record<string, unknown> | undefined, now: number): boolean {
    if (episode?.state !== 'warned' || episode.reminderMailId !== undefined || episode.reminderQueuedAt !== undefined) return false;
    const deadline = acceptedNoticeDeadline(episode, now);

    return deadline !== null && deadline > now && deadline - now <= INACTIVITY_REMINDER_MS
        && (timestampMillis(episode.expireAt) ?? 0) > now;
}

export function emailFingerprint(email: string): string {
    // Any Auth email edit starts a fresh notice, including case-only edits.
    return createHash('sha256').update(email).digest('hex');
}

export interface InactiveIdentity { activityAt: number; createdAt: number; email: string; emailHash: string }

/** Unknown/malformed dates are never evidence of inactivity. Creation is not a login. */
export function inactiveIdentity(user: UserRecord, now: number, months: InactivityMonths | null = INACTIVITY_MONTHS): InactiveIdentity | null {
    if (months === null || user.disabled || user.tenantId || user.customClaims?.admin === true
        || !user.email || !/^[^\s@]+@[^\s@]+$/.test(user.email)
        || ![undefined, null, 'free'].includes(user.customClaims?.stripeRole)) return null;
    const grace = user.customClaims?.gracePeriodUntil;

    if (grace !== undefined && grace !== null && (typeof grace !== 'number' || !Number.isFinite(grace) || grace > now)) return null;
    const createdAt = Date.parse(user.metadata.creationTime);

    const times = [user.metadata.lastSignInTime, user.metadata.lastRefreshTime]
        .filter((value): value is string => value !== undefined && value !== null);

    if (!Number.isFinite(createdAt) || createdAt > now || !times.length) return null;
    const parsed = times.map(value => Date.parse(value));

    if (parsed.some(value => !Number.isFinite(value) || value < createdAt || value > now)) return null;
    const activityAt = Math.max(...parsed);

    if (monthsAfter(activityAt, months) >= now) return null;

    return { activityAt, createdAt, email: user.email, emailHash: emailFingerprint(user.email) };
}

export function isTerminalSubscription(status: unknown): boolean {
    return status === 'canceled' || status === 'incomplete_expired';
}

/** A successful extension state alone does not prove this recipient was accepted. */
export function warningAcceptedAt(mail: Record<string, any>, uid: string, generation: string,
    email: string, queuedAt: number, now: number): number | null {
    const delivery = mail.delivery;
    const accepted = delivery?.info?.accepted;
    const end = timestampMillis(delivery?.endTime);

    if (mail.uid !== uid || mail.to !== email || mail.template?.name !== INACTIVITY_TEMPLATE
        || mail.inactivity?.generation !== generation || delivery?.state !== 'SUCCESS'
        || !Array.isArray(accepted) || accepted.length !== 1 || typeof accepted[0] !== 'string'
        || accepted[0].trim().toLowerCase() !== email.trim().toLowerCase()
        || !Array.isArray(delivery.info.rejected) || delivery.info.rejected.length
        || (delivery.info.pending !== undefined && (!Array.isArray(delivery.info.pending) || delivery.info.pending.length))
        || end === null || end < queuedAt || end > now) return null;

    return end;
}
