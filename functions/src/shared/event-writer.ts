import { isPrivateWorkout, privateWorkoutPrefix } from '../../../shared/private-workout';
import { AppEventInterface, FirestoreActivityJSON, FirestoreEventJSON, OriginalFileMetaData } from '../../../shared/app-event.interface';
import { sanitizeActivityFirestoreWritePayload, sanitizeEventFirestoreWritePayload } from '../../../shared/firestore-write-sanitizer';
import { preserveEventTagsOnRewrite } from '../../../shared/event-tags';
import { readActivitySourceIdentity } from '../../../shared/activity-source-identity';
import { isActivityIdentityConflict } from './activity-identity-conflict';
import { IndependentProviderRecordingError, ProviderImportDuplicateError, ProviderImportInProgressError } from './provider-import-duplicate';
import { ACTIVITY_ELEVATION_METRICS, activityElevationMetric, readAscentCorrection, type AscentCorrectedActivity } from '../../../shared/activity-ascent';

/**
 * Logger adapter interface for cross-environment compatibility.
 * Allows EventWriter to work in both browser (Angular) and Node.js (Firebase Functions) environments.
 */
export interface LogAdapter {
    info(message: string, ...args: unknown[]): void;
    warn(message: string, ...args: unknown[]): void;
    error(message: string | Error, ...args: unknown[]): void;
}

/**
 * Default console-based logger for environments where no logger is provided.
 * Used by the frontend Angular application.
 */
export const consoleLogAdapter: LogAdapter = {
    info: (message: string, ...args: unknown[]) => console.log('[EventWriter]', message, ...args),
    warn: (message: string, ...args: unknown[]) => console.warn('[EventWriter]', message, ...args),
    error: (message: string | Error, ...args: unknown[]) => console.error('[EventWriter]', message, ...args),
};

export interface FirestoreAdapter {
    setDoc(path: string[], data: unknown): Promise<void>;
    prepareTrainingLoad?(event: AppEventInterface): Promise<() => Promise<void>>;
    createBlob(data: Uint8Array): unknown;
    generateID(): string;
}

export interface UploadedStorageFileMetadata {
    /** Actual retained location when the backend isolates source revisions. */
    path?: string;
    generation?: string | number;
}

export interface StorageAdapter {
    uploadFile(path: string, data: unknown, metadata?: unknown): Promise<UploadedStorageFileMetadata | void>;
    getBucketName?(): string;  // Optional: some adapters may provide bucket name
}

export interface OriginalFile {
    /** Server-only choice, never copied from upload filenames or client metadata. */
    privateWorkout?: true;
    googleHealthExerciseType?: string;
    data: unknown;
    extension: string;
    startDate: Date;
    originalFilename?: string;
}

function collectUndefinedPaths(
    value: unknown,
    maxPaths: number = 20,
): string[] {
    const paths: string[] = [];
    const visited = new WeakSet<object>();

    const walk = (node: unknown, currentPath: string): void => {
        if (paths.length >= maxPaths) {
            return;
        }

        if (node === undefined) {
            paths.push(currentPath || '<root>');

            return;
        }

        if (node === null || typeof node !== 'object') {
            return;
        }

        const nodeObject = node as object;

        if (visited.has(nodeObject)) {
            return;
        }

        visited.add(nodeObject);

        if (Array.isArray(node)) {
            node.forEach((item, index) => {
                const nextPath = currentPath ? `${currentPath}[${index}]` : `[${index}]`;
                walk(item, nextPath);
            });

            return;
        }

        Object.entries(node as Record<string, unknown>).forEach(([key, child]) => {
            const nextPath = currentPath ? `${currentPath}.${key}` : key;
            walk(child, nextPath);
        });
    };

    walk(value, '');

    return paths;
}

