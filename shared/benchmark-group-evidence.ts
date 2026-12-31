import { z } from 'zod';
import type { ActivityInterface } from '@sports-alliance/sports-lib';
import { DataAltitude, DataHeartRate, DataLatitudeDegrees, DataLongitudeDegrees, DataSpeed } from '@sports-alliance/sports-lib/metrics';
import {
  BENCHMARK_ANALYSIS_MAX_DEVICES, BENCHMARK_ANALYSIS_MAX_FINDINGS, BENCHMARK_GPS_METRIC, BENCHMARK_METRIC_TYPES, BENCHMARK_TOTAL_METRICS,
  type BenchmarkEvidence, type BenchmarkFinding, type BenchmarkMetric, type BenchmarkPair, type BenchmarkAlignment,
} from './benchmark-analysis';
import { detectBenchmarkQualityIssues } from './benchmark-quality';

export interface BenchmarkRecording {
  startMs: number;
  endMs: number;
  indexAt(timeMs: number): number;
  streams: Readonly<Record<string, ArrayLike<number | null>>>;
  totals: Readonly<Record<string, number | null>>;
  quality: readonly { type: string; kind: 'dropout' | 'stuck' | 'cadence_lock'; startMs: number; duration: number }[];
}

const GROUP_RECORDING_STREAMS = new Set([...BENCHMARK_METRIC_TYPES, 'HeartRate', DataLatitudeDegrees.type, DataLongitudeDegrees.type]);
const GROUP_QUALITY_STREAMS = new Set([...BENCHMARK_METRIC_TYPES, 'HeartRate']);

export function toBenchmarkRecording(activity: ActivityInterface): BenchmarkRecording {
  const streams = Object.fromEntries(activity.getAllStreams().filter(stream => GROUP_RECORDING_STREAMS.has(stream.type))
    .map(stream => [stream.type, activity.getStreamData(stream.type)]));

  if (streams['HeartRate'] && !streams[DataHeartRate.type]) streams[DataHeartRate.type] = streams['HeartRate'];

  const totals = Object.fromEntries(BENCHMARK_TOTAL_METRICS.map(type => {
    const stat = activity.getStat(type);
    const value = stat && stat.getValue();

    return [type, z.number().finite().safeParse(value).data ?? null];
  }));

  const quality = detectBenchmarkQualityIssues(activity, undefined, GROUP_QUALITY_STREAMS).filter(issue => issue.timestamp && issue.duration).map(issue => ({
    type: issue.streamType === 'HeartRate' ? DataHeartRate.type : issue.streamType,
    kind: issue.type, startMs: issue.timestamp!.getTime(), duration: issue.duration!,
  }));

  return { startMs: activity.startDate.getTime(), endMs: activity.endDate.getTime(),
    indexAt: timeMs => activity.getDateIndex(new Date(timeMs)), streams, totals, quality };
}

export type BenchmarkPairWindow = BenchmarkPair & { from: number; to: number };

export type BenchmarkMetricWindows = { type: BenchmarkMetric['type']; windows: BenchmarkPairWindow[] };

type Finding = Omit<BenchmarkFinding, 'id'>;

const MAX_SAMPLE_COUNT = 50_000;
const TOTAL_TYPES = new Set(BENCHMARK_TOTAL_METRICS);

function finite(value: number | null | undefined): number | null {
  return value !== undefined && value !== null && Number.isFinite(value) ? value : null;
}

function sample(recording: BenchmarkRecording, type: string, index: number): number | null {
  return index >= 0 ? finite(recording.streams[type]?.[index]) : null;
}

export function benchmarkGpsSeparation(a: [number, number], b: [number, number]): number {
  const radians = Math.PI / 180;
  const dLat = (b[0] - a[0]) * radians, dLng = (b[1] - a[1]) * radians;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * radians) * Math.cos(b[0] * radians) * Math.sin(dLng / 2) ** 2;

  const clamped = Math.min(1, Math.max(0, x));

  return 12_742_000 * Math.atan2(Math.sqrt(clamped), Math.sqrt(1 - clamped));
}

