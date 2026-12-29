import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp, type DocumentData, type DocumentSnapshot, type Firestore, type Transaction } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import type { SendMailOptions } from 'nodemailer';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { prepareOutboxMessage } from './outbox-message';

export const MAIL_DELIVERY_CONTROL = 'configuration/mailDelivery';
export const MAIL_OUTBOX_PATH = 'mail/{mailId}';
export const MAIL_HANDOFF_FIELD = 'nativeHandoffAt';
export const MAIL_TIMEOUT_SECONDS = 120;
const LEASE_MS = (MAIL_TIMEOUT_SECONDS + 30) * 1_000;

interface MailAcceptance {
    accepted: string[];
    rejected: string[];
    pending: string[];
    messageId: string;
    response: string;
}

type SendMail = (message: SendMailOptions) => Promise<MailAcceptance>;

export function atOrAfter(value: unknown, boundary: Timestamp): boolean {
    return value instanceof Timestamp && (value.seconds > boundary.seconds
        || value.seconds === boundary.seconds && value.nanoseconds >= boundary.nanoseconds);
}

export function nativeSince(control: DocumentSnapshot): Timestamp | undefined {
    const since = control.get('nativeSince');

    if (control.get('owner') === 'native' && since instanceof Timestamp && since.toMillis() <= Date.now()) return since;

    return undefined;
}

export function isClaimable(data: DocumentData): boolean {
    const delivery = data.delivery;

    if (delivery?.nativeDispatchStartedAt && !delivery.endTime) return false;

    return delivery === undefined || delivery?.state === 'PENDING' || delivery?.state === 'RETRY';
}

function eligibleWrite(mail: DocumentSnapshot, data: DocumentData, before: DocumentSnapshot, since: Timestamp): boolean {
    return isClaimable(data) && (atOrAfter(mail.createTime, since) || atOrAfter(data[MAIL_HANDOFF_FIELD], since)
        || (before.get('delivery.state') === 'ERROR' && ['RETRY', 'PENDING'].includes(data.delivery?.state)
            && atOrAfter(mail.updateTime, since)));
}

export function mailAccountOwners(id: string, data: DocumentData): string[] {
    if (data.template?.name === 'account_deleted_confirmation' && id === `account_deleted_confirmation_${data.uid}`) return [];
    const toUids = Array.isArray(data.toUids) && data.toUids.length === 1 ? data.toUids : [];

    return [...new Set([data.uid, data.marketing?.uid, ...toUids].filter((uid): uid is string =>
        typeof uid === 'string' && uid.length > 0 && !uid.includes('/') && uid !== '.' && uid !== '..'))];
}

export async function mailOwnersAvailable(db: Firestore, tx: Transaction, uids: string[]): Promise<boolean> {
    const states = await Promise.all([...new Set(uids)].map(uid => getUserDeletionGuardStateInTransaction(db, tx, uid)));

    return states.every(state => !state.shouldSkip);
}

function expired(data: DocumentData): boolean {
    return data.expireAt instanceof Timestamp && data.expireAt.toMillis() <= Date.now();
}

function ownedAttempt(mail: DocumentSnapshot, id: string): boolean {
    return mail.get('delivery.state') === 'PROCESSING' && mail.get('delivery.nativeAttemptId') === id;
}

function knownSmtpRejection(error: unknown): boolean {
    // An explicit SMTP negative reply is definitive. A socket failure can lose the final positive DATA reply.
    const code = (error as { responseCode?: unknown } | null)?.responseCode;

    return typeof code === 'number' && code >= 400 && code < 600;
}

function smtpDnsFailure(error: unknown): boolean {
    // The pinned SMTP transport reports EDNS/CONN only during hostname resolution, before opening a socket.
    const failure = error as { code?: unknown; command?: unknown } | null;

    return failure?.code === 'EDNS' && failure.command === 'CONN';
}

