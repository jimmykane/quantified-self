import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from 'app/firebase/auth';
import * as firestore from 'app/firebase/firestore';
import { Firestore, type DocumentReference, type Transaction } from 'app/firebase/firestore';
import { EventDetailsService } from './event-details.service';

const mocks = { get: vi.fn(), update: vi.fn() };

describe('Event details transactions', () => {
  let service: EventDetailsService;
  const auth = { currentUser: { uid: 'owner' } };
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks(); auth.currentUser = { uid: 'owner' };
    // SAFETY: This transaction test only consumes the reference path; the fake supplies that exact field.
    vi.spyOn(firestore, 'doc').mockImplementation(((_db: Firestore, ...path: string[]) => ({ path: path.join('/') } as DocumentReference)) as typeof firestore.doc);
    // SAFETY: EventDetailsService only calls get and update; the transaction double implements both.
    vi.spyOn(firestore, 'runTransaction').mockImplementation((_db, callback) => callback(mocks as Transaction));
    TestBed.configureTestingModule({ providers: [{ provide: Firestore, useValue: {} }, { provide: Auth, useValue: auth }] });
    service = TestBed.inject(EventDetailsService);
    mocks.get.mockResolvedValue({ exists: () => true, data: () => ({ name: 'Old', stats: { unrelated: 5 } }) });
  });
  it('patches just the edited event fields in one transaction', async () => {
    await service.saveEventDetails('owner', 'e', { name: { before: 'Old', after: 'Run' }, rpe: { before: null, after: 0 } });
    expect(mocks.get).toHaveBeenCalledOnce();
    expect(mocks.update).toHaveBeenCalledWith({ path: 'users/owner/events/e' }, { name: 'Run', 'stats.Rated Perceived Exertion': 0 });
  });
  it('rejects concurrent edits and treats an unchanged retry as a no-op', async () => {
    await expect(service.saveEventDetails('owner', 'e', { name: { before: 'Earlier', after: 'Run' } })).rejects.toThrow('changed');
    await service.saveEventDetails('owner', 'e', { name: { before: 'Earlier', after: 'Old' } });
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it('rejects missing events and account changes before writing', async () => {
    mocks.get.mockResolvedValueOnce({ exists: () => false });
    await expect(service.saveEventDetails('owner', 'e', {})).rejects.toThrow('available');
    mocks.get.mockImplementationOnce(async () => {
      auth.currentUser = { uid: 'other' };

      return { exists: () => true, data: () => ({}) };
    });
    await expect(service.saveEventDetails('owner', 'e', {})).rejects.toThrow('account');
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
