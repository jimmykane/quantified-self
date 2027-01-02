type FunctionModule = Record<string, unknown>;

type ModuleLoader = () => FunctionModule;

const loadGoogleHealthWebhook = (): typeof import('./google-health/webhook') =>
  module.require('./google-health/webhook');

const loadGoogleHealthAuth = (): typeof import('./google-health/auth/wrapper') =>
  module.require('./google-health/auth/wrapper');

const loadDemoHandlers = (): typeof import('./demo/handlers') =>
  module.require('./demo/handlers');

const loadMarketingHandlers = (): typeof import('./admin/marketing/handlers') =>
  module.require('./admin/marketing/handlers');

const loadAdminUsersHandlers = (): typeof import('./admin/handlers/users.handlers') =>
  module.require('./admin/handlers/users.handlers');

const loadAdminQueuesHandlers = (): typeof import('./admin/handlers/queues.handlers') =>
  module.require('./admin/handlers/queues.handlers');

const loadAdminDashboardHistoryHandlers = (): typeof import('./admin/handlers/dashboard-history.handlers') =>
  module.require('./admin/handlers/dashboard-history.handlers');

const loadAdminTrendsHandlers = (): typeof import('./admin/handlers/trends.handlers') =>
  module.require('./admin/handlers/trends.handlers');

const loadAdminMaintenanceHandlers = (): typeof import('./admin/handlers/maintenance.handlers') =>
  module.require('./admin/handlers/maintenance.handlers');

const loadAdminImpersonationHandlers = (): typeof import('./admin/handlers/impersonation.handlers') =>
  module.require('./admin/handlers/impersonation.handlers');

const loadAdminSubscriptionGiftHandlers = (): typeof import('./admin/handlers/subscription-gifts.handlers') =>
  module.require('./admin/handlers/subscription-gifts.handlers');

const loadTrainingScheduleHistory = (): typeof import('./training-plans/history-callables') =>
  module.require('./training-plans/history-callables');

const loadTrainingDeliveryCommands = (): typeof import('./training-plans/delivery/commands') =>
  module.require('./training-plans/delivery/commands');

const loadTrainingDeliveryTasks = (): typeof import('./training-plans/delivery/tasks') =>
  module.require('./training-plans/delivery/tasks');

const loadTrainingDeliveryLifecycle = (): typeof import('./training-plans/delivery/lifecycle') =>
  module.require('./training-plans/delivery/lifecycle');

const loadDashboardDerivedMetricsTriggers = (): typeof import('./derived-metrics/derived-metrics.trigger') =>
  module.require('./derived-metrics/derived-metrics.trigger');

const loadSleepPolling = (): typeof import('./sleep/polling') =>
  module.require('./sleep/polling');

const loadServiceConnectionAccountProjection = (): typeof import('./service-connection-account-projection') =>
  module.require('./service-connection-account-projection');

const loadActivityImportDispatchers = (): typeof import('./queue') =>
  module.require('./queue');

