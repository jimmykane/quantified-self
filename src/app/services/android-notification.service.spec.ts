import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { BehaviorSubject, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth, user } from 'app/firebase/auth';
import { Firestore, getDocFromServer, runTransaction } from 'app/firebase/firestore';
import { ANDROID_ACTIVITY_SYNC_CHANNEL, ANDROID_ACTIVITY_SYNC_KIND, ANDROID_PUSH_TEST_KIND } from '@shared/android-push';
import { ANDROID_CATEGORY_CHANNELS, ANDROID_CATEGORY_KIND } from '@shared/android-notification-routes';
import { NOTIFICATION_CATEGORIES } from '@shared/notification-categories';
import { AppNotificationPreferencesService } from './app.notification-preferences.service';
import { AndroidNotificationService } from './android-notification.service';
import { AppFunctionsService } from './app.functions.service';
import { AppRemoteConfigService } from './app.remote-config.service';
import { AuthSessionCleanupService } from './auth-session-cleanup.service';
import { BrowserCompatibilityService } from './browser.compatibility.service';

vi.mock('../../environments/android-beta-profile', () => ({ isAndroidBeta: true }));

vi.mock('app/firebase/auth', async original => ({ ...await original<typeof import('app/firebase/auth')>(), user: vi.fn() }));

vi.mock('app/firebase/firestore', async original => ({ ...await original<typeof import('app/firebase/firestore')>(),
  doc: vi.fn((_db, path) => ({ path })), getDocFromServer: vi.fn(), runTransaction: vi.fn(), serverTimestamp: vi.fn(),
}));

const storedKey = 'qs-android-notification-installation';
const installationId = '00000000-0000-4000-8000-000000000001';
const generation = '00000000-0000-4000-8000-000000000002';
const rotated = '00000000-0000-4000-8000-000000000003';
const token = 'synthetic_android_registration_token';
const legacy = { schemaVersion: 1, generation, token };
const saved = { ...legacy, activitySync: true };
const path = `users/owner/androidPushRegistrations/${installationId}`;
const createOwner = (uid = 'owner', claims = {}) => ({ uid, getIdTokenResult: vi.fn().mockResolvedValue({ claims }) });

type Owner = ReturnType<typeof createOwner>;

function setup() {
  const owner = createOwner();
  const auth = { currentUser: owner as Owner | null, authStateReady: vi.fn().mockResolvedValue(undefined) };
  const owners = new BehaviorSubject(auth.currentUser);
  vi.mocked(user).mockReturnValue(owners as never);
  const records = new Map<string, object>();
  const snapshot = (key: string) => ({ exists: () => records.has(key), data: () => records.get(key) });

  const transaction = {
    get: vi.fn(async (ref: { path: string }) => snapshot(ref.path)),
    set: vi.fn((ref: { path: string }, value: object) => records.set(ref.path, value)),
    update: vi.fn((ref: { path: string }, value: object) => records.set(ref.path, { ...records.get(ref.path), ...value })),
    delete: vi.fn((ref: { path: string }) => records.delete(ref.path)),
  };

  vi.mocked(getDocFromServer).mockImplementation(async ref => snapshot(ref.path) as never);
  vi.mocked(runTransaction).mockImplementation(async (_db, update) => update(transaction as never));

  const native = {
    notificationToken: vi.fn().mockResolvedValue({ token }),
    revokeNotificationToken: vi.fn().mockResolvedValue(undefined),
    notificationsAllowed: vi.fn().mockResolvedValue({ allowed: true }),
  };

  const listeners = new Map<string, (event: unknown) => void>();
  const removeListener = vi.fn().mockResolvedValue(undefined);

  const push = {
    checkPermissions: vi.fn().mockResolvedValue({ receive: 'granted' }),
    requestPermissions: vi.fn().mockResolvedValue({ receive: 'granted' }),
    createChannel: vi.fn().mockResolvedValue(undefined),
    addListener: vi.fn((event: string, handler: (event: unknown) => void) => {
      listeners.set(event, handler);

      return { remove: removeListener };
    }),
  };

  vi.stubGlobal('location', { origin: 'https://localhost' });
  vi.stubGlobal('Capacitor', { getPlatform: () => 'android', Plugins: { PushNotifications: push, HostedFirebase: native } });

  const functions = {
    call: vi.fn(async (name: string, enrollment: { installationId: string; generation?: string; token?: string }) => {
      if (name !== 'enrollAndroidNotificationDevice') return { data: { status: 'accepted' } };
      const target = `users/owner/androidPushRegistrations/${enrollment.installationId}`;
      const current = records.get(target);

      if (enrollment.token === undefined && (!current || !('generation' in current) || current.generation !== enrollment.generation)) {
        throw new Error('Registration changed');
      }

      records.set(target, {
        schemaVersion: 1, token: enrollment.token, ...current, generation: enrollment.generation, activitySync: true,
      });

      return { data: { status: 'enabled' } };
    }),
  };

  const router = { navigated: true, events: new Subject(), navigateByUrl: vi.fn().mockResolvedValue(true) };
  const uuid = vi.fn().mockReturnValueOnce(installationId).mockReturnValueOnce(generation).mockReturnValue(rotated);
  const androidPushEnabled = signal(true);
  const activitySync = signal(false);
  const initializeMorningCheckIn = vi.fn();
  TestBed.configureTestingModule({ providers: [
    { provide: AppNotificationPreferencesService, useValue: { initializeMorningCheckIn } },
    { provide: Auth, useValue: auth }, { provide: Firestore, useValue: {} },
    { provide: Router, useValue: router }, { provide: AppFunctionsService, useValue: functions },
    { provide: AppRemoteConfigService, useValue: { androidPushEnabled, androidActivitySyncEnabled: activitySync } },
    { provide: BrowserCompatibilityService, useValue: { createRandomUUID: uuid } },
  ] });

  return { uuid, initializeMorningCheckIn, androidPushEnabled, activitySync, records, owner, auth, owners, transaction, native, push, functions, router, listeners, removeListener,
    service: () => TestBed.inject(AndroidNotificationService), cleanup: () => TestBed.inject(AuthSessionCleanupService) };
}

