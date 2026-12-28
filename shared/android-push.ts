import { isPushId, type PushTestRequest } from './web-push';

export const ANDROID_PUSH_COLLECTION = 'androidPushRegistrations';
export const ANDROID_NOTIFICATION_DEVICE_LIMIT = 20;
export const ANDROID_PUSH_ORIGIN = 'https://localhost';
export const ANDROID_PUSH_TEST_CHANNEL = 'qs-notification-tests';
export const ANDROID_PUSH_TEST_KIND = 'qs-android-notification-test';
export const ANDROID_ACTIVITY_SYNC_CHANNEL = 'qs-activity-sync';
export const ANDROID_ACTIVITY_SYNC_KIND = 'qs-android-activity-sync';

export interface AndroidPushRegistration {
  schemaVersion: 1;
  generation: string;
  token: string;
  activitySync?: true;
}

export interface AndroidPushTestRequest extends PushTestRequest {
  transport: 'android';
}

export type AndroidEnrollmentRequest = { installationId: string; generation: string; token?: string };

export interface AndroidEnrollmentResponse { status: 'enabled' | 'device_limit'; }

export function isAndroidPushToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9:_-]{32,4096}$/.test(value);
}

export function isAndroidPushRegistration(value: unknown): value is AndroidPushRegistration {
  if (!value || typeof value !== 'object') return false;
  const registration = value as Partial<AndroidPushRegistration>;

  return registration.schemaVersion === 1 && isPushId(registration.generation) && isAndroidPushToken(registration.token)
    && (registration.activitySync === undefined || registration.activitySync === true);
}

export function isAndroidActivityEventId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
    && value !== '.' && value !== '..' && !value.includes('/');
}
