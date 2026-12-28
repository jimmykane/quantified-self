const day = 86_400_000;

const starts = {
  onboarding_sync_selected: 'sync',
  onboarding_analyze_selected: 'analyze',
  onboarding_compare_selected: 'compare',
};

const results = {
  sync: 'activity_delivered',
  analyze: 'recorded_workout_opened',
  compare: 'comparison_result_opened',
};

function validateAccount(uid) {
  if (typeof uid !== 'string' || !uid.trim() || uid.includes('/')) throw new Error('Invalid account identifier.');
}

// Keep the first selection since rollout, including selections before the reporting window.
export function cohortStarts(events, from, until) {
  const byAccount = new Map();

  for (const { uid, name, at } of events) {
    if (!Object.hasOwn(starts, name)) continue;
    validateAccount(uid);
    const time = instant(at);

    if (time >= until) continue;

    if (!byAccount.has(uid)) byAccount.set(uid, {});
    const selections = byAccount.get(uid);
    const flow = starts[name];
    selections[flow] = Math.min(selections[flow] ?? Infinity, time);
  }

  for (const [uid, selections] of byAccount) {
    for (const [flow, first] of Object.entries(selections)) {
      if (first < from) delete selections[flow];
    }

    if (!Object.keys(selections).length) byAccount.delete(uid);
  }

  return byAccount;
}

export function freshDelivery(row) {
  return row.resultStatus === 'success' && row.destinationInfoCode !== 'ALREADY_EXISTS';
}

export function instant(value) {
  let time = value;

  if (typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) time = Date.parse(value);

  if (!Number.isSafeInteger(time) || time < 1e12) throw new Error('Expected an ISO timestamp with timezone or Unix milliseconds.');

  return time;
}

function firstOnOrAfter(times, start) {
  let first = Infinity;

  for (const time of times) if (time >= start && time < first) first = time;

  return first;
}

function cancellationOrder(first, cancel) {
  if (!Number.isFinite(first)) return 'cancellationWithoutObservedResult';

  // Stripe cancellation times have second precision.
  if (Math.floor(first / 1000) === Math.floor(cancel / 1000)) return 'sameInstant';

  return first < cancel ? 'resultBeforeCancellation' : 'cancellationBeforeFirstObservedResult';
}

export function report({ from, until, asOf, events, deliveries, cancellations, completeReceipts = false }) {
  const lo = instant(from);
  const hi = instant(until);
  const end = instant(asOf);

  if (lo >= hi || hi > end) throw new Error('Expected from < until <= asOf.');
  const users = new Map();

  for (const [uid, start] of cohortStarts(events, lo, hi)) {
    users.set(uid, { start, results: {}, cancellations: [] });
  }

  for (const { uid, name, at } of events) {
    if (name !== results.analyze && name !== results.compare && !experimentEvents.has(name)) continue;
    validateAccount(uid);
    const time = instant(at);

    if (time <= end && users.has(uid)) (users.get(uid).results[name] ??= []).push(time);
  }

  for (const { uid, at } of deliveries) {
    validateAccount(uid);
    const time = instant(at);

    if (time <= end && users.has(uid)) (users.get(uid).results[results.sync] ??= []).push(time);
  }

  for (const { uid, at } of cancellations ?? []) {
    validateAccount(uid);
    const time = instant(at);

    if (time <= end && users.has(uid)) users.get(uid).cancellations.push(time);
  }

  const output = {};

  for (const [flow, result] of Object.entries(results)) {
    const minutes = [];
    const counts = { starters: 0, observed24h: 0, matureStarters: 0, pending24h: 0 };

    const order = {
      resultBeforeCancellation: 0, cancellationBeforeFirstObservedResult: 0,
      sameInstant: 0, cancellationWithoutObservedResult: 0, selectionOrderUnknown: 0,
    };

    for (const user of users.values()) {
      const start = user.start[flow];

      if (start === undefined) continue;
      counts.starters++;
      const first = firstOnOrAfter(user.results[result] ?? [], start);

      if (start + day <= end) {
        counts.matureStarters++;

        if (first <= start + day) counts.observed24h++;

        if (Number.isFinite(first)) minutes.push((first - start) / 60_000);
      } else {
        counts.pending24h++;
      }

      const selectionSecond = Math.floor(start / 1000) * 1000;
      const cancel = firstOnOrAfter(user.cancellations, selectionSecond);

      if (cancel < start) order.selectionOrderUnknown++;
      else if (Number.isFinite(cancel)) order[cancellationOrder(first, cancel)]++;
    }

    minutes.sort((a, b) => a - b);
    const lower = Math.floor((minutes.length - 1) / 2);
    const upper = Math.floor(minutes.length / 2);
    output[flow] = {
      ...counts,
      observed24hShare: counts.matureStarters ? counts.observed24h / counts.matureStarters : null,
      receiptCoverage: flow === 'sync' && !completeReceipts ? 'retained or partial receipts; lower bound' : undefined,
      medianMinutesToFirstObservedResult: minutes.length ? (minutes[lower] + minutes[upper]) / 2 : null,
      cancellationOrder: cancellations == null ? null : order,
    };
  }

  output.analyze.experiment = analyzeExperiment(users, end);

  return output;
}

