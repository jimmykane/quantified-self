import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, take } from 'rxjs';
import { Auth, user, type FirebaseUserType } from 'app/firebase/auth';
import { Firestore, doc, getDocFromServer, runTransaction, serverTimestamp } from 'app/firebase/firestore';
import { isAndroidBeta } from '../../environments/android-beta-profile';
import {
  ANDROID_ACTIVITY_SYNC_CHANNEL, ANDROID_ACTIVITY_SYNC_KIND,
  ANDROID_NOTIFICATION_DEVICE_LIMIT, type AndroidEnrollmentRequest, type AndroidEnrollmentResponse,
  ANDROID_PUSH_COLLECTION, ANDROID_PUSH_ORIGIN, ANDROID_PUSH_TEST_CHANNEL, ANDROID_PUSH_TEST_KIND,
  isAndroidActivityEventId, isAndroidPushRegistration, isAndroidPushToken, type AndroidPushTestRequest,
} from '@shared/android-push';
import { ANDROID_CATEGORY_KIND, ANDROID_CATEGORY_CHANNELS, isAndroidCategoryPath } from '@shared/android-notification-routes';
import { isNotificationCategory, NOTIFICATION_CATEGORIES } from '@shared/notification-categories';
import { AppNotificationPreferencesService } from './app.notification-preferences.service';
import { isPushId, WEB_PUSH_SETTINGS_PATH, type PushTestResponse } from '@shared/web-push';
import { AppFunctionsService } from './app.functions.service';
import { AppRemoteConfigService } from './app.remote-config.service';
import { AuthSessionCleanupService } from './auth-session-cleanup.service';
import { BrowserCompatibilityService } from './browser.compatibility.service';

type Permission = 'prompt' | 'prompt-with-rationale' | 'granted' | 'denied';
type Listener = { remove(): Promise<void> };

type Action = { actionId: string; notification?: { data?: { kind?: string; installationId?: unknown; eventId?: unknown; category?: unknown; path?: string } } };

interface NativePush {
  checkPermissions(): Promise<{ receive: Permission }>;
  requestPermissions(): Promise<{ receive: Permission }>;
  createChannel(channel: { id: string; name: string; importance: number }): Promise<void>;
  addListener(event: 'registration', listener: () => void): Listener | Promise<Listener>;
  addListener(event: 'pushNotificationActionPerformed', listener: (event: Action) => void): Listener | Promise<Listener>;
}
interface NativeFirebase {
  notificationsAllowed(): Promise<{ allowed: boolean }>;
  notificationToken(): Promise<{ token: string }>;
  revokeNotificationToken(): Promise<void>;
}
type Installation = { uid: string; id: string; state: 'enabling' | 'enabled' | 'revoking' };
const INSTALLATION_KEY = 'qs-android-notification-installation';

function nativePlugins() {
  const { Capacitor: bridge } = globalThis as typeof globalThis & {
    Capacitor?: { getPlatform?: () => string; Plugins?: { PushNotifications?: NativePush; HostedFirebase?: NativeFirebase } };
  };
  if (!isAndroidBeta || globalThis.location?.origin !== ANDROID_PUSH_ORIGIN || bridge?.getPlatform?.() !== 'android') return;
  const { PushNotifications: push, HostedFirebase: firebase } = bridge.Plugins ?? {};
  if (push && firebase) return { push, firebase };
}

