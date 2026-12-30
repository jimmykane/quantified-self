import { hasUnchangedNonActivitySources, isNonActivitySkipReason } from '../reparse/non-activity-sources';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { emitReparseMonitoring, monitorReparseAttempt, monitorReparseEnqueue } from '../reparse/monitoring';
import * as admin from 'firebase-admin';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import {
    SPORTS_LIB_REPARSE_AUTO_TOO_HEAVY_DURATION_MS,
    SPORTS_LIB_REPARSE_FAILURE_REASONS,
    SPORTS_LIB_REPARSE_HEAVY_REASONS,
    SPORTS_LIB_REPARSE_HEAVY_SAFE_RUNTIME_BUDGET_MS,
    SPORTS_LIB_REPARSE_JOBS_COLLECTION,
    SPORTS_LIB_REPARSE_NORMAL_SAFE_RUNTIME_BUDGET_MS,
    SPORTS_LIB_REPARSE_PROCESSING_TIERS,
    ReparseStatusWrite,
    extractSourceFiles,
    SportsLibReparseJob,
    classifySportsLibReparseVersionDisposition,
    getSportsLibReparseFailureReason,
    getSportsLibReparseEventDurationMs,
    isReparsePersistenceSkippedForUserDeletionError,
    isSportsLibReparseDurationHeavy,
    isSportsLibReparseTerminalFailureMessage,
    isSportsLibReparseTooHeavyForAutomaticReparse,
    reparseEventFromOriginalFiles,
    resolveRuntimeSportsLibVersion,
    resolveTargetSportsLibVersion,
    writeReparseStatus,
} from '../reparse/sports-lib-reparse.service';
import { CLOUD_TASK_RETRY_CONFIG, REPARSE_HEAVY_TASK_RETRY_CONFIG } from '../shared/queue-config';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import {
    REPARSE_PROCESSING_HEAVY_TASK_RATE_LIMITS,
    REPARSE_PROCESSING_HEAVY_TASK_RUNTIME_OPTIONS,
    REPARSE_PROCESSING_TASK_RUNTIME_OPTIONS,
} from '../shared/activity-processing-config';
import { enqueueSportsLibReparseHeavyTask } from '../shared/cloud-tasks';
import { getUserDeletionGuardState, UserDeletionGuardReadError } from '../shared/user-deletion-guard';

interface SportsLibReparseTaskPayload {
    jobId: string;
}

type SportsLibReparseWorkerTier = 'normal' | 'heavy';

class SportsLibReparseSkippedForUserDeletionError extends Error {
    readonly name = 'SportsLibReparseSkippedForUserDeletionError';

    constructor(
        readonly jobId: string,
        readonly uid: string,
        readonly phase: string,
    ) {
        super(`Skipping sports-lib reparse job ${jobId} for deleted/deleting user ${uid} during ${phase}.`);
    }
}

function getJobRef(jobId: string): admin.firestore.DocumentReference {
    return admin.firestore().collection(SPORTS_LIB_REPARSE_JOBS_COLLECTION).doc(jobId);
}

function getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }

    return `${error}`;
}

function getJobLastError(job: SportsLibReparseJob): string {
    return `${job.lastError || ''}`;
}

function isUserDeletionGuardReadError(error: unknown): error is UserDeletionGuardReadError {
    return error instanceof UserDeletionGuardReadError
        || (error instanceof Error && error.name === 'UserDeletionGuardReadError');
}

async function markJobFailed(
    jobRef: admin.firestore.DocumentReference,
    errorMessage: string,
    options?: { clearEnqueuedAt?: boolean; failureReason?: string; terminalFailure?: boolean },
): Promise<void> {
    const isTerminalFailure = options?.terminalFailure === true;
    await jobRef.set({
        status: 'failed',
        updatedAt: FieldValue.serverTimestamp(),
        processedAt: FieldValue.serverTimestamp(),
        lastError: errorMessage,
        failureReason: options?.failureReason || FieldValue.delete(),
        terminalFailure: isTerminalFailure ? true : FieldValue.delete(),
        terminalFailureAt: isTerminalFailure
            ? FieldValue.serverTimestamp()
            : FieldValue.delete(),
        ...(options?.clearEnqueuedAt ? { enqueuedAt: FieldValue.delete() } : {}),
    }, { merge: true });
}

