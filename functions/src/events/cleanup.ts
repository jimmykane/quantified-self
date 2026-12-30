import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { isPrivateWorkout, privateWorkoutPrefix } from '../../../shared/private-workout';
import { onDocumentDeleted } from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { DELIVERY_LEDGER, type DeliveryLedgerV1 } from '../training-plans/delivery/contracts';
import { stageTrainingDeliveryReconciliation } from '../training-plans/delivery/marker';
import { projectDelivery } from '../training-plans/delivery/store';

interface EventSourceFileForCleanup {
    path: string;
    bucket: string;
    generation?: string;
    snapshotGeneration?: string;
    timeCreatedMillis?: number;
}

type EventCleanupDecision = 'continue' | 'event_exists' | 'guard_failed';

async function getEventCleanupDecision(userId: string, eventId: string, phase: string): Promise<EventCleanupDecision> {
    try {
        const currentEventSnapshot = await admin.firestore().doc(`users/${userId}/events/${eventId}`).get();

        if (currentEventSnapshot.exists) {
            logger.warn('[Cleanup] stale_delete_trigger_skipped: event exists again, skipping destructive cleanup.', {
                userId,
                eventId,
                phase,
            });

            return 'event_exists';
        }

        return 'continue';
    } catch (error) {
        logger.error('[Cleanup] stale_delete_guard_failed: could not verify event absence, skipping destructive cleanup.', {
            userId,
            eventId,
            phase,
            error,
        });

        return 'guard_failed';
    }
}

interface GuardedCleanupResult {
    skipped: boolean;
    deletedCount: number;
}

/** Reimports reserve/write children before recreating the parent. An old delete
 * must also stop at newer children; no additional query or import lease is needed. */
function hasPostDeletionWrites(
    documents: readonly admin.firestore.QueryDocumentSnapshot[],
    deletedEventBoundaryMillis: number | null,
): boolean {
    return documents.some(document => {
        const updatedAtMillis = normalizeTimestampMillis(document.updateTime);

        // Preserve ambiguous versions too. CloudEvent time is millisecond-normalized,
        // so writes in the same millisecond cannot safely be assigned to this delete.
        return deletedEventBoundaryMillis === null || updatedAtMillis === null
            || updatedAtMillis >= deletedEventBoundaryMillis;
    });
}

async function deleteLinkedActivitiesIfEventStillMissing(
    userId: string, eventId: string, deletedEventBoundaryMillis: number | null,
): Promise<GuardedCleanupResult> {
    const db = admin.firestore();
    const eventRef = db.doc(`users/${userId}/events/${eventId}`);
    const activitiesQuery = db.collection(`users/${userId}/activities`).where('eventID', '==', eventId);

    const result = await db.runTransaction(async (transaction): Promise<GuardedCleanupResult> => {
        const currentEventSnapshot = await transaction.get(eventRef);

        if (currentEventSnapshot.exists) {
            return { skipped: true, deletedCount: 0 };
        }

        const activitySnapshot = await transaction.get(activitiesQuery);

        if (activitySnapshot.empty) {
            return { skipped: false, deletedCount: 0 };
        }

        if (hasPostDeletionWrites(activitySnapshot.docs, deletedEventBoundaryMillis)) {
            return { skipped: true, deletedCount: 0 };
        }

        activitySnapshot.docs.forEach((doc) => {
            // Flat activity documents do not own cleanup-managed subcollections.
            transaction.delete(doc.ref);
        });

        return { skipped: false, deletedCount: activitySnapshot.size };
    });

    if (result.skipped) {
        logger.warn('[Cleanup] stale_delete_trigger_skipped: event was recreated or child records cannot be attributed to this deletion; skipping destructive cleanup.', {
            userId,
            eventId,
            phase: 'activity_transaction',
        });
    } else if (result.deletedCount === 0) {
        logger.info(`[Cleanup] No flat activities found for event ${eventId}`);
    } else {
        logger.info(`[Cleanup] Successfully deleted ${result.deletedCount} linked activities for event ${eventId}`);
    }

    return result;
}

