import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, firstValueFrom, of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Firestore, doc, docData } from 'app/firebase/firestore';
import { MatSnackBar } from '@angular/material/snack-bar';
import { READINESS_EVIDENCE_VERSION, READINESS_FORMULA_VERSION } from '@shared/readiness';
import {
  DERIVED_FORM_PAYLOAD_VERSION,
  DERIVED_METRIC_KINDS,
  DERIVED_METRIC_SCHEMA_VERSION,
  DERIVED_TRAINING_POWER_SYSTEMS_POLICY_VERSION,
  DERIVED_METRICS_COLLECTION_ID,
  getDerivedMetricDocId,
  type EnsureDerivedMetricsRequest,
} from '@shared/derived-metrics';
import { AppFunctionsService } from './app.functions.service';
import {
  DashboardDerivedMetricsService,
  TRAINING_WORKSPACE_DERIVED_METRIC_KINDS,
  type DashboardDerivedMetricsState,
} from './dashboard-derived-metrics.service';

const hoisted = vi.hoisted(() => ({
  docMock: vi.fn(),
  docDataMock: vi.fn(),
}));

function buildFormPayload(
  dailyLoads: Array<{ dayMs: number; load: number; activityCount?: number }>,
) {
  const countedLoads = dailyLoads.map(entry => ({
    ...entry,
    activityCount: entry.activityCount ?? 1,
  }));

  return {
    payloadVersion: DERIVED_FORM_PAYLOAD_VERSION,
    dayBoundary: 'UTC',
    rangeStartDayMs: countedLoads[0]?.dayMs ?? null,
    rangeEndDayMs: countedLoads[countedLoads.length - 1]?.dayMs ?? null,
    dailyLoads: countedLoads,
    excludesMergedEvents: true,
  };
}

vi.mock('app/firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('app/firebase/firestore')>();
  class MockFirestore {}
  return {
    ...actual,
    Firestore: MockFirestore,
    doc: hoisted.docMock,
    docData: hoisted.docDataMock,
  };
});

