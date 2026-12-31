import { dayWorkoutPowerReferenceUsed } from './day-workout-target-context';
import { z } from 'zod';
import type { DailyWorkoutFailureReason, DailyWorkoutSuggestionResult } from '../../../shared/daily-workout-suggestion';
import { HttpsError } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import { type DailyWorkoutSuggestionStatus } from '../../../shared/daily-workout-suggestion';
import { normalizeTrainingLocalDate } from '../../../shared/training-plans';
import { dayWorkoutDateOffset, dayWorkoutLocalDate, parseGenerateDayWorkoutRequest, type DayWorkoutControls, type GenerateDayWorkoutRequest } from '../../../shared/day-workout';
import { enforceAppCheck, hasProAccess } from '../utils';
import { assertAssistantLegalAccess } from './access';
import { createDailyWorkoutSuggestionStore, readDailyWorkoutHistoryImportActive, type DailyWorkoutSuggestionStore } from './daily-workout-suggestion-store';
import { dayWorkoutDependencies, runGenerateDayWorkout, generateDayWorkoutSuggestion, generateValidatedDayWorkout, retryDayWorkoutModelError } from './day-workout-callable';
import { DayWorkoutModelError } from './day-workout-diagnostics';
import { DayWorkoutSuggestionValidationError } from './day-workout-validation';
import { dayWorkoutProviderContext } from './day-workout-provider-context';
import { DAY_WORKOUT_CONTEXT_MAX_CHARACTERS, DayWorkoutTrainingNotReadyError, type DayWorkoutContext } from './day-workout-context';
import { collectDailyWorkoutSuggestionContext } from './daily-workout-suggestion-context';
import { createAssistantMcpSession, type AssistantMcpSession } from './mcp-session';
import { readDailyWorkoutPlanContext } from './daily-workout-context';
import { ASSISTANT_MODEL_NAME } from './model';

type RecordValue = Record<string, unknown>;

const record = (v: unknown): RecordValue => v && typeof v === 'object' && !Array.isArray(v) ? v as RecordValue : {};

/** Recent completed sleep establishes an expectation, not a provider-sync promise. Missing reads remain unknown. */
export function dailyWorkoutSuggestionAwaitsSleep(controls: DayWorkoutControls, context: DayWorkoutContext, now: Date): boolean {
  if (controls.sleepContext === false) return false;
  const report = record(record(context.evidence.daily).dailyReport), sleep = record(report.sleep);

  if (sleep.status === 'no_completed_session' && sleep.latestSession === null) return false;
  const end = record(sleep.latestSession).endTimeMs;

  if (sleep.status !== 'available' || typeof end !== 'number' || !Number.isFinite(end) || end > now.getTime()
    || !Number.isFinite(new Date(end).getTime())) return true;
  const endedOn = dayWorkoutLocalDate(new Date(end), controls.timeZone);

  if (endedOn < dayWorkoutDateOffset(controls.localDate, -7)) return false;

  if (endedOn !== controls.localDate) return true;
  const driver = record(record(record(report.readiness).drivers).sleep);

  return driver.status !== 'available' || driver.latestSleepAtMs !== end;
}

export function dailyWorkoutSuggestionSkip(context: DayWorkoutContext): DailyWorkoutSuggestionStatus['state'] | null {
  const daily = record(context.evidence.daily), activities = record(daily.activitiesToday), planned = record(daily.plannedWorkouts);

  if (activities.scanComplete !== true || planned.scanComplete !== true || planned.completionChecked !== true
    || !Array.isArray(activities.activities) || !Array.isArray(planned.workouts)) throw new Error('Today could not be checked completely.');

  if (context.plannedRestDay || record(planned.restDayContext).status === 'rest') return 'rest-day';

  if (record(planned.restDayContext).status !== 'none') throw new Error('Rest-day context is unavailable.');

  if (activities.activities.length) return 'completed';

  if (planned.workouts.some(item => record(item).lifecycle === 'planned')) return 'planned';

  return null;
}

type DayCoverage = 'planned' | 'completed' | 'rest-day' | null;

