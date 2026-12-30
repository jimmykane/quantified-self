import type { Auth } from 'firebase-admin/auth';
import { FieldPath, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { INACTIVITY_ADMIN_PAGE_SIZE, INACTIVITY_ADMIN_VIEWS, INACTIVITY_DEFAULT_WARNING_LIMIT, INACTIVITY_DELETION_LIMIT,
    INACTIVITY_MODES, INACTIVITY_WARNING_LIMIT, type InactivityAdminRequest, type InactivityAdminResponse, type InactivityScanStatus } from '../../../shared/admin-inactivity';
import { toEpochMillis } from '../admin/shared/date.utils';
import { getUserSubcollectionCountStats } from '../admin/shared/user-collection-count';
import { DRY_RUN_MATCHES } from './inactivity-dry-run';
import { INACTIVITY_COLLECTION, INACTIVITY_CONTINUATION, INACTIVITY_CONTROL, INACTIVITY_DAY_MS, acceptedNoticeDeadline, inactivityMode, parseNoticeInactivityMonths, timestampMillis, warningAcceptedAt } from './inactivity-policy';

const validUid = (uid: unknown): uid is string => typeof uid === 'string' && uid.length > 0 && uid.length <= 128
    && !uid.includes('/') && uid !== '.' && uid !== '..';

export function inactivityAdminRequest(value: unknown): InactivityAdminRequest {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', 'Choose an account view.');
    const data = value as Record<string, unknown>;

    if (Object.keys(data).some(key => !['view', 'afterUid', 'dryRunId', 'projection', 'accountUids'].includes(key))
        || !INACTIVITY_ADMIN_VIEWS.includes(data.view as InactivityAdminRequest['view'])
        || (data.dryRunId !== undefined && (data.view !== 'eligible' || typeof data.dryRunId !== 'string'
            || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(data.dryRunId)))
        || (data.projection !== undefined && data.projection !== 'login-order')
        || (data.accountUids !== undefined && (!Array.isArray(data.accountUids) || data.accountUids.length > INACTIVITY_ADMIN_PAGE_SIZE
            || !data.accountUids.every(validUid) || new Set(data.accountUids).size !== data.accountUids.length
            || data.projection !== undefined || data.afterUid !== undefined))
        || (data.view === 'eligible' && (data.afterUid !== undefined || (Array.isArray(data.accountUids) && data.accountUids.length > 0)) && !data.dryRunId)
        || (data.afterUid !== undefined && !validUid(data.afterUid))) {
        throw new HttpsError('invalid-argument', 'Invalid account view or cursor.');
    }

    return data as unknown as InactivityAdminRequest;
}

const count = (value: unknown): number => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
const bounded = (value: unknown, maximum: number): boolean => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= maximum;
const date = (snapshot: DocumentSnapshot, key: string) => timestampMillis(snapshot.get(key));

function dailyLimitReached(config: DocumentSnapshot, today: string): boolean {
    const mode = inactivityMode(config.get('mode'));

    if (mode !== 'warnings-only' && mode !== 'enforce') return false;

    if (config.get('lastDailyLimit')) {
        return config.get('lastDailyLimit.day') === today && config.get('lastDailyLimit.mode') === mode
            && config.get('lastDailyLimit.revision') === (config.get('settingsRevision') ?? 0);
    }

    // Earlier workers recorded a denied reservation only in the most recent batch.
    const started = date(config, 'lastStartedAt');
    const finished = date(config, 'lastRun.finishedAt');

    return config.get('lastRun.mode') === mode && count(config.get('lastRun.counts.capped')) > 0
        && started !== null && finished !== null && started >= (date(config, 'settingsUpdatedAt') ?? 0)
        && finished >= started
        && new Date(started).toISOString().slice(0, 10) === today && new Date(finished).toISOString().slice(0, 10) === today;
}

function scanStatus(config: DocumentSnapshot, pending: DocumentSnapshot, now: number, limitReached: boolean): InactivityScanStatus {
    const mode = inactivityMode(config.get('mode'));

    if (mode === 'off') return 'off';
    const settingsChanged = date(config, 'settingsUpdatedAt') ?? 0;
    const started = date(config, 'lastStartedAt') ?? 0;

    if ((date(config, 'leaseUntil') ?? 0) > now) return started >= settingsChanged ? 'scanning' : 'waiting';
    const revision = config.get('settingsRevision') ?? 0;
    const ticketId = pending.get('id');

    if (typeof ticketId === 'string' && ticketId.length && pending.get('mode') === mode && pending.get('revision') === revision)
        return 'continuation-pending';

    const finished = date(config, 'lastRun.finishedAt');
    const currentBatch = finished !== null && finished >= settingsChanged && config.get('lastRun.mode') === mode;

    if (started >= settingsChanged && started > (date(config, 'lastFinishedAt') ?? 0)) return 'incomplete';

    if (currentBatch && config.get('lastRun.outcome') === 'failed') return 'failed';

    const completed = date(config, 'lastScanCompletedAt');
    const scanStarted = date(config, 'scanStartedAt');

    if (completed !== null && completed >= settingsChanged && completed >= (scanStarted ?? 0)
        && !config.get('scanCursor') && !config.get('dryRunDraft')) return 'complete';

    if (limitReached) return 'daily-limit';

    // An active mode can inherit an unfinished inventory from an earlier settings revision.
    return scanStarted !== null && (scanStarted >= settingsChanged || currentBatch) ? 'incomplete' : 'waiting';
}

/** Privileged, bounded projection: Auth supplies current emails; private evidence, leases,
 * mail payloads and billing identities never enter the browser response. No writes. */
export async function readInactivityAdmin(db: Firestore, auth: Pick<Auth, 'getUsers'>,
    request: InactivityAdminRequest, now = Date.now()): Promise<InactivityAdminResponse> {
    const pending = request.view === 'pending-deletion';
    const eligible = request.view === 'eligible';
    const indexing = request.projection === 'login-order';
    const limit = indexing ? 100 : INACTIVITY_ADMIN_PAGE_SIZE; // Firebase Auth getUsers accepts up to 100 identifiers.

    const { config, pendingWork, docs } = await db.runTransaction(async tx => {
        const [config, pendingWork] = await tx.getAll(db.doc(INACTIVITY_CONTROL), db.doc(INACTIVITY_CONTINUATION));
        const report = config.get('lastCompletedDryRun');

        if (eligible && !report) return { config, pendingWork, docs: [] };
        const collection = eligible ? DRY_RUN_MATCHES : INACTIVITY_COLLECTION;
        const pathFor = (uid: string) => pending ? `userDeletionTombstones/${uid}` : `users/${uid}/${collection}/${eligible ? report.slot : 'state'}`;

        if (request.accountUids) {
            if (!request.accountUids.length || (eligible && request.dryRunId !== report.id)) return { config, pendingWork, docs: [] };
            const snapshots = await tx.getAll(...request.accountUids.map(uid => db.doc(pathFor(uid))));

            // The browser's sorted list is a hint. Check current membership before reading Auth or event counts.
            const docs = snapshots.filter(doc => doc.exists && (pending
                ? doc.get('source') === 'inactivity' && doc.get('cleanupStatus') === 'pending'
                : eligible ? doc.get('scanId') === report.id : doc.get('state') === request.view));

            return { config, pendingWork, docs };
        }

        let query = pending
            ? db.collection('userDeletionTombstones').where('source', '==', 'inactivity').where('cleanupStatus', '==', 'pending')
            : db.collectionGroup(collection).where(eligible ? 'scanId' : 'state', '==', eligible ? report.id : request.view);

        query = query.orderBy(FieldPath.documentId()).limit(limit + 1);

        if (indexing) query = query.select('uid');

        // A replacement report starts on page one; never apply another report's cursor.
        if (request.afterUid && (!eligible || request.dryRunId === report.id)) {
            const path = pending ? request.afterUid : `users/${request.afterUid}/${collection}/${eligible ? report.slot : 'state'}`;
            query = query.startAfter(path);
        }

        return { config, pendingWork, docs: (await tx.get(query)).docs };
    }, { readOnly: true });

    const report = config.get('lastCompletedDryRun');

    const selected = docs.slice(0, limit).map(doc => {
        const uid = pending ? doc.id : doc.ref.parent.parent?.id;

        if (!uid) throw new Error('invalid_inactivity_owner');

        if (eligible && doc.ref.path !== `users/${uid}/${DRY_RUN_MATCHES}/${report.slot}`)
            throw new Error('invalid_inactivity_owner');

        if (!eligible && !pending && (doc.ref.path !== `users/${uid}/${INACTIVITY_COLLECTION}/state` || doc.get('uid') !== uid))
            throw new Error('invalid_inactivity_owner');

        return { uid, doc };
    });

    const identities = selected.length ? await auth.getUsers(selected.map(({ uid }) => ({ uid }))) : { users: [] };
    const users = new Map(identities.users.map(user => [user.uid, user]));

    const accounts = indexing ? [] : await Promise.all(selected.map(async ({ uid, doc }) => {
        const user = users.get(uid);
        const queuedAt = date(doc, 'queuedAt');

        let detail = request.view === 'cancelled' ? 'Notice cancelled after eligibility changed.'
            : request.view === 'warned' ? 'Notice accepted; eligibility is checked again before deletion.' : 'Awaiting confirmed warning delivery.';

        if (eligible) detail = 'Eligible for an initial warning at the time of the scan.';
        else if (pending) {
            const created = date(doc, 'createdAt');
            detail = created === null || created + INACTIVITY_DAY_MS < now ? 'Deletion needs operator review.' : 'Deletion initiated; background cleanup is pending.';

            if (doc.get('authDeleteStatus') === 'prepared') detail = created === null || created + INACTIVITY_DAY_MS < now
                ? 'Deletion prepared but not attempted; operator review required.' : 'Deletion prepared; awaiting Auth deletion.';
        } else if ((date(doc, 'expireAt') ?? 0) <= now) detail = 'Evidence expired; a new warning is required.';
        else if (request.view === 'warned' && acceptedNoticeDeadline(doc.data()!, now) === null)
            detail = 'The original warning has invalid timing. A new warning is required before deletion.';
        else if (request.view === 'warned' && date(doc, 'reminderQueuedAt') !== null)
            detail = 'Final reminder queued; the original deletion deadline is unchanged.';
        else if (request.view === 'queued') {
            const mailId = doc.get('mailId');
            const mail = typeof mailId === 'string' && /^inactivity_[A-Za-z0-9-]+$/.test(mailId) ? await db.doc(`mail/${mailId}`).get() : null;

            if (user?.email && queuedAt !== null && warningAcceptedAt(mail?.data() ?? {}, uid, doc.get('generation'), user.email, queuedAt, now) !== null)
                detail = 'Warning accepted; awaiting the next daily check.';
            else if (!mail?.exists || ['ERROR', 'SUCCESS'].includes(mail.get('delivery.state')) || queuedAt === null || queuedAt + INACTIVITY_DAY_MS < now)
                detail = 'Warning delivery unconfirmed; deletion is blocked.';
        }

        const eventCount = (await getUserSubcollectionCountStats(db, uid, 'events')).total;

        return { uid, email: user?.email ?? null, authPresent: !!user, eventCount, queuedAt, acceptedAt: date(doc, 'acceptedAt'),
            deleteAfter: date(doc, 'deleteAfter'), requestedAt: pending ? date(doc, 'createdAt') : null, detail };
    }));

    const warningDailyLimit = config.get('warningDailyLimit') === undefined ? INACTIVITY_DEFAULT_WARNING_LIMIT : config.get('warningDailyLimit');
    const deletionDailyLimit = config.get('deletionDailyLimit') === undefined ? INACTIVITY_DELETION_LIMIT : config.get('deletionDailyLimit');
    const revision = config.get('settingsRevision') === undefined ? 0 : config.get('settingsRevision');
    const lastRunFinishedAt = timestampMillis(config.get('lastRun.finishedAt'));
    const lastRunOutcome = config.get('lastRun.outcome');
    const last = (key: string) => count(config.get(`lastRun.${key}`));
    const today = new Date(now).toISOString().slice(0, 10);
    const limitReached = dailyLimitReached(config, today);

    return {
        settings: { mode: inactivityMode(config.get('mode')), warningDailyLimit: bounded(warningDailyLimit, INACTIVITY_WARNING_LIMIT) ? warningDailyLimit : 0,
            deletionDailyLimit: bounded(deletionDailyLimit, INACTIVITY_DELETION_LIMIT) ? deletionDailyLimit : 0, revision: count(revision) },
        settingsValid: (config.get('mode') === undefined || INACTIVITY_MODES.includes(config.get('mode')))
            && bounded(warningDailyLimit, INACTIVITY_WARNING_LIMIT) && bounded(deletionDailyLimit, INACTIVITY_DELETION_LIMIT) && bounded(revision, Number.MAX_SAFE_INTEGER - 1),
        scanStatus: scanStatus(config, pendingWork, now, limitReached), dailyLimitReached: limitReached,
        running: (date(config, 'leaseUntil') ?? 0) > now,
        lastStartedAt: date(config, 'lastStartedAt'), lastFinishedAt: date(config, 'lastFinishedAt'), lastScanCompletedAt: date(config, 'lastScanCompletedAt'),
        lastCompletedDryRun: report ? { id: report.id, finishedAt: report.finishedAt.toMillis(), eligibleCount: report.eligibleCount,
            inactivityMonths: parseNoticeInactivityMonths(report) } : null,
        budgetDay: today, warningsReserved: config.get('budgetDay') === today ? count(config.get('warnings')) : 0,
        deletionsReserved: config.get('budgetDay') === today ? count(config.get('deletions')) : 0,
        lastRun: lastRunFinishedAt !== null && ['completed', 'failed'].includes(lastRunOutcome) ? {
            finishedAt: lastRunFinishedAt, outcome: lastRunOutcome, queued: last('counts.queued'), accepted: last('counts.accepted'),
            deletionRequested: last('counts.deletion_requested'), blocked: last('counts.blocked'), failed: last('counts.failed'),
            noticeUnconfirmed: last('counts.notice_unconfirmed'), overdue: last('overdue'), reviewRequired: last('reviewRequired'), capped: config.get('lastRun.capped') === true,
        } : null,
        ...(indexing ? { loginOrder: selected.map(({ uid }) => ({
            uid, lastLoginAt: toEpochMillis(users.get(uid)?.metadata?.lastSignInTime),
        })) } : {}),
        accounts, nextUid: docs.length > limit ? selected[selected.length - 1].uid : null,
    };
}
