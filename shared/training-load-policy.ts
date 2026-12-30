import { isValidTrainingStressScoreHrCalibration, type TrainingStressScoreEvaluations, type TrainingStressScorePreference } from '@sports-alliance/sports-lib';
import { isTrainingDiscipline, resolveTrainingDisciplineFromActivityType, type TrainingSportId } from './training-disciplines';
import { canonicalTrainingLoadValue } from './training-load-source';

export const TRAINING_LOAD_METADATA_ID = 'trainingLoad';
export const TRAINING_LOAD_POLICY_VERSION = 1;

export type TrainingLoadMethod = TrainingStressScorePreference;

/** Compatible with legacy evaluations that do not identify their HR formula. */
export type TrainingLoadHrAlgorithm = 'BANISTER' | 'THRESHOLD';

export interface TrainingLoadThresholds {
  /** Independent FTP in watts; Running and Cycling have separate values. */
  functionalThresholdPower?: number;
  /** Independently measured threshold HR in bpm. */
  lactateThresholdHR?: number;
  /** Manual Training calibration, never daily Health observations. */
  restingHeartRate?: number;
  maxHeartRate?: number;
  /** Absent retains the original file-first/threshold-only formula behavior. */
  hrAlgorithm?: TrainingLoadHrAlgorithm;
  /** Independent CSS in metres/second, valid only for the Swimming family. */
  swimThresholdSpeed?: number;
  /** Independent running threshold speed in metres/second, only for Running family defaults. */
  runningThresholdSpeed?: number;
}

export interface TrainingLoadPolicy extends TrainingLoadThresholds {
  method: TrainingLoadMethod;
  included: boolean;
}

export interface AppliedTrainingLoadPolicy extends TrainingLoadPolicy {
  family: TrainingSportId | null;
  revision: number;
  effectiveAtMs: number | null;
}

export interface TrainingLoadControl {
  method?: TrainingLoadMethod;
  included?: boolean;
  override?: number;
  /** Explicitly associate a retained unmatched leg with one current activity. */
  activityId?: string;
  /** Explicitly discard an unmatched leg's controls after reviewing the new legs. */
  dismissed?: boolean;
}

export interface TrainingLoadLeg {
  activityId: string | null;
  identity: { startMs: number | null; endMs: number | null; type: string; duration: number | null; distance: number | null };
  recordedTss: number | null;
  evaluations: TrainingStressScoreEvaluations | null;
  policy: AppliedTrainingLoadPolicy;
  sourceFingerprint?: string;
  /** Absent means legacy CSS precedence and no Health-weight fallback. */
  calibration?: {
    version: 2;
    /** Frozen actual Health measurement; never a live reference for calculation. */
    weight: TrainingLoadHealthWeight;
  };
}

export type TrainingLoadHealthWeight =
  | { status: 'available'; kilograms: number; observedAtMs: number; sourceRecordId: string; sourceRevision: string }
  | { status: 'unavailable'; reason: 'missing' | 'conflicting' | 'scan-limit' }
  | { status: 'deferred' }
  | null;

export interface TrainingLoadMetadata {
  version: 1;
  revision: number;
  excluded: boolean;
  controls: Record<string, TrainingLoadControl>;
  /** Server-owned; absent on a legacy activity edited before its first source reparse. */
  legs?: Record<string, TrainingLoadLeg>;
  /** Server-frozen pre-rewrite identities for legacy controls; never modeled as calculated candidates. */
  legacyLegs?: Record<string, TrainingLoadLeg>;
  parentFingerprint?: string;
  /** Server-owned source-write coordination; source triggers wait for final candidates. */
  sourceWritePending?: boolean;
  /** Server-owned reservation; a superseded source attempt cannot finalize newer metadata. */
  sourceWriteId?: string;
  sourceFirstImport?: boolean;
  sourceWriteTimes?: Record<string, string>;
  sourceDigest?: string;
  sourceRevision?: number;
  loadRevision?: number;
  updatedAt?: unknown;
  /** Explicit workout reset releases retained unmatched identities. */
  resetUnmatched?: boolean;
}

export interface TrainingLoadActivity {
  id: string;
  type?: unknown;
  stats?: unknown;
  getStat?: (type: string) => { getValue(): unknown } | undefined | null | void;
}

