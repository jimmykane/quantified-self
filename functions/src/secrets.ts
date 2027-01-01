import { defineSecret, type SecretParam } from 'firebase-functions/params';

/**
 * Canonical Secret Manager parameters used by deployed Functions.
 *
 * Keep this inventory and FUNCTION_SECRET_BINDINGS exhaustive. Secret values
 * must only be read while a bound Function invocation is running.
 */
export const SECRET_PARAMS = {
  COROSAPI_CLIENT_ID: defineSecret('COROSAPI_CLIENT_ID'),
  COROSAPI_CLIENT_SECRET: defineSecret('COROSAPI_CLIENT_SECRET'),
  GARMINAPI_CLIENT_ID: defineSecret('GARMINAPI_CLIENT_ID'),
  GARMINAPI_CLIENT_SECRET: defineSecret('GARMINAPI_CLIENT_SECRET'),
  GARMINAPI_WEBHOOK_SECRET: defineSecret('GARMINAPI_WEBHOOK_SECRET'),
  GEMINI_API_KEY: defineSecret('GEMINI_API_KEY'),
  MAIL_OUTBOX_SMTP: defineSecret('MAIL_OUTBOX_SMTP'),
  MAPBOX_ACCESS_TOKEN: defineSecret('MAPBOX_ACCESS_TOKEN'),
  MARKETING_UNSUBSCRIBE_SIGNING_KEY: defineSecret('MARKETING_UNSUBSCRIBE_SIGNING_KEY'),
  STRIPE_ADMIN_BILLING_KEY: defineSecret('STRIPE_ADMIN_BILLING_KEY'),
  STRIPE_SECRET_KEY: defineSecret('STRIPE_SECRET_KEY'),
  STRIPE_BILLING_KEY: defineSecret('STRIPE_BILLING_KEY'),
  STRIPE_BILLING_WEBHOOK_SECRET: defineSecret('STRIPE_BILLING_WEBHOOK_SECRET'),
  SUUNTOAPP_CLIENT_ID: defineSecret('SUUNTOAPP_CLIENT_ID'),
  SUUNTOAPP_CLIENT_SECRET: defineSecret('SUUNTOAPP_CLIENT_SECRET'),
  SUUNTOAPP_GUIDE_OWNER: defineSecret('SUUNTOAPP_GUIDE_OWNER'),
  SUUNTOAPP_NOTIFICATION_SECRET: defineSecret('SUUNTOAPP_NOTIFICATION_SECRET'),
  SUUNTOAPP_SUBSCRIPTION_KEY: defineSecret('SUUNTOAPP_SUBSCRIPTION_KEY'),
  WEB_PUSH_VAPID_KEYPAIR: defineSecret('WEB_PUSH_VAPID_KEYPAIR'),
  GOOGLE_HEALTH_CLIENT_ID: defineSecret('GOOGLE_HEALTH_CLIENT_ID'),
  GOOGLE_HEALTH_CLIENT_SECRET: defineSecret('GOOGLE_HEALTH_CLIENT_SECRET'),
  GOOGLE_HEALTH_WEBHOOK_AUTHORIZATION: defineSecret('GOOGLE_HEALTH_WEBHOOK_AUTHORIZATION'),
  WAHOOAPI_ALLOWED_FILE_HOSTS: defineSecret('WAHOOAPI_ALLOWED_FILE_HOSTS'),
  WAHOOAPI_CLIENT_ID: defineSecret('WAHOOAPI_CLIENT_ID'),
  WAHOOAPI_CLIENT_SECRET: defineSecret('WAHOOAPI_CLIENT_SECRET'),
  WAHOOAPI_WEBHOOK_TOKEN: defineSecret('WAHOOAPI_WEBHOOK_TOKEN'),
} as const;

export const ALL_SECRET_NAMES = Object.freeze(Object.keys(SECRET_PARAMS)) as readonly (keyof typeof SECRET_PARAMS)[];

const COROS: SecretParam[] = [
  SECRET_PARAMS.COROSAPI_CLIENT_ID,
  SECRET_PARAMS.COROSAPI_CLIENT_SECRET,
];

const GARMIN: SecretParam[] = [
  SECRET_PARAMS.GARMINAPI_CLIENT_ID,
  SECRET_PARAMS.GARMINAPI_CLIENT_SECRET,
];

const SUUNTO: SecretParam[] = [
  SECRET_PARAMS.SUUNTOAPP_CLIENT_ID,
  SECRET_PARAMS.SUUNTOAPP_CLIENT_SECRET,
];

const SUUNTO_API: SecretParam[] = [
  ...SUUNTO,
  SECRET_PARAMS.SUUNTOAPP_SUBSCRIPTION_KEY,
];

