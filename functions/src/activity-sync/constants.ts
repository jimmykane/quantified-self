import { ServiceNames } from '@sports-alliance/sports-lib';
import type { ActivitySyncQueueItemInterface } from '../queue/queue-item.interface';

export const ACTIVITY_SYNC_QUEUE_COLLECTION_NAME = 'activitySyncQueue';
export const ACTIVITY_SYNC_METADATA_DOC_PREFIX = 'activitySync_';

export function isPendingCOROSGenericActivityUpload(item: Partial<ActivitySyncQueueItemInterface>): boolean {
    return item.destinationServiceName === ServiceNames.COROSAPI && item.corosUploadVariant === 'generic_v1'
        && !!item.destinationRestartProviderUserID && !item.destinationUploadID && !item.destinationProviderUserID;
}

