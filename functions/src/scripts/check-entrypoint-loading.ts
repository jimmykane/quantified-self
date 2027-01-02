import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { PROBE_LIMIT, runProbes } from './entrypoint-probes';

import {
  loadOptimizedFunctionTarget,
  OPTIMIZED_FUNCTION_TARGETS,
  resolveRuntimeFunctionTarget,
} from '../function-target-loader';

const NO_TARGET = '__NO_TARGET__';

// Exercise a property inherited from Object.prototype so the fallback check
// also guards against accidental prototype-based routing.
const UNKNOWN_TARGET = 'toString';
const EXPECTED_FULL_EXPORT_COUNT = 219;
const BILLING_TARGETS = ["createStripeCheckoutSession", "createStripePortalLink", "ext-firestore-stripe-payments-createPortalLink", "stripeBillingWebhook", "dispatchStripeBillingJob", "recoverStripeBillingJobs", "processStripeBillingTask", "deleteStripeCustomerOnDocumentDeleted"];

const ACCOUNT_CLEANUP_SECRETS = [
  'COROSAPI_CLIENT_ID', 'COROSAPI_CLIENT_SECRET', 'GARMINAPI_CLIENT_ID', 'GARMINAPI_CLIENT_SECRET',
  'SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'WAHOOAPI_CLIENT_ID', 'WAHOOAPI_CLIENT_SECRET',
];

const BILLING_SUPPORT_TARGET_METADATA: Readonly<Record<string, {
  memoryMb: number | null;
  timeoutSeconds: number | null;
  trigger: 'callable' | 'schedule' | 'event';
  secrets: readonly string[];
  region?: string;
  platform?: 'gcfv1';
  concurrency?: number;
  minInstances?: number;
  maxInstances?: number;
}>> = {
  restoreUserClaims: { memoryMb: null, timeoutSeconds: null, trigger: 'callable', secrets: ['STRIPE_SECRET_KEY'] },
  getUpcomingRenewalAmount: { memoryMb: 512, timeoutSeconds: null, trigger: 'callable', secrets: ['STRIPE_SECRET_KEY'] },
  onSubscriptionUpdated: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', secrets: ['STRIPE_SECRET_KEY'], region: 'europe-west3', concurrency: 5 },
  enforceSubscriptionLimits: { memoryMb: 1024, timeoutSeconds: 540, trigger: 'schedule', secrets: [...ACCOUNT_CLEANUP_SECRETS, 'STRIPE_SECRET_KEY'].sort() },
  continueInactiveAccounts: { memoryMb: 512, timeoutSeconds: 540, trigger: 'event', secrets: ['STRIPE_BILLING_KEY'], concurrency: 1, maxInstances: 1 },
  processInactiveAccounts: { memoryMb: 512, timeoutSeconds: 540, trigger: 'schedule', secrets: ['STRIPE_BILLING_KEY'], concurrency: 1, maxInstances: 1 },
  checkSubscriptionNotifications: { memoryMb: 512, timeoutSeconds: null, trigger: 'schedule', secrets: [] },
  cleanupStripeCustomer: { memoryMb: null, timeoutSeconds: null, trigger: 'callable', secrets: ['STRIPE_SECRET_KEY'], minInstances: 0, maxInstances: 10 },
  cleanupUserAccounts: { memoryMb: 1024, timeoutSeconds: 540, trigger: 'event', secrets: ACCOUNT_CLEANUP_SECRETS, platform: 'gcfv1' },
};

const LIGHTWEIGHT_BILLING_TARGETS = new Set([
  'linkExistingStripeCustomer', 'restoreUserClaims', 'getUpcomingRenewalAmount',
  'cleanupStripeCustomer', 'checkSubscriptionNotifications',
]);

const MARKETING_TARGETS = new Set([
  'listMarketingCampaigns',
  'saveMarketingCampaign',
  'cloneMarketingCampaign',
  'previewMarketingCampaign',
  'prepareMarketingCampaign',
  'setMarketingDailyCap',
  'sendMarketingTest',
  'changeMarketingCampaignStatus',
  'dispatchMarketingCampaigns',
  'trackMarketingDelivery',
  'marketingUnsubscribe',
]);

const MARKETING_SECRET_TARGETS = new Set([
  'sendMarketingTest',
  'changeMarketingCampaignStatus',
  'dispatchMarketingCampaigns',
  'marketingUnsubscribe',
]);

const CONNECTION_HISTORY_TARGETS = new Set([
  'processConnectionHistoryTask',
  'onConnectionHistoryImportWritten',
  'recoverConnectionHistoryImports',
  'retryConnectionHistoryImport',
]);

const CONNECTION_HISTORY_TASK_SECRETS = [
  'COROSAPI_CLIENT_ID',
  'COROSAPI_CLIENT_SECRET',
  'GARMINAPI_CLIENT_ID',
  'GARMINAPI_CLIENT_SECRET',
  'GOOGLE_HEALTH_CLIENT_ID',
  'GOOGLE_HEALTH_CLIENT_SECRET',
  'SUUNTOAPP_CLIENT_ID',
  'SUUNTOAPP_CLIENT_SECRET',
  'SUUNTOAPP_SUBSCRIPTION_KEY',
  'WAHOOAPI_CLIENT_ID',
  'WAHOOAPI_CLIENT_SECRET',
];

const ADMIN_TARGET_METADATA: Readonly<Record<string, {
  ownerModule: string;
  memoryMb: number;
  timeoutSeconds: number | null;
  trigger: 'callable' | 'schedule';
  secrets?: readonly string[];
  allowsMcp?: boolean;
  allowsBigQuery?: boolean;
}>> = {
  listUsers: { ownerModule: 'users.handlers', memoryMb: 512, timeoutSeconds: 120, trigger: 'callable', allowsMcp: true },
  getUserCount: { ownerModule: 'users.handlers', memoryMb: 512, timeoutSeconds: null, trigger: 'callable', allowsMcp: true },
  getQueueStats: { ownerModule: 'queues.handlers', memoryMb: 512, timeoutSeconds: null, trigger: 'callable' },
  retrySportsLibReparseHeavyJob: { ownerModule: 'queues.handlers', memoryMb: 256, timeoutSeconds: null, trigger: 'callable' },
  setSportsLibReparseSettings: { ownerModule: 'reparse-settings.handlers', memoryMb: 256, timeoutSeconds: null, trigger: 'callable' },
  getAdminDashboardHistory: { ownerModule: 'dashboard-history.handlers', memoryMb: 512, timeoutSeconds: null, trigger: 'callable' },
  scheduleAdminDashboardSnapshot: { ownerModule: 'dashboard-history.handlers', memoryMb: 512, timeoutSeconds: 300, trigger: 'schedule' },
  getSubscriptionHistoryTrend: { ownerModule: 'trends.handlers', memoryMb: 512, timeoutSeconds: null, trigger: 'callable' },
  getUserGrowthTrend: { ownerModule: 'trends.handlers', memoryMb: 512, timeoutSeconds: null, trigger: 'callable' },
  setMaintenanceMode: { ownerModule: 'maintenance.handlers', memoryMb: 256, timeoutSeconds: null, trigger: 'callable' },
  getMaintenanceStatus: { ownerModule: 'maintenance.handlers', memoryMb: 512, timeoutSeconds: null, trigger: 'callable' },
  getInactivityAdmin: { ownerModule: 'inactivity.handlers', memoryMb: 256, timeoutSeconds: 60, trigger: 'callable' },
  impersonateUser: { ownerModule: 'impersonation.handlers', memoryMb: 256, timeoutSeconds: null, trigger: 'callable' },
  stopImpersonation: { ownerModule: 'impersonation.handlers', memoryMb: 256, timeoutSeconds: null, trigger: 'callable' },
  getFinancialStats: { ownerModule: 'financials.handlers', memoryMb: 512, timeoutSeconds: null, trigger: 'callable', secrets: ['STRIPE_SECRET_KEY'], allowsBigQuery: true },
  previewAdminSubscriptionGift: { ownerModule: 'subscription-gifts.handlers', memoryMb: 512, timeoutSeconds: null, trigger: 'callable', secrets: ['STRIPE_ADMIN_BILLING_KEY'] },
  grantAdminSubscriptionGift: { ownerModule: 'subscription-gifts.handlers', memoryMb: 512, timeoutSeconds: 60, trigger: 'callable', secrets: ['STRIPE_ADMIN_BILLING_KEY'] },
};

const CONNECTION_PROJECTION_TARGET_DOCUMENTS: Readonly<Record<string, string>> = {
  projectSuuntoConnectionOnTokenWrite: 'suuntoAppAccessTokens/{userID}/tokens/{tokenID}',
  projectGarminConnectionOnTokenWrite: 'garminAPITokens/{userID}/tokens/{tokenID}',
};

const PROVIDER_CONNECTION_AND_HEALTH_TARGETS = [
  ...Object.keys(CONNECTION_PROJECTION_TARGET_DOCUMENTS),
  'receiveGarminAPIHealthData',
];

const QUEUE_AND_CLEANUP_TARGETS = [
  'processGarminHealthBackfillTask',
  'processActivitySyncTask',
  'processRouteSyncTask',
  'processRouteDeliverySyncTask',
  'cleanupRejectedRouteOriginalFile',
  'onSavedRouteNameUpdated',
  'cleanupEventFile',
  'dispatchGarminPingBatchOnWrite',
];

type DispatcherMetadata = Readonly<Record<string, {
  memoryMb: number;
  timeoutSeconds: number;
}>>;

const GEN1_DISPATCHER_METADATA = {
  dispatchSleepSyncQueue: { memoryMb: 256, timeoutSeconds: 300 },
  dispatchActivitySyncQueue: { memoryMb: 256, timeoutSeconds: 300 },
  dispatchRouteDeliverySyncQueue: { memoryMb: 256, timeoutSeconds: 300 },
  parseGarminAPIActivityQueue: { memoryMb: 512, timeoutSeconds: 540 },
  parseSuuntoAppActivityQueue: { memoryMb: 1024, timeoutSeconds: 540 },
  parseCOROSAPIWorkoutQueue: { memoryMb: 256, timeoutSeconds: 300 },
  parseGoogleHealthAPIWorkoutQueue: { memoryMb: 512, timeoutSeconds: 540 },
  parseWahooAPIWorkoutQueue: { memoryMb: 512, timeoutSeconds: 540 },
} satisfies DispatcherMetadata;

