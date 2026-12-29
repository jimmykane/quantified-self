import { describe, expect, it } from 'vitest';
import { defaultAppliedTrainingLoadPolicy, type TrainingLoadMetadata } from '../../../shared/training-load-policy';
import { prepareTrainingLoadCacheWrite, splitTrainingLoadBucket, summarizeTrainingLoad, trainingLoadCacheKey, trainingLoadSourceFingerprint } from './training-load-cache';

describe('compact private Training load summaries', () => {
  const parent = { stats: { 'Training Stress Score': 87 } };

  const metadata: TrainingLoadMetadata = { version: 1, revision: 2, excluded: false, controls: { leg: { override: 0 } },
    legs: { leg: { activityId: 'activity', identity: { startMs: 1, endMs: 2, duration: 1, distance: 1, type: 'Walking' },
      recordedTss: 87, evaluations: null, policy: defaultAppliedTrainingLoadPolicy('Walking'), sourceFingerprint: 'source' } } };

  it('keeps feedback outside source validation while guarding recorded load and calculation inputs', () => {
    const source = { startDate: 1, endDate: 3600001, type: 'Walking',
      stats: { 'Training Stress Score': 9, Energy: 210, Weight: 70 } };

    const fingerprint = trainingLoadSourceFingerprint(source);

    for (const feedback of [{ Feeling: 3 }, { 'Rated Perceived Exertion': 1 },
      { Feeling: 5, 'Rated Perceived Exertion': 8 }]) {
      expect(trainingLoadSourceFingerprint({ ...source, stats: { ...source.stats, ...feedback } })).toBe(fingerprint);
    }

    for (const changed of [{ 'Training Stress Score': 10 }, { Energy: 211 }, { Weight: 71 }]) {
      expect(trainingLoadSourceFingerprint({ ...source, stats: { ...source.stats, ...changed } })).not.toBe(fingerprint);
    }

    expect(trainingLoadSourceFingerprint({ ...source, endDate: 7200001 })).not.toBe(fingerprint);
  });
  it('retains zero overrides, per-leg results and source guards without private policy/candidate data', () => {
    const summary = summarizeTrainingLoad('event', parent, metadata)!;
    expect(summary.load).toMatchObject({ score: 0, status: 'available' });
    expect(summary.legs.activity).toMatchObject({ fingerprint: 'source', load: { score: 0, method: 'OVERRIDE' } });
    expect(summary.parentFingerprint).toBe(trainingLoadSourceFingerprint(parent));
    expect(summary).not.toHaveProperty('controls'); expect(summary).not.toHaveProperty('policy');
    expect(JSON.stringify(summary)).not.toContain('evaluations');
  });
  it('retains the private HR algorithm in compact summaries while preserving override semantics', () => {
    const hr = { preference: 'AUTOMATIC' as const, method: 'HR' as const, score: 70, estimated: true,
      provenance: 'calculated' as const, reasons: [], hrAlgorithm: 'THRESHOLD' as const };

    const saved: TrainingLoadMetadata = { ...metadata, controls: {}, legs: { leg: { ...metadata.legs!.leg,
      evaluations: { version: 1, automatic: hr, hr: { ...hr, preference: 'HR' },
        met: { ...hr, preference: 'MET', method: 'MET', score: 9 } } } } };

    const summary = JSON.parse(JSON.stringify(summarizeTrainingLoad('event', parent, saved)));
    expect(summary.legs.activity.load).toMatchObject({ score: 70, hrAlgorithm: 'THRESHOLD', estimated: true });
    expect(summary.load).toMatchObject({ score: 70, hrAlgorithm: 'THRESHOLD' });
    saved.controls.leg = { override: 0 };
    expect(summarizeTrainingLoad('event', parent, saved)?.load).not.toHaveProperty('hrAlgorithm');
  });
  it('keeps the legacy parent total when the editor saves neutral preferences', () => {
    const saved: TrainingLoadMetadata = { version: 1, revision: 1, excluded: false,
      controls: { walk: { method: 'AUTOMATIC', included: true } } };

    const activities = [{ id: 'walk', stats: { 'Training Stress Score': 20 } },
      { id: 'ride', stats: { 'Training Stress Score': 30 } }];

    const summary = summarizeTrainingLoad('event', parent, saved, activities)!;
    expect(summary.load).toMatchObject({ score: 87, method: 'RECORDED' });
    expect(summary.legs.walk.load.score).toBe(20);
    expect(summary.legs.ride.load.score).toBe(30);
    expect(summarizeTrainingLoad('event', parent, { ...saved, controls: { walk: { override: 0 } } }, activities)?.load.score).toBe(30);
  });
  it('covers exclusion, missing legs and unmatched identities without losing zero/unavailable distinctions', () => {
    expect(summarizeTrainingLoad('e', parent, { ...metadata, excluded: true })?.missingLeg.status).toBe('excluded');
    expect(summarizeTrainingLoad('e', parent, metadata)?.missingLeg.status).toBe('unavailable');
    const unmatched = { ...metadata, legs: { leg: { ...metadata.legs!.leg, activityId: null } } };
    expect(summarizeTrainingLoad('e', parent, unmatched)?.load.reasons).toContain('activity-match-needs-review');
    expect(summarizeTrainingLoad('e', parent, null)).toBeNull();
  });
  it('skips unchanged writes even when Firestore returns map keys in a different order', async () => {
    const summary = summarizeTrainingLoad('e', parent, metadata)!;
    const reordered = Object.fromEntries(Object.entries(summary).reverse());
    let writes = 0;

    const transaction = { get: async () => ({ data: () => ({ version: 1, leaf: true,
      entries: { [trainingLoadCacheKey('e')]: reordered } }) }), set: () => { writes++; } };

    const update = await prepareTrainingLoadCacheWrite({ doc: (path: string) => path } as any, transaction as any, 'u', 'e', summary);
    expect(update.changed).toBe(false); update.write(); expect(writes).toBe(0);
  });
  it('does not rewrite a multisport summary solely because stored leg order changed', async () => {
    const saved: TrainingLoadMetadata = { ...metadata, controls: { 'leg-0': { included: false } },
      legs: Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`leg-${index}`, {
        ...metadata.legs!.leg, activityId: `activity-${index}`, recordedTss: index === 99 ? 9999 : 0.1,
      }])) };

    const summary = summarizeTrainingLoad('e', parent, saved)!;

    const reloaded = summarizeTrainingLoad('e', parent, {
      ...saved, legs: Object.fromEntries(Object.entries(saved.legs!).reverse()),
    })!;

    let writes = 0;

    const transaction = { get: async () => ({ data: () => ({ version: 1, leaf: true,
      entries: { [trainingLoadCacheKey('e')]: summary } }) }), set: () => { writes++; } };

    const update = await prepareTrainingLoadCacheWrite({ doc: (path: string) => path } as any, transaction as any, 'u', 'e', reloaded);
    expect(update.changed).toBe(false); update.write(); expect(writes).toBe(0);
  });
  it('removes empty leaf documents so deleted history no longer adds rebuild reads', async () => {
    const summary = summarizeTrainingLoad('e', parent, metadata)!;
    const removed: string[] = []; const written: string[] = [];
    const ref = `users/u/trainingLoadCache/b_${trainingLoadCacheKey('e')[0]}`;

    const transaction = { get: async () => ({ data: () => ({ version: 1, leaf: true,
      entries: { [trainingLoadCacheKey('e')]: summary } }) }),
      delete: (path: string) => removed.push(path), set: (path: string) => written.push(path) };

    const update = await prepareTrainingLoadCacheWrite({ doc: (path: string) => path } as any, transaction as any, 'u', 'e', null);
    update.write();
    expect(removed).toEqual([ref]); expect(written).toEqual([]);
  });
  it('warms interrupted imports as unavailable without blocking other workouts or losing explicit exclusion', () => {
    const pending = { ...metadata, sourceWritePending: true };
    expect(summarizeTrainingLoad('e', parent, pending)?.load).toMatchObject({ score: null, reasons: ['source-updating'] });
    expect(summarizeTrainingLoad('e', parent, { ...pending, excluded: true })?.load).toMatchObject({ score: 0, status: 'excluded' });
  });
  it('splits by encoded byte size even below the entry-count limit', () => {
    const entries = Object.fromEntries(Array.from({ length: 20 }, (_, i) => {
      const id = `large-${i}`; const summary = summarizeTrainingLoad(id, parent, metadata)!;
      summary.load.reasons = ['x'.repeat(30000)];

      return [trainingLoadCacheKey(id), summary];
    }));

    const buckets = splitTrainingLoadBucket('', entries);
    expect(buckets.get('')?.leaf).toBe(false);
    expect([...buckets.values()].every(bucket => Buffer.byteLength(JSON.stringify(bucket)) <= 400000)).toBe(true);
    expect([...buckets.values()].reduce((sum, bucket) => sum + Object.keys(bucket.entries).length, 0)).toBe(20);
  });
  it('reduces 1,001 workout entries to bounded buckets and supports further splitting without dropping entries', () => {
    const roots: Record<string, Record<string, any>> = {};

    for (let i = 0; i < 1001; i++) {
      const key = trainingLoadCacheKey(`event-${i}`); (roots[key[0]] ??= {})[key] = summarizeTrainingLoad(`event-${i}`, parent, metadata)!;
    }

    const buckets = Object.entries(roots).flatMap(([prefix, entries]) => [...splitTrainingLoadBucket(prefix, entries).values()]);
    const leaves = buckets.filter(bucket => bucket.leaf);
    expect(leaves).toHaveLength(16);
    expect(leaves.reduce((sum, bucket) => sum + Object.keys(bucket.entries).length, 0)).toBe(1001);
    const all = Object.assign({}, ...Object.values(roots));
    const split = splitTrainingLoadBucket('', all);
    expect(split.get('')?.leaf).toBe(false);
    expect([...split.values()].filter(bucket => bucket.leaf).every(bucket => Object.keys(bucket.entries).length <= 100)).toBe(true);
  });
});
