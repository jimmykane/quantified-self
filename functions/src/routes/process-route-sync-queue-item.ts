import * as admin from 'firebase-admin';
import { withHistoryQueueExecution, HistoryLifecycleChangedError } from '../connection-history/execution';
import { currentHistoryExecution } from '../connection-history/context';
import * as logger from 'firebase-functions/logger';
import { HttpsError } from 'firebase-functions/v2/https';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { FirestoreRouteJSON } from '../../../shared/app-route.interface';

import { generateIDFromParts } from '../utils';
import {
    deferQueueItemForPendingDisconnect,
    increaseRetryCountForQueueItem,
    markQueueItemSkipped,
    moveToDeadLetterQueue,
    QueueResult,
    QUEUE_SKIPPED_REASONS,
    updateToProcessed,
} from '../queue-utils';
import { RouteSyncQueueItemInterface } from '../queue/queue-item.interface';
import {
    buildServiceRouteSourceMetadata,
    toRouteSourceSummary,
} from './route-persistence';
import {
    assignRouteSegmentIDs,
    getRouteParsingFailureMessage,
    parseRoutePayload,
    RouteProcessingHttpStatusError,
} from './route-processing';
import { OriginalRouteFile } from '../shared/route-writer';
import {
    createSuuntoRouteUploadContext,
    exportSuuntoRouteAsGPX,
    listSuuntoRoutes,
    SuuntoRouteUploadContext,
} from '../suunto/routes';
import {
    SyncedRouteLimitExceededError,
    SyncedRouteProAccessRequiredError,
    SyncedRouteSkippedForDeletedUserError,
    upsertSyncedRoute,
} from './upsert-synced-route';
import { UserDeletionGuardReadError } from '../shared/user-deletion-guard';
import { hasSameSuuntoRouteContent } from '../suunto/route-content';
import {
    enqueueRouteDeliverySyncJobsForImportedRoute,
} from '../route-delivery-sync/enqueue-imported-route';
import { buildRouteDeliverySourceRevisionKeyForRouteSource } from '../route-delivery-sync/revision';
import { ProviderPendingDisconnectError } from '../shared/provider-pending-disconnect-error';
import {
    captureCurrentSuuntoRouteDeliverySourceLifecycle,
    recheckSuuntoRouteDeliverySourceLifecycleInTransaction,
    RouteDeliverySourceLifecycleFence,
} from '../route-delivery-sync/source-lifecycle';

async function buildSourceRouteID(
    sourceServiceName: ServiceNames,
    providerRouteId: string,
): Promise<string> {
    return generateIDFromParts(['route', sourceServiceName, providerRouteId]);
}

function normalizeNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function sanitizeFileNamePart(value: string | null | undefined): string {
    const normalized = `${value || ''}`.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/-+/g, '-');

    return normalized.replace(/^-|-$/g, '') || 'route';
}

function buildProviderOriginalFilename(queueItem: RouteSyncQueueItemInterface): string {
    const baseName = sanitizeFileNamePart(queueItem.providerRouteName || queueItem.providerRouteId);

    return `${baseName}.gpx`;
}

function parseProviderErrorPayload(payload: string): { code?: number; message?: string } | null {
    const trimmedPayload = payload.trim();

    if (!trimmedPayload.startsWith('{')) {
        return null;
    }

    try {
        const parsedPayload = JSON.parse(trimmedPayload) as { code?: unknown; message?: unknown; error?: unknown };
        const code = typeof parsedPayload.code === 'number' ? parsedPayload.code : undefined;

        const message = typeof parsedPayload.message === 'string'
            ? parsedPayload.message
            : (typeof parsedPayload.error === 'string' ? parsedPayload.error : undefined);

        return code === undefined && !message ? null : { code, message };
    } catch {
        return null;
    }
}

function createSuuntoRouteExportProviderError(payload: string): Error | null {
    const providerError = parseProviderErrorPayload(payload);

    if (!providerError) {
        return null;
    }

    const code = providerError.code;
    const message = providerError.message || 'Unknown provider error';
    const error = new Error(`Suunto route export returned provider error${code ? ` ${code}` : ''}: ${message}`) as Error & { statusCode?: number; code?: string };

    if (typeof code === 'number') {
        error.statusCode = code;
    }

    if (code === 401) {
        error.code = 'unauthenticated';
    } else if (code === 403) {
        error.code = 'permission-denied';
    }

    return error;
}

