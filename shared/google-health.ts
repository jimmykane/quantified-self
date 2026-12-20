import { ServiceNames } from '@sports-alliance/sports-lib';

/** Connect is opt-in. Disconnect must remain reachable after a rollback. */
export const GOOGLE_HEALTH_OAUTH_ENABLED = false;

/** Separate kill switch for new imports, discovery and already dispatched writes. */
export const GOOGLE_HEALTH_IMPORT_ENABLED = false;
/** Live admission, discovery and processing have an independent rollout. */

export const GOOGLE_HEALTH_WEBHOOK_ENABLED = false;
export const GOOGLE_HEALTH_HISTORY_DAYS = 30;

export function googleHealthRedirectUri(origin: string): string {
  return origin + '/services?serviceName=' + encodeURIComponent(ServiceNames.GoogleHealthAPI) + '&connect=1';
}