function position(recording: BenchmarkRecording, index: number): [number, number] | null {
  const lat = sample(recording, DataLatitudeDegrees.type, index);
  const lng = sample(recording, DataLongitudeDegrees.type, index);

  return lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180 ? null : [lat, lng];
}

class PairedSamples {
  count = 0;
  meanA = 0;
  meanB = 0;
  mae = 0;
  private varianceA = 0;
  private varianceB = 0;
  private covariance = 0;

  constructor(readonly a: number, readonly b: number) {}

  add(a: number, b: number): void {
    this.count++;
    const deltaA = a - this.meanA, deltaB = b - this.meanB;
    this.meanA += deltaA / this.count;
    this.meanB += deltaB / this.count;
    this.varianceA += deltaA * (a - this.meanA);
    this.varianceB += deltaB * (b - this.meanB);
    this.covariance += deltaA * (b - this.meanB);
    this.mae += (Math.abs(b - a) - this.mae) / this.count;
  }

  result(gps: boolean): BenchmarkPair | null {
    if (this.count < 2) return null;
    const denominator = Math.sqrt(this.varianceA * this.varianceB);
    const correlation = denominator > 0 ? this.covariance / denominator : null;

    return { a: this.a, b: this.b, count: this.count, mae: this.mae,
      meanA: gps ? null : this.meanA, meanB: gps ? null : this.meanB,
      bias: gps ? null : this.meanB - this.meanA,
      correlation: gps || correlation === null ? null : Math.max(-1, Math.min(1, correlation)) };
  }
}

interface AlignmentDecision { offset: number; status: BenchmarkAlignment; }

function offsetFor(anchor: BenchmarkRecording, recording: BenchmarkRecording): AlignmentDecision {
  const start = Math.max(anchor.startMs, recording.startMs), end = Math.min(anchor.endMs, recording.endMs);
  const sampleStart = Math.max(start, (start + end - 300_000) / 2);
  const sampleEnd = Math.min(end, sampleStart + 300_000);
  // Use the benchmark's altitude-first, speed-fallback, ±15 second correlation search.

  for (const type of [DataAltitude.type, DataSpeed.type]) {
    if (!anchor.streams[type] || !recording.streams[type]) continue;
    const baseline = new PairedSamples(0, 1);
    const scores: { offset: number; correlation: number }[] = [];
    const required = Math.max(20, Math.ceil((sampleEnd - sampleStart) / 2000));

    for (let offset = -15; offset <= 15; offset++) {
      const pairs = offset === 0 ? baseline : new PairedSamples(0, 1);

      for (let time = sampleStart; time <= sampleEnd; time += 1000) {
        const a = sample(anchor, type, anchor.indexAt(time));
        const b = sample(recording, type, recording.indexAt(time - offset * 1000));

        if (a !== null && b !== null) pairs.add(a, b);
      }

      const correlation = pairs.result(false)?.correlation;

      if (pairs.count >= required && correlation !== null && correlation !== undefined) scores.push({ offset, correlation });
    }

    const original = scores.find(score => score.offset === 0);
    const best = scores.sort((a, b) => b.correlation - a.correlation || Math.abs(a.offset) - Math.abs(b.offset))[0];

    if (original && best && best.correlation >= 0.8 && best.correlation - original.correlation >= 0.03) return { offset: best.offset, status: 'aligned' };

    if (original && original.correlation >= 0.8) return { offset: 0, status: 'recorded' };
  }

  return { offset: 0, status: 'unavailable' };
}

function pairAccumulators(size: number): PairedSamples[] {
  const pairs: PairedSamples[] = [];

  for (let a = 0; a < size; a++) for (let b = a + 1; b < size; b++) pairs.push(new PairedSamples(a, b));

  return pairs;
}

function finding(type: string, kind: BenchmarkFinding['kind'], fact: BenchmarkFinding['fact'], devices: number[],
  values: (number | null)[], details: Partial<Omit<Finding, 'type' | 'kind' | 'fact' | 'devices' | 'values'>> = {}): Finding {
  return { type, kind, fact, devices, values, from: null, to: null, count: null, mae: null, correlation: null, ...details };
}

