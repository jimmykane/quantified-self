import { describe, expect, it } from 'vitest';
import { AndroidWorkspaceResume } from './android-workspace-resume.helper';

const SAVED_AT = Date.UTC(2026, 11, 9, 12);
const MINUTE = 60_000;

function localStorageFixture() {
  const entries = new Map<string, string>();

  const storage = () => ({
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  });

  return { entries, storage };
}

describe('Android workspace resume', () => {
  it('restores a supported list immediately before the 30-minute boundary', () => {
    const { entries, storage } = localStorageFixture();
    const previous = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(previous.capture(previous.accountChanged('owner'), { workspace: 'activities' })).toBe(true);
    expect(entries.size).toBe(1);

    const recreated = new AndroidWorkspaceResume(storage, () => SAVED_AT + 30 * MINUTE - 1);
    expect(recreated.selectStartupTarget('cold-launcher', 'owner')).toEqual({ workspace: 'activities' });
  });

  it('discards the snapshot at the 30-minute boundary', () => {
    const { entries, storage } = localStorageFixture();
    const previous = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    previous.capture(previous.accountChanged('owner'), { workspace: 'activities' });

    const recreated = new AndroidWorkspaceResume(storage, () => SAVED_AT + 30 * MINUTE);
    expect(recreated.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
    expect(entries.size).toBe(0);
  });

  it.each(['cold-launcher', 'explicit-link', 'warm-resume'] as const)('clears a different account’s snapshot on %s', launch => {
    const { entries, storage } = localStorageFixture();
    const previous = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    previous.capture(previous.accountChanged('owner'), { workspace: 'routes' });

    const recreated = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(recreated.selectStartupTarget(launch, 'other-owner')).toBeNull();
    expect(entries.size).toBe(0);
  });

  it.each([null, 'other-owner'])('clears live state and rejects late captures after switching to %s', newOwner => {
    const { entries, storage } = localStorageFixture();
    const live = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    const session = live.accountChanged('owner');
    live.capture(session, { workspace: 'activities' });

    live.accountChanged(newOwner);
    expect(live.capture(session, { workspace: 'routes' })).toBe(false);
    expect(entries.size).toBe(0);
  });

  it('clears a previous snapshot when startup establishes there is no session', () => {
    const { entries, storage } = localStorageFixture();
    const previous = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    previous.capture(previous.accountChanged('owner'), { workspace: 'activities' });

    const recreated = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(recreated.selectStartupTarget('cold-launcher', null)).toBeNull();
    expect(entries.size).toBe(0);
  });

  it('does not allow a capture from the signed-out session after signing back in as the same owner', () => {
    const { storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    const oldSession = resume.accountChanged('owner');
    resume.accountChanged(null);
    const newSession = resume.accountChanged('owner');

    expect(resume.capture(newSession, { workspace: 'routes' })).toBe(true);
    expect(resume.capture(oldSession, { workspace: 'activities' })).toBe(false);
    const recreated = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(recreated.selectStartupTarget('cold-launcher', 'owner')).toEqual({ workspace: 'routes' });
  });

  it('overwrites the private snapshot with a non-restorable marker if removal fails during sign-out', () => {
    const { entries, storage } = localStorageFixture();

    const resume = new AndroidWorkspaceResume(() => ({
      ...storage(), removeItem: () => { throw new Error('Remove unavailable'); },
    }), () => SAVED_AT);

    const session = resume.accountChanged('owner');
    resume.capture(session, { workspace: 'routes', detailId: 'private-item' }, 'owner');

    expect(() => resume.accountChanged(null)).not.toThrow();
    expect([...entries.values()].join('')).not.toContain('private-item');
    const recreated = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(recreated.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
  });

  it.each(['explicit-link', 'warm-resume', 'unknown'] as const)('does not let a saved target override %s', launch => {
    const { entries, storage } = localStorageFixture();
    const previous = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    previous.capture(previous.accountChanged('owner'), { workspace: 'routes' });

    const recreated = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(recreated.selectStartupTarget(launch, 'owner')).toBeNull();
    expect(recreated.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
    expect(entries.size).toBe(1);
  });

  it('only attempts a launcher restore once even after a new successful capture', () => {
    const { storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    const session = resume.accountChanged('owner');
    resume.capture(session, { workspace: 'activities' });

    expect(resume.selectStartupTarget('cold-launcher', 'owner')).not.toBeNull();
    expect(resume.capture(session, { workspace: 'routes' })).toBe(true);
    expect(resume.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
  });

  it('does not leave an attempted target to retry on another cold launch if navigation failed', () => {
    const { storage } = localStorageFixture();
    const previous = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    previous.capture(previous.accountChanged('owner'), { workspace: 'routes' });

    const failedNavigation = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(failedNavigation.selectStartupTarget('cold-launcher', 'owner')).toEqual({ workspace: 'routes' });
    // Nothing was captured because the route did not resolve successfully.
    const nextLaunch = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(nextLaunch.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
  });

  it.each([
    ['broken JSON', '{'],
    ['null envelope', 'null'],
    ['future timestamp', JSON.stringify({ version: 1, accountId: 'owner', savedAt: SAVED_AT + 1, target: { workspace: 'routes' } })],
    ['incompatible version', JSON.stringify({ version: 2, accountId: 'owner', savedAt: SAVED_AT, target: { workspace: 'routes' } })],
    ['non-workspace route', JSON.stringify({ version: 1, accountId: 'owner', savedAt: SAVED_AT, target: { workspace: 'share' } })],
    ['oversized payload', ' '.repeat(4097)],
  ])('falls back and removes %s without touching other storage', (_label, payload) => {
    const { entries, storage } = localStorageFixture();
    const previous = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    previous.capture(previous.accountChanged('owner'), { workspace: 'routes' });
    const [key] = entries.keys();
    entries.set(key, payload);
    entries.set('appTheme', 'dark');

    const recreated = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(recreated.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
    expect([...entries]).toEqual([['appTheme', 'dark']]);
  });

  it('does not prevent startup or sign-out if WebView storage is unavailable', () => {
    const denied = new AndroidWorkspaceResume(() => { throw new Error('Storage disabled'); });
    expect(denied.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
    expect(denied.capture(denied.accountChanged('owner'), { workspace: 'routes' })).toBe(false);
    expect(() => denied.accountChanged(null)).not.toThrow();
  });

  it.each(['activities', 'routes'] as const)('restores an own %s detail without persisting an arbitrary URL', workspace => {
    const { entries, storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    const target = { workspace, detailId: 'item-17', url: 'https://example.test/share/event/owner/item-17' };

    expect(resume.capture(resume.accountChanged('owner'), target, 'owner')).toBe(true);
    expect([...entries.values()][0]).not.toContain('example.test');
    expect(resume.selectStartupTarget('cold-launcher', 'owner')).toEqual({ workspace, detailId: 'item-17' });
  });

  it('does not accept an own detail based only on the current session UID', () => {
    const { entries, storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    const session = resume.accountChanged('owner');
    const target = { workspace: 'routes', detailId: 'item-17' } as const;
    expect(resume.capture(session, target)).toBe(false);
    expect(resume.capture(session, target, 'other-owner')).toBe(false);
    expect(entries.size).toBe(0);
  });

  it.each(['../wrong', 'part%2fother', '..', 'event?share=yes', ''])('rejects a malformed detail ID: %s', detailId => {
    const { entries, storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(resume.capture(resume.accountChanged('owner'), { workspace: 'activities', detailId }, 'owner')).toBe(false);
    expect(entries.size).toBe(0);
  });

  it('round-trips the originating Activities list without retaining the workout or other objects', () => {
    const list = {
      period: 'custom', startDate: '2026-11-02', endDate: '2026-11-06', sports: ['Cycling'], tags: ['Intervals'],
      merged: true, untagged: false, search: 'hill', sortBy: 'date', sortDirection: 'asc',
      pageIndex: 2, scrollTop: 620, scrollLeft: 35,
    } as const;

    const { entries, storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);

    const target = {
      workspace: 'activities', detailId: 'item-17', list: { ...list, selectedIds: ['other-workout'] },
      event: { title: 'storage-exclusion-fixture' },
    } as const;

    expect(resume.capture(resume.accountChanged('owner'), target, 'owner')).toBe(true);
    expect([...entries.values()].join('')).not.toMatch(/other-workout|storage-exclusion-fixture/);
    const recreated = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    expect(recreated.selectStartupTarget('cold-launcher', 'owner')).toEqual({ workspace: 'activities', detailId: 'item-17', list });
  });

  it('stores the active Routes facets, sort and position, not drafts, selection or pasted links', () => {
    const list = { fileType: 'gpx', activityType: 'cycling', sortBy: 'name', sortDirection: 'asc', scrollTop: 720 } as const;
    const { entries, storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);

    const target = {
      workspace: 'routes',
      list: { ...list, search: 'https://example.test/share/event/owner/item-17', draft: 'private-draft', tags: ['wrong-list-filter'] },
    } as const;

    expect(resume.capture(resume.accountChanged('owner'), target)).toBe(true);
    expect([...entries.values()].join('')).not.toMatch(/example\.test|private-draft|wrong-list-filter/);
    expect(resume.selectStartupTarget('cold-launcher', 'owner')).toEqual({ workspace: 'routes', list });
  });

  it.each([
    'https:\\example.test\\share\\event\\owner\\item',
    'https%3A%2F%2Fexample.test%2Fshare%2Fevent%2Fowner%2Fitem',
    'Authorization: Bearer synthetic-value',
    'Bearer synthetic-value',
    'https://example.test/__/auth/links?oobCode=synthetic',
    'oobCode=synthetic-email-link-code',
    '/user/owner/event/synthetic-id',
    'ghp_' + 'SyntheticCredential'.padEnd(36, '0'),
    'a1234567'.repeat(8),
    `ticket=${'b1234567'.repeat(8)}`,
  ])('does not persist unsafe pasted text (%s)', search => {
    const { entries, storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    const session = resume.accountChanged('owner');
    expect(resume.capture(session, { workspace: 'routes', list: { search } })).toBe(true);
    expect([...entries.values()].join('')).not.toContain('search');
  });

  it('does not let a projection failure interrupt the live page', () => {
    const { storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    const session = resume.accountChanged('owner');

    const result = resume.capture(session, {
      workspace: 'routes',
      list: { get search(): string { throw new Error('Invalid list owner'); } },
    });

    expect(result).toBe(false);
  });

  it.each([
    { workspace: 'activities', list: { period: 'custom', startDate: '2026-02-30', endDate: '2026-03-04' } },
    { workspace: 'activities', list: { period: 'custom', startDate: '2026-03-05', endDate: '2026-03-04' } },
    { workspace: 'activities', list: { pageIndex: -1 } },
    { workspace: 'routes', list: { scrollTop: '720' } },
    { workspace: 'routes', detailId: '../private' },
  ])('does not hydrate malformed stored route or list values: %j', target => {
    const { entries, storage } = localStorageFixture();
    const resume = new AndroidWorkspaceResume(storage, () => SAVED_AT);
    resume.capture(resume.accountChanged('owner'), { workspace: 'routes' });
    const [key] = entries.keys();
    entries.set(key, JSON.stringify({ version: 1, savedAt: SAVED_AT, accountId: 'owner', target }));

    expect(resume.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
    expect(entries.size).toBe(0);
  });
});