async function markJobSuperseded(
    jobRef: admin.firestore.DocumentReference,
    runtimeSportsLibVersion: string,
): Promise<void> {
    await jobRef.set({
        status: 'superseded',
        updatedAt: FieldValue.serverTimestamp(),
        processedAt: FieldValue.serverTimestamp(),
        supersededAt: FieldValue.serverTimestamp(),
        supersededBySportsLibVersion: runtimeSportsLibVersion,
        lastError: FieldValue.delete(),
        failureReason: FieldValue.delete(),
        terminalFailure: FieldValue.delete(),
        terminalFailureAt: FieldValue.delete(),
    }, { merge: true });
}

async function deleteJobForUserDeletion(
    jobRef: admin.firestore.DocumentReference,
    jobId: string,
    job: SportsLibReparseJob,
    phase: string,
): Promise<void> {
    await admin.firestore().recursiveDelete(jobRef);
    logger.info('[sports-lib-reparse-worker] Deleted reparse job because the account is unavailable for reprocessing.', {
        jobId,
        uid: job.uid,
        eventId: job.eventId,
        phase,
    });
}

async function writeWorkerReparseStatus(
    job: SportsLibReparseJob,
    jobId: string,
    payload: ReparseStatusWrite,
): Promise<boolean> {
    try {
        await writeReparseStatus(job.uid, job.eventId, payload);

        return true;
    } catch (error) {
        if (isReparsePersistenceSkippedForUserDeletionError(error)) {
            logger.info('[sports-lib-reparse-worker] Skipping status write because the event or user is missing or account deletion is in progress.', {
                jobId,
                uid: job.uid,
                eventId: job.eventId,
            });

            return false;
        }

        throw error;
    }
}

async function resolveJobEventDurationMs(job: SportsLibReparseJob): Promise<number | null> {
    if (typeof job.eventDurationMs === 'number' && Number.isFinite(job.eventDurationMs)) {
        return job.eventDurationMs;
    }

    const eventPath = job.eventPath || `users/${job.uid}/events/${job.eventId}`;
    const eventSnapshot = await admin.firestore().doc(eventPath).get();

    if (!eventSnapshot.exists) {
        return null;
    }

    return getSportsLibReparseEventDurationMs(eventSnapshot.data() as Record<string, unknown>);
}

function getReparseTaskSafeRuntimeBudgetMs(workerTier: SportsLibReparseWorkerTier): number {
    return workerTier === 'heavy'
        ? SPORTS_LIB_REPARSE_HEAVY_SAFE_RUNTIME_BUDGET_MS
        : SPORTS_LIB_REPARSE_NORMAL_SAFE_RUNTIME_BUDGET_MS;
}

function getDurationTooHeavyForAutomaticReparseErrorMessage(eventDurationMs: number): string {
    const limitText = SPORTS_LIB_REPARSE_AUTO_TOO_HEAVY_DURATION_MS === null
        ? 'disabled'
        : `${SPORTS_LIB_REPARSE_AUTO_TOO_HEAVY_DURATION_MS}ms`;

    return '[sports-lib-reparse] Event duration '
        + `${eventDurationMs}ms is too heavy for automatic reparse; `
        + `limit is ${limitText}.`;
}

function getPreviousHeavyAttemptTooHeavyErrorMessage(eventDurationMs: number | null): string {
    const eventDurationText = typeof eventDurationMs === 'number' && Number.isFinite(eventDurationMs)
        ? `${eventDurationMs}ms`
        : 'unknown duration';

    return '[sports-lib-reparse] Previous heavy reparse attempt did not complete before retry '
        + `for event duration ${eventDurationText}; marking as too heavy for automatic reparse.`;
}