function pairFinding(type: string, pair: BenchmarkPair, values: (number | null)[], kind: BenchmarkFinding['kind'],
  details: Partial<Finding> = {}): Finding {
  return finding(type, kind, 'pair', [pair.a, pair.b], values, { count: pair.count, mae: pair.mae, correlation: pair.correlation, ...details });
}

function isAgreement(pair: BenchmarkPair, a: number | null, b: number | null): boolean {
  if (pair.mae === 0) return true;
  const magnitude = Math.max(Math.abs(a ?? 0), Math.abs(b ?? 0));

  return pair.correlation !== null && pair.correlation >= 0.95 && magnitude > 0 && pair.mae / magnitude < 0.03;
}

function round(value: number | null): number | null {
  return value === null ? null : Number(value.toPrecision(7));
}

/** A bounded common-clock sample pass, shared by the app and synthetic model evaluations. */
export function analyzeBenchmarkGroup(recordings: readonly BenchmarkRecording[], reference: number | null,
  autoAlignTime: boolean, collectWindows?: (metric: BenchmarkMetricWindows) => void): BenchmarkEvidence {
  if (recordings.length < 2 || recordings.length > BENCHMARK_ANALYSIS_MAX_DEVICES
    || (reference !== null && (!Number.isInteger(reference) || reference < 0 || reference >= recordings.length))) {
    throw new Error('Choose between two and ten recordings.');
  }

  const anchor = recordings[reference ?? 0];

  const alignments = recordings.map((recording, index): AlignmentDecision => {
    if (!autoAlignTime) return { offset: 0, status: 'disabled' };

    if (index === (reference ?? 0)) return { offset: 0, status: 'anchor' };

    return offsetFor(anchor, recording);
  });

  const offsets = alignments.map(alignment => alignment.offset);
  const startMs = Math.ceil(Math.max(...recordings.map((recording, i) => recording.startMs + offsets[i] * 1000)));
  const endMs = Math.min(...recordings.map((recording, i) => recording.endMs + offsets[i] * 1000));
  const duration = (endMs - startMs) / 1000;

  if (!Number.isFinite(duration) || duration < 1) throw new Error('Recordings do not overlap in time.');
  const stepSeconds = Math.max(1, Math.ceil(duration / (MAX_SAMPLE_COUNT - 1)));
  const expectedSamples = Math.floor(duration / stepSeconds) + 1;

  const indices = recordings.map((recording, device) => Int32Array.from({ length: expectedSamples }, (_, index) => {
    const value = recording.indexAt(startMs + index * stepSeconds * 1000 - offsets[device] * 1000);

    return Number.isInteger(value) && value >= 0 ? value : -1;
  }));

  const allDevices = recordings.map((_, i) => i);
  const summaries: Finding[] = [], extras: Finding[][] = [], metrics: BenchmarkMetric[] = [];
  let hasSharedSamples = false;

  for (const type of BENCHMARK_METRIC_TYPES) {
    if (TOTAL_TYPES.has(type)) {
      const values = recordings.map(recording => finite(recording.totals[type]));

      if (values.every(value => value === null)) continue;
      metrics.push({ type, values, counts: values.map(value => value === null ? 0 : 1), pairs: [] });
      const present = values.filter(value => value !== null);
      const kind = present.length < 2 ? 'quality' : present.every(value => value === present[0]) ? 'agreement' : 'difference';
      summaries.push(finding(type, kind, 'summary', allDevices, values));
      extras.push([]);
      continue;
    }

    const gps = type === BENCHMARK_GPS_METRIC;

    if (!gps && !recordings.some(recording => !!recording.streams[type])) continue;
    const counts = recordings.map(() => 0), means = recordings.map(() => 0);
    const minima = recordings.map(() => Infinity), maxima = recordings.map(() => -Infinity);
    const pairs = pairAccumulators(recordings.length);
    let window = pairAccumulators(recordings.length), commonCount = 0;
    const windowSize = Math.max(Math.ceil(60 / stepSeconds), Math.ceil(expectedSamples / 120), 2);
    const strongestWindowByPair = new Map<number, { pair: PairedSamples; from: number; to: number }>();

    for (let i = 0; i < expectedSamples; i++) {
      const positions = gps ? recordings.map((recording, device) => position(recording, indices[device][i])) : [];
      const values = recordings.map((recording, device) => gps ? (positions[device] ? 0 : null) : sample(recording, type, indices[device][i]));

      if (values.every(value => value !== null)) commonCount++;
      values.forEach((value, device) => {
        if (value !== null) {
          counts[device]++;
          means[device] += (value - means[device]) / counts[device];
          minima[device] = Math.min(minima[device], value);
          maxima[device] = Math.max(maxima[device], value);
        }
      });

      for (let p = 0; p < pairs.length; p++) {
        const pair = pairs[p], a = values[pair.a], b = values[pair.b];

        if (a === null || b === null) continue;
        const target = gps ? benchmarkGpsSeparation(positions[pair.a]!, positions[pair.b]!) : b;
        pair.add(a, target); window[p].add(a, target);
      }

      if ((i + 1) % windowSize === 0 || i === expectedSamples - 1) {
        const from = Math.floor(i / windowSize) * windowSize * stepSeconds;
        const to = Math.min(duration, (i + 1) * stepSeconds);

        for (const [index, pair] of window.entries()) {
          if (!collectWindows && reference !== null && pair.a !== reference && pair.b !== reference) continue;

          const previous = strongestWindowByPair.get(index);

          if (pair.count >= Math.max(2, Math.ceil((to - from) / stepSeconds / 2)) && to > from
            && (!previous || pair.mae > previous.pair.mae)) strongestWindowByPair.set(index, { pair, from, to });
        }

        window = pairAccumulators(recordings.length);
      }
    }

    const validPairs = pairs.map(pair => pair.result(gps)).filter((pair): pair is BenchmarkPair => pair !== null);
    hasSharedSamples ||= validPairs.length > 0;

    const values = means.map((mean, device) => {
      if (!gps) return counts[device] ? round(mean) : null;
      const peers = validPairs.filter(pair => pair.a === device || pair.b === device);

      return peers.length ? round(peers.reduce((sum, pair) => sum + pair.mae, 0) / peers.length) : null;
    });

    const roundedPairs = validPairs.map(pair => ({ ...pair, mae: round(pair.mae)!, meanA: round(pair.meanA), meanB: round(pair.meanB),
      bias: round(pair.bias), correlation: round(pair.correlation) }));

    metrics.push({ type, values, counts, pairs: roundedPairs });
    const relevantPairs = roundedPairs.filter(pair => reference === null || pair.a === reference || pair.b === reference).sort((a, b) => b.mae - a.mae);
    const worst = relevantPairs[0], best = relevantPairs[relevantPairs.length - 1];
    const primaryKind = worst && (gps ? worst.mae <= 10 : isAgreement(worst, worst.meanA, worst.meanB)) ? 'agreement' : 'difference';
    const singlePair = worst && validPairs.length === 1;
    summaries.push(singlePair ? pairFinding(type, worst, [worst.meanA, worst.meanB], primaryKind)
      : finding(type, relevantPairs.length ? primaryKind : 'quality', relevantPairs.length ? 'summary' : 'coverage', allDevices,
        relevantPairs.length ? values : counts, { count: commonCount }));
    const additional: Finding[] = [];

    if (counts.some(count => count < expectedSamples * 0.95) && relevantPairs.length) {
      additional.push(finding(type, 'quality', 'coverage', allDevices, counts, { count: commonCount }));
    }

    if (worst && !singlePair) additional.push(pairFinding(type, worst, [worst.meanA, worst.meanB], primaryKind));

    if (best && best !== worst && (best.mae < (worst?.mae ?? 0) / 2)) {
      additional.push(pairFinding(type, best, [best.meanA, best.meanB], (gps ? best.mae <= 10 : isAgreement(best, best.meanA, best.meanB)) ? 'agreement' : 'difference'));
    }

    if (collectWindows) {
      collectWindows({ type, windows: [...strongestWindowByPair.values()].map(({ pair, from, to }) => {
        const detail = pair.result(gps)!;

        return { ...detail, from, to, mae: round(detail.mae)!, meanA: round(detail.meanA), meanB: round(detail.meanB),
          bias: round(detail.bias), correlation: round(detail.correlation) };
      }) });
    }

    // A large steady difference cannot displace a qualifying localized difference on another pair.
    const strongestWindow = [...strongestWindowByPair.values()].flatMap(candidate => {
      if (reference !== null && candidate.pair.a !== reference && candidate.pair.b !== reference) return [];
      const overall = validPairs.find(item => item.a === candidate.pair.a && item.b === candidate.pair.b);

      return overall && candidate.pair.mae > overall.mae * 1.5 ? [{ ...candidate, excess: candidate.pair.mae - overall.mae }] : [];
    }).sort((a, b) => b.excess - a.excess)[0];

    if (strongestWindow) {
      const { pair, from, to } = strongestWindow;
      const detail = pair.result(gps)!;
      additional.unshift(pairFinding(type, { ...detail, mae: round(detail.mae)!, correlation: round(detail.correlation) },
        gps ? [null, null] : [round(pair.meanA), round(pair.meanB)], 'difference', { fact: 'window', from, to }));
    }

    const quality = recordings.flatMap((recording, device) => recording.quality.filter(issue => issue.type === type).map(issue => ({ ...issue, device })))
      .sort((a, b) => b.duration - a.duration).find(issue => {
        const start = issue.startMs + offsets[issue.device] * 1000;

        return start < endMs && start + issue.duration * 1000 > startMs;
      });

    if (quality) {
      const from = Math.max(0, (quality.startMs + offsets[quality.device] * 1000 - startMs) / 1000);
      const to = Math.min(duration, (quality.startMs + offsets[quality.device] * 1000 - startMs) / 1000 + quality.duration);
      additional.unshift(finding(type, 'quality', quality.kind, [quality.device], [values[quality.device]], { from, to }));
    }

    if (!gps && !quality) {
      const constants = allDevices.filter(device => counts[device] >= Math.min(expectedSamples, 60)
        && minima[device] === maxima[device]);

      if (constants.length) additional.unshift(finding(type, 'quality', 'stuck', constants, constants.map(device => values[device])));
    }

    extras.push(additional);
  }

  if (!hasSharedSamples) throw new Error('No usable paired sensor or GPS samples.');
  const candidates = [...summaries];

  for (let i = 0; extras.some(items => items.length > i) && candidates.length < BENCHMARK_ANALYSIS_MAX_FINDINGS; i++) {
    for (const items of extras) if (items[i] && candidates.length < BENCHMARK_ANALYSIS_MAX_FINDINGS) candidates.push(items[i]);
  }

  return { startMs, duration, stepSeconds, expectedSamples, offsets, alignment: alignments.map(item => item.status), metrics,
    findings: candidates.map((candidate, i) => ({ ...candidate, id: `F${i + 1}` })) };
}

