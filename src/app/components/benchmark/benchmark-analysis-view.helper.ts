import { DataAltitude, DataDuration, type UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import { formatUnitAwareDataValue } from '@shared/unit-aware-display';
import { BENCHMARK_GPS_METRIC, BENCHMARK_TOTAL_METRICS, type BenchmarkFinding, type BenchmarkSavedAnalysis } from '@shared/benchmark-analysis';
import { benchmarkChartSamples, type BenchmarkRecording } from '@shared/benchmark-group-evidence';
import type { EventChartPanelModel } from '../../helpers/event-echarts-data.helper';
import { hasEventChartValueDependentUnit } from '../../helpers/event-echarts-style.helper';
import { resolveUnitAwareDisplayFromValue } from '@shared/unit-aware-display';

export interface BenchmarkDeviceDisplay { id: string; label: string; color: string; }

export interface BenchmarkFindingDisplay { finding: BenchmarkFinding; title: string; detail: string; interpretation: string; }

export function benchmarkDisplayType(type: string): string {
  return type === BENCHMARK_GPS_METRIC ? DataAltitude.type : type;
}

export function benchmarkNumber(type: string, value: number | null, units: UserUnitSettingsInterface): string {
  return value === null ? 'Unavailable' : formatUnitAwareDataValue(benchmarkDisplayType(type), value, units, { stripRepeatedUnit: true }) ?? 'Unavailable';
}

export function benchmarkTime(seconds: number, units: UserUnitSettingsInterface): string {
  return formatUnitAwareDataValue(DataDuration.type, seconds, units, { stripRepeatedUnit: true }) ?? '';
}

export function replaceBenchmarkAliases(text: string, devices: readonly BenchmarkDeviceDisplay[]): string {
  return text.replace(/\bD(10|[1-9])\b/gi, (alias, index: string) => devices[Number(index) - 1]?.label ?? alias);
}

export function buildBenchmarkFindingDisplays(result: BenchmarkSavedAnalysis, devices: readonly BenchmarkDeviceDisplay[], units: UserUnitSettingsInterface): BenchmarkFindingDisplay[] {
  const evidence = result.evidence;
  const explanations = new Map(result.interpretation.findings.map(item => [item.id, item.interpretation]));
  const ordered = result.interpretation.findings.map(item => item.id);
  const lookup = new Map(evidence.findings.map(finding => [finding.id, finding]));

  return ordered.flatMap(id => {
    const finding = lookup.get(id);

    if (!finding) return [];
    const names = finding.devices.map(index => devices[index]?.label ?? `D${index + 1}`);

    const title = finding.fact === 'coverage' ? `${finding.type} · coverage`
      : finding.fact === 'window' ? `${finding.type} · ${names.join(' / ')} · interval`
      : finding.fact === 'pair' ? `${finding.type} · ${names.join(' / ')}`
      : finding.fact === 'dropout' ? `${finding.type} · signal dropout`
      : finding.fact === 'stuck' ? `${finding.type} · constant signal`
      : finding.fact === 'cadence_lock' ? `${finding.type} · possible cadence lock`
      : `${finding.type} · session comparison`;

    const details = finding.devices.flatMap((_, i) => {
      const value = finding.values[i];

      if (finding.type === BENCHMARK_GPS_METRIC && finding.fact !== 'coverage' && value === null && finding.mae !== null) return [];

      const formatted = finding.fact === 'coverage' && value !== null
        ? `${(value / evidence.expectedSamples * 100).toFixed(1)}% valid`
        : benchmarkNumber(finding.type, value, units);

      return [`${names[i]}: ${formatted}`];
    });

    if (finding.fact === 'coverage' && result.reference !== null && !BENCHMARK_TOTAL_METRICS.includes(finding.type)
      && !evidence.metrics.find(metric => metric.type === finding.type)?.pairs.some(pair => pair.a === result.reference || pair.b === result.reference)) {
      details.unshift(`${devices[result.reference]?.label ?? 'Reference'} has no matching readings for this metric`);
    }

    if (finding.mae !== null) details.push(`${finding.type === BENCHMARK_GPS_METRIC ? 'Average separation' : 'Average absolute difference'} ${benchmarkNumber(finding.type, finding.mae, units)}`);

    if (finding.correlation !== null) details.push(`Correlation ${finding.correlation.toFixed(2)}`);

    if (finding.count !== null) details.push(`${finding.count.toLocaleString()} ${finding.fact === 'summary' || finding.fact === 'coverage' ? 'shared' : 'matching'} readings`);
    const fallback = result.interpretation.metrics.find(metric => metric.type === finding.type)?.interpretation ?? '';

    return [{ finding, title, detail: details.join(' · '), interpretation: replaceBenchmarkAliases(explanations.get(id) ?? fallback, devices) }];
  });
}

export function relatedBenchmarkFindings(active: BenchmarkFinding, findings: readonly BenchmarkFindingDisplay[]): BenchmarkFindingDisplay[] {
  return findings.flatMap(item => {
    if (item.finding.id === active.id) return [];
    const sameMetric = item.finding.type === active.type;
    const overlapping = item.finding.from !== null && active.from !== null && item.finding.to! > active.from && active.to! > item.finding.from;
    const sameDevice = item.finding.devices.some(device => active.devices.includes(device));
    const score = (sameMetric ? 2 : 0) + (overlapping ? 4 : 0) + (sameDevice ? 1 : 0);

    return score ? [{ item, score }] : [];
  }).sort((a, b) => b.score - a.score).slice(0, 3).map(item => item.item);
}

export function buildBenchmarkAnalysisChart(recordings: readonly BenchmarkRecording[], result: BenchmarkSavedAnalysis,
  devices: readonly BenchmarkDeviceDisplay[], type: string, units: UserUnitSettingsInterface,
  range: { start: number; end: number } | null): EventChartPanelModel | null {
  const displayType = benchmarkDisplayType(type);
  const unit = hasEventChartValueDependentUnit(displayType) ? '' : resolveUnitAwareDisplayFromValue(displayType, 0, units)?.unit ?? '';
  const start = range?.start ?? 0, end = range?.end ?? result.evidence.duration;
  const series = benchmarkChartSamples(recordings, result.evidence, type, start, end).filter(item => item.points.some(point => point.y !== null));

  if (!series.length) return null;

  return { dataType: displayType, displayName: type, unit, colorGroupKey: type, minX: start, maxX: end,
    series: series.map(item => ({ id: `${type}:${item.a}:${item.b}`, activityID: item.b === null ? devices[item.a].id : `${devices[item.a].id}:${devices[item.b].id}`,
      activityName: item.b === null ? devices[item.a].label : `${devices[item.a].label} / ${devices[item.b].label}`,
      color: devices[item.a].color, lineStyle: item.b === null ? 'solid' : (item.b % 3 === 0 ? 'dotted' : item.b % 3 === 1 ? 'solid' : 'dashed'), streamType: displayType, displayName: type, unit,
      points: item.points.map(point => ({ ...point, time: point.x })) })) };
}
