import { describe, expect, it } from 'vitest';
import {
  resolveTrainingDurabilityMetricPayload,
  resolveTrainingExplanationMetricPayload,
  resolveTrainingReadinessMetricPayload,
} from './training-derived-metrics.helper';
import { TRAINING_DISCIPLINES, TRAINING_SPORT_DEFINITIONS } from '@shared/training-disciplines';

const loadCoverage = { totalCount: 2, loadedCount: 1, classifiedCount: 2, unclassifiedCount: 0, ratio: 0.5 };
const sportLoad = { sport: 'running', label: 'Running', activityCount: 2, loadActivityCount: 1, trainingStressScore: 100, loadSharePercent: 100 };

const explanationSportLoads = [
  ...TRAINING_SPORT_DEFINITIONS.map(sport => sport.id === 'running'
    ? sportLoad
    : {
      sport: sport.id, label: sport.label, activityCount: 0, loadActivityCount: 0,
      trainingStressScore: null, loadSharePercent: null,
    }),
  { sport: 'other', label: 'Other', activityCount: 0, loadActivityCount: 0, trainingStressScore: null, loadSharePercent: null },
  { sport: 'unclassified', label: 'Unclassified', activityCount: 0, loadActivityCount: 0, trainingStressScore: null, loadSharePercent: null },
];

const explanationRhythms = TRAINING_DISCIPLINES.map(discipline => ({
  discipline,
  sessionCount: discipline === 'running' ? 2 : 0,
  activeDayCount: discipline === 'running' ? 2 : 0,
  activeWeekCount: discipline === 'running' ? 2 : 0,
  longestInactivityGapDays: discipline === 'running' ? 7 : 28,
  longestSessionDurationSeconds: discipline === 'running' ? 3_600 : null,
}));

const explanationMetrics = {
  parentEventCount: 2, parentLoadEventCount: 1, parentTrainingStressScore: 100, parentLoadCoverage: loadCoverage,
  childActivityCount: 2, childLoadActivityCount: 1, childTrainingStressScore: 100, childLoadCoverage: loadCoverage,
  sportLoads: explanationSportLoads,
  rhythms: explanationRhythms,
};

const explanationWindow = { periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, ...explanationMetrics };

const context = { contextKey: 'running:power', scope: 'running', outputSource: 'power', outputUnit: 'W', poolLengthMeters: null, stroke: null };

const summary = {
  context, sampleCount: 3, medianDurationSeconds: 3600, medianCoverageRatio: 0.8,
  medianDecouplingPercent: 4, medianOutputRetentionPercent: 96, medianHeartRateDriftBpm: 5,
  medianPaceRetentionPercent: null, medianSwolfChange: null,
};

const coverage = {
  candidateActivityCount: 5, evidenceActivityCount: 4, eligibleActivityCount: 3,
  missingEvidenceActivityCount: 1, excludedActivityCount: 1, eligibilityRatio: 0.6,
  exclusions: [{ reason: 'too-variable', activityCount: 1 }],
};

const durabilityMetrics = { coverage, summaries: [summary] };
const window28 = { periodDays: 28, windowStartDayMs: 1, windowEndDayMs: 2, ...durabilityMetrics };
const window7 = { periodDays: 7, windowStartDayMs: 1, windowEndDayMs: 2, ...durabilityMetrics };

const supportingEvent = {
  activityId: 'activity-1', eventId: 'event-1', label: null, startDayMs: 1, startMs: 2, contextKey: context.contextKey,
  decouplingPercent: 4, outputRetentionPercent: 96, heartRateDriftBpm: 5, paceRetentionPercent: null, swolfChange: null,
};

function durabilityPayload() {
  const makeScope = (scope: 'running' | 'cycling' | 'pool-swimming' | 'open-water-swimming') => ({
    scope,
    current: window28,
    baselineBlocks: [window28, window28, window28],
    usual: durabilityMetrics,
    weeks: Array.from({ length: 12 }, () => window7),
    recentSupportingEvents: [supportingEvent],
  });

  return {
    dayBoundary: 'UTC', asOfDayMs: 2, currentWindowDays: 28, baselineBlockCount: 3, weeklyPointCount: 12,
    excludesMergedEvents: true, excludesFutureEvents: true, evidenceSource: 'persisted-activity-stat',
    scopes: (['running', 'cycling', 'pool-swimming', 'open-water-swimming'] as const).map(makeScope),
  };
}