async function parseSuuntoRouteGPX(queueItem: RouteSyncQueueItemInterface, gpxContent: string) {
    const providerError = createSuuntoRouteExportProviderError(gpxContent);

    if (providerError) {
        throw providerError;
    }

    try {
        const routeFile = await parseRoutePayload(Buffer.from(gpxContent, 'utf8'), 'gpx');

        if (!routeFile.hasRoutes()) {
            throw new RouteProcessingHttpStatusError(400, 'No routes were found in the Suunto GPX export.');
        }

        return routeFile;
    } catch (error) {
        if (error instanceof RouteProcessingHttpStatusError) {
            throw error;
        }

        throw new RouteProcessingHttpStatusError(400, getRouteParsingFailureMessage(error, 'gpx'));
    }
}

function isUserDeletionGuardReadError(error: unknown): error is UserDeletionGuardReadError {
    return error instanceof UserDeletionGuardReadError
        || (error instanceof Error && error.name === 'UserDeletionGuardReadError');
}

function getStatusCode(error: unknown): number | undefined {
    const directStatusCode = (error as { statusCode?: unknown } | null)?.statusCode;

    if (typeof directStatusCode === 'number') {
        return directStatusCode;
    }

    const directCode = (error as { code?: unknown } | null)?.code;

    if (typeof directCode === 'number') {
        return directCode;
    }

    const responseStatusCode = (error as { response?: { statusCode?: unknown } } | null)?.response?.statusCode;

    return typeof responseStatusCode === 'number' ? responseStatusCode : undefined;
}

async function isWebhookRouteCurrentlyListed(params: {
    userID: string;
    context: SuuntoRouteUploadContext;
    queueItem: RouteSyncQueueItemInterface;
}): Promise<boolean> {
    if (params.queueItem.manual) {
        // Manual catch-up work is created from this same authenticated route
        // listing, so repeating the provider request in the worker adds no
        // ownership evidence.
        return true;
    }

    const routeListResult = await listSuuntoRoutes(params.userID, params.context);

    const targetAccountWasListed = routeListResult.successfulProviderUserIds
        .includes(params.queueItem.providerUserId);

    if (!targetAccountWasListed) {
        throw new Error('Could not confirm the Suunto route against the current connected-account route listing.');
    }

    return routeListResult.routes.some(route => (
        route.providerUserId === params.queueItem.providerUserId
        && route.id === params.queueItem.providerRouteId
    ));
}

function getSourceSummary(routeDocument: FirestoreRouteJSON | null | undefined): Record<string, unknown> | null {
    return routeDocument?.sourceSummary && typeof routeDocument.sourceSummary === 'object' && !Array.isArray(routeDocument.sourceSummary)
        ? routeDocument.sourceSummary as unknown as Record<string, unknown>
        : null;
}

function isValidDate(date: Date): boolean {
    return Number.isFinite(date.getTime());
}

function hasTimestampToDate(value: unknown): value is { toDate: () => Date } {
    return typeof (value as { toDate?: unknown } | null)?.toDate === 'function';
}

function hasTimestampFields(value: unknown): value is { seconds: number; nanoseconds?: number } {
    return typeof (value as { seconds?: unknown } | null)?.seconds === 'number';
}

function toDate(value: unknown): Date | null {
    if (value instanceof Date && Number.isFinite(value.getTime())) {
        return value;
    }

    if (hasTimestampToDate(value)) {
        const date = value.toDate();

        return isValidDate(date) ? date : null;
    }

    if (hasTimestampFields(value)) {
        const seconds = value.seconds;
        const nanoseconds = typeof value.nanoseconds === 'number' ? value.nanoseconds : 0;
        const date = new Date((seconds * 1000) + Math.trunc(nanoseconds / 1_000_000));

        return isValidDate(date) ? date : null;
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
        return new Date(value);
    }

    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = new Date(value);

        return Number.isFinite(parsed.getTime()) ? parsed : null;
    }

    return null;
}

function toTimestampMs(value: unknown): number | null {
    const date = toDate(value);

    return date ? date.getTime() : null;
}

