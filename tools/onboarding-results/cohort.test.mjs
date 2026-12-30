import assert from 'node:assert/strict';
import test from 'node:test';
import { cohortStarts, freshDelivery, instant, report } from './cohort.mjs';

const start = Date.UTC(2026, 10, 16), day = 86_400_000;
const event = (uid, name, elapsed) => ({ uid, name, at: start + elapsed });

test('uses the first observed selection, distinct users, a mature 24h denominator and dated receipts', () => {
  const output = report({ from: start, until: start + 2 * day, asOf: start + 2 * day,
    events: [event('a','onboarding_sync_selected',0), event('a','onboarding_sync_selected',800),
      event('b','onboarding_sync_selected',day + 1), event('c','onboarding_sync_selected',0),
      event('x','onboarding_sync_selected',-500), event('x','onboarding_sync_selected',500),
      event('a','onboarding_compare_selected',0), event('a','comparison_result_opened',200),
      event('a','onboarding_analyze_selected',0), event('a','recorded_workout_opened',-10)],
    deliveries: [event('a','',-1),event('a','',day),event('c','',day+1),event('a','',day+3)],
    cancellations: [event('a','',-2000),event('a','',0),event('c','',day+2000)] });

  assert.equal(output.sync.starters,3);
  assert.equal(output.sync.pending24h,1);
  assert.equal(output.sync.observed24hShare,.5);
  assert.equal(output.sync.cancellationOrder.cancellationBeforeFirstObservedResult,1);
  assert.equal(output.sync.cancellationOrder.resultBeforeCancellation,1);
  assert.equal(output.compare.cancellationOrder.sameInstant,1);
  assert.equal(output.analyze.cancellationOrder.cancellationWithoutObservedResult,1);
});

test('distinguishes unavailable cancellation data and empty denominators', () => {
  const x=report({from:start,until:start+day,asOf:start+day,events:[],deliveries:[],cancellations:null});
  assert.equal(x.sync.cancellationOrder,null);
  assert.equal(x.sync.observed24hShare,null);
  assert.match(x.sync.receiptCoverage,/lower bound/);
});

test('accepts only genuine provider confirmations and rejects ambiguous time units', () => {
  assert.equal(freshDelivery({ resultStatus: 'success', destinationInfoCode: 'ALREADY_EXISTS' }), false);
  assert.equal(freshDelivery({ resultStatus: 'manual_reconciliation_required' }), false);
  assert.equal(freshDelivery({ resultStatus: 'success', destinationInfoCode: null }), true);
  assert.throws(() => instant(start / 1000));
  assert.throws(() => instant('2026-11-16T06:00:00'));
});

test('repeated pre-window selections do not trigger billing or receipt lookups', () => {
  const rows = [event('old', 'onboarding_sync_selected', 100), event('old', 'onboarding_sync_selected', -1),
    event('new', 'onboarding_sync_selected', 20), event('new', 'onboarding_compare_selected', -50),
    event('old', 'onboarding_analyze_selected', 80), event('old', 'onboarding_analyze_selected', 50)];

  assert.deepEqual(Object.fromEntries(cohortStarts(rows, start, start + day)),
    { new: { sync: start + 20 }, old: { analyze: start + 50 } });
});

test('keeps second-precision cancellation requests that could be on either side of selection', () => {
  const result = report({ from: start + 10, until: start + day, asOf: start + day * 2,
    events: [event('a', 'onboarding_compare_selected', 400), event('a', 'comparison_result_opened', 1500)],
    deliveries: [], cancellations: [event('a', '', 0)] });

  assert.equal(result.compare.cancellationOrder.selectionOrderUnknown, 1);
  assert.equal(result.compare.cancellationOrder.cancellationBeforeFirstObservedResult, 0);
});

test('rejects malformed receipt archives instead of publishing a zero success rate', () => {
  assert.throws(() => report({ from: start, until: start + day, asOf: start + day,
    events: [event('a', 'onboarding_sync_selected', 0)], deliveries: [{ at: start }], completeReceipts: true }), /account/);
});

test('compares consented assignments once, including free results and delayed history, without publishing accounts', () => {
  const selected = (id, elapsed = 0) => event(id, 'onboarding_analyze_selected', elapsed);
  const a = (id, elapsed = 1) => event(id, 'onboarding_analyze_provider_first', elapsed);
  const b = (id, elapsed = 1) => event(id, 'onboarding_analyze_plan_first', elapsed);

  const output = report({ from: start, until: start + 2 * day, asOf: start + 2 * day, deliveries: [],
    events: [selected('manual-account'), a('manual-account'), a('manual-account', 3),
      event('manual-account', 'recorded_workout_opened', day), event('manual-account', 'recorded_workout_opened', 10),
      selected('pending', day + 1), b('pending', day + 2), selected('legacy'), selected('both'), a('both'), b('both'),
      selected('paid'), b('paid'), event('paid', 'onboarding_offer_viewed', 5), event('paid', 'begin_checkout', 8),
      event('paid', 'subscription_started', 15), event('paid', 'connected_to_service', 20),
      event('paid', 'first_workout_available', 12), event('paid', 'first_workout_available', 120020),
      event('paid', 'recorded_workout_opened', day + 1), event('paid', 'recorded_workout_opened', 0)] });

  const result = output.analyze.experiment;
  assert.equal(result.conflictingAssignments, 1);
  assert.equal(result.unassigned, 1);
  assert.equal(result.plan_first.pending24h, 1);
  assert.equal(result.plan_first.mature, 1);
  assert.equal(result.plan_first.medianMinutesFromConnectionToDisplay, 2);
  assert.equal(result.plan_first.counts.subscription_started, 1);
  assert.equal(result.provider_first.counts.recorded_workout_opened, 1);
  assert.equal(result.providerFirstMinusPlanFirst.opened.difference, 1);
  assert.equal(result.providerFirstMinusPlanFirst.subscribed.difference, -1);
  assert.ok(result.providerFirstMinusPlanFirst.opened.interval95[0] < 0);
  assert.doesNotMatch(JSON.stringify(output), /manual-account/);
});
