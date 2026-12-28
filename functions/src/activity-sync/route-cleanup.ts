import { ServiceNames } from '@sports-alliance/sports-lib';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { ACTIVITY_SYNC_ROUTES, ActivitySyncRouteId } from '../../../shared/activity-sync-routes';
import {
  ROUTE_DELIVERY_SYNC_ROUTES,
  RouteDeliverySyncRouteId,
} from '../../../shared/route-delivery-sync-routes';
import {
  isServiceUnavailableForSyncConnection,
  SERVICE_CONNECTION_STATES,
  type ServiceConnectionMetaFields,
} from '../../../shared/service-connection';
import {
  getUserDeletionGuardStateInTransaction,
  UserDeletionGuardReadError,
} from '../shared/user-deletion-guard';
import { getServiceTokenRootDocumentRef } from '../service-token-store';
import {
  doesRootMatchServiceDisconnectLifecycleGuard,
  type ServiceDisconnectLifecycleGuard,
} from '../service-disconnect-pending-state';

interface ActivitySyncRouteCleanupOptions {
  trackPendingDisconnectRestore?: boolean;
  /** Ignore a stale disable after a newer connection transition wins. */
  expectedConnectionStateGeneration?: string;
  requiredConnectionState?: ServiceConnectionMetaFields['connectionState'];
  /** Ignore a delayed token-root deletion after the provider has reconnected. */
  requireServiceTokenRootMissing?: boolean;
}

interface ActivitySyncRouteRestoreOptions {
  /** Reconnect release must not re-enable routes after a concurrent disconnect. */
  requireServiceConnected?: boolean;
  /** Ignore a stale restore after a newer connection transition wins. */
  expectedConnectionStateGeneration?: string;
  /** Clear the durable repair marker atomically with the settings update. */
  clearRouteRestoreMarker?: boolean;
  /** Bind every restore phase to the same provider-token lifecycle episode. */
  expectedDisconnectLifecycleGuard?: ServiceDisconnectLifecycleGuard;
}

export interface DisabledServiceSyncSettingsUpdate {
  activitySyncRoutes?: Partial<Record<ActivitySyncRouteId, { enabled: false }>>;
  routeDeliverySyncRoutes?: Partial<Record<RouteDeliverySyncRouteId, { enabled: false }>>;
}

type ServiceSyncRouteKind = 'activity' | 'routeDelivery';

interface ServiceSyncRouteDescriptor {
  id: string;
  sourceServiceName: ServiceNames;
  destinationServiceName: ServiceNames;
  kind: ServiceSyncRouteKind;
}

/**
 * Activity and route-delivery routes intentionally share some route IDs. Keep
 * their reconnect restore state separate so restoring one never enables the
 * other.
 */
function getPendingDisconnectRouteRestoreMarkerKey(route: ServiceSyncRouteDescriptor): string {
  return `${route.kind}:${route.id}`;
}

function isRouteIdSharedAcrossSyncKinds(routeId: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(ACTIVITY_SYNC_ROUTES, routeId)
    && Object.prototype.hasOwnProperty.call(ROUTE_DELIVERY_SYNC_ROUTES, routeId)
  );
}

