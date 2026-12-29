import { PROVIDER_MAX_RETRY_COUNT } from '../shared/queue-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

const mocks = vi.hoisted(() => ({
  flushDerived: vi.fn(), replayFinalCommit: false, rejectFinalCommit: false, rows: new Map<string, any>(), pro: vi.fn(), routeEnqueue: vi.fn(), depth: vi.fn(), enqueue: vi.fn(), execute: vi.fn(), appCheck: vi.fn(), skip: vi.fn(), probe: vi.fn(), probeUnavailable: vi.fn(),
}));

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn() }));

vi.mock('./monitoring-probe', () => ({ historyProbeDue: (time: string) => time.endsWith(':00:00Z'), observeConnectionHistory: mocks.probe, recordHistoryProbeUnavailable: mocks.probeUnavailable }));

vi.mock('firebase-functions/v2/tasks', () => ({ onTaskDispatched: (_: unknown, handler: unknown) => handler }));

vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_: unknown, handler: unknown) => handler }));

vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_: unknown, handler: unknown) => handler }));

vi.mock('firebase-functions/v2/https', async original => ({ ...await original<any>(), onCall: (_: unknown, handler: unknown) => handler }));

vi.mock('../routes/route-sync-queue', () => ({ enqueueRouteSyncQueueItem: mocks.routeEnqueue }));

vi.mock('../utils', () => ({ hasProAccess: mocks.pro, enforceAppCheck: mocks.appCheck, ALLOWED_CORS_ORIGINS: [] }));

vi.mock('../config', () => ({ config: { cloudtasks: { workoutQueue: 'workout', sleepSyncQueue: 'sleep', garminHealthBackfillQueue: 'health', connectionHistoryQueue: 'history' } } }));

vi.mock('../secrets', () => ({ FUNCTION_SECRET_BINDINGS: { processConnectionHistoryTask: [] } }));

vi.mock('../shared/cloud-tasks', () => ({ enqueueConnectionHistoryTask: mocks.enqueue, getCloudTaskQueueDepthForQueue: mocks.depth }));

vi.mock('../derived-metrics/derived-metrics.service', () => ({ flushPendingDerivedMetricsAfterHistory: mocks.flushDerived }));

vi.mock('../queue-utils', () => ({ markQueueItemSkipped: mocks.skip }));

vi.mock('./adapters', () => ({ executeHistoryOperation: mocks.execute, historyAdmissionQueue: () => ({ taskQueue: 'workout', collection: 'workoutQueue' }), historySleepProvider: () => 'garmin', historyCooldownUntil: (_: unknown, meta: any) => Number(meta?.testCooldownUntil || 0), isHistoryWindowTooLarge: () => false,
  HistorySkippedError: class HistorySkippedError extends Error {} }));

vi.mock('firebase-admin', () => {
  const doc = (path: string): any => ({ path, id: path.split('/').at(-1), parent: { id: path.split('/').at(-2) },
    collection: (name: string) => collection(`${path}/${name}`), get: async () => snapshot(path) });
  const snapshot = (path: string) => ({ exists: mocks.rows.has(path), data: () => structuredClone(mocks.rows.get(path)), ref: doc(path), id: path.split('/').at(-1) });
  const collection = (path: string): any => {
    const query: any = { doc: (id: string) => doc(`${path}/${id}`), where: () => query, orderBy: () => query, limit: () => query,
      count: () => ({ get: async () => ({ data: () => ({ count: 0 }) }) }),
      get: async () => ({ docs: [...mocks.rows.keys()].filter(key => key.startsWith(`${path}/`) && !mocks.rows.get(key).processed).map(snapshot) }) };
    return query;
  };
  const db = { doc, collection, getAll: async (...refs: any[]) => refs.map(ref => snapshot(ref.path)),
    runTransaction: async (work: any) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const writes: (() => void)[] = []; let finalCommit = false;
        const set = (ref: any, data: any, options?: any) => {
          if (ref.path.startsWith('connectionHistoryImports/') && data.revision === 1 && data.processed === true) finalCommit = true;
          writes.push(() => mocks.rows.set(ref.path, options?.merge ? { ...mocks.rows.get(ref.path), ...structuredClone(data) } : structuredClone(data)));
        };
        const result = await work({ get: async (ref: any) => { if (writes.length) throw new Error('Read after write'); return snapshot(ref.path); }, set,
          update: (ref: any, data: any) => set(ref, data, { merge: true }), delete: (ref: any) => writes.push(() => { mocks.rows.delete(ref.path); }) });
        if (mocks.replayFinalCommit && finalCommit) { mocks.replayFinalCommit = false; continue; }
        if (mocks.rejectFinalCommit && finalCommit) throw new Error('PRIVATE_COMMIT_FAILURE');
        writes.forEach(write => write()); return result;
      }
      throw new Error('Unexpected transaction attempts');
    } };
  return { firestore: () => db };
});

import { ServiceNames } from '@sports-alliance/sports-lib';
import * as logger from 'firebase-functions/logger';
import { GOOGLE_HEALTH_TOKENS, GOOGLE_HEALTH_WORKOUT_QUEUE } from '../google-health/constants';
import { CONNECTION_HISTORY_COLLECTION, MAX_ISOLATED_HISTORY_FAILURES, createHistoryRun, historyOperationKey, historyProjection, type ConnectionHistoryRun } from './model';
import { processConnectionHistoryRun, observeHistoryChildren, dispatchConnectionHistoryRun, retryConnectionHistoryImport, classifyHistoryFailure, processConnectionHistoryTask, recoverConnectionHistoryImports, onConnectionHistoryImportWritten } from './tasks';
import { historyExecution, HistoryLifecycleChangedError, HistoryUnavailableError, withHistoryQueueExecution } from './execution';
import type { QueueItemInterface } from '../queue/queue-item.interface';
import type { QueueResult } from '../queue-utils';
import { currentHistoryExecution, withHistoryExecution } from './context';

const now = Date.parse('2026-09-14T12:00:00Z');
const runId = '11111111-1111-4111-8111-111111111111';
let run: ConnectionHistoryRun;
const path = () => `${CONNECTION_HISTORY_COLLECTION}/${run.id}`;
const saved = () => mocks.rows.get(path()) as ConnectionHistoryRun;

beforeEach(() => {
  mocks.replayFinalCommit = false; mocks.rejectFinalCommit = false; vi.restoreAllMocks(); vi.clearAllMocks(); vi.spyOn(Date, 'now').mockReturnValue(now); mocks.rows.clear();
  mocks.probe.mockReset().mockResolvedValue(undefined); mocks.probeUnavailable.mockReset();
  mocks.pro.mockReset().mockResolvedValue(true); mocks.depth.mockReset().mockResolvedValue(0); mocks.enqueue.mockReset().mockResolvedValue(true); mocks.appCheck.mockReset();
  mocks.routeEnqueue.mockReset().mockResolvedValue({ enqueued: false });
  mocks.skip.mockReset().mockResolvedValue('PROCESSED');
  run = createHistoryRun('owner', ServiceNames.WahooAPI, { requested: true, rangePreset: '30_days', runId, tokenPath: 'wahooAPIAccessTokens/owner/tokens/account', rootPath: 'wahooAPIAccessTokens/owner', providerUserId: 'account', credentialGeneration: 'credential' }, 'connection', now);
  mocks.rows.set(path(), run); mocks.rows.set('users/owner', { uid: 'owner' });
  mocks.rows.set(run.rootPath, { activeOAuthCredentialGeneration: 'credential' }); mocks.rows.set(run.tokenPath, { tokenCredentialGeneration: 'credential' });
  mocks.rows.set(`users/owner/meta/${run.serviceName}`, { connectionState: 'connected', connectionStateGeneration: 'connection' });
  mocks.execute.mockReset().mockResolvedValue({ count: 0, nextStartMs: now + 1000, nextPage: 1 });
});

afterEach(() => vi.unstubAllEnvs());

const signals = () => [...vi.mocked(logger.info).mock.calls, ...vi.mocked(logger.warn).mock.calls]
  .filter(([, fields]) => fields?.telemetryVersion === 1).map(([, fields]) => fields);

