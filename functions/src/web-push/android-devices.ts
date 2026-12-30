import { FieldValue, type DocumentData, type DocumentSnapshot, type Firestore, type QueryDocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  ANDROID_NOTIFICATION_DEVICE_LIMIT, ANDROID_PUSH_COLLECTION, isAndroidPushRegistration, isAndroidPushToken,
  type AndroidEnrollmentRequest, type AndroidEnrollmentResponse,
} from '../../../shared/android-push';
import { isPushId } from '../../../shared/web-push';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';

export const androidDeviceListPath = (uid: string) => `users/${uid}/pushState/androidDevices`;
const registrationPath = (uid: string) => `users/${uid}/${ANDROID_PUSH_COLLECTION}`;

export function readAndroidDeviceList(value: DocumentData | undefined): string[] | null {
  const ids = value?.installationIds;

  return value?.schemaVersion === 1 && Array.isArray(ids) && ids.length <= ANDROID_NOTIFICATION_DEVICE_LIMIT
    && ids.every(isPushId) && new Set(ids).size === ids.length ? ids : null;
}

function activeDevice(doc: DocumentSnapshot): doc is QueryDocumentSnapshot {
  const data = doc.data();

  return isPushId(doc.id) && isAndroidPushRegistration(data) && data.activitySync === true;
}

export async function listAndroidDevices(db: Firestore, tx: Transaction, uid: string): Promise<QueryDocumentSnapshot[] | null | undefined> {
  const list = (await tx.get(db.doc(androidDeviceListPath(uid)))).data();

  if (list === undefined) return undefined;

  const ids = readAndroidDeviceList(list);

  if (!ids) return null;

  if (!ids.length) return [];

  const registrations = await tx.getAll(...ids.map(id => db.doc(`${registrationPath(uid)}/${id}`)));

  return registrations.filter(activeDevice);
}

function saveList(db: Firestore, tx: Transaction, uid: string, ids: string[]) {
  tx.set(db.doc(androidDeviceListPath(uid)), { schemaVersion: 1, installationIds: [...ids].sort() });
}

async function legacyDevices(db: Firestore, tx: Transaction, uid: string) {
  const registrations = await tx.get(db.collection(registrationPath(uid))
    .where('activitySync', '==', true).limit(ANDROID_NOTIFICATION_DEVICE_LIMIT + 1));

  if (registrations.size > ANDROID_NOTIFICATION_DEVICE_LIMIT) return 'device_limit' as const;

  if (!registrations.docs.every(activeDevice)) return 'invalid' as const;

  return registrations.docs;
}

export async function backfillAndroidDeviceList(db: Firestore, uid: string, apply: boolean) {
  return db.runTransaction(async tx => {
    if ((await getUserDeletionGuardStateInTransaction(db, tx, uid)).shouldSkip) return 'skipped';

    const migrationRef = db.doc(`users/${uid}/pushState/androidDeviceMigration`);

    const [current, migration, registrations] = await Promise.all([
      tx.get(db.doc(androidDeviceListPath(uid))), tx.get(migrationRef), legacyDevices(db, tx, uid),
    ]);

    const list = readAndroidDeviceList(current.data());

    if (registrations === 'invalid' || current.exists && !list) return 'invalid';

    if (registrations === 'device_limit') {
      if (apply && !migration.exists) tx.create(migrationRef, { schemaVersion: 1, status: 'needs_device_choice' });

      return registrations;
    }

    const ids = registrations.map(doc => doc.id);

    if (apply && (!list || list.length !== ids.length || !list.every((id, index) => id === ids[index]))) {
      saveList(db, tx, uid, ids);
    }

    // Completing migration removes the private operator marker leaf.
    if (apply && migration.exists) tx.delete(migrationRef);

    return 'ready';
  });
}

export function parseAndroidEnrollment(data: AndroidEnrollmentRequest | undefined): AndroidEnrollmentRequest {
  if (!data || !isPushId(data.installationId) || !isPushId(data.generation)
    || data.token !== undefined && !isAndroidPushToken(data.token)) {
    throw new HttpsError('invalid-argument', 'Invalid Android registration.');
  }

  return { installationId: data.installationId, generation: data.generation, token: data.token };
}

export async function enrollAndroidDevice(db: Firestore, uid: string,
  { installationId, generation, token }: AndroidEnrollmentRequest): Promise<AndroidEnrollmentResponse> {
  return db.runTransaction(async tx => {
    if ((await getUserDeletionGuardStateInTransaction(db, tx, uid)).shouldSkip) {
      throw new HttpsError('failed-precondition', 'Notification registration is unavailable.');
    }

    const ref = db.doc(`${registrationPath(uid)}/${installationId}`);
    const manifest = await tx.get(db.doc(androidDeviceListPath(uid)));
    const existing = (await tx.get(ref)).data();

    if (token === undefined ? !isAndroidPushRegistration(existing) || existing.generation !== generation
      : existing && (!isAndroidPushRegistration(existing) || existing.generation !== generation
        || existing.token !== token || !existing.activitySync)) {
      throw new HttpsError('failed-precondition', 'Notification registration changed.');
    }

    const ids = readAndroidDeviceList(manifest.data());

    if (manifest.exists && !ids) throw new HttpsError('unavailable', 'Notification device list is unavailable.');

    const listed = ids?.length
      ? (await tx.getAll(...ids.map(id => db.doc(`${registrationPath(uid)}/${id}`)))).filter(activeDevice)
      : ids ? [] : await legacyDevices(db, tx, uid);

    if (listed === 'device_limit') return { status: 'device_limit' };

    if (listed === 'invalid') throw new HttpsError('unavailable', 'Notification device list is unavailable.');

    const active = listed.map(doc => doc.id);

    if (active.includes(installationId)) {
      if (!manifest.exists) saveList(db, tx, uid, active);

      return { status: 'enabled' };
    }

    if (existing?.activitySync) throw new HttpsError('unavailable', 'Notification device list is unavailable.');

    const registrationToken = token ?? existing!.token;

    const previous = listed.reduce<QueryDocumentSnapshot | undefined>((latest, doc) =>
      doc.get('token') === registrationToken && (!latest || doc.updateTime > latest.updateTime) ? doc : latest, undefined);

    if (!previous && active.length >= ANDROID_NOTIFICATION_DEVICE_LIMIT) return { status: 'device_limit' };

    // Both documents are registration leaves. Other devices are removed only by an explicit user action.
    if (previous) tx.delete(previous.ref);

    if (existing) tx.update(ref, { activitySync: true, updatedAt: FieldValue.serverTimestamp() });
    else tx.create(ref, { schemaVersion: 1, generation, token: registrationToken, updatedAt: FieldValue.serverTimestamp(), activitySync: true });

    const next = active.filter(id => id !== previous?.id);

    saveList(db, tx, uid, [...next, installationId]);

    return { status: 'enabled' };
  });
}
