import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';
import { DataHeartRate } from '@sports-alliance/sports-lib/metrics';
import { prepareBenchmarkEvidence } from '../../../shared/benchmark-evidence-snapshot';
import { benchmarkSavedAnalysisSchema, type BenchmarkSavedAnalysis } from '../../../shared/benchmark-analysis';
import { benchmarkSourceDigest } from '../events/benchmark-evidence-store';
import { benchmarkComparisonRef, readBenchmarkTool as readTool } from './benchmark.service';
import { BENCHMARK_OUTPUTS } from './benchmark.schemas';

const startMs = 1_800_000_000_000;
const access = { uid: 'synthetic-owner', connectionId: 'connection-1', scopes: ['benchmarks:read'] };
const eventId = 'synthetic-comparison';
const eventPath = `users/${access.uid}/events/${eventId}`;
const ref = benchmarkComparisonRef(access, eventId);

function fixture(size: number) {
  const activityIds = Array.from({ length: size }, (_, i) => `recording-${i}`);

  const recordings = activityIds.map((_, device) => ({ startMs, endMs: startMs + 120_000,
    indexAt: (timeMs: number) => Math.round((timeMs - startMs) / 1000),
    streams: { [DataHeartRate.type]: Array.from({ length: 121 }, (_, i) => device === size - 1 && i > 100 ? null : 100 + i % 20 + device) },
    totals: {}, quality: [] }));

  const evidence = prepareBenchmarkEvidence({ eventId, activityIds, sourceRevision: 0, reference: null, autoAlignTime: false }, recordings);
  const parent = { startDate: startMs, mergeType: 'benchmark', benchmarkSourceRevision: 0, originalFiles: [{ path: 'private-original', generation: '1' }], activitiesCount: size };

  const prepared = { ...evidence, version: 1, sourceDigest: benchmarkSourceDigest(parent), eventCreatedAt: startMs,
    preparedAtMs: startMs + 1000, provenance: 'upload' };

  const { eventId: _eventId, ...snapshot } = prepared;

  type SyntheticRow = typeof parent | { result: typeof snapshot | BenchmarkSavedAnalysis } | { eventID: string; startDate: number; creator: { serialNumber: string } };

  const rows = new Map<string, SyntheticRow>([[eventPath, parent], [`${eventPath}/metaData/benchmarkEvidence`, { result: snapshot }]]);
  activityIds.forEach(id => rows.set(`users/${access.uid}/activities/${id}`, { eventID: eventId, startDate: startMs, creator: { serialNumber: 'private' } }));
  const db = new Firestore({ projectId: 'demo-benchmark-fixture' });

  function snap(path: string) {
    const data = rows.get(path);
    // SAFETY: synthetic snapshots implement every DocumentSnapshot member the read service consumes.

    return { ref: db.doc(path), id: db.doc(path).id, exists: Boolean(data), createTime: data ? Timestamp.fromMillis(startMs) : undefined,
      updateTime: data ? Timestamp.fromMillis(startMs + 10) : undefined, data: () => data } as FirebaseFirestore.DocumentSnapshot;
  }

  vi.spyOn(db, 'getAll').mockImplementation(async (...refs) => refs.flatMap(item => 'path' in item ? [snap(item.path)] : []));
  const authorize = vi.fn(async () => undefined);

  return { rows, evidence, parent, deps: { db, authorize } };
}

function readBenchmarkTool(tool: Parameters<typeof readTool>[0], caller: typeof access, args: Parameters<typeof readTool>[1]['arguments'], deps: ReturnType<typeof fixture>['deps']) {
  return readTool(tool, { ...caller, arguments: args }, deps);
}

