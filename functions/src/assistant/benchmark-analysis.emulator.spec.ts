import { benchmarkComparisonRef, readBenchmarkTool } from '../mcp/benchmark.service';
import { BENCHMARK_OUTPUTS } from '../mcp/benchmark.schemas';
import { assertConnectionAuthorityInTransaction, readAccessGeneration, type McpContentWriteInput } from '../mcp/content-write.service';
import { generateNativeBenchmarkAnalysis, getNativeBenchmarkAnalysisStatus } from '../mcp/benchmark-analysis.service';
import { prepareBenchmarkEvidence } from '../../../shared/benchmark-evidence-snapshot';
import { benchmarkSourceDigest, saveBenchmarkEvidence } from '../events/benchmark-evidence-store';
import { readOwnerBenchmarkEvidenceState } from '../events/benchmark-evidence-context';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { analyzeBenchmarkGroup } from '../../../shared/benchmark-group-evidence';
import { BENCHMARK_TERMINAL_RECEIPT_REASON, benchmarkSavedAnalysisSchema, validateBenchmarkRequest, type BenchmarkAnalysisRequest } from '../../../shared/benchmark-analysis';
import fixtures from '../../../tools/model-eval/benchmark.cjs';
import { createBenchmarkAnalysisStore, type BenchmarkAnalysisStore } from './benchmark-analysis-store';
import { generateBenchmarkAnalysisForOwner, runGenerateBenchmarkAnalysis } from './benchmark-analysis-callable';
import { createAssistantQuota } from './quota';

const host = process.env.FIRESTORE_EMULATOR_HOST;

