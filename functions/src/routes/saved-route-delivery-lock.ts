import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME } from '../route-delivery-sync/constants';
import { PROVIDER_OPERATION_IN_FLIGHT_LEASE_MS, PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER, ProviderOperationStillInFlightError } from '../queue-utils';
import { RouteSendItemError, RouteSendSkippedForDeletedUserError } from './route-send-core';

const UPDATABLE_DESTINATIONS = new Set([ServiceNames.GarminAPI, ServiceNames.WahooAPI, ServiceNames.COROSAPI]);

// The manual callable can run for 60 minutes; account for its maximum lifetime.
const MANUAL_LEASE_MS = 65 * 60 * 1000;

export async function withSavedRouteDeliveryLock<T>(params: {
    userID: string;
    routeID: string;
    destination: ServiceNames;
    queueItemID?: string;
}, operation: () => Promise<T>): Promise<T> {
    if (!UPDATABLE_DESTINATIONS.has(params.destination)) return operation();

    const db = admin.firestore();
    const routeRef = db.doc(`users/${params.userID}/routes/${params.routeID}`);
    const lockRef = routeRef.collection('deliveryLocks').doc(params.destination);
    const owner = randomUUID();

    await db.runTransaction(async transaction => {
        const guard = await getUserDeletionGuardStateInTransaction(db, transaction, params.userID);
        const [route, lock] = await Promise.all([transaction.get(routeRef), transaction.get(lockRef)]);

        if (guard.shouldSkip) throw new RouteSendSkippedForDeletedUserError(params.userID, 'saved_route_delivery_lock');

        if (!route.exists) throw new RouteSendItemError('NOT_FOUND', 'The saved route no longer exists.');

        const existingOwner = lock.get('owner');
        const startedAt = Number(lock.get('startedAt') || 0);
        const expiresAt = Number(lock.get('expiresAt') || 0);
        const previousQueueID = z.string().min(1).safeParse(lock.get('queueItemID'));
        const now = Date.now();

        if (existingOwner && expiresAt > now) throw new ProviderOperationStillInFlightError(params.queueItemID || params.routeID, startedAt);

        // A crashed queue worker must reconcile its own accepted or unresolved
        // operation before another revision can start against the same remote route.
        if (previousQueueID.success && previousQueueID.data !== params.queueItemID) {
            const previousQueue = await transaction.get(db.collection(ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME).doc(previousQueueID.data));

            // The previous worker may have released its lease after an acceptance
            // receipt write failed. The durable queue claim still owns that provider operation.
            const previousProviderOperationPending = previousQueue.get('dispatchedToCloudTask') === PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER
                || Number(previousQueue.get('destinationDeliveryAcceptedAt') || 0) > 0
                || !!previousQueue.get('destinationProviderRouteId');

            if (previousQueue.exists && (previousQueue.get('resultStatus') === 'manual_reconciliation_required'
                || ((existingOwner || previousProviderOperationPending) && previousQueue.get('processed') !== true))) {
                throw new ProviderOperationStillInFlightError(params.queueItemID || params.routeID, startedAt);
            }
        }

        transaction.set(lockRef, {
            owner,
            startedAt: now,
            expiresAt: now + (params.queueItemID ? PROVIDER_OPERATION_IN_FLIGHT_LEASE_MS : MANUAL_LEASE_MS),
            queueItemID: params.queueItemID || null,
        });

    });

    try {
        return await operation();
    } finally {
        await db.runTransaction(async transaction => {
            const guard = await getUserDeletionGuardStateInTransaction(db, transaction, params.userID);
            const [route, lock] = await Promise.all([transaction.get(routeRef), transaction.get(lockRef)]);

            if (guard.shouldSkip || !route.exists || lock.get('owner') !== owner) return;

            // This fixed metadata leaf has no descendants. Clearing the lease in
            // place cannot recreate a deleted route or release another owner.
            transaction.update(lockRef, { owner: null, expiresAt: 0 });
        }).catch(() => {
            logger.warn('[RouteDelivery] Could not release saved route send lease; the bounded lease will expire.');
        });
    }
}
