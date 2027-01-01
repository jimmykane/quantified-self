import * as admin from 'firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { ActivityDeliveryRouteId, ActivityDeliverySource } from '../../../shared/activity-sync-routes';
import { RouteDeliverySyncRouteId } from '../../../shared/route-delivery-sync-routes';
import { SleepProvider } from '../../../shared/sleep';
import type { GarminSupportedSummaryType } from '../garmin/health-summary-types';

import DocumentReference = admin.firestore.DocumentReference;

export interface QueueItemInterface {
  /** Server-owned positive webhook provenance; absent on history and legacy work. */
  activityNotificationOrigin?: 'live';
  connectionHistoryRunId?: string;
  /** History imports do not opt in to automatic recorded-activity delivery. */
  fromHistory?: boolean;
  id: string,
  ref?: DocumentReference
  dateCreated: number,
  processed: false,
  retryCount: number,
  totalRetryCount?: number,
  /** Opaque provider-payload revision used to reject stale Cloud Task writes. */
  queueRevision?: string,
  dispatchRecoveryGeneration?: number,
  errors?: QueueItemError[],
  processedAt?: number,
  expireAt?: Timestamp | Date,
  dispatchedToCloudTask: number | null,
  providerOperationStartedAt?: number | null,
  /** Worker lease that serializes revision-sensitive provider processing and event persistence. */
  processingOwner?: string,
  processingRevision?: string,
  processingLeaseExpiresAt?: number,
  firebaseUserID?: string,
  resultStatus?: 'success' | 'skipped' | 'deferred' | 'manual_reconciliation_required',
  manualReconciliationRequiredAt?: number,
  manualReconciliationContext?: string,
  deferredReason?: string,
  deferredContext?: string,
  serviceDisconnectPendingDeferredAt?: number,
}

export interface SuuntoAppWorkoutQueueItemInterface extends QueueItemInterface {
  workoutID: string,
  userName: string,
}

export interface COROSAPIWorkoutQueueItemInterface extends QueueItemInterface {
  workoutID: string,
  openId: string,
  FITFileURI?: string,
  mode?: number,
  subMode?: number,
  detailMode?: number,
  detailSubMode?: number,
  deviceName?: string,
  startTimezone?: number,
  endTimezone?: number,
  planWorkoutId?: string,
  componentIndex?: number,
  componentKey?: string,
}

export interface GoogleHealthWorkoutQueueItem extends QueueItemInterface {
  firebaseUserID: string;
  googleHealthAccountKey: string;
  workoutID: string;
  liveConnection?: { credentialGeneration: string; connectionGeneration: string };
  liveChangeAt?: number;
  queueRevision: string;
  hasGps?: boolean;
  exerciseType?: string;
  sourcePlatform?: string;
}

export interface WahooAPIWorkoutQueueItemInterface extends QueueItemInterface {
  wahooUserID: string;
  workoutID: string;
  /** Exact app-supplied identifiers retained for Training completion correlation. */
  workoutToken?: string;
  planID?: string;
  workoutSummaryID: string;
  summaryUpdatedAt: string;
  FITFileURI: string;
  starts: string;
  manual?: boolean;
  edited?: boolean;
  fitnessAppID?: number;
}

export interface GarminAPIActivityQueueItemInterface extends QueueItemInterface {
  /** Admission-time decision; later history requests cannot change queued work. */
  suppressAutomaticActivitySync?: boolean;
  userID: string
  startTimeInSeconds: number,
  manual: boolean,
  activityFileID: string,
  activityFileType: 'FIT' | 'TCX' | 'GPX',
  token: string,
  userAccessToken: string,
  callbackURL: string
}

export interface ActivitySyncOriginalFileMetadata {
  path: string;
  bucket?: string;
  startDate?: number;
  originalFilename?: string;
  extension?: string;
  generation?: string;
}

export interface ActivitySyncUploadContinuation {
  type: 'suunto_blob_put_v1';
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
}

export interface ActivitySyncQueueItemInterface extends QueueItemInterface {
  /** Most recent reserved reconciliation dispatch; independent of provider claims and poll deadlines. */
  activitySyncRecoveryAttemptAt?: number | null;
  /** Identity of the executing delayed task, retained when provider retries clear the deadline. */
  activitySyncActiveTaskTimestamp?: number | null;
  routeId: ActivityDeliveryRouteId;
  sourceServiceName: ActivityDeliverySource;
  destinationServiceName: ServiceNames;
  userID: string;
  eventID: string;
  sourceActivityID?: string;
  originalFile: ActivitySyncOriginalFileMetadata;
  manual: boolean;
  /** Historical requests are independent of the source provider's current connection. */
  deliveryMode?: 'automatic' | 'historical' | 'direct';
  sendBatchID?: string;
  sendRowID?: string;
  destinationPinnedProviderUserID?: string;
  sendConfirmedFailure?: boolean;
  successProcessedAt?: number;
  destinationUploadID?: string | null;
  destinationProviderUserID?: string | null;
  /** Original provider account retained across restarts that may initialize a fresh upload. */
  destinationRestartProviderUserID?: string;
  destinationWorkoutKey?: string | null;
  destinationInfoCode?: string | null;
  /** Wahoo type selected before upload and reused for every status/correction retry. */
  destinationExpectedWorkoutTypeID?: number | null;
  destinationUploadCountedID?: string | null;
  destinationUploadCountedAt?: number;
  destinationUploadContinuation?: ActivitySyncUploadContinuation | null;
  /** Durable marker proving provider-echo fingerprints were written before upload. */
  outboundFingerprintID?: string | null;
  /** Original COROS FIT category retained with the echo receipt for asynchronous failure diagnostics. */
  corosSourceFIT?: { sport: number | null; subSport: number | null };
  /** Private, versioned COROS attempt classification. Missing means unknown, not original. */
  corosUploadVariant?: 'original_v1' | 'generic_v1' | null;
  /** Exact original bytes sent before the fallback, bound to the existing provider claim. */
  corosOriginalFITSHA256?: string | null;
}

