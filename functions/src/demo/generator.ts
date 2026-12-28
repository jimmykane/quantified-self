import { createHash } from 'node:crypto';
import { defaultDemoConfig, type DemoConfig } from '../../../shared/admin-demo';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import { HEALTH_METRIC_CATALOG, HEALTH_METRIC_IDS as M, type HealthMetricId } from '../../../shared/health';
import type { CreateManualHealthMeasurementRequest } from '../../../shared/manual-health';
import type { SleepMapperResult, SleepStage, SleepStageDurationsSeconds } from '../../../shared/sleep';
import { parseMutateTrainingScheduleRequestV1 } from '../../../shared/training-plans';
import type { HealthSourceRecordInput } from '../health/validation';
import { parkRoute, recording, type Session } from './originals';

export const DAY = 86_400_000;
export const PROFILE = 'partner-112';
export const VERSION = 1;
export const dateKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

function sleep(day: number, account: string, fatigue: number, variation: number, isNap = false): SleepMapperResult {
  const sleepDate = dateKey(day);
  const sourceSessionKey = 'demo-' + sleepDate + (isNap ? '-nap' : '-night');
  const endTimeMs = day + (isNap ? 870 : 400 + variation) * 60000;
  const minutes = isNap ? 25 : 443 + variation - 10 * fatigue;
  const cycles = isNap ? 1 : 5;
  const awake = isNap ? 0 : 15;
  const startTimeMs = endTimeMs - (minutes + awake) * 60000;
  let time = startTimeMs;
  const stages: SleepMapperResult['session']['stages'] = [];
  const stageDurationsSeconds: SleepStageDurationsSeconds = {};

  function stage(kind: SleepStage, seconds: number) {
    if (!seconds) return;
    stages.push({ stage: kind, startTimeMs: time, endTimeMs: time + seconds * 1000 });
    stageDurationsSeconds[kind] = (stageDurationsSeconds[kind] ?? 0) + seconds;
    time += seconds * 1000;
  }

  for (let i = 0; i < cycles; i++) {
    const deep = isNap ? 0 : (26 - i * 5) * 60;
    const rem = isNap ? 0 : (10 + i * 5) * 60;
    stage('light', minutes * 60 / cycles - deep - rem);
    stage('deep', deep);
    stage('rem', rem);
    stage('awake', awake * 60 / cycles);
  }

  const session: SleepMapperResult['session'] = {
    source: { provider: 'GarminAPI', providerUserId: account, sourceSessionKey },
    sleepDate, startTimeMs, endTimeMs, timezoneOffsetSeconds: 0, isNap, stages, stageDurationsSeconds,
    durationSeconds: minutes * 60, inBedDurationSeconds: (minutes + awake) * 60,
  };

  if (!isNap) {
    session.score = { value: 84 + Math.round(variation / 5) - 5 * fatigue };
    session.vitals = {
      averageHeartRateBpm: 52 + fatigue, minimumHeartRateBpm: 43 + fatigue,
      restingHeartRateBpm: 49 + fatigue, overnightHrvMs: 65 + Math.round(variation / 3) - fatigue * 4,
    };

    if (variation % 4) {
      session.vitals.maxSpo2Percent = 99;
      session.vitals.averageRespirationBrpm = 14 + fatigue / 2;
    }
  }

  return { sourceSessionKey, session };
}

function daily(day: number, account: string, session: Session | undefined, fatigue: number, variation: number): HealthSourceRecordInput {
  const calendarDate = dateKey(day);
  const minutes = session?.minutes ?? 0;

  const observations: [HealthMetricId, number, string][] = [
    [M.Steps, 5100 + variation * 41 + (session?.cycling ? 0 : minutes * 165), 'total'],
    [M.ActiveEnergy, 220 + minutes * (session?.hard ? 12 : 9), 'total'],
    [M.RestingHeartRate, 49 + fatigue, 'average'],
    [M.StressLevel, 26 + fatigue * 4 + Math.round(variation / 5), 'average'],
  ];

  const offsetMs = Array.from({ length: 48 }, (_, index) => index * 1800000);

  const pulse = offsetMs.map((offset, index) => session && day + offset >= session.start
    && day + offset < session.start + minutes * 60000 ? (session.hard ? 156 : 137)
    : (index < 13 || index > 45 ? 52 : 70) + fatigue + Math.round(4 * Math.sin(index + variation)));

  return {
    provider: 'GarminAPI', providerAccountId: account, sourceRecordType: 'daily-summary', sourceRecordKey: calendarDate,
    receivedAtMs: day + DAY, kind: 'daily_summary', calendarDate, startTimeMs: day, endTimeMs: day + DAY,
    timezoneOffsetSeconds: 0, revision: { order: 1, token: 'demo-v1-' + calendarDate },
    coverage: { status: 'complete' },
    metrics: observations.map(([metricId, value, aggregation]) => {
      const unit = HEALTH_METRIC_CATALOG[metricId].canonicalUnit;

      return { kind: 'value', metricId, aggregation, valueType: 'number', semanticVariant: 'provider_daily_summary',
        origin: 'provider_summary', recordingMethod: 'provider_calculated', quality: { status: 'valid' },
        normalizationStatus: 'canonical', native: { metric: metricId, value, unit }, canonical: { value, unit } };
    }),
    sampleSeries: [{ seriesKey: 'heart-rate', metricId: M.HeartRate, valueType: 'number', aggregation: 'sample',
      semanticVariant: 'device_sample', origin: 'recorded', recordingMethod: 'device', normalizationStatus: 'canonical',
      nativeMetric: 'heartRate', nativeUnit: 'bpm', canonicalUnit: HEALTH_METRIC_CATALOG[M.HeartRate].canonicalUnit,
      offsetMs, nativeValues: pulse, canonicalValues: pulse, coverage: { status: 'complete' } }],
  };
}

