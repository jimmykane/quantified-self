import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppUserProfileReadState, AppUserService } from './app.user.service';
import { SessionPresentationService } from './session-presentation.service';

describe('SessionPresentationService', () => {
  const profile = signal<AppUserProfileReadState>({ status: 'initializing' });
  const user = signal<{ uid: string } | null>(null);
  let session: SessionPresentationService;

  beforeEach(() => {
    profile.set({ status: 'initializing' });
    user.set(null);
    TestBed.configureTestingModule({
      providers: [{ provide: AppUserService, useValue: { profileReadState: profile, user } }],
    });
    session = TestBed.inject(SessionPresentationService);
  });

  afterEach(() => vi.useRealTimers());

  it('starts neutral even with a cached result and only shows guest actions on confirmed sign-out', () => {
    profile.set({ status: 'signed-out' });
    expect(session.headerAuth()).toBeNull();
    TestBed.tick();
    expect(session.guest()).toBe(true);
    profile.set({ status: 'loading', uid: 'a' });
    expect(session.headerAuth()).toBeNull();
    user.set({ uid: 'previous' });
    profile.set({ status: 'ready', uid: 'a', profileExists: true });
    expect(session.state()).toBe('loading-profile');
    user.set({ uid: 'a' });
    expect(session.headerAuth()).toBe(true);
    profile.set({ status: 'error', uid: 'a', code: 'unavailable' });
    user.set(null);
    expect(session.recovery()).toBe(true);
    expect(session.headerAuth()).toBeNull();
    profile.set({ status: 'signed-out' });
    expect(session.headerAuth()).toBe(false);
  });

  it('offers recovery after a stalled lookup and accepts a late result without signing out', () => {
    vi.useFakeTimers();
    TestBed.tick();
    TestBed.tick();
    vi.advanceTimersByTime(14_999);
    expect(session.state()).toBe('checking');
    profile.set({ status: 'loading', uid: 'a' });
    TestBed.tick();
    vi.advanceTimersByTime(1);
    expect(session.recovery()).toBe(true);
    expect(session.guest()).toBe(false);
    user.set({ uid: 'a' });
    profile.set({ status: 'ready', uid: 'a', profileExists: true });
    TestBed.tick();
    expect(session.ready()).toBe(true);
    profile.set({ status: 'loading', uid: 'b' });
    expect(session.state()).toBe('loading-profile');
  });
});