export interface RouteSyncQueueItemInterface extends QueueItemInterface {
  sourceServiceName: ServiceNames;
  providerUserId: string;
  providerRouteId: string;
  providerRouteName?: string;
  providerRouteCreatedAt?: number | null;
  providerRouteModifiedAt?: number | null;
  manual: boolean;
  resultRouteId?: string;
  skippedReason?: string;
}

export interface RouteDeliverySyncQueueItemInterface extends QueueItemInterface {
  routeId: RouteDeliverySyncRouteId;
  sourceServiceName: ServiceNames;
  destinationServiceName: ServiceNames;
  userID: string;
  savedRouteID: string;
  sourceRevisionKey: string;
  sourceProviderRouteId?: string;
  sourceProviderUserId?: string;
  /** Suunto source lifecycle captured atomically at queue admission. */
  sourceConnectionStateGeneration?: string;
  sourceTokenCredentialGeneration?: string;
  sourceRootOAuthCredentialGeneration?: string;
  manual: boolean;
  skippedReason?: string;
  successProcessedAt?: number;
  destinationDeliveryAcceptedAt?: number;
  destinationDeliveryComplete?: boolean;
  destinationProviderRouteId?: string | null;
  /** Provider identity retained only for manual reconciliation of an ambiguous create. */
  destinationProviderUserId?: string | null;
  /** Typed provider operation that produced the manual-reconciliation record. */
  destinationProviderOperation?: string | null;
  destinationDeliveries?: Array<{
    providerUserId: string | null;
    providerRouteId: string | null;
  }>;
}

export type SleepSyncQueueItemType =
  | 'garmin_push'
  | 'garmin_ping'
  | 'garmin_ping_batch'
  | 'suunto_webhook'
  | 'suunto_poll'
  | 'suunto_health_poll'
  | 'garmin_health_backfill'
  | 'coros_poll';

export interface SleepSyncQueueItemInterface extends QueueItemInterface {
  /** Positive live provenance for Morning check-in; never set on history/backfill work. */
  morningCheckInOrigin?: 'live';
  /** Server-only cursor on the existing queue row, after a fully written Suunto window. */
  suuntoHealthProgress?: import('../suunto/health-progress').SuuntoHealthProgress;
  type: SleepSyncQueueItemType;
  provider: SleepProvider;
  userID?: string;
  providerUserId: string;
  payload?: unknown;
  callbackURL?: string;
  /** Bounded Garmin ingress callbacks, retained in admin-only failed jobs for recovery. */
  garminCallbackURLs?: string[];
  /** Garmin Ping/Pull family; absent legacy rows are Sleep. */
  garminSummaryType?: GarminSupportedSummaryType;
  /** Garmin Health lifecycle fences captured at durable queue admission. */
  garminHealthTokenCredentialGeneration?: string | null;
  garminHealthRootOAuthCredentialGeneration?: string | null;
  garminHealthConnectionStateGeneration?: string | null;
  /** Resumable cursor for bounded writes from one immutable Garmin callback. */
  garminHealthWriteCursor?: number;
  /** Opaque digest binding the cursor to the normalized callback ordering. */
  garminHealthPayloadDigest?: string;
  /** Stable first-receipt timestamp reused when a callback continuation refetches. */
  garminHealthReceivedAtMs?: number;
  /** Cumulative callback write outcomes committed before the cursor. */
  garminHealthRecordsWritten?: number;
  garminHealthRecordsUnchanged?: number;
  garminHealthRecordsStale?: number;
  /** Durable Garmin Summary Backfill cursor. */
  garminHealthBackfillSummaryIndex?: number;
  garminHealthBackfillNextStartMs?: number;
  garminHealthBackfillWindowsCompleted?: number;
  garminHealthBackfillWindowsTotal?: number;
  rangeStartMs?: number;
  rangeEndMs?: number;
  /** Routine COROS poll authority captured at admission; absent on legacy/history jobs. */
  corosTokenCredentialGeneration?: string | null;
  corosRootOAuthCredentialGeneration?: string | null;
  corosConnectionStateGeneration?: string | null;
  healthTrigger?: 'poll' | 'webhook' | 'backfill';
  /** Activity (1), Recovery (2), or both (3) notifications coalesced into a webhook refetch. */
  suuntoHealthWebhookFeedMask?: 1 | 2 | 3;
  /** Earliest dispatch for a coalesced Suunto Health webhook refetch. */
  dispatchAfterMs?: number;
  /** Durable ingress that owns immediate dispatch of a coalesced Suunto Health row. */
  suuntoHealthDispatchIngressId?: string;
  /** Webhook-only fence captured from the server-owned Suunto account binding. */
  suuntoHealthTokenCredentialGeneration?: string | null;
  /** Webhook-only fence captured from the current Suunto token-root OAuth revision. */
  suuntoHealthRootOAuthCredentialGeneration?: string | null;
  /** Webhook-only fence captured from the authoritative service connection metadata. */
  suuntoHealthConnectionStateGeneration?: string | null;
  /** Opaque binding/token/root/connection authority fence for signed Suunto Sleep payloads. */
  suuntoWebhookAuthorityDigest?: string;
}

export interface QueueItemError {
  date: number,
  error: string,
  atRetryCount: number
}