function isFirestoreUndefinedValueError(error: Error): boolean {
    const message = (error.message || '').toLowerCase();
    const hasCannotUseUndefined = /cannot use ['"]?undefined['"]? as a firestore value/.test(message);

    const hasInvalidDocumentUndefinedPattern = message.includes('not a valid firestore document')
        && (message.includes('found in field') || message.includes('ignoreundefinedproperties'));

    return hasCannotUseUndefined || hasInvalidDocumentUndefinedPattern;
}

function isControlFlowWriteAbort(error: Error): boolean {
    return isActivityIdentityConflict(error) || error instanceof ProviderImportDuplicateError || error instanceof IndependentProviderRecordingError
        || error instanceof ProviderImportInProgressError
        || error.name === 'EventWriteSkippedForDeletedUserError'
        || error.name === 'EventWriteSkippedForDeletedEventError'
        || error.name === 'UserDeletionGuardReadError'
        || error.name === 'HistoryLifecycleChangedError';
}

function normalizeStorageGeneration(value: unknown): string | undefined {
    if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
        return `${value}`;
    }

    return undefined;
}

export class EventWriter {
    private logger: LogAdapter;

    constructor(
        private adapter: FirestoreAdapter,
        private storageAdapter?: StorageAdapter,
        private bucketName?: string,
        logger?: LogAdapter
    ) {
        this.logger = logger || consoleLogAdapter;
    }

