import { assertHistoryWrite } from '../connection-history/context';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import {
    HEALTH_MAX_SAMPLE_CHUNKS_PER_SOURCE_RECORD,
    HEALTH_MAX_SAMPLE_CHUNK_DOCUMENT_BYTES,
    HEALTH_MAX_SAMPLE_POINTS_PER_CHUNK,
    HEALTH_MAX_SOURCE_RECORD_DOCUMENT_BYTES,
    HEALTH_MAX_WRITE_BYTES,
    HEALTH_PROVIDERS,
    HEALTH_SOURCE_RECORDS_COLLECTION_ID,
    HEALTH_SAMPLE_CHUNKS_COLLECTION_ID,
    HEALTH_SCHEMA_VERSION,
    HEALTH_SYNC_STATE_COLLECTION_ID,
    HEALTH_SYNC_STATUSES,
    HealthMetricEntry,
    HealthProvider,
    HealthSampleChunk,
    HealthSourceRecord,
    HealthSyncState,
    HealthSyncStatus,
    isHealthProvider,
} from '../../../shared/health';
import { encodeHealthMetricSportsLibData } from '../../../shared/sports-lib-health-data';
import {
    getUserDeletionGuardStateInTransaction,
    UserDeletionGuardReadError,
} from '../shared/user-deletion-guard';
import { generateIDFromParts } from '../shared/id-generator';
import { healthAccountIdentityParts } from '../../../shared/nightly-hrv';
import {
    areTokenCredentialSnapshotsEqual,
    getTokenCredentialSnapshot,
    type TokenCredentialSnapshot,
} from '../token-refresh-coordinator';
import {
    HealthSourceRecordInput,
    HealthWriteSizeError,
    HealthWriteValidationError,
    validateHealthSourceRecordInput,
} from './validation';

export { HealthWriteSizeError } from './validation';

type HealthIdGenerator = (parts: string[]) => Promise<string>;

const OPAQUE_ID_PATTERN = /^[a-f0-9]{64}$/;
export const HEALTH_SOURCE_RECORD_TRANSACTION_BATCH_SIZE = 8;
const HEALTH_SOURCE_RECORD_TRANSACTION_MAX_WRITES = 450;

export interface HealthLifecycleDocumentFieldGuard {
    documentRef: admin.firestore.DocumentReference;
    expectedFields: Readonly<Record<string, unknown>>;
}

export interface HealthWriterDependencies {
    /** Only the provisioning worker can supply this and its matching transaction fence. */
    demoProvisioning?: true;
    db?: admin.firestore.Firestore;
    /** Server-owned access/proposal fence, checked before any transaction writes. */
    transactionPrecondition?: (transaction: admin.firestore.Transaction) => Promise<void>;
    generateId?: HealthIdGenerator;
    /** Skip replacement when a durable deletion/idempotency marker exists. */
    requiredMissingDocumentRef?: admin.firestore.DocumentReference;
    /** Skip the replacement if this lifecycle authority document is absent. */
    requiredExistingDocumentRef?: admin.firestore.DocumentReference;
    /** Require the same in-memory OAuth credential revision at commit time. */
    requiredExistingTokenCredential?: TokenCredentialSnapshot;
    /** Skip unless the lifecycle authority still has every expected flat field value. */
    requiredDocumentFieldValues?: HealthLifecycleDocumentFieldGuard;
    /** Additional lifecycle authorities that must still have every expected flat field value. */
    additionalRequiredDocumentFieldValues?: readonly HealthLifecycleDocumentFieldGuard[];
}

export interface HealthSyncStateWriterDependencies {
    db?: admin.firestore.Firestore;
    /** Stage status in the existing queue transaction; its caller owns commit. */
    transaction?: admin.firestore.Transaction;
    /** Skip the state transition if this lifecycle authority document exists. */
    requiredMissingDocumentRef?: admin.firestore.DocumentReference;
    /** Skip the state transition if this lifecycle authority document is absent. */
    requiredExistingDocumentRef?: admin.firestore.DocumentReference;
    /** Require the same in-memory OAuth credential revision at commit time. */
    requiredExistingTokenCredential?: TokenCredentialSnapshot;
    /** Skip unless the lifecycle authority still has every expected flat field value. */
    requiredDocumentFieldValues?: HealthLifecycleDocumentFieldGuard;
    /** Additional lifecycle authorities that must still have every expected flat field value. */
    additionalRequiredDocumentFieldValues?: readonly HealthLifecycleDocumentFieldGuard[];
    /** Atomically select an alternate validated update from a lifecycle field. */
    updateWhenDocumentFieldEquals?: {
        documentRef: admin.firestore.DocumentReference;
        field: string;
        expectedValue: string;
        updateValue: unknown;
    };
    /**
     * Apply status and error fields from an authoritative provider lifecycle
     * transition even when its event timestamp predates newer sync telemetry.
     * At least one skip-capable lifecycle guard is required.
     */
    authoritativeLifecycleTransition?: boolean;
}

export type HealthSourceRecordWriteStatus =
    | 'written'
    | 'unchanged'
    | 'stale'
    | 'skipped_deleted_user'
    | 'skipped_lifecycle_guard';