const GOOGLE_HEALTH = [SECRET_PARAMS.GOOGLE_HEALTH_CLIENT_ID, SECRET_PARAMS.GOOGLE_HEALTH_CLIENT_SECRET];

const WAHOO: SecretParam[] = [
  SECRET_PARAMS.WAHOOAPI_CLIENT_ID,
  SECRET_PARAMS.WAHOOAPI_CLIENT_SECRET,
];

/**
 * Least-privilege deployment policy. Any exported Function absent from this
 * map must have no Secret Manager bindings; the compiled checker enforces that
 * zero-binding default as well as every non-empty entry below.
 */
export const FUNCTION_SECRET_BINDINGS = {
  sendTestPushNotification: [SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR],
  sendHistoryImportNotification: [SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR],
  queueTrainingSyncNotification: [SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR],
  queueActivitySendNotification: [SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR],
  sendActivitySyncNotifications: [SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR],
  createStripePortalLink: [SECRET_PARAMS.STRIPE_BILLING_KEY],
  'ext-firestore-stripe-payments-createPortalLink': [SECRET_PARAMS.STRIPE_BILLING_KEY],
  stripeBillingWebhook: [SECRET_PARAMS.STRIPE_BILLING_WEBHOOK_SECRET],
  processStripeBillingTask: [SECRET_PARAMS.STRIPE_BILLING_KEY],
  processInactiveAccounts: [SECRET_PARAMS.STRIPE_BILLING_KEY],
  continueInactiveAccounts: [SECRET_PARAMS.STRIPE_BILLING_KEY],
  addCOROSAPIHistoryToQueue: COROS,
  addSuuntoAppHistoryToQueue: SUUNTO_API,
  addSuuntoAppRoutesToQueue: SUUNTO_API,
  addWahooAPIHistoryToQueue: WAHOO,
  generateDayWorkout: [SECRET_PARAMS.GEMINI_API_KEY],
  generateBenchmarkAnalysis: [SECRET_PARAMS.GEMINI_API_KEY],
  assistantChat: [SECRET_PARAMS.GEMINI_API_KEY, SECRET_PARAMS.SUUNTOAPP_GUIDE_OWNER],
  applyAssistantTrainingProposal: [SECRET_PARAMS.SUUNTOAPP_GUIDE_OWNER],
  backfillCorosAPISleep: COROS,
  backfillGarminAPIActivities: GARMIN,
  backfillGarminAPIHealth: GARMIN,
  backfillSuuntoAppSleep: SUUNTO,
  cleanupStripeCustomer: [SECRET_PARAMS.STRIPE_SECRET_KEY],
  cleanupUserAccounts: [...COROS, ...GARMIN, ...SUUNTO, ...WAHOO],
  deauthorizeCOROSAPI: COROS,
  deauthorizeGarminAPI: GARMIN,
  deauthorizeGarminAPIUsers: [SECRET_PARAMS.GARMINAPI_WEBHOOK_SECRET],
  deauthorizeSuuntoApp: SUUNTO,
  deauthorizeWahooAPI: WAHOO,
  enforceSubscriptionLimits: [...COROS, ...GARMIN, ...SUUNTO, ...WAHOO, SECRET_PARAMS.STRIPE_SECRET_KEY],
  getCOROSAPIAuthRequestTokenRedirectURI: COROS,
  getCOROSAPIWorkoutFileUploadStatus: COROS,
  getFinancialStats: [SECRET_PARAMS.STRIPE_SECRET_KEY],
  grantAdminSubscriptionGift: [SECRET_PARAMS.STRIPE_ADMIN_BILLING_KEY],
  changeMarketingCampaignStatus: [SECRET_PARAMS.MARKETING_UNSUBSCRIBE_SIGNING_KEY],
  dispatchMarketingCampaigns: [SECRET_PARAMS.MARKETING_UNSUBSCRIBE_SIGNING_KEY],
  marketingUnsubscribe: [SECRET_PARAMS.MARKETING_UNSUBSCRIBE_SIGNING_KEY],
  sendMarketingTest: [SECRET_PARAMS.MARKETING_UNSUBSCRIBE_SIGNING_KEY],
  getGarminAPIAuthRequestTokenRedirectURI: GARMIN,
  getSuuntoAPIAuthRequestTokenRedirectURI: SUUNTO,
  getUpcomingRenewalAmount: [SECRET_PARAMS.STRIPE_SECRET_KEY],
  getGoogleHealthAPIAuthRequestTokenRedirectURI: GOOGLE_HEALTH,
  requestAndSetGoogleHealthAPIAccessToken: GOOGLE_HEALTH,
  getWahooAPIAuthRequestTokenRedirectURI: WAHOO,
  getWahooAPIWorkoutFileUploadStatus: WAHOO,
  importActivityToCOROSAPI: COROS,
  importActivityToSuuntoApp: SUUNTO_API,
  importActivityToWahooAPI: WAHOO,
  importRouteToGarminAPI: GARMIN,
  importRouteToCOROSAPI: COROS,
  importRouteToSuuntoApp: SUUNTO_API,
  importRouteToWahooAPI: WAHOO,
  insertCOROSAPIWorkoutDataToQueue: COROS,
  insertGarminAPIActivityFileToQueue: [SECRET_PARAMS.GARMINAPI_WEBHOOK_SECRET],
  insertSuuntoAppActivityToQueue: [...SUUNTO, SECRET_PARAMS.SUUNTOAPP_NOTIFICATION_SECRET],
  insertSuuntoAppRouteToQueue: [SECRET_PARAMS.SUUNTOAPP_NOTIFICATION_SECRET],
  linkExistingStripeCustomer: [SECRET_PARAMS.STRIPE_SECRET_KEY],
  mcpApi: [SECRET_PARAMS.GEMINI_API_KEY, SECRET_PARAMS.MAPBOX_ACCESS_TOKEN, SECRET_PARAMS.SUUNTOAPP_GUIDE_OWNER],
  mutateTrainingProviderDelivery: [SECRET_PARAMS.SUUNTOAPP_GUIDE_OWNER],
  onSubscriptionUpdated: [SECRET_PARAMS.STRIPE_SECRET_KEY],
  processMailOutbox: [SECRET_PARAMS.MAIL_OUTBOX_SMTP],
  processActivitySyncTask: [...COROS, ...SUUNTO_API, ...WAHOO],
  processRouteDeliverySyncTask: [...COROS, ...SUUNTO_API, ...GARMIN, ...WAHOO],
  processRouteSyncTask: SUUNTO_API,
  processSleepSyncTask: [...COROS, ...GARMIN, ...SUUNTO_API, SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR],
  processGarminHealthBackfillTask: GARMIN,
  processTrainingDeliveryTask: [...COROS, ...GARMIN, ...SUUNTO_API, ...WAHOO, SECRET_PARAMS.SUUNTOAPP_GUIDE_OWNER],
  processConnectionHistoryTask: [...GOOGLE_HEALTH, ...COROS, ...GARMIN, ...SUUNTO_API, ...WAHOO],
  processWorkoutTask: [...GOOGLE_HEALTH, ...COROS, ...GARMIN, ...SUUNTO_API, ...WAHOO, SECRET_PARAMS.WAHOOAPI_ALLOWED_FILE_HOSTS],
  previewAdminSubscriptionGift: [SECRET_PARAMS.STRIPE_ADMIN_BILLING_KEY],
  mutateTrainingSchedule: [SECRET_PARAMS.SUUNTOAPP_GUIDE_OWNER],
  previewTrainingProviderDelivery: [SECRET_PARAMS.SUUNTOAPP_GUIDE_OWNER],
  receiveSuunto247Data: [SECRET_PARAMS.SUUNTOAPP_NOTIFICATION_SECRET],
  receiveGarminAPIHealthData: [SECRET_PARAMS.GARMINAPI_WEBHOOK_SECRET],
  receiveGarminAPIUserPermissions: [SECRET_PARAMS.GARMINAPI_WEBHOOK_SECRET],
  refreshCOROSAPIRefreshTokens: COROS,
  refreshGarminAPIRefreshTokens: GARMIN,
  refreshSuuntoAppRefreshTokens: SUUNTO,
  requestAndSetCOROSAPIAccessToken: COROS,
  requestAndSetGarminAPIAccessToken: GARMIN,
  requestAndSetSuuntoAPIAccessToken: SUUNTO,
  requestAndSetWahooAPIAccessToken: WAHOO,
  restoreUserClaims: [SECRET_PARAMS.STRIPE_SECRET_KEY],
  retryPendingServiceDisconnects: [...COROS, ...GARMIN, ...SUUNTO, ...WAHOO],
  sendRoutesToService: [...COROS, ...SUUNTO_API, ...GARMIN, ...WAHOO],
  googleHealthAPIWebhook: [SECRET_PARAMS.GOOGLE_HEALTH_WEBHOOK_AUTHORIZATION],
  fanOutGoogleHealthWebhookIngress: GOOGLE_HEALTH,
  wahooAPIWebhook: [SECRET_PARAMS.WAHOOAPI_WEBHOOK_TOKEN],
} satisfies Record<string, SecretParam[]>;

export type SecretBoundFunctionName = keyof typeof FUNCTION_SECRET_BINDINGS;
