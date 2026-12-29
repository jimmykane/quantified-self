import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

import webpush from 'web-push';
import { SECRET_PARAMS } from '../secrets';
import { sendActivitySyncNotifications } from './activity';
import { sendActivityNotification } from './activity-service';
import { sendMorningCheckIn } from './morning-check-in-service';
import { sendConnectionNotification } from './connection-service';
import { sendTrainingSendResult } from './training-send-service';
import { sendDeliveryNotification } from './delivery-service';
import { sendTrainingNotification } from './training-service';
import { automaticPushConfiguration } from './history-consent';
import { pushDependencies } from './runtime';
import { androidMessage } from './notification-devices';
import { activityNotificationPayload } from './activity-policy';

function activityMessage(installationId: string, token: string) {
  const eventId = 'activity';
  const payload = activityNotificationPayload('https://quantified-self.io', 'owner', [{ eventID: eventId }]);

  return androidMessage('activity_sync', installationId, token, { payload, eventId }, 600);
}

const mocks = vi.hoisted(() => ({ get: vi.fn(), log: vi.fn(), warn: vi.fn(), fcm: vi.fn().mockResolvedValue('synthetic-message'), limit: vi.fn(), select: vi.fn() }));

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({ collectionGroup: () => ({ where: () => ({ orderBy: () => ({
  limit: (limit: number) => { mocks.limit(limit); return { select: (...fields: string[]) => { mocks.select(fields); return { get: mocks.get }; } }; },
}) }) }) }) }));

vi.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mocks.fcm }) }));

vi.mock('firebase-functions/logger', () => ({ info: mocks.log, error: mocks.log, warn: mocks.warn }));

vi.mock('./history-consent', () => ({ automaticPushConfiguration: vi.fn() }));

vi.mock('./delivery-service', () => ({ sendDeliveryNotification: vi.fn() }));

vi.mock('./training-service', () => ({ sendTrainingNotification: vi.fn() }));

vi.mock('./activity-service', () => ({ sendActivityNotification: vi.fn() }));

vi.mock('./morning-check-in-service', () => ({ sendMorningCheckIn: vi.fn() }));

vi.mock('./connection-service', () => ({ sendConnectionNotification: vi.fn() }));

vi.mock('./training-send-service', () => ({ sendTrainingSendResult: vi.fn() }));

vi.mock('web-push', async original => ({ default: { ...(await original<{ default: typeof webpush }>()).default, sendNotification: vi.fn().mockResolvedValue({}) } }));

beforeEach(() => {
  vi.clearAllMocks(); vi.mocked(sendDeliveryNotification).mockResolvedValue(); vi.mocked(sendTrainingNotification).mockResolvedValue(); vi.mocked(sendActivityNotification).mockResolvedValue();
  vi.mocked(sendMorningCheckIn).mockResolvedValue();
  vi.mocked(sendConnectionNotification).mockResolvedValue();
  vi.mocked(sendTrainingSendResult).mockResolvedValue();
  mocks.get.mockResolvedValue({ empty: true, docs: [] }); vi.mocked(automaticPushConfiguration).mockResolvedValue({ enabled: false, publicKey: '' });
});

afterEach(() => vi.restoreAllMocks());

const run = () => sendActivitySyncNotifications.run({} as never);