    /**
     * Writes event data, activities, and original file(s) to Firestore and Storage.
     * 
     * ## Original File Storage Strategy
     * 
     * This method implements a dual-field strategy for storing original file metadata:
     * 
     * - **`originalFiles`** (array): The canonical field. Always stored as an array, even for
     *   single file uploads. This supports merged events (multiple source files) and provides
     *   a consistent data structure for the reader.
     * 
     * - **`originalFile`** (object): Legacy/convenience field. Always points to the first file
     *   in the array. Provides backwards compatibility with older code and simpler access
     *   for single-file cases.
     * 
     * ### Write Behavior
     * - Single file passed → Normalized to array internally → Both fields written
     * - Array of files passed → Both fields written (originalFile = first element)
     * - No files passed → Preserves existing metadata from event object
     * 
     * ### Read Behavior (in AppEventService)
     * - Readers should check `originalFiles` first (canonical source)
     * - Fall back to `originalFile` only for events written before this normalization
     * 
     * @param userID - The user's Firebase UID
     * @param event - The event to write (must have activities attached)
     * @param originalFiles - Optional original file(s) to upload to Storage
     */
    public async writeAllEventData(userID: string, event: AppEventInterface, originalFiles?: OriginalFile[] | OriginalFile): Promise<OriginalFileMetaData[]> {
        const startTotal = Date.now();
        this.logger.info('writeAllEventData called', { userID, eventID: event.getID(), adapterPresent: !!this.storageAdapter });
        const writes: Array<() => Promise<void>> = [];
        let persistedOriginalFiles: OriginalFileMetaData[] = [];

        // Ensure Event ID
        if (!event.getID()) {
            event.setID(this.adapter.generateID());
        }

        try {
            const privateWorkout = isPrivateWorkout(event) || (Array.isArray(originalFiles)
                ? originalFiles.some(file => file.privateWorkout) : originalFiles?.privateWorkout === true);

            const persistTrainingLoad = await this.adapter.prepareTrainingLoad?.(event);
            const startActivities = Date.now();
            const activities = event.getActivities();

            for (const activity of activities) {
                // Ensure Activity ID
                if (!activity.getID()) {
                    activity.setID(this.adapter.generateID());
                }

                // Mandatory shared write policy: all activity payloads are sanitized via helper.
                const sanitizedActivityJSON = sanitizeActivityFirestoreWritePayload(activity.toJSON());

                const activityJSON: FirestoreActivityJSON = {
                    ...sanitizedActivityJSON,
                    userID,
                    eventID: event.getID() as string,
                    ...(event.startDate ? { eventStartDate: event.startDate } : {}),
                };

                if (privateWorkout) activityJSON.privateWorkout = true;

                delete activityJSON.sourceIdentity; // Accept only the validated server-owned instance snapshot below.
                const sourceActivityKey = `${(activity as any)?.sourceActivityKey || ''}`.trim();
                const sourceIdentity = readActivitySourceIdentity((activity as any)?.sourceIdentity, activity.getID());

                if (sourceIdentity) activityJSON.sourceIdentity = sourceIdentity;

                if (sourceActivityKey) {
                    activityJSON.sourceActivityKey = sourceActivityKey;
                }

                for (const metric of ACTIVITY_ELEVATION_METRICS) {
                    const { field } = activityElevationMetric(metric);
                    const correction = readAscentCorrection((activity as AscentCorrectedActivity)[field]);

                    if (correction) activityJSON[field] = correction;
                }


                const activityPath = ['users', userID, 'activities', <string>activity.getID()];
                writes.push(() => this.writeDocWithContext(activityPath, activityJSON));
            }

            this.logger.info(`Prepared ${activities.length} activity writes in ${Date.now() - startActivities}ms`);

            // Write Event
            // Mandatory shared write policy: all event payloads are sanitized via helper.
            const sanitizedEventJSON = sanitizeEventFirestoreWritePayload(
                event.toJSON()
            ) as FirestoreEventJSON;

            const eventJSON = preserveEventTagsOnRewrite(
                sanitizedEventJSON,
                event,
            ) as FirestoreEventJSON;

            if (privateWorkout) {
                eventJSON.privateWorkout = true;
                eventJSON.privacy = 'private';
            }

            // Normalize input to array or single
            let filesToUpload: OriginalFile[] = [];

            if (originalFiles) {
                if (Array.isArray(originalFiles)) {
                    filesToUpload = originalFiles;
                } else {
                    filesToUpload = [originalFiles];
                }
            }

            if (filesToUpload.length > 0 && this.storageAdapter) {
                this.logger.info(`Starting upload of ${filesToUpload.length} files...`);
                const startUpload = Date.now();
                const uploadedFilesMetadata: OriginalFileMetaData[] = [];

                for (let i = 0; i < filesToUpload.length; i++) {
                    const file = filesToUpload[i];
                    // If multiple files, append index to name. If single (legacy behavior), keep standard name
                    // BUT: if we are merging, we might have files with different extensions. 
                    // AND duplicate extensions.
                    // Safe naming: original_${i}.${extension}
                    // For legacy single file (length=1), we want to preserve "original.ext" if possible? 
                    // Yes, keeps URLs cleaner.

                    let filePath: string;

                    if (privateWorkout) {
                        if (filesToUpload.length !== 1 || file.extension !== 'tcx') throw new Error('Invalid private workout source.');
                        filePath = privateWorkoutPrefix(userID, event.getID()!) + 'original.tcx';
                    } else if (filesToUpload.length === 1) {
                        filePath = `users/${userID}/events/${event.getID()}/original.${file.extension}`;
                    } else {
                        filePath = `users/${userID}/events/${event.getID()}/original_${i}.${file.extension}`;
                    }

                    const subStart = Date.now();
                    this.logger.info(`Uploading file ${i + 1}/${filesToUpload.length} to`, filePath);
                    const uploadResult = await this.storageAdapter.uploadFile(filePath, file.data);
                    this.logger.info(`File ${i + 1} uploaded in ${Date.now() - subStart}ms`);
                    const generation = normalizeStorageGeneration(uploadResult?.generation);

                    const reference: OriginalFileMetaData = {
                        path: uploadResult?.path || filePath,
                        bucket: this.storageAdapter.getBucketName?.() || this.bucketName,
                        startDate: file.startDate,
                        originalFilename: file.originalFilename,
                    };

                    if (generation) reference.generation = generation;

                    if (privateWorkout && file.googleHealthExerciseType) reference.googleHealthExerciseType = file.googleHealthExerciseType;
                    uploadedFilesMetadata.push(reference);
                }

                this.logger.info(`All uploads complete in ${Date.now() - startUpload}ms. Adding metadata to eventJSON`);

                // Dual-field strategy: Write both originalFiles (canonical) and originalFile (legacy)
                // See method JSDoc for full explanation of this pattern
                if (uploadedFilesMetadata.length > 0) {
                    this.logger.info('Assigning metadata to eventJSON:', uploadedFilesMetadata.length);
                    // Canonical: Always an array, even for single files
                    eventJSON.originalFiles = uploadedFilesMetadata;
                    // Legacy: Always points to first file for backwards compatibility
                    eventJSON.originalFile = uploadedFilesMetadata[0];
                    persistedOriginalFiles = [...uploadedFilesMetadata];
                }

            } else {
                this.logger.info('Skipping file upload.', 'storageAdapter:', !!this.storageAdapter);

                // Preserve existing file metadata if no new files are being uploaded
                if (event.originalFiles) {
                    eventJSON.originalFiles = event.originalFiles;
                    persistedOriginalFiles = [...event.originalFiles];
                }

                if (event.originalFile) {
                    eventJSON.originalFile = event.originalFile;

                    if (!persistedOriginalFiles.length) {
                        persistedOriginalFiles = [event.originalFile];
                    }
                }
            }

            const eventPath = ['users', userID, 'events', <string>event.getID()];
            const writeParent = () => this.writeDocWithContext(eventPath, eventJSON);

            // The private parent and its provider link authorize later cleanup. A rejected parent must
            // never leave private activity rows that cannot be matched to a recording.
            if (privateWorkout) await writeParent();
            else writes.push(writeParent);

            this.logger.info(`Starting write batch for ${writes.length} writes...`);
            const startWrites = Date.now();
            // A deletion-guarded write can reject while sibling writes are
            // still settling. Wait for all writes so no background write can
            // continue after the caller starts deletion handling.
            // Upload failure must not leave source writes running after this attempt returns.
            const writeResults = await Promise.allSettled(writes.map(write => write()));

            const rejectedWrite = writeResults.find(
                (result): result is PromiseRejectedResult => result.status === 'rejected',
            );

            if (rejectedWrite) {
                throw rejectedWrite.reason;
            }

            this.logger.info(`Write batch complete in ${Date.now() - startWrites}ms`);
            this.logger.info(`Total writeAllEventData execution time: ${Date.now() - startTotal}ms`);
            await persistTrainingLoad?.();

            return persistedOriginalFiles;
        } catch (e) {
            const error = e as Error;

            if (isControlFlowWriteAbort(error)) {
                throw error;
            }

            this.logger.error(error);
            throw new Error('Could not write event data: ' + error.message);
        }
    }

    private async writeDocWithContext(path: string[], data: unknown): Promise<void> {
        try {
            await this.adapter.setDoc(path, data);
        } catch (e) {
            const error = e as Error;

            if (isControlFlowWriteAbort(error)) {
                throw error;
            }

            const documentPath = path.join('/');
            const undefinedPaths = collectUndefinedPaths(data);
            const hasUndefinedValueWriteError = undefinedPaths.length > 0 && isFirestoreUndefinedValueError(error);

            if (undefinedPaths.length > 0) {
                this.logger.warn('Firestore write payload contains undefined values', {
                    documentPath,
                    undefinedFieldPaths: undefinedPaths,
                });
            }

            this.logger.error('Firestore write failed for document', {
                documentPath,
                errorMessage: error?.message || `${error}`,
            });

            const undefinedSuffix = hasUndefinedValueWriteError
                ? ` Undefined field paths: ${undefinedPaths.join(', ')}.`
                : '';

            throw new Error(`Firestore write failed for ${documentPath}: ${error.message}.${undefinedSuffix}`);
        }
    }
}