export interface HealthSourceRecordWriteResult {
    sourceRecordId: string;
    status: HealthSourceRecordWriteStatus;
    sourceRecord: HealthSourceRecord | null;
    chunksWritten: number;
    chunksDeleted: number;
}

export class HealthSourceRecordRevisionConflictError extends Error {
    public readonly name = 'HealthSourceRecordRevisionConflictError';
    public readonly code = 'health_source_record_revision_conflict';

    constructor(public readonly sourceRecordId: string) {
        super(`Health source record ${sourceRecordId} has conflicting content for the same provider revision order.`);
    }
}

export class HealthLifecycleGuardReadError extends Error {
    public readonly name = 'HealthLifecycleGuardReadError';
    public readonly code = 'health_lifecycle_guard_unavailable';

    constructor() {
        super('Health lifecycle guard could not be read.');
    }
}

export class HealthSourceRecordBatchSplitRequiredError extends Error {
    public readonly name = 'HealthSourceRecordBatchSplitRequiredError';

    constructor() {
        super('Health source-record batch must be split before writing.');
    }
}

export function isHealthSourceRecordBatchSplittableError(error: unknown): boolean {
    return error instanceof HealthSourceRecordBatchSplitRequiredError
        || error instanceof HealthSourceRecordRevisionConflictError
        || error instanceof HealthWriteSizeError
        || error instanceof HealthWriteValidationError;
}

export interface BuiltHealthSourceRecordWrite {
    sourceRecord: HealthSourceRecord;
    chunks: HealthSampleChunk[];
}

interface PreparedHealthSourceRecordWrite extends BuiltHealthSourceRecordWrite {
    writeBytes: number;
}

function cleanUndefined<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function encodeHealthMetricFirestoreData(entry: HealthMetricEntry): HealthMetricEntry {
    const encoded = encodeHealthMetricSportsLibData(entry);

    if (encoded.kind !== 'value' || !encoded.sportsLibData) return encoded;

    const payload: HealthMetricEntry = { ...encoded };
    delete payload.canonical;

    if (payload.goal) {
        const goal = { ...payload.goal };
        delete goal.canonical;
        payload.goal = Object.keys(goal).length > 0 ? goal : undefined;
    }

    return cleanUndefined(payload);
}

function stableComparableValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(stableComparableValue);
    }

    if (!value || typeof value !== 'object') {
        return value === undefined ? null : value;
    }

    const source = value as Record<string, unknown>;

    return Object.keys(source).sort().reduce<Record<string, unknown>>((result, key) => {
        if (source[key] !== undefined) {
            result[key] = stableComparableValue(source[key]);
        }

        return result;
    }, {});
}

function stableValueKey(value: unknown): string {
    return JSON.stringify(stableComparableValue(value));
}

function sortStableValues<T>(values: readonly T[]): T[] {
    return values
        .map((value, index) => ({ value, index, key: stableValueKey(value) }))
        .sort((left, right) => (
            left.key < right.key ? -1 : left.key > right.key ? 1 : left.index - right.index
        ))
        .map(item => item.value);
}

function canonicalizeInput(input: HealthSourceRecordInput): HealthSourceRecordInput {
    return {
        ...input,
        metrics: sortStableValues(input.metrics),
        sampleSeries: sortStableValues(input.sampleSeries),
    };
}

async function generateOpaqueId(generateId: HealthIdGenerator, parts: readonly string[]): Promise<string> {
    // One length-preserving JSON part avoids delimiter collisions inside the shared ID generator.
    const id = await generateId([JSON.stringify(parts)]);

    if (!OPAQUE_ID_PATTERN.test(id)) {
        throw new HealthWriteValidationError('Health ID generator returned an invalid opaque ID.');
    }

    return id;
}

function validateWriteContext(userID: string, nowMs: number): void {
    if (typeof userID !== 'string'
        || userID.trim().length === 0
        || userID !== userID.trim()
        || userID.includes('/')
        || userID.length > 128) {
        throw new HealthWriteValidationError('userID must be a safe bounded non-empty document ID.');
    }

    if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
        throw new HealthWriteValidationError('nowMs must be a non-negative safe integer.');
    }
}

function documentBytes(value: unknown): number {
    const serialized = JSON.stringify(value);

    if (typeof serialized !== 'string') {
        throw new HealthWriteSizeError('Health document could not be serialized for bounded-size validation.');
    }

    return Buffer.byteLength(serialized, 'utf8');
}

export function assertHealthSourceRecordWriteSize(
    sourceRecord: HealthSourceRecord,
    chunks: readonly HealthSampleChunk[],
): void {
    let totalBytes = healthSourceRecordDocumentBytes(sourceRecord);

    for (const chunk of chunks) {
        totalBytes = addHealthSampleChunkWriteBytes(totalBytes, chunk);
    }
}

function healthSourceRecordDocumentBytes(sourceRecord: HealthSourceRecord): number {
    const bytes = documentBytes(sourceRecord);

    if (bytes > HEALTH_MAX_SOURCE_RECORD_DOCUMENT_BYTES) {
        throw new HealthWriteSizeError(`Health source record ${sourceRecord.id} exceeds the bounded document size.`);
    }

    return bytes;
}

