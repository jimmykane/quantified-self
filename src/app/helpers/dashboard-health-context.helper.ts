import { projectLoadedHealthRange } from '@shared/health-query';
import type { UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import { HEALTH_METRIC_IDS, type HealthProvider } from '@shared/health';
import type { ActivityHealthRangeResult } from '@shared/activity-health';
import { isActivityHealthMetricId } from '@shared/activity-health';
import { sleepEvidenceSourceKey } from '@shared/nightly-hrv';
import type { SleepSession } from '@shared/sleep';
import type { HealthWorkspaceRangeLoad } from '../services/app.health.service';
import type { AppDashboardHealthMetricSettings } from '../models/app-user.interface';
import { HEALTH_WORKSPACE_SAMPLE_MAX_DAYS, buildHealthMetricWorkspaceView, buildHealthHrvPersonalRangeStatus, selectActivityHealthObservations, selectWorkoutWeightContextFallback, filterHealthRangeResultByProviders, type HealthWorkspaceWindow, type HealthWorkspaceSeries, formatHealthValue, opaqueHealthSeriesId } from './health-workspace.helper';
import { buildHealthChartModels, buildHealthHrvChartStatusOverlay, healthHrvChartStatusDescription } from './health-metric-chart.helper';
import { buildDashboardSleepTrendContext, resolveSleepTrendDate } from './dashboard-sleep-chart.helper';
import type { DashboardChartAvailability } from './dashboard-chart-availability.helper';
import { healthChartSourceChoice } from './chart-source.helper';
import { resolveHealthSourceKey, selectDefaultHealthSourceKey, type HealthSourceSelectionCandidate } from './health-source-selection.helper';
import { buildHealthHrvStabilityText } from './hrv-stability.helper';

export interface DashboardHealthEvidence {
    window: HealthWorkspaceWindow;
    health: HealthWorkspaceRangeLoad | null;
    history: HealthWorkspaceRangeLoad | null;
    activities: ActivityHealthRangeResult | null;
    sessions: SleepSession[];
    errors: string[];
    staleSources?: string[];
}

/** Apply the Health workspace filter locally before overview source selection. No extra reads. */
export function filterDashboardHealthEvidence(evidence: DashboardHealthEvidence, providers: readonly HealthProvider[]): DashboardHealthEvidence {
    if (!providers.length) return evidence;
    const allowed = new Set(providers);

    const filterLoad = (load: HealthWorkspaceRangeLoad | null): HealthWorkspaceRangeLoad | null => {
        if (!load) return null;
        const visibleProviders = load.providers.filter(provider => allowed.has(provider));
        const sampleBackedProviders = load.sampleBackedProviders.filter(provider => allowed.has(provider));

        return { ...load, result: filterHealthRangeResultByProviders(load.result, providers), providers: visibleProviders,
            sampleBackedProviders, hasMatchingSourceRecords: visibleProviders.length > 0, hasSampleBackedMetric: sampleBackedProviders.length > 0 };
    };

    return { ...evidence, health: filterLoad(evidence.health), history: filterLoad(evidence.history),
        sessions: evidence.sessions.filter(session => allowed.has(session.source.provider as HealthProvider)),
        activities: evidence.activities ? { ...evidence.activities, observations: evidence.activities.observations.filter(observation => allowed.has(observation.provider)) } : null };
}

export function buildDashboardHealthContext(evidence: DashboardHealthEvidence, settings: AppDashboardHealthMetricSettings, units: UserUnitSettingsInterface | null = null, preferredAccount?: string, providerFilter: readonly HealthProvider[] = [], nowMs = Date.now()) {
    const { window, health, history, activities } = evidence;

    const sessions = evidence.sessions.filter(session => {
        const date = resolveSleepTrendDate(session);

        return date && date >= window.startDate && date <= window.endDate;
    });

    const result = health?.result || projectLoadedHealthRange([], [], { startDate: window.startDate, endDate: window.endDate, metricIds: settings.metric === 'sleep' ? [] : [settings.metric], includeSamples: window.includeSamples }, {
        sourceRecordsComplete: true, samplesComplete: true, maximumSampleRangeDays: HEALTH_WORKSPACE_SAMPLE_MAX_DAYS,
    });

    const observations = activities && settings.metric !== 'sleep' && isActivityHealthMetricId(settings.metric)
        ? selectActivityHealthObservations(settings.metric, result, activities.observations) : [];

    const accountObservations = [...result.observations, ...(history?.result.observations || [])];

    // Source records can exist without a point the selected chart can draw (for
    // example a missing value, or a sample outside this window). Do not offer
    // those sources, or let them win the initial selection over real readings.
    const series = buildHealthMetricWorkspaceView(result, evidence.sessions, observations, units, window, accountObservations).series
        .map(series => ({ ...series, points: series.points.filter(point =>
            Number.isFinite(point.timestampMs) && point.timestampMs >= window.startTimeMs && point.timestampMs <= window.endTimeMs
            && (typeof point.value === 'number' ? Number.isFinite(point.value)
                : series.chartKind === 'step' && (typeof point.value === 'boolean' || typeof point.value === 'string' && point.value.trim().length > 0))) }))
        .filter(series => series.points.length > 0);

    const historySeries = history ? buildHealthMetricWorkspaceView(history.result, evidence.sessions, [], units, {}, accountObservations).series : [];

    const stabilityWindow = {
        ...window,
        readComplete: health?.result.pageInfo.sourceRecordAggregateComplete === true
            && !evidence.errors.some(source => source === 'Health readings' || source === 'Sleep readings'),
    };

    const charts = buildHealthChartModels(series, window.startTimeMs, window.endTimeMs, units).map(model => {
        const previous = historySeries.find(item => item.id === model.series.id);
        const points = new Map<string, HealthWorkspaceSeries['points'][number]>();

        for (const point of [...(previous?.points || []), ...model.series.points])
            points.set(`${point.timestampMs}:${point.calendarDate}`, point);

        // A failed/truncated baseline read must not masquerade as a complete personal range.
        const status = settings.metric === HEALTH_METRIC_IDS.HeartRateVariability && history && !history.limitReached
            ? buildHealthHrvPersonalRangeStatus({ ...model.series, points: [...points.values()].sort((a, b) => a.timestampMs - b.timestampMs) }, window.endTimeMs, units, model.series.points.map(point => point.timestampMs), window.startTimeMs, nowMs) : null;

        const latest = model.series.points.at(-1);

        return { key: model.series.id, model, status, statusOverlay: buildHealthHrvChartStatusOverlay(status), statusDescription: healthHrvChartStatusDescription(status),
            hrvStabilityText: buildHealthHrvStabilityText(model.series, stabilityWindow, nowMs),
            latestValueText: latest ? formatHealthValue(model.series.metricId, latest.value, model.series.unit, model.series.nativeOnly, units) : '—' };
    });

    const sleepSources = [...new Set(sessions.map(sleepEvidenceSourceKey))].sort().flatMap(key => {
        const session = sessions.find(item => sleepEvidenceSourceKey(item) === key)!;
        const context = buildDashboardSleepTrendContext(sessions.filter(item => sleepEvidenceSourceKey(item) === key));

        if (!context.hasRealPoints) return [];
        const provider = session.source.provider as HealthProvider;
        const label = context.latestPoint!.providerLabel;

        return [{ key, provider, label, points: context.points.filter(point => !point.isPlaceholder).map(point => ({
            value: point.totalSeconds, timestampMs: point.endTimeMs, calendarDate: point.sleepDate,
        })) }];
    });

    const sources = settings.metric === 'sleep' ? sleepSources.map(source => {
        const providerSources = sleepSources.filter(item => item.provider === source.provider);
        const providerIndex = providerSources.findIndex(item => item.key === source.key);
        const label = providerSources.length > 1 ? `${source.label} · Account ${providerIndex + 1}` : source.label;

        return { key: source.key, provider: source.provider, label, shortLabel: label, sourceLabel: label, detail: 'Sleep overview' };
    }) : charts.map(chart => ({ ...healthChartSourceChoice(chart.model.series), provider: chart.model.series.provider }));

    const allowed = providerFilter.length ? sources.filter(source => providerFilter.includes(source.provider)) : sources;

    const preferred = settings.metric === HEALTH_METRIC_IDS.HeartRateVariability && preferredAccount
        ? allowed.filter(source => charts.find(chart => chart.key === source.key)?.model.series.sourceSelectionKey === preferredAccount) : [];

    const eligible = preferred.length ? preferred : allowed;

    const candidates: HealthSourceSelectionCandidate[] = settings.metric === 'sleep'
        ? sleepSources.map(source => ({ ...source, metricId: HEALTH_METRIC_IDS.SleepDuration }))
        : charts.map(chart => ({ ...chart.model.series, key: chart.key }));

    const eligibleKeys = new Set(eligible.map(source => source.key));
    const defaultKey = selectDefaultHealthSourceKey(candidates.filter(candidate => eligibleKeys.has(candidate.key)));
    const initial = eligible.find(source => source.key === defaultKey) || eligible[0];
    const missingFilteredSource = !settings.sourceKey && providerFilter.length > 0 && !initial;
    // Existing Dashboard Sleep tiles use the legacy raw key. Health preferences
    // store its opaque alias; both resolve to the exact same account, never a fallback.
    const pinnedKey = settings.sourceKey ? resolveHealthSourceKey(candidates, settings.sourceKey) : null;

    const pinnedSource = settings.sourceKey ? sources.find(source => source.key === pinnedKey
        || settings.metric === 'sleep' && opaqueHealthSeriesId(source.key) === settings.sourceKey) : undefined;

    const selectedKey = settings.sourceKey ? pinnedSource?.key || settings.sourceKey : initial?.key || null;
    const selected = charts.find(chart => chart.key === selectedKey) || null;

    const sleep = buildDashboardSleepTrendContext(sessions.filter(session => sleepEvidenceSourceKey(session) === selectedKey), {
        sleepWindow: { startMs: window.startTimeMs, endMs: window.endTimeMs }, nowMs: window.endTimeMs,
    });

    const hasData = settings.metric === 'sleep' ? sleep.hasRealPoints === true : !!selected?.model.displayedPointCount;
    const missingSource = !!settings.sourceKey && !pinnedSource;
    const sampleOnly = !window.includeSamples && !!health?.hasSampleBackedMetric && !hasData;

    const sampleRangeLimited = sampleOnly || (settings.metric !== HEALTH_METRIC_IDS.HeartRate
        && (selected?.model.series.sampleBased === true || !hasData && !!health?.hasSampleBackedMetric));

    const limited = !!health?.limitReached || activities?.complete === false;

    const notices = [...evidence.errors.map(source => evidence.staleSources?.includes(source)
        ? `${source} could not be refreshed. Previous readings are shown. Try again.`
        : `${source} could not be loaded. Try again.`),
        ...(limited ? ['Some readings could not fit in this view. Choose a shorter period to see more detail.'] : []),
        ...(health?.result.pageInfo.sampleRevisionMismatchCount ? ['Some readings are updating at their source. The available readings are shown.'] : [])];

    if (settings.metric === HEALTH_METRIC_IDS.BodyWeight && health && activities) {
        const fallback = selectWorkoutWeightContextFallback(health.result, activities.observations, [], units);

        if (fallback)
            notices.push(`Latest workout profile weight: ${fallback.valueText} · ${fallback.sourceLabel} · ${fallback.observedText}. This is profile context, not a weigh-in.`);
    }

    const unavailable = evidence.errors.length > 0 || limited;

    const availability: DashboardChartAvailability = {
        state: hasData ? 'ready' : unavailable ? 'error' : 'no-data', hasData,
        label: hasData ? 'Ready with your data' : unavailable ? 'Some data unavailable' : sampleOnly ? 'Choose a shorter period' : 'No data in this period',
        reason: hasData ? 'Recorded readings are available.' : missingFilteredSource ? 'No readings from the Health source filter in this period. Choose another source or period.' : missingSource ? 'The selected source and reading have no data in this period. Choose another period or source.'
            : sampleOnly ? 'Detailed readings are available without a daily summary. Choose 90 days or less.'
                : unavailable ? notices.join(' ') : 'No matching readings were found in this period.',
    };

    return { window, sources, selectedKey, selected, sleep, hasData, missingSource, sampleOnly, sampleRangeLimited, notices, failedSources: evidence.errors.length, availability };
}

export type DashboardHealthContext = ReturnType<typeof buildDashboardHealthContext>;
