import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { processWorkoutTask } from '../tasks/workout-processor';
import * as tokens from '../tokens';
import * as tasks from '../shared/cloud-tasks';
import { processConnectionHistoryRun, retryConnectionHistoryImport } from '../connection-history/tasks';
import { ACTIVITY_SCOPE, GoogleHealthClient, GoogleHealthError, LOCATION_SCOPE } from './client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

vi.unmock('firebase-admin');

vi.unmock('firebase-functions/v1');

import { EventImporterFIT, GarminAPIEventMetaData, ServiceNames } from '@sports-alliance/sports-lib';
import { syntheticProviderFit } from '../../test-utils/provider-summary-recording';
import { startManualActivityHistory } from '../connection-history/manual-activity';
import { CONNECTION_HISTORY_COLLECTION, type ConnectionHistoryRun } from '../connection-history/model';
import { historyExecution, withHistoryQueueExecution } from '../connection-history/execution';
import { assertIndependentProviderReservationCurrent, PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION, recoverIndependentProviderEventID, resolveProviderImportEventID, settleProviderImportDuplicateInTransaction, type ProviderImportEventIDRequest } from '../queue/provider-event-id';
import { authorizeIndependentRecording, authorizeProviderConflictToken } from '../queue/provider-conflict-capture';
import { getServiceTokenRootDocumentRef } from '../service-token-store';
import type { COROSAPIWorkoutQueueItemInterface, GoogleHealthWorkoutQueueItem, WahooAPIWorkoutQueueItemInterface } from '../queue/queue-item.interface';
import { QueueResult, updateToProcessed } from '../queue-utils';
import { claimCOROSEventWriteRevision, completeCOROSEventWriteRevision } from '../coros/queue-processing';
import { IndependentProviderRecordingError, ProviderImportDuplicateError, ProviderImportInProgressError } from '../shared/provider-import-duplicate';
import * as importMonitoring from '../queue/import-monitoring';
import { reparseEventFromOriginalFiles } from '../reparse/sports-lib-reparse.service';
import { EventWriter } from '../shared/event-writer';
import { cleanupEventFile } from '../events/cleanup';
import * as utils from '../utils';
import { generateEventID, setEvent } from '../utils';
import { WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME, WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME } from '../wahoo/constants';
import * as wahooFiles from '../wahoo/file-download';
import { processWahooWorkoutQueueItem } from '../wahoo/processor';
import * as wahooQueueStore from '../wahoo/queue-store';
import { GOOGLE_HEALTH_INGRESS, GOOGLE_HEALTH_TOKENS, GOOGLE_HEALTH_WORKOUT_QUEUE } from './constants';
import { GoogleHealthAuthAdapter, googleHealthAccountKey } from './auth/adapter';
import { admitGoogleChanges, discoverGoogleChanges } from './discovery';
import { importGoogleHealthPage } from './history';
import { googleImportIdentity } from './live';
import { processGoogleHealthWorkout } from './processor';
import { receiveGoogleWebhook } from './webhook-request';
import * as webhookSignature from './webhook-signature';

const mock = {
  get db() { return admin.firestore(); },
  dispatch: vi.fn(), list: vi.fn(), export: vi.fn(), save: vi.fn(), copy: vi.fn(), delete: vi.fn(), download: vi.fn(),
  streamOriginal: vi.fn(), deleteOriginal: vi.fn(), listFiles: vi.fn(),
};

const start = '2026-03-01T10:00:00Z';

const track = `<Track><Trackpoint><Time>${start}</Time><HeartRateBpm><Value>124</Value></HeartRateBpm></Trackpoint>
  <Trackpoint><Time>2026-03-01T10:01:00Z</Time><HeartRateBpm><Value>128</Value></HeartRateBpm></Trackpoint></Track>`;

function tcx(data = '') {
  return Buffer.from(`<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
    <Activities><Activity Sport="Running"><Id>${start}</Id><Lap StartTime="${start}">
    <TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>100</DistanceMeters><Calories>7</Calories>
    <Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>${data}
    </Lap></Activity></Activities></TrainingCenterDatabase>`);
}

const laplessTcx = () => Buffer.from(tcx().toString().replace(/<Lap[\s\S]+?<\/Lap>/, '<Notes>Strength</Notes>'));

const cyclingEnd = '2026-03-01T11:00:00Z';

function cyclingTcx(distance: number, withSamples = true) {
  return Buffer.from(tcx(withSamples ? track.replace('2026-03-01T10:01:00Z', cyclingEnd) : '').toString()
    .replace('Sport="Running"', 'Sport="Biking"')
    .replace('<TotalTimeSeconds>60', '<TotalTimeSeconds>3600')
    .replace('<DistanceMeters>100', `<DistanceMeters>${distance}`));
}

function listGravelWorkout() {
  mock.list.mockResolvedValue({ points: [{ id: '013', dataSource: { platform: 'HEALTH_KIT' },
    exercise: { exerciseType: 'GRAVEL_BIKING', interval: { startTime: start, endTime: cyclingEnd } } }] });
}

