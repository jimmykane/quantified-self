import * as admin from 'firebase-admin';
import { parseArgs } from 'node:util';
import { hasUnresolvedCorosSleepTime, resolveCorosSleepWallClock, type CorosSleepTiming } from '../../../shared/coros-sleep-time';
import { parseCorosSleepTiming } from '../sleep/coros-sleep-time';
import { z } from 'zod';
import { SLEEP_PROVIDERS } from '../../../shared/sleep';

const MAX_RECORDS = 512;

const HEALTH_REFERENCES_SCHEMA = z.object({ metrics: z.array(z.object({
    kind: z.string(), reference: z.object({ documentId: z.string() }).optional(),
})).optional() });

type HealthReferences = z.infer<typeof HEALTH_REFERENCES_SCHEMA>;

interface AuditOptions { projectId: string; uid: string; date: string; timeZone: string }

export function parseCorosSleepTimezoneAuditOptions(args: readonly string[]): AuditOptions {
    const { values } = parseArgs({ args: [...args], strict: true, options: {
        project: { type: 'string' }, uid: { type: 'string' }, date: { type: 'string' }, 'time-zone': { type: 'string' },
    } });

    const projectId = values.project || '';
    const uid = values.uid || '';
    const date = values.date || '';
    const timeZone = values['time-zone'] || '';

    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) || !uid || uid.includes('/') || uid.length > 128
        || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
        || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date || !timeZone) {
        throw new Error('Provide --project, --uid, --date (YYYY-MM-DD) and the confirmed --time-zone for that night.');
    }

    new Intl.DateTimeFormat('en', { timeZone }).format(0);

    return { projectId, uid, date, timeZone };
}

/** Report-only: each candidate keeps its existing Sleep document ID and linked Health references. */
export function summarizeCorosSleepTimezoneAudit(
    sessions: readonly { id: string; data: CorosSleepTiming }[],
    healthRecords: readonly HealthReferences[],
    timeZone: string,
) {
    const candidateIds = new Set<string>();
    let alreadyResolved = 0;
    let unresolved = 0;

    for (const { id, data } of sessions) {
        if (data.source?.provider !== SLEEP_PROVIDERS.COROSAPI) continue;

        if (!hasUnresolvedCorosSleepTime(data)) {
            alreadyResolved += Number(data.timezoneOffsetSeconds != null);
            unresolved += Number(data.timezoneOffsetSeconds == null);
            continue;
        }

        const timing = resolveCorosSleepWallClock(data, timeZone);
        const receipt = data.source.receivedAtMs;

        if (timing && receipt != null && Number.isSafeInteger(receipt) && timing.endTimeMs <= receipt) candidateIds.add(id);
        else unresolved++;
    }

    const linkedHealthRecords = healthRecords.filter(record => record.metrics?.some(metric =>
        metric.kind === 'sleep_reference' && metric.reference && candidateIds.has(metric.reference.documentId))).length;

    return { proposedCorrections: candidateIds.size, alreadyResolved, unresolved, linkedHealthRecords };
}

export async function auditCorosSleepTimezones(options: AuditOptions, db: admin.firestore.Firestore) {
    const root = db.collection('users').doc(options.uid);

    const [sleep, health] = await Promise.all([
        root.collection('sleepSessions').where('sleepDate', '==', options.date).limit(MAX_RECORDS + 1)
            .select('source.provider', 'source.sourceSessionKey', 'source.receivedAtMs', 'sleepDate', 'startTimeMs', 'endTimeMs', 'timezoneOffsetSeconds', 'isNap').get(),
        root.collection('healthSourceRecords').where('calendarDate', '==', options.date).limit(MAX_RECORDS + 1).select('metrics').get(),
    ]);

    if (sleep.size > MAX_RECORDS || health.size > MAX_RECORDS) throw new Error('Audit exceeded the one-day read limit.');
    const coros = sleep.docs.filter(doc => doc.get('source.provider') === SLEEP_PROVIDERS.COROSAPI);

    const parsed = coros.flatMap(doc => {
        const timing = parseCorosSleepTiming(doc.data());

        return timing ? [{ id: doc.id, data: timing }] : [];
    });

    const summary = summarizeCorosSleepTimezoneAudit(parsed, health.docs.map(doc => HEALTH_REFERENCES_SCHEMA.parse(doc.data())), options.timeZone);

    return { ...summary, unresolved: summary.unresolved + coros.length - parsed.length };
}

async function main() {
    const options = parseCorosSleepTimezoneAuditOptions(process.argv.slice(2));

    if (!admin.apps.length) admin.initializeApp({ projectId: options.projectId });

    if (admin.app().options.projectId !== options.projectId) throw new Error('Firebase project mismatch.');
    const summary = await auditCorosSleepTimezones(options, admin.firestore());
    process.stdout.write(`${JSON.stringify({ projectId: options.projectId, date: options.date, dryRun: true, ...summary })}\n`);
}

if (require.main === module) {
    main().catch(() => {
        process.stderr.write('COROS timezone audit failed. Verify the explicit project, owner, date, time zone and read access.\n');
        process.exitCode = 1;
    });
}
