import { historyNotificationPath, supportsHistoryNotification } from './history-import-notifications';
import { ServiceNames } from '@sports-alliance/sports-lib';
import type { NotificationCategoryId } from './notification-categories';
import { TRAINING_SYNC_NOTIFICATION_PATH } from './training-sync-notifications';

export type AndroidCategory = Exclude<NotificationCategoryId, 'activity_sync'>;

export const ANDROID_CATEGORY_KIND = 'qs-android-category';

export const ANDROID_CATEGORY_CHANNELS = {
  history_import: 'qs-history-import',
  activity_delivery: 'qs-activity-delivery',
  morning_check_in: 'qs-morning-check-in',
  training_sync: 'qs-training-sync',
  training_send: 'qs-training-send',
  connection_attention: 'qs-connection-attention',
} as const satisfies Record<AndroidCategory, string>;

function connections(path: string): boolean {
  return path === '/services' || Object.values(ServiceNames).some(service =>
    path === `/services?serviceName=${encodeURIComponent(service)}`);
}

// Notification data can come from an external Android intent. Only accept the
// local read-only destination produced by this category's payload builder.
export function isAndroidCategoryPath(category: NotificationCategoryId, path: string | undefined): path is string {
  if (!path) return false;

  switch (category) {
    case 'history_import': return Object.values(ServiceNames).some(service =>
      supportsHistoryNotification(service) && path === historyNotificationPath(service));
    case 'morning_check_in': return path === '/dashboard?focus=readiness';
    case 'training_sync': return path === TRAINING_SYNC_NOTIFICATION_PATH;
    case 'training_send': return path === TRAINING_SYNC_NOTIFICATION_PATH
      || /^\/training\/plans\/plan\/[a-zA-Z0-9_-]{1,128}\?sync=attention$/.exec(path)?.[0] === path;
    case 'connection_attention': return connections(path);
    case 'activity_delivery': return connections(path) || path === '/send-activities'
      || /^\/send-activities\/(suunto|coros|wahoo)\?batch=[a-zA-Z0-9_-]{1,128}&source=(files|saved)$/.exec(path)?.[0] === path;
    default: return false;
  }
}
