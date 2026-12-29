import { FieldValue, Timestamp, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { atOrAfter, MAIL_DELIVERY_CONTROL, MAIL_HANDOFF_FIELD, mailAccountOwners, mailOwnersAvailable, nativeSince } from './outbox-delivery';

export const MAIL_HANDOFF_BATCH_MAX = 25;

export interface HandoffCandidate {
    id: string;
    revision: Timestamp;
}

function firstAttemptUnsent(mail: DocumentSnapshot): boolean {
    const delivery = mail.get('delivery');

    return delivery === undefined || (delivery?.state === 'PENDING' && (delivery.attempts ?? 0) === 0
        && !delivery.info && !delivery.endTime && !delivery.leaseExpireTime
        && !delivery.nativeAttemptId && !delivery.nativeDispatchStartedAt && !delivery.nativeDnsFailedAt);
}

function expiredUnsentAttempt(mail: DocumentSnapshot, now: number): number | undefined {
    const delivery = mail.get('delivery');

    if (delivery?.state !== 'PROCESSING' || typeof delivery.nativeAttemptId !== 'string' || !delivery.nativeAttemptId
        || !Number.isSafeInteger(delivery.attempts) || delivery.attempts < 0 || !(delivery.startTime instanceof Timestamp)
        || !(delivery.leaseExpireTime instanceof Timestamp) || delivery.leaseExpireTime.toMillis() > now
        || delivery.info !== undefined || delivery.endTime !== undefined) return undefined;
    const dispatchedAt = delivery.nativeDispatchStartedAt;
    const dnsFailedAt = delivery.nativeDnsFailedAt;

    if (dispatchedAt === undefined) return dnsFailedAt === undefined ? delivery.attempts : undefined;

    return dispatchedAt instanceof Timestamp && atOrAfter(dispatchedAt, delivery.startTime)
        && atOrAfter(dnsFailedAt, dispatchedAt) ? delivery.attempts : undefined;
}

/** Each candidate is pinned to an approved revision inside the reviewed gap. No address or message is logged. */
export async function reconcileMailHandoff(db: Firestore, candidates: HandoffCandidate[], options: {
    owner: 'native' | 'extension'; from: Timestamp; until: Timestamp; apply: boolean;
}): Promise<{ eligible: number; skipped: number; signaled: number }> {
    if (candidates.length === 0 || candidates.length > MAIL_HANDOFF_BATCH_MAX
        || new Set(candidates.map(candidate => candidate.id)).size !== candidates.length
        || atOrAfter(options.from, options.until) || options.until.toMillis() > Date.now()) {
        throw new Error('Invalid handoff candidates or time window.');
    }

    const refs = candidates.map(candidate => db.collection('mail').doc(candidate.id));

    return db.runTransaction(async tx => {
        const control = await tx.get(db.doc(MAIL_DELIVERY_CONTROL));

        if (options.owner === 'native' ? !nativeSince(control) : control.get('owner') !== 'extension') {
            throw new Error('Mail ownership does not match the reviewed handoff.');
        }

        const snapshots = await tx.getAll(...refs);
        const revisions = new Map(candidates.map(candidate => [candidate.id, candidate.revision]));
        const now = Date.now();

        const eligible = (await Promise.all(snapshots.map(async mail => {
            const revision = revisions.get(mail.id);
            const data = mail.data();

            if (!data || !revision || !mail.updateTime?.isEqual(revision) || !atOrAfter(revision, options.from)
                || atOrAfter(revision, options.until) || (data.expireAt instanceof Timestamp && data.expireAt.toMillis() <= now)) return;
            const attempts = expiredUnsentAttempt(mail, now);

            if (attempts === undefined && !firstAttemptUnsent(mail)) return;

            if (!await mailOwnersAvailable(db, tx, mailAccountOwners(mail.id, data))) return;

            return { ref: mail.ref, attempts };
        }))).filter(candidate => candidate !== undefined);

        if (options.apply) for (const { ref, attempts } of eligible) {
            tx.update(ref, {
                [MAIL_HANDOFF_FIELD]: FieldValue.serverTimestamp(),
                // Clear only the claim proven unsent. Preserve the document and earlier attempt count.
                ...(attempts === undefined ? {} : { delivery: {
                    state: attempts === 0 ? 'PENDING' : 'RETRY', attempts, startTime: FieldValue.serverTimestamp(), error: null,
                } }),
            });
        }

        return { eligible: eligible.length, skipped: refs.length - eligible.length, signaled: options.apply ? eligible.length : 0 };
    });
}
