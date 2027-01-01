import { APPROVED_REMAINING_SPORT_CASES } from '@shared/testing/training-remaining-sport-cases';
import { APPROVED_WATER_TEAM_SPORT_CASES } from '@shared/testing/training-water-team-cases';
import { describe, expect, it } from 'vitest';
import { DERIVED_TRAINING_BUILD_COMPARISON_RECOVERY_VERSION } from '@shared/derived-metrics';
import { TRAINING_DISCIPLINES } from '@shared/training-disciplines';
import {
  dashboardAcwrComparison,
  resolveDashboardEasyPercentContext,
  resolveDashboardEfficiencyDelta4wContext,
  resolveDashboardAcwrContext,
  resolveDashboardEfficiencyTrendContext,
  resolveDashboardFatigueAtlContext,
  resolveDashboardFitnessCtlContext,
  resolveDashboardFreshnessForecastContext,
  resolveDashboardFormNowContext,
  resolveDashboardFormNowContextFromPoints,
  resolveDashboardFormPlus7dContext,
  resolveDashboardHardPercentContext,
  resolveDashboardIntensityDistributionContext,
  resolveDashboardMonotonyStrainContext,
  resolveDashboardMonotonyHistoryFromFormPoints,
  resolveDashboardRampRateContext,
  resolveDashboardRampRateContextFromPoints,
  resolveDashboardTrainingSummaryContext,
  resolveDashboardTrainingBuildComparisonContext,
  resolveDashboardTrainingCapacityContext,
  resolveDashboardTrainingSwimPerformanceContext,
} from './dashboard-derived-metrics.helper';

it('shares the existing ACWR presentation bands without reclassifying boundaries or missing values', () => {
  expect([null, undefined, NaN, Infinity, 0.8, 1.3, 1].map(dashboardAcwrComparison)).toEqual(Array(7).fill(null));
  expect(dashboardAcwrComparison(0.79)).toBe('lower'); expect(dashboardAcwrComparison(1.31)).toBe('higher');
});

import { buildDashboardFormPointsFromDailyLoads } from './dashboard-form.helper';