function assertHealthReplacementWriteBytes(bytes: number): void {
    if (bytes > HEALTH_MAX_WRITE_BYTES) {
        throw new HealthWriteSizeError('Health source-record replacement exceeds the bounded transaction payload size.');
    }
}

function addHealthSampleChunkWriteBytes(totalBytes: number, chunk: HealthSampleChunk): number {
    const chunkBytes = documentBytes(chunk);

    if (chunkBytes > HEALTH_MAX_SAMPLE_CHUNK_DOCUMENT_BYTES) {
        throw new HealthWriteSizeError(`Health sample chunk ${chunk.id} exceeds the bounded document size.`);
    }

    const nextBytes = totalBytes + chunkBytes;
    assertHealthReplacementWriteBytes(nextBytes);

    return nextBytes;
}

function digestPayload(input: HealthSourceRecordInput): unknown {
    return stableComparableValue({
        provider: input.provider,
        sourceRecordType: input.sourceRecordType,
        sourceRecordKey: input.sourceRecordKey,
        kind: input.kind,
        calendarDate: input.calendarDate,
        startTimeMs: input.startTimeMs,
        endTimeMs: input.endTimeMs,
        timezoneOffsetSeconds: input.timezoneOffsetSeconds,
        metrics: input.metrics,
        coverage: input.coverage,
        device: input.device,
        sampleSeries: input.sampleSeries,
    });
}

function storedHealthRevisionWatermark(sourceRecord: HealthSourceRecord): number {
    const revisionOrder = sourceRecord.source.revision.order;
    const watermark = sourceRecord.source.maxObservedRevisionOrder ?? revisionOrder;

    if (!Number.isSafeInteger(watermark) || watermark < revisionOrder) {
        throw new HealthWriteValidationError(
            'Stored health source record violates the revision-watermark invariant.',
        );
    }

    return watermark;
}

export function buildHealthSourceRecordId(
    userID: string,
    source: Pick<HealthSourceRecordInput, 'provider' | 'providerAccountId' | 'sourceRecordType' | 'sourceRecordKey'>,
    generateId: HealthIdGenerator = generateIDFromParts,
): Promise<string> {
    return generateOpaqueId(generateId, [
        'health-source-record-v1',
        userID,
        source.provider,
        source.providerAccountId,
        source.sourceRecordType,
        source.sourceRecordKey,
    ]);
}

export async function buildHealthSourceRecordWrite(
    userID: string,
    value: unknown,
    nowMs = Date.now(),
    generateId: HealthIdGenerator = generateIDFromParts,
): Promise<BuiltHealthSourceRecordWrite> {
    const { sourceRecord, chunks } = await prepareHealthSourceRecordWrite(userID, value, nowMs, generateId);

    return { sourceRecord, chunks };
}