const DispatcherMetadataByTarget = new Map<string, DispatcherMetadata[string]>(Object.entries(GEN1_DISPATCHER_METADATA));

// Every runtime target is compared against a separate fresh discovery process,
// including all trigger, resource, retry, scaling, IAM and secret metadata.
const RUNTIME_CONTRACT_TARGETS = OPTIMIZED_FUNCTION_TARGETS;

const REMAINING_GEN1_TARGETS = new Set([
  'addCOROSAPIHistoryToQueue',
  'backfillGarminAPIActivities',
  'deauthorizeCOROSAPI',
  'deauthorizeGarminAPI',
  'deauthorizeGarminAPIUsers',
  'deleteSelf',
  'getCOROSAPIAuthRequestTokenRedirectURI',
  'getGarminAPIAuthRequestTokenRedirectURI',
  'insertCOROSAPIWorkoutDataToQueue',
  'insertGarminAPIActivityFileToQueue',
  'insertSuuntoAppActivityToQueue',
  'insertSuuntoAppRouteToQueue',
  'receiveGarminAPIUserPermissions',
  'refreshCOROSAPIRefreshTokens',
  'refreshGarminAPIRefreshTokens',
  'refreshSuuntoAppRefreshTokens',
  'requestAndSetCOROSAPIAccessToken',
  'requestAndSetGarminAPIAccessToken',
  'wahooAPIWebhook',
]);

const ASSISTANT_TARGETS = new Set([
  'generateDayWorkout', 'generateBenchmarkAnalysis', 'applyAssistantTrainingProposal', 'assistantChat', 'getAssistantConversation',
  'getAssistantQuotaStatus', 'resetAssistantConversation', 'cancelAssistantChat',
]);

const MCP_AUTHORIZATION_TARGETS = new Set([
  'decideMcpAuthorization', 'getMcpAuthorizationRequest', 'listMcpConnections', 'revokeMcpConnection',
]);

type IngestionMetadata = Readonly<Record<string, {
  memoryMb: number;
  timeoutSeconds: number | null;
  trigger: 'http' | 'event' | 'task' | 'callable';
  secrets?: readonly string[];
  eventDocument?: string;
  eventType?: string;
  eventRetry?: boolean;
  maxConcurrentDispatches?: number;
  maxDispatchesPerSecond?: number;
  maxAttempts?: number;
  concurrency?: number;
  maxInstances?: number;
  cpu?: number;
}>>;

const INGESTION_TARGET_METADATA = {
  processSportsLibReparseTask: { memoryMb: 1024, timeoutSeconds: 1800, trigger: 'task', cpu: 1, concurrency: 1 },
  processSportsLibReparseHeavyTask: { memoryMb: 8192, timeoutSeconds: 960, trigger: 'task', cpu: 4, concurrency: 1,
    maxInstances: 1, maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 },
  processSportsLibRouteReparseTask: { memoryMb: 4096, timeoutSeconds: 1800, trigger: 'task', cpu: 2, concurrency: 1 },
  processSleepSyncTask: { maxAttempts: 20, memoryMb: 1024, timeoutSeconds: 540, trigger: 'task', secrets: [
    'COROSAPI_CLIENT_ID', 'COROSAPI_CLIENT_SECRET', 'GARMINAPI_CLIENT_ID', 'GARMINAPI_CLIENT_SECRET',
    'SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'SUUNTOAPP_SUBSCRIPTION_KEY', 'WEB_PUSH_VAPID_KEYPAIR',
  ] },
  processGarminHealthBackfillTask: { maxAttempts: 20,
    memoryMb: 512, timeoutSeconds: 1800, trigger: 'task',
    maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1,
    secrets: ['GARMINAPI_CLIENT_ID', 'GARMINAPI_CLIENT_SECRET'],
  },
  processWorkoutTask: { maxAttempts: 20, memoryMb: 1024, timeoutSeconds: 540, trigger: 'task', secrets: [
    'COROSAPI_CLIENT_ID', 'COROSAPI_CLIENT_SECRET', 'GARMINAPI_CLIENT_ID', 'GARMINAPI_CLIENT_SECRET',
    'SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'SUUNTOAPP_SUBSCRIPTION_KEY',
    'GOOGLE_HEALTH_CLIENT_ID', 'GOOGLE_HEALTH_CLIENT_SECRET', 'WAHOOAPI_CLIENT_ID', 'WAHOOAPI_CLIENT_SECRET', 'WAHOOAPI_ALLOWED_FILE_HOSTS',
  ] },
  processActivitySyncTask: { maxAttempts: 20,
    memoryMb: 1024, timeoutSeconds: 540, trigger: 'task',
    maxConcurrentDispatches: 10, maxDispatchesPerSecond: 250,
    secrets: [
      'COROSAPI_CLIENT_ID', 'COROSAPI_CLIENT_SECRET',
      'SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'SUUNTOAPP_SUBSCRIPTION_KEY',
      'WAHOOAPI_CLIENT_ID', 'WAHOOAPI_CLIENT_SECRET',
    ],
  },
  processRouteSyncTask: { maxAttempts: 20, memoryMb: 512, timeoutSeconds: 540, trigger: 'task', secrets: [
    'SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'SUUNTOAPP_SUBSCRIPTION_KEY',
  ] },
  processRouteDeliverySyncTask: { maxAttempts: 20, memoryMb: 1024, timeoutSeconds: 540, trigger: 'task', secrets: [
    'COROSAPI_CLIENT_ID', 'COROSAPI_CLIENT_SECRET', 'GARMINAPI_CLIENT_ID', 'GARMINAPI_CLIENT_SECRET',
    'SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'SUUNTOAPP_SUBSCRIPTION_KEY', 'WAHOOAPI_CLIENT_ID', 'WAHOOAPI_CLIENT_SECRET',
  ] },
  onSavedRouteNameUpdated: {
    memoryMb: 256, timeoutSeconds: 60, trigger: 'event',
    eventDocument: 'users/{userID}/routes/{routeID}', eventType: 'google.cloud.firestore.document.v1.updated', eventRetry: true,
  },
  cleanupRejectedRouteOriginalFile: {
    memoryMb: 256, timeoutSeconds: 60, trigger: 'event', concurrency: 1, maxInstances: 20,
    eventDocument: 'routeOriginalFileCleanup/{cleanupID}', eventType: 'google.cloud.firestore.document.v1.updated', eventRetry: true,
  },
  cleanupEventFile: {
    memoryMb: 512, timeoutSeconds: 300, trigger: 'event', concurrency: 5, maxInstances: 10,
    eventDocument: 'users/{userId}/events/{eventId}',
    eventType: 'google.cloud.firestore.document.v1.deleted', eventRetry: false,
  },
  activitySendCommand: { memoryMb: 512, timeoutSeconds: 120, trigger: 'callable', maxInstances: 10 },
  uploadActivitySendFile: { memoryMb: 512, timeoutSeconds: 120, trigger: 'http', concurrency: 1, maxInstances: 10 },
  admitActivitySend: { memoryMb: 512, timeoutSeconds: 300, trigger: 'event', eventDocument: 'users/{uid}/activitySendOperations/{batchId}', eventType: 'google.cloud.firestore.document.v1.written' },
  projectActivitySendDelivery: { memoryMb: 256, timeoutSeconds: 60, trigger: 'event', eventDocument: 'activitySyncQueue/{queueId}', eventType: 'google.cloud.firestore.document.v1.written' },
  cleanupActivitySendOnDelete: { memoryMb: 256, timeoutSeconds: 300, trigger: 'event', eventDocument: 'users/{uid}', eventType: 'google.cloud.firestore.document.v1.deleted' },
  uploadActivity: { memoryMb: 4096, timeoutSeconds: 3600, trigger: 'http', cpu: 2, concurrency: 1, maxInstances: 20 },
  mergeEvents: { memoryMb: 2048, timeoutSeconds: 3600, trigger: 'callable', cpu: 2, concurrency: 1, maxInstances: 20 },
  googleHealthAPIWebhook: {
    memoryMb: 256, timeoutSeconds: 30, trigger: 'http', concurrency: 8, maxInstances: 5,
    secrets: ['GOOGLE_HEALTH_WEBHOOK_AUTHORIZATION'],
  },
  fanOutGoogleHealthWebhookIngress: {
    memoryMb: 512, timeoutSeconds: 540, trigger: 'event', concurrency: 1, maxInstances: 5,
    eventDocument: 'googleHealthAPIAccessTokens/{userID}/googleHealthWebhookIngress/{ingressID}', eventRetry: true,
    secrets: ['GOOGLE_HEALTH_CLIENT_ID', 'GOOGLE_HEALTH_CLIENT_SECRET'],
  },
  fanOutSuuntoHealthWebhookIngress: {
    memoryMb: 512, timeoutSeconds: 120, trigger: 'event', concurrency: 1, maxInstances: 50,
    eventDocument: 'suuntoHealthWebhookIngress/{ingressID}',
  },
  dispatchGarminPingBatchOnWrite: {
    memoryMb: 512, timeoutSeconds: null, trigger: 'event', concurrency: 10, maxInstances: 100,
    eventDocument: 'sleepSyncQueue/{queueItemId}',
    eventType: 'google.cloud.firestore.document.v1.written', eventRetry: true,
  },
} satisfies IngestionMetadata;

const IngestionMetadataByTarget = new Map<string, IngestionMetadata[string]>(Object.entries(INGESTION_TARGET_METADATA));