const TARGET_LOADERS: Readonly<Record<string, ModuleLoader>> = Object.freeze({
  linkExistingStripeCustomer: (): typeof import('./stripe/claims') => module.require('./stripe/claims'),
  restoreUserClaims: (): typeof import('./stripe/claims') => module.require('./stripe/claims'),
  getUpcomingRenewalAmount: (): typeof import('./stripe/get-upcoming-renewal-amount') => module.require('./stripe/get-upcoming-renewal-amount'),
  onSubscriptionUpdated: (): typeof import('./stripe/subscriptions') => module.require('./stripe/subscriptions'),
  enforceSubscriptionLimits: (): typeof import('./schedule/enforce-subscription-limits') => module.require('./schedule/enforce-subscription-limits'),
  sendTestPushNotification: (): typeof import('./web-push') => module.require('./web-push'),
  // SAFETY: The owner module exports enrollAndroidNotificationDevice and the loader checks that name.
  enrollAndroidNotificationDevice: () => module.require('./web-push/android-enrollment') as FunctionModule,
  sendHistoryImportNotification: (): typeof import('./web-push/history') => module.require('./web-push/history'),
  queueTrainingSyncNotification: (): typeof import('./web-push/training-admission') => module.require('./web-push/training-admission'),
  queueActivitySendNotification: (): typeof import('./web-push/delivery-admission') => module.require('./web-push/delivery-admission'),
  queueAutomaticDeliveryNotification: (): typeof import('./web-push/delivery-admission') => module.require('./web-push/delivery-admission'),
  sendActivitySyncNotifications: (): typeof import('./web-push/activity') => module.require('./web-push/activity'),
  processInactiveAccounts: (): typeof import('./schedule/inactive-accounts') => module.require('./schedule/inactive-accounts'),
  continueInactiveAccounts: (): typeof import('./schedule/inactive-accounts') => module.require('./schedule/inactive-accounts'),
  getInactivityAdmin: (): typeof import('./admin/handlers/inactivity.handlers') => module.require('./admin/handlers/inactivity.handlers'),
  processMailOutbox: (): typeof import('./email/process-mail-outbox') => module.require('./email/process-mail-outbox'),
  checkSubscriptionNotifications: (): typeof import('./schedule/notifications') => module.require('./schedule/notifications'),
  cleanupStripeCustomer: (): typeof import('./stripe/cleanup') => module.require('./stripe/cleanup'),
  cleanupUserAccounts: (): typeof import('./users/cleanup') => module.require('./users/cleanup'),
  'createStripeCheckoutSession': (): typeof import('./stripe/billing/handlers') => module.require('./stripe/billing/handlers'),
  'createStripePortalLink': (): typeof import('./stripe/billing/handlers') => module.require('./stripe/billing/handlers'),
  'ext-firestore-stripe-payments-createPortalLink': (): typeof import('./stripe/billing/handlers') => module.require('./stripe/billing/handlers'),
  'stripeBillingWebhook': (): typeof import('./stripe/billing/handlers') => module.require('./stripe/billing/handlers'),
  'dispatchStripeBillingJob': (): typeof import('./stripe/billing/handlers') => module.require('./stripe/billing/handlers'),
  'recoverStripeBillingJobs': (): typeof import('./stripe/billing/handlers') => module.require('./stripe/billing/handlers'),
  'processStripeBillingTask': (): typeof import('./stripe/billing/handlers') => module.require('./stripe/billing/handlers'),
  'deleteStripeCustomerOnDocumentDeleted': (): typeof import('./stripe/billing/handlers') => module.require('./stripe/billing/handlers'),
  mcpApi: (): typeof import('./mcp/server') => module.require('./mcp/server'),
  stageAndroidProviderReturn: (): typeof import('./android-provider-return-handler') => module.require('./android-provider-return-handler'),
  getSuuntoAPIAuthRequestTokenRedirectURI:
    (): typeof import('./suunto/auth/wrapper') => module.require('./suunto/auth/wrapper'),
  requestAndSetSuuntoAPIAccessToken:
    (): typeof import('./suunto/auth/wrapper') => module.require('./suunto/auth/wrapper'),
  receiveSuunto247Data:
    (): typeof import('./sleep/webhooks') => module.require('./sleep/webhooks'),
  receiveGarminAPIHealthData:
    (): typeof import('./sleep/webhooks') => module.require('./sleep/webhooks'),
  projectSuuntoConnectionOnTokenWrite: loadServiceConnectionAccountProjection,
  projectGarminConnectionOnTokenWrite: loadServiceConnectionAccountProjection,
  processSleepSyncTask:
    (): typeof import('./tasks/sleep-sync-worker') => module.require('./tasks/sleep-sync-worker'),
  processGarminHealthBackfillTask:
    (): typeof import('./tasks/garmin-health-backfill-worker') => module.require('./tasks/garmin-health-backfill-worker'),
  dispatchSleepSyncQueue:
    (): typeof import('./sleep/dispatcher') => module.require('./sleep/dispatcher'),
  processWorkoutTask:
    (): typeof import('./tasks/workout-processor') => module.require('./tasks/workout-processor'),
  processSportsLibReparseTask:
    (): typeof import('./tasks/sports-lib-reparse-worker') => module.require('./tasks/sports-lib-reparse-worker'),
  processSportsLibReparseHeavyTask:
    (): typeof import('./tasks/sports-lib-reparse-worker') => module.require('./tasks/sports-lib-reparse-worker'),
  processSportsLibRouteReparseTask:
    (): typeof import('./tasks/sports-lib-route-reparse-worker') => module.require('./tasks/sports-lib-route-reparse-worker'),
  scheduleSportsLibReparseScan:
    (): typeof import('./schedule/sports-lib-reparse') => module.require('./schedule/sports-lib-reparse'),
  scheduleSportsLibRouteReparseScan:
    (): typeof import('./schedule/sports-lib-route-reparse') => module.require('./schedule/sports-lib-route-reparse'),
  parseGarminAPIActivityQueue: loadActivityImportDispatchers,
  parseSuuntoAppActivityQueue: loadActivityImportDispatchers,
  parseCOROSAPIWorkoutQueue: loadActivityImportDispatchers,
  googleHealthAPIWebhook: loadGoogleHealthWebhook,
  fanOutGoogleHealthWebhookIngress: loadGoogleHealthWebhook,
  parseGoogleHealthAPIWorkoutQueue: loadActivityImportDispatchers,
  parseWahooAPIWorkoutQueue: loadActivityImportDispatchers,
  processActivitySyncTask:
    (): typeof import('./tasks/activity-sync-worker') => module.require('./tasks/activity-sync-worker'),
  dispatchActivitySyncQueue:
    (): typeof import('./activity-sync/dispatcher') => module.require('./activity-sync/dispatcher'),
  processRouteSyncTask:
    (): typeof import('./tasks/route-sync-worker') => module.require('./tasks/route-sync-worker'),
  processRouteDeliverySyncTask:
    (): typeof import('./tasks/route-delivery-sync-worker') => module.require('./tasks/route-delivery-sync-worker'),
  dispatchRouteDeliverySyncQueue:
    (): typeof import('./route-delivery-sync/dispatcher') => module.require('./route-delivery-sync/dispatcher'),
  onSavedRouteNameUpdated:
    (): typeof import('./route-delivery-sync/saved-route-edits') => module.require('./route-delivery-sync/saved-route-edits'),
  cleanupRejectedRouteOriginalFile:
    (): typeof import('./routes/rejected-original-cleanup') => module.require('./routes/rejected-original-cleanup'),
  cleanupEventFile:
    (): typeof import('./events/cleanup') => module.require('./events/cleanup'),
  activitySendCommand: (): typeof import('./activity-send/commands') => module.require('./activity-send/commands'),
  uploadActivitySendFile: (): typeof import('./activity-send/upload') => module.require('./activity-send/upload'),
  admitActivitySend: (): typeof import('./activity-send/lifecycle') => module.require('./activity-send/lifecycle'),
  projectActivitySendDelivery: (): typeof import('./activity-send/lifecycle') => module.require('./activity-send/lifecycle'),
  cleanupActivitySends: (): typeof import('./activity-send/lifecycle') => module.require('./activity-send/lifecycle'),
  cleanupActivitySendOnDelete: (): typeof import('./activity-send/lifecycle') => module.require('./activity-send/lifecycle'),
  uploadActivity:
    (): typeof import('./events/upload-activity') => module.require('./events/upload-activity'),
  fanOutSuuntoHealthWebhookIngress:
    (): typeof import('./suunto/health-webhook-ingress') => module.require('./suunto/health-webhook-ingress'),
  dispatchGarminPingBatchOnWrite:
    (): typeof import('./sleep/garmin-ping-batch-dispatcher') => module.require('./sleep/garmin-ping-batch-dispatcher'),
  scheduleSuuntoHealthSync: loadSleepPolling,
  scheduleSuuntoSleepSync: loadSleepPolling,
  redriveRejectedRouteOriginalCleanup:
    (): typeof import('./routes/rejected-original-cleanup') => module.require('./routes/rejected-original-cleanup'),
  retryPendingServiceDisconnects:
    (): typeof import('./schedule/retry-pending-service-disconnects') => module.require('./schedule/retry-pending-service-disconnects'),
  manageDemoAccounts: loadDemoHandlers,
  processDemoAccount: loadDemoHandlers,
  recoverDemoAccounts: loadDemoHandlers,
  listUsers: loadAdminUsersHandlers,
  getUserCount: loadAdminUsersHandlers,
  getQueueStats: loadAdminQueuesHandlers,
  retrySportsLibReparseHeavyJob: loadAdminQueuesHandlers,
  setSportsLibReparseSettings:
    (): typeof import('./admin/handlers/reparse-settings.handlers') => module.require('./admin/handlers/reparse-settings.handlers'),
  getAdminDashboardHistory: loadAdminDashboardHistoryHandlers,
  scheduleAdminDashboardSnapshot: loadAdminDashboardHistoryHandlers,
  getSubscriptionHistoryTrend: loadAdminTrendsHandlers,
  getUserGrowthTrend: loadAdminTrendsHandlers,
  setMaintenanceMode: loadAdminMaintenanceHandlers,
  getMaintenanceStatus: loadAdminMaintenanceHandlers,
  impersonateUser: loadAdminImpersonationHandlers,
  stopImpersonation: loadAdminImpersonationHandlers,
  getFinancialStats:
    (): typeof import('./admin/handlers/financials.handlers') => module.require('./admin/handlers/financials.handlers'),
  previewAdminSubscriptionGift: loadAdminSubscriptionGiftHandlers,
  grantAdminSubscriptionGift: loadAdminSubscriptionGiftHandlers,
  listMarketingCampaigns: loadMarketingHandlers,
  saveMarketingCampaign: loadMarketingHandlers,
  cloneMarketingCampaign: loadMarketingHandlers,
  previewMarketingCampaign: loadMarketingHandlers,
  prepareMarketingCampaign: loadMarketingHandlers,
  setMarketingDailyCap: loadMarketingHandlers,
  sendMarketingTest: loadMarketingHandlers,
  changeMarketingCampaignStatus: loadMarketingHandlers,
  dispatchMarketingCampaigns: loadMarketingHandlers,
  trackMarketingDelivery: loadMarketingHandlers,
  marketingUnsubscribe: loadMarketingHandlers,
  processConnectionHistoryTask:
    (): typeof import('./connection-history/tasks') => module.require('./connection-history/tasks'),
  onConnectionHistoryImportWritten:
    (): typeof import('./connection-history/tasks') => module.require('./connection-history/tasks'),
  recoverConnectionHistoryImports:
    (): typeof import('./connection-history/tasks') => module.require('./connection-history/tasks'),
  retryConnectionHistoryImport:
    (): typeof import('./connection-history/tasks') => module.require('./connection-history/tasks'),
  reconcileTrainingPlanCleanup:
    (): typeof import('./training-plans/cleanup-worker') => module.require('./training-plans/cleanup-worker'),
  reconcileTrainingWorkoutExpiry:
    (): typeof import('./training-plans/cleanup-worker') => module.require('./training-plans/cleanup-worker'),
  reconcileTrainingBulkShift:
    (): typeof import('./training-plans/bulk-shift-worker') => module.require('./training-plans/bulk-shift-worker'),
  applyAssistantTrainingProposal:
    (): typeof import('./assistant/callable') => module.require('./assistant/callable'),
  ensureDerivedMetrics:
    (): typeof import('./derived-metrics/ensure-derived-metrics') => module.require('./derived-metrics/ensure-derived-metrics'),
  setTrainingBuildBenchmark:
    (): typeof import('./derived-metrics/set-training-build-benchmark') => module.require('./derived-metrics/set-training-build-benchmark'),
  mutateTrainingSchedule:
    (): typeof import('./training-plans/mutate-training-schedule') => module.require('./training-plans/mutate-training-schedule'),
  trainingPlanTemplates: (): typeof import('./training-plans/plan-template-callable') => module.require('./training-plans/plan-template-callable'),
  mutateWorkoutLibrary:
    (): typeof import('./training-plans/workout-library-callables') => module.require('./training-plans/workout-library-callables'),
  placeWorkoutLibrary:
    (): typeof import('./training-plans/workout-library-callables') => module.require('./training-plans/workout-library-callables'),
  getTrainingScheduleHistory: loadTrainingScheduleHistory,
  previewTrainingScheduleRestore: loadTrainingScheduleHistory,
  restoreTrainingScheduleRevision:
    (): typeof import('./training-plans/restore-callable') => module.require('./training-plans/restore-callable'),
  deleteTrainingPlan:
    (): typeof import('./training-plans/delete-training-plan-callable') => module.require('./training-plans/delete-training-plan-callable'),
  previewTrainingProviderDelivery: loadTrainingDeliveryCommands,
  mutateTrainingProviderDelivery: loadTrainingDeliveryCommands,
  processTrainingDeliveryTask: loadTrainingDeliveryTasks,
  onTrainingDeliveryQueued: loadTrainingDeliveryTasks,
  dispatchTrainingDelivery: loadTrainingDeliveryTasks,
  onTrainingDeliveryConnectionChanged: loadTrainingDeliveryLifecycle,
  onTrainingDeliveryEntitlementChanged: loadTrainingDeliveryLifecycle,
  onTrainingDeliveryGuideSettingsChanged: loadTrainingDeliveryLifecycle,
  onTrainingDeliveryOwnerUnitsChanged: loadTrainingDeliveryLifecycle,
  onDashboardDerivedMetricsActivityWrite: loadDashboardDerivedMetricsTriggers,
  onDashboardDerivedMetricsEventWrite: loadDashboardDerivedMetricsTriggers,
  onDashboardDerivedMetricsSleepWrite: loadDashboardDerivedMetricsTriggers,
  onTrainingLoadMetadataWrite: loadDashboardDerivedMetricsTriggers,
  onDashboardDerivedMetricsHealthWrite: loadDashboardDerivedMetricsTriggers,
  processDerivedMetricsTask:
    (): typeof import('./tasks/derived-metrics-worker') => module.require('./tasks/derived-metrics-worker'),
  processDerivedMetricsIngressTask:
    (): typeof import('./tasks/derived-metrics-ingress-worker') => module.require('./tasks/derived-metrics-ingress-worker'),
  observeDerivedMetricsHealth:
    (): typeof import('./derived-metrics/monitoring-schedule') => module.require('./derived-metrics/monitoring-schedule'),
  // All deployed functions have direct owner-module loaders. Keep the four
  // public callable aliases mapped to their original Firebase handler objects.
  addCOROSAPIHistoryToQueue: (): typeof import('./coros/history-to-queue') => module.require('./coros/history-to-queue'),
  addSuuntoAppHistoryToQueue: (): typeof import('./suunto/history-to-queue') => module.require('./suunto/history-to-queue'),
  addSuuntoAppRoutesToQueue: (): typeof import('./suunto/route-sync') => module.require('./suunto/route-sync'),
  addGoogleHealthAPIHistoryToQueue: loadGoogleHealthAuth,
  addWahooAPIHistoryToQueue: (): typeof import('./wahoo/history-to-queue') => module.require('./wahoo/history-to-queue'),
  generateDayWorkout: (): typeof import('./assistant/day-workout-callable') => module.require('./assistant/day-workout-callable'),
  // SAFETY: this owner module exports the callable target registered in the function manifest.
  generateBenchmarkAnalysis: () => module.require('./assistant/benchmark-analysis-callable') as FunctionModule,
  prepareBenchmarkEvidence: (): typeof import('./events/benchmark-evidence-callable') => module.require('./events/benchmark-evidence-callable'),
  assistantChat: (): typeof import('./assistant/callable') => module.require('./assistant/callable'),
  cancelAssistantChat: (): typeof import('./assistant/callable') => module.require('./assistant/callable'),
  backfillActivitySyncRoute: (): typeof import('./activity-sync/backfill') => module.require('./activity-sync/backfill'),
  backfillCorosAPISleep: (): typeof import('./sleep/backfill') => module.require('./sleep/backfill'),
  backfillGarminAPIActivities: (): typeof import('./garmin/backfill') => module.require('./garmin/backfill'),
  backfillGarminAPIHealth: (): typeof import('./sleep/backfill') => module.require('./sleep/backfill'),
  backfillRouteDeliverySyncRoute: (): typeof import('./route-delivery-sync/backfill') => module.require('./route-delivery-sync/backfill'),
  backfillSuuntoAppSleep: (): typeof import('./sleep/backfill') => module.require('./sleep/backfill'),
  cleanupRouteFiles: (): typeof import('./routes/cleanup') => module.require('./routes/cleanup'),
  createToolComparisonEvent: (): typeof import('./events/create-tool-comparison-event') => module.require('./events/create-tool-comparison-event'),
  deauthorizeCOROSAPI: (): typeof import('./coros/auth/wrapper') => module.require('./coros/auth/wrapper'),
  deauthorizeGarminAPI: (): typeof import('./garmin/auth/wrapper') => module.require('./garmin/auth/wrapper'),
  deauthorizeGarminAPIUsers: (): typeof import('./garmin/auth/wrapper') => module.require('./garmin/auth/wrapper'),
  deauthorizeSuuntoApp: (): typeof import('./suunto/auth/wrapper') => module.require('./suunto/auth/wrapper'),
  deauthorizeGoogleHealthAPI: loadGoogleHealthAuth,
  deauthorizeWahooAPI: (): typeof import('./wahoo/auth/wrapper') => module.require('./wahoo/auth/wrapper'),
  decideMcpAuthorization: (): typeof import('./mcp/callables') => module.require('./mcp/callables'),
  deleteManualHealthMeasurement: () => ({
    deleteManualHealthMeasurement: module.require('./health/manual-callable').deleteManualHealthMeasurementCallable,
  }),
  deleteSelf: (): typeof import('./user/user') => module.require('./user/user'),
  deleteTimelineNote: () => ({
    deleteTimelineNote: module.require('./timeline-notes/callable').deleteTimelineNoteCallable,
  }),
  disableActivitySyncRoutesOnCOROSTokenRootDelete: (): typeof import('./activity-sync/disconnect-routes') => module.require('./activity-sync/disconnect-routes'),
  disableActivitySyncRoutesOnGarminTokenRootDelete: (): typeof import('./activity-sync/disconnect-routes') => module.require('./activity-sync/disconnect-routes'),
  disableActivitySyncRoutesOnSuuntoTokenRootDelete: (): typeof import('./activity-sync/disconnect-routes') => module.require('./activity-sync/disconnect-routes'),
  disableActivitySyncRoutesOnWahooTokenRootDelete: (): typeof import('./activity-sync/disconnect-routes') => module.require('./activity-sync/disconnect-routes'),
  getAssistantConversation: (): typeof import('./assistant/callable') => module.require('./assistant/callable'),
  getAssistantQuotaStatus: (): typeof import('./assistant/callable') => module.require('./assistant/callable'),
  getCOROSAPIAuthRequestTokenRedirectURI: (): typeof import('./coros/auth/wrapper') => module.require('./coros/auth/wrapper'),
  getCOROSAPIBindingState: (): typeof import('./coros/binding-state') => module.require('./coros/binding-state'),
  getCOROSAPIWorkoutFileUploadStatus: (): typeof import('./coros/activities') => module.require('./coros/activities'),
  getGarminAPIAuthRequestTokenRedirectURI: (): typeof import('./garmin/auth/wrapper') => module.require('./garmin/auth/wrapper'),
  getGarminHealthSyncAvailability: (): typeof import('./garmin/health-availability') => module.require('./garmin/health-availability'),
  getMcpAuthorizationRequest: (): typeof import('./mcp/callables') => module.require('./mcp/callables'),
  getSuuntoHealthSyncAvailability: (): typeof import('./suunto/health-availability') => module.require('./suunto/health-availability'),
  getGoogleHealthAPIAuthRequestTokenRedirectURI: loadGoogleHealthAuth,
  getWahooAPIAuthRequestTokenRedirectURI: (): typeof import('./wahoo/auth/wrapper') => module.require('./wahoo/auth/wrapper'),
  getWahooAPIConnectionAccount: (): typeof import('./wahoo/auth/wrapper') => module.require('./wahoo/auth/wrapper'),
  getWahooAPIWorkoutFileUploadStatus: (): typeof import('./wahoo/activities') => module.require('./wahoo/activities'),
  importActivityToCOROSAPI: (): typeof import('./coros/activities') => module.require('./coros/activities'),
  importActivityToSuuntoApp: (): typeof import('./suunto/activities') => module.require('./suunto/activities'),
  importActivityToWahooAPI: (): typeof import('./wahoo/activities') => module.require('./wahoo/activities'),
  importRouteToCOROSAPI: (): typeof import('./coros/routes') => module.require('./coros/routes'),
  importRouteToGarminAPI: (): typeof import('./garmin/manual-route-upload') => module.require('./garmin/manual-route-upload'),
  importRouteToSuuntoApp: (): typeof import('./suunto/routes') => module.require('./suunto/routes'),
  importRouteToWahooAPI: (): typeof import('./wahoo/routes') => module.require('./wahoo/routes'),
  insertCOROSAPIWorkoutDataToQueue: (): typeof import('./coros/queue') => module.require('./coros/queue'),
  insertGarminAPIActivityFileToQueue: (): typeof import('./garmin/queue') => module.require('./garmin/queue'),
  insertSuuntoAppActivityToQueue: (): typeof import('./suunto/queue') => module.require('./suunto/queue'),
  insertSuuntoAppRouteToQueue: (): typeof import('./suunto/route-sync') => module.require('./suunto/route-sync'),
  listMcpConnections: (): typeof import('./mcp/callables') => module.require('./mcp/callables'),
  mergeEvents: (): typeof import('./events/merge-events') => module.require('./events/merge-events'),
  projectCOROSConnectionOnTokenWrite: (): typeof import('./service-connection-account-projection') => module.require('./service-connection-account-projection'),
  queryActivityHealthRange: (): typeof import('./health/activity-callable') => module.require('./health/activity-callable'),
  queryHealthRange: (): typeof import('./health/callable') => module.require('./health/callable'),
  getTrainingGoalsProgress: (): typeof import('./training-goals/callable') => module.require('./training-goals/callable'),
  receiveGarminAPIUserPermissions: (): typeof import('./garmin/auth/wrapper') => module.require('./garmin/auth/wrapper'),
  refreshCOROSAPIRefreshTokens: (): typeof import('./coros/tokens') => module.require('./coros/tokens'),
  refreshGarminAPIRefreshTokens: (): typeof import('./garmin/tokens') => module.require('./garmin/tokens'),
  refreshSuuntoAppRefreshTokens: (): typeof import('./suunto/tokens') => module.require('./suunto/tokens'),
  reprocessEvent: (): typeof import('./events/reprocess-event') => module.require('./events/reprocess-event'),
  reprocessRoute: (): typeof import('./routes/reprocess-route') => module.require('./routes/reprocess-route'),
  requestAndSetCOROSAPIAccessToken: (): typeof import('./coros/auth/wrapper') => module.require('./coros/auth/wrapper'),
  requestAndSetGarminAPIAccessToken: (): typeof import('./garmin/auth/wrapper') => module.require('./garmin/auth/wrapper'),
  requestAndSetGoogleHealthAPIAccessToken: loadGoogleHealthAuth,
  requestAndSetWahooAPIAccessToken: (): typeof import('./wahoo/auth/wrapper') => module.require('./wahoo/auth/wrapper'),
  resetAssistantConversation: (): typeof import('./assistant/callable') => module.require('./assistant/callable'),
  revokeMcpConnection: (): typeof import('./mcp/callables') => module.require('./mcp/callables'),
  saveManualHealthMeasurement: () => ({
    saveManualHealthMeasurement: module.require('./health/manual-callable').saveManualHealthMeasurementCallable,
  }),
  saveTimelineNote: () => ({
    saveTimelineNote: module.require('./timeline-notes/callable').saveTimelineNoteCallable,
  }),
  scheduleCOROSSleepSync: (): typeof import('./sleep/polling') => module.require('./sleep/polling'),
  sendRegistrationWelcomeEmail: (): typeof import('./email/registration-welcome') => module.require('./email/registration-welcome'),
  sendRoutesToService: (): typeof import('./routes/send-routes-to-service') => module.require('./routes/send-routes-to-service'),
  setEventSharing: (): typeof import('./events/set-event-sharing') => module.require('./events/set-event-sharing'),
  uploadRoute: (): typeof import('./routes/upload-route') => module.require('./routes/upload-route'),
  wahooAPIWebhook: (): typeof import('./wahoo/webhook') => module.require('./wahoo/webhook'),
});

