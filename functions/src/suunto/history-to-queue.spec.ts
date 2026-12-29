'use strict';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as utils from '../utils';
import * as history from '../history';
import { HttpsError } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import { SERVICE_NAME } from './constants';
import { startManualActivityHistory } from '../connection-history/manual-activity';
import { HistoryImportAdmissionError, HistoryLifecycleChangedError } from '../connection-history/execution';

vi.mock('../connection-history/manual-activity', () => ({ startManualActivityHistory: vi.fn() }));

// Mock firebase-functions/v2/https
vi.mock('firebase-functions/v2/https', async (importOriginal) => {
    const actual = await importOriginal<typeof import('firebase-functions/v2/https')>();
    return {
        ...actual,
        onCall: (options: any, handler: any) => {
            return handler;
        },
    };
});

vi.mock('../utils', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../utils')>();
    return {
        ...actual,
        hasProAccess: vi.fn().mockResolvedValue(true),
    };
});

vi.mock('../history', () => ({
    addHistoryToQueue: vi.fn().mockResolvedValue({ successCount: 1, failureCount: 0, processedBatches: 1, failedBatches: 0 }),
    getNextAllowedHistoryImportDate: vi.fn().mockResolvedValue(null)
}));

// Import AFTER mocks
import { addSuuntoAppHistoryToQueue } from './history-to-queue';

// Helper to create mock request
function createMockRequest(overrides: Partial<{
    auth: { uid: string } | null;
    app: object | null;
    data: any;
}> = {}) {
    return {
        auth: overrides.auth !== undefined ? overrides.auth : { uid: 'testUserID' },
        app: overrides.app !== undefined ? overrides.app : { appId: 'test-app' },
        data: overrides.data ?? {},
    };
}