export interface EffectiveTrainingLoad {
  score: number | null;
  status: 'available' | 'partial' | 'unavailable' | 'excluded';
  method: string | null;
  estimated: boolean;
  hrAlgorithm?: TrainingLoadHrAlgorithm;
  reasons: string[];
}

/** Accept only known calculated HR algorithms; never infer one for legacy/imported scores. */
function evaluationHrAlgorithm(value: unknown): TrainingLoadHrAlgorithm | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const result = value as Record<string, unknown>;

  return result.method === 'HR' && result.provenance === 'calculated' &&
    (result.hrAlgorithm === 'BANISTER' || result.hrAlgorithm === 'THRESHOLD') ? result.hrAlgorithm : undefined;
}

export const DEFAULT_TRAINING_LOAD_POLICY: Readonly<TrainingLoadPolicy> = { method: 'AUTOMATIC', included: true };

export function defaultAppliedTrainingLoadPolicy(type: unknown): AppliedTrainingLoadPolicy {
  return { ...DEFAULT_TRAINING_LOAD_POLICY, family: resolveTrainingDisciplineFromActivityType(type),
    revision: 0, effectiveAtMs: null };
}

export function validTrainingLoadOverride(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 9999;
}

export function isTrainingLoadMethod(value: unknown): value is TrainingLoadMethod {
  return value === 'AUTOMATIC' || value === 'HR' || value === 'MET' || value === 'SWIM_PACE' || value === 'RUNNING_PACE';
}

export function validSwimThresholdSpeed(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100;
}

export const TRAINING_LOAD_THRESHOLD_KEYS = ['functionalThresholdPower', 'lactateThresholdHR', 'swimThresholdSpeed', 'runningThresholdSpeed', 'restingHeartRate', 'maxHeartRate', 'hrAlgorithm'] as const;

