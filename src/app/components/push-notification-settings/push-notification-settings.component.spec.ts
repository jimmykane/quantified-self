import { TestBed } from '@angular/core/testing';
import { computed, signal } from '@angular/core';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PushNotificationSettingsComponent } from './push-notification-settings.component';
import { Auth } from 'app/firebase/auth';
import { ANDROID_NOTIFICATION_DEVICE, NotificationDeviceControlsComponent } from '../notification-device-controls/notification-device-controls.component';
import { AndroidNotificationService } from '../../services/android-notification.service';
import { By } from '@angular/platform-browser';
import { NOTIFICATION_CATEGORIES } from '@shared/notification-categories';
import { AppNotificationPreferencesService } from '../../services/app.notification-preferences.service';
import { AppPushService } from '../../services/app.push.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppNotificationDevicesService, type NotificationDevice } from '../../services/app.notification-devices.service';

function createPushMock() {
  return {
    state: signal('disabled'),
    operation: signal<string | null>(null),
    message: signal(''),
    unavailableReason: signal(''),
    registered: signal(false),
    canEnable: signal(true),
    canDisable: signal(false),
    canTest: signal(false),
    enable: vi.fn(),
    disable: vi.fn(),
    sendTest: vi.fn(),
    refreshRegistration: vi.fn(),
  };
}

const push = createPushMock();
const androidPush = createPushMock();
const categoryEnabled = signal(true);

const preferences = { status: signal('ready'), saving: signal<string | null>(null), message: signal(''), canEdit: signal(true), reloadRequired: signal(false),
  categories: computed(() => NOTIFICATION_CATEGORIES.map(category => ({ ...category, enabled: categoryEnabled() }))),
  isEnabled: () => categoryEnabled(), setEnabled: vi.fn(), reload: vi.fn() };

const haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };

const device: NotificationDevice & { current: boolean } = { id: '00000000-0000-4000-8000-000000000001', generation: 'generation', origin: 'https://quantified-self.io',
  label: 'Chrome on macOS', site: 'Production', registeredAt: new Date(1000), current: true };

const devices = { androidLimitReached: signal(false), devices: signal([device]), status: signal('ready'), saving: signal<string | null>(null), message: signal(''),
  canManage: signal(true), canReload: signal(true), hasMore: signal(false), loadingMore: signal(false),
  reload: vi.fn(), loadMore: vi.fn(), disable: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks(); categoryEnabled.set(true); preferences.status.set('ready'); preferences.saving.set(null);
  preferences.message.set(''); preferences.canEdit.set(true); preferences.reloadRequired.set(false); preferences.setEnabled.mockResolvedValue(true);

  for (const service of [push, androidPush]) {
    service.state.set('disabled');
    service.operation.set(null);
    service.message.set('');
    service.unavailableReason.set('');
    service.registered.set(false);
    service.canEnable.set(true);
    service.canDisable.set(false);
    service.canTest.set(false);
    service.enable.mockResolvedValue(true);
    service.disable.mockResolvedValue(true);
  }

  androidPush.sendTest.mockResolvedValue(true);
  devices.androidLimitReached.set(false);
  devices.devices.set([device]); devices.status.set('ready'); devices.saving.set(null); devices.message.set('');
  devices.canManage.set(true); devices.canReload.set(true); devices.hasMore.set(false); devices.loadingMore.set(false);
  devices.disable.mockResolvedValue(true); devices.reload.mockResolvedValue(undefined);
  TestBed.configureTestingModule({ imports: [PushNotificationSettingsComponent], providers: [
    { provide: AppNotificationPreferencesService, useValue: preferences },
    { provide: Auth, useValue: { currentUser: { uid: 'owner' } } },
    { provide: AppPushService, useValue: push }, { provide: AndroidNotificationService, useValue: androidPush },
    { provide: AppHapticsService, useValue: haptics },
  ] }).overrideComponent(PushNotificationSettingsComponent, { set: { providers: [{ provide: AppNotificationDevicesService, useValue: devices }] } });
});