describe('dashboard-derived-metrics.helper', () => {
  it('derives real weekly Monotony observations from Form loads, stopping at the snapshot cutoff', () => {
    const start = Date.UTC(2026, 0, 1);
    const points = buildDashboardFormPointsFromDailyLoads([10, 20, 30, 400].map((load, index) => ({ dayMs: start + index * 86400000, load })));
    const history = resolveDashboardMonotonyHistoryFromFormPoints(points, start + 2 * 86400000);
    expect(history).toEqual([{ time: Date.UTC(2025, 11, 29), value: 2.4495 }]);
    expect(points).toHaveLength(4);
    expect(history[0].value).not.toBeCloseTo(60 * 2.4495);
    expect(resolveDashboardMonotonyHistoryFromFormPoints(points, start + 10 * 86400000).at(-1)?.value).toBeNull();
    expect(resolveDashboardMonotonyHistoryFromFormPoints(null)).toEqual([]);
    expect(resolveDashboardMonotonyHistoryFromFormPoints([], Number.NaN)).toEqual([]);
  });

  it('keeps missing daily evidence unavailable and limits Monotony history to eight UTC weeks', () => {
    const start = Date.UTC(2026, 0, 5);
    const points = buildDashboardFormPointsFromDailyLoads(Array.from({ length: 80 }, (_, index) => ({ dayMs: start + index * 86400000, load: index % 3 * 20 })));
    const fullHistory = resolveDashboardMonotonyHistoryFromFormPoints(points, points.at(-1)!.time);
    expect(fullHistory).toHaveLength(8);
    const gap = points.slice(0, 5).filter((_, index) => index !== 2);
    expect(resolveDashboardMonotonyHistoryFromFormPoints(gap, gap.at(-1)!.time)[0].value).toBeNull();
    expect(resolveDashboardMonotonyHistoryFromFormPoints([{ ...points[0], trainingStressScore: Number.NaN }], start)[0].value).toBeNull();
  });
  it('normalizes ACWR payload context', () => {
    const context = resolveDashboardAcwrContext({
      latestDayMs: Date.UTC(2026, 0, 1),
      acuteLoad7: 180,
      chronicLoad28: 150,
      ratio: 1.2,
      trend8Weeks: [{ weekStartMs: Date.UTC(2025, 11, 1), ratio: 1.1 }],
    });

    expect(context).toEqual({
      latestDayMs: Date.UTC(2026, 0, 1),
      acuteLoad7: 180,
      chronicLoad28: 150,
      ratio: 1.2,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 1.1 }],
    });
  });

  it('normalizes ramp rate and monotony/strain payload contexts', () => {
    const ramp = resolveDashboardRampRateContext({
      latestDayMs: Date.UTC(2026, 0, 1),
      ctlToday: 60,
      ctl7DaysAgo: 56,
      rampRate: 4,
      trend8Weeks: [{ weekStartMs: Date.UTC(2025, 11, 1), rampRate: 2 }],
    });

    const monotony = resolveDashboardMonotonyStrainContext({
      latestDayMs: Date.UTC(2026, 0, 1),
      weeklyLoad7: 320,
      monotony: 1.7,
      strain: 544,
      trend8Weeks: [{ weekStartMs: Date.UTC(2025, 11, 1), strain: 490 }],
    });

    expect(ramp?.rampRate).toBe(4);
    expect(ramp?.trend8Weeks[0]).toEqual({ time: Date.UTC(2025, 11, 1), value: 2 });
    expect(monotony?.strain).toBe(544);
    expect(monotony?.trend8Weeks[0]).toEqual({ time: Date.UTC(2025, 11, 1), value: 490 });
  });

  it('derives Form Now and Ramp Rate from the one current-day Form series', () => {
    const firstDayMs = Date.UTC(2026, 0, 1);
    const todayMs = Date.UTC(2026, 0, 8, 12);

    const points = [{
      time: firstDayMs,
      trainingStressScore: 84,
      ctl: 42,
      atl: 50,
      formSameDay: -8,
      formPriorDay: -4,
    }];

    const formNow = resolveDashboardFormNowContextFromPoints(points, todayMs);
    const ramp = resolveDashboardRampRateContextFromPoints(points, todayMs);

    expect(formNow).toMatchObject({
      latestDayMs: Date.UTC(2026, 0, 8),
      value: 18.4848,
    });
    expect(ramp).toMatchObject({
      latestDayMs: Date.UTC(2026, 0, 8),
      ctlToday: 35.4806,
      ctl7DaysAgo: 42,
      rampRate: -6.5194,
    });
  });

  it('normalizes freshness, intensity, and efficiency payload contexts', () => {
    const freshness = resolveDashboardFreshnessForecastContext({
      generatedAtMs: Date.UTC(2026, 0, 10),
      points: [{
        dayMs: Date.UTC(2026, 0, 10),
        trainingStressScore: 0,
        ctl: 58,
        atl: 54,
        formSameDay: 4,
        formPriorDay: 3,
        isForecast: false,
      }],
    });

    const intensity = resolveDashboardIntensityDistributionContext({
      weeks: [{
        weekStartMs: Date.UTC(2026, 0, 5),
        easySeconds: 3600,
        moderateSeconds: 1800,
        hardSeconds: 900,
        source: 'power',
      }],
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      latestEasyPercent: 57,
      latestModeratePercent: 29,
      latestHardPercent: 14,
    });

    const efficiency = resolveDashboardEfficiencyTrendContext({
      points: [{
        weekStartMs: Date.UTC(2026, 0, 5),
        value: 1.92,
        sampleCount: 3,
        totalDurationSeconds: 9200,
      }],
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      latestValue: 1.92,
    });

    expect(freshness?.points).toHaveLength(1);
    expect(intensity?.weeks[0].source).toBe('power');
    expect(efficiency?.latestValue).toBe(1.92);
  });

  it('retains valid coverage and rejects malformed metadata without creating intensity bars', () => {
    const coverage = { weekStartMs: 1, powerActivityCount: 0, heartRateActivityCount: 0,
      excludedActivityCount: 2, powerZoneSeconds: 0, heartRateZoneSeconds: 0 };

    expect(resolveDashboardIntensityDistributionContext({ weeks: [], coverageWeeks: [coverage, null,
      { ...coverage, powerActivityCount: -1 }, { ...coverage, heartRateZoneSeconds: NaN }] }))
      .toMatchObject({ weeks: [], coverageWeeks: [coverage] });
    expect(resolveDashboardIntensityDistributionContext({ weeks: [], coverageWeeks: {} })?.coverageWeeks).toEqual([]);
  });

  it('normalizes readiness and execution KPI payload contexts', () => {
    const formNow = resolveDashboardFormNowContext({
      latestDayMs: Date.UTC(2026, 0, 10),
      value: -3.2,
      trend8Weeks: [{ weekStartMs: Date.UTC(2025, 11, 1), value: -1.3 }],
    });

    const formPlus7d = resolveDashboardFormPlus7dContext({
      latestDayMs: Date.UTC(2026, 0, 10),
      projectedDayMs: Date.UTC(2026, 0, 17),
      value: 2.9,
      trend8Weeks: [{ weekStartMs: Date.UTC(2025, 11, 1), value: 1.1 }],
    });

    const easyPercent = resolveDashboardEasyPercentContext({
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      value: 66,
      trend8Weeks: [{ weekStartMs: Date.UTC(2025, 11, 1), value: 62 }],
    });

    const hardPercent = resolveDashboardHardPercentContext({
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      value: 14,
      trend8Weeks: [{ weekStartMs: Date.UTC(2025, 11, 1), value: 12 }],
    });

    expect(formNow?.value).toBe(-3.2);
    expect(formNow?.trend8Weeks[0]).toEqual({ time: Date.UTC(2025, 11, 1), value: -1.3 });
    expect(formPlus7d?.projectedDayMs).toBe(Date.UTC(2026, 0, 17));
    expect(easyPercent?.value).toBe(66);
    expect(hardPercent?.value).toBe(14);
  });

  it('derives Fitness CTL and Fatigue ATL KPI contexts from official Form points through today', () => {
    const fitness = resolveDashboardFitnessCtlContext([
      {
        time: Date.UTC(2026, 0, 5),
        trainingStressScore: 42,
        ctl: 10,
        atl: 14,
        formSameDay: -4,
        formPriorDay: -3,
      },
      {
        time: Date.UTC(2026, 0, 6),
        trainingStressScore: 84,
        ctl: 12,
        atl: 20,
        formSameDay: -8,
        formPriorDay: -4,
      },
    ], Date.UTC(2026, 0, 8, 12));

    const fatigue = resolveDashboardFatigueAtlContext([
      {
        time: Date.UTC(2026, 0, 5),
        trainingStressScore: 42,
        ctl: 10,
        atl: 14,
        formSameDay: -4,
        formPriorDay: -3,
      },
      {
        time: Date.UTC(2026, 0, 6),
        trainingStressScore: 84,
        ctl: 12,
        atl: 20,
        formSameDay: -8,
        formPriorDay: -4,
      },
    ], Date.UTC(2026, 0, 8, 12));

    expect(fitness?.latestDayMs).toBe(Date.UTC(2026, 0, 8));
    expect(fitness?.value).toBeCloseTo(11.4354, 4);
    expect(fitness?.trend8Weeks).toEqual([
      { time: Date.UTC(2026, 0, 5), value: 11.4354 },
    ]);
    expect(fatigue?.latestDayMs).toBe(Date.UTC(2026, 0, 8));
    expect(fatigue?.value).toBeCloseTo(14.6939, 4);
    expect(fatigue?.trend8Weeks).toEqual([
      { time: Date.UTC(2026, 0, 5), value: 14.6939 },
    ]);
  });

  it('normalizes efficiency delta payload context', () => {
    const context = resolveDashboardEfficiencyDelta4wContext({
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      latestValue: 1.92,
      baselineValue: 1.84,
      baselineWeekCount: 4,
      deltaAbs: 0.08,
      deltaPct: 4.35,
      trend8Weeks: [{ weekStartMs: Date.UTC(2025, 11, 1), value: 1.7 }],
    });

    expect(context?.deltaAbs).toBe(0.08);
    expect(context?.deltaPct).toBe(4.35);
    expect(context?.baselineWeekCount).toBe(4);
    expect(context?.trend8Weeks[0]).toEqual({ time: Date.UTC(2025, 11, 1), value: 1.7 });
  });

  it('normalizes the training summary without mixing in capacity markers', () => {
    const emptyWindow = {
      periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2,
      activityCount: 0, durationSeconds: 0, easySeconds: 0, moderateSeconds: 0, hardSeconds: 0,
      contexts: [],
    };

    const payload = {
      dayBoundary: 'UTC',
      asOfDayMs: Date.UTC(2026, 6, 10),
      currentWindowDays: 28,
      baselineWindowDays: 84,
      excludesMergedEvents: true,
      disciplines: TRAINING_DISCIPLINES.map(discipline => discipline === 'running' ? {
        discipline,
        current28d: {
          periodDays: 28, windowStartDayMs: Date.UTC(2026, 5, 13), windowEndDayMs: Date.UTC(2026, 6, 10),
          activityCount: 4, durationSeconds: 14_400, easySeconds: 9_000, moderateSeconds: 3_600, hardSeconds: 1_800,
          contexts: [{
            context: 'running', profile: 'endurance', activityCount: 4,
            metrics: [{ metric: 'distance', value: 40_000, sourceActivityCount: 4 }],
          }],
        },
        baseline28d: {
          periodDays: 28, windowStartDayMs: Date.UTC(2026, 2, 21), windowEndDayMs: Date.UTC(2026, 5, 12),
          activityCount: 3, durationSeconds: 10_800, easySeconds: 7_200, moderateSeconds: 2_400, hardSeconds: 1_200,
          contexts: [{
            context: 'running', profile: 'endurance', activityCount: 3,
            metrics: [{ metric: 'distance', value: 30_000, sourceActivityCount: 3 }],
          }],
        },
      } : { discipline, current28d: { ...emptyWindow }, baseline28d: { ...emptyWindow } }),
    };

    const context = resolveDashboardTrainingSummaryContext(payload);

    expect(context?.disciplines[0]?.current28d.activityCount).toBe(4);
    expect(context?.disciplines[0]).not.toHaveProperty('vo2Max');
    expect(resolveDashboardTrainingSummaryContext({ ...payload, dayBoundary: 'local' })).toBeNull();
    expect(resolveDashboardTrainingSummaryContext({ ...payload, excludesMergedEvents: false })).toBeNull();

    payload.disciplines[0].current28d.contexts[0].activityCount = 5;
    expect(resolveDashboardTrainingSummaryContext(payload)).toBeNull();
    payload.disciplines[0].current28d.contexts[0].activityCount = 4;
    payload.disciplines[0].current28d.contexts = [];
    expect(resolveDashboardTrainingSummaryContext(payload)).toBeNull();
  });

  it('accepts the registered longest-jump maximum in a gravity MTB context', () => {
    const emptyWindow = {
      periodDays: 28,
      windowStartDayMs: Date.UTC(2026, 5, 13),
      windowEndDayMs: Date.UTC(2026, 6, 10),
      activityCount: 0,
      durationSeconds: 0,
      easySeconds: 0,
      moderateSeconds: 0,
      hardSeconds: 0,
      contexts: [],
    };

    const downhillWindow = {
      ...emptyWindow,
      activityCount: 2,
      durationSeconds: 7_200,
      contexts: [{
        context: 'downhill',
        profile: 'gravity',
        activityCount: 2,
        metrics: [{ metric: 'max-jump-distance', value: 7.8, sourceActivityCount: 2 }],
      }],
    };

    const payload = {
      dayBoundary: 'UTC',
      asOfDayMs: Date.UTC(2026, 6, 10),
      currentWindowDays: 28,
      baselineWindowDays: 84,
      excludesMergedEvents: true,
      disciplines: TRAINING_DISCIPLINES.map(discipline => ({
        discipline,
        current28d: discipline === 'cycling' ? downhillWindow : emptyWindow,
        baseline28d: emptyWindow,
      })),
    };

    const context = resolveDashboardTrainingSummaryContext(payload);

    expect(context?.disciplines.find(discipline => discipline.discipline === 'cycling')
      ?.current28d.contexts[0]?.metrics).toEqual([
      { metric: 'max-jump-distance', value: 7.8, sourceActivityCount: 2 },
    ]);
  });

  it('retains stair climbing metrics and zones through JSON reloads while rejecting undeclared metrics', () => {
    const emptyWindow = {
      periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2,
      activityCount: 0, durationSeconds: 0, easySeconds: 0, moderateSeconds: 0, hardSeconds: 0, contexts: [],
    };

    const stairWindow = {
      ...emptyWindow, activityCount: 2, durationSeconds: 3_600, easySeconds: 600, moderateSeconds: 300, hardSeconds: 100,
      contexts: [{ context: 'stair-climbing', profile: 'general', activityCount: 2, metrics: [
        { metric: 'elapsed-time', value: 3_600, sourceActivityCount: 2 },
        { metric: 'ascent', value: 0, sourceActivityCount: 1 },
      ] }],
    };

    const payload = JSON.parse(JSON.stringify({
      dayBoundary: 'UTC', asOfDayMs: Date.UTC(2026, 6, 10), currentWindowDays: 28, baselineWindowDays: 84, excludesMergedEvents: true,
      disciplines: TRAINING_DISCIPLINES.map(discipline => ({
        discipline, current28d: discipline === 'fitness-gym' ? stairWindow : emptyWindow, baseline28d: emptyWindow,
      })),
    }));

    expect(resolveDashboardTrainingSummaryContext(payload)?.disciplines
      .find(item => item.discipline === 'fitness-gym')?.current28d).toEqual(stairWindow);
    const stair = payload.disciplines.find(item => item.discipline === 'fitness-gym').current28d.contexts[0];
    stair.metrics.push({ metric: 'distance', value: 2_000, sourceActivityCount: 1 });
    expect(resolveDashboardTrainingSummaryContext(payload)).toBeNull();
  });

  it('reloads both approved 50-sport context batches and recorded metrics from JSON without dropping separate names', () => {
    const expected = [
      { sport: 'walking-hiking', profile: 'vertical-endurance', context: 'snowshoeing', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent'] },
      { sport: 'climbing-mountaineering', profile: 'general', context: 'bouldering', metrics: ['elapsed-time', 'ascent'] },
      { sport: 'climbing-mountaineering', profile: 'general', context: 'climbing', metrics: ['elapsed-time', 'ascent'] },
      { sport: 'climbing-mountaineering', profile: 'general', context: 'rock-climbing', metrics: ['elapsed-time', 'ascent'] },
      { sport: 'climbing-mountaineering', profile: 'general', context: 'indoor-climbing', metrics: ['elapsed-time', 'ascent'] },
      { sport: 'climbing-mountaineering', profile: 'general', context: 'via-ferrata', metrics: ['elapsed-time', 'ascent'] },
      { sport: 'climbing-mountaineering', profile: 'vertical-endurance', context: 'mountaineering', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent'] },
      { sport: 'mountain-snow', profile: 'mixed-gravity', context: 'ski-touring', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent', 'descent-time'] },
      { sport: 'mountain-snow', profile: 'mixed-gravity', context: 'ski-mountaineering', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent', 'descent-time'] },
      { sport: 'mountain-snow', profile: 'mixed-gravity', context: 'backcountry-skiing', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent', 'descent-time'] },
      { sport: 'mountain-snow', profile: 'mixed-gravity', context: 'backcountry-snowboarding', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent', 'descent-time'] },
      { sport: 'mountain-snow', profile: 'mixed-gravity', context: 'splitboarding', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent', 'descent-time'] },
      { sport: 'mountain-snow', profile: 'gravity', context: 'alpine-skiing', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent', 'descent-time'] },
      { sport: 'mountain-snow', profile: 'gravity', context: 'snowboarding', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent', 'descent-time'] },
      { sport: 'mountain-snow', profile: 'gravity', context: 'telemark-skiing', metrics: ['distance', 'moving-time', 'elapsed-time', 'ascent', 'descent', 'descent-time'] },
      { sport: 'skating', profile: 'endurance', context: 'inline-skating', metrics: ['distance', 'moving-time', 'elapsed-time'] },
      { sport: 'skating', profile: 'general', context: 'skating', metrics: ['distance', 'moving-time', 'elapsed-time'] },
      { sport: 'skating', profile: 'general', context: 'ice-skating', metrics: ['distance', 'moving-time', 'elapsed-time'] },
      { sport: 'skating', profile: 'general', context: 'skateboarding', metrics: ['distance', 'moving-time', 'elapsed-time'] },
      { sport: 'combat-martial-arts', profile: 'general', context: 'boxing', metrics: ['elapsed-time'] },
      { sport: 'combat-martial-arts', profile: 'general', context: 'combat', metrics: ['elapsed-time'] },
      { sport: 'combat-martial-arts', profile: 'general', context: 'judo', metrics: ['elapsed-time'] },
      { sport: 'combat-martial-arts', profile: 'general', context: 'kickboxing', metrics: ['elapsed-time'] },
      { sport: 'combat-martial-arts', profile: 'general', context: 'mixed-martial-arts', metrics: ['elapsed-time'] },
      { sport: 'combat-martial-arts', profile: 'general', context: 'taekwondo', metrics: ['elapsed-time'] },
      { sport: 'dance', profile: 'general', context: 'ballet-dancing', metrics: ['elapsed-time'] },
      { sport: 'dance', profile: 'general', context: 'ballroom-dancing', metrics: ['elapsed-time'] },
      { sport: 'dance', profile: 'general', context: 'dancing', metrics: ['elapsed-time'] },
      { sport: 'dance', profile: 'general', context: 'jazz-dancing', metrics: ['elapsed-time'] },
      { sport: 'dance', profile: 'general', context: 'latin-dancing', metrics: ['elapsed-time'] },
      { sport: 'dance', profile: 'general', context: 'modern-dancing', metrics: ['elapsed-time'] },
      { sport: 'dance', profile: 'general', context: 'show-dancing', metrics: ['elapsed-time'] },
      { sport: 'dance', profile: 'general', context: 'street-dancing', metrics: ['elapsed-time'] },
      { sport: 'team-sports', profile: 'general', context: 'basketball', metrics: ['elapsed-time'] },
      { sport: 'team-sports', profile: 'general', context: 'wheelchair-basketball', metrics: ['elapsed-time'] },
      { sport: 'team-sports', profile: 'general', context: 'football', metrics: ['elapsed-time'] },
      { sport: 'team-sports', profile: 'general', context: 'soccer', metrics: ['elapsed-time'] },
      { sport: 'team-sports', profile: 'general', context: 'volleyball', metrics: ['elapsed-time'] },
      { sport: 'team-sports', profile: 'general', context: 'beach-volleyball', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'badminton', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'beach-tennis', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'padel', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'pickleball', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'platform-tennis', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'racket-sport', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'racquet-ball', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'squash', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'table-tennis', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'tennis', metrics: ['elapsed-time'] },
      { sport: 'racket-sports', profile: 'general', context: 'wheelchair-tennis', metrics: ['elapsed-time'] },
      ...APPROVED_WATER_TEAM_SPORT_CASES,
      ...APPROVED_REMAINING_SPORT_CASES,

    ];

    const empty = { periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, activityCount: 0,
      durationSeconds: 0, easySeconds: 0, moderateSeconds: 0, hardSeconds: 0, contexts: [] };

    const payload = JSON.parse(JSON.stringify({ dayBoundary: 'UTC', asOfDayMs: Date.UTC(2026, 6, 10),
      currentWindowDays: 28, baselineWindowDays: 84, excludesMergedEvents: true,
      disciplines: TRAINING_DISCIPLINES.map(discipline => {
        const contexts = expected.filter(item => item.sport === discipline).map(item => ({
          context: item.context, profile: item.profile, activityCount: 1,
          metrics: item.metrics.map(metric => ({ metric, value: metric === 'ascent' ? 0 : 1_800, sourceActivityCount: 1 })),
        }));

        return { discipline, current28d: { ...empty, activityCount: contexts.length, durationSeconds: contexts.length * 1_800, contexts }, baseline28d: empty };
      }),
    }));

    const normalized = resolveDashboardTrainingSummaryContext(payload);
    expect(normalized?.disciplines).toEqual(payload.disciplines);
    expect(normalized?.disciplines.flatMap(item => item.current28d.contexts)).toHaveLength(137);
    const diving = payload.disciplines.find(item => item.discipline === 'diving').current28d.contexts[0];
    diving.metrics.push({ metric: 'ascent', value: 0, sourceActivityCount: 1 });
    expect(resolveDashboardTrainingSummaryContext(payload)).toBeNull();
    diving.metrics.pop();
    expect(resolveDashboardTrainingSummaryContext(payload)).not.toBeNull();
    const dance = payload.disciplines.find(item => item.discipline === 'dance').current28d.contexts[0];
    dance.metrics.push({ metric: 'distance', value: 1_000, sourceActivityCount: 1 });
    expect(resolveDashboardTrainingSummaryContext(payload)).toBeNull();
  });

  it('normalizes imported capacity markers without a QS-owned power model', () => {
    const context = resolveDashboardTrainingCapacityContext({
      dayBoundary: 'UTC',
      asOfDayMs: Date.UTC(2026, 6, 13),
      excludesMergedEvents: true,
      disciplines: [{
        discipline: 'running',
        ftpSetting: null,
        importedVo2Max: {
          kind: 'vo2-max', value: 55.9, sourceKey: 'garmin', provenance: 'imported-activity-stat',
          firstSeenAtMs: Date.UTC(2026, 0, 1), lastSeenAtMs: Date.UTC(2026, 6, 12), observationCount: 14,
          previousValue: null, previousAtMs: null, previousSourceKey: null, changePct: null,
        },
        referenceVo2Max: {
          kind: 'vo2-max', value: 57, context: 'running', method: 'lab-test',
          observedAtMs: Date.UTC(2026, 6, 11), provenance: 'manual-health-measurement',
          comparison: {
            value: 55.9, observedAtMs: Date.UTC(2026, 6, 12), delta: 1.1, gapDays: 1,
          },
        },
      }, {
        discipline: 'cycling',
        ftpSetting: {
          kind: 'ftp-setting', value: 222, sourceKey: 'garmin', provenance: 'imported-activity-stat',
          firstSeenAtMs: Date.UTC(2025, 10, 1), lastSeenAtMs: Date.UTC(2026, 6, 12), observationCount: 28,
          previousValue: 215, previousAtMs: Date.UTC(2025, 9, 30), previousSourceKey: 'garmin', changePct: 3.26,
        },
        importedVo2Max: null,
        referenceVo2Max: null,
      }],
    });

    expect(context?.disciplines[0].importedVo2Max?.value).toBe(55.9);
    expect(context?.disciplines[0].referenceVo2Max).toMatchObject({ value: 57, method: 'lab-test' });
    expect(context?.disciplines[1].ftpSetting).toMatchObject({ value: 222, observationCount: 28 });
    expect(context?.disciplines[1]).not.toHaveProperty('modeledCriticalPower');
  });

  it('rejects malformed capacity snapshots so they can self-heal', () => {
    const emptyDiscipline = (discipline: 'running' | 'cycling') => ({
      discipline,
      ftpSetting: null,
      importedVo2Max: null,
      referenceVo2Max: null,
    });

    expect(resolveDashboardTrainingCapacityContext({
      dayBoundary: 'UTC', asOfDayMs: Date.UTC(2026, 6, 13), excludesMergedEvents: true,
      disciplines: [emptyDiscipline('running'), emptyDiscipline('running')],
    })).toBeNull();
    expect(resolveDashboardTrainingCapacityContext({
      dayBoundary: 'UTC', asOfDayMs: Date.UTC(2026, 6, 13), excludesMergedEvents: true,
      disciplines: [emptyDiscipline('running'), {
        ...emptyDiscipline('cycling'),
        ftpSetting: { kind: 'ftp-setting', value: -1 },
      }],
    })).toBeNull();
    expect(resolveDashboardTrainingCapacityContext({
      dayBoundary: 'UTC', asOfDayMs: Date.UTC(2026, 6, 13), excludesMergedEvents: true,
      disciplines: [{
        ...emptyDiscipline('running'),
        importedVo2Max: { kind: 'vo2-max', value: Number.NaN },
      }, emptyDiscipline('cycling')],
    })).toBeNull();
    expect(resolveDashboardTrainingCapacityContext({
      dayBoundary: 'UTC', asOfDayMs: Date.UTC(2026, 6, 13), excludesMergedEvents: true,
      disciplines: [emptyDiscipline('running'), {
        ...emptyDiscipline('cycling'),
        modeledCriticalPower: { status: 'ready' },
      }],
    })).toBeNull();
    expect(resolveDashboardTrainingCapacityContext({
      dayBoundary: 'UTC', asOfDayMs: Date.UTC(2026, 6, 13), excludesMergedEvents: true,
      disciplines: [emptyDiscipline('running'), {
        ...emptyDiscipline('cycling'),
        ftpSetting: undefined,
      }],
    })).toBeNull();
  });

  it('normalizes separate sport build comparisons and preserves unavailable optional metrics', () => {
    const emptyRecoveryWindow = (windowStartDayMs: number, periodDays: number) => ({
      periodDays,
      windowStartDayMs,
      windowEndDayMs: windowStartDayMs + ((periodDays - 1) * 24 * 60 * 60 * 1000),
      provider: null,
      recordedNightCount: 0,
      expectedNightCount: periodDays,
      coverage: 'none',
      averageSleepSeconds: null,
      typicalLocalStartMinutes: null,
      typicalLocalEndMinutes: null,
      bedtimeVariationMinutes: null,
      medianOvernightHrvMs: null,
      overnightHrvNightCount: 0,
    });

    const emptyRecoveryComparison = (currentStartDayMs: number, currentDays: number, referenceStartDayMs: number, referenceDays: number) => ({
      current: emptyRecoveryWindow(currentStartDayMs, currentDays),
      reference: emptyRecoveryWindow(referenceStartDayMs, referenceDays),
      sameProvider: false,
      isComparable: false,
    });

    const durabilityCoverage = {
      candidateActivityCount: 4,
      evidenceActivityCount: 4,
      eligibleActivityCount: 4,
      missingEvidenceActivityCount: 0,
      excludedActivityCount: 0,
      eligibilityRatio: 1,
      exclusions: [],
    };

    const durabilitySummary = {
      context: {
        contextKey: 'running:power', scope: 'running', outputSource: 'power', outputUnit: 'W',
        poolLengthMeters: null, stroke: null,
      },
      sampleCount: 4,
      medianDurationSeconds: 3_600,
      medianCoverageRatio: 0.9,
      medianDecouplingPercent: 3.5,
      medianOutputRetentionPercent: 97,
      medianHeartRateDriftBpm: 4,
      medianPaceRetentionPercent: null,
      medianSwolfChange: null,
    };

    const payload = {
      recoveryVersion: DERIVED_TRAINING_BUILD_COMPARISON_RECOVERY_VERSION,
      dayBoundary: 'UTC',
      asOfDayMs: Date.UTC(2026, 5, 30),
      excludesMergedEvents: true,
      recovery: emptyRecoveryComparison(Date.UTC(2026, 5, 3), 28, Date.UTC(2026, 2, 11), 84),
      disciplines: [{
        discipline: 'running',
        status: 'ready',
        selection: {
          mode: 'event', durationWeeks: 12, eventId: 'race-1', selectionKey: 'event:12:race-1',
          windowStartDayMs: Date.UTC(2026, 0, 14), windowEndDayMs: Date.UTC(2026, 3, 7), label: ' Spring marathon ',
        },
        current: {
          periodWeeks: 12, windowStartDayMs: Date.UTC(2026, 3, 8), windowEndDayMs: Date.UTC(2026, 5, 30),
          activityCount: 8, durationSeconds: 12_000, distanceMeters: 82_000, distanceEventCount: 8,
          trainingStressScore: null, trainingStressScoreEventCount: 0, activeWeekCount: 7,
          longestActivityDurationSeconds: 3_600, easySeconds: null, moderateSeconds: null, hardSeconds: null,
          intensitySourceEventCount: 0, durability: null,
          poolAveragePaceSecondsPer100m: null, poolPaceActivityCount: 0,
          openWaterAveragePaceSecondsPer100m: null, openWaterPaceActivityCount: 0,
          contexts: [{
            context: 'running', profile: 'endurance', activityCount: 8,
            metrics: [{ metric: 'distance', value: 82_000, sourceActivityCount: 8 }],
          }],
        },
        benchmark: {
          periodWeeks: 12, windowStartDayMs: Date.UTC(2026, 0, 14), windowEndDayMs: Date.UTC(2026, 3, 7),
          activityCount: 9, durationSeconds: 14_000, distanceMeters: 94_000, distanceEventCount: 9,
          trainingStressScore: 510, trainingStressScoreEventCount: 9, activeWeekCount: 8,
          longestActivityDurationSeconds: 4_000, easySeconds: 8_000, moderateSeconds: 3_000, hardSeconds: 1_000,
          intensitySourceEventCount: 9,
          durability: { coverage: durabilityCoverage, summaries: [durabilitySummary] },
          poolAveragePaceSecondsPer100m: null, poolPaceActivityCount: 0,
          openWaterAveragePaceSecondsPer100m: null, openWaterPaceActivityCount: 0,
          contexts: [{
            context: 'running', profile: 'endurance', activityCount: 9,
            metrics: [{ metric: 'distance', value: 94_000, sourceActivityCount: 9 }],
          }],
        },
        recovery: emptyRecoveryComparison(Date.UTC(2026, 3, 8), 84, Date.UTC(2026, 0, 14), 84),
        durabilityComparisons: [],
        suggestedRaces: [{
          eventId: 'race-1', startDayMs: Date.UTC(2026, 3, 8), label: 'Spring marathon',
          distanceMeters: 42_195, durationSeconds: 12_600, trainingStressScore: 310,
        }],
        suggestedEvents: [{
          eventId: 'event-1', startDayMs: Date.UTC(2026, 4, 12), label: 'Long run',
          distanceMeters: 18_000, durationSeconds: 6_000, trainingStressScore: null,
        }],
      }, {
        discipline: 'cycling', status: 'not-configured', selection: null, current: null, benchmark: null, recovery: null, durabilityComparisons: [], suggestedRaces: [], suggestedEvents: [],
      }, {
        discipline: 'swimming', status: 'not-configured', selection: null, current: null, benchmark: null, recovery: null, durabilityComparisons: [], suggestedRaces: [], suggestedEvents: [],
      }, ...TRAINING_DISCIPLINES.slice(3).map(discipline => ({
        discipline, status: 'not-configured', selection: null, current: null, benchmark: null,
        recovery: null, durabilityComparisons: [], suggestedRaces: [], suggestedEvents: [],
      }))],
    };

    const context = resolveDashboardTrainingBuildComparisonContext(payload);

    expect(context?.disciplines).toHaveLength(25);
    expect(context?.disciplines[0].current?.trainingStressScore).toBeNull();
    expect(context?.disciplines[0].selection?.mode).toBe('event');
    expect(context?.disciplines[0].selection?.label).toBe('Spring marathon');
    expect(context?.disciplines[0].suggestedEvents).toEqual([
      {
        eventId: 'event-1', startDayMs: Date.UTC(2026, 4, 12), label: 'Long run',
        distanceMeters: 18_000, durationSeconds: 6_000, trainingStressScore: null,
      },
    ]);
    expect(context?.disciplines[1].status).toBe('not-configured');
    expect(context?.disciplines[1].suggestedEvents).toEqual([]);
    expect(context?.recovery.current.periodDays).toBe(28);
    expect(context?.disciplines[0].recovery?.reference.periodDays).toBe(84);
    expect(resolveDashboardTrainingBuildComparisonContext({
      ...payload,
      recoveryVersion: DERIVED_TRAINING_BUILD_COMPARISON_RECOVERY_VERSION - 1,
    })).toBeNull();

    for (const provider of ['GarminAPI', 'COROSAPI', 'SuuntoApp']) {
      Object.assign(payload.recovery.current, {
        provider,
        recordedNightCount: 20,
        coverage: 'sufficient',
        averageSleepSeconds: 8 * 60 * 60,
        typicalLocalStartMinutes: null,
        typicalLocalEndMinutes: null,
        bedtimeVariationMinutes: null,
        medianOvernightHrvMs: 42,
        overnightHrvNightCount: 18,
      });
      expect(resolveDashboardTrainingBuildComparisonContext(payload)).not.toBeNull();
    }

    Object.assign(payload.recovery.current, {
      typicalLocalStartMinutes: 22 * 60,
      typicalLocalEndMinutes: 6 * 60,
    });
    expect(resolveDashboardTrainingBuildComparisonContext(payload)).not.toBeNull();
    payload.recovery.current.typicalLocalEndMinutes = 24 * 60;
    expect(resolveDashboardTrainingBuildComparisonContext(payload)).toBeNull();
    Object.assign(payload.recovery.current, {
      typicalLocalStartMinutes: null,
      typicalLocalEndMinutes: null,
    });
    Object.assign(payload.recovery.current, {
      provider: 'GarminAPI',
      recordedNightCount: 4,
      coverage: 'limited',
      averageSleepSeconds: 8 * 60 * 60,
      typicalLocalStartMinutes: null,
      typicalLocalEndMinutes: null,
      bedtimeVariationMinutes: 30,
      medianOvernightHrvMs: null,
      overnightHrvNightCount: 0,
    });
    expect(resolveDashboardTrainingBuildComparisonContext(payload)).toBeNull();

    Object.assign(payload.recovery.current, {
      provider: 'GarminAPI',
      recordedNightCount: 5,
      coverage: 'limited',
      averageSleepSeconds: 8 * 60 * 60,
      typicalLocalStartMinutes: null,
      typicalLocalEndMinutes: null,
      bedtimeVariationMinutes: 721,
    });
    expect(resolveDashboardTrainingBuildComparisonContext(payload)).toBeNull();
    Object.assign(payload.recovery.current, {
      provider: null,
      recordedNightCount: 0,
      coverage: 'none',
      averageSleepSeconds: null,
      typicalLocalStartMinutes: null,
      typicalLocalEndMinutes: null,
      bedtimeVariationMinutes: null,
    });

    payload.recovery.current.recordedNightCount = 1;
    expect(resolveDashboardTrainingBuildComparisonContext(payload)).toBeNull();
    payload.recovery.current.recordedNightCount = 0;

    payload.disciplines[0].suggestedEvents[0].eventId = 'race-1';
    expect(resolveDashboardTrainingBuildComparisonContext(payload)).toBeNull();
    payload.disciplines[0].suggestedEvents[0].eventId = 'event-1';
    payload.disciplines[0].selection!.selectionKey = 'event:12:another-event';
    expect(resolveDashboardTrainingBuildComparisonContext(payload)).toBeNull();
    payload.disciplines[0].selection!.selectionKey = 'event:12:race-1';
    payload.disciplines[0].selection!.windowStartDayMs += 24 * 60 * 60 * 1000;
    expect(resolveDashboardTrainingBuildComparisonContext(payload)).toBeNull();
    payload.disciplines[0].selection!.windowStartDayMs -= 24 * 60 * 60 * 1000;
    payload.disciplines[0].benchmark!.windowStartDayMs += 24 * 60 * 60 * 1000;
    expect(resolveDashboardTrainingBuildComparisonContext(payload)).toBeNull();
  });

  it('rejects incomplete or duplicated sport build comparison snapshots for self-healing', () => {
    const buildDiscipline = (discipline: 'running' | 'cycling' | 'swimming') => ({
      discipline,
      status: 'not-configured',
      selection: null,
      current: null,
      benchmark: null,
      suggestedRaces: [],
      suggestedEvents: [],
    });

    expect(resolveDashboardTrainingBuildComparisonContext({
      dayBoundary: 'UTC',
      asOfDayMs: Date.UTC(2026, 5, 30),
      excludesMergedEvents: true,
      disciplines: [buildDiscipline('running')],
    })).toBeNull();
    expect(resolveDashboardTrainingBuildComparisonContext({
      dayBoundary: 'UTC',
      asOfDayMs: Date.UTC(2026, 5, 30),
      excludesMergedEvents: true,
      disciplines: [buildDiscipline('running'), buildDiscipline('running')],
    })).toBeNull();
    expect(resolveDashboardTrainingBuildComparisonContext({
      asOfDayMs: Date.UTC(2026, 5, 30),
      disciplines: [buildDiscipline('running'), buildDiscipline('cycling'), buildDiscipline('swimming')],
    })).toBeNull();

    const snapshotWithoutActivitySummaries = buildDiscipline('running');
    snapshotWithoutActivitySummaries.suggestedEvents = [{
      eventId: 'old-event', startDayMs: Date.UTC(2026, 3, 1), label: 'New event',
    }];
    expect(resolveDashboardTrainingBuildComparisonContext({
      dayBoundary: 'UTC',
      asOfDayMs: Date.UTC(2026, 5, 30),
      excludesMergedEvents: true,
      disciplines: [snapshotWithoutActivitySummaries, buildDiscipline('cycling')],
    })).toBeNull();

  });

  it('normalizes exactly 12 paired pool and open-water swim weeks', () => {
    const weekStarts = Array.from({ length: 12 }, (_, index) => Date.UTC(2026, 3, 6 + index * 7));

    const weeks = weekStarts.flatMap((weekStartMs, index) => ([
      {
        weekStartMs, environment: 'pool' as const, activityCount: 1, distanceMeters: 1_500,
        averagePaceSecondsPer100m: 100 + index, paceActivityCount: 1,
        swolf: index === 11 ? 42 : null, swolfLengthCount: index === 11 ? 60 : 0,
      },
      {
        weekStartMs, environment: 'open-water' as const, activityCount: 0, distanceMeters: 0,
        averagePaceSecondsPer100m: null, paceActivityCount: 0, swolf: null, swolfLengthCount: 0,
      },
    ]));

    const context = resolveDashboardTrainingSwimPerformanceContext({
      dayBoundary: 'UTC', asOfDayMs: weekStarts[11], weekCount: 12, excludesMergedEvents: true,
      swolfContext: { stroke: 'freestyle', poolLengthMeters: 25 }, weeks,
    });

    expect(context?.weeks).toHaveLength(24);
    expect(context?.swolfContext).toEqual({ stroke: 'freestyle', poolLengthMeters: 25 });
    expect(context?.weeks.at(-1)?.weekStartMs).toBe(weekStarts[11]);
  });

  it('rejects malformed swim week pairs and open-water SWOLF', () => {
    const weekStarts = Array.from({ length: 12 }, (_, index) => Date.UTC(2026, 0, 5 + index * 7));

    const buildWeeks = () => weekStarts.flatMap(weekStartMs => ([
      {
        weekStartMs, environment: 'pool', activityCount: 0, distanceMeters: 0,
        averagePaceSecondsPer100m: null, paceActivityCount: 0, swolf: null, swolfLengthCount: 0,
      },
      {
        weekStartMs, environment: 'open-water', activityCount: 0, distanceMeters: 0,
        averagePaceSecondsPer100m: null, paceActivityCount: 0, swolf: null, swolfLengthCount: 0,
      },
    ]));

    const payload = (weeks: unknown[]) => ({
      dayBoundary: 'UTC', asOfDayMs: weekStarts[11], weekCount: 12, excludesMergedEvents: true,
      swolfContext: null, weeks,
    });

    const duplicatedWeek = buildWeeks();
    duplicatedWeek[duplicatedWeek.length - 2] = { ...duplicatedWeek[0] };
    duplicatedWeek[duplicatedWeek.length - 1] = { ...duplicatedWeek[1] };
    expect(resolveDashboardTrainingSwimPerformanceContext(payload(duplicatedWeek))).toBeNull();

    const openWaterSwolf = buildWeeks();
    openWaterSwolf[1] = { ...openWaterSwolf[1], swolf: 40, swolfLengthCount: 20 };
    expect(resolveDashboardTrainingSwimPerformanceContext(payload(openWaterSwolf))).toBeNull();

    const paceWithoutSamples = buildWeeks();
    paceWithoutSamples[0] = {
      ...paceWithoutSamples[0],
      activityCount: 1,
      distanceMeters: 1_500,
      averagePaceSecondsPer100m: 100,
      paceActivityCount: 0,
    };
    expect(resolveDashboardTrainingSwimPerformanceContext(payload(paceWithoutSamples))).toBeNull();

    const swolfWithoutContext = buildWeeks();
    swolfWithoutContext[0] = {
      ...swolfWithoutContext[0],
      activityCount: 1,
      swolf: 40,
      swolfLengthCount: 20,
    };
    expect(resolveDashboardTrainingSwimPerformanceContext(payload(swolfWithoutContext))).toBeNull();
  });
});
