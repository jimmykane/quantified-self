import { afterEach, describe, expect, it, vi } from 'vitest';
import { DERIVED_METRIC_KINDS } from '../../../shared/derived-metric-kinds';
import * as logger from 'firebase-functions/logger';
import { derivedMetricsPendingAge, observeDerivedMetricsQueue, DERIVED_METRICS_PROBE_FIELDS,
    DERIVED_METRICS_PROBE_LIMIT, DERIVED_METRICS_PROBE_TIMEOUT_MS } from './monitoring-probe';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn() }));

const now = 1_800_000_000_000;

const row = () => ({ entryType: 'coordinator', status: 'queued', generation: 2,
    dirtyMetricKinds: [DERIVED_METRIC_KINDS.Form], processingMetricKinds: [DERIVED_METRIC_KINDS.Form],
    requestedAtMs: now - 60 * 60_000, startedAtMs: now - 40 * 60_000, updatedAtMs: now - 5 * 60_000 });

describe('derived generation-only observation timing', () => {
    afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
    it('uses pending-generation timestamps even while coalescing keeps updating metadata', () => {
        expect(derivedMetricsPendingAge(row(), now)).toBe(60 * 60_000);
        expect(derivedMetricsPendingAge({ ...row(), updatedAtMs: now }, now)).toBe(60 * 60_000);
        expect(derivedMetricsPendingAge({ ...row(), status: 'processing' }, now)).toBe(40 * 60_000);
        expect(derivedMetricsPendingAge({ ...row(), status: 'idle', completedAtMs: 1, activityDate: 1 }, now)).toBe('excluded');
    });
    it('excludes the maximum native retry backoff and observes genuinely stranded failures afterward', () => {
        expect(derivedMetricsPendingAge({ ...row(), status: 'failed' }, now)).toBe('excluded');
        const old = { ...row(), status: 'failed', requestedAtMs: now - 6 * 3_600_000, updatedAtMs: now - 4 * 3_600_000 };
        expect(derivedMetricsPendingAge(old, now)).toBe(6 * 3_600_000);
        expect(derivedMetricsPendingAge({ ...old, updatedAtMs: old.updatedAtMs + 1 }, now)).toBe('excluded');
    });
    it.each([
        { requestedAtMs: null }, { requestedAtMs: '1' }, { requestedAtMs: -1 }, { requestedAtMs: Infinity },
        { updatedAtMs: NaN }, { generation: 1.2 }, { generation: null }, { generation: -1 },
        { requestedAtMs: now + DERIVED_METRICS_PROBE_TIMEOUT_MS + 1 }, { dirtyMetricKinds: [] },
        { dirtyMetricKinds: ['PRIVATE_METRIC'] }, { dirtyMetricKinds: [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.Form] },
        { entryType: 'snapshot' },
    ])('keeps malformed coordinator metadata unknown: %j', patch => {
        expect(derivedMetricsPendingAge({ ...row(), ...patch }, now)).toBe('unknown');
    });
    it('allows only the short observation race window, never negative ages', () => {
        expect(derivedMetricsPendingAge({ ...row(), requestedAtMs: now + 1 }, now)).toBe(0);
    });
    it.each(['queued', 'failed'])('excludes intentionally future %s work and ages only eligible waiting time afterward', status => {
        const scheduled = { ...row(), status, updatedAtMs: now - 5 * 3_600_000, buildNotBeforeMs: now + 120_000 };
        expect(derivedMetricsPendingAge(scheduled, now)).toBe('excluded');
        expect(derivedMetricsPendingAge(scheduled, scheduled.buildNotBeforeMs)).toBe(0);
        expect(derivedMetricsPendingAge(scheduled, scheduled.buildNotBeforeMs + 60_000)).toBe(60_000);
    });
    it('retains legacy timing and never uses a queued deadline to hide a processing claim', () => {
        for (const buildNotBeforeMs of [undefined, null, 0]) {
            expect(derivedMetricsPendingAge({ ...row(), buildNotBeforeMs }, now)).toBe(60 * 60_000);
        }

        expect(derivedMetricsPendingAge({ ...row(), status: 'processing', buildNotBeforeMs: now + 120_000 }, now)).toBe(40 * 60_000);
    });
    it('keeps invalid scheduling metadata unknown without coercion or a false idle zero', () => {
        for (const buildNotBeforeMs of ['PRIVATE_DEADLINE', -1, Infinity, {}, { toString: null }]) {
            expect(derivedMetricsPendingAge({ ...row(), buildNotBeforeMs }, now)).toBe('unknown');
        }
    });
    it.each(['dirtyMetricKinds', 'processingMetricKinds'])('rejects non-string %s without coercing persisted objects', field => {
        const status = field === 'dirtyMetricKinds' ? 'queued' : 'processing';

        for (const value of [null, 1, { toString: null }, { toString: 'PRIVATE_KIND' }]) {
            expect(derivedMetricsPendingAge({ ...row(), status, [field]: [value] }, now)).toBe('unknown');
        }

        const toString = vi.fn(() => DERIVED_METRIC_KINDS.Form);
        expect(derivedMetricsPendingAge({ ...row(), status, [field]: [{ toString }] }, now)).toBe('unknown');
        expect(toString).not.toHaveBeenCalled();
    });
    it('uses generation only as a sparse-index tie breaker while preserving the masked bounded oldest-update query', async () => {
        const query = { where: vi.fn().mockReturnThis(), orderBy: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(), get: vi.fn().mockResolvedValue({ docs: [], size: 0 }) };

        const collectionGroup = vi.fn(() => query);
        const runTransaction = vi.fn();
        await observeDerivedMetricsQueue({ collectionGroup, runTransaction } as unknown as FirebaseFirestore.Firestore, now);
        expect(collectionGroup).toHaveBeenCalledExactlyOnceWith('derivedMetrics');
        expect(query.where.mock.calls).toEqual([
            ['entryType', '==', 'coordinator'], ['status', 'in', ['queued', 'processing', 'failed']],
        ]);
        expect(query.orderBy.mock.calls).toEqual([['updatedAtMs'], ['generation']]);
        expect(query.select).toHaveBeenCalledExactlyOnceWith(...DERIVED_METRICS_PROBE_FIELDS);
        expect(query.limit).toHaveBeenCalledExactlyOnceWith(DERIVED_METRICS_PROBE_LIMIT + 1);
        expect(query.get).toHaveBeenCalledOnce();
        expect(runTransaction).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledTimes(3);
    });
    it('bounds a stalled query and suppresses a late healthy result', async () => {
        vi.useFakeTimers();
        let resolve: (value: unknown) => void = () => undefined;

        const query = { where: vi.fn().mockReturnThis(), orderBy: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(), get: () => new Promise(done => { resolve = done; }) };

        const db = { collectionGroup: () => query } as unknown as FirebaseFirestore.Firestore;
        const run = observeDerivedMetricsQueue(db, now);
        await vi.advanceTimersByTimeAsync(DERIVED_METRICS_PROBE_TIMEOUT_MS + 1);
        await run;
        expect(logger.info).toHaveBeenCalledTimes(3);
        resolve({ docs: [], size: 0 }); await vi.runAllTimersAsync();
        expect(logger.info).toHaveBeenCalledTimes(3);
        expect(vi.mocked(logger.info).mock.calls.every(([, fields]) => fields.event === 'queue_sample_unavailable')).toBe(true);
    });
});