function getRouteSourceRevisionInput(
    existingRouteDocument: FirestoreRouteJSON | null,
    queueItem: RouteSyncQueueItemInterface,
): {
    sourceProviderRouteId: string;
    sourceProviderUserId?: string;
} {
    const sourceSummary = getSourceSummary(existingRouteDocument);

    return {
        sourceProviderRouteId: normalizeNonEmptyString(sourceSummary?.providerRouteId) || queueItem.providerRouteId,
        sourceProviderUserId: normalizeNonEmptyString(sourceSummary?.providerUserId) || undefined,
    };
}

async function requireActiveSuuntoRouteSource(
    userID: string,
    providerUserId: string,
): Promise<{
    context: SuuntoRouteUploadContext;
    lifecycleFence: RouteDeliverySourceLifecycleFence;
}> {
    const sourceLifecycle = await captureCurrentSuuntoRouteDeliverySourceLifecycle(
        admin.firestore(),
        userID,
        providerUserId,
    );

    if (sourceLifecycle.status === 'disconnect_pending') {
        throw new ProviderPendingDisconnectError(
            userID,
            ServiceNames.SuuntoApp,
            'route_sync_source_guard',
        );
    }

    if (sourceLifecycle.status !== 'active' || !sourceLifecycle.fence) {
        throw new HttpsError('unauthenticated', 'Authentication failed. Please re-connect your Suunto account.');
    }

    const context = await createSuuntoRouteUploadContext(userID);

    if (!context.userNames.includes(providerUserId)) {
        throw new HttpsError('unauthenticated', 'The source Suunto account is no longer connected.');
    }

    return {
        context,
        lifecycleFence: sourceLifecycle.fence,
    };
}

async function assertSuuntoRouteSourceAuthorizedInTransaction(params: {
    db: admin.firestore.Firestore;
    transaction: admin.firestore.Transaction;
    userID: string;
    providerUserId: string;
    expectedFence: RouteDeliverySourceLifecycleFence;
}): Promise<void> {
    const sourceLifecycle = await recheckSuuntoRouteDeliverySourceLifecycleInTransaction(
        params.db,
        params.transaction,
        params.userID,
        params.providerUserId,
        params.expectedFence,
    );

    if (sourceLifecycle.status === 'disconnect_pending') {
        throw new ProviderPendingDisconnectError(
            params.userID,
            ServiceNames.SuuntoApp,
            'route_sync_persistence_guard',
        );
    }

    if (sourceLifecycle.status !== 'active') {
        throw new HttpsError('unauthenticated', 'The source Suunto account lifecycle changed during route import.');
    }
}

async function enqueueRouteDeliveryForSavedSuuntoRoute(params: {
    userID: string;
    routeID: string;
    queueItem: RouteSyncQueueItemInterface;
    existingRouteDocument: FirestoreRouteJSON | null;
    fallbackUpdatedAt?: unknown;
}): Promise<void> {
    // Recheck immediately before creating downstream work. The source can be
    // disconnected after this worker imports or reads an unchanged route.
    await currentHistoryExecution()?.beforeRequest();

    const sourceAuthorization = await requireActiveSuuntoRouteSource(
        params.userID,
        params.queueItem.providerUserId,
    );

    try {
        const sourceSummary = getSourceSummary(params.existingRouteDocument);
        const providerInput = getRouteSourceRevisionInput(params.existingRouteDocument, params.queueItem);

        const sourceRevisionKey = buildRouteDeliverySourceRevisionKeyForRouteSource({
            sourceServiceName: params.queueItem.sourceServiceName,
            sourceSummary,
            fallbackProviderRouteId: params.queueItem.providerRouteId,
            fallbackProviderRouteModifiedAt: params.queueItem.providerRouteModifiedAt,
            routeImportedAt: params.existingRouteDocument?.importedAt || params.fallbackUpdatedAt,
            qsDeliveryRevision: params.existingRouteDocument?.qsDeliveryRevision,
            fallbackRouteID: params.routeID,
        });

        await enqueueRouteDeliverySyncJobsForImportedRoute({
            userID: params.userID,
            savedRouteID: params.routeID,
            sourceServiceName: params.queueItem.sourceServiceName,
            sourceProviderRouteId: providerInput.sourceProviderRouteId,
            sourceProviderUserId: providerInput.sourceProviderUserId,
            sourceLifecycleFence: sourceAuthorization.lifecycleFence,
            sourceRevisionKey,
            manual: false,
        });
    } catch (routeDeliverySyncError) {
        if (routeDeliverySyncError instanceof HistoryLifecycleChangedError) throw routeDeliverySyncError;
        logger.error(`[RouteDeliverySync] Failed to enqueue post-import delivery sync for route ${params.routeID} and user ${params.userID}. Route import remains successful.`, routeDeliverySyncError);
    }
}