function normalizeServiceName(value: unknown): string {
  return `${value || ''}`.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function getAffectedActivityRouteIds(serviceName: ServiceNames): ActivitySyncRouteId[] {
  const normalizedServiceName = normalizeServiceName(serviceName);

  return Object.values(ACTIVITY_SYNC_ROUTES)
    .filter((route) => (
      normalizeServiceName(route.sourceServiceName) === normalizedServiceName ||
      normalizeServiceName(route.destinationServiceName) === normalizedServiceName
    ))
    .map((route) => route.id);
}

function getAffectedRouteDeliveryRouteIds(serviceName: ServiceNames): RouteDeliverySyncRouteId[] {
  const normalizedServiceName = normalizeServiceName(serviceName);

  return Object.values(ROUTE_DELIVERY_SYNC_ROUTES)
    .filter((route) => (
      normalizeServiceName(route.sourceServiceName) === normalizedServiceName ||
      normalizeServiceName(route.destinationServiceName) === normalizedServiceName
    ))
    .map((route) => route.id);
}

/** Builds the canonical settings patch for every sync route involving a service. */
export function getDisabledServiceSyncSettingsUpdate(
  serviceName: ServiceNames,
): DisabledServiceSyncSettingsUpdate {
  const activitySyncRoutes: Partial<Record<ActivitySyncRouteId, { enabled: false }>> = {};

  for (const routeId of getAffectedActivityRouteIds(serviceName)) {
    activitySyncRoutes[routeId] = { enabled: false };
  }

  const routeDeliverySyncRoutes: Partial<Record<RouteDeliverySyncRouteId, { enabled: false }>> = {};

  for (const routeId of getAffectedRouteDeliveryRouteIds(serviceName)) {
    routeDeliverySyncRoutes[routeId] = { enabled: false };
  }

  return {
    ...(Object.keys(activitySyncRoutes).length > 0 ? { activitySyncRoutes } : {}),
    ...(Object.keys(routeDeliverySyncRoutes).length > 0 ? { routeDeliverySyncRoutes } : {}),
  };
}

/** Explicit user disconnect must also discard any earlier automatic restore intent. */
export function getExplicitDisconnectSettingsUpdate(serviceName: ServiceNames): Record<string, unknown> {
  const markers: Record<string, unknown> = {};
  const affected = getAffectedServiceSyncRoutes(serviceName);

  for (const route of affected) {
    markers[getPendingDisconnectRouteRestoreMarkerKey(route)] = FieldValue.delete();
    markers[route.id] = FieldValue.delete();
  }

  for (const provider of [ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI]) {
    markers[provider] = Object.fromEntries(affected.map(route => [route.id, FieldValue.delete()]));
  }

  return { serviceSyncSettings: {
    ...getDisabledServiceSyncSettingsUpdate(serviceName),
    pendingDisconnectRouteRestore: markers,
  } };
}

function getAffectedServiceSyncRoutes(serviceName: ServiceNames): ServiceSyncRouteDescriptor[] {
  const activityRoutes = getAffectedActivityRouteIds(serviceName).map((routeId): ServiceSyncRouteDescriptor => ({
    id: routeId,
    sourceServiceName: ACTIVITY_SYNC_ROUTES[routeId].sourceServiceName,
    destinationServiceName: ACTIVITY_SYNC_ROUTES[routeId].destinationServiceName,
    kind: 'activity',
  }));

  const routeDeliveryRoutes = getAffectedRouteDeliveryRouteIds(serviceName).map((routeId): ServiceSyncRouteDescriptor => ({
    id: routeId,
    sourceServiceName: ROUTE_DELIVERY_SYNC_ROUTES[routeId].sourceServiceName,
    destinationServiceName: ROUTE_DELIVERY_SYNC_ROUTES[routeId].destinationServiceName,
    kind: 'routeDelivery',
  }));

  return [
    ...activityRoutes,
    ...routeDeliveryRoutes,
  ];
}

function getUserServiceMetaRef(
  db: FirebaseFirestore.Firestore,
  userID: string,
  serviceName: ServiceNames,
): FirebaseFirestore.DocumentReference {
  return db.collection('users').doc(userID).collection('meta').doc(`${serviceName}`);
}

async function isServiceAvailableForPendingRouteRestore(
  db: FirebaseFirestore.Firestore,
  transaction: FirebaseFirestore.Transaction,
  userID: string,
  serviceName: ServiceNames,
  serviceUnavailableCache: Map<string, boolean>,
): Promise<boolean> {
  const serviceKey = `${serviceName}`;
  const cachedUnavailable = serviceUnavailableCache.get(serviceKey);

  if (cachedUnavailable !== undefined) {
    return !cachedUnavailable;
  }

  const metaSnapshot = await transaction.get(getUserServiceMetaRef(db, userID, serviceName));
  const metaData = asRecord(metaSnapshot.data()) as unknown as ServiceConnectionMetaFields;
  const unavailable = isServiceUnavailableForSyncConnection(metaData);
  serviceUnavailableCache.set(serviceKey, unavailable);

  return !unavailable;
}

async function isRouteAvailableForPendingRestore(
  db: FirebaseFirestore.Firestore,
  transaction: FirebaseFirestore.Transaction,
  userID: string,
  route: ServiceSyncRouteDescriptor,
  serviceUnavailableCache: Map<string, boolean>,
): Promise<boolean> {
  const [sourceAvailable, destinationAvailable] = await Promise.all([
    isServiceAvailableForPendingRouteRestore(db, transaction, userID, route.sourceServiceName, serviceUnavailableCache),
    isServiceAvailableForPendingRouteRestore(db, transaction, userID, route.destinationServiceName, serviceUnavailableCache),
  ]);

  return sourceAvailable && destinationAvailable;
}

export async function disableActivitySyncRoutesForDisconnectedService(
  userID: string,
  disconnectedServiceName: ServiceNames,
  options: ActivitySyncRouteCleanupOptions = {},
): Promise<void> {
  if (Object.keys(getDisabledServiceSyncSettingsUpdate(disconnectedServiceName)).length === 0) {
    return;
  }

  const db = admin.firestore();
  const settingsRef = db.collection('users').doc(userID).collection('config').doc('settings');
  await db.runTransaction(async (transaction) => {
    // Firestore can rerun this callback. Keep the mutable patch attempt-local so
    // restore markers derived from an aborted snapshot cannot leak into a retry.
    const serviceSyncSettings: Record<string, unknown> = {
      ...getDisabledServiceSyncSettingsUpdate(disconnectedServiceName),
    };

    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, userID);
    } catch (error) {
      throw new UserDeletionGuardReadError(userID, `activity_sync_route_cleanup:${disconnectedServiceName}`, error);
    }

    if (deletionGuard.shouldSkip) {
      const log = deletionGuard.deletionInProgress ? logger.info : logger.warn;
      log(
        `[ActivitySyncRouteCleanup] Skipping route disable for ${disconnectedServiceName} user ${userID} because the user is missing or deletion is in progress.`,
      );

      return;
    }

    if (options.requireServiceTokenRootMissing) {
      const tokenRootSnapshot = await transaction.get(
        getServiceTokenRootDocumentRef(userID, disconnectedServiceName),
      );

      if (tokenRootSnapshot.exists) {
        return;
      }
    }

    if (options.expectedConnectionStateGeneration || options.requiredConnectionState) {
      const serviceMetaSnapshot = await transaction.get(
        getUserServiceMetaRef(db, userID, disconnectedServiceName),
      );

      const serviceMeta = asRecord(serviceMetaSnapshot.data());

      if (
        (options.expectedConnectionStateGeneration
          && serviceMeta.connectionStateGeneration !== options.expectedConnectionStateGeneration)
        || (options.requiredConnectionState
          && serviceMeta.connectionState !== options.requiredConnectionState)
      ) {
        return;
      }
    }

    if (options.trackPendingDisconnectRestore) {
      const settingsSnapshot = await transaction.get(settingsRef);
      const settingsData = asRecord(settingsSnapshot.data());
      const existingServiceSyncSettings = asRecord(settingsData.serviceSyncSettings);
      const existingRouteSettings = asRecord(existingServiceSyncSettings.activitySyncRoutes);
      const existingRouteDeliverySettings = asRecord(existingServiceSyncSettings.routeDeliverySyncRoutes);
      const existingRestoreSettings = asRecord(existingServiceSyncSettings.pendingDisconnectRouteRestore);
      const serviceRestoreKey = `${disconnectedServiceName}`;
      const existingServiceRestoreSettings = asRecord(existingRestoreSettings[serviceRestoreKey]);
      const routeRestoreUpdates: Record<string, true> = {};

      for (const route of getAffectedServiceSyncRoutes(disconnectedServiceName)) {
        const markerKey = getPendingDisconnectRouteRestoreMarkerKey(route);

        const routeSetting = asRecord(
          route.kind === 'activity'
            ? existingRouteSettings[route.id]
            : existingRouteDeliverySettings[route.id],
        );

        if (
          routeSetting.enabled === true ||
          existingRestoreSettings[markerKey] === true ||
          (
            !isRouteIdSharedAcrossSyncKinds(route.id)
            && (
              existingRestoreSettings[route.id] === true ||
              existingServiceRestoreSettings[route.id] === true
            )
          )
        ) {
          routeRestoreUpdates[markerKey] = true;
        }
      }

      if (Object.keys(routeRestoreUpdates).length > 0) {
        serviceSyncSettings.pendingDisconnectRouteRestore = routeRestoreUpdates;
      }
    }

    transaction.set(settingsRef, {
      serviceSyncSettings,
    }, { merge: true });
  });
}

