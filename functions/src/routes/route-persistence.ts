import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';

import {
  FirestoreRouteJSON,
  OriginalRouteFileMetaData,
} from '../../../shared/app-route.interface';
import {
  getRouteDeliveryMetadataDocId,
  RouteDeliverySummary,
  ROUTE_SOURCE_METADATA_DOC_ID,
  ROUTE_SOURCE_TYPES,
  RouteDeliveryMetadata,
  RouteSourceMetadata,
  RouteSourceSummary,
} from '../../../shared/route-provenance';
import {
  getUserDeletionGuardStateInTransaction,
  UserDeletionGuardReadError,
} from '../shared/user-deletion-guard';
import { isRoutePreviewReady } from '../shared/route-preview-ready';
import { buildRouteDeliverySourceRevisionKeyForRouteSource } from '../route-delivery-sync/revision';

export const ROUTE_SERVER_OWNED_FIELDS = [
  'id',
  'userID',
  'originalFile',
  'originalFiles',
  'srcFileType',
  'sourceFileType',
  'creator',
  'createdAt',
  'importedAt',
  'updatedAt',
  'stats',
  'routes',
  'routeCount',
  'waypointCount',
  'pointCount',
  'activityTypes',
  'streamTypes',
  'bounds',
  'preview',
  'previewReady',
  'sourceSummary',
  'qsDeliveryRevision',
  'syncedDestinationServiceNames',
  'deliverySummaries',
] as const;

interface BuildRouteDocumentForWriteParams {
  routeId: string;
  userID: string;
  parsedPayload: FirestoreRouteJSON;
  existingRouteDocument?: FirestoreRouteJSON | null;
  originalFiles?: OriginalRouteFileMetaData[];
  sourceMetadata?: RouteSourceMetadata | null;
  syncedDestinationServiceNames?: string[];
  preserveImportedAt?: boolean;
}

interface SetRouteDeliveryMetadataParams {
  userID: string;
  routeID: string;
  deliveryMetadata: RouteDeliveryMetadata;
}

function normalizeNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function normalizeRouteSourceSummary(value: unknown): RouteSourceSummary | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const sourceSummary = value as RouteSourceSummary;

  if (!normalizeNonEmptyString(sourceSummary.sourceType)) {
    return null;
  }

  return sourceSummary;
}

export function toRouteSourceMetadata(summary: RouteSourceSummary | null | undefined): RouteSourceMetadata | null {
  if (!summary) {
    return null;
  }

  return {
    sourceType: summary.sourceType,
    sourceServiceName: summary.sourceServiceName || null,
    providerUserId: summary.providerUserId || null,
    providerRouteId: summary.providerRouteId || null,
    providerRouteName: summary.providerRouteName || null,
    originalFilename: summary.originalFilename || null,
    importedAt: summary.importedAt || null,
    modifiedAt: summary.modifiedAt || null,
    updatedAt: new Date(),
  };
}

function getExistingOriginalFiles(routeDocument?: FirestoreRouteJSON | null): OriginalRouteFileMetaData[] {
  if (Array.isArray(routeDocument?.originalFiles) && routeDocument.originalFiles.length > 0) {
    return routeDocument.originalFiles.filter(file => normalizeNonEmptyString(file?.path) !== null);
  }

  return routeDocument?.originalFile && normalizeNonEmptyString(routeDocument.originalFile.path) !== null
    ? [routeDocument.originalFile]
    : [];
}

function resolveCurrentProviderRouteName(routeDocument?: FirestoreRouteJSON | null): string | null {
  return normalizeNonEmptyString(normalizeRouteSourceSummary(routeDocument?.sourceSummary)?.providerRouteName);
}

function resolveNextProviderRouteName(sourceMetadata?: RouteSourceMetadata | null): string | null {
  return normalizeNonEmptyString(sourceMetadata?.providerRouteName);
}

