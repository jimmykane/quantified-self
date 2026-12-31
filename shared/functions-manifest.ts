export const FUNCTIONS_REGION = 'europe-west3';

export const SPORTS_LIB_REPARSE_HEAVY_TASK_FUNCTION_NAME = 'processSportsLibReparseHeavyTask';
export const RETRY_SPORTS_LIB_REPARSE_HEAVY_JOB_FUNCTION_NAME = 'retrySportsLibReparseHeavyJob';
export const MERGE_EVENTS_CLIENT_TIMEOUT_MS = 61 * 60 * 1000;
export const COROS_HISTORY_IMPORT_CLIENT_TIMEOUT_MS = 310_000;

export const FUNCTIONS_MANIFEST = {
    getInactivityAdmin: { name: 'getInactivityAdmin', region: FUNCTIONS_REGION },
    // Admin Functions
    listMarketingCampaigns: { name: 'listMarketingCampaigns', region: FUNCTIONS_REGION },
    saveMarketingCampaign: { name: 'saveMarketingCampaign', region: FUNCTIONS_REGION },
    cloneMarketingCampaign: { name: 'cloneMarketingCampaign', region: FUNCTIONS_REGION },
    previewMarketingCampaign: { name: 'previewMarketingCampaign', region: FUNCTIONS_REGION },
    prepareMarketingCampaign: { name: 'prepareMarketingCampaign', region: FUNCTIONS_REGION, clientTimeoutMs: 560_000 },
    setMarketingDailyCap: { name: 'setMarketingDailyCap', region: FUNCTIONS_REGION },
    sendMarketingTest: { name: 'sendMarketingTest', region: FUNCTIONS_REGION },
    changeMarketingCampaignStatus: { name: 'changeMarketingCampaignStatus', region: FUNCTIONS_REGION, clientTimeoutMs: 560_000 },

    manageDemoAccounts: { name: 'manageDemoAccounts', region: FUNCTIONS_REGION },
    listUsers: { name: 'listUsers', region: FUNCTIONS_REGION },
    getQueueStats: { name: 'getQueueStats', region: FUNCTIONS_REGION },
    setSportsLibReparseSettings: { name: 'setSportsLibReparseSettings', region: FUNCTIONS_REGION },
    getUserCount: { name: 'getUserCount', region: FUNCTIONS_REGION },
    getAdminDashboardHistory: { name: 'getAdminDashboardHistory', region: FUNCTIONS_REGION },
    scheduleAdminDashboardSnapshot: { name: 'scheduleAdminDashboardSnapshot', region: FUNCTIONS_REGION },
    getSubscriptionHistoryTrend: { name: 'getSubscriptionHistoryTrend', region: FUNCTIONS_REGION },
    getUserGrowthTrend: { name: 'getUserGrowthTrend', region: FUNCTIONS_REGION },
    setMaintenanceMode: { name: 'setMaintenanceMode', region: FUNCTIONS_REGION },
    getMaintenanceStatus: { name: 'getMaintenanceStatus', region: FUNCTIONS_REGION },
    impersonateUser: { name: 'impersonateUser', region: FUNCTIONS_REGION },
    stopImpersonation: { name: 'stopImpersonation', region: FUNCTIONS_REGION },
    getFinancialStats: { name: 'getFinancialStats', region: FUNCTIONS_REGION },
    previewAdminSubscriptionGift: { name: 'previewAdminSubscriptionGift', region: FUNCTIONS_REGION },
    grantAdminSubscriptionGift: { name: 'grantAdminSubscriptionGift', region: FUNCTIONS_REGION },

    sendTestPushNotification: { name: 'sendTestPushNotification', region: FUNCTIONS_REGION },
    enrollAndroidNotificationDevice: { name: 'enrollAndroidNotificationDevice', region: FUNCTIONS_REGION },
    sendHistoryImportNotification: { name: 'sendHistoryImportNotification', region: FUNCTIONS_REGION },
    sendActivitySyncNotifications: { name: 'sendActivitySyncNotifications', region: FUNCTIONS_REGION },

    // User Functions
    deleteSelf: { name: 'deleteSelf', region: FUNCTIONS_REGION },
    getMcpAuthorizationRequest: { name: 'getMcpAuthorizationRequest', region: FUNCTIONS_REGION },
    decideMcpAuthorization: { name: 'decideMcpAuthorization', region: FUNCTIONS_REGION },
    listMcpConnections: { name: 'listMcpConnections', region: FUNCTIONS_REGION },
    revokeMcpConnection: { name: 'revokeMcpConnection', region: FUNCTIONS_REGION },
    getTrainingGoalsProgress: { name: 'getTrainingGoalsProgress', region: FUNCTIONS_REGION },
    queryHealthRange: { name: 'queryHealthRange', region: FUNCTIONS_REGION },
    queryActivityHealthRange: { name: 'queryActivityHealthRange', region: FUNCTIONS_REGION },
    saveManualHealthMeasurement: { name: 'saveManualHealthMeasurement', region: FUNCTIONS_REGION },
    deleteManualHealthMeasurement: { name: 'deleteManualHealthMeasurement', region: FUNCTIONS_REGION },
    saveTimelineNote: { name: 'saveTimelineNote', region: FUNCTIONS_REGION },
    deleteTimelineNote: { name: 'deleteTimelineNote', region: FUNCTIONS_REGION },

    // COROS Functions
    getCOROSAPIAuthRequestTokenRedirectURI: { name: 'getCOROSAPIAuthRequestTokenRedirectURI', region: FUNCTIONS_REGION },
    requestAndSetCOROSAPIAccessToken: { name: 'requestAndSetCOROSAPIAccessToken', region: FUNCTIONS_REGION },
    deauthorizeCOROSAPI: { name: 'deauthorizeCOROSAPI', region: FUNCTIONS_REGION },
    getCOROSAPIBindingState: { name: 'getCOROSAPIBindingState', region: FUNCTIONS_REGION },
    addCOROSAPIHistoryToQueue: {
        name: 'addCOROSAPIHistoryToQueue',
        region: FUNCTIONS_REGION,
        clientTimeoutMs: COROS_HISTORY_IMPORT_CLIENT_TIMEOUT_MS,
    },
    backfillCorosAPISleep: { name: 'backfillCorosAPISleep', region: FUNCTIONS_REGION },
    importActivityToCOROSAPI: { name: 'importActivityToCOROSAPI', region: FUNCTIONS_REGION },
    getCOROSAPIWorkoutFileUploadStatus: { name: 'getCOROSAPIWorkoutFileUploadStatus', region: FUNCTIONS_REGION },
    importRouteToCOROSAPI: { name: 'importRouteToCOROSAPI', region: FUNCTIONS_REGION },

    activitySendCommand: { name: 'activitySendCommand', region: FUNCTIONS_REGION, clientTimeoutMs: 120000 },
    uploadActivitySendFile: { name: 'uploadActivitySendFile', region: FUNCTIONS_REGION },
    getGoogleHealthAPIAuthRequestTokenRedirectURI: { name: 'getGoogleHealthAPIAuthRequestTokenRedirectURI', region: FUNCTIONS_REGION },
    requestAndSetGoogleHealthAPIAccessToken: { name: 'requestAndSetGoogleHealthAPIAccessToken', region: FUNCTIONS_REGION },
    deauthorizeGoogleHealthAPI: { name: 'deauthorizeGoogleHealthAPI', region: FUNCTIONS_REGION },
    // Wahoo Functions
    getWahooAPIAuthRequestTokenRedirectURI: { name: 'getWahooAPIAuthRequestTokenRedirectURI', region: FUNCTIONS_REGION },
    requestAndSetWahooAPIAccessToken: { name: 'requestAndSetWahooAPIAccessToken', region: FUNCTIONS_REGION },
    deauthorizeWahooAPI: { name: 'deauthorizeWahooAPI', region: FUNCTIONS_REGION },
    getWahooAPIConnectionAccount: { name: 'getWahooAPIConnectionAccount', region: FUNCTIONS_REGION },
    addGoogleHealthAPIHistoryToQueue: { name: 'addGoogleHealthAPIHistoryToQueue', region: FUNCTIONS_REGION },
    addWahooAPIHistoryToQueue: { name: 'addWahooAPIHistoryToQueue', region: FUNCTIONS_REGION },
    importActivityToWahooAPI: { name: 'importActivityToWahooAPI', region: FUNCTIONS_REGION },
    getWahooAPIWorkoutFileUploadStatus: { name: 'getWahooAPIWorkoutFileUploadStatus', region: FUNCTIONS_REGION },
    importRouteToWahooAPI: { name: 'importRouteToWahooAPI', region: FUNCTIONS_REGION },

    // Suunto Functions
    getSuuntoAPIAuthRequestTokenRedirectURI: { name: 'getSuuntoAPIAuthRequestTokenRedirectURI', region: FUNCTIONS_REGION },
    stageAndroidProviderReturn: { name: 'stageAndroidProviderReturn', region: FUNCTIONS_REGION },
    requestAndSetSuuntoAPIAccessToken: { name: 'requestAndSetSuuntoAPIAccessToken', region: FUNCTIONS_REGION },
    deauthorizeSuuntoApp: { name: 'deauthorizeSuuntoApp', region: FUNCTIONS_REGION },
    addSuuntoAppHistoryToQueue: { name: 'addSuuntoAppHistoryToQueue', region: FUNCTIONS_REGION },
    addSuuntoAppRoutesToQueue: { name: 'addSuuntoAppRoutesToQueue', region: FUNCTIONS_REGION },
    backfillRouteDeliverySyncRoute: { name: 'backfillRouteDeliverySyncRoute', region: FUNCTIONS_REGION },
    backfillSuuntoAppSleep: { name: 'backfillSuuntoAppSleep', region: FUNCTIONS_REGION },
    getSuuntoHealthSyncAvailability: { name: 'getSuuntoHealthSyncAvailability', region: FUNCTIONS_REGION },
    importRouteToSuuntoApp: { name: 'importRouteToSuuntoApp', region: FUNCTIONS_REGION },
    sendRoutesToService: { name: 'sendRoutesToService', region: FUNCTIONS_REGION },
    importActivityToSuuntoApp: { name: 'importActivityToSuuntoApp', region: FUNCTIONS_REGION },

    // Garmin Functions
    getGarminAPIAuthRequestTokenRedirectURI: { name: 'getGarminAPIAuthRequestTokenRedirectURI', region: FUNCTIONS_REGION },
    requestAndSetGarminAPIAccessToken: { name: 'requestAndSetGarminAPIAccessToken', region: FUNCTIONS_REGION },
    deauthorizeGarminAPI: { name: 'deauthorizeGarminAPI', region: FUNCTIONS_REGION },
    importRouteToGarminAPI: { name: 'importRouteToGarminAPI', region: FUNCTIONS_REGION },
    backfillGarminAPIActivities: { name: 'backfillGarminAPIActivities', region: FUNCTIONS_REGION },
    backfillGarminAPIHealth: { name: 'backfillGarminAPIHealth', region: FUNCTIONS_REGION },
    getGarminHealthSyncAvailability: { name: 'getGarminHealthSyncAvailability', region: FUNCTIONS_REGION },
    receiveGarminAPIDeregistration: { name: 'receiveGarminAPIDeregistration', region: FUNCTIONS_REGION },
    receiveGarminAPIUserPermissions: { name: 'receiveGarminAPIUserPermissions', region: FUNCTIONS_REGION },
    backfillActivitySyncRoute: { name: 'backfillActivitySyncRoute', region: FUNCTIONS_REGION },
    // Stripe Functions
    restoreUserClaims: { name: 'restoreUserClaims', region: FUNCTIONS_REGION },
    linkExistingStripeCustomer: { name: 'linkExistingStripeCustomer', region: FUNCTIONS_REGION },
    cleanupStripeCustomer: { name: 'cleanupStripeCustomer', region: FUNCTIONS_REGION },
    getUpcomingRenewalAmount: { name: 'getUpcomingRenewalAmount', region: FUNCTIONS_REGION },
    createPortalLink: { name: 'createStripePortalLink', region: FUNCTIONS_REGION },

    // Reparse Functions
    scheduleSportsLibReparseScan: { name: 'scheduleSportsLibReparseScan', region: FUNCTIONS_REGION },
    scheduleSportsLibRouteReparseScan: { name: 'scheduleSportsLibRouteReparseScan', region: FUNCTIONS_REGION },
    processSportsLibReparseTask: { name: 'processSportsLibReparseTask', region: FUNCTIONS_REGION },
    processSportsLibReparseHeavyTask: { name: SPORTS_LIB_REPARSE_HEAVY_TASK_FUNCTION_NAME, region: FUNCTIONS_REGION },
    processSportsLibRouteReparseTask: { name: 'processSportsLibRouteReparseTask', region: FUNCTIONS_REGION },
    processRouteDeliverySyncTask: { name: 'processRouteDeliverySyncTask', region: FUNCTIONS_REGION },
    processConnectionHistoryTask: { name: 'processConnectionHistoryTask', region: FUNCTIONS_REGION },
    onConnectionHistoryImportWritten: { name: 'onConnectionHistoryImportWritten', region: FUNCTIONS_REGION },
    recoverConnectionHistoryImports: { name: 'recoverConnectionHistoryImports', region: FUNCTIONS_REGION },
    retryConnectionHistoryImport: { name: 'retryConnectionHistoryImport', region: FUNCTIONS_REGION },
    processGarminHealthBackfillTask: { name: 'processGarminHealthBackfillTask', region: FUNCTIONS_REGION },

    // Upload/Reprocess Functions
    uploadActivity: { name: 'uploadActivity', region: FUNCTIONS_REGION },
    uploadRoute: { name: 'uploadRoute', region: FUNCTIONS_REGION },
    createToolComparisonEvent: { name: 'createToolComparisonEvent', region: FUNCTIONS_REGION },
    reprocessEvent: { name: 'reprocessEvent', region: FUNCTIONS_REGION },
    setEventSharing: { name: 'setEventSharing', region: FUNCTIONS_REGION },
    reprocessRoute: { name: 'reprocessRoute', region: FUNCTIONS_REGION },
    retrySportsLibReparseHeavyJob: { name: RETRY_SPORTS_LIB_REPARSE_HEAVY_JOB_FUNCTION_NAME, region: FUNCTIONS_REGION },
    // The Firebase callable SDK defaults to 70 seconds, while this function has
    // a 60-minute server budget. Keep the client deadline just beyond it.
    mergeEvents: {
        name: 'mergeEvents',
        region: FUNCTIONS_REGION,
        clientTimeoutMs: MERGE_EVENTS_CLIENT_TIMEOUT_MS,
    },
    // Grounded turns can use several bounded MCP tool calls before generation.
    // Keep the client deadline just beyond the callable's 180-second budget.
    assistantChat: {
        name: 'assistantChat',
        region: FUNCTIONS_REGION,
        clientTimeoutMs: 190_000,
    },
    cancelAssistantChat: { name: 'cancelAssistantChat', region: FUNCTIONS_REGION, clientTimeoutMs: 20_000 },
    generateDayWorkout: { name: 'generateDayWorkout', region: FUNCTIONS_REGION, clientTimeoutMs: 190_000 },
    generateBenchmarkAnalysis: { name: 'generateBenchmarkAnalysis', region: FUNCTIONS_REGION, clientTimeoutMs: 190_000 },
    prepareBenchmarkEvidence: { name: 'prepareBenchmarkEvidence', region: FUNCTIONS_REGION },
    getAssistantQuotaStatus: { name: 'getAssistantQuotaStatus', region: FUNCTIONS_REGION },
    getAssistantConversation: { name: 'getAssistantConversation', region: FUNCTIONS_REGION },
    resetAssistantConversation: { name: 'resetAssistantConversation', region: FUNCTIONS_REGION },
    applyAssistantTrainingProposal: { name: 'applyAssistantTrainingProposal', region: FUNCTIONS_REGION },
    ensureDerivedMetrics: { name: 'ensureDerivedMetrics', region: FUNCTIONS_REGION },
    setTrainingBuildBenchmark: { name: 'setTrainingBuildBenchmark', region: FUNCTIONS_REGION },
    mutateTrainingSchedule: { name: 'mutateTrainingSchedule', region: FUNCTIONS_REGION },
    trainingPlanTemplates: { name: 'trainingPlanTemplates', region: FUNCTIONS_REGION },
    mutateWorkoutLibrary: { name: 'mutateWorkoutLibrary', region: FUNCTIONS_REGION },
    placeWorkoutLibrary: { name: 'placeWorkoutLibrary', region: FUNCTIONS_REGION },
    previewTrainingProviderDelivery: { name: 'previewTrainingProviderDelivery', region: FUNCTIONS_REGION },
    mutateTrainingProviderDelivery: { name: 'mutateTrainingProviderDelivery', region: FUNCTIONS_REGION },
    processTrainingDeliveryTask: { name: 'processTrainingDeliveryTask', region: FUNCTIONS_REGION },
    dispatchTrainingDelivery: { name: 'dispatchTrainingDelivery', region: FUNCTIONS_REGION },
    onTrainingDeliveryQueued: { name: 'onTrainingDeliveryQueued', region: FUNCTIONS_REGION },
    onTrainingDeliveryConnectionChanged: { name: 'onTrainingDeliveryConnectionChanged', region: FUNCTIONS_REGION },
    onTrainingDeliveryEntitlementChanged: { name: 'onTrainingDeliveryEntitlementChanged', region: FUNCTIONS_REGION },
    onTrainingDeliveryOwnerUnitsChanged: { name: 'onTrainingDeliveryOwnerUnitsChanged', region: FUNCTIONS_REGION },
    getTrainingScheduleHistory: { name: 'getTrainingScheduleHistory', region: FUNCTIONS_REGION },
    previewTrainingScheduleRestore: { name: 'previewTrainingScheduleRestore', region: FUNCTIONS_REGION },
    restoreTrainingScheduleRevision: { name: 'restoreTrainingScheduleRevision', region: FUNCTIONS_REGION },
    deleteTrainingPlan: { name: 'deleteTrainingPlan', region: FUNCTIONS_REGION },
    reconcileTrainingPlanCleanup: { name: 'reconcileTrainingPlanCleanup', region: FUNCTIONS_REGION },
    reconcileTrainingWorkoutExpiry: { name: 'reconcileTrainingWorkoutExpiry', region: FUNCTIONS_REGION },
    reconcileTrainingBulkShift: { name: 'reconcileTrainingBulkShift', region: FUNCTIONS_REGION },
    processDerivedMetricsIngressTask: { name: 'processDerivedMetricsIngressTask', region: FUNCTIONS_REGION },
} as const;

export type FunctionName = keyof typeof FUNCTIONS_MANIFEST;

export type FunctionConfig = typeof FUNCTIONS_MANIFEST[FunctionName];
