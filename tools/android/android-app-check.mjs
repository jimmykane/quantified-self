import { setTimeout as delay } from 'node:timers/promises';

const debugSecretLine = /\bDebugAppCheckProvider\s*:\s*(?:Enter this debug secret[^\r\n]*?|Firebase App Check debug token:\s*)\b([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/i;

export async function readAppCheckDebugSecret(adb, packageName) {
  const deadline = Date.now() + 20_000;

  while (Date.now() < deadline) {
    let pid;

    try {
      pid = adb(['shell', 'pidof', packageName]).trim();
    } catch (error) {
      if (error.status !== 1) throw error;
    }

    if (/^\d+$/.test(pid ?? '')) {
      const logs = adb([
        'logcat', '-d', '--pid=' + pid, '-s',
        'DebugAppCheckProvider:D', 'com.google.firebase.appcheck.debug.internal.DebugAppCheckProvider:D', '*:S',
      ]);

      const secret = logs.match(debugSecretLine)?.[1];

      if (secret) return secret;
    }

    await delay(500);
  }

  throw new Error('App Check did not start. Unlock the selected device, open Quantified Self Beta, and retry.');
}

export async function verifyDeviceAppCheck({
  projectId, projectNumber, appId, apiKey, secret, register, accessToken,
}, request = fetch) {
  const resource = 'https://firebaseappcheck.googleapis.com/v1/projects/'
    + encodeURIComponent(projectNumber) + '/apps/' + encodeURIComponent(appId);

  const exchangeUrl = resource + ':exchangeDebugToken?' + new URLSearchParams({ key: apiKey });

  async function exchange() {
    const response = await request(exchangeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ debugToken: secret }),
      signal: AbortSignal.timeout(15_000),
    });

    if (response.ok) {
      await response.body?.cancel();

      return true;
    }

    const denial = await response.json().catch(() => null);

    if (response.status === 403 && /app attestation failed/i.test(denial?.error?.message ?? '')) {
      return false;
    }

    throw new Error('Firebase App Check exchange returned HTTP ' + response.status + '.');
  }

  if (await exchange()) return 'verified';

  if (!register) return 'registration-required';

  const response = await request(resource + '/debugTokens', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
      'X-Goog-User-Project': projectId,
    },
    body: JSON.stringify({ displayName: 'QS Android beta device', token: secret }),
    signal: AbortSignal.timeout(15_000),
  });

  await response.body?.cancel();

  if (!response.ok) {
    throw new Error('Firebase App Check registration returned HTTP ' + response.status + '.');
  }

  if (await exchange()) return 'registered';
  await delay(1_000);

  if (await exchange()) return 'registered';
  throw new Error('Firebase accepted the registration. Retry setup to verify the token exchange.');
}