function resolvePersistedRouteName(params: BuildRouteDocumentForWriteParams): string {
  const parsedName = normalizeNonEmptyString(params.parsedPayload.name);
  const existingName = normalizeNonEmptyString(params.existingRouteDocument?.name);
  const currentProviderRouteName = resolveCurrentProviderRouteName(params.existingRouteDocument);
  const nextProviderRouteName = resolveNextProviderRouteName(params.sourceMetadata);

  if (!existingName) {
    return parsedName || 'Untitled route';
  }

  if (!params.existingRouteDocument) {
    return existingName;
  }

  if (params.sourceMetadata?.sourceType !== ROUTE_SOURCE_TYPES.ServiceSync) {
    return existingName || parsedName || 'Untitled route';
  }

  if (currentProviderRouteName && existingName !== currentProviderRouteName) {
    return existingName;
  }

  if (!currentProviderRouteName && !nextProviderRouteName) {
    return existingName;
  }

  return nextProviderRouteName || parsedName || existingName || 'Untitled route';
}

function normalizeSyncedDestinationServiceNames(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return Array.from(new Set(
    value
      .map(item => normalizeNonEmptyString(item))
      .filter((item): item is string => item !== null),
  )).sort();
}

function normalizeRouteDeliverySummary(value: unknown): RouteDeliverySummary | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const serviceName = normalizeNonEmptyString((value as RouteDeliverySummary).serviceName);

  if (!serviceName) {
    return null;
  }

  const providerUserIds = Array.isArray((value as RouteDeliverySummary).providerUserIds)
    ? Array.from(new Set(
      (value as RouteDeliverySummary).providerUserIds
        ?.map(providerUserId => normalizeNonEmptyString(providerUserId))
        .filter((providerUserId): providerUserId is string => providerUserId !== null) || [],
    )).sort()
    : [];

  const latestProviderUserId = normalizeNonEmptyString((value as RouteDeliverySummary).latestProviderUserId);

  return {
    serviceName,
    providerUserIds,
    latestProviderUserId,
    updatedAt: (value as RouteDeliverySummary).updatedAt || null,
  };
}

function normalizeRouteDeliverySummaries(value: unknown): RouteDeliverySummary[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map(summary => normalizeRouteDeliverySummary(summary))
    .filter((summary): summary is RouteDeliverySummary => summary !== null)
    .sort((left, right) => `${left.serviceName}`.localeCompare(`${right.serviceName}`));
}

function mergeRouteDeliverySummaries(
  existingValues: unknown,
  serviceName: string,
  providerUserId?: string | null,
  updatedAt?: unknown,
): RouteDeliverySummary[] {
  const normalizedServiceName = normalizeNonEmptyString(serviceName);

  if (!normalizedServiceName) {
    return normalizeRouteDeliverySummaries(existingValues);
  }

  const existingSummaries = normalizeRouteDeliverySummaries(existingValues);
  const existingSummary = existingSummaries.find(summary => summary.serviceName === normalizedServiceName) || null;
  const normalizedProviderUserId = normalizeNonEmptyString(providerUserId);

  const providerUserIds = Array.from(new Set([
    ...(existingSummary?.providerUserIds || []),
    ...(normalizedProviderUserId ? [normalizedProviderUserId] : []),
  ])).sort();

  const normalizedUpdatedAt = updatedAt instanceof Date || typeof updatedAt === 'number'
    ? updatedAt
    : new Date();

  const nextSummary: RouteDeliverySummary = {
    serviceName: normalizedServiceName,
    providerUserIds,
    latestProviderUserId: normalizedProviderUserId || existingSummary?.latestProviderUserId || null,
    updatedAt: normalizedUpdatedAt,
  };

  return [
    ...existingSummaries.filter(summary => summary.serviceName !== normalizedServiceName),
    nextSummary,
  ].sort((left, right) => `${left.serviceName}`.localeCompare(`${right.serviceName}`));
}

export function getUserOwnedRouteFields(routeDocument?: FirestoreRouteJSON | null): Record<string, unknown> {
  const userOwnedFields: Record<string, unknown> = { ...(routeDocument || {}) };

  for (const field of ROUTE_SERVER_OWNED_FIELDS) {
    delete userOwnedFields[field];
  }

  return userOwnedFields;
}

