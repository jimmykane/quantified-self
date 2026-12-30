import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { getMessaging } from 'firebase-admin/messaging';
import { ANDROID_PUSH_TEST_CHANNEL, ANDROID_PUSH_TEST_KIND } from '../../../shared/android-push';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { getRemoteConfig } from 'firebase-admin/remote-config';
import * as logger from 'firebase-functions/logger';
import webpush from 'web-push';
import { FUNCTION_SECRET_BINDINGS, SECRET_PARAMS } from '../secrets';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck, isFunctionsEmulator } from '../shared/callable-policy';
import { parseVapidKeyPair } from './vapid';
import { sendPushTest } from './service';

export { parseVapidKeyPair } from './vapid';

export const sendTestPushNotification = onCall({
  region: FUNCTIONS_REGION, cors: ALLOWED_CORS_ORIGINS, memory: '256MiB', timeoutSeconds: 15,
  minInstances: 0, maxInstances: 2, concurrency: 20,
  secrets: FUNCTION_SECRET_BINDINGS.sendTestPushNotification,
}, async request => {
  enforceAppCheck(request);
  let pair: ReturnType<typeof parseVapidKeyPair> | undefined;

  try {
    return await sendPushTest({ uid: request.auth?.uid, impersonatedBy: request.auth?.token.impersonatedBy,
      origin: request.rawRequest.get('origin'), appId: request.app?.appId, data: request.data }, {
      db: getFirestore(), now: Date.now, emulator: isFunctionsEmulator(),
      configuration: async () => {
        const template = await getRemoteConfig().getTemplate();
        // Shared flags deliberately use unconditional defaults, never client-targeting conditions.
        const enabled = template.parameters.web_push_enabled?.defaultValue;
        const key = template.parameters.web_push_vapid_public_key?.defaultValue;
        pair = parseVapidKeyPair(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR.value());
        const publicKey = key && 'value' in key ? key.value : '';

        return { enabled: !!enabled && 'value' in enabled && enabled.value === 'true' && publicKey === pair.publicKey, publicKey };
      },
      send: (subscription, payload) => webpush.sendNotification(subscription, payload, {
        vapidDetails: { subject: 'mailto:support@quantified-self.io', ...pair! },
        TTL: 60, timeout: 5000, urgency: 'normal',
        ...(new URL(subscription.endpoint).hostname.endsWith('.notify.windows.com')
          ? { headers: { 'X-WNS-Type': 'wns/raw', 'X-WNS-TTL': '60' } } : {}),
      }),
      android: {
        enabled: async () => {
          const value = (await getRemoteConfig().getTemplate()).parameters.web_push_enabled?.defaultValue;

          return !!value && 'value' in value && value.value === 'true';
        },
        send: (registration, installationId) => getMessaging().send({
          token: registration.token,
          notification: { title: 'Quantified Self', body: 'Notifications are working on this device.' },
          data: { kind: ANDROID_PUSH_TEST_KIND, installationId },
          android: { ttl: 60_000, priority: 'high', notification: { channelId: ANDROID_PUSH_TEST_CHANNEL } },
        }),
      },
      outcome: outcome => logger[outcome === 'failed' ? 'error' : 'info']('[WebPush]', { telemetryVersion: 1, outcome }),
    });
  } catch (error: unknown) {
    if (error instanceof HttpsError) throw error;
    // SDK errors can contain endpoints, response bodies and signing material. Never forward/log them.
    logger.error('[WebPush]', { telemetryVersion: 1, outcome: 'failed' });
    throw new HttpsError('unavailable', 'Notifications are temporarily unavailable.');
  }
});
