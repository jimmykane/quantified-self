import { afterEach, describe, expect, it, vi } from 'vitest';
import { admitAndroidEnrollment } from './android-enrollment';

const request = {
  auth: { uid: 'owner', token: {} },
  app: { appId: '1:242713487388:android:3d0cce3aec93d3cd9917d9' },
  origin: 'https://localhost',
  data: {
    installationId: '00000000-0000-4000-8000-000000000001',
    generation: '00000000-0000-4000-8000-000000000002',
    token: 'synthetic_android_registration_token',
  },
};

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe('Android notification enrollment admission', () => {
  it('uses the authenticated owner even when the body names another account', async () => {
    const enroll = vi.fn().mockResolvedValue({ status: 'enabled' });
    const data = { ...request.data, uid: 'other' };

    await expect(admitAndroidEnrollment({ ...request, data }, enroll)).resolves.toEqual({ status: 'enabled' });
    expect(enroll).toHaveBeenCalledExactlyOnceWith('owner', request.data);
  });

  it.each([
    ['missing auth', { auth: undefined }, 'unauthenticated'],
    ['missing App Check', { app: undefined }, 'failed-precondition'],
    ['other App Check app', { app: { appId: 'other' } }, 'permission-denied'],
    ['other origin', { origin: 'https://quantified-self.io' }, 'permission-denied'],
    ['impersonation', { auth: { uid: 'owner', token: { impersonatedBy: 'admin' } } }, 'permission-denied'],
    ['invalid token', { data: { ...request.data, token: 'too-short' } }, 'invalid-argument'],
  ] as const)('rejects %s before touching Firestore', async (_reason, override, code) => {
    vi.stubEnv('FUNCTIONS_EMULATOR', 'false');

    const enroll = vi.fn();

    await expect(admitAndroidEnrollment({ ...request, ...override }, enroll)).rejects.toMatchObject({ code });
    expect(enroll).not.toHaveBeenCalled();
  });
});