async function getExistingRouteDocument(
    userID: string,
    routeID: string,
): Promise<FirestoreRouteJSON | null> {
    const routeSnapshot = await admin.firestore().doc(`users/${userID}/routes/${routeID}`).get();

    if (!routeSnapshot.exists) {
        return null;
    }

    return routeSnapshot.data() as FirestoreRouteJSON;
}

function hasMatchingProviderSource(
    existingRouteDocument: FirestoreRouteJSON | null,
    queueItem: RouteSyncQueueItemInterface,
): boolean {
    const sourceSummary = getSourceSummary(existingRouteDocument);

    if (normalizeNonEmptyString(sourceSummary?.sourceServiceName) !== queueItem.sourceServiceName
        || normalizeNonEmptyString(sourceSummary?.providerRouteId) !== queueItem.providerRouteId) {
        return false;
    }

    const currentProviderUserId = normalizeNonEmptyString(sourceSummary?.providerUserId);

    return !currentProviderUserId || currentProviderUserId === queueItem.providerUserId;
}

function shouldSkipUnchangedProviderRoute(
    existingRouteDocument: FirestoreRouteJSON | null,
    queueItem: RouteSyncQueueItemInterface,
): boolean {
    if (!hasMatchingProviderSource(existingRouteDocument, queueItem)) {
        return false;
    }

    const sourceSummary = getSourceSummary(existingRouteDocument);
    const existingModifiedAtMs = toTimestampMs(sourceSummary?.modifiedAt);
    const incomingModifiedAtMs = toTimestampMs(queueItem.providerRouteModifiedAt);

    if (existingModifiedAtMs === null || incomingModifiedAtMs === null || existingModifiedAtMs < incomingModifiedAtMs) {
        return false;
    }

    const incomingProviderRouteName = normalizeNonEmptyString(queueItem.providerRouteName);
    const existingProviderRouteName = normalizeNonEmptyString(sourceSummary?.providerRouteName);

    return !incomingProviderRouteName || incomingProviderRouteName === existingProviderRouteName;
}

function getExistingOriginalRouteFile(
    existingRouteDocument: FirestoreRouteJSON | null,
): { path: string; bucket?: string } | null {
    const candidates = Array.isArray(existingRouteDocument?.originalFiles)
        && existingRouteDocument.originalFiles.length > 0
        ? existingRouteDocument.originalFiles
        : [existingRouteDocument?.originalFile];

    const originalFile = candidates.find(file => normalizeNonEmptyString(file?.path));
    const path = normalizeNonEmptyString(originalFile?.path);

    if (!path) {
        return null;
    }

    const bucket = normalizeNonEmptyString(originalFile?.bucket);

    return {
        path,
        ...(bucket ? { bucket } : {}),
    };
}

async function hasUnchangedStoredProviderRoute(params: {
    userID: string;
    routeID: string;
    existingRouteDocument: FirestoreRouteJSON | null;
    queueItem: RouteSyncQueueItemInterface;
    incomingContent: Buffer;
}): Promise<boolean> {
    if (!hasMatchingProviderSource(params.existingRouteDocument, params.queueItem)) {
        return false;
    }

    const incomingProviderRouteName = normalizeNonEmptyString(params.queueItem.providerRouteName);

    const existingProviderRouteName = normalizeNonEmptyString(
        getSourceSummary(params.existingRouteDocument)?.providerRouteName,
    );

    if (incomingProviderRouteName && incomingProviderRouteName !== existingProviderRouteName) {
        return false;
    }

    const originalFile = getExistingOriginalRouteFile(params.existingRouteDocument);
    const expectedPathPrefix = `users/${params.userID}/routes/${params.routeID}/`;

    if (!originalFile || !originalFile.path.startsWith(expectedPathPrefix)) {
        return false;
    }

    try {
        const bucket = originalFile.bucket
            ? admin.storage().bucket(originalFile.bucket)
            : admin.storage().bucket();

        const [storedContent] = await bucket.file(originalFile.path).download();

        return hasSameSuuntoRouteContent(storedContent, params.incomingContent);
    } catch (error) {
        if (getStatusCode(error) === 404) {
            // A missing legacy original cannot prove equality. Continue with
            // the normal guarded replacement so the route can self-repair.
            return false;
        }

        throw error;
    }
}