const SCHEDULED_MAINTENANCE_TARGET_METADATA: Readonly<Record<string, {
  timeoutSeconds: number;
  memoryMb?: number;
  schedule?: string;
  timeZone?: string;
  maxInstances?: number;
  secrets?: readonly string[];
}>> = {
  scheduleSportsLibReparseScan: { timeoutSeconds: 300, memoryMb: 512, schedule: 'every 10 minutes' },
  scheduleSportsLibRouteReparseScan: { timeoutSeconds: 300, memoryMb: 512, schedule: 'every 10 minutes' },
  observeDerivedMetricsHealth: { timeoutSeconds: 60, memoryMb: 512, schedule: '*/15 * * * *', timeZone: 'UTC', maxInstances: 1 },
  cleanupActivitySends: { timeoutSeconds: 300, memoryMb: 256, schedule: 'every 60 minutes' },
  scheduleSuuntoHealthSync: { timeoutSeconds: 300 },
  scheduleSuuntoSleepSync: { timeoutSeconds: 300 },
  redriveRejectedRouteOriginalCleanup: { timeoutSeconds: 540, maxInstances: 1 },
  retryPendingServiceDisconnects: { timeoutSeconds: 300, secrets: [
    'COROSAPI_CLIENT_ID', 'COROSAPI_CLIENT_SECRET', 'GARMINAPI_CLIENT_ID', 'GARMINAPI_CLIENT_SECRET',
    'SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'WAHOOAPI_CLIENT_ID', 'WAHOOAPI_CLIENT_SECRET',
  ] },
};

const DERIVED_SOURCE_TRIGGER_TARGETS = new Set([
  'onDashboardDerivedMetricsActivityWrite', 'onDashboardDerivedMetricsEventWrite',
  'onDashboardDerivedMetricsSleepWrite', 'onDashboardDerivedMetricsHealthWrite', 'onTrainingLoadMetadataWrite',
]);

interface TargetMetadata {
  memoryMb: number;
  timeoutSeconds: number | null;
  trigger: 'callable' | 'event' | 'schedule' | 'task';
  secrets?: readonly string[];
  eventDocument?: string;
  schedule?: string;
  timeZone?: string;
  retryCount?: number;
  concurrency?: number | null;
  maxInstances?: number | null;
  minInstances?: number | null;
}

const TRAINING_TARGET_METADATA = new Map<string, TargetMetadata>(Object.entries({
  sendHistoryImportNotification: { memoryMb: 256, timeoutSeconds: 30, trigger: 'event', eventDocument: 'connectionHistoryImports/{runId}', secrets: ['WEB_PUSH_VAPID_KEYPAIR'], concurrency: 20, maxInstances: 2, minInstances: 0 },
  sendActivitySyncNotifications: { memoryMb: 256, timeoutSeconds: 120, trigger: 'schedule', schedule: '* * * * *', timeZone: 'UTC', retryCount: 0, secrets: ['WEB_PUSH_VAPID_KEYPAIR'], concurrency: 1, maxInstances: 1, minInstances: 0 },
  queueTrainingSyncNotification: { memoryMb: 256, timeoutSeconds: 60, trigger: 'event', eventDocument: 'users/{uid}/trainingDeliveryStatuses/{deliveryId}', secrets: ['WEB_PUSH_VAPID_KEYPAIR'], concurrency: 10, maxInstances: 2, minInstances: 0 },
  queueActivitySendNotification: { memoryMb: 256, timeoutSeconds: 60, trigger: 'event', eventDocument: 'users/{uid}/activitySends/{batchId}', secrets: ['WEB_PUSH_VAPID_KEYPAIR'], concurrency: 10, maxInstances: 2, minInstances: 0 },
  queueAutomaticDeliveryNotification: { memoryMb: 256, timeoutSeconds: 60, trigger: 'event', eventDocument: 'failed_jobs/{jobId}', concurrency: 10, maxInstances: 2, minInstances: 0 },
  sendTestPushNotification: { memoryMb: 256, timeoutSeconds: 15, trigger: 'callable', secrets: ['WEB_PUSH_VAPID_KEYPAIR'], concurrency: 20, maxInstances: 2, minInstances: 0 },
  enrollAndroidNotificationDevice: { memoryMb: 256, timeoutSeconds: 15, trigger: 'callable', concurrency: 20, maxInstances: 2, minInstances: 0 },
  getTrainingGoalsProgress: { memoryMb: 256, timeoutSeconds: 30, trigger: 'callable', maxInstances: 100 },
  generateDayWorkout: { memoryMb: 2048, timeoutSeconds: 180, trigger: 'callable', secrets: ['GEMINI_API_KEY'], concurrency: 10, maxInstances: 10 },
  prepareBenchmarkEvidence: { memoryMb: 256, timeoutSeconds: 30, trigger: 'callable', concurrency: 10, maxInstances: 10 },
  generateBenchmarkAnalysis: { memoryMb: 2048, timeoutSeconds: 180, trigger: 'callable', secrets: ['GEMINI_API_KEY'], concurrency: 10, maxInstances: 10 },
  applyAssistantTrainingProposal: { memoryMb: 512, timeoutSeconds: null, trigger: 'callable', secrets: ['SUUNTOAPP_GUIDE_OWNER'] },
  ensureDerivedMetrics: { memoryMb: 512, timeoutSeconds: 120, trigger: 'callable', maxInstances: 100 },
  setTrainingBuildBenchmark: { memoryMb: 512, timeoutSeconds: null, trigger: 'callable' },
  trainingPlanTemplates: { memoryMb: 512, timeoutSeconds: 120, trigger: 'callable' },
  mutateTrainingSchedule: { memoryMb: 512, timeoutSeconds: 300, trigger: 'callable', secrets: ['SUUNTOAPP_GUIDE_OWNER'] },
  mutateWorkoutLibrary: { memoryMb: 512, timeoutSeconds: 120, trigger: 'callable' },
  placeWorkoutLibrary: { memoryMb: 512, timeoutSeconds: 300, trigger: 'callable' },
  getTrainingScheduleHistory: { memoryMb: 512, timeoutSeconds: null, trigger: 'callable' },
  previewTrainingScheduleRestore: { memoryMb: 512, timeoutSeconds: null, trigger: 'callable' },
  restoreTrainingScheduleRevision: { memoryMb: 512, timeoutSeconds: null, trigger: 'callable' },
  deleteTrainingPlan: { memoryMb: 1024, timeoutSeconds: 540, trigger: 'callable' },
  previewTrainingProviderDelivery: { memoryMb: 512, timeoutSeconds: null, trigger: 'callable', secrets: ['SUUNTOAPP_GUIDE_OWNER'] },
  mutateTrainingProviderDelivery: { memoryMb: 512, timeoutSeconds: null, trigger: 'callable', secrets: ['SUUNTOAPP_GUIDE_OWNER'] },
  processTrainingDeliveryTask: { memoryMb: 512, timeoutSeconds: 120, trigger: 'task', secrets: [
    'COROSAPI_CLIENT_ID', 'COROSAPI_CLIENT_SECRET', 'GARMINAPI_CLIENT_ID', 'GARMINAPI_CLIENT_SECRET',
    'SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET', 'SUUNTOAPP_SUBSCRIPTION_KEY',
    'SUUNTOAPP_GUIDE_OWNER', 'WAHOOAPI_CLIENT_ID', 'WAHOOAPI_CLIENT_SECRET',
  ] },
  onTrainingDeliveryQueued: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'trainingDeliveryQueue/{jobId}' },
  dispatchTrainingDelivery: { memoryMb: 512, timeoutSeconds: 120, trigger: 'schedule', schedule: '* * * * *' },
  onTrainingDeliveryConnectionChanged: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'users/{uid}/meta/{service}' },
  onTrainingDeliveryEntitlementChanged: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'users/{uid}/system/status' },
  onTrainingDeliveryGuideSettingsChanged: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'users/{uid}/config/settings' },
  onTrainingDeliveryOwnerUnitsChanged: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'users/{uid}' },
  onDashboardDerivedMetricsActivityWrite: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'users/{uid}/activities/{activityId}', concurrency: 5, maxInstances: 50 },
  onDashboardDerivedMetricsEventWrite: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'users/{uid}/events/{eventId}', concurrency: 5, maxInstances: 50 },
  onDashboardDerivedMetricsSleepWrite: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'users/{uid}/sleepSessions/{sleepSessionId}', concurrency: 5, maxInstances: 50 },
  onTrainingLoadMetadataWrite: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'users/{uid}/events/{eventId}/metaData/trainingLoad', concurrency: 5, maxInstances: 50 },
  onDashboardDerivedMetricsHealthWrite: { memoryMb: 512, timeoutSeconds: null, trigger: 'event', eventDocument: 'users/{uid}/healthSourceRecords/{sourceRecordId}', concurrency: 5, maxInstances: 50 },
  processDerivedMetricsTask: { memoryMb: 2048, timeoutSeconds: 540, trigger: 'task', concurrency: 1 },
  processDerivedMetricsIngressTask: { memoryMb: 512, timeoutSeconds: 120, trigger: 'task' },
} satisfies Record<string, TargetMetadata>));

interface ProbeResult {
  target: string | null;
  exports: string[];
  matchesFullEntrypoint: boolean | null;
  preservesHandlerIdentity: boolean | null;
  forbiddenModules: string[];
  isolatedRuntimeContracts: Record<string, unknown>;
}

interface DiscoveredEndpoint {
  platform?: string;
  region?: string[];
  availableMemoryMb?: number;
  timeoutSeconds?: number | null;
  concurrency?: number | null;
  maxInstances?: number | null;
  minInstances?: number | null;
  cpu?: number | 'gcf_gen1';
  entryPoint?: string;
  secretEnvironmentVariables?: Array<{ key?: string }>;
  callableTrigger?: unknown;
  scheduleTrigger?: { schedule?: string; timeZone?: string; retryConfig?: Record<string, unknown> };
  eventTrigger?: {
    eventType?: string;
    eventFilters?: { document?: string; database?: string };
    eventFilterPathPatterns?: { document?: string };
    retry?: boolean;
  };
  httpsTrigger?: { invoker?: string[] };
  taskQueueTrigger?: {
    retryConfig?: {
      maxAttempts?: number;
      maxDoublings?: number;
      maxRetrySeconds?: number | null;
      minBackoffSeconds?: number;
      maxBackoffSeconds?: number;
    };
    rateLimits?: {
      maxConcurrentDispatches?: number | null;
      maxDispatchesPerSecond?: number | null;
    };
  };
}

interface DiscoveredStack {
  endpoints: Record<string, DiscoveredEndpoint>;
}

