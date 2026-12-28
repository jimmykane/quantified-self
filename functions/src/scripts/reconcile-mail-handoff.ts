import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { applicationDefault, deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { MAIL_HANDOFF_BATCH_MAX, reconcileMailHandoff } from '../email/outbox-handoff';

const candidateFile = z.array(z.object({
    id: z.string().regex(/^[^/]+$/).refine(id => id !== '.' && id !== '..'),
    seconds: z.number().int().nonnegative(),
    nanoseconds: z.number().int().min(0).max(999_999_999),
}).strict()).min(1).max(MAIL_HANDOFF_BATCH_MAX);

async function main() {
    const { values } = parseArgs({ options: {
        project: { type: 'string' }, 'confirm-project': { type: 'string' }, file: { type: 'string' },
        from: { type: 'string' }, until: { type: 'string' }, owner: { type: 'string' }, apply: { type: 'boolean' },
    } });

    const { project, file, from, until, owner, apply = false } = values;

    if (!project || !/^[a-z][a-z0-9-]+$/.test(project) || !file || !from || !until || (owner !== 'native' && owner !== 'extension')
        || (apply && project !== values['confirm-project'])) throw new Error('Explicit handoff arguments are required.');

    const candidates = candidateFile.parse(JSON.parse(readFileSync(file, 'utf8'))).map(({ id, seconds, nanoseconds }) =>
        ({ id, revision: new Timestamp(seconds, nanoseconds) }));

    const app = initializeApp({ projectId: project, credential: applicationDefault() });

    try {
        const result = await reconcileMailHandoff(getFirestore(app), candidates, {
            owner, from: Timestamp.fromDate(new Date(from)), until: Timestamp.fromDate(new Date(until)), apply,
        });

        console.log(JSON.stringify(result));
    } finally { await deleteApp(app); }
}

main().catch(() => {
    console.error('Mail handoff reconciliation failed. Verify the input, ownership, time window, and project access.');
    process.exitCode = 1;
});