describe('independent Suunto history lifecycle snapshots', () => {
  beforeEach(() => {
    run.serviceName = ServiceNames.SuuntoApp;
    run.rootPath = 'suuntoAppAccessTokens/owner'; run.tokenPath = `${run.rootPath}/tokens/account`;
    run.rootOAuthCredentialGeneration = 'retained-root'; run.steps = run.steps.slice(0, 1);
    mocks.rows.set(path(), run);
    mocks.rows.set(run.rootPath, { activeOAuthCredentialGeneration: 'retained-root' });
    mocks.rows.set(run.tokenPath, { tokenCredentialGeneration: 'credential' });
    mocks.rows.set(`users/owner/meta/${run.serviceName}`, { connectionState: 'connected', connectionStateGeneration: 'connection' });
  });
  it('runs the coordinator and fences downstream writes with each original generation', async () => {
    const execution = historyExecution(run, []);
    expect(execution.requiredDocumentFieldValues.slice(0, 2)).toEqual([
      { documentRef: expect.objectContaining({ path: run.rootPath }), expectedFields: { activeOAuthCredentialGeneration: 'retained-root' } },
      { documentRef: expect.objectContaining({ path: run.tokenPath }), expectedFields: { tokenCredentialGeneration: 'credential' } },
    ]);
    await execution.beforeRequest();
    await processConnectionHistoryRun(run.id, '0');
    expect(mocks.execute).toHaveBeenCalledOnce(); expect(saved()).toMatchObject({ processed: true, rootOAuthCredentialGeneration: 'retained-root' });
  });
  it('retries a malformed Suunto history response at the minimum window and resumes the same cursor', async () => {
    const cursor = run.steps[0].nextStartMs;
    run.steps[0].windowDays = 1;
    mocks.execute.mockRejectedValueOnce(new Error('Suunto workout history returned an invalid response.'));

    await processConnectionHistoryRun(run.id, '0');

    const retry = saved();
    expect(retry.processed).toBe(false);
    expect(retry.steps[0]).toMatchObject({ status: 'retrying', done: false, retryCount: 1, windowDays: 1, nextStartMs: cursor });
    expect(retry.nextAttemptAt).toBeGreaterThan(now);
    expect(signals()).toContainEqual({ telemetryVersion: 1, event: 'operation_retry', provider: 'suunto' });

    vi.mocked(Date.now).mockReturnValue(retry.nextAttemptAt);
    mocks.execute.mockImplementationOnce(async (_run, step) => {
      expect(step).toMatchObject({ nextStartMs: cursor, windowDays: 1 });

      return { count: 0, nextStartMs: run.endMs + 1000, nextPage: 1 };
    });
    await processConnectionHistoryRun(run.id, String(retry.revision));

    expect(saved()).toMatchObject({ processed: true, steps: [{ done: true, status: 'processed', retryCount: 0 }] });
  });

  it('permits completed activity refetch only for the server-owned manual custom range', () => {
    expect(historyExecution(run, []).reimportCompletedActivities).toBe(false);
    expect(historyExecution({ ...run, rangePreset: 'custom' }, []).reimportCompletedActivities).toBe(true);
    expect(historyProjection({ ...run, rangePreset: 'custom' })).not.toHaveProperty('reimportCompletedActivities');
  });
  it('allows the exact queued child without borrowing a replacement account', async () => {
    const operation = vi.fn(async () => 'PROCESSED' as QueueResult);

    const item = { connectionHistoryRunId: run.id, firebaseUserID: 'owner', sourceServiceName: ServiceNames.SuuntoApp,
      providerUserId: 'account' } as QueueItemInterface;

    await withHistoryQueueExecution(item, operation);
    expect(operation).toHaveBeenCalledOnce(); expect(mocks.skip).not.toHaveBeenCalled();
    mocks.rows.get(run.tokenPath).tokenCredentialGeneration = 'new-token';
    operation.mockClear(); await withHistoryQueueExecution(item, operation);
    expect(operation).not.toHaveBeenCalled(); expect(mocks.skip).toHaveBeenCalledOnce();
  });
  it('resumes a failed run with both original generations intact', async () => {
    run.processed = true; run.failed = true;
    Object.assign(run.steps[0], { status: 'failed', done: true, retryCount: PROVIDER_MAX_RETRY_COUNT });
    const retry = retryConnectionHistoryImport as unknown as (request: { auth: { uid: string }; data: { runId: string } }) => Promise<unknown>;
    await retry({ auth: { uid: 'owner' }, data: { runId: run.id } });
    expect(saved()).toMatchObject({ processed: false, credentialGeneration: 'credential', rootOAuthCredentialGeneration: 'retained-root',
      steps: [{ status: 'queued', done: false, retryCount: 0 }] });
    await historyExecution(saved(), []).beforeRequest();
  });
  it.each(['root', 'token', 'connection', 'disconnect', 'deleted', 'pro', 'legacy run', 'other provider'])(
    'stops provider work after %s changes', async change => {
      if (change === 'root') mocks.rows.get(run.rootPath).activeOAuthCredentialGeneration = 'new-root';

      if (change === 'token') mocks.rows.get(run.tokenPath).tokenCredentialGeneration = 'new-token';

      if (change === 'connection') mocks.rows.get(`users/owner/meta/${run.serviceName}`).connectionStateGeneration = 'new-connection';

      if (change === 'disconnect') mocks.rows.get(run.rootPath).disconnectGeneration = 'disconnect';

      if (change === 'deleted') mocks.rows.set('userDeletionTombstones/owner', {});

      if (change === 'pro') mocks.pro.mockResolvedValue(false);

      if (change === 'legacy run') delete run.rootOAuthCredentialGeneration;

      if (change === 'other provider') run.serviceName = ServiceNames.WahooAPI;
      await expect(historyExecution(run, []).beforeRequest()).rejects.toBeInstanceOf(HistoryLifecycleChangedError);
      expect(mocks.execute).not.toHaveBeenCalled();
    });
  it('rejects a root change between provider I/O and the final checkpoint', async () => {
    mocks.execute.mockImplementationOnce(async () => {
      mocks.rows.get(run.rootPath).activeOAuthCredentialGeneration = 'new-root';

      return { count: 2, nextStartMs: now + 1000, nextPage: 1 };
    });
    await processConnectionHistoryRun(run.id, '0');
    expect(saved().steps[0].count).toBe(0);
  });
});

