import { isPlatformBrowser } from '@angular/common';
import { DestroyRef, Injectable, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { isAndroidBeta } from '../../environments/android-beta-profile';
import { Auth, user, type FirebaseUserType } from 'app/firebase/auth';
import { Firestore, Timestamp, collection, doc, documentId, getDocsFromServer, limit, orderBy, query, runTransaction, startAfter } from 'app/firebase/firestore';
import { logBrowserPushRemoval } from '../helpers/push-removal-log.helper';
import { isPushDeviceInfo, isPushId, isPushOrigin, type PushDeviceInfo } from '@shared/web-push';
import { ANDROID_NOTIFICATION_DEVICE_LIMIT, ANDROID_PUSH_COLLECTION, ANDROID_PUSH_ORIGIN, isAndroidPushRegistration } from '@shared/android-push';
import { AndroidNotificationService } from './android-notification.service';
import { AppPushService } from './app.push.service';
import { nextNotificationInvitation } from '../helpers/notification-invitation.helper';

export interface NotificationDevice {
  id: string;
  transport?: 'android';
  usesAndroidSlot?: boolean;
  generation: string;
  origin: string;
  label: string;
  site: 'Production' | 'Beta';
  registeredAt: Date | null;
}

const PAGE_SIZE = 25;
const DEVICE_COLLECTIONS = ['pushSubscriptions', ANDROID_PUSH_COLLECTION] as const;

type DeviceCollection = typeof DEVICE_COLLECTIONS[number];

/** Scoped to the Settings component; subscription credentials never enter view state. */
@Injectable()
export class AppNotificationDevicesService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);
  private readonly push = inject(AppPushService);
  private readonly android = isAndroidBeta ? inject(AndroidNotificationService) : undefined;
  private readonly destroy = inject(DestroyRef);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly records = signal<NotificationDevice[]>([]);
  readonly status = signal<'loading' | 'ready' | 'error' | 'signed-out' | 'impersonating'>('loading');
  readonly saving = signal<string | null>(null);
  readonly loadingMore = signal(false);
  readonly hasMore = signal(false);
  readonly message = signal('');
  readonly canManage = computed(() => this.status() === 'ready' && !this.saving() && !this.loadingMore() && !this.push.operation() && !this.android?.operation());
  readonly canReload = computed(() => ['ready', 'error'].includes(this.status()) && !this.saving() && !this.loadingMore() && !this.push.operation() && !this.android?.operation());
  // The phone can reach the limit before all pages load. Other clients can infer it from the list.
  readonly androidLimitReached = computed(() => this.android?.deviceLimitReached()
    || this.records().filter(device => device.usesAndroidSlot).length >= ANDROID_NOTIFICATION_DEVICE_LIMIT);
  readonly devices = computed(() => {
    this.push.state(); // Re-evaluate the local installation marker after enable/disable/reconciliation.

    return this.records().map(record => ({ ...record, current: record.transport === 'android'
      ? !!this.android?.isCurrentDevice(record.id) : this.push.isCurrentDevice(record.id, record.origin) }));
  });
  private owner: FirebaseUserType | null = null;
  private epoch = 0;
  private destroyed = false;
  // Missing cursor means first page; null means that transport has no further pages.
  private cursors = new Map<DeviceCollection, string | null>();

  constructor() {
    this.destroy.onDestroy(() => { this.destroyed = true; this.epoch++; });

    if (!this.browser) { this.status.set('signed-out');

      return; }

    user(this.auth).pipe(takeUntilDestroyed()).subscribe(owner => { void this.observe(owner); });
  }
  private current(owner: FirebaseUserType, epoch: number): boolean {
    return !this.destroyed && this.owner === owner && this.auth.currentUser === owner && this.epoch === epoch;
  }
  private async observe(owner: FirebaseUserType | null): Promise<void> {
    if (this.destroyed) return;
    const epoch = ++this.epoch;

    if (this.owner !== owner) this.records.set([]);
    this.owner = owner; this.cursors.clear(); this.hasMore.set(false); this.saving.set(null);
    this.loadingMore.set(false); this.message.set(''); this.status.set(owner ? 'loading' : 'signed-out');

    if (!owner) return;

    try {
      const token = await owner.getIdTokenResult();

      if (!this.current(owner, epoch)) return;

      if ('impersonatedBy' in token.claims) { this.records.set([]); this.status.set('impersonating');

        return; }

      await this.loadPage(owner, epoch, false);
    } catch { this.failLoad(owner, epoch); }
  }
  private failLoad(owner: FirebaseUserType, epoch: number): void {
    if (!this.current(owner, epoch)) return;
    this.status.set('error'); this.message.set('Could not load notification devices. Refresh the list to try again.');
  }
  async reload(): Promise<void> {
    // A completed local enable/disable must supersede any older list or pagination read.
    if (this.browser && !this.saving() && !this.push.operation() && !this.android?.operation()
      && ['loading', 'ready', 'error'].includes(this.status())) await this.observe(this.auth.currentUser);
  }
  async loadMore(): Promise<void> {
    const owner = this.owner, epoch = this.epoch;

    if (!owner || !this.current(owner, epoch) || !this.canManage() || !this.hasMore()) return;
    this.loadingMore.set(true); this.message.set('');

    try { await this.loadPage(owner, epoch, true); }
    catch { this.failLoad(owner, epoch); }
    finally { if (this.current(owner, epoch)) this.loadingMore.set(false); }
  }
  private async loadPage(owner: FirebaseUserType, epoch: number, append: boolean): Promise<void> {
    const pages = await Promise.all(DEVICE_COLLECTIONS.map(async name => {
      const cursor = append ? this.cursors.get(name) : undefined;

      if (cursor === null) return { name, page: [], next: null };
      const constraints = [orderBy(documentId()), ...(cursor ? [startAfter(cursor)] : []), limit(PAGE_SIZE + 1)];

      try {
        const { docs } = await getDocsFromServer(query(collection(this.firestore, `users/${owner.uid}/${name}`), ...constraints));
        const page = docs.slice(0, PAGE_SIZE);

        return { name, page, next: docs.length > PAGE_SIZE ? page[PAGE_SIZE - 1].id : null };
      } catch (error) {
        // Hosting can publish before Rules grant access to Android registrations.
        if (name === ANDROID_PUSH_COLLECTION && typeof error === 'object' && error !== null && 'code' in error
          && (error.code === 'permission-denied' || error.code === 'firestore/permission-denied')) {
          return { name, page: [], next: null, androidDenied: true };
        }

        throw error;
      }
    }));

    if (!this.current(owner, epoch)) return;
    const androidDenied = pages.some(page => page.androidDenied);
    const devices = append ? this.records().filter(device => !androidDenied || device.transport !== 'android') : [];

    for (const { name, page, next } of pages) {
      this.cursors.set(name, next);

      for (const item of page) {
        const data = item.data();

        if (!isPushId(item.id)) continue;
        const registeredAt = data.updatedAt instanceof Timestamp ? data.updatedAt.toDate() : null;

        if (name === ANDROID_PUSH_COLLECTION) {
          if (isAndroidPushRegistration(data)) devices.push({ transport: 'android', id: item.id, generation: data.generation,
            usesAndroidSlot: data.activitySync === true, origin: ANDROID_PUSH_ORIGIN, label: 'Quantified Self on Android', site: 'Beta', registeredAt });
          continue;
        }

        if (!isPushId(data.generation) || !isPushOrigin(data.origin)) continue;
        const device: PushDeviceInfo | null = isPushDeviceInfo(data.device) ? data.device : null;
        devices.push({ id: item.id, generation: data.generation, origin: data.origin,
          label: device ? `${device.browser} on ${device.platform}` : 'Browser device',
          site: data.origin === 'https://quantified-self.io' ? 'Production' : 'Beta', registeredAt });
      }
    }

    this.records.set(devices);
    this.hasMore.set(pages.some(page => page.next !== null));
    this.status.set('ready');
  }
  async disable(device: NotificationDevice): Promise<boolean> {
    const owner = this.owner, epoch = this.epoch;

    if (!owner || !this.current(owner, epoch) || !this.canManage()
      || !this.records().some(record => record.transport === device.transport && record.id === device.id && record.generation === device.generation && record.origin === device.origin)) return false;
    this.saving.set(device.id); this.message.set('');

    try {
      const removed = await runTransaction(this.firestore, async transaction => {
        if (!this.current(owner, epoch)) throw new Error('Account changed.');
        const name = device.transport === 'android' ? ANDROID_PUSH_COLLECTION : 'pushSubscriptions';
        const ref = doc(this.firestore, `users/${owner.uid}/${name}/${device.id}`);
        const snapshot = await transaction.get(ref);

        if (!this.current(owner, epoch)) throw new Error('Account changed.');

        if (!snapshot.exists()) return null;
        const current = snapshot.data();

        if (device.transport === 'android') {
          // A new opt-in has a fresh installation ID. Rotation alone must not block device opt-out.
          transaction.delete(ref);

          return { transport: 'android' as const };
        }

        // A stale page must never revoke a replacement registration after a transaction retry.
        if (current.generation !== device.generation || current.origin !== device.origin) throw new Error('Registration changed.');
        const settingsRef = doc(this.firestore, `users/${owner.uid}/config/settings`);

        const [account, settings] = await Promise.all([
          transaction.get(doc(this.firestore, `users/${owner.uid}`)), transaction.get(settingsRef),
        ]);

        if (!this.current(owner, epoch) || !account.exists()) throw new Error('Account changed.');
        // Save the browser opt-out without overwriting an existing account-wide dismissal.
        const invitation = nextNotificationInvitation(settings.data()?.appSettings?.notificationInvitation, 'disabled', Date.now());
        transaction.set(settingsRef, { appSettings: { notificationInvitation: invitation } }, { merge: true });
        // Registrations are leaves: Rules prohibit all descendants.
        transaction.delete(ref);

        return { transport: 'browser' as const, origin: current.origin, device: current.device };
      });

      if (removed?.transport === 'browser') await logBrowserPushRemoval({ uid: owner.uid, installationId: device.id,
        origin: removed.origin, device: removed.device,
        reason: 'disabled_from_device_list', action: 'registration_removed' });

      if (!this.current(owner, epoch)) return false;
      this.records.update(records => records.filter(record => record.transport !== device.transport || record.id !== device.id));
      this.message.set(removed ? `Notifications disabled for ${device.label} (${device.site}).` : 'This device was already disabled.');

      if (device.transport === 'android') {
        if (this.android?.isCurrentDevice(device.id)) await this.android.refreshRegistration();
      } else if (this.push.isCurrentDevice(device.id, device.origin)) await this.push.refreshRegistration();

      return this.current(owner, epoch) && !!removed;
    } catch {
      if (!this.current(owner, epoch)) return false;
      this.message.set('Could not disable this device. Refresh the list and try again.');
      throw new Error('Could not disable notification device.');
    } finally { if (this.current(owner, epoch)) this.saving.set(null); }
  }
}