async function prepareHealthSourceRecordWrite(
    userID: string,
    value: unknown,
    nowMs: number,
    generateId: HealthIdGenerator,
): Promise<PreparedHealthSourceRecordWrite> {
    validateWriteContext(userID, nowMs);
    const input = canonicalizeInput(validateHealthSourceRecordInput(value));
    const accountKey = await generateOpaqueId(generateId, healthAccountIdentityParts(userID, input.provider, input.providerAccountId));

    const opaqueSourceRecordKey = await generateOpaqueId(generateId, [
        'health-source-key-v1',
        userID,
        input.provider,
        accountKey,
        input.sourceRecordType,
        input.sourceRecordKey,
    ]);

    const id = await buildHealthSourceRecordId(userID, input, generateId);

    const digest = await generateOpaqueId(generateId, [
        'health-source-record-content-v1',
        JSON.stringify(digestPayload(input)),
    ]);

    const opaqueRevisionToken = await generateOpaqueId(generateId, [
        'health-revision-token-v1',
        id,
        input.revision.token,
    ]);

    const revision = {
        order: input.revision.order,
        token: opaqueRevisionToken,
        digest,
    };

    const chunks: HealthSampleChunk[] = [];
    let chunkWriteBytes = 0;

    for (const series of input.sampleSeries) {
        const chunkCount = Math.ceil(series.offsetMs.length / HEALTH_MAX_SAMPLE_POINTS_PER_CHUNK);

        for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
            const sliceStart = chunkIndex * HEALTH_MAX_SAMPLE_POINTS_PER_CHUNK;
            const sliceEnd = Math.min(sliceStart + HEALTH_MAX_SAMPLE_POINTS_PER_CHUNK, series.offsetMs.length);
            const firstOffsetMs = series.offsetMs[sliceStart];
            const offsetMs = series.offsetMs.slice(sliceStart, sliceEnd).map(offset => offset - firstOffsetMs);

            const chunkId = await generateOpaqueId(generateId, [
                'health-chunk-v1',
                id,
                series.seriesKey,
                String(chunkIndex),
            ]);

            const chunk = cleanUndefined<HealthSampleChunk>({
                schemaVersion: HEALTH_SCHEMA_VERSION,
                id: chunkId,
                userID,
                parentSourceRecordId: id,
                provider: input.provider,
                accountKey,
                metricId: series.metricId,
                valueType: series.valueType,
                aggregation: series.aggregation,
                semanticVariant: series.semanticVariant,
                origin: series.origin,
                recordingMethod: series.recordingMethod,
                normalizationStatus: series.normalizationStatus,
                nativeMetric: series.nativeMetric,
                nativeUnit: series.nativeUnit,
                canonicalUnit: series.canonicalUnit,
                calendarDate: input.calendarDate,
                startTimeMs: input.startTimeMs + firstOffsetMs,
                endTimeMs: input.startTimeMs + firstOffsetMs + (offsetMs[offsetMs.length - 1] || 0),
                receivedAtMs: input.receivedAtMs,
                timezoneOffsetSeconds: input.timezoneOffsetSeconds,
                seriesKey: series.seriesKey,
                chunkIndex,
                offsetMs,
                nativeValues: series.nativeValues.slice(sliceStart, sliceEnd),
                canonicalValues: series.canonicalValues === null
                    ? null
                    : series.canonicalValues?.slice(sliceStart, sliceEnd),
                qualityCodes: series.qualityCodes === null
                    ? null
                    : series.qualityCodes?.slice(sliceStart, sliceEnd),
                coverage: series.coverage,
                device: series.device === undefined ? input.device : series.device,
                revision,
                createdAtMs: nowMs,
                updatedAtMs: nowMs,
            });

            chunkWriteBytes = addHealthSampleChunkWriteBytes(chunkWriteBytes, chunk);
            chunks.push(chunk);
        }
    }

    const metricIds = [...new Set([
        ...input.metrics.map(metric => metric.metricId),
        ...input.sampleSeries.map(series => series.metricId),
    ])].sort();

    const sourceRecord = cleanUndefined<HealthSourceRecord>({
        schemaVersion: HEALTH_SCHEMA_VERSION,
        id,
        userID,
        kind: input.kind,
        source: {
            provider: input.provider,
            accountKey,
            sourceRecordType: input.sourceRecordType,
            sourceRecordKey: opaqueSourceRecordKey,
            revision,
            maxObservedRevisionOrder: revision.order,
            receivedAtMs: input.receivedAtMs,
        },
        calendarDate: input.calendarDate,
        startTimeMs: input.startTimeMs,
        endTimeMs: input.endTimeMs,
        timezoneOffsetSeconds: input.timezoneOffsetSeconds,
        metrics: input.metrics.map(encodeHealthMetricFirestoreData),
        metricIds,
        coverage: input.coverage,
        device: input.device,
        sampleChunkIds: chunks.map(chunk => chunk.id),
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
    });

    const writeBytes = healthSourceRecordDocumentBytes(sourceRecord) + chunkWriteBytes;
    assertHealthReplacementWriteBytes(writeBytes);

    return { sourceRecord, chunks, writeBytes };
}

function userHealthCollection(
    db: admin.firestore.Firestore,
    userID: string,
    collectionId: string,
): admin.firestore.CollectionReference {
    return db.collection('users').doc(userID).collection(collectionId);
}

async function getHealthLifecycleGuardSnapshot(
    transaction: admin.firestore.Transaction,
    ref: admin.firestore.DocumentReference,
): Promise<admin.firestore.DocumentSnapshot> {
    try {
        return await transaction.get(ref);
    } catch {
        // A datastore error can include the document path, and provider token
        // document IDs are raw account IDs. Never propagate that detail into
        // queue errors, sync state, or logs.
        throw new HealthLifecycleGuardReadError();
    }
}

type HealthLifecycleSnapshotReader = (
    ref: admin.firestore.DocumentReference,
) => Promise<admin.firestore.DocumentSnapshot>;

function createHealthLifecycleSnapshotReader(
    transaction: admin.firestore.Transaction,
): HealthLifecycleSnapshotReader {
    const snapshots = new Map<string, Promise<admin.firestore.DocumentSnapshot>>();

    return ref => {
        const existing = snapshots.get(ref.path);

        if (existing) return existing;
        const pending = getHealthLifecycleGuardSnapshot(transaction, ref);
        snapshots.set(ref.path, pending);

        return pending;
    };
}

async function healthLifecycleFieldsMatch(
    readSnapshot: HealthLifecycleSnapshotReader,
    guard: HealthLifecycleDocumentFieldGuard,
): Promise<boolean> {
    const snapshot = await readSnapshot(guard.documentRef);

    const data = snapshot.exists
        ? snapshot.data() as Record<string, unknown> | undefined
        : undefined;

    return Boolean(data) && !Object.entries(guard.expectedFields)
        .some(([field, expectedValue]) => data?.[field] !== expectedValue);
}

async function allHealthLifecycleFieldsMatch(
    readSnapshot: HealthLifecycleSnapshotReader,
    dependencies: Pick<
        HealthWriterDependencies & HealthSyncStateWriterDependencies,
        'requiredDocumentFieldValues' | 'additionalRequiredDocumentFieldValues'
    >,
): Promise<boolean> {
    const guards = [
        ...(dependencies.requiredDocumentFieldValues
            ? [dependencies.requiredDocumentFieldValues]
            : []),
        ...(dependencies.additionalRequiredDocumentFieldValues || []),
    ];

    // Overlap independent reads, but drain them before this transaction can end.
    // Inspect in guard order to retain the first mismatch/read-error decision.
    const checks = await Promise.allSettled(guards.map(guard => healthLifecycleFieldsMatch(readSnapshot, guard)));

    for (const check of checks) {
        if (check.status === 'rejected') throw check.reason;

        if (!check.value) return false;
    }

    return true;
}

