import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { createTransport, type SendMailOptions } from 'nodemailer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIL_DELIVERY_CONTROL, MAIL_HANDOFF_FIELD, processOutboxWrite } from './outbox-delivery';
import { reconcileMailHandoff } from './outbox-handoff';
import { newEmailDeliveryFields } from './queue-metadata';

vi.unmock('firebase-admin');

vi.mock('firebase-functions/logger', () => ({ error: vi.fn(), warn: vi.fn() }));

const enabled = !!process.env.FIRESTORE_EMULATOR_HOST && !!process.env.FIREBASE_AUTH_EMULATOR_HOST;

describe.skipIf(!enabled)('native email delivery (demo Firestore and local synthetic transport)', () => {
    let db: admin.firestore.Firestore;
    const stamp = (offset: number) => admin.firestore.Timestamp.fromMillis(Date.now() + offset);
    const inline = { to: 'recipient@example.invalid', message: { subject: 'Test', text: 'Example' } };

    const info = {
        accepted: [inline.to], rejected: [] as string[], pending: [] as string[],
        messageId: '<synthetic@example.invalid>', response: '250 synthetic acceptance',
    };

    const send = vi.fn<(message: SendMailOptions) => Promise<typeof info>>(async () => info);
    const open = vi.fn(() => send);
    const mailRef = () => db.collection('mail').doc(`synthetic-${randomUUID()}`);
    const setOwner = (owner = 'native', nativeSince = stamp(-500)) => db.doc(MAIL_DELIVERY_CONTROL).set({ owner, nativeSince });
    const run = (before: admin.firestore.DocumentSnapshot, after: admin.firestore.DocumentSnapshot) => processOutboxWrite(db, before, after, open);

    const enqueue = async (data: admin.firestore.DocumentData = inline, ref = mailRef()) => {
        const before = await ref.get();
        await ref.create(data);

        return { ref, before, after: await ref.get() };
    };

    beforeAll(() => {
        for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
            if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env[key] || '')) throw new Error('Loopback emulators required.');
        }

        db = admin.initializeApp({ projectId: 'demo-native-mail' }).firestore();
    });
    beforeEach(async () => {
        send.mockReset().mockResolvedValue(info);
        open.mockClear();
        await setOwner();
    });
    afterEach(() => vi.restoreAllMocks());
    afterAll(async () => { await admin.app().delete(); });

    it.each(['missing', 'extension', 'paused', 'invalid', 'future'])('leaves the queue untouched when ownership is %s', async mode => {
        if (mode === 'missing') await db.doc(MAIL_DELIVERY_CONTROL).delete();
        else if (mode === 'invalid') await db.doc(MAIL_DELIVERY_CONTROL).set({ owner: 'native', nativeSince: 'invalid' });
        else if (mode === 'future') await setOwner('native', stamp(3_600_000));
        else await setOwner(mode);
        const { before, after, ref } = await enqueue();
        await run(before, after);
        expect(open).not.toHaveBeenCalled();
        expect((await ref.get()).updateTime).toEqual(after.updateTime);
    });

    it('uses the existing template collection and escapes HTML while preserving text, defaults and recipient roles', async () => {
        const uid = `user-${randomUUID()}`;
        await db.doc(`users/${uid}`).set({ email: 'uid@example.invalid' });
        await db.doc('email_templates/native_test_footer').set({ partial: true, html: '<b>{{person}}</b>', text: '{{person}} footer' });
        await db.doc('email_templates/native_test_welcome').set({ subject: 'Hi {{person}}', text: '{{> native_test_footer}}', html: '{{> native_test_footer}}' });

        const { before, after, ref } = await enqueue({ ...newEmailDeliveryFields(), uid, to: inline.to,
            ccUids: [uid, 'missing-uid'], bcc: ['other@example.invalid'],
            expireAt: stamp(360_000), template: { name: 'native_test_welcome', data: { person: 'A & B' } },
        });

        await run(before, after);
        expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: [inline.to], cc: ['uid@example.invalid'],
            bcc: ['other@example.invalid'], from: 'hello@quantified-self.io', replyTo: 'contact@quantified-self.io',
            subject: 'Hi A & B', text: 'A & B footer', html: '<b>A &amp; B</b>',
        }));
        const delivered = await ref.get();

        for (const field of ['uid', 'expireAt', 'queuedAt', 'template']) expect(delivered.get(field)).toEqual(after.get(field));
        expect(delivered.get('delivery')).toMatchObject({ state: 'SUCCESS', attempts: 1, info,
            leaseExpireTime: null, startTime: expect.any(admin.firestore.Timestamp), endTime: expect.any(admin.firestore.Timestamp) });
    });

    it('keeps the inline marketing sender, replies, MIME parts and one-click unsubscribe headers', async () => {
        const uid = `user-${randomUUID()}`;
        await db.doc(`users/${uid}`).set({ email: inline.to });

        const { before, after } = await enqueue({ ...inline, uid, from: '"Dimitrios, Founder" <updates@quantified-self.io>',
            replyTo: 'Dimitrios <dimitrios@quantified-self.io>', message: { ...inline.message, html: '<p>Example</p>' },
            headers: { 'List-Unsubscribe': '<https://quantified-self.io/email/unsubscribe?test=1>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        });

        await run(before, after);
        const synthetic = createTransport({ streamTransport: true, buffer: true });
        const mime = (await synthetic.sendMail(send.mock.calls[0][0])).message.toString();
        expect(mime).toContain('From: "Dimitrios, Founder" <updates@quantified-self.io>');
        expect(mime).toContain('Reply-To: Dimitrios <dimitrios@quantified-self.io>');
        expect(mime).toContain('To: recipient@example.invalid');
        expect(mime).toContain('List-Unsubscribe: <https://quantified-self.io/email/unsubscribe?test=1>');
        expect(mime).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
        expect(mime).toContain('Content-Type: text/plain');
        expect(mime).toContain('Content-Type: text/html');
    });

    it('claims once for concurrent duplicates and ignores retained terminal mail and stale snapshots', async () => {
        const { before, after, ref } = await enqueue();
        await Promise.all([run(before, after), run(before, after)]);
        expect(send).toHaveBeenCalledTimes(1);
        const terminal = await ref.get();
        await run(after, terminal);
        await run(before, after);
        expect(send).toHaveBeenCalledTimes(1);
        expect((await ref.get()).get('delivery.attempts')).toBe(1);
    }, 30_000);

    it('stores definitive errors and preserves explicit retry and partial SMTP acceptance', async () => {
        const { before, after, ref } = await enqueue();
        send.mockRejectedValueOnce({ responseCode: 550 });
        await run(before, after);
        const rejected = await ref.get();
        expect(rejected.get('delivery')).toMatchObject({ state: 'ERROR', attempts: 1, error: 'Mail provider rejected the attempt.' });
        const partial = { ...info, rejected: ['reject@example.invalid'], pending: ['pending@example.invalid'] };
        send.mockResolvedValueOnce(partial);
        await setOwner('native', stamp(0)); // Existing failed mail predates this ownership period.
        await ref.update({ 'delivery.state': 'RETRY' });
        await run(rejected, await ref.get());
        expect((await ref.get()).get('delivery')).toMatchObject({ state: 'SUCCESS', attempts: 2, info: partial });
    });

    it('records a missing template as a safe delivery error without sending', async () => {
        const { before, after, ref } = await enqueue({ to: inline.to, template: { name: 'missing-template' } });
        await run(before, after);
        expect(send).not.toHaveBeenCalled();
        expect((await ref.get()).get('delivery')).toMatchObject({ state: 'ERROR', attempts: 1, error: 'Could not prepare email.' });
    });

    it('blocks ordinary account mail during deletion and still delivers the explicit deletion confirmation', async () => {
        const uid = `deleted-${randomUUID()}`;
        await db.doc(`userDeletionTombstones/${uid}`).set({});
        const { before, after } = await enqueue({ ...inline, uid });
        await run(before, after);
        expect(open).not.toHaveBeenCalled();
        await db.doc('email_templates/account_deleted_confirmation').set({ subject: 'Account deleted', text: 'Confirmation' });

        const confirmation = await enqueue({ to: inline.to, uid, template: { name: 'account_deleted_confirmation' } },
            db.collection('mail').doc(`account_deleted_confirmation_${uid}`));

        await run(confirmation.before, confirmation.after);
        expect(send).toHaveBeenCalledTimes(1);
        expect((await confirmation.ref.get()).get('delivery.state')).toBe('SUCCESS');
    });

    it('leaves a deleted record deleted when the provider reply arrives', async () => {
        const { before, after, ref } = await enqueue();
        send.mockImplementationOnce(async () => {
            await ref.delete();

            return info;
        });
        await run(before, after);
        expect(send).toHaveBeenCalledTimes(1);
        expect((await ref.get()).exists).toBe(false);
    });

    it('releases a claim when paused before the provider call', async () => {
        const { before, after, ref } = await enqueue({ ...inline, ...newEmailDeliveryFields() });
        const transaction = db.runTransaction.bind(db);
        let calls = 0;
        vi.spyOn(db, 'runTransaction').mockImplementation(async handler => {
            if (++calls === 2) await setOwner('paused');

            return transaction(handler);
        });
        await run(before, after);
        expect(send).not.toHaveBeenCalled();
        expect((await ref.get()).get('delivery')).toEqual(after.get('delivery'));
    });

    it.each([
        { failure: 'interrupted admission', attempts: 0 }, { failure: 'SMTP DNS failure', attempts: 2 },
    ])('requeues an expired claim proven unsent after $failure', async ({ failure, attempts }) => {
        const from = stamp(-60_000);
        const uid = `user-${randomUUID()}`;
        await db.doc(`users/${uid}`).set({ email: inline.to });

        const { before, after, ref } = await enqueue({ ...inline, uid, expireAt: stamp(360_000),
            ...newEmailDeliveryFields(), delivery: { state: attempts ? 'RETRY' : 'PENDING', attempts },
        });

        if (failure === 'interrupted admission') {
            const transaction = db.runTransaction.bind(db);
            let calls = 0;
            vi.spyOn(db, 'runTransaction').mockImplementation(async handler => {
                if (++calls === 2) throw new Error('simulated unavailable admission');

                return transaction(handler);
            });
            await expect(run(before, after)).rejects.toThrow('simulated unavailable admission');
            expect(send).not.toHaveBeenCalled();
        } else {
            send.mockRejectedValueOnce({ code: 'EDNS', command: 'CONN', message: 'private-provider-diagnostic' });
            await run(before, after);
            expect(send).toHaveBeenCalledTimes(1);
        }

        const processing = await ref.get();
        expect(processing.get('delivery')).toMatchObject({ state: 'PROCESSING', attempts });

        if (failure === 'interrupted admission') {
            expect(processing.get('delivery.nativeDispatchStartedAt')).toBeUndefined();
            expect(processing.get('delivery.nativeDnsFailedAt')).toBeUndefined();
        } else {
            expect(processing.get('delivery.nativeDispatchStartedAt')).toBeInstanceOf(admin.firestore.Timestamp);
            expect(processing.get('delivery.nativeDnsFailedAt')).toBeInstanceOf(admin.firestore.Timestamp);
        }

        const review = async (revision: admin.firestore.Timestamp, apply: boolean) => {
            const until = (await db.doc('configuration/testBoundary').set({ observed: randomUUID() })).writeTime;

            return reconcileMailHandoff(db, [{ id: ref.id, revision }], { from, until, owner: 'native', apply });
        };

        expect(await review(processing.updateTime!, true)).toEqual({ eligible: 0, skipped: 1, signaled: 0 });
        await ref.update({ 'delivery.leaseExpireTime': stamp(-1000) });
        const expired = await ref.get();
        expect(await review(processing.updateTime!, true)).toEqual({ eligible: 0, skipped: 1, signaled: 0 });
        expect(await review(expired.updateTime!, false)).toEqual({ eligible: 1, skipped: 0, signaled: 0 });
        expect((await ref.get()).updateTime).toEqual(expired.updateTime);
        expect(await review(expired.updateTime!, true)).toEqual({ eligible: 1, skipped: 0, signaled: 1 });
        expect(await review(expired.updateTime!, true)).toEqual({ eligible: 0, skipped: 1, signaled: 0 });
        const queued = await ref.get();
        expect(queued.get('delivery')).toEqual({ state: attempts ? 'RETRY' : 'PENDING', attempts,
            startTime: expect.any(admin.firestore.Timestamp), error: null });

        for (const field of ['uid', 'expireAt', 'queuedAt', 'message']) expect(queued.get(field)).toEqual(after.get(field));
        await run(expired, queued);
        expect(send).toHaveBeenCalledTimes(failure === 'interrupted admission' ? 1 : 2);
        expect((await ref.get()).get('delivery')).toMatchObject({ state: 'SUCCESS', attempts: attempts + 1 });
    });

    it.each(['lost provider response', 'closed SMTP socket', 'lost Firestore completion'])('holds an ambiguous attempt after %s', async failure => {
        const { before, after, ref } = await enqueue();

        if (failure === 'lost provider response') send.mockRejectedValueOnce({ code: 'ETIMEDOUT', message: 'private-provider-diagnostic' });
        else if (failure === 'closed SMTP socket') send.mockRejectedValueOnce({ code: 'ECONNECTION', command: 'CONN' });
        else {
            const transaction = db.runTransaction.bind(db);
            let calls = 0;
            vi.spyOn(db, 'runTransaction').mockImplementation(async handler => {
                if (++calls === 3) throw new Error('simulated unavailable commit');

                return transaction(handler);
            });
        }

        if (failure === 'lost Firestore completion') await expect(run(before, after)).rejects.toThrow('simulated unavailable commit');
        else await run(before, after);
        const processing = await ref.get();
        expect(processing.get('delivery')).toMatchObject({ state: 'PROCESSING', nativeDispatchStartedAt: expect.any(admin.firestore.Timestamp) });
        expect(processing.get('delivery.endTime')).toBeUndefined();
        await ref.update({ 'delivery.leaseExpireTime': stamp(-1000) });
        await run(processing, await ref.get());
        const expired = await ref.get();
        expect(expired.get('delivery.nativeDnsFailedAt')).toBeUndefined();
        const until = (await db.doc('configuration/testBoundary').set({ observed: randomUUID() })).writeTime;
        expect(await reconcileMailHandoff(db, [{ id: ref.id, revision: expired.updateTime! }], {
            from: stamp(-60_000), until, owner: 'native', apply: true,
        })).toEqual({ eligible: 0, skipped: 1, signaled: 0 });
        expect((await ref.get()).updateTime).toEqual(expired.updateTime);
        await ref.update({ 'delivery.state': 'RETRY' });
        await run(expired, await ref.get());
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('reconciles an exact gap revision in place and leaves terminal, ambiguous and unrelated old records alone', async () => {
        const from = stamp(-10_000);
        const gap = await enqueue({ ...inline, ...newEmailDeliveryFields() });
        const unrelated = await enqueue(inline);
        const terminal = await enqueue({ ...inline, delivery: { state: 'SUCCESS', attempts: 1 } });
        const ambiguous = await enqueue({ ...inline, delivery: { state: 'PROCESSING', attempts: 0, nativeDispatchStartedAt: stamp(-500) } });
        const resetAmbiguous = await enqueue({ ...inline, delivery: { state: 'PENDING', attempts: 0, nativeDispatchStartedAt: stamp(-500) } });
        const obsolete = await enqueue(inline);
        await obsolete.ref.update({ otherWrite: true });
        // Use the last pre-activation revision as the boundary so it is exact at nanosecond precision.
        const until = await db.doc('configuration/testBoundary').set({ recorded: true }).then(result => result.writeTime);
        await setOwner('native', until);
        await run(gap.before, gap.after);
        await run(unrelated.before, unrelated.after);
        expect(send).not.toHaveBeenCalled();
        const refs = [gap, terminal, ambiguous, resetAmbiguous, obsolete].map(item => ({ id: item.ref.id, revision: item.after.updateTime! }));
        const runHandoff = (apply: boolean, owner: 'native' | 'extension' = 'native') => reconcileMailHandoff(db, refs, { from, until, owner, apply });
        expect(await runHandoff(false)).toEqual({ eligible: 1, skipped: 4, signaled: 0 });
        await expect(runHandoff(true, 'extension')).rejects.toThrow('ownership');
        expect((await gap.ref.get()).get(MAIL_HANDOFF_FIELD)).toBeUndefined();
        expect(await runHandoff(true)).toEqual({ eligible: 1, skipped: 4, signaled: 1 });
        await run(gap.after, await gap.ref.get());
        expect(send).toHaveBeenCalledTimes(1);
        expect(await runHandoff(true)).toEqual({ eligible: 0, skipped: 5, signaled: 0 });
        expect((await terminal.ref.get()).updateTime).toEqual(terminal.after.updateTime);
        expect((await ambiguous.ref.get()).updateTime).toEqual(ambiguous.after.updateTime);
        expect((await unrelated.ref.get()).updateTime).toEqual(unrelated.after.updateTime);
    });

    it('requeues an unsent claim for rollback and skips deleted accounts or expired mail', async () => {
        await setOwner('paused');
        const from = stamp(-60_000);

        const delivery = { state: 'PROCESSING', attempts: 1, startTime: stamp(-5000), leaseExpireTime: stamp(-1000),
            nativeAttemptId: randomUUID() };

        const recoverable = await enqueue({ ...inline, delivery });
        const deletingUid = `deleted-${randomUUID()}`;
        await db.doc(`users/${deletingUid}`).set({ email: inline.to });
        await db.doc(`userDeletionTombstones/${deletingUid}`).set({});
        const deleting = await enqueue({ ...inline, uid: deletingUid, delivery });
        const expired = await enqueue({ ...inline, expireAt: stamp(-1000), delivery });
        const candidates = [recoverable, deleting, expired].map(({ ref, after }) => ({ id: ref.id, revision: after.updateTime! }));
        const until = (await db.doc('configuration/testBoundary').set({ observed: randomUUID() })).writeTime;
        await setOwner('extension');
        expect(await reconcileMailHandoff(db, candidates, { from, until, owner: 'extension', apply: true }))
            .toEqual({ eligible: 1, skipped: 2, signaled: 1 });
        const queued = await recoverable.ref.get();
        expect(queued.get('delivery')).toEqual({ state: 'RETRY', attempts: 1,
            startTime: expect.any(admin.firestore.Timestamp), error: null });

        for (const skipped of [deleting, expired]) expect((await skipped.ref.get()).updateTime).toEqual(skipped.after.updateTime);
        await run(recoverable.after, queued);
        expect(send).not.toHaveBeenCalled();
    });

    it('can signal a reviewed rollback revision while native sending is disabled', async () => {
        await setOwner('paused');
        const from = stamp(-10_000);
        const gap = await enqueue({ ...inline, ...newEmailDeliveryFields() });
        const until = (await db.doc('configuration/testBoundary').set({ rollback: true })).writeTime;
        await setOwner('extension');
        expect(await reconcileMailHandoff(db, [{ id: gap.ref.id, revision: gap.after.updateTime! }], {
            from, until, owner: 'extension', apply: true,
        })).toEqual({ eligible: 1, skipped: 0, signaled: 1 });
        const signaled = await gap.ref.get();
        expect(signaled.get(MAIL_HANDOFF_FIELD)).toBeInstanceOf(admin.firestore.Timestamp);
        expect(signaled.get('delivery')).toEqual(gap.after.get('delivery'));
        await run(gap.after, signaled);
        expect(open).not.toHaveBeenCalled();
    });

});
