import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

import { ServiceNames } from '@sports-alliance/sports-lib';
import webpush from 'web-push';
import { createHistoryRun } from '../connection-history/model';
import { SECRET_PARAMS } from '../secrets';
import { sendHistoryImportNotification } from './history';
import { buildHistoryNotificationPayload } from '../../../shared/history-import-notifications';
import { androidMessage } from './notification-devices';
import { sendHistoryCompletion } from './history-service';
import * as consent from './history-consent';

const mocks = vi.hoisted(() => ({ log: vi.fn() }));

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }));

vi.mock('firebase-functions/logger', () => ({ info: mocks.log, error: mocks.log }));

vi.mock('./history-service', async original => ({ ...(await original<object>()), sendHistoryCompletion: vi.fn() }));

vi.mock('web-push', async original => ({ default: { ...(await original<{ default: typeof webpush }>()).default, sendNotification: vi.fn().mockResolvedValue({}) } }));

function event() {
  const run = createHistoryRun('owner', ServiceNames.SuuntoApp, { requested: true, rangePreset: '30_days',
    runId: '00000000-0000-4000-8000-000000000003', providerUserId: 'account',
    tokenPath: 'tokens/owner/tokens/account', rootPath: 'tokens/owner', credentialGeneration: 'credential' }, 'connection', Date.now());

  Object.assign(run, { rangePreset: 'custom', processed: true,
    notification: { installationId: '00000000-0000-4000-8000-000000000001', generation: '00000000-0000-4000-8000-000000000002', origin: 'https://quantified-self.io', categoryRevision: 0 } });
  run.steps = run.steps.filter(step => step.id === 'activities');
  Object.assign(run.steps[0], { done: true, status: 'processed' });

  return { params: { runId: run.id }, data: { before: { data: () => ({ ...run, processed: false }) }, after: { data: () => run } } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(consent, 'automaticPushConfiguration').mockResolvedValue({ enabled: false, publicKey: '' });
  vi.mocked(sendHistoryCompletion).mockResolvedValue();
});

afterEach(() => { vi.restoreAllMocks(); });

describe('history push event adapter', () => {
  it.each(['checkpoint', 'create', 'delete', 'already terminal', 'wrong id', 'Garmin'])('ignores %s without configuration or secret access', async kind => {
    const input = event(); const run = input.data.after.data();

    if (kind === 'checkpoint') run.processed = false;

    if (kind === 'create') input.data.before.data = () => undefined as never;

    if (kind === 'delete') input.data.after.data = () => undefined as never;

    if (kind === 'already terminal') input.data.before.data = () => run;

    if (kind === 'wrong id') input.params.runId = 'wrong';

    if (kind === 'Garmin') run.serviceName = ServiceNames.GarminAPI;
    const secret = vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value');
    await sendHistoryImportNotification.run(input as never);
    expect(sendHistoryCompletion).not.toHaveBeenCalled(); expect(consent.automaticPushConfiguration).not.toHaveBeenCalled(); expect(secret).not.toHaveBeenCalled();
  });
  it.each([
    { endpoint: 'https://web.push.apple.com/synthetic', extraOptions: {} },
    { endpoint: 'https://test.notify.windows.com/synthetic', extraOptions: { headers: { 'X-WNS-Type': 'wns/raw', 'X-WNS-TTL': '3600' } } },
  ])('uses bounded encrypted transport for $endpoint', async ({ endpoint, extraOptions }) => {
    const pair = webpush.generateVAPIDKeys();
    vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value').mockReturnValue(JSON.stringify(pair));
    vi.mocked(consent.automaticPushConfiguration).mockResolvedValue({ enabled: true, publicKey: pair.publicKey });
    const input = event(); await sendHistoryImportNotification.run(input as never);
    const [id, run, deps] = vi.mocked(sendHistoryCompletion).mock.calls[0];
    expect(id).toBe(input.params.runId); expect(run).toBe(input.data.after.data());
    await deps.configuration();
    expect(consent.automaticPushConfiguration).toHaveBeenCalledWith('web_push_history_import_enabled');

    const registration = { endpoint, schemaVersion: 1 as const, generation: '00000000-0000-4000-8000-000000000002',
      origin: 'https://quantified-self.io', vapidPublicKey: pair.publicKey, keys: { p256dh: pair.publicKey, auth: 'A'.repeat(22) } };

    await deps.send(registration, 'fixed-payload', 3600);
    expect(webpush.sendNotification).toHaveBeenCalledWith(registration, 'fixed-payload', {
      vapidDetails: { subject: 'mailto:support@quantified-self.io', ...pair }, TTL: 3600, timeout: 5000,
      urgency: 'low', topic: 'qs-history-import', ...extraOptions,
    });
    deps.outcome('accepted'); expect(mocks.log).toHaveBeenCalledWith('[HistoryImportPush]', { telemetryVersion: 1, phase: 'send', outcome: 'accepted' });
  });
  it('delivers an Android-only result without reading browser credentials or including private import data', async () => {
    const input = event();
    const run = input.data.after.data();
    delete run.notification;
    run.rangePreset = 'maximum';
    const secret = vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value');
    vi.mocked(consent.automaticPushConfiguration).mockResolvedValue({ enabled: true, publicKey: '' });

    // SAFETY: The trigger reads only the document snapshots and path parameters supplied by event().
    await sendHistoryImportNotification.run(input as never);
    const deps = vi.mocked(sendHistoryCompletion).mock.calls[0][2];
    await deps.configuration();
    expect(secret).not.toHaveBeenCalled();

    const payload = buildHistoryNotificationPayload('https://quantified-self.io', run.serviceName, 'issues');
    const message = androidMessage('history_import', 'installation', 'synthetic', { payload }, 3600);

    expect(message).toEqual({
      token: 'synthetic', notification: { title: 'Quantified Self', body: 'Your history import finished with issues. Open Connections to review the results.' },
      data: { kind: 'qs-android-category', installationId: 'installation', category: 'history_import', path: '/services?serviceName=Suunto%20app&tool=history' },
      android: { ttl: 3_600_000, priority: 'high', notification: { channelId: 'qs-history-import', tag: 'qs-history-import' } },
    });
  });
  it('does not read the signing key while disabled and isolates mismatched key pairs', async () => {
    const secret = vi.spyOn(SECRET_PARAMS.WEB_PUSH_VAPID_KEYPAIR, 'value');
    await sendHistoryImportNotification.run(event() as never);
    const deps = vi.mocked(sendHistoryCompletion).mock.calls[0][2];
    await expect(deps.configuration()).resolves.toEqual({ enabled: false, publicKey: '' }); expect(secret).not.toHaveBeenCalled();
    secret.mockReturnValue(JSON.stringify(webpush.generateVAPIDKeys()));
    vi.mocked(consent.automaticPushConfiguration).mockResolvedValue({ enabled: true, publicKey: 'different' });
    // SAFETY: event() supplies the same document change and run ID as the first trigger invocation.
    await sendHistoryImportNotification.run(event() as never);
    const retry = vi.mocked(sendHistoryCompletion).mock.calls[1][2];

    await expect(retry.configuration()).resolves.toMatchObject({ browserKeyUnavailable: true });
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });
  it('retries preparation errors without exposing private errors', async () => {
    vi.mocked(sendHistoryCompletion).mockRejectedValue(new Error('private-canary'));
    await expect(sendHistoryImportNotification.run(event() as never)).rejects.toThrow('History import notification preparation or bookkeeping failed.');
    expect(mocks.log).toHaveBeenCalledWith('[HistoryImportPush]', { telemetryVersion: 1, outcome: 'failed' });
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('private-canary');
  });
});