describe.skipIf(!host)('Benchmark analysis persisted admission', () => {
  if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Loopback emulator required');
  const db = new Firestore({ projectId: 'demo-benchmark-analysis' });
  afterAll(() => db.terminate());

  it('saves deterministic four-device evidence without an Assistant reservation and rejects stale or deleted sources', async () => {
    const uid = `evidence-${randomUUID()}`, user = db.doc(`users/${uid}`), eventId = 'comparison';
    const event = user.collection('events').doc(eventId);
    const source = { mergeType: 'benchmark', benchmarkSourceRevision: 0, originalFiles: [{ path: 'synthetic-source', generation: '1' }] };
    const startMs = 1_800_000_000_000;
    const activityIds = ['d1', 'd2', 'd3', 'd4'];

    const input = prepareBenchmarkEvidence({ eventId, activityIds, sourceRevision: 0, reference: null, autoAlignTime: false },
      activityIds.map((_, device) => ({ startMs, endMs: startMs + 120_000, indexAt: time => (time - startMs) / 1000,
        streams: { 'Heart Rate': Array.from({ length: 121 }, (_, i) => 100 + i + device) }, totals: {}, quality: [] })));

    try {
      await user.set({});
      await event.set({ ...source, startDate: startMs });
      await Promise.all(activityIds.map(id => user.collection('activities').doc(id).set({ eventID: eventId })));
      const saved = await saveBenchmarkEvidence(uid, input, 'app', { db, expectedDigest: benchmarkSourceDigest(source) });
      expect(saved.evidence.metrics.find(metric => metric.type === 'Heart Rate')?.pairs).toHaveLength(6);
      expect((await event.collection('metaData').doc('benchmarkEvidence').get()).get('result')).toEqual(saved);
      expect((await event.collection('metaData').doc('benchmarkAnalysis').get()).exists).toBe(false);

      const connection = user.collection('mcpConnections').doc('synthetic-benchmark-connection');
      const scopes = ['benchmarks:read'];
      const access = { uid, connectionId: connection.id, grantId: 'synthetic-grant', scopes, arguments: {} };
      await connection.set({ status: 'active', grantId: access.grantId, scopes });
      await Promise.all([
        user.collection('events').doc('older').set({ mergeType: 'benchmark', startDate: startMs - 1000 }),
        user.collection('events').doc('legacy').set({ isMerge: true, startDate: startMs - 2000 }),
        user.collection('events').doc('multi').set({ mergeType: 'multi', isMerge: true, startDate: startMs - 3000 }),
      ]);
      const deps = { db, authorize: async () => { await readAccessGeneration({ db, now: Date.now }, access, scopes); } };
      const first = BENCHMARK_OUTPUTS.list_benchmark_comparisons.parse(await readBenchmarkTool('list_benchmark_comparisons', { ...access, arguments: { limit: 1 } }, deps));
      expect(first.comparisons).toHaveLength(1);
      expect(first.scanComplete).toBe(false);

      const comparison = BENCHMARK_OUTPUTS.get_benchmark_comparison.parse(await readBenchmarkTool('get_benchmark_comparison',
        { ...access, arguments: { comparisonRef: first.comparisons[0].comparisonRef } }, deps));

      expect(comparison.status).toBe('current');
      expect(comparison.devices).toHaveLength(4);
      expect(await readOwnerBenchmarkEvidenceState(uid, eventId, db)).toMatchObject({ status: 'current', sourceRevision: 0, result: null });
      await event.update({ originalFiles: [{ path: 'synthetic-source', generation: '2' }] });
      expect(await readOwnerBenchmarkEvidenceState(uid, eventId, db)).toMatchObject({ status: 'historical', sourceRevision: 0 });
      expect(await readBenchmarkTool('get_benchmark_comparison', { ...access, arguments: { comparisonRef: first.comparisons[0].comparisonRef } }, deps)).toMatchObject({ status: 'historical', metrics: [] });
      await event.update({ originalFiles: source.originalFiles });
      await user.collection('activities').doc(activityIds[0]).update({ eventID: 'changed-comparison' });
      expect(await readOwnerBenchmarkEvidenceState(uid, eventId, db)).toMatchObject({ status: 'historical', sourceRevision: 0 });
      await user.collection('activities').doc(activityIds[0]).update({ eventID: eventId });
      await saveBenchmarkEvidence(uid, input, 'app', { db, expectedDigest: benchmarkSourceDigest(source) });
      expect(await readOwnerBenchmarkEvidenceState(uid, eventId, db)).toMatchObject({ status: 'current', sourceRevision: 0 });


      const next = BENCHMARK_OUTPUTS.list_benchmark_comparisons.parse(await readBenchmarkTool('list_benchmark_comparisons',
        { ...access, arguments: { limit: 1, cursor: first.nextCursor } }, deps));

      expect(next.comparisons).toHaveLength(1);
      expect(next.scanComplete).toBe(true);

      const all = BENCHMARK_OUTPUTS.list_benchmark_comparisons.parse(await readBenchmarkTool('list_benchmark_comparisons',
        { ...access, arguments: { includeLegacy: true } }, deps));

      expect(all.comparisons).toHaveLength(3);
      await connection.update({ revokedAtMs: Date.now() });
      await expect(readBenchmarkTool('get_benchmark_comparison', { ...access, arguments: { comparisonRef: first.comparisons[0].comparisonRef } }, deps)).rejects.toThrow('required permission');


      const allowance = createAssistantQuota({ db: () => db, getUserRoleAndGracePeriod: async () => ({ role: 'free' }),
        getActiveSubscriptionPeriod: async () => null, isGracePeriodActive: () => false });

      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 0, activeRequestCount: 0 });
      await event.update({ benchmarkSourceWritePending: true });
      await expect(saveBenchmarkEvidence(uid, input, 'app', { db })).rejects.toMatchObject({ code: 'failed-precondition' });
      await event.update({ benchmarkSourceWritePending: false, benchmarkSourceRevision: 1 });
      await expect(saveBenchmarkEvidence(uid, input, 'app', { db })).rejects.toMatchObject({ code: 'failed-precondition' });
      await db.doc(`userDeletionTombstones/${uid}`).set({});
      await expect(saveBenchmarkEvidence(uid, { ...input, sourceRevision: 1 }, 'app', { db })).rejects.toMatchObject({ code: 'permission-denied' });
    } finally { await db.recursiveDelete(user); await db.doc(`userDeletionTombstones/${uid}`).delete(); }
  }, 30_000);

  it('requires a verified source manifest for saved-only evidence and fences same-revision changes during generation', async () => {
    const uid = `saved-only-${randomUUID()}`, user = db.doc(`users/${uid}`);
    const input: BenchmarkAnalysisRequest = { ...fixtures.benchmarkRequest(fixtures.benchmarkCases[0], { analyzeBenchmarkGroup, validateBenchmarkRequest }), requestId: randomUUID() };
    const event = user.collection('events').doc(input.eventId);
    const metadata = event.collection('metaData').doc('benchmarkAnalysis');
    const originalFiles = (generation: string) => [{ path: 'synthetic-source', generation }];
    const source = { mergeType: 'benchmark', benchmarkSourceRevision: input.sourceRevision, originalFiles: originalFiles('1'), startDate: input.evidence.startMs };
    const store = createBenchmarkAnalysisStore(() => db);

    const allowance = createAssistantQuota({ db: () => db, getUserRoleAndGracePeriod: async () => ({ role: 'free' }),
      getActiveSubscriptionPeriod: async () => null, isGracePeriodActive: () => false });

    const deps = { store, now: Date.now, legal: vi.fn(), reserve: vi.fn(allowance.reserveAssistantQuotaForRequest),
      release: vi.fn(allowance.releaseAssistantQuotaReservation), generate: vi.fn(async (request: BenchmarkAnalysisRequest) => ({
        summary: 'Synthetic agreement', metrics: request.evidence.metrics.map(metric => ({ type: metric.type,
          evidenceIds: [request.evidence.findings.find(item => item.type === metric.type)!.id], interpretation: 'Compare measurements.' })),
        findings: request.evidence.findings.map(item => ({ id: item.id, interpretation: 'Inspect the evidence.' })),
      })) };

    const auth = { auth: { uid }, app: {} };
    const connection = user.collection('mcpConnections').doc('synthetic-benchmark-connection');
    const scopes = ['benchmarks:read'];
    const access = { uid, connectionId: connection.id, grantId: 'synthetic-grant', scopes };
    const comparisonRef = benchmarkComparisonRef(access, input.eventId);
    const readDeps = { db, authorize: async () => { await readAccessGeneration({ db, now: Date.now }, { ...access, arguments: {} }, scopes); } };

    const overview = async (includeHistorical = false) => BENCHMARK_OUTPUTS.get_benchmark_comparison.parse(await readBenchmarkTool('get_benchmark_comparison',
      { ...access, arguments: { comparisonRef, includeHistorical, includeSavedInterpretation: true } }, readDeps));

    try {
      await user.set({});
      await event.set(source);
      await connection.set({ status: 'active', grantId: access.grantId, scopes });
      await Promise.all(input.activityIds.map(id => user.collection('activities').doc(id).set({ eventID: input.eventId })));

      // A caller from before manifest pinning can still buy and reopen its report.
      const legacy = await runGenerateBenchmarkAnalysis(input, auth, deps);
      expect(legacy.sourceDigest).toBeUndefined();
      expect((await event.collection('metaData').doc('benchmarkEvidence').get()).exists).toBe(false);
      expect(await readOwnerBenchmarkEvidenceState(uid, input.eventId, db)).toMatchObject({ status: 'historical', savedReportCurrent: false, result: legacy });
      expect(await overview()).toMatchObject({ status: 'historical', snapshotRef: null, metrics: [] });

      // Replacing only the original file generation leaves the revision and activities unchanged.
      await event.update({ originalFiles: originalFiles('2') });
      expect(await readOwnerBenchmarkEvidenceState(uid, input.eventId, db)).toMatchObject({ status: 'historical', savedReportCurrent: false, sourceRevision: input.sourceRevision, result: legacy });
      expect(await overview()).toMatchObject({ status: 'historical', snapshotRef: null, metrics: [] });
      const historical = await overview(true);
      expect(historical).toMatchObject({ status: 'historical', savedInterpretation: legacy.interpretation });
      expect(historical.metrics.length).toBeGreaterThan(0);
      expect(historical.devices.every(device => device.activityRef === null)).toBe(true);

      const verified = { ...input, requestId: randomUUID(), sourceDigest: benchmarkSourceDigest({ originalFiles: originalFiles('2') }) };
      const saved = await runGenerateBenchmarkAnalysis(verified, auth, deps);
      expect((await metadata.get()).get('result.sourceDigest')).toBe(verified.sourceDigest);
      expect(await readOwnerBenchmarkEvidenceState(uid, input.eventId, db)).toMatchObject({ status: 'current', savedReportCurrent: true, result: saved });
      const current = await overview();
      expect(current).toMatchObject({ status: 'current', savedInterpretation: saved.interpretation });
      expect(current.metrics.length).toBeGreaterThan(0);
      expect(JSON.stringify(current)).not.toContain(verified.sourceDigest);

      const generate = deps.generate.getMockImplementation()!;
      deps.generate.mockImplementationOnce(async request => {
        await event.update({ originalFiles: originalFiles('3') });

        return generate(request);
      });
      await expect(runGenerateBenchmarkAnalysis({ ...verified, requestId: randomUUID() }, auth, deps)).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 2, activeRequestCount: 0 });
      expect((await metadata.get()).get('result')).toEqual(saved);
      expect(await readOwnerBenchmarkEvidenceState(uid, input.eventId, db)).toMatchObject({ status: 'historical', savedReportCurrent: false, sourceRevision: input.sourceRevision, result: saved });
      expect(await overview()).toMatchObject({ status: 'historical', snapshotRef: null, metrics: [] });
      expect((await overview(true)).devices.every(device => device.activityRef === null)).toBe(true);

      const refreshedEvidence = prepareBenchmarkEvidence({ eventId: input.eventId, activityIds: input.activityIds, sourceRevision: input.sourceRevision,
        reference: input.reference, autoAlignTime: input.autoAlignTime }, fixtures.recordingsFor(fixtures.benchmarkCases[0]));

      await saveBenchmarkEvidence(uid, refreshedEvidence, 'app', { db, expectedDigest: benchmarkSourceDigest({ originalFiles: originalFiles('3') }) });
      expect(await readOwnerBenchmarkEvidenceState(uid, input.eventId, db)).toMatchObject({ status: 'current', savedReportCurrent: false, result: saved });
      expect(await overview()).toMatchObject({ status: 'current', savedInterpretation: null });

      await expect(runGenerateBenchmarkAnalysis({ ...verified, requestId: randomUUID() }, auth, deps)).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(deps.reserve).toHaveBeenCalledTimes(3);
      expect(deps.generate).toHaveBeenCalledTimes(3);
      const refreshed = await store.begin(uid, { ...verified, requestId: randomUUID(), sourceDigest: benchmarkSourceDigest({ originalFiles: originalFiles('3') }) });
      expect('token' in refreshed).toBe(true);
    } finally { await db.recursiveDelete(user); }
  }, 30_000);

  it('keeps native reuse compatible with the previous app store and fences stale or revoked generation', async () => {
    const uid = `native-mcp-${randomUUID()}`, user = db.doc(`users/${uid}`), eventId = 'comparison';
    const event = user.collection('events').doc(eventId);
    const source = { mergeType: 'benchmark', benchmarkSourceRevision: 0, originalFiles: [{ path: 'synthetic-source', generation: '1' }], startDate: 1_800_000_000_000 };
    const activityIds = ['d1', 'd2'];

    const recordings = activityIds.map((_, device) => ({ startMs: source.startDate, endMs: source.startDate + 120_000,
      indexAt: (time: number) => (time - source.startDate) / 1000, streams: { 'Heart Rate': Array.from({ length: 121 }, (_, i) => 100 + i + device) }, totals: {}, quality: [] }));

    const prepare = (reference: number | null, autoAlignTime: boolean) => prepareBenchmarkEvidence({ eventId, activityIds, sourceRevision: 0, reference, autoAlignTime }, recordings);
    const input = prepare(null, false);

    const scopes = ['benchmarks:read', 'benchmarks:write'];
    const connection = user.collection('mcpConnections').doc('synthetic-native-connection');
    const access = { uid, connectionId: connection.id, grantId: 'native-grant', scopes, arguments: {} };
    const comparisonRef = benchmarkComparisonRef(access, eventId);
    const authority = { db, now: Date.now };

    const allowance = createAssistantQuota({ db: () => db, getUserRoleAndGracePeriod: async () => ({ role: 'free' }),
      getActiveSubscriptionPeriod: async () => null, isGracePeriodActive: () => false });

    const generate = vi.fn(async (request: BenchmarkAnalysisRequest) => ({ summary: 'Synthetic agreement',
      metrics: request.evidence.metrics.map(metric => ({ type: metric.type,
        evidenceIds: [request.evidence.findings.find(item => item.type === metric.type)!.id], interpretation: 'Compare measurements.' })),
      findings: request.evidence.findings.map(item => ({ id: item.id, interpretation: 'Inspect the evidence.' })) }));

    const deps = { ...authority, authorize: async (caller: McpContentWriteInput) => { await readAccessGeneration(authority, caller, scopes); },
      authorizeTransaction: (caller: McpContentWriteInput, tx: FirebaseFirestore.Transaction) => assertConnectionAuthorityInTransaction(authority, tx, caller, scopes),
      generate: (owner: string, request: BenchmarkAnalysisRequest, store: BenchmarkAnalysisStore, abortSignal: AbortSignal) => generateBenchmarkAnalysisForOwner(owner, request, { store, abortSignal },
        { store, legal: vi.fn(), now: Date.now, reserve: allowance.reserveAssistantQuotaForRequest, release: allowance.releaseAssistantQuotaReservation, generate }) };

    const readDeps = { db, authorize: async () => { await deps.authorize(access); } };

    const overview = async () => BENCHMARK_OUTPUTS.get_benchmark_comparison.parse(await readBenchmarkTool('get_benchmark_comparison',
      { ...access, arguments: { comparisonRef, includeSavedInterpretation: true } }, readDeps));

    try {
      await user.set({});
      await event.set(source);
      await connection.set({ status: 'active', grantId: access.grantId, scopes });
      await Promise.all(activityIds.map(id => user.collection('activities').doc(id).set({ eventID: eventId })));
      await saveBenchmarkEvidence(uid, input, 'app', { db, expectedDigest: benchmarkSourceDigest(source) });
      const before = await overview();
      expect(before.savedInterpretation).toBeNull();
      const request = { ...access, arguments: { comparisonRef, snapshotRef: before.snapshotRef, mutationId: randomUUID() } };
      const lookup = (mutationId: string) => ({ ...access, arguments: { comparisonRef, mutationId } });
      await expect(generateNativeBenchmarkAnalysis({ ...request, scopes: ['benchmarks:read'] }, deps)).rejects.toThrow('permissions are required');
      await expect(getNativeBenchmarkAnalysisStatus({ ...lookup(request.arguments.mutationId), scopes: ['benchmarks:read'] }, deps)).rejects.toThrow('permissions are required');
      await expect(generateNativeBenchmarkAnalysis({ ...request, uid: 'another-owner' }, deps)).rejects.toThrow();
      await expect(getNativeBenchmarkAnalysisStatus({ ...lookup(request.arguments.mutationId), connectionId: 'another-connection' }, deps)).rejects.toThrow();
      expect(await getNativeBenchmarkAnalysisStatus(lookup(request.arguments.mutationId), deps)).toMatchObject({ status: 'not_found', creditCost: null });
      expect(generate).not.toHaveBeenCalled();

      const concurrentRequest = { ...request, arguments: { ...request.arguments, mutationId: randomUUID() } };
      const concurrentGate = { entered: () => {}, release: () => {} };
      const entered = new Promise<void>(resolve => { concurrentGate.entered = resolve; });
      const release = new Promise<void>(resolve => { concurrentGate.release = resolve; });

      const concurrent = generateNativeBenchmarkAnalysis(concurrentRequest, { ...deps, generate: async (...args) => {
        concurrentGate.entered();
        await release;

        return deps.generate(...args);
      } });

      await entered;
      const result = await generateNativeBenchmarkAnalysis(request, deps).finally(() => concurrentGate.release());
      expect(result).toMatchObject({ status: 'saved', creditCost: 1, savedReportAvailable: true, savedReportCurrent: true });
      expect(await concurrent).toMatchObject({ status: 'reused', creditCost: 0, savedReportAvailable: true, savedReportCurrent: true });
      expect(await getNativeBenchmarkAnalysisStatus(lookup(concurrentRequest.arguments.mutationId), deps)).toMatchObject({ status: 'reused', creditCost: 0 });
      expect(result.savedInterpretation).not.toBeNull();
      expect((await overview()).savedInterpretation).toEqual(result.savedInterpretation);
      expect(await getNativeBenchmarkAnalysisStatus(lookup(request.arguments.mutationId), deps)).toMatchObject({ status: 'saved', creditCost: 1 });
      expect(await generateNativeBenchmarkAnalysis(request, deps)).toMatchObject({ status: 'saved', creditCost: 1 });
      const reused = { ...request, arguments: { ...request.arguments, mutationId: randomUUID(), language: 'en' } };
      expect(await generateNativeBenchmarkAnalysis(reused, deps)).toMatchObject({ status: 'reused', creditCost: 0 });
      expect(await getNativeBenchmarkAnalysisStatus(lookup(reused.arguments.mutationId), deps)).toMatchObject({ status: 'reused', creditCost: 0 });
      expect(generate).toHaveBeenCalledOnce();
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 1, activeRequestCount: 0 });

      const reportDoc = event.collection('metaData').doc('benchmarkAnalysis');
      const englishReport = (await reportDoc.get()).get('result');

      for (const regenerate of [undefined, false]) {
        const languageRequest = { ...request, arguments: { ...request.arguments, mutationId: randomUUID(), language: 'sl', regenerate } };
        await expect(generateNativeBenchmarkAnalysis(languageRequest, deps)).rejects.toThrow('Explicitly approve replacement with regenerate=true');
        expect(await getNativeBenchmarkAnalysisStatus(lookup(languageRequest.arguments.mutationId), deps)).toMatchObject({ status: 'not_found', creditCost: null });
      }

      expect((await reportDoc.get()).get('result')).toEqual(englishReport);
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 1, activeRequestCount: 0 });
      expect(generate).toHaveBeenCalledOnce();
      const reuseDoc = event.collection('metaData').doc('benchmarkNativeReuse');
      const reuseBeforeApp = (await reuseDoc.get()).data();
      // The previous app callable strictly parsed this metadata and replaced the entire document on save.

      const previousStateSchema = z.object({ result: benchmarkSavedAnalysisSchema.nullable(),
        pending: z.strictObject({ id: z.string(), token: z.string(), startedAtMs: z.number(), eventCreatedAt: z.number(), sourceRevision: z.number().int().nonnegative(),
          sourceDigest: z.string().regex(/^[a-f0-9]{64}$/).optional() }).nullable(),
        receipts: z.array(z.strictObject({ id: z.string(), fingerprint: z.string(), createdAtMs: z.number(), status: z.enum(['running', 'done', 'failed']) })), eventCreatedAt: z.number() });

      expect(previousStateSchema.safeParse((await reportDoc.get()).data()).success).toBe(true);
      expect(reuseBeforeApp?.receipts).toHaveLength(2);

      const previousAppRequest: BenchmarkAnalysisRequest = { eventId, requestId: randomUUID(), activityIds, sourceRevision: input.sourceRevision,
        sourceDigest: benchmarkSourceDigest(source), reference: input.reference, autoAlignTime: input.autoAlignTime, language: 'sl', evidence: input.evidence };

      const appDeps = { store: createBenchmarkAnalysisStore(() => db), legal: vi.fn(), now: Date.now,
        reserve: allowance.reserveAssistantQuotaForRequest, release: allowance.releaseAssistantQuotaReservation, generate };

      const appAuth = { auth: { uid }, app: {} };

      const appResult = await runGenerateBenchmarkAnalysis(previousAppRequest, appAuth, appDeps);
      expect(appResult.language).toBe('sl');
      expect(await runGenerateBenchmarkAnalysis(previousAppRequest, appAuth, appDeps)).toEqual(appResult);
      expect(previousStateSchema.safeParse((await reportDoc.get()).data()).success).toBe(true);
      expect((await reuseDoc.get()).data()).toEqual(reuseBeforeApp);
      expect(generate).toHaveBeenCalledTimes(2);
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 2, activeRequestCount: 0 });

      for (const reusedRequest of [reused, concurrentRequest]) {
        expect(await getNativeBenchmarkAnalysisStatus(lookup(reusedRequest.arguments.mutationId), deps)).toMatchObject({ status: 'reused', creditCost: 0, savedReportAvailable: false });
        expect(await generateNativeBenchmarkAnalysis(reusedRequest, deps)).toMatchObject({ status: 'reused', creditCost: 0, savedReportAvailable: false });
      }

      expect(generate).toHaveBeenCalledTimes(2);
      const regenerate = { ...request, arguments: { ...request.arguments, mutationId: randomUUID(), regenerate: true, language: 'en' } };
      expect(await generateNativeBenchmarkAnalysis(regenerate, deps)).toMatchObject({ status: 'saved', creditCost: 1 });
      expect(generate).toHaveBeenCalledTimes(3);
      expect((await reuseDoc.get()).data()).toEqual(reuseBeforeApp);
      const previousReport = (await reportDoc.get()).get('result');
      const model = generate.getMockImplementation()!;
      const changedRequest = { ...regenerate, arguments: { ...regenerate.arguments, mutationId: randomUUID() } };
      generate.mockImplementationOnce(async modelRequest => {
        await saveBenchmarkEvidence(uid, prepare(0, true), 'app', { db, expectedDigest: benchmarkSourceDigest(source) });

        return model(modelRequest);
      });
      await expect(generateNativeBenchmarkAnalysis(changedRequest, deps)).rejects.toThrow('approved comparison evidence changed');
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 3, activeRequestCount: 0 });
      expect((await reportDoc.get()).get('result')).toEqual(previousReport);
      expect(await getNativeBenchmarkAnalysisStatus(lookup(changedRequest.arguments.mutationId), deps)).toMatchObject({ status: 'failed', creditCost: 0 });
      const changedOverview = await overview();
      expect(changedOverview.reference).toBe('D1');
      expect(changedOverview.savedInterpretation).toBeNull();
      expect(changedOverview.snapshotRef).not.toBe(before.snapshotRef);
      expect(await getNativeBenchmarkAnalysisStatus(lookup(regenerate.arguments.mutationId), deps)).toMatchObject({
        status: 'saved', creditCost: 1, savedReportAvailable: true, savedReportCurrent: false,
      });

      const beforeAdmission = { ...request, arguments: { ...request.arguments, snapshotRef: changedOverview.snapshotRef, mutationId: randomUUID() } };
      await expect(generateNativeBenchmarkAnalysis(beforeAdmission, { ...deps, generate: async (...args) => {
        await saveBenchmarkEvidence(uid, input, 'app', { db, expectedDigest: benchmarkSourceDigest(source) });

        return deps.generate(...args);
      } })).rejects.toThrow('approved comparison evidence changed');
      expect(generate).toHaveBeenCalledTimes(4);
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 3, activeRequestCount: 0 });
      expect((await reportDoc.get()).get('result')).toEqual(previousReport);

      await event.update({ originalFiles: [{ path: 'synthetic-source', generation: '2' }] });
      await expect(generateNativeBenchmarkAnalysis({ ...regenerate, arguments: { ...regenerate.arguments, mutationId: randomUUID() } }, deps)).rejects.toThrow('Current comparison evidence is required');
      expect(generate).toHaveBeenCalledTimes(4);
      await saveBenchmarkEvidence(uid, input, 'app', { db, expectedDigest: benchmarkSourceDigest({ originalFiles: [{ path: 'synthetic-source', generation: '2' }] }) });
      const refreshed = await overview();
      expect(refreshed.savedInterpretation).toBeNull();
      generate.mockImplementationOnce(async modelRequest => {
        await connection.update({ revokedAtMs: Date.now() });

        return model(modelRequest);
      });
      await expect(generateNativeBenchmarkAnalysis({ ...request, arguments: { comparisonRef, snapshotRef: refreshed.snapshotRef, mutationId: randomUUID() } }, deps)).rejects.toThrow();
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 3, activeRequestCount: 0 });
      await expect(getNativeBenchmarkAnalysisStatus(lookup(regenerate.arguments.mutationId), deps)).rejects.toThrow();
      expect((await reportDoc.get()).get('pending')).toBeNull();

      const ownerStore = createBenchmarkAnalysisStore(() => db);

      const ownerRequest: BenchmarkAnalysisRequest = { eventId, requestId: randomUUID(), activityIds, sourceRevision: input.sourceRevision,
        sourceDigest: benchmarkSourceDigest({ originalFiles: [{ path: 'synthetic-source', generation: '2' }] }), reference: input.reference,
        autoAlignTime: input.autoAlignTime, language: 'en', evidence: input.evidence };

      const ownerResult = await runGenerateBenchmarkAnalysis(ownerRequest, { auth: { uid }, app: {} }, {
        store: ownerStore, legal: vi.fn(), now: Date.now, reserve: allowance.reserveAssistantQuotaForRequest,
        release: allowance.releaseAssistantQuotaReservation, generate,
      });

      expect(ownerResult.requestId).toBe(ownerRequest.requestId);
      expect(await allowance.getAssistantQuotaStatus(uid)).toMatchObject({ successfulRequestCount: 4, activeRequestCount: 0 });
    } finally { await db.recursiveDelete(user); }
  }, 30_000);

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
