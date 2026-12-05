import { FieldValue, Timestamp, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { atOrAfter, MAIL_DELIVERY_CONTROL, MAIL_HANDOFF_FIELD, nativeSince } from './outbox-delivery';

export const MAIL_HANDOFF_BATCH_MAX = 25;

export interface HandoffCandidate {
    id: string;
    revision: Timestamp;
}

function firstAttemptUnsent(mail: DocumentSnapshot): boolean {
    const delivery = mail.get('delivery');
    return delivery === undefined || (delivery?.state === 'PENDING' && (delivery.attempts ?? 0) === 0
        && !delivery.info && !delivery.endTime && !delivery.leaseExpireTime
        && !delivery.nativeAttemptId && !delivery.nativeDispatchStartedAt);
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
        const eligible = snapshots.filter(mail => {
            const revision = revisions.get(mail.id);
            const expiresAt = mail.get('expireAt');
            return revision && mail.updateTime?.isEqual(revision) && atOrAfter(revision, options.from) && !atOrAfter(revision, options.until)
                && firstAttemptUnsent(mail)
                && (!(expiresAt instanceof Timestamp) || expiresAt.toMillis() > Date.now());
        });
        if (options.apply) for (const mail of eligible) tx.update(mail.ref, { [MAIL_HANDOFF_FIELD]: FieldValue.serverTimestamp() });
        return { eligible: eligible.length, skipped: refs.length - eligible.length, signaled: options.apply ? eligible.length : 0 };
    });
}