type DiscoveryMode = 'none' | 'control-api' | 'manifest-output';

type CheckShard = 'all' | 'discovery' | 'isolated';

function sortedKeys(value: Record<string, unknown>): string[] {
  return Object.keys(value).sort();
}

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function isDefaultRuntimeValue(value: unknown): boolean {
  return value == null || (typeof value === 'object' && value.constructor?.name === 'ResetValue');
}

function probe(targetArgument: string): void {
  if (targetArgument === NO_TARGET) delete process.env.FUNCTION_TARGET;

  const entrypoint = module.require(resolve(__dirname, '..', 'index')) as Record<string, unknown>;
  const target = process.env.FUNCTION_TARGET?.trim() || null;
  const runtimeTarget = resolveRuntimeFunctionTarget(process.env);
  const exports = sortedKeys(entrypoint);
  const compatibilityId = 'ext-firestore-stripe-payments-createPortalLink';

  if (entrypoint[compatibilityId]) {
    const dotted = compatibilityId.split('-').reduce<unknown>((value, key) => (value as Record<string, unknown>)?.[key], entrypoint);
    assert(dotted === entrypoint[compatibilityId], 'Legacy portal dotted runtime target must preserve the handler identity.');
    assert(!exports.includes('ext'), 'Legacy portal runtime alias must not create duplicate discovered endpoints.');
  }

  const isolatedRuntimeContracts: Record<string, unknown> = {};

  for (const contractTarget of RUNTIME_CONTRACT_TARGETS) {
    if (!exports.includes(contractTarget)) continue;
    const handler = entrypoint[contractTarget] as { __endpoint?: unknown; __trigger?: unknown };
    // Capture before loading full-entrypoint below. Same-process identity alone
    // cannot detect runtime-only metadata changes caused by module import order.
    // JSON also normalizes Firebase ResetValue objects to their wire value.
    isolatedRuntimeContracts[contractTarget] = JSON.parse(JSON.stringify({
      endpoint: handler.__endpoint,
      trigger: handler.__trigger,
    })) as unknown;
  }

  let matchesFullEntrypoint: boolean | null = null;
  let preservesHandlerIdentity: boolean | null = null;

  if (runtimeTarget && OPTIMIZED_FUNCTION_TARGETS.includes(runtimeTarget)) {
    preservesHandlerIdentity = entrypoint[runtimeTarget]
      === loadOptimizedFunctionTarget(runtimeTarget);
  } else {
    const fullEntrypoint = module.require(
      resolve(__dirname, '..', 'full-entrypoint'),
    ) as Record<string, unknown>;

    matchesFullEntrypoint = arraysEqual(exports, sortedKeys(fullEntrypoint));
  }

  const normalizedModules = Object.keys(require.cache).map(path => path.replace(/\\/g, '/'));

  if (runtimeTarget === 'stageAndroidProviderReturn') {
    assert(normalizedModules.some(path => path.endsWith('/android-provider-return-handler.js')),
      'Android provider callback owner module was not loaded.');
    assert(!normalizedModules.some(path => path.endsWith('/OAuth2.js')),
      'Android provider callback must not initialize provider token exchange.');
  }

  const marketingTarget = runtimeTarget != null && MARKETING_TARGETS.has(runtimeTarget);
  const adminTarget = runtimeTarget ? ADMIN_TARGET_METADATA[runtimeTarget] : undefined;
  const assistantTarget = runtimeTarget != null && ASSISTANT_TARGETS.has(runtimeTarget);
  const mcpAuthorizationTarget = runtimeTarget != null && MCP_AUTHORIZATION_TARGETS.has(runtimeTarget);
  const derivedRefreshTarget = runtimeTarget === 'ensureDerivedMetrics';
  const mcpTarget = runtimeTarget === 'mcpApi';

  const forbiddenModules = normalizedModules.filter(path => {
    if (path.endsWith('/lib/functions/src/full-entrypoint.js')) return true;

    // Account erasure owns OAuth grant revocation and marketing-recipient removal.
    // Permit only those existing implementation modules, not MCP/admin endpoints.
    if (runtimeTarget === 'cleanupUserAccounts' && [
      '/lib/functions/src/mcp/oauth.service.js',
      '/lib/functions/src/admin/marketing/cleanup.js',
      '/lib/functions/src/admin/marketing/core.js',
    ].some(suffix => path.endsWith(suffix))) return false;

    if (mcpAuthorizationTarget && [
      '/lib/functions/src/mcp/callables.js',
      '/lib/functions/src/mcp/oauth.service.js',
    ].some(suffix => path.endsWith(suffix))) return false;

    if (runtimeTarget && LIGHTWEIGHT_BILLING_TARGETS.has(runtimeTarget) && (
      path.endsWith('/lib/functions/src/utils.js')
      || path.includes('/node_modules/@sports-alliance/sports-lib/')
      || path.includes('/node_modules/@google-cloud/tasks/')
      || path.includes('/node_modules/stripe/')
      || path.includes('/lib/functions/src/reparse/')
      || path.endsWith('/lib/functions/src/stripe/billing/handlers.js')
    )) return true;

    if (runtimeTarget === 'processMailOutbox' && (path.includes('/node_modules/@sports-alliance/sports-lib/')
      || path.includes('/node_modules/@google-cloud/tasks/') || path.includes('/lib/functions/src/admin/'))) return true;

    if ((runtimeTarget === 'scheduleSuuntoSleepSync' || runtimeTarget === 'scheduleSuuntoHealthSync') && (
      path.includes('/node_modules/@sports-alliance/sports-lib/')
      || path.includes('/node_modules/@google-cloud/tasks/')
      || path.endsWith('/lib/functions/src/sleep/queue.js')
      || path.endsWith('/lib/functions/src/sleep/coros-polling.js')
    )) return true;

    if (runtimeTarget === 'observeDerivedMetricsHealth' && (
      path.includes('/node_modules/@sports-alliance/sports-lib/')
      || path.includes('/node_modules/@google-cloud/tasks/')
      || path.endsWith('/lib/functions/src/derived-metrics/derived-metrics.service.js')
      || path.endsWith('/lib/functions/src/shared/cloud-tasks.js')
    )) return true;

    if (runtimeTarget && DERIVED_SOURCE_TRIGGER_TARGETS.has(runtimeTarget) && (
      path.includes('/node_modules/@sports-alliance/sports-lib/')
      || path.includes('/node_modules/@google-cloud/tasks/')
      || path.includes('/lib/functions/src/training-load/')
      || path.endsWith('/lib/functions/src/derived-metrics/derived-metrics-source-handler.js')
      || path.endsWith('/lib/functions/src/derived-metrics/derived-metrics.service.js')
      || path.endsWith('/lib/functions/src/shared/cloud-tasks.js')
    )) return true;

    if (
      (path.includes('/node_modules/@genkit-ai/') && !assistantTarget)
      || (path.includes('/node_modules/genkit/') && !assistantTarget)
      || (path.includes('/node_modules/@google-cloud/bigquery/') && !adminTarget?.allowsBigQuery)
      || (path.includes('/lib/functions/src/mcp/')
        && !assistantTarget && !derivedRefreshTarget && !mcpTarget && !adminTarget?.allowsMcp)
    ) return true;

    if (!path.includes('/lib/functions/src/admin/')) return false;

    if (adminTarget) {
      return !(
        path.endsWith('/lib/functions/src/admin/handlers/' + adminTarget.ownerModule + '.js')
        || path.includes('/lib/functions/src/admin/shared/')
        || (adminTarget.ownerModule === 'queues.handlers'
          && path.endsWith('/lib/functions/src/admin/handlers/training-delivery-queue.stats.js'))
      );
    }

    return !marketingTarget || !(
      path.includes('/lib/functions/src/admin/marketing/')
      || path.endsWith('/lib/functions/src/admin/shared/subscription.constants.js')
    );
  });

  if (runtimeTarget && OPTIMIZED_FUNCTION_TARGETS.includes(runtimeTarget)) {
    // Snapshot the isolated import graph above, then compare with discovery's
    // authoritative export. Importing the full entrypoint before that snapshot
    // would make every isolated target appear to load the entire application.
    const fullEntrypoint = module.require(
      resolve(__dirname, '..', 'full-entrypoint'),
    ) as Record<string, unknown>;

    matchesFullEntrypoint = entrypoint[runtimeTarget] === fullEntrypoint[runtimeTarget];
  }

  const result: ProbeResult = {
    target,
    exports,
    matchesFullEntrypoint,
    preservesHandlerIdentity,
    forbiddenModules,
    isolatedRuntimeContracts,
  };

  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const execute = promisify(execFile);

async function runProbe(target: string, discoveryMode: DiscoveryMode = 'none'): Promise<ProbeResult> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GCLOUD_PROJECT: process.env.GCLOUD_PROJECT || 'quantified-self-io',
  };

  delete env.FUNCTIONS_CONTROL_API;
  delete env.FUNCTIONS_MANIFEST_OUTPUT_PATH;

  if (target === NO_TARGET) {
    delete env.FUNCTION_TARGET;
  } else {
    env.FUNCTION_TARGET = target;
  }

  if (discoveryMode === 'control-api') {
    env.FUNCTIONS_CONTROL_API = 'true';
  } else if (discoveryMode === 'manifest-output') {
    env.FUNCTIONS_MANIFEST_OUTPUT_PATH = '/tmp/functions.yaml';
  }

  const child = await execute(process.execPath, [__filename, '--probe', target], {
    cwd: resolve(__dirname, '..', '..', '..', '..'),
    env,
    encoding: 'utf8',
  });

  return JSON.parse(child.stdout.trim()) as ProbeResult;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function checkSecretBindingsWithInheritedTarget(target: string): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...process.env, FUNCTION_TARGET: target };
  // Exercise the standalone predeploy check without letting the caller's
  // discovery mode hide an inherited-target regression.
  delete env.FUNCTIONS_CONTROL_API;
  delete env.FUNCTIONS_MANIFEST_OUTPUT_PATH;

  await execute(process.execPath, [resolve(__dirname, 'check-secret-bindings.js')], {
    cwd: resolve(__dirname, '..', '..', '..', '..'),
    env,
    encoding: 'utf8',
  }).catch(error => {
    throw new Error(`Secret-binding validation failed with inherited ${target}: ${error.message}`);
  });
}