export async function restoreActivitySyncRoutesForPendingDisconnectClear(
  userID: string,
  serviceName: ServiceNames,
  options: ActivitySyncRouteRestoreOptions = {},
): Promise<void> {
  const affectedRoutes = getAffectedServiceSyncRoutes(serviceName);

  if (affectedRoutes.length === 0 && !options.clearRouteRestoreMarker) {
    return;
  }

  const db = admin.firestore();
  const settingsRef = db.collection('users').doc(userID).collection('config').doc('settings');
  await db.runTransaction(async (transaction) => {
    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, userID);
    } catch (error) {
      throw new UserDeletionGuardReadError(userID, `activity_sync_route_restore:${serviceName}`, error);
    }

    if (deletionGuard.shouldSkip) {
      const log = deletionGuard.deletionInProgress ? logger.info : logger.warn;
      log(
        `[ActivitySyncRouteCleanup] Skipping route restore for ${serviceName} user ${userID} because the user is missing or deletion is in progress.`,
      );

      return;
    }

    const serviceMetaRef = getUserServiceMetaRef(db, userID, serviceName);

    if (options.expectedDisconnectLifecycleGuard) {
      const tokenRootSnapshot = await transaction.get(
        getServiceTokenRootDocumentRef(userID, serviceName),
      );

      if (!doesRootMatchServiceDisconnectLifecycleGuard(
        tokenRootSnapshot.exists
          ? tokenRootSnapshot.data() as Record<string, unknown>
          : null,
        options.expectedDisconnectLifecycleGuard,
      )) {
        return;
      }
    }

    if (options.requireServiceConnected || options.expectedConnectionStateGeneration) {
      const serviceMetaSnapshot = await transaction.get(serviceMetaRef);
      const serviceMeta = asRecord(serviceMetaSnapshot.data());

      if (
        (options.requireServiceConnected
          && serviceMeta.connectionState !== SERVICE_CONNECTION_STATES.Connected)
        || (options.expectedConnectionStateGeneration
          && serviceMeta.connectionStateGeneration !== options.expectedConnectionStateGeneration)
      ) {
        return;
      }
    }

    const settingsSnapshot = await transaction.get(settingsRef);
    const settingsData = asRecord(settingsSnapshot.data());
    const serviceSyncSettings = asRecord(settingsData.serviceSyncSettings);
    const restoreSettings = asRecord(serviceSyncSettings.pendingDisconnectRouteRestore);
    const serviceRestoreKey = `${serviceName}`;
    const serviceRestoreSettings = asRecord(restoreSettings[serviceRestoreKey]);
    const routeUpdates: Partial<Record<ActivitySyncRouteId, { enabled: boolean }>> = {};
    const routeDeliveryUpdates: Partial<Record<RouteDeliverySyncRouteId, { enabled: boolean }>> = {};
    const restoreMarkerUpdates: Record<string, unknown> = {};
    const legacyServiceRestoreMarkerUpdates: Record<string, unknown> = {};
    const serviceUnavailableCache = new Map<string, boolean>();

    for (const route of affectedRoutes) {
      const markerKey = getPendingDisconnectRouteRestoreMarkerKey(route);
      const hasCurrentMarker = restoreSettings[markerKey] === true;
      const hasLegacyFlatMarker = restoreSettings[route.id] === true;
      const hasLegacyServiceMarker = serviceRestoreSettings[route.id] === true;
      const canSafelyMigrateLegacyMarker = !isRouteIdSharedAcrossSyncKinds(route.id);

      const hasRestoreMarker = hasCurrentMarker || (
        canSafelyMigrateLegacyMarker && (hasLegacyFlatMarker || hasLegacyServiceMarker)
      );

      // Flat legacy markers cannot say which setting kind was originally
      // enabled when a route ID is shared. Drop that ambiguous state rather
      // than re-enabling a user-disabled delivery type.
      if (!canSafelyMigrateLegacyMarker) {
        if (hasLegacyFlatMarker) {
          restoreMarkerUpdates[route.id] = FieldValue.delete();
        }

        if (hasLegacyServiceMarker) {
          legacyServiceRestoreMarkerUpdates[route.id] = FieldValue.delete();
        }
      }

      if (!hasRestoreMarker) {
        continue;
      }

      if (await isRouteAvailableForPendingRestore(db, transaction, userID, route, serviceUnavailableCache)) {
        if (route.kind === 'activity') {
          routeUpdates[route.id as ActivitySyncRouteId] = { enabled: true };
        } else {
          routeDeliveryUpdates[route.id as RouteDeliverySyncRouteId] = { enabled: true };
        }

        if (hasCurrentMarker) {
          restoreMarkerUpdates[markerKey] = FieldValue.delete();
        }

        if (hasLegacyFlatMarker) {
          restoreMarkerUpdates[route.id] = FieldValue.delete();
        }

        if (hasLegacyServiceMarker) {
          legacyServiceRestoreMarkerUpdates[route.id] = FieldValue.delete();
        }
      }
    }

    if (Object.keys(legacyServiceRestoreMarkerUpdates).length > 0) {
      restoreMarkerUpdates[serviceRestoreKey] = legacyServiceRestoreMarkerUpdates;
    }

    const hasSettingsUpdate = (
      Object.keys(routeUpdates).length === 0 &&
      Object.keys(routeDeliveryUpdates).length === 0 &&
      Object.keys(restoreMarkerUpdates).length === 0
    ) === false;

    if (!hasSettingsUpdate && !options.clearRouteRestoreMarker) {
      return;
    }

    if (hasSettingsUpdate) {
      const nextServiceSyncSettings: Record<string, unknown> = {
        pendingDisconnectRouteRestore: restoreMarkerUpdates,
      };

      if (Object.keys(routeUpdates).length > 0) {
        nextServiceSyncSettings.activitySyncRoutes = routeUpdates;
      }

      if (Object.keys(routeDeliveryUpdates).length > 0) {
        nextServiceSyncSettings.routeDeliverySyncRoutes = routeDeliveryUpdates;
      }

      transaction.set(settingsRef, {
        serviceSyncSettings: nextServiceSyncSettings,
      }, { merge: true });
    }

    if (options.clearRouteRestoreMarker) {
      transaction.set(serviceMetaRef, {
        routeRestorePending: FieldValue.delete(),
        routeRestoreParkingClosed: FieldValue.delete(),
        routeRestoreConnectionGeneration: FieldValue.delete(),
        routeRestoreLastAttemptAt: FieldValue.delete(),
        routeRestoreAttemptCount: FieldValue.delete(),
      }, { merge: true });
    }
  });
}