describe('DashboardDerivedMetricsService', () => {
  let service: DashboardDerivedMetricsService;
  let mockFunctionsService: { call: ReturnType<typeof vi.fn> };
  let mockSnackBar: { open: ReturnType<typeof vi.fn> };

  const createMissingState = (): DashboardDerivedMetricsState => ({
    formPoints: null,
    recoveryNow: null,
    acwr: null,
    rampRate: null,
    monotonyStrain: null,
    formNow: null,
    formPlus7d: null,
    easyPercent: null,
    hardPercent: null,
    efficiencyDelta4w: null,
    freshnessForecast: null,
    intensityDistribution: null,
    efficiencyTrend: null,
    trainingSummary: null,
    trainingBuildComparison: null,
    trainingCapacity: null,
    trainingPowerSystems: null,
    trainingExplanation: null,
    trainingDurability: null,
    trainingReadiness: null,
    bodyWeightTrend: null,
    powerCurve: null,
    trainingSwimPerformance: null,
    formStatus: 'missing',
    recoveryNowStatus: 'missing',
    acwrStatus: 'missing',
    rampRateStatus: 'missing',
    monotonyStrainStatus: 'missing',
    formNowStatus: 'missing',
    formPlus7dStatus: 'missing',
    easyPercentStatus: 'missing',
    hardPercentStatus: 'missing',
    efficiencyDelta4wStatus: 'missing',
    freshnessForecastStatus: 'missing',
    intensityDistributionStatus: 'missing',
    efficiencyTrendStatus: 'missing',
    trainingSummaryStatus: 'missing',
    trainingBuildComparisonStatus: 'missing',
    trainingCapacityStatus: 'missing',
    trainingPowerSystemsStatus: 'missing',
    trainingExplanationStatus: 'missing',
    trainingDurabilityStatus: 'missing',
    trainingReadinessStatus: 'missing',
    bodyWeightTrendStatus: 'missing',
    powerCurveStatus: 'missing',
    trainingSwimPerformanceStatus: 'missing',
  });

  beforeEach(() => {
    hoisted.docMock.mockReset();
    hoisted.docDataMock.mockReset();
    hoisted.docDataMock.mockReturnValue(of(undefined));
    mockFunctionsService = {
      call: vi.fn().mockResolvedValue({ data: { accepted: true } }),
    };
    mockSnackBar = {
      open: vi.fn().mockReturnValue({
        onAction: () => of(void 0),
      }),
    };

    TestBed.configureTestingModule({
      providers: [
        DashboardDerivedMetricsService,
        { provide: Firestore, useValue: {} },
        { provide: AppFunctionsService, useValue: mockFunctionsService },
        { provide: MatSnackBar, useValue: mockSnackBar },
      ],
    });

    service = TestBed.inject(DashboardDerivedMetricsService);
  });

  it('marks old intensity snapshots stale without invalidating unrelated kinds', () => {
    for (const kind of [DERIVED_METRIC_KINDS.IntensityDistribution, DERIVED_METRIC_KINDS.EasyPercent,
      DERIVED_METRIC_KINDS.HardPercent, DERIVED_METRIC_KINDS.TrainingSummary, DERIVED_METRIC_KINDS.TrainingBuildComparison]) {
      expect(service['resolveSnapshotStatus'](kind, {
        status: 'ready', schemaVersion: DERIVED_METRIC_SCHEMA_VERSION, payload: {},
      })).toBe('stale');
    }

    for (const kind of [DERIVED_METRIC_KINDS.IntensityDistribution, DERIVED_METRIC_KINDS.EasyPercent,
      DERIVED_METRIC_KINDS.HardPercent, DERIVED_METRIC_KINDS.TrainingSummary, DERIVED_METRIC_KINDS.Acwr]) {
      expect(service['resolveSnapshotStatus'](kind, {
        status: 'ready', schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload: { intensityPolicyVersion: 1, asOfDayMs: Date.now() },
      })).toBe('ready');
    }
  });

  it('returns missing snapshot state when uid is not available', async () => {
    const state = await firstValueFrom(service.watch(null));

    expect(state).toEqual<DashboardDerivedMetricsState>(createMissingState());
    expect(doc).not.toHaveBeenCalled();
    expect(docData).not.toHaveBeenCalled();
  });

  it('reports preview read failures per metric and retains the last successful payload', () => {
    const source$ = new Subject<Record<string, unknown>>();
    hoisted.docDataMock.mockReturnValueOnce(source$).mockReturnValueOnce(of(undefined));
    const states: DashboardDerivedMetricsState[] = [];
    service.watch({ uid: 'preview-owner' }, {
      metricKinds: [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.Acwr], reportReadErrors: true,
    }).subscribe(state => states.push(state));
    source$.next({ status: 'ready', schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
      sourceEventCount: 1,
      payload: buildFormPayload([{
        dayMs: Math.floor(Date.now() / 86400000) * 86400000 - 86400000,
        load: 30,
      }]) });
    const points = states.at(-1)!.formPoints;
    expect(points?.length).toBeGreaterThan(0);
    source$.error(new Error('permission-denied'));
    expect(states.at(-1)).toMatchObject({ formStatus: 'failed', acwrStatus: 'missing', formPoints: points });
    expect(mockFunctionsService.call).not.toHaveBeenCalled();
  });

  it('opts into explicit read errors without changing existing refresh callers', async () => {
    hoisted.docDataMock.mockReturnValue(throwError(() => new Error('offline')));
    const metricKinds = [DERIVED_METRIC_KINDS.Acwr];
    expect((await firstValueFrom(service.watch({ uid: 'owner' }, { metricKinds }))).acwrStatus).toBe('missing');
    expect((await firstValueFrom(service.watch({ uid: 'owner' }, { metricKinds, reportReadErrors: true }))).acwrStatus).toBe('failed');
  });

  it('tracks each Training snapshot arriving independently even below the latest timestamp', () => {
    const nowMs = Date.now();
    const form$ = new BehaviorSubject({ status: 'building', updatedAtMs: nowMs - 200 });
    const summary$ = new BehaviorSubject({ status: 'building', updatedAtMs: nowMs - 300 });
    const recovery$ = new BehaviorSubject({ status: 'building', updatedAtMs: nowMs - 100 });
    hoisted.docDataMock.mockReturnValueOnce(form$).mockReturnValueOnce(recovery$).mockReturnValueOnce(summary$);
    const keys: string[] = [];

    const subscription = service.watch({ uid: 'owner' }, {
      metricKinds: [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow, DERIVED_METRIC_KINDS.TrainingSummary],
    }).subscribe(state => keys.push(state.trainingSnapshotKey!));

    summary$.next({ status: 'building', updatedAtMs: nowMs - 250 });
    expect(keys[1]).not.toBe(keys[0]);
    summary$.next({ status: 'failed', updatedAtMs: nowMs - 250 });
    expect(keys[2]).not.toBe(keys[1]);
    recovery$.next({ status: 'building', updatedAtMs: nowMs });
    expect(keys[3]).toBe(keys[2]);
    expect(mockFunctionsService.call).not.toHaveBeenCalled();
    subscription.unsubscribe();
  });

  it('maps derived snapshots to form points and recovery-now context', async () => {
    const uid = 'user-1';
    const formDocRef = { path: `users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${getDerivedMetricDocId(DERIVED_METRIC_KINDS.Form)}` };
    const recoveryDocRef = { path: `users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${getDerivedMetricDocId(DERIVED_METRIC_KINDS.RecoveryNow)}` };

    hoisted.docMock
      .mockReturnValueOnce(formDocRef)
      .mockReturnValueOnce(recoveryDocRef);
    hoisted.docDataMock
      .mockReturnValueOnce(of({
        status: 'ready', updatedAtMs: 100,
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        sourceEventCount: 3,
        payload: buildFormPayload([
          { dayMs: Date.UTC(2026, 0, 1), load: 30, activityCount: 2 },
          { dayMs: Date.UTC(2026, 0, 3), load: 10 },
        ]),
      }))
      .mockReturnValueOnce(of({
        status: 'ready', updatedAtMs: 200,
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload: {
          totalSeconds: 5400,
          endTimeMs: Date.UTC(2026, 0, 3, 12, 0, 0),
          latestWorkoutSeconds: 3600,
          latestWorkoutEndTimeMs: Date.UTC(2026, 0, 3, 12, 0, 0),
          maxSupportedRecoverySeconds: 14 * 24 * 60 * 60,
          segments: [
            { totalSeconds: 1800, endTimeMs: Date.UTC(2026, 0, 2, 12, 0, 0) },
            { totalSeconds: 3600, endTimeMs: Date.UTC(2026, 0, 3, 12, 0, 0) },
          ],
        },
      }));

    const state = await firstValueFrom(service.watch({ uid }));

    expect(doc).toHaveBeenNthCalledWith(1, {}, 'users', uid, DERIVED_METRICS_COLLECTION_ID, getDerivedMetricDocId(DERIVED_METRIC_KINDS.Form));
    expect(doc).toHaveBeenNthCalledWith(2, {}, 'users', uid, DERIVED_METRICS_COLLECTION_ID, getDerivedMetricDocId(DERIVED_METRIC_KINDS.RecoveryNow));
    expect(doc).toHaveBeenCalledTimes(15);
    expect(hoisted.docMock.mock.calls.some((call) => call.at(-1) === getDerivedMetricDocId(DERIVED_METRIC_KINDS.TrainingBuildComparison))).toBe(false);
    expect(hoisted.docMock.mock.calls.some((call) => call.at(-1) === getDerivedMetricDocId(DERIVED_METRIC_KINDS.TrainingReadiness))).toBe(false);
    expect(state.formStatus).toBe('ready');
    expect(JSON.parse(state.trainingSnapshotKey!)).toContainEqual([DERIVED_METRIC_KINDS.Form, 'ready', 100]);
    expect(JSON.parse(state.trainingSnapshotKey!).some(([kind]) => kind === DERIVED_METRIC_KINDS.RecoveryNow)).toBe(false);
    expect(state.recoveryNowStatus).toBe('ready');
    expect(state.acwrStatus).toBe('missing');
    expect(state.rampRateStatus).toBe('missing');
    expect(state.monotonyStrainStatus).toBe('missing');
    expect(state.formNowStatus).toBe('missing');
    expect(state.formPlus7dStatus).toBe('missing');
    expect(state.easyPercentStatus).toBe('missing');
    expect(state.hardPercentStatus).toBe('missing');
    expect(state.efficiencyDelta4wStatus).toBe('missing');
    expect(state.freshnessForecastStatus).toBe('missing');
    expect(state.intensityDistributionStatus).toBe('missing');
    expect(state.efficiencyTrendStatus).toBe('missing');
    expect(state.formPoints?.map(point => point.time)).toEqual([
      Date.UTC(2026, 0, 1),
      Date.UTC(2026, 0, 2),
      Date.UTC(2026, 0, 3),
    ]);
    expect(state.formPoints?.map(point => point.trainingStressScore)).toEqual([30, 0, 10]);
    expect(state.formPoints?.map(point => point.activityCount)).toEqual([2, 0, 1]);
    expect(state.recoveryNow).toEqual({
      totalSeconds: 5400,
      endTimeMs: Date.UTC(2026, 0, 3, 12, 0, 0),
      latestWorkoutSeconds: 3600,
      latestWorkoutEndTimeMs: Date.UTC(2026, 0, 3, 12, 0, 0),
      maxSupportedRecoverySeconds: 14 * 24 * 60 * 60,
      segments: [
        { totalSeconds: 1800, endTimeMs: Date.UTC(2026, 0, 2, 12, 0, 0) },
        { totalSeconds: 3600, endTimeMs: Date.UTC(2026, 0, 3, 12, 0, 0) },
      ],
    });
  });

  it('marks projection-sensitive snapshots stale when asOfDayMs is behind today and keeps backend payload values', async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date(Date.UTC(2026, 3, 28, 12, 0, 0)));
      const uid = 'user-1';

      hoisted.docMock.mockImplementation((_firestore, ...segments: string[]) => ({
        path: segments.join('/'),
      }));
      hoisted.docDataMock.mockImplementation((docRef: { path?: string } | undefined) => {
        const path = `${docRef?.path || ''}`;

        if (path.endsWith('/form')) {
          return of({
            status: 'ready',
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            sourceEventCount: 2,
            payload: buildFormPayload([
              { dayMs: Date.UTC(2026, 3, 24), load: 60 },
              { dayMs: Date.UTC(2026, 3, 26), load: 275.4 },
            ]),
          });
        }

        if (path.endsWith('/form_now')) {
          return of({
            status: 'ready',
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            payload: {
              asOfDayMs: Date.UTC(2026, 3, 27),
              latestDayMs: Date.UTC(2026, 3, 27),
              value: -999,
              trend8Weeks: [],
            },
          });
        }

        if (path.endsWith('/form_plus_7d')) {
          return of({
            status: 'ready',
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            payload: {
              asOfDayMs: Date.UTC(2026, 3, 27),
              latestDayMs: Date.UTC(2026, 3, 27),
              projectedDayMs: Date.UTC(2026, 4, 4),
              value: -999,
              trend8Weeks: [],
            },
          });
        }

        if (path.endsWith('/freshness_forecast')) {
          return of({
            status: 'ready',
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            payload: {
              asOfDayMs: Date.UTC(2026, 3, 27),
              generatedAtMs: Date.UTC(2026, 3, 27, 11, 0, 0),
              points: [
                {
                  dayMs: Date.UTC(2026, 3, 26),
                  trainingStressScore: 275.4,
                  ctl: 100,
                  atl: 150,
                  formSameDay: -888,
                  formPriorDay: -777,
                  isForecast: false,
                },
              ],
            },
          });
        }

        return of(undefined);
      });

      const state = await firstValueFrom(service.watch({ uid }));

      expect(state.formPoints?.length).toBeGreaterThan(0);
      expect(state.formNow).not.toBeNull();
      expect(state.freshnessForecast).not.toBeNull();
      expect(state.formNowStatus).toBe('stale');
      expect(state.formPlus7dStatus).toBe('stale');
      expect(state.freshnessForecastStatus).toBe('stale');
      expect(state.formNow?.latestDayMs).toBe(Date.UTC(2026, 3, 27));
      expect(state.formNow?.value).toBe(-999);
      expect(state.freshnessForecast?.points[0]?.dayMs).toBe(Date.UTC(2026, 3, 26));
      expect(state.freshnessForecast?.points[0]?.formSameDay).toBe(-888);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks legacy count-less Form payloads stale and withholds guessed activity counts', async () => {
    const uid = 'user-1';
    const formDocRef = { path: `users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${getDerivedMetricDocId(DERIVED_METRIC_KINDS.Form)}` };
    const recoveryDocRef = { path: `users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${getDerivedMetricDocId(DERIVED_METRIC_KINDS.RecoveryNow)}` };

    hoisted.docMock
      .mockReturnValueOnce(formDocRef)
      .mockReturnValueOnce(recoveryDocRef);
    hoisted.docDataMock
      .mockReturnValueOnce(of({
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload: {
          dailyLoads: [
            [Date.UTC(2026, 0, 1), 20],
            [Date.UTC(2026, 0, 3), 5],
          ],
        },
      }))
      .mockReturnValueOnce(of(undefined));

    const state = await firstValueFrom(service.watch({ uid }));

    expect(state.formStatus).toBe('stale');
    expect(state.formPoints).toBeNull();
    expect(state.recoveryNow).toBeNull();
  });

  it('marks Form stale when exact daily activity counts do not match sourceEventCount', async () => {
    const uid = 'user-1';
    hoisted.docDataMock.mockReturnValueOnce(of({
      status: 'ready',
      schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
      sourceEventCount: 2,
      payload: buildFormPayload([
        { dayMs: Date.UTC(2026, 0, 1), load: 30, activityCount: 1 },
      ]),
    })).mockReturnValue(of(undefined));

    const state = await firstValueFrom(service.watch({ uid }));

    expect(state.formStatus).toBe('stale');
    expect(state.formPoints).toBeNull();
  });

  it('marks ready snapshots with older schema versions as stale for self-heal', async () => {
    const uid = 'user-1';
    const formDocRef = { path: `users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${getDerivedMetricDocId(DERIVED_METRIC_KINDS.Form)}` };
    const recoveryDocRef = { path: `users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${getDerivedMetricDocId(DERIVED_METRIC_KINDS.RecoveryNow)}` };

    hoisted.docMock
      .mockReturnValueOnce(formDocRef)
      .mockReturnValueOnce(recoveryDocRef);
    hoisted.docDataMock
      .mockReturnValueOnce(of({
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION - 1,
        payload: {
          dailyLoads: [
            { dayMs: Date.UTC(2026, 0, 1), load: 30 },
          ],
        },
      }))
      .mockReturnValueOnce(of({
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION - 1,
        payload: {
          totalSeconds: 5400,
          endTimeMs: Date.UTC(2026, 0, 3, 12, 0, 0),
        },
      }));

    const state = await firstValueFrom(service.watch({ uid }));

    expect(state.formStatus).toBe('stale');
    expect(state.recoveryNowStatus).toBe('stale');

    service.ensureForDashboard({ uid }, state);
    expect(mockFunctionsService.call).toHaveBeenCalledWith<EnsureDerivedMetricsRequest, unknown>('ensureDerivedMetrics', {
      metricKinds: [
        DERIVED_METRIC_KINDS.Form,
        DERIVED_METRIC_KINDS.RecoveryNow,
        DERIVED_METRIC_KINDS.Acwr,
        DERIVED_METRIC_KINDS.RampRate,
        DERIVED_METRIC_KINDS.MonotonyStrain,
        DERIVED_METRIC_KINDS.FormNow,
        DERIVED_METRIC_KINDS.FormPlus7d,
        DERIVED_METRIC_KINDS.EasyPercent,
        DERIVED_METRIC_KINDS.HardPercent,
        DERIVED_METRIC_KINDS.EfficiencyDelta4w,
        DERIVED_METRIC_KINDS.FreshnessForecast,
        DERIVED_METRIC_KINDS.IntensityDistribution,
        DERIVED_METRIC_KINDS.EfficiencyTrend,
        DERIVED_METRIC_KINDS.TrainingSummary,
        DERIVED_METRIC_KINDS.PowerCurve,
      ],
    });
  });

  it('marks an unsupported ready Power Curve payload stale so it is rebuilt', async () => {
    const uid = 'user-1';
    hoisted.docMock.mockImplementation((_firestore, ...segments: string[]) => ({
      path: segments.join('/'),
    }));
    hoisted.docDataMock.mockImplementation((docRef: { path?: string } | undefined) => {
      if (`${docRef?.path || ''}`.endsWith('/power_curve')) {
        return of({
          status: 'ready',
          schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
          payload: {
            asOfDayMs: Date.UTC(2026, 6, 13),
            excludesMergedEvents: true,
            pointSamplingVersion: 2,
            scopes: {},
          },
        });
      }

      return of(undefined);
    });

    const state = await firstValueFrom(service.watch({ uid }));

    expect(state.powerCurve).toBeNull();
    expect(state.powerCurveStatus).toBe('stale');
  });

  it('maps a valid Training capacity snapshot and marks malformed ready payloads stale', async () => {
    const uid = 'user-1';
    const today = new Date();
    const asOfDayMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());

    const validPayload = {
      dayBoundary: 'UTC',
      asOfDayMs,
      excludesMergedEvents: true,
      disciplines: [
        { discipline: 'running', ftpSetting: null, importedVo2Max: null, referenceVo2Max: null },
        { discipline: 'cycling', ftpSetting: null, importedVo2Max: null, referenceVo2Max: null },
      ],
    };

    hoisted.docMock.mockImplementation((_firestore, ...segments: string[]) => ({ path: segments.join('/') }));
    hoisted.docDataMock.mockReturnValue(of({
      status: 'ready',
      schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
      payload: validPayload,
    }));

    const state = await firstValueFrom(service.watch({ uid }, {
      metricKinds: [DERIVED_METRIC_KINDS.TrainingCapacity],
    }));

    expect(state.trainingCapacityStatus).toBe('ready');
    expect(state.trainingCapacity?.disciplines.map(item => item.discipline)).toEqual(['running', 'cycling']);
    expect((service as any).resolveSnapshotStatus(DERIVED_METRIC_KINDS.TrainingCapacity, {
      status: 'ready',
      schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
      payload: { ...validPayload, disciplines: validPayload.disciplines.slice(0, 1) },
    })).toBe('stale');
  });

  it('maps a valid Training power-systems snapshot and marks inconsistent component values stale', async () => {
    const uid = 'user-1';
    const today = new Date();
    const asOfDayMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());

    const unavailableComponent = {
      status: 'insufficient-evidence',
      reason: 'no-evidence',
      value: null,
    };

    const current = {
      effectiveDayMs: asOfDayMs,
      status: 'insufficient-evidence',
      reason: 'no-evidence',
      activityType: 'Rowing',
      sourceFingerprint: null,
      criticalPower: unavailableComponent,
      wPrime: unavailableComponent,
      maximumPower: unavailableComponent,
      diagnostics: {
        sourceCount: 0,
        historyStartDayMs: null,
        historyEndDayMs: null,
        historySpanDays: 0,
        rejectedPointCount: 0,
        rejectedShortPowerSpikePointCount: 0,
        criticalPowerAnchorCount: 0,
        earlyCriticalPowerAnchorCount: 0,
        longCriticalPowerAnchorCount: 0,
        criticalPowerContributingSourceCount: 0,
        maximumPowerAnchorCount: 0,
        maximumPowerContributingSourceCount: 0,
        criticalPowerNormalizedRmse: null,
        criticalPowerSpreadRatio: null,
        wPrimeSpreadRatio: null,
        wPrimeCandidateCount: 0,
        wPrimeCandidateMinimumJoules: null,
        wPrimeCandidateMaximumJoules: null,
        criticalPowerLeaveOneOutSpreadRatio: null,
        wPrimeLeaveOneOutSpreadRatio: null,
        criticalPowerSourceRemovalFitCount: 0,
        criticalPowerSourceRemovalFailureCount: 0,
        criticalPowerSourceRemovalMaximumChangeRatio: null,
        wPrimeSourceRemovalMaximumChangeRatio: null,
        maximumPowerNormalizedRmse: null,
        maximumPowerLeaveOneOutSpreadRatio: null,
      },
    };

    const validPayload = {
      dayBoundary: 'UTC',
      asOfDayMs,
      policyVersion: DERIVED_TRAINING_POWER_SYSTEMS_POLICY_VERSION,
      windowDays: 42,
      historyDays: 84,
      cadence: 'workout-date',
      excludesEffectiveDay: true,
      excludesMergedEvents: true,
      activityTypes: [{
        activityType: 'Rowing',
        current,
        history: [{
          effectiveDayMs: asOfDayMs,
          status: 'insufficient-evidence',
          reason: 'no-evidence',
          criticalPowerStatus: 'insufficient-evidence',
          criticalPowerWatts: null,
          wPrimeStatus: 'insufficient-evidence',
          wPrimeJoules: null,
          maximumPowerStatus: 'insufficient-evidence',
          maximumPowerWatts: null,
        }],
        evidenceCounts: {
          candidateActivityCount: 0,
          usableCurveActivityCount: 0,
          excludedActivityCount: 0,
        },
      }],
    };

    hoisted.docMock.mockImplementation((_firestore, ...segments: string[]) => ({ path: segments.join('/') }));
    hoisted.docDataMock.mockReturnValue(of({
      status: 'ready',
      schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
      payload: validPayload,
    }));

    const state = await firstValueFrom(service.watch({ uid }, {
      metricKinds: [DERIVED_METRIC_KINDS.TrainingPowerSystems],
    }));

    expect(state.trainingPowerSystemsStatus).toBe('ready');
    expect(state.trainingPowerSystems?.activityTypes[0].activityType).toBe('Rowing');
    expect((service as any).resolveSnapshotStatus(DERIVED_METRIC_KINDS.TrainingPowerSystems, {
      status: 'ready',
      schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
      payload: {
        ...validPayload,
        activityTypes: [{
          ...validPayload.activityTypes[0],
          current: {
            ...current,
            criticalPower: { ...unavailableComponent, value: 0 },
          },
        }],
      },
    })).toBe('stale');
  });

  it('maps a valid Swimming performance snapshot and self-heals malformed week pairs', async () => {
    const uid = 'user-1';
    const today = new Date();
    const asOfDayMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const currentWeekStartMs = asOfDayMs - (((today.getUTCDay() + 6) % 7) * 24 * 60 * 60 * 1000);
    const firstWeekStartMs = currentWeekStartMs - (11 * 7 * 24 * 60 * 60 * 1000);

    const weeks = Array.from({ length: 12 }, (_, index) => firstWeekStartMs + index * 7 * 24 * 60 * 60 * 1000)
      .flatMap(weekStartMs => ([
        {
          weekStartMs, environment: 'pool', activityCount: 1, distanceMeters: 1_500,
          averagePaceSecondsPer100m: 100, paceActivityCount: 1, swolf: 42, swolfLengthCount: 60,
        },
        {
          weekStartMs, environment: 'open-water', activityCount: 0, distanceMeters: 0,
          averagePaceSecondsPer100m: null, paceActivityCount: 0, swolf: null, swolfLengthCount: 0,
        },
      ]));

    const validPayload = {
      dayBoundary: 'UTC', asOfDayMs, weekCount: 12, excludesMergedEvents: true,
      swolfContext: { stroke: 'freestyle', poolLengthMeters: 25 }, weeks,
    };

    hoisted.docMock.mockImplementation((_firestore, ...segments: string[]) => ({ path: segments.join('/') }));
    hoisted.docDataMock.mockReturnValue(of({
      status: 'ready', schemaVersion: DERIVED_METRIC_SCHEMA_VERSION, payload: validPayload,
    }));

    const state = await firstValueFrom(service.watch({ uid }, {
      metricKinds: [DERIVED_METRIC_KINDS.TrainingSwimPerformance],
    }));

    expect(state.trainingSwimPerformanceStatus).toBe('ready');
    expect(state.trainingSwimPerformance?.weeks).toHaveLength(24);
    expect((service as any).resolveSnapshotStatus(DERIVED_METRIC_KINDS.TrainingSwimPerformance, {
      status: 'ready', schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
      payload: { ...validPayload, weeks: validPayload.weeks.slice(0, 23) },
    })).toBe('stale');
  });

  it('marks a ready build comparison stale when its current window is from yesterday', () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date(Date.UTC(2026, 3, 28, 12, 0, 0)));

      const status = (service as any).resolveSnapshotStatus(DERIVED_METRIC_KINDS.TrainingBuildComparison, {
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload: {
          asOfDayMs: Date.UTC(2026, 3, 27),
          disciplines: [
            { discipline: 'running', status: 'not-configured', selection: null, current: null, benchmark: null, suggestedRaces: [] },
            { discipline: 'cycling', status: 'not-configured', selection: null, current: null, benchmark: null, suggestedRaces: [] },
          ],
        },
      });

      expect(status).toBe('stale');
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks an incomplete ready build comparison snapshot as stale', () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date(Date.UTC(2026, 6, 13, 12, 0, 0)));

      const status = (service as any).resolveSnapshotStatus(DERIVED_METRIC_KINDS.TrainingBuildComparison, {
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload: {
          asOfDayMs: Date.UTC(2026, 6, 13),
          disciplines: [
            { discipline: 'running', status: 'not-configured', selection: null, current: null, benchmark: null, suggestedRaces: [] },
            { discipline: 'cycling', status: 'not-configured', selection: null, current: null, benchmark: null, suggestedRaces: [] },
          ],
        },
      });

      expect(status).toBe('stale');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rebuilds a ready build comparison snapshot whose picker candidates lack activity summaries', () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date(Date.UTC(2026, 6, 13, 12, 0, 0)));

      const status = (service as any).resolveSnapshotStatus(DERIVED_METRIC_KINDS.TrainingBuildComparison, {
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload: {
          asOfDayMs: Date.UTC(2026, 6, 13),
          disciplines: [
            {
              discipline: 'running', status: 'not-configured', selection: null, current: null, benchmark: null,
              suggestedRaces: [{ eventId: 'old-race', startDayMs: Date.UTC(2026, 4, 1), label: 'New event' }],
              suggestedEvents: [],
            },
            { discipline: 'cycling', status: 'not-configured', selection: null, current: null, benchmark: null, suggestedRaces: [], suggestedEvents: [] },
          ],
        },
      });

      expect(status).toBe('stale');
    } finally {
      vi.useRealTimers();
    }
  });

  it('requests missing derived metrics once while a request is in flight', async () => {
    let resolveCall: ((value?: unknown) => void) | null = null;
    mockFunctionsService.call.mockImplementation(() => new Promise((resolve) => {
      resolveCall = resolve;
    }));

    const state: DashboardDerivedMetricsState = {
      ...createMissingState(),
      recoveryNowStatus: 'failed',
    };

    service.ensureForDashboard({ uid: 'user-1' }, state);
    service.ensureForDashboard({ uid: 'user-1' }, state);

    expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
    expect(mockFunctionsService.call).toHaveBeenCalledWith<EnsureDerivedMetricsRequest, unknown>('ensureDerivedMetrics', {
      metricKinds: [
        DERIVED_METRIC_KINDS.Form,
        DERIVED_METRIC_KINDS.RecoveryNow,
        DERIVED_METRIC_KINDS.Acwr,
        DERIVED_METRIC_KINDS.RampRate,
        DERIVED_METRIC_KINDS.MonotonyStrain,
        DERIVED_METRIC_KINDS.FormNow,
        DERIVED_METRIC_KINDS.FormPlus7d,
        DERIVED_METRIC_KINDS.EasyPercent,
        DERIVED_METRIC_KINDS.HardPercent,
        DERIVED_METRIC_KINDS.EfficiencyDelta4w,
        DERIVED_METRIC_KINDS.FreshnessForecast,
        DERIVED_METRIC_KINDS.IntensityDistribution,
        DERIVED_METRIC_KINDS.EfficiencyTrend,
        DERIVED_METRIC_KINDS.TrainingSummary,
        DERIVED_METRIC_KINDS.PowerCurve,
      ],
    });

    resolveCall?.(null);
    await Promise.resolve();
  });

  it('still requests ensure when snapshots are ready so backend can run freshness checks', () => {
    const state: DashboardDerivedMetricsState = {
      ...createMissingState(),
      formPoints: [],
      recoveryNow: { totalSeconds: 1, endTimeMs: 1 },
      formStatus: 'ready',
      recoveryNowStatus: 'ready',
      acwrStatus: 'ready',
      rampRateStatus: 'ready',
      monotonyStrainStatus: 'ready',
      formNowStatus: 'ready',
      formPlus7dStatus: 'ready',
      easyPercentStatus: 'ready',
      hardPercentStatus: 'ready',
      efficiencyDelta4wStatus: 'ready',
      freshnessForecastStatus: 'ready',
      intensityDistributionStatus: 'ready',
      efficiencyTrendStatus: 'ready',
      trainingSummaryStatus: 'ready',
      trainingBuildComparisonStatus: 'ready',
      powerCurveStatus: 'ready',
    };

    service.ensureForDashboard({ uid: 'user-1' }, state);

    expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
    expect(mockFunctionsService.call).toHaveBeenCalledWith<EnsureDerivedMetricsRequest, unknown>('ensureDerivedMetrics', {
      metricKinds: [
        DERIVED_METRIC_KINDS.Form,
        DERIVED_METRIC_KINDS.RecoveryNow,
        DERIVED_METRIC_KINDS.Acwr,
        DERIVED_METRIC_KINDS.RampRate,
        DERIVED_METRIC_KINDS.MonotonyStrain,
        DERIVED_METRIC_KINDS.FormNow,
        DERIVED_METRIC_KINDS.FormPlus7d,
        DERIVED_METRIC_KINDS.EasyPercent,
        DERIVED_METRIC_KINDS.HardPercent,
        DERIVED_METRIC_KINDS.EfficiencyDelta4w,
        DERIVED_METRIC_KINDS.FreshnessForecast,
        DERIVED_METRIC_KINDS.IntensityDistribution,
        DERIVED_METRIC_KINDS.EfficiencyTrend,
        DERIVED_METRIC_KINDS.TrainingSummary,
        DERIVED_METRIC_KINDS.PowerCurve,
      ],
    });
  });

  it('subscribes to and requests the Training-only metric only for the Training workspace scope', async () => {
    const uid = 'user-1';
    hoisted.docMock.mockImplementation((_firestore, ...segments: string[]) => ({ path: segments.join('/') }));

    const state = await firstValueFrom(service.watch({ uid }, {
      metricKinds: TRAINING_WORKSPACE_DERIVED_METRIC_KINDS,
    }));

    expect(hoisted.docMock.mock.calls.some((call) => call.at(-1) === getDerivedMetricDocId(DERIVED_METRIC_KINDS.TrainingBuildComparison))).toBe(true);
    expect(hoisted.docMock.mock.calls.some((call) => call.at(-1) === getDerivedMetricDocId(DERIVED_METRIC_KINDS.TrainingReadiness))).toBe(true);
    expect(hoisted.docMock.mock.calls.some((call) => call.at(-1) === getDerivedMetricDocId(DERIVED_METRIC_KINDS.BodyWeightTrend))).toBe(false);
    expect(TRAINING_WORKSPACE_DERIVED_METRIC_KINDS).toEqual(
      Object.values(DERIVED_METRIC_KINDS).filter(kind => kind !== DERIVED_METRIC_KINDS.BodyWeightTrend),
    );
    expect(hoisted.docMock.mock.calls.some((call) => call.at(-1) === getDerivedMetricDocId(DERIVED_METRIC_KINDS.TrainingExplanation))).toBe(true);
    expect(hoisted.docMock.mock.calls.some((call) => call.at(-1) === getDerivedMetricDocId(DERIVED_METRIC_KINDS.TrainingDurability))).toBe(true);
    expect(hoisted.docMock.mock.calls.some((call) => call.at(-1) === getDerivedMetricDocId(DERIVED_METRIC_KINDS.TrainingPowerSystems))).toBe(true);
    service.ensureForDashboard({ uid }, state, {
      metricKinds: TRAINING_WORKSPACE_DERIVED_METRIC_KINDS,
    });
    expect(mockFunctionsService.call).toHaveBeenCalledWith<EnsureDerivedMetricsRequest, unknown>('ensureDerivedMetrics', {
      metricKinds: TRAINING_WORKSPACE_DERIVED_METRIC_KINDS,
    });
  });

  it('maps current readiness evidence and marks mismatched scores or outdated evidence stale', async () => {
    const uid = 'user-1';
    const nowMs = Date.now();
    const now = new Date(nowMs);
    const asOfDayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

    const points = Array.from({ length: 14 }, (_, index) => ({
      dayMs: asOfDayMs - ((13 - index) * 24 * 60 * 60 * 1000),
      score: 65,
      label: 'Mixed',
      confidence: 'low',
      availableSignalCount: 1,
      baselineEvidenceCount: 0,
      totalSignalCount: 4,
      form: 4,
      rampRate: 1,
      sleepScore: null,
      latestSleepAtMs: null,
      hrvRatio: null,
      hrvPersonalRange: null,
      averageHeartRateRatio: null,
      minimumHeartRateRatio: null,
      overnightHeartRateRatio: null,
    }));

    const payload = {
      formulaVersion: READINESS_FORMULA_VERSION,
      evidenceVersion: READINESS_EVIDENCE_VERSION,
      dayBoundary: 'UTC',
      asOfDayMs,
      generatedAtMs: nowMs,
      historyDays: 14,
      points,
    };

    hoisted.docMock.mockImplementation((_firestore, ...segments: string[]) => ({ path: segments.join('/') }));
    hoisted.docDataMock
      .mockReturnValueOnce(of({
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload,
      }))
      .mockReturnValueOnce(of({
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload: {
          ...payload,
          points: points.map((point, index) => index === 13 ? { ...point, score: 66 } : point),
        },
      }))
      .mockReturnValueOnce(of({
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload: { ...payload, evidenceVersion: undefined },
      }));

    const validState = await firstValueFrom(service.watch({ uid }, {
      metricKinds: [DERIVED_METRIC_KINDS.TrainingReadiness],
    }));

    const invalidState = await firstValueFrom(service.watch({ uid }, {
      metricKinds: [DERIVED_METRIC_KINDS.TrainingReadiness],
    }));

    const outdatedState = await firstValueFrom(service.watch({ uid }, {
      metricKinds: [DERIVED_METRIC_KINDS.TrainingReadiness],
    }));

    expect(validState.trainingReadiness).toEqual(payload);
    expect(validState.trainingReadinessStatus).toBe('ready');
    expect(invalidState.trainingReadiness).toBeNull();
    expect(invalidState.trainingReadinessStatus).toBe('stale');
    expect(outdatedState.trainingReadiness).toBeNull();
    expect(outdatedState.trainingReadinessStatus).toBe('stale');
  });

  it('maps a valid body-weight trend and self-heals a malformed ready snapshot', async () => {
    const uid = 'user-1';
    const now = new Date();
    const asOfDayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

    const points = Array.from({ length: 28 }, (_, index) => ({
      dayMs: asOfDayMs - ((27 - index) * 24 * 60 * 60 * 1000),
      weightKg: index === 27 ? 70.2 : null,
    }));

    const payload = {
      dayBoundary: 'UTC',
      asOfDayMs,
      trendDays: 28,
      comparisonWindowDays: 7,
      minimumComparableDayCount: 3,
      latestWeightKg: 70.2,
      latestWeightDayMs: asOfDayMs,
      median7dKg: 70.3,
      median28dKg: 70.7,
      change7dKg: -0.4,
      change7dPercent: -0.57,
      change28dKg: -1.2,
      change28dPercent: -1.68,
      recordedDayCount7d: 4,
      recordedDayCount28d: 8,
      points,
      series: [{
        sourceKind: 'health-measurement', provider: 'QuantifiedSelf', sourceKey: 'opaque',
        latestWeightKg: 70.2, latestWeightDayMs: asOfDayMs,
        median7dKg: 70.3, median28dKg: 70.7,
        change7dKg: -0.4, change7dPercent: -0.57,
        change28dKg: -1.2, change28dPercent: -1.68,
        recordedDayCount7d: 4, recordedDayCount28d: 8, points,
      }],
    };

    hoisted.docMock.mockImplementation((_firestore, ...segments: string[]) => ({ path: segments.join('/') }));
    hoisted.docDataMock
      .mockReturnValueOnce(of({
        status: 'ready', schemaVersion: DERIVED_METRIC_SCHEMA_VERSION, payload,
      }))
      .mockReturnValueOnce(of({
        status: 'ready', schemaVersion: DERIVED_METRIC_SCHEMA_VERSION, payload: { ...payload, recordedDayCount7d: 9 },
      }));

    const validState = await firstValueFrom(service.watch({ uid }, {
      metricKinds: [DERIVED_METRIC_KINDS.BodyWeightTrend],
    }));

    const invalidState = await firstValueFrom(service.watch({ uid }, {
      metricKinds: [DERIVED_METRIC_KINDS.BodyWeightTrend],
    }));

    expect(validState.bodyWeightTrend).toEqual(payload);
    expect(validState.bodyWeightTrendStatus).toBe('ready');
    expect(invalidState.bodyWeightTrend).toBeNull();
    expect(invalidState.bodyWeightTrendStatus).toBe('stale');
  });

  it('does not let an in-flight dashboard probe suppress a Training workspace request', () => {
    let resolveDashboardProbe: ((value: unknown) => void) | null = null;
    mockFunctionsService.call.mockImplementationOnce(() => new Promise((resolve) => {
      resolveDashboardProbe = resolve;
    }));

    const dashboardState: DashboardDerivedMetricsState = {
      ...createMissingState(),
      formStatus: 'ready', recoveryNowStatus: 'ready', acwrStatus: 'ready', rampRateStatus: 'ready',
      monotonyStrainStatus: 'ready', formNowStatus: 'ready', formPlus7dStatus: 'ready',
      easyPercentStatus: 'ready', hardPercentStatus: 'ready', efficiencyDelta4wStatus: 'ready',
      freshnessForecastStatus: 'ready', intensityDistributionStatus: 'ready', efficiencyTrendStatus: 'ready',
      trainingSummaryStatus: 'ready', powerCurveStatus: 'ready',
    };

    const trainingState: DashboardDerivedMetricsState = {
      ...dashboardState,
      trainingBuildComparisonStatus: 'missing',
    };

    service.ensureForDashboard({ uid: 'user-1' }, dashboardState);
    service.ensureForDashboard({ uid: 'user-1' }, trainingState, {
      metricKinds: TRAINING_WORKSPACE_DERIVED_METRIC_KINDS,
    });

    expect(mockFunctionsService.call).toHaveBeenCalledTimes(2);
    expect(mockFunctionsService.call).toHaveBeenLastCalledWith<EnsureDerivedMetricsRequest, unknown>('ensureDerivedMetrics', {
      metricKinds: [
        DERIVED_METRIC_KINDS.TrainingCapacity,
        DERIVED_METRIC_KINDS.TrainingPowerSystems,
        DERIVED_METRIC_KINDS.TrainingExplanation,
        DERIVED_METRIC_KINDS.TrainingDurability,
        DERIVED_METRIC_KINDS.TrainingBuildComparison,
        DERIVED_METRIC_KINDS.TrainingReadiness,
        DERIVED_METRIC_KINDS.TrainingSwimPerformance,
      ],
    });
    resolveDashboardProbe?.({ data: { accepted: true } });
  });

  it('applies longer cooldown for healthy freshness probes', async () => {
    const state: DashboardDerivedMetricsState = {
      ...createMissingState(),
      formPoints: [],
      recoveryNow: { totalSeconds: 1, endTimeMs: 1 },
      formStatus: 'ready',
      recoveryNowStatus: 'ready',
      acwrStatus: 'ready',
      rampRateStatus: 'ready',
      monotonyStrainStatus: 'ready',
      formNowStatus: 'ready',
      formPlus7dStatus: 'ready',
      easyPercentStatus: 'ready',
      hardPercentStatus: 'ready',
      efficiencyDelta4wStatus: 'ready',
      freshnessForecastStatus: 'ready',
      intensityDistributionStatus: 'ready',
      efficiencyTrendStatus: 'ready',
      trainingSummaryStatus: 'ready',
      trainingBuildComparisonStatus: 'ready',
      powerCurveStatus: 'ready',
    };

    service.ensureForDashboard({ uid: 'user-1' }, state);
    await Promise.resolve();
    service.ensureForDashboard({ uid: 'user-1' }, state);

    expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
  });

  it('treats stale snapshots as ensure-required', () => {
    const state: DashboardDerivedMetricsState = {
      ...createMissingState(),
      formStatus: 'stale',
      recoveryNowStatus: 'ready',
      acwrStatus: 'ready',
      rampRateStatus: 'ready',
      monotonyStrainStatus: 'ready',
      formNowStatus: 'ready',
      formPlus7dStatus: 'ready',
      easyPercentStatus: 'ready',
      hardPercentStatus: 'ready',
      efficiencyDelta4wStatus: 'ready',
      freshnessForecastStatus: 'ready',
      intensityDistributionStatus: 'ready',
      efficiencyTrendStatus: 'ready',
      trainingSummaryStatus: 'ready',
      trainingBuildComparisonStatus: 'ready',
      powerCurveStatus: 'ready',
    };

    service.ensureForDashboard({ uid: 'user-1' }, state);

    expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
    expect(mockFunctionsService.call).toHaveBeenCalledWith<EnsureDerivedMetricsRequest, unknown>('ensureDerivedMetrics', {
      metricKinds: [DERIVED_METRIC_KINDS.Form],
    });
  });

  it('treats long-stale snapshots as failed so UI shows retry', async () => {
    const uid = 'user-1';
    const staleUpdatedAtMs = Date.now() - (11 * 60 * 1000);
    const formDocRef = { path: `users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${getDerivedMetricDocId(DERIVED_METRIC_KINDS.Form)}` };
    const recoveryDocRef = { path: `users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${getDerivedMetricDocId(DERIVED_METRIC_KINDS.RecoveryNow)}` };

    hoisted.docMock
      .mockReturnValueOnce(formDocRef)
      .mockReturnValueOnce(recoveryDocRef);
    hoisted.docDataMock
      .mockReturnValueOnce(of({
        status: 'stale',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        updatedAtMs: staleUpdatedAtMs,
        payload: {
          dailyLoads: [
            { dayMs: Date.UTC(2026, 0, 1), load: 30 },
          ],
        },
      }))
      .mockReturnValueOnce(of({
        status: 'ready',
        schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
        payload: {
          totalSeconds: 5400,
          endTimeMs: Date.UTC(2026, 0, 3, 12, 0, 0),
        },
      }));

    const state = await firstValueFrom(service.watch({ uid }));
    expect(state.formStatus).toBe('failed');
  });

  it('bypasses cooldown when force is requested', async () => {
    const state: DashboardDerivedMetricsState = {
      ...createMissingState(),
      recoveryNowStatus: 'ready',
      acwrStatus: 'ready',
      rampRateStatus: 'ready',
      monotonyStrainStatus: 'ready',
      formNowStatus: 'ready',
      formPlus7dStatus: 'ready',
      easyPercentStatus: 'ready',
      hardPercentStatus: 'ready',
      efficiencyDelta4wStatus: 'ready',
      freshnessForecastStatus: 'ready',
      intensityDistributionStatus: 'ready',
      efficiencyTrendStatus: 'ready',
    };

    service.ensureForDashboard({ uid: 'user-1' }, state);
    await Promise.resolve();
    service.ensureForDashboard({ uid: 'user-1' }, state);
    service.ensureForDashboard({ uid: 'user-1' }, state, { force: true });

    expect(mockFunctionsService.call).toHaveBeenCalledTimes(2);
  });

  it('does not show a snackbar on the first transient ensure failure', async () => {
    mockFunctionsService.call.mockRejectedValue(new Error('ensure failed'));

    const state: DashboardDerivedMetricsState = {
      ...createMissingState(),
      recoveryNowStatus: 'ready',
      acwrStatus: 'ready',
      rampRateStatus: 'ready',
      monotonyStrainStatus: 'ready',
      formNowStatus: 'ready',
      formPlus7dStatus: 'ready',
      easyPercentStatus: 'ready',
      hardPercentStatus: 'ready',
      efficiencyDelta4wStatus: 'ready',
      freshnessForecastStatus: 'ready',
      intensityDistributionStatus: 'ready',
      efficiencyTrendStatus: 'ready',
    };

    service.ensureForDashboard({ uid: 'user-1' }, state);
    await Promise.resolve();

    expect(mockSnackBar.open).not.toHaveBeenCalled();
  });

  it('shows a snackbar after repeated ensure failures and retries on action', async () => {
    const retryAction$ = new Subject<void>();
    mockSnackBar.open.mockReturnValue({
      onAction: () => retryAction$.asObservable(),
    });
    mockFunctionsService.call.mockRejectedValue(new Error('ensure failed'));

    const state: DashboardDerivedMetricsState = {
      ...createMissingState(),
      recoveryNowStatus: 'ready',
      acwrStatus: 'ready',
      rampRateStatus: 'ready',
      monotonyStrainStatus: 'ready',
      formNowStatus: 'ready',
      formPlus7dStatus: 'ready',
      easyPercentStatus: 'ready',
      hardPercentStatus: 'ready',
      efficiencyDelta4wStatus: 'ready',
      freshnessForecastStatus: 'ready',
      intensityDistributionStatus: 'ready',
      efficiencyTrendStatus: 'ready',
    };

    service.ensureForDashboard({ uid: 'user-1' }, state);
    await Promise.resolve();
    service.ensureForDashboard({ uid: 'user-1' }, state, { force: true });
    await Promise.resolve();

    expect(mockSnackBar.open).toHaveBeenCalledWith(
      'Could not refresh dashboard derived metrics. Showing last known values.',
      'Retry',
      { duration: 7000 },
    );
    expect(mockFunctionsService.call).toHaveBeenCalledTimes(2);

    retryAction$.next();
    await Promise.resolve();
    expect(mockFunctionsService.call).toHaveBeenCalledTimes(3);
  });

  it('resets failure streak after a successful ensure call', async () => {
    mockFunctionsService.call
      .mockRejectedValueOnce(new Error('first failure'))
      .mockResolvedValueOnce({ data: { accepted: true } })
      .mockRejectedValueOnce(new Error('third call failure'));

    const state: DashboardDerivedMetricsState = {
      ...createMissingState(),
      formStatus: 'missing',
      recoveryNowStatus: 'ready',
    };

    service.ensureForDashboard({ uid: 'user-1' }, state);
    await Promise.resolve();
    service.ensureForDashboard({ uid: 'user-1' }, state, { force: true });
    await Promise.resolve();
    service.ensureForDashboard({ uid: 'user-1' }, state, { force: true });
    await Promise.resolve();

    expect(mockSnackBar.open).not.toHaveBeenCalled();
  });
});
