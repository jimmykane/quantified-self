import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as logger from 'firebase-functions/logger';
import { HttpsError } from 'firebase-functions/v2/https';
import { DERIVED_FORM_PAYLOAD_VERSION, DERIVED_METRIC_KINDS, DERIVED_METRIC_SCHEMA_VERSION } from '../../../shared/derived-metrics';
import { isMcpTrainingMetricPayloadReadable } from '../mcp/data.service';

const mocks = vi.hoisted(() => ({
    firestore: vi.fn(),
    get: vi.fn(),
    markDirty: vi.fn(),
}));

vi.mock('firebase-functions/v2/https', async (importOriginal) => ({
    ...await importOriginal<typeof import('firebase-functions/v2/https')>(),
    onCall: vi.fn((_options, handler) => handler),
}));

vi.mock('firebase-admin', () => ({ firestore: mocks.firestore }));

vi.mock('./derived-metrics.service', () => ({ markDerivedMetricsDirtyAndMaybeQueue: mocks.markDirty }));

vi.mock('../mcp/data.service', () => ({ isMcpTrainingMetricPayloadReadable: vi.fn(() => false) }));

import { ensureDerivedMetrics } from './ensure-derived-metrics';

const invoke = ensureDerivedMetrics as unknown as (request: unknown) => Promise<unknown>;

const request = () => ({
    auth: { uid: 'synthetic-private-owner', token: { email: 'private@example.invalid' } },
    app: { appId: 'synthetic-private-app', token: 'synthetic-private-token' },
    data: { metricKinds: [DERIVED_METRIC_KINDS.FormNow], privateValue: 'synthetic-private-payload' },
    rawRequest: { headers: { authorization: 'synthetic-private-credentials' } },
});

const response = { accepted: true, queued: true, generation: 2, metricKinds: [DERIVED_METRIC_KINDS.FormNow] };