async function loadFirebaseManifest(): Promise<DiscoveredStack> {
  delete process.env.FUNCTION_TARGET;
  delete process.env.FUNCTIONS_MANIFEST_OUTPUT_PATH;
  process.env.FUNCTIONS_CONTROL_API = 'true';
  process.env.GCLOUD_PROJECT ||= 'quantified-self-io';
  process.env.FIREBASE_CONFIG ||= JSON.stringify({
    projectId: process.env.GCLOUD_PROJECT,
    databaseURL: `https://${process.env.GCLOUD_PROJECT}.firebaseio.com`,
  });
  const functionsDirectory = resolve(__dirname, '..', '..', '..', '..');

  const runtimeLoader = module.require(resolve(
    functionsDirectory,
    'node_modules',
    'firebase-functions',
    'lib',
    'runtime',
    'loader.js',
  )) as {
    loadStack: (directory: string) => Promise<DiscoveredStack>;
  };

  return runtimeLoader.loadStack(functionsDirectory);
}

async function verifyFullDiscovery(): Promise<ProbeResult> {
  const discovery = await runProbe(NO_TARGET);
  assert(discovery.matchesFullEntrypoint, 'Discovery exports do not match the complete entrypoint.');
  assert(!discovery.exports.includes('garminWebhookProbe'), 'The retired Garmin probe is still exported.');
  assert(
    discovery.exports.length === EXPECTED_FULL_EXPORT_COUNT,
    `Expected ${EXPECTED_FULL_EXPORT_COUNT} discovery exports, found ${discovery.exports.length}.`,
  );
  assert(arraysEqual(sortedKeys(discovery.isolatedRuntimeContracts),
    [...RUNTIME_CONTRACT_TARGETS].sort()),
  'Full discovery is missing an isolated runtime contract.');

  assert(arraysEqual(discovery.exports, [...OPTIMIZED_FUNCTION_TARGETS].sort()),
    'Every discovered function must have an isolated loader; remove stale loaders too.');

  return discovery;
}

async function verifyDiscoveryOverrides(discovery: ProbeResult): Promise<void> {
  const unknown = await runProbe(UNKNOWN_TARGET);
  assert(unknown.matchesFullEntrypoint, 'An unknown runtime target did not use the complete entrypoint.');
  assert(
    arraysEqual(discovery.exports, unknown.exports),
    'Unknown-target exports differ from discovery exports.',
  );

  const canaryTarget = OPTIMIZED_FUNCTION_TARGETS[0];
  assert(canaryTarget, 'The optimized target registry is empty.');

  for (const target of [
    'linkExistingStripeCustomer',
    ...BILLING_TARGETS,
    ...Object.keys(BILLING_SUPPORT_TARGET_METADATA),
    ...CONNECTION_HISTORY_TARGETS,
    ...PROVIDER_CONNECTION_AND_HEALTH_TARGETS,
    ...Object.keys(GEN1_DISPATCHER_METADATA),
    ...Object.keys(INGESTION_TARGET_METADATA),
    ...Object.keys(SCHEDULED_MAINTENANCE_TARGET_METADATA),
    ...Object.keys(ADMIN_TARGET_METADATA),
    ...TRAINING_TARGET_METADATA.keys(),
  ]) {
    assert(OPTIMIZED_FUNCTION_TARGETS.includes(target), `${target} is missing its isolated loader.`);
  }

  await runProbes([
    canaryTarget,
    'generateDayWorkout', 'generateBenchmarkAnalysis', 'prepareBenchmarkEvidence', 'assistantChat', 'cancelAssistantChat', 'getMcpAuthorizationRequest', 'deleteSelf', 'wahooAPIWebhook',
    'getGoogleHealthAPIAuthRequestTokenRedirectURI', 'requestAndSetGoogleHealthAPIAccessToken', 'deauthorizeGoogleHealthAPI', 'addGoogleHealthAPIHistoryToQueue',
    'processMailOutbox', 'sendRegistrationWelcomeEmail', 'saveTimelineNote', 'deleteTimelineNote',
    'saveManualHealthMeasurement', 'deleteManualHealthMeasurement',
    ...Object.keys(BILLING_SUPPORT_TARGET_METADATA),
    'impersonateUser',
    ...CONNECTION_HISTORY_TARGETS,
    ...PROVIDER_CONNECTION_AND_HEALTH_TARGETS,
    ...QUEUE_AND_CLEANUP_TARGETS,
    ...Object.keys(GEN1_DISPATCHER_METADATA),
    'manageDemoAccounts', 'processDemoAccount', 'recoverDemoAccounts',
    'listUsers',
    'scheduleAdminDashboardSnapshot',
    'grantAdminSubscriptionGift',
  ], async target => {
    for (const discoveryMode of ['control-api', 'manifest-output'] as const) {
      const guardedDiscovery = await runProbe(target, discoveryMode);
      assert(
        guardedDiscovery.matchesFullEntrypoint
          && arraysEqual(discovery.exports, guardedDiscovery.exports),
        `Firebase ${discoveryMode} discovery honored an inherited FUNCTION_TARGET=${target}.`,
      );
      assert(isDeepStrictEqual(guardedDiscovery.isolatedRuntimeContracts,
        discovery.isolatedRuntimeContracts),
      `Firebase ${discoveryMode} discovery changed runtime metadata with inherited ${target}.`);
    }
  });
}

async function verifyIsolatedTargets(discovery: ProbeResult): Promise<void> {
  await runProbes(OPTIMIZED_FUNCTION_TARGETS, async target => {
    const optimized = await runProbe(target);
    assert(
      arraysEqual(optimized.exports, [target]),
      `${target} exposed unexpected exports: ${optimized.exports.join(', ')}`,
    );
    assert(optimized.preservesHandlerIdentity, `${target} did not preserve its Firebase handler object.`);
    assert(optimized.matchesFullEntrypoint, `${target} differs from the full-entrypoint handler.`);

    if (RUNTIME_CONTRACT_TARGETS.includes(target)) {
      assert(isDeepStrictEqual(optimized.isolatedRuntimeContracts[target],
        discovery.isolatedRuntimeContracts[target]),
      `${target} isolated runtime endpoint/trigger metadata differs from fresh full discovery.`);
    }

    assert(
      optimized.forbiddenModules.length === 0,
      `${target} loaded unrelated modules: ${optimized.forbiddenModules.join(', ')}`,
    );
  });
}

