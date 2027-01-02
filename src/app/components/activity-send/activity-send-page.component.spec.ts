import { AppPushService } from '../../services/app.push.service';
import { AppNotificationPreferencesService } from '../../services/app.notification-preferences.service';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Location } from '@angular/common';
import { ActivatedRoute, convertToParamMap, NavigationEnd, provideRouter, Router } from '@angular/router';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivitySendPageComponent } from './activity-send-page.component';
import { ActivitySendService } from '../../services/activity-send.service';
import { AppUserService } from '../../services/app.user.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { BrowserCompatibilityService } from '../../services/browser.compatibility.service';
import { ActivitySendBatch, ActivitySendRow } from '@shared/activity-send';
import { requireTestElement } from '../../test-support/dom-elements';

describe('activity sending workspace', () => {
  const batchValue: ActivitySendBatch = { id: 'batch-1', provider: 'suunto', source: 'files', state: 'draft', revision: 2, accountLabel: 'Connected Suunto account', createdAt: 1, updatedAt: 1, reviewed: true, total: 1, finished: 0 };
  const row: ActivitySendRow = { id: 'row-1', name: 'Morning.fit', sport: 'Running', startDate: 1, size: 500, warnings: [], status: 'ready', recovery: 'none', message: 'Ready', attempts: 0 };
  let push: Record<string, any>;
  let preferences: Record<string, any>;
  let sends: Record<string, any>;
  let users: Record<string, any>;
  let haptics: Record<string, any>;
  beforeEach(() => {
    push = { deliveryNotificationsAvailable: signal(false), canNotifyDelivery: signal(false), state: signal('disabled'), operation: signal(null), canEnable: signal(true), enable: vi.fn(), deliveryNotificationTarget: vi.fn() };
    preferences = { isEnabled: vi.fn().mockReturnValue(true), canEdit: signal(true), saving: signal(null), setEnabled: vi.fn() };
    sends = { summary: signal(null), summaryError: signal(null), loadingSummary: signal(false), refreshSummary: vi.fn(), batch: signal(null), requestedBatchId: signal(null), loadingBatch: signal(false), loadingRows: signal(false), batchReadError: signal(null), rowReadError: signal(null), rows: signal([]), recent: signal([]), loadingRecent: signal(false), readError: signal(null), selection: signal([]), watchBatch: vi.fn(), closeBatch: vi.fn(), loadMoreRows: vi.fn(), setSelection: vi.fn(), command: vi.fn().mockResolvedValue({ batchId: 'batch-1', revision: 2 }), upload: vi.fn().mockResolvedValue(undefined) };
    sends.setSelection.mockImplementation((ids: string[]) => sends.selection.set(ids));
    users = { user: signal({ uid: 'owner' }), hasProAccessSignal: signal(true) };
    haptics = { selection: vi.fn(), error: vi.fn(), success: vi.fn(), trigger: vi.fn() };
    TestBed.configureTestingModule({ imports: [ActivitySendPageComponent, NoopAnimationsModule], providers: [provideRouter([]), { provide: AppPushService, useValue: push }, { provide: AppNotificationPreferencesService, useValue: preferences }, { provide: ActivitySendService, useValue: sends }, { provide: AppUserService, useValue: users }, { provide: AppHapticsService, useValue: haptics }, { provide: BrowserCompatibilityService, useValue: { createRandomUUID: () => 'batch-1' } }] });
  });

  function render() {
    const fixture = TestBed.createComponent(ActivitySendPageComponent);
    fixture.componentInstance.provider.set('suunto'); fixture.detectChanges();

    return fixture;
  }

  it('discloses the Generic processing retry only in a saved COROS preview', () => {
    const fixture = render();
    const text = 'eligible saved activities may be retried once as Generic';
    fixture.componentInstance.provider.set('coros');
    fixture.componentInstance.source.set('saved');
    sends.batch.set({ ...batchValue, provider: 'coros', source: 'saved' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(text);
    expect(fixture.nativeElement.textContent).toContain('QS keeps your original sport and file');
    fixture.componentInstance.source.set('files');
    sends.batch.set({ ...batchValue, provider: 'coros' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain(text);
    fixture.componentInstance.provider.set('suunto');
    fixture.componentInstance.source.set('saved');
    sends.batch.set({ ...batchValue, source: 'saved' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain(text);
  });
  it('renders whole-batch outcomes rather than deriving success from the visible page', () => {
    const fixture = render();
    sends.batch.set({ ...batchValue, state: 'complete', total: 100, finished: 100 });
    sends.rows.set([{ ...row, status: 'delivered' }]);
    sends.summary.set({ delivered: 95, duplicate: 3, needs_action: 2, pending: 0, stopped: 0, checkedAt: 1700000000000, updatedAt: 2 });
    fixture.detectChanges();
    const summary = fixture.nativeElement.querySelector('.delivery-summary');
    expect(summary.textContent).toContain('95 delivered'); expect(summary.textContent).toContain('2 need attention');
    expect(summary.textContent).toContain('Includes all 100 activities');
    expect(fixture.nativeElement.textContent).not.toContain('100 delivered');
    summary.querySelector('button').click();
    expect(sends.refreshSummary).toHaveBeenCalledOnce(); expect(haptics.selection).toHaveBeenCalledOnce();
  });
  it('shows an empty send history only after a successful read', () => {
    sends.loadingRecent.set(true);
    const fixture = render();
    const history = requireTestElement(fixture.nativeElement.querySelector('[aria-labelledby="recent-sends-title"]'), HTMLElement);
    expect(history.querySelector('h2')?.textContent).toBe('Recent sends');
    expect(history.textContent).toContain('Loading recent sends');
    expect(history.textContent).not.toContain('No sends');
    sends.loadingRecent.set(false); sends.readError.set('Offline'); fixture.detectChanges();
    expect(history.textContent).not.toContain('No sends');
    sends.readError.set(null); fixture.detectChanges();
    expect(history.textContent).toContain('No sends for this destination');
  });
  it('renders a viewable Pro upsell without a file picker or mutation', () => {
    users.hasProAccessSignal.set(false);
    const fixture = render();
    expect(fixture.nativeElement.textContent).toContain('previous results remain available');
    expect(fixture.nativeElement.querySelector('input[type=file]')).toBeNull();
    expect(sends.command).not.toHaveBeenCalled();
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('offers device enablement beside Send without prompting or selecting notification consent automatically', async () => {
    push.deliveryNotificationsAvailable.set(true);
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Know when your send finishes');
    expect(fixture.nativeElement.textContent).toContain('in this browser and on your enabled Android devices');
    const enable = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find(button => button.textContent?.includes('Enable notifications on this device'))!;
    expect(enable).toBeDefined(); expect(push.enable).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
    push.enable.mockImplementation(async () => { push.state.set('enabled'); push.canNotifyDelivery.set(true); });
    await fixture.componentInstance.enableNotifications(); fixture.detectChanges();
    expect(push.enable).toHaveBeenCalledOnce(); expect(fixture.componentInstance.notifyWhenFinished()).toBe(false);
    expect(fixture.nativeElement.querySelector('mat-checkbox input').checked).toBe(false);
    expect(fixture.nativeElement.querySelector('.delivery-notification-choice').textContent).not.toContain('Enable notifications');
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce();
  });
  it('sends consent only after an explicit checkbox choice and a fresh owner-bound device lookup', async () => {
    push.deliveryNotificationsAvailable.set(true); push.canNotifyDelivery.set(true); push.state.set('enabled');
    const target = { installationId: 'device', generation: 'generation' }; push.deliveryNotificationTarget.mockResolvedValue(target);
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); fixture.detectChanges();
    const checkbox = requireTestElement(fixture.nativeElement.querySelector('mat-checkbox input'), HTMLInputElement); checkbox.click(); fixture.detectChanges();
    expect(fixture.componentInstance.notifyWhenFinished()).toBe(true); expect(sends.command).not.toHaveBeenCalled();
    await fixture.componentInstance.confirm();
    expect(push.deliveryNotificationTarget).toHaveBeenCalledWith('owner');
    expect(sends.command).toHaveBeenCalledWith({ version: 1, action: 'confirm', batchId: 'batch-1', revision: 2, notification: target }, 'owner');
  });
  it('shows device setup progress beside Send without a selection-checking banner', async () => {
    push.deliveryNotificationsAvailable.set(true);
    let finish!: () => void;
    push.enable.mockImplementation(() => {
      push.operation.set('enable'); push.canEnable.set(false);

      return new Promise<void>(resolve => { finish = resolve; });
    });
    const fixture = render(); sends.batch.set(batchValue); fixture.detectChanges();
    const pending = fixture.componentInstance.enableNotifications(); fixture.detectChanges();
    const button = requireTestElement(fixture.nativeElement.querySelector('mat-spinner')?.closest('button'), HTMLButtonElement);
    expect(button.disabled).toBe(true); expect(button.textContent).toContain('Enable notifications on this device');
    expect(fixture.nativeElement.textContent).not.toContain('Checking your selection');
    expect(haptics.success).not.toHaveBeenCalled();
    finish(); await pending;
    expect(fixture.componentInstance.notifyWhenFinished()).toBe(false);
  });
  it.each(['denied', 'install-required', 'unsupported', 'unavailable'])('explains %s without preventing an ordinary send', async state => {
    push.deliveryNotificationsAvailable.set(true); push.state.set(state); push.canEnable.set(false);
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.delivery-notification-choice').textContent).toMatch(/blocked|Home Screen|support|unavailable/);
    expect(fixture.componentInstance.canConfirm()).toBe(true); await fixture.componentInstance.confirm();
    expect(sends.command).toHaveBeenCalled(); expect(push.enable).not.toHaveBeenCalled(); expect(push.deliveryNotificationTarget).not.toHaveBeenCalled();
  });
  it('lets an unavailable notification be unchecked so sending can continue', async () => {
    push.deliveryNotificationsAvailable.set(true); push.canNotifyDelivery.set(true);
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); fixture.detectChanges();
    fixture.componentInstance.chooseNotification(true); push.canNotifyDelivery.set(false); push.state.set('denied'); fixture.detectChanges();
    const checkbox = requireTestElement(fixture.nativeElement.querySelector('mat-checkbox input'), HTMLInputElement);
    expect(checkbox.checked).toBe(true); expect(checkbox.disabled).toBe(false); checkbox.click(); fixture.detectChanges();
    await fixture.componentInstance.confirm(); expect(push.deliveryNotificationTarget).not.toHaveBeenCalled(); expect(sends.command).toHaveBeenCalled();
  });
  it.each(['owner', 'revision', 'provider', 'permission', 'rollout'])('fences a pending device lookup when %s changes', async changed => {
    push.deliveryNotificationsAvailable.set(true); push.canNotifyDelivery.set(true);
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); fixture.detectChanges(); fixture.componentInstance.chooseNotification(true);
    let resolve!: (target: unknown) => void; push.deliveryNotificationTarget.mockImplementation(() => new Promise(done => { resolve = done; }));
    const pending = fixture.componentInstance.confirm();

    if (changed === 'owner') users.user.set({ uid: 'other' });

    if (changed === 'revision') sends.batch.set({ ...batchValue, revision: 3 });

    if (changed === 'provider') fixture.componentInstance.provider.set('wahoo');

    if (changed === 'permission') push.canNotifyDelivery.set(false);

    if (changed === 'rollout') { push.canNotifyDelivery.set(false); push.deliveryNotificationsAvailable.set(false); fixture.detectChanges(); expect(fixture.nativeElement.querySelector('mat-checkbox')).not.toBeNull(); }

    resolve({ installationId: 'device', generation: 'generation' }); await pending;
    expect(sends.command).not.toHaveBeenCalled();
  });
  it('enables the account category explicitly and never checks the batch choice', async () => {
    push.deliveryNotificationsAvailable.set(true); push.state.set('enabled'); preferences.isEnabled.mockReturnValue(false);
    preferences.setEnabled.mockResolvedValue(true);
    const fixture = render(); sends.batch.set(batchValue); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Turn on Activity delivery');
    await fixture.componentInstance.enableDeliveryCategory();
    expect(preferences.setEnabled).toHaveBeenCalledWith('activity_delivery', true); expect(fixture.componentInstance.notifyWhenFinished()).toBe(false);
    expect(push.enable).not.toHaveBeenCalled();
  });
  it('keeps the category action visible and disabled with a spinner while its save is pending', async () => {
    push.deliveryNotificationsAvailable.set(true); push.state.set('enabled'); preferences.isEnabled.mockReturnValue(false);
    let finish!: (saved: boolean) => void;
    preferences.setEnabled.mockImplementation(() => {
      preferences.saving.set('activity_delivery'); preferences.canEdit.set(false);

      return new Promise<boolean>(resolve => { finish = resolve; });
    });
    const fixture = render(); sends.batch.set(batchValue); fixture.detectChanges();
    const pending = fixture.componentInstance.enableDeliveryCategory(); fixture.detectChanges();
    const button = requireTestElement(fixture.nativeElement.querySelector('mat-spinner')?.closest('button'), HTMLButtonElement);
    expect(button).toBeDefined(); expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Turn on Activity delivery');
    expect(fixture.nativeElement.textContent).not.toContain('Checking your selection');
    expect(haptics.success).not.toHaveBeenCalled();
    finish(true); await pending;
    expect(haptics.success).toHaveBeenCalledOnce(); expect(fixture.componentInstance.notifyWhenFinished()).toBe(false);
  });
  it('does not report success when the category service declines a stale action', async () => {
    preferences.isEnabled.mockReturnValue(false); preferences.setEnabled.mockResolvedValue(false);
    const fixture = render(); await fixture.componentInstance.enableDeliveryCategory();
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).not.toHaveBeenCalled();
    expect(haptics.error).not.toHaveBeenCalled(); expect(fixture.componentInstance.notifyWhenFinished()).toBe(false);
  });
  it('reports a failed category save and keeps notification consent unchecked', async () => {
    preferences.isEnabled.mockReturnValue(false); preferences.setEnabled.mockRejectedValue(new Error('Could not save the notification preference.'));
    const fixture = render(); await fixture.componentInstance.enableDeliveryCategory();
    expect(fixture.componentInstance.error()).toContain('Could not save');
    expect(haptics.success).not.toHaveBeenCalled(); expect(haptics.error).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.notifyWhenFinished()).toBe(false);
  });
  it('requires explicit confirmation of the reviewed revision', async () => {
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); fixture.detectChanges();
    expect(sends.command).not.toHaveBeenCalled();
    await fixture.componentInstance.confirm();
    expect(sends.command).toHaveBeenCalledWith({ version: 1, action: 'confirm', batchId: 'batch-1', revision: 2 }, 'owner');
  });
  it('identifies each recording in row-action labels and removes only the chosen row with one feedback owner', async () => {
    const fixture = render();
    sends.batch.set({ ...batchValue, total: 2 });
    sends.rows.set([row, { ...row, id: 'evening', name: 'Evening.fit' }]); fixture.detectChanges();

    const buttons = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .filter(button => button.textContent?.trim() === 'Remove');

    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['Remove Morning.fit from this draft', 'Remove Evening.fit from this draft']);
    const removing = vi.spyOn(fixture.componentInstance, 'rowAction');
    buttons[1].click(); await removing.mock.results[0].value;
    expect(sends.command).toHaveBeenCalledExactlyOnceWith({ version: 1, action: 'remove', batchId: 'batch-1', rowId: 'evening' }, 'owner');
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce();
  });
  it.each([false, null])('does not send an unreviewed selection: %s', async reviewed => {
    const fixture = render(); sends.batch.set({ ...batchValue, reviewed }); sends.rows.set([row]);
    await fixture.componentInstance.confirm(); expect(sends.command).not.toHaveBeenCalled();
  });
  it('invalidates confirmation when dates change', async () => {
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]);
    fixture.componentInstance.invalidateSaved();
    await fixture.componentInstance.confirm(); expect(sends.command).not.toHaveBeenCalled();
  });
  it('cannot send after Pro access expires', async () => {
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); users.hasProAccessSignal.set(false);
    await fixture.componentInstance.confirm(); expect(sends.command).not.toHaveBeenCalled();
  });
  it('offers status recovery rather than resend for accepted uploads', () => {
    const fixture = render(); sends.batch.set({ ...batchValue, state: 'confirmed' }); sends.rows.set([{ ...row, status: 'needs_action', recovery: 'check_status' }]); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Check status');
    expect(fixture.nativeElement.textContent).not.toContain('Retry sending');
  });
  it('keeps ambiguous acceptance out of retry actions', () => {
    const fixture = render(); sends.batch.set({ ...batchValue, state: 'complete' }); sends.rows.set([{ ...row, status: 'needs_action', recovery: 'review_provider' }]); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('before sending another copy');
    expect(fixture.nativeElement.textContent).not.toContain('Retry sending');
    expect(fixture.nativeElement.textContent).not.toContain('fresh FIT export');
  });
  it('explains recovery of a confirmed failure after the sending window closes', () => {
    const fixture = render();
    sends.batch.set({ ...batchValue, state: 'complete', expiresAt: 1 });
    sends.rows.set([{ ...row, status: 'needs_action', recovery: 'retry_send' }]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('The sending window expired.');
    expect(fixture.nativeElement.textContent).toContain('Check the destination before starting a new send with an eligible original or fresh FIT export.');
    expect(fixture.nativeElement.textContent).not.toContain('Retry sending');
  });
  it('requires a destination check for an expired send before loading a later retryable row', () => {
    const fixture = render();
    const root: HTMLElement = fixture.nativeElement;
    const firstPage = Array.from({ length: 50 }, (_, index) => ({ ...row, id: `delivered-${index}`, status: 'delivered', recovery: 'none' }));
    const retryable = { ...row, id: 'later-failure', status: 'needs_action', recovery: 'retry_send' };
    const precaution = 'Check the destination before starting a new send with an eligible original or fresh FIT export.';
    sends.batch.set({ ...batchValue, state: 'complete', total: 51, finished: 51, expiresAt: 1 });
    sends.rows.set(firstPage);
    sends.loadMoreRows.mockImplementation(() => sends.rows.set([...firstPage, retryable]));
    fixture.detectChanges();
    expect(root.textContent).toContain(precaution);
    const more = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.includes('Show more activities'))!;
    more.click(); fixture.detectChanges();
    expect(sends.loadMoreRows).toHaveBeenCalledOnce();
    expect(root.querySelectorAll('.send-row')).toHaveLength(51);
    expect(root.textContent).toContain(precaution);
    expect(root.querySelector('button[aria-label^="Retry sending"]')).toBeNull();
    expect(sends.command).not.toHaveBeenCalled();
  });
  it('shows retry guidance once while retaining each activity retry action', () => {
    const fixture = render();
    sends.batch.set({ ...batchValue, state: 'complete' });
    sends.rows.set([
      { ...row, status: 'needs_action', recovery: 'retry_send' },
      { ...row, id: 'another-row', status: 'needs_action', recovery: 'retry_send' },
    ]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent.match(/Check the destination before retrying/g)).toHaveLength(1);
    expect(fixture.nativeElement.querySelectorAll('button[aria-label^="Retry sending"]')).toHaveLength(2);
  });
  it.each([true, false])('offers Stop for completed confirmed failures with Pro access %s', async pro => {
    users.hasProAccessSignal.set(pro);
    const fixture = render(); sends.batch.set({ ...batchValue, state: 'complete', finished: 1 });
    sends.rows.set([{ ...row, status: 'needs_action', recovery: 'retry_send' }]); fixture.detectChanges();
    const stop = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find(button => button.textContent?.includes('Stop unsent activities'));
    expect(stop).toBeDefined(); expect(stop!.disabled).toBe(false);
    expect(haptics.selection).not.toHaveBeenCalled();
    const stopping = vi.spyOn(fixture.componentInstance, 'stop'); stop!.click();
    expect(stopping).toHaveBeenCalledOnce(); await stopping.mock.results[0].value;
    expect(sends.command).toHaveBeenCalledWith({ version: 1, action: 'stop', batchId: 'batch-1' }, 'owner');
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce();
    sends.batch.set({ ...batchValue, state: 'complete', finished: 1, stopped: true }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Stop unsent activities');
    expect(fixture.nativeElement.textContent).not.toContain('Retry sending');
  });
  it('reports additional drops during staging instead of silently discarding them', async () => {
    const fixture = render(); fixture.componentInstance.busy.set(true);
    await fixture.componentInstance.addFiles({ preventDefault: vi.fn(), dataTransfer: { files: [new File(['x'], 'one.fit')] } } as unknown as DragEvent);
    expect(fixture.componentInstance.error()).toContain('Wait for file preparation');
    expect(sends.upload).not.toHaveBeenCalled();
  });
  it('rejects oversized and unsupported files before staging', async () => {
    const fixture = render();
    await fixture.componentInstance.addFiles({ preventDefault: vi.fn(), dataTransfer: { files: [new File(['x'], 'route.gpx')] } } as unknown as DragEvent);
    expect(sends.upload).not.toHaveBeenCalled(); expect(haptics.error).toHaveBeenCalledOnce();
  });
  it('teardown closes only the local subscription, never the background batch', () => {
    const fixture = render(); fixture.destroy();
    expect(sends.closeBatch).toHaveBeenCalled(); expect(sends.command).not.toHaveBeenCalled();
  });
  it('restores the destination radio after cancelled navigation', async () => {
    const fixture = render();
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(false);
    const coros = requireTestElement(fixture.nativeElement.querySelector('mat-radio-button input[value="coros"]'), HTMLInputElement);
    coros.click(); await Promise.resolve(); await Promise.resolve(); fixture.detectChanges();
    expect(requireTestElement(fixture.nativeElement.querySelector('mat-radio-button input[value="suunto"]'), HTMLInputElement).checked).toBe(true);
    expect(coros.checked).toBe(false);
    expect(haptics.selection).not.toHaveBeenCalled(); expect(sends.command).not.toHaveBeenCalled();
  });
  it('restores the source toggle after cancelled navigation', async () => {
    const fixture = render();
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(false);
    requireTestElement(fixture.nativeElement.querySelector('mat-button-toggle[value="saved"] button'), HTMLButtonElement).click();
    await Promise.resolve(); await Promise.resolve(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('mat-button-toggle[value="files"] button').getAttribute('aria-checked')).toBe('true');
    expect(haptics.selection).not.toHaveBeenCalled(); expect(sends.command).not.toHaveBeenCalled();
  });
  it('blocks confirmation and selection changes while destination navigation is pending', async () => {
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); sends.selection.set(['event-one']); fixture.detectChanges();
    let finish!: (opened: boolean) => void;
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve; }));
    const navigation = fixture.componentInstance.chooseProvider('coros'); fixture.detectChanges();

    try {
      expect(fixture.componentInstance.canConfirm()).toBe(false);
      expect(fixture.nativeElement.querySelector('mat-radio-button input[value="wahoo"]').disabled).toBe(true);
      await fixture.componentInstance.confirm(); fixture.componentInstance.clearSelection();
      await fixture.componentInstance.chooseSource('saved');
      expect(navigate).toHaveBeenCalledOnce(); expect(sends.selection()).toEqual(['event-one']);
      expect(sends.command).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
    } finally { finish(false); await navigation; }

    fixture.detectChanges(); expect(fixture.componentInstance.canConfirm()).toBe(true);
  });
  it.each([false, true])('settles navigation errors with owner-bound feedback: account changed %s', async changed => {
    const fixture = render();
    let reject!: (error: Error) => void;
    vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(() => new Promise<boolean>((_resolve, fail) => { reject = fail; }));
    const navigation = fixture.componentInstance.chooseProvider('coros');

    if (changed) users.user.set({ uid: 'another-owner' });
    reject(new Error('offline')); await navigation; fixture.detectChanges();
    expect(fixture.componentInstance.changingSetup()).toBe(false);
    expect(fixture.componentInstance.error()).toBe(changed ? null : 'Could not update sending options. Try again.');
    expect(haptics.error).toHaveBeenCalledTimes(Number(!changed));
    expect(haptics.selection).not.toHaveBeenCalled(); expect(sends.command).not.toHaveBeenCalled();
  });
  it('repeated destination selection is silent', async () => {
    const fixture = render(); const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await fixture.componentInstance.chooseProvider('suunto');
    expect(navigate).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('stops selecting more files if the account changes after a transfer', async () => {
    const fixture = render(); sends.batch.set(batchValue);
    sends.upload.mockImplementation(async () => { users.user.set({ uid: 'other-owner' }); });
    const files = [new File(['a'], 'one.fit'), new File(['b'], 'two.fit')];
    await fixture.componentInstance.addFiles({ preventDefault: vi.fn(), dataTransfer: { files } } as unknown as DragEvent);
    expect(sends.upload).toHaveBeenCalledOnce();
    expect(sends.command).not.toHaveBeenCalled();
    expect(haptics.error).not.toHaveBeenCalled();
  });
  it('keeps typing and unchanged source selection silent', () => {
    const fixture = render();
    fixture.componentInstance.invalidateSaved(); fixture.componentInstance.changeSavedSources([]);
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('offers removal and review after a partial file preparation', () => {
    const fixture = render(); sends.batch.set({ ...batchValue, reviewed: false }); sends.rows.set([{ ...row, status: 'preparing' }]); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Remove');
    expect(fixture.nativeElement.textContent).toContain('Review prepared activities');
  });
  it.each([{ stopped: true }, { expiresAt: 1 }])('closes sending and retries while keeping accepted status checks: %j', async window => {
    const fixture = render(); sends.batch.set({ ...batchValue, ...window });
    sends.rows.set([{ ...row, recovery: 'retry_send' }, { ...row, id: 'accepted', recovery: 'check_status' }]); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input[type=file]')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Retry sending');
    expect(fixture.nativeElement.textContent).toContain('Check status');
    expect(fixture.nativeElement.textContent).toContain('Remove');
    expect(fixture.nativeElement.textContent).toContain('Start a new send');
    await fixture.componentInstance.confirm(); await fixture.componentInstance.rowAction(row, 'retry');
    expect(sends.command).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
    await fixture.componentInstance.rowAction({ ...row, recovery: 'check_status' }, 'check');
    expect(sends.command).toHaveBeenCalledWith(expect.objectContaining({ action: 'check' }), 'owner');
  });
  it('updates sending eligibility when an open view reaches its deadline', () => {
    const fixture = render(); sends.batch.set({ ...batchValue, expiresAt: Date.now() + 60_000 }); sends.rows.set([row]); fixture.detectChanges();
    expect(fixture.componentInstance.canConfirm()).toBe(true);
    fixture.componentInstance.nowMs.set(Date.now() + 60_001); fixture.detectChanges();
    expect(fixture.componentInstance.canConfirm()).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('The sending window expired');
  });
  it('uses an accessible, initially closed Material disclosure with one feedback owner', () => {
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); fixture.detectChanges();
    const button = requireTestElement(fixture.nativeElement.querySelector('[aria-controls="activity-send-details"]'), HTMLButtonElement);
    const details = requireTestElement(fixture.nativeElement.querySelector('#activity-send-details'), HTMLElement);
    expect(button.getAttribute('aria-expanded')).toBe('false'); expect(details.hidden).toBe(true);
    expect(haptics.selection).not.toHaveBeenCalled();
    button.click(); fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('true'); expect(details.hidden).toBe(false);
    expect(haptics.selection).toHaveBeenCalledOnce();
  });
  it('previews exactly the selected IDs without stale date or source filters', async () => {
    const fixture = render(); sends.batch.set({ ...batchValue, source: 'saved' }); sends.selection.set(['event-one']);
    fixture.componentInstance.source.set('saved'); fixture.componentInstance.savedSources = ['COROS API'];
    await fixture.componentInstance.previewSaved();
    expect(sends.command).toHaveBeenCalledWith({ version: 1, action: 'prepare', batchId: 'batch-1', eventIds: ['event-one'] }, 'owner');
  });
  it('restores the table selection after the profile loads and carries it across destination navigation', async () => {
    const selection = { activitySendOwner: 'owner', activitySendSelection: ['event-one', 'event-two'] };
    vi.spyOn(TestBed.inject(Router), 'getCurrentNavigation').mockReturnValue({ extras: { state: selection } } as any);
    users.user.set(null);
    const fixture = render();
    expect(sends.selection()).toEqual([]);
    users.user.set({ uid: 'owner' }); fixture.detectChanges();
    expect(sends.selection()).toEqual(selection.activitySendSelection);
    fixture.componentInstance.source.set('saved');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await fixture.componentInstance.chooseProvider('coros');
    expect(navigate).toHaveBeenCalledWith(['/send-activities', 'coros'], { queryParams: { source: 'saved' }, state: selection });
    expect(sends.command).not.toHaveBeenCalled();
    expect(haptics.selection).toHaveBeenCalledOnce();
  });
  it.each(['owner', 'other-owner'])('restores only owner-matched browser history on reload: %s', owner => {
    vi.spyOn(TestBed.inject(Location), 'getState').mockReturnValue({ activitySendOwner: owner, activitySendSelection: ['event-one'] });
    const fixture = render(); fixture.componentInstance.source.set('saved'); fixture.detectChanges();
    expect(sends.selection()).toEqual(owner === 'owner' ? ['event-one'] : []);
    expect(sends.command).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('restores the current history entry when navigation reuses the sending component', () => {
    const navigation = new Subject<NavigationEnd>();
    vi.spyOn(TestBed.inject(Router), 'events', 'get').mockReturnValue(navigation);
    const history = vi.spyOn(TestBed.inject(Location), 'getState').mockReturnValue({ activitySendOwner: 'owner', activitySendSelection: ['event-one'] });
    const fixture = render();
    expect(sends.selection()).toEqual(['event-one']);
    history.mockReturnValue({ activitySendOwner: 'owner', activitySendSelection: ['event-two'] });
    navigation.next(new NavigationEnd(2, '/send-activities/coros?source=saved', '/send-activities/coros?source=saved'));
    fixture.detectChanges();
    expect(sends.selection()).toEqual(['event-two']);
    history.mockReturnValue({ activitySendOwner: 'another-owner', activitySendSelection: ['private-event'] });
    navigation.next(new NavigationEnd(3, '/send-activities/suunto?source=saved', '/send-activities/suunto?source=saved'));
    fixture.detectChanges();
    expect(sends.selection()).toEqual([]);
    expect(sends.command).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('clears unrelated table IDs when opening a recent send in the reused component', () => {
    const navigation = new Subject<NavigationEnd>();
    vi.spyOn(TestBed.inject(Router), 'events', 'get').mockReturnValue(navigation);
    const history = vi.spyOn(TestBed.inject(Location), 'getState').mockReturnValue({ activitySendOwner: 'owner', activitySendSelection: ['event-one'] });
    const fixture = render();
    history.mockReturnValue({ navigationId: 2 });
    navigation.next(new NavigationEnd(2, '/send-activities/suunto?batch=recent&source=saved', '/send-activities/suunto?batch=recent&source=saved'));
    fixture.detectChanges();
    expect(sends.selection()).toEqual([]);
    expect(sends.command).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('shows the selected count before a destination is chosen and hides date/source controls', () => {
    const fixture = render(); fixture.componentInstance.source.set('saved'); fixture.componentInstance.provider.set(null);
    sends.selection.set(['event-one', 'event-two']); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.selected-activities').textContent).toContain('2 activities selected');
    fixture.componentInstance.provider.set('coros'); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input[type=date]')).toBeNull();
    expect(fixture.nativeElement.querySelector('mat-select')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Preview selected activities');
    expect(sends.command).not.toHaveBeenCalled();
  });
  it('keeps selection and navigation unchanged while preparation is busy', async () => {
    const fixture = render(); sends.selection.set(['event-one']); fixture.componentInstance.busy.set(true);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await fixture.componentInstance.chooseProvider('wahoo');
    await fixture.componentInstance.chooseSource('saved'); fixture.componentInstance.clearSelection();
    expect(navigate).not.toHaveBeenCalled(); expect(sends.selection()).toEqual(['event-one']);
    expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('clears the selection in history when choosing dates, while preserving router history metadata', () => {
    const fixture = render(); sends.selection.set(['event-one']); fixture.componentInstance.source.set('saved');
    const location = TestBed.inject(Location);
    vi.spyOn(location, 'getState').mockReturnValue({ navigationId: 9, activitySendOwner: 'owner', activitySendSelection: ['event-one'] });
    const replace = vi.spyOn(location, 'replaceState');
    fixture.componentInstance.clearSelection(); fixture.detectChanges();
    expect(sends.selection()).toEqual([]);
    expect(replace).toHaveBeenCalledWith(location.path(true), '', { navigationId: 9, activitySendOwner: 'owner', activitySendSelection: [] });
    expect(fixture.nativeElement.querySelectorAll('input[type=date]').length).toBe(2);
    fixture.componentInstance.clearSelection();
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(sends.command).not.toHaveBeenCalled();
  });
  it('keeps date-range source filters for sends that do not come from the table selection', async () => {
    const fixture = render(); fixture.componentInstance.source.set('saved'); sends.batch.set({ ...batchValue, source: 'saved' });
    fixture.componentInstance.startDate = '2026-11-01'; fixture.componentInstance.endDate = '2026-11-02';
    fixture.componentInstance.savedSources = ['manualUpload'];
    await fixture.componentInstance.previewSaved();
    expect(sends.command).toHaveBeenCalledWith(expect.objectContaining({ action: 'prepare', sources: ['manualUpload'], startDate: expect.any(String), endDate: expect.any(String) }), 'owner');
    expect(sends.command.mock.calls[0][0]).not.toHaveProperty('eventIds');
  });
  it('restores the batch destination and source from a mismatched deep link without sending or feedback', () => {
    const fixture = render(); const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    sends.batch.set({ ...batchValue, provider: 'wahoo', source: 'saved' }); fixture.detectChanges();
    expect(navigate).toHaveBeenCalledWith(['/send-activities', 'wahoo'], { queryParams: { batch: 'batch-1', source: 'saved' }, replaceUrl: true });
    expect(sends.command).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('continues a saved preview after reload even when its first page only contains exclusions', async () => {
    const fixture = render(); fixture.componentInstance.source.set('saved');
    sends.batch.set({ ...batchValue, source: 'saved', reviewed: false, total: 50, finished: 50 }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Continue saved-activity preview');
    expect(fixture.nativeElement.querySelector('input[type=date]')).toBeNull();
    sends.command.mockResolvedValueOnce({ batchId: 'batch-1', revision: 51, nextCursor: 'private-cursor' }).mockResolvedValueOnce({ batchId: 'batch-1', revision: 52, nextCursor: null });
    await fixture.componentInstance.reviewFiles();
    expect(sends.command).toHaveBeenCalledTimes(2);
    expect(sends.command).toHaveBeenNthCalledWith(1, { version: 1, action: 'prepare', batchId: 'batch-1' }, 'owner');
    expect(sends.command).toHaveBeenNthCalledWith(2, { version: 1, action: 'prepare', batchId: 'batch-1' }, 'owner');
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce();
  });
  it('labels draft counts as checked, ready and excluded rather than delivered or finished', () => {
    const fixture = render(); fixture.componentInstance.source.set('saved');
    const draft = { ...batchValue, source: 'saved' as const, reviewed: false, total: 36, finished: 36 };
    sends.batch.set(draft); sends.recent.set([draft]); fixture.detectChanges();
    const summary = fixture.nativeElement.querySelector('.review-summary').textContent.replace(/\s+/g, ' ');
    expect(summary).toContain('36 checked · 0 ready · 36 excluded');
    expect(summary).not.toContain('finished');
    expect(fixture.nativeElement.querySelector('.recent-send').textContent).toContain('Draft · 36 activities');
    expect(fixture.nativeElement.textContent).toContain('Sending starts only after you confirm Send');
    sends.batch.set({ ...draft, total: 50, finished: 0 }); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.review-summary').textContent.replace(/\s+/g, ' ')).toContain('50 checked · 50 ready · 0 excluded');
    expect(sends.command).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('keeps confirmed delivery counts distinct from draft checking', () => {
    const fixture = render(); sends.batch.set({ ...batchValue, state: 'confirmed', total: 50, finished: 20 }); fixture.detectChanges();
    const summary = fixture.nativeElement.querySelector('.review-summary').textContent.replace(/\s+/g, ' ');
    expect(summary).toContain('20/50 processed'); expect(summary).not.toContain('checked');
    expect(fixture.nativeElement.textContent).not.toContain('Sending starts only after you confirm Send');
  });
  it.each(['deadline-exceeded', 'functions/deadline-exceeded', undefined])('explains saved preview timeout %s and resumes only when requested', async code => {
    const fixture = render(); fixture.componentInstance.source.set('saved');
    sends.batch.set({ ...batchValue, source: 'saved', reviewed: false, savedSelectionReady: true }); sends.rows.set([row]);
    sends.command.mockRejectedValueOnce(Object.assign(new Error('deadline-exceeded'), { code }));
    await fixture.componentInstance.reviewFiles(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=alert]').textContent).toContain('Preview timed out. Previewing does not send activities.');
    expect(fixture.nativeElement.querySelector('[role=alert]').textContent).toContain('Continue saved-activity preview');
    expect(fixture.componentInstance.busy()).toBe(false); expect(fixture.componentInstance.canConfirm()).toBe(false);
    expect(sends.command).toHaveBeenCalledOnce();
    expect(haptics.error).toHaveBeenCalledOnce(); expect(haptics.success).not.toHaveBeenCalled();
    await fixture.componentInstance.reviewFiles(); fixture.detectChanges();
    expect(fixture.componentInstance.error()).toBeNull();
    expect(sends.command).toHaveBeenCalledTimes(2);
    expect(sends.command.mock.calls.every(([request]) => request.action === 'prepare')).toBe(true);
    expect(haptics.success).toHaveBeenCalledOnce();
  });
  it('does not describe an uncertain Send confirmation as a preview or send it again', async () => {
    const fixture = render(); fixture.componentInstance.source.set('saved');
    sends.batch.set({ ...batchValue, source: 'saved' }); sends.rows.set([row]);
    sends.command.mockRejectedValueOnce(Object.assign(new Error('deadline-exceeded'), { code: 'functions/deadline-exceeded' }));
    await fixture.componentInstance.confirm(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=alert]').textContent).toBe('deadline-exceeded');
    expect(sends.command).toHaveBeenCalledExactlyOnceWith({ version: 1, action: 'confirm', batchId: 'batch-1', revision: 2 }, 'owner');
    expect(haptics.error).toHaveBeenCalledOnce(); expect(haptics.success).not.toHaveBeenCalled();
  });
  it('reports a fully excluded selection without offering confirmation', () => {
    const fixture = render(); sends.batch.set({ ...batchValue, total: 1, finished: 1 }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No eligible activities');
    expect(fixture.componentInstance.canConfirm()).toBe(false);
  });
  it('clears selection invalidation when a new sending context is successfully opened', async () => {
    const fixture = render(); const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture.componentInstance.selectionChanged.set(true); await fixture.componentInstance.newDraft();
    expect(fixture.componentInstance.selectionChanged()).toBe(false);
    fixture.componentInstance.selectionChanged.set(true); navigate.mockResolvedValueOnce(false); await fixture.componentInstance.chooseSource('saved');
    expect(fixture.componentInstance.selectionChanged()).toBe(true);
  });
  it('clears stale selection invalidation only after a recent send successfully opens', async () => {
    const fixture = render(); const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(false);
    sends.batch.set(batchValue); sends.rows.set([row]); fixture.componentInstance.selectionChanged.set(true);
    await fixture.componentInstance.openBatch(batchValue.id, 'suunto');
    expect(fixture.componentInstance.selectionChanged()).toBe(true);
    expect(haptics.selection).not.toHaveBeenCalled();
    navigate.mockResolvedValueOnce(true); await fixture.componentInstance.openBatch(batchValue.id, 'suunto');
    expect(fixture.componentInstance.selectionChanged()).toBe(false);
    expect(fixture.componentInstance.canConfirm()).toBe(true); expect(sends.command).not.toHaveBeenCalled();
    expect(haptics.selection).toHaveBeenCalledOnce();
  });
  it('resets selection invalidation on browser-history context changes while preserving it for the same draft', () => {
    const queryParams = new BehaviorSubject(convertToParamMap({ batch: 'old-draft', source: 'saved' }));
    TestBed.overrideProvider(ActivatedRoute, { useValue: { paramMap: of(convertToParamMap({ provider: 'suunto' })), queryParamMap: queryParams.asObservable() } });
    const fixture = render(); fixture.componentInstance.selectionChanged.set(true);
    queryParams.next(convertToParamMap({ batch: 'old-draft', source: 'saved', details: 'true' }));
    expect(fixture.componentInstance.selectionChanged()).toBe(true);
    queryParams.next(convertToParamMap({ batch: 'reviewed-draft', source: 'saved' }));
    expect(fixture.componentInstance.selectionChanged()).toBe(false);
    expect(sends.command).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
  });
  it('prefills a supported saved source for a first transfer without creating or confirming a send', () => {
    const queryParams = new BehaviorSubject(convertToParamMap({ source: 'saved', from: 'Garmin API' }));
    TestBed.overrideProvider(ActivatedRoute, { useValue: { paramMap: of(convertToParamMap({ provider: 'suunto' })), queryParamMap: queryParams } });
    const fixture = render();
    const component = fixture.componentInstance;
    expect(component.savedSources).toEqual(['Garmin API']);
    expect(haptics.selection).not.toHaveBeenCalled();
    component.changeSavedSources(['manualUpload']);
    queryParams.next(convertToParamMap({ source: 'saved', from: 'Garmin API', unrelated: '1' }));
    expect(component.savedSources).toEqual(['manualUpload']);
    queryParams.next(convertToParamMap({ source: 'saved', from: 'Suunto app' }));
    expect(component.savedSources).toEqual(['Suunto app']);
    queryParams.next(convertToParamMap({ source: 'saved', batch: 'existing', from: 'Wahoo API' }));
    expect(component.savedSources).toEqual([]);
    expect(sends.command).not.toHaveBeenCalled();
  });
  it('omits the first-transfer source from a generic saved preview after switching through local files', async () => {
    const queryParams = new BehaviorSubject(convertToParamMap({ source: 'saved', from: 'Garmin API' }));
    TestBed.overrideProvider(ActivatedRoute, { useValue: { paramMap: of(convertToParamMap({ provider: 'suunto' })), queryParamMap: queryParams } });
    const fixture = render();
    const component = fixture.componentInstance;
    vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(async (_commands, extras) => {
      queryParams.next(convertToParamMap(extras!.queryParams!));

      return true;
    });
    expect(component.savedSources).toEqual(['Garmin API']);
    await component.chooseSource('files');
    await component.chooseSource('saved');
    component.startDate = '2026-12-01';
    component.endDate = '2026-12-01';
    await component.previewSaved();
    expect(sends.command).toHaveBeenCalledTimes(2);
    expect(sends.command).toHaveBeenNthCalledWith(2, expect.objectContaining({ action: 'prepare', batchId: 'batch-1' }), 'owner');
    expect(sends.command.mock.calls[1][0]).not.toHaveProperty('sources');
    expect(component.savedSources).toEqual([]);
  });
  it('keeps the first-transfer source while opening its draft and clears it when starting a new generic send', async () => {
    const queryParams = new BehaviorSubject(convertToParamMap({ source: 'saved', from: 'Garmin API' }));
    TestBed.overrideProvider(ActivatedRoute, { useValue: { paramMap: of(convertToParamMap({ provider: 'suunto' })), queryParamMap: queryParams } });
    const fixture = render();
    const component = fixture.componentInstance;
    vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(async (_commands, extras) => {
      queryParams.next(convertToParamMap(extras!.queryParams!));
      sends.batch.set(extras?.queryParams?.['batch'] ? { ...batchValue, source: 'saved', total: 0, reviewed: false } : null);

      return true;
    });
    component.startDate = '2026-12-01';
    component.endDate = '2026-12-01';
    await component.previewSaved();
    expect(sends.command).toHaveBeenNthCalledWith(2, expect.objectContaining({ action: 'prepare', sources: ['Garmin API'] }), 'owner');
    queryParams.next(convertToParamMap({ source: 'saved', batch: 'batch-1', unrelated: '1' }));
    expect(component.savedSources).toEqual(['Garmin API']);
    await component.newDraft();
    expect(component.savedSources).toEqual([]);
    await component.previewSaved();
    expect(sends.command).toHaveBeenCalledTimes(4);
    expect(sends.command).toHaveBeenNthCalledWith(4, expect.objectContaining({ action: 'prepare' }), 'owner');
    expect(sends.command.mock.calls[3][0]).not.toHaveProperty('sources');
  });
  it('does not create a replacement draft while a requested batch is loading or unavailable', async () => {
    const fixture = render(); sends.requestedBatchId.set('existing-batch'); sends.loadingBatch.set(true); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input[type=file]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Loading this send');
    await fixture.componentInstance.addFiles({ preventDefault: vi.fn(), dataTransfer: { files: [new File(['a'], 'one.fit')] } } as unknown as DragEvent);
    expect(sends.command).not.toHaveBeenCalled(); expect(sends.upload).not.toHaveBeenCalled();
    sends.loadingBatch.set(false); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input[type=file]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Start a new send');
  });
  it.each(['files', 'saved'] as const)('does not prepare %s when opening the created draft is cancelled', async source => {
    const fixture = render(); fixture.componentInstance.source.set(source);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(false);

    if (source === 'files') await fixture.componentInstance.addFiles({ preventDefault: vi.fn(), dataTransfer: { files: [new File(['a'], 'one.fit')] } } as unknown as DragEvent);
    else { sends.selection.set(['event-one']); await fixture.componentInstance.previewSaved(); }

    expect(navigate).toHaveBeenCalledOnce();
    expect(sends.command).toHaveBeenCalledOnce();
    expect(sends.command).toHaveBeenCalledWith(expect.objectContaining({ action: 'create', source }), 'owner');
    expect(sends.upload).not.toHaveBeenCalled();
    expect(fixture.componentInstance.error()).toContain('could not be opened');
    expect(fixture.componentInstance.busy()).toBe(false);
    expect(haptics.error).toHaveBeenCalledOnce(); expect(haptics.success).not.toHaveBeenCalled();
  });
  it.each(['files', 'saved'] as const)('keeps a newly opened send when %s draft creation replies late', async source => {
    const queryParams$ = new BehaviorSubject(convertToParamMap({ source }));
    TestBed.overrideProvider(ActivatedRoute, { useValue: { paramMap: of(convertToParamMap({ provider: 'suunto' })), queryParamMap: queryParams$.asObservable() } });
    const fixture = render(); const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    sends.command.mockImplementationOnce(async () => { queryParams$.next(convertToParamMap({ batch: 'other-send', source }));

      return { batchId: 'batch-1', revision: 0 }; });

    if (source === 'files') await fixture.componentInstance.addFiles({ preventDefault: vi.fn(), dataTransfer: { files: [new File(['a'], 'one.fit')] } } as unknown as DragEvent);
    else { sends.selection.set(['event-one']); await fixture.componentInstance.previewSaved(); }

    expect(sends.watchBatch).toHaveBeenCalledWith('other-send');
    expect(navigate).not.toHaveBeenCalled(); expect(sends.upload).not.toHaveBeenCalled();
    expect(sends.command).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.busy()).toBe(false); expect(fixture.componentInstance.error()).toBeNull();
    expect(haptics.error).not.toHaveBeenCalled(); expect(haptics.success).not.toHaveBeenCalled();
  });
  it.each(['provider', 'source'] as const)('does not resume a late create after the %s changes away and back', async field => {
    const params$ = new BehaviorSubject(convertToParamMap({ provider: 'suunto' }));
    const queryParams$ = new BehaviorSubject(convertToParamMap({ source: 'files' }));
    TestBed.overrideProvider(ActivatedRoute, { useValue: { paramMap: params$.asObservable(), queryParamMap: queryParams$.asObservable() } });
    const fixture = render(); const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    sends.command.mockImplementationOnce(async () => {
      if (field === 'provider') { params$.next(convertToParamMap({ provider: 'coros' })); params$.next(convertToParamMap({ provider: 'suunto' })); }
      else { queryParams$.next(convertToParamMap({ source: 'saved' })); queryParams$.next(convertToParamMap({ source: 'files' })); }

      return { batchId: 'batch-1', revision: 0 };
    });
    await fixture.componentInstance.addFiles({ preventDefault: vi.fn(), dataTransfer: { files: [new File(['a'], 'one.fit')] } } as unknown as DragEvent);
    expect(navigate).not.toHaveBeenCalled(); expect(sends.upload).not.toHaveBeenCalled(); expect(sends.command).toHaveBeenCalledOnce();
    expect(haptics.error).not.toHaveBeenCalled(); expect(haptics.success).not.toHaveBeenCalled();
  });
  it.each(['files', 'saved'] as const)('allows the accepted draft-opening navigation to prepare %s with one feedback owner', async source => {
    const queryParams$ = new BehaviorSubject(convertToParamMap({ source }));
    TestBed.overrideProvider(ActivatedRoute, { useValue: { paramMap: of(convertToParamMap({ provider: 'suunto' })), queryParamMap: queryParams$.asObservable() } });
    const fixture = render();
    vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(async (_commands, extras) => {
      queryParams$.next(convertToParamMap(extras!.queryParams!));
      sends.batch.set({ ...batchValue, source, total: 0, reviewed: false });

      return true;
    });

    if (source === 'files') await fixture.componentInstance.addFiles({ preventDefault: vi.fn(), dataTransfer: { files: [new File(['a'], 'one.fit')] } } as unknown as DragEvent);
    else { sends.selection.set(['event-one']); await fixture.componentInstance.previewSaved(); }

    expect(sends.watchBatch).toHaveBeenCalledWith('batch-1');
    expect(sends.command).toHaveBeenCalledTimes(2);
    expect(sends.command).toHaveBeenNthCalledWith(2, expect.objectContaining({ action: 'prepare', batchId: 'batch-1' }), 'owner');
    expect(sends.upload).toHaveBeenCalledTimes(source === 'files' ? 1 : 0);
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce(); expect(haptics.error).not.toHaveBeenCalled();
  });
  it('keeps preparation active when only unrelated query parameters change for the same draft', async () => {
    const queryParams$ = new BehaviorSubject(convertToParamMap({ batch: 'batch-1', source: 'files' }));
    TestBed.overrideProvider(ActivatedRoute, { useValue: { paramMap: of(convertToParamMap({ provider: 'suunto' })), queryParamMap: queryParams$.asObservable() } });
    const fixture = render(); sends.batch.set(batchValue);
    sends.upload.mockImplementationOnce(async () => { queryParams$.next(convertToParamMap({ batch: 'batch-1', source: 'files', details: 'true' })); });
    await fixture.componentInstance.addFiles({ preventDefault: vi.fn(), dataTransfer: { files: [new File(['a'], 'one.fit')] } } as unknown as DragEvent);
    expect(sends.upload).toHaveBeenCalledOnce(); expect(sends.command).toHaveBeenCalledOnce();
    expect(sends.command).toHaveBeenCalledWith({ version: 1, action: 'prepare', batchId: 'batch-1' }, 'owner');
    expect(haptics.selection).toHaveBeenCalledOnce(); expect(haptics.success).toHaveBeenCalledOnce(); expect(haptics.error).not.toHaveBeenCalled();
  });
  it.each(['loadingRows', 'rowReadError'])('blocks confirmation until the reviewed rows are readable: %s', async state => {
    const fixture = render(); sends.batch.set(batchValue); sends.rows.set([row]); sends[state].set(state === 'loadingRows' ? true : 'Offline');
    await fixture.componentInstance.confirm(); expect(sends.command).not.toHaveBeenCalled();
  });
  it('explains pending rows and disables further paging until the read finishes', () => {
    const fixture = render(); sends.batch.set({ ...batchValue, total: 51 }); sends.rows.set([row]); sends.loadingRows.set(true); fixture.detectChanges();
    const more = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find(button => button.textContent?.includes('Show more activities'))!;
    expect(fixture.nativeElement.textContent).toContain('Loading activities'); expect(more.disabled).toBe(true);
    more.click(); expect(sends.loadMoreRows).not.toHaveBeenCalled(); expect(haptics.trigger).not.toHaveBeenCalled();
    sends.loadingRows.set(false); fixture.detectChanges(); expect(more.disabled).toBe(false);
    more.click(); expect(sends.loadMoreRows).toHaveBeenCalledOnce();
  });
  it('allows first-time selection in a saved draft whose initial preview never started', () => {
    const fixture = render(); fixture.componentInstance.source.set('saved'); sends.batch.set({ ...batchValue, source: 'saved', total: 0, finished: 0, savedSelectionReady: false }); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input[type=date]')).not.toBeNull();
    fixture.componentInstance.invalidateSaved(); expect(fixture.componentInstance.selectionChanged()).toBe(false);
  });
  it.each([0, 1])('keeps continuation available after saved checking fails with %s reviewed rows', async total => {
    const fixture = render(); fixture.componentInstance.source.set('saved');
    sends.batch.set({ ...batchValue, source: 'saved', total, reviewed: false, savedSelectionReady: true }); sends.rows.set(total ? [row] : []);
    sends.command.mockRejectedValueOnce(new Error('Saved activity checking is temporarily unavailable. Reopen this draft and choose Continue saved-activity preview.'));
    await fixture.componentInstance.reviewFiles(); fixture.detectChanges();
    expect(fixture.componentInstance.busy()).toBe(false);
    expect(fixture.nativeElement.querySelector('[role=alert]')?.textContent).toContain('temporarily unavailable');
    const buttons = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>);
    expect(buttons.find(button => button.textContent?.includes('Continue saved-activity preview'))?.disabled).toBe(false);
    expect(buttons.find(button => button.textContent?.trim().startsWith('Send '))?.disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('input[type=date]')).toBeNull();
    expect(haptics.error).toHaveBeenCalledOnce(); expect(haptics.success).not.toHaveBeenCalled();
    await fixture.componentInstance.reviewFiles();
    expect(sends.command).toHaveBeenNthCalledWith(2, { version: 1, action: 'prepare', batchId: 'batch-1' }, 'owner');
    expect(haptics.success).toHaveBeenCalledOnce(); expect(haptics.selection).toHaveBeenCalledTimes(2);
    sends.batch.set({ ...batchValue, source: 'saved', savedSelectionReady: true }); sends.rows.set([row]); fixture.detectChanges();
    expect(fixture.componentInstance.error()).toBeNull(); expect(fixture.componentInstance.canConfirm()).toBe(true);
    expect(sends.command.mock.calls.every(([request]) => request.action === 'prepare')).toBe(true);
  });


});
