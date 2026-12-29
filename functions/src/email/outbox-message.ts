import type { Firestore } from 'firebase-admin/firestore';
import Handlebars from 'handlebars';
import type { SendMailOptions } from 'nodemailer';
import { z } from 'zod';
import { getUserDeletionRefs, isUserDeletionTombstoneActive } from '../shared/user-deletion-guard';

const documentId = z.string().min(1).refine(value => !value.includes('/') && value !== '.' && value !== '..');
const addresses = z.union([z.string(), z.array(z.string())]);

// Mail documents are server-only. Keep file and URL access disabled even for trusted producers.
const attachments = z.array(z.object({
    filename: z.string().optional(), content: z.string(), encoding: z.enum(['base64', 'utf8']).optional(),
    contentType: z.string().optional(), contentDisposition: z.enum(['attachment', 'inline']).optional(), cid: z.string().optional(),
}).strict());

const content = z.object({ subject: z.string(), html: z.string(), text: z.string(), amp: z.string(), attachments }).partial();

const storedTemplate = z.object({
    subject: z.string().nullish(), html: z.string().nullish(), text: z.string().nullish(), amp: z.string().nullish(),
    attachments: attachments.nullish(),
});

const payload = z.object({
    to: addresses.optional(), cc: addresses.optional(), bcc: addresses.optional(),
    toUids: z.array(documentId).optional(), ccUids: z.array(documentId).optional(), bccUids: z.array(documentId).optional(),
    from: z.string().optional(), replyTo: z.string().optional(), headers: z.record(z.string(), z.string()).optional(),
    message: content.optional(), template: z.object({ name: documentId, data: z.record(z.string(), z.unknown()).optional() }).optional(),
});

const parts = ['subject', 'html', 'text', 'amp'] as const;

async function renderTemplate(db: Firestore, name: string, data: Record<string, unknown> | undefined) {
    const templates = db.collection('email_templates');
    const [snapshot, partials] = await Promise.all([templates.doc(name).get(), templates.where('partial', '==', true).get()]);

    if (!snapshot.exists || snapshot.get('partial')) throw new Error('Email template is unavailable.');
    const source = storedTemplate.parse(snapshot.data());
    const output: z.infer<typeof content> = {};

    for (const part of parts) {
        if (!source[part]) continue;
        const compiler = Handlebars.create();

        for (const partial of partials.docs) {
            const value = partial.get(part);

            if (typeof value === 'string' && value) compiler.registerPartial(partial.id, value);
        }

        output[part] = compiler.compile(source[part], { noEscape: part === 'subject' || part === 'text' })(data);
    }

    if (source.attachments) {
        const rendered = Handlebars.compile(JSON.stringify(source.attachments), { strict: true })(data);
        output.attachments = attachments.parse(JSON.parse(rendered));
    }

    return output;
}

const addressList = (value: string | string[] | undefined): string[] => typeof value === 'string' ? [value] : value ?? [];

export async function prepareOutboxMessage(db: Firestore, data: unknown, attemptId: string): Promise<{
    message: SendMailOptions;
    recipientUids: string[];
}> {
    const mail = payload.parse(data);
    const candidateUids = [...new Set([...(mail.toUids ?? []), ...(mail.ccUids ?? []), ...(mail.bccUids ?? [])])];
    const emails = new Map<string, string>();

    if (candidateUids.length) {
        const refs = candidateUids.map(uid => getUserDeletionRefs(db, uid));

        const [users, tombstones] = await Promise.all([
            db.getAll(...refs.map(ref => ref.userRef), { fieldMask: ['email'] }),
            db.getAll(...refs.map(ref => ref.tombstoneRef), { fieldMask: ['expireAt'] }),
        ]);

        const blocked = new Set(tombstones.filter(doc => doc.exists && isUserDeletionTombstoneActive(doc.data())).map(doc => doc.id));

        for (const user of users) {
            const email = user.get('email');

            if (typeof email === 'string' && email && !blocked.has(user.id)) emails.set(user.id, email);
        }
    }

    const expand = (value: string | string[] | undefined, uids: string[] = []) => [
        ...addressList(value), ...uids.flatMap(uid => emails.get(uid) ?? []),
    ];

    const to = expand(mail.to, mail.toUids);
    const cc = expand(mail.cc, mail.ccUids);
    const bcc = expand(mail.bcc, mail.bccUids);

    if (!to.length && !cc.length && !bcc.length) throw new Error('Email has no recipients.');

    if (!mail.template && !mail.message) throw new Error('Email has no message.');
    const rendered = mail.template ? await renderTemplate(db, mail.template.name, mail.template.data) : undefined;

    return {
        message: {
            ...mail.message, ...rendered, to, cc, bcc, headers: mail.headers,
            from: mail.from || 'hello@quantified-self.io', replyTo: mail.replyTo || 'contact@quantified-self.io',
            messageId: `<${attemptId}@quantified-self.io>`, disableFileAccess: true, disableUrlAccess: true,
        },
        recipientUids: [...emails.keys()],
    };
}