export async function processOutboxWrite(db: Firestore, before: DocumentSnapshot, after: DocumentSnapshot,
    createSender: () => SendMail): Promise<void> {
    const eventMail = after.data();

    if (!eventMail || !isClaimable(eventMail)) return;
    const ref = after.ref;
    const control = db.doc(MAIL_DELIVERY_CONTROL);
    const id = randomUUID();

    const claim = await db.runTransaction(async tx => {
        const since = nativeSince(await tx.get(control));

        if (!since) return;
        const mail = await tx.get(ref);
        const data = mail.data();

        if (!data || !after.updateTime || !mail.updateTime?.isEqual(after.updateTime) || !eligibleWrite(mail, data, before, since) || expired(data)) return;
        const owners = mailAccountOwners(mail.id, data);

        if (!await mailOwnersAvailable(db, tx, owners)) return;
        const attempts = data.delivery?.attempts ?? 0;

        if (!Number.isSafeInteger(attempts) || attempts < 0) return;
        const send = createSender();
        tx.update(ref, { delivery: {
            state: 'PROCESSING', attempts, startTime: FieldValue.serverTimestamp(), error: null,
            leaseExpireTime: Timestamp.fromMillis(Date.now() + LEASE_MS), nativeAttemptId: id,
        } });

        return { data, owners, since, send };
    });

    if (!claim) return;

    const updateAttempt = async (patch: DocumentData) => {
        await db.runTransaction(async tx => {
            const mail = await tx.get(ref);

            if (!ownedAttempt(mail, id) || !await mailOwnersAvailable(db, tx, claim.owners)) return;
            tx.update(ref, patch);
        });
    };

    const finish = (result: { state: 'SUCCESS'; info: MailAcceptance } | { state: 'ERROR'; error: string }) => updateAttempt({
        'delivery.state': result.state, 'delivery.attempts': FieldValue.increment(1),
        'delivery.endTime': FieldValue.serverTimestamp(), 'delivery.leaseExpireTime': null,
        ...(result.state === 'SUCCESS' ? { 'delivery.info': result.info } : { 'delivery.error': result.error }),
    });

    let prepared: Awaited<ReturnType<typeof prepareOutboxMessage>>;

    try {
        prepared = await prepareOutboxMessage(db, claim.data, id);
    } catch {
        await finish({ state: 'ERROR', error: 'Could not prepare email.' });

        return;
    }

    const admitted = await db.runTransaction(async tx => {
        const [controlSnapshot, mail] = await Promise.all([tx.get(control), tx.get(ref)]);

        if (!ownedAttempt(mail, id) || expired(mail.data()!)
            || !await mailOwnersAvailable(db, tx, [...claim.owners, ...prepared.recipientUids])) return false;

        if (!nativeSince(controlSnapshot)?.isEqual(claim.since)) {
            // Return a claim that never reached the provider to its earlier queue state.
            tx.update(ref, { delivery: claim.data.delivery ?? FieldValue.delete() });

            return false;
        }

        tx.update(ref, { 'delivery.nativeDispatchStartedAt': FieldValue.serverTimestamp() });

        return true;
    });

    if (!admitted) return;

    let info: MailAcceptance;

    try {
        info = await claim.send(prepared.message);
    } catch (error) {
        if (smtpDnsFailure(error)) {
            await updateAttempt({ 'delivery.nativeDnsFailedAt': FieldValue.serverTimestamp() });
            logger.error('[EmailDelivery] Mail provider hostname could not be resolved.');
        } else if (knownSmtpRejection(error)) {
            await finish({ state: 'ERROR', error: 'Mail provider rejected the attempt.' });
        } else {
            logger.error('[EmailDelivery] Mail provider outcome requires reconciliation.');
        }

        return;
    }

    await finish(info.accepted.length ? { state: 'SUCCESS', info } : { state: 'ERROR', error: 'Mail provider accepted no recipients.' });
}