describe('ensureDerivedMetrics rejection diagnostics', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('FUNCTIONS_EMULATOR', 'false');
        mocks.get.mockReset().mockResolvedValue({ data: () => ({}), docs: [] });
        mocks.markDirty.mockReset().mockResolvedValue(response);
        vi.mocked(isMcpTrainingMetricPayloadReadable).mockReset().mockReturnValue(false);

        const ref = {
            get: mocks.get,
            getAll: vi.fn().mockResolvedValue([{ exists: true }, { exists: false }]),
            doc: vi.fn().mockReturnThis(),
            collection: vi.fn().mockReturnThis(),
            orderBy: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            select: vi.fn().mockReturnThis(),
        };

        mocks.firestore.mockReset().mockReturnValue(ref);
        vi.mocked(logger.warn).mockReset();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('keeps authentication rejection ahead of App Check and all data access', async () => {
        await expect(invoke({ ...request(), auth: undefined, app: undefined })).rejects.toMatchObject({
            code: 'unauthenticated', message: 'The function must be called while authenticated.',
        });
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            '[derived-metrics] ensureDerivedMetrics request rejected.',
            { stage: 'authentication', errorCode: 'unauthenticated', reason: 'authentication_required' },
        );
        expect(mocks.firestore).not.toHaveBeenCalled();
        expect(mocks.markDirty).not.toHaveBeenCalled();
    });

    it('logs only fixed labels for an unverified App Check context and preserves its response', async () => {
        await expect(invoke({ ...request(), app: undefined })).rejects.toMatchObject({
            code: 'failed-precondition', message: 'App Check verification failed.',
        });
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            '[derived-metrics] ensureDerivedMetrics request rejected.',
            { stage: 'app_check', errorCode: 'failed-precondition', reason: 'app_check_unverified' },
        );
        expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('synthetic-private');
        expect(mocks.firestore).not.toHaveBeenCalled();
        expect(mocks.markDirty).not.toHaveBeenCalled();
    });

    it('leaves successful freshness checks and metric selection unchanged without new logs', async () => {
        await expect(invoke(request())).resolves.toBe(response);
        expect(mocks.markDirty).toHaveBeenCalledExactlyOnceWith('synthetic-private-owner', [DERIVED_METRIC_KINDS.FormNow], { background: true });
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
    });

    it.each(['queued', 'writing', 'failed', 'expired', 'ready'])('denies a locked or overdue %s demo before starting work', async state => {
        const demoAccount = { state, expires: Date.now() + (state === 'ready' ? -1 : 60000) };
        mocks.firestore().getAll.mockResolvedValue([{ exists: true, data: () => ({ demoAccount }) }, { exists: false }]);
        await expect(invoke(request())).rejects.toMatchObject({ code: 'permission-denied' });
        expect(mocks.get).not.toHaveBeenCalled();
        expect(mocks.markDirty).not.toHaveBeenCalled();
    });

    it.each([true, false])('uses a persisted Form build timestamp for overlapping requests (valid timestamp: %s)', async (validTimestamp) => {
        const nowMs = Date.now();
        const builtAtMs = nowMs - 60_000;
        const previousDayMs = Math.floor(builtAtMs / 86_400_000) * 86_400_000 - 86_400_000;
        const metricsPath = 'users/synthetic-private-owner/derivedMetrics';

        const currentSnapshot = {
            status: 'ready', schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            builtFromEventMutationVersion: 10, updatedAtMs: builtAtMs,
        };

        const docsByPath = new Map(Object.entries({
            [`${metricsPath}/coordinator`]: {
                status: 'processing', generation: 1, eventMutationVersion: 10, completedAtMs: null,
                startedAtMs: nowMs - 1_000, updatedAtMs: nowMs - 1_000,
                dirtyMetricKinds: [], processingMetricKinds: [DERIVED_METRIC_KINDS.FormNow],
            },
            [`${metricsPath}/form`]: {
                ...currentSnapshot, updatedAtMs: validTimestamp ? builtAtMs : String(builtAtMs), sourceEventCount: 1,
                payload: {
                    payloadVersion: DERIVED_FORM_PAYLOAD_VERSION, dayBoundary: 'UTC', excludesMergedEvents: true,
                    rangeStartDayMs: previousDayMs, rangeEndDayMs: previousDayMs,
                    dailyLoads: [{ dayMs: previousDayMs, load: 42, activityCount: 1 }],
                },
            },
            [`${metricsPath}/form_now`]: { ...currentSnapshot, status: 'building' },
        }));

        const eventsQuery = {
            orderBy: vi.fn(() => eventsQuery), limit: vi.fn(() => eventsQuery), select: vi.fn(() => eventsQuery),
            get: vi.fn().mockResolvedValue({ docs: [{ updateTime: { toMillis: () => builtAtMs - 1_000 } }] }),
        };

        mocks.firestore.mockReturnValue({
            getAll: vi.fn().mockResolvedValue([{ exists: true }, { exists: false }]),
            doc: vi.fn((path: string) => ({ get: vi.fn().mockResolvedValue({ data: () => docsByPath.get(path) }) })),
            collection: vi.fn(() => ({ doc: vi.fn(() => ({ collection: vi.fn(() => eventsQuery) })) })),
        });
        vi.mocked(isMcpTrainingMetricPayloadReadable).mockReturnValue(true);
        const metricKinds = [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.FormNow];
        const result = await invoke({ ...request(), data: { metricKinds } });

        if (validTimestamp) {
            expect(result).toEqual({ accepted: true, queued: false, generation: 1, metricKinds });
            expect(mocks.markDirty).not.toHaveBeenCalled();
        } else {
            expect(mocks.markDirty).toHaveBeenCalledExactlyOnceWith('synthetic-private-owner', [DERIVED_METRIC_KINDS.Form], { background: true });
        }
    });

    it('preserves the local emulator App Check bypass', async () => {
        vi.stubEnv('FUNCTIONS_EMULATOR', 'true');
        await expect(invoke({ ...request(), app: undefined })).resolves.toBe(response);
        expect(logger.warn).not.toHaveBeenCalled();
    });

    it('keeps an asynchronous HttpsError intact without logging its private message or details', async () => {
        const error = new HttpsError('resource-exhausted', 'synthetic-private-error', { uid: 'synthetic-private-owner' });
        mocks.get.mockRejectedValue(error);
        await expect(invoke(request())).rejects.toBe(error);
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            '[derived-metrics] ensureDerivedMetrics request rejected.',
            { stage: 'freshness_check', errorCode: 'resource-exhausted', reason: 'request_rejected' },
        );
        expect(logger.error).not.toHaveBeenCalled();
        expect(mocks.markDirty).not.toHaveBeenCalled();
    });

    it('leaves unexpected error logging to Firebase instead of duplicating it', async () => {
        const error = new Error('synthetic-private-error');
        mocks.get.mockRejectedValue(error);
        await expect(invoke(request())).rejects.toBe(error);
        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
    });

    it('preserves the original rejection if logging fails', async () => {
        vi.mocked(logger.warn).mockImplementationOnce(() => { throw new Error('logger failure'); });
        await expect(invoke({ ...request(), app: undefined })).rejects.toMatchObject({
            code: 'failed-precondition', message: 'App Check verification failed.',
        });
        expect(mocks.firestore).not.toHaveBeenCalled();
    });
});