describe('training derived metric normalizers', () => {
  it('normalizes a contiguous 14-day readiness history and rejects malformed gaps', () => {
    const asOfDayMs = Date.UTC(2026, 6, 16);

    const points = Array.from({ length: 14 }, (_, index) => ({
      dayMs: asOfDayMs - ((13 - index) * 24 * 60 * 60 * 1000),
      score: index === 0 ? null : 64,
      label: index === 0 ? null : 'Mixed',
      confidence: index === 0 ? null : 'medium',
      availableSignalCount: index === 0 ? 0 : 4,
      baselineEvidenceCount: index === 0 ? 0 : 3,
      totalSignalCount: 4,
      form: index === 0 ? null : 4,
      rampRate: index === 0 ? null : 1,
      sleepScore: index === 0 ? null : 80,
      latestSleepAtMs: index === 0 ? null : asOfDayMs - ((13 - index) * 24 * 60 * 60 * 1000) + (6 * 60 * 60 * 1000),
      hrvRatio: index === 0 ? null : 1,
      hrvPersonalRange: index === 0 ? null : {
        tone: 'positive', reason: 'within_range', observationDayCount: 14, requiredObservationDayCount: 14,
        currentObservationDayCount: 7, requiredCurrentObservationDayCount: 3,
        baselineAverage: 50, currentAverage: 50, normalRange: { min: 50, max: 50 }, latestMs: 50,
        latestAtMs: asOfDayMs - ((13 - index) * 86400000) + 21600000,
      },
      averageHeartRateRatio: index === 0 ? null : 0.98,
      minimumHeartRateRatio: index === 0 ? null : 0.98,
      overnightHeartRateRatio: index === 0 ? null : 0.98,
    }));

    const payload = {
      formulaVersion: 5,
      evidenceVersion: 4,
      dayBoundary: 'UTC',
      asOfDayMs,
      generatedAtMs: asOfDayMs + (12 * 60 * 60 * 1000),
      historyDays: 14,
      points,
    };

    expect(resolveTrainingReadinessMetricPayload(payload)).toEqual(payload);
    expect(resolveTrainingReadinessMetricPayload({ ...payload, evidenceVersion: 3 })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({...payload, evidenceVersion: undefined})).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 4 ? { ...point, dayMs: point.dayMs + 1 } : point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({ ...payload, asOfDayMs: asOfDayMs + 1 })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 4 ? { ...point, label: 'Ready' } : point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 4 ? { ...point, score: 66 } : point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 4 ? { ...point, availableSignalCount: 3 } : point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map(({ baselineEvidenceCount: _baselineEvidenceCount, ...point }) => point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 4
        ? { ...point, confidence: 'high', baselineEvidenceCount: 3 }
        : point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 4 ? { ...point, latestSleepAtMs: null } : point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 4 ? {
        ...point,
        score: 65,
        confidence: 'low',
        availableSignalCount: 1,
        baselineEvidenceCount: 3,
        sleepScore: null,
        latestSleepAtMs: null,
        hrvRatio: null,
        averageHeartRateRatio: null,
        minimumHeartRateRatio: null,
        overnightHeartRateRatio: null,
      } : point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      formulaVersion: 2,
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 4
        ? { ...point, averageHeartRateRatio: 1.1 }
        : point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 0
        ? { ...point, averageHeartRateRatio: 1 }
        : point),
    })).toBeNull();
    expect(resolveTrainingReadinessMetricPayload({
      ...payload,
      points: points.map((point, index) => index === 4
        ? { ...point, latestSleepAtMs: point.dayMs + (24 * 60 * 60 * 1000) }
        : point),
    })).toBeNull();
  });

  it('normalizes a complete training explanation payload', () => {
    const payload = {
      dayBoundary: 'UTC', asOfDayMs: 2, currentWindowDays: 28, baselineBlockCount: 3,
      excludesMergedEvents: true, excludesMissingDates: true, excludesFutureEvents: true,
      current: explanationWindow,
      baselineBlocks: [explanationWindow, explanationWindow, explanationWindow],
      baselineMedian: explanationMetrics,
      topContributors: [{
        eventId: 'event-1', label: 'Long run', startDayMs: 1, trainingStressScore: 80,
        loadSharePercent: 80, childComposition: [sportLoad],
      }],
    };

    expect(resolveTrainingExplanationMetricPayload(payload)).toEqual(payload);
  });

  it('rejects incomplete explanation payloads', () => {
    expect(resolveTrainingExplanationMetricPayload({
      dayBoundary: 'UTC', asOfDayMs: 2, currentWindowDays: 28, baselineBlockCount: 3,
      excludesMergedEvents: true, excludesMissingDates: true, excludesFutureEvents: true,
      current: explanationWindow, baselineBlocks: [explanationWindow], baselineMedian: explanationMetrics, topContributors: [],
    })).toBeNull();
    expect(resolveTrainingExplanationMetricPayload({
      dayBoundary: 'UTC', asOfDayMs: 2, currentWindowDays: 28, baselineBlockCount: 3,
      excludesMergedEvents: true, excludesMissingDates: true, excludesFutureEvents: true,
      current: { ...explanationWindow, rhythms: explanationRhythms.slice(0, -1) },
      baselineBlocks: [explanationWindow, explanationWindow, explanationWindow],
      baselineMedian: explanationMetrics,
      topContributors: [],
    })).toBeNull();
  });

  it('normalizes four durability scopes with 28-day, usual, and weekly evidence', () => {
    const payload = durabilityPayload();
    expect(resolveTrainingDurabilityMetricPayload(payload)).toEqual(payload);
  });

  it('retains a valid Cycling scope when candidates have evidence but no eligible summary', () => {
    const payload = durabilityPayload();

    const excludedCoverage = {
      candidateActivityCount: 2,
      evidenceActivityCount: 2,
      eligibleActivityCount: 0,
      missingEvidenceActivityCount: 0,
      excludedActivityCount: 2,
      eligibilityRatio: 0,
      exclusions: [{ reason: 'missing-output', activityCount: 2 }],
    };

    const excludedWindow28 = {
      periodDays: 28,
      windowStartDayMs: 1,
      windowEndDayMs: 2,
      coverage: excludedCoverage,
      summaries: [],
    };

    const excludedWindow7 = { ...excludedWindow28, periodDays: 7 };
    payload.scopes[1] = {
      scope: 'cycling',
      current: excludedWindow28,
      baselineBlocks: [excludedWindow28, excludedWindow28, excludedWindow28],
      usual: { coverage: excludedCoverage, summaries: [] },
      weeks: Array.from({ length: 12 }, () => excludedWindow7),
      recentSupportingEvents: [],
    };

    expect(resolveTrainingDurabilityMetricPayload(payload)?.scopes[1]).toEqual(payload.scopes[1]);
  });

  it('rejects impossible durability coverage arithmetic and context totals', () => {
    const invalidRatio = durabilityPayload();
    invalidRatio.scopes[0].current = {
      ...invalidRatio.scopes[0].current,
      coverage: { ...coverage, eligibilityRatio: 0.75 },
    };
    expect(resolveTrainingDurabilityMetricPayload(invalidRatio)).toBeNull();

    const invalidEvidenceCount = durabilityPayload();
    invalidEvidenceCount.scopes[0].current = {
      ...invalidEvidenceCount.scopes[0].current,
      coverage: { ...coverage, evidenceActivityCount: 5 },
    };
    expect(resolveTrainingDurabilityMetricPayload(invalidEvidenceCount)).toBeNull();

    const invalidSummaryCount = durabilityPayload();
    invalidSummaryCount.scopes[0].current = {
      ...invalidSummaryCount.scopes[0].current,
      summaries: [{ ...summary, sampleCount: 2 }],
    };
    expect(resolveTrainingDurabilityMetricPayload(invalidSummaryCount)).toBeNull();
  });

  it('rejects durability payloads missing a scope or weekly point', () => {
    expect(resolveTrainingDurabilityMetricPayload({
      dayBoundary: 'UTC', asOfDayMs: 2, currentWindowDays: 28, baselineBlockCount: 3, weeklyPointCount: 12,
      excludesMergedEvents: true, excludesFutureEvents: true, evidenceSource: 'persisted-activity-stat', scopes: [],
    })).toBeNull();
  });

  it('rejects supporting workouts without an exact start timestamp', () => {
    const payload = durabilityPayload();

    const legacySupportingEvent = Object.fromEntries(
      Object.entries(payload.scopes[0].recentSupportingEvents[0])
        .filter(([key]) => key !== 'startMs'),
    );

    const legacyPayload = {
      ...payload,
      scopes: payload.scopes.map((scope, index) => index === 0
        ? { ...scope, recentSupportingEvents: [legacySupportingEvent] }
        : scope),
    };

    expect(resolveTrainingDurabilityMetricPayload(legacyPayload)).toBeNull();
  });
});
