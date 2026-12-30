import { afterAll, describe, expect, it, vi } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import { analyzeBenchmarkGroup } from '../../../shared/benchmark-group-evidence';
import { BENCHMARK_TERMINAL_RECEIPT_REASON, validateBenchmarkRequest, type BenchmarkAnalysisRequest } from '../../../shared/benchmark-analysis';
import fixtures from '../../../tools/model-eval/benchmark.cjs';
import { createBenchmarkAnalysisStore } from './benchmark-analysis-store';
import { runGenerateBenchmarkAnalysis } from './benchmark-analysis-callable';
import { createAssistantQuota } from './quota';

const host = process.env.FIRESTORE_EMULATOR_HOST;

describe.skipIf(!host)('Benchmark analysis persisted admission', () => {
  if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Loopback emulator required');
  const db = new Firestore({ projectId: 'demo-benchmark-analysis' });
  afterAll(() => db.terminate());

  it('admits one concurrent request, replays a saved result and fences reparse and deletion', async () => {
    const uid = `analysis-${randomUUID()}`, user = db.doc(`users/${uid}`);
    const input: BenchmarkAnalysisRequest = { ...fixtures.benchmarkRequest(fixtures.benchmarkCases[1], { analyzeBenchmarkGroup, validateBenchmarkRequest }), requestId: randomUUID() };
    const event = user.collection('events').doc(input.eventId);
    const metadata = event.collection('metaData').doc('benchmarkAnalysis');
    const store = createBenchmarkAnalysisStore(() => db);

    const allowance = createAssistantQuota({ db: () => db, getUserRoleAndGracePeriod: async () => ({ role: 'free' }),
      getActiveSubscriptionPeriod: async () => null, isGracePeriodActive: () => false });

    const quota = { reserve: vi.fn(allowance.reserveAssistantQuotaForRequest), release: vi.fn(allowance.releaseAssistantQuotaReservation) };
    const generation = { reached: false, release: () => {} };
    const gate = new Promise<void>(resolve => { generation.release = resolve; });

    const deps = { store, now: Date.now, legal: vi.fn(), ...quota, generate: vi.fn(async (request: BenchmarkAnalysisRequest) => {
      generation.reached = true;
      await gate;

      return { summary: 'Synthetic agreement', metrics: request.evidence.metrics.map(metric => ({ type: metric.type,
        evidenceIds: [request.evidence.findings.find(item => item.type === metric.type)!.id], interpretation: 'Compare measurements.' })),
        findings: request.evidence.findings.map(item => ({ id: item.id, interpretation: 'Inspect the evidence.' })) };
    }) };

    const auth = { auth: { uid }, app: {} };
    let inFlight: Promise<unknown> | null = null;

    try {
      await user.set({});
      await event.set({ isMerge: true, mergeType: 'multi', benchmarkSourceRevision: 0 });
      await Promise.all(input.activityIds.map(id => user.collection('activities').doc(id).set({ eventID: input.eventId })));
      await expect(runGenerateBenchmarkAnalysis(input, auth, deps)).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(quota.reserve).not.toHaveBeenCalled();
      expect(deps.generate).not.toHaveBeenCalled();
      await event.update({ mergeType: 'benchmark' });
      inFlight = runGenerateBenchmarkAnalysis(input, auth, deps);
      await vi.waitFor(() => expect(generation.reached).toBe(true), { timeout: 5000 });
      await expect(runGenerateBenchmarkAnalysis(input, auth, deps)).rejects.toMatchObject({ code: 'aborted' });
      generation.release();
      const first = await inFlight;
      expect(await runGenerateBenchmarkAnalysis(input, auth, deps)).toEqual(first);
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 1, activeRequestCount: 0 });
      expect((await metadata.get()).get('result.requestId')).toBe(input.requestId);
      const failedRequest = { ...input, requestId: randomUUID() };
      deps.generate.mockRejectedValueOnce(new Error('Invalid model response')).mockRejectedValueOnce(new Error('Still invalid'));
      await expect(runGenerateBenchmarkAnalysis(failedRequest, auth, deps)).rejects.toMatchObject({ code: 'unavailable' });
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 1, activeRequestCount: 0 });
      expect((await metadata.get()).get('result.requestId')).toBe(input.requestId);
      await expect(runGenerateBenchmarkAnalysis(failedRequest, auth, deps)).rejects.toMatchObject({
        code: 'failed-precondition', details: { reason: BENCHMARK_TERMINAL_RECEIPT_REASON },
      });
      const lostReservation = { ...input, requestId: randomUUID() };
      const originalGenerate = deps.generate.getMockImplementation()!;
      deps.generate.mockImplementationOnce(async request => {
        const reservation = await quota.reserve.mock.results.at(-1)!.value;
        await allowance.releaseAssistantQuotaReservation(reservation);

        return originalGenerate(request);
      });
      await expect(runGenerateBenchmarkAnalysis(lostReservation, auth, deps)).rejects.toMatchObject({ code: 'unavailable' });
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 1, activeRequestCount: 0 });
      expect((await metadata.get()).get('result.requestId')).toBe(input.requestId);
      const second = { ...input, requestId: randomUUID() };
      generation.reached = false;
      const secondGate = new Promise<void>(resolve => { generation.release = resolve; });
      const firstGenerate = deps.generate.getMockImplementation()!;
      deps.generate.mockImplementationOnce(async input => {
        generation.reached = true;
        await secondGate;

        return firstGenerate(input);
      });
      const secondFlight = runGenerateBenchmarkAnalysis(second, auth, deps);
      inFlight = secondFlight;
      await vi.waitFor(() => expect(generation.reached).toBe(true), { timeout: 5000 });
      await event.update({ benchmarkSourceWritePending: true });
      generation.release();
      await expect(secondFlight).rejects.toMatchObject({ code: 'failed-precondition' });
      await expect(runGenerateBenchmarkAnalysis({ ...input, requestId: randomUUID() }, auth, deps)).rejects.toMatchObject({ code: 'failed-precondition' });
      await event.update({ benchmarkSourceWritePending: false, benchmarkSourceRevision: 1 });
      await expect(runGenerateBenchmarkAnalysis({ ...input, requestId: randomUUID() }, auth, deps)).rejects.toMatchObject({ code: 'failed-precondition' });
      const next = await store.begin(uid, { ...input, sourceRevision: 1, requestId: randomUUID() });
      expect('token' in next).toBe(true);
      await db.doc(`userDeletionTombstones/${uid}`).set({});
      await expect(runGenerateBenchmarkAnalysis({ ...input, sourceRevision: 1, requestId: randomUUID() }, auth, deps)).rejects.toMatchObject({ code: 'permission-denied' });
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 1, activeRequestCount: 0 });
      expect((await metadata.get()).get('result.requestId')).toBe(input.requestId);
    } finally {
      generation.release();
      await inFlight?.catch(() => undefined);
      await db.recursiveDelete(user);
      await db.doc(`userDeletionTombstones/${uid}`).delete();
    }
  }, 30_000);
});
