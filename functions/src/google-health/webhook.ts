import { onRequest } from 'firebase-functions/v2/https';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { FUNCTION_SECRET_BINDINGS, SECRET_PARAMS } from '../secrets';
import { GOOGLE_HEALTH_INGRESS, GOOGLE_HEALTH_TOKENS, googleHealthLiveEnabled } from './constants';

export const googleHealthAPIWebhook = onRequest({
  region: 'europe-west2', memory: '256MiB', concurrency: 8, maxInstances: 5, timeoutSeconds: 30,
  secrets: FUNCTION_SECRET_BINDINGS.googleHealthAPIWebhook,
}, async (req, res) => {
  if (!googleHealthLiveEnabled()) {
    res.status(404).end();

    return;
  }

  const { receiveGoogleWebhook } = await import('./webhook-request');

  const status = await receiveGoogleWebhook({
    method: req.method, rawBody: req.rawBody, authorization: req.get('Authorization') ?? '',
    signature: req.get('GOOGLE-HEALTH-API-SIGNATURE') ?? '',
  }, () => ({
    authorization: SECRET_PARAMS.GOOGLE_HEALTH_WEBHOOK_AUTHORIZATION.value(),
    subscription: process.env.GOOGLE_HEALTH_WEBHOOK_SUBSCRIPTION ?? '',
    revocationSubscription: process.env.GOOGLE_HEALTH_WEBHOOK_REVOCATION_SUBSCRIPTION,
  }), async (owner, changes) => {
    const { admitGoogleChanges } = await import('./discovery');
    await admitGoogleChanges(owner, changes);
  });

  if (status === 503) {
    const { recordGoogleDiscoveryFailure } = await import('../queue/import-monitoring');
    recordGoogleDiscoveryFailure('intake_unavailable');
  }

  res.status(status).end();
});

export const fanOutGoogleHealthWebhookIngress = onDocumentCreated({
  document: GOOGLE_HEALTH_TOKENS + '/{userID}/' + GOOGLE_HEALTH_INGRESS + '/{ingressID}',
  region: 'europe-west2', memory: '512MiB', concurrency: 1, maxInstances: 5, timeoutSeconds: 540,
  retry: true, secrets: FUNCTION_SECRET_BINDINGS.fanOutGoogleHealthWebhookIngress,
}, async event => {
  if (!googleHealthLiveEnabled() || !event.data) return;
  const { discoverGoogleChanges } = await import('./discovery');
  await discoverGoogleChanges(event.data.ref);
});