describe('device comparison evidence through MCP data reads', () => {
  it.each([4, 10])('projects every available pair for %i devices, with measured windows and no private source data', async size => {
    const { deps, evidence } = fixture(size);
    const result = await readBenchmarkTool('get_benchmark_comparison', access, { comparisonRef: ref }, deps);
    const overview = BENCHMARK_OUTPUTS.get_benchmark_comparison.parse(result);
    expect(overview.status).toBe('current');
    expect(overview.devices).toHaveLength(size);
    expect(overview.clock?.expectedCommonClockSampleCount).toBe(121);
    expect(overview.metrics.find(metric => metric.metric === DataHeartRate.type)?.validDevicePairCount).toBe(size * (size - 1) / 2);
    expect(overview.devices.every(device => device.activityRef === null)).toBe(true);
    expect(JSON.stringify(overview)).not.toMatch(/private-original|serialNumber|recording-0|sourceDigest|receipt/);

    const detail = BENCHMARK_OUTPUTS.get_benchmark_metric.parse(await readBenchmarkTool('get_benchmark_metric', access, {
      comparisonRef: ref, snapshotRef: overview.snapshotRef, metric: DataHeartRate.type,
    }, deps));

    expect(detail.pairs).toHaveLength(size * (size - 1) / 2);
    expect(detail.pairs[0]).toMatchObject({ a: 'D1', b: 'D2', mae: 1, bias: 1, pairedSampleCount: 121 });
    expect(detail.metric.readings.at(-1)?.validSampleCount).toBe(101);
    expect(detail.strongestWindows.length).toBeGreaterThan(0);
    expect(evidence.windows.find(metric => metric.type === DataHeartRate.type)?.windows).toHaveLength(detail.pairs.length);

    const focused = BENCHMARK_OUTPUTS.get_benchmark_metric.parse(await readBenchmarkTool('get_benchmark_metric', access, {
      comparisonRef: ref, snapshotRef: overview.snapshotRef, metric: DataHeartRate.type, devices: ['D1', 'D2'], fromSeconds: 0, toSeconds: 10,
    }, deps));

    expect(focused.pairs).toHaveLength(1);
    expect(focused.intervalEvidence).toBe('unavailable');
    expect(focused.exactCustomInterval).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(overview))).toBeLessThan(24 * 1024);
  });

  it('keeps pending and stale results distinct and rejects a pre-change snapshot reference', async () => {
    const { deps, parent } = fixture(4);
    const current = BENCHMARK_OUTPUTS.get_benchmark_comparison.parse(await readBenchmarkTool('get_benchmark_comparison', access, { comparisonRef: ref }, deps));
    Object.assign(parent, { benchmarkSourceWritePending: true });
    const pending = BENCHMARK_OUTPUTS.get_benchmark_comparison.parse(await readBenchmarkTool('get_benchmark_comparison', access, { comparisonRef: ref, includeHistorical: true }, deps));
    expect(pending).toMatchObject({ status: 'write_pending', snapshotRef: null, metrics: [] });
    Object.assign(parent, { benchmarkSourceWritePending: false, benchmarkSourceRevision: 1 });
    const historical = BENCHMARK_OUTPUTS.get_benchmark_comparison.parse(await readBenchmarkTool('get_benchmark_comparison', access, { comparisonRef: ref, includeHistorical: true }, deps));
    expect(historical.status).toBe('historical');
    expect(historical.metrics.length).toBeGreaterThan(0);
    await expect(readBenchmarkTool('get_benchmark_metric', access, { comparisonRef: ref, snapshotRef: current.snapshotRef, metric: DataHeartRate.type }, deps)).rejects.toThrow('changed');
    const historicalDetail = await readBenchmarkTool('get_benchmark_metric', access, { comparisonRef: ref, snapshotRef: historical.snapshotRef, metric: DataHeartRate.type }, deps);
    expect(historicalDetail).toMatchObject({ status: 'historical' });
  });

  it('treats a changed original-file generation as historical even before the source revision advances', async () => {
    const { deps, parent } = fixture(4);
    parent.originalFiles[0].generation = '2';

    const result = await readBenchmarkTool('get_benchmark_comparison', access, { comparisonRef: ref }, deps);

    expect(result).toMatchObject({ status: 'historical', snapshotRef: null, metrics: [] });
  });

  it.each([false, true])('retains the prepared windows and rejects stale paid evidence (manifest bound: %s)', async manifestBound => {
    const { deps, parent, rows, evidence } = fixture(4);

    const saved = benchmarkSavedAnalysisSchema.parse({ version: 1, requestId: '00000000-0000-4000-8000-000000000001', signature: 'a'.repeat(64),
      eventCreatedAt: startMs, generatedAtMs: startMs + 2000, activityIds: evidence.activityIds, sourceRevision: 0,
      reference: null, autoAlignTime: false, language: 'en', evidence: evidence.evidence,
      interpretation: { summary: 'Synthetic agreement', metrics: evidence.evidence.metrics.map(metric => ({ type: metric.type,
        evidenceIds: [evidence.evidence.findings.find(finding => finding.type === metric.type)!.id], interpretation: 'Compare readings.' })),
        findings: evidence.evidence.findings.map(finding => ({ id: finding.id, interpretation: 'Inspect the evidence.' })) } });

    if (manifestBound) saved.sourceDigest = benchmarkSourceDigest(parent);

    rows.set(`${eventPath}/metaData/benchmarkAnalysis`, { result: saved });

    const overview = BENCHMARK_OUTPUTS.get_benchmark_comparison.parse(await readBenchmarkTool('get_benchmark_comparison', access,
      { comparisonRef: ref, includeSavedInterpretation: true }, deps));

    expect(overview).toMatchObject({ status: 'current', savedInterpretation: manifestBound ? saved.interpretation : null });

    const detail = BENCHMARK_OUTPUTS.get_benchmark_metric.parse(await readBenchmarkTool('get_benchmark_metric', access,
      { comparisonRef: ref, snapshotRef: overview.snapshotRef, metric: DataHeartRate.type }, deps));

    expect(detail.strongestWindows).toHaveLength(6);
    parent.originalFiles[0].generation = '2';
    expect(await readBenchmarkTool('get_benchmark_comparison', access, { comparisonRef: ref }, deps)).toMatchObject({ status: 'historical', snapshotRef: null, metrics: [] });
    expect(await readBenchmarkTool('get_benchmark_comparison', access, { comparisonRef: ref, includeHistorical: true, includeSavedInterpretation: true }, deps))
      .toMatchObject({ status: 'historical', savedInterpretation: saved.interpretation });
  });

  it('denies cross-owner and cross-connection references and missing permissions before evidence reads', async () => {
    const { deps } = fixture(4);

    for (const other of [{ ...access, uid: 'another-owner' }, { ...access, connectionId: 'another-connection' }, { ...access, scopes: [] }]) {
      await expect(readBenchmarkTool('get_benchmark_comparison', other, { comparisonRef: ref }, deps)).rejects.toThrow();
    }

    expect(deps.db.getAll).not.toHaveBeenCalled();
  });

  it('reports absent evidence and denies deleted parent access even if a snapshot remains', async () => {
    const { deps, rows } = fixture(4);
    rows.delete(`${eventPath}/metaData/benchmarkEvidence`);
    expect(await readBenchmarkTool('get_benchmark_comparison', access, { comparisonRef: ref }, deps)).toMatchObject({ status: 'needs_preparation', metrics: [] });
    rows.delete(eventPath);
    await expect(readBenchmarkTool('get_benchmark_comparison', access, { comparisonRef: ref }, deps)).rejects.toThrow('unavailable');
  });
});