/** Reads only today's activity summaries and the existing revision-bound schedule/rest projection. */
export async function collectDailyWorkoutSuggestionCoverage(controls: DayWorkoutControls,
  session: Pick<AssistantMcpSession, 'callTool'>): Promise<DayCoverage> {
  const activities = (await session.callTool('query_activities', { relativePeriod: 'today', timeZone: controls.timeZone, limit: 1 })).structuredContent;

  if (!Array.isArray(activities.activities)) throw Error('Today’s activities are unavailable.');

  // Positive existence is sufficient; a partial empty page cannot establish absence.
  if (activities.activities.length) return 'completed';

  if (activities.scanComplete !== true) throw Error('Today’s activities are incomplete.');

  const planned = await readDailyWorkoutPlanContext(controls.localDate, true, async (name, args) => {
    // Phase details cannot affect day coverage. Rest intent still uses the shared validated read.
    if (name === 'get_training_plan_phases') return {};

    return (await session.callTool(name, args)).structuredContent;
  });

  if (planned.restDayContext?.status === 'rest') return 'rest-day';

  if (planned.workouts.some(workout => workout.lifecycle === 'planned')) return 'planned';

  if (!planned.scanComplete || !planned.completionChecked || planned.restDayContext?.status !== 'none') {
    throw Error('Today’s schedule is incomplete.');
  }

  return null;
}

async function readDailyWorkoutSuggestionCoverage(uid: string, controls: DayWorkoutControls): Promise<DayCoverage> {
  const session = await createAssistantMcpSession(uid, 'https://quantified-self.io', undefined, 'coordinate_free', false, true);

  try { return await collectDailyWorkoutSuggestionCoverage(controls, session); }
  catch { throw new HttpsError('unavailable', 'Today’s schedule and recorded workouts could not be checked. Try again.'); }
  finally { await session.close(); }
}

export interface DailyWorkoutSuggestionDependencies {
  store: DailyWorkoutSuggestionStore;
  now(): Date;
  legal: typeof assertAssistantLegalAccess;
  pro(uid: string): Promise<boolean>;
  prepareContext: typeof collectDailyWorkoutSuggestionContext;
  coverage(uid: string, controls: DayWorkoutControls): Promise<DayCoverage>;
  importActive(uid: string): Promise<boolean>;
  generate: typeof generateDayWorkoutSuggestion;
  regenerate: typeof runGenerateDayWorkout;
  log(fields: RecordValue): void;
}

const defaults: DailyWorkoutSuggestionDependencies = {
  store: createDailyWorkoutSuggestionStore(), regenerate: runGenerateDayWorkout, now: () => new Date(), legal: assertAssistantLegalAccess,
  pro: hasProAccess,
  importActive: readDailyWorkoutHistoryImportActive, prepareContext: collectDailyWorkoutSuggestionContext, coverage: readDailyWorkoutSuggestionCoverage, generate: generateDayWorkoutSuggestion,
  log: fields => logger.info('[DailyWorkoutSuggestion]', fields),
};

const coveredStates = ['planned', 'completed', 'rest-day'];

function logAccessRejection(dependencies: DailyWorkoutSuggestionDependencies, check: 'legal' | 'pro',
  reason: 'legal_consent_required' | 'pro_required' | 'check_failed'): void {
  try { dependencies.log({ outcome: 'access_rejected', accessCheck: check, accessReason: reason }); }
  catch { /* Diagnostics must preserve the original access decision. */ }
}

async function requireProAccess(uid: string, dependencies: DailyWorkoutSuggestionDependencies): Promise<void> {
  let allowed: boolean;

  try { allowed = await dependencies.pro(uid); }
  catch (error) { logAccessRejection(dependencies, 'pro', 'check_failed'); throw error; }

  if (!allowed) {
    logAccessRejection(dependencies, 'pro', 'pro_required');
    throw new HttpsError('permission-denied', 'Daily suggestions require Pro.');
  }
}

async function currentDailyWorkoutSuggestionStatus(uid: string, dependencies: DailyWorkoutSuggestionDependencies) {
  const initial = await dependencies.store.read(uid);

  if (!initial.preferences || !['waiting', 'waiting-sleep', 'waiting-import', 'waiting-training', 'ready', 'failed', ...coveredStates].includes(initial.status.state)) return initial;
  const coverage = await dependencies.coverage(uid, initial.preferences.controls);
  // Dismissal, disablement, deletion or a day/zone change during the read must supersede its result.
  const latest = await dependencies.store.read(uid);

  if (!latest.preferences) return latest;

  if (latest.preferences.controls.localDate !== initial.preferences.controls.localDate
    || latest.preferences.controls.timeZone !== initial.preferences.controls.timeZone) {
    throw new HttpsError('aborted', 'The day changed. Check today again.');
  }

  if (['dismissed', 'preparing', 'off'].includes(latest.status.state)) return latest;

  if (coverage) return { ...latest, status: { localDate: latest.status.localDate, state: coverage } };

  // A skipped day spent no model allowance. Removed workouts/rest intent can make it eligible again.
  return coveredStates.includes(latest.status.state)
    ? { ...latest, status: { localDate: latest.status.localDate, state: 'waiting' as const } } : latest;
}