export function buildManualRouteSourceMetadata(params: {
  routeName?: string | null;
  originalFile?: OriginalRouteFileMetaData | null;
  importedAt?: Date | number | null;
  modifiedAt?: Date | number | null;
}): RouteSourceMetadata {
  return {
    sourceType: ROUTE_SOURCE_TYPES.ManualUpload,
    originalFilename: normalizeNonEmptyString(params.originalFile?.originalFilename),
    providerRouteName: normalizeNonEmptyString(params.routeName),
    importedAt: params.importedAt || null,
    modifiedAt: params.modifiedAt || null,
    updatedAt: new Date(),
  };
}

export function buildServiceRouteSourceMetadata(params: {
  sourceServiceName: string;
  providerUserId?: string | null;
  providerRouteId: string;
  providerRouteName?: string | null;
  originalFilename?: string | null;
  importedAt?: Date | number | null;
  modifiedAt?: Date | number | null;
}): RouteSourceMetadata {
  return {
    sourceType: ROUTE_SOURCE_TYPES.ServiceSync,
    sourceServiceName: params.sourceServiceName,
    providerUserId: normalizeNonEmptyString(params.providerUserId),
    providerRouteId: params.providerRouteId,
    providerRouteName: normalizeNonEmptyString(params.providerRouteName),
    originalFilename: normalizeNonEmptyString(params.originalFilename),
    importedAt: params.importedAt || null,
    modifiedAt: params.modifiedAt || null,
    updatedAt: new Date(),
  };
}

export function toRouteSourceSummary(sourceMetadata: RouteSourceMetadata | null | undefined): RouteSourceSummary | null {
  if (!sourceMetadata) {
    return null;
  }

  return {
    sourceType: sourceMetadata.sourceType,
    sourceServiceName: sourceMetadata.sourceServiceName || null,
    providerUserId: sourceMetadata.providerUserId || null,
    providerRouteId: sourceMetadata.providerRouteId || null,
    providerRouteName: sourceMetadata.providerRouteName || null,
    originalFilename: sourceMetadata.originalFilename || null,
    importedAt: sourceMetadata.importedAt || null,
    modifiedAt: sourceMetadata.modifiedAt || null,
  };
}

export function buildRouteDocumentForWrite(params: BuildRouteDocumentForWriteParams): FirestoreRouteJSON {
  const existingRouteDocument = params.existingRouteDocument || null;

  const resolvedOriginalFiles = params.originalFiles && params.originalFiles.length > 0
    ? params.originalFiles
    : getExistingOriginalFiles(existingRouteDocument);

  const originalFile = resolvedOriginalFiles[0] || null;

  const sourceSummary = params.sourceMetadata
    ? toRouteSourceSummary(params.sourceMetadata)
    : normalizeRouteSourceSummary(existingRouteDocument?.sourceSummary);

  const routeDocument: FirestoreRouteJSON = {
    ...getUserOwnedRouteFields(existingRouteDocument),
    ...params.parsedPayload,
    id: params.routeId,
    userID: params.userID,
    name: resolvePersistedRouteName(params),
    previewReady: isRoutePreviewReady(params.parsedPayload.preview),
    originalFile: originalFile || undefined,
    originalFiles: resolvedOriginalFiles,
    importedAt: params.preserveImportedAt === false
      ? params.parsedPayload.importedAt
      : existingRouteDocument?.importedAt || params.parsedPayload.importedAt,
    updatedAt: new Date(),
    sourceSummary,
    syncedDestinationServiceNames: normalizeSyncedDestinationServiceNames(
      params.syncedDestinationServiceNames ?? existingRouteDocument?.syncedDestinationServiceNames,
    ),
    deliverySummaries: normalizeRouteDeliverySummaries(existingRouteDocument?.deliverySummaries),
  };

  if (existingRouteDocument?.qsDeliveryRevision) routeDocument.qsDeliveryRevision = existingRouteDocument.qsDeliveryRevision;

  return routeDocument;
}

export function getRouteSourceMetadataRef(
  db: admin.firestore.Firestore,
  userID: string,
  routeID: string,
): admin.firestore.DocumentReference {
  return db.doc(`users/${userID}/routes/${routeID}/metaData/${ROUTE_SOURCE_METADATA_DOC_ID}`);
}