async function assertUserDeletionAllowed(job: SportsLibReparseJob, jobId: string, phase: string): Promise<void> {
    try {
        const deletionGuard = await getUserDeletionGuardState(admin.firestore(), job.uid);

        if (!deletionGuard.shouldSkip && !deletionGuard.demo) {
            return;
        }

        logger.info('[sports-lib-reparse-worker] Skipping job because the account is unavailable for reprocessing.', {
            jobId,
            uid: job.uid,
            eventId: job.eventId,
            phase,
            userExists: deletionGuard.userExists,
            deletionInProgress: deletionGuard.deletionInProgress,
        });
        throw new SportsLibReparseSkippedForUserDeletionError(jobId, job.uid, phase);
    } catch (error) {
        if (error instanceof SportsLibReparseSkippedForUserDeletionError) {
            throw error;
        }

        throw new UserDeletionGuardReadError(job.uid, 'sports_lib_reparse_worker', error);
    }
}

async function shouldSkipForUserDeletion(job: SportsLibReparseJob, jobId: string, phase: string): Promise<boolean> {
    try {
        await assertUserDeletionAllowed(job, jobId, phase);

        return false;
    } catch (error) {
        if (error instanceof SportsLibReparseSkippedForUserDeletionError) {
            return true;
        }

        throw error;
    }
}

async function requeueHeavyFromNormalWorker(
    jobRef: admin.firestore.DocumentReference,
    jobId: string,
    job: SportsLibReparseJob,
    eventDurationMs: number,
): Promise<void> {
    const deleteForUserDeletion = (phase: string) => deleteJobForUserDeletion(jobRef, jobId, job, phase);

    try {
        if (await shouldSkipForUserDeletion(job, jobId, 'before_heavy_requeue')) {
            await deleteForUserDeletion('before_heavy_requeue');

            return;
        }
    } catch (error) {
        if (isUserDeletionGuardReadError(error)) {
            await markJobFailed(jobRef, getErrorMessage(error));
        }

        throw error;
    }

    await jobRef.set({
        status: 'pending',
        processingTier: SPORTS_LIB_REPARSE_PROCESSING_TIERS.Heavy,
        heavyReason: SPORTS_LIB_REPARSE_HEAVY_REASONS.Duration,
        eventDurationMs,
        updatedAt: FieldValue.serverTimestamp(),
        enqueuedAt: FieldValue.serverTimestamp(),
        processedAt: FieldValue.delete(),
        lastError: FieldValue.delete(),
        failureReason: FieldValue.delete(),
        terminalFailure: FieldValue.delete(),
        terminalFailureAt: FieldValue.delete(),
    }, { merge: true });

    let taskCreated = false;

    try {
        if (await shouldSkipForUserDeletion(job, jobId, 'before_heavy_task_enqueue')) {
            await deleteForUserDeletion('before_heavy_task_enqueue');

            return;
        }

        taskCreated = await monitorReparseEnqueue('heavy', () => job.sourceRetryGeneration
            ? enqueueSportsLibReparseHeavyTask(jobId, { taskNameSuffix: `source-${job.sourceRetryGeneration}` })
            : enqueueSportsLibReparseHeavyTask(jobId));
    } catch (error) {
        const errorMessage = getErrorMessage(error);
        await markJobFailed(jobRef, errorMessage, { clearEnqueuedAt: true });
        throw error;
    }

    if (!taskCreated) {
        const errorMessage = `Heavy reparse task was not created because a task name already exists for job ${jobId}.`;

        try {
            if (await shouldSkipForUserDeletion(job, jobId, 'before_heavy_task_not_created_write')) {
                await deleteForUserDeletion('before_heavy_task_not_created_write');

                return;
            }
        } catch (error) {
            if (isUserDeletionGuardReadError(error)) {
                await markJobFailed(jobRef, getErrorMessage(error), { clearEnqueuedAt: true });
            }

            throw error;
        }

        await markJobFailed(jobRef, errorMessage, { clearEnqueuedAt: true });
        logger.warn('[sports-lib-reparse-worker] Marked heavy-routed job failed because task creation returned false.', {
            jobId,
            uid: job.uid,
            eventId: job.eventId,
            eventDurationMs,
            error: errorMessage,
        });

        return;
    }

    logger.info('[sports-lib-reparse-worker] Requeued long-duration job to heavy worker.', {
        jobId,
        uid: job.uid,
        eventId: job.eventId,
        eventDurationMs,
        taskCreated,
    });
}