function healthLifecycleSnapshotMatchesCredential(
    snapshot: admin.firestore.DocumentSnapshot,
    expectedCredential: TokenCredentialSnapshot | undefined,
): boolean {
    if (!snapshot.exists) return false;

    if (!expectedCredential) return true;

    return areTokenCredentialSnapshotsEqual(
        getTokenCredentialSnapshot(snapshot.data() as Record<string, unknown> | undefined),
        expectedCredential,
    );
}

function validateRequiredExistingHealthLifecycleGuard(
    dependencies: Pick<
        HealthWriterDependencies & HealthSyncStateWriterDependencies,
        'requiredExistingDocumentRef' | 'requiredExistingTokenCredential'
    >,
): void {
    if (dependencies.requiredExistingTokenCredential
        && !dependencies.requiredExistingDocumentRef) {
        throw new HealthWriteValidationError(
            'An existing Health token-credential guard requires a document reference.',
        );
    }
}

interface PlannedHealthSourceRecordWrite {
    sourceRecordRef: admin.firestore.DocumentReference;
    staleChunkIds: readonly string[];
    chunks: readonly HealthSampleChunk[];
    sourceRecord: HealthSourceRecord | null;
    updateRevisionWatermark: number | null;
    result: HealthSourceRecordWriteResult;
}

function skippedHealthSourceRecordWriteResult(
    built: BuiltHealthSourceRecordWrite,
    status: 'skipped_deleted_user' | 'skipped_lifecycle_guard',
): HealthSourceRecordWriteResult {
    return {
        sourceRecordId: built.sourceRecord.id,
        status,
        sourceRecord: null,
        chunksWritten: 0,
        chunksDeleted: 0,
    };
}

function assertPreparedHealthSourceRecordBatchIsBounded(
    prepared: readonly PreparedHealthSourceRecordWrite[],
): void {
    if (prepared.length > HEALTH_SOURCE_RECORD_TRANSACTION_BATCH_SIZE) {
        throw new HealthSourceRecordBatchSplitRequiredError();
    }

    let batchBytes = 0;
    const sourceRecordIds = new Set<string>();

    for (const item of prepared) {
        if (sourceRecordIds.has(item.sourceRecord.id)
            || batchBytes + item.writeBytes > HEALTH_MAX_WRITE_BYTES) {
            throw new HealthSourceRecordBatchSplitRequiredError();
        }

        batchBytes += item.writeBytes;
        sourceRecordIds.add(item.sourceRecord.id);
    }
}