describe('Suunto History to Queue', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (utils.hasProAccess as any).mockResolvedValue(true);
        (history.getNextAllowedHistoryImportDate as any).mockResolvedValue(null);
        vi.mocked(startManualActivityHistory).mockReset();
    });

    describe('addSuuntoAppHistoryToQueue', () => {
    it.each(['valid', 'beta', 'unsupported site', 'impersonated', 'legacy', 'forged origin'])('handles %s notification consent at the callable boundary', async kind => {
      const target = { installationId: '00000000-0000-4000-8000-000000000001', generation: '00000000-0000-4000-8000-000000000002' };
      const input: any = { ...createMockRequest(), data: { startDate: '2026-10-01', endDate: '2026-10-02' } };
      input.auth = { ...input.auth, token: kind === 'impersonated' ? { impersonatedBy: 'admin' } : {} };
      input.rawRequest = { get: () => kind === 'unsupported site' ? 'https://evil.example' : kind === 'beta' ? 'https://beta.quantified-self.io' : 'https://quantified-self.io' };
      input.data = { ...input.data, background: kind !== 'legacy', notification: { ...target, ...(kind === 'forged origin' ? { origin: 'https://quantified-self.io' } : {}) } };

      if (kind === 'valid' || kind === 'beta') {
        await addSuuntoAppHistoryToQueue(input as any);
        expect(vi.mocked(startManualActivityHistory).mock.calls[0][4]).toEqual({ ...target, origin: kind === 'beta' ? 'https://beta.quantified-self.io' : 'https://quantified-self.io' });
      } else {
        await expect(addSuuntoAppHistoryToQueue(input as any)).rejects.toMatchObject({ code: ['unsupported site', 'impersonated'].includes(kind) ? 'permission-denied' : 'invalid-argument' });
        expect(startManualActivityHistory).not.toHaveBeenCalled();
      }
    });
        it('accepts a background request without scanning provider history in the callable', async () => {
            const projection = { runId: 'run', active: true } as Awaited<ReturnType<typeof startManualActivityHistory>>;
            vi.mocked(startManualActivityHistory).mockResolvedValue(projection);
            const request = createMockRequest({ data: { startDate: '2026-10-01T21:00:00Z', endDate: '2026-10-02T20:59:59.999Z', background: true } });
            await expect(addSuuntoAppHistoryToQueue(request as any)).resolves.toEqual({ result: 'History import accepted', historyImport: projection });
            expect(startManualActivityHistory).toHaveBeenCalledWith('testUserID', SERVICE_NAME, new Date(request.data.startDate), new Date(request.data.endDate));
            expect(history.addHistoryToQueue).not.toHaveBeenCalled();
        });
        it('requires reconnect without a legacy scan when the current account cannot be verified', async () => {
            const error = new HttpsError('failed-precondition', 'Reconnect before importing history.');
            vi.mocked(startManualActivityHistory).mockRejectedValue(error);
            await expect(addSuuntoAppHistoryToQueue(createMockRequest({ data: { startDate: '2026-10-01', endDate: '2026-10-02', background: true } }) as any)).rejects.toBe(error);
            expect(history.addHistoryToQueue).not.toHaveBeenCalled();
        });
        it('preserves a background admission cooldown error without falling back to a provider scan', async () => {
            const error = new HttpsError('permission-denied', 'History import is not allowed until 2026-11-01T00:00:00.000Z');
            vi.mocked(startManualActivityHistory).mockRejectedValue(error);
            await expect(addSuuntoAppHistoryToQueue(createMockRequest({ data: { startDate: '2026-10-01', endDate: '2026-10-02', background: true } }) as any)).rejects.toBe(error);
            expect(history.addHistoryToQueue).not.toHaveBeenCalled();
        });
        it('should add history to queue and return success', async () => {
            const recentDate = new Date();
            recentDate.setDate(recentDate.getDate() - 7);
            const endDate = new Date();

            const request = createMockRequest({
                data: {
                    startDate: recentDate.toISOString(),
                    endDate: endDate.toISOString()
                }
            });

            const result = await addSuuntoAppHistoryToQueue(request as any);

            expect(history.getNextAllowedHistoryImportDate).toHaveBeenCalledWith('testUserID', SERVICE_NAME);
            expect(history.addHistoryToQueue).toHaveBeenCalledWith(
                'testUserID',
                SERVICE_NAME,
                expect.any(Date),
                expect.any(Date)
            );
            expect(result).toEqual({
                result: 'History items added to queue',
                stats: { successCount: 1, failureCount: 0, processedBatches: 1, failedBatches: 0 }
            });
        });

        it('should throw error if start date is after end date', async () => {
            const startDate = new Date();
            const endDate = new Date(startDate.getTime() - 86400000); // 1 day before

            const request = createMockRequest({
                data: {
                    startDate: startDate.toISOString(),
                    endDate: endDate.toISOString()
                }
            });

            await expect(addSuuntoAppHistoryToQueue(request as any))
                .rejects.toThrow('Start date is after the end date');
        });

        it('should work if start date and end date are the same', async () => {
            const sameDate = new Date().toISOString();

            const request = createMockRequest({
                data: {
                    startDate: sameDate,
                    endDate: sameDate
                }
            });

            const result = await addSuuntoAppHistoryToQueue(request as any);
            expect(result.result).toBe('History items added to queue');
            expect(history.addHistoryToQueue).toHaveBeenCalled();
        });

        it('should throw error during queue processing', async () => {
            (history.addHistoryToQueue as any).mockRejectedValueOnce(new Error('Queue failure'));
            const recentDate = new Date();
            recentDate.setDate(recentDate.getDate() - 7);
            const endDate = new Date();

            const request = createMockRequest({
                data: {
                    startDate: recentDate.toISOString(),
                    endDate: endDate.toISOString()
                }
            });

            await expect(addSuuntoAppHistoryToQueue(request as any))
                .rejects.toMatchObject({ code: 'internal', message: 'Queue failure' });
            expect(logger.error).toHaveBeenCalledWith('[SuuntoHistoryImport] Request failed.', expect.objectContaining({
                failureStage: 'legacy_import', errorCode: 'internal', reason: 'unclassified',
            }));
        });

        it.each([
            'A recent-history import is already running. Please wait for it to finish.',
            'Another history import is running.',
        ])('preserves the busy reservation response "%s" without logging an error', async message => {
            const error = new HttpsError('already-exists', message);
            vi.mocked(history.addHistoryToQueue).mockRejectedValueOnce(error);

            const request = createMockRequest({ data: {
                startDate: new Date(Date.now() - 86400000).toISOString(),
                endDate: new Date().toISOString(),
            } });

            await expect(addSuuntoAppHistoryToQueue(request as any)).rejects.toBe(error);
            expect(error.httpErrorCode.status).toBe(409);
            expect(history.addHistoryToQueue).toHaveBeenCalledTimes(1);
            expect(logger.info).toHaveBeenCalledWith('[SuuntoHistoryImport] History import is already running.');
            expect(logger.error).not.toHaveBeenCalled();
        });

        it('does not downgrade a generic failure that happens to have an already-exists code', async () => {
            const error = Object.assign(new Error('Unexpected queue failure'), { code: 'already-exists' });
            vi.mocked(history.addHistoryToQueue).mockRejectedValueOnce(error);

            const request = createMockRequest({ data: {
                startDate: new Date(Date.now() - 86400000).toISOString(),
                endDate: new Date().toISOString(),
            } });

            await expect(addSuuntoAppHistoryToQueue(request as any)).rejects.toMatchObject({
                code: 'internal', httpErrorCode: { status: 500 },
            });
            expect(logger.error).toHaveBeenCalledWith('[SuuntoHistoryImport] Request failed.', expect.objectContaining({
                failureStage: 'legacy_import', errorCode: 'internal',
            }));
            expect(logger.info).not.toHaveBeenCalled();
        });

        it.each([
            new HistoryImportAdmissionError('permission-denied', 'History import is not allowed until 2026-11-01T00:00:00.000Z'),
            new HistoryImportAdmissionError('failed-precondition', 'Reconnect before importing history.'),
        ])('preserves shared admission refusal %s without a false failure report', async error => {
            vi.mocked(history.addHistoryToQueue).mockRejectedValueOnce(error);
            const request = createMockRequest({ data: { startDate: '2026-10-01', endDate: '2026-10-02' } });
            await expect(addSuuntoAppHistoryToQueue(request as never)).rejects.toBe(error);
            expect(logger.error).not.toHaveBeenCalled();
        });

        it('returns a callable precondition error after its shared manual lease is superseded', async () => {
            vi.mocked(history.addHistoryToQueue).mockRejectedValueOnce(new HistoryLifecycleChangedError());
            const request = createMockRequest({ data: { startDate: '2026-10-01', endDate: '2026-10-02' } });
            await expect(addSuuntoAppHistoryToQueue(request as never)).rejects.toMatchObject({
                code: 'failed-precondition', httpErrorCode: { status: 400 }, message: 'History import is no longer active. Please retry.',
            });
            expect(logger.error).not.toHaveBeenCalled();
        });

        it('should throw error if App Check fails', async () => {
            const request = createMockRequest({
                app: null,
                data: {
                    startDate: new Date().toISOString(),
                    endDate: new Date().toISOString()
                }
            });

            await expect(addSuuntoAppHistoryToQueue(request as any))
                .rejects.toThrow('App Check verification failed.');
        });

        it('should throw error if not authenticated', async () => {
            const request = createMockRequest({
                auth: null,
                data: {
                    startDate: new Date().toISOString(),
                    endDate: new Date().toISOString()
                }
            });

            await expect(addSuuntoAppHistoryToQueue(request as any))
                .rejects.toThrow('User must be authenticated.');
        });

        it('should throw error for non-pro user', async () => {
            (utils.hasProAccess as any).mockResolvedValue(false);

            const request = createMockRequest({
                data: {
                    startDate: new Date().toISOString(),
                    endDate: new Date().toISOString()
                }
            });

            await expect(addSuuntoAppHistoryToQueue(request as any))
                .rejects.toThrow();

            try {
                await addSuuntoAppHistoryToQueue(request as any);
            } catch (e: any) {
                expect(e.code).toBe('permission-denied');
            }
        });

        it('should throw error if history import not allowed', async () => {
            (history.getNextAllowedHistoryImportDate as any).mockResolvedValue(new Date(Date.now() + 86400000));

            const request = createMockRequest({
                data: {
                    startDate: new Date().toISOString(),
                    endDate: new Date().toISOString()
                }
            });

            await expect(addSuuntoAppHistoryToQueue(request as any))
                .rejects.toThrow('History import is not allowed');
        });
    });
});