async function verifySecretBindingsAndManifest(discovery: ProbeResult): Promise<void> {
  await runProbes([
    'generateDayWorkout', 'generateBenchmarkAnalysis', 'prepareBenchmarkEvidence', 'assistantChat', 'cancelAssistantChat', 'getMcpAuthorizationRequest', 'deleteSelf', 'wahooAPIWebhook',
    'getGoogleHealthAPIAuthRequestTokenRedirectURI', 'requestAndSetGoogleHealthAPIAccessToken', 'deauthorizeGoogleHealthAPI', 'addGoogleHealthAPIHistoryToQueue',
    'processMailOutbox', 'sendRegistrationWelcomeEmail', 'saveTimelineNote', 'deleteTimelineNote',
    'saveManualHealthMeasurement', 'deleteManualHealthMeasurement',
    'linkExistingStripeCustomer',
    ...Object.keys(BILLING_SUPPORT_TARGET_METADATA),
    ...CONNECTION_HISTORY_TARGETS,
    ...PROVIDER_CONNECTION_AND_HEALTH_TARGETS,
    ...Object.keys(GEN1_DISPATCHER_METADATA),
    ...Object.keys(INGESTION_TARGET_METADATA),
    ...Object.keys(SCHEDULED_MAINTENANCE_TARGET_METADATA),
    ...Object.keys(ADMIN_TARGET_METADATA),
  ], checkSecretBindingsWithInheritedTarget);

  const stack = await loadFirebaseManifest();
  const endpointNames = Object.keys(stack.endpoints).sort();
  const adminExports = Object.keys(module.require(resolve(__dirname, '..', 'admin')) as Record<string, unknown>);

  for (const target of adminExports) {
    assert(OPTIMIZED_FUNCTION_TARGETS.includes(target), target + ' is missing its isolated admin loader.');
    assert(stack.endpoints[target] !== undefined, target + ' is missing from Firebase discovery.');
  }

  assert(
    arraysEqual(discovery.exports, endpointNames),
    'Firebase manifest endpoints differ from the complete discovery exports.',
  );
  assert(!('projectEventTagCatalog' in stack.endpoints), 'Retired event tag trigger is still exported.');

  for (const [name, endpoint] of Object.entries(stack.endpoints)) {
    const expectedRegion = BILLING_SUPPORT_TARGET_METADATA[name]?.region ?? 'europe-west3';

    if (expectedRegion !== 'europe-west3' || !arraysEqual(endpoint.region || [], [expectedRegion])) {
      throw new Error(`${name} must deploy exclusively to Frankfurt.`);
    }
  }

  const accountCleanup = stack.endpoints.cleanupUserAccounts;
  assert(accountCleanup?.platform === 'gcfv1' && accountCleanup.entryPoint === 'cleanupUserAccounts',
    'Account cleanup must retain its existing Gen 1 Auth owner.');
  assert(arraysEqual(accountCleanup.region || [], ['europe-west3'])
    && accountCleanup.availableMemoryMb === 1024 && accountCleanup.timeoutSeconds === 540,
  'Account cleanup region, memory or timeout changed.');
  assert(accountCleanup.eventTrigger?.eventType === 'providers/firebase.auth/eventTypes/user.delete'
    && accountCleanup.eventTrigger.retry === true,
  'Account cleanup Auth deletion trigger or retries changed.');
  assert(arraysEqual((accountCleanup.secretEnvironmentVariables || []).map(secret => secret.key || '').sort(),
    ACCOUNT_CLEANUP_SECRETS), 'Account cleanup secret bindings changed.');

  for (const target of OPTIMIZED_FUNCTION_TARGETS) {
    const endpoint = stack.endpoints[target];
    const billingSupport = BILLING_SUPPORT_TARGET_METADATA[target];

    const expectedPlatform = target === 'receiveSuunto247Data' || target === 'receiveGarminAPIHealthData'
      || DispatcherMetadataByTarget.get(target) || REMAINING_GEN1_TARGETS.has(target)
      ? 'gcfv1' : billingSupport?.platform || 'gcfv2';

    assert(endpoint?.platform === expectedPlatform, `${target} runtime generation changed.`);
    assert(endpoint.entryPoint === target.replace(/-/g, '.'), `${target} entrypoint metadata changed.`);

    const secretKeys = (endpoint.secretEnvironmentVariables || [])
      .map(secret => secret.key || '')
      .sort();

    if (target === 'manageDemoAccounts') {
      assert(endpoint.callableTrigger && endpoint.availableMemoryMb === 1024 && endpoint.timeoutSeconds === 300
        && endpoint.concurrency === 2 && !secretKeys.length, 'Demo admin boundary changed.');
    } else if (target === 'processDemoAccount') {
      assert(endpoint.taskQueueTrigger?.retryConfig?.maxAttempts === 10 && endpoint.availableMemoryMb === 2048
        && endpoint.timeoutSeconds === 600 && endpoint.maxInstances === 2 && endpoint.concurrency === 1
        && !secretKeys.length, 'Demo worker limits changed.');
    } else if (target === 'recoverDemoAccounts') {
      assert(endpoint.scheduleTrigger?.schedule === 'every 5 minutes' && endpoint.scheduleTrigger.timeZone === 'UTC'
        && endpoint.maxInstances === 1 && endpoint.availableMemoryMb === 1024 && endpoint.timeoutSeconds === 240
        && !secretKeys.length, 'Demo recovery schedule changed.');
    } else if (billingSupport) {
      for (const [property, expected] of Object.entries({
        availableMemoryMb: billingSupport.memoryMb,
        timeoutSeconds: billingSupport.timeoutSeconds,
        concurrency: billingSupport.concurrency,
        minInstances: billingSupport.minInstances,
        maxInstances: billingSupport.maxInstances,
      })) {
        const actual = endpoint[property as keyof DiscoveredEndpoint];
        assert(expected == null ? isDefaultRuntimeValue(actual) : actual === expected,
          `${target} ${property} changed.`);
      }

      assert(arraysEqual(secretKeys, billingSupport.secrets), `${target} secret bindings changed.`);

      const triggers = ['callableTrigger', 'scheduleTrigger', 'eventTrigger', 'httpsTrigger', 'taskQueueTrigger']
        .filter(key => endpoint[key as keyof DiscoveredEndpoint] !== undefined);

      assert(arraysEqual(triggers, [`${billingSupport.trigger}Trigger`]), `${target} trigger kind changed.`);

      if (billingSupport.trigger === 'schedule') {
        assert(endpoint.scheduleTrigger?.schedule === 'every 24 hours', `${target} schedule changed.`);

        if (target === 'processInactiveAccounts') {
          assert(endpoint.scheduleTrigger?.retryConfig?.retryCount === 0, 'Inactivity scheduler must not retry ambiguous deletion calls.');
        }
      } else if (target === 'continueInactiveAccounts') {
        assert(endpoint.eventTrigger?.eventType === 'google.cloud.firestore.document.v1.created'
          && endpoint.eventTrigger.eventFilters?.document === 'configuration/inactiveAccounts/work/continuation'
          && endpoint.eventTrigger.retry === true, 'Inactivity continuation trigger changed.');
      } else if (target === 'onSubscriptionUpdated') {
        assert(endpoint.eventTrigger?.eventType === 'google.cloud.firestore.document.v1.written'
          && endpoint.eventTrigger.eventFilterPathPatterns?.document === 'customers/{uid}/subscriptions/{subscriptionId}'
          && endpoint.eventTrigger.retry === true, `${target} subscription event contract changed.`);
      }
    } else if (BILLING_TARGETS.includes(target)) {
      const callable = target === 'createStripePortalLink' || target.startsWith('ext-');
      const webhook = target === 'stripeBillingWebhook';
      const task = target === 'processStripeBillingTask';
      assert(endpoint.availableMemoryMb === 512 && endpoint.timeoutSeconds === (callable || webhook ? 60 : 300), `${target} billing runtime changed.`);
      assert(arraysEqual(secretKeys, callable || task ? ['STRIPE_BILLING_KEY'] : webhook ? ['STRIPE_BILLING_WEBHOOK_SECRET'] : []), `${target} billing secrets changed.`);

      if (callable) assert(endpoint.callableTrigger !== undefined, `${target} callable changed.`);
      else if (webhook) assert(endpoint.httpsTrigger !== undefined, `${target} webhook changed.`);
      else if (task) {
        assert(endpoint.taskQueueTrigger?.retryConfig?.maxAttempts === 20
          && endpoint.taskQueueTrigger.retryConfig.minBackoffSeconds === 900
          && endpoint.taskQueueTrigger.retryConfig.maxBackoffSeconds === 14400
          && endpoint.taskQueueTrigger.retryConfig.maxDoublings === 4
          && endpoint.taskQueueTrigger.rateLimits?.maxConcurrentDispatches === 10
          && endpoint.taskQueueTrigger.rateLimits?.maxDispatchesPerSecond === 10
          && endpoint.concurrency === 1, 'Billing task retry/rate contract changed.');
      } else if (target === 'recoverStripeBillingJobs') assert(endpoint.scheduleTrigger?.schedule === '*/30 * * * *', 'Billing recovery schedule changed.');
      else {
        const events: Record<string, [string, string]> = {
          createStripeCheckoutSession: ['created', 'customers/{uid}/checkout_sessions/{requestId}'],
          dispatchStripeBillingJob: ['written', 'stripeBillingJobs/{id}'],
          deleteStripeCustomerOnDocumentDeleted: ['deleted', 'customers/{uid}'],
        };

        assert(endpoint.eventTrigger?.eventType === `google.cloud.firestore.document.v1.${events[target][0]}`
          && endpoint.eventTrigger.eventFilterPathPatterns?.document === events[target][1]
          && endpoint.eventTrigger.retry === true, `${target} billing event contract changed.`);
      }
    } else if (target === 'linkExistingStripeCustomer') {
      assert(endpoint.availableMemoryMb === 512 && isDefaultRuntimeValue(endpoint.timeoutSeconds),
        `${target} memory or timeout changed.`);
      assert(endpoint.callableTrigger !== undefined && endpoint.httpsTrigger === undefined
        && endpoint.eventTrigger === undefined && endpoint.taskQueueTrigger === undefined,
      `${target} callable trigger changed.`);
      assert(arraysEqual(secretKeys, ['STRIPE_SECRET_KEY']), `${target} secret bindings changed.`);
      assert(isDefaultRuntimeValue(endpoint.minInstances) && isDefaultRuntimeValue(endpoint.maxInstances)
        && isDefaultRuntimeValue(endpoint.concurrency), `${target} scaling settings changed.`);
    } else if (target === 'mcpApi') {
      assert(endpoint.availableMemoryMb === 1024, `${target} memory configuration changed.`);
      assert(endpoint.timeoutSeconds === 120, `${target} timeout configuration changed.`);
      assert(endpoint.concurrency === 4
        && JSON.stringify(endpoint.minInstances) === 'null'
        && JSON.stringify(endpoint.maxInstances) === 'null',
      `${target} instance settings changed.`);

      if (!arraysEqual(secretKeys, ['GEMINI_API_KEY', 'MAPBOX_ACCESS_TOKEN', 'SUUNTOAPP_GUIDE_OWNER'])) throw new Error(`${target} secret bindings changed.`);
      assert(endpoint.httpsTrigger !== undefined
        && endpoint.callableTrigger === undefined
        && endpoint.eventTrigger === undefined
        && endpoint.taskQueueTrigger === undefined
        && endpoint.scheduleTrigger === undefined,
      `${target} HTTP trigger changed.`);
    } else if (target === 'receiveSuunto247Data') {
      assert(endpoint.availableMemoryMb === 512, `${target} memory configuration changed.`);
      assert(endpoint.timeoutSeconds === 60, `${target} timeout configuration changed.`);
      assert(JSON.stringify(endpoint.minInstances) === 'null'
        && JSON.stringify(endpoint.maxInstances) === 'null'
        && endpoint.concurrency === undefined,
      `${target} instance settings changed.`);
      assert(arraysEqual(secretKeys, ['SUUNTOAPP_NOTIFICATION_SECRET']), `${target} secret bindings changed.`);
      assert(endpoint.httpsTrigger !== undefined
        && endpoint.callableTrigger === undefined
        && endpoint.eventTrigger === undefined
        && endpoint.taskQueueTrigger === undefined
        && endpoint.scheduleTrigger === undefined,
      `${target} HTTP trigger changed.`);
    } else if (target === 'receiveGarminAPIHealthData') {
      assert(endpoint.availableMemoryMb === 512, `${target} memory configuration changed.`);
      assert(endpoint.timeoutSeconds === 60, `${target} timeout configuration changed.`);
      assert(endpoint.cpu === undefined
        && JSON.stringify(endpoint.minInstances) === 'null'
        && JSON.stringify(endpoint.maxInstances) === 'null'
        && endpoint.concurrency === undefined,
      `${target} CPU or instance settings changed.`);
      assert(arraysEqual(secretKeys, ['GARMINAPI_WEBHOOK_SECRET']), `${target} secret bindings changed.`);
      assert(JSON.stringify(endpoint.httpsTrigger) === '{}'
        && endpoint.callableTrigger === undefined
        && endpoint.eventTrigger === undefined
        && endpoint.taskQueueTrigger === undefined
        && endpoint.scheduleTrigger === undefined,
      `${target} HTTP trigger or invoker configuration changed.`);
    } else if (CONNECTION_PROJECTION_TARGET_DOCUMENTS[target]) {
      assert(endpoint.availableMemoryMb === 512, `${target} memory configuration changed.`);
      assert(JSON.stringify(endpoint.timeoutSeconds) === 'null', `${target} timeout configuration changed.`);
      assert(endpoint.cpu === undefined
        && endpoint.concurrency === 10
        && endpoint.maxInstances === 20
        && JSON.stringify(endpoint.minInstances) === 'null',
      `${target} CPU or instance settings changed.`);
      assert(secretKeys.length === 0, `${target} secret bindings changed.`);
      assert(endpoint.eventTrigger?.eventType === 'google.cloud.firestore.document.v1.written'
        && endpoint.eventTrigger.eventFilterPathPatterns?.document === CONNECTION_PROJECTION_TARGET_DOCUMENTS[target]
        && endpoint.eventTrigger.retry === true,
      `${target} Firestore trigger or retry configuration changed.`);
      assert(endpoint.callableTrigger === undefined
        && endpoint.httpsTrigger === undefined
        && endpoint.taskQueueTrigger === undefined
        && endpoint.scheduleTrigger === undefined,
      `${target} trigger kind changed.`);
    } else if (IngestionMetadataByTarget.get(target)) {
      const expected = IngestionMetadataByTarget.get(target)!;
      assert(endpoint.availableMemoryMb === expected.memoryMb, `${target} memory configuration changed.`);
      assert(JSON.stringify(endpoint.timeoutSeconds) === JSON.stringify(expected.timeoutSeconds),
        `${target} timeout configuration changed.`);
      assert(endpoint.cpu === expected.cpu, `${target} CPU configuration changed.`);
      assert(JSON.stringify(endpoint.concurrency) === JSON.stringify(expected.concurrency ?? null)
        && JSON.stringify(endpoint.maxInstances) === JSON.stringify(expected.maxInstances ?? null)
        && JSON.stringify(endpoint.minInstances) === 'null',
      `${target} instance settings changed.`);
      assert(arraysEqual(secretKeys, [...(expected.secrets || [])].sort()), `${target} secret bindings changed.`);

      const triggers = {
        http: endpoint.httpsTrigger,
        event: endpoint.eventTrigger,
        task: endpoint.taskQueueTrigger,
        callable: endpoint.callableTrigger,
        schedule: endpoint.scheduleTrigger,
      };

      assert(arraysEqual(Object.entries(triggers)
        .filter(([, trigger]) => trigger !== undefined)
        .map(([kind]) => kind), [expected.trigger]),
      `${target} trigger kind changed.`);

      if (expected.trigger === 'http') {
        assert(JSON.stringify(endpoint.httpsTrigger) === '{}', `${target} HTTP invoker configuration changed.`);
      } else if (expected.trigger === 'callable') {
        assert(endpoint.callableTrigger !== undefined, `${target} callable trigger changed.`);
      } else if (expected.trigger === 'event') {
        assert(endpoint.eventTrigger?.eventType === (expected.eventType ?? 'google.cloud.firestore.document.v1.created')
          && endpoint.eventTrigger.eventFilterPathPatterns?.document === expected.eventDocument
          && endpoint.eventTrigger.retry === (expected.eventRetry ?? true),
        `${target} Firestore trigger changed.`);
      } else {
        assert(endpoint.taskQueueTrigger?.retryConfig?.maxAttempts === (expected.maxAttempts ?? 10)
          && endpoint.taskQueueTrigger.retryConfig.maxDoublings === 4
          && JSON.stringify(endpoint.taskQueueTrigger.retryConfig.maxRetrySeconds) === 'null'
          && endpoint.taskQueueTrigger.retryConfig.minBackoffSeconds === 900
          && endpoint.taskQueueTrigger.retryConfig.maxBackoffSeconds === 14_400,
        `${target} task retry configuration changed.`);
        assert(JSON.stringify(endpoint.taskQueueTrigger?.rateLimits?.maxConcurrentDispatches)
          === JSON.stringify(expected.maxConcurrentDispatches ?? null)
          && JSON.stringify(endpoint.taskQueueTrigger?.rateLimits?.maxDispatchesPerSecond)
          === JSON.stringify(expected.maxDispatchesPerSecond ?? null),
        `${target} task rate limits changed.`);
      }
    } else if (DispatcherMetadataByTarget.get(target)) {
      const expected = DispatcherMetadataByTarget.get(target)!;
      assert(endpoint.availableMemoryMb === expected.memoryMb, `${target} memory configuration changed.`);
      assert(endpoint.timeoutSeconds === expected.timeoutSeconds, `${target} timeout configuration changed.`);
      assert(endpoint.cpu === undefined
        && endpoint.concurrency === undefined
        && JSON.stringify(endpoint.minInstances) === 'null'
        && endpoint.maxInstances === 1,
      `${target} CPU or instance settings changed.`);
      assert(secretKeys.length === 0, `${target} secret bindings changed.`);
      assert(endpoint.scheduleTrigger?.schedule === '*/30 * * * *'
        && JSON.stringify(endpoint.scheduleTrigger.timeZone) === 'null'
        && JSON.stringify(endpoint.scheduleTrigger.retryConfig) === JSON.stringify({
          retryCount: null, maxDoublings: null, maxRetryDuration: null,
          maxBackoffDuration: null, minBackoffDuration: null,
        }),
      `${target} schedule or retry configuration changed.`);
      assert(endpoint.callableTrigger === undefined
        && endpoint.httpsTrigger === undefined
        && endpoint.eventTrigger === undefined
        && endpoint.taskQueueTrigger === undefined,
      `${target} trigger kind changed.`);
    } else if (SCHEDULED_MAINTENANCE_TARGET_METADATA[target]) {
      const expected = SCHEDULED_MAINTENANCE_TARGET_METADATA[target];
      assert(endpoint.availableMemoryMb === (expected.memoryMb ?? 512), `${target} memory configuration changed.`);
      assert(endpoint.timeoutSeconds === expected.timeoutSeconds, `${target} timeout configuration changed.`);
      assert(endpoint.cpu === undefined, `${target} CPU configuration changed.`);
      assert(JSON.stringify(endpoint.concurrency) === 'null'
        && JSON.stringify(endpoint.minInstances) === 'null'
        && JSON.stringify(endpoint.maxInstances) === JSON.stringify(expected.maxInstances ?? null),
      `${target} instance settings changed.`);
      assert(arraysEqual(secretKeys, [...(expected.secrets || [])].sort()), `${target} secret bindings changed.`);
      assert(endpoint.scheduleTrigger?.schedule === (expected.schedule ?? 'every 30 minutes')
        && endpoint.scheduleTrigger.timeZone === expected.timeZone
        && JSON.stringify(endpoint.scheduleTrigger.retryConfig) === '{}',
      `${target} schedule or retry configuration changed.`);
      assert(endpoint.callableTrigger === undefined
        && endpoint.httpsTrigger === undefined
        && endpoint.eventTrigger === undefined
        && endpoint.taskQueueTrigger === undefined,
      `${target} trigger kind changed.`);
    } else if (target === 'reconcileTrainingPlanCleanup'
      || target === 'reconcileTrainingWorkoutExpiry' || target === 'reconcileTrainingBulkShift') {
      assert(endpoint.availableMemoryMb === 512, `${target} memory configuration changed.`);
      assert(endpoint.timeoutSeconds === 300, `${target} timeout configuration changed.`);
      assert(JSON.stringify(endpoint.concurrency) === 'null'
        && JSON.stringify(endpoint.maxInstances) === 'null'
        && JSON.stringify(endpoint.minInstances) === 'null',
      `${target} instance settings changed.`);
      assert(secretKeys.length === 0, `${target} secret bindings changed.`);

      const expectedSchedule = target === 'reconcileTrainingPlanCleanup' ? 'every 15 minutes'
        : target === 'reconcileTrainingWorkoutExpiry' ? '0 3 * * *' : 'every 5 minutes';

      assert(endpoint.scheduleTrigger?.schedule === expectedSchedule
        && endpoint.scheduleTrigger.timeZone === 'UTC'
        && JSON.stringify(endpoint.scheduleTrigger.retryConfig) === '{}',
      `${target} schedule changed.`);
    } else if (TRAINING_TARGET_METADATA.has(target)) {
      const expected = TRAINING_TARGET_METADATA.get(target)!;
      assert(endpoint.availableMemoryMb === expected.memoryMb, `${target} memory configuration changed.`);
      // Firebase's manifest uses ResetValue objects for unspecified numeric
      // options; their serialized value is null, which is what deployment sees.
      assert(JSON.stringify(endpoint.timeoutSeconds) === JSON.stringify(expected.timeoutSeconds),
        `${target} timeout configuration changed.`);
      assert(JSON.stringify(endpoint.concurrency) === JSON.stringify(expected.concurrency ?? null),
        `${target} concurrency changed.`);
      assert(JSON.stringify(endpoint.maxInstances) === JSON.stringify(expected.maxInstances ?? null),
        `${target} max instances changed.`);
      assert(JSON.stringify(endpoint.minInstances) === JSON.stringify(expected.minInstances ?? null),
        `${target} min instances changed.`);
      assert(arraysEqual(secretKeys, [...(expected.secrets || [])].sort()), `${target} secret bindings changed.`);

      if (expected.trigger === 'callable') {
        assert(endpoint.callableTrigger !== undefined, `${target} callable trigger changed.`);
      } else if (expected.trigger === 'event') {
        assert(
          endpoint.eventTrigger?.eventType === 'google.cloud.firestore.document.v1.written'
            && endpoint.eventTrigger.eventFilterPathPatterns?.document === expected.eventDocument
            && endpoint.eventTrigger.retry === true,
          `${target} Firestore trigger changed.`,
        );
      } else if (expected.trigger === 'schedule') {
        assert(endpoint.scheduleTrigger?.schedule === expected.schedule
          && endpoint.scheduleTrigger?.timeZone === expected.timeZone
          && JSON.stringify(endpoint.scheduleTrigger?.retryConfig) === JSON.stringify(expected.retryCount === undefined ? {} : { retryCount: expected.retryCount }),
        `${target} schedule changed.`);
      } else {
        assert(endpoint.taskQueueTrigger?.retryConfig?.maxAttempts === 10
          && endpoint.taskQueueTrigger.retryConfig.maxDoublings === 4
          && JSON.stringify(endpoint.taskQueueTrigger.retryConfig.maxRetrySeconds) === 'null'
          && endpoint.taskQueueTrigger.retryConfig.minBackoffSeconds === 900
          && endpoint.taskQueueTrigger.retryConfig.maxBackoffSeconds === 14_400,
        `${target} task retry configuration changed.`);
        const expectedRateLimit = target === 'processTrainingDeliveryTask' ? 10 : null;
        assert(
          JSON.stringify(endpoint.taskQueueTrigger?.rateLimits?.maxConcurrentDispatches) === JSON.stringify(expectedRateLimit)
            && JSON.stringify(endpoint.taskQueueTrigger?.rateLimits?.maxDispatchesPerSecond) === JSON.stringify(expectedRateLimit),
          `${target} task rate limits changed.`,
        );
      }
    } else if (ADMIN_TARGET_METADATA[target]) {
      const expected = ADMIN_TARGET_METADATA[target];
      assert(endpoint.availableMemoryMb === expected.memoryMb, target + ' memory configuration changed.');
      assert(JSON.stringify(endpoint.timeoutSeconds) === JSON.stringify(expected.timeoutSeconds),
        target + ' timeout configuration changed.');
      assert(endpoint.cpu === undefined
        && JSON.stringify(endpoint.concurrency) === 'null'
        && JSON.stringify(endpoint.minInstances) === 'null'
        && JSON.stringify(endpoint.maxInstances) === 'null',
      target + ' CPU or instance settings changed.');
      assert(arraysEqual(secretKeys, [...(expected.secrets || [])].sort()), target + ' secret bindings changed.');

      if (expected.trigger === 'schedule') {
        assert(endpoint.scheduleTrigger?.schedule === '10 0 * * *'
          && endpoint.scheduleTrigger.timeZone === 'UTC'
          && endpoint.scheduleTrigger.retryConfig?.retryCount === 3
          && endpoint.scheduleTrigger.retryConfig?.maxRetrySeconds === 21_600
          && endpoint.scheduleTrigger.retryConfig?.minBackoffSeconds === 60
          && endpoint.scheduleTrigger.retryConfig?.maxBackoffSeconds === 3_600,
        target + ' schedule or retry configuration changed.');
      } else {
        assert(JSON.stringify(endpoint.callableTrigger) === '{}', target + ' callable trigger changed.');
      }

      assert(endpoint.httpsTrigger === undefined
        && endpoint.eventTrigger === undefined
        && endpoint.taskQueueTrigger === undefined
        && (expected.trigger === 'callable' || endpoint.callableTrigger === undefined)
        && (expected.trigger === 'schedule' || endpoint.scheduleTrigger === undefined),
      target + ' trigger kind changed.');
    } else if (CONNECTION_HISTORY_TARGETS.has(target)) {
      const isTask = target === 'processConnectionHistoryTask';
      assert(isTask ? endpoint.availableMemoryMb === 512 : isDefaultRuntimeValue(endpoint.availableMemoryMb),
        `${target} memory configuration changed.`);
      assert(arraysEqual(secretKeys, isTask ? CONNECTION_HISTORY_TASK_SECRETS : []),
        `${target} secret bindings changed.`);

      if (isTask) {
        assert(endpoint.availableMemoryMb === 512 && endpoint.timeoutSeconds === 300,
          `${target} runtime limits changed.`);
        assert(endpoint.taskQueueTrigger?.rateLimits?.maxConcurrentDispatches === 1
          && endpoint.taskQueueTrigger.rateLimits.maxDispatchesPerSecond === 1
          && endpoint.taskQueueTrigger.retryConfig?.maxAttempts === 20
          && endpoint.taskQueueTrigger.retryConfig.minBackoffSeconds === 900
          && endpoint.taskQueueTrigger.retryConfig.maxBackoffSeconds === 14400,
        `${target} task pacing or retry policy changed.`);
      } else if (target === 'onConnectionHistoryImportWritten') {
        assert(isDefaultRuntimeValue(endpoint.timeoutSeconds)
          && endpoint.eventTrigger?.eventType === 'google.cloud.firestore.document.v1.written'
          && endpoint.eventTrigger.eventFilterPathPatterns?.document === 'connectionHistoryImports/{runId}'
          && endpoint.eventTrigger.retry === true,
        `${target} Firestore trigger changed.`);
      } else if (target === 'recoverConnectionHistoryImports') {
        assert(endpoint.timeoutSeconds === 120 && endpoint.scheduleTrigger?.schedule === '* * * * *',
          `${target} recovery schedule changed.`);
      } else {
        assert(isDefaultRuntimeValue(endpoint.timeoutSeconds)
          && endpoint.callableTrigger !== undefined, `${target} callable trigger changed.`);
      }
    } else if (target === 'processMailOutbox') {
      assert(endpoint.availableMemoryMb === 256 && endpoint.timeoutSeconds === 120, `${target} runtime configuration changed.`);
      assert(arraysEqual(secretKeys, ['MAIL_OUTBOX_SMTP']), `${target} secret bindings changed.`);
      assert(endpoint.eventTrigger?.eventType === 'google.cloud.firestore.document.v1.written'
        && endpoint.eventTrigger.eventFilterPathPatterns?.document === 'mail/{mailId}'
        && endpoint.eventTrigger.eventFilters?.database === '(default)'
        && endpoint.eventTrigger.retry === false, `${target} Firestore trigger changed.`);
    } else if (MARKETING_TARGETS.has(target)) {
      const expectedMemory = target === 'trackMarketingDelivery' || target === 'marketingUnsubscribe'
        ? 256 : 512;

      assert(endpoint.availableMemoryMb === expectedMemory, `${target} memory configuration changed.`);

      const expectedSecrets = MARKETING_SECRET_TARGETS.has(target)
        ? ['MARKETING_UNSUBSCRIBE_SIGNING_KEY'] : [];

      assert(arraysEqual(secretKeys, expectedSecrets), `${target} secret bindings changed.`);

      if (target === 'trackMarketingDelivery') {
        assert(
          endpoint.eventTrigger?.eventType === 'google.cloud.firestore.document.v1.updated'
            && endpoint.eventTrigger.eventFilterPathPatterns?.document === 'mail/{mailId}'
            && endpoint.eventTrigger.retry === false,
          `${target} Firestore trigger changed.`,
        );
      } else if (target === 'dispatchMarketingCampaigns') {
        assert(
          endpoint.scheduleTrigger?.schedule === 'every 5 minutes'
            && endpoint.scheduleTrigger.timeZone === 'UTC',
          `${target} schedule changed.`,
        );
      } else if (target === 'marketingUnsubscribe') {
        assert(endpoint.httpsTrigger !== undefined, `${target} HTTP trigger changed.`);
      } else {
        assert(endpoint.callableTrigger !== undefined, `${target} callable trigger changed.`);
      }
    } else if (target === 'stageAndroidProviderReturn') {
      assert(endpoint.availableMemoryMb === 256 && endpoint.timeoutSeconds === 15 && endpoint.maxInstances === 10,
        'Android provider callback HTTP limits changed.');
      assert(JSON.stringify(endpoint.httpsTrigger) === '{}' && secretKeys.length === 0,
        'Android provider callback must remain a secret-free HTTPS endpoint.');
    } else if (['getGoogleHealthAPIAuthRequestTokenRedirectURI', 'requestAndSetGoogleHealthAPIAccessToken', 'deauthorizeGoogleHealthAPI', 'addGoogleHealthAPIHistoryToQueue'].includes(target)) {
      const disconnect = target === 'deauthorizeGoogleHealthAPI';
      assert(!!endpoint.callableTrigger && endpoint.availableMemoryMb === 512 && endpoint.maxInstances === 10,
        target + ' callable configuration changed.');
      assert(disconnect ? endpoint.timeoutSeconds === 120 : isDefaultRuntimeValue(endpoint.timeoutSeconds),
        target + ' timeout changed.');
      const expectedSecrets = disconnect || target === 'addGoogleHealthAPIHistoryToQueue' ? [] : ['GOOGLE_HEALTH_CLIENT_ID', 'GOOGLE_HEALTH_CLIENT_SECRET'];

      if (!arraysEqual(secretKeys, expectedSecrets)) throw new Error(target + ' secret bindings changed.');
    } else if (target === 'getSuuntoAPIAuthRequestTokenRedirectURI'
      || target === 'requestAndSetSuuntoAPIAccessToken') {
      assert(endpoint.availableMemoryMb === 512, `${target} is no longer configured at 512 MiB.`);
      assert(
        arraysEqual(secretKeys, ['SUUNTOAPP_CLIENT_ID', 'SUUNTOAPP_CLIENT_SECRET']),
        `${target} secret bindings changed.`,
      );
    }
  }
}

