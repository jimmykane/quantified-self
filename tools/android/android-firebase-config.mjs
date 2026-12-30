import { normalizeCertificateFingerprint } from './android-device.mjs';

export const hostedFirebaseProjectId = 'quantified-self-io';
export const hostedFirebaseProjectNumber = '242713487388';

const androidAppIdPattern = new RegExp('^1:' + hostedFirebaseProjectNumber + ':android:[a-f0-9]+$');
const webClientIdPattern = new RegExp('^' + hostedFirebaseProjectNumber + '-[0-9a-z]+\\.apps\\.googleusercontent\\.com$');
const androidApiKeyPattern = /^AIza[0-9A-Za-z_-]{35}$/;

function parseMatchingString(value, pattern) {
  if (Object(value) === value || String(value) !== value) {
    return null;
  }

  return pattern.test(value) ? value : null;
}

export function isHostedAndroidAppId(appId) {
  return parseMatchingString(appId, androidAppIdPattern) !== null;
}

export function parseHostedAndroidSdkConfig(sdk, packageName, expectedAppId) {
  if (sdk?.project_info?.project_id !== hostedFirebaseProjectId
      || sdk.project_info.project_number !== hostedFirebaseProjectNumber
      || !Array.isArray(sdk.client)) {
    throw new Error('Supply the Firebase Android SDK configuration for the hosted project.');
  }

  const clients = sdk.client.filter(entry => entry?.client_info?.android_client_info?.package_name === packageName
    && (expectedAppId === undefined || entry.client_info.mobilesdk_app_id === expectedAppId));

  const [client] = clients;
  const androidAppId = parseMatchingString(client?.client_info.mobilesdk_app_id, androidAppIdPattern);
  const androidApiKey = parseMatchingString(client?.api_key?.[0]?.current_key, androidApiKeyPattern);
  const oauth = Array.isArray(client?.oauth_client) ? client.oauth_client : [];
  const webIds = new Set(oauth.filter(entry => entry?.client_type === 3).map(entry => entry.client_id));
  const [webClientId] = webIds;
  const googleServerClientId = parseMatchingString(webClientId, webClientIdPattern);

  const googleAndroidSigners = oauth
    .filter(entry => entry?.client_type === 1 && entry.android_info?.package_name === packageName)
    .map(entry => normalizeCertificateFingerprint(entry.android_info.certificate_hash))
    .filter(sha1 => /^[a-f0-9]{40}$/.test(sha1));

  if (clients.length !== 1 || androidAppId === null || androidApiKey === null
      || webIds.size !== 1 || googleServerClientId === null
      || !googleAndroidSigners.length) {
    throw new Error('Firebase SDK configuration needs the package and its Android and web Google OAuth clients.');
  }

  return {
    googleAndroidSigners,
    firebase: { projectId: hostedFirebaseProjectId, androidAppId, androidApiKey, googleServerClientId },
  };
}