async function markJobTooHeavyForAutomaticReparse(
    jobRef: admin.firestore.DocumentReference,
    jobId: string,
    job: SportsLibReparseJob,
    targetSportsLibVersion: string,
    eventDurationMs: number | null,
    errorMessage: string,
): Promise<void> {
    const failureReason = SPORTS_LIB_REPARSE_FAILURE_REASONS.TooHeavyForAutoReparse;

    const statusWritten = await writeWorkerReparseStatus(job, jobId, {
        status: 'failed',
        reason: failureReason,
        targetSportsLibVersion,
        checkedAt: FieldValue.serverTimestamp(),
        lastError: errorMessage,
        terminalFailure: true,
        terminalFailureAt: FieldValue.serverTimestamp(),
    });

    if (!statusWritten) {
        await deleteJobForUserDeletion(jobRef, jobId, job, 'too_heavy_status_write_skipped');

        return;
    }

    await markJobFailed(jobRef, errorMessage, {
        terminalFailure: true,
        failureReason,
    });
    logger.warn('[sports-lib-reparse-worker] Marked heavy reparse job as too heavy for automatic reparse.', {
        jobId,
        uid: job.uid,
        eventId: job.eventId,
        eventDurationMs: eventDurationMs ?? null,
        maxAutomaticEventDurationMs: SPORTS_LIB_REPARSE_AUTO_TOO_HEAVY_DURATION_MS ?? null,
        failureReason,
    });
}