async function replacePreparedHealthSourceRecordBatch(
    userID: string,
    prepared: readonly PreparedHealthSourceRecordWrite[],
    nowMs: number,
    dependencies: HealthWriterDependencies,
): Promise<HealthSourceRecordWriteResult[]> {
    const db = dependencies.db || admin.firestore();
    const chunkCollection = userHealthCollection(db, userID, HEALTH_SAMPLE_CHUNKS_COLLECTION_ID);

    const results = await db.runTransaction(async transaction => {
        await assertHistoryWrite(transaction);
        let deletionGuard;

        try {
            deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, userID, nowMs);
        } catch (error) {
            throw new UserDeletionGuardReadError(userID, 'health_source_record_write', error);
        }

        if (deletionGuard.shouldSkip || deletionGuard.demo && (!dependencies.demoProvisioning || !dependencies.transactionPrecondition)) {
            return prepared.map(item => skippedHealthSourceRecordWriteResult(
                item,
                'skipped_deleted_user',
            ));
        }

        await dependencies.transactionPrecondition?.(transaction);
        const readLifecycleSnapshot = createHealthLifecycleSnapshotReader(transaction);

        if (dependencies.requiredExistingDocumentRef) {
            const requiredExistingSnapshot = await readLifecycleSnapshot(
                dependencies.requiredExistingDocumentRef,
            );

            if (!healthLifecycleSnapshotMatchesCredential(
                requiredExistingSnapshot,
                dependencies.requiredExistingTokenCredential,
            )) {
                return prepared.map(item => skippedHealthSourceRecordWriteResult(
                    item,
                    'skipped_lifecycle_guard',
                ));
            }
        }

        const deletionMarkerExists = dependencies.requiredMissingDocumentRef
            && (await readLifecycleSnapshot(dependencies.requiredMissingDocumentRef)).exists;

        if (deletionMarkerExists || !(await allHealthLifecycleFieldsMatch(readLifecycleSnapshot, dependencies))) {
            return prepared.map(item => skippedHealthSourceRecordWriteResult(
                item,
                'skipped_lifecycle_guard',
            ));
        }

        const sourceRecordRefs = prepared.map(item => userHealthCollection(
            db,
            userID,
            HEALTH_SOURCE_RECORDS_COLLECTION_ID,
        ).doc(item.sourceRecord.id));

        const snapshots = await Promise.all(sourceRecordRefs.map(ref => transaction.get(ref)));
        const plans: PlannedHealthSourceRecordWrite[] = [];
        let writeOperations = 0;

        for (let index = 0; index < prepared.length; index += 1) {
            const built = prepared[index];
            const sourceRecordRef = sourceRecordRefs[index];
            const snapshot = snapshots[index];
            const existingSourceRecord = snapshot.exists ? snapshot.data() as HealthSourceRecord : null;

            const existingRevisionWatermark = existingSourceRecord
                ? storedHealthRevisionWatermark(existingSourceRecord)
                : null;

            if (existingSourceRecord
                && existingRevisionWatermark! > built.sourceRecord.source.revision.order) {
                plans.push({
                    sourceRecordRef,
                    staleChunkIds: [],
                    chunks: [],
                    sourceRecord: null,
                    updateRevisionWatermark: null,
                    result: {
                        sourceRecordId: existingSourceRecord.id,
                        status: 'stale',
                        sourceRecord: existingSourceRecord,
                        chunksWritten: 0,
                        chunksDeleted: 0,
                    },
                });
                continue;
            }

            const unchanged = existingSourceRecord
                && existingSourceRecord.source.revision.token === built.sourceRecord.source.revision.token
                && existingSourceRecord.source.revision.digest === built.sourceRecord.source.revision.digest;

            if (unchanged) {
                const updateRevisionWatermark = existingRevisionWatermark! < built.sourceRecord.source.revision.order
                    ? built.sourceRecord.source.revision.order
                    : null;

                const sourceRecord = updateRevisionWatermark !== null
                    ? {
                        ...existingSourceRecord,
                        source: {
                            ...existingSourceRecord.source,
                            maxObservedRevisionOrder: updateRevisionWatermark,
                        },
                    }
                    : existingSourceRecord;

                if (updateRevisionWatermark !== null) writeOperations += 1;
                plans.push({
                    sourceRecordRef,
                    staleChunkIds: [],
                    chunks: [],
                    sourceRecord: null,
                    updateRevisionWatermark,
                    result: {
                        sourceRecordId: existingSourceRecord.id,
                        status: 'unchanged',
                        sourceRecord,
                        chunksWritten: 0,
                        chunksDeleted: 0,
                    },
                });
                continue;
            }

            if (existingSourceRecord
                && existingRevisionWatermark === built.sourceRecord.source.revision.order) {
                throw new HealthSourceRecordRevisionConflictError(built.sourceRecord.id);
            }

            const existingChunkIds = existingSourceRecord?.sampleChunkIds || [];

            if (!Array.isArray(existingChunkIds)
                || existingChunkIds.length > HEALTH_MAX_SAMPLE_CHUNKS_PER_SOURCE_RECORD
                || new Set(existingChunkIds).size !== existingChunkIds.length
                || existingChunkIds.some(chunkId => typeof chunkId !== 'string' || !OPAQUE_ID_PATTERN.test(chunkId))) {
                throw new HealthWriteValidationError(
                    'Stored health source record violates the bounded sample-chunk invariant.',
                );
            }

            const incomingChunkIds = new Set(built.sourceRecord.sampleChunkIds);
            const staleChunkIds = existingChunkIds.filter(chunkId => !incomingChunkIds.has(chunkId));

            const sourceRecord = {
                ...built.sourceRecord,
                createdAtMs: existingSourceRecord?.createdAtMs ?? built.sourceRecord.createdAtMs,
            };

            writeOperations += staleChunkIds.length + built.chunks.length + 1;
            plans.push({
                sourceRecordRef,
                staleChunkIds,
                chunks: built.chunks,
                sourceRecord,
                updateRevisionWatermark: null,
                result: {
                    sourceRecordId: sourceRecord.id,
                    status: 'written',
                    sourceRecord,
                    chunksWritten: built.chunks.length,
                    chunksDeleted: staleChunkIds.length,
                },
            });
        }

        if (writeOperations > HEALTH_SOURCE_RECORD_TRANSACTION_MAX_WRITES) {
            throw new HealthSourceRecordBatchSplitRequiredError();
        }

        for (const plan of plans) {
            if (plan.updateRevisionWatermark !== null) {
                transaction.update(plan.sourceRecordRef, {
                    'source.maxObservedRevisionOrder': plan.updateRevisionWatermark,
                });
            }

            for (const chunkId of plan.staleChunkIds) {
                // Health sample chunks are permanent leaf documents by schema; descendants are forbidden by Rules.
                transaction.delete(chunkCollection.doc(chunkId));
            }

            for (const chunk of plan.chunks) {
                transaction.set(chunkCollection.doc(chunk.id), chunk);
            }

            if (plan.sourceRecord) {
                transaction.set(plan.sourceRecordRef, plan.sourceRecord);
            }
        }

        return plans.map(plan => plan.result);
    });

    for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        logger.info('[HealthSync] Health source-record write completed.', {
            provider: prepared[index].sourceRecord.source.provider,
            sourceRecordId: prepared[index].sourceRecord.id,
            status: result.status,
            chunksWritten: result.chunksWritten,
            chunksDeleted: result.chunksDeleted,
        });
    }

    return results;
}

