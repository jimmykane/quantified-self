import { Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultDemoConfig, type DemoAccount } from '@shared/admin-demo';
import { AdminService } from '../../../services/admin.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { demoOptions } from './admin-demo-accounts.component';
import { DemoDialogComponent } from './demo-dialog.component';

const now = Date.UTC(2026, 11, 25);
const target = { action: 'populate', email: 'demo@example.test', uid: 'synthetic-owner' };

const demo: DemoAccount = {
  config: defaultDemoConfig, state: 'ready', action: 'populate', completedFiles: 80, expires: now + 86400000,
  counts: { events: 76, routes: 4, nights: 106, sessions: 112, days: 112, measurements: 24, workouts: 7 },
  anchor: now, through: now, phase: 'Verified', updated: now, verified: now,
};

describe('Demo management', () => {
  const haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
  const demoAccounts = vi.fn();
  const close = vi.fn();
  let dialog: DemoDialogComponent;

  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: target },
        { provide: MatDialogRef, useValue: { close } },
        { provide: AppHapticsService, useValue: haptics },
        { provide: AdminService, useValue: { demoAccounts } },
      ],
    });
    dialog = TestBed.runInInjectionContext(() => new DemoDialogComponent());
    demoAccounts.mockResolvedValue({ email: target.email, demo, token: 'preview-1' });
  });

  it('starts silently and invalidates confirmation after an accepted change', async () => {
    dialog.choose('history', '112');
    dialog.choose('duration', '30');
    dialog.choose('profile', 'multisport');
    expect(haptics.selection).not.toHaveBeenCalled();
    await dialog.submit();
    expect(haptics.success).not.toHaveBeenCalled();
    expect(dialog.preview()?.token).toBe('preview-1');
    await dialog.submit();
    expect(demoAccounts).toHaveBeenCalledOnce();
    dialog.acknowledged.set(true);
    dialog.choose('profile', 'runner');
    expect(dialog.acknowledged()).toBe(false);
    expect(dialog.preview()).toBeNull();
    expect(haptics.selection).toHaveBeenCalledTimes(2);
  });

  it('confirms once with the exact preview and reports success only on acceptance', async () => {
    await dialog.submit();
    dialog.acknowledged.set(true);
    const submitting = dialog.submit();
    expect(haptics.success).not.toHaveBeenCalled();
    await dialog.submit();
    await submitting;
    expect(demoAccounts).toHaveBeenCalledTimes(2);
    expect(demoAccounts).toHaveBeenLastCalledWith({
      mode: 'confirm', selection: { action: 'populate', uid: target.uid, duration: 30, config: defaultDemoConfig }, token: 'preview-1',
    });
    expect(haptics.success).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledWith(true);
  });

  it('binds a retry to the failed operation and requires fresh confirmation for removal', async () => {
    const failed = { ...demo, state: 'failed', action: 'remove' };

    const injector = Injector.create({
      parent: TestBed.inject(Injector),
      providers: [{ provide: MAT_DIALOG_DATA, useValue: { ...target, action: 'retry', demo: failed } }],
    });

    const retry = runInInjectionContext(injector, () => new DemoDialogComponent());
    demoAccounts.mockResolvedValue({ email: target.email, demo: { ...failed, state: 'queued' }, token: 'retry-token' });
    await retry.submit();
    await retry.submit();
    expect(demoAccounts).toHaveBeenCalledOnce();
    expect(retry.destructive).toBe(true);
    retry.acknowledged.set(true);
    await retry.submit();
    expect(demoAccounts).toHaveBeenLastCalledWith({
      mode: 'confirm', selection: expect.objectContaining({ action: 'retry', retryAction: 'remove' }), token: 'retry-token',
    });
    expect(close).toHaveBeenCalledWith(true);
  });

  it('leaves a rejected account open, without an approved preview', async () => {
    demoAccounts.mockRejectedValueOnce(new Error('Account already has data.'));
    await dialog.submit();
    expect(dialog.error()).toContain('already has data');
    expect(dialog.preview()).toBeNull();
    expect(haptics.error).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });

  it('offers only meaningful next actions and handles expiry between refreshes', () => {
    expect(demoOptions(demo, now)).not.toContain('refresh');
    expect(demoOptions({ ...demo, through: now - 86400000 }, now)).toContain('refresh');
    expect(demoOptions(demo, demo.expires)).toEqual(['extend', 'remove']);
    expect(demoOptions({ ...demo, state: 'writing' }, now)).toEqual([]);
    expect(demoOptions({ ...demo, state: 'failed' }, now)).toContain('retry');
    expect(demoOptions({ ...demo, state: 'expired', verified: null }, now)).toEqual(['extend']);
    expect(demoOptions({ ...demo, state: 'failed', action: 'remove' }, demo.expires)).toEqual(['retry']);
  });
});
