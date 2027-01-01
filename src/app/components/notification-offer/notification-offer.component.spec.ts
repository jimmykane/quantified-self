import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationOfferComponent } from './notification-offer.component';
import { AppPushService } from '../../services/app.push.service';
import { AppNotificationInvitationService } from '../../services/app.notification-invitation.service';
import { AppNotificationPreferencesService } from '../../services/app.notification-preferences.service';
import { AppRemoteConfigService } from '../../services/app.remote-config.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AndroidNotificationService } from '../../services/android-notification.service';

import { ANDROID_NOTIFICATION_DEVICE } from '../notification-device-controls/notification-device-controls.component';

const push = { state: signal('disabled'), operation: signal<string | null>(null), canEnable: signal(true), canInvite: signal(true),
  enable: vi.fn() };

const androidPush = { ...push, state: signal('disabled'), canEnable: signal(true), canInvite: signal(true), enable: vi.fn() };
const invitation = { uid: signal<string | null>('owner'), due: signal(true), dueForAndroid: signal(true), saving: signal(false), choose: vi.fn() };
const preferences = { isEnabled: vi.fn() };
const config = { webPushActivitySyncEnabled: signal(true), androidActivitySyncEnabled: signal(false) };
const haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };

beforeEach(async () => {
  vi.clearAllMocks(); androidPush.state.set('disabled'); androidPush.canEnable.set(true);
  androidPush.enable.mockResolvedValue(true); androidPush.canInvite.set(true);
  push.state.set('disabled'); push.operation.set(null); push.canEnable.set(true); push.canInvite.set(true);
  push.enable.mockResolvedValue(undefined);
  invitation.uid.set('owner'); invitation.due.set(true); invitation.dueForAndroid.set(true); invitation.saving.set(false);
  invitation.choose.mockResolvedValue(true);
  preferences.isEnabled.mockReturnValue(true); config.webPushActivitySyncEnabled.set(true); config.androidActivitySyncEnabled.set(false);
  await TestBed.configureTestingModule({ imports: [NotificationOfferComponent], providers: [provideRouter([]), provideNoopAnimations(),
    { provide: AppPushService, useValue: push }, { provide: AppNotificationInvitationService, useValue: invitation },
    { provide: AppNotificationPreferencesService, useValue: preferences }, { provide: AppRemoteConfigService, useValue: config },
    { provide: AppHapticsService, useValue: haptics },
    { provide: AndroidNotificationService, useValue: androidPush },
  ] }).compileComponents();
});

function render() {
  const fixture = TestBed.createComponent(NotificationOfferComponent);
  fixture.componentRef.setInput('ownerUid', 'owner'); fixture.detectChanges();

  return fixture;
}

function button(fixture, label: string): HTMLButtonElement {
  return Array.from(fixture.nativeElement.querySelectorAll('button')).find((element: HTMLElement) => element.textContent.includes(label)) as HTMLButtonElement;
}