describe('durable history coordinator', () => {
  it('finishes an empty import and projects only safe progress', async () => {
    await processConnectionHistoryRun(run.id, '0'); expect(saved().processed).toBe(true);
    const meta = mocks.rows.get(`users/owner/meta/${run.serviceName}`);
    expect(meta.connectionHistoryImport.steps[0].status).toBe('processed'); expect(JSON.stringify(meta)).not.toContain('credential');
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });
  it('projects Garmin’s specific missing-permission guidance without scheduling a retry', async () => {
    const rootPath = 'garminAPITokens/owner';
    const tokenPath = `${rootPath}/tokens/account`;
    run = createHistoryRun('owner', ServiceNames.GarminAPI, { requested: true, rangePreset: '30_days', runId,
      rootPath, tokenPath, providerUserId: 'account', credentialGeneration: 'credential' }, 'connection', now);
    run.steps = run.steps.filter(step => step.id === 'activities');
    const metaPath = `users/owner/meta/${run.serviceName}`;
    mocks.rows.set(path(), run);
    mocks.rows.set(rootPath, { activeOAuthCredentialGeneration: 'credential' });
    mocks.rows.set(tokenPath, { tokenCredentialGeneration: 'credential' });
    mocks.rows.set(metaPath, { connectionState: 'connected', connectionStateGeneration: 'connection' });
    const message = 'In Garmin Connect, open Connected Apps → Quantified Self and enable Historical Data Export.';
    mocks.execute.mockRejectedValueOnce(new HistoryUnavailableError(message));

    await processConnectionHistoryRun(run.id, '0');

    expect(saved()).toMatchObject({ processed: true, failed: false, steps: [{ status: 'skipped', retryCount: 0 }] });
    expect(mocks.rows.get(metaPath).connectionHistoryImport).toMatchObject({ active: false, canRetry: false,
      steps: [{ status: 'skipped', message }] });
  });
  it.each([401, 403])('keeps reconnect guidance when provider authorization returns %i', statusCode => {
    expect(classifyHistoryFailure({ statusCode })).toEqual({ kind: 'skip',
      message: 'Permission is missing or authorization expired. Reconnect to enable this history.' });
  });
  it('preserves child cutoff evidence committed after the coordinator loaded its snapshot without projecting it', async () => {
    const cutoffs = { dailies: { minimumStartMs: now - 1000, observedAtMs: now } };
    mocks.execute.mockImplementationOnce(async () => {
      mocks.rows.get(path()).garminHealthBackfillCutoffs = cutoffs;

      return { count: 0, nextStartMs: now + 1000, nextPage: 1 };
    });
    await processConnectionHistoryRun(run.id, '0');
    expect(saved().garminHealthBackfillCutoffs).toEqual(cutoffs);
    expect(mocks.rows.get(`users/owner/meta/${run.serviceName}`).connectionHistoryImport.garminHealthBackfillCutoffs).toBeUndefined();
  });
  it('saves the same checkpoint when Firestore retries the completion transaction', async () => {
    mocks.replayFinalCommit = true;
    await processConnectionHistoryRun(run.id, '0');
    expect(saved()).toMatchObject({ processed: true, revision: 1 });
    expect(saved().leaseOwner).toBeUndefined();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(signals().filter(fields => fields.event === 'checkpoint')).toHaveLength(1);
  });
  it('ignores duplicate task revisions and active leases', async () => {
    await processConnectionHistoryRun(run.id, 'old'); expect(mocks.execute).not.toHaveBeenCalled();
    run.leaseOwner = 'other'; run.leaseExpiresAt = now + 60000;
    await processConnectionHistoryRun(run.id, '0'); expect(mocks.execute).not.toHaveBeenCalled();
  });
  it('defers full downstream queues without spending retries', async () => {
    mocks.depth.mockResolvedValue(500); await processConnectionHistoryRun(run.id, '0');
    expect(saved().steps[0].retryCount).toBe(0); expect(saved().nextAttemptAt).toBe(now + 60000); expect(mocks.execute).not.toHaveBeenCalled();
    expect(signals()).toEqual([{ telemetryVersion: 1, event: 'checkpoint', provider: 'wahoo', outcome: 'active' }]);
  });
  it('recovers a completed operation receipt even at capacity without calling the provider again', async () => {
    run.lastOperation = { key: JSON.stringify(['activities', 1, run.startMs, 30, 1]), result: { count: 4, nextStartMs: now + 1000, nextPage: 1, childPaths: [] } };
    mocks.depth.mockResolvedValue(500);
    await processConnectionHistoryRun(run.id, '0'); expect(mocks.execute).not.toHaveBeenCalled(); expect(saved().steps[0].count).toBe(4);
    expect(mocks.depth).not.toHaveBeenCalled(); expect(saved().processed).toBe(true);
    expect(signals()).toEqual([{ telemetryVersion: 1, event: 'checkpoint', provider: 'wahoo', outcome: 'processed' }]);
  });
  it('adopts an already committed admission receipt even at the isolated-failure bound', async () => {
    const step = run.steps[0];
    step.failedChildPaths = Array.from({ length: MAX_ISOLATED_HISTORY_FAILURES }, (_, i) => `workoutQueue/failed-${i}`);
    run.lastOperation = { key: historyOperationKey(step), result: { count: 1, nextStartMs: now + 1000, nextPage: 2,
      childPaths: ['workoutQueue/admitted'] } };
    mocks.depth.mockResolvedValue(500);
    await processConnectionHistoryRun(run.id, '0');
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.depth).not.toHaveBeenCalled();
    expect(saved()).toMatchObject({ processed: false, steps: [{ status: 'queued', count: 1, childPaths: ['workoutQueue/admitted'] }] });
  });
  it.each(['root', 'token', 'meta', 'disconnect', 'deleted', 'pro'])('stops before provider work after %s lifecycle changes', async kind => {
    if (kind === 'root') mocks.rows.set(run.rootPath, { activeOAuthCredentialGeneration: 'replacement' });

    if (kind === 'token') mocks.rows.set(run.tokenPath, { tokenCredentialGeneration: 'replacement' });

    if (kind === 'meta') mocks.rows.set(`users/owner/meta/${run.serviceName}`, { connectionState: 'connected', connectionStateGeneration: 'replacement' });

    if (kind === 'disconnect') mocks.rows.get(run.rootPath).disconnectOperationGeneration = 'disconnect';

    if (kind === 'deleted') mocks.rows.set('userDeletionTombstones/owner', { expireAt: now + 60000 });

    if (kind === 'pro') mocks.pro.mockResolvedValue(false);
    await processConnectionHistoryRun(run.id, '0'); expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.rows.get(`users/owner/meta/${run.serviceName}`).connectionState).toBe('connected');
  });
  it('does not overwrite replacement status after the provider responds', async () => {
    mocks.execute.mockImplementation(async () => { mocks.rows.set(run.rootPath, { activeOAuthCredentialGeneration: 'new' });
      mocks.rows.set(`users/owner/meta/${run.serviceName}`, { connectionState: 'connected', connectionStateGeneration: 'new', connectionHistoryImport: { runId: 'new' } });

      return { count: 1, nextStartMs: now + 1000, nextPage: 1 }; });
    await processConnectionHistoryRun(run.id, '0'); expect(mocks.rows.get(`users/owner/meta/${run.serviceName}`).connectionHistoryImport).toEqual({ runId: 'new' });
  });
  it('dispatches durable identity and rejects unaccepted startup', async () => {
    await dispatchConnectionHistoryRun(run); expect(mocks.enqueue).toHaveBeenCalledWith(run.id, now, 1, expect.objectContaining({ queueRevision: '0' }));
    mocks.enqueue.mockResolvedValue(false); await expect(dispatchConnectionHistoryRun(run)).rejects.toThrow('not accepted');
  });
  it('checks pending activity jobs independently and retains a verified failure beside them', async () => {
    const pending = 'workoutQueue/retrying'; const failed = 'workoutQueue/bad';
    mocks.rows.set(pending, { connectionHistoryRunId: run.id, processed: false, retryCount: 7, queueRevision: 'original' });
    mocks.rows.set('workoutQueue/good', { processed: true });
    mocks.rows.set('failed_jobs/bad', { connectionHistoryRunId: run.id, originalCollection: 'workoutQueue' });
    const paths = [pending, failed, 'workoutQueue/good'];
    expect(await observeHistoryChildren(paths, run.id, undefined, true)).toMatchObject({
      pendingPaths: [pending], failedPaths: [failed], retryingCount: 1 });
    expect(await observeHistoryChildren(paths, run.id)).toBe('pending');
    expect(await observeHistoryChildren(paths, 'other-run', undefined, true)).toBe('failed');
    expect(mocks.rows.get(pending)).toMatchObject({ retryCount: 7, queueRevision: 'original', processed: false });
  });
  it('carries a canonical webhook job without resetting it or requiring a history run binding', async () => {
    const pending = 'wahooAPIWorkoutQueue/webhook';
    const original = { firebaseUserID: 'owner', processed: false, retryCount: 7, queueRevision: 'webhook-revision' };
    mocks.rows.set(pending, original);
    expect(await observeHistoryChildren([pending], run.id, undefined, true)).toEqual({
      pendingPaths: [pending], failedPaths: [], retryingCount: 1 });
    expect(mocks.rows.get(pending)).toEqual(original);
  });
  it('recovers a persisted page receipt beside an older retry without repeating admission or changing the job', async () => {
    const step = run.steps[0]; step.count = 10; step.childPaths = ['workoutQueue/retrying'];

    const pending = { connectionHistoryRunId: run.id, processed: false, retryCount: 7, queueRevision: 'original',
      dispatchedToCloudTask: now - 1000 };

    mocks.rows.set(step.childPaths[0], pending);
    run.lastOperation = { key: historyOperationKey(step), result: { count: 1, nextStartMs: now + 1000,
      nextPage: 2, childPaths: ['workoutQueue/new'] } };
    mocks.rows.set('workoutQueue/new', { connectionHistoryRunId: run.id, processed: true });
    mocks.depth.mockResolvedValue(500);
    await processConnectionHistoryRun(run.id, '0');
    expect(saved()).toMatchObject({ processed: false, revision: 1, steps: [{ count: 11,
      childPaths: ['workoutQueue/retrying', 'workoutQueue/new'], nextStartMs: now + 1000, page: 2 }] });
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.depth).not.toHaveBeenCalled();
    expect(mocks.rows.get('workoutQueue/retrying')).toEqual(pending);
    await processConnectionHistoryRun(run.id, '0'); // Stale delivery cannot count the receipt twice.
    expect(saved().steps[0].count).toBe(11);
    vi.spyOn(Date, 'now').mockReturnValue(now + 60000);
    await processConnectionHistoryRun(run.id, '1');
    expect(saved().processed).toBe(false); expect(saved().steps[0].childPaths).toEqual(['workoutQueue/retrying']);
    mocks.rows.set('workoutQueue/retrying', { ...pending, processed: true });
    vi.spyOn(Date, 'now').mockReturnValue(now + 120000);
    await processConnectionHistoryRun(run.id, '2');
    expect(saved()).toMatchObject({ processed: true, steps: [{ status: 'processed', count: 11, childPaths: [] }] });
    expect(saved().steps[0].message).toBeUndefined(); expect(mocks.execute).not.toHaveBeenCalled();
  });
  it.each(['authorization', 'unverified', 'lifecycle'])('does not admit a later page past a %s problem beside a retry', async problem => {
    run.steps[0].childPaths = ['workoutQueue/retrying', 'workoutQueue/problem'];
    mocks.rows.set('workoutQueue/retrying', { processed: false, retryCount: 7, connectionHistoryRunId: run.id });

    if (problem === 'authorization') mocks.rows.set('failed_jobs/problem', {
      connectionHistoryRunId: run.id, originalCollection: 'workoutQueue', context: 'NO_TOKEN_FOUND' });

    if (problem === 'lifecycle') mocks.rows.set('workoutQueue/problem', {
      processed: true, resultStatus: 'skipped', skippedReason: 'connection_history_superseded' });
    await processConnectionHistoryRun(run.id, '0');
    expect(mocks.execute).not.toHaveBeenCalled(); expect(saved().steps[0].status).not.toBe('processed');
  });
  it('admits the next Google Health history page after a queued workout is removed', async () => {
    const rootPath = `${GOOGLE_HEALTH_TOKENS}/owner`;
    const tokenPath = `${rootPath}/tokens/account`;
    run = createHistoryRun('owner', ServiceNames.GoogleHealthAPI, { requested: true, rangePreset: '30_days', runId,
      rootPath, tokenPath, providerUserId: 'account', credentialGeneration: 'credential' }, 'connection', now);
    mocks.rows.set(path(), run);
    mocks.rows.set(rootPath, { activeOAuthCredentialGeneration: 'credential' });
    mocks.rows.set(tokenPath, { tokenCredentialGeneration: 'credential' });
    mocks.rows.set(`users/owner/meta/${run.serviceName}`, { connectionState: 'connected', connectionStateGeneration: 'connection' });

    const removedPath = `${GOOGLE_HEALTH_WORKOUT_QUEUE}/removed`;
    const nextPath = `${GOOGLE_HEALTH_WORKOUT_QUEUE}/later`;
    const queuedWorkout = { connectionHistoryRunId: run.id, processed: false };
    const removedWorkout = { ...queuedWorkout, processed: true, resultStatus: 'skipped', skippedReason: 'google_removed' };
    mocks.execute.mockImplementationOnce(async (_run, step, execution: HistoryExecution) => {
      expect(step).toMatchObject({ page: 1 });
      mocks.rows.set(removedPath, queuedWorkout);
      execution.onQueued(removedPath);

      return { count: 1, nextStartMs: run.startMs, nextPage: 2, nextPageToken: 'next-page' };
    }).mockImplementationOnce(async (_run, step, execution: HistoryExecution) => {
      expect(step).toMatchObject({ page: 2, pageToken: 'next-page' });
      mocks.rows.set(nextPath, queuedWorkout);
      execution.onQueued(nextPath);

      return { count: 1, nextStartMs: run.endMs + 1, nextPage: 1 };
    });

    await processConnectionHistoryRun(run.id, '0');
    expect(saved()).toMatchObject({ processed: false, steps: [{ page: 2, childPaths: [removedPath] }] });
    mocks.rows.set(removedPath, removedWorkout);

    vi.spyOn(Date, 'now').mockReturnValue(saved().nextAttemptAt);
    await processConnectionHistoryRun(run.id, '1');
    expect(mocks.execute).toHaveBeenCalledTimes(2);
    expect(saved()).toMatchObject({ processed: false, steps: [{ status: 'queued', childPaths: [nextPath] }] });
    expect(mocks.rows.get(nextPath)).toEqual(queuedWorkout);
    expect(mocks.rows.get(removedPath)).toEqual(removedWorkout);

    mocks.rows.set(nextPath, { ...queuedWorkout, processed: true, resultStatus: 'success' });
    vi.spyOn(Date, 'now').mockReturnValue(saved().nextAttemptAt);
    await processConnectionHistoryRun(run.id, '2');
    expect(saved()).toMatchObject({ processed: true, failed: false, steps: [{ status: 'processed', childPaths: [] }] });
    expect(mocks.rows.get(removedPath)).toEqual(removedWorkout);
  });
  it('never treats a missing, pending or skipped child as successful ingestion', async () => {
    expect(await observeHistoryChildren(['queue/missing'])).toBe('failed');
    mocks.rows.set('queue/item', { processed: false }); expect(await observeHistoryChildren(['queue/item'])).toBe('pending');
    mocks.rows.set('queue/item', { processed: true, skippedReason: 'disconnected' }); expect(await observeHistoryChildren(['queue/item'])).toBe('skipped');
  });
  it.each(['provider_route_up_to_date', 'provider_route_content_unchanged'])('accepts retained route history with %s without treating other skips as successful imports', async skippedReason => {
    mocks.rows.set('routeSyncQueue/item', { processed: true, skippedReason, resultStatus: 'skipped' });
    expect(await observeHistoryChildren(['routeSyncQueue/item'])).toBe('processed');
    mocks.rows.set('routeSyncQueue/item', { processed: true, skippedReason: 'provider_auth_required', resultStatus: 'skipped' });
    expect(await observeHistoryChildren(['routeSyncQueue/item'])).toBe('authorization');
  });
  it('distinguishes disappeared route records from lifecycle or authorization skips', async () => {
    mocks.rows.set('routeSyncQueue/deleted', { processed: true, skippedReason: 'provider_route_not_found', resultStatus: 'skipped' });
    mocks.rows.set('routeSyncQueue/saved', { processed: true, resultStatus: 'success' });
    expect(await observeHistoryChildren(['routeSyncQueue/deleted', 'routeSyncQueue/saved'])).toBe('unavailable');
    mocks.rows.set('routeSyncQueue/saved', { processed: true, skippedReason: 'connection_history_superseded', resultStatus: 'skipped' });
    expect(await observeHistoryChildren(['routeSyncQueue/deleted', 'routeSyncQueue/saved'])).toBe('skipped');
    mocks.rows.set('queue/deleted', { processed: true, skippedReason: 'provider_route_not_found', resultStatus: 'skipped' });
    expect(await observeHistoryChildren(['queue/deleted'])).toBe('skipped');
  });
  it.each(['user_not_allowed', 'provider_disabled', 'deferred', 'manual_reconciliation_required'])('does not claim delivery for terminal %s worker outcomes', async resultStatus => {
    mocks.rows.set('queue/item', { processed: true, resultStatus });
    expect(await observeHistoryChildren(['queue/item'])).toBe('skipped');
  });

  const duplicateWorkoutQueues = [
    { service: ServiceNames.SuuntoApp, collection: 'suuntoAppWorkoutQueue', tokenRoot: 'suuntoAppAccessTokens' },
    { service: ServiceNames.COROSAPI, collection: 'COROSAPIWorkoutQueue', tokenRoot: 'COROSAPIAccessTokens' },
    { service: ServiceNames.WahooAPI, collection: 'wahooAPIWorkoutQueue', tokenRoot: 'wahooAPIAccessTokens' },
    { service: ServiceNames.GarminAPI, collection: 'garminAPIActivityQueue', tokenRoot: 'garminAPITokens' },
  ];

  const handledWorkoutCases = [
    ...duplicateWorkoutQueues.flatMap(queue =>
      ['cross_provider_duplicate', 'outbound_provider_echo'].map(skippedReason => ({ ...queue, skippedReason }))),
    { service: ServiceNames.WahooAPI, collection: 'wahooAPIWorkoutQueue', tokenRoot: 'wahooAPIAccessTokens', skippedReason: 'wahoo_third_party_recording' },
  ];

  it.each(handledWorkoutCases)('continues and finishes $service history after $skippedReason', async ({ service, collection, tokenRoot, skippedReason }) => {
    run = createHistoryRun('owner', service, { requested: true, rangePreset: '30_days', runId,
      tokenPath: `${tokenRoot}/owner/tokens/account`, rootPath: `${tokenRoot}/owner`,
      providerUserId: 'account', credentialGeneration: 'credential' }, 'connection', now);
    run.steps = run.steps.filter(step => step.id === 'activities');
    run.steps[0].childPaths = [`${collection}/copy`, `${collection}/import`];
    mocks.rows.set(path(), run); mocks.rows.set(run.rootPath, { activeOAuthCredentialGeneration: 'credential' });
    mocks.rows.set(run.tokenPath, { tokenCredentialGeneration: 'credential' });
    mocks.rows.set(`users/owner/meta/${run.serviceName}`, { connectionState: 'connected', connectionStateGeneration: 'connection' });
    const handledCopy = { processed: true, resultStatus: 'skipped', skippedReason };
    mocks.rows.set(`${collection}/copy`, handledCopy);
    mocks.rows.set(`${collection}/import`, { processed: true });
    mocks.execute.mockResolvedValueOnce({ count: 1, nextStartMs: run.startMs + 30000, nextPage: 2 });

    await processConnectionHistoryRun(run.id, '0');

    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(saved()).toMatchObject({ processed: false, steps: [{ status: 'queued', done: false,
      count: 1, nextStartMs: run.startMs + 30000, page: 2, childPaths: [] }] });
    const finalBatch = saved();
    finalBatch.steps[0].nextStartMs = finalBatch.endMs + 1;
    finalBatch.steps[0].childPaths = [`${collection}/copy`, `${collection}/import`];
    vi.mocked(Date.now).mockReturnValue(finalBatch.nextAttemptAt);
    await processConnectionHistoryRun(run.id, `${finalBatch.revision}`);
    const status = service === ServiceNames.GarminAPI ? 'requested' : 'processed';
    expect(saved()).toMatchObject({ processed: true, steps: [{ status, done: true, count: 1, childPaths: [] }] });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.rows.get(`${collection}/copy`)).toEqual(handledCopy);
    expect(mocks.rows.get(`${collection}/import`)).toEqual({ processed: true });
    expect(mocks.rows.get(`users/owner/meta/${run.serviceName}`).connectionHistoryImport)
      .toMatchObject({ active: false, canRetry: false, steps: [{ status }] });
    expect(signals()).toContainEqual(expect.objectContaining({ event: 'checkpoint', outcome: status }));
  });
  it('continues Wahoo history while another workout retries and reports an unavailable recording at completion', async () => {
    run = createHistoryRun('owner', ServiceNames.WahooAPI, { requested: true, rangePreset: '30_days', runId,
      tokenPath: 'wahooAPIAccessTokens/owner/tokens/account', rootPath: 'wahooAPIAccessTokens/owner',
      providerUserId: 'account', credentialGeneration: 'credential' }, 'connection', now);
    const unavailable = 'wahooAPIWorkoutQueue/unavailable';
    const pending = 'wahooAPIWorkoutQueue/pending';
    run.steps[0].childPaths = [unavailable, pending];
    mocks.rows.set(path(), run); mocks.rows.set(run.rootPath, { activeOAuthCredentialGeneration: 'credential' });
    mocks.rows.set(run.tokenPath, { tokenCredentialGeneration: 'credential' });
    mocks.rows.set(`users/owner/meta/${run.serviceName}`, { connectionState: 'connected', connectionStateGeneration: 'connection' });
    mocks.rows.set(unavailable, { processed: true, resultStatus: 'skipped', skippedReason: 'wahoo_recording_unavailable' });
    mocks.rows.set(pending, { processed: false, retryCount: 1 });
    mocks.execute.mockResolvedValueOnce({ count: 1, nextStartMs: run.endMs + 1, nextPage: 2 });

    await processConnectionHistoryRun(run.id, '0');

    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(saved()).toMatchObject({ processed: false, steps: [{ done: false, childPaths: [pending], hadUnavailableWorkouts: true }] });
    const waiting = saved();
    mocks.rows.set(pending, { processed: true });
    vi.mocked(Date.now).mockReturnValue(waiting.nextAttemptAt);
    await processConnectionHistoryRun(run.id, `${waiting.revision}`);
    expect(saved()).toMatchObject({ processed: true, steps: [{ status: 'processed', done: true, childPaths: [],
      message: 'Some Wahoo recordings were unavailable and were skipped.' }] });
    expect(mocks.rows.get(`users/owner/meta/${run.serviceName}`).connectionHistoryImport).toMatchObject({ active: false, canRetry: false,
      steps: [{ message: 'Some Wahoo recordings were unavailable and were skipped.' }] });
  });

  it.each(['wahoo_recording_unavailable', 'wahoo_third_party_recording'])('limits %s skips to Wahoo workouts and preserves connection-change skips', async skippedReason => {
    const unavailable = { processed: true, resultStatus: 'skipped', skippedReason };
    mocks.rows.set('wahooAPIWorkoutQueue/missing', unavailable);
    mocks.rows.set('suuntoAppWorkoutQueue/missing', unavailable);
    expect(await observeHistoryChildren(['suuntoAppWorkoutQueue/missing'])).toBe('skipped');
    mocks.rows.set('wahooAPIWorkoutQueue/disconnected', { processed: true, resultStatus: 'skipped', skippedReason: 'provider_not_connected' });
    expect(await observeHistoryChildren(['wahooAPIWorkoutQueue/missing', 'wahooAPIWorkoutQueue/disconnected'])).toBe('skipped');
  });

  it.each(['sleepSyncQueue', 'activitySyncQueue', 'routeSyncQueue', 'queue'].flatMap(collection =>
    ['cross_provider_duplicate', 'outbound_provider_echo'].map(skippedReason => ({ collection, skippedReason }))))('does not broaden $skippedReason completion to $collection', async ({ collection, skippedReason }) => {
    const child = `${collection}/copy`;
    mocks.rows.set(child, { processed: true, resultStatus: 'skipped', skippedReason });
    expect(await observeHistoryChildren([child])).toBe('skipped');
  });
  it.each(handledWorkoutCases)('preserves pending, lifecycle and failure outcomes for $service beside $skippedReason', async ({ collection, skippedReason }) => {
    const paths = [`${collection}/copy`, `${collection}/pending`];
    mocks.rows.set(paths[0], { processed: true, resultStatus: 'skipped', skippedReason });
    mocks.rows.set(paths[1], { processed: false });
    expect(await observeHistoryChildren(paths)).toBe('pending');
    expect(await observeHistoryChildren(paths, undefined, undefined, true))
      .toEqual({ failedPaths: [], pendingPaths: [paths[1]], retryingCount: 0 });
    mocks.rows.set(paths[1], { processed: true, resultStatus: 'skipped', skippedReason: 'connection_history_superseded' });
    expect(await observeHistoryChildren(paths)).toBe('skipped');
    mocks.rows.set(paths[1], { processed: true, resultStatus: 'failed', context: 'AUTH_RECONNECT_REQUIRED' });
    expect(await observeHistoryChildren(paths)).toBe('authorization');
    mocks.rows.set(paths[1], { processed: true, resultStatus: 'failed', context: 'ACTIVITY_IDENTITY_CONFLICT' });
    expect(await observeHistoryChildren(paths)).toBe('failed');
  });
  it('continues later history pages after a run-owned child fails and retries only that record after the scan', async () => {
    const step = run.steps[0]; step.page = 2; step.count = 2;
    step.childPaths = ['workoutQueue/good', 'workoutQueue/bad'];
    mocks.rows.set('workoutQueue/good', { processed: true, connectionHistoryRunId: run.id });
    mocks.rows.set('failed_jobs/bad', { connectionHistoryRunId: run.id, originalCollection: 'workoutQueue',
      context: 'ACTIVITY_IDENTITY_CONFLICT', retryCount: 0, resultStatus: 'failed', error: 'PRIVATE_DETAILS' });
    await processConnectionHistoryRun(run.id, '0');
    expect(saved()).toMatchObject({ processed: true, failed: true, revision: 1,
      steps: [{ status: 'failed', count: 2, childPaths: [], failedChildPaths: ['workoutQueue/bad'], nextStartMs: now + 1000 }] });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.rows.has('failed_jobs/bad')).toBe(true);
    const projection = mocks.rows.get(`users/owner/meta/${run.serviceName}`).connectionHistoryImport;
    expect(projection).toMatchObject({ active: false, canRetry: true });
    expect(projection.steps[0].message).toContain('History scan finished');
    expect(JSON.stringify(projection)).not.toMatch(/PRIVATE|workoutQueue|failedChildPaths/);
    expect(signals()).toContainEqual(expect.objectContaining({ event: 'checkpoint', outcome: 'failed' }));

    const retry = retryConnectionHistoryImport as unknown as (request: { auth: { uid: string }; data: { runId: string } }) => Promise<unknown>;
    await retry({ auth: { uid: 'owner' }, data: { runId: run.id } });
    expect(saved().steps[0]).toMatchObject({ childPaths: ['workoutQueue/bad'], page: 1, nextStartMs: now + 1000 });
    expect(saved().steps[0]).not.toHaveProperty('failedChildPaths');
    expect(mocks.rows.get('workoutQueue/bad')).toMatchObject({ processed: false, retryCount: 0, dispatchedToCloudTask: null });
    expect(mocks.rows.get('workoutQueue/bad')).not.toHaveProperty('resultStatus');
    expect(mocks.rows.get('workoutQueue/good')).toEqual({ processed: true, connectionHistoryRunId: run.id });
    mocks.rows.get('workoutQueue/bad').processed = true;
    await processConnectionHistoryRun(run.id, '2');
    expect(saved()).toMatchObject({ processed: true, failed: false, steps: [{ status: 'processed', childPaths: [] }] });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });
  it('retains a later authorization batch when earlier isolated failures make the scope retryable', async () => {
    const step = run.steps[0]; step.nextStartMs = run.endMs + 1000;
    step.failedChildPaths = ['workoutQueue/earlier']; step.childPaths = ['workoutQueue/auth'];

    for (const [id, context] of [['earlier', 'ACTIVITY_IDENTITY_CONFLICT'], ['auth', 'AUTH_RECONNECT_REQUIRED']]) {
      mocks.rows.set(`failed_jobs/${id}`, { connectionHistoryRunId: run.id, originalCollection: 'workoutQueue', context });
    }

    await processConnectionHistoryRun(run.id, '0');
    expect(saved()).toMatchObject({ processed: true, failed: true,
      steps: [{ status: 'failed', failedChildPaths: ['workoutQueue/earlier'], childPaths: ['workoutQueue/auth'] }] });
    expect(mocks.execute).not.toHaveBeenCalled();
    const retry = retryConnectionHistoryImport as unknown as (request: { auth: { uid: string }; data: { runId: string } }) => Promise<unknown>;
    const meta = mocks.rows.get(`users/owner/meta/${run.serviceName}`);
    meta.connectionState = 'reconnect_required';
    await expect(retry({ auth: { uid: 'owner' }, data: { runId: run.id } })).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(mocks.rows.has('workoutQueue/earlier')).toBe(false); expect(mocks.rows.has('workoutQueue/auth')).toBe(false);
    meta.connectionState = 'connected';
    await retry({ auth: { uid: 'owner' }, data: { runId: run.id } });
    expect(saved().steps[0].childPaths).toEqual(['workoutQueue/auth', 'workoutQueue/earlier']);
    expect(mocks.rows.get('workoutQueue/auth')).toMatchObject({ processed: false, retryCount: 0 });
    expect(mocks.rows.get('workoutQueue/earlier')).toMatchObject({ processed: false, retryCount: 0 });
    expect(mocks.rows.has('failed_jobs/auth')).toBe(false);

    for (const id of ['auth', 'earlier']) mocks.rows.get(`workoutQueue/${id}`).processed = true;
    await processConnectionHistoryRun(run.id, String(saved().revision));
    expect(saved()).toMatchObject({ processed: true, failed: false, steps: [{ status: 'processed' }] });
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it('keeps active history checkpoints active while a later page is pending despite retained failures', async () => {
    run.steps[0].childPaths = ['workoutQueue/bad'];
    mocks.rows.set('failed_jobs/bad', { connectionHistoryRunId: run.id, originalCollection: 'workoutQueue', context: 'MAX_RETRY_REACHED' });
    mocks.execute.mockResolvedValue({ count: 1, nextStartMs: run.startMs + 1000, nextPage: 2 });
    await processConnectionHistoryRun(run.id, '0');
    expect(saved()).toMatchObject({ processed: false, failed: false,
      steps: [{ status: 'queued', failedChildPaths: ['workoutQueue/bad'] }] });
    expect(signals()).toEqual([{ telemetryVersion: 1, event: 'checkpoint', provider: 'wahoo', outcome: 'active' }]);
  });
  it('isolates only exact run and original-collection failures and still waits for unfinished children', async () => {
    const path = 'workoutQueue/bad';
    mocks.rows.set('failed_jobs/bad', { connectionHistoryRunId: run.id, originalCollection: 'workoutQueue', context: 'MAX_RETRY_REACHED' });
    expect(await observeHistoryChildren([path], run.id)).toMatchObject({ failedPaths: [path] });
    expect(await observeHistoryChildren([path])).toBe('failed');
    expect(await observeHistoryChildren([path], 'different-run')).toBe('failed');
    expect(await observeHistoryChildren(['otherQueue/bad'], run.id)).toBe('failed');
    mocks.rows.set('workoutQueue/pending', { processed: false, connectionHistoryRunId: run.id });
    expect(await observeHistoryChildren([path, 'workoutQueue/pending'], run.id)).toBe('pending');
    mocks.rows.set('workoutQueue/pending', { processed: true, skippedReason: 'connection_history_superseded' });
    expect(await observeHistoryChildren([path, 'workoutQueue/pending'], run.id)).toBe('failed');
  });
  it('retries a retained live failure with a fresh queue revision and preserves successful live rows', async () => {
    run.processed = true; const step = run.steps[0]; step.status = 'failed'; step.done = true;
    step.failedChildPaths = ['routeSyncQueue/failed', 'routeSyncQueue/recovered'];
    mocks.rows.set('routeSyncQueue/failed', { processed: true, resultStatus: 'failed', connectionHistoryRunId: run.id, queueRevision: 'old' });
    mocks.rows.set('routeSyncQueue/recovered', { processed: true, resultStatus: 'success', connectionHistoryRunId: run.id, queueRevision: 'good' });
    expect(await observeHistoryChildren(step.failedChildPaths, run.id)).toMatchObject({ failedPaths: ['routeSyncQueue/failed'] });
    const retry = retryConnectionHistoryImport as unknown as (request: { auth: { uid: string }; data: { runId: string } }) => Promise<unknown>;
    await retry({ auth: { uid: 'owner' }, data: { runId: run.id } });
    expect(mocks.rows.get('routeSyncQueue/failed')).toMatchObject({ processed: false, retryCount: 0, dispatchedToCloudTask: null });
    expect(mocks.rows.get('routeSyncQueue/failed').queueRevision).not.toBe('old');
    expect(mocks.rows.get('routeSyncQueue/failed')).not.toHaveProperty('resultStatus');
    expect(mocks.rows.get('routeSyncQueue/recovered')).toMatchObject({ processed: true, resultStatus: 'success', queueRevision: 'good' });
  });
  it.each(['missing', 'foreign-run', 'foreign-collection', 'replacement'])('does not restore a retained %s record without exact recovery evidence', async kind => {
    run.processed = true; const step = run.steps[0]; step.status = 'failed'; step.done = true;
    step.failedChildPaths = ['workoutQueue/bad'];

    if (kind !== 'missing') mocks.rows.set('failed_jobs/bad', { connectionHistoryRunId: kind === 'foreign-run' ? 'other' : run.id,
      originalCollection: kind === 'foreign-collection' ? 'otherQueue' : 'workoutQueue' });

    if (kind === 'replacement') mocks.rows.set('workoutQueue/bad', { processed: false, connectionHistoryRunId: 'other', queueRevision: 'new' });
    const before = structuredClone(mocks.rows.get('workoutQueue/bad'));
    const retry = retryConnectionHistoryImport as unknown as (request: { auth: { uid: string }; data: { runId: string } }) => Promise<unknown>;
    await expect(retry({ auth: { uid: 'owner' }, data: { runId: run.id } })).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(mocks.rows.get('workoutQueue/bad')).toEqual(before);
    expect(saved().processed).toBe(true);
  });
  it.each(['disconnect', 'deleted', 'pro'])('does not restore isolated failures after %s', async kind => {
    run.processed = true; const step = run.steps[0]; step.status = 'failed'; step.done = true; step.failedChildPaths = ['workoutQueue/bad'];
    mocks.rows.set('failed_jobs/bad', { connectionHistoryRunId: run.id, originalCollection: 'workoutQueue' });

    if (kind === 'disconnect') mocks.rows.get(run.rootPath).disconnectOperationGeneration = 'disconnect';

    if (kind === 'deleted') mocks.rows.set('userDeletionTombstones/owner', { expireAt: now + 60000 });

    if (kind === 'pro') mocks.pro.mockResolvedValue(false);
    const retry = retryConnectionHistoryImport as unknown as (request: { auth: { uid: string }; data: { runId: string } }) => Promise<unknown>;
    await expect(retry({ auth: { uid: 'owner' }, data: { runId: run.id } })).rejects.toBeDefined();
    expect(mocks.rows.has('workoutQueue/bad')).toBe(false);
    expect(mocks.rows.has('failed_jobs/bad')).toBe(true);
  });
  it.each(['PERMISSION_MISSING', 'GARMIN_HEALTH_BACKFILL_PERMISSION_MISSING', 'GARMIN_HEALTH_BACKFILL_AUTH_REQUIRED'])('recognizes only the current run’s matching %s failure without exposing DLQ details', async context => {
    mocks.rows.set('failed_jobs/missing', { connectionHistoryRunId: run.id, originalCollection: 'queue', context, error: 'private provider details' });
    expect(await observeHistoryChildren(['queue/missing'], run.id)).toBe('authorization');
    expect(await observeHistoryChildren(['queue/missing'], 'different-run')).toBe('failed');
    expect(await observeHistoryChildren(['otherQueue/missing'], run.id)).toBe('failed');
  });
  it('does not isolate terminal live authorization failures', async () => {
    mocks.rows.set('queue/auth', { processed: true, resultStatus: 'failed', context: 'AUTH_RECONNECT_REQUIRED', connectionHistoryRunId: run.id });
    expect(await observeHistoryChildren(['queue/auth'], run.id)).toBe('authorization');
  });
  it('keeps mixed authorization and recoverable child failures retryable', async () => {
    mocks.rows.set('failed_jobs/auth', { connectionHistoryRunId: run.id, originalCollection: 'queue', context: 'PERMISSION_MISSING' });
    mocks.rows.set('failed_jobs/retry', { connectionHistoryRunId: run.id, originalCollection: 'queue', context: 'MAX_RETRY_REACHED' });
    expect(await observeHistoryChildren(['queue/auth', 'queue/retry'], run.id)).toBe('mixed');
    mocks.rows.set('queue/retry', { processed: true, resultStatus: 'failed' });
    expect(await observeHistoryChildren(['queue/auth', 'queue/retry'], run.id)).toBe('mixed');
  });
  it('waits for live children before reporting another child authorization failure', async () => {
    mocks.rows.set('failed_jobs/auth', { connectionHistoryRunId: run.id, originalCollection: 'queue', context: 'PERMISSION_MISSING' });
    mocks.rows.set('queue/pending', { processed: false });
    expect(await observeHistoryChildren(['queue/auth', 'queue/pending'], run.id)).toBe('pending');
  });
  it('snapshots retained failure exclusions per run and clears them on explicit recovery', () => {
    run.steps[0].failedChildPaths = ['workoutQueue/earlier'];
    const execution = historyExecution(run, []);
    expect(execution.retainedFailedChildPaths).toEqual(new Set(['workoutQueue/earlier']));
    delete run.steps[0].failedChildPaths;
    expect(historyExecution(run, []).retainedFailedChildPaths).toEqual(new Set());
    expect(execution.retainedFailedChildPaths).toEqual(new Set(['workoutQueue/earlier']));
  });
  it('keeps invocation contexts isolated and checks replacement credentials inside writes', async () => {
    const execution = historyExecution(run, []); expect(currentHistoryExecution()).toBeUndefined();
    await withHistoryExecution(execution, async () => {
      expect(currentHistoryExecution()).toBe(execution); mocks.rows.get(run.tokenPath).tokenCredentialGeneration = 'new';
      await expect(execution.beforeRequest()).rejects.toThrow('earlier connection');
    }); expect(currentHistoryExecution()).toBeUndefined();
  });
  it.each(['connection', 'missing-run', 'pro', 'foreign-provider', 'foreign-account'])('acknowledges a queued history child after %s changes without provider work or task retries', async change => {
    const item: QueueItemInterface = { id: 'child', dateCreated: now, processed: false, retryCount: 0, dispatchedToCloudTask: null,
      connectionHistoryRunId: run.id, firebaseUserID: 'owner', queueRevision: 'child-revision' };

    if (change === 'connection') mocks.rows.get(`users/owner/meta/${run.serviceName}`).connectionStateGeneration = 'replacement';

    if (change === 'missing-run') mocks.rows.delete(path());

    if (change === 'pro') mocks.pro.mockResolvedValue(false);

    if (change === 'foreign-provider') Object.assign(item, { sourceServiceName: ServiceNames.SuuntoApp });

    if (change === 'foreign-account') Object.assign(item, { providerUserId: 'foreign' });
    const operation = vi.fn(async () => 'PROCESSED' as QueueResult);
    await expect(withHistoryQueueExecution(item, operation)).resolves.toBe('PROCESSED');
    expect(operation).not.toHaveBeenCalled();
    expect(mocks.skip).toHaveBeenCalledWith(item, undefined, 'connection_history_superseded', { skippedContext: 'CONNECTION_HISTORY_LIFECYCLE_GUARD' });
  });
  it('keeps transient guard reads retryable and handles a lifecycle change during authorized work', async () => {
    const item: QueueItemInterface = { id: 'child', dateCreated: now, processed: false, retryCount: 0, dispatchedToCloudTask: null,
      connectionHistoryRunId: run.id, firebaseUserID: 'owner', queueRevision: 'child-revision' };

    mocks.pro.mockRejectedValueOnce(new Error('Transient read failure'));
    const operation = vi.fn(async () => 'PROCESSED' as QueueResult);
    await expect(withHistoryQueueExecution(item, operation)).rejects.toThrow('Transient read failure');
    expect(mocks.skip).not.toHaveBeenCalled();
    operation.mockRejectedValueOnce(new HistoryLifecycleChangedError());
    await expect(withHistoryQueueExecution(item, operation)).resolves.toBe('PROCESSED');
    expect(mocks.skip).toHaveBeenCalledOnce();
    expect(currentHistoryExecution()).toBeUndefined();
  });
  it('does not reuse a persisted Sleep lease as authority for an early lifecycle skip', async () => {
    const item = { id: 'child', dateCreated: now, processed: false, retryCount: 0, dispatchedToCloudTask: null,
      connectionHistoryRunId: run.id, userID: 'owner', queueRevision: 'child-revision',
      processingOwner: 'another-worker', processingRevision: 'child-revision', processingLeaseExpiresAt: now + 60000,
      ref: { parent: { id: 'sleepSyncQueue' } },
    } as unknown as QueueItemInterface;

    mocks.rows.delete(path());
    await withHistoryQueueExecution(item, vi.fn());
    const transitionItem = mocks.skip.mock.calls[0][0];
    expect(transitionItem.processingOwner).toBeUndefined();
    expect(transitionItem.processingRevision).toBeUndefined();
    expect(transitionItem.processingLeaseExpiresAt).toBeUndefined();
    expect(item.processingOwner).toBe('another-worker');
  });
  it('requires authentication, owner identity and App Check for retries', async () => {
    const retry = retryConnectionHistoryImport as unknown as (request: any) => Promise<unknown>;
    await expect(retry({ data: { runId: run.id } })).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(retry({ auth: { uid: 'other' }, data: { runId: run.id } })).rejects.toMatchObject({ code: 'not-found' });
    expect(mocks.appCheck).toHaveBeenCalledTimes(2);
  });
  it('honors a provider refresh retry timestamp longer than its HTTP retry hint', () => {
    expect(classifyHistoryFailure({ retryAt: now + 300000, details: { retryAfterSeconds: 60 } })).toMatchObject({ kind: 'retry', retryAt: now + 300000 });
  });
  it('retries failed work only, keeping its range and completed steps', async () => {
    run.processed = true; run.steps[0].status = 'failed'; run.steps[0].done = true; run.steps[0].retryCount = 10;
    const retry = retryConnectionHistoryImport as unknown as (request: any) => Promise<unknown>;
    await retry({ auth: { uid: 'owner' }, data: { runId: run.id } });
    expect(saved().startMs).toBe(run.startMs); expect(saved().steps[0].status).toBe('queued'); expect(saved().processed).toBe(false);
  });
  it.each(['lease', 'cooldown'])('does not restore failed queue work while a manual %s applies', async kind => {
    run.processed = true; run.steps[0].status = 'failed'; run.steps[0].done = true;
    run.steps[0].childPaths = ['workoutQueue/failed'];
    const meta = mocks.rows.get(`users/owner/meta/${run.serviceName}`);

    if (kind === 'lease') meta.historyImportLeaseExpiresAt = now + 60000;

    if (kind === 'cooldown') meta.testCooldownUntil = now + 60000;
    mocks.rows.set('failed_jobs/failed', { connectionHistoryRunId: run.id, originalCollection: 'workoutQueue' });
    const retry = retryConnectionHistoryImport as unknown as (request: any) => Promise<unknown>;
    await expect(retry({ auth: { uid: 'owner' }, data: { runId: run.id } })).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(mocks.rows.has('workoutQueue/failed')).toBe(false); expect(saved().processed).toBe(true);
  });
  it('does not let an older failed scope overwrite an active manual run on the same connection', async () => {
    run.processed = true; run.steps[0].status = 'failed'; run.steps[0].done = true;
    run.steps[0].capability.cooldownGroup = 'routes';
    const meta = mocks.rows.get(`users/owner/meta/${run.serviceName}`);
    meta.connectionHistoryImport = { runId: 'new-manual', active: true };
    const retry = retryConnectionHistoryImport as unknown as (request: any) => Promise<unknown>;
    await expect(retry({ auth: { uid: 'owner' }, data: { runId: run.id } })).rejects.toMatchObject({ code: 'already-exists' });
    expect(saved().processed).toBe(true);
    expect(meta.connectionHistoryImport).toEqual({ runId: 'new-manual', active: true });
  });
  it('retains route children admitted before a dispatch failure for bounded parent recovery', async () => {
    run = createHistoryRun('owner', ServiceNames.SuuntoApp, { requested: true, importRouteHistory: true, rangePreset: '30_days', runId,
      tokenPath: 'suuntoAppAccessTokens/owner/tokens/account', rootPath: 'suuntoAppAccessTokens/owner', providerUserId: 'account', credentialGeneration: 'credential' }, 'connection', now);
    run.steps = run.steps.filter(step => step.id === 'routes');
    mocks.rows.set(path(), run); mocks.rows.set(run.rootPath, { activeOAuthCredentialGeneration: 'credential' });
    mocks.rows.set(run.tokenPath, { tokenCredentialGeneration: 'credential' });
    mocks.rows.set(`users/owner/meta/${run.serviceName}`, { connectionState: 'connected', connectionStateGeneration: 'connection' });
    mocks.execute.mockImplementationOnce(async (_run, _step, execution) => {
      execution.onQueued('routeSyncQueue/admitted'); throw new Error('dispatch failed');
    });
    await processConnectionHistoryRun(run.id, '0');
    expect(saved().steps[0]).toMatchObject({ status: 'retrying', childPaths: ['routeSyncQueue/admitted'], count: 0 });
  });
  it('redispatches only undispatched route children using the current history connection', async () => {
    mocks.rows.set('routeSyncQueue/pending', { processed: false, dispatchedToCloudTask: null, connectionHistoryRunId: run.id,
      sourceServiceName: ServiceNames.SuuntoApp, providerUserId: 'account', providerRouteId: 'route', firebaseUserID: 'owner' });
    mocks.rows.set('routeSyncQueue/issued', { processed: false, dispatchedToCloudTask: now, connectionHistoryRunId: run.id });
    mocks.rows.set('routeSyncQueue/old-issued', { processed: false, dispatchedToCloudTask: now - 900000, connectionHistoryRunId: run.id,
      sourceServiceName: ServiceNames.SuuntoApp, providerUserId: 'account', providerRouteId: 'old-route', firebaseUserID: 'owner' });
    mocks.routeEnqueue.mockResolvedValue({ enqueued: false });
    expect(await observeHistoryChildren(['routeSyncQueue/pending', 'routeSyncQueue/issued', 'routeSyncQueue/old-issued'], run.id, historyExecution(run, []))).toBe('pending');
    expect(mocks.routeEnqueue).toHaveBeenCalledTimes(2);
    expect(mocks.routeEnqueue).toHaveBeenCalledWith(expect.objectContaining({ providerRouteId: 'route', providerUserId: 'account', firebaseUserID: 'owner', manual: true }));
  });
  it('restores failed route children without inheriting an issued marker or terminal status', async () => {
    run.processed = true; run.steps[0].status = 'failed'; run.steps[0].done = true;
    run.steps[0].capability.cooldownGroup = 'routes'; run.steps[0].childPaths = ['routeSyncQueue/failed'];
    mocks.rows.set('failed_jobs/failed', { connectionHistoryRunId: run.id, originalCollection: 'routeSyncQueue',
      queueRevision: 'old', dispatchedToCloudTask: now, resultStatus: 'failed', processedAt: now });
    const retry = retryConnectionHistoryImport as unknown as (request: any) => Promise<unknown>;
    await retry({ auth: { uid: 'owner' }, data: { runId: run.id } });
    expect(mocks.rows.get('routeSyncQueue/failed')).toMatchObject({ processed: false, dispatchedToCloudTask: null, retryCount: 0 });
    expect(mocks.rows.get('routeSyncQueue/failed')).not.toHaveProperty('resultStatus');
    expect(mocks.rows.get('routeSyncQueue/failed')).not.toHaveProperty('processedAt');
    expect(mocks.rows.has('failed_jobs/failed')).toBe(false);
  });
  it('restores its own failed child with a new revision without resetting its original cooldown', async () => {
    run.processed = true; run.steps[0].status = 'failed'; run.steps[0].done = true;
    run.steps[0].childPaths = ['workoutQueue/failed'];
    const meta = mocks.rows.get(`users/owner/meta/${run.serviceName}`);
    meta.connectionHistoryReservation = run.id; meta.testCooldownUntil = now + 60000;
    mocks.rows.set('failed_jobs/failed', { connectionHistoryRunId: run.id, originalCollection: 'workoutQueue', queueRevision: 'old', error: 'failed', expireAt: { seconds: 1 } });
    const retry = retryConnectionHistoryImport as unknown as (request: any) => Promise<unknown>;
    await retry({ auth: { uid: 'owner' }, data: { runId: run.id } });
    expect(mocks.rows.get('workoutQueue/failed')).toMatchObject({ processed: false, retryCount: 0, dispatchedToCloudTask: null });
    expect(mocks.rows.get('workoutQueue/failed').queueRevision).not.toBe('old');
    expect(mocks.rows.get('workoutQueue/failed').expireAt).toMatchObject({ _seconds: Math.floor(now / 1000) + 7 * 86400 });
    expect(mocks.rows.has('failed_jobs/failed')).toBe(false);
    expect(mocks.rows.get(`users/owner/meta/${run.serviceName}`).testCooldownUntil).toBe(now + 60000);
  });
  it('only reports committed real retries / new terminal failures, never raw provider errors', async () => {
    mocks.execute.mockRejectedValue(new Error('PRIVATE_PROVIDER_FAILURE'));
    await processConnectionHistoryRun(run.id, '0');
    expect(signals()).toContainEqual({ telemetryVersion: 1, event: 'operation_retry', provider: 'wahoo' });
    expect(signals()).not.toContainEqual(expect.objectContaining({ outcome: 'failed' }));
    const row = saved(); row.steps[0].retryCount = PROVIDER_MAX_RETRY_COUNT - 1; row.nextAttemptAt = now; mocks.rows.set(path(), row);
    await processConnectionHistoryRun(run.id, String(row.revision));
    expect(signals()).toContainEqual({ telemetryVersion: 1, event: 'checkpoint', provider: 'wahoo', outcome: 'failed' });
    expect(JSON.stringify(signals())).not.toContain('PRIVATE');
  });
  it('emits no checkpoint or retry on rejected persistence', async () => {
    mocks.rejectFinalCommit = true;
    await expect(processConnectionHistoryRun(run.id, '0')).rejects.toThrow('PRIVATE_COMMIT_FAILURE');
    expect(signals()).toEqual([]);
  });
  it('does not page for credential lease contention or alter its existing retry semantics', async () => {
    const error = new Error('PRIVATE_LEASE'); error.name = 'TokenRefreshInProgressError';
    mocks.execute.mockRejectedValue(error);
    await processConnectionHistoryRun(run.id, '0');
    expect(saved().steps[0].retryCount).toBe(1);
    expect(signals().some(fields => fields.event === 'operation_retry' || fields.outcome === 'failed')).toBe(false);
  });
  it('reports unexpected whole-worker failures but acknowledges stale revisions without failure', async () => {
    const worker = processConnectionHistoryTask as unknown as (request: any) => Promise<void>;
    await worker({ data: { queueItemId: run.id, queueRevision: 'stale' } });
    expect(signals()).toEqual([{ telemetryVersion: 1, event: 'worker_attempt', provider: 'unknown', outcome: 'acknowledged', durationMs: 0 }]);
    mocks.pro.mockRejectedValueOnce(new Error('PRIVATE_READ'));
    await expect(worker({ data: { queueItemId: run.id, queueRevision: '0' } })).rejects.toThrow('PRIVATE_READ');
    expect(signals().at(-1)?.outcome).toBe('failed');
  });
  it('keeps startup errors retryable, while already processed trigger revisions stay silent', async () => {
    const trigger = onConnectionHistoryImportWritten as unknown as (event: any) => Promise<void>;
    const event = { data: { after: { data: () => run }, before: { exists: false } } };
    mocks.enqueue.mockResolvedValue(false);
    await expect(trigger(event)).rejects.toThrow('not accepted');
    expect(signals().at(-1)).toMatchObject({ event: 'dispatch_attempt', outcome: 'failed', provider: 'wahoo' });
    run.processed = true; await trigger(event); expect(signals()).toHaveLength(1);
  });
  it('does not dispatch or flush derived work for a child cutoff-only update', async () => {
    const before = structuredClone(run);
    run.garminHealthBackfillCutoffs = { dailies: { minimumStartMs: now - 1000, observedAtMs: now } };

    const trigger = onConnectionHistoryImportWritten as unknown as (event: {
      params: { runId: string };
      data: { before: { exists: boolean; data: () => ConnectionHistoryRun }; after: { data: () => ConnectionHistoryRun } };
    }) => Promise<void>;

    await trigger({ params: { runId: run.id }, data: { before: { exists: true, data: () => before }, after: { data: () => run } } });
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.flushDerived).not.toHaveBeenCalled();
  });
  it.each(['processed', 'failed', 'skipped'] as const)('flushes pending derived work on a committed terminal %s transition without configuration', async status => {
    const before = structuredClone(run); run.processed = true; run.revision++; run.steps[0].status = status;

    const trigger = onConnectionHistoryImportWritten as unknown as (event: {
      params: { runId: string };
      data: { before: { exists: boolean; data: () => ConnectionHistoryRun }; after: { data: () => ConnectionHistoryRun } };
    }) => Promise<void>;

    const event = { params: { runId: run.id }, data: { before: { exists: true, data: () => before }, after: { data: () => run } } };
    await trigger(event);
    expect(mocks.flushDerived).toHaveBeenCalledWith('owner', run.id, run.revision);
    mocks.flushDerived.mockRejectedValueOnce(new Error('synthetic outage'));
    await expect(trigger(event)).rejects.toThrow('synthetic outage');
    mocks.flushDerived.mockClear();
    await trigger({ ...event, data: { ...event.data, before: { exists: true, data: () => run } } });
    await trigger({ ...event, params: { runId: 'another-run' } });
    expect(mocks.flushDerived).not.toHaveBeenCalled();
  });
  it('repairs a newly committed flush receipt without recursing on unchanged receipts', async () => {
    run.processed = true; run.revision = 1;
    const before = structuredClone(run);
    run.derivedMetricsFlush = { revision: 1, generation: 2 };

    const trigger = onConnectionHistoryImportWritten as unknown as (event: {
      params: { runId: string };
      data: { before: { exists: boolean; data: () => ConnectionHistoryRun }; after: { data: () => ConnectionHistoryRun } };
    }) => Promise<void>;

    const event = { params: { runId: run.id }, data: { before: { exists: true, data: () => before }, after: { data: () => run } } };
    await trigger(event);
    expect(mocks.flushDerived).toHaveBeenCalledExactlyOnceWith('owner', run.id, 1, { repairOnly: true });
    mocks.flushDerived.mockClear();
    await trigger({ ...event, data: { ...event.data, before: { exists: true, data: () => run } } });
    run.derivedMetricsFlush = { revision: 1, generation: null }; await trigger(event);
    run.derivedMetricsFlush = { revision: 0, generation: 2 }; await trigger(event);
    expect(mocks.flushDerived).not.toHaveBeenCalled();
  });
  it('ignores malformed terminal updates with no run revision or completion receipt', async () => {
    const malformed = { ...run, processed: true, revision: undefined };
    const trigger = onConnectionHistoryImportWritten as unknown as (event: unknown) => Promise<void>;
    await expect(trigger({ params: { runId: run.id }, data: {
      before: { exists: true, data: () => malformed }, after: { data: () => malformed },
    } })).resolves.toBeUndefined();
    expect(mocks.flushDerived).not.toHaveBeenCalled();
  });
  it('a failed or saturated recovery still probes on its scheduled tick without masking the original result', async () => {
    const recovery = recoverConnectionHistoryImports as unknown as (event: any) => Promise<void>;
    mocks.depth.mockRejectedValueOnce(new Error('PRIVATE_DEPTH'));
    mocks.probe.mockRejectedValueOnce(new Error('PRIVATE_PROBE'));
    await expect(recovery({ scheduleTime: '2026-10-09T12:00:00Z' })).rejects.toThrow('PRIVATE_DEPTH');
    expect(signals()).toContainEqual({ telemetryVersion: 1, event: 'recovery_run', provider: 'unknown', outcome: 'failed' });
    expect(mocks.probeUnavailable).toHaveBeenCalledOnce();
    mocks.depth.mockResolvedValue(1000);
    await recovery({ scheduleTime: '2026-10-09T12:00:00Z' });
    expect(mocks.probe).toHaveBeenCalledTimes(2);
    await recovery({ scheduleTime: '2026-10-09T12:01:00Z' });
    expect(mocks.probe).toHaveBeenCalledTimes(2);
  });

});