export const OPTIMIZED_FUNCTION_TARGETS = Object.freeze(Object.keys(TARGET_LOADERS));

export function resolveRuntimeFunctionTarget(
  environment: Readonly<NodeJS.ProcessEnv>,
): string | undefined {
  // Firebase uses either of these modes while discovering the complete
  // deployment manifest. Ignore an inherited FUNCTION_TARGET so discovery can
  // never collapse the exported inventory to one optimized handler.
  if (
    environment.FUNCTIONS_CONTROL_API === 'true'
    || environment.FUNCTIONS_MANIFEST_OUTPUT_PATH
  ) {
    return undefined;
  }

  const target = environment.FUNCTION_TARGET?.trim();

  return target === 'ext.firestore.stripe.payments.createPortalLink'
    ? 'ext-firestore-stripe-payments-createPortalLink' : target || undefined;
}

export function loadFunctionTarget(
  target: string,
  targetLoaders: Readonly<Record<string, ModuleLoader>>,
): unknown | undefined {
  const loader = Object.prototype.hasOwnProperty.call(targetLoaders, target)
    ? targetLoaders[target]
    : undefined;

  if (!loader) return undefined;

  const handler = loader()[target];

  if (!handler) {
    throw new Error(`Function target "${target}" was not exported by its configured module.`);
  }

  return handler;
}

export function loadOptimizedFunctionTarget(target: string): unknown | undefined {
  return loadFunctionTarget(target, TARGET_LOADERS);
}