function resolveImportedAt(
    existingRouteDocument: FirestoreRouteJSON | null,
    fallbackImportedAt: Date,
): Date {
    const sourceSummary = getSourceSummary(existingRouteDocument);

    return toDate(sourceSummary?.importedAt)
        || toDate(existingRouteDocument?.importedAt)
        || fallbackImportedAt;
}

function isProviderAuthRequiredError(error: unknown): boolean {
    const code = `${(error as { code?: unknown } | null)?.code || ''}`.trim().toLowerCase();

    return code === 'unauthenticated'
        || code === 'permission-denied'
        || code === 'functions/unauthenticated'
        || code === 'functions/permission-denied';
}

function isTokenUseSkippedForPendingDisconnectError(error: unknown): boolean {
    return error instanceof Error && error.name === 'TokenUseSkippedForPendingDisconnectError';
}

export async function processRouteSyncQueueItem(
    queueItem: RouteSyncQueueItemInterface,
): Promise<QueueResult> {
    return withHistoryQueueExecution(queueItem, () => processHistoryGuardedRouteSyncQueueItem(queueItem));
}

async function processHistoryGuardedRouteSyncQueueItem(queueItem: RouteSyncQueueItemInterface): Promise<QueueResult> {
    if (queueItem.sourceServiceName !== ServiceNames.SuuntoApp) {
        return moveToDeadLetterQueue(queueItem, new Error(`Route sync source ${queueItem.sourceServiceName} is not supported.`), undefined, 'UNSUPPORTED_ROUTE_SYNC_SOURCE');
    }

    const userID = `${queueItem.firebaseUserID || ''}`.trim();

    if (!userID) {
        return moveToDeadLetterQueue(queueItem, new Error('Route sync queue item is missing firebaseUserID.'), undefined, 'MISSING_FIREBASE_UID');
    }

    try {
        const sourceAuthorization = await requireActiveSuuntoRouteSource(userID, queueItem.providerUserId);
        const routeID = await buildSourceRouteID(queueItem.sourceServiceName, queueItem.providerRouteId);
        const existingRouteDocument = await getExistingRouteDocument(userID, routeID);

        if (!(await isWebhookRouteCurrentlyListed({
            userID,
            context: sourceAuthorization.context,
            queueItem,
        }))) {
            return markQueueItemSkipped(queueItem, undefined, 'provider_route_not_listed', {
                resultStatus: 'skipped',
                sourceRouteModifiedAt: queueItem.providerRouteModifiedAt || null,
                ...(existingRouteDocument ? { resultRouteId: routeID } : {}),
            });
        }

        if (shouldSkipUnchangedProviderRoute(existingRouteDocument, queueItem)) {
            await enqueueRouteDeliveryForSavedSuuntoRoute({
                userID,
                routeID,
                queueItem,
                existingRouteDocument,
            });

            return markQueueItemSkipped(queueItem, undefined, 'provider_route_up_to_date', {
                resultRouteId: routeID,
                resultStatus: 'skipped',
                sourceRouteModifiedAt: queueItem.providerRouteModifiedAt || null,
            });
        }

        const gpxContent = await exportSuuntoRouteAsGPX(userID, queueItem.providerRouteId, {
            context: sourceAuthorization.context,
            providerUserId: queueItem.providerUserId,
        });

        const routeFile = await parseSuuntoRouteGPX(queueItem, gpxContent);

        routeFile.setID(routeID);
        assignRouteSegmentIDs(routeFile, routeID);

        const importedAt = new Date();
        const originalContent = Buffer.from(gpxContent, 'utf8');

        const originalFile: OriginalRouteFile = {
            data: originalContent,
            extension: 'gpx',
            startDate: routeFile.createdAt || new Date(queueItem.providerRouteCreatedAt || Date.now()),
            originalFilename: buildProviderOriginalFilename(queueItem),
        };

        if (await hasUnchangedStoredProviderRoute({
            userID,
            routeID,
            existingRouteDocument,
            queueItem,
            incomingContent: originalContent,
        })) {
            await enqueueRouteDeliveryForSavedSuuntoRoute({
                userID,
                routeID,
                queueItem,
                existingRouteDocument,
            });

            return markQueueItemSkipped(queueItem, undefined, 'provider_route_content_unchanged', {
                resultRouteId: routeID,
                resultStatus: 'skipped',
                sourceRouteModifiedAt: queueItem.providerRouteModifiedAt || null,
            });
        }

        const sourceMetadata = buildServiceRouteSourceMetadata({
            sourceServiceName: queueItem.sourceServiceName,
            providerUserId: queueItem.providerUserId,
            providerRouteId: queueItem.providerRouteId,
            providerRouteName: queueItem.providerRouteName || routeFile.name || null,
            originalFilename: originalFile.originalFilename,
            importedAt: resolveImportedAt(existingRouteDocument, importedAt),
            modifiedAt: queueItem.providerRouteModifiedAt ? new Date(queueItem.providerRouteModifiedAt) : null,
        });

        await upsertSyncedRoute({
            userID,
            routeID,
            routeFile,
            sourceMetadata,
            originalFile,
            assertSourceAuthorizedInTransaction: (db, transaction) => (
                assertSuuntoRouteSourceAuthorizedInTransaction({
                    db,
                    transaction,
                    userID,
                    providerUserId: queueItem.providerUserId,
                    expectedFence: sourceAuthorization.lifecycleFence,
                })
            ),
        });

        await enqueueRouteDeliveryForSavedSuuntoRoute({
            userID,
            routeID,
            queueItem,
            // SAFETY: the prior saved document is supplemented with the just-persisted source and current edit revision.
            existingRouteDocument: {
                ...(existingRouteDocument || {}),
                qsDeliveryRevision: (await getExistingRouteDocument(userID, routeID))?.qsDeliveryRevision,
                sourceSummary: toRouteSourceSummary(sourceMetadata),
            } as FirestoreRouteJSON,
            fallbackUpdatedAt: importedAt,
        });

        return updateToProcessed(queueItem, undefined, {
            resultRouteId: routeID,
            resultStatus: 'success',
            sourceRouteModifiedAt: queueItem.providerRouteModifiedAt || null,
        });
    } catch (error) {
        if (error instanceof HistoryLifecycleChangedError) throw error;

        if (error instanceof SyncedRouteLimitExceededError) {
            return markQueueItemSkipped(queueItem, undefined, 'route_limit_exceeded', {
                resultStatus: 'skipped',
                routeLimit: error.uploadLimit,
                routeCount: error.currentRouteCount,
            });
        }

        if (error instanceof SyncedRouteSkippedForDeletedUserError) {
            return markQueueItemSkipped(queueItem, undefined, QUEUE_SKIPPED_REASONS.UserDeletedOrDeleting, {
                resultStatus: 'skipped',
            });
        }

        if (error instanceof SyncedRouteProAccessRequiredError) {
            return markQueueItemSkipped(queueItem, undefined, 'route_sync_pro_required', {
                resultStatus: 'skipped',
            });
        }

        if (isUserDeletionGuardReadError(error)) {
            return increaseRetryCountForQueueItem(queueItem, error, 1);
        }

        if (isTokenUseSkippedForPendingDisconnectError(error)) {
            return deferQueueItemForPendingDisconnect(queueItem, undefined, {
                deferredServiceName: queueItem.sourceServiceName,
            }, {
                userID,
                serviceName: queueItem.sourceServiceName,
            });
        }

        if (isProviderAuthRequiredError(error)) {
            return markQueueItemSkipped(queueItem, undefined, 'provider_auth_required', {
                resultStatus: 'skipped',
            });
        }

        if (error instanceof RouteProcessingHttpStatusError) {
            return moveToDeadLetterQueue(queueItem, error, undefined, 'ROUTE_PARSE_FAILED');
        }

        if (getStatusCode(error) === 404) {
            return markQueueItemSkipped(queueItem, undefined, 'provider_route_not_found', {
                resultStatus: 'skipped',
            });
        }

        if (error instanceof Error) {
            return increaseRetryCountForQueueItem(queueItem, error, 1);
        }

        return increaseRetryCountForQueueItem(queueItem, new Error('Unknown route sync failure'), 1);
    }
}