function retain(state: 'enabling' | 'enabled' | 'revoking' = 'enabled') {
  localStorage.setItem(storedKey, JSON.stringify({ uid: 'owner', id: installationId, state }));
}

beforeEach(() => { vi.clearAllMocks(); localStorage.removeItem(storedKey); });

afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); });

describe('Android notification registration', () => {
  it('initializes with synchronous native listener handles and removes them on teardown', async () => {
    const h = setup();
    const service = h.service();
    await vi.waitFor(() => expect(service.state()).toBe('disabled'));
    expect(h.listeners.size).toBe(2);

    TestBed.resetTestingModule();
    expect(h.removeListener).toHaveBeenCalledTimes(2);
  });

  it('enables categories when the activity sender is paused and sends a test only to this installation', async () => {
    const h = setup(), service = h.service();
    await vi.waitFor(() => expect(service.state()).toBe('disabled'));
    expect(h.native.notificationToken).not.toHaveBeenCalled();
    expect(h.transaction.set).not.toHaveBeenCalled();
    expect(await service.enable()).toBe(true);
    expect(h.records.get(path)).toMatchObject(saved);
    expect(service.state()).toBe('enabled');
    expect(h.initializeMorningCheckIn).toHaveBeenCalledExactlyOnceWith('owner');
    expect(h.functions.call).toHaveBeenCalledExactlyOnceWith('enrollAndroidNotificationDevice',
      { installationId, generation, token }, { canExecute: expect.any(Function) });
    expect(h.push.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: ANDROID_CATEGORY_CHANNELS.history_import }));
    expect(localStorage.getItem(storedKey)).not.toContain(token);
    expect(await service.sendTest()).toBe(true);
    expect(h.functions.call).toHaveBeenLastCalledWith('sendTestPushNotification',
      { transport: 'android', installationId }, { canExecute: expect.any(Function) });
  });

  it('invites an unasked installation and registers categories only after a permission gesture', async () => {
    const h = setup();
    h.activitySync.set(true);
    h.push.checkPermissions.mockResolvedValue({ receive: 'prompt' });
    const service = h.service();
    await vi.waitFor(() => expect(service.canInvite()).toBe(true));
    expect(h.push.requestPermissions).not.toHaveBeenCalled();
    expect(h.records.size).toBe(0);
    h.push.checkPermissions.mockResolvedValue({ receive: 'granted' });
    expect(await service.enable()).toBe(true);
    expect(h.push.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: ANDROID_ACTIVITY_SYNC_CHANNEL }));
    expect(h.records.get(path)).toMatchObject(saved);
    expect(service.state()).toBe('enabled');
    expect(service.canInvite()).toBe(false);
    expect(h.initializeMorningCheckIn).toHaveBeenCalledExactlyOnceWith('owner');
    expect(h.push.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: ANDROID_CATEGORY_CHANNELS.history_import }));
  });

  it('leaves a fresh opt-in unregistered when Android cannot create a category channel', async () => {
    const h = setup();
    h.push.createChannel.mockImplementation(async ({ id }) => {
      if (id === ANDROID_CATEGORY_CHANNELS.history_import) throw new Error('Unavailable');
    });
    const service = h.service();
    await vi.waitFor(() => expect(service.canEnable()).toBe(true));

    expect(await service.enable()).toBe(false);
    expect(h.push.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: ANDROID_CATEGORY_CHANNELS.history_import }));
    expect(h.transaction.set).not.toHaveBeenCalled();
    expect(h.functions.call).not.toHaveBeenCalled();
    expect(h.native.notificationToken).not.toHaveBeenCalled();
    expect(h.initializeMorningCheckIn).not.toHaveBeenCalled();
    expect(h.records.size).toBe(0);
    expect(localStorage.getItem(storedKey)).toBeNull();
    expect(service.canTest()).toBe(false);
    expect(service.canEnable()).toBe(true);
    expect(service.message()).toBe('Could not enable Android notifications. Please try again.');
  });

  it('creates all missing notification channels for enabled installations on upgrade without asking again or changing consent', async () => {
    const h = setup();
    retain();
    h.records.set(path, saved);
    h.push.createChannel.mockRejectedValueOnce(new Error('Unavailable'));
    const service = h.service();
    await vi.waitFor(() => expect(service.state()).toBe('enabled'));
    await service.refreshRegistration();
    await service.refreshRegistration();
    expect(h.initializeMorningCheckIn).toHaveBeenCalledWith('owner');
    expect(service.state()).toBe('enabled');
    expect(h.push.createChannel).toHaveBeenCalledTimes(NOTIFICATION_CATEGORIES.length + 1);
    expect(new Set(h.push.createChannel.mock.calls.map(([channel]) => channel.name)))
      .toEqual(new Set(NOTIFICATION_CATEGORIES.map(category => category.label)));
    expect(h.push.createChannel).toHaveBeenLastCalledWith({ id: ANDROID_CATEGORY_CHANNELS.history_import, name: 'History imports', importance: 4 });
    expect(h.push.requestPermissions).not.toHaveBeenCalled();
    expect(h.transaction.update).not.toHaveBeenCalled();
  });

  it('enrolls an older enabled installation once without a new permission prompt', async () => {
    const h = setup();

    retain();
    h.records.set(path, legacy);
    const service = h.service();

    await vi.waitFor(() => expect(service.state()).toBe('enabled'));
    expect(h.initializeMorningCheckIn).toHaveBeenCalledExactlyOnceWith('owner');
    await service.refreshRegistration();
    expect(h.functions.call).toHaveBeenCalledExactlyOnceWith('enrollAndroidNotificationDevice',
      { installationId, generation }, { canExecute: expect.any(Function) });
    expect(h.push.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: ANDROID_CATEGORY_CHANNELS.history_import }));
    expect(h.push.requestPermissions).not.toHaveBeenCalled();
    expect(h.records.get(path)).toEqual(saved);
    expect(service.canTest()).toBe(true);
  });

  it('rechecks an existing installation when Remote Config enables notifications after startup', async () => {
    const h = setup();

    h.androidPushEnabled.set(false);
    retain();
    h.records.set(path, legacy);
    const service = h.service();

    await vi.waitFor(() => expect(h.native.notificationToken).toHaveBeenCalledOnce());
    expect(service.canTest()).toBe(false);
    expect(h.functions.call).not.toHaveBeenCalled();
    h.androidPushEnabled.set(true);
    TestBed.tick();
    await vi.waitFor(() => expect(service.state()).toBe('enabled'));
    expect(h.functions.call).toHaveBeenCalledOnce();
  });

  it('retries only the failed channel before confirming an older registration', async () => {
    const h = setup();

    retain();
    h.records.set(path, legacy);
    h.push.createChannel.mockImplementation(async ({ id }) => {
      if (id === ANDROID_CATEGORY_CHANNELS.history_import) throw new Error('Unavailable');
    });
    const service = h.service();

    await vi.waitFor(() => expect(service.message()).toContain('Could not verify'));
    expect(h.push.createChannel).toHaveBeenCalledTimes(NOTIFICATION_CATEGORIES.length);
    expect(h.functions.call).not.toHaveBeenCalled();
    expect(service.canTest()).toBe(false);
    expect(service.canDisable()).toBe(true);
    h.push.createChannel.mockClear().mockResolvedValue(undefined);
    await service.refreshRegistration();
    expect(h.push.createChannel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: ANDROID_CATEGORY_CHANNELS.history_import }));
    expect(h.push.requestPermissions).not.toHaveBeenCalled();
    expect(h.records.get(path)).toEqual(saved);
    expect(service.state()).toBe('enabled');
    expect(service.message()).toBe('');
  });

  it('allows retry or disable at the device limit without claiming notifications are enabled', async () => {
    const h = setup();

    retain();
    h.records.set(path, legacy);
    h.functions.call.mockResolvedValueOnce({ data: { status: 'device_limit' } });
    const service = h.service();

    await vi.waitFor(() => expect(service.message()).toMatch(/up to 20 Android devices.*Disable another Android device/));
    expect(service.deviceLimitReached()).toBe(true);
    expect(service.message()).toContain('marked “Uses a device slot”');
    expect(h.records.get(path)).toEqual(legacy);
    expect(service.state()).toBe('unavailable');
    expect(service.canTest()).toBe(false);
    expect(service.canDisable()).toBe(true);
    expect(h.initializeMorningCheckIn).not.toHaveBeenCalled();
    await service.refreshRegistration();
    expect(service.state()).toBe('enabled');
    expect(service.message()).toBe('');
    expect(service.deviceLimitReached()).toBe(false);
  });

  it('uses the rotated generation without submitting a create request for an older installation', async () => {
    const h = setup();

    retain();
    h.records.set(path, legacy);
    h.uuid.mockReset().mockReturnValue(rotated);
    h.native.notificationToken.mockResolvedValue({ token: token + '-rotated' });
    const service = h.service();

    await vi.waitFor(() => expect(service.state()).toBe('enabled'));
    expect(h.transaction.update).toHaveBeenCalledOnce();
    expect(h.functions.call).toHaveBeenCalledExactlyOnceWith('enrollAndroidNotificationDevice',
      { installationId, generation: rotated }, { canExecute: expect.any(Function) });
  });

  it('does not enroll an older installation when permission has been revoked', async () => {
    const h = setup();

    retain();
    h.records.set(path, legacy);
    h.native.notificationsAllowed.mockResolvedValue({ allowed: false });
    const service = h.service();

    await vi.waitFor(() => expect(service.state()).toBe('denied'));
    expect(h.push.requestPermissions).not.toHaveBeenCalled();
    expect(h.functions.call).not.toHaveBeenCalled();
    expect(h.native.notificationToken).not.toHaveBeenCalled();
    expect(h.records.has(path)).toBe(false);
  });

  it('does not recreate a registration removed remotely while setting up Android channels', async () => {
    const h = setup();

    retain();
    h.records.set(path, legacy);
    h.push.createChannel.mockImplementationOnce(async () => { h.records.delete(path); });
    const service = h.service();

    await vi.waitFor(() => expect(service.message()).toContain('Could not verify'));
    expect(h.functions.call).toHaveBeenCalledExactlyOnceWith('enrollAndroidNotificationDevice',
      { installationId, generation }, { canExecute: expect.any(Function) });
    await service.refreshRegistration();
    expect(service.canEnable()).toBe(true);
    expect(h.records.has(path)).toBe(false);
    expect(h.initializeMorningCheckIn).not.toHaveBeenCalled();
  });

  it('lets disable win while an older enrollment is in flight', async () => {
    const h = setup();

    retain();
    h.records.set(path, legacy);
    let finish!: () => void;

    h.functions.call.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => {
        h.records.set(path, saved);
        resolve({ data: { status: 'enabled' } });
      };
    }));

    const service = h.service();

    await vi.waitFor(() => expect(h.functions.call).toHaveBeenCalledOnce());
    const disabling = service.disable();

    await vi.waitFor(() => expect(h.native.revokeNotificationToken).toHaveBeenCalledOnce());
    expect(h.transaction.delete).not.toHaveBeenCalled();
    finish();
    expect(await disabling).toBe(true);
    expect(h.records.has(path)).toBe(false);
    expect(service.canEnable()).toBe(true);
    expect(h.initializeMorningCheckIn).not.toHaveBeenCalled();
  });

  it('repairs channels and initializes Morning check-in for an enrolled phone before a failed token lookup', async () => {
    const h = setup();

    retain();
    h.records.set(path, saved);
    h.native.notificationToken.mockRejectedValueOnce(new Error('Token unavailable'));
    const service = h.service();

    await vi.waitFor(() => expect(service.message()).toContain('Could not verify'));
    expect(h.push.createChannel).toHaveBeenCalledTimes(NOTIFICATION_CATEGORIES.length);
    expect(h.push.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: ANDROID_CATEGORY_CHANNELS.history_import }));
    expect(h.records.get(path)).toEqual(saved);
    expect(h.functions.call).not.toHaveBeenCalled();
    expect(h.initializeMorningCheckIn).toHaveBeenCalledExactlyOnceWith('owner');
    expect(h.initializeMorningCheckIn).toHaveBeenCalledBefore(h.native.notificationToken);
    await service.refreshRegistration();
    expect(service.state()).toBe('enabled');
    expect(h.initializeMorningCheckIn).toHaveBeenCalledTimes(2);
    expect(h.push.createChannel).toHaveBeenCalledTimes(NOTIFICATION_CATEGORIES.length);
  });

  it('waits for a verified token before enrolling an older phone', async () => {
    const h = setup();

    retain();
    h.records.set(path, legacy);
    h.native.notificationToken.mockRejectedValueOnce(new Error('Token unavailable'));
    const service = h.service();

    await vi.waitFor(() => expect(service.message()).toContain('Could not verify'));
    expect(h.functions.call).not.toHaveBeenCalled();
    expect(h.records.get(path)).toEqual(legacy);
    expect(h.initializeMorningCheckIn).not.toHaveBeenCalled();
    await service.refreshRegistration();
    expect(h.functions.call).toHaveBeenCalledOnce();
    expect(h.initializeMorningCheckIn).toHaveBeenCalledExactlyOnceWith('owner');
    expect(h.functions.call).toHaveBeenCalledBefore(h.initializeMorningCheckIn);
    expect(service.state()).toBe('enabled');
  });

  it('rotates a token during refresh even when channel creation fails', async () => {
    const h = setup();
    retain();
    h.records.set(path, saved);
    h.push.createChannel.mockImplementation(async ({ id }) => {
      if (id === ANDROID_CATEGORY_CHANNELS.history_import) throw new Error('Unavailable');
    });
    const newToken = token + '-rotated';
    h.native.notificationToken.mockResolvedValue({ token: newToken });
    const service = h.service();
    await vi.waitFor(() => expect(h.records.get(path)).toMatchObject({ activitySync: true, token: newToken }));

    expect(service.state()).toBe('enabled');
    expect(h.push.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: ANDROID_CATEGORY_CHANNELS.history_import }));
    expect(h.transaction.update).toHaveBeenCalledOnce();
    expect(h.push.requestPermissions).not.toHaveBeenCalled();
  });

  it('leaves no registration after permission denial', async () => {
    const h = setup(), service = h.service();
    h.push.requestPermissions.mockResolvedValue({ receive: 'denied' });
    await vi.waitFor(() => expect(service.canEnable()).toBe(true));
    expect(await service.enable()).toBe(false);
    expect(service.state()).toBe('denied');
    expect(h.native.notificationToken).not.toHaveBeenCalled();
    expect(h.records.size).toBe(0);
  });

  it('updates a rotated token and reconciles remote disable without recreating the document', async () => {
    const h = setup(); retain(); h.records.set(path, saved);
    const newToken = token + '-rotated';
    h.native.notificationToken.mockResolvedValue({ token: newToken });
    h.transaction.update.mockClear();
    const service = h.service();
    await vi.waitFor(() => expect(h.records.get(path)).toMatchObject({ token: newToken }));
    h.records.delete(path);
    await service.refreshRegistration();
    await service.refreshRegistration();
    expect(h.transaction.set).not.toHaveBeenCalled();
    expect(h.native.revokeNotificationToken).toHaveBeenCalledOnce();
    expect(service.registered()).toBe(false);
  });

  it('invalidates an in-flight rotation before sign-out cleanup and requires a fresh opt-in for the next account', async () => {
    const h = setup(); retain(); h.records.set(path, saved);
    let resolve!: (value: { token: string }) => void;
    h.native.notificationToken.mockImplementation(() => new Promise(done => { resolve = done; }));
    const service = h.service();
    await vi.waitFor(() => expect(h.native.notificationToken).toHaveBeenCalledOnce());
    const signingOut = h.cleanup().run('signed_out');
    resolve({ token: token + '-late' });
    await signingOut;
    h.auth.currentUser = createOwner('next'); h.owners.next(h.auth.currentUser);
    await vi.waitFor(() => expect(service.canEnable()).toBe(true));
    expect(h.transaction.update).not.toHaveBeenCalled();
    expect(h.records.size).toBe(0);
  });

  it('blocks a different account until either server removal or token invalidation is confirmed', async () => {
    const h = setup(); retain('revoking');
    h.auth.currentUser = createOwner('next'); h.owners.next(h.auth.currentUser);
    h.native.revokeNotificationToken.mockRejectedValue(new Error('offline'));
    const service = h.service();
    await vi.waitFor(() => expect(h.native.revokeNotificationToken).toHaveBeenCalled());
    expect(service.canEnable()).toBe(false);
    expect(h.records.size).toBe(0);
    h.native.revokeNotificationToken.mockResolvedValue(undefined);
    await service.refreshRegistration(); await service.refreshRegistration();
    expect(service.canEnable()).toBe(true);
  });

  it('waits for initial routing before opening a single or grouped activity alert', async () => {
    const h = setup();
    retain();
    h.records.set(path, saved);
    h.router.navigated = false;
    const service = h.service();
    await vi.waitFor(() => expect(service.state()).toBe('enabled'));

    const tap = (device: string, eventId?: string) => h.listeners.get('pushNotificationActionPerformed')?.({
      actionId: 'tap', notification: { data: { kind: ANDROID_ACTIVITY_SYNC_KIND, installationId: device, eventId } },
    });

    tap(rotated, 'other');
    tap(installationId, '../settings');
    tap(installationId, 'activity #1');
    await Promise.resolve();
    expect(h.router.navigateByUrl).not.toHaveBeenCalled();
    h.router.navigated = true;
    h.router.events.next(new NavigationEnd(1, '/', '/activities'));
    await vi.waitFor(() => expect(h.router.navigateByUrl).toHaveBeenCalledExactlyOnceWith('/user/owner/event/activity%20%231'));
    tap(installationId);
    await vi.waitFor(() => expect(h.router.navigateByUrl).toHaveBeenLastCalledWith('/activities'));
    expect(h.router.navigateByUrl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['history_import', '/services?serviceName=Suunto%20app&tool=history'],
    ['activity_delivery', '/send-activities/suunto?batch=batch-1&source=saved'],
    ['activity_delivery', '/services?serviceName=Suunto%20app'],
    ['training_send', '/training/plans/plan/p?sync=attention'],
    ['training_sync', '/training/plans?sync=attention'],
    ['connection_attention', '/services'],
    ['morning_check_in', '/dashboard?focus=readiness'],
  ])('opens the same local destination on %s only for the current Android installation', async (category, destination) => {
    const h = setup();
    retain();
    h.records.set(path, saved);
    const service = h.service();
    await vi.waitFor(() => expect(service.state()).toBe('enabled'));

    const tap = (id: string, route: string | undefined, kind = category) => h.listeners.get('pushNotificationActionPerformed')?.({
      actionId: 'tap', notification: { data: { kind: ANDROID_CATEGORY_KIND, installationId: id, category: kind, path: route } },
    });

    tap(rotated, destination);
    tap(installationId, destination + '&redirect=/settings');
    tap(installationId, 'https://other.invalid' + destination);
    tap(installationId, '/training/plans/plan/../settings?sync=attention');
    tap(installationId, destination, 'unknown');
    tap(installationId, undefined);
    tap(installationId, destination);
    await vi.waitFor(() => expect(h.router.navigateByUrl).toHaveBeenCalledExactlyOnceWith(destination));
    h.auth.currentUser = createOwner('next');
    tap(installationId, destination);
    await Promise.resolve();
    expect(h.router.navigateByUrl).toHaveBeenCalledOnce();
  });

  it('routes a notification tap only for the current consenting installation', async () => {
    const h = setup(); retain(); h.records.set(path, saved);
    const service = h.service();
    await vi.waitFor(() => expect(service.canTest()).toBe(true));
    const tap = h.listeners.get('pushNotificationActionPerformed');
    tap?.({ actionId: 'tap', notification: { data: { kind: ANDROID_PUSH_TEST_KIND, installationId: rotated } } });
    expect(h.router.navigateByUrl).not.toHaveBeenCalled();
    tap?.({ actionId: 'tap', notification: { data: { kind: ANDROID_PUSH_TEST_KIND, installationId } } });
    await vi.waitFor(() => expect(h.router.navigateByUrl).toHaveBeenCalledExactlyOnceWith('/settings?section=notifications'));
  });
});
