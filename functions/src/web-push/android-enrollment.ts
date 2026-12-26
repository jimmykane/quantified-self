import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { error as logError } from 'firebase-functions/logger';
import { ANDROID_PUSH_ORIGIN, type AndroidEnrollmentRequest, type AndroidEnrollmentResponse } from '../../../shared/android-push';
import { enforceAppCheck } from '../shared/callable-policy';
import { isAndroidNotificationApp } from './android-app';
import { enrollAndroidDevice, parseAndroidEnrollment } from './android-devices';

interface EnrollmentAdmission {
  auth?: { uid: string; token: object };
  app?: { appId: string };
  origin?: string;
  data: AndroidEnrollmentRequest;
}

export async function admitAndroidEnrollment(request: EnrollmentAdmission,
  enroll: (uid: string, enrollment: AndroidEnrollmentRequest) => Promise<AndroidEnrollmentResponse>): Promise<AndroidEnrollmentResponse> {
  enforceAppCheck(request);

  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to enable notifications.');

  if ('impersonatedBy' in request.auth.token || !isAndroidNotificationApp(request.origin, request.app?.appId)) {
    throw new HttpsError('permission-denied', 'Android notification registration is unavailable.');
  }

  const enrollment = parseAndroidEnrollment(request.data);

  try {
    return await enroll(request.auth.uid, enrollment);
  } catch (error) {
    if (error instanceof HttpsError) throw error;

    logError('[AndroidNotificationEnrollment]', { outcome: 'failed' });
    throw new HttpsError('unavailable', 'Notification registration is unavailable.');
  }
}

export const enrollAndroidNotificationDevice = onCall({
  region: FUNCTIONS_REGION, cors: [ANDROID_PUSH_ORIGIN], memory: '256MiB', timeoutSeconds: 15,
  minInstances: 0, maxInstances: 2, concurrency: 20,
}, request => admitAndroidEnrollment({
  auth: request.auth, app: request.app, origin: request.rawRequest.get('origin'), data: request.data,
}, (uid, enrollment) => enrollAndroidDevice(getFirestore(), uid, enrollment)));
