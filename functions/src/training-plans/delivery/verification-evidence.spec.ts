import { describe, expect, it } from 'vitest';
import { inspectionBinding, observeInspection } from './verification-evidence';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import type { DeliveryContext, DeliveryLedgerV1 } from './contracts';
import { canRepairMissingArtifacts, type InspectionObservation, type InspectionPolicy } from './verification-contracts';

const policy: InspectionPolicy = { version: 'proof-v1', mode: 'retained-ids', required: ['workout', 'schedule'],
  confirmationDelayMs: 900_000, authoritativeAbsenceKeys: ['workout', 'schedule'], repairReadyKeys: ['workout', 'schedule'] };

const missing: InspectionObservation = { conflict: false, artifacts: [
  { key: 'workout', state: 'present', authoritative: true }, { key: 'schedule', state: 'absent', authoritative: true }] };

describe('provider-neutral inspection evidence', () => {
  it('invalidates a replacement review when full QS content changes behind an unchanged provider payload', () => {
    const context: DeliveryContext = { workout: { schemaVersion: 1, id: 'w', planId: null, revision: 1,
      localDate: '2026-09-10', lifecycle: 'planned', title: 'Original prescription', createdAtMs: 1, updatedAtMs: 1,
      structure: { version: 1, sport: ActivityTypes.Running, nodes: [{ kind: 'step', id: 'run', purpose: 'work',
        ending: { kind: 'time', seconds: 600 }, targets: [] }] } },
      setting: null, override: null, scopeGeneration: 0, planActive: true, hasPro: true, nowMs: 1,
      pastCleanup: null, transport: null,
      connection: { state: 'connected', destinationKey: 'account', epoch: 0, generation: 'connection' } };

    const ledger = { destinationKey: 'account', desiredDigest: 'unchanged-provider-payload', timeZone: 'UTC',
      actual: null, contentDigest: 'stale-cached-content' } as DeliveryLedgerV1;

    const original = inspectionBinding(ledger, context, policy);
    const edited = { ...context, workout: { ...context.workout!, title: 'Changed full prescription' } };
    expect(inspectionBinding(ledger, edited, policy)).not.toBe(original);
    // Revision/timestamp churn alone does not change the actual prescription being reviewed.
    expect(inspectionBinding(ledger, { ...context, workout: { ...context.workout!, revision: 2, updatedAtMs: 2 } }, policy))
      .toBe(original);
  });

  it('resumes positive discovery in an unstable Suunto inventory without carrying negative proof', () => {
    const suunto = { ...policy, required: ['guide'], authoritativeAbsenceKeys: [], repairReadyKeys: [] };

    const page: InspectionObservation = { conflict: false, artifacts: [{ key: 'guide', state: 'unknown', authoritative: false }],
      coverage: { complete: false, stable: false, filtered: false, nextCursor: '50' } };

    const first = observeInspection(undefined, 'a', suunto, page, 0);
    expect(first).toMatchObject({ cursor: '50', missing: false, suspectedAtMs: null });
    expect(observeInspection(first, 'a', suunto, { conflict: false, artifacts: [{ key: 'guide', state: 'present', authoritative: true }] }, 1))
      .toMatchObject({ cursor: null, missing: false, state: 'present' });
  });
  it('requires two spaced negatives bound to the exact authority', () => {
    const first = observeInspection(undefined, 'authority', policy, missing, 1000);
    expect(first.state).toBe('suspected_missing');
    expect(observeInspection(first, 'authority', policy, missing, 900_999).missing).toBe(false);
    const confirmed = observeInspection(first, 'authority', policy, missing, 901_000);
    expect(confirmed.state).toBe('confirmed_missing');
    expect(observeInspection(first, 'other-connection', policy, missing, 901_000).state).toBe('suspected_missing');
    expect(observeInspection(confirmed, 'other-connection', policy, { conflict: false, artifacts: [
      { key: 'workout', state: 'present', authoritative: true },
      { key: 'schedule', state: 'unknown', authoritative: false },
    ] }, 902_000)).toMatchObject({ state: 'unknown', missing: false, missingKeys: [] });
  });
  it('resets the confirmation chain on a positive or inconclusive observation', () => {
    const first = observeInspection(undefined, 'a', policy, missing, 1000);

    for (const observation of [{ ...missing, conflict: true }, { ...missing, artifacts: missing.artifacts.map(item => ({ ...item, state: 'present' as const })) }]) {
      const intervening = observeInspection(first, 'a', policy, observation, 5000);
      expect(observeInspection(intervening, 'a', policy, missing, 901_000).state).toBe('suspected_missing');
    }
  });
  it('does not promote unproved or ownership-related 404s', () => {
    expect(observeInspection(undefined, 'a', { ...policy, authoritativeAbsenceKeys: [] }, missing, 0).state).toBe('unknown');
    expect(observeInspection(undefined, 'a', policy, { ...missing, artifacts: missing.artifacts.map(item => ({ ...item, authoritative: false })) }, 0).state).toBe('unknown');
  });
  it('retains a complete not-found observation without declaring authoritative absence, and clears it after a failed check', () => {
    const scheduleOnly = { ...policy, authoritativeAbsenceKeys: ['schedule'], repairReadyKeys: ['schedule'] };

    const paired: InspectionObservation = { conflict: false, artifacts: [
      { key: 'workout', state: 'absent', authoritative: false }, { key: 'schedule', state: 'absent', authoritative: true },
    ] };

    const result = observeInspection(undefined, 'a', scheduleOnly, paired, 10);
    expect(result).toMatchObject({ state: 'unknown', missing: false, missingKeys: [], observedMissingKeys: ['schedule', 'workout'] });

    for (const observation of [{ artifacts: [], conflict: false }, { ...paired, conflict: true },
      { ...paired, artifacts: [{ key: 'workout', state: 'absent', authoritative: false }, { key: 'schedule', state: 'unknown', authoritative: false }] }]) {
      expect(observeInspection(result, 'a', scheduleOnly, observation as InspectionObservation, 11).observedMissingKeys).toBeUndefined();
    }
  });
  it('models independent Wahoo Plan/Workout/association resources without Garmin assumptions', () => {
    const wahoo = { ...policy, required: ['plan', 'workout', 'association'],
      authoritativeAbsenceKeys: ['plan', 'workout', 'association'], repairReadyKeys: ['plan', 'workout', 'association'] };

    const observation: InspectionObservation = { conflict: false, artifacts: wahoo.required.map(key => ({ key,
      state: key === 'association' ? 'absent' : 'present', authoritative: true })) };

    expect(observeInspection(undefined, 'a', wahoo, observation, 0).missingKeys).toEqual(['association']);
  });
  it('allows one proved artifact to confirm without authorizing an unproved sibling', () => {
    const scheduleOnly = { ...policy, authoritativeAbsenceKeys: ['schedule'], repairReadyKeys: ['schedule'] };
    const first = observeInspection(undefined, 'a', scheduleOnly, missing, 0);
    expect(first).toMatchObject({ state: 'suspected_missing', missingKeys: ['schedule'] });
    expect(observeInspection(first, 'a', scheduleOnly, missing, 900_000)).toMatchObject({
      state: 'confirmed_missing', missing: true, missingKeys: ['schedule'],
    });

    const workoutMissing: InspectionObservation = { conflict: false, artifacts: [
      { key: 'workout', state: 'absent', authoritative: true },
      { key: 'schedule', state: 'present', authoritative: true },
    ] };

    expect(observeInspection(undefined, 'a', scheduleOnly, workoutMissing, 0)).toMatchObject({
      state: 'unknown', missing: false, missingKeys: [],
    });
  });
  it('never infers Suunto Guide absence from partial, filtered, unstable or empty inventories', () => {
    const suunto = { ...policy, mode: 'inventory' as const, required: ['guide'],
      authoritativeAbsenceKeys: ['guide'], repairReadyKeys: ['guide'] };

    for (const coverage of [undefined, { complete: false, stable: true, filtered: false, nextCursor: '50' },
      { complete: true, stable: false, filtered: false, nextCursor: null },
      { complete: true, stable: true, filtered: true, nextCursor: null }]) {
      expect(observeInspection(undefined, 'a', suunto, { conflict: false, artifacts: [
        { key: 'guide', state: 'absent', authoritative: true }], coverage }, 0).state).toBe('unknown');
    }

    expect(observeInspection(undefined, 'a', suunto, { conflict: false, artifacts: [] }, 0).state).toBe('unknown');
  });
  it('COROS unavailable is not a failure; duplicate identities cannot confirm absence', () => {
    expect(observeInspection(undefined, 'a', { ...policy, mode: 'unavailable' }, missing, 0).state).toBe('unsupported');
    expect(observeInspection(undefined, 'a', policy, { ...missing, artifacts: [...missing.artifacts, missing.artifacts[0]] }, 0).state).toBe('unknown');
  });
  it('retains manual priority through bounded inventory pages, then clears it on completion', () => {
    const suunto = { ...policy, mode: 'inventory' as const, required: ['guide'],
      authoritativeAbsenceKeys: ['guide'], repairReadyKeys: ['guide'] };

    const previous = { ...observeInspection(undefined, 'a', suunto, { conflict: false, artifacts: [] }, 0), manualPending: true };

    const partial = observeInspection(previous, 'a', suunto, { conflict: false,
      artifacts: [{ key: 'guide', state: 'unknown', authoritative: false }],
      coverage: { complete: false, stable: true, filtered: false, nextCursor: '50' } }, 1);

    expect(partial).toMatchObject({ cursor: '50', manualPending: true, missing: false });
    expect(observeInspection(partial, 'a', suunto, { conflict: false,
      artifacts: [{ key: 'guide', state: 'present', authoritative: true }] }, 2)).toMatchObject({ state: 'present', cursor: null, manualPending: false });
  });
  it('confirms absence across two complete multi-page inventories, never from a partial page', () => {
    const inventory = { ...policy, mode: 'inventory' as const, required: ['guide'],
      authoritativeAbsenceKeys: ['guide'], repairReadyKeys: ['guide'] };

    const complete: InspectionObservation = { conflict: false, artifacts: [{ key: 'guide', state: 'absent', authoritative: true }],
      coverage: { complete: true, stable: true, filtered: false, nextCursor: null } };

    const first = observeInspection(undefined, 'a', inventory, complete, 1000);
    const page = { ...complete, coverage: { complete: false, stable: true, filtered: false, nextCursor: 'page-2' } };
    const partial = observeInspection(first, 'a', inventory, page, 901_000);
    expect(partial).toMatchObject({ state: 'unknown', missing: false, suspectedAtMs: 1000, cursor: 'page-2' });
    expect(observeInspection(partial, 'a', inventory, complete, 902_000).state).toBe('confirmed_missing');

    for (const changed of [{ ...page, artifacts: [{ key: 'guide', state: 'present' as const, authoritative: true }] },
      { ...page, coverage: { ...page.coverage, stable: false } }]) {
      const interrupted = observeInspection(first, 'a', inventory, changed, 901_000);
      expect(observeInspection(interrupted, 'a', inventory, complete, 902_000).state).toBe('suspected_missing');
    }

    expect(observeInspection(partial, 'a', inventory, page, 902_000)).toMatchObject({ cursor: null, suspectedAtMs: null });
  });
  it('never clears a known absence with unverified positive observations', () => {
    const first = observeInspection(undefined, 'a', policy, missing, 0);
    const confirmed = observeInspection(first, 'a', policy, missing, 900_000);
    expect(observeInspection(confirmed, 'a', policy, { conflict: false,
      artifacts: missing.artifacts.map(item => ({ ...item, state: 'present', authoritative: false })) }, 901_000))
      .toMatchObject({ state: 'unknown', missing: true });
  });
  it('treats malformed transport observations as unknown', () => {
    for (const value of [null, {}, { artifacts: [null], conflict: false },
      { ...missing, artifacts: [{ key: 'workout', state: 'invalid', authoritative: true }, missing.artifacts[1]] }]) {
      expect(observeInspection(undefined, 'a', policy, value as never, 0).state).toBe('unknown');
    }
  });
  it('fails closed for contradictory or malformed artifact capabilities', () => {
    for (const invalid of [
      { ...policy, required: ['workout', 'workout'] },
      { ...policy, authoritativeAbsenceKeys: ['missing'] },
      { ...policy, authoritativeAbsenceKeys: ['schedule'], repairReadyKeys: ['workout'] },
      { ...policy, confirmationDelayMs: -1 },
    ]) expect(observeInspection(undefined, 'a', invalid, missing, 0)).toMatchObject({ state: 'unknown', missing: false });
    expect(canRepairMissingArtifacts(policy, null as never)).toBe(false);
    expect(canRepairMissingArtifacts(policy, ['schedule', 'schedule'])).toBe(false);
  });
});
