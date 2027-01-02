import * as admin from 'firebase-admin';
import { onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import type { FirestoreRouteJSON } from '../../../shared/app-route.interface';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { observeRouteDispatch } from '../routes/monitoring';
import { enqueueRouteDeliverySyncJobsForImportedRoute } from './enqueue-imported-route';
import { captureCurrentSuuntoRouteDeliverySourceLifecycle } from './source-lifecycle';
import {
    buildRouteDeliverySourceRevisionKeyForRouteSource,
    getRouteDeliveryNameDigest,
    readQSRouteDeliveryRevision,
} from './revision';

function sourceRevision(route: FirestoreRouteJSON, routeID: string): string {
    return buildRouteDeliverySourceRevisionKeyForRouteSource({
        sourceServiceName: ServiceNames.SuuntoApp,
        sourceSummary: route.sourceSummary,
        routeImportedAt: route.importedAt,
        fallbackRouteID: routeID,
    });
}

function hasSameSuuntoSource(left: FirestoreRouteJSON, right: FirestoreRouteJSON): boolean {
    return left.sourceSummary?.sourceServiceName === ServiceNames.SuuntoApp
        && right.sourceSummary?.sourceServiceName === ServiceNames.SuuntoApp
        && left.sourceSummary.providerRouteId === right.sourceSummary.providerRouteId
        && left.sourceSummary.providerUserId === right.sourceSummary.providerUserId;
}

export async function enqueueSavedRouteNameEdit(params: {
    userID: string;
    routeID: string;
    before: FirestoreRouteJSON;
    after: FirestoreRouteJSON;
    version: string;
}, enqueue = enqueueRouteDeliverySyncJobsForImportedRoute): Promise<void> {
    const { userID, routeID, before, after, version } = params;
    const nameDigest = getRouteDeliveryNameDigest(after.name);

    if (!hasSameSuuntoSource(before, after)
        || sourceRevision(before, routeID) !== sourceRevision(after, routeID)
        || getRouteDeliveryNameDigest(before.name) === nameDigest) return;

    const db = admin.firestore();
    const routeRef = db.doc(`users/${userID}/routes/${routeID}`);

    const admitted = await observeRouteDispatch('delivery', null, 'guard', () => db.runTransaction(async transaction => {
        const guard = await getUserDeletionGuardStateInTransaction(db, transaction, userID);
        const snapshot = await transaction.get(routeRef);
        // SAFETY: routeRef identifies the server-created saved route; absence is checked below.
        const current = snapshot.data() as FirestoreRouteJSON | undefined;

        if (guard.shouldSkip || !current || current.userID !== userID
            || !hasSameSuuntoSource(current, after)
            || getRouteDeliveryNameDigest(current.name) !== nameDigest) return null;

        const existing = readQSRouteDeliveryRevision(current.qsDeliveryRevision);

        if (existing && existing.version > version) return null;
        // Retry admission after a queue/dispatch failure with the identical revision.
        const revision = existing?.version === version ? existing : { version, nameDigest };

        if (revision !== existing) transaction.update(routeRef, { qsDeliveryRevision: revision });

        return { ...current, qsDeliveryRevision: revision };
    }));

    if (!admitted) return;

    const providerUserId = admitted.sourceSummary?.providerUserId;
    const providerRouteId = admitted.sourceSummary?.providerRouteId;

    if (!providerUserId || !providerRouteId) return;

    const lifecycle = await observeRouteDispatch('delivery', null, 'guard', () => captureCurrentSuuntoRouteDeliverySourceLifecycle(db, userID, providerUserId));

    if (lifecycle.status !== 'active' || !lifecycle.fence) return;

    await enqueue({
        userID,
        savedRouteID: routeID,
        sourceServiceName: ServiceNames.SuuntoApp,
        sourceProviderUserId: providerUserId,
        sourceProviderRouteId: providerRouteId,
        sourceLifecycleFence: lifecycle.fence,
        sourceRevisionKey: buildRouteDeliverySourceRevisionKeyForRouteSource({
            sourceServiceName: ServiceNames.SuuntoApp,
            sourceSummary: admitted.sourceSummary,
            routeImportedAt: admitted.importedAt,
            fallbackRouteID: routeID,
            qsDeliveryRevision: admitted.qsDeliveryRevision,
        }),
    });
}

export const onSavedRouteNameUpdated = onDocumentUpdated({
    document: 'users/{userID}/routes/{routeID}',
    region: FUNCTIONS_REGION,
    memory: '256MiB',
    timeoutSeconds: 60,
    retry: true,
}, async event => {
    if (!event.data?.after.updateTime) return;
    const { seconds, nanoseconds } = event.data.after.updateTime;

    await enqueueSavedRouteNameEdit({
        userID: event.params.userID,
        routeID: event.params.routeID,
        // SAFETY: the exact document-update trigger observes existing server-created route documents.
        before: event.data.before.data() as FirestoreRouteJSON,
        // SAFETY: the after snapshot is the same saved-route document following the update.
        after: event.data.after.data() as FirestoreRouteJSON,
        version: `${String(seconds).padStart(12, '0')}.${String(nanoseconds).padStart(9, '0')}`,
    });
});