export function validTrainingThreshold(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Explicit projection shared by editors, future-default copies and server writers. */
export function trainingLoadThresholds(policy: TrainingLoadThresholds): TrainingLoadThresholds {
  return Object.fromEntries(TRAINING_LOAD_THRESHOLD_KEYS.flatMap(key => policy[key] === undefined ? [] : [[key, policy[key]]]));
}

/** Compare calculation inputs only; method/inclusion and revision are controls, not calibration. */
export function sameTrainingLoadCalibration(left: Pick<TrainingLoadLeg, 'policy' | 'calibration'> | undefined,
  right: Pick<TrainingLoadLeg, 'policy' | 'calibration'> | undefined): boolean {
  if (!left?.policy || !right?.policy) return false;

  return JSON.stringify(canonicalTrainingLoadValue({ thresholds: trainingLoadThresholds(left.policy), calibration: left.calibration }))
    === JSON.stringify(canonicalTrainingLoadValue({ thresholds: trainingLoadThresholds(right.policy), calibration: right.calibration }));
}

/** A usable non-MET result lets new legs postpone the Health-weight fallback until MET is selected. */
function deferredTrainingLoadMetWeight(leg: TrainingLoadLeg | undefined): boolean {
  return leg?.calibration?.version === 2 && leg.calibration.weight?.status === 'deferred'
    && leg.evaluations?.automatic.provenance === 'calculated' && leg.evaluations.automatic.score !== null
    && leg.evaluations.automatic.method !== 'MET' && leg.evaluations.met.reasons.includes('missing-met-inputs');
}

export function validTrainingLoadPolicy(family: unknown, policy: TrainingLoadPolicy): boolean {
  return isTrainingDiscipline(family) && isTrainingLoadMethod(policy.method) && typeof policy.included === 'boolean'
    && (policy.method !== 'SWIM_PACE' || family === 'swimming')
    && (policy.method !== 'RUNNING_PACE' || family === 'running')
    && (policy.runningThresholdSpeed === undefined || family === 'running' && validTrainingThreshold(policy.runningThresholdSpeed))
    && (policy.swimThresholdSpeed === undefined || family === 'swimming' && validSwimThresholdSpeed(policy.swimThresholdSpeed))
    && (policy.functionalThresholdPower === undefined || (family === 'running' || family === 'cycling') && validTrainingThreshold(policy.functionalThresholdPower))
    && (policy.lactateThresholdHR === undefined || validTrainingThreshold(policy.lactateThresholdHR))
    && (policy.restingHeartRate === undefined || validTrainingThreshold(policy.restingHeartRate))
    && (policy.maxHeartRate === undefined || validTrainingThreshold(policy.maxHeartRate))
    && (policy.hrAlgorithm === undefined || policy.hrAlgorithm === 'BANISTER' || policy.hrAlgorithm === 'THRESHOLD')
    && ([policy.restingHeartRate, policy.lactateThresholdHR, policy.maxHeartRate].some(value => value === undefined)
      || isValidTrainingStressScoreHrCalibration(policy));
}

export function recordedTrainingStressScore(source: { stats?: unknown; getStat?: TrainingLoadActivity['getStat'] }): number | null {
  const stats = source.stats && typeof source.stats === 'object' ? source.stats as Record<string, unknown> : {};

  for (const type of ['Training Stress Score', 'Power Training Stress Score']) {
    const stat = source.getStat?.(type);
    const raw = (stat ? stat.getValue() : undefined) ?? stats[type];

    const value = typeof raw === 'object' && raw !== null
      ? (raw as any).value ?? (raw as any).rawValue ?? (raw as any)._value : raw;

    const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;

    if (Number.isFinite(numeric) && numeric >= 0) return numeric;
  }

  return null;
}

const unavailable = (reason: string): EffectiveTrainingLoad => ({ score: null, status: 'unavailable', method: null,
  estimated: false, reasons: [reason] });

const excluded = (): EffectiveTrainingLoad => ({ score: 0, status: 'excluded', method: null,
  estimated: false, reasons: ['excluded-by-owner'] });

/** Unmatched saved policies/controls require an explicit owner decision, never an ordinal guess. */
export function unresolvedTrainingLoadLegs(metadata: TrainingLoadMetadata): string[] {
  if (metadata.resetUnmatched) return [];
  const legs = metadata.legs ?? {};
  const activeIds = new Set(Object.values(legs).flatMap(leg => leg.activityId ? [leg.activityId] : []));
  const associations = new Map<string, number>();
  Object.values(metadata.controls).forEach(control => {
    if (control.activityId) associations.set(control.activityId, (associations.get(control.activityId) ?? 0) + 1);
  });

  return Object.entries(legs).filter(([key, leg]) => {
    if (leg.activityId) return false;
    const control = metadata.controls[key];

    return !control?.dismissed && (!control?.activityId || !activeIds.has(control.activityId) ||
      associations.get(control.activityId) !== 1);
  }).map(([key]) => key);
}

/** The single load policy resolver used by Training builders, impact and owner UI. */
export function resolveEffectiveTrainingLoad(
  source: { stats?: unknown; getStat?: TrainingLoadActivity['getStat'] },
  metadata?: TrainingLoadMetadata | null,
  activities: readonly TrainingLoadActivity[] = [],
  activityId?: string,
): EffectiveTrainingLoad {
  if (metadata?.excluded) return excluded();

  if (metadata?.sourceWritePending) return unavailable('source-updating');

  if (metadata && unresolvedTrainingLoadLegs(metadata).length) return unavailable('activity-match-needs-review');
  const legs = metadata?.legs ?? {};

  const resolveLeg = (id: string, activity?: TrainingLoadActivity): EffectiveTrainingLoad => {
    const entry = Object.entries(legs).find(([, leg]) => leg.activityId === id);

    if (metadata?.legs && !entry) return unavailable('source-updating');
    const associated = Object.entries(metadata?.controls ?? {}).find(([, control]) => control.activityId === id);
    const key = associated?.[0] ?? entry?.[0] ?? id;
    const policy = legs[key]?.policy ?? entry?.[1].policy ?? defaultAppliedTrainingLoadPolicy(activity?.type);
    const control = metadata?.controls[key];

    if ((control?.included ?? policy.included) === false) return excluded();

    if (validTrainingLoadOverride(control?.override)) return { score: control.override, status: 'available',
      method: 'OVERRIDE', estimated: false, reasons: [] };

    // Explicit reassociation may bring different saved calibration to this leg. Only source reparse
    // can recompute its candidate; do not present the target's old calibration as the retained one.
    if (associated && entry && !sameTrainingLoadCalibration(legs[key], entry[1]) &&
      entry?.[1].evaluations?.automatic.provenance !== 'imported')
      return unavailable('reparse-required');
    const method = control?.method ?? policy.method;
    const evaluations = entry?.[1].evaluations;

    if (method === 'MET' && deferredTrainingLoadMetWeight(entry?.[1])) return unavailable('met-weight-pending');

    if (evaluations) {
      const result = evaluations[method === 'HR' ? 'hr' : method === 'MET' ? 'met' : method === 'SWIM_PACE' ? 'swimPace'
        : method === 'RUNNING_PACE' ? 'runningPace' : 'automatic'];

      if (!result) return unavailable('reparse-required');
      const hrAlgorithm = evaluationHrAlgorithm(result);

      return { score: result.score, status: result.score === null ? 'unavailable' : 'available',
        method: result.method, estimated: result.estimated, reasons: [...result.reasons],
        ...(result.score !== null && hrAlgorithm ? { hrAlgorithm } : {}) };
    }

    if (method !== 'AUTOMATIC') return unavailable('reparse-required');
    const score = entry ? entry[1].recordedTss : activity ? recordedTrainingStressScore(activity) : null;

    return score === null ? unavailable('missing-tss') : { score, status: 'available', method: 'RECORDED',
      estimated: false, reasons: ['legacy-recorded-score'] };
  };

  if (activityId) return resolveLeg(activityId, activities.find(activity => activity.id === activityId));

  // Saving unchanged Automatic/included preferences (including a future-default
  // copy) is not a load adjustment. Keep legacy parent-only scores until an
  // effective override, exclusion or method change, or until source reparse.
  const hasLegacyLoadAdjustment = Object.values(metadata?.controls ?? {}).some(control =>
    validTrainingLoadOverride(control.override) || control.included === false
    || (control.method !== undefined && control.method !== 'AUTOMATIC'));

  if (!metadata || (!metadata.legs && !hasLegacyLoadAdjustment)) {
    const score = recordedTrainingStressScore(source);

    return score === null ? unavailable('missing-tss') : { score, status: 'available', method: 'RECORDED',
      estimated: false, reasons: ['legacy-recorded-score'] };
  }

  const ids = metadata.legs
    ? Object.values(legs).flatMap(leg => leg.activityId ? [leg.activityId] : [])
    : activities.map(activity => activity.id);

  if (!ids.length) return unavailable('missing-legs');
  const results = [...new Set(ids)].map(id => resolveLeg(id, activities.find(activity => activity.id === id)));

  if (results.every(result => result.status === 'excluded')) return excluded();
  const covered = results.filter(result => result.status === 'available');

  if (!covered.length) {
    const reasons = results.filter(result => result.status === 'unavailable')
      .map(result => result.reasons[0] ?? 'missing-tss').sort();

    return unavailable(reasons[0] ?? 'missing-tss');
  }

  // Firestore maps have no meaningful leg order. Use a stable, ascending sum
  // without rounding scores, so parsed and restored metadata produce identical totals.
  const score = covered.map(result => result.score ?? 0).sort((left, right) => left - right)
    .reduce((sum, value) => sum + value, 0);

  return { score,
    status: results.some(result => result.status === 'unavailable') ? 'partial' : 'available',
    method: covered.length === 1 ? covered[0].method : 'SUM', estimated: covered.some(result => result.estimated),
    ...(covered.length === 1 && covered[0].hrAlgorithm ? { hrAlgorithm: covered[0].hrAlgorithm } : {}),
    reasons: [...new Set(results.flatMap(result => result.reasons))].sort() };
}

// An in-memory projection only. Symbols cannot leak through ordinary Firestore/JSON/MCP serialization.
const effectiveLoad = Symbol('effectiveTrainingLoad');

export function attachEffectiveTrainingLoad<T extends object>(source: T, load: EffectiveTrainingLoad): T {
  Object.defineProperty(source, effectiveLoad, { value: load, configurable: true });

  return source;
}

export function attachedEffectiveTrainingLoad(source: object): EffectiveTrainingLoad | undefined {
  return (source as { [effectiveLoad]?: EffectiveTrainingLoad })[effectiveLoad];
}
