import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from 'app/firebase/auth';
import { Firestore } from 'app/firebase/firestore';
import { AppFunctionsService } from './app.functions.service';
import { AdminInactivityService } from './admin-inactivity.service';
import type { InactivitySettings } from '@shared/admin-inactivity';

const { write, reference } = vi.hoisted(() => ({ write: vi.fn(), reference: vi.fn() }));

vi.mock('app/firebase/firestore', async importOriginal => ({
  ...await importOriginal<typeof import('app/firebase/firestore')>(), setDoc: write,
  doc: reference, serverTimestamp: () => 'synthetic-server-time',
}));

describe('AdminInactivityService', () => {
  const auth = { currentUser: { uid: 'admin' } as { uid: string } | null };
  const functions = { call: vi.fn() };
  const settings: InactivitySettings = { mode: 'warnings-only', warningDailyLimit: 10, deletionDailyLimit: 0, revision: 2 };
  let service: AdminInactivityService;
  beforeEach(() => {
    auth.currentUser = { uid: 'admin' }; write.mockReset().mockResolvedValue(undefined); reference.mockReset().mockReturnValue('settings-ref');
    functions.call.mockReset().mockResolvedValue({ data: { accounts: [] } });
    TestBed.configureTestingModule({ providers: [{ provide: Auth, useValue: auth }, { provide: Firestore, useValue: {} },
      { provide: AppFunctionsService, useValue: functions }] });
    service = TestBed.inject(AdminInactivityService);
  });
  it('reads through the bounded admin projection', async () => {
    expect(await service.read({ view: 'warned', afterUid: 'synthetic' })).toEqual({ accounts: [] });
    expect(functions.call).toHaveBeenCalledWith('getInactivityAdmin', { view: 'warned', afterUid: 'synthetic' }, { canExecute: expect.any(Function) });
  });
  it('collects bounded login batches and discards earlier memberships when publication changes', async () => {
    const batch = (id: string, uid: string, nextUid: string | null) => ({ data: {
      lastCompletedDryRun: { id }, loginOrder: [{ uid, lastLoginAt: null }], nextUid,
    } });

    functions.call.mockResolvedValueOnce(batch('old', 'removed', 'removed'))
      .mockResolvedValueOnce(batch('new', 'one', 'one')).mockResolvedValueOnce(batch('new', 'two', null));
    const directory = await service.loadLoginOrder('eligible', () => true);
    expect(directory.entries.map(row => row.uid)).toEqual(['one', 'two']);
    expect(directory.dryRunId).toBe('new');
    expect(functions.call.mock.calls.map(call => call[1])).toEqual([
      { view: 'eligible', projection: 'login-order' },
      { view: 'eligible', projection: 'login-order', dryRunId: 'old', afterUid: 'removed' },
      { view: 'eligible', projection: 'login-order', dryRunId: 'new', afterUid: 'one' },
    ]);
  });
  it('stops fetching login batches when the view closes', async () => {
    let active = true;
    functions.call.mockImplementationOnce(async () => {
      active = false;

      return { data: { loginOrder: [], nextUid: 'cursor' } };
    });
    await expect(service.loadLoginOrder('warned', () => active)).rejects.toThrow('view changed');
    expect(functions.call).toHaveBeenCalledTimes(1);
  });
  it('writes only validated settings, revision and attribution', async () => {
    await service.save({ ...settings, warningDailyLimit: 300 }, 'admin');
    expect(reference).toHaveBeenCalledWith({}, 'configuration/inactiveAccounts');
    expect(write).toHaveBeenCalledExactlyOnceWith('settings-ref', { mode: 'warnings-only', warningDailyLimit: 300, deletionDailyLimit: 0,
      settingsRevision: 3, settingsUpdatedAt: 'synthetic-server-time', settingsUpdatedBy: 'admin' }, { merge: true });
  });
  it.each([{ warningDailyLimit: 301 }, { warningDailyLimit: -1 }, { deletionDailyLimit: 26 }, { deletionDailyLimit: 0.5 },
    { revision: Number.MAX_SAFE_INTEGER }, { revision: -1 }])('rejects invalid settings %j', async patch => {
    await expect(service.save({ ...settings, ...patch }, 'admin')).rejects.toThrow('Invalid retention settings');
    expect(write).not.toHaveBeenCalled();
  });
  it('does not read or save after logout or with another owner', async () => {
    await expect(service.save(settings, 'other-admin')).rejects.toThrow('account changed');
    auth.currentUser = null;
    await expect(service.read({ view: 'queued' })).rejects.toThrow();
    await expect(service.save(settings, 'admin')).rejects.toThrow();
    expect(write).not.toHaveBeenCalled(); expect(functions.call).not.toHaveBeenCalled();
  });
  it('discards a response when the account changes during the read', async () => {
    let finish!: (value: unknown) => void;
    functions.call.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const pending = service.read({ view: 'queued' });
    auth.currentUser = { uid: 'other' }; finish({ data: { accounts: [] } });
    await expect(pending).rejects.toThrow('account changed');
  });
});
