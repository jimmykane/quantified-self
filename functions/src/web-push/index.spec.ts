import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { sendTestPushNotification } from './index';
import { sendPushTest } from './service';
import { SECRET_PARAMS } from '../secrets';

const mocks = vi.hoisted(() => ({ getTemplate: vi.fn(), log: vi.fn(), sendFcm: vi.fn().mockResolvedValue('synthetic-message') }));

vi.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mocks.sendFcm }) }));

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }));

vi.mock('firebase-admin/remote-config', () => ({ getRemoteConfig: () => ({ getTemplate: mocks.getTemplate }) }));

vi.mock('firebase-functions/logger', () => ({ info: mocks.log, error: mocks.log }));

vi.mock('./service', () => ({ sendPushTest: vi.fn() }));

vi.mock('web-push', async original => ({ default: { ...(await original<{ default: typeof webpush }>()).default, sendNotification: vi.fn().mockResolvedValue({}) } }));

const request = () => ({ auth: { uid: 'owner', token: {} }, app: { appId: 'test-app' },
  rawRequest: { get: () => 'https://beta.quantified-self.io' }, data: { installationId: 'opaque-id' } });

beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('FUNCTIONS_EMULATOR', 'false');
  vi.mocked(sendPushTest).mockResolvedValue({ status: 'accepted' });
});

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Web Push callable adapter', () => {
  it('requires verified App Check before service admission', async () => {
    await expect(sendTestPushNotification.run({ ...request(), app: undefined } as never)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(sendPushTest).not.toHaveBeenCalled();
  });
  it('passes authoritative identity and uses bounded private signing options', async () => {
    const pair = webpush.generateVAPIDKeys(); vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value').mockReturnValue(JSON.stringify(pair));
    mocks.getTemplate.mockResolvedValue({ parameters: { web_push_enabled: { defaultValue: { value: 'true' } },
      web_push_vapid_public_key: { defaultValue: { value: pair.publicKey } } } });
    await sendTestPushNotification.run(request() as never);
    const [input, deps] = vi.mocked(sendPushTest).mock.calls[0];
    expect(input).toMatchObject({ uid: 'owner', origin: 'https://beta.quantified-self.io', data: request().data });
    expect(await deps.configuration()).toEqual({ enabled: true, publicKey: pair.publicKey });
    await deps.send({ endpoint: 'https://web.push.apple.com/test' } as never, 'fixed-payload');
    expect(webpush.sendNotification).toHaveBeenCalledWith(expect.anything(), 'fixed-payload', {
      TTL: 60, timeout: 5000, urgency: 'normal', vapidDetails: { subject: 'mailto:support@quantified-self.io', ...pair },
    });
    vi.restoreAllMocks();
  });
  it('adapts the registered Android destination to a fixed short-lived FCM message', async () => {
    const app = { appId: '1:242713487388:android:3d0cce3aec93d3cd9917d9' };
    const installationId = '00000000-0000-4000-8000-000000000001';
    const token = 'synthetic_android_registration_token';
    const data = { installationId, transport: 'android' };
    mocks.getTemplate.mockResolvedValue({ parameters: { web_push_enabled: { defaultValue: { value: 'true' } } } });
    await sendTestPushNotification.run({ ...request(), app, data, rawRequest: { get: () => 'https://localhost' } } as never);
    const [input, deps] = vi.mocked(sendPushTest).mock.calls[0];
    expect(input).toMatchObject({ appId: app.appId, origin: 'https://localhost', data });
    expect(await deps.android?.enabled()).toBe(true);
    await deps.android?.send({ token, schemaVersion: 1, generation: installationId }, installationId);
    expect(mocks.sendFcm).toHaveBeenCalledExactlyOnceWith({
      token, notification: { title: 'Quantified Self', body: 'Notifications are working on this device.' },
      android: { ttl: 60_000, priority: 'high', notification: { channelId: 'qs-notification-tests' } },
      data: { kind: 'qs-android-notification-test', installationId },
    });
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain(token);
  });
  it('does not expose unknown SDK failures or payload details', async () => {
    vi.mocked(sendPushTest).mockRejectedValue(new Error('private-canary'));
    await expect(sendTestPushNotification.run(request() as never)).rejects.toMatchObject({ code: 'unavailable', message: 'Notifications are temporarily unavailable.' });
    expect(mocks.log).toHaveBeenCalledWith('[WebPush]', { telemetryVersion: 1, outcome: 'failed' });
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('private-canary');
  });
  it('keeps WNS delivery encrypted and includes its raw type and bounded expiry', async () => {
    const pair = webpush.generateVAPIDKeys(); vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value').mockReturnValue(JSON.stringify(pair));
    mocks.getTemplate.mockResolvedValue({ parameters: { web_push_enabled: { defaultValue: { value: 'true' } },
      web_push_vapid_public_key: { defaultValue: { value: pair.publicKey } } } });
    await sendTestPushNotification.run(request() as never);
    const [, deps] = vi.mocked(sendPushTest).mock.calls[0]; await deps.configuration();

    const subscription = { endpoint: 'https://wns2-test.notify.windows.com/w/?token=synthetic',
      keys: { p256dh: webpush.generateVAPIDKeys().publicKey, auth: Buffer.alloc(16).toString('base64url') } };

    await deps.send(subscription as never, 'fixed-payload');
    const options = vi.mocked(webpush.sendNotification).mock.calls[0][2];
    const details = webpush.generateRequestDetails(subscription, 'fixed-payload', options);
    expect(details.headers).toMatchObject({ 'X-WNS-Type': 'wns/raw', 'X-WNS-TTL': '60',
      'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: 60 });
    expect(details.headers.Authorization).toMatch(/^vapid /);
    expect(details.body.toString()).not.toContain('fixed-payload');
  });
});