function schedule(anchor: number, profile: DemoConfig['profile']) {
  const planId = 'demo-base';

  return [0, 1, 3, 5, 7, 9, 11, 14].map((offset, revision) => {
    const cycling = profile === 'cyclist' || profile === 'multisport' && revision % 2 === 0;

    return parseMutateTrainingScheduleRequestV1({
      mutationId: 'demo-v1-' + offset,
      expectedRevisions: [{ scope: 'state', id: 'current', revision }, ...(revision ? [{ scope: 'plan', id: planId, revision }] : [])],
      operation: offset === 0 ? { kind: 'create-plan', planId, name: 'Demo · Aerobic foundation', activate: true,
        startLocalDate: dateKey(anchor), endLocalDate: dateKey(anchor + DAY * 14) }
        : { kind: 'create-workout', workoutId: 'demo-day-' + offset, localDate: dateKey(anchor + offset * DAY), planId,
          title: cycling ? 'Endurance ride' : 'Easy run', confirmPlanRangeExtension: false,
          structure: { version: 1, sport: cycling ? ActivityTypes.Cycling : ActivityTypes.Running,
            nodes: [600, cycling ? 2400 : 1500, 300].map((seconds, i) => ({
              id: 'step-' + i, kind: 'step', purpose: ['warmup', 'work', 'cooldown'][i],
              ending: { kind: 'time', seconds }, targets: [],
            })) } },
    });
  });
}

/** Anchor is the first unrecorded UTC day. Each observation has its own stable random input. */
export function athlete(uid: string, seed: string, anchor: number, config = defaultDemoConfig, through = anchor) {
  const days = config.history + (through - anchor) / DAY;

  if (!Number.isInteger(days) || days < config.history || days > 365) throw new Error('Reset to start a new season.');
  const account = 'demo-' + digest(uid + '/' + seed).slice(0, 20);
  const events: ReturnType<typeof recording>[] = [];
  const nights: SleepMapperResult[] = [];
  const health: HealthSourceRecordInput[] = [];
  const measurements: CreateManualHealthMeasurementRequest[] = [];
  let fatigue = 0;

  for (let index = 0; index < days; index++) {
    const day = anchor + (index - config.history) * DAY;
    const week = Math.floor(index / 7);
    const weekday = index % 7;
    const recovery = week % 4 === 3;
    const variation = parseInt(digest(seed + '/' + dateKey(day)).slice(0, 6), 16) % 51 - 25;

    if (![5, 24, 47, 62, 79, 102].includes(index)) nights.push(sleep(day, account, fatigue, variation));

    if (index % 21 === 6) nights.push(sleep(day, account, fatigue, variation, true));
    let session: Session | undefined;

    if (![0, 4].includes(weekday) && !(recovery && weekday === 2)) {
      const cycling = config.profile === 'cyclist' || config.profile === 'multisport' && [3, 6].includes(weekday);
      const hard = !recovery && [1, 3].includes(weekday);
      const minutes = (weekday === 6 ? 75 : 38) + (recovery ? -10 : (week % 4) * 6) + Math.round(variation / 5);
      session = { start: day + (weekday === 6 ? 9 : 17) * 3600000, cycling, minutes, hard,
        indoor: cycling && weekday === 3, phase: variation };

      if (config.activities) events.push(recording(session, !cycling && weekday === 5 && week % 2 === 0));
    }

    health.push(daily(day, account, config.activities ? session : undefined, fatigue, variation));
    fatigue = session?.hard ? 3 : Math.max(0, fatigue - 1);

    if (weekday === 1 || (weekday === 5 && week % 2 === 0)) {
      const key = digest(account + '/manual/' + day);
      const clientMutationId = `${key.slice(0, 8)}-${key.slice(8, 12)}-4${key.slice(13, 16)}-8${key.slice(17, 20)}-${key.slice(20, 32)}`;

      const fields = weekday === 1 ? { metricId: M.BodyWeight, canonicalValue: 72 + variation / 50 }
        : week % 6 === 0 ? { metricId: M.BloodPressureSystolic, canonicalValue: 116, diastolicValue: 74, pulseValue: 56 }
        : week % 6 === 2 ? { metricId: M.BodyFat, canonicalValue: 17 + variation / 100 }
        : { metricId: M.Vo2Max, canonicalValue: 50 + Math.floor(week / 6), vo2Context: config.profile === 'cyclist' ? 'cycling' as const : 'running' as const, vo2Method: 'field_test' as const };

      measurements.push({ mode: 'create', clientMutationId, observedAtMs: day + 8 * 3600000, timezoneOffsetSeconds: 0, ...fields });
    }
  }

  const routeOffset = seed === 'alex-v1' ? 0 : parseInt(digest(seed).slice(0, 6), 16);

  return { events, nights: config.recovery ? nights : [], health: config.recovery ? health : [],
    measurements: config.recovery ? measurements : [], plan: config.plans ? schedule(anchor, config.profile) : [],
    routes: config.routes ? Array.from({ length: 4 }, (_, i) => parkRoute(i, anchor - (i + 1) * DAY - routeOffset)) : [] };
}

export type Athlete = ReturnType<typeof athlete>;