function parseShard(args: readonly string[]): CheckShard {
  if (args.length === 0) return 'all';
  const [flag, shard] = args;

  if (args.length === 2 && flag === '--shard' && (shard === 'discovery' || shard === 'isolated')) {
    return shard;
  }

  throw new Error('Usage: entrypoint:check:compiled [--shard discovery|isolated]');
}

async function check(): Promise<void> {
  const shard = parseShard(process.argv.slice(2));
  const discovery = await verifyFullDiscovery();

  if (shard !== 'isolated') await verifyDiscoveryOverrides(discovery);

  if (shard !== 'discovery') await verifyIsolatedTargets(discovery);

  if (shard !== 'isolated') await verifySecretBindingsAndManifest(discovery);

  if (shard === 'discovery') {
    console.log(`Entrypoint discovery and secret bindings verified for ${discovery.exports.length} Firebase endpoints.`);
  } else if (shard === 'isolated') {
    console.log(`Entrypoint loading verified for ${OPTIMIZED_FUNCTION_TARGETS.length} isolated targets.`);
  } else {
    console.log(`Entrypoint loading verified: ${discovery.exports.length} Firebase endpoints and ${OPTIMIZED_FUNCTION_TARGETS.length} isolated targets.`);
  }
}

if (process.argv[2] === '--probe') {
  probe(process.argv[3] || NO_TARGET);
} else {
  const cache = mkdtempSync(resolve(tmpdir(), 'qs-entrypoint-'));
  process.env.NODE_COMPILE_CACHE = cache;
  console.log(`Checking entrypoints with up to ${PROBE_LIMIT} concurrent probes.`);
  check().finally(() => rmSync(cache, { recursive: true, force: true })).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
