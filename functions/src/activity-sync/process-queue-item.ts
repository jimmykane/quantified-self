import { readTemporarySendFile } from '../activity-send/temporary-source';
import * as admin from 'firebase-admin';
import { createHash } from 'node:crypto';
import { isSendWindowOpen } from '../activity-send/policy';
import { FieldValue } from 'firebase-admin/firestore';
import { manualReconciliationRetention, missingQueueExpiryFields, TTL_CONFIG } from '../shared/ttl-config';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';
import {
    ActivitySyncQueueItemInterface,
    ActivitySyncUploadContinuation,
} from '../queue/queue-item.interface';
import {
    QueueResult,
    QUEUE_DEFERRED_REASONS,
    QUEUE_SKIPPED_REASONS,
    ProviderOperationStillInFlightError,
    PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
    deferQueueItemForPendingDisconnect,
    deferQueueItemForPendingDisconnectIfCurrentUserActive,
    deferQueueItemForReconnectRequiredIfCurrentUserActive,
    increaseRetryCountIfCurrentUserActive,
    isProviderOperationInFlightLeaseActive,
    markQueueItemSkipped,
    moveToDeadLetterQueueIfCurrentUserActive,
    type QueueManualReconciliationState,
} from '../queue-utils';
import { ACTIVITY_SYNC_ROUTE_IDS, HISTORICAL_MANUAL_ACTIVITY_ROUTE_IDS, ActivityDeliverySource, ActivitySyncRouteId, getActivityDeliveryRoute } from '../../../shared/activity-sync-routes';
import {
    HISTORICAL_FIT_MAX_BYTES,
    HistoricalOriginalIneligibleError,
    isStorageObjectMissing,
    MANUAL_UPLOAD_ORIGIN_DOC_ID,
    matchesLegacyManualUploadID,
    readHistoricalManualFit,
} from './historical-manual-original';
import { inspectFitPayload } from '../shared/fit-payload';
import { isActivitySyncRouteEnabledForUser } from './settings';
import { getServiceConnectionMeta } from '../service-connection-meta';
import {
    isDisconnectPendingServiceConnection,
    isReconnectRequiredServiceConnection,
    isServiceUnavailableForSyncConnection,
} from '../../../shared/service-connection';
import {
    setActivitySyncFailedMetadata,
    setActivitySyncProcessingMetadata,
    setActivitySyncRetryingMetadata,
    setActivitySyncRetryingMetadataIfQueueItemDeferred,
    setActivitySyncSkippedMetadata,
    setActivitySyncSuccessMetadata,
    toActivitySyncMetadataError,
} from './metadata';
import {
    getSuuntoActivityUploadStatus,
    recordSuccessfulSuuntoActivityUploadForQueueItem,
    resumeSuuntoActivityBlobUpload,
    SuuntoActivityBlobContinuation,
    SuuntoActivityUploadStatePersistenceError,
    SuuntoActivityUploadStatePersistenceSkippedError,
    uploadActivityFileToSuunto,
} from '../suunto/activities';
import { SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME } from '../suunto/constants';
import { getWahooActivityUploadStatus, uploadActivityFileToWahoo } from '../wahoo/activities';
import {
    getWahooWorkoutTypeById,
    resolveCanonicalActivityTypes,
    resolveWahooWorkoutType,
} from '../../../shared/wahoo-activity-types';
import { WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME } from '../wahoo/constants';
import { isWahooReconnectRequiredError } from '../wahoo/refresh-recovery';
import { getWahooRateLimitCooldownSeconds, WAHOO_RATE_LIMIT_MAX_RESET_SECONDS } from '../wahoo/rate-limit';
import { getCOROSActivityUploadStatus, uploadActivityFileToCOROS, type COROSActivityUploadCountOptions, type COROSActivityUploadOptions } from '../coros/activities';
import { createCOROSGenericRetryFIT, logCOROSGenericActivityFallback, prepareCOROSActivityFITUpload, readCOROSActivityFITCategory } from '../coros/activity-fit';
import { getActiveCOROSTokenSnapshot } from '../coros/account';
import { hasProAccess } from '../utils';
import { getActivitySyncRouteAllowlistConfigError, isActivitySyncRouteUserAllowlisted } from './allowlist';
import { shouldSkipQueueWorkForDeletedUser } from '../queue/user-deletion-skip';
import { ProviderPendingDisconnectError } from '../shared/provider-pending-disconnect-error';
import {
    QueueItemUserGuardedUpdateResult,
    updateQueueItemIfUserActive,
    type UpdateQueueItemIfUserActiveParams,
} from '../queue/dispatch-marker';
import {
    isProviderOperationError,
    ProviderOperationError,
    toProviderOperationLogDetails,
} from '../shared/provider-operation-error';
import { recordActivitySyncOutboundFingerprint } from './outbound-fingerprint';
import {
    DisabledSyncRouteTransitionResult,
    finalizeDisabledSyncRouteIfCurrent,
} from '../queue/sync-route-eligibility';
import { getCloudTaskRetryBackoffSeconds, PROVIDER_MAX_RETRY_COUNT } from '../shared/queue-config';
import { activityDeliveryFailureOutcome, recordActivityDeliveryCommit, recordActivityDeliveryCompletion } from './monitoring';

// Roll back selection only: persisted Generic attempts and their polls remain understood.
const COROS_GENERIC_FALLBACK_SELECTION_ENABLED = true;

const COROS_FALLBACK_ROUTES = new Map([
    [ServiceNames.GarminAPI, ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI],
    [ServiceNames.SuuntoApp, ACTIVITY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI],
    [ServiceNames.WahooAPI, ACTIVITY_SYNC_ROUTE_IDS.WahooAPI_to_COROSAPI],
]);

function isAutomaticCOROSDelivery(item: ActivitySyncQueueItemInterface): boolean {
    return item.destinationServiceName === ServiceNames.COROSAPI
        && (item.deliveryMode === undefined || item.deliveryMode === 'automatic')
        && item.manual === false && !item.sendBatchID && !item.sendRowID && item.sourceServiceName !== 'manualUpload'
        && COROS_FALLBACK_ROUTES.get(item.sourceServiceName) === item.routeId;
}

function isHistoricalCOROSFallbackDelivery(item: ActivitySyncQueueItemInterface): boolean {
    return item.destinationServiceName === ServiceNames.COROSAPI
        && item.deliveryMode === 'historical' && item.manual === true
        && !!item.sendBatchID && !!item.sendRowID && !!item.destinationPinnedProviderUserID && !!item.originalFile?.generation
        && (item.sourceServiceName === 'manualUpload'
            ? item.routeId === HISTORICAL_MANUAL_ACTIVITY_ROUTE_IDS.COROSAPI
            : COROS_FALLBACK_ROUTES.get(item.sourceServiceName) === item.routeId);
}

function isCOROSGenericFallbackDelivery(item: ActivitySyncQueueItemInterface): boolean {
    return isAutomaticCOROSDelivery(item) || isHistoricalCOROSFallbackDelivery(item);
}

async function getClosedSendWindowReason(item: ActivitySyncQueueItemInterface): Promise<'send_stopped' | 'send_source_expired' | undefined> {
    const operation = (await admin.firestore().doc(`users/${item.userID}/activitySendOperations/${item.sendBatchID}`).get()).data();

    if (!isSendWindowOpen(operation)) return operation?.stopped ? 'send_stopped' : 'send_source_expired';

    return undefined;
}

function sendWindowAuthorization(item: ActivitySyncQueueItemInterface): NonNullable<UpdateQueueItemIfUserActiveParams['isAuthorizedInTransaction']> {
    return async (db, transaction) => isSendWindowOpen((await transaction.get(
        db.doc(`users/${item.userID}/activitySendOperations/${item.sendBatchID}`),
    )).data());
}

function originalFITSHA256(fit: Buffer): string {
    return createHash('sha256').update(fit).digest('hex');
}

function isCOROSProcessingFailure(error: ProviderOperationError): boolean {
    return error.serviceName === ServiceNames.COROSAPI && error.operation === 'activity_upload_status'
        && error.code === 'provider-processing-failed' && error.providerStatus === -1;
}

function isExactCOROSProcessingFailure(item: ActivitySyncQueueItemInterface, error: ProviderOperationError): boolean {
    const account = item.destinationProviderUserID;

    return item.destinationServiceName === ServiceNames.COROSAPI
        && isCOROSProcessingFailure(error) && !!account && !!item.destinationUploadID
        && error.providerOperationId === item.destinationUploadID && error.providerUserId === account
        && (!item.destinationRestartProviderUserID || item.destinationRestartProviderUserID === account)
        && (!item.destinationPinnedProviderUserID || item.destinationPinnedProviderUserID === account);
}

function toExtension(path?: string, extension?: string): string {
    if (extension && typeof extension === 'string' && extension.trim().length > 0) {
        return extension.trim().toLowerCase();
    }

    if (!path || typeof path !== 'string') {
        return '';
    }

    const dotIndex = path.lastIndexOf('.');

    if (dotIndex < 0 || dotIndex === path.length - 1) {
        return '';
    }

    return path.slice(dotIndex + 1).toLowerCase();
}

function toError(error: unknown): Error {
    if (error instanceof Error) {
        return error;
    }

    return new Error(`${error}`);
}

interface ErrorLike {
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    message?: unknown;
    details?: unknown;
}

function asErrorLike(error: unknown): ErrorLike {
    if (!error || typeof error !== 'object') {
        return {};
    }

    return error as ErrorLike;
}

function getWahooRateLimitRetryAtMs(error: unknown): number | null {
    const errorLike = asErrorLike(error);

    if (errorLike.code !== 'resource-exhausted' && errorLike.statusCode !== 429) return null;
    const details = errorLike.details as { retryAfterSeconds?: unknown } | undefined;
    const delay = Number(isProviderOperationError(error) ? error.retryAfterSeconds : details?.retryAfterSeconds);

    return getWahooCooldownRetryAtMs(delay);
}

function getWahooCooldownRetryAtMs(delay: number): number {
    const delaySeconds = Number.isFinite(delay) && delay > 0
        ? Math.min(delay, WAHOO_RATE_LIMIT_MAX_RESET_SECONDS + 5)
        : 300;

    // Spread the release of waiting jobs without resending accepted uploads.
    return Date.now() + (Math.ceil(delaySeconds) + 1 + Math.floor(Math.random() * 30)) * 1000;
}

const TRANSIENT_ACTIVITY_SYNC_ERROR_CODES = new Set([
    'aborted',
    'deadline-exceeded',
    'unavailable',
    'resource-exhausted',
    'etimedout',
    'econnreset',
    'econnrefused',
    'eai-again',
]);

const TRANSIENT_ACTIVITY_SYNC_GRPC_CODES = new Set([
  4, // DEADLINE_EXCEEDED
  8, // RESOURCE_EXHAUSTED
  10, // ABORTED
  14, // UNAVAILABLE
]);

const TRANSIENT_ACTIVITY_SYNC_STATUS_CODES = new Set([
    408,
    429,
    500,
    502,
    503,
    504,
]);

function toNormalizedErrorCode(value: unknown): string {
    return `${value || ''}`.trim().toLowerCase().replace(/_/g, '-');
}

function toFiniteNumber(value: unknown): number | null {
    const numericValue = Number(value);

    if (!Number.isFinite(numericValue)) {
        return null;
    }

    return numericValue;
}

function isTransientActivitySyncError(error: unknown): boolean {
    const errorLike = asErrorLike(error);

    const normalizedCode = toNormalizedErrorCode(errorLike.code);
    const normalizedStatus = toNormalizedErrorCode(errorLike.status);

    if (TRANSIENT_ACTIVITY_SYNC_ERROR_CODES.has(normalizedCode) || TRANSIENT_ACTIVITY_SYNC_ERROR_CODES.has(normalizedStatus)) {
        return true;
    }

    const grpcCode = toFiniteNumber(errorLike.code);
    const grpcStatus = toFiniteNumber(errorLike.status);

    if (
        (grpcCode !== null && TRANSIENT_ACTIVITY_SYNC_GRPC_CODES.has(grpcCode)) ||
        (grpcStatus !== null && TRANSIENT_ACTIVITY_SYNC_GRPC_CODES.has(grpcStatus)) ||
        (grpcCode !== null && TRANSIENT_ACTIVITY_SYNC_STATUS_CODES.has(grpcCode)) ||
        (grpcStatus !== null && TRANSIENT_ACTIVITY_SYNC_STATUS_CODES.has(grpcStatus))
    ) {
        return true;
    }

    const statusCode = toFiniteNumber(errorLike.statusCode);

    return statusCode !== null && TRANSIENT_ACTIVITY_SYNC_STATUS_CODES.has(statusCode);
}

function isLegacyRetryableSuuntoActivitySyncError(queueItem: ActivitySyncQueueItemInterface, error: unknown): boolean {
    if (queueItem.destinationServiceName !== ServiceNames.SuuntoApp) {
        return false;
    }

    const errorLike = asErrorLike(error);

    const message = `${errorLike.message || (error instanceof Error ? error.message : '')}`
        .trim()
        .toLowerCase();

    // Compatibility for workers deployed with the July 2026 Suunto outage
    // mitigation before provider failures became typed at the API boundary.
    return message === 'suunto processing failed: internal error';
}

function isSkippableAuthenticationError(error: unknown): boolean {
    const errorLike = asErrorLike(error);
    const httpsCode = `${errorLike.code || ''}`.trim().toLowerCase();

    return httpsCode === 'unauthenticated' || httpsCode === 'permission-denied';
}

function isWahooWriteScopeError(error: unknown): boolean {
    return error instanceof Error && error.name === 'WahooWorkoutWriteScopeRequiredError';
}

function isAccountDeletionSkipError(error: unknown): boolean {
    return error instanceof Error
        && (
            error.name === 'TokenRefreshSkippedForDeletedUserError'
            || error.name === 'SuuntoActivityUploadSkippedForDeletedUserError'
            || error.name === 'WahooActivityUploadSkippedForDeletedUserError'
            || error.name === 'COROSActivityUploadSkippedForDeletedUserError'
            || error.name === 'ActivitySyncOutboundFingerprintSkippedForDeletedUserError'
        );
}

function destinationRequiresProviderUserId(destinationServiceName: ServiceNames): boolean {
    return destinationServiceName === ServiceNames.SuuntoApp
        || destinationServiceName === ServiceNames.COROSAPI;
}

function destinationUploadStatePersistPhase(destinationServiceName: ServiceNames): string {
    switch (destinationServiceName) {
        case ServiceNames.WahooAPI:
            return 'before_activity_sync_wahoo_upload_state_persist';
        case ServiceNames.COROSAPI:
            return 'before_activity_sync_coros_upload_state_persist';
        default:
            return 'before_activity_sync_suunto_upload_state_persist';
    }
}

