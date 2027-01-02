import * as admin from 'firebase-admin';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { z } from 'zod';
import { RouteDeliverySyncRouteId } from '../../../shared/route-delivery-sync-routes';
import { getRouteDeliveryMetadataRef } from '../routes/route-persistence';

export async function hasSuccessfulRouteDeliveryMetadataForRevision(params: {
    routeRef: FirebaseFirestore.DocumentReference;
    routeId: RouteDeliverySyncRouteId;
    destinationServiceName: ServiceNames;
    sourceRevisionKey: string;
}): Promise<boolean> {
    const metadataSnapshot = await params.routeRef.collection('metaData').get();

    return metadataSnapshot.docs.some(docSnapshot => {
        const data = docSnapshot.data();

        return data?.serviceName === params.destinationServiceName
            && data?.status === 'success'
            && data?.routeSyncRouteId === params.routeId
            && data?.sourceRevisionKey === params.sourceRevisionKey;
    });
}

/** Post-admission deduplication requires the resolved destination account. */
export async function hasSuccessfulSavedRouteDelivery(params: Omit<Parameters<typeof hasSuccessfulRouteDeliveryMetadataForRevision>[0], 'routeRef'> & {
    userID: string;
    savedRouteID: string;
    providerUserId: string;
}): Promise<boolean> {
    const receipt = await getRouteDeliveryMetadataRef(admin.firestore(), params.userID, params.savedRouteID, params.destinationServiceName, params.providerUserId).get();
    const data = receipt.data();

    return data?.providerUserId === params.providerUserId
        && z.string().trim().min(1).safeParse(data?.providerRouteId).success
        && data?.serviceName === params.destinationServiceName
        && data?.status === 'success'
        && data?.routeSyncRouteId === params.routeId
        && data?.sourceRevisionKey === params.sourceRevisionKey;
}