export async function runDailyWorkoutSuggestion(value: unknown, context: { auth?: { uid: string } | null; app?: unknown },
  dependencies: DailyWorkoutSuggestionDependencies = defaults): Promise<DailyWorkoutSuggestionStatus> {
  if (!context.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in to use daily suggestions.');
  enforceAppCheck(context);
  const input = record(value);
  const datedAction = input.action === 'dismiss' || input.action === 'use-available-data';
  const regenerating = input.action === 'regenerate';
  const keys = regenerating ? ['mode', 'action', 'expectedRequestId', 'request'] : datedAction ? ['mode', 'action', 'localDate', 'resultVersion'] : ['mode', 'action', 'resultVersion'];

  const project = (status: DailyWorkoutSuggestionStatus): DailyWorkoutSuggestionStatus => status.result?.kind === 'event-advice' && input.resultVersion !== 2
    ? { localDate: status.localDate, state: 'failed' } : status;

  if (Object.keys(input).some(key => !keys.includes(key)) || input.mode !== 'daily-suggestion'
    || (input.resultVersion !== undefined && input.resultVersion !== 2)
    || typeof input.action !== 'string' || !['status', 'prepare', 'dismiss', 'use-available-data', 'regenerate'].includes(input.action)) throw new HttpsError('invalid-argument', 'Choose a daily action.');
  const uid = context.auth.uid;

  try { await dependencies.legal(uid); }
  catch (error) {
    logAccessRejection(dependencies, 'legal', error instanceof HttpsError && error.code === 'permission-denied'
      ? 'legal_consent_required' : 'check_failed');
    throw error;
  }

  await requireProAccess(uid, dependencies);
  let expectedDate: string | undefined;

  if (datedAction) {
    try { expectedDate = normalizeTrainingLocalDate(input.localDate); }
    catch { throw new HttpsError('invalid-argument', 'Choose the displayed day.'); }
  }

  if (input.action === 'dismiss') return dependencies.store.dismiss(uid, expectedDate!);
  const { preferences, status, deliveryPreferences } = await currentDailyWorkoutSuggestionStatus(uid, dependencies);

  if (expectedDate && preferences && expectedDate !== preferences.controls.localDate) {
    throw new HttpsError('aborted', 'The day changed. Review today before generating.');
  }

  if (regenerating) {
    let request: GenerateDayWorkoutRequest;

    try {
      request = parseGenerateDayWorkoutRequest(input.request, dependencies.now());

      if (request.replaceWorkout || request.requestId.startsWith('daily-suggestion:')
        || typeof input.expectedRequestId !== 'string' || !/^[a-zA-Z0-9:_-]{8,100}$/.test(input.expectedRequestId)) throw Error();
    } catch { throw new HttpsError('invalid-argument', 'Choose valid regeneration options.'); }

    if (!preferences || status.state !== 'ready' || !status.result || status.result.kind === 'event-advice'
      || ![input.expectedRequestId, request.requestId].includes(status.result.requestId)
      || request.controls.localDate !== preferences.controls.localDate || request.controls.timeZone !== preferences.controls.timeZone
      || request.controls.destinationPlanId !== null || !request.controls.trainingContext || request.controls.activityContext === false) {
      throw new HttpsError('aborted', 'Today’s suggestion changed. Review it again.');
    }

    // Uses the existing idempotent manual generator and ordinary Assistant quota, never the daily allowance.
    const result = await dependencies.regenerate(request, context, { ...dayWorkoutDependencies,
      context: async (owner, generatedRequest, now) => {
        const evidence = await dayWorkoutDependencies.context(owner, generatedRequest, now);

        const providers = deliveryPreferences?.enabled && deliveryPreferences.providers.length
          ? dayWorkoutProviderContext(generatedRequest.controls, deliveryPreferences.providers, evidence.references) : null;

        if (providers) {
          const combined = { ...evidence.evidence, deliveryProviders: providers.evidence };

          if (JSON.stringify(combined).length <= DAY_WORKOUT_CONTEXT_MAX_CHARACTERS) {
            evidence.evidence = combined;
            evidence.usedContext.push('Saved daily delivery formats; sending still requires approval.');
          } else evidence.missingContext.push('Provider formats exceeded the context limit. Review sync before sending.');
        }

        return evidence;
      },
    });

    await dependencies.store.replace(uid, preferences, input.expectedRequestId as string, request.controls, result);

    return (await currentDailyWorkoutSuggestionStatus(uid, dependencies)).status;
  }

  if (input.action === 'status' || !preferences || !['waiting', 'waiting-sleep', 'waiting-import', 'waiting-training'].includes(status.state)) return project(status);
  const now = dependencies.now();
  const useAvailable = input.action === 'use-available-data';

  // The explicit fallback requires a previously deferred suggestion for this local date.
  if (useAvailable && !['waiting-sleep', 'waiting-import', 'waiting-training'].includes(status.state)) return project(status);
  const token = await dependencies.store.begin(uid, preferences);

  if (!token) return project((await currentDailyWorkoutSuggestionStatus(uid, dependencies)).status);
  const date = preferences.controls.localDate;

  const assertActive = async () => {
    await dependencies.store.assertActive(uid, date, token);
    await requireProAccess(uid, dependencies);
  };

  let attempts = 0, meteredAttempts = 0, inputTokens = 0, outputTokens = 0, thoughtsTokens = 0;
  let outcome: DailyWorkoutSuggestionStatus['state'] = 'failed';
  let stage: 'context' | 'generation' | 'saving' | 'status' = 'context';
  let failureReason: DailyWorkoutFailureReason | undefined;

  try {
    // An explicit fallback may proceed on an unavailable import read, with uncertainty disclosed below.
    const importing = useAvailable ? await dependencies.importActive(uid).catch(() => true) : await dependencies.importActive(uid);

    if (!useAvailable && importing) {
      outcome = 'waiting-import';
      await dependencies.store.finish(uid, date, token, outcome);

      return { localDate: date, state: outcome };
    }

    const { controls, evidence } = await dependencies.prepareContext(uid, preferences, now, useAvailable);
    const request: GenerateDayWorkoutRequest = { requestId: `daily-suggestion:${date}`, controls };
    const observedAt = dependencies.now();
    await assertActive();
    const skip = dailyWorkoutSuggestionSkip(evidence);

    if (skip) {
      outcome = skip;
      await dependencies.store.finish(uid, date, token, skip);

      return { localDate: date, state: skip };
    }

    if (evidence.trainingMetricsReady === false && !useAvailable) {
      outcome = 'waiting-training';
      await dependencies.store.finish(uid, date, token, outcome);

      return { localDate: date, state: outcome };
    }

    if (evidence.trainingMetricsReady === false) {
      evidence.missingContext.push('Training metrics are still preparing or could not be checked. You explicitly chose to use available data; missing Training evidence is unknown, not zero.');
    }

    const awaitingSleep = dailyWorkoutSuggestionAwaitsSleep(controls, evidence, observedAt);

    if (awaitingSleep && !useAvailable) {
      outcome = 'waiting-sleep';
      await dependencies.store.finish(uid, date, token, outcome);

      return { localDate: date, state: outcome };
    }

    if (useAvailable && (status.state === 'waiting-import' || importing)) {
      evidence.missingContext.push('History may still be importing. You explicitly chose to generate using available data; incomplete history is unknown, not zero.');
    }

    if (awaitingSleep) {
      evidence.missingContext.push('Today’s completed sleep is not included. Treat older sleep and sleep-dependent readiness as dated history, not today’s recovery. You explicitly chose to use available data.');
    }

    const adviceOnly = !!evidence.eventGoals?.length;

    if (adviceOnly && input.resultVersion !== 2) {
      await dependencies.store.finish(uid, date, token, 'failed');

      return { localDate: date, state: 'failed' };
    }

    let providerContext = !adviceOnly && deliveryPreferences?.enabled && deliveryPreferences.providers.length
      ? dayWorkoutProviderContext(controls, deliveryPreferences.providers, evidence.references) : null;

    if (providerContext) {
      const combined = { ...evidence.evidence, deliveryProviders: providerContext.evidence };

      if (JSON.stringify(combined).length <= DAY_WORKOUT_CONTEXT_MAX_CHARACTERS) {
        evidence.evidence = combined;
        evidence.usedContext.push(`Local workout formats for ${providerContext.evidence.providers.map(provider => provider.label).join(', ')}; sending is checked separately.`);
      } else {
        providerContext = null;
        evidence.missingContext.push('Local provider formats were omitted to preserve the existing recovery and training context within its size limit. Review sync before sending.');
      }
    }
    // Separate daily allowance. Never reserve/finalize Assistant quota.

    if (!await dependencies.store.charge(uid, date, token, useAvailable, ...(evidence.goalsRevision === undefined ? [] : [evidence.goalsRevision]))) {
      outcome = 'waiting-import';

      return { localDate: date, state: outcome };
    }

    const generate: typeof dependencies.generate = async (request, evidence, correction) => {
      attempts++;

      return dependencies.generate(request, evidence, correction, usage => {
        if (usage.available) meteredAttempts++; inputTokens += usage.inputTokens; outputTokens += usage.outputTokens; thoughtsTokens += usage.thoughtsTokens;
      });
    };

    let result: DailyWorkoutSuggestionResult;
    stage = 'generation';

    if (adviceOnly) {
      const schema = z.strictObject({ kind: z.literal('event-advice'), rationale: z.string().trim().min(1).max(3000) });
      let output: unknown;

      try { output = await generate(request, { ...evidence, adviceOnly: true }); }
      catch (error) {
        if (!await retryDayWorkoutModelError(error, 0, assertActive)) throw error;
        output = await generate(request, { ...evidence, adviceOnly: true });
      }

      const advice = schema.parse(output);
      await assertActive();
      result = { version: 1, ...advice, events: evidence.eventGoals!, requestId: request.requestId,
        observedAt: observedAt.toISOString(), draft: null, previousLoads: [], usedContext: evidence.usedContext, missingContext: evidence.missingContext };
    } else {
      const suggestion = await generateValidatedDayWorkout(request, evidence, generate, assertActive, providerContext?.correction);

      if (providerContext) evidence.missingContext.push(...providerContext.limitations(suggestion));
      await assertActive();
      const powerReference = dayWorkoutPowerReferenceUsed(suggestion, evidence.powerReference);
      result = { requestId: request.requestId, observedAt: observedAt.toISOString(), ...suggestion,
        usedContext: evidence.usedContext, missingContext: evidence.missingContext,
        ...(powerReference ? { powerReference } : {}) };
    }

    stage = 'saving';
    await dependencies.store.finish(uid, date, token, 'ready', controls, result);
    outcome = 'ready';
    stage = 'status';

    return project((await currentDailyWorkoutSuggestionStatus(uid, dependencies)).status);
  } catch (error) {
    if (stage === 'context' && !useAvailable && error instanceof DayWorkoutTrainingNotReadyError) {
      outcome = 'waiting-training';
      await dependencies.store.finish(uid, date, token, outcome);

      return { localDate: date, state: outcome };
    }

    failureReason = stage === 'generation' && error instanceof DayWorkoutModelError ? 'temporary-service'
      : stage === 'generation' && (error instanceof DayWorkoutSuggestionValidationError || error instanceof z.ZodError
        || error instanceof HttpsError && error.code === 'failed-precondition') ? 'invalid-output' : 'unknown';

    const finished = await dependencies.store.finish(uid, date, token, 'failed', undefined, undefined, failureReason)
      .then(() => true, () => false);

    // A confirmed charged failure is terminal today. Lost save/read responses remain an explicit status check.
    if (stage === 'generation' && failureReason !== 'unknown' && attempts > 0 && finished) {
      try { return project((await currentDailyWorkoutSuggestionStatus(uid, dependencies)).status); }
      catch { /* Keep the failed receipt; an unavailable read uses the same safe recovery error below. */ }
    }

    throw new HttpsError('unavailable', 'Today’s suggestion could not finish. Check again to retrieve it, or use the manual generator.');
  } finally {
    // Aggregate counters only. Meter at the provider response boundary, including invalid JSON/correction attempts.
    // Missing usage is explicit; do not interpret unknown provider failures as a measured zero-dollar request.
    try { dependencies.log({ outcome, attempts, meteredAttempts, unmeteredAttempts: attempts - meteredAttempts,
      ...(failureReason ? { failureReason, failureStage: stage } : {}),
      inputTokens, outputTokens, thoughtsTokens, model: ASSISTANT_MODEL_NAME,
      durationMs: Math.max(0, dependencies.now().getTime() - now.getTime()) }); } catch { /* Diagnostics are best effort. */ }
  }
}
