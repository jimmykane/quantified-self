import { onRequest } from 'firebase-functions/v2/https';
import { ANDROID_PROVIDER_CALLBACK_ORIGIN, ANDROID_PROVIDER_STAGE_PATH } from '../../shared/android-provider-return';
import { FUNCTIONS_MANIFEST } from '../../shared/functions-manifest';
import { stageAndroidProviderCallback } from './android-provider-return';

export const stageAndroidProviderReturn = onRequest({
  region: FUNCTIONS_MANIFEST.stageAndroidProviderReturn.region,
  memory: '256MiB',
  timeoutSeconds: 15,
  maxInstances: 10,
}, async (req, res) => {
  res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');

  if (req.method !== 'POST' || req.path !== ANDROID_PROVIDER_STAGE_PATH
    || req.get('origin') !== ANDROID_PROVIDER_CALLBACK_ORIGIN || !req.is('application/json')) {
    res.sendStatus(403);

    return;
  }

  if (req.rawBody.length > 4096) {
    res.sendStatus(413);

    return;
  }

  try {
    const ticket = await stageAndroidProviderCallback(req.body?.state, req.body?.code);

    if (ticket) res.json({ ticket });
    else res.sendStatus(400);
  } catch {
    res.sendStatus(503);
  }
});