/** Chart values use the same common clock as the evidence, including null gaps. */
export function benchmarkChartSamples(recordings: readonly BenchmarkRecording[], evidence: BenchmarkEvidence, type: string,
  from = 0, to = evidence.duration): { a: number; b: number | null; points: { x: number; y: number | null }[] }[] {
  const gps = type === BENCHMARK_GPS_METRIC;

  const series = gps ? evidence.metrics.find(metric => metric.type === type)?.pairs.map(pair => ({ a: pair.a, b: pair.b })) ?? []
    : recordings.map((_, a) => ({ a, b: null }));

  const step = Math.max(evidence.stepSeconds, Math.ceil((to - from) / 2400 / evidence.stepSeconds) * evidence.stepSeconds);

  return series.map(({ a, b }) => {
    const points: { x: number; y: number | null }[] = [];

    for (let x = Math.ceil(from / evidence.stepSeconds) * evidence.stepSeconds; x <= to; x += step) {
      const time = evidence.startMs + x * 1000;
      const index = recordings[a].indexAt(time - evidence.offsets[a] * 1000);
      let y: number | null;

      if (b === null) y = sample(recordings[a], type, index);
      else {
        const first = position(recordings[a], index);
        const second = position(recordings[b], recordings[b].indexAt(time - evidence.offsets[b] * 1000));
        y = first && second ? benchmarkGpsSeparation(first, second) : null;
      }

      points.push({ x, y });
    }

    return { a, b, points };
  });
}