describe('notification Settings', () => {
  it('renders real controls and stays silent on initialization', () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent); fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const toggle = root.querySelector<HTMLButtonElement>('.notification-device [role="switch"]')!;
    expect(root.textContent).toContain('This browser');
    expect(toggle.getAttribute('aria-label')).toBe('Notifications on this device');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toggle.disabled).toBe(false);
    expect(root.querySelector<HTMLButtonElement>('[aria-label="Send test notification"]')!.disabled).toBe(true);
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it.each([
    { platform: 'web', isAndroid: false, service: push, otherService: androidPush },
    { platform: 'Android', isAndroid: true, service: androidPush, otherService: push },
  ])('enables and disables the current $platform device from Settings', async ({ isAndroid, service, otherService }) => {
    TestBed.overrideProvider(ANDROID_NOTIFICATION_DEVICE, { useValue: isAndroid });
    categoryEnabled.set(false);
    let finishEnable!: (result: boolean) => void;
    service.enable.mockReturnValueOnce(new Promise<boolean>(resolve => { finishEnable = resolve; }));
    service.disable.mockImplementationOnce(async () => {
      service.state.set('disabled');
      service.registered.set(false);
      service.canEnable.set(true);
      service.canDisable.set(false);
      service.canTest.set(false);

      return true;
    });

    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges();
    const settings: HTMLElement = fixture.nativeElement;
    const toggle = settings.querySelector<HTMLButtonElement>('.notification-device [role="switch"]')!;
    const test = settings.querySelector<HTMLButtonElement>('[aria-label="Send test notification"]')!;
    expect(toggle.disabled).toBe(false);
    expect(service.enable).not.toHaveBeenCalled();
    toggle.click();
    expect(service.enable).toHaveBeenCalledOnce();
    fixture.detectChanges();
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(settings.querySelector('mat-spinner')?.getAttribute('aria-label')).toBe('Enabling notifications');
    // Native enrollment temporarily has an installation before its token is confirmed.
    service.registered.set(true);
    service.state.set('unavailable');
    fixture.detectChanges();
    expect(settings.querySelector('.notification-device [role="switch"]')).toBe(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(settings.textContent).not.toContain('Notifications are currently unavailable');
    expect(haptics.success).not.toHaveBeenCalled();

    service.state.set('enabled');
    service.canEnable.set(false);
    service.canDisable.set(true);
    service.canTest.set(true);
    finishEnable(true);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(toggle.disabled).toBe(false);
    expect(test.disabled).toBe(false);
    expect(haptics.success).toHaveBeenCalledOnce();
    toggle.click();
    expect(service.disable).toHaveBeenCalledOnce();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(test.disabled).toBe(true);
    expect(otherService.enable).not.toHaveBeenCalled();
    expect(otherService.disable).not.toHaveBeenCalled();
    expect(preferences.setEnabled).not.toHaveBeenCalled();
    expect(devices.reload).toHaveBeenCalledTimes(2);
    expect(haptics.success).toHaveBeenCalledTimes(2);
  });

  it('keeps the switch off when enabling fails and allows another attempt', async () => {
    push.enable.mockResolvedValueOnce(false);
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector('.notification-device [role="switch"]');
    toggle.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toggle.disabled).toBe(false);
    expect(haptics.error).toHaveBeenCalledOnce();
    expect(haptics.success).not.toHaveBeenCalled();
  });

  it('opens the device list inline without reloading or changing categories', () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const trigger = root.querySelector<HTMLButtonElement>('.notification-device-trigger')!;
    const list = root.querySelector<HTMLElement>('#' + trigger.getAttribute('aria-controls'))!;
    expect(list.hidden).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.textContent).toContain('Devices (1)');
    expect(fixture.componentInstance.summary()).toBe('7 of 7 categories on · 1 device');
    devices.hasMore.set(true);
    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.textContent).toContain('Devices (1+)');
    expect(fixture.componentInstance.summary()).toBe('7 of 7 categories on · 1+ devices');
    expect(list.hidden).toBe(false);
    expect(haptics.selection).toHaveBeenCalledOnce();
    devices.status.set('error');
    trigger.click();
    fixture.detectChanges();
    expect(list.hidden).toBe(true);
    expect(trigger.textContent).not.toContain('(1');
    expect(fixture.componentInstance.summary()).toBeNull();
    expect(haptics.selection).toHaveBeenCalledTimes(2);
    expect(devices.reload).not.toHaveBeenCalled();
    expect(preferences.setEnabled).not.toHaveBeenCalled();
  });

  it('shows one control for the current Android device and lets the user send a test', async () => {
    TestBed.overrideProvider(ANDROID_NOTIFICATION_DEVICE, { useValue: true });
    androidPush.state.set('enabled');
    androidPush.registered.set(true);
    androidPush.canEnable.set(false);
    androidPush.canDisable.set(true);
    androidPush.canTest.set(true);
    androidPush.message.set('Notifications enabled on this device.');
    devices.devices.set([
      { ...device, id: 'android-01', transport: 'android', label: 'Quantified Self on Android', site: 'Beta' },
      { ...device, current: false },
    ]);
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges();

    const buttons = [...fixture.nativeElement.querySelectorAll('.notification-actions button')] as HTMLButtonElement[];
    const rows = fixture.nativeElement.querySelectorAll('.notification-device-row');

    expect(fixture.nativeElement.querySelectorAll('app-notification-device-controls [role="status"]')).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('This Android device');
    expect(fixture.nativeElement.textContent).toContain('Notifications on');
    expect(fixture.nativeElement.textContent).not.toMatch(/category alerts|test notifications only/i);
    expect(buttons).toHaveLength(2);
    const switches = fixture.nativeElement.querySelectorAll('.notification-device [role="switch"]');
    expect(switches).toHaveLength(1);
    expect(switches[0].disabled).toBe(false);
    buttons.find(button => button.textContent.includes('Devices'))!.click();
    fixture.detectChanges();
    expect(rows[0].querySelector('button')).toBeNull();
    expect(rows[1].querySelector('button').disabled).toBe(false);
    buttons.find(button => button.textContent.includes('Send test'))!.click();
    await fixture.whenStable();
    expect(androidPush.sendTest).toHaveBeenCalledOnce();
    expect(androidPush.enable).not.toHaveBeenCalled();
    expect(push.enable).not.toHaveBeenCalled();
    expect(preferences.setEnabled).not.toHaveBeenCalled();
  });

  it('identifies only the Android devices that can free a slot when the limit is reached', async () => {
    const enrolled = { ...device, id: 'enrolled', transport: 'android' as const, label: 'Quantified Self on Android',
      current: false, usesAndroidSlot: true };

    const older = { ...enrolled, id: 'older', usesAndroidSlot: false };

    devices.devices.set([device, older, enrolled]);
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);

    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Uses a device slot');
    devices.androidLimitReached.set(true);
    fixture.componentInstance.deviceActionFinished('enable');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#notification-devices').hidden).toBe(false);
    const rows = fixture.nativeElement.querySelectorAll('.notification-device-row');

    expect(rows[0].textContent).not.toContain('Uses a device slot');
    expect(rows[1].textContent).not.toContain('Uses a device slot');
    expect(rows[2].textContent).toContain('Uses a device slot');
    rows[2].querySelector('button').click();
    await fixture.whenStable();
    expect(devices.disable).toHaveBeenCalledExactlyOnceWith(enrolled);
    expect(preferences.setEnabled).not.toHaveBeenCalled();
  });

  it('shows Android permission recovery in Settings', () => {
    TestBed.overrideProvider(ANDROID_NOTIFICATION_DEVICE, { useValue: true });
    androidPush.state.set('denied');
    androidPush.canEnable.set(false);
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Allow them in Android app settings');
    expect(fixture.nativeElement.textContent).not.toContain('Enable on this device');
    expect(fixture.nativeElement.querySelector('.notification-device [role="switch"]')).toBeNull();
    expect(push.enable).not.toHaveBeenCalled();
  });

  it.each([
    ['denied', 'site’s permissions in your browser settings'],
    ['install-required', 'add Quantified Self to your Home Screen'],
  ])('shows browser instructions for %s in Settings', (state, instructions) => {
    push.state.set(state);
    push.canEnable.set(false);
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(instructions);
    expect(fixture.nativeElement.textContent).not.toContain('Enable on this device');
    expect(fixture.nativeElement.querySelector('.notification-device [role="switch"]')).toBeNull();
    expect(push.enable).not.toHaveBeenCalled();
  });

  it('retries a registration check without requesting permission or writing categories', async () => {
    push.state.set('unavailable');
    push.canEnable.set(false);
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges();

    const buttons = [...fixture.nativeElement.querySelectorAll('.notification-actions button')] as HTMLButtonElement[];
    buttons.find(button => button.textContent.trim() === 'Retry')!.click();
    await fixture.whenStable();
    expect(push.refreshRegistration).toHaveBeenCalledOnce();
    expect(push.enable).not.toHaveBeenCalled();
    expect(preferences.setEnabled).not.toHaveBeenCalled();
  });

  it('shows the saved registration status when the browser connection is unavailable', () => {
    push.state.set('unavailable');
    push.unavailableReason.set('This device is still registered.');
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('This device is still registered.');
  });
  it.each(['unavailable', 'disabled'])('can retry a retained %s browser registration without disabling it first', async state => {
    push.state.set(state);
    push.registered.set(true);
    push.canDisable.set(true);
    push.unavailableReason.set('Could not check this device. Enable this device to retry.');
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges();

    const buttons = [...fixture.nativeElement.querySelectorAll('.notification-actions button')] as HTMLButtonElement[];
    const enable = buttons.find(button => button.textContent.includes('Enable on this device'));
    const disable = buttons.find(button => button.textContent.includes('Disable on this device'));
    expect(enable?.disabled).toBe(false);
    expect(disable?.disabled).toBe(false);
    enable!.click();
    expect(push.enable).toHaveBeenCalledOnce();
    await fixture.whenStable();
    expect(push.disable).not.toHaveBeenCalled();
    expect(preferences.setEnabled).not.toHaveBeenCalled();
  });
  it('renders the default-on category and keeps its saved state while a change is pending or fails', async () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent); fixture.detectChanges();
    const toggle = fixture.debugElement.query(By.css('.notification-categories mat-slide-toggle')).componentInstance;
    expect(toggle.checked).toBe(true); expect(toggle.disabled).toBe(false);
    expect(fixture.debugElement.queryAll(By.css('.notification-categories mat-slide-toggle'))).toHaveLength(NOTIFICATION_CATEGORIES.length);
    const history = fixture.nativeElement.querySelector('.notification-category-row [role="switch"]');
    expect(history.getAttribute('aria-label')).toBe('History imports');
    expect(history.getAttribute('aria-describedby')).toBe('notification-category-history_import');
    expect(fixture.nativeElement.textContent).toContain('all your enabled browsers and Android devices');
    expect(fixture.nativeElement.textContent).toContain('Training sync');
    expect(fixture.nativeElement.textContent).toContain('Training send results');
    expect(fixture.nativeElement.textContent).toContain('Morning check-in');
    expect(fixture.nativeElement.textContent).toContain('Connection issues');
    expect(fixture.nativeElement.textContent).toContain('New activities synced');
    expect(fixture.nativeElement.textContent).toContain('Activity delivery');
    expect(fixture.nativeElement.textContent).toContain('History imports are excluded');
    expect(fixture.nativeElement.textContent).toContain('import results arrive automatically on enabled Android devices');
    expect(fixture.nativeElement.textContent).toContain('For a browser alert, select the checkbox');
    expect(fixture.nativeElement.textContent).toContain('Morning check-in is on by default');
    let reject!: (error: Error) => void;
    preferences.setEnabled.mockImplementationOnce(() => new Promise((_done, fail) => { reject = fail; }));
    toggle.checked = false;
    const pending = fixture.componentInstance.setCategory('history_import', false, toggle);
    expect(toggle.checked).toBe(true); expect(preferences.setEnabled).toHaveBeenCalledWith('history_import', false);
    preferences.saving.set('history_import'); preferences.canEdit.set(false); fixture.detectChanges();
    expect(toggle.disabled).toBe(true); expect(fixture.nativeElement.textContent).toContain('Saving category preference');
    reject(new Error('failed')); await pending;
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.error).toHaveBeenCalledOnce();
    expect(haptics.success).not.toHaveBeenCalled(); expect(toggle.checked).toBe(true);
  });
  it('gives category feedback only for accepted actions and successful writes', async () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    await fixture.componentInstance.setCategory('history_import', true);
    expect(haptics.selection).not.toHaveBeenCalled();
    await fixture.componentInstance.setCategory('history_import', false);
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce();
    haptics.success.mockClear(); preferences.setEnabled.mockResolvedValueOnce(false);
    await fixture.componentInstance.setCategory('history_import', false); expect(haptics.success).not.toHaveBeenCalled();
    preferences.canEdit.set(false); preferences.setEnabled.mockClear();
    await fixture.componentInstance.setCategory('history_import', false); expect(preferences.setEnabled).not.toHaveBeenCalled();
  });
  it('offers an explicit category reload after a read error', () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.componentInstance.retryCategories(); expect(haptics.selection).not.toHaveBeenCalled();
    preferences.status.set('error'); preferences.canEdit.set(false); fixture.detectChanges();
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((item: HTMLButtonElement) => item.textContent.includes('Retry category')) as HTMLButtonElement;
    button.click(); expect(preferences.reload).toHaveBeenCalledOnce(); expect(haptics.selection).toHaveBeenCalledOnce();
  });
  it('labels failed-queue recovery as an explicit app reload and keeps all category changes blocked', () => {
    preferences.status.set('error'); preferences.canEdit.set(false); preferences.reloadRequired.set(true);
    preferences.message.set('Notification settings could not reconnect. Reload the app to try again.');
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent); fixture.detectChanges();
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((item: HTMLButtonElement) => item.textContent.trim() === 'Reload app') as HTMLButtonElement;
    expect(button).toBeTruthy(); expect(fixture.nativeElement.textContent).not.toContain('Retry category settings');

    for (const toggle of fixture.debugElement.queryAll(By.css('.notification-categories mat-slide-toggle'))) expect(toggle.componentInstance.disabled).toBe(true);
    expect(preferences.reload).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
    button.click(); expect(preferences.reload).toHaveBeenCalledOnce(); expect(haptics.selection).toHaveBeenCalledOnce();
    expect(haptics.success).not.toHaveBeenCalled(); expect(haptics.error).not.toHaveBeenCalled();
  });
  it('owns accepted-action feedback and reports async success/error exactly once', async () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent); fixture.detectChanges();
    await fixture.debugElement.query(By.directive(NotificationDeviceControlsComponent)).componentInstance.act('enable'); expect(push.enable).toHaveBeenCalledOnce(); expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce();
    push.canTest.set(true); push.sendTest.mockRejectedValueOnce(new Error('failed'));
    await fixture.debugElement.query(By.directive(NotificationDeviceControlsComponent)).componentInstance.act('test'); expect(haptics.error).toHaveBeenCalledOnce();
    push.canEnable.set(false); await fixture.debugElement.query(By.directive(NotificationDeviceControlsComponent)).componentInstance.act('enable'); expect(push.enable).toHaveBeenCalledOnce();
  });
  it('does not give success feedback for an expired self-test registration', async () => {
    push.canTest.set(true); push.sendTest.mockResolvedValueOnce(false);
    devices.reload.mockImplementationOnce(async () => { devices.devices.set([]); });
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges(); expect(fixture.nativeElement.querySelectorAll('.notification-device-row')).toHaveLength(1);
    await fixture.debugElement.query(By.directive(NotificationDeviceControlsComponent)).componentInstance.act('test');
    fixture.detectChanges(); expect(fixture.nativeElement.querySelectorAll('.notification-device-row')).toHaveLength(0);
    expect(haptics.error).toHaveBeenCalledOnce(); expect(haptics.success).not.toHaveBeenCalled();
  });
  it('reconciles the device list when server removal succeeds but browser cleanup fails', async () => {
    push.canDisable.set(true);
    let fail!: (error: Error) => void;
    push.disable.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    devices.reload.mockImplementationOnce(async () => { devices.devices.set([]); });
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent); fixture.detectChanges();
    const pending = fixture.debugElement.query(By.directive(NotificationDeviceControlsComponent)).componentInstance.act('disable');
    expect(devices.reload).not.toHaveBeenCalled();
    fail(new Error('Browser cleanup failed after server removal')); await pending;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.notification-device-row')).toHaveLength(0);
    expect(haptics.error).toHaveBeenCalledOnce(); expect(haptics.success).not.toHaveBeenCalled();
  });
  it.each([
    { state: 'denied', android: true, service: androidPush },
    { state: 'unavailable', android: false, service: push },
  ])('keeps a retained $state registration off while removal is pending', async ({ state, android, service }) => {
    TestBed.overrideProvider(ANDROID_NOTIFICATION_DEVICE, { useValue: android });
    service.state.set(state);
    service.registered.set(true);
    service.canEnable.set(false);
    service.canDisable.set(true);
    let finish!: (removed: boolean) => void;
    service.disable.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    fixture.detectChanges();
    const local: HTMLElement = fixture.nativeElement.querySelector('app-notification-device-controls');
    const remove = Array.from(local.querySelectorAll('button')).find(button => button.textContent.includes('Disable on this device'))!;
    expect(local.querySelector('[role="switch"]')).toBeNull();
    remove.click();
    fixture.detectChanges();
    expect(service.disable).toHaveBeenCalledOnce();
    expect(local.querySelector('[role="switch"]')).toBeNull();
    expect(local.textContent).not.toContain('Notifications on');
    expect(local.contains(remove)).toBe(true);
    expect(remove.disabled).toBe(true);
    expect(local.querySelector('mat-spinner')?.getAttribute('aria-label')).toBe('Disabling notifications');
    expect(haptics.success).not.toHaveBeenCalled();
    finish(false);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(remove.disabled).toBe(false);
    expect(local.querySelector('[role="switch"]')).toBeNull();
    expect(haptics.error).toHaveBeenCalledOnce();
  });

  it('renders pending and blocked states with accessible status', () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    push.registered.set(true); push.state.set('denied'); push.canEnable.set(false); push.operation.set('disable'); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Notifications are blocked');
    expect(fixture.nativeElement.querySelector('mat-spinner')?.getAttribute('aria-label')).toBe('Disabling notifications');
    expect(fixture.nativeElement.querySelector('[aria-live="polite"]')).toBeTruthy();
  });
  it('renders site and current-browser labels with accessible individual controls', () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    devices.devices.set([device, { ...device, id: 'beta-id', site: 'Beta', current: false }]); fixture.detectChanges();
    const rows = [...fixture.nativeElement.querySelectorAll('.notification-device-row')] as HTMLElement[];
    expect(rows).toHaveLength(2); expect(rows[0].textContent).toContain('Production · This browser');
    expect(rows[1].textContent).toContain('Beta'); expect(rows[1].textContent).not.toContain('This browser');
    expect(rows[0].querySelector('button')?.getAttribute('aria-label')).toContain('Chrome on macOS on Production');
    expect(fixture.nativeElement.textContent).toContain('Browser alerts can arrive from both sites');
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('shows per-device progress and gives feedback after the operation succeeds or fails', async () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    let complete!: (value: boolean) => void;
    devices.disable.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const pending = fixture.componentInstance.disableDevice(device);
    devices.saving.set(device.id); devices.canManage.set(false); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.notification-device-row button').disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('.notification-device-row mat-spinner').getAttribute('aria-label')).toBe('Disabling device');
    expect(haptics.success).not.toHaveBeenCalled(); complete(true); await pending; expect(haptics.success).toHaveBeenCalledOnce();
    devices.canManage.set(true); devices.disable.mockRejectedValueOnce(new Error('failed'));
    await fixture.componentInstance.disableDevice(device); expect(haptics.error).toHaveBeenCalledOnce();
    haptics.success.mockClear(); devices.disable.mockResolvedValueOnce(false);
    await fixture.componentInstance.disableDevice(device); expect(haptics.success).not.toHaveBeenCalled();
  });
  it('keeps errors distinct from an empty list and reloads explicitly', async () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    devices.devices.set([]); devices.status.set('error'); devices.message.set('Could not load notification devices.'); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('No notification devices registered');
    expect(fixture.nativeElement.textContent).toContain('Could not load notification devices');
    await fixture.componentInstance.loadDevices(); expect(devices.reload).toHaveBeenCalledOnce();
    devices.hasMore.set(true); await fixture.componentInstance.loadDevices(true); expect(devices.loadMore).toHaveBeenCalledOnce();
  });
  it('does not claim the account has no devices when another page is available', () => {
    const fixture = TestBed.createComponent(PushNotificationSettingsComponent);
    devices.devices.set([]); devices.hasMore.set(true); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('No notification devices registered');
    expect(fixture.nativeElement.textContent).toContain('Show more devices');
    devices.hasMore.set(false); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No notification devices registered');
  });
});