describe('one shared notification worker', () => {
  it('uses one masked queue query when idle, without configuration or signing-key reads', async () => {
    const secret = vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value');
    await run();
    expect(automaticPushConfiguration).not.toHaveBeenCalled(); expect(secret).not.toHaveBeenCalled();
    expect(mocks.limit.mock.calls).toEqual([[25]]); expect(mocks.select.mock.calls).toEqual([[['dueAt']]]);
    expect(mocks.log).toHaveBeenCalledWith('[ActivitySyncPushSweep]', { telemetryVersion: 1, oldestDueAgeSeconds: 0 });
  });
  it.each([
    ['activitySync', sendActivityNotification, 'web_push_activity_sync_enabled', 'qs-activity-sync'],
    ['activityDelivery', sendDeliveryNotification, 'web_push_activity_delivery_enabled', 'qs-activity-delivery'],
    ['trainingSync', sendTrainingNotification, 'web_push_training_sync_enabled', 'qs-training-sync'],
    ['sleepReady', sendMorningCheckIn, undefined, 'qs-morning-check-in'],
    ['connectionAttention', sendConnectionNotification, 'web_push_connection_attention_enabled', 'qs-connection-attention'],
    ['trainingSend_plan_p_garmin', sendTrainingSendResult, 'web_push_training_sync_enabled', undefined],
  ] as const)('dispatches %s with only its own configuration and caches it across accounts', async (name, sender, flag, topic) => {
    const pair = webpush.generateVAPIDKeys(); const secret = vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value').mockReturnValue(JSON.stringify(pair));
    vi.mocked(automaticPushConfiguration).mockResolvedValue({ enabled: true, publicKey: pair.publicKey });
    mocks.get.mockResolvedValueOnce({ docs: ['one', 'two'].map(uid => ({ ref: { path: `users/${uid}/pushState/${name}` } })) });
    (sender as ReturnType<typeof vi.fn>).mockImplementation(async (...args: unknown[]) => {
      const deps = args.at(-1) as Parameters<typeof sendActivityNotification>[1];
      expect((await deps.configuration()).enabled).toBe(true);
      await deps.send({ endpoint: 'https://web.push.apple.com/synthetic' } as never, 'payload');
    });
    await run(); expect(sender).toHaveBeenCalledTimes(2); expect(automaticPushConfiguration).toHaveBeenCalledExactlyOnceWith(flag);
    expect(secret).toHaveBeenCalledOnce();
    expect(webpush.sendNotification).toHaveBeenCalledWith(expect.anything(), 'payload', {
      vapidDetails: { subject: 'mailto:support@quantified-self.io', ...pair }, TTL: 600, timeout: 5000, urgency: 'low', ...(topic ? { topic } : {}),
    });
    expect(mocks.get).toHaveBeenCalledTimes(2);
  });
  it('retains safe Remote Config diagnostics once per affected category', async () => {
    mocks.get.mockResolvedValueOnce({ docs: ['one', 'two'].map(uid => ({ ref: { path: `users/${uid}/pushState/activityDelivery` } })) });
    vi.mocked(automaticPushConfiguration).mockRejectedValueOnce(Object.assign(
      new Error('Unexpected response with status: 502 and body: private-canary'), { code: 'remote-config/unknown-error' }));
    vi.mocked(sendDeliveryNotification).mockImplementation(async (_uid, deps) => { await deps.configuration(); });
    await expect(run()).rejects.toThrow('Notification sweep failed.');
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('[WebPushConfiguration]', expect.objectContaining({
      category: 'delivery', errorCode: 'remote-config/unknown-error', configurationFailureKind: 'non_json_response', upstreamHttpStatus: 502,
    }));
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('private-canary');
  });
  it('does not read the signing key for disabled work', async () => {
    const secret = vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value');
    mocks.get.mockResolvedValueOnce({ docs: [{ ref: { path: 'users/owner/pushState/activitySync' } }] });
    vi.mocked(sendActivityNotification).mockImplementation(async (_uid, deps) => { expect((await deps.configuration()).enabled).toBe(false); });
    await run(); expect(secret).not.toHaveBeenCalled(); expect(webpush.sendNotification).not.toHaveBeenCalled();
  });
  it('sends Android activity alerts through FCM without reading the browser signing key when only Android is enabled', async () => {
    const secret = vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value');
    vi.mocked(automaticPushConfiguration).mockResolvedValue({ enabled: false, androidEnabled: true, publicKey: '' });
    const registration = { schemaVersion: 1 as const, generation: 'generation', token: 'synthetic_android_token_for_test' };
    const installationId = '00000000-0000-4000-8000-000000000001';
    await pushDependencies('activity').sendAndroid!(activityMessage(installationId, registration.token));
    expect(mocks.fcm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      token: registration.token,
      data: { kind: 'qs-android-activity-sync', installationId, eventId: 'activity' },
      android: expect.objectContaining({ notification: { channelId: 'qs-activity-sync', tag: 'qs-activity-sync' } }),
    }));
    expect(secret).not.toHaveBeenCalled();
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });
  it.each(['invalid', 'mismatched'])('still sends Android activity alerts with an %s browser signing key', async issue => {
    const pair = webpush.generateVAPIDKeys();
    vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value').mockReturnValue(
      issue === 'invalid' ? 'synthetic-invalid-secret' : JSON.stringify(pair),
    );
    vi.mocked(automaticPushConfiguration).mockResolvedValue({
      enabled: true, androidEnabled: true, publicKey: webpush.generateVAPIDKeys().publicKey,
    });
    const registration = { schemaVersion: 1 as const, generation: 'generation', token: 'synthetic_android_token_for_test' };
    const installationId = '00000000-0000-4000-8000-000000000001';
    const deps = pushDependencies('activity');

    await expect(deps.configuration()).resolves.toMatchObject({ enabled: false, androidEnabled: true });
    await expect(deps.send({ endpoint: 'https://web.push.apple.com/synthetic' } as never, 'payload'))
      .rejects.toThrow('Notifications unavailable.');
    await deps.sendAndroid!(activityMessage(installationId, registration.token));

    expect(mocks.fcm).toHaveBeenCalledOnce();
    expect(webpush.sendNotification).not.toHaveBeenCalled();
    expect(mocks.log).toHaveBeenCalledExactlyOnceWith('[ActivitySyncPush]', {
      telemetryVersion: 1, phase: 'send', outcome: 'failed', reason: 'browser_signing_key_unavailable',
    });
  });
  it('keeps FCM usable for enabled categories during a browser signing failure and honors the shared switch', async () => {
    vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value').mockReturnValue('invalid');
    vi.mocked(automaticPushConfiguration).mockResolvedValue({ enabled: true, publicKey: 'key' });
    const message = { token: 'synthetic', notification: { title: 'Good morning' } };
    const enabled = pushDependencies('morningCheckIn');
    await expect(enabled.configuration()).resolves.toMatchObject({ browserKeyUnavailable: true });
    await enabled.sendAndroid!(message);
    expect(mocks.fcm).toHaveBeenCalledExactlyOnceWith(message);
    vi.mocked(automaticPushConfiguration).mockResolvedValue({ enabled: false, publicKey: '' });
    await expect(pushDependencies('morningCheckIn').sendAndroid!(message)).rejects.toThrow('Android notifications unavailable.');
    expect(mocks.fcm).toHaveBeenCalledOnce();
  });

  it('passes the shortened Morning check-in expiry to Web Push and Windows', async () => {
    const pair = webpush.generateVAPIDKeys();
    vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value').mockReturnValue(JSON.stringify(pair));
    vi.mocked(automaticPushConfiguration).mockResolvedValue({ enabled: true, publicKey: pair.publicKey });
    const registration = { endpoint: 'https://example.notify.windows.com/synthetic' } as never;
    await pushDependencies('morningCheckIn').send(registration, 'payload', 5);
    expect(automaticPushConfiguration).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(webpush.sendNotification).toHaveBeenCalledWith(registration, 'payload', expect.objectContaining({
      TTL: 5, topic: 'qs-morning-check-in', headers: { 'X-WNS-Type': 'wns/raw', 'X-WNS-TTL': '5' },
    }));
  });
  it('continues other categories after a failure and preserves its safe error code', async () => {
    mocks.get.mockResolvedValueOnce({ docs: ['activitySync', 'activityDelivery', 'trainingSync'].map(name => ({ ref: { path: `users/owner/pushState/${name}` } })) });
    vi.mocked(sendDeliveryNotification).mockRejectedValue(Object.assign(new Error('private-canary'), { code: 14 }));
    await expect(run()).rejects.toThrow('Notification sweep failed.');
    expect(sendActivityNotification).toHaveBeenCalledOnce(); expect(sendTrainingNotification).toHaveBeenCalledOnce();
    expect(mocks.log).toHaveBeenCalledWith('[ActivitySyncPush]', { telemetryVersion: 1, phase: 'sweep', outcome: 'failed', failureStage: 'account_processing', errorCode: 'unavailable' });
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('private-canary');
  });
  it.each(['due_query', 'backlog_probe'])('classifies a failed %s without exposing raw errors', async stage => {
    if (stage === 'backlog_probe') mocks.get.mockResolvedValueOnce({ docs: [{ ref: { path: 'users/owner/pushState/activitySync' } }] });
    mocks.get.mockRejectedValueOnce(Object.assign(new Error('private-canary'), { code: 4 }));
    await expect(run()).rejects.toThrow('Notification sweep failed.');
    expect(mocks.log).toHaveBeenCalledWith('[ActivitySyncPush]', { telemetryVersion: 1, phase: 'sweep', outcome: 'failed', failureStage: stage, errorCode: 'deadline-exceeded' });
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('private-canary');
  });
});