describe('Dashboard notification invitation', () => {
  it('uses the native Dashboard offer after rollout even if the browser invitation was resolved', async () => {
    TestBed.overrideProvider(ANDROID_NOTIFICATION_DEVICE, { useValue: true });
    invitation.due.set(false); config.webPushActivitySyncEnabled.set(false);
    const fixture = render();
    expect(fixture.nativeElement.querySelector('app-dashboard-action-prompt')).toBeNull();
    config.androidActivitySyncEnabled.set(true); fixture.detectChanges();
    button(fixture, 'Not now').click(); await fixture.whenStable();
    expect(invitation.choose).toHaveBeenCalledWith('snoozed', 'owner', 'android');
    expect(androidPush.enable).not.toHaveBeenCalled();
    button(fixture, 'Enable on this device').click();
    expect(androidPush.enable).toHaveBeenCalledOnce();
    expect(push.enable).not.toHaveBeenCalled();
    await fixture.whenStable();
  });

  it('respects account-wide dismissal on Android', () => {
    TestBed.overrideProvider(ANDROID_NOTIFICATION_DEVICE, { useValue: true });
    config.androidActivitySyncEnabled.set(true); invitation.dueForAndroid.set(false);
    const fixture = render();
    expect(button(fixture, 'Enable on this device')).toBeUndefined();
    expect(androidPush.enable).not.toHaveBeenCalled();
  });

  it('renders the shared dashboard prompt silently and invokes enable directly from its button', async () => {
    const fixture = render();
    expect(fixture.nativeElement.querySelector('app-dashboard-action-prompt')).toBeTruthy();
    expect(push.enable).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
    button(fixture, 'Enable on this device').click(); expect(push.enable).toHaveBeenCalledOnce();
    await fixture.whenStable(); expect(haptics.success).toHaveBeenCalledOnce();
  });
  it.each(['dismissed', 'category off', 'sender off', 'legacy permission', 'other dashboard', 'signed out'])('suppresses the dashboard offer for %s', reason => {
    if (reason === 'dismissed') invitation.due.set(false);

    if (reason === 'category off') preferences.isEnabled.mockReturnValue(false);

    if (reason === 'sender off') config.webPushActivitySyncEnabled.set(false);

    if (reason === 'legacy permission') push.canInvite.set(false);

    if (reason === 'signed out') invitation.uid.set(null);
    const fixture = render();

    if (reason === 'other dashboard') { fixture.componentRef.setInput('ownerUid', 'someone-else'); fixture.detectChanges(); }

    expect(fixture.nativeElement.querySelector('app-dashboard-action-prompt')).toBeNull();
    expect(push.enable).not.toHaveBeenCalled();
  });
  it('stores a snooze or permanent dismissal without changing browser/category permission', async () => {
    const fixture = render();
    button(fixture, 'Not now').click(); await fixture.whenStable();
    expect(invitation.choose).toHaveBeenCalledWith('snoozed', 'owner');
    button(fixture, 'Don’t ask again').click(); await fixture.whenStable();
    expect(invitation.choose).toHaveBeenCalledWith('dismissed', 'owner'); expect(push.enable).not.toHaveBeenCalled();
  });
  it('keeps the offer stable while enabling and rejects repeated clicks', async () => {
    let finish!: () => void;
    push.enable.mockImplementation(() => { push.operation.set('enable');

      return new Promise<void>(resolve => { finish = resolve; }); });
    const fixture = render(); button(fixture, 'Enable on this device').click(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Enabling…');
    expect(button(fixture, 'Enabling…').disabled).toBe(true); await fixture.componentInstance.enable();
    expect(push.enable).toHaveBeenCalledOnce(); push.operation.set(null); finish(); await fixture.whenStable();
  });
  it('keeps dashboard progress and registration failure visible after browser permission changes', async () => {
    let fail!: () => void;
    push.enable.mockImplementation(() => {
      push.operation.set('enable'); push.canEnable.set(false); push.canInvite.set(false);

      return new Promise<void>((_resolve, reject) => { fail = () => {
        push.operation.set(null); push.state.set('loading'); reject(new Error('Registration failed'));
      }; });
    });
    const fixture = render(); button(fixture, 'Enable on this device').click(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Enabling…');
    fail(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Could not enable notifications');
    expect(button(fixture, 'Enable on this device').disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('a').getAttribute('href')).toBe('/settings?section=notifications');
    push.state.set('disabled'); push.canEnable.set(true); fixture.detectChanges();
    expect(button(fixture, 'Enable on this device').disabled).toBe(false);
    expect(haptics.error).toHaveBeenCalledOnce(); expect(haptics.success).not.toHaveBeenCalled();
  });
  it('retains the current permission denial error without automatically offering another permission request', async () => {
    push.enable.mockImplementation(async () => {
      push.state.set('denied'); push.canEnable.set(false); push.canInvite.set(false); invitation.due.set(false);
      throw new Error('Permission denied');
    });
    const fixture = render(); button(fixture, 'Enable on this device').click();
    await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeTruthy();
    expect(button(fixture, 'Enable on this device').disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('a').textContent).toContain('Notification settings');
    expect(push.enable).toHaveBeenCalledOnce();
    fixture.destroy();
    const reopened = render();
    expect(reopened.nativeElement.querySelector('app-dashboard-action-prompt')).toBeNull();
  });
  it('displays failed saves and allows retry', async () => {
    invitation.choose.mockResolvedValue(false); const fixture = render();
    button(fixture, 'Not now').click(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Could not save this choice'); expect(haptics.error).toHaveBeenCalledOnce();
  });
  it('clears account-specific UI and does not let an old request clear the new account’s pending action', async () => {
    const fixture = render();
    fixture.componentInstance.error.set('Previous account error');
    let finishOld!: () => void, finishNew!: () => void;
    push.enable.mockReturnValueOnce(new Promise<void>(resolve => { finishOld = resolve; }))
      .mockReturnValueOnce(new Promise<void>(resolve => { finishNew = resolve; }));
    const oldRequest = fixture.componentInstance.enable();
    invitation.uid.set('next'); fixture.detectChanges();
    expect(fixture.componentInstance.error()).toBe('');
    const newRequest = fixture.componentInstance.enable();
    finishOld(); await oldRequest;
    expect(fixture.componentInstance.busy()).toBe(true); expect(haptics.success).not.toHaveBeenCalled();
    finishNew(); await newRequest; expect(fixture.componentInstance.busy()).toBe(false);
  });
});