function getWahooProviderConfirmedRestartError(
    queueItem: ActivitySyncQueueItemInterface,
    error: unknown,
): ProviderOperationError | null {
    if (
        queueItem.destinationServiceName !== ServiceNames.WahooAPI
        || !queueItem.destinationUploadID
        || isProviderOperationError(error)
    ) {
        return null;
    }

    const details = asErrorLike(error).details;

    if (!details || typeof details !== 'object' || Array.isArray(details)) {
        return null;
    }

    const retryMode = `${(details as { retryMode?: unknown }).retryMode || ''}`.trim();
    const providerOperation = `${(details as { providerOperation?: unknown }).providerOperation || ''}`.trim();

    if (retryMode !== 'restart' || providerOperation !== 'activity_upload_status') {
        return null;
    }

    return new ProviderOperationError({
        serviceName: ServiceNames.WahooAPI,
        operation: 'activity_upload_status',
        disposition: 'retryable',
        retryMode: 'restart',
        code: 'failed-precondition',
        message: toError(error).message,
        providerOperationId: queueItem.destinationUploadID,
        dlqContext: 'WAHOO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    });
}

function isTokenUseSkippedForPendingDisconnectError(error: unknown): boolean {
    return error instanceof Error && error.name === 'TokenUseSkippedForPendingDisconnectError';
}

function getAcceptedUploadIdFromPendingDisconnectError(error: unknown): string | null {
    if (!isTokenUseSkippedForPendingDisconnectError(error)) {
        return null;
    }

    const providerOperationId = `${(error as { providerOperationId?: unknown }).providerOperationId || ''}`.trim();

    return providerOperationId || null;
}

async function getPendingDisconnectServiceForRoute(
    userID: string,
    route: NonNullable<ReturnType<typeof getActivityDeliveryRoute>>,
    historical: boolean,
): Promise<ServiceNames | null> {
    if (historical) {
        const destinationMeta = await getServiceConnectionMeta(userID, route.destinationServiceName);

        return isDisconnectPendingServiceConnection(destinationMeta) ? route.destinationServiceName : null;
    }

    const [sourceMeta, destinationMeta] = await Promise.all([
        getServiceConnectionMeta(userID, route.sourceServiceName as ServiceNames),
        getServiceConnectionMeta(userID, route.destinationServiceName),
    ]);

    if (isDisconnectPendingServiceConnection(sourceMeta)) {
        return route.sourceServiceName;
    }

    if (isDisconnectPendingServiceConnection(destinationMeta)) {
        return route.destinationServiceName;
    }

    return null;
}

async function getWahooReconnectRequiredServiceForRoute(
    userID: string,
    sourceServiceName: unknown,
    destinationServiceName: unknown,
): Promise<ServiceNames.WahooAPI | null> {
    const normalizeServiceName = (value: unknown) => `${value || ''}`
        .replace(/[^a-zA-Z0-9]/g, '')
        .toLowerCase();

    const wahooServiceName = normalizeServiceName(ServiceNames.WahooAPI);

    if (
        normalizeServiceName(sourceServiceName) !== wahooServiceName
        && normalizeServiceName(destinationServiceName) !== wahooServiceName
    ) {
        return null;
    }

    const wahooMeta = await getServiceConnectionMeta(userID, ServiceNames.WahooAPI);

    return isReconnectRequiredServiceConnection(wahooMeta)
        ? ServiceNames.WahooAPI
        : null;
}

type DestinationConnectionStatus = 'connected' | 'not_connected' | 'disconnect_pending' | 'reconnect_required';

export async function getDestinationConnectionStatus(userID: string, destinationServiceName: ServiceNames): Promise<DestinationConnectionStatus> {
    switch (destinationServiceName) {
        case ServiceNames.SuuntoApp: {
            const meta = await getServiceConnectionMeta(userID, destinationServiceName);

            if (isDisconnectPendingServiceConnection(meta)) {
                return 'disconnect_pending';
            }

            if (isServiceUnavailableForSyncConnection(meta)) {
                return 'not_connected';
            }

            const snapshot = await admin.firestore()
                .collection(SUUNTOAPP_ACCESS_TOKENS_COLLECTION_NAME)
                .doc(userID)
                .collection('tokens')
                .limit(1)
                .get();

            return snapshot.size > 0 ? 'connected' : 'not_connected';
        }

        case ServiceNames.WahooAPI: {
            const meta = await getServiceConnectionMeta(userID, destinationServiceName);

            if (isDisconnectPendingServiceConnection(meta)) {
                return 'disconnect_pending';
            }

            if (isReconnectRequiredServiceConnection(meta)) {
                return 'reconnect_required';
            }

            if (isServiceUnavailableForSyncConnection(meta)) {
                return 'not_connected';
            }

            const snapshot = await admin.firestore()
                .collection(WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME)
                .doc(userID)
                .collection('tokens')
                .limit(1)
                .get();

            return snapshot.size > 0 ? 'connected' : 'not_connected';
        }

        case ServiceNames.COROSAPI: {
            const meta = await getServiceConnectionMeta(userID, destinationServiceName);

            if (isDisconnectPendingServiceConnection(meta)) {
                return 'disconnect_pending';
            }

            if (isServiceUnavailableForSyncConnection(meta)) {
                return 'not_connected';
            }

            try {
                await getActiveCOROSTokenSnapshot(userID);

                return 'connected';
            } catch (error) {
                if (isTokenUseSkippedForPendingDisconnectError(error)) {
                    return 'disconnect_pending';
                }

                const code = `${(error as { code?: unknown } | null)?.code || ''}`.replace(/^functions\//, '');

                if (code === 'unauthenticated' || code === 'failed-precondition') {
                    return 'not_connected';
                }

                throw error;
            }
        }

        default:
            return 'not_connected';
    }
}

async function downloadOriginalFile(queueItem: ActivitySyncQueueItemInterface): Promise<Buffer> {
    if (queueItem.deliveryMode === 'direct') return readTemporarySendFile(queueItem);

    if (queueItem.deliveryMode === 'historical' && queueItem.sourceServiceName === 'manualUpload') {
        const eventRef = admin.firestore().doc(`users/${queueItem.userID}/events/${queueItem.eventID}`);

        const [event, marker] = await Promise.all([
            eventRef.get(),
            eventRef.collection('metaData').doc(MANUAL_UPLOAD_ORIGIN_DOC_ID).get(),
        ]);

        const eventData = event.data();

        const files = Array.isArray(eventData?.originalFiles) && eventData.originalFiles.length > 0
            ? eventData.originalFiles : eventData?.originalFile ? [eventData.originalFile] : [];

        if (!event.exists || eventData?.mergeType || eventData?.isMerge || eventData?.toolSource
            || files.length !== 1 || files[0]?.path !== queueItem.originalFile.path
            || (files[0]?.generation && `${files[0].generation}` !== queueItem.originalFile.generation)) {
            throw new HistoricalOriginalIneligibleError(
                'Manual activity provenance changed before send.',
                !event.exists ? 'historical_event_missing' : 'historical_provenance_changed',
            );
        }

        const loaded = await readHistoricalManualFit(queueItem.userID, queueItem.eventID, queueItem.originalFile);
        const trustedMarker = marker.data()?.kind === 'manualUpload' && marker.data()?.version === 1;

        if (!trustedMarker && !matchesLegacyManualUploadID(queueItem.userID, queueItem.eventID, loaded.fit)) {
            throw new HistoricalOriginalIneligibleError('Manual activity provenance cannot be verified.', 'not_manual_upload');
        }

        return loaded.fit;
    }

    const originalPath = `${queueItem.originalFile?.path || ''}`.trim();

    if (!originalPath) {
        throw queueItem.deliveryMode === 'historical'
            ? new HistoricalOriginalIneligibleError('Historical activity original path is missing.')
            : new Error('Missing original file path on activity sync queue item.');
    }

    const bucketName = `${queueItem.originalFile?.bucket || ''}`.trim();
    const bucket = bucketName.length > 0 ? admin.storage().bucket(bucketName) : admin.storage().bucket();

    if (queueItem.deliveryMode === 'historical'
        && !originalPath.startsWith(`users/${queueItem.userID}/events/${queueItem.eventID}/`)) {
        throw new HistoricalOriginalIneligibleError('Historical activity original path is invalid.');
    }

    if (queueItem.deliveryMode === 'historical') {
        const eventRef = admin.firestore().doc(`users/${queueItem.userID}/events/${queueItem.eventID}`);

        const [event, sourceMeta] = await Promise.all([
            eventRef.get(),
            eventRef.collection('metaData').doc(queueItem.sourceServiceName).get(),
        ]);

        const eventData = event.data();

        const files = Array.isArray(eventData?.originalFiles) && eventData.originalFiles.length > 0
            ? eventData.originalFiles : eventData?.originalFile ? [eventData.originalFile] : [];

        if (!event.exists) throw new HistoricalOriginalIneligibleError('Historical activity event is missing.', 'historical_event_missing');

        if (!sourceMeta.exists) throw new HistoricalOriginalIneligibleError('Historical activity source is missing.', 'not_imported_from_source');

        if (eventData?.mergeType || eventData?.isMerge || eventData?.toolSource) {
            throw new HistoricalOriginalIneligibleError('Historical activity is merged or derived.', 'merged_or_derived_event');
        }

        if (!files.some((candidate: { path?: unknown; generation?: unknown }) => candidate?.path === originalPath
            && (!candidate.generation || `${candidate.generation}` === queueItem.originalFile.generation))) {
            throw new HistoricalOriginalIneligibleError('Historical activity original changed before send.', 'historical_provenance_changed');
        }
    }

    const file = bucket.file(originalPath);

    try {
        if (queueItem.deliveryMode === 'historical') {
            const [metadata] = await file.getMetadata();
            const size = Number(metadata.size);

            if (!queueItem.originalFile.generation || `${metadata.generation || ''}` !== queueItem.originalFile.generation
                || !Number.isFinite(size) || size <= 0 || size > HISTORICAL_FIT_MAX_BYTES) {
                throw new HistoricalOriginalIneligibleError('Historical activity original changed or exceeds the send limit.');
            }
        }

        const [buffer] = await (queueItem.deliveryMode === 'historical'
            ? bucket.file(originalPath, { generation: queueItem.originalFile.generation })
            : file).download();

        if (queueItem.deliveryMode === 'historical') {
            const [metadata] = await file.getMetadata();

            if (`${metadata.generation || ''}` !== queueItem.originalFile.generation
                || buffer.length > HISTORICAL_FIT_MAX_BYTES || !inspectFitPayload(buffer).isCompleteFit) {
                throw new HistoricalOriginalIneligibleError('Historical activity original changed or is not a supported FIT.');
            }
        }

        return buffer;
    } catch (error) {
        if (queueItem.deliveryMode === 'historical' && isStorageObjectMissing(error)) {
            throw new HistoricalOriginalIneligibleError('Historical activity original is missing.');
        }

        throw error;
    }
}

interface UploadActivityFileResult {
    status?: string;
    code?: string;
    message?: string;
    workoutKey?: string;
    uploadId?: string;
    providerUserId?: string;
    providerStatus?: unknown;
    blobContinuation?: SuuntoActivityBlobContinuation;
}

interface ActivitySyncRouteMeta {
    routeId: ActivitySyncQueueItemInterface['routeId'];
    userID: string;
    eventID: string;
    sourceServiceName: ActivityDeliverySource;
    destinationServiceName: ServiceNames;
    manual: boolean;
}

async function uploadToDestination(
    queueItem: ActivitySyncQueueItemInterface,
    fileBuffer?: Buffer,
    expectedWahooWorkoutTypeId?: number,
): Promise<UploadActivityFileResult> {
    switch (queueItem.destinationServiceName) {
        case ServiceNames.SuuntoApp:
            if (queueItem.destinationUploadID && queueItem.destinationProviderUserID) {
                const continuation = getSuuntoBlobContinuation(queueItem);

                if (continuation) {
                    return resumeSuuntoActivityBlobUpload(queueItem.userID, fileBuffer || (() => downloadOriginalFile(queueItem)), {
                        uploadId: queueItem.destinationUploadID,
                        providerUserId: queueItem.destinationProviderUserID,
                        blobContinuation: {
                            uploadUrl: continuation.uploadUrl,
                            uploadHeaders: continuation.uploadHeaders,
                        },
                    });
                }

                return getSuuntoActivityUploadStatus(
                    queueItem.userID,
                    queueItem.destinationUploadID,
                    queueItem.destinationProviderUserID,
                );
            }

            if (!fileBuffer) {
                throw new Error('Suunto activity upload is missing its source file.');
            }

            return uploadActivityFileToSuunto(queueItem.userID, fileBuffer, {
                expectedProviderUserId: queueItem.destinationPinnedProviderUserID || queueItem.destinationRestartProviderUserID,
                persistUploadStateBeforeBlob: state => persistDestinationUploadState(queueItem, {
                    status: 'pending',
                    message: 'Suunto activity upload initialized.',
                    uploadId: state.uploadId,
                    providerUserId: state.providerUserId,
                    blobContinuation: state.blobContinuation,
                }),
            });
        case ServiceNames.WahooAPI:
            if (queueItem.destinationUploadID) {
                if (queueItem.destinationPinnedProviderUserID) return getWahooActivityUploadStatus(queueItem.userID, queueItem.destinationUploadID, expectedWahooWorkoutTypeId, queueItem.destinationPinnedProviderUserID);

                return getWahooActivityUploadStatus(
                    queueItem.userID,
                    queueItem.destinationUploadID,
                    expectedWahooWorkoutTypeId,
                );
            }

            if (!fileBuffer) {
                throw new Error('Wahoo activity upload is missing its source file.');
            }

            return uploadActivityFileToWahoo(queueItem.userID, fileBuffer, {
                expectedProviderUserId: queueItem.destinationPinnedProviderUserID,
                filename: queueItem.sourceServiceName === 'manualUpload'
                    ? 'activity.fit'
                    : queueItem.originalFile.originalFilename || queueItem.originalFile.path.split('/').pop(),
                expectedWorkoutTypeId: expectedWahooWorkoutTypeId,
            });
        case ServiceNames.COROSAPI:
            if (queueItem.destinationUploadID && queueItem.destinationProviderUserID) {
                const statusOptions: COROSActivityUploadCountOptions = { queueItemRef: queueItem.ref };

                if (queueItem.corosSourceFIT) statusOptions.sourceFIT = queueItem.corosSourceFIT;

                if (queueItem.corosUploadVariant && isCOROSGenericFallbackDelivery(queueItem)) {
                    statusOptions.requireUniqueStatusResult = true;
                }

                return getCOROSActivityUploadStatus(
                    queueItem.userID, queueItem.destinationUploadID, queueItem.destinationProviderUserID, statusOptions,
                );
            }

            if (!fileBuffer) {
                throw new Error('COROS activity upload is missing its source file.');
            }

            if (queueItem.corosUploadVariant === 'generic_v1') {
                const assertCurrent = () => assertCOROSGenericSendCurrent(queueItem);

                const options: COROSActivityUploadOptions = {
                    expectedProviderUserId: queueItem.destinationRestartProviderUserID,
                    beforeProviderRequest: assertCurrent,
                    reconcileUncertainPost: true,
                };

                if (isHistoricalCOROSFallbackDelivery(queueItem)) {
                    // The adapter revalidates the token after the first callback. Recheck Send authority at dispatch.
                    options.beforeProviderDispatch = assertCurrent;
                }

                return uploadActivityFileToCOROS(queueItem.userID, fileBuffer, options);
            }

            return (queueItem.destinationRestartProviderUserID || queueItem.destinationPinnedProviderUserID)
                ? uploadActivityFileToCOROS(queueItem.userID, fileBuffer, {
                    expectedProviderUserId: queueItem.destinationRestartProviderUserID || queueItem.destinationPinnedProviderUserID,
                })
                : uploadActivityFileToCOROS(queueItem.userID, fileBuffer);
        default:
            throw new Error(`Unsupported destination service ${queueItem.destinationServiceName}`);
    }
}

interface ExpectedWahooWorkoutTypeResolution {
    workoutTypeId?: number;
    persistedWorkoutTypeId?: number | null;
}

async function ensureExpectedWahooWorkoutTypeBeforeProviderUpload(
    queueItem: ActivitySyncQueueItemInterface,
): Promise<ExpectedWahooWorkoutTypeResolution> {
    if (queueItem.destinationServiceName !== ServiceNames.WahooAPI) {
        return {};
    }

    if (queueItem.destinationExpectedWorkoutTypeID !== undefined) {
        if (queueItem.destinationExpectedWorkoutTypeID === null) {
            return { persistedWorkoutTypeId: null };
        }

        const workoutType = getWahooWorkoutTypeById(queueItem.destinationExpectedWorkoutTypeID);

        if (!workoutType) {
            throw new ProviderOperationError({
                serviceName: ServiceNames.WahooAPI,
                operation: 'activity_upload_init',
                disposition: 'permanent',
                retryMode: 'none',
                code: 'failed-precondition',
                message: 'Activity sync contains an invalid persisted Wahoo workout type.',
                dlqContext: 'WAHOO_ACTIVITY_TYPE_CORRECTION_INVALID_TYPE',
            });
        }

        return {
            workoutTypeId: workoutType.id,
            persistedWorkoutTypeId: workoutType.id,
        };
    }

    const eventSnapshot = await admin.firestore()
        .collection('users')
        .doc(queueItem.userID)
        .collection('events')
        .doc(queueItem.eventID)
        .get();

    const rawActivityTypes = eventSnapshot.data()?.stats?.['Activity Types'];
    const canonicalActivityTypes = resolveCanonicalActivityTypes(rawActivityTypes);
    const expectedWorkoutType = resolveWahooWorkoutType(canonicalActivityTypes);

    if (!expectedWorkoutType) {
        logger.info('[ActivitySync] Keeping Wahoo inferred workout type because the QS event type is unmapped.', {
            queueItemId: queueItem.id,
            userID: queueItem.userID,
            eventID: queueItem.eventID,
            canonicalActivityTypes,
        });
    }

    const destinationExpectedWorkoutTypeID = expectedWorkoutType?.id ?? null;

    return {
        workoutTypeId: expectedWorkoutType?.id,
        persistedWorkoutTypeId: destinationExpectedWorkoutTypeID,
    };
}

function getSuuntoBlobContinuation(
    queueItem: ActivitySyncQueueItemInterface,
): ActivitySyncUploadContinuation | null {
    const continuation = queueItem.destinationUploadContinuation as unknown;

    if (continuation === undefined || continuation === null) {
        return null;
    }

    if (
        typeof continuation !== 'object'
        || Array.isArray(continuation)
        || (continuation as { type?: unknown }).type !== 'suunto_blob_put_v1'
    ) {
        throw new ProviderOperationError({
            serviceName: ServiceNames.SuuntoApp,
            operation: 'activity_upload_blob',
            disposition: 'permanent',
            retryMode: 'none',
            code: 'failed-precondition',
            message: 'Suunto upload continuation has an unsupported format.',
            providerOperationId: queueItem.destinationUploadID || undefined,
            providerUserId: queueItem.destinationProviderUserID || undefined,
            dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_INVALID_CONTINUATION',
        });
    }

    return continuation as ActivitySyncUploadContinuation;
}

function shouldDownloadOriginalFileForDestination(queueItem: ActivitySyncQueueItemInterface): boolean {
    return !hasPersistedDestinationUpload(queueItem) || !queueItem.outboundFingerprintID;
}

function hasPersistedDestinationUpload(queueItem: ActivitySyncQueueItemInterface): boolean {
    if (destinationRequiresProviderUserId(queueItem.destinationServiceName)) {
        return !!queueItem.destinationUploadID && !!queueItem.destinationProviderUserID;
    }

    return !!queueItem.destinationUploadID;
}

function hasMatchingPersistedDestinationUpload(
    queueItem: ActivitySyncQueueItemInterface,
    uploadId: string,
    providerUserId?: string,
): boolean {
    return queueItem.destinationUploadID === uploadId
        && (
            !destinationRequiresProviderUserId(queueItem.destinationServiceName)
            || queueItem.destinationProviderUserID === providerUserId
        );
}

function hasIncompleteDestinationUpload(queueItem: ActivitySyncQueueItemInterface): boolean {
    return destinationRequiresProviderUserId(queueItem.destinationServiceName)
        && !!queueItem.destinationUploadID !== !!queueItem.destinationProviderUserID;
}

function hasUnresolvedDestinationProviderOperation(queueItem: ActivitySyncQueueItemInterface): boolean {
    return queueItem.dispatchedToCloudTask === PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER
        && !hasPersistedDestinationUpload(queueItem);
}

function isSameActivitySyncQueueItem(
    currentQueueItem: Record<string, unknown>,
    queueItem: ActivitySyncQueueItemInterface,
): boolean {
    const currentOriginal = currentQueueItem.originalFile as Partial<ActivitySyncQueueItemInterface['originalFile']> | undefined;

    return currentQueueItem.dateCreated === queueItem.dateCreated
        && (currentQueueItem.dispatchRecoveryGeneration ?? 0) === (queueItem.dispatchRecoveryGeneration ?? 0)
        && areEquivalentOptionalNumbers(currentQueueItem.activitySyncActiveTaskTimestamp, queueItem.activitySyncActiveTaskTimestamp)
        && currentQueueItem.userID === queueItem.userID
        && currentQueueItem.eventID === queueItem.eventID
        && currentQueueItem.routeId === queueItem.routeId
        && currentQueueItem.sourceServiceName === queueItem.sourceServiceName
        && currentQueueItem.destinationServiceName === queueItem.destinationServiceName
        && currentQueueItem.corosUploadVariant === queueItem.corosUploadVariant
        && currentQueueItem.corosOriginalFITSHA256 === queueItem.corosOriginalFITSHA256
        && (!(queueItem.corosUploadVariant || isHistoricalCOROSFallbackDelivery(queueItem)) || (
            currentQueueItem.manual === queueItem.manual
            && currentQueueItem.deliveryMode === queueItem.deliveryMode
            && currentQueueItem.sendBatchID === queueItem.sendBatchID
            && currentQueueItem.sendRowID === queueItem.sendRowID
            && currentQueueItem.destinationPinnedProviderUserID === queueItem.destinationPinnedProviderUserID
            && currentQueueItem.retryCount === queueItem.retryCount
            && currentQueueItem.sourceActivityID === queueItem.sourceActivityID
            && currentOriginal?.path === queueItem.originalFile?.path
            && currentOriginal?.bucket === queueItem.originalFile?.bucket
            && currentOriginal?.generation === queueItem.originalFile?.generation
        ))
        && areEquivalentOptionalStrings(
            currentQueueItem.destinationRestartProviderUserID,
            queueItem.destinationRestartProviderUserID,
        );
}

function areEquivalentOptionalStrings(left: unknown, right: unknown): boolean {
    return `${left || ''}` === `${right || ''}`;
}

function areEquivalentOptionalNumbers(left: unknown, right: unknown): boolean {
    return Number(left || 0) === Number(right || 0);
}

function isSameUploadContinuation(
    current: unknown,
    expected: ActivitySyncUploadContinuation | null | undefined,
): boolean {
    if (!expected) {
        return current === null || current === undefined;
    }

    if (!current || typeof current !== 'object' || Array.isArray(current)) {
        return false;
    }

    const currentContinuation = current as Partial<ActivitySyncUploadContinuation>;

    if (
        currentContinuation.type !== expected.type
        || currentContinuation.uploadUrl !== expected.uploadUrl
    ) {
        return false;
    }

    const currentHeaders = currentContinuation.uploadHeaders;

    if (!currentHeaders || typeof currentHeaders !== 'object' || Array.isArray(currentHeaders)) {
        return false;
    }

    const expectedHeaderEntries = Object.entries(expected.uploadHeaders);

    return Object.keys(currentHeaders).length === expectedHeaderEntries.length
        && expectedHeaderEntries.every(([key, value]) => currentHeaders[key] === value);
}

function isSameActivitySyncProviderState(
    currentQueueItem: Record<string, unknown>,
    expectedQueueItem: ActivitySyncQueueItemInterface,
): boolean {
    return currentQueueItem.processed !== true
        && currentQueueItem.dispatchedToCloudTask === expectedQueueItem.dispatchedToCloudTask
        && areEquivalentOptionalNumbers(
            currentQueueItem.providerOperationStartedAt,
            expectedQueueItem.providerOperationStartedAt,
        )
        && areEquivalentOptionalStrings(currentQueueItem.destinationUploadID, expectedQueueItem.destinationUploadID)
        && areEquivalentOptionalStrings(currentQueueItem.destinationProviderUserID, expectedQueueItem.destinationProviderUserID)
        && areEquivalentOptionalStrings(currentQueueItem.destinationWorkoutKey, expectedQueueItem.destinationWorkoutKey)
        && areEquivalentOptionalStrings(currentQueueItem.destinationInfoCode, expectedQueueItem.destinationInfoCode)
        && currentQueueItem.destinationExpectedWorkoutTypeID === expectedQueueItem.destinationExpectedWorkoutTypeID
        && areEquivalentOptionalStrings(currentQueueItem.outboundFingerprintID, expectedQueueItem.outboundFingerprintID)
        && isSameUploadContinuation(
            currentQueueItem.destinationUploadContinuation,
            expectedQueueItem.destinationUploadContinuation,
        )
        && isSameActivitySyncQueueItem(currentQueueItem, expectedQueueItem);
}

/** Additional final checks apply only to the non-idempotent fallback POST. */
async function assertCOROSGenericSendCurrent(item: ActivitySyncQueueItemInterface): Promise<void> {
    if (isHistoricalCOROSFallbackDelivery(item)) {
        if (!(await hasProAccess(item.userID))) {
            throw new ProviderOperationError({
                serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_init', disposition: 'permanent',
                code: 'no_pro_access', message: 'Pro access is required for delivery.',
            });
        }
    } else {
        // SAFETY: The persisted Generic variant is validated against the automatic provider route before this callback.
        const source = item.sourceServiceName as ServiceNames;
        // SAFETY: That same validation excludes manual-only delivery routes.
        const routeId = item.routeId as ActivitySyncRouteId;

        const [sourceMeta, enabled, pro] = await Promise.all([
            getServiceConnectionMeta(item.userID, source),
            isActivitySyncRouteEnabledForUser(item.userID, routeId),
            hasProAccess(item.userID),
        ]);

        if (isDisconnectPendingServiceConnection(sourceMeta)) {
            throw new ProviderPendingDisconnectError(item.userID, source, 'before_coros_generic_post');
        }

        if (isServiceUnavailableForSyncConnection(sourceMeta) || !enabled || !pro) {
            throw new ProviderOperationError({
                serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_init', disposition: 'permanent',
                code: 'failed-precondition', message: 'Automatic activity delivery is no longer authorized.',
                dlqContext: 'COROS_ACTIVITY_FALLBACK_AUTHORITY_CHANGED',
            });
        }
    }

    const current = (await item.ref!.get()).data();

    if (!current || !isSameActivitySyncProviderState(current, item)) {
        throw new ProviderOperationError({
            serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_init', disposition: 'permanent',
            code: 'stale-provider-claim', message: 'The COROS fallback claim is no longer current.',
        });
    }

    if (isHistoricalCOROSFallbackDelivery(item)) {
        const closedReason = await getClosedSendWindowReason(item);

        if (closedReason) {
            throw new ProviderOperationError({
                serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_init', disposition: 'permanent',
                code: closedReason, message: 'The confirmed Send window is closed.',
            });
        }
    }
}

class UnclaimedActivitySyncQueueItemError extends Error {
    constructor(queueItemId: string) {
        super(`Activity sync queue item ${queueItemId} changed before provider upload but remains unclaimed; retrying the task.`);
    }
}

async function handlePreUploadGuardFailure(
    queueItem: ActivitySyncQueueItemInterface,
    updateResult: QueueItemUserGuardedUpdateResult,
): Promise<void> {
    if (updateResult === QueueItemUserGuardedUpdateResult.SkippedDeletedUser) {
        return;
    }

    const snapshot = await queueItem.ref!.get();

    const currentQueueItem = snapshot.exists
        ? snapshot.data() as Record<string, unknown> | undefined
        : undefined;

    const providerOperationStartedAt = Number(currentQueueItem?.providerOperationStartedAt);

    if (
        currentQueueItem?.processed === true
        || (currentQueueItem && (currentQueueItem.dispatchRecoveryGeneration ?? 0) !== (queueItem.dispatchRecoveryGeneration ?? 0))
        || (
            currentQueueItem?.dispatchedToCloudTask === PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER
            && Number.isFinite(providerOperationStartedAt)
            && providerOperationStartedAt > 0
        )
    ) {
        return;
    }

    // A dispatch marker can change after enqueue but before this worker writes
    // its fingerprint or provider claim. Do not acknowledge pending work.
    throw new UnclaimedActivitySyncQueueItemError(queueItem.id);
}

async function updatePreUploadQueueItemIfUserActive(
    queueItem: ActivitySyncQueueItemInterface,
    params: Pick<UpdateQueueItemIfUserActiveParams, 'phase' | 'updateData' | 'actionDescription'>,
    options: { preserveFutureDispatchMarkers?: boolean } = {},
): Promise<QueueItemUserGuardedUpdateResult> {
    const updateIfCurrent = () => {
        const expectedQueueItem = { ...queueItem };

        return updateQueueItemIfUserActive({
            queueItemDocument: queueItem.ref!,
            queueItemId: queueItem.id,
            userID: queueItem.userID,
            ...params,
            logPrefix: 'ActivitySync',
            isCurrent: currentQueueItem => isSameActivitySyncProviderState(currentQueueItem, expectedQueueItem),
            isAuthorizedInTransaction: queueItem.sendBatchID && !hasPersistedDestinationUpload(queueItem)
                ? sendWindowAuthorization(queueItem) : undefined,
        });
    };

    let result = await updateIfCurrent();

    if (result !== QueueItemUserGuardedUpdateResult.NotCurrent
        || (queueItem.dispatchedToCloudTask !== null && queueItem.dispatchedToCloudTask !== undefined)) {
        return result;
    }

    // Enqueue precedes the dispatch-marker write. A fast worker may read the
    // initial null marker before that write commits. Adopt only this one marker
    // transition; the second guarded transaction still rejects any other change.
    const snapshot = await queueItem.ref!.get();

    const currentQueueItem = snapshot.exists
        ? snapshot.data() as Record<string, unknown> | undefined
        : undefined;

    const dispatchedAtMs = currentQueueItem?.dispatchedToCloudTask;

    if (!currentQueueItem
        || typeof dispatchedAtMs !== 'number'
        || !Number.isSafeInteger(dispatchedAtMs)
        || dispatchedAtMs <= 0
        || dispatchedAtMs < queueItem.dateCreated
        || dispatchedAtMs > Date.now() + 5_000
        // Cooldown contenders must reuse even very short scheduled waits.
        // The original task's own timestamp still permits initial dispatch
        // recovery with the existing bounded clock-skew tolerance.
        || (options.preserveFutureDispatchMarkers && dispatchedAtMs > Date.now() && dispatchedAtMs !== queueItem.dateCreated)
        || !isSameActivitySyncProviderState(
            { ...currentQueueItem, dispatchedToCloudTask: queueItem.dispatchedToCloudTask },
            queueItem,
        )) {
        return result;
    }

    queueItem.dispatchedToCloudTask = dispatchedAtMs;
    result = await updateIfCurrent();

    return result;
}

async function finalizeActivitySyncPreUploadSkip(
    queueItem: ActivitySyncQueueItemInterface,
    skippedReason: string,
): Promise<QueueResult.Processed | QueueResult.AcknowledgedStale> {
    const additionalData = { skippedReason, destinationUploadContinuation: null, resultStatus: 'skipped' };

    const result = await updatePreUploadQueueItemIfUserActive(queueItem, {
        phase: 'before_activity_sync_skipped_finalize',
        actionDescription: 'activity sync pre-upload skip',
        updateData: { processed: true, processedAt: Date.now(), ...additionalData },
    });

    if (result !== QueueItemUserGuardedUpdateResult.Updated) {
        await handlePreUploadGuardFailure(queueItem, result);

        return QueueResult.AcknowledgedStale;
    }

    recordActivityDeliveryCompletion(queueItem, additionalData);

    return QueueResult.Processed;
}

async function ensureOutboundFingerprintBeforeProviderUpload(
    queueItem: ActivitySyncQueueItemInterface,
    fileBuffer: Buffer | undefined,
    fileChanged = false,
    corosSourceFIT?: ActivitySyncQueueItemInterface['corosSourceFIT'],
): Promise<boolean> {
    if (queueItem.outboundFingerprintID && !fileChanged) {
        return true;
    }

    if (!fileBuffer) {
        throw new Error('Activity sync outbound fingerprint is missing its source file.');
    }

    if (!queueItem.ref) {
        throw new Error('Activity sync outbound fingerprint cannot be persisted without a queue document reference.');
    }

    const fingerprints = await recordActivitySyncOutboundFingerprint({
        userID: queueItem.userID,
        destinationServiceName: queueItem.destinationServiceName,
        fileBuffer,
    });

    const updateResult = await updatePreUploadQueueItemIfUserActive(queueItem, {
        phase: 'before_activity_sync_outbound_fingerprint_marker',
        updateData: {
            outboundFingerprintID: fingerprints.exactFingerprintId,
            ...(corosSourceFIT ? { corosSourceFIT } : {}),
        },
        actionDescription: 'outbound provider-echo fingerprint marker',
    });

    if (updateResult !== QueueItemUserGuardedUpdateResult.Updated) {
        await handlePreUploadGuardFailure(queueItem, updateResult);

        return false;
    }

    queueItem.outboundFingerprintID = fingerprints.exactFingerprintId;

    if (corosSourceFIT) queueItem.corosSourceFIT = corosSourceFIT;

    return true;
}

const ACTIVITY_SYNC_MANUAL_RECONCILIATION_CONTEXTS = new Set([
    'DESTINATION_PROVIDER_INVALID_RESUME_STATE',
    'DESTINATION_PROVIDER_OUTCOME_UNKNOWN',
    'DESTINATION_PROVIDER_RESUME_STATE_PERSIST_FAILED',
    'SUUNTO_ACTIVITY_UPLOAD_CONTINUATION_REJECTED',
    'SUUNTO_ACTIVITY_UPLOAD_INVALID_CONTINUATION',
    'SUUNTO_ACTIVITY_UPLOAD_INVALID_RESPONSE',
    'WAHOO_ACTIVITY_UPLOAD_AMBIGUOUS',
    'WAHOO_ACTIVITY_UPLOAD_INVALID_RESPONSE',
]);

function getActivitySyncManualReconciliationState(
    queueItem: ActivitySyncQueueItemInterface,
    context?: string,
): QueueManualReconciliationState | undefined {
    if (
        !queueItem.destinationUploadID
        && !ACTIVITY_SYNC_MANUAL_RECONCILIATION_CONTEXTS.has(`${context || ''}`)
        && !(queueItem.corosUploadVariant === 'generic_v1' && context === 'COROS_ACTIVITY_UPLOAD_INVALID_RESPONSE')
    ) {
        return undefined;
    }

    return {
        additionalData: {
            ...(queueItem.destinationUploadID
                ? { destinationUploadID: queueItem.destinationUploadID }
                : {}),
            ...(queueItem.destinationProviderUserID
                ? { destinationProviderUserID: queueItem.destinationProviderUserID }
                : {}),
            ...(queueItem.destinationWorkoutKey
                ? { destinationWorkoutKey: queueItem.destinationWorkoutKey }
                : {}),
            ...(queueItem.destinationInfoCode
                ? { destinationInfoCode: queueItem.destinationInfoCode }
                : {}),
            destinationUploadContinuation: null,
        },
    };
}

async function moveAcceptedDestinationUploadConnectionFailureToDlq(
    queueItem: ActivitySyncQueueItemInterface,
    error: Error,
    bulkWriter: admin.firestore.BulkWriter | undefined,
    routeMeta: ActivitySyncRouteMeta,
    fallbackContext: string,
): Promise<QueueResult.MovedToDLQ | QueueResult.Processed | QueueResult.Failed | null> {
    const providerError = isProviderOperationError(error) ? error : null;

    const destinationUploadID = queueItem.destinationUploadID
        || providerError?.providerOperationId
        || null;

    if (!destinationUploadID) {
        return null;
    }

    const acceptedQueueItem: ActivitySyncQueueItemInterface = {
        ...queueItem,
        destinationUploadID,
        destinationProviderUserID: queueItem.destinationProviderUserID
            || providerError?.providerUserId
            || null,
    };

    if (providerError) {
        logProviderFailureDecision(queueItem, providerError, 'dlq');
    }

    await safelyWriteMetadata(() => setActivitySyncFailedMetadata({
        ...routeMeta,
        error: toActivitySyncMetadataError(error),
    }));

    return moveActivitySyncQueueItemToDlqIfCurrent(
        acceptedQueueItem,
        error,
        bulkWriter,
        providerError?.dlqContext || fallbackContext,
        queueItem,
    );
}

async function moveActivitySyncQueueItemToDlqIfCurrent(
    failedQueueItem: ActivitySyncQueueItemInterface,
    error: Error,
    bulkWriter: admin.firestore.BulkWriter | undefined,
    context: string | undefined,
    expectedQueueItem: ActivitySyncQueueItemInterface = failedQueueItem,
): Promise<QueueResult.MovedToDLQ | QueueResult.Processed | QueueResult.Failed> {
    const manualReconciliation = getActivitySyncManualReconciliationState(failedQueueItem, context);

    const result = await moveToDeadLetterQueueIfCurrentUserActive({
        queueItem: failedQueueItem,
        error,
        context,
        bulkWriter,
        userID: expectedQueueItem.userID,
        phase: 'activity_sync_dlq_transition',
        logPrefix: 'ActivitySync',
        isCurrent: currentQueueItem => isSameActivitySyncProviderState(currentQueueItem, expectedQueueItem),
        manualReconciliation,
    });

    if (result === QueueResult.MovedToDLQ) {
        recordActivityDeliveryCommit(failedQueueItem, 'dead_lettered');

        if (manualReconciliation) recordActivityDeliveryCommit(failedQueueItem, 'manual_reconciliation');

        if (failedQueueItem.corosUploadVariant === 'generic_v1') {
            if (isProviderOperationError(error) && isCOROSProcessingFailure(error)
                && hasMatchingPersistedDestinationUpload(failedQueueItem, error.providerOperationId!, error.providerUserId)) {
                logCOROSGenericActivityFallback(failedQueueItem.corosSourceFIT, 'rejected');
            } else {
                logCOROSGenericActivityFallback(failedQueueItem.corosSourceFIT,
                    manualReconciliation ? 'reconciliation_required' : 'failed', manualReconciliation ? 'uncertain' : 'other');
            }
        }
    }

    return result;
}

type ActivitySyncTaskIdentityUpdate = Pick<ActivitySyncQueueItemInterface, 'activitySyncActiveTaskTimestamp'>;

async function increaseActivitySyncRetryCountIfCurrent(
    queueItem: ActivitySyncQueueItemInterface,
    error: Error,
    bulkWriter: admin.firestore.BulkWriter | undefined,
    maxRetryDlqContext?: string,
    retryDispatchMarkerAtMs?: (nextRetryCount: number) => number | null,
    observedProviderPending = false,
    corosRestartAccount?: string,
    taskIdentityUpdate: ActivitySyncTaskIdentityUpdate = {},
): Promise<QueueResult.MovedToDLQ | QueueResult.RetryIncremented | QueueResult.Processed | QueueResult.Failed> {
    const manualReconciliation = getActivitySyncManualReconciliationState(queueItem, maxRetryDlqContext);

    // Automatic sends are not pinned at admission. Keep an unaccepted Suunto
    // retry on the account that rejected the original initialization.
    const destinationRestartProviderUserID = queueItem.destinationServiceName === ServiceNames.SuuntoApp
        && isProviderOperationError(error)
        && error.serviceName === ServiceNames.SuuntoApp
        && error.operation === 'activity_upload_init'
        && error.disposition === 'retryable'
        && error.retryMode === 'restart'
        && error.statusCode === 401
        ? error.providerUserId : undefined;

    const additionalRetryData: Partial<ActivitySyncQueueItemInterface> = { ...taskIdentityUpdate };

    if (corosRestartAccount) {
        Object.assign(additionalRetryData, {
            corosUploadVariant: 'generic_v1',
            destinationUploadID: null,
            destinationProviderUserID: null,
            destinationRestartProviderUserID: corosRestartAccount,
            destinationWorkoutKey: null,
            destinationInfoCode: null,
            destinationUploadContinuation: null,
        });
    }

    const retryParams: Parameters<typeof increaseRetryCountIfCurrentUserActive>[0] = {
        queueItem,
        error,
        incrementBy: 1,
        maxRetryDlqContext,
        bulkWriter,
        userID: queueItem.userID,
        phase: 'activity_sync_retry_transition',
        logPrefix: 'ActivitySync',
        isCurrent: currentQueueItem => isSameActivitySyncProviderState(currentQueueItem, queueItem),
        manualReconciliation,
        retryDispatchMarkerAtMs,
        destinationRestartProviderUserID,
        isAuthorizedInTransaction: corosRestartAccount && isHistoricalCOROSFallbackDelivery(queueItem)
            ? sendWindowAuthorization(queueItem) : undefined,
    };

    if (corosRestartAccount || taskIdentityUpdate.activitySyncActiveTaskTimestamp !== undefined) retryParams.additionalRetryData = additionalRetryData;

    const result = await increaseRetryCountIfCurrentUserActive(retryParams);

    if (result === QueueResult.MovedToDLQ) {
        recordActivityDeliveryCommit(queueItem, 'dead_lettered');

        if (manualReconciliation) recordActivityDeliveryCommit(queueItem, 'manual_reconciliation');

        if (queueItem.corosUploadVariant === 'generic_v1') {
            logCOROSGenericActivityFallback(queueItem.corosSourceFIT,
                manualReconciliation ? 'reconciliation_required' : 'failed', manualReconciliation ? 'uncertain' : 'other');
        }
    } else if (result === QueueResult.RetryIncremented) {
        Object.assign(queueItem, taskIdentityUpdate);

        if (destinationRestartProviderUserID) queueItem.destinationRestartProviderUserID = destinationRestartProviderUserID;

        if (corosRestartAccount) {
            queueItem.corosUploadVariant = 'generic_v1';
            queueItem.destinationUploadID = null;
            queueItem.destinationProviderUserID = null;
            queueItem.destinationRestartProviderUserID = corosRestartAccount;
            queueItem.destinationWorkoutKey = undefined;
            queueItem.destinationInfoCode = undefined;
            queueItem.destinationUploadContinuation = null;
            logCOROSGenericActivityFallback(queueItem.corosSourceFIT, 'selected');
        }

        const quotaWait = queueItem.destinationServiceName === ServiceNames.WahooAPI && !!retryDispatchMarkerAtMs
            && (asErrorLike(error).code === 'resource-exhausted' || asErrorLike(error).statusCode === 429);

        recordActivityDeliveryCommit(queueItem, observedProviderPending || error instanceof ProviderOperationError && isExpectedActivityUploadPending(error) ? 'provider_pending'
            : quotaWait || activityDeliveryFailureOutcome(error) === 'expected_contention' ? 'expected_contention' : 'retry');
    }

    return result;
}

function buildUnresolvedDestinationProviderOperationError(
    queueItem: ActivitySyncQueueItemInterface,
): ProviderOperationError {
    return new ProviderOperationError({
        serviceName: queueItem.destinationServiceName,
        operation: 'activity_upload_init',
        disposition: 'permanent',
        retryMode: 'none',
        code: 'failed-precondition',
        message: `${queueItem.destinationServiceName} upload may already have started, but its provider state was not saved. Reconcile it manually before retrying.`,
        dlqContext: 'DESTINATION_PROVIDER_OUTCOME_UNKNOWN',
    });
}

async function markDestinationProviderOperationInFlight(
    queueItem: ActivitySyncQueueItemInterface,
    expectedWahooWorkoutType: ExpectedWahooWorkoutTypeResolution,
    corosOriginalDigest?: string | null,
    corosSourceFIT?: ActivitySyncQueueItemInterface['corosSourceFIT'],
    taskIdentityUpdate: ActivitySyncTaskIdentityUpdate = {},
): Promise<boolean> {
    if (!queueItem.ref) {
        throw new Error('Destination provider operation cannot start without a queue document reference.');
    }

    const providerOperationStartedAt = Date.now();

    const updateResult = await updatePreUploadQueueItemIfUserActive(queueItem, {
        phase: 'before_activity_sync_destination_provider_operation',
        updateData: {
            dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
            providerOperationStartedAt,
            ...taskIdentityUpdate,
            ...(corosOriginalDigest !== undefined ? {
                corosUploadVariant: corosOriginalDigest ? 'original_v1' : null,
                corosOriginalFITSHA256: corosOriginalDigest,
                ...(corosOriginalDigest && corosSourceFIT ? { corosSourceFIT } : {}),
            } : {}),
            ...(expectedWahooWorkoutType.persistedWorkoutTypeId !== undefined
                ? { destinationExpectedWorkoutTypeID: expectedWahooWorkoutType.persistedWorkoutTypeId }
                : {}),
        },
        actionDescription: 'destination provider in-flight marker',
    });

    if (updateResult !== QueueItemUserGuardedUpdateResult.Updated) {
        await handlePreUploadGuardFailure(queueItem, updateResult);

        return false;
    }

    queueItem.dispatchedToCloudTask = PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER;
    queueItem.providerOperationStartedAt = providerOperationStartedAt;
    Object.assign(queueItem, taskIdentityUpdate);

    if (corosOriginalDigest !== undefined) {
        queueItem.corosUploadVariant = corosOriginalDigest ? 'original_v1' : null;
        queueItem.corosOriginalFITSHA256 = corosOriginalDigest;

        if (corosOriginalDigest && corosSourceFIT) queueItem.corosSourceFIT = corosSourceFIT;
    }

    if (expectedWahooWorkoutType.persistedWorkoutTypeId !== undefined) {
        queueItem.destinationExpectedWorkoutTypeID = expectedWahooWorkoutType.persistedWorkoutTypeId;
    }

    return true;
}

async function persistDestinationUploadState(
    queueItem: ActivitySyncQueueItemInterface,
    uploadResult: UploadActivityFileResult,
): Promise<boolean> {
    if (!queueItem.ref || !uploadResult.uploadId) {
        throw new Error('Destination upload is missing queue persistence data.');
    }

    const destinationUploadID = uploadResult.uploadId;
    const destinationProviderUserID = uploadResult.providerUserId || queueItem.destinationProviderUserID;

    if (destinationRequiresProviderUserId(queueItem.destinationServiceName) && !destinationProviderUserID) {
        throw new Error(`${queueItem.destinationServiceName} upload is missing its provider user identity.`);
    }

    const destinationWorkoutKey = uploadResult.workoutKey || queueItem.destinationWorkoutKey;
    const destinationInfoCode = uploadResult.code || queueItem.destinationInfoCode;
    const expectedQueueItem = { ...queueItem };

    const destinationUploadContinuation = queueItem.destinationServiceName === ServiceNames.SuuntoApp
        ? uploadResult.blobContinuation
            ? {
                type: 'suunto_blob_put_v1' as const,
                uploadUrl: uploadResult.blobContinuation.uploadUrl,
                uploadHeaders: uploadResult.blobContinuation.uploadHeaders,
            }
            : queueItem.destinationUploadContinuation || null
        : null;

    const updateResult = await updateQueueItemIfUserActive({
        queueItemDocument: queueItem.ref,
        queueItemId: queueItem.id,
        userID: queueItem.userID,
        phase: destinationUploadStatePersistPhase(queueItem.destinationServiceName),
        updateData: {
            destinationUploadID,
            destinationProviderUserID: destinationProviderUserID || null,
            destinationWorkoutKey: destinationWorkoutKey || null,
            destinationInfoCode: destinationInfoCode || null,
            destinationUploadContinuation,
            dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
        },
        logPrefix: 'ActivitySync',
        actionDescription: `${queueItem.destinationServiceName} upload state persistence`,
        isCurrent: currentQueueItem => isSameActivitySyncProviderState(currentQueueItem, expectedQueueItem),
    });

    if (updateResult !== QueueItemUserGuardedUpdateResult.Updated) {
        // The guarded update writes a cleanup tombstone and deletes the queue item.
        // A follow-up queue-state write would target a document that no longer exists.
        return false;
    }

    queueItem.destinationUploadID = destinationUploadID;
    queueItem.destinationProviderUserID = destinationProviderUserID || null;
    queueItem.destinationWorkoutKey = destinationWorkoutKey;
    queueItem.destinationInfoCode = destinationInfoCode;
    queueItem.destinationUploadContinuation = destinationUploadContinuation;
    queueItem.dispatchedToCloudTask = PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER;

    return true;
}

async function finalizeActivitySyncQueueItemIfCurrent(
    queueItem: ActivitySyncQueueItemInterface,
    additionalData: Record<string, unknown>,
    phase = 'before_activity_sync_success_finalize',
    actionDescription = 'successful activity sync finalization',
): Promise<QueueResult.Processed | QueueResult.Failed> {
    if (!queueItem.ref) {
        throw new Error(`No document reference supplied for queue item ${queueItem.id}`);
    }

    const expectedDispatchMarker = queueItem.dispatchedToCloudTask;
    const expectedUploadID = queueItem.destinationUploadID;
    const expectedProviderUserID = queueItem.destinationProviderUserID;
    const expectedWorkoutKey = queueItem.destinationWorkoutKey;
    const expectedInfoCode = queueItem.destinationInfoCode;
    const expectedContinuation = queueItem.destinationUploadContinuation;
    const expectedProviderOperationStartedAt = queueItem.providerOperationStartedAt;
    const retentionDays = queueItem.sendBatchID ? TTL_CONFIG.ACTIVITY_SEND_QUEUE_IN_DAYS : TTL_CONFIG.QUEUE_ITEM_IN_DAYS;

    try {
        const updateResult = await updateQueueItemIfUserActive({
            queueItemDocument: queueItem.ref,
            queueItemId: queueItem.id,
            userID: queueItem.userID,
            phase,
            updateData: {
                processed: true,
                processedAt: Date.now(),
                ...(additionalData.resultStatus === 'manual_reconciliation_required'
                    ? manualReconciliationRetention()
                    : missingQueueExpiryFields(queueItem.expireAt, retentionDays)),
                ...additionalData,
            },
            logPrefix: 'ActivitySync',
            actionDescription,
            isCurrent: currentQueueItem => currentQueueItem.processed !== true
                && currentQueueItem.dispatchedToCloudTask === expectedDispatchMarker
                && areEquivalentOptionalNumbers(
                    currentQueueItem.providerOperationStartedAt,
                    expectedProviderOperationStartedAt,
                )
                && areEquivalentOptionalStrings(currentQueueItem.destinationUploadID, expectedUploadID)
                && areEquivalentOptionalStrings(currentQueueItem.destinationProviderUserID, expectedProviderUserID)
                && areEquivalentOptionalStrings(currentQueueItem.destinationWorkoutKey, expectedWorkoutKey)
                && areEquivalentOptionalStrings(currentQueueItem.destinationInfoCode, expectedInfoCode)
                && isSameUploadContinuation(currentQueueItem.destinationUploadContinuation, expectedContinuation)
                && isSameActivitySyncQueueItem(currentQueueItem, queueItem),
        });

        if (updateResult === QueueItemUserGuardedUpdateResult.NotCurrent) {
            logger.info(`[ActivitySync] Queue item ${queueItem.id} was already advanced or replaced; skipping stale ${actionDescription}.`);
        }

        if (updateResult === QueueItemUserGuardedUpdateResult.Updated) {
            recordActivityDeliveryCompletion(queueItem, additionalData);

            if (queueItem.corosUploadVariant === 'generic_v1') {
                if (additionalData.resultStatus === 'success') {
                    logCOROSGenericActivityFallback(queueItem.corosSourceFIT,
                        additionalData.destinationInfoCode === 'ALREADY_EXISTS' ? 'duplicate' : 'delivered');
                } else if (additionalData.sendConfirmedFailure === true) {
                    logCOROSGenericActivityFallback(queueItem.corosSourceFIT, 'rejected');
                } else if (additionalData.resultStatus === 'manual_reconciliation_required') {
                    logCOROSGenericActivityFallback(queueItem.corosSourceFIT, 'reconciliation_required', 'uncertain');
                }
            }
        }

        return QueueResult.Processed;
    } catch (error) {
        logger.error(`[ActivitySync] Could not complete ${actionDescription} for queue item ${queueItem.id}.`, error);

        return QueueResult.Failed;
    }
}

async function finalizeSendRestartFailure(
    item: ActivitySyncQueueItemInterface,
    confirmedFailure: boolean,
    routeMeta: ActivitySyncRouteMeta,
    error: ReturnType<typeof toActivitySyncMetadataError>,
): Promise<QueueResult.Processed | QueueResult.Failed> {
    if (isHistoricalCOROSFallbackDelivery(item)) {
        await safelyWriteMetadata(() => setActivitySyncFailedMetadata({ ...routeMeta, error }));
    }

    return finalizeActivitySyncQueueItemIfCurrent(item, {
        resultStatus: confirmedFailure ? 'skipped' : 'manual_reconciliation_required',
        sendConfirmedFailure: confirmedFailure,
    });
}

async function clearPendingDestinationUploadForRestart(
    queueItem: ActivitySyncQueueItemInterface,
): Promise<boolean> {
    if (
        !queueItem.destinationUploadID
        && !queueItem.destinationProviderUserID
        && !queueItem.destinationWorkoutKey
        && !queueItem.destinationInfoCode
        && !queueItem.destinationUploadContinuation
        && queueItem.destinationExpectedWorkoutTypeID === undefined
    ) {
        return true;
    }

    if (!queueItem.ref) {
        throw new Error('Pending destination upload cannot be cleared without a queue document reference.');
    }

    const expectedDispatchMarker = queueItem.dispatchedToCloudTask;
    const expectedUploadID = queueItem.destinationUploadID;
    const expectedProviderUserID = queueItem.destinationProviderUserID;
    const expectedWorkoutKey = queueItem.destinationWorkoutKey;
    const expectedInfoCode = queueItem.destinationInfoCode;
    const expectedWahooWorkoutTypeID = queueItem.destinationExpectedWorkoutTypeID;
    const expectedContinuation = queueItem.destinationUploadContinuation;
    const expectedProviderOperationStartedAt = queueItem.providerOperationStartedAt;
    const expectedQueueItem = { ...queueItem };

    const restartProviderUserID = queueItem.destinationServiceName === ServiceNames.COROSAPI
        ? queueItem.destinationProviderUserID || queueItem.destinationRestartProviderUserID
        : undefined;

    const updateResult = await updateQueueItemIfUserActive({
        queueItemDocument: queueItem.ref,
        queueItemId: queueItem.id,
        userID: queueItem.userID,
        phase: 'before_activity_sync_pending_upload_restart',
        updateData: {
            destinationUploadID: null,
            destinationProviderUserID: null,
            ...(restartProviderUserID ? { destinationRestartProviderUserID: restartProviderUserID } : {}),
            destinationWorkoutKey: null,
            destinationInfoCode: null,
            destinationUploadContinuation: null,
            // null means deliberately unmapped; a restart must derive a fresh type from the event.
            destinationExpectedWorkoutTypeID: FieldValue.delete(),
            dispatchedToCloudTask: null,
            providerOperationStartedAt: null,
        },
        logPrefix: 'ActivitySync',
        actionDescription: 'pending destination upload restart',
        isCurrent: currentQueueItem => currentQueueItem.processed !== true
            && currentQueueItem.dispatchedToCloudTask === expectedDispatchMarker
            && areEquivalentOptionalNumbers(
                currentQueueItem.providerOperationStartedAt,
                expectedProviderOperationStartedAt,
            )
            && areEquivalentOptionalStrings(currentQueueItem.destinationUploadID, expectedUploadID)
            && areEquivalentOptionalStrings(currentQueueItem.destinationProviderUserID, expectedProviderUserID)
            && areEquivalentOptionalStrings(currentQueueItem.destinationWorkoutKey, expectedWorkoutKey)
            && areEquivalentOptionalStrings(currentQueueItem.destinationInfoCode, expectedInfoCode)
            && currentQueueItem.destinationExpectedWorkoutTypeID === expectedWahooWorkoutTypeID
            && isSameUploadContinuation(currentQueueItem.destinationUploadContinuation, expectedContinuation)
            && isSameActivitySyncQueueItem(currentQueueItem, expectedQueueItem),
    });

    if (updateResult !== QueueItemUserGuardedUpdateResult.Updated) {
        return false;
    }

    queueItem.destinationUploadID = null;
    queueItem.destinationProviderUserID = null;

    if (restartProviderUserID) queueItem.destinationRestartProviderUserID = restartProviderUserID;
    queueItem.destinationWorkoutKey = undefined;
    queueItem.destinationInfoCode = undefined;
    queueItem.destinationUploadContinuation = null;
    queueItem.destinationExpectedWorkoutTypeID = undefined;
    queueItem.dispatchedToCloudTask = null;
    queueItem.providerOperationStartedAt = null;

    return true;
}

function buildPendingDestinationUploadError(
    queueItem: ActivitySyncQueueItemInterface,
    uploadResult: UploadActivityFileResult,
): ProviderOperationError {
    const persistedResumeState = hasPersistedDestinationUpload(queueItem);

    const providerOperationId = uploadResult.uploadId
        || (persistedResumeState ? queueItem.destinationUploadID || undefined : undefined);

    const providerUserId = uploadResult.providerUserId
        || (persistedResumeState ? queueItem.destinationProviderUserID || undefined : undefined);

    if (!providerOperationId || (
        destinationRequiresProviderUserId(queueItem.destinationServiceName)
        && !providerUserId
    )) {
        return buildInvalidProviderResumeStateError(
            queueItem,
            providerOperationId,
            providerUserId,
        );
    }

    return new ProviderOperationError({
        serviceName: queueItem.destinationServiceName,
        operation: 'activity_upload_status',
        disposition: 'retryable',
        retryMode: 'resume',
        code: 'deadline-exceeded',
        message: uploadResult.message || `${queueItem.destinationServiceName} is still processing the activity.`,
        providerStatus: queueItem.destinationServiceName === ServiceNames.COROSAPI ? 1 : undefined,
        providerUserId,
        providerOperationId,
        dlqContext: queueItem.destinationServiceName === ServiceNames.SuuntoApp
            ? 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED'
            : queueItem.destinationServiceName === ServiceNames.WahooAPI
                ? 'WAHOO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED'
                : 'COROS_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    });
}

function isExpectedActivityUploadPending(error: ProviderOperationError): boolean {
    const isExpectedPendingStatus = error.operation === 'activity_upload_status'
        && error.disposition === 'retryable'
        && error.retryMode === 'resume'
        && error.code === 'deadline-exceeded';

    if (!isExpectedPendingStatus || !error.providerOperationId) {
        return false;
    }

    return error.serviceName === ServiceNames.WahooAPI
        || (
            error.serviceName === ServiceNames.COROSAPI
            && error.providerStatus === 1
            && !!error.providerUserId
        );
}

function buildInvalidProviderResumeStateError(
    queueItem: ActivitySyncQueueItemInterface,
    providerOperationId?: string,
    providerUserId?: string,
): ProviderOperationError {
    return new ProviderOperationError({
        serviceName: queueItem.destinationServiceName,
        operation: 'activity_upload_status',
        disposition: 'permanent',
        retryMode: 'none',
        code: 'failed-precondition',
        message: `${queueItem.destinationServiceName} returned an asynchronous upload state without the identifiers required to resume it safely.`,
        providerOperationId,
        providerUserId,
        dlqContext: 'DESTINATION_PROVIDER_INVALID_RESUME_STATE',
    });
}

async function moveUploadStatePersistenceFailureToDlq(
    queueItem: ActivitySyncQueueItemInterface,
    uploadResult: UploadActivityFileResult,
    persistenceError: unknown,
    bulkWriter: admin.firestore.BulkWriter | undefined,
    routeMeta: ActivitySyncRouteMeta,
): Promise<QueueResult.Processed | QueueResult.MovedToDLQ | QueueResult.Skipped | QueueResult.Failed> {
    const destinationUploadID = uploadResult.uploadId || queueItem.destinationUploadID || undefined;
    const destinationProviderUserID = uploadResult.providerUserId || queueItem.destinationProviderUserID || undefined;
    const expectedProviderOperationStartedAt = queueItem.providerOperationStartedAt;

    const stateError = Object.assign(
        new Error(`Could not persist ${queueItem.destinationServiceName} asynchronous upload state safely.`),
        {
            code: 'internal',
            dlqContext: 'DESTINATION_PROVIDER_RESUME_STATE_PERSIST_FAILED',
        },
    );

    logger.error('[ActivitySync] Moving accepted asynchronous upload to DLQ because resume state could not be persisted.', {
        queueItemId: queueItem.id,
        userID: queueItem.userID,
        destinationServiceName: queueItem.destinationServiceName,
        providerOperationId: destinationUploadID,
        providerUserId: destinationProviderUserID,
        persistenceError: toError(persistenceError).message,
        dlqContext: stateError.dlqContext,
    });
    await safelyWriteMetadata(() => setActivitySyncFailedMetadata({
        ...routeMeta,
        error: toActivitySyncMetadataError(stateError),
    }));

    const failedQueueItem: ActivitySyncQueueItemInterface = {
        ...queueItem,
        destinationUploadID: destinationUploadID || null,
        destinationProviderUserID: destinationProviderUserID || null,
        ...(uploadResult.workoutKey ? { destinationWorkoutKey: uploadResult.workoutKey } : {}),
        ...(uploadResult.code ? { destinationInfoCode: uploadResult.code } : {}),
    };

    const dlqResult = await moveActivitySyncQueueItemToDlqIfCurrent(
        failedQueueItem,
        stateError,
        bulkWriter,
        stateError.dlqContext,
        queueItem,
    );

    if (dlqResult === QueueResult.Failed && destinationUploadID && queueItem.ref) {
        try {
            const terminalResult = await updateQueueItemIfUserActive({
                queueItemDocument: queueItem.ref,
                queueItemId: queueItem.id,
                userID: queueItem.userID,
                phase: 'before_activity_sync_manual_reconciliation_persist',
                updateData: {
                    processed: true,
                    processedAt: Date.now(),
                    resultStatus: 'manual_reconciliation_required',
                    manualReconciliationContext: stateError.dlqContext,
                    ...manualReconciliationRetention(),
                    destinationUploadID,
                    destinationProviderUserID: destinationProviderUserID || null,
                    destinationWorkoutKey: uploadResult.workoutKey || queueItem.destinationWorkoutKey || null,
                    destinationInfoCode: uploadResult.code || queueItem.destinationInfoCode || null,
                    destinationUploadContinuation: null,
                },
                logPrefix: 'ActivitySync',
                actionDescription: 'accepted upload manual-reconciliation marker',
                isCurrent: currentQueueItem => currentQueueItem.processed !== true
                    && currentQueueItem.dispatchedToCloudTask === PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER
                    && areEquivalentOptionalNumbers(
                        currentQueueItem.providerOperationStartedAt,
                        expectedProviderOperationStartedAt,
                    )
                    && isSameActivitySyncQueueItem(currentQueueItem, queueItem),
            });

            if (terminalResult === QueueItemUserGuardedUpdateResult.SkippedDeletedUser) {
                return QueueResult.Processed;
            }

            if (terminalResult === QueueItemUserGuardedUpdateResult.Updated) {
                recordActivityDeliveryCommit(queueItem, 'manual_reconciliation');
                logger.error('[ActivitySync] Persisted a terminal manual-reconciliation marker after resume-state and DLQ persistence failed.', {
                    queueItemId: queueItem.id,
                    userID: queueItem.userID,
                    destinationServiceName: queueItem.destinationServiceName,
                    dlqContext: stateError.dlqContext,
                });

                return QueueResult.Skipped;
            }
        } catch (terminalPersistenceError) {
            logger.error('[ActivitySync] Could not persist a terminal marker for accepted provider work; failing the task so the durable provider claim can be reconciled without replaying the upload.', {
                queueItemId: queueItem.id,
                userID: queueItem.userID,
                destinationServiceName: queueItem.destinationServiceName,
                error: toError(terminalPersistenceError).message,
                dlqContext: stateError.dlqContext,
            });
        }
    }

    if (dlqResult === QueueResult.Failed) {
        logger.error('[ActivitySync] Accepted provider work has no durable reconciliation record; leaving the provider claim in place and retrying until it can be moved to DLQ safely.', {
            queueItemId: queueItem.id,
            userID: queueItem.userID,
            destinationServiceName: queueItem.destinationServiceName,
            providerOperationId: destinationUploadID || null,
            dlqContext: stateError.dlqContext,
        });

        return QueueResult.Failed;
    }

    return dlqResult;
}

function logProviderFailureDecision(
    queueItem: ActivitySyncQueueItemInterface,
    error: ProviderOperationError,
    outcome: 'retry' | 'skip' | 'dlq',
): void {
    const details = {
        queue: 'activitySyncQueue',
        queueItemId: queueItem.id,
        routeId: queueItem.routeId,
        userID: queueItem.userID,
        destinationServiceName: queueItem.destinationServiceName,
        ...toProviderOperationLogDetails(error),
        retryCount: queueItem.retryCount || 0,
        outcome,
    };

    if (outcome === 'dlq') {
        logger.error('[ActivitySync] Destination provider failure moved to DLQ.', details);
    } else {
        logger.warn('[ActivitySync] Destination provider failure classified.', details);
    }
}

async function safelyWriteMetadata(writeOperation: () => Promise<void>): Promise<void> {
    try {
        await writeOperation();
    } catch {
        // Queue state transitions (retry/DLQ/processed) are the source of truth.
        // Metadata write failures should not prevent those transitions.
    }
}

function getDeadLetterContext(error: unknown): string {
    const errorLike = asErrorLike(error) as ErrorLike & { dlqContext?: unknown };
    const context = `${errorLike.dlqContext || ''}`.trim();

    return context.length > 0 ? context : 'ACTIVITY_SYNC_PERMANENT_FAILURE';
}

async function deferActivitySyncQueueItemForPendingDisconnect(
    queueItem: ActivitySyncQueueItemInterface,
    bulkWriter: admin.firestore.BulkWriter | undefined,
    routeMeta: ActivitySyncRouteMeta,
    serviceName: ServiceNames,
    requireCurrentProviderState = false,
): Promise<QueueResult.Deferred | QueueResult.Processed | QueueResult.Failed> {
    const error = new Error(`${serviceName} disconnect is pending.`);
    const additionalData = { deferredServiceName: `${serviceName}` };

    const deferredResult = !requireCurrentProviderState
        ? await deferQueueItemForPendingDisconnect(queueItem, bulkWriter, additionalData, {
            userID: queueItem.userID,
            serviceName,
        })
        : await deferQueueItemForPendingDisconnectIfCurrentUserActive({
            queueItem,
            additionalData,
            bulkWriter,
            userID: queueItem.userID,
            serviceName,
            phase: 'activity_sync_pending_disconnect_transition',
            logPrefix: 'ActivitySync',
            isCurrent: currentQueueItem => isSameActivitySyncProviderState(currentQueueItem, queueItem),
        });

    if (deferredResult !== QueueResult.Deferred || !queueItem.ref) {
        return deferredResult;
    }

    await safelyWriteMetadata(() => setActivitySyncRetryingMetadataIfQueueItemDeferred({
        ...routeMeta,
        queueItemRef: queueItem.ref!,
        deferredReason: QUEUE_DEFERRED_REASONS.ServiceDisconnectPending,
        error: toActivitySyncMetadataError(error),
    }).then(() => undefined));

    return deferredResult;
}

async function deferActivitySyncQueueItemForReconnectRequired(
    queueItem: ActivitySyncQueueItemInterface,
    bulkWriter: admin.firestore.BulkWriter | undefined,
    routeMeta: ActivitySyncRouteMeta,
    serviceName: ServiceNames = ServiceNames.WahooAPI,
): Promise<QueueResult.Deferred | QueueResult.Processed | QueueResult.Failed> {
    const error = new Error(`Reconnect ${serviceName} to resume this activity delivery.`);

    const deferredResult = await deferQueueItemForReconnectRequiredIfCurrentUserActive({
        queueItem,
        additionalData: { deferredServiceName: `${serviceName}` },
        bulkWriter,
        userID: queueItem.userID,
        serviceName,
        phase: 'activity_sync_reconnect_required_transition',
        logPrefix: 'ActivitySync',
        isCurrent: currentQueueItem => isSameActivitySyncProviderState(currentQueueItem, queueItem),
    });

    if (deferredResult !== QueueResult.Deferred || !queueItem.ref) {
        return deferredResult;
    }

    await safelyWriteMetadata(() => setActivitySyncRetryingMetadataIfQueueItemDeferred({
        ...routeMeta,
        queueItemRef: queueItem.ref!,
        deferredReason: QUEUE_DEFERRED_REASONS.ServiceReconnectRequired,
        error: toActivitySyncMetadataError(error),
    }).then(() => undefined));

    return deferredResult;
}

function markActivitySyncQueueItemSkippedForDeletedUser(
    queueItem: ActivitySyncQueueItemInterface,
    bulkWriter?: admin.firestore.BulkWriter,
): Promise<QueueResult.Processed | QueueResult.Failed> {
    return markQueueItemSkipped(queueItem, bulkWriter, QUEUE_SKIPPED_REASONS.UserDeletedOrDeleting, {
        skippedContext: 'USER_DELETION_GUARD',
        destinationUploadContinuation: null,
    });
}

export async function processActivitySyncQueueItem(
    queueItem: ActivitySyncQueueItemInterface,
    bulkWriter?: admin.firestore.BulkWriter,
    taskTimestamp?: number,
): Promise<QueueResult> {
    const taskIdentityUpdate: ActivitySyncTaskIdentityUpdate = {};

    if (taskTimestamp !== undefined) taskIdentityUpdate.activitySyncActiveTaskTimestamp = taskTimestamp;

    const routeMeta = {
        routeId: queueItem.routeId,
        userID: queueItem.userID,
        eventID: queueItem.eventID,
        sourceServiceName: queueItem.sourceServiceName,
        destinationServiceName: queueItem.destinationServiceName,
        manual: queueItem.manual === true,
        requireEventExists: queueItem.deliveryMode === 'historical',
        temporarySource: queueItem.deliveryMode === 'direct',
    };

    let duringDestinationUpload = false;
    let checkingWahooCooldown = false;
    let sendWindowExpiresAtMs: number | undefined;
    // Observation only: Suunto retains its existing task-retry flow. Only an
    // explicit recognized provider status can suppress a failure observation;
    // unknown/malformed status and transport deadlines remain actual retries.
    let observedProviderPending = false;

    try {
        if (await shouldSkipQueueWorkForDeletedUser(
            queueItem.userID,
            queueItem.destinationServiceName,
            queueItem.id,
            'before_activity_sync_processing',
        )) {
            return markActivitySyncQueueItemSkippedForDeletedUser(queueItem, bulkWriter);
        }

        if (hasUnresolvedDestinationProviderOperation(queueItem)) {
            if (isProviderOperationInFlightLeaseActive(queueItem)) {
                throw new ProviderOperationStillInFlightError(
                    queueItem.id,
                    Number(queueItem.providerOperationStartedAt),
                );
            }

            const unresolvedOperationError = buildUnresolvedDestinationProviderOperationError(queueItem);
            logProviderFailureDecision(queueItem, unresolvedOperationError, 'dlq');
            await safelyWriteMetadata(() => setActivitySyncFailedMetadata({
                ...routeMeta,
                error: toActivitySyncMetadataError(unresolvedOperationError),
            }));

            return moveActivitySyncQueueItemToDlqIfCurrent(
                queueItem,
                unresolvedOperationError,
                bulkWriter,
                unresolvedOperationError.dlqContext,
            );
        }

        if (queueItem.sendBatchID && !queueItem.providerOperationStartedAt && !hasPersistedDestinationUpload(queueItem)) {
            const operation = (await admin.firestore().doc(`users/${queueItem.userID}/activitySendOperations/${queueItem.sendBatchID}`).get()).data();

            if (!isSendWindowOpen(operation)) return finalizeActivitySyncQueueItemIfCurrent(queueItem, {
                resultStatus: 'skipped', skippedReason: operation?.stopped ? 'send_stopped' : 'send_source_expired',
            });
            sendWindowExpiresAtMs = Number(operation!.expiresAt);
        }

        if (hasPersistedDestinationUpload(queueItem) && isProviderOperationInFlightLeaseActive(queueItem)) {
            throw new ProviderOperationStillInFlightError(
                queueItem.id,
                Number(queueItem.providerOperationStartedAt),
            );
        }

        // A provider upload ID is an accepted external side effect. Its status
        // must be resolved before ordinary sync eligibility can skip the item,
        // otherwise the provider may finish while QS records a false skip.
        const shouldResumePersistedDestinationUpload = hasPersistedDestinationUpload(queueItem);

        const route = getActivityDeliveryRoute(queueItem.routeId);

        if (!route) {
            const error = new Error(`Unknown activity sync route ${queueItem.routeId}`) as Error & { dlqContext?: string };
            error.dlqContext = 'UNKNOWN_ACTIVITY_SYNC_ROUTE';
            throw error;
        }

        if (!shouldResumePersistedDestinationUpload) {
            const allowlistConfigError = getActivitySyncRouteAllowlistConfigError(queueItem.routeId);

            if (allowlistConfigError) {
                await setActivitySyncSkippedMetadata({
                    ...routeMeta,
                    skippedReason: 'allowlist_misconfigured',
                    detail: allowlistConfigError,
                });

                return finalizeActivitySyncPreUploadSkip(queueItem, 'allowlist_misconfigured');
            }

            if (!isActivitySyncRouteUserAllowlisted(queueItem.routeId, queueItem.userID)) {
                await setActivitySyncSkippedMetadata({
                    ...routeMeta,
                    skippedReason: 'user_not_allowlisted',
                    detail: 'User is not allowlisted for this activity sync route.',
                });

                return finalizeActivitySyncPreUploadSkip(queueItem, 'user_not_allowlisted');
            }
        }

        if (queueItem.destinationServiceName !== ServiceNames.WahooAPI) {
            await setActivitySyncProcessingMetadata(routeMeta);
        }

        if (!shouldResumePersistedDestinationUpload && !(await hasProAccess(queueItem.userID))) {
            await setActivitySyncSkippedMetadata({
                ...routeMeta,
                skippedReason: 'no_pro_access',
                detail: 'Activity sync is a Pro feature.',
            });

            return finalizeActivitySyncPreUploadSkip(queueItem, 'no_pro_access');
        }

        if (!shouldResumePersistedDestinationUpload) {
            const isManualRun = queueItem.manual === true;
            const isHistoricalRun = queueItem.deliveryMode === 'historical' || queueItem.deliveryMode === 'direct';
            // Read the setting before lifecycle state. If a reconnect-required
            // transition disables the route concurrently, the later lifecycle
            // read parks the row instead of permanently completing it as disabled.
            const enabled = isHistoricalRun ? false : await isActivitySyncRouteEnabledForUser(queueItem.userID, queueItem.routeId as ActivitySyncRouteId);
            const pendingDisconnectService = await getPendingDisconnectServiceForRoute(queueItem.userID, route, isHistoricalRun);

            if (pendingDisconnectService) {
                return deferActivitySyncQueueItemForPendingDisconnect(
                    queueItem,
                    bulkWriter,
                    routeMeta,
                    pendingDisconnectService,
                );
            }

            const reconnectRequiredService = await getWahooReconnectRequiredServiceForRoute(
                queueItem.userID,
                isHistoricalRun ? null : route.sourceServiceName,
                route.destinationServiceName,
            );

            if (reconnectRequiredService) {
                return deferActivitySyncQueueItemForReconnectRequired(
                    queueItem,
                    bulkWriter,
                    routeMeta,
                );
            }

            const destinationConnectionStatus = await getDestinationConnectionStatus(queueItem.userID, queueItem.destinationServiceName);

            if (destinationConnectionStatus === 'disconnect_pending') {
                return deferActivitySyncQueueItemForPendingDisconnect(
                    queueItem,
                    bulkWriter,
                    routeMeta,
                    queueItem.destinationServiceName,
                );
            }

            if (destinationConnectionStatus === 'reconnect_required') {
                return deferActivitySyncQueueItemForReconnectRequired(
                    queueItem,
                    bulkWriter,
                    routeMeta,
                );
            }

            if (destinationConnectionStatus === 'not_connected') {
                await setActivitySyncSkippedMetadata({
                    ...routeMeta,
                    skippedReason: 'destination_not_connected',
                    detail: 'Destination account is not connected.',
                });

                return finalizeActivitySyncPreUploadSkip(queueItem, 'destination_not_connected');
            }

            if (!enabled && !isManualRun) {
                const routeDisabledResult = await finalizeDisabledSyncRouteIfCurrent({
                    queueItem,
                    userID: queueItem.userID,
                    routeId: queueItem.routeId as ActivitySyncRouteId,
                    settingsKind: 'activitySyncRoutes',
                    serviceNames: [route.sourceServiceName as ServiceNames, route.destinationServiceName],
                    isCurrent: currentQueueItem => isSameActivitySyncProviderState(currentQueueItem, queueItem),
                });

                if (routeDisabledResult.result === DisabledSyncRouteTransitionResult.Enabled) {
                    // Route restoration won after the earlier settings read.
                    // Continue with the now-enabled route.
                } else if (routeDisabledResult.result === DisabledSyncRouteTransitionResult.DeferredForRestore) {
                    return QueueResult.Deferred;
                } else if (
                    routeDisabledResult.result === DisabledSyncRouteTransitionResult.DisconnectPending
                    && routeDisabledResult.serviceName
                ) {
                    return deferActivitySyncQueueItemForPendingDisconnect(
                        queueItem,
                        bulkWriter,
                        routeMeta,
                        routeDisabledResult.serviceName,
                        true,
                    );
                } else if (
                    routeDisabledResult.result === DisabledSyncRouteTransitionResult.ReconnectRequired
                    && routeDisabledResult.serviceName
                ) {
                    return deferActivitySyncQueueItemForReconnectRequired(
                        queueItem,
                        bulkWriter,
                        routeMeta,
                        routeDisabledResult.serviceName,
                    );
                } else if (routeDisabledResult.result === DisabledSyncRouteTransitionResult.SkippedDeletedUser) {
                    return markActivitySyncQueueItemSkippedForDeletedUser(queueItem, bulkWriter);
                } else if (routeDisabledResult.result === DisabledSyncRouteTransitionResult.NotCurrent) {
                    return QueueResult.Processed;
                } else {
                    await setActivitySyncSkippedMetadata({
                        ...routeMeta,
                        skippedReason: 'route_disabled',
                        detail: 'Route is disabled in user settings.',
                    });

                    return QueueResult.Processed;
                }
            }

            const extension = queueItem.sourceServiceName === 'manualUpload' && queueItem.originalFile?.path?.endsWith('.fit.gz')
                ? 'fit.gz' : toExtension(queueItem.originalFile?.path, queueItem.originalFile?.extension);

            if (!route.supportedFileExtensions.includes(extension)) {
                await setActivitySyncSkippedMetadata({
                    ...routeMeta,
                    skippedReason: 'unsupported_original_file',
                    detail: `Unsupported original file extension: ${extension || 'unknown'}.`,
                });

                return finalizeActivitySyncPreUploadSkip(queueItem, 'unsupported_original_file');
            }
        }

        if (await shouldSkipQueueWorkForDeletedUser(
            queueItem.userID,
            queueItem.destinationServiceName,
            queueItem.id,
            'before_activity_sync_upload',
        )) {
            return markActivitySyncQueueItemSkippedForDeletedUser(queueItem, bulkWriter);
        }

        if (hasIncompleteDestinationUpload(queueItem)) {
            throw buildInvalidProviderResumeStateError(
                queueItem,
                queueItem.destinationUploadID || undefined,
                queueItem.destinationProviderUserID || undefined,
            );
        }

        if (queueItem.destinationServiceName === ServiceNames.WahooAPI) {
            // Preserve lifecycle/uncertain-operation decisions above, but avoid
            // source I/O, fingerprints, processing writes and provider claims
            // when the shared application quota already prohibits the request.
            checkingWahooCooldown = true;
            const cooldownSeconds = await getWahooRateLimitCooldownSeconds();

            if (cooldownSeconds > 0) {
                if (!queueItem.ref) throw new Error('Wahoo cooldown deferral requires a queue document reference.');
                const scheduledAtMs = Math.min(getWahooCooldownRetryAtMs(cooldownSeconds), sendWindowExpiresAtMs ?? Infinity);

                const result = await updatePreUploadQueueItemIfUserActive(queueItem, {
                    phase: 'before_activity_sync_wahoo_cooldown_deferral',
                    updateData: { dispatchedToCloudTask: scheduledAtMs, ...taskIdentityUpdate },
                    actionDescription: 'Wahoo cooldown deferral',
                }, { preserveFutureDispatchMarkers: true });

                if (result !== QueueItemUserGuardedUpdateResult.Updated) {
                    if (result === QueueItemUserGuardedUpdateResult.NotCurrent) {
                        const current = (await queueItem.ref.get()).data();
                        const savedDeadline = current?.dispatchedToCloudTask;
                        const expectedItem = { ...queueItem };

                        if (current?.activitySyncActiveTaskTimestamp === taskIdentityUpdate.activitySyncActiveTaskTimestamp) {
                            Object.assign(expectedItem, taskIdentityUpdate);
                        }

                        if (typeof savedDeadline === 'number' && Number.isSafeInteger(savedDeadline)
                            && savedDeadline > Date.now()
                            && savedDeadline !== queueItem.dateCreated
                            && savedDeadline <= Date.now() + (WAHOO_RATE_LIMIT_MAX_RESET_SECONDS + 60) * 1000
                            && isSameActivitySyncProviderState({ ...current, dispatchedToCloudTask: queueItem.dispatchedToCloudTask }, expectedItem)) {
                            // A concurrent waiter won. Confirm its exact task
                            // instead of overwriting the deadline or failing an
                            // expected duplicate; all other state fences remain.
                            queueItem.dispatchedToCloudTask = savedDeadline;
                            queueItem.activitySyncActiveTaskTimestamp = expectedItem.activitySyncActiveTaskTimestamp;

                            return QueueResult.ProviderQuotaDeferred;
                        }
                    }

                    await handlePreUploadGuardFailure(queueItem, result);

                    return QueueResult.AcknowledgedStale;
                }

                queueItem.dispatchedToCloudTask = scheduledAtMs;
                Object.assign(queueItem, taskIdentityUpdate);
                recordActivityDeliveryCommit(queueItem, 'expected_contention');

                return QueueResult.ProviderQuotaDeferred;
            }

            checkingWahooCooldown = false;
            await setActivitySyncProcessingMetadata(routeMeta);
        }

        const originalFileBuffer = shouldDownloadOriginalFileForDestination(queueItem)
            ? await downloadOriginalFile(queueItem)
            : undefined;

        // Accepted operations keep their original receipt and status-only resume.
        // New uploads/restarts fingerprint the same converted copy they actually send.
        const freshCOROSSend = queueItem.destinationServiceName === ServiceNames.COROSAPI
            && !hasPersistedDestinationUpload(queueItem);

        let fileBuffer = originalFileBuffer;

        if (freshCOROSSend && originalFileBuffer) {
            if (queueItem.corosUploadVariant === 'generic_v1') {
                const generic = isCOROSGenericFallbackDelivery(queueItem) && queueItem.destinationRestartProviderUserID
                    && (!queueItem.destinationPinnedProviderUserID || queueItem.destinationPinnedProviderUserID === queueItem.destinationRestartProviderUserID)
                    && originalFITSHA256(originalFileBuffer) === queueItem.corosOriginalFITSHA256
                    && createCOROSGenericRetryFIT(originalFileBuffer);

                if (!generic) throw new Error('The saved original no longer matches the selected COROS fallback.');
                fileBuffer = generic;
            } else {
                fileBuffer = prepareCOROSActivityFITUpload(originalFileBuffer);
            }
        }

        if (await shouldSkipQueueWorkForDeletedUser(
            queueItem.userID,
            queueItem.destinationServiceName,
            queueItem.id,
            'before_activity_sync_destination_upload',
        )) {
            return markActivitySyncQueueItemSkippedForDeletedUser(queueItem, bulkWriter);
        }

        const corosSourceFIT = originalFileBuffer && queueItem.destinationServiceName === ServiceNames.COROSAPI
            && !hasPersistedDestinationUpload(queueItem) ? readCOROSActivityFITCategory(originalFileBuffer) : undefined;

        if (!(await ensureOutboundFingerprintBeforeProviderUpload(queueItem, fileBuffer, fileBuffer !== originalFileBuffer, corosSourceFIT))) {
            return QueueResult.AcknowledgedStale;
        }

        const expectedWahooWorkoutType = await ensureExpectedWahooWorkoutTypeBeforeProviderUpload(queueItem);

        const corosOriginalDigest = freshCOROSSend && queueItem.corosUploadVariant !== 'generic_v1'
            ? COROS_GENERIC_FALLBACK_SELECTION_ENABLED && isCOROSGenericFallbackDelivery(queueItem)
                && corosSourceFIT?.sport != null && originalFileBuffer && fileBuffer === originalFileBuffer
                ? originalFITSHA256(originalFileBuffer)
                : queueItem.corosUploadVariant === 'original_v1' ? null : undefined
            : undefined;

        const operationMarked = await markDestinationProviderOperationInFlight(
            queueItem,
            expectedWahooWorkoutType,
            corosOriginalDigest,
            corosSourceFIT,
            taskIdentityUpdate,
        );

        if (!operationMarked) {
            return QueueResult.AcknowledgedStale;
        }

        duringDestinationUpload = true;

        const uploadResult = await uploadToDestination(
            queueItem,
            fileBuffer,
            expectedWahooWorkoutType.workoutTypeId,
        );

        if (uploadResult.status === 'pending') {
            observedProviderPending = queueItem.destinationServiceName === ServiceNames.SuuntoApp
                && (uploadResult.providerStatus === 'NEW' || uploadResult.providerStatus === 'PROCESSING');
            throw buildPendingDestinationUploadError(queueItem, uploadResult);
        }

        duringDestinationUpload = false;

        const hadPersistedDestinationUpload = hasPersistedDestinationUpload(queueItem);

        const destinationUploadID = uploadResult.uploadId
            || (hadPersistedDestinationUpload ? queueItem.destinationUploadID || undefined : undefined);

        const destinationProviderUserID = uploadResult.providerUserId
            || (hadPersistedDestinationUpload ? queueItem.destinationProviderUserID || undefined : undefined);

        const destinationWorkoutKey = uploadResult.workoutKey
            || (hadPersistedDestinationUpload ? queueItem.destinationWorkoutKey || undefined : undefined);

        const providerConfirmedDuplicateWithoutResumeID = !destinationUploadID
            && (uploadResult.status === 'duplicate' || uploadResult.code === 'ALREADY_EXISTS');

        if (destinationRequiresProviderUserId(queueItem.destinationServiceName) && (
            (!destinationUploadID && !providerConfirmedDuplicateWithoutResumeID)
            || !destinationProviderUserID
        )) {
            const invalidResumeStateError = buildInvalidProviderResumeStateError(
                queueItem,
                destinationUploadID,
                destinationProviderUserID,
            );

            logProviderFailureDecision(queueItem, invalidResumeStateError, 'dlq');
            await safelyWriteMetadata(() => setActivitySyncFailedMetadata({
                ...routeMeta,
                error: toActivitySyncMetadataError(invalidResumeStateError),
            }));

            return moveActivitySyncQueueItemToDlqIfCurrent(
                queueItem,
                invalidResumeStateError,
                bulkWriter,
                invalidResumeStateError.dlqContext,
            );
        }

        const shouldPersistDestinationUpload = !!destinationUploadID && (
            !hadPersistedDestinationUpload
            || queueItem.destinationUploadID !== destinationUploadID
            || (
                destinationRequiresProviderUserId(queueItem.destinationServiceName)
                && queueItem.destinationProviderUserID !== destinationProviderUserID
            )
        );

        if (shouldPersistDestinationUpload) {
            const acceptedUploadState = {
                ...uploadResult,
                uploadId: destinationUploadID,
                providerUserId: destinationProviderUserID,
            } satisfies UploadActivityFileResult;

            let persisted: boolean;

            try {
                persisted = await persistDestinationUploadState(queueItem, acceptedUploadState);
            } catch (persistenceError) {
                return moveUploadStatePersistenceFailureToDlq(
                    queueItem,
                    acceptedUploadState,
                    persistenceError,
                    bulkWriter,
                    routeMeta,
                );
            }

            if (!persisted) {
                return QueueResult.Processed;
            }
        }

        try {
            await setActivitySyncSuccessMetadata({
                ...routeMeta,
                destinationUploadID,
                workoutKey: destinationWorkoutKey,
                infoCode: uploadResult.code || undefined,
            });
        } catch (metadataError) {
            if (!providerConfirmedDuplicateWithoutResumeID) {
                throw metadataError;
            }

            // Some Wahoo duplicate responses contain no upload token. Retrying
            // the queue item after this local write failure would repeat the
            // provider POST, so the queue result remains the durable outcome.
            logger.error('[ActivitySync] Could not persist success metadata for an identifier-less provider-confirmed duplicate; completing without replaying the provider request.', {
                queueItemId: queueItem.id,
                userID: queueItem.userID,
                destinationServiceName: queueItem.destinationServiceName,
                error: toError(metadataError).message,
            });
        }

        if (
            queueItem.destinationServiceName === ServiceNames.SuuntoApp
            && uploadResult.status === 'success'
            && destinationUploadID
            && queueItem.ref
        ) {
            await recordSuccessfulSuuntoActivityUploadForQueueItem(
                queueItem.userID,
                queueItem.ref,
                destinationUploadID,
            );
        }

        return finalizeActivitySyncQueueItemIfCurrent(queueItem, {
            destinationUploadID: destinationUploadID || null,
            destinationProviderUserID: destinationProviderUserID || null,
            destinationWorkoutKey: destinationWorkoutKey || null,
            destinationInfoCode: uploadResult.code || null,
            destinationUploadContinuation: null,
            resultStatus: 'success',
            successProcessedAt: Date.now(),
        });
    } catch (error) {
        if (error instanceof UnclaimedActivitySyncQueueItemError) {
            throw error;
        }

        if (duringDestinationUpload && queueItem.corosUploadVariant === 'generic_v1'
            && isProviderOperationError(error) && error.code === 'stale-provider-claim') {
            return QueueResult.AcknowledgedStale;
        }

        if (duringDestinationUpload && queueItem.corosUploadVariant === 'generic_v1'
            && isHistoricalCOROSFallbackDelivery(queueItem) && isProviderOperationError(error)
            && ['send_stopped', 'send_source_expired', 'no_pro_access'].includes(error.code)) {
            return finalizeActivitySyncQueueItemIfCurrent(queueItem, {
                resultStatus: 'skipped', skippedReason: error.code, providerOperationStartedAt: null,
            });
        }

        // A failed cooldown read/marker write is a task transport failure, not
        // a failed upload. Leave the business retry budget and receipts intact.
        if (checkingWahooCooldown) throw error;

        if (error instanceof ProviderOperationStillInFlightError) {
            logger.warn('[ActivitySync] Provider operation claim is still active; retrying without changing queue state.', {
                queueItemId: queueItem.id,
                userID: queueItem.userID,
                providerOperationStartedAt: error.providerOperationStartedAt,
            });
            throw error;
        }

        if (error instanceof SuuntoActivityUploadStatePersistenceSkippedError) {
            // The guarded persistence path already tombstoned and removed the
            // queue item when deletion started. No provider blob was sent.
            return QueueResult.Processed;
        }

        if (error instanceof SuuntoActivityUploadStatePersistenceError) {
            return moveUploadStatePersistenceFailureToDlq(
                queueItem,
                {
                    status: 'pending',
                    message: error.message,
                    uploadId: error.uploadId,
                    providerUserId: error.providerUserId,
                },
                error.originalError,
                bulkWriter,
                routeMeta,
            );
        }

        // The Wahoo opaque-refresh circuit breaker becomes an explicit
        // reconnect state. It must take precedence over generic destination
        // authentication handling so work is parked (and resumed after OAuth)
        // rather than being skipped or reconciled as a failed upload.
        if (
            queueItem.destinationServiceName === ServiceNames.WahooAPI
            && isWahooReconnectRequiredError(error)
        ) {
            return deferActivitySyncQueueItemForReconnectRequired(
                queueItem,
                bulkWriter,
                routeMeta,
            );
        }

        if (
            duringDestinationUpload
            && queueItem.destinationServiceName === ServiceNames.WahooAPI
            && isProviderOperationError(error)
            && error.serviceName === ServiceNames.WahooAPI
            && error.providerOperationId
            && !hasMatchingPersistedDestinationUpload(
                queueItem,
                error.providerOperationId,
                error.providerUserId,
            )
        ) {
            const acceptedUploadState = {
                status: 'pending',
                message: error.message,
                uploadId: error.providerOperationId,
                providerUserId: error.providerUserId,
            } satisfies UploadActivityFileResult;

            let persisted: boolean;

            try {
                persisted = await persistDestinationUploadState(queueItem, acceptedUploadState);
            } catch (persistenceError) {
                return moveUploadStatePersistenceFailureToDlq(
                    queueItem,
                    acceptedUploadState,
                    persistenceError,
                    bulkWriter,
                    routeMeta,
                );
            }

            if (!persisted) {
                return QueueResult.Processed;
            }
        }

        if (duringDestinationUpload && isProviderOperationError(error) && error.disposition === 'auth_required') {
            const acceptedUploadResult = await moveAcceptedDestinationUploadConnectionFailureToDlq(
                queueItem,
                error,
                bulkWriter,
                routeMeta,
                'DESTINATION_PROVIDER_AUTH_RECONCILIATION_REQUIRED',
            );

            if (acceptedUploadResult) {
                return acceptedUploadResult;
            }

            logProviderFailureDecision(queueItem, error, 'skip');
            await safelyWriteMetadata(() => setActivitySyncSkippedMetadata({
                ...routeMeta,
                skippedReason: 'destination_auth_failed',
                detail: error.message,
            }));

            return finalizeActivitySyncQueueItemIfCurrent(queueItem, {
                skippedReason: 'destination_auth_failed',
                destinationUploadContinuation: null,
                resultStatus: 'skipped',
            }, 'activity_sync_auth_skip_transition', 'provider authentication skip');
        }

        if (duringDestinationUpload && isProviderOperationError(error) && error.disposition === 'permission_required') {
            const acceptedUploadResult = await moveAcceptedDestinationUploadConnectionFailureToDlq(
                queueItem,
                error,
                bulkWriter,
                routeMeta,
                'DESTINATION_PROVIDER_PERMISSION_RECONCILIATION_REQUIRED',
            );

            if (acceptedUploadResult) {
                return acceptedUploadResult;
            }

            logProviderFailureDecision(queueItem, error, 'skip');
            await safelyWriteMetadata(() => setActivitySyncSkippedMetadata({
                ...routeMeta,
                skippedReason: 'destination_permission_required',
                detail: error.message,
            }));

            return finalizeActivitySyncQueueItemIfCurrent(queueItem, {
                skippedReason: 'destination_permission_required',
                destinationUploadContinuation: null,
                resultStatus: 'skipped',
            }, 'activity_sync_permission_skip_transition', 'provider permission skip');
        }

        if (duringDestinationUpload && isSkippableAuthenticationError(error)) {
            const normalizedAuthError = toError(error);

            const acceptedUploadResult = await moveAcceptedDestinationUploadConnectionFailureToDlq(
                queueItem,
                normalizedAuthError,
                bulkWriter,
                routeMeta,
                'DESTINATION_PROVIDER_AUTH_RECONCILIATION_REQUIRED',
            );

            if (acceptedUploadResult) {
                return acceptedUploadResult;
            }

            const errorLike = asErrorLike(error);
            await safelyWriteMetadata(() => setActivitySyncSkippedMetadata({
                ...routeMeta,
                skippedReason: 'destination_auth_failed',
                detail: `${errorLike.message || 'Authentication failed.'}`,
            }));

            return finalizeActivitySyncQueueItemIfCurrent(queueItem, {
                skippedReason: 'destination_auth_failed',
                destinationUploadContinuation: null,
                resultStatus: 'skipped',
            }, 'activity_sync_auth_skip_transition', 'provider authentication skip');
        }

        if (duringDestinationUpload && isWahooWriteScopeError(error)) {
            const normalizedScopeError = toError(error);

            const acceptedUploadResult = await moveAcceptedDestinationUploadConnectionFailureToDlq(
                queueItem,
                normalizedScopeError,
                bulkWriter,
                routeMeta,
                'DESTINATION_PROVIDER_PERMISSION_RECONCILIATION_REQUIRED',
            );

            if (acceptedUploadResult) {
                return acceptedUploadResult;
            }

            const errorLike = asErrorLike(error);
            await safelyWriteMetadata(() => setActivitySyncSkippedMetadata({
                ...routeMeta,
                skippedReason: 'destination_write_scope_missing',
                detail: `${errorLike.message || 'Reconnect Wahoo and allow workout access.'}`,
            }));

            return finalizeActivitySyncQueueItemIfCurrent(queueItem, {
                skippedReason: 'destination_write_scope_missing',
                destinationUploadContinuation: null,
                resultStatus: 'skipped',
            }, 'activity_sync_permission_skip_transition', 'provider write-scope skip');
        }

        if (isAccountDeletionSkipError(error)) {
            return markActivitySyncQueueItemSkippedForDeletedUser(queueItem, bulkWriter);
        }

        if (queueItem.deliveryMode === 'historical' && !duringDestinationUpload
            && !hasPersistedDestinationUpload(queueItem) && error instanceof HistoricalOriginalIneligibleError) {
            await safelyWriteMetadata(() => setActivitySyncSkippedMetadata({
                ...routeMeta,
                skippedReason: error.skippedReason,
                detail: error.message,
            }));

            return finalizeActivitySyncQueueItemIfCurrent(queueItem, {
                skippedReason: error.skippedReason,
                destinationUploadContinuation: null,
                resultStatus: 'skipped',
            }, 'activity_sync_historical_original_skip', 'historical original skip');
        }

        if (isTokenUseSkippedForPendingDisconnectError(error)) {
            const acceptedUploadId = duringDestinationUpload
                ? getAcceptedUploadIdFromPendingDisconnectError(error)
                : null;

            if (acceptedUploadId && queueItem.destinationUploadID !== acceptedUploadId) {
                const acceptedUploadState = {
                    status: 'pending',
                    message: toError(error).message,
                    uploadId: acceptedUploadId,
                } satisfies UploadActivityFileResult;

                let persisted: boolean;

                try {
                    persisted = await persistDestinationUploadState(queueItem, acceptedUploadState);
                } catch (persistenceError) {
                    return moveUploadStatePersistenceFailureToDlq(
                        queueItem,
                        acceptedUploadState,
                        persistenceError,
                        bulkWriter,
                        routeMeta,
                    );
                }

                if (!persisted) {
                    return QueueResult.Processed;
                }
            }

            return deferActivitySyncQueueItemForPendingDisconnect(
                queueItem,
                bulkWriter,
                routeMeta,
                queueItem.corosUploadVariant === 'generic_v1' && error instanceof ProviderPendingDisconnectError
                    ? error.serviceName : queueItem.destinationServiceName,
                duringDestinationUpload,
            );
        }

        // Wahoo's public callable exposes a definitive failed-status result as
        // an HttpsError with restart details. For a queue item with a durable
        // upload ID, that is safe to convert to the canonical restart policy.
        const providerOperationError = getWahooProviderConfirmedRestartError(queueItem, error);
        const actionableError = providerOperationError || error;
        const normalizedError = toError(actionableError);
        const metadataError = toActivitySyncMetadataError(normalizedError);

        const wahooRateLimitRetryAtMs = duringDestinationUpload && queueItem.destinationServiceName === ServiceNames.WahooAPI
            ? getWahooRateLimitRetryAtMs(actionableError) : null;

        const retryDispatchMarkerAtMs = wahooRateLimitRetryAtMs !== null ? () => wahooRateLimitRetryAtMs : undefined;

        if (duringDestinationUpload && isProviderOperationError(actionableError) && actionableError.disposition === 'retryable') {
            let corosRestartAccount: string | undefined;

            const genericRateLimit = queueItem.corosUploadVariant === 'generic_v1' && !hasPersistedDestinationUpload(queueItem)
                && actionableError.operation === 'activity_upload_init' && actionableError.statusCode === 429;

            if (actionableError.retryMode === 'resume') {
                const persistedResumeState = hasPersistedDestinationUpload(queueItem);

                const providerOperationId = actionableError.providerOperationId
                    || (persistedResumeState ? queueItem.destinationUploadID || undefined : undefined);

                const providerUserId = actionableError.providerUserId
                    || (persistedResumeState ? queueItem.destinationProviderUserID || undefined : undefined);

                if (!providerOperationId || (
                    destinationRequiresProviderUserId(queueItem.destinationServiceName) && !providerUserId
                )) {
                    const invalidResumeStateError = buildInvalidProviderResumeStateError(
                        queueItem,
                        providerOperationId,
                        providerUserId,
                    );

                    const invalidResumeMetadataError = toActivitySyncMetadataError(invalidResumeStateError);
                    logProviderFailureDecision(queueItem, invalidResumeStateError, 'dlq');
                    await safelyWriteMetadata(() => setActivitySyncFailedMetadata({
                        ...routeMeta,
                        error: invalidResumeMetadataError,
                    }));

                    return moveActivitySyncQueueItemToDlqIfCurrent(
                        queueItem,
                        invalidResumeStateError,
                        bulkWriter,
                        invalidResumeStateError.dlqContext,
                    );
                }

                const pendingUploadState = {
                    status: 'pending',
                    message: actionableError.message,
                    uploadId: providerOperationId,
                    providerUserId,
                } satisfies UploadActivityFileResult;

                if (!hasMatchingPersistedDestinationUpload(queueItem, providerOperationId, providerUserId)) {
                    let persisted: boolean;

                    try {
                        persisted = await persistDestinationUploadState(queueItem, pendingUploadState);
                    } catch (persistenceError) {
                        return moveUploadStatePersistenceFailureToDlq(
                            queueItem,
                            pendingUploadState,
                            persistenceError,
                            bulkWriter,
                            routeMeta,
                        );
                    }

                    if (!persisted) {
                        return QueueResult.Processed;
                    }
                }

                if (isExpectedActivityUploadPending(actionableError)) {
                    const pollSchedulingStartedAtMs = Date.now();

                    const pollResult = await increaseActivitySyncRetryCountIfCurrent(
                        queueItem,
                        normalizedError,
                        bulkWriter,
                        actionableError.dlqContext,
                        nextRetryCount => pollSchedulingStartedAtMs
                            + (getCloudTaskRetryBackoffSeconds(nextRetryCount) * 1000),
                        false,
                        undefined,
                        taskIdentityUpdate,
                    );

                    if (pollResult === QueueResult.MovedToDLQ) {
                        await safelyWriteMetadata(() => setActivitySyncFailedMetadata({
                            ...routeMeta,
                            error: metadataError,
                        }));
                        logProviderFailureDecision(queueItem, actionableError, 'dlq');
                    }

                    return pollResult === QueueResult.RetryIncremented
                        ? QueueResult.ProviderStatusPending
                        : pollResult;
                }
            } else if (actionableError.retryMode === 'restart') {
                // Suunto initialization sends metadata only; no FIT bytes have been sent.
                // Retry only that typed, unaccepted phase within the existing budget.
                // Keep workspace review for other restarts and exhausted attempts.
                const retryUnsentSuuntoInitialization = actionableError.serviceName === ServiceNames.SuuntoApp
                    && queueItem.destinationServiceName === ServiceNames.SuuntoApp
                    && actionableError.operation === 'activity_upload_init'
                    && !actionableError.providerOperationId
                    && !queueItem.destinationUploadID
                    && !queueItem.destinationWorkoutKey
                    && !queueItem.destinationUploadContinuation
                    && (queueItem.retryCount || 0) + 1 < PROVIDER_MAX_RETRY_COUNT;
                // Historical batches can replace only an exactly confirmed, claimed original.
                // A failed Generic receipt stays terminal for the existing explicit retry action.

                const corosRetryExhausted = queueItem.destinationServiceName === ServiceNames.COROSAPI
                    && (queueItem.retryCount || 0) + 1 >= PROVIDER_MAX_RETRY_COUNT;

                const exactCOROSFailure = isExactCOROSProcessingFailure(queueItem, actionableError);

                const canSelectCOROSFallback = COROS_GENERIC_FALLBACK_SELECTION_ENABLED && !corosRetryExhausted
                    && queueItem.corosUploadVariant === 'original_v1' && !!queueItem.corosOriginalFITSHA256
                    && isCOROSGenericFallbackDelivery(queueItem) && exactCOROSFailure;

                const historicalFallback = canSelectCOROSFallback && isHistoricalCOROSFallbackDelivery(queueItem);

                if (queueItem.sendBatchID && !retryUnsentSuuntoInitialization && !genericRateLimit) {
                    const confirmedFailure = queueItem.destinationServiceName === ServiceNames.COROSAPI
                        ? exactCOROSFailure : actionableError.operation === 'activity_upload_status';

                    if (!historicalFallback || await getClosedSendWindowReason(queueItem)) {
                        return finalizeSendRestartFailure(queueItem, confirmedFailure, routeMeta, metadataError);
                    }
                }
                // At exhaustion retain the failed COROS upload IDs for DLQ reconciliation.

                if (queueItem.destinationServiceName === ServiceNames.COROSAPI && queueItem.corosUploadVariant
                    && hasPersistedDestinationUpload(queueItem)) {
                    if (!exactCOROSFailure || queueItem.corosUploadVariant === 'generic_v1') {
                        await safelyWriteMetadata(() => setActivitySyncFailedMetadata({ ...routeMeta, error: metadataError }));

                        return moveActivitySyncQueueItemToDlqIfCurrent(queueItem, normalizedError, bulkWriter, actionableError.dlqContext);
                    }

                    if (canSelectCOROSFallback) {
                        let original: Buffer;

                        try {
                            original = await downloadOriginalFile(queueItem);
                        } catch (readError) {
                            const sourceError = new Error('Could not read the recorded original for the COROS fallback.');

                            if (historicalFallback && readError instanceof HistoricalOriginalIneligibleError) {
                                return finalizeSendRestartFailure(queueItem, true, routeMeta, metadataError);
                            }

                            if (isStorageObjectMissing(readError)) {
                                await safelyWriteMetadata(() => setActivitySyncFailedMetadata({ ...routeMeta, error: toActivitySyncMetadataError(sourceError) }));

                                return moveActivitySyncQueueItemToDlqIfCurrent(queueItem, sourceError, bulkWriter, 'COROS_ACTIVITY_FALLBACK_SOURCE_MISSING');
                            }

                            await safelyWriteMetadata(() => setActivitySyncRetryingMetadata({ ...routeMeta, error: toActivitySyncMetadataError(sourceError) }));
                            const readRetry = await increaseActivitySyncRetryCountIfCurrent(queueItem, sourceError, bulkWriter, 'COROS_ACTIVITY_FALLBACK_SOURCE_UNAVAILABLE', undefined, false, undefined, taskIdentityUpdate);

                            if (readRetry === QueueResult.MovedToDLQ) {
                                await safelyWriteMetadata(() => setActivitySyncFailedMetadata({ ...routeMeta, error: toActivitySyncMetadataError(sourceError) }));
                            }

                            return readRetry;
                        }

                        if (originalFITSHA256(original) !== queueItem.corosOriginalFITSHA256) {
                            if (historicalFallback) return finalizeSendRestartFailure(queueItem, true, routeMeta, metadataError);
                            const sourceError = new Error('The saved original no longer matches the failed COROS upload.');
                            await safelyWriteMetadata(() => setActivitySyncFailedMetadata({ ...routeMeta, error: toActivitySyncMetadataError(sourceError) }));

                            return moveActivitySyncQueueItemToDlqIfCurrent(queueItem, sourceError, bulkWriter, 'COROS_ACTIVITY_FALLBACK_SOURCE_CHANGED');
                        }

                        if (createCOROSGenericRetryFIT(original)) corosRestartAccount = queueItem.destinationProviderUserID!;
                    }
                }

                if (historicalFallback && (!corosRestartAccount || await getClosedSendWindowReason(queueItem))) {
                    return finalizeSendRestartFailure(queueItem, true, routeMeta, metadataError);
                }

                if (!corosRestartAccount && !corosRetryExhausted) {
                    const cleared = await clearPendingDestinationUploadForRestart(queueItem);

                    if (!cleared) {
                        return QueueResult.Processed;
                    }
                }
            }

            await safelyWriteMetadata(() => setActivitySyncRetryingMetadata({
                ...routeMeta,
                error: metadataError,
            }));
            const retryStartedAtMs = Date.now();

            const delayedRetry = corosRestartAccount || genericRateLimit
                ? (nextRetryCount: number) => retryStartedAtMs + 1000 * getCloudTaskRetryBackoffSeconds(nextRetryCount)
                : retryDispatchMarkerAtMs;

            const retryResult = await increaseActivitySyncRetryCountIfCurrent(
                queueItem,
                normalizedError,
                bulkWriter,
                actionableError.dlqContext || 'DESTINATION_PROVIDER_RETRY_EXHAUSTED',
                delayedRetry,
                observedProviderPending,
                corosRestartAccount,
                taskIdentityUpdate,
            );

            if (retryResult === QueueResult.Processed && corosRestartAccount
                && isHistoricalCOROSFallbackDelivery(queueItem) && await getClosedSendWindowReason(queueItem)) {
                return finalizeSendRestartFailure(queueItem, true, routeMeta, metadataError);
            }

            if (retryResult === QueueResult.MovedToDLQ) {
                await safelyWriteMetadata(() => setActivitySyncFailedMetadata({
                    ...routeMeta,
                    error: metadataError,
                }));
                logProviderFailureDecision(queueItem, actionableError, 'dlq');
            } else if (wahooRateLimitRetryAtMs === null) {
                logProviderFailureDecision(queueItem, actionableError, 'retry');
            }

            return retryResult;
        }

        if ((!isProviderOperationError(actionableError) && isTransientActivitySyncError(actionableError)) || (
            duringDestinationUpload && isLegacyRetryableSuuntoActivitySyncError(queueItem, actionableError)
        )) {
            await safelyWriteMetadata(() => setActivitySyncRetryingMetadata({
                ...routeMeta,
                error: metadataError,
            }));

            return increaseActivitySyncRetryCountIfCurrent(
                queueItem,
                normalizedError,
                bulkWriter,
                undefined,
                retryDispatchMarkerAtMs,
                false,
                undefined,
                taskIdentityUpdate,
            );
        }

        if (duringDestinationUpload && isProviderOperationError(actionableError)) {
            logProviderFailureDecision(queueItem, actionableError, 'dlq');
        }

        await safelyWriteMetadata(() => setActivitySyncFailedMetadata({
            ...routeMeta,
            error: metadataError,
        }));

        const failedQueueItem = duringDestinationUpload
            && isProviderOperationError(actionableError)
            && actionableError.serviceName === ServiceNames.WahooAPI
            && actionableError.providerOperationId
            ? {
                ...queueItem,
                destinationUploadID: actionableError.providerOperationId,
                destinationProviderUserID: actionableError.providerUserId
                    || queueItem.destinationProviderUserID
                    || null,
            }
            : queueItem;

        return moveActivitySyncQueueItemToDlqIfCurrent(
            failedQueueItem,
            normalizedError,
            bulkWriter,
            isProviderOperationError(actionableError) && actionableError.dlqContext
                ? actionableError.dlqContext
                : getDeadLetterContext(normalizedError),
            queueItem,
        );
    }
}