export async function replaceHealthSourceRecords(
    userID: string,
    values: readonly unknown[],
    nowMs = Date.now(),
    dependencies: HealthWriterDependencies = {},
): Promise<HealthSourceRecordWriteResult[]> {
    validateWriteContext(userID, nowMs);
    validateRequiredExistingHealthLifecycleGuard(dependencies);

    if (values.length === 0) return [];

    if (values.length > HEALTH_SOURCE_RECORD_TRANSACTION_BATCH_SIZE) {
        throw new HealthSourceRecordBatchSplitRequiredError();
    }

    const generateId = dependencies.generateId || generateIDFromParts;

    const prepared = await Promise.all(values.map(value => (
        prepareHealthSourceRecordWrite(userID, value, nowMs, generateId)
    )));

    assertPreparedHealthSourceRecordBatchIsBounded(prepared);

    return replacePreparedHealthSourceRecordBatch(userID, prepared, nowMs, dependencies);
}

export async function replaceHealthSourceRecord(
    userID: string,
    value: unknown,
    nowMs = Date.now(),
    dependencies: HealthWriterDependencies = {},
): Promise<HealthSourceRecordWriteResult> {
    const [result] = await replaceHealthSourceRecords(userID, [value], nowMs, dependencies);

    return result;
}

export interface HealthSyncStateUpdate {
    status?: HealthSyncStatus;
    retryPending?: boolean;
    lastWebhookAtMs?: number | null;
    lastPollAtMs?: number | null;
    lastSyncedAtMs?: number | null;
    lastObservedAtMs?: number | null;
    lastErrorCode?: string | null;
}

function optionalSyncTime(value: unknown, field: string): number | null | undefined {
    if (value === undefined || value === null) {
        return value as null | undefined;
    }

    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new HealthWriteValidationError(`${field} must be a non-negative safe integer or null.`);
    }

    return value;
}

function monotonicSyncTime(
    incoming: number | null | undefined,
    existing: unknown,
    staleUpdate: boolean,
): number | null | undefined {
    if (staleUpdate && incoming === null) {
        return undefined;
    }

    if (incoming === null || incoming === undefined) {
        return incoming;
    }

    return typeof existing === 'number' && Number.isSafeInteger(existing) && existing > incoming
        ? undefined
        : incoming;
}

function validateSyncUpdate(provider: unknown, value: unknown): { provider: HealthProvider; update: HealthSyncStateUpdate } {
    if (!isHealthProvider(provider) || provider === HEALTH_PROVIDERS.QuantifiedSelf) {
        throw new HealthWriteValidationError('Health sync provider is not supported.');
    }

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new HealthWriteValidationError('Health sync update must be an object.');
    }

    const input = value as Record<string, unknown>;
    let status: HealthSyncStatus | undefined;

    if (input.status !== undefined) {
        if (typeof input.status !== 'string' || !Object.values(HEALTH_SYNC_STATUSES).includes(input.status as HealthSyncStatus)) {
            throw new HealthWriteValidationError('Health sync status is not supported.');
        }

        status = input.status as HealthSyncStatus;
    }

    if (input.retryPending !== undefined && typeof input.retryPending !== 'boolean') {
        throw new HealthWriteValidationError('retryPending must be a boolean.');
    }

    if (input.retryPending === true && status !== HEALTH_SYNC_STATUSES.Failed) {
        throw new HealthWriteValidationError('A pending retry requires a failed sync attempt.');
    }

    let lastErrorCode: string | null | undefined;

    if (input.lastErrorCode === null) {
        lastErrorCode = null;
    } else if (input.lastErrorCode !== undefined) {
        if (typeof input.lastErrorCode !== 'string'
            || input.lastErrorCode.length === 0
            || input.lastErrorCode.length > 64
            || !/^[a-z0-9_.:-]+$/i.test(input.lastErrorCode)) {
            throw new HealthWriteValidationError('lastErrorCode must be an opaque bounded error code.');
        }

        lastErrorCode = input.lastErrorCode;
    }

    return {
        provider,
        update: {
            status,
            retryPending: input.retryPending as boolean | undefined,
            lastWebhookAtMs: optionalSyncTime(input.lastWebhookAtMs, 'lastWebhookAtMs'),
            lastPollAtMs: optionalSyncTime(input.lastPollAtMs, 'lastPollAtMs'),
            lastSyncedAtMs: optionalSyncTime(input.lastSyncedAtMs, 'lastSyncedAtMs'),
            lastObservedAtMs: optionalSyncTime(input.lastObservedAtMs, 'lastObservedAtMs'),
            lastErrorCode,
        },
    };
}