async function processSportsLibReparseTaskRequest(
    request: { data: SportsLibReparseTaskPayload },
    workerTier: SportsLibReparseWorkerTier,
): Promise<void> {
    const startedAtMs = Date.now();
    const payload = request.data as SportsLibReparseTaskPayload;
    const jobId = payload?.jobId;

    if (!jobId) {
        throw new Error('Missing jobId in sports-lib reparse task payload.');
    }

    const jobRef = getJobRef(jobId);
    const snapshot = await jobRef.get();

    if (!snapshot.exists) {
        logger.warn(`[sports-lib-reparse-worker] Job ${jobId} not found. Skipping.`);

        return;
    }

    const job = snapshot.data() as SportsLibReparseJob;
    const deleteForUserDeletion = (phase: string) => deleteJobForUserDeletion(jobRef, jobId, job, phase);

    if (job.status === 'completed' || job.status === 'superseded') {
        logger.info(`[sports-lib-reparse-worker] Job ${jobId} already ${job.status}. Skipping.`);

        return;
    }

    if (job.status === 'failed'
        && (job.terminalFailure === true || isSportsLibReparseTerminalFailureMessage(getJobLastError(job)))) {
        logger.info('[sports-lib-reparse-worker] Job already has a terminal failure. Skipping.', {
            jobId,
            uid: job.uid,
            eventId: job.eventId,
            lastError: getJobLastError(job),
        });

        return;
    }

    try {
        if (await shouldSkipForUserDeletion(job, jobId, 'start')) {
            await deleteForUserDeletion('start');

            return;
        }
    } catch (error) {
        if (isUserDeletionGuardReadError(error)) {
            await markJobFailed(jobRef, getErrorMessage(error));
        }

        throw error;
    }

    const runtimeSportsLibVersion = resolveRuntimeSportsLibVersion();
    const targetSportsLibVersion = job.targetSportsLibVersion || resolveTargetSportsLibVersion();
    let versionDisposition: ReturnType<typeof classifySportsLibReparseVersionDisposition>;

    try {
        versionDisposition = classifySportsLibReparseVersionDisposition(
            targetSportsLibVersion,
            runtimeSportsLibVersion,
        );
    } catch (error) {
        const errorMessage = getErrorMessage(error);
        await markJobFailed(jobRef, errorMessage, { terminalFailure: true });
        logger.error('[sports-lib-reparse-worker] Invalid sports-lib version metadata.', {
            jobId,
            uid: job.uid,
            eventId: job.eventId,
            targetSportsLibVersion,
            runtimeSportsLibVersion,
            error: errorMessage,
        });

        return;
    }

    if (versionDisposition === 'target_superseded') {
        await markJobSuperseded(jobRef, runtimeSportsLibVersion);
        emitReparseMonitoring({ tier: workerTier, event: 'job_commit', outcome: 'superseded' });
        logger.info('[sports-lib-reparse-worker] Job superseded by newer sports-lib runtime.', {
            jobId,
            uid: job.uid,
            eventId: job.eventId,
            targetSportsLibVersion,
            supersededBySportsLibVersion: runtimeSportsLibVersion,
        });

        return;
    }

    if (versionDisposition === 'runtime_behind') {
        const errorMessage = `[sports-lib-reparse-worker] Runtime sports-lib version "${runtimeSportsLibVersion}" `
            + `is behind job target "${targetSportsLibVersion}". Retrying after rollout.`;

        logger.warn(errorMessage, {
            jobId,
            uid: job.uid,
            eventId: job.eventId,
            targetSportsLibVersion,
            runtimeSportsLibVersion,
        });
        throw new Error(errorMessage);
    }

    // A crash after the guarded status commit must not turn a verified skip into
    // a heavy timeout failure. This recovery read applies only to interrupted attempts.
    if (job.status === 'processing' && (job.attemptCount || 0) > 0) {
        const [event, status] = await Promise.all([
            admin.firestore().doc(`users/${job.uid}/events/${job.eventId}`).get(),
            admin.firestore().doc(`users/${job.uid}/events/${job.eventId}/metaData/reparseStatus`).get(),
        ]);

        const savedStatus = status.data();
        const checkedAt = savedStatus?.checkedAt;

        // The guarded status commit completes this attempt even if its sources
        // subsequently change. Finish the old skip; the scheduler will invalidate
        // its assessment and dispatch the replacement with a fresh task generation.
        // Compare full server timestamps so an older attempt within the same ms
        // cannot bypass the heavy interruption guard.
        const skipCommittedDuringAttempt = savedStatus?.status === 'skipped'
            && isNonActivitySkipReason(savedStatus.reason)
            && savedStatus.nonActivitySources?.schemaVersion === 1
            && savedStatus.targetSportsLibVersion === targetSportsLibVersion
            && checkedAt instanceof Timestamp && job.updatedAt instanceof Timestamp
            && (checkedAt.seconds > job.updatedAt.seconds
                || (checkedAt.seconds === job.updatedAt.seconds && checkedAt.nanoseconds >= job.updatedAt.nanoseconds));

        if (event.exists && (skipCommittedDuringAttempt
            || await hasUnchangedNonActivitySources(savedStatus, extractSourceFiles(event.data() || {})))) {
            if (await shouldSkipForUserDeletion(job, jobId, 'before_recovered_skip')) {
                await deleteForUserDeletion('before_recovered_skip');

                return;
            }

            await jobRef.set({ status: 'completed', skipReason: savedStatus?.reason,
                processedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
                lastError: FieldValue.delete(), failureReason: FieldValue.delete(),
                terminalFailure: FieldValue.delete(), terminalFailureAt: FieldValue.delete(),
            }, { merge: true });
            emitReparseMonitoring({ tier: workerTier, event: 'job_commit', outcome: 'skipped' });
            logger.info('[sports-lib-reparse-worker] Recovered committed non-activity skip.', { jobId, reason: savedStatus?.reason });

            return;
        }
    }

    if (workerTier === 'normal') {
        if (job.processingTier === SPORTS_LIB_REPARSE_PROCESSING_TIERS.Heavy) {
            logger.info('[sports-lib-reparse-worker] Normal worker skipping job already marked for heavy processing.', {
                jobId,
                uid: job.uid,
                eventId: job.eventId,
                heavyReason: job.heavyReason || null,
            });

            return;
        }

        const eventDurationMs = await resolveJobEventDurationMs(job);

        if (isSportsLibReparseDurationHeavy(eventDurationMs)) {
            await requeueHeavyFromNormalWorker(jobRef, jobId, job, eventDurationMs as number);

            return;
        }
    } else {
        const eventDurationMs = await resolveJobEventDurationMs(job);
        const previousHeavyAttemptDidNotComplete = job.status === 'processing' && (job.attemptCount || 0) > 0;
        const durationIsTooHeavy = isSportsLibReparseTooHeavyForAutomaticReparse(eventDurationMs);

        if (durationIsTooHeavy || previousHeavyAttemptDidNotComplete) {
            try {
                if (await shouldSkipForUserDeletion(job, jobId, 'before_too_heavy_status_write')) {
                    await deleteForUserDeletion('before_too_heavy_status_write');

                    return;
                }
            } catch (error) {
                if (isUserDeletionGuardReadError(error)) {
                    await markJobFailed(jobRef, getErrorMessage(error));
                }

                throw error;
            }

            try {
                await markJobTooHeavyForAutomaticReparse(
                    jobRef,
                    jobId,
                    job,
                    targetSportsLibVersion,
                    eventDurationMs,
                    durationIsTooHeavy
                        ? getDurationTooHeavyForAutomaticReparseErrorMessage(eventDurationMs as number)
                        : getPreviousHeavyAttemptTooHeavyErrorMessage(eventDurationMs),
                );
            } catch (error) {
                if (isUserDeletionGuardReadError(error)) {
                    await markJobFailed(jobRef, getErrorMessage(error));
                }

                throw error;
            }

            return;
        }
    }

    const nextAttemptCount = (job.attemptCount || 0) + 1;
    const safeRuntimeBudgetMs = getReparseTaskSafeRuntimeBudgetMs(workerTier);
    await jobRef.set({
        status: 'processing',
        processingTier: workerTier === 'heavy'
            ? SPORTS_LIB_REPARSE_PROCESSING_TIERS.Heavy
            : (job.processingTier || SPORTS_LIB_REPARSE_PROCESSING_TIERS.Normal),
        attemptCount: nextAttemptCount,
        updatedAt: FieldValue.serverTimestamp(),
        failureReason: FieldValue.delete(),
        terminalFailure: FieldValue.delete(),
        terminalFailureAt: FieldValue.delete(),
    }, { merge: true });

    logger.info('[sports-lib-reparse-worker] Job started.', {
        jobId,
        uid: job.uid,
        eventId: job.eventId,
        processingTier: workerTier,
        attemptCount: nextAttemptCount,
        targetSportsLibVersion,
        runtimeSportsLibVersion,
        heavyReason: job.heavyReason || null,
        safeRuntimeBudgetMs,
    });

    try {
        const reparseResult = await reparseEventFromOriginalFiles(job.uid, job.eventId, {
            mode: 'reimport',
            targetSportsLibVersion,
            deadlineMs: startedAtMs + safeRuntimeBudgetMs,
            beforePersist: () => assertUserDeletionAllowed(job, jobId, 'before_persist'),
        });

        if (await shouldSkipForUserDeletion(job, jobId, 'before_status_write')) {
            await deleteForUserDeletion('before_status_write');

            return;
        }

        if (reparseResult.status === 'skipped') {
            const statusWritten = await writeWorkerReparseStatus(job, jobId, {
                status: 'skipped',
                reason: reparseResult.reason,
                nonActivitySources: reparseResult.nonActivitySources || FieldValue.delete(),
                lastError: FieldValue.delete(),
                targetSportsLibVersion,
                checkedAt: FieldValue.serverTimestamp(),
                terminalFailure: FieldValue.delete(),
                terminalFailureAt: FieldValue.delete(),
            });

            if (!statusWritten) {
                await deleteForUserDeletion('status_write_skipped');

                return;
            }
        } else {
            const statusWritten = await writeWorkerReparseStatus(job, jobId, {
                status: 'completed',
                reason: FieldValue.delete(),
                nonActivitySources: FieldValue.delete(),
                targetSportsLibVersion,
                checkedAt: FieldValue.serverTimestamp(),
                processedAt: FieldValue.serverTimestamp(),
                lastError: '',
                terminalFailure: FieldValue.delete(),
                terminalFailureAt: FieldValue.delete(),
            });

            if (!statusWritten) {
                await deleteForUserDeletion('status_write_skipped');

                return;
            }
        }

        await jobRef.set({
            status: 'completed',
            skipReason: reparseResult.status === 'skipped' ? reparseResult.reason : FieldValue.delete(),
            processedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            lastError: FieldValue.delete(),
            failureReason: FieldValue.delete(),
            terminalFailure: FieldValue.delete(),
            terminalFailureAt: FieldValue.delete(),
        }, { merge: true });

        emitReparseMonitoring({ tier: workerTier, event: 'job_commit', outcome: reparseResult.status === 'skipped' ? 'skipped' : 'completed' });
        logger.info('[sports-lib-reparse-worker] Job completed.', {
            jobId,
            uid: job.uid,
            eventId: job.eventId,
            processingTier: workerTier,
            durationMs: Date.now() - startedAtMs,
            resultStatus: reparseResult.status,
            resultReason: reparseResult.reason || null,
            sourceFilesCount: reparseResult.sourceFilesCount,
            parsedActivitiesCount: reparseResult.parsedActivitiesCount,
            staleActivitiesDeleted: reparseResult.staleActivitiesDeleted,
        });
    } catch (error) {
        if (error instanceof SportsLibReparseSkippedForUserDeletionError) {
            await deleteForUserDeletion(error.phase);

            return;
        }

        if (isUserDeletionGuardReadError(error)) {
            await markJobFailed(jobRef, getErrorMessage(error));
            throw error;
        }

        try {
            if (await shouldSkipForUserDeletion(job, jobId, 'before_failure_status_write')) {
                await deleteForUserDeletion('before_failure_status_write');

                return;
            }
        } catch (guardError) {
            if (isUserDeletionGuardReadError(guardError)) {
                await markJobFailed(jobRef, getErrorMessage(guardError));
            }

            throw guardError;
        }

        const errorMessage = getErrorMessage(error);
        const terminalFailure = isSportsLibReparseTerminalFailureMessage(errorMessage);

        const failureReason = terminalFailure
            ? getSportsLibReparseFailureReason(errorMessage)
            : SPORTS_LIB_REPARSE_FAILURE_REASONS.ReparseFailed;

        try {
            const statusWritten = await writeWorkerReparseStatus(job, jobId, {
                status: 'failed',
                reason: failureReason,
                targetSportsLibVersion,
                checkedAt: FieldValue.serverTimestamp(),
                lastError: errorMessage,
                terminalFailure: terminalFailure ? true : FieldValue.delete(),
                terminalFailureAt: terminalFailure
                    ? FieldValue.serverTimestamp()
                    : FieldValue.delete(),
            });

            if (!statusWritten) {
                await deleteForUserDeletion('failure_status_write_skipped');

                return;
            }
        } catch (statusWriteError) {
            if (isUserDeletionGuardReadError(statusWriteError)) {
                await markJobFailed(jobRef, getErrorMessage(statusWriteError));
            }

            throw statusWriteError;
        }

        await markJobFailed(jobRef, errorMessage, {
            terminalFailure,
            failureReason: terminalFailure ? failureReason : undefined,
        });

        logger.error('[sports-lib-reparse-worker] Job failed.', {
            jobId,
            uid: job.uid,
            eventId: job.eventId,
            processingTier: workerTier,
            durationMs: Date.now() - startedAtMs,
            failureReason,
            error: errorMessage,
        });

        if (terminalFailure) {
            logger.warn('[sports-lib-reparse-worker] Suppressing retry for terminal job failure.', {
                jobId,
                uid: job.uid,
                eventId: job.eventId,
                error: errorMessage,
            });

            return;
        }

        throw error;
    }
}

export const processSportsLibReparseTask = onTaskDispatched({
    retryConfig: CLOUD_TASK_RETRY_CONFIG,
    ...REPARSE_PROCESSING_TASK_RUNTIME_OPTIONS,
    region: FUNCTIONS_MANIFEST.processSportsLibReparseTask.region,
}, async (request) => monitorReparseAttempt('normal', 'worker_attempt', () => processSportsLibReparseTaskRequest(request, 'normal')));

export const processSportsLibReparseHeavyTask = onTaskDispatched({
    retryConfig: REPARSE_HEAVY_TASK_RETRY_CONFIG,
    rateLimits: REPARSE_PROCESSING_HEAVY_TASK_RATE_LIMITS,
    ...REPARSE_PROCESSING_HEAVY_TASK_RUNTIME_OPTIONS,
    region: FUNCTIONS_MANIFEST.processSportsLibReparseHeavyTask.region,
}, async (request) => monitorReparseAttempt('heavy', 'worker_attempt', () => processSportsLibReparseTaskRequest(request, 'heavy')));