export function getRouteDeliveryMetadataRef(
  db: admin.firestore.Firestore,
  userID: string,
  routeID: string,
  serviceName: string,
  providerUserId?: string | null,
): admin.firestore.DocumentReference {
  return db.doc(
    `users/${userID}/routes/${routeID}/metaData/${getRouteDeliveryMetadataDocId(serviceName, providerUserId)}`,
  );
}

export function mergeSyncedDestinationServiceNames(
  existingValues: unknown,
  nextServiceName: string,
): string[] {
  return Array.from(new Set([
    ...normalizeSyncedDestinationServiceNames(existingValues),
    nextServiceName,
  ])).sort();
}

export function isRouteFromSourceService(
  routeDocument: FirestoreRouteJSON | null | undefined,
  serviceName: string,
  providerUserId?: string | null,
): boolean {
  const sourceSummary = normalizeRouteSourceSummary(routeDocument?.sourceSummary);

  if (sourceSummary?.sourceServiceName !== serviceName) {
    return false;
  }

  const normalizedProviderUserId = normalizeNonEmptyString(providerUserId);

  if (!normalizedProviderUserId) {
    return true;
  }

  const currentProviderUserId = normalizeNonEmptyString(sourceSummary?.providerUserId);

  return currentProviderUserId ? currentProviderUserId === normalizedProviderUserId : true;
}

export async function setRouteDeliveryMetadata(
  params: SetRouteDeliveryMetadataParams,
): Promise<boolean> {
  const db = admin.firestore();
  const routeRef = db.collection('users').doc(params.userID).collection('routes').doc(params.routeID);

  const deliveryRef = getRouteDeliveryMetadataRef(
    db,
    params.userID,
    params.routeID,
    params.deliveryMetadata.serviceName,
    params.deliveryMetadata.providerUserId,
  );

  return db.runTransaction(async (transaction) => {
    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, params.userID);
    } catch (error) {
      throw new UserDeletionGuardReadError(params.userID, 'route_delivery_metadata', error);
    }

    if (deletionGuard.shouldSkip) {
      logger.warn('[RouteDelivery] Skipping delivery metadata update because user is missing or deletion is in progress.', {
        userID: params.userID,
        routeID: params.routeID,
        serviceName: params.deliveryMetadata.serviceName,
        providerUserId: params.deliveryMetadata.providerUserId || null,
      });

      return false;
    }

    const routeSnapshot = await transaction.get(routeRef);

    if (!routeSnapshot.exists) {
      return false;
    }

    // SAFETY: this existing owner-scoped document is written by the route persistence path.
    const routeDocument = routeSnapshot.data() as FirestoreRouteJSON;

    if (params.deliveryMetadata.sourceRevisionKey && routeDocument.sourceSummary?.sourceServiceName === ServiceNames.SuuntoApp) {
      const currentRevision = buildRouteDeliverySourceRevisionKeyForRouteSource({
        sourceServiceName: ServiceNames.SuuntoApp,
        sourceSummary: routeDocument.sourceSummary,
        routeImportedAt: routeDocument.importedAt,
        fallbackRouteID: params.routeID,
        qsDeliveryRevision: routeDocument.qsDeliveryRevision,
      });

      if (params.deliveryMetadata.sourceRevisionKey !== currentRevision) {
        const existingDelivery = await transaction.get(deliveryRef);

        if (existingDelivery.get('status') === 'success' && existingDelivery.get('sourceRevisionKey') === currentRevision) return true;
      }
    }

    transaction.set(deliveryRef, {
      ...params.deliveryMetadata,
      updatedAt: new Date(),
    }, { merge: true });

    if (params.deliveryMetadata.status === 'success') {
      const syncedDestinationServiceNames = mergeSyncedDestinationServiceNames(
        routeDocument.syncedDestinationServiceNames,
        `${params.deliveryMetadata.serviceName}`,
      );

      const deliverySummaries = mergeRouteDeliverySummaries(
        routeDocument.deliverySummaries,
        `${params.deliveryMetadata.serviceName}`,
        params.deliveryMetadata.providerUserId,
        params.deliveryMetadata.updatedAt || new Date(),
      );

      transaction.set(routeRef, {
        syncedDestinationServiceNames,
        deliverySummaries,
        updatedAt: new Date(),
      }, { merge: true });
    }

    return true;
  });
}
