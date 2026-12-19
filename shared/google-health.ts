import { ServiceNames } from '@sports-alliance/sports-lib';

/** Connect is opt-in. Disconnect must remain reachable after a rollback. */
export const GOOGLE_HEALTH_OAUTH_ENABLED = false;

export function googleHealthRedirectUri(origin: string): string {
  return origin + '/services?serviceName=' + encodeURIComponent(ServiceNames.GoogleHealthAPI) + '&connect=1';
}
