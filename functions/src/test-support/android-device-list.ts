import type { DocumentData } from 'firebase-admin/firestore';
import { ANDROID_PUSH_COLLECTION } from '../../../shared/android-push';

export function androidDeviceListFixture(rows: ReadonlyMap<string, DocumentData>, path: string) {
  const suffix = '/pushState/androidDevices';

  if (!path.endsWith(suffix)) return rows.get(path);

  const prefix = path.slice(0, -suffix.length) + '/' + ANDROID_PUSH_COLLECTION + '/';
  const installationIds: string[] = [];

  for (const [key, value] of rows) {
    if (key.startsWith(prefix) && value.activitySync === true) installationIds.push(key.slice(prefix.length));
  }

  return { schemaVersion: 1, installationIds };
}