describe('Suunto history rejection diagnostics', () => {
    const dates = { startDate: '2026-10-01', endDate: '2026-10-02', background: true };
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(utils.hasProAccess).mockResolvedValue(true);
        vi.mocked(history.getNextAllowedHistoryImportDate).mockResolvedValue(null);
        vi.mocked(startManualActivityHistory).mockReset();
    });

    it.each([
        [{ ...dates, background: 'private-invalid-background' }, 'request_validation', 'invalid_background'],
        [{ ...dates, startDate: 'private-date-canary' }, 'request_validation', 'invalid_dates'],
        [{ ...dates, startDate: '2026-10-03' }, 'request_validation', 'reversed_dates'],
        [{ ...dates, notification: { private: 'private-payload-canary' } }, 'notification_consent', 'invalid_notification_target'],
    ])('records the fixed reason for rejected request data', async (data, failureStage, reason) => {
        const request = { ...createMockRequest({ data }), rawRequest: { get: () => 'https://quantified-self.io' } };
        await expect(addSuuntoAppHistoryToQueue(request as never)).rejects.toMatchObject({ code: 'invalid-argument' });
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[SuuntoHistoryImport] Request failed.', expect.objectContaining({
            failureStage, reason, errorCode: 'invalid-argument', elapsedMs: expect.any(Number),
        }));
        expect(startManualActivityHistory).not.toHaveBeenCalled();
        expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toMatch(/private-|testUserID|2026-10/);
    });

    it.each([
        ['Reconnect before importing history.', 'connection_unavailable'],
        ['Import notifications are unavailable. Import without a notification or try again later.', 'notifications_unavailable'],
        ['Enable notifications on this device again, or import without a notification.', 'notification_registration_changed'],
        ['Account is being deleted or no longer exists.', 'account_unavailable'],
        ['private-unrecognized-error-canary', 'unclassified'],
        ['constructor', 'unclassified'],
        ['__proto__', 'unclassified'],
    ])('identifies a background admission rejection without changing the response', async (message, reason) => {
        const error = new HttpsError('failed-precondition', message, { private: 'private-details-canary' });
        vi.mocked(startManualActivityHistory).mockRejectedValueOnce(error);
        await expect(addSuuntoAppHistoryToQueue(createMockRequest({ data: dates }) as never)).rejects.toBe(error);
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[SuuntoHistoryImport] Request failed.', {
            failureStage: 'background_admission', mode: 'background', notificationRequested: false,
            errorCode: 'failed-precondition', reason, elapsedMs: expect.any(Number),
        });
        expect(logger.error).not.toHaveBeenCalled();
        expect(history.addHistoryToQueue).not.toHaveBeenCalled();
        expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toMatch(/private-|testUserID|2026-10/);
    });

    it.each([
        ['app_check', 'app_check', 'unclassified'],
        ['authentication', 'authentication', 'authentication_required'],
        ['subscription', 'subscription', 'subscription_required'],
        ['cooldown', 'legacy_cooldown', 'cooldown_active'],
    ])('covers the %s guard without logging account data or dates', async (guard, failureStage, reason) => {
        const request = createMockRequest({ data: { ...dates, background: false } });

        if (guard === 'app_check') request.app = null as never;

        if (guard === 'authentication') request.auth = null as never;

        if (guard === 'subscription') vi.mocked(utils.hasProAccess).mockResolvedValueOnce(false);

        if (guard === 'cooldown') vi.mocked(history.getNextAllowedHistoryImportDate).mockResolvedValueOnce(new Date(Date.now() + 86400000));
        await expect(addSuuntoAppHistoryToQueue(request as never)).rejects.toBeInstanceOf(HttpsError);
        expect(logger.warn).toHaveBeenCalledWith('[SuuntoHistoryImport] Request failed.', expect.objectContaining({ failureStage, reason }));
        const diagnostics = vi.mocked(logger.warn).mock.calls.filter(call => call[0] === '[SuuntoHistoryImport] Request failed.');
        expect(diagnostics).toHaveLength(1);
        expect(JSON.stringify(diagnostics)).not.toMatch(/testUserID|2026-|https:/);
        expect(startManualActivityHistory).not.toHaveBeenCalled();
        expect(history.addHistoryToQueue).not.toHaveBeenCalled();
    });

    it('records unexpected background failures safely and does not log success as a failure', async () => {
        const error = Object.assign(new Error('private-message-canary'), { payload: 'private-payload-canary' });
        vi.mocked(startManualActivityHistory).mockRejectedValueOnce(error);
        await expect(addSuuntoAppHistoryToQueue(createMockRequest({ data: dates }) as never)).rejects.toBe(error);
        expect(logger.error).toHaveBeenCalledExactlyOnceWith('[SuuntoHistoryImport] Request failed.', expect.objectContaining({
            failureStage: 'background_admission', reason: 'unexpected_error', errorCode: 'internal',
        }));
        expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toMatch(/private-|testUserID/);
        vi.clearAllMocks();
        vi.mocked(startManualActivityHistory).mockResolvedValueOnce({ runId: 'run', active: true } as never);
        await addSuuntoAppHistoryToQueue(createMockRequest({ data: dates }) as never);
        expect(logger.error).not.toHaveBeenCalled(); expect(logger.warn).not.toHaveBeenCalled();
    });
});
