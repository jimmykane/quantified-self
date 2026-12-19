import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import * as rollout from '../../../shared/google-health';
import * as queue from '../queue';
import * as tokens from '../tokens';
import { ACTIVITY_SCOPE, GoogleHealthClient, GoogleHealthError, LOCATION_SCOPE } from './client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

vi.unmock('firebase-admin');

import { ServiceNames } from '@sports-alliance/sports-lib';
import { startManualActivityHistory } from '../connection-history/manual-activity';
import { CONNECTION_HISTORY_COLLECTION, type ConnectionHistoryRun } from '../connection-history/model';
import { historyExecution, withHistoryQueueExecution } from '../connection-history/execution';
import type { GoogleHealthWorkoutQueueItem } from '../queue/queue-item.interface';
import { QueueResult } from '../queue-utils';
import { GOOGLE_HEALTH_TOKENS, GOOGLE_HEALTH_WORKOUT_QUEUE } from './constants';
import { importGoogleHealthPage } from './history';
import { processGoogleHealthWorkout } from './processor';

const mock = {
  get db() { return admin.firestore(); },
  dispatch: vi.fn(), list: vi.fn(), export: vi.fn(), save: vi.fn(), copy: vi.fn(), delete: vi.fn(),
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

const service = ServiceNames.GoogleHealthAPI;
const key = 'b'.repeat(64);

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('Google Health history and worker transactions', () => {
  if (process.env.FIRESTORE_EMULATOR_HOST && !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST)) {
    throw new Error('Loopback emulator required');
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    admin.initializeApp({ projectId: 'demo-google-history-' + randomUUID().slice(0, 7), storageBucket: 'demo.invalid' });
    vi.spyOn(rollout, 'GOOGLE_HEALTH_IMPORT_ENABLED', 'get').mockReturnValue(true);
    vi.spyOn(queue, 'dispatchConnectionHistoryWorkoutBatch').mockImplementation(mock.dispatch);
    vi.spyOn(GoogleHealthClient.prototype, 'listExercises').mockImplementation(mock.list);
    vi.spyOn(GoogleHealthClient.prototype, 'exportTcx').mockImplementation(mock.export);
    vi.spyOn(tokens, 'getTokenData').mockResolvedValue({
      serviceName: service, accessToken: 'test', refreshToken: 'test', expiresAt: Date.now() + 3600000,
      healthUserId: 'health-user', googleHealthAccountKey: key, scope: ACTIVITY_SCOPE + ' ' + LOCATION_SCOPE,
      dateCreated: 0, dateRefreshed: 0, id: key,
    });
    const auth = admin.auth();
    vi.spyOn(auth, 'getUser').mockImplementation(vi.fn().mockResolvedValue({ customClaims: { stripeRole: 'pro' } }));
    const storage = admin.storage();
    vi.spyOn(storage, 'bucket').mockImplementation(vi.fn().mockReturnValue({
      name: 'demo', file: (path: string) => ({ path, save: mock.save, copy: mock.copy, delete: mock.delete }),
    }));
    // Match the Functions bootstrap for optional Sports Lib creator fields.
    mock.db.settings({ ignoreUndefinedProperties: true });
    const batch = mock.db.batch();
    batch.set(mock.db.doc('users/owner'), { uid: 'owner' });
    batch.set(mock.db.doc('users/owner/meta/' + service), { connectionState: 'connected', connectionStateGeneration: 'active' });
    batch.set(mock.db.doc(GOOGLE_HEALTH_TOKENS + '/owner'), { activeOAuthCredentialGeneration: 'current' });
    batch.set(mock.db.doc(GOOGLE_HEALTH_TOKENS + '/owner/tokens/' + key), {
      tokenCredentialGeneration: 'current', googleHealthAccountKey: key,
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
    expect(mock.dispatch).toHaveBeenCalledWith(execution, [ref.id]);

    return { ...item, ref };
  }

  const work = (item: GoogleHealthWorkoutQueueItem) => withHistoryQueueExecution(item, () => processGoogleHealthWorkout(item));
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

  it('refreshes once and preserves owner edits and identity on a later manual import', async () => {
    const item = await discover();
    mock.export.mockRejectedValueOnce(new GoogleHealthError('expired')).mockResolvedValue(tcx(track));
    expect(await work(item)).toBe(QueueResult.Processed);
    expect(tokens.getTokenData).toHaveBeenCalledWith(expect.anything(), service, true, { opaqueTelemetry: true });
    const before = (await mock.db.collection('users/owner/events').get()).docs[0];
    const activityID = (await mock.db.collection('users/owner/activities').get()).docs[0].id;
    await before.ref.update({ name: 'Owner edit' });
    // Simulate the coordinator finishing its reservation, then ask for the same dates.
    await mock.db.doc('users/owner/meta/' + service).update({
      'connectionHistoryImport.active': false, connectionHistoryReservationExpiresAt: 0,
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

  it('releases the lease after throttling without saving private provider errors', async () => {
    const item = await discover();
    mock.export.mockRejectedValueOnce(new GoogleHealthError('rate_limit'));
    expect(await work(item)).toBe(QueueResult.RetryIncremented);
    const row = (await item.ref.get()).data();
    expect(row).toMatchObject({ processed: false, retryCount: 1 });
    expect(row?.processingOwner).toBeUndefined();
    expect(mock.save).not.toHaveBeenCalled();
  }, 15000);

  it('acknowledges summary-only exports without writing a recording', async () => {
    const item = await discover();
    mock.export.mockResolvedValue(tcx());
    expect(await work(item)).toBe(QueueResult.Processed);
    expect((await item.ref.get()).data()?.skippedReason).toBe('google_summary_only');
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