/** Fixed leaves only: Rules and MCP deny descendants. Bound each transaction and
 * recheck the parent every page, including retries after partial cleanup. */
async function deleteReflectionsIfEventStillMissing(userId: string, eventId: string): Promise<GuardedCleanupResult> {
    const db = admin.firestore();
    const eventRef = db.doc(`users/${userId}/events/${eventId}`);
    const query = db.collection(`users/${userId}/events/${eventId}/workoutReflections`).limit(200);
    let deletedCount = 0;

    while (true) {
        const page = await db.runTransaction(async transaction => {
            if ((await transaction.get(eventRef)).exists) return { skipped: true, deletedCount: 0 };
            const snapshot = await transaction.get(query);
            const documents = snapshot.docs || [];
            documents.forEach(document => transaction.delete(document.ref));

            return { skipped: false, deletedCount: documents.length };
        });

        deletedCount += page.deletedCount;

        if (page.skipped || page.deletedCount < 200) return { skipped: page.skipped, deletedCount };
    }
}

async function deleteMetadataIfEventStillMissing(
    userId: string, eventId: string, deletedEventBoundaryMillis: number | null,
): Promise<GuardedCleanupResult> {
    const db = admin.firestore();
    const eventRef = db.doc(`users/${userId}/events/${eventId}`);
    const metadataRef = db.collection(`users/${userId}/events/${eventId}/metaData`);
    const completionsQuery = db.collection(`users/${userId}/trainingWorkoutCompletions`).where('eventId', '==', eventId);
    const reverseLinksQuery = db.collection(`users/${userId}/trainingActivityCompletionLinks`).where('eventId', '==', eventId);

    const result = await db.runTransaction(async (transaction): Promise<GuardedCleanupResult> => {
        const currentEventSnapshot = await transaction.get(eventRef);

        if (currentEventSnapshot.exists) {
            return { skipped: true, deletedCount: 0 };
        }

        const [metadataSnapshot, completionsSnapshot, reverseLinksSnapshot, deletionTombstone] = await Promise.all([
            transaction.get(metadataRef),
            transaction.get(completionsQuery),
            transaction.get(reverseLinksQuery),
            transaction.get(db.collection('userDeletionTombstones').doc(userId)),
        ]);

        if (hasPostDeletionWrites(metadataSnapshot.docs || [], deletedEventBoundaryMillis)) {
            return { skipped: true, deletedCount: 0 };
        }

        const completionBindings = (reverseLinksSnapshot.docs || []).flatMap((document) => {
            const data = document.data?.() as Record<string, unknown> | undefined;

            return data?.schemaVersion === 1 && typeof data.deliveryId === 'string' && data.deliveryId.length > 0
                && data.deliveryId.length <= 1500 && !data.deliveryId.includes('/')
                ? [{ linkId: document.id, deliveryId: data.deliveryId }]
                : [];
        });

        const deliverySnapshots = await Promise.all(completionBindings.map(binding =>
            transaction.get(db.doc(`users/${userId}/${DELIVERY_LEDGER}/${binding.deliveryId}`))));

        // Fixed private evidence leaves and safe link projections stay in this
        // event-existence transaction so a recreated deterministic ID is protected.
        transaction.delete(db.doc(`users/${userId}/events/${eventId}/trainingCompletionEvidence/fit`));
        transaction.delete(db.doc(`users/${userId}/events/${eventId}/trainingCompletionEvidence/suunto`));
        transaction.delete(db.doc(`users/${userId}/events/${eventId}/trainingCompletionEvidence/coros`));
        transaction.delete(db.doc(`users/${userId}/events/${eventId}/trainingCompletionEvidence/wahoo`));

        const linkedDocuments = [
            ...(completionsSnapshot.docs || []),
            ...(reverseLinksSnapshot.docs || []),
        ];

        linkedDocuments.forEach((doc) => transaction.delete(doc.ref));
        let stagedDeliveryReconciliation = false;
        deliverySnapshots.forEach((snapshot, index) => {
            if (!snapshot.exists) return;
            const ledger = snapshot.data() as DeliveryLedgerV1;

            if (ledger.schemaVersion !== 1 || ledger.completionLinkId !== completionBindings[index].linkId
                || (!ledger.actual?.completed && !(ledger.provider === 'suunto' && !ledger.actual && ledger.suuntoRetiredGuides?.length))) return;

            const nextLedger: DeliveryLedgerV1 = {
                ...ledger,
                completionLinkId: null,
                actual: ledger.actual ? { ...ledger.actual, completed: false } : null,
                desiredGeneration: ledger.desiredGeneration + 1,
                desired: 'preserve',
                // Unlinking the activity supplies no new evidence about the COROS response.
                status: ledger.provider === 'coros' && ledger.status === 'needs_attention' && ledger.attempt
                    ? 'needs_attention' : 'pending',
                updatedAtMs: Date.now(),
            };

            transaction.set(snapshot.ref, nextLedger);
            transaction.set(db.doc(`users/${userId}/trainingDeliveryStatuses/${ledger.id}`), projectDelivery(nextLedger));
            stagedDeliveryReconciliation = true;
        });

        // Account cleanup owns its own queue purge. Reading the tombstone in this
        // transaction also prevents a concurrent deletion from racing a new job.
        if (stagedDeliveryReconciliation && !deletionTombstone.exists) {
            stageTrainingDeliveryReconciliation(transaction, db, userId);
        }

        (metadataSnapshot.docs || []).forEach((doc) => {
            // Event metadata docs are leaf provider/status docs; this transaction prevents stale delete triggers
            // from deleting metadata that belongs to a recreated deterministic event ID.
            transaction.delete(doc.ref);
        });

        return { skipped: false, deletedCount: (metadataSnapshot.size || 0) + linkedDocuments.length };
    });

    if (!result.skipped) {
        const reflections = await deleteReflectionsIfEventStillMissing(userId, eventId);

        if (reflections.skipped) return reflections;
    }

    if (result.skipped) {
        logger.warn('[Cleanup] stale_delete_trigger_skipped: event was recreated or child records cannot be attributed to this deletion; skipping destructive cleanup.', {
            userId,
            eventId,
            phase: 'metadata_transaction',
        });
    } else if (result.deletedCount === 0) {
        logger.info(`[Cleanup] No metaData documents found for event ${eventId}`);
    } else {
        logger.info(`[Cleanup] Successfully deleted ${result.deletedCount} metaData documents for event ${eventId}`);
    }

    return result;
}

function normalizeNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function normalizeStorageGeneration(value: unknown): string | null {
    if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
        return `${value}`;
    }

    return null;
}

function normalizeTimestampMillis(value: unknown): number | null {
    if (value instanceof Date) {
        const millis = value.getTime();

        return Number.isFinite(millis) ? millis : null;
    }

    if (typeof value === 'string' || typeof value === 'number') {
        const millis = new Date(value).getTime();

        return Number.isFinite(millis) ? millis : null;
    }

    const valueRecord = asRecord(value);
    const toMillis = valueRecord?.toMillis;

    if (typeof toMillis === 'function') {
        const millis = toMillis.call(value);

        return typeof millis === 'number' && Number.isFinite(millis) ? millis : null;
    }

    const toDate = valueRecord?.toDate;

    if (typeof toDate === 'function') {
        return normalizeTimestampMillis(toDate.call(value));
    }

    return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function resolveSourceFilesForCleanup(
    eventData: unknown,
    userId: string,
    eventId: string,
    defaultBucketName: string,
): EventSourceFileForCleanup[] {
    const eventRecord = asRecord(eventData);

    if (!eventRecord) {
        return [];
    }

    const candidates: unknown[] = [];

    if (Array.isArray(eventRecord.originalFiles)) {
        candidates.push(...eventRecord.originalFiles);
    }

    if (eventRecord.originalFile) {
        candidates.push(eventRecord.originalFile);
    }

    const prefix = `users/${userId}/events/${eventId}/`;
    const privatePrefix = privateWorkoutPrefix(userId, eventId);
    const sourceFileByPath = new Map<string, EventSourceFileForCleanup>();

    candidates.forEach((candidate) => {
        const sourceFile = asRecord(candidate);
        const path = normalizeNonEmptyString(sourceFile?.path);

        if (!sourceFile || !path || (!path.startsWith(prefix) && !path.startsWith(privatePrefix))) {
            logger.warn('[Cleanup] Skipping source file cleanup for invalid event source metadata.', {
                userId,
                eventId,
                path,
            });

            return;
        }

        const bucket = normalizeNonEmptyString(sourceFile.bucket) || defaultBucketName;

        if (bucket !== defaultBucketName) {
            logger.warn('[Cleanup] Skipping source file cleanup outside the default bucket.', {
                userId,
                eventId,
                path,
                bucket,
                defaultBucketName,
            });

            return;
        }

        const generation = normalizeStorageGeneration(sourceFile.generation) ?? undefined;
        const key = `${bucket}/${path}`;
        const existingSourceFile = sourceFileByPath.get(key);

        if (!existingSourceFile || (!existingSourceFile.generation && generation)) {
            sourceFileByPath.set(key, {
                path,
                bucket,
                ...(generation ? { generation, snapshotGeneration: generation } : {}),
            });
        }
    });

    return Array.from(sourceFileByPath.values());
}

async function listEventPrefixSourceFilesForCleanup(
    bucket: {
        getFiles(options: { prefix: string }): Promise<[Array<{ name?: unknown; metadata?: unknown }>, ...unknown[]]>;
    },
    userId: string,
    eventId: string,
    defaultBucketName: string,
    prefix = `users/${userId}/events/${eventId}/`,
): Promise<EventSourceFileForCleanup[]> {
    const [files] = await bucket.getFiles({ prefix });

    return files.flatMap((file) => {
        const path = normalizeNonEmptyString(file.name);

        if (!path || !path.startsWith(prefix)) {
            logger.warn('[Cleanup] Skipping listed source file outside the event prefix.', {
                userId,
                eventId,
                path,
            });

            return [];
        }

        const metadata = asRecord(file.metadata);
        const generation = normalizeStorageGeneration(metadata?.generation) ?? undefined;
        const timeCreatedMillis = normalizeTimestampMillis(metadata?.timeCreated) ?? undefined;

        return [{
            path,
            bucket: defaultBucketName,
            ...(generation ? { generation } : {}),
            ...(timeCreatedMillis !== undefined ? { timeCreatedMillis } : {}),
        }];
    });
}

function mergeSourceFilesForCleanup(
    sourceFiles: EventSourceFileForCleanup[],
    listedFiles: EventSourceFileForCleanup[],
): EventSourceFileForCleanup[] {
    const sourceFileByPath = new Map<string, EventSourceFileForCleanup>();

    sourceFiles.forEach((sourceFile) => {
        sourceFileByPath.set(`${sourceFile.bucket}/${sourceFile.path}`, sourceFile);
    });

    listedFiles.forEach((listedFile) => {
        const key = `${listedFile.bucket}/${listedFile.path}`;
        const existingSourceFile = sourceFileByPath.get(key);

        if (!existingSourceFile) {
            sourceFileByPath.set(key, listedFile);

            return;
        }

        sourceFileByPath.set(key, {
            ...existingSourceFile,
            generation: existingSourceFile.generation ?? listedFile.generation,
            timeCreatedMillis: existingSourceFile.timeCreatedMillis ?? listedFile.timeCreatedMillis,
        });
    });

    return Array.from(sourceFileByPath.values());
}

function isStoragePreconditionFailure(error: unknown): boolean {
    const errorRecord = asRecord(error);
    const code = errorRecord?.code;
    const statusCode = errorRecord?.statusCode;

    return code === 412 || code === '412' || statusCode === 412 || statusCode === '412';
}

function isStorageNotFound(error: unknown): boolean {
    const errorRecord = asRecord(error);
    const code = errorRecord?.code;
    const statusCode = errorRecord?.statusCode;

    return code === 404 || code === '404' || statusCode === 404 || statusCode === '404';
}

async function resolveDeletableGenerationForUnpinnedSourceFile(params: {
    file: { getMetadata(): Promise<[Record<string, unknown>, ...unknown[]]> };
    userId: string;
    eventId: string;
    sourceFile: EventSourceFileForCleanup;
    deletedEventBoundaryMillis: number | null;
}): Promise<string | null> {
    const { file, userId, eventId, sourceFile, deletedEventBoundaryMillis } = params;

    if (deletedEventBoundaryMillis === null) {
        logger.warn('[Cleanup] Skipping unpinned source file cleanup without a deleted event timestamp.', {
            userId,
            eventId,
            path: sourceFile.path,
            bucket: sourceFile.bucket,
        });

        return null;
    }

    let metadata: Record<string, unknown> = {};

    if (!sourceFile.generation || sourceFile.timeCreatedMillis === undefined) {
        try {
            [metadata] = await file.getMetadata();
        } catch (error) {
            if (isStorageNotFound(error)) {
                logger.info(`[Cleanup] Unpinned source file ${sourceFile.path} was already missing.`);

                return null;
            }

            throw error;
        }
    }

    const timeCreatedMillis = sourceFile.timeCreatedMillis ?? normalizeTimestampMillis(metadata.timeCreated);

    if (timeCreatedMillis === null) {
        logger.warn('[Cleanup] Skipping unpinned source file cleanup because current storage metadata has no creation time.', {
            userId,
            eventId,
            path: sourceFile.path,
            bucket: sourceFile.bucket,
        });

        return null;
    }

    // Unpinned source files include legacy event docs and stale files found by prefix listing.
    // Only trust their live/listed generation when the object clearly predates the delete event;
    // newer objects may be from a recreated event whose event doc has not been written yet.
    if (timeCreatedMillis >= deletedEventBoundaryMillis) {
        logger.warn('[Cleanup] Skipping unpinned source file cleanup because the current object was created at or after the deleted event boundary.', {
            userId,
            eventId,
            path: sourceFile.path,
            bucket: sourceFile.bucket,
            timeCreated: metadata.timeCreated ?? new Date(timeCreatedMillis).toISOString(),
        });

        return null;
    }

    const generation = sourceFile.generation ?? normalizeStorageGeneration(metadata.generation);

    if (!generation) {
        logger.warn('[Cleanup] Skipping unpinned source file cleanup because current storage metadata has no generation.', {
            userId,
            eventId,
            path: sourceFile.path,
            bucket: sourceFile.bucket,
        });

        return null;
    }

    return generation;
}

async function deleteSourceFilesForDeletedEventSnapshot(
    userId: string,
    eventId: string,
    eventData: unknown,
    deletedEventBoundaryMillis: number | null,
): Promise<void> {
    const defaultBucket = admin.storage().bucket();
    const defaultBucketName = defaultBucket.name;
    const sourceFiles = resolveSourceFilesForCleanup(eventData, userId, eventId, defaultBucketName);
    // IDs are derived from start times. A private recording can reuse an ID whose ordinary FIT still exists.
    const privatePrefix = privateWorkoutPrefix(userId, eventId);
    const privateOnly = sourceFiles.length > 0 && sourceFiles.every(file => file.path.startsWith(privatePrefix));
    const listedFiles = privateOnly ? [] : await listEventPrefixSourceFilesForCleanup(defaultBucket, userId, eventId, defaultBucketName);

    if (isPrivateWorkout(asRecord(eventData) ?? {})) {
        listedFiles.push(...await listEventPrefixSourceFilesForCleanup(
            defaultBucket, userId, eventId, defaultBucketName, privatePrefix));
    }

    const sourceFilesToDelete = mergeSourceFilesForCleanup(sourceFiles, listedFiles);

    if (sourceFilesToDelete.length === 0) {
        logger.info(`[Cleanup] No event source files found for event ${eventId}`);

        return;
    }

    const failures: unknown[] = [];
    let deletedCount = 0;

    for (const sourceFile of sourceFilesToDelete) {
        let attemptedGeneration = sourceFile.snapshotGeneration;

        try {
            const file = defaultBucket.file(sourceFile.path);

            const resolvedGeneration = attemptedGeneration
                ?? await resolveDeletableGenerationForUnpinnedSourceFile({
                    file,
                    userId,
                    eventId,
                    sourceFile,
                    deletedEventBoundaryMillis,
                });

            attemptedGeneration = resolvedGeneration ?? undefined;

            if (!attemptedGeneration) {
                continue;
            }

            if (!sourceFile.snapshotGeneration) {
                const cleanupDecision = await getEventCleanupDecision(userId, eventId, 'before_unpinned_storage_delete');

                if (cleanupDecision === 'event_exists') {
                    continue;
                }

                if (cleanupDecision === 'guard_failed') {
                    throw new Error(`Could not verify event absence before deleting unpinned source file ${sourceFile.path}.`);
                }
            }

            logger.info(`[Cleanup] Deleting source file generation ${attemptedGeneration} at ${sourceFile.path}`);
            await file.delete({
                ignoreNotFound: true,
                ifGenerationMatch: attemptedGeneration,
            });
            deletedCount++;
        } catch (error) {
            if (isStoragePreconditionFailure(error)) {
                logger.warn('[Cleanup] Source file generation no longer matches; skipping stale file delete.', {
                    userId,
                    eventId,
                    path: sourceFile.path,
                    bucket: sourceFile.bucket,
                    generation: attemptedGeneration,
                    error,
                });
                continue;
            }

            failures.push(error);
            logger.error(`[Cleanup] Failed to delete source file ${sourceFile.path} for event ${eventId}`, error);
        }
    }

    if (failures.length > 0) {
        throw new Error(`Failed to delete ${failures.length} source file(s) for event ${eventId}.`);
    }

    logger.info(`[Cleanup] Successfully deleted ${deletedCount} source file(s) for event ${eventId}`);
}

export const cleanupEventFile = onDocumentDeleted({
    document: 'users/{userId}/events/{eventId}',
    region: FUNCTIONS_REGION,
    memory: '512MiB',
    maxInstances: 10,
    concurrency: 5,
    timeoutSeconds: 300,
}, async (event) => {
    const snap = event.data;
    const eventId = event.params.eventId;
    const userId = event.params.userId;

    if (!snap) {
        logger.info(`[Cleanup] No data associated with event ${eventId} for user ${userId}.`);

        return;
    }

    // The generation-checked demo worker owns the entire tree. A delayed trigger must never touch a new season.
    if (snap.data()?.syntheticDemo === true) return;

    logger.info(`[Cleanup] Event ${eventId} for user ${userId} deleted. Checking for original file.`);
    const cleanupFailures: string[] = [];

    const deletedEventBoundaryMillis = normalizeTimestampMillis((event as { time?: unknown }).time)
        ?? normalizeTimestampMillis(snap.updateTime);

    // Delete linked activities (Flat structure)
    try {
        const activityCleanup = await deleteLinkedActivitiesIfEventStillMissing(userId, eventId, deletedEventBoundaryMillis);

        if (activityCleanup.skipped) {
            return;
        }
    } catch (error) {
        logger.error(`[Cleanup] Failed to delete linked activities for event ${eventId}`, error);
        cleanupFailures.push('activities');
    }

    // Delete linked metaData (Subcollection)
    try {
        const metadataCleanup = await deleteMetadataIfEventStillMissing(userId, eventId, deletedEventBoundaryMillis);

        if (metadataCleanup.skipped) {
            return;
        }
    } catch (error) {
        logger.error(`[Cleanup] Failed to delete metaData for event ${eventId}`, error);
        cleanupFailures.push('metadata');
    }

    try {
        const cleanupDecision = await getEventCleanupDecision(userId, eventId, 'before_storage_cleanup');

        if (cleanupDecision === 'event_exists') {
            return;
        }

        if (cleanupDecision === 'guard_failed') {
            cleanupFailures.push('storage_guard');
        } else {
            await deleteSourceFilesForDeletedEventSnapshot(
                userId,
                eventId,
                snap.data(),
                deletedEventBoundaryMillis,
            );
        }
    } catch (error) {
        logger.error(`[Cleanup] Failed to delete source files for event ${eventId}`, error);
        cleanupFailures.push('source_files');
    }

    if (cleanupFailures.length > 0) {
        throw new Error(`Event cleanup failed for ${eventId}: ${cleanupFailures.join(', ')}.`);
    }
});