const service = ServiceNames.GoogleHealthAPI;
const key = googleHealthAccountKey('health-user');

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('Google Health history and worker transactions', () => {
  if (process.env.FIRESTORE_EMULATOR_HOST && !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST)) {
    throw new Error('Loopback emulator required');
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    mock.streamOriginal.mockReset();
    admin.initializeApp({ projectId: 'demo-google-history-' + randomUUID().slice(0, 7), storageBucket: 'demo.invalid' });

    vi.spyOn(tasks, 'getCloudTaskQueueDepthForQueue').mockResolvedValue(0);
    vi.spyOn(tasks, 'getCloudTaskQueueDepth').mockResolvedValue(0);
    vi.spyOn(tasks, 'enqueueWorkoutTask').mockImplementation(mock.dispatch.mockResolvedValue(true));
    vi.spyOn(GoogleHealthClient.prototype, 'listExercises').mockImplementation(mock.list);
    vi.spyOn(GoogleHealthClient.prototype, 'exportTcx').mockImplementation(mock.export);
    vi.spyOn(tokens, 'getTokenData').mockResolvedValue({
      serviceName: service, tokenType: 'Bearer', accessToken: 'test', refreshToken: 'test', expiresAt: Date.now() + 3600000,
      healthUserId: 'health-user', googleHealthAccountKey: key, scope: ACTIVITY_SCOPE + ' ' + LOCATION_SCOPE,
      dateCreated: 0, dateRefreshed: 0, id: key,
    });
    const auth = admin.auth();
    vi.spyOn(auth, 'getUser').mockImplementation(vi.fn().mockResolvedValue({ customClaims: { stripeRole: 'pro' } }));
    const storage = admin.storage();
    vi.spyOn(storage, 'bucket').mockImplementation(vi.fn().mockReturnValue({
      name: 'demo', getFiles: mock.listFiles.mockResolvedValue([[]]),
      file: (path: string) => ({ path, save: mock.save, copy: mock.copy, delete: path.startsWith('event-write-staging/')
        ? mock.delete : (options: { ifGenerationMatch: string }) => mock.deleteOriginal(path, options), download: mock.download,
        createReadStream: (range: { start: number; end: number }) => mock.streamOriginal(path, range),
        getMetadata: async () => [{ generation: '1', timeCreated: start }] }),
    }));
    // Match the Functions bootstrap for optional Sports Lib creator fields.
    mock.db.settings({ ignoreUndefinedProperties: true });
    const batch = mock.db.batch();
    batch.set(mock.db.doc('users/owner'), { uid: 'owner' });
    batch.set(mock.db.doc('users/owner/meta/' + service), { connectionState: 'connected', connectionStateGeneration: 'active' });
    batch.set(mock.db.doc(GOOGLE_HEALTH_TOKENS + '/owner'), { activeOAuthCredentialGeneration: 'current' });
    batch.set(mock.db.doc(GOOGLE_HEALTH_TOKENS + '/owner/tokens/' + key), {
      tokenCredentialGeneration: 'current', googleHealthAccountKey: key, serviceName: service, healthUserId: 'health-user',
    });
    await batch.commit();
    mock.list.mockResolvedValue({ points: [{ id: '013', dataSource: { platform: 'HEALTH_KIT', applicationId: 'private' },
      exercise: { exerciseType: 'RUNNING', exerciseMetadata: { hasGps: false },
        interval: { startTime: start, endTime: '2026-03-01T10:01:00Z' } } }] });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await admin.app().delete();
  });

  async function discover() {
    const admitted = await startManualActivityHistory('owner', service, new Date('2026-03-01'), new Date('2026-03-02'));
    // SAFETY: this test reads the exact server run written by startManualActivityHistory above.
    const run = (await mock.db.doc(CONNECTION_HISTORY_COLLECTION + '/' + admitted.runId).get()).data() as ConnectionHistoryRun;
    expect(run.steps.map(step => step.id)).toEqual(['activities']);
    expect(JSON.stringify((await mock.db.doc('users/owner/meta/' + service).get()).data())).not.toContain(key);
    const paths: string[] = [];
    const execution = historyExecution(run, paths);
    await importGoogleHealthPage(run, run.steps[0], execution);
    const ref = mock.db.doc(paths[0]);
    // SAFETY: only importGoogleHealthPage wrote to this new, isolated emulator collection.
    const item = (await ref.get()).data() as GoogleHealthWorkoutQueueItem;
    expect(ref.parent.id).toBe(GOOGLE_HEALTH_WORKOUT_QUEUE);
    expect(item).toMatchObject({ sourcePlatform: 'HEALTH_KIT', workoutID: '013' });
    expect(JSON.stringify(item)).not.toContain('private');
    await importGoogleHealthPage(run, run.steps[0], execution);
    expect((await ref.get()).data()?.queueRevision).toEqual(item.queueRevision);
    expect(mock.dispatch).toHaveBeenCalledWith(service, ref.id, item.dateCreated, expect.any(Number),
      expect.objectContaining({ queueRevision: item.queueRevision }));
    expect(item.dispatchedToCloudTask).toEqual(expect.any(Number));

    return { ...item, ref };
  }

  const work = (item: GoogleHealthWorkoutQueueItem) => withHistoryQueueExecution(item, () => processGoogleHealthWorkout(item));

  async function queueWahooWorkout(bytes: Buffer) {
    vi.spyOn(wahooFiles, 'downloadWahooFITFile').mockResolvedValue(bytes);
    const ref = mock.db.collection(WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME).doc('wahoo-queue');

    const data: Omit<WahooAPIWorkoutQueueItemInterface, 'ref'> = {
      id: ref.id, firebaseUserID: 'owner', wahooUserID: 'wahoo-account', workoutID: 'wahoo-workout',
      workoutSummaryID: 'wahoo-summary', summaryUpdatedAt: cyclingEnd, FITFileURI: 'https://example.invalid/synthetic.fit',
      starts: start, dateCreated: Date.now(), processed: false, retryCount: 0, dispatchedToCloudTask: null,
    };

    await mock.db.doc(`users/owner/meta/${ServiceNames.WahooAPI}`).set({
      providerUserId: data.wahooUserID, connectionState: 'connected', connectionStateGeneration: 'active',
    });
    await mock.db.doc(`${WAHOO_API_ACCESS_TOKENS_COLLECTION_NAME}/owner/tokens/${data.wahooUserID}`).set({
      wahooUserID: data.wahooUserID, serviceName: ServiceNames.WahooAPI,
    });
    await ref.set(data);

    return { ...data, ref };
  }

  const window = { start: '2026-03-01T10:00:00', end: '2026-03-01T10:01:00' };
  const ingress = () => mock.db.collection(GOOGLE_HEALTH_TOKENS + '/owner/' + GOOGLE_HEALTH_INGRESS);

  async function notify() {

    await admitGoogleChanges('health-user', { windows: [window], removed: [] });
    const row = (await ingress().get()).docs[0];
    expect(JSON.stringify(row.data())).not.toContain('health-user');

    return row.ref;
  }

  async function liveRow() {
    const row = (await mock.db.collection(GOOGLE_HEALTH_WORKOUT_QUEUE).get()).docs[0];
    // SAFETY: this isolated collection is written only through the Google workout admission helpers.

    return { ...row.data(), ref: row.ref } as GoogleHealthWorkoutQueueItem;
  }

  async function mockRealRefresh() {
    const token = mock.db.doc(`${GOOGLE_HEALTH_TOKENS}/owner/tokens/${key}`);
    await token.set({ accessToken: 'test-access', refreshToken: 'test-refresh', tokenType: 'Bearer',
      expiresAt: Date.now() + 3600000, dateCreated: Date.now(), dateRefreshed: Date.now(),
      scope: ACTIVITY_SCOPE + ' ' + LOCATION_SCOPE }, { merge: true });
    vi.mocked(tokens.getTokenData).mockRestore();
    const { AuthorizationCode } = await vi.importActual<typeof import('simple-oauth2')>('simple-oauth2');
    const client = new AuthorizationCode({ client: { id: 'test', secret: 'test' }, auth: { tokenHost: 'https://example.invalid' } });
    const createToken = client.createToken.bind(client);
    const refresh = vi.fn();
    vi.spyOn(client, 'createToken').mockImplementation(input => {
      const credential = createToken(input);
      vi.spyOn(credential, 'refresh').mockImplementation(refresh);

      return credential;
    });
    vi.spyOn(GoogleHealthAuthAdapter.prototype, 'getOAuth2Client').mockReturnValue(client);
    const deauthorize = vi.spyOn(GoogleHealthAuthAdapter.prototype, 'deauthorize').mockResolvedValue();

    return { token, refresh, deauthorize, createToken };
  }

  it('detects an invalid Google grant during exercise discovery and preserves an imported workout', async () => {
    const reconcile = vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await discoverGoogleChanges(await notify());
    const item = await liveRow();
    mock.export.mockResolvedValue(tcx(track));
    expect(await work(item)).toBe(QueueResult.Processed);
    const event = (await mock.db.collection('users/owner/events').get()).docs[0];
    const activities = await mock.db.collection('users/owner/activities').get();
    await event.ref.update({ name: 'retained workout' });
    const identity = googleImportIdentity('owner', item.ref.id);
    expect((await identity.get()).get('eventID')).toBe(event.id);
    await discoverGoogleChanges(await notify());
    const pending = await liveRow();
    expect(pending.queueRevision).not.toBe(item.queueRevision);
    expect(pending.processed).toBe(false);
    reconcile.mockClear();
    mock.list.mockClear();
    mock.export.mockClear();
    reconcile.mockRejectedValueOnce(new GoogleHealthError('expired'));
    const { token, refresh, deauthorize } = await mockRealRefresh();
    refresh.mockRejectedValue(Object.assign(new Error('invalid_grant'), { statusCode: 400 }));
    const job = await notify();
    expect(refresh).not.toHaveBeenCalled();
    await discoverGoogleChanges(job);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect((await token.get()).exists).toBe(false);
    expect((await mock.db.doc(`${GOOGLE_HEALTH_TOKENS}/owner`).get()).get('activeOAuthCredentialGeneration')).toBeUndefined();
    expect((await identity.get()).get('eventID')).toBe(event.id);
    expect((await mock.db.doc('users/owner/meta/' + service).get()).get('connectionState')).toBe('reconnect_required');
    expect((await event.ref.get()).data()).toMatchObject({ name: 'retained workout', privateWorkout: true, privacy: 'private' });
    expect((await mock.db.collection('users/owner/activities').get()).docs.map(doc => doc.id)).toEqual(activities.docs.map(doc => doc.id));
    expect(mock.deleteOriginal).not.toHaveBeenCalled();
    expect(deauthorize).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(mock.list).not.toHaveBeenCalled();
    await work(pending);
    expect((await pending.ref.get()).get('skippedReason')).toBe('google_live_superseded');
    expect(mock.export).not.toHaveBeenCalled();
    expect((await ingress().get()).empty).toBe(true);
    await admitGoogleChanges('health-user', { windows: [window], removed: [] });
    expect((await ingress().get()).empty).toBe(true);
  }, 30000);

  it('retries exercise discovery through a client authentication failure without invalidating the user grant', async () => {
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises')
      .mockRejectedValueOnce(new GoogleHealthError('expired'))
      .mockRejectedValueOnce(new GoogleHealthError('expired'))
      .mockResolvedValue({ points: [], nextPageToken: '' });
    const { token, refresh, createToken, deauthorize } = await mockRealRefresh();
    refresh.mockRejectedValueOnce(Object.assign(new Error('invalid_client'), { statusCode: 401 }))
      .mockResolvedValueOnce(createToken({ access_token: 'fresh-access', refresh_token: 'fresh-refresh',
        expires_in: 3600, scope: ACTIVITY_SCOPE + ' ' + LOCATION_SCOPE }));
    const job = await notify();
    expect(refresh).not.toHaveBeenCalled();
    await expect(discoverGoogleChanges(job)).rejects.toThrow('Retry');
    expect((await job.get()).get('attempts')).toBe(1);
    expect((await token.get()).exists).toBe(true);
    await discoverGoogleChanges(job);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(deauthorize).not.toHaveBeenCalled();
    expect((await job.get()).exists).toBe(false);
    expect((await token.get()).get('accessToken')).toBe('fresh-access');
    expect((await mock.db.doc('users/owner/meta/' + service).get()).get('connectionState')).toBe('connected');
    expect(mock.list).toHaveBeenCalledTimes(1);
  });

  it.each(['exercise discovery', 'generation-fenced refresh'] as const)(
    'preserves a replacement grant during %s if an earlier refresh returns invalid_grant after reconnect', async path => {
      const { token, refresh, deauthorize } = await mockRealRefresh();
      refresh.mockImplementationOnce(async () => {
        const batch = mock.db.batch();
        batch.update(token, { accessToken: 'replacement-access', refreshToken: 'replacement-refresh', tokenCredentialGeneration: 'replacement' });
        batch.update(mock.db.doc(`${GOOGLE_HEALTH_TOKENS}/owner`), { activeOAuthCredentialGeneration: 'replacement' });
        batch.update(mock.db.doc('users/owner/meta/' + service), { connectionStateGeneration: 'replacement' });
        await batch.commit();
        throw Object.assign(new Error('invalid_grant'), { statusCode: 400 });
      });

      if (path === 'exercise discovery') {
        vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockRejectedValueOnce(new GoogleHealthError('expired'));
        const job = await notify();
        await discoverGoogleChanges(job);
        expect((await job.get()).exists).toBe(false);
        expect(mock.list).not.toHaveBeenCalled();
      } else {
        const credential = await token.get();
        await expect(tokens.getTokenData(credential, service, true, {
          opaqueTelemetry: true, allowSupersededSnapshotRetry: false, expectedActiveOAuthCredentialGeneration: 'current',
        })).rejects.toMatchObject({ name: 'TokenRefreshSupersededError' });
      }

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(deauthorize).not.toHaveBeenCalled();
      expect((await token.get()).get('accessToken')).toBe('replacement-access');
      expect((await mock.db.doc('users/owner/meta/' + service).get()).get('connectionStateGeneration')).toBe('replacement');
    }, 30000);

  it('uses the ordinary revisioned worker and private writer without starting a history run', async () => {
    const reconcile = vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    const change = await notify();
    expect(mock.list).not.toHaveBeenCalled();
    await discoverGoogleChanges(change);
    expect(reconcile).toHaveBeenCalledWith('health-user', window.start, window.end, undefined);
    expect(mock.list).toHaveBeenCalledWith('health-user', window.start, window.end, undefined);
    const item = await liveRow();
    expect(item.connectionHistoryRunId).toBeUndefined();
    expect(item).toMatchObject({ workoutID: '013', sourcePlatform: 'HEALTH_KIT', exerciseType: 'RUNNING',
      dispatchedToCloudTask: expect.any(Number) });
    await discoverGoogleChanges(change);
    expect(mock.dispatch).toHaveBeenCalledTimes(1);
    mock.export.mockResolvedValue(tcx(track));
    expect(await work(item)).toBe(QueueResult.Processed);
    const events = await mock.db.collection('users/owner/events').get();
    expect(events.size).toBe(1);
    expect((await events.docs[0].ref.collection('metaData').doc(service).get()).data()?.serviceWorkoutID).toBe('013');
    expect((await mock.db.collection(CONNECTION_HISTORY_COLLECTION).get()).empty).toBe(true);
    expect((await mock.db.doc('users/owner/meta/' + service).get()).data()?.didLastHistoryImport).toBeUndefined();
    await events.docs[0].ref.delete();
    await item.ref.delete();
    await discoverGoogleChanges(await notify());
    expect((await mock.db.collection(GOOGLE_HEALTH_WORKOUT_QUEUE).get()).empty).toBe(true);
  }, 30000);

  it('imports a workout from a fractional notification and deduplicates replay through the shared queue', async () => {

    vi.spyOn(webhookSignature, 'verifyGoogleSignature').mockResolvedValue(true);

    const points = [{ id: '013', dataSource: { platform: 'HEALTH_KIT' }, exercise: { exerciseType: 'RUNNING',
      interval: { startTime: '2026-03-01T10:00:00.123Z', endTime: '2026-03-01T10:01:00.456Z' } } }];

    const reconcile = vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points, nextPageToken: '' });
    mock.list.mockResolvedValue({ points, nextPageToken: '' });
    const subscription = 'auto-123-qs-WEBHOOK_DATA_TYPE_EXERCISE';

    const rawBody = Buffer.from(JSON.stringify([{ data: { version: '1', clientProvidedSubscriptionName: subscription,
      healthUserId: 'health-user', dataType: 'exercise', operation: 'UPSERT', intervals: [{
        civilIso8601TimeInterval: { startTime: '2026-03-01T10:00:00.123', endTime: '2026-03-01T10:01:00.456' },
      }] } }]));

    const notifyFractional = () => receiveGoogleWebhook({ method: 'POST', rawBody, authorization: 'test-only', signature: 'test-only' },
      () => ({ authorization: 'test-only', subscription }), admitGoogleChanges);

    expect(await notifyFractional()).toBe(204);
    const expectedWindow = { start: window.start, end: '2026-03-01T10:01:01' };
    const first = (await ingress().get()).docs[0];
    expect(first.get('window')).toEqual(expectedWindow);
    await discoverGoogleChanges(first.ref);
    expect(reconcile).toHaveBeenCalledWith('health-user', expectedWindow.start, expectedWindow.end, undefined);
    expect(mock.list).toHaveBeenCalledWith('health-user', expectedWindow.start, expectedWindow.end, undefined);
    const item = await liveRow();
    expect(item.workoutID).toBe('013');

    expect(await notifyFractional()).toBe(204);
    const replay = (await ingress().get()).docs[0];
    await discoverGoogleChanges(replay.ref);
    expect((await liveRow()).queueRevision).toBe(item.queueRevision);
    expect((await mock.db.collection(GOOGLE_HEALTH_WORKOUT_QUEUE).get()).size).toBe(1);
    expect(mock.dispatch).toHaveBeenCalledTimes(1);

    mock.export.mockResolvedValue(tcx(track));
    expect(await work(item)).toBe(QueueResult.Processed);
    const events = await mock.db.collection('users/owner/events').get();
    expect(events.size).toBe(1);
    expect((await events.docs[0].ref.collection('metaData').doc(service).get()).get('serviceWorkoutID')).toBe('013');
    expect((await mock.db.collection(CONNECTION_HISTORY_COLLECTION).get()).empty).toBe(true);
  }, 30000);

  it('imports a workout from a split fractional interval without an incomplete signal for its empty tail', async () => {

    vi.spyOn(webhookSignature, 'verifyGoogleSignature').mockResolvedValue(true);
    const failure = vi.spyOn(importMonitoring, 'recordGoogleDiscoveryFailure');
    const boundary = '2026-03-31T10:00:00';
    const tailEnd = '2026-03-31T10:00:01';

    const points = [{ id: '013', exercise: { exerciseType: 'RUNNING',
      interval: { startTime: '2026-03-01T10:00:00.123Z', endTime: '2026-03-01T10:01:00Z' } } }];

    const response = (_owner: string, from: string) => Promise.resolve({ points: from === window.start ? points : [], nextPageToken: '' });
    const reconcile = vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockImplementation(response);
    mock.list.mockImplementation(response);
    const subscription = 'auto-123-qs-WEBHOOK_DATA_TYPE_EXERCISE';

    const rawBody = Buffer.from(JSON.stringify([{ data: { version: '1', clientProvidedSubscriptionName: subscription,
      healthUserId: 'health-user', dataType: 'exercise', operation: 'UPSERT', intervals: [{
        civilIso8601TimeInterval: { startTime: window.start + '.123', endTime: boundary + '.123' },
      }] } }]));

    expect(await receiveGoogleWebhook({ method: 'POST', rawBody, authorization: 'test-only', signature: 'test-only' },
      () => ({ authorization: 'test-only', subscription }), admitGoogleChanges)).toBe(204);
    const jobs = await ingress().get();

    for (const job of jobs.docs) await discoverGoogleChanges(job.ref);

    expect(jobs.size).toBe(1);
    expect((await ingress().get()).empty).toBe(true);
    expect(failure).not.toHaveBeenCalled();

    for (const method of [reconcile, mock.list]) {
      expect(method).toHaveBeenCalledTimes(2);
      expect(method).toHaveBeenCalledWith('health-user', window.start, boundary, undefined);
      expect(method).toHaveBeenCalledWith('health-user', boundary, tailEnd, undefined);
    }

    mock.export.mockResolvedValue(tcx(track));
    expect(await work(await liveRow())).toBe(QueueResult.Processed);
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    expect(mock.dispatch).toHaveBeenCalledTimes(1);
  }, 30000);

  it.each([false, true])('retries a genuinely incomplete split interval (populated first window: %s)', async populated => {

    const failure = vi.spyOn(importMonitoring, 'recordGoogleDiscoveryFailure');
    const boundary = '2026-03-31T10:00:00';
    const tailEnd = '2026-03-31T10:00:01';
    const first = { id: '013', exercise: { interval: { startTime: start, endTime: '2026-03-01T10:01:00Z' } } };
    const tail = { id: '014', exercise: { interval: { startTime: boundary + '.123Z', endTime: '2026-03-31T10:01:00Z' } } };

    const reconcile = (_owner: string, from: string) => Promise.resolve({
      points: from === window.start ? [first] : [tail], nextPageToken: '',
    });

    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockImplementation(populated ? reconcile
      : async () => ({ points: [], nextPageToken: '' }));
    mock.list.mockImplementation(async (_owner: string, from: string) => ({
      points: populated && from === window.start ? [first] : [], nextPageToken: '',
    }));
    await admitGoogleChanges('health-user', { windows: [{ start: window.start, end: boundary, tailEnd }], removed: [] });
    const job = (await ingress().get()).docs[0].ref;
    await expect(discoverGoogleChanges(job)).rejects.toThrow('Retry');
    expect((await job.get()).get('attempts')).toBe(1);
    expect(mock.dispatch).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();

    mock.list.mockImplementation(reconcile);
    await discoverGoogleChanges(job);
    expect((await job.get()).exists).toBe(false);
    const rows = await mock.db.collection(GOOGLE_HEALTH_WORKOUT_QUEUE).get();
    expect(rows.docs.map(row => row.get('workoutID')).sort()).toEqual(['013', '014']);
    expect(failure).not.toHaveBeenCalled();
  }, 30000);

  it('does not requeue an open live job or let a stale worker write a newer revision', async () => {
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await notify();
    await admitGoogleChanges('health-user', { windows: [window], removed: [] });
    const notifications = await ingress().get();
    await Promise.all(notifications.docs.map(row => discoverGoogleChanges(row.ref)));
    const original = await liveRow();
    await discoverGoogleChanges(await notify());
    expect((await liveRow()).queueRevision).toBe(original.queueRevision);
    expect(mock.dispatch).toHaveBeenCalledTimes(1);
    await mock.db.doc('users/owner/meta/' + service).update({ connectionStateGeneration: 'next' });
    await discoverGoogleChanges(await notify());
    const next = await liveRow();
    expect(next.queueRevision).not.toBe(original.queueRevision);
    await work(original);
    expect(mock.export).not.toHaveBeenCalled();
    expect((await next.ref.get()).data()).toMatchObject({ processed: false, queueRevision: next.queueRevision });
  }, 30000);

  it('applies a newer sport and GPS correction even when the dispatched worker read the old row', async () => {
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await discoverGoogleChanges(await notify());
    const original = await liveRow();
    mock.list.mockResolvedValue({ points: [{ id: '013', exercise: { exerciseType: 'WALKING', exerciseMetadata: { hasGps: true },
      interval: { startTime: start, endTime: '2026-03-01T10:01:00Z' } } }] });
    await discoverGoogleChanges(await notify());
    expect(await liveRow()).toMatchObject({ queueRevision: original.queueRevision, exerciseType: 'WALKING', hasGps: true,
      sourcePlatform: 'HEALTH_KIT' });
    expect(mock.dispatch).toHaveBeenCalledTimes(1);
    mock.export.mockResolvedValue(tcx(track));
    expect(await work(original)).toBe(QueueResult.Processed);
    expect(mock.export).toHaveBeenCalledWith('013', false);
    const saved = (await mock.db.collection('users/owner/events').get()).docs[0];
    expect((await saved.ref.collection('metaData').doc(service).get()).get('exerciseType')).toBe('WALKING');
  }, 30000);

  it('waits for an active export lease before applying a correction and preserves its retry budget', async () => {
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await discoverGoogleChanges(await notify());
    const item = await liveRow();
    await item.ref.update({ processingOwner: 'worker', processingRevision: item.queueRevision,
      processingLeaseExpiresAt: Date.now() + 60000, retryCount: 1, totalRetryCount: 2 });
    mock.list.mockResolvedValue({ points: [
      { id: '013', exercise: { exerciseType: 'GRAVEL_BIKING', interval: { startTime: start, endTime: cyclingEnd } } },
      { id: '014', exercise: { interval: { startTime: '2026-03-01T10:00:30Z', endTime: cyclingEnd } } },
    ] });
    const change = await notify();
    await expect(discoverGoogleChanges(change)).rejects.toThrow('Retry');
    expect((await item.ref.get()).data()).toMatchObject({ exerciseType: 'RUNNING', processingOwner: 'worker' });
    expect(mock.dispatch).toHaveBeenCalledTimes(2);
    await item.ref.update({ processingLeaseExpiresAt: 0 });
    await discoverGoogleChanges(change);
    expect((await item.ref.get()).data()).toMatchObject({ queueRevision: item.queueRevision, exerciseType: 'GRAVEL_BIKING',
      hasGps: false, retryCount: 1, totalRetryCount: 2 });
    expect(mock.dispatch).toHaveBeenCalledTimes(2);
    expect((await change.get()).exists).toBe(false);
  });

  it('supersedes a pending live job after credential replacement on the same connection', async () => {
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await discoverGoogleChanges(await notify());
    const first = await liveRow();
    const root = mock.db.doc(GOOGLE_HEALTH_TOKENS + '/owner');
    await root.update({ activeOAuthCredentialGeneration: 'next' });
    await root.collection('tokens').doc(key).update({ tokenCredentialGeneration: 'next' });
    await discoverGoogleChanges(await notify());
    const next = await liveRow();
    expect(next.queueRevision).not.toBe(first.queueRevision);
    expect(next.liveConnection?.credentialGeneration).toBe('next');
    await work(first);
    expect(mock.export).not.toHaveBeenCalled();
    expect((await next.ref.get()).get('processed')).toBe(false);
  });

  it('rejects a moved exercise before reserving another start time', async () => {
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await discoverGoogleChanges(await notify());
    const item = await liveRow();
    await googleImportIdentity('owner', item.ref.id).set({ eventID: 'retained' });
    await mock.db.doc('users/owner/events/retained').set({ name: 'Retained' });
    mock.export.mockResolvedValue(tcx(track));
    await work(item);
    const reservations = mock.db.collection('users/owner/' + PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION);
    expect((await reservations.get()).empty).toBe(true);
    expect(mock.save).not.toHaveBeenCalled();
  });

  it('keeps in-flight history work and ignores a notification for an earlier connection', async () => {
    const item = await discover();
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await discoverGoogleChanges(await notify());
    expect((await liveRow()).queueRevision).toBe(item.queueRevision);
    const change = await notify();
    await mock.db.doc('users/owner/meta/' + service).update({ connectionStateGeneration: 'replacement' });
    mock.list.mockClear();
    await discoverGoogleChanges(change);
    expect(mock.list).not.toHaveBeenCalled();
  });

  it('blocks stale tasks after an identified deletion, even when the list still returns that ID', async () => {
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await discoverGoogleChanges(await notify());
    const item = await liveRow();
    await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });
    await work(item);
    expect(mock.export).not.toHaveBeenCalled();
    expect((await item.ref.get()).data()?.resultStatus).toBe('skipped');

    for (const job of (await ingress().get()).docs) await discoverGoogleChanges(job.ref);
    await discoverGoogleChanges(await notify());
    expect(mock.dispatch).toHaveBeenCalledTimes(1);
  });

  async function importAndRequestRemoval() {
    const item = await discover();
    mock.export.mockResolvedValue(tcx(track));
    expect(await work(item)).toBe(QueueResult.Processed);
    const event = (await mock.db.collection('users/owner/events').get()).docs[0];
    await item.ref.delete();

    await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });
    const jobs = await ingress().get();
    expect(jobs.size).toBe(1);
    expect(jobs.docs[0].data()).not.toHaveProperty('workoutID');
    expect((await event.ref.get()).exists).toBe(true);
    mock.list.mockClear();
    mock.export.mockClear();

    return { event, change: jobs.docs[0].ref, item };
  }

  it('removes only the linked private Google workout and runs the normal event cleanup after queue expiry', async () => {
    const { event, change } = await importAndRequestRemoval();
    const other = mock.db.doc('users/other/events/' + event.id);
    await other.set(event.data());
    const activity = (await mock.db.collection('users/owner/activities').get()).docs[0].ref;
    const metadata = event.ref.collection('metaData');
    await event.ref.collection('workoutReflections').doc('note').set({ text: 'Example' });
    await discoverGoogleChanges(change);
    expect((await event.ref.get()).exists).toBe(false);
    expect((await other.get()).exists).toBe(true);
    expect((await change.get()).exists).toBe(false);
    expect((await mock.db.collection('users/owner/' + PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION).get()).empty).toBe(true);

    // A previous recording with this deterministic event ID can still have an independent FIT.
    const ordinary = 'users/owner/events/' + event.id + '/';
    mock.listFiles.mockImplementation(async ({ prefix }: { prefix: string }) => [[
      { name: ordinary + 'original.fit', metadata: { generation: '7', timeCreated: start } },
    ].filter(file => file.name.startsWith(prefix))]);

    // The isolated Firestore emulator does not dispatch deployed triggers.
    // SAFETY: supply the actual before-snapshot and deletion path to the Gen 2 handler.
    await cleanupEventFile.run({ data: event, params: { userId: 'owner', eventId: event.id },
      time: new Date().toISOString() } as Parameters<typeof cleanupEventFile.run>[0]);
    expect((await activity.get()).exists).toBe(false);
    expect((await metadata.get()).empty).toBe(true);
    expect((await event.ref.collection('workoutReflections').get()).empty).toBe(true);
    expect(mock.listFiles).not.toHaveBeenCalledWith({ prefix: ordinary });
    expect(mock.deleteOriginal).toHaveBeenCalledExactlyOnceWith(event.get('originalFile.path'),
      { ignoreNotFound: true, ifGenerationMatch: '1' });
    await discoverGoogleChanges(change);
    await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });

    for (const job of (await ingress().get()).docs) await discoverGoogleChanges(job.ref);
    expect(mock.list).not.toHaveBeenCalled();
    expect(mock.export).not.toHaveBeenCalled();
    expect(mock.deleteOriginal).toHaveBeenCalledTimes(1);
  }, 30000);

  it.each(['account', 'exercise', 'other provider', 'extra file', 'foreign source', 'reservation',
    'recreated', 'reconnect', 'tombstone'] as const)(
    'preserves a workout when deletion evidence is stale or ambiguous due to %s', async reason => {
      const { event, change } = await importAndRequestRemoval();
      const metadata = event.ref.collection('metaData');

      if (reason === 'account') await metadata.doc(service).update({ serviceUserID: 'other' });

      if (reason === 'exercise') await metadata.doc(service).update({ serviceWorkoutID: '014' });

      if (reason === 'other provider') await metadata.doc(ServiceNames.GarminAPI).set({ serviceName: ServiceNames.GarminAPI });

      if (reason === 'extra file') await event.ref.update({ originalFiles: [event.get('originalFile'), { path: 'other.fit' }] });

      if (reason === 'foreign source') {
        const source = { ...event.get('originalFile'), path: event.get('originalFile.path').replace('/owner/', '/other/') };
        await event.ref.update({ originalFile: source, originalFiles: [source] });
      }

      if (reason === 'reservation') {
        const reservations = mock.db.collection('users/owner/' + PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION);
        await (await reservations.get()).docs[0].ref.update({ 'providerIdentities.other': { eventID: 'unrelated' } });
      }

      if (reason === 'recreated') {
        await event.ref.delete();
        await event.ref.create(event.data());
      }

      if (reason === 'reconnect') await mock.db.doc('users/owner/meta/' + service).update({ connectionStateGeneration: 'next' });

      if (reason === 'tombstone') await mock.db.doc('userDeletionTombstones/owner').set({ deleting: true });
      const before = await event.ref.get();
      await discoverGoogleChanges(change);
      expect((await event.ref.get()).isEqual(before)).toBe(true);
      expect(mock.deleteOriginal).not.toHaveBeenCalled();
      expect(mock.export).not.toHaveBeenCalled();
    }, 30000);

  it('never infers an event from its date or provider metadata when the private link is absent', async () => {
    const item = await discover();
    mock.export.mockResolvedValue(tcx(track));
    expect(await work(item)).toBe(QueueResult.Processed);
    const event = (await mock.db.collection('users/owner/events').get()).docs[0];
    await googleImportIdentity('owner', item.ref.id).delete();

    await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });
    const queued = await ingress().get();
    expect(queued.size).toBe(1);
    await discoverGoogleChanges(queued.docs[0].ref);
    expect((await event.ref.get()).isEqual(event)).toBe(true);
    expect(mock.deleteOriginal).not.toHaveBeenCalled();
  }, 30000);

  it('defers cleanup during promotion and rejects duplicate deliveries without another job', async () => {
    const { event, change, item } = await importAndRequestRemoval();
    await item.ref.set({ processingOwner: 'worker', processingRevision: item.queueRevision, processingLeaseExpiresAt: Date.now() + 60000 });
    await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });
    expect((await ingress().get()).size).toBe(1);

    // Contention can outlast all six normal discovery attempts.
    for (let delivery = 0; delivery < 7; delivery++) {
      await expect(discoverGoogleChanges(change)).rejects.toThrow('Retry');
    }

    expect((await change.get()).get('attempts')).toBe(0);
    expect((await event.ref.get()).exists).toBe(true);
    await item.ref.update({ processingLeaseExpiresAt: 0 });
    await discoverGoogleChanges(change);
    expect((await event.ref.get()).exists).toBe(false);
    expect((await googleImportIdentity('owner', item.ref.id).get()).data()).toEqual({ removedGeneration: 'active' });
  }, 30000);

  it('honors an admitted removal if Pro lapses while the verified account is still connected', async () => {
    const { change, event } = await importAndRequestRemoval();
    vi.mocked(admin.auth().getUser).mockImplementation(vi.fn().mockResolvedValue({ customClaims: { stripeRole: 'free' } }));
    await discoverGoogleChanges(change);
    expect((await event.ref.get()).exists).toBe(false);
    expect((await change.get()).exists).toBe(false);
    expect(mock.list).not.toHaveBeenCalled();
    expect(mock.export).not.toHaveBeenCalled();
  }, 30000);

  it('releases the exact reservation when a deletion races the first staged upload', async () => {
    const item = await discover();

    mock.export.mockResolvedValue(tcx(track));
    mock.save.mockImplementationOnce(async () => {
      await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });
    });
    await work(item);

    for (const job of (await ingress().get()).docs) await discoverGoogleChanges(job.ref);
    expect((await mock.db.collection('users/owner/events').get()).empty).toBe(true);
    expect((await mock.db.collection('users/owner/' + PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION).get()).empty).toBe(true);
    expect(mock.copy).not.toHaveBeenCalled();
    expect(mock.delete).toHaveBeenCalled();
    expect((await item.ref.get()).get('skippedReason')).toBe('google_removed');
  }, 30000);

  it('clears only Google bookkeeping if the owner removes the event before the removal worker runs', async () => {
    const { event, change, item } = await importAndRequestRemoval();
    await mock.db.recursiveDelete(event.ref);
    await discoverGoogleChanges(change);
    expect((await mock.db.collection('users/owner/' + PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION).get()).empty).toBe(true);
    expect((await googleImportIdentity('owner', item.ref.id).get()).data()).toEqual({ removedGeneration: 'active' });
    expect(mock.deleteOriginal).not.toHaveBeenCalled();
  }, 30000);

  it('stops a history export when a deletion arrives during the download', async () => {
    const item = await discover();

    mock.export.mockImplementationOnce(async () => {
      await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });

      return tcx(track);
    });
    await work(item);
    expect((await item.ref.get()).get('skippedReason')).toBe('google_removed');
    expect((await mock.db.collection('users/owner/events').get()).empty).toBe(true);
    expect(mock.save).not.toHaveBeenCalled();
  });

  it('fences a history job before export when its exercise has been deleted', async () => {
    const item = await discover();

    await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });
    await work(item);
    expect(mock.export).not.toHaveBeenCalled();
    expect((await item.ref.get()).get('skippedReason')).toBe('google_removed');
  });

  it('requires an unambiguous active account and Pro access before discovery', async () => {

    const admit = () => admitGoogleChanges('health-user', { windows: [window], removed: [] });
    const extra = mock.db.doc(GOOGLE_HEALTH_TOKENS + '/other/tokens/' + key);
    await extra.set({ serviceName: service, googleHealthAccountKey: key });
    await admit();
    expect((await ingress().get()).empty).toBe(true);
    await extra.delete();
    vi.mocked(admin.auth().getUser).mockImplementation(vi.fn().mockResolvedValue({ customClaims: { stripeRole: 'free' } }));
    await admit();
    expect((await ingress().get()).empty).toBe(true);
    expect(mock.list).not.toHaveBeenCalled();
  });

  it('pages both views and keeps every listed source within the civil window', async () => {
    const first = { id: '013', exercise: { interval: { startTime: start, endTime: '2026-03-01T10:01:00Z' } } };

    const second = { id: '014', dataSource: { platform: 'FITBIT' }, exercise: { interval: {
      startTime: '2026-03-01T09:00:00Z', endTime: '2026-03-01T09:01:00Z', startUtcOffset: '3600s',
    } } };

    const reconcile = vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises')
      .mockResolvedValueOnce({ points: [], nextPageToken: 'r' })
      .mockResolvedValueOnce({ points: [{ ...first, dataSource: undefined }], nextPageToken: '' });

    mock.list.mockResolvedValueOnce({ points: [first], nextPageToken: 'l' })
      .mockResolvedValueOnce({ points: [second, first, { ...second, id: '015', exercise: {
        interval: { startTime: '2026-03-01T10:01:00Z', endTime: '2026-03-01T10:02:00Z' },
      } }] });
    await discoverGoogleChanges(await notify());
    expect(reconcile).toHaveBeenLastCalledWith('health-user', window.start, window.end, 'r');
    expect(mock.list).toHaveBeenLastCalledWith('health-user', window.start, window.end, 'l');
    const rows = await mock.db.collection(GOOGLE_HEALTH_WORKOUT_QUEUE).get();
    expect(rows.docs.map(row => row.get('workoutID')).sort()).toEqual(['013', '014']);
    expect(mock.dispatch).toHaveBeenCalledTimes(2);
  });

  it('retries incomplete windows and rejects repeated cursors without partial admission', async () => {
    const change = await notify();
    const reconcile = vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    mock.list.mockResolvedValueOnce({ points: [] });
    await expect(discoverGoogleChanges(change)).rejects.toThrow('Retry');
    expect((await change.get()).get('attempts')).toBe(1);
    reconcile.mockResolvedValue({ points: [], nextPageToken: 'repeat' });
    await discoverGoogleChanges(change);
    expect((await change.get()).get('failed')).toBe(true);
    expect(mock.dispatch).not.toHaveBeenCalled();
  });

  it('discards a failed notification when the owner disconnects during discovery', async () => {
    const change = await notify();
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    mock.list.mockImplementationOnce(async () => {
      await mock.db.doc('users/owner/meta/' + service).update({ connectionState: 'disconnected' });
      throw new GoogleHealthError('unavailable');
    });
    await discoverGoogleChanges(change);
    expect((await change.get()).exists).toBe(false);
    expect(mock.dispatch).not.toHaveBeenCalled();
  });

  it('does not retry or recreate a window completed by a concurrent delivery', async () => {
    const change = await notify();
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    mock.list.mockImplementationOnce(async () => {
      await discoverGoogleChanges(change);
      throw new GoogleHealthError('unavailable');
    });
    await discoverGoogleChanges(change);
    expect((await change.get()).exists).toBe(false);
    expect(mock.dispatch).toHaveBeenCalledTimes(1);
  });

  it('retries late samples twice and saves a persistent timed summary without affecting history', async () => {
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await discoverGoogleChanges(await notify());
    mock.export.mockResolvedValue(tcx());
    expect(await work(await liveRow())).toBe(QueueResult.RetryIncremented);
    expect(await work(await liveRow())).toBe(QueueResult.RetryIncremented);
    expect(mock.save).not.toHaveBeenCalled();
    expect(await work(await liveRow())).toBe(QueueResult.Processed);
    const item = await liveRow();
    expect((await item.ref.get()).data()).toMatchObject({ processed: true, resultStatus: 'success' });
    const [saved] = (await mock.db.collection('users/owner/events').get()).docs;
    expect(saved.data()).toMatchObject({ privacy: 'private', privateWorkout: true });
    expect((await saved.ref.collection('metaData').doc(service).get()).get('samples')).toEqual({});
    expect(mock.save).toHaveBeenCalledExactlyOnceWith(tcx(), expect.anything());
    expect((await mock.db.collection(CONNECTION_HISTORY_COLLECTION).get()).empty).toBe(true);
  }, 30000);

  it('stops the live worker on a credential replacement during export', async () => {
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    const change = await notify();
    await discoverGoogleChanges(change);
    mock.export.mockImplementationOnce(async () => {
      await mock.db.doc(GOOGLE_HEALTH_TOKENS + '/owner').update({ activeOAuthCredentialGeneration: 'different' });

      return tcx(track);
    });
    await work(await liveRow());
    expect(mock.save).not.toHaveBeenCalled();
    expect((await mock.db.collection('users/owner/events').get()).empty).toBe(true);
  });

  it('charges only distinct scheduled workouts across overlapping pages and enforces the cooldown', async () => {
    const request = () => startManualActivityHistory('owner', service, new Date('2026-03-01'), new Date('2026-03-02'));
    const { runId } = await request();
    const ref = mock.db.doc(CONNECTION_HISTORY_COLLECTION + '/' + runId);
    const meta = mock.db.doc('users/owner/meta/' + service);
    const first = { id: '013', exercise: { interval: { startTime: start, endTime: '2026-03-01T10:01:00Z' } } };
    mock.list.mockResolvedValueOnce({ points: [first], nextPageToken: 'private-cursor' })
      .mockResolvedValueOnce({ points: [first, { ...first, id: '014' }] });
    await processConnectionHistoryRun(runId, '0');
    const initial = (await ref.get()).data();
    expect(initial?.steps[0]).toMatchObject({ pageToken: 'private-cursor', count: 1 });
    expect((await meta.get()).data()?.processedActivitiesFromLastHistoryImportCount).toBe(1);
    expect(JSON.stringify((await meta.get()).data())).not.toContain('private-cursor');
    await ref.update({ nextAttemptAt: 0 });
    await processConnectionHistoryRun(runId, '1');
    expect(mock.list).toHaveBeenLastCalledWith('health-user', '2026-03-01', '2026-03-03', 'private-cursor');
    expect((await ref.get()).data()?.steps[0].count).toBe(2);
    const rows = await mock.db.collection(GOOGLE_HEALTH_WORKOUT_QUEUE).get();
    expect(rows.size).toBe(2);

    expect(mock.dispatch).toHaveBeenCalledTimes(2);
    mock.export.mockResolvedValue(laplessTcx());

    for (const [serviceName, queueItemId, , , options] of mock.dispatch.mock.calls) {
      const data = { serviceName, queueItemId, queueRevision: options.queueRevision, dispatchRecoveryGeneration: 0 };
      // SAFETY: the handler reads only the Cloud Tasks data generated by the dispatcher above.
      await processWorkoutTask.run({ data } as Parameters<typeof processWorkoutTask.run>[0]);
    }

    for (const row of rows.docs) expect((await row.ref.get()).data()?.skippedReason).toBe('google_summary_only');
    await ref.update({ nextAttemptAt: 0 });
    await processConnectionHistoryRun(runId, '2');
    expect((await meta.get()).data()).toMatchObject({
      didLastHistoryImport: initial?.dateCreated, processedActivitiesFromLastHistoryImportCount: 2,
      lastHistoryImportStartDate: initial?.startMs, lastHistoryImportEndDate: initial?.endMs,
      connectionHistoryImport: { active: false, steps: [expect.objectContaining({ count: 2, message: expect.stringContaining('Skipped 2') })] },
    });
    await expect(request()).rejects.toMatchObject({ code: 'permission-denied' });
  }, 30000);

  it('retains one private recorded workout through page and worker replay', async () => {
    const item = await discover();
    mock.export.mockResolvedValue(tcx(track));
    expect(await work(item)).toBe(QueueResult.Processed);
    expect(await work(item)).toBe(QueueResult.Processed);
    expect(mock.export).toHaveBeenCalledExactlyOnceWith('013', true);
    expect(mock.save).toHaveBeenCalledExactlyOnceWith(tcx(track), expect.anything());
    const events = await mock.db.collection('users/owner/events').get();
    expect(events.size).toBe(1);
    const event = events.docs[0];
    const path = event.data().originalFile.path;
    expect(path).toMatch(/^users\/owner\/private-workouts\/[^/]+\/sources\/[0-9a-f]{64}\/original\.tcx$/);
    expect(mock.copy).toHaveBeenCalledWith(expect.objectContaining({ path }));
    expect(event.data()).not.toHaveProperty('activities');
    expect(event.data()).not.toHaveProperty('streams');
    expect(event.data()).toMatchObject({ privacy: 'private', privateWorkout: true });
    const meta = await event.ref.collection('metaData').doc(service).get();
    expect(meta.data()).toMatchObject({ serviceWorkoutID: '013', serviceUserID: key, sourcePlatform: 'HEALTH_KIT' });
    const activity = (await mock.db.collection('users/owner/activities').get()).docs[0].data();
    expect(activity.privateWorkout).toBe(true);
    expect(activity).not.toHaveProperty('streams');
    expect((await item.ref.get()).data()).toMatchObject({ processed: true, resultStatus: 'success' });
  }, 30000);

  it('retains a digit-bearing Google exercise code from discovery to private replay', async () => {
    mock.list.mockResolvedValue({ points: [{ id: '013', dataSource: { platform: 'HEALTH_KIT' }, exercise: { exerciseType: 'Y7_STUDIO',
      interval: { startTime: start, endTime: '2026-03-01T10:01:00Z' } } }] });

    const item = await discover();
    expect(item.exerciseType).toBe('Y7_STUDIO');
    const bytes = Buffer.from(tcx(track).toString().replace('Sport="Running"', 'Sport="Other"'));
    mock.export.mockResolvedValue(bytes);
    expect(await work(item)).toBe(QueueResult.Processed);
    expect(mock.save).toHaveBeenCalledExactlyOnceWith(bytes, expect.anything());
    const [saved] = (await mock.db.collection('users/owner/events').get()).docs;
    expect(saved.data().originalFile.googleHealthExerciseType).toBe('Y7_STUDIO');
    expect(saved.data().originalFiles[0]).toEqual(saved.data().originalFile);
    const [activity] = (await mock.db.collection('users/owner/activities').get()).docs;
    expect(activity.data()).toMatchObject({ type: 'Yoga', sourceIdentity: { importedType: 'Yoga' } });
  }, 20000);

  it('repairs a legacy private Other workout once and preserves its IDs, edits and original on replay', async () => {
    const item = await discover();
    const bytes = Buffer.from(tcx(track).toString().replace('Sport="Running"', 'Sport="Other"'));
    mock.export.mockResolvedValue(bytes);
    await item.ref.update({ exerciseType: FieldValue.delete() });
    expect(await work(item)).toBe(QueueResult.Processed);
    const [saved] = (await mock.db.collection('users/owner/events').get()).docs;
    const [activity] = (await mock.db.collection('users/owner/activities').get()).docs;
    expect(activity.data().type).toBe('Other');
    await saved.ref.update({ name: 'Owner edit' });
    await saved.ref.collection('metaData').doc(service).update({ exerciseType: 'WALKING' });
    mock.download.mockResolvedValue([bytes]);
    const reads = vi.spyOn(mock.db, 'getAll');

    for (const mode of ['reimport', 'regenerate'] as const) {
      expect(await reparseEventFromOriginalFiles('owner', saved.id, { mode })).toMatchObject({
        status: 'completed', staleActivitiesDeleted: 0, parsedActivitiesCount: 1,
      });

      const event = (await saved.ref.get()).data();
      expect(event).toMatchObject({ name: 'Owner edit', privateWorkout: true, privacy: 'private',
        originalFile: { path: saved.data().originalFile.path, googleHealthExerciseType: 'WALKING' } });
      expect(event?.originalFiles[0]).toEqual(event?.originalFile);
      expect(event).not.toHaveProperty('activities');
      const current = (await activity.ref.get()).data();
      expect(current).toMatchObject({ eventID: saved.id, type: 'Walking', privateWorkout: true, sourceIdentity: { importedType: 'Walking' } });
      expect(current).not.toHaveProperty('streams');
    }

    const lookups = reads.mock.calls.filter(([ref]) => 'path' in ref && ref.path === saved.ref.collection('metaData').doc(service).path);
    expect(lookups).toHaveLength(1);
    expect(lookups[0][1]).toEqual({ fieldMask: ['exerciseType'] });
    expect((await mock.db.collection('users/owner/activities').get()).size).toBe(1);
    expect(mock.save).toHaveBeenCalledTimes(1);
    expect(mock.export).toHaveBeenCalledTimes(1);
  }, 30000);

  it('recovers the original on retry when interrupted just after the event write', async () => {
    const item = await discover();
    mock.export.mockResolvedValue(tcx(track));
    const write = EventWriter.prototype.writeAllEventData;
    vi.spyOn(EventWriter.prototype, 'writeAllEventData').mockImplementationOnce(async function (this: EventWriter, ...args) {
      await write.apply(this, args);
      throw new Error('Interrupted after event write');
    });
    expect(await work(item)).toBe(QueueResult.RetryIncremented);
    expect(mock.copy).not.toHaveBeenCalled();
    const [saved] = (await mock.db.collection('users/owner/events').get()).docs;
    await saved.ref.update({ name: 'Owner edit' });
    expect(await work(item)).toBe(QueueResult.Processed);
    expect(mock.copy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: saved.data().originalFile.path }));
    expect((await saved.ref.get()).data()).toMatchObject({ name: 'Owner edit', privateWorkout: true });
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
  }, 30000);

  it('blocks an ambiguous second Google ID at the same start without creating another event', async () => {
    const interval = { startTime: start, endTime: '2026-03-01T10:01:00Z' };
    mock.list.mockResolvedValue({ points: ['013', '014'].map(id => ({
      id, dataSource: { platform: 'HEALTH_KIT' }, exercise: { interval },
    })) });
    const first = await discover();
    mock.export.mockResolvedValue(tcx(track));
    expect(await work(first)).toBe(QueueResult.Processed);
    const [other] = (await first.ref.parent.where('workoutID', '==', '014').get()).docs;
    // SAFETY: this is the second row created by the same real discovery transaction.
    const second = other.data() as GoogleHealthWorkoutQueueItem;
    expect(await work({ ...second, ref: other.ref })).toBe(QueueResult.MovedToDLQ);
    expect((await mock.db.doc('failed_jobs/' + other.id).get()).data()?.context).toBe('ACTIVITY_IDENTITY_CONFLICT');
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    expect(mock.copy).toHaveBeenCalledTimes(1);
  }, 30000);

  it.each([
    { scenario: 'exact copy', hasFit: true, distance: 100 },
    { scenario: 'summary-only copy', hasFit: true, distance: 100 },
    { scenario: 'Google deletion of an exact copy', hasFit: true, distance: 100 },
    { scenario: 'different distance', hasFit: true, distance: 101 },
    { scenario: 'new recording', hasFit: false, distance: 100 },
  ])('preserves canonical cycling identity for a gravel export with $scenario', async ({ scenario, hasFit, distance }) => {
    const startDate = new Date(start);
    const eventID = await generateEventID('owner', startDate);
    const events = mock.db.collection('users/owner/events');
    const activities = mock.db.collection('users/owner/activities');
    const eventRef = events.doc(eventID);
    const provenanceRef = eventRef.collection('metaData').doc(ServiceNames.GarminAPI);
    const trainingLoadRef = eventRef.collection('metaData').doc('trainingLoad');

    if (hasFit) {
      const data = syntheticProviderFit({ startMs: +startDate, sport: 2, sampled: true, distanceMeters: 100 });
      const fit = await EventImporterFIT.getFromArrayBuffer(Uint8Array.from(data).buffer);
      const provenance = new GarminAPIEventMetaData('garmin-account', 'garmin-workout', 'FIT', false, +startDate / 1000, startDate);

      await setEvent('owner', eventID, fit, provenance, { data, extension: 'fit', startDate });
      await eventRef.update({ name: 'Owner edit' });
      const [savedActivity] = (await activities.get()).docs;
      expect(savedActivity.data()).toMatchObject({ type: 'Cycling', sourceIdentity: { importedType: 'Cycling' } });
      expect((await eventRef.get()).get('originalFile.path')).toMatch(/\.fit$/i);
      expect(mock.save).toHaveBeenCalledExactlyOnceWith(data, expect.anything());
      mock.save.mockClear();
    }

    const before = await Promise.all([eventRef.get(), activities.get(), provenanceRef.get(), trainingLoadRef.get()]);

    const bytes = cyclingTcx(distance, scenario !== 'summary-only copy');
    listGravelWorkout();
    mock.export.mockResolvedValue(bytes);

    const item = await discover();

    if (hasFit && distance !== 100) {
      expect(await work(item)).toBe(QueueResult.MovedToDLQ);
      expect((await mock.db.doc('failed_jobs/' + item.ref.id).get()).get('context')).toBe('ACTIVITY_IDENTITY_CONFLICT');
    } else {
      expect(await work(item)).toBe(QueueResult.Processed);
      expect((await item.ref.get()).data()).toMatchObject(hasFit
        ? { resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: eventID }
        : { resultStatus: 'success' });
    }

    expect((await events.get()).size).toBe(1);
    const savedActivities = await activities.get();
    expect(savedActivities.size).toBe(1);

    const [savedActivity] = savedActivities.docs;

    if (hasFit) {
      const after = await Promise.all([eventRef.get(), provenanceRef.get(), trainingLoadRef.get()]);

      for (const [current, original] of [[after[0], before[0]], [savedActivity, before[1].docs[0]],
        [after[1], before[2]], [after[2], before[3]]] as const) {
        expect(current.isEqual(original)).toBe(true);
        expect(current.updateTime).toEqual(original.updateTime);
      }

      expect((await eventRef.collection('metaData').doc(service).get()).exists).toBe(false);
      expect(mock.save).not.toHaveBeenCalled();
      expect(mock.copy).not.toHaveBeenCalled();
      expect(mock.delete).not.toHaveBeenCalled();

      if (scenario === 'Google deletion of an exact copy') {

        await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });

        for (const job of (await ingress().get()).docs) await discoverGoogleChanges(job.ref);
        expect((await eventRef.get()).isEqual(before[0])).toBe(true);
        expect((await googleImportIdentity('owner', item.ref.id).get()).data()).toEqual({ removedGeneration: 'active' });
        expect(mock.deleteOriginal).not.toHaveBeenCalled();
      }

      if (scenario === 'exact copy') {
        // Simulate owner deletion and queue TTL after the recorded FIT won the match.
        await mock.db.recursiveDelete(eventRef);
        await item.ref.delete();
        vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
        await discoverGoogleChanges(await notify());
        expect((await item.ref.get()).exists).toBe(false);
      }
    } else {
      expect(savedActivity.data()).toMatchObject({ type: 'Gravel Cycling', sourceIdentity: { importedType: 'Gravel Cycling' } });
      expect((await eventRef.get()).get('originalFile.googleHealthExerciseType')).toBe('GRAVEL_BIKING');
      expect(mock.save).toHaveBeenCalledExactlyOnceWith(bytes, expect.anything());
    }
  }, 30000);

  it.each(['exact copy', 'different distance', 'mismatched retained bytes', 'missing retained file', 'ambiguous retained source', 'summary-only retained'] as const)(
    'preserves the retained Google workout and edits for a linked Wahoo FIT with %s', async scenario => {
      listGravelWorkout();
      const original = cyclingTcx(100, scenario !== 'summary-only retained');
      mock.export.mockResolvedValue(original);
      expect(await work(await discover())).toBe(QueueResult.Processed);

      const startDate = new Date(start);
      const events = mock.db.collection('users/owner/events');
      const activities = mock.db.collection('users/owner/activities');
      const [saved] = (await events.get()).docs;
      const [activity] = (await activities.get()).docs;
      const originalPath = saved.get('originalFile.path');
      const google = saved.ref.collection('metaData').doc(service);
      const training = saved.ref.collection('metaData').doc('trainingLoad');
      await saved.ref.update({ name: 'Owner title', notes: 'Owner notes', tags: ['Race'] });
      await activity.ref.update({ 'creator.name': 'Owner device name' });

      if (scenario === 'ambiguous retained source') {
        await saved.ref.update({ originalFiles: [saved.get('originalFile'), { path: originalPath + '.tcx' }] });
      }

      const refs = [saved.ref, activity.ref, google, training];
      const before = await mock.db.getAll(...refs);
      expect(before[1].data()).toMatchObject({ type: 'Gravel Cycling',
        sourceIdentity: { importedType: 'Gravel Cycling' }, creator: { name: 'Owner device name' } });
      expect(mock.save).toHaveBeenCalledExactlyOnceWith(original, expect.anything());
      expect(mock.copy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: originalPath }));

      mock.streamOriginal.mockImplementationOnce(() => {
        const bytes = scenario === 'mismatched retained bytes'
          ? Buffer.from(original.toString().replace('>124<', '>125<')) : original;

        const stream = Readable.from([bytes]);

        if (scenario === 'missing retained file') stream.destroy(Object.assign(new Error('Missing fixture'), { code: 404 }));

        return stream;
      });

      const fit = syntheticProviderFit({ startMs: +startDate, sport: 2, sampled: true,
        distanceMeters: scenario === 'different distance' ? 101 : 100 });

      const item = await queueWahooWorkout(fit);
      const { ref } = item;

      if (scenario === 'exact copy') {
        expect(await processWahooWorkoutQueueItem(item)).toBe(QueueResult.Processed);
        expect((await ref.get()).data()).toMatchObject({ processed: true, resultStatus: 'skipped',
          skippedReason: 'cross_provider_duplicate', duplicateEventID: saved.id });
      } else {
        expect(await processWahooWorkoutQueueItem(item)).toBe(QueueResult.MovedToDLQ);
        expect((await mock.db.doc('failed_jobs/' + ref.id).get()).get('context')).toBe('ACTIVITY_IDENTITY_CONFLICT');
      }

      const after = await mock.db.getAll(...refs);
      after.forEach((current, index) => {
        expect(current.isEqual(before[index])).toBe(true);
        expect(current.updateTime).toEqual(before[index].updateTime);
      });
      expect((await events.get()).size).toBe(1);
      expect((await activities.get()).size).toBe(1);
      expect((await saved.ref.collection('metaData').doc(ServiceNames.WahooAPI).get()).exists).toBe(false);
      expect(mock.save).toHaveBeenCalledTimes(1);
      expect(mock.copy).toHaveBeenCalledTimes(1);
      expect(mock.delete).toHaveBeenCalledTimes(1);

      if (scenario === 'ambiguous retained source') expect(mock.streamOriginal).not.toHaveBeenCalled();
      else expect(mock.streamOriginal).toHaveBeenCalledExactlyOnceWith(originalPath, expect.anything());
    }, 30000);

  it('links a zero-distance Google strength copy to the real Wahoo event ID and unlinks it on Google deletion', async () => {
    const fit = syntheticProviderFit({ startMs: +new Date(start), sport: 10, subSport: 20, sampled: true });
    const wahoo = await queueWahooWorkout(fit);
    expect(await processWahooWorkoutQueueItem(wahoo)).toBe(QueueResult.Processed);
    const events = mock.db.collection('users/owner/events');
    const [saved] = (await events.get()).docs;
    const primaryID = await generateEventID('owner', new Date(start));
    expect(saved.id).not.toBe(primaryID);
    const [activity] = (await mock.db.collection('users/owner/activities').get()).docs;
    expect(activity.get('type')).toBe('Strength Training');
    await saved.ref.update({ name: 'Owner strength title' });
    const before = await saved.ref.get();
    mock.list.mockResolvedValue({ points: [{ id: '013', dataSource: { platform: 'HEALTH_KIT' },
      exercise: { exerciseType: 'STRENGTH_TRAINING', interval: { startTime: start, endTime: cyclingEnd } } }] });
    mock.export.mockResolvedValue(Buffer.from(cyclingTcx(0, false).toString().replace('Sport="Biking"', 'Sport="Other"')));
    const item = await discover();
    expect(await work(item)).toBe(QueueResult.Processed);
    expect((await item.ref.get()).data()).toMatchObject({ resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: saved.id });
    expect((await googleImportIdentity('owner', item.ref.id).get()).get('eventID')).toBe(saved.id);
    expect((await events.get()).size).toBe(1);
    expect((await saved.ref.get()).isEqual(before)).toBe(true);
    expect(mock.copy).toHaveBeenCalledTimes(1);

    // Replayed history uses the already committed link, even when the canonical ID is not a bucket ID.
    await item.ref.update({ processed: false, resultStatus: FieldValue.delete() });
    // SAFETY: the same history item was previously admitted and committed by the real worker.
    const replay = (await item.ref.get()).data() as GoogleHealthWorkoutQueueItem;
    expect(await work({ ...replay, ref: item.ref })).toBe(QueueResult.Processed);
    expect((await item.ref.get()).data()).toMatchObject({ resultStatus: 'skipped', duplicateEventID: saved.id });
    await admitGoogleChanges('health-user', { windows: [], removed: ['013'] });

    for (const job of (await ingress().get()).docs) await discoverGoogleChanges(job.ref);
    expect((await googleImportIdentity('owner', item.ref.id).get()).data()).toEqual({ removedGeneration: 'active' });
    expect((await mock.db.collection(`users/owner/${PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION}`)
      .where('privateImportKey', '==', item.ref.id).get()).empty).toBe(true);
    expect((await saved.ref.get()).isEqual(before)).toBe(true);
    expect((await events.get()).size).toBe(1);
    expect(mock.deleteOriginal).not.toHaveBeenCalled();
  }, 30000);

  it.each([
    [ServiceNames.GarminAPI, ServiceNames.SuuntoApp], [ServiceNames.SuuntoApp, ServiceNames.COROSAPI],
    [ServiceNames.COROSAPI, ServiceNames.WahooAPI], [ServiceNames.WahooAPI, ServiceNames.GarminAPI],
  ] as const)('checks exact copies across existing %s and incoming %s IDs', async (first, second) => {
    const startDate = new Date(start);
    const original = syntheticProviderFit({ startMs: +startDate, sport: 2, sampled: true, distanceMeters: 100 });
    // These are pre-existing, independent event IDs from an earlier provider import.
    const retainedID = await generateEventID('owner', new Date(+startDate + 1000));
    const incomingID = await generateEventID('owner', startDate);

    const meta = (serviceName: ServiceNames) => ({ serviceName, toJSON: () => ({ serviceName, serviceUserID: 'account',
      serviceUserName: 'user', serviceOpenId: 'account', serviceWorkoutID: 'workout', serviceActivityFileID: 'file',
      serviceActivityFileType: 'FIT' }) });

    const parse = () => EventImporterFIT.getFromArrayBuffer(Uint8Array.from(original).buffer);
    const file = { data: original, extension: 'fit', startDate };
    await setEvent('owner', retainedID, await parse(), meta(first), file, undefined, undefined, undefined,
      { stageOriginalFilesUntilEventWrite: true });
    const existing = mock.db.doc(`users/owner/events/${retainedID}`);
    await existing.update({ name: 'Owner title' });
    const before = await existing.get();
    await expect(setEvent('owner', incomingID, await parse(), meta(second), file, undefined, undefined, undefined,
      { identityConflictSource: { bytes: original, format: 'fit' } }))
      .rejects.toMatchObject({ name: 'ProviderImportDuplicateError', eventID: retainedID });
    expect((await existing.get()).isEqual(before)).toBe(true);
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    expect(mock.copy).toHaveBeenCalledTimes(1);
  }, 30000);

  async function independentWatch(serviceName: ServiceNames.GarminAPI | ServiceNames.SuuntoApp, bytes: Buffer,
    nativeID: string, beforeRecovery?: (conflict: IndependentProviderRecordingError) => Promise<void>) {
    const garmin = serviceName === ServiceNames.GarminAPI;
    const providerAccount = garmin ? 'garmin-fixture-account' : 'suunto-fixture-account';
    const providerIdField = garmin ? 'userID' : 'userName';
    const root = getServiceTokenRootDocumentRef('owner', serviceName);
    const credential = root.collection('tokens').doc('fixture');
    const ref = mock.db.collection('independentFixtureQueue').doc(nativeID);

    const row = { id: nativeID, firebaseUserID: 'owner', [providerIdField]: providerAccount,
      dateCreated: Date.now(), queueRevision: 'fixture-1', retryCount: 0, processed: false as const, dispatchedToCloudTask: null };

    await Promise.all([root.set({ activeOAuthCredentialGeneration: 'fixture-generation' }),
      credential.set({ serviceName, [providerIdField]: providerAccount, tokenCredentialGeneration: 'fixture-generation' }),
      mock.db.doc(`users/owner/meta/${serviceName}`).set({ connectionState: 'connected', providerUserId: providerAccount }), ref.set(row)]);
    const tokenQuery = await root.collection('tokens').get();
    const token = tokenQuery.docs[0];
    const startDate = new Date(start);

    const request: ProviderImportEventIDRequest = { coordinateCrossProviderCopies: true, userID: 'owner', startDate, serviceName,
      providerAccountID: providerAccount,
      providerEventID: nativeID, providerEventIDField: garmin ? 'serviceActivityFileID' : 'serviceWorkoutID' };

    if (garmin) {
      request.providerEventSecondaryID = 'FIT';
      request.providerEventSecondaryIDField = 'serviceActivityFileType';
    }

    const provenance = { serviceName, toJSON: () => ({ serviceName,
      ...(garmin ? { serviceUserID: providerAccount, serviceActivityFileID: nativeID, serviceActivityFileType: 'FIT' }
        : { serviceUserName: providerAccount, serviceWorkoutID: nativeID }) }) };

    const authorize = authorizeIndependentRecording({ ...row, ref }, 'owner',
      authorizeProviderConflictToken('owner', serviceName, providerAccount, providerIdField, token),
      current => current[providerIdField] === providerAccount);

    return { request, ref, bytes, async import() {
      let retainedDuplicateEventID: string | undefined;
      let eventID = await resolveProviderImportEventID(request, id => { retainedDuplicateEventID = id; });
      const event = await EventImporterFIT.getFromArrayBuffer(Uint8Array.from(bytes).buffer);

      const authorizeTarget = async (db: admin.firestore.Firestore, tx: admin.firestore.Transaction) => {
        await authorize(db, tx);
        await assertIndependentProviderReservationCurrent(db, tx, request, eventID);
      };

      return setEvent('owner', eventID, event, provenance, { data: bytes, extension: 'fit', startDate },
        undefined, undefined, undefined, { identityConflictSource: { bytes, format: 'fit' }, authorizeIndependentRecording: authorizeTarget,
          ...(retainedDuplicateEventID && { retainedDuplicateEventID }),
          recoverIndependentRecording: async conflict => {
            await beforeRecovery?.(conflict);
            eventID = await recoverIndependentProviderEventID({ ...request, assertWriteAuthorizationInTransaction: authorize }, conflict);

            return { eventID, authorize: authorizeTarget };
          } });
    } };
  }

  function independentWatchStorage() {
    const stored = new Map<string, Buffer>();

    const reads = vi.fn((path: string, generation: string) => {
      expect(generation).toBe('1');
      const data = stored.get(path);

      if (!data) throw Object.assign(new Error('missing fixture'), { code: 404 });

      return Readable.from([data]);
    });
    // SAFETY: this test substitutes just the bucket and file operations that the shared writer and pinned-reader use.

    vi.spyOn(admin.storage(), 'bucket').mockReturnValue({ name: 'demo', file: (path: string, options?: { generation: string }) => ({
      save: async (bytes: Buffer) => { stored.set(path, Buffer.from(bytes)); },
      getMetadata: async () => [{ generation: '1' }], createReadStream: () => reads(path, options?.generation ?? ''),
    }) } as ReturnType<ReturnType<typeof admin.storage>['bucket']>);

    return { stored, reads };
  }

  async function measureRecordingImport<T>(label: string, storage: ReturnType<typeof independentWatchStorage>, operation: () => Promise<T>): Promise<T> {
    const counts = { reads: 0, emptyQueries: 0, writes: 0, transactionRetries: 0, downloads: 0 };
    const downloadsBefore = storage.reads.mock.calls.length;
    const original = mock.db.runTransaction.bind(mock.db);

    const instrument = vi.spyOn(mock.db, 'runTransaction').mockImplementation(async (work, options) => {
      let attempts = 0, writes = 0;

      try {
        const result = await original(async tx => {
          attempts++;
          writes = 0;
          const get = tx.get.bind(tx), getAll = tx.getAll.bind(tx);
          // SAFETY: instrumentation forwards every argument to the exact SDK overload and returns its unchanged result.

          const getSpy = vi.spyOn(tx, 'get').mockImplementation((async target => {
            const result = await get(target);

            if ('docs' in result) {
              counts.reads += result.docs.length;

              if (!result.docs.length) counts.emptyQueries++;
            } else counts.reads++;

            return result;
          }) as typeof tx.get);

          const batchSpy = vi.spyOn(tx, 'getAll').mockImplementation(async (...refs) => {
            const result = await getAll(...refs);
            counts.reads += result.length;

            return result;
          });

          const set = tx.set.bind(tx), create = tx.create.bind(tx), update = tx.update.bind(tx), remove = tx.delete.bind(tx);

          const setSpy = vi.spyOn(tx, 'set').mockImplementation((...args) => {
            writes++;

            return set(...args);
          });

          const createSpy = vi.spyOn(tx, 'create').mockImplementation((...args) => {
            writes++;

            return create(...args);
          });

          const updateSpy = vi.spyOn(tx, 'update').mockImplementation((...args) => {
            writes++;

            return update(...args);
          });

          const deleteSpy = vi.spyOn(tx, 'delete').mockImplementation((...args) => {
            writes++;

            return remove(...args);
          });

          try { return await work(tx); }
          finally { [getSpy, batchSpy, setSpy, createSpy, updateSpy, deleteSpy].forEach(spy => spy.mockRestore()); }
        }, options);

        counts.writes += writes;

        return result;
      } finally { counts.transactionRetries += Math.max(0, attempts - 1); }
    });

    try { return await operation(); }
    finally {
      instrument.mockRestore();
      counts.downloads = storage.reads.mock.calls.length - downloadsBefore;
      console.info('Recording import operation counts', label, counts);
    }
  }

  const watchBytes = (manufacturer: number, sport = 1, distanceMeters = 100, heartRate = manufacturer === 1 ? 120 : 137, subSport = 0) =>
    syntheticProviderFit({ startMs: +new Date(start), manufacturer, product: manufacturer === 1 ? 100 : 66,
      serial: manufacturer === 1 ? 101 : 202, sampled: true, sport, subSport, distanceMeters, heartRate });

  it.each([
    { first: ServiceNames.GarminAPI, approximate: false, garminTimestampAtStart: false },
    { first: ServiceNames.SuuntoApp, approximate: true, garminTimestampAtStart: false },
    { first: ServiceNames.GarminAPI, approximate: true, garminTimestampAtStart: false },
    { first: ServiceNames.SuuntoApp, approximate: false, garminTimestampAtStart: false },
    { first: ServiceNames.GarminAPI, approximate: true, garminTimestampAtStart: true },
  ])('retains both independent originals with stable IDs and edits ($first, approximate=$approximate, Garmin timestamp at start=$garminTimestampAtStart)', async ({ first, approximate, garminTimestampAtStart }) => {
    const storage = independentWatchStorage();

    const garminBytes = garminTimestampAtStart
      ? syntheticProviderFit({ startMs: +new Date(start), manufacturer: 1, product: 100, serial: 101,
        sampled: true, sport: 1, distanceMeters: 100, heartRate: 120, sessionTimestampOffsetSeconds: 0, sessionElapsedMs: 3_599_994 })
      : watchBytes(1);

    const garmin = await independentWatch(ServiceNames.GarminAPI, garminBytes, 'garmin-native');
    const suunto = await independentWatch(ServiceNames.SuuntoApp, watchBytes(23, 1, approximate ? 101 : 100, 137, approximate ? 3 : 0), 'suunto-native');
    const [a, b] = first === ServiceNames.GarminAPI ? [garmin, suunto] : [suunto, garmin];
    const measured = first === ServiceNames.GarminAPI && !approximate;
    const savedA = await (measured ? measureRecordingImport('normal', storage, () => a.import()) : a.import());
    expect(savedA.eventID).toBe(await generateEventID('owner', new Date(start)));
    const events = mock.db.collection('users/owner/events');
    const activityDocs = (eventID: string) => mock.db.collection('users/owner/activities').where('eventID', '==', eventID).get();
    const [activityA] = (await activityDocs(savedA.eventID)).docs;
    await events.doc(savedA.eventID).update({ name: 'Owner edit A', notes: 'First recording' });
    await activityA.ref.update({ 'creator.name': 'Edited device name' });
    const loadA = events.doc(savedA.eventID).collection('metaData').doc('trainingLoad');
    await loadA.update({ controls: { [activityA.id]: { override: 42 } } });
    const before = await events.doc(savedA.eventID).get();
    expect(storage.reads).not.toHaveBeenCalled();
    // The failed historical reservation points to the exact same primary ID before the retry.

    if (!measured) {
      // Simulate the legacy reservation written before the account binding was introduced.
      const { providerAccountID: _account, ...legacyRequest } = b.request;
      expect(await resolveProviderImportEventID(legacyRequest)).toBe(savedA.eventID);
    }

    const savedB = await (measured ? measureRecordingImport('first collision', storage, () => b.import()) : b.import());
    expect(savedB.eventID).not.toBe(savedA.eventID);
    expect((await events.get()).size).toBe(2);
    expect((await events.doc(savedA.eventID).get()).isEqual(before)).toBe(true);
    const [activityB] = (await activityDocs(savedB.eventID)).docs;
    expect(activityB.id).not.toBe(activityA.id);
    await events.doc(savedB.eventID).update({ name: 'Owner edit B' });
    await activityB.ref.update({ 'creator.name': 'Second edited device' });
    const loadB = events.doc(savedB.eventID).collection('metaData').doc('trainingLoad');
    await loadB.update({ controls: { [activityB.id]: { override: 13 } } });
    const originalA = savedA.savedOriginalFiles[0].path, originalB = savedB.savedOriginalFiles[0].path;
    expect(storage.stored.get(originalA)).toEqual(a.bytes);
    expect(storage.stored.get(originalB)).toEqual(b.bytes);
    const downloads = storage.reads.mock.calls.length;

    const repeat = measured ? [await measureRecordingImport('known reimport', storage, () => a.import()), await b.import()]
      : await Promise.all([a.import(), b.import()]);

    expect(repeat.map(result => result.eventID)).toEqual([savedA.eventID, savedB.eventID]);
    expect(storage.reads).toHaveBeenCalledTimes(downloads);
    expect((await events.get()).size).toBe(2);
    expect((await events.doc(savedA.eventID).get()).get('name')).toBe('Owner edit A');
    expect((await events.doc(savedB.eventID).get()).get('name')).toBe('Owner edit B');
    expect((await activityDocs(savedA.eventID)).docs.map(doc => doc.id)).toEqual([activityA.id]);
    expect((await activityDocs(savedB.eventID)).docs.map(doc => doc.id)).toEqual([activityB.id]);
    expect((await activityA.ref.get()).get('creator.name')).toBe('Edited device name');
    expect((await activityB.ref.get()).get('creator.name')).toBe('Second edited device');
    expect((await loadA.get()).get('controls')).toEqual({ [activityA.id]: { override: 42 } });
    expect((await loadB.get()).get('controls')).toEqual({ [activityB.id]: { override: 13 } });
    await expect(resolveProviderImportEventID({ ...b.request, providerAccountID: 'changed-account' }))
      .rejects.toMatchObject({ code: 'ACTIVITY_IDENTITY_CONFLICT' });
  }, 30000);

  it.each([
    { first: ServiceNames.GarminAPI, alternate: false }, { first: ServiceNames.SuuntoApp, alternate: false },
    { first: ServiceNames.GarminAPI, alternate: true }, { first: ServiceNames.SuuntoApp, alternate: true },
  ] as const)('keeps a true FIT re-export as one recording ($first first, alternate=$alternate)', async ({ first, alternate }) => {
    const storage = independentWatchStorage();
    const bytes = watchBytes(1);
    const a = await independentWatch(first, bytes, 'native');
    const b = await independentWatch(first === ServiceNames.GarminAPI ? ServiceNames.SuuntoApp : ServiceNames.GarminAPI, bytes, 'copy');
    const retained = await a.import();
    b.request.preferProviderIdentityEventID = alternate;
    const nativeID = await resolveProviderImportEventID(b.request);
    expect(nativeID === retained.eventID).toBe(!alternate);
    const event = mock.db.doc(`users/owner/events/${retained.eventID}`);
    await event.update({ name: 'Owner-edit' });
    const before = await event.get();
    let duplicate: ProviderImportDuplicateError;

    try { await b.import(); throw new Error('Expected verified copy'); }
    catch (error) {
      if (!(error instanceof ProviderImportDuplicateError)) throw error;
      duplicate = error;
    }

    await mock.db.runTransaction(tx => settleProviderImportDuplicateInTransaction(mock.db, tx, b.request, nativeID, duplicate));
    await expect(b.import()).rejects.toMatchObject({ name: 'ProviderImportDuplicateError', eventID: retained.eventID });
    const changed = await independentWatch(first === ServiceNames.GarminAPI ? ServiceNames.SuuntoApp : ServiceNames.GarminAPI, watchBytes(23), 'copy');
    await expect(changed.import()).rejects.toBeInstanceOf(ProviderImportInProgressError);

    const [reservation] = (await mock.db.collection(`users/owner/${PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION}`)
      .where('serviceName', '==', b.request.serviceName).get()).docs;

    expect(Object.values(reservation.get('providerIdentities'))).toEqual([
      expect.objectContaining({ eventID: nativeID, settledDuplicateEventID: retained.eventID }),
    ]);
    expect((await event.get()).isEqual(before)).toBe(true);
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    expect((await mock.db.collection('users/owner/activities').get()).size).toBe(1);
    expect(storage.stored.size).toBe(1);

    if (alternate) {
      const other = await independentWatch(first, watchBytes(23), 'different-native-matching-the-replay');
      const otherSaved = await other.import();
      const otherRef = mock.db.doc(`users/owner/events/${otherSaved.eventID}`);
      const otherBefore = await otherRef.get();

      // The retained event can move to another bucket after its source is revised.
      await event.update({ startDate: +new Date(start) + 1000 });
      const revised = await event.get();
      await expect(changed.import()).rejects.toBeInstanceOf(ProviderImportInProgressError);

      // Even if a competing worker previously formed valid proof for the other recording,
      // its completion cannot replace a live alias settlement.
      const otherDuplicate = new ProviderImportDuplicateError(otherSaved.eventID, otherBefore.updateTime?.valueOf());
      await expect(mock.db.runTransaction(tx => settleProviderImportDuplicateInTransaction(mock.db, tx, b.request, nativeID, otherDuplicate)))
        .rejects.toBeInstanceOf(ProviderImportInProgressError);
      expect(Object.values((await reservation.ref.get()).get('providerIdentities'))).toEqual([
        expect.objectContaining({ eventID: nativeID, settledDuplicateEventID: retained.eventID }),
      ]);
      expect((await event.get()).isEqual(revised)).toBe(true);
      expect((await otherRef.get()).isEqual(otherBefore)).toBe(true);
      expect((await mock.db.collection('users/owner/events').get()).size).toBe(2);
      expect((await mock.db.collection('users/owner/activities').get()).size).toBe(2);
      expect(storage.stored.size).toBe(2);
    }
  }, 30000);

  it('only one worker corrects an exact old primary reservation, with stable native IDs on the retry', async () => {
    const storage = independentWatchStorage();
    const a = await independentWatch(ServiceNames.GarminAPI, watchBytes(1), 'native');
    const b = await independentWatch(ServiceNames.SuuntoApp, watchBytes(23), 'independent');
    const first = await a.import();
    expect(await resolveProviderImportEventID(b.request)).toBe(first.eventID);
    const competing = await Promise.allSettled([b.import(), b.import()]);
    expect(competing.some(result => result.status === 'fulfilled')).toBe(true);
    const second = await b.import();

    for (const result of competing) {
      if (result.status === 'fulfilled') expect(result.value.eventID).toBe(second.eventID);
      else expect(result.reason).toBeInstanceOf(ProviderImportInProgressError);
    }

    expect(second.eventID).not.toBe(first.eventID);
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(2);
    expect((await mock.db.collection('users/owner/activities').get()).size).toBe(2);
    expect(storage.stored.size).toBe(2);
  }, 30000);

  it.each(['contradictory-creator', 'same-samples'])('leaves %s device evidence protected despite identical metrics', async scenario => {
    const storage = independentWatchStorage();
    const a = await independentWatch(ServiceNames.GarminAPI, watchBytes(1), 'native');

    const b = await independentWatch(ServiceNames.SuuntoApp, syntheticProviderFit({ startMs: +new Date(start), manufacturer: 23,
      product: 66, serial: 0, sampled: true, sport: 1, distanceMeters: 100,
      heartRate: scenario === 'same-samples' ? 120 : 137, creatorManufacturer: scenario === 'contradictory-creator' ? 1 : undefined }), 'different');

    const retained = await a.import();
    const event = mock.db.doc(`users/owner/events/${retained.eventID}`);
    const before = await event.get();
    await expect(b.import()).rejects.toMatchObject({ code: 'ACTIVITY_IDENTITY_CONFLICT' });
    expect((await event.get()).isEqual(before)).toBe(true);
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    expect(storage.stored.size).toBe(1);
  }, 30000);

  it.each([false, true])('protects an unpinned legacy source from an unverified write (alternate=%s)', async alternate => {
    const storage = independentWatchStorage();
    const a = await independentWatch(ServiceNames.GarminAPI, watchBytes(1), 'native');
    const b = await independentWatch(ServiceNames.SuuntoApp, watchBytes(23, 2, 200), 'different');
    const retained = await a.import();
    const event = mock.db.doc(`users/owner/events/${retained.eventID}`);
    const { generation: _generation, ...unpinned } = retained.savedOriginalFiles[0];

    await event.update({ originalFile: unpinned, originalFiles: [unpinned] });
    b.request.preferProviderIdentityEventID = alternate;
    const before = await event.get();

    await expect(b.import()).rejects.toMatchObject({ code: 'ACTIVITY_IDENTITY_CONFLICT' });
    expect((await event.get()).isEqual(before)).toBe(true);
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    expect(storage.stored.size).toBe(1);
    expect(storage.reads).not.toHaveBeenCalled();
  }, 30000);

  it('coordinates concurrent first deliveries and does not add another recording for a true re-export', async () => {
    const storage = independentWatchStorage();
    const garmin = await independentWatch(ServiceNames.GarminAPI, watchBytes(1), 'garmin-native');
    const suunto = await independentWatch(ServiceNames.SuuntoApp, watchBytes(23), 'suunto-native');
    await measureRecordingImport('concurrent deliveries including retry', storage, async () => {
      const first = await Promise.allSettled([garmin.import(), suunto.import()]);

      for (const [index, result] of first.entries()) {
        if (result.status === 'rejected') {
          expect(result.reason).toBeInstanceOf(ProviderImportInProgressError);
          await [garmin, suunto][index].import();
        }
      }
    });
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(2);
    const copy = await independentWatch(ServiceNames.SuuntoApp, garmin.bytes, 'reexport');
    await expect(copy.import()).rejects.toBeInstanceOf(ProviderImportDuplicateError);
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(2);
    expect(storage.stored.size).toBe(2);
  }, 30000);

  it.each(['source', 'queue', 'account', 'deletion', 'pending', 'settled-alias', 'native-provenance'])('rejects stale independent proof after a %s change', async changed => {
    independentWatchStorage();
    const first = await independentWatch(ServiceNames.GarminAPI, watchBytes(1), 'garmin-native');
    const retained = await first.import();
    const event = mock.db.doc(`users/owner/events/${retained.eventID}`);

    const second = await independentWatch(ServiceNames.SuuntoApp, watchBytes(23), 'suunto-native', async () => {
      if (changed === 'source') await event.update({ name: 'Changed while proving identity' });

      if (changed === 'queue') await second.ref.update({ queueRevision: 'fixture-2' });

      if (changed === 'account') await mock.db.doc(`users/owner/meta/${ServiceNames.SuuntoApp}`).update({ providerUserId: 'other' });

      if (changed === 'deletion') await mock.db.doc('users/owner').delete();

      if (changed === 'pending') await event.collection('metaData').doc('trainingLoad').update({ sourceWritePending: true });

      if (changed === 'native-provenance') await event.collection('metaData').doc(ServiceNames.SuuntoApp).set({ serviceName: ServiceNames.SuuntoApp, serviceWorkoutID: 'suunto-native', serviceUserName: 'suunto-fixture-account' });

      if (changed === 'settled-alias') {
        const [reservation] = (await mock.db.collection(`users/owner/${PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION}`)
          .where('serviceName', '==', ServiceNames.SuuntoApp).get()).docs;

        const nativeKey = Object.keys(reservation.get('providerIdentities'))[0];
        await reservation.ref.update({ [`providerIdentities.${nativeKey}.settledDuplicateEventID`]: retained.eventID });
      }
    });

    await expect(second.import()).rejects.toThrow();
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);

    const reservation = (await mock.db.collection(`users/owner/${PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION}`)
      .where('serviceName', '==', ServiceNames.SuuntoApp).get()).docs[0];

    expect(Object.values(reservation.get('providerIdentities'))).toEqual([expect.objectContaining({ eventID: retained.eventID })]);
  }, 30000);

  it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI])(
    'serializes a new %s reservation against Wahoo at the same bucket', async other => {
      const reserve = (serviceName: ServiceNames) => resolveProviderImportEventID({ userID: 'owner', startDate: new Date(start),
        serviceName, providerEventID: 'workout', providerEventIDField: 'serviceWorkoutID',
        preferProviderIdentityEventID: serviceName === ServiceNames.WahooAPI, coordinateCrossProviderCopies: true });

      const outcomes = await Promise.allSettled([reserve(other), reserve(ServiceNames.WahooAPI)]);
      expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = outcomes.find(result => result.status === 'rejected');
      expect(rejected).toMatchObject({ reason: { message: 'Another provider is still importing this workout.' } });
      const reservations = await mock.db.collection(`users/owner/${PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION}`).get();
      expect(reservations.size).toBe(1);
    }, 30000);

  it.each(['unchanged', 'changed between proof and settlement'])('settles a Wahoo copy reservation before a third provider imports the same Garmin workout (%s)', async scenario => {
    const startDate = new Date(start);
    const bytes = syntheticProviderFit({ startMs: +startDate, sport: 2, sampled: true, distanceMeters: 100 });

    const retainedID = await resolveProviderImportEventID({ coordinateCrossProviderCopies: true, userID: 'owner', startDate,
      serviceName: ServiceNames.GarminAPI, providerEventID: 'garmin-workout', providerEventIDField: 'serviceActivityFileID',
      providerEventSecondaryID: 'FIT', providerEventSecondaryIDField: 'serviceActivityFileType' });

    const fit = await EventImporterFIT.getFromArrayBuffer(Uint8Array.from(bytes).buffer);
    const provenance = new GarminAPIEventMetaData('garmin-account', 'garmin-workout', 'FIT', false, +startDate / 1000, startDate);
    await setEvent('owner', retainedID, fit, provenance, { data: bytes, extension: 'fit', startDate }, undefined, undefined, undefined,
      { stageOriginalFilesUntilEventWrite: true });
    const saved = mock.db.doc(`users/owner/events/${retainedID}`);
    await saved.update({ name: 'Owner title' });
    const wahoo = await queueWahooWorkout(bytes);
    let retryCount = 0;

    if (scenario === 'changed between proof and settlement') {
      const complete = wahooQueueStore.completeWahooWorkoutQueueRevision;

      const interception = vi.spyOn(wahooQueueStore, 'completeWahooWorkoutQueueRevision').mockImplementationOnce(async (...args) => {
        await saved.update({ name: 'Owner updated the title' });

        return complete(...args);
      });

      expect(await processWahooWorkoutQueueItem(wahoo)).toBe(QueueResult.RetryIncremented);
      expect(interception).toHaveBeenCalledOnce();
      interception.mockRestore();
      const retryRow = (await wahoo.ref.get()).data();
      expect(retryRow).toMatchObject({ processed: false, retryCount: 1, dispatchedToCloudTask: null,
        summaryUpdatedAt: wahoo.summaryUpdatedAt, workoutSummaryID: wahoo.workoutSummaryID });
      expect(retryRow?.processingOwner).toBeUndefined();
      expect(retryRow?.processingLeaseExpiresAt).toBeUndefined();
      expect(retryRow?.processingRevision).toBeUndefined();
      retryCount = 1;
    }

    const before = await saved.get();
    // SAFETY: this reads the same Wahoo revision, either newly queued or released for retry above.
    const current = (await wahoo.ref.get()).data() as WahooAPIWorkoutQueueItemInterface;
    expect(await processWahooWorkoutQueueItem({ ...current, ref: wahoo.ref })).toBe(QueueResult.Processed);
    expect((await wahoo.ref.get()).data()).toMatchObject({ processed: true, retryCount,
      resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: retainedID });
    const reservations = mock.db.collection(`users/owner/${PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION}`);
    const [wahooReservation] = (await reservations.where('serviceName', '==', ServiceNames.WahooAPI).get()).docs;
    const [nativeID, entry] = Object.entries(wahooReservation.get('providerIdentities'))[0];
    expect(nativeID).not.toBe(retainedID);
    expect(entry).toMatchObject({ eventID: nativeID, settledDuplicateEventID: retainedID });

    // Re-admission clears the settled state while the native identity is being considered again.
    expect(await resolveProviderImportEventID({ coordinateCrossProviderCopies: true, userID: 'owner', startDate,
      serviceName: ServiceNames.WahooAPI, providerEventID: wahoo.workoutID, providerEventIDField: 'serviceWorkoutID',
      providerEventSecondaryID: wahoo.wahooUserID, providerEventSecondaryIDField: 'serviceUserID', preferProviderIdentityEventID: true })).toBe(nativeID);
    expect((await wahooReservation.ref.get()).get(`providerIdentities.${nativeID}.settledDuplicateEventID`)).toBeUndefined();
    await wahoo.ref.update({ processed: false });
    // SAFETY: re-read the exact Wahoo fixture row for its new claim.
    const replay = (await wahoo.ref.get()).data() as WahooAPIWorkoutQueueItemInterface;
    expect(await processWahooWorkoutQueueItem({ ...replay, ref: wahoo.ref })).toBe(QueueResult.Processed);
    expect((await wahooReservation.ref.get()).get(`providerIdentities.${nativeID}.settledDuplicateEventID`)).toBe(retainedID);

    listGravelWorkout();
    mock.export.mockResolvedValue(cyclingTcx(100));
    const google = await discover();
    expect(await work(google)).toBe(QueueResult.Processed);
    expect((await google.ref.get()).data()).toMatchObject({ processed: true, retryCount: 0,
      resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: retainedID });
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    expect((await saved.get()).isEqual(before)).toBe(true);
    expect(mock.copy).toHaveBeenCalledTimes(1);
  }, 30000);

  it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI])(
    'settles a verified alternate %s identity without changing its replay ID', async serviceName => {
      const startDate = new Date(start);
      const bytes = syntheticProviderFit({ startMs: +startDate, sport: 2, sampled: true, distanceMeters: 100 });
      const wahoo = await queueWahooWorkout(bytes);
      expect(await processWahooWorkoutQueueItem(wahoo)).toBe(QueueResult.Processed);
      const [retained] = (await mock.db.collection('users/owner/events').get()).docs;
      // A collision can select a provider-specific ID for any of the legacy FIT providers.

      const request = { coordinateCrossProviderCopies: true, userID: 'owner', startDate, serviceName,
        providerEventID: 'copy-workout', providerEventIDField: 'serviceWorkoutID', preferProviderIdentityEventID: true };

      const reserved = await resolveProviderImportEventID(request);
      expect(reserved).not.toBe(retained.id);

      const provenance = { serviceName, toJSON: () => ({ serviceName, serviceUserID: 'owner-account', serviceUserName: 'owner-account',
        serviceOpenId: 'owner-account', serviceWorkoutID: 'copy-workout', serviceActivityFileID: 'copy-workout', serviceActivityFileType: 'FIT' }) };

      const verify = async () => {
        const fit = await EventImporterFIT.getFromArrayBuffer(Uint8Array.from(bytes).buffer);

        try {
          await setEvent('owner', reserved, fit, provenance, { data: bytes, extension: 'fit', startDate },
            undefined, undefined, undefined, { identityConflictSource: { bytes, format: 'fit' } });
        } catch (error) {
          if (error instanceof ProviderImportDuplicateError) return error;
          throw error;
        }

        throw new Error('Expected verified duplicate.');
      };

      let duplicate = await verify();
      const ref = mock.db.collection('providerCopyTestQueue').doc('copy');

      const row: Omit<COROSAPIWorkoutQueueItemInterface, 'ref'> = { id: ref.id, firebaseUserID: 'owner', openId: 'owner-account',
        workoutID: 'copy-workout', queueRevision: 'revision-1', dateCreated: Date.now(), retryCount: 0, processed: false,
        dispatchedToCloudTask: null };

      const item: COROSAPIWorkoutQueueItemInterface = { ...row, ref };

      await ref.set(row);
      const completion = { resultStatus: 'skipped', duplicateEventID: retained.id };
      const settle = (tx: admin.firestore.Transaction) => settleProviderImportDuplicateInTransaction(mock.db, tx, request, reserved, duplicate);

      const complete = () => updateToProcessed(item, undefined, completion, { userID: 'owner',
        isCurrent: current => current.workoutID === item.workoutID, beforeComplete: settle });

      if (serviceName === ServiceNames.COROSAPI) {
        expect(await claimCOROSEventWriteRevision(item, 'owner', 'worker')).toBe('claimed');
        expect(await completeCOROSEventWriteRevision(item, 'owner', 'worker', completion, settle)).toBe(QueueResult.Processed);
      } else {
        if (serviceName === ServiceNames.GarminAPI) {
          await retained.ref.update({ name: 'Owner changed the title after proof' });
          expect(await complete()).toBe(QueueResult.Failed);
          expect((await ref.get()).get('processed')).toBe(false);
          duplicate = await verify();
        }

        expect(await complete()).toBe(QueueResult.Processed);
      }

      const [reservation] = (await mock.db.collection(`users/owner/${PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION}`)
        .where('serviceName', '==', serviceName).get()).docs;

      expect(reservation.get(`providerIdentities.${reserved}`)).toMatchObject({ eventID: reserved, settledDuplicateEventID: retained.id });
      expect((await ref.get()).get('processed')).toBe(true);

      const third = await resolveProviderImportEventID({ coordinateCrossProviderCopies: true, userID: 'owner', startDate,
        serviceName: ServiceNames.GoogleHealthAPI, providerEventID: '013', providerEventIDField: 'serviceWorkoutID' });

      expect(third).toBe(await generateEventID('owner', startDate));
      expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    }, 30000);

  it.each([
    { scenario: 'same bucket ID changes after proof', alternate: false, failCompletion: false },
    { scenario: 'alternate Wahoo ID changes after proof', alternate: true, failCompletion: false },
    { scenario: 'alternate Wahoo ID completion fails after staging', alternate: true, failCompletion: true },
  ])('retries Google alias settlement when $scenario', async ({ alternate, failCompletion }) => {
    const startDate = new Date(start);
    const bytes = syntheticProviderFit({ startMs: +startDate, sport: 2, sampled: true, distanceMeters: 100 });
    const events = mock.db.collection('users/owner/events');

    if (alternate) {
      const wahoo = await queueWahooWorkout(bytes);
      expect(await processWahooWorkoutQueueItem(wahoo)).toBe(QueueResult.Processed);
    } else {
      const fit = await EventImporterFIT.getFromArrayBuffer(Uint8Array.from(bytes).buffer);
      const provenance = new GarminAPIEventMetaData('garmin-account', 'garmin-workout', 'FIT', false, +startDate / 1000, startDate);
      await setEvent('owner', await generateEventID('owner', startDate), fit, provenance, { data: bytes, extension: 'fit', startDate });
    }

    const [retained] = (await events.get()).docs;
    listGravelWorkout();
    mock.export.mockResolvedValue(cyclingTcx(100));
    const item = await discover();
    const realWrite = utils.setEvent;
    const realTransaction = mock.db.runTransaction.bind(mock.db);
    const completionStaged = vi.fn();
    const expectedName = failCompletion ? retained.get('name') : 'Owner edit after copy proof';

    const interception = vi.spyOn(utils, 'setEvent').mockImplementationOnce(async (...args) => {
      try {
        return await realWrite(...args);
      } catch (error) {
        if (!(error instanceof ProviderImportDuplicateError)) throw error;

        if (failCompletion) {
          vi.spyOn(mock.db, 'runTransaction').mockImplementationOnce(async callback => realTransaction(async tx => {
            await callback(tx);
            completionStaged();
            throw new Error('Simulated completion failure before commit');
          }));
        } else {
          await retained.ref.update({ name: expectedName });
        }

        throw error;
      }
    });

    expect(await work(item)).toBe(QueueResult.RetryIncremented);
    expect(completionStaged).toHaveBeenCalledTimes(failCompletion ? 1 : 0);
    expect(interception).toHaveBeenCalledOnce();
    interception.mockRestore();
    expect((await googleImportIdentity('owner', item.ref.id).get()).exists).toBe(false);

    const [reservation] = (await mock.db.collection(`users/owner/${PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION}`)
      .where('serviceName', '==', service).get()).docs;

    expect(Object.values(reservation.get('providerIdentities'))).toEqual([
      expect.objectContaining({ eventID: await generateEventID('owner', startDate) }),
    ]);
    const queued = await item.ref.get();
    expect(queued.data()).toMatchObject({ processed: false, retryCount: 1, queueRevision: item.queueRevision,
      dispatchedToCloudTask: null });
    expect(queued.get('skippedReason')).toBeUndefined();
    expect(queued.get('duplicateEventID')).toBeUndefined();
    expect(queued.get('processingOwner')).toBeUndefined();
    expect(queued.get('processingLeaseExpiresAt')).toBeUndefined();
    expect(queued.get('processingRevision')).toBeUndefined();
    // SAFETY: this reads the same admitted Google queue revision after its guarded retry releases the lease.
    const retry = queued.data() as GoogleHealthWorkoutQueueItem;
    expect(await work({ ...retry, ref: item.ref })).toBe(QueueResult.Processed);
    expect((await item.ref.get()).data()).toMatchObject({ processed: true, retryCount: 1,
      resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: retained.id });
    expect((await googleImportIdentity('owner', item.ref.id).get()).get('eventID')).toBe(retained.id);
    expect((await retained.ref.get()).get('name')).toBe(expectedName);
    expect((await events.get()).size).toBe(1);
  }, 30000);

  it('only persists one event when Wahoo and Google workers import concurrently', async () => {
    listGravelWorkout();
    const original = cyclingTcx(100);
    mock.export.mockResolvedValue(original);
    mock.streamOriginal.mockImplementation(() => Readable.from([original]));
    const google = await discover();
    const wahoo = await queueWahooWorkout(syntheticProviderFit({ startMs: +new Date(start), sport: 2, sampled: true, distanceMeters: 100 }));
    await Promise.all([work(google), processWahooWorkoutQueueItem(wahoo)]);
    // The losing reservation may be retried after the winning writer has completed.
    // SAFETY: these are the two exact queue documents created by the admission helpers above.
    const currentGoogle = (await google.ref.get()).data() as GoogleHealthWorkoutQueueItem;

    if (!currentGoogle.processed) expect(await work({ ...currentGoogle, ref: google.ref })).toBe(QueueResult.Processed);
    // SAFETY: read back the exact Wahoo fixture queue document.
    const currentWahoo = (await wahoo.ref.get()).data() as WahooAPIWorkoutQueueItemInterface;

    if (!currentWahoo.processed) expect(await processWahooWorkoutQueueItem({ ...currentWahoo, ref: wahoo.ref })).toBe(QueueResult.Processed);
    const results = await mock.db.getAll(google.ref, wahoo.ref);
    const [retained] = (await mock.db.collection('users/owner/events').get()).docs;
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    expect((await mock.db.collection('users/owner/activities').get()).size).toBe(1);
    expect(results.every(row => row.get('processed') === true)).toBe(true);
    expect(results.filter(row => row.get('skippedReason') === 'cross_provider_duplicate')).toHaveLength(1);
    expect(results.find(row => row.get('skippedReason') === 'cross_provider_duplicate')?.get('duplicateEventID')).toBe(retained.id);
    expect(mock.copy).toHaveBeenCalledTimes(1);
  }, 30000);

  it('leaves failed work available for a later retry', async () => {
    const item = await discover();
    mock.export.mockResolvedValue(Buffer.from('<broken>'));
    expect(await work(item)).toBe(QueueResult.MovedToDLQ);
    const runId = item.connectionHistoryRunId;
    const run = mock.db.doc(CONNECTION_HISTORY_COLLECTION + '/' + runId);
    // Replay the page as if discovery stopped before saving its receipt.
    await processConnectionHistoryRun(runId, '0');
    expect(mock.dispatch).toHaveBeenCalledTimes(1);
    expect((await item.ref.get()).exists).toBe(false);
    await run.update({ nextAttemptAt: 0 });
    await processConnectionHistoryRun(runId, '1');
    expect((await run.get()).data()).toMatchObject({ failed: true, processed: true });
    // SAFETY: the callable uses only App Check, UID and the requested run ID from the synthetic request.
    const request = { app: { appId: 'demo' }, auth: { uid: 'owner' }, data: { runId } } as Parameters<typeof retryConnectionHistoryImport.run>[0];
    expect((await run.get()).data()?.processed).toBe(true);
    expect((await item.ref.get()).exists).toBe(false);
    expect((await mock.db.doc('failed_jobs/' + item.id).get()).exists).toBe(true);

    await retryConnectionHistoryImport.run(request);
    const restored = (await item.ref.get()).data();
    expect(restored).toMatchObject({ processed: false, dispatchedToCloudTask: null });
    expect(restored?.queueRevision).not.toBe(item.queueRevision);
  }, 30000);

  it('refreshes once and preserves owner edits and identity on a later manual import', async () => {
    const item = await discover();
    mock.export.mockRejectedValueOnce(new GoogleHealthError('expired')).mockResolvedValue(tcx(track));
    expect(await work(item)).toBe(QueueResult.Processed);
    expect(tokens.getTokenData).toHaveBeenCalledWith(expect.anything(), service, true, { opaqueTelemetry: true });
    const before = (await mock.db.collection('users/owner/events').get()).docs[0];
    const activityID = (await mock.db.collection('users/owner/activities').get()).docs[0].id;
    await before.ref.update({ name: 'Owner edit' });
    // Ask for the same dates after the coordinator finishes and the cooldown expires.
    await mock.db.doc('users/owner/meta/' + service).update({
      'connectionHistoryImport.active': false, connectionHistoryReservationExpiresAt: 0, didLastHistoryImport: Date.now() - 86400000,
    });
    const again = await discover();
    expect(again.id).toBe(item.id);
    expect(again.queueRevision).not.toBe(item.queueRevision);
    expect(await work(again)).toBe(QueueResult.Processed);
    const events = await mock.db.collection('users/owner/events').get();
    expect(events.docs.map(doc => doc.id)).toEqual([before.id]);
    expect(events.docs[0].data()).toMatchObject({ name: 'Owner edit', privateWorkout: true, privacy: 'private' });
    expect((await mock.db.collection('users/owner/activities').get()).docs.map(doc => doc.id)).toEqual([activityID]);
  }, 30000);

  it('keeps the verified sport when a later listing omits it and accepts an explicit correction', async () => {
    const bytes = Buffer.from(tcx(track).toString().replace('Sport="Running"', 'Sport="Other"'));
    mock.export.mockResolvedValue(bytes);

    async function importSport(exerciseType: string | undefined) {
      mock.list.mockResolvedValue({ points: [{ id: '013', dataSource: { platform: 'HEALTH_KIT' },
        exercise: { exerciseType, interval: { startTime: start, endTime: '2026-03-01T10:01:00Z' } } }] });
      const item = await discover();
      expect(await work(item)).toBe(QueueResult.Processed);
      await mock.db.doc('users/owner/meta/' + service).update({
        'connectionHistoryImport.active': false, connectionHistoryReservationExpiresAt: 0, didLastHistoryImport: Date.now() - 86400000,
      });
    }

    await importSport('WALKING');
    const [saved] = (await mock.db.collection('users/owner/events').get()).docs;
    const [activity] = (await mock.db.collection('users/owner/activities').get()).docs;
    await saved.ref.update({ name: 'Owner edit' });

    for (const [incoming, expected, sport] of [[undefined, 'WALKING', 'Walking'], ['HIKING', 'HIKING', 'Hiking']] as const) {
      await importSport(incoming);
      expect((await activity.ref.get()).data()).toMatchObject({ type: sport, sourceIdentity: { importedType: sport } });
      const event = (await saved.ref.get()).data();
      expect(event).toMatchObject({ name: 'Owner edit', privateWorkout: true, privacy: 'private',
        originalFile: { path: saved.data().originalFile.path, googleHealthExerciseType: expected } });
      expect(event?.originalFiles[0]).toEqual(event?.originalFile);
      expect((await saved.ref.collection('metaData').doc(service).get()).get('exerciseType')).toBe(expected);
    }

    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
    expect((await mock.db.collection('users/owner/activities').get()).size).toBe(1);
    expect(mock.export).toHaveBeenCalledTimes(3);
  }, 30000);

  it('releases the lease after throttling without saving private provider errors', async () => {
    const item = await discover();
    mock.export.mockRejectedValueOnce(new GoogleHealthError('rate_limit'));
    expect(await work(item)).toBe(QueueResult.RetryIncremented);
    const row = (await item.ref.get()).data();
    expect(row).toMatchObject({ processed: false, retryCount: 1 });
    expect(row?.processingOwner).toBeUndefined();
    expect(mock.save).not.toHaveBeenCalled();
  }, 15000);

  it('saves only the partial TCX when the regular export has staggered coordinates and no other readings', async () => {
    const item = await discover();
    const partial = tcx(track);
    mock.export.mockResolvedValueOnce(tcx(`<Track>
      <Trackpoint><Time>${start}</Time><Position><LatitudeDegrees>51.5</LatitudeDegrees></Position></Trackpoint>
      <Trackpoint><Time>2026-03-01T10:00:01Z</Time><Position><LongitudeDegrees>-0.1</LongitudeDegrees></Position></Trackpoint>
    </Track>`)).mockResolvedValueOnce(partial);

    await item.ref.update({ hasGps: true });
    expect(await work(item)).toBe(QueueResult.Processed);
    expect(mock.export.mock.calls).toEqual([['013', false], ['013', true]]);
    expect(mock.save).toHaveBeenCalledExactlyOnceWith(partial, expect.anything());
    const [saved] = (await mock.db.collection('users/owner/events').get()).docs;
    const metadata = await saved.ref.collection('metaData').doc(service).get();
    expect(metadata.get('samples')).toEqual({ 'Heart Rate': 2 });
  }, 15000);

  it('saves a sampled partial export when the standard timed summary is malformed', async () => {
    const item = await discover();
    const invalid = Buffer.from(tcx().toString().replace('<DistanceMeters>100', '<DistanceMeters>-10'));
    const partial = tcx(track);

    mock.export.mockResolvedValueOnce(invalid).mockResolvedValueOnce(partial);
    await item.ref.update({ hasGps: true });
    expect(await work(item)).toBe(QueueResult.Processed);
    expect(mock.export.mock.calls).toEqual([['013', false], ['013', true]]);
    expect(mock.save).toHaveBeenCalledExactlyOnceWith(partial, expect.anything());
    const [saved] = (await mock.db.collection('users/owner/events').get()).docs;
    expect((await saved.ref.collection('metaData').doc(service).get()).get('samples')).toEqual({ 'Heart Rate': 2 });
    expect((await item.ref.get()).get('resultStatus')).toBe('success');
  }, 15000);

  it('saves a summary-only history workout and preserves it through reparse, detailed upgrade and downgrade', async () => {
    const item = await discover();

    const bytes = tcx(`<Track><Trackpoint><Time>${start}</Time></Trackpoint>
      <Trackpoint><Time>2026-03-01T10:01:00Z</Time></Trackpoint></Track>`);

    mock.export.mockResolvedValue(bytes);
    expect(await work(item)).toBe(QueueResult.Processed);
    expect((await item.ref.get()).data()).toMatchObject({ processed: true, resultStatus: 'success' });
    const [saved] = (await mock.db.collection('users/owner/events').get()).docs;
    const [activity] = (await mock.db.collection('users/owner/activities').get()).docs;
    const metadata = saved.ref.collection('metaData').doc(service);
    expect(saved.data()).toMatchObject({ privateWorkout: true, privacy: 'private', originalFile: { googleHealthExerciseType: 'RUNNING' } });
    expect(activity.data()).toMatchObject({ privateWorkout: true, type: 'Running', stats: { Duration: 60, Distance: 100 } });
    expect(activity.data()).not.toHaveProperty('streams');
    expect(saved.data()).not.toHaveProperty('activities');
    expect((await metadata.get()).get('samples')).toEqual({});
    expect(mock.save).toHaveBeenCalledExactlyOnceWith(bytes, expect.anything());
    await saved.ref.update({ name: 'Owner edit' });
    mock.download.mockResolvedValue([bytes]);
    expect(await reparseEventFromOriginalFiles('owner', saved.id, { mode: 'reimport' })).toMatchObject({
      status: 'completed', staleActivitiesDeleted: 0, parsedActivitiesCount: 1,
    });
    expect((await activity.ref.get()).exists).toBe(true);
    expect((await saved.ref.get()).get('name')).toBe('Owner edit');

    // The usual live notification upgrades a completed history import with the same provider identity.
    vi.spyOn(GoogleHealthClient.prototype, 'reconcileExercises').mockResolvedValue({ points: [], nextPageToken: '' });
    await discoverGoogleChanges(await notify());
    mock.export.mockResolvedValue(tcx(track));
    expect(await work(await liveRow())).toBe(QueueResult.Processed);
    expect((await metadata.get()).get('samples')).toEqual({ 'Heart Rate': 2 });
    const upgraded = (await saved.ref.get()).data();
    expect(upgraded).toMatchObject({ name: 'Owner edit', privateWorkout: true, privacy: 'private' });
    expect(upgraded?.originalFile.path).not.toBe(saved.get('originalFile.path'));
    expect((await mock.db.collection('users/owner/activities').get()).docs.map(doc => doc.id)).toEqual([activity.id]);

    // A poorer export may not overwrite the retained detailed recording after retries.
    await discoverGoogleChanges(await notify());
    mock.export.mockResolvedValue(bytes);
    expect(await work(await liveRow())).toBe(QueueResult.RetryIncremented);
    expect(await work(await liveRow())).toBe(QueueResult.RetryIncremented);
    expect(await work(await liveRow())).toBe(QueueResult.MovedToDLQ);
    expect((await saved.ref.get()).get('originalFile.path')).toBe(upgraded?.originalFile.path);
    expect((await metadata.get()).get('samples')).toEqual({ 'Heart Rate': 2 });
    expect((await mock.db.collection('users/owner/events').get()).size).toBe(1);
  }, 30000);

  it.each([
    { name: 'dated lapless export', bytes: laplessTcx() },
    { name: 'summary with only unowned timing', bytes: Buffer.from(tcx(`<Extensions><Lap xmlns="urn:test" StartTime="${start}">
      <Track><Trackpoint><Time>${start}</Time></Trackpoint></Track></Lap></Extensions>`).toString().replace(` StartTime="${start}"`, '')) },
  ])('acknowledges a $name without writing a recording', async ({ bytes }) => {
    const item = await discover();
    mock.export.mockResolvedValue(bytes);
    expect(await work(item)).toBe(QueueResult.Processed);
    expect((await item.ref.get()).data()?.skippedReason).toBe('google_summary_only');
    expect((await mock.db.collection('users/owner/events').get()).empty).toBe(true);
    expect(mock.save).not.toHaveBeenCalled();
  }, 15000);

  it.each([
    { name: 'malformed later lap', bytes: Buffer.from(tcx().toString().replace('</Activity>',
      '<Lap StartTime="2026-03-01T10:02:00Z"><TotalTimeSeconds>-1</TotalTimeSeconds><DistanceMeters>25</DistanceMeters></Lap></Activity>')) },
    { name: 'negative summary distance', bytes: Buffer.from(tcx().toString().replace('<DistanceMeters>100', '<DistanceMeters>-10')) },
  ])('dead-letters a $name without saving any part of the summary', async ({ bytes }) => {
    const item = await discover();
    mock.export.mockResolvedValue(bytes);
    expect(await work(item)).toBe(QueueResult.MovedToDLQ);
    expect((await mock.db.doc('failed_jobs/' + item.id).get()).get('context')).toBe('INVALID_GOOGLE_HEALTH_RECORDING');
    expect((await mock.db.collection('users/owner/events').get()).empty).toBe(true);
    expect(mock.save).not.toHaveBeenCalled();
  }, 15000);
  it('stops stale tasks and rechecks the credential before persisting a download', async () => {
    const item = await discover();
    expect(await work({ ...item, queueRevision: 'stale' })).toBe(QueueResult.Processed);
    expect(mock.export).not.toHaveBeenCalled();
    mock.export.mockImplementationOnce(async () => {
      await mock.db.doc(GOOGLE_HEALTH_TOKENS + '/owner').update({ activeOAuthCredentialGeneration: 'replaced' });

      return tcx(track);
    });
    await work(item);
    expect(mock.save).not.toHaveBeenCalled();
    expect((await item.ref.get()).data()?.skippedReason).toBe('connection_history_superseded');
  }, 15000);
});
