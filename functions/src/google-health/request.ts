import * as admin from 'firebase-admin';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { GOOGLE_HEALTH_IMPORT_ENABLED } from '../../../shared/google-health';
import { HistoryLifecycleChangedError, type HistoryExecution } from '../connection-history/execution';
import { getTokenData } from '../tokens';
import { GoogleHealthClient, GoogleHealthError } from './client';
import { GOOGLE_HEALTH_TOKENS } from './constants';

/** Never carry a grant across pages, retries or a second media request. */
export async function withGoogleHealthClient<T>(
  execution: HistoryExecution, read: (api: GoogleHealthClient, owner: string) => Promise<T>,
): Promise<T> {
  const { userID, serviceName, tokenPath, providerUserId } = execution;

  if (!GOOGLE_HEALTH_IMPORT_ENABLED || serviceName !== ServiceNames.GoogleHealthAPI
    || tokenPath !== `${GOOGLE_HEALTH_TOKENS}/${userID}/tokens/${providerUserId}`) throw new HistoryLifecycleChangedError();

  const request = async (refresh: boolean) => {
    await execution.beforeRequest();
    const snapshot = await admin.firestore().doc(tokenPath).get();
    const token = await getTokenData(snapshot, serviceName, refresh, { opaqueTelemetry: true });

    if (!('googleHealthAccountKey' in token) || token.googleHealthAccountKey !== providerUserId) throw new HistoryLifecycleChangedError();
    await execution.beforeRequest();

    return read(new GoogleHealthClient({
      accessToken: token.accessToken, scopes: token.scope.split(/\s+/), expiresAt: token.expiresAt,
    }), token.healthUserId);
  };

  try { return await request(false); }
  catch (error) {
    if (error instanceof GoogleHealthError && error.code === 'expired') return request(true);
    throw error;
  }
}