@Injectable({ providedIn: 'root' })
export class AndroidNotificationService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);
  private readonly functions = inject(AppFunctionsService);
  private readonly router = inject(Router);
  private readonly config = inject(AppRemoteConfigService);
  private readonly compatibility = inject(BrowserCompatibilityService);
  private readonly destroy = inject(DestroyRef);
  private readonly cleanup = inject(AuthSessionCleanupService);
  private readonly native = nativePlugins();
  private readonly preferences = this.native ? inject(AppNotificationPreferencesService) : null;
  private readonly permission = signal<Permission | undefined>(undefined);
  private readonly owner = signal<FirebaseUserType | null | undefined>(undefined);
  private readonly impersonating = signal(false);
  private readonly installation = signal(this.readInstallation());
  private readonly confirmed = signal(false);
  private readonly categoryConsent = signal(false);
  private epoch = 0;
  private observation = 0;
  private refreshTask?: Promise<void>;
  private tokenTask?: Promise<string>;
  private readonly channels = new Map<string, Promise<boolean>>();
  private writeTask?: Promise<unknown>;
  private revokeTask?: Promise<boolean>;

  readonly operation = signal<'enable' | 'disable' | 'test' | 'categories' | null>(null);
  readonly message = signal('');
  readonly registered = computed(() => {
    const installation = this.installation();
    return !!installation && installation.uid === this.owner()?.uid && installation.state !== 'revoking';
  });
  readonly state = computed(() => {
    if (!this.native) return 'unavailable';
    if (this.owner() === undefined || this.permission() === undefined) return 'loading';
    if (!this.owner()) return 'signed-out';
    if (this.impersonating()) return 'impersonating';
    if (this.installation()?.state === 'revoking') return 'unavailable';
    if (this.permission() === 'denied') return 'denied';
    if (this.registered()) return this.confirmed() ? 'enabled' : 'unavailable';
    return this.config.androidPushEnabled() ? 'disabled' : 'unavailable';
  });
  readonly canEnable = computed(() => this.state() === 'disabled' && !this.operation()
    && !this.registered() && this.installation()?.state !== 'revoking');
  // The stored activitySync bit distinguishes a full installation from a legacy test-only one.
  readonly categoryAlertsEnabled = computed(() => this.state() === 'enabled' && this.categoryConsent());
  readonly canEnableCategoryAlerts = computed(() => this.state() === 'enabled' && !this.operation()
    && this.config.androidPushEnabled() && !this.categoryConsent());
  readonly canInvite = computed(() => this.canEnable() && this.permission() === 'prompt');
  readonly canDisable = computed(() => !this.operation() && !this.impersonating()
    && !!this.owner() && this.installation()?.uid === this.owner()?.uid);
  readonly canTest = computed(() => this.state() === 'enabled' && !this.operation() && this.config.androidPushEnabled());
  readonly unavailableReason = () => this.installation()?.state === 'revoking'
    ? 'Waiting to finish disabling the previous registration.' : '';

  constructor() {
    if (!this.native) return;
    const unregister = this.cleanup.register(async () => { await this.revoke(this.auth.currentUser); });
    const onResume = () => { if (!document.hidden) void this.refreshRegistration(); };
    window.addEventListener('focus', onResume);
    window.addEventListener('online', onResume);
    document.addEventListener('visibilitychange', onResume);
    this.listen(this.native.push.addListener('registration', onResume));
    this.listen(this.native.push.addListener('pushNotificationActionPerformed', action => {
      const data = action.notification?.data;
      if (action.actionId !== 'tap' || !isPushId(data?.installationId)) return;
      if (data.kind === ANDROID_PUSH_TEST_KIND) this.openNotification(data.installationId, () => WEB_PUSH_SETTINGS_PATH);

      const path = data.path;

      if (data.kind === ANDROID_CATEGORY_KIND && isNotificationCategory(data.category) && isAndroidCategoryPath(data.category, path)) {
        this.openNotification(data.installationId, () => path);
      }

      if (data.kind === ANDROID_ACTIVITY_SYNC_KIND) {
        if (data.eventId === undefined) this.openNotification(data.installationId, () => '/activities');
        else {
          const eventId = data.eventId;
          if (isAndroidActivityEventId(eventId)) {
            this.openNotification(data.installationId, uid => `/user/${encodeURIComponent(uid)}/event/${encodeURIComponent(eventId)}`);
          }
        }
      }
    }));
    this.destroy.onDestroy(() => {
      unregister();
      window.removeEventListener('focus', onResume);
      window.removeEventListener('online', onResume);
      document.removeEventListener('visibilitychange', onResume);
      this.epoch++;
    });
    user(this.auth).pipe(takeUntilDestroyed()).subscribe(owner => { void this.observe(owner); });
  }

  private listen(listener: Listener | Promise<Listener>): void {
    void Promise.resolve(listener).then(handle => {
      if (this.destroy.destroyed) void handle.remove().catch(() => undefined);
      else this.destroy.onDestroy(() => { void handle.remove().catch(() => undefined); });
    }).catch(() => undefined);
  }

  private openNotification(installationId: string, destination: (uid: string) => string): void {
    const open = () => {
      const owner = this.auth.currentUser;
      const installation = this.installation();
      if (!owner || installation?.id !== installationId || installation.uid !== owner.uid || installation.state !== 'enabled') return;
      void owner.getIdTokenResult().then(({ claims }) => {
        if (!this.destroy.destroyed && this.auth.currentUser === owner && this.installation() === installation
          && !('impersonatedBy' in claims)) return this.router.navigateByUrl(destination(owner.uid));
        return undefined;
      }).catch(() => undefined);
    };
    void this.auth.authStateReady().then(() => {
      if (this.destroy.destroyed) return;
      if (this.router.navigated) open();
      else this.router.events.pipe(filter(event => event instanceof NavigationEnd), take(1),
        takeUntilDestroyed(this.destroy)).subscribe(open);
    }).catch(() => undefined);
  }

  private readInstallation(): Installation | null {
    if (!this.native) return null;
    try {
      const value = JSON.parse(localStorage.getItem(INSTALLATION_KEY) ?? 'null') as Installation | null;
      return value && typeof value.uid === 'string' && isPushId(value.id)
        && ['enabled', 'enabling', 'revoking'].includes(value.state) ? value : null;
    } catch { return null; }
  }

  private saveInstallation(installation: Installation | null): void {
    if (installation) localStorage.setItem(INSTALLATION_KEY, JSON.stringify(installation));
    else localStorage.removeItem(INSTALLATION_KEY);
    this.installation.set(installation);
  }

  private async observe(owner: FirebaseUserType | null): Promise<void> {
    const observation = ++this.observation;
    if (owner !== this.owner()) {
      this.epoch++;
      this.owner.set(undefined);
      this.confirmed.set(false);
      this.message.set('');
    }
    try {
      const claims = owner ? (await owner.getIdTokenResult()).claims : {};
      if (this.destroy.destroyed || this.auth.currentUser !== owner || this.observation !== observation) return;
      const impersonating = 'impersonatedBy' in claims;
      if (impersonating !== this.impersonating()) this.epoch++;
      this.impersonating.set(impersonating);
      this.owner.set(owner);
      if (this.refreshTask) await this.refreshTask;
      if (this.auth.currentUser !== owner || this.observation !== observation) return;
      if (this.installation() && (impersonating || this.installation()?.uid !== owner?.uid)) await this.revoke(null);
      await this.refreshRegistration();
    } catch {
      if (this.observation === observation) this.message.set('Could not verify notification access.');
    }
  }

  private current(owner: FirebaseUserType, epoch: number): boolean {
    return !this.destroy.destroyed && owner === this.owner() && owner === this.auth.currentUser
      && !this.impersonating() && this.epoch === epoch;
  }

  isCurrentDevice(id: string): boolean {
    const installation = this.installation();
    return !!installation && installation.id === id && installation.state === 'enabled'
      && installation.uid === this.auth.currentUser?.uid && installation.uid === this.owner()?.uid
      && !this.impersonating();
  }

  private async readPermission(): Promise<Permission> {
    const { receive } = await this.native!.push.checkPermissions();
    if (receive === 'granted' && !(await this.native!.firebase.notificationsAllowed()).allowed) return 'denied';
    return receive;
  }

  private token(): Promise<string> {
    if (this.tokenTask) return this.tokenTask;
    this.tokenTask = this.native!.firebase.notificationToken().then(({ token }) => {
      if (!isAndroidPushToken(token)) throw new Error('Invalid notification registration.');
      return token;
    }).finally(() => { this.tokenTask = undefined; });
    return this.tokenTask;
  }

  refreshRegistration(): Promise<void> {
    if (!this.native || this.destroy.destroyed || this.owner() === undefined) return Promise.resolve();
    if (this.refreshTask) return this.refreshTask;
    if (this.operation()) return Promise.resolve();
    const owner = this.owner(), epoch = this.epoch;
    const refresh = async () => {
      const installation = this.installation();
      if (installation && (installation.uid !== owner?.uid || installation.state === 'revoking' || this.impersonating())) {
        await this.revoke(this.impersonating() ? null : owner);
        if (!this.destroy.destroyed && owner === this.owner()) this.permission.set(await this.readPermission());
        return;
      }
      const permission = await this.readPermission();
      if (this.epoch !== epoch) return;
      this.permission.set(permission);
      if (!installation || !owner) return;
      if (permission !== 'granted') { await this.revoke(owner); return; }
      const ref = this.registration(installation);
      const snapshot = await getDocFromServer(ref);
      if (!this.current(owner, epoch)) return;
      const saved = snapshot.data();
      if (!isAndroidPushRegistration(saved)) { await this.revoke(owner); return; }

      // Existing consent and token rotation survive OS channel errors during refresh.
      if (saved.activitySync) await this.ensureCategoryChannels().catch(() => undefined);

      if (!this.current(owner, epoch)) return;
      this.categoryConsent.set(saved.activitySync === true);

      if (saved.activitySync) void this.preferences?.initializeMorningCheckIn(owner.uid);
      this.confirmed.set(true);
      if (installation.state === 'enabling') this.saveInstallation({ ...installation, state: 'enabled' });
      const token = await this.token();
      if (!this.current(owner, epoch) || token === saved.token) return;
      const generation = this.compatibility.createRandomUUID();
      if (!generation) throw new Error('Could not update notification registration.');
      const exists = await runTransaction(this.firestore, async tx => {
        const latest = (await tx.get(ref)).data();
        if (!this.current(owner, epoch) || !isAndroidPushRegistration(latest)) return false;
        // An older rotation cannot overwrite a newer token, and a missing record can only be created by Enable.
        if (latest.generation === saved.generation) tx.update(ref, { token, generation, updatedAt: serverTimestamp() });
        return true;
      });
      if (!exists && this.current(owner, epoch)) await this.revoke(owner);
    };
    this.refreshTask = refresh().catch(() => {
      if (this.epoch === epoch) {
        this.confirmed.set(false);
        this.message.set('Could not verify Android notifications. Try again when online.');
      }
    }).finally(() => { this.refreshTask = undefined; });
    return this.refreshTask;
  }

  async enable(expectedUid = this.owner()?.uid): Promise<boolean> {
    const owner = this.owner(), epoch = this.epoch;
    if (!owner || owner.uid !== expectedUid || !this.canEnable() || !this.current(owner, epoch)) return false;
    this.operation.set('enable');
    this.message.set('');
    let installation: Installation | undefined;

    try {
      const { receive } = await this.native!.push.requestPermissions();
      if (!this.current(owner, epoch)) return false;
      const permission = receive === 'granted' ? await this.readPermission() : receive;
      if (!this.current(owner, epoch)) return false;
      this.permission.set(permission);
      if (permission !== 'granted') return false;
      const id = this.compatibility.createRandomUUID(), generation = this.compatibility.createRandomUUID();
      if (!id || !generation) throw new Error('Could not identify notification installation.');
      installation = { uid: owner.uid, id, state: 'enabling' };
      this.saveInstallation(installation);
      await this.native!.push.createChannel({ id: ANDROID_PUSH_TEST_CHANNEL, name: 'Notification tests', importance: 4 });

      await this.ensureCategoryChannels();

      if (!this.current(owner, epoch)) return false;
      const token = await this.token();
      if (!this.current(owner, epoch) || !this.config.androidPushEnabled()) return false;

      if (!await this.enroll(owner, epoch, { installationId: id, generation, token })) return false;

      this.saveInstallation({ ...installation, state: 'enabled' });
      this.categoryConsent.set(true);
      void this.preferences?.initializeMorningCheckIn(owner.uid);
      this.confirmed.set(true);
      this.message.set('Notifications enabled on this device.');
      return true;
    } catch {
      if (this.current(owner, epoch)) this.message.set('Could not enable Android notifications. Please try again.');
      return false;
    } finally {
      this.writeTask = undefined;
      if (installation && this.installation() === installation && this.current(owner, epoch)) {
        await this.revoke(owner);
      }
      this.operation.set(null);
      if (this.owner() !== owner) void this.refreshRegistration();
    }
  }

  private async ensureCategoryChannels(): Promise<void> {
    const created = await Promise.all(NOTIFICATION_CATEGORIES.map(({ id: category, label }) => {
      const id = category === 'activity_sync' ? ANDROID_ACTIVITY_SYNC_CHANNEL : ANDROID_CATEGORY_CHANNELS[category];
      const existing = this.channels.get(id);

      if (existing) return existing;

      const task = this.native!.push.createChannel({ id, name: label, importance: 4 }).then(() => true, () => {
        this.channels.delete(id);

        return false;
      });

      this.channels.set(id, task);

      return task;
    }));

    if (created.includes(false)) throw new Error('Could not create Android notification channels.');
  }

  private async enroll(owner: FirebaseUserType, epoch: number, enrollment: AndroidEnrollmentRequest): Promise<boolean> {
    const write = this.functions.call<AndroidEnrollmentRequest, AndroidEnrollmentResponse>('enrollAndroidNotificationDevice',
      enrollment, { canExecute: () => this.current(owner, epoch) && this.config.androidPushEnabled() });

    this.writeTask = write;
    const { data } = await write;

    if (!this.current(owner, epoch)) return false;

    if (data.status === 'enabled') return true;

    if (data.status !== 'device_limit') throw new Error('Invalid notification enrollment.');

    this.message.set(`You can enable alerts on up to ${ANDROID_NOTIFICATION_DEVICE_LIMIT} Android devices. Disable an Android device with category alerts in Notifications, then try again.`);

    return false;
  }

  async enableCategoryAlerts(): Promise<boolean> {
    const owner = this.owner(), installation = this.installation(), epoch = this.epoch;

    if (!owner || !installation || !this.canEnableCategoryAlerts() || !this.current(owner, epoch)) return false;
    this.operation.set('categories');
    this.message.set('');
    try {
      // A test-only installation already has permission. Verify it and create the channels before recording consent.
      await this.refreshTask;
      if (!this.current(owner, epoch)) return false;
      const permission = await this.readPermission();
      if (!this.current(owner, epoch)) return false;
      this.permission.set(permission);
      if (permission !== 'granted') return false;
      await this.ensureCategoryChannels();

      if (!this.current(owner, epoch)) return false;
      const saved = (await getDocFromServer(this.registration(installation))).data();

      if (!this.current(owner, epoch) || !isAndroidPushRegistration(saved)
        || !await this.enroll(owner, epoch, { installationId: installation.id, generation: saved.generation })) return false;
      this.categoryConsent.set(true);
      this.message.set('Notifications are enabled on this device.');

      return true;
    } catch {
      if (this.current(owner, epoch)) this.message.set('Could not enable notifications. Please try again.');

      return false;
    } finally {
      this.writeTask = undefined;
      this.operation.set(null);
      void this.refreshRegistration();
    }
  }

  private registration(installation: Installation) {
    return doc(this.firestore, `users/${installation.uid}/${ANDROID_PUSH_COLLECTION}/${installation.id}`);
  }

  private revoke(owner: FirebaseUserType | null | undefined): Promise<boolean> {
    if (this.revokeTask) return this.revokeTask;
    this.epoch++;
    this.confirmed.set(false);
    this.categoryConsent.set(false);
    const installation = this.installation();
    if (!installation) return Promise.resolve(true);
    const revoking: Installation = { ...installation, state: 'revoking' };
    this.installation.set(revoking);
    try { this.saveInstallation(revoking); } catch { /* Continue revoking even if local storage is unavailable. */ }
    const server = async () => {
      if (!owner || owner.uid !== revoking.uid || this.auth.currentUser !== owner) return false;
      await this.writeTask?.catch(() => undefined);
      return runTransaction(this.firestore, async tx => {
        const ref = this.registration(revoking);
        const snapshot = await tx.get(ref);
        if (this.auth.currentUser !== owner) return false;
        if (snapshot.exists()) tx.delete(ref);
        return true;
      });
    };
    const native = async () => {
      await this.tokenTask?.catch(() => undefined);
      await this.native!.firebase.revokeNotificationToken();
      return true;
    };
    this.revokeTask = Promise.all([server().catch(() => false), native().catch(() => false)])
      .then(([serverRevoked, tokenRevoked]) => {
        if (serverRevoked || tokenRevoked) this.saveInstallation(null);
        return serverRevoked;
      }).catch(() => false).finally(() => { this.revokeTask = undefined; });
    return this.revokeTask;
  }

  async disable(): Promise<boolean> {
    if (!this.canDisable()) return false;
    const owner = this.owner();
    this.operation.set('disable');
    this.message.set('');
    try {
      const revoked = await this.revoke(owner);
      if (this.owner() !== owner) return false;
      this.message.set(revoked ? 'Notifications disabled on this device.'
        : 'Could not confirm removal from your account. Refresh the device list when online.');
      return revoked;
    } finally { this.operation.set(null); }
  }

  async sendTest(): Promise<boolean> {
    const owner = this.owner(), installation = this.installation(), epoch = this.epoch;
    if (!owner || !installation || !this.canTest() || !this.current(owner, epoch)) return false;
    await this.refreshRegistration();
    if (!this.canTest() || !this.current(owner, epoch) || this.installation() !== installation) return false;
    this.operation.set('test');
    this.message.set('');
    let expired = false;
    try {
      const response = await this.functions.call<AndroidPushTestRequest, PushTestResponse>('sendTestPushNotification',
        { transport: 'android', installationId: installation.id }, { canExecute: () => this.current(owner, epoch) });
      if (!this.current(owner, epoch)) return false;
      expired = response.data.status === 'subscription_expired';
      this.message.set(expired ? 'This registration expired. Check your device registration and try again.'
        : 'Test accepted. Check Android notifications.');
      return !expired;
    } catch (error: unknown) {
      if (this.current(owner, epoch)) this.message.set((error as { code?: string })?.code === 'functions/resource-exhausted'
        ? 'Please wait before sending another test. Tests are limited to one per minute and ten per day.'
        : 'Could not send the Android test notification. Please try again later.');
      return false;
    } finally {
      this.operation.set(null);
      if (expired) await this.refreshRegistration();
    }
  }
}
