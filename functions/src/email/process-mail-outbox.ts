import { getFirestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { createTransport } from 'nodemailer';
import { z } from 'zod';
import { SECRET_PARAMS } from '../secrets';
import { MAIL_OUTBOX_PATH, MAIL_TIMEOUT_SECONDS, processOutboxWrite } from './outbox-delivery';

const smtp = SECRET_PARAMS.MAIL_OUTBOX_SMTP;
const secretSchema = z.object({ url: z.string(), password: z.string().min(1) }).strict();

function createSender() {
    const { url, password } = secretSchema.parse(JSON.parse(smtp.value()));
    const connection = new URL(url);

    if (!['smtp:', 'smtps:'].includes(connection.protocol) || !connection.hostname || !connection.username
        || connection.password || connection.search || connection.hash) throw new Error('Invalid mail transport configuration.');

    const transport = createTransport({
        host: connection.hostname, port: connection.port ? Number(connection.port) : undefined,
        secure: connection.protocol === 'smtps:', requireTLS: true,
        auth: { user: decodeURIComponent(connection.username), pass: password },
        connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 30_000,
        disableFileAccess: true, disableUrlAccess: true,
    });

    return async (message: Parameters<typeof transport.sendMail>[0]) => {
        const info = await transport.sendMail(message);

        return {
            accepted: info.accepted.map(String), rejected: info.rejected.map(String), pending: (info.pending ?? []).map(String),
            messageId: info.messageId, response: info.response,
        };
    };
}

export const processMailOutbox = onDocumentWritten({
    document: MAIL_OUTBOX_PATH, database: '(default)', region: 'europe-west3', memory: '256MiB',
    timeoutSeconds: MAIL_TIMEOUT_SECONDS, retry: false, secrets: [smtp],
}, async event => {
    if (!event.data) return;

    try {
        await processOutboxWrite(getFirestore(), event.data.before, event.data.after, createSender);
    } catch {
        // SDK, template and provider errors can contain mail data or credentials.
        logger.error('[EmailDelivery] Mail worker could not commit processing.');
    }
});