const variants = ['provider_first', 'plan_first'];

const steps = [
  'onboarding_offer_viewed', 'begin_checkout', 'onboarding_checkout_returned', 'onboarding_access_pending',
  'subscription_started', 'service_connect_start', 'onboarding_connect_failed', 'connected_to_service',
  'first_workout_available', 'recorded_workout_opened', 'onboarding_setup_skipped',
];

const experimentEvents = new Set([...steps, ...variants.map(variant => 'onboarding_analyze_' + variant)]);

function median(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);

  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

// Newcombe's interval for two independent proportions, using Wilson score limits.
// This also gives useful bounds when one group has no conversions.
function scoreLimits(p, n) {
  const z = 1.96;
  const center = (p * n + z ** 2 / 2) / (n + z ** 2);
  const half = z * Math.sqrt(n * p * (1 - p) + z ** 2 / 4) / (n + z ** 2);

  return [center - half, center + half];
}

function difference(a, b, step) {
  if (!a.mature || !b.mature) return null;
  const p = a.shares[step], q = b.shares[step];
  const [pl, pu] = scoreLimits(p, a.mature);
  const [ql, qu] = scoreLimits(q, b.mature);

  return { difference: p - q, interval95: [p - q - Math.hypot(p - pl, qu - q), p - q + Math.hypot(pu - p, q - ql)] };
}

function analyzeExperiment(users, end) {
  const groups = Object.fromEntries(variants.map(variant => [variant, {
    mature: 0, pending24h: 0, counts: Object.fromEntries(steps.map(step => [step, 0])), minutes: [],
  }]));

  let conflictingAssignments = 0;
  let unassigned = 0;

  for (const { start, results } of users.values()) {
    if (start.analyze === undefined) continue;
    const until = start.analyze + day;

    const assigned = variants.filter(variant =>
      firstOnOrAfter(results['onboarding_analyze_' + variant] ?? [], start.analyze) <= until);

    if (!assigned.length) { unassigned++; continue; }

    if (assigned.length > 1) { conflictingAssignments++; continue; }

    const group = groups[assigned[0]];

    if (until > end) { group.pending24h++; continue; }

    group.mature++;
    const exposure = firstOnOrAfter(results['onboarding_analyze_' + assigned[0]], start.analyze);

    for (const step of steps) {
      if (firstOnOrAfter(results[step] ?? [], exposure) <= until) group.counts[step]++;
    }

    const connected = firstOnOrAfter(results.connected_to_service ?? [], exposure);
    const visible = firstOnOrAfter(results.first_workout_available ?? [], connected);

    if (visible <= until) group.minutes.push((visible - connected) / 60_000);
  }

  for (const group of Object.values(groups)) {
    group.shares = Object.fromEntries(steps.map(step => [step, group.mature ? group.counts[step] / group.mature : null]));
    group.connectionToDisplayCount = group.minutes.length;
    group.medianMinutesFromConnectionToDisplay = median(group.minutes);
    delete group.minutes;
  }

  return {
    ...groups, conflictingAssignments, unassigned,
    providerFirstMinusPlanFirst: {
      opened: difference(groups.provider_first, groups.plan_first, 'recorded_workout_opened'),
      subscribed: difference(groups.provider_first, groups.plan_first, 'subscription_started'),
    },
  };
}
