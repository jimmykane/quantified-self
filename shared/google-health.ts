import { ServiceNames } from '@sports-alliance/sports-lib';

export const GOOGLE_HEALTH_HISTORY_DAYS = 30;

export function googleHealthRedirectUri(origin: string): string {
  return origin + '/services?serviceName=' + encodeURIComponent(ServiceNames.GoogleHealthAPI) + '&connect=1';
}