export async function updateHealthSyncState(
    userID: string,
    providerValue: unknown,
    updateValue: unknown,
    nowMs = Date.now(),
    dependencies: HealthSyncStateWriterDependencies = {},
): Promise<boolean> {
    validateWriteContext(userID, nowMs);
    validateRequiredExistingHealthLifecycleGuard(dependencies);
    const { provider, update } = validateSyncUpdate(providerValue, updateValue);
    const conditionalUpdate = dependencies.updateWhenDocumentFieldEquals;

    const hasLifecycleGuard = Boolean(
        dependencies.requiredMissingDocumentRef
        || dependencies.requiredExistingDocumentRef
        || dependencies.requiredDocumentFieldValues
        || dependencies.additionalRequiredDocumentFieldValues?.length,
    );

    if (dependencies.authoritativeLifecycleTransition && !hasLifecycleGuard) {
        throw new HealthWriteValidationError(
            'An authoritative Health lifecycle transition requires a lifecycle guard.',
        );
    }

    if (conditionalUpdate && !/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(conditionalUpdate.field)) {
        throw new HealthWriteValidationError('Conditional Health lifecycle field is invalid.');
    }

    const alternateUpdate = conditionalUpdate
        ? validateSyncUpdate(provider, conditionalUpdate.updateValue).update
        : null;

    const db = dependencies.db || admin.firestore();
    const stateRef = userHealthCollection(db, userID, HEALTH_SYNC_STATE_COLLECTION_ID).doc(provider);

    const writeInTransaction = async (transaction: admin.firestore.Transaction): Promise<boolean> => {
        await assertHistoryWrite(transaction);
        let deletionGuard;

        try {
            deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, userID, nowMs);
        } catch (error) {
            throw new UserDeletionGuardReadError(userID, 'health_sync_state_write', error);
        }

        if (deletionGuard.shouldSkip) {
            return false;
        }

        const readLifecycleSnapshot = createHealthLifecycleSnapshotReader(transaction);

        if (dependencies.requiredMissingDocumentRef) {
            const requiredMissingSnapshot = await readLifecycleSnapshot(
                dependencies.requiredMissingDocumentRef,
            );

            if (requiredMissingSnapshot.exists) {
                return false;
            }
        }

        if (dependencies.requiredExistingDocumentRef) {
            const requiredExistingSnapshot = await readLifecycleSnapshot(
                dependencies.requiredExistingDocumentRef,
            );

            if (!healthLifecycleSnapshotMatchesCredential(
                requiredExistingSnapshot,
                dependencies.requiredExistingTokenCredential,
            )) {
                return false;
            }
        }

        if (!(await allHealthLifecycleFieldsMatch(readLifecycleSnapshot, dependencies))) {
            return false;
        }

        let effectiveUpdate = update;

        if (conditionalUpdate && alternateUpdate) {
            const conditionalSnapshot = await readLifecycleSnapshot(
                conditionalUpdate.documentRef,
            );

            const conditionalData = conditionalSnapshot.exists
                ? conditionalSnapshot.data() as Record<string, unknown> | undefined
                : undefined;

            if (conditionalData?.[conditionalUpdate.field] === conditionalUpdate.expectedValue) {
                effectiveUpdate = alternateUpdate;
            }
        }

        const snapshot = await transaction.get(stateRef);

        const existing = snapshot.exists
            ? snapshot.data() as Partial<HealthSyncState>
            : null;

        const existingUpdatedAtMs = typeof existing?.updatedAtMs === 'number'
            && Number.isSafeInteger(existing.updatedAtMs)
            ? existing.updatedAtMs
            : null;

        const staleUpdate = existingUpdatedAtMs !== null && existingUpdatedAtMs > nowMs;
        const preserveNewerStatus = staleUpdate && !dependencies.authoritativeLifecycleTransition;

        const updatedAtMs = existingUpdatedAtMs === null
            ? nowMs
            : Math.max(existingUpdatedAtMs, nowMs);

        const state: Partial<HealthSyncState> & Pick<HealthSyncState, 'provider' | 'updatedAtMs'> = cleanUndefined({
            provider,
            ...effectiveUpdate,
            status: preserveNewerStatus
                ? undefined
                : effectiveUpdate.status ?? (snapshot.exists ? undefined : HEALTH_SYNC_STATUSES.Ready),
            retryPending: preserveNewerStatus
                ? undefined
                : effectiveUpdate.status !== undefined
                    ? effectiveUpdate.status === HEALTH_SYNC_STATUSES.Failed && effectiveUpdate.retryPending === true
                    : effectiveUpdate.retryPending,
            lastWebhookAtMs: monotonicSyncTime(effectiveUpdate.lastWebhookAtMs, existing?.lastWebhookAtMs, staleUpdate),
            lastPollAtMs: monotonicSyncTime(effectiveUpdate.lastPollAtMs, existing?.lastPollAtMs, staleUpdate),
            lastSyncedAtMs: monotonicSyncTime(effectiveUpdate.lastSyncedAtMs, existing?.lastSyncedAtMs, staleUpdate),
            lastObservedAtMs: monotonicSyncTime(effectiveUpdate.lastObservedAtMs, existing?.lastObservedAtMs, staleUpdate),
            lastErrorCode: preserveNewerStatus ? undefined : effectiveUpdate.lastErrorCode,
            updatedAtMs,
        });

        transaction.set(stateRef, state, { merge: true });

        return true;
    };

    const written = dependencies.transaction
        ? await writeInTransaction(dependencies.transaction)
        : await db.runTransaction(writeInTransaction);

    if (!dependencies.transaction) logger.info('[HealthSync] Health sync state write completed.', { provider, written });

    return written;
}

/** Disconnecting a provider changes only sync state; imported health history is intentionally retained. */
export function markHealthProviderDisconnected(
    userID: string,
    provider: HealthProvider,
    nowMs = Date.now(),
    dependencies: HealthSyncStateWriterDependencies = {},
): Promise<boolean> {
    return updateHealthSyncState(userID, provider, {
        status: HEALTH_SYNC_STATUSES.Disconnected,
        lastErrorCode: null,
    }, nowMs, dependencies);
}
