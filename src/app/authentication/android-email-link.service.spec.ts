import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { Auth } from 'app/firebase/auth';
import { listenForAndroidEmailSignInLink, takeAndroidEmailSignInLink } from 'app/firebase/android-beta';
import { AndroidEmailLinkService } from './android-email-link.service';

vi.mock('app/firebase/android-beta', () => ({
  listenForAndroidEmailSignInLink: vi.fn(),
  takeAndroidEmailSignInLink: vi.fn(),
}));

const origin = 'https://quantified-self-io.firebaseapp.com';

function emailLink(mode = 'signIn', apiKey = 'test-project-key'): string {
  const action = new URL('/__/auth/action', origin);
  action.search = new URLSearchParams({ mode, apiKey, oobCode: 'test-one-time-code' }).toString();
  const link = new URL('/__/auth/links', origin);
  link.searchParams.set('link', action.href);
  return link.href;
}

function setup(firstLink: string | null, currentUser: { uid: string } | null = null) {
  const router = { url: '/home', navigateByUrl: vi.fn().mockResolvedValue(true) };
  const snackBar = { open: vi.fn() };
  const auth = { currentUser, app: { options: { apiKey: 'test-project-key' } }, authStateReady: vi.fn().mockResolvedValue(undefined) };
  const remove = vi.fn().mockResolvedValue(undefined);
  let onLink = () => {};
  vi.mocked(listenForAndroidEmailSignInLink).mockImplementation(async listener => {
    onLink = listener;
    return { remove };
  });
  vi.mocked(takeAndroidEmailSignInLink).mockReset().mockResolvedValueOnce(firstLink).mockResolvedValue(null);
  TestBed.configureTestingModule({ providers: [
    { provide: Auth, useValue: auth },
    { provide: Router, useValue: router },
    { provide: MatSnackBar, useValue: snackBar },
  ] });
  return { service: TestBed.inject(AndroidEmailLinkService), router, snackBar, auth, remove, notifyLink: () => onLink() };
}

describe('Android email sign-in links', () => {
  it('handles a cold-start link and a later tap with no one-time code in the router URL', async () => {
    const link = emailLink();
    const { service, router, remove, notifyLink } = setup(link);
    await service.start();

    await vi.waitFor(() => expect(router.navigateByUrl).toHaveBeenCalledExactlyOnceWith('/login'));
    expect(service.take()).toBe(link);
    expect(service.take()).toBeNull();

    router.url = '/login';
    vi.mocked(takeAndroidEmailSignInLink).mockResolvedValueOnce(link);
    notifyLink();
    await vi.waitFor(() => expect(service.pendingLink()).toBe(link));
    expect(router.navigateByUrl).toHaveBeenCalledTimes(1);

    TestBed.resetTestingModule();
    expect(remove).toHaveBeenCalledOnce();
  });

  it.each([emailLink('resetPassword'), emailLink('signIn', 'other-project-key'), 'not a URL'])('ignores a link that is not for sign-in on this project (%s)', async (link) => {
    const { service, router, auth } = setup(link);
    await service.start();

    expect(takeAndroidEmailSignInLink).toHaveBeenCalledOnce();
    expect(auth.authStateReady).not.toHaveBeenCalled();
    expect(service.pendingLink()).toBeNull();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('keeps an existing account signed in when a link is opened', async () => {
    const { service, router, snackBar } = setup(emailLink(), { uid: 'existing-account' });
    await service.start();

    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    expect(service.pendingLink()).toBeNull();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });
});
