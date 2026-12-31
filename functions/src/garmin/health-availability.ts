import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { GarminHealthSyncAvailabilityResponse } from '../../../shared/sleep-backfill';
import { ALLOWED_CORS_ORIGINS, enforceAppCheck } from '../utils';
import { isGarminHealthSyncEnabled } from './health-flags';

export const getGarminHealthSyncAvailability = onCall({
  region: FUNCTIONS_MANIFEST.getGarminHealthSyncAvailability.region,
  cors: ALLOWED_CORS_ORIGINS,
  memory: '512MiB',
}, async (request): Promise<GarminHealthSyncAvailabilityResponse> => {
  enforceAppCheck(request);

  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'User must be authenticated.');
  }

  return {
    dateRangeSupported: true,
    available: isGarminHealthSyncEnabled(),
  };
});
