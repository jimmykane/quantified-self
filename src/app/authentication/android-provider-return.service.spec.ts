import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { describe, expect, it, vi } from 'vitest';
import { Auth } from 'app/firebase/auth';
import { listenForAndroidAppLink, takeAndroidAppLink } from 'app/firebase/android-beta';
import { AppUserService } from '../services/app.user.service';
import { AndroidProviderReturnService } from './android-provider-return.service';

vi.mock('app/firebase/android-beta', () => ({
  listenForAndroidAppLink: vi.fn(),
  takeAndroidAppLink: vi.fn(),
}));

const ticket = 'a'.repeat(64);
const link = `https://quantified-self-io-beta.web.app/android/provider-return#serviceName=Suunto+app&ticket=${ticket}`;

function setup(incomingLink: string, currentUser: { uid: string } | null = { uid: 'owner' }) {
  const finish = vi.fn().mockResolvedValue({ connected: true, outcome: 'connected' });
  const open = vi.fn();
  const navigate = vi.fn().mockResolvedValue(true);
  const remove = vi.fn().mockResolvedValue(undefined);
  let onReturn = () => {};

  vi.mocked(listenForAndroidAppLink).mockImplementation(async (_event, listener) => {
    onReturn = listener;

    return { remove };
  });
  vi.mocked(takeAndroidAppLink).mockReset().mockResolvedValueOnce(incomingLink).mockResolvedValue(null);
  TestBed.configureTestingModule({ providers: [
    { provide: Auth, useValue: { currentUser, authStateReady: vi.fn().mockResolvedValue(undefined) } },
    { provide: AppUserService, useValue: { finishAndroidProviderReturn: finish } },
    { provide: Router, useValue: { navigate } },
    { provide: MatSnackBar, useValue: { open } },
  ] });

  return { service: TestBed.inject(AndroidProviderReturnService), finish, navigate, open, onReturn: () => onReturn(), remove };
}

describe('Android provider return in the APK', () => {
  it('completes cold and warm returns and navigates to a callback-free Connections URL', async () => {
    const { service, finish, navigate, onReturn, remove } = setup(link);
    await service.start();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith(['/services'], {
      queryParams: { serviceName: ServiceNames.SuuntoApp },
    }));
    expect(finish).toHaveBeenCalledExactlyOnceWith(ServiceNames.SuuntoApp, ticket);
    expect(listenForAndroidAppLink).toHaveBeenCalledWith('providerReturnLinkAvailable', expect.any(Function));

    vi.mocked(takeAndroidAppLink).mockResolvedValueOnce(link.replace(ticket, 'b'.repeat(64)));
    onReturn();
    await vi.waitFor(() => expect(finish).toHaveBeenCalledTimes(2));
    TestBed.resetTestingModule();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('requires an existing app session before claiming the handoff', async () => {
    const { service, finish, open } = setup(link, null);
    await service.start();
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(expect.stringContaining('account that started'), 'Close', expect.any(Object)));
    expect(finish).not.toHaveBeenCalled();
  });

  it('reports cancellation without asking a signed-out user to sign in', async () => {
    const { service, finish, navigate, open } = setup(link.replace(`ticket=${ticket}`, 'cancelled=1'), null);
    await service.start();
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith('Authorization was cancelled.', 'Close', expect.any(Object)));
    expect(finish).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('rejects a link for a different host', async () => {
    const { service, finish, navigate } = setup(link.replace('quantified-self-io-beta.web.app', 'unrelated.example'));
    await service.start();
    await vi.waitFor(() => expect(takeAndroidAppLink).toHaveBeenCalledWith('takeProviderReturnLink'));
    expect(finish).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
