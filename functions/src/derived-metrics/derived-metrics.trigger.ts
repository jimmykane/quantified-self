import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import * as logger from 'firebase-functions/logger';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { getUserDeletionGuardState } from '../shared/user-deletion-guard';
import { hasDerivedMetricSourceChange, hasDerivedMetricsHealthSource, type DerivedMetricSource } from './derived-metrics-source-change';

const DERIVED_METRICS_SOURCE_TRIGGER_MEMORY = '512MiB';

// Share warm instances across I/O waits without lowering the existing burst instance ceiling.
// Calculation workers retain their own concurrency and memory limits.
const DERIVED_METRICS_SOURCE_TRIGGER_CONCURRENCY = 5;
const RECENT_SOURCE_EVENT_TTL_MS = 15 * 60_000;
const MAX_RECENT_SOURCE_EVENTS = 1024;
const recentSourceEvents = new Map<string, number>();

async function dispatchSourceWrite(
    event: Parameters<Parameters<typeof onDocumentWritten>[1]>[0],
    source: DerivedMetricSource,
): Promise<void> {
    // Eventarc can redeliver a successful invocation after the ingress bucket closes.
    // The trigger kind and CloudEvent source/ID identify the exact delivery.
    const eventKey = event.id && event.source ? JSON.stringify([source, event.source, event.id]) : undefined;

    if (eventKey && (recentSourceEvents.get(eventKey) ?? 0) > Date.now()) return;

    const uid = `${event.params?.uid || ''}`.trim();

    if (!uid) {
        return;
    }

    const beforeExists = !!event.data?.before?.exists;
    const afterExists = !!event.data?.after?.exists;

    if (!beforeExists && !afterExists) {
        return;
    }

    const isDeletion = beforeExists && !afterExists;
    // Only Health needs deleted data before the guard, to ignore irrelevant records without a lookup.
    const before = isDeletion && source !== 'health' ? undefined : event.data?.before?.data?.();
    const after = afterExists ? event.data?.after?.data?.() : undefined;

    // Preparation only reserves the import. Owner edits made during it are projected below.
    if (source === 'training-load' && after?.sourceWritePending &&
        (!before || !hasDerivedMetricSourceChange(source, before, after)) && !Object.keys(after.controls ?? {}).length) return;

    // Creates, updates, and deletes can all change the derived comparison.
    if (beforeExists && afterExists && !hasDerivedMetricSourceChange(
        source, before, after,
    )) {
        return;
    }

    if (source === 'health' && !hasDerivedMetricsHealthSource(before, after)) return;

    if (isDeletion) {
        // Account cleanup emits one delivery per deleted document. Avoid loading cache/calculation code for it.
        const { firestore } = await import('firebase-admin');
        const deletionGuard = await getUserDeletionGuardState(firestore(), uid);

        if (deletionGuard.shouldSkip) {
            logger.info('[derived-metrics] Skipping ingress enqueue because user deletion is in progress or user root is missing.', {
                uid, source,
                sourceId: event.params?.eventId ?? event.params?.activityId ?? event.params?.sleepSessionId ?? event.params?.sourceRecordId,
                userExists: deletionGuard.userExists,
                deletionInProgress: deletionGuard.deletionInProgress,
            });

            return;
        }
    }

    // No-op deliveries must not load Sports Lib, cache builders or Cloud Tasks.
    // Import failures propagate to the trigger's existing retry policy.
    const { handleDerivedMetricsSourceWrite } = await import('./derived-metrics-source-handler');
    await handleDerivedMetricsSourceWrite(event, source);

    // Cache only successful handling. Failures still propagate to Eventarc for retry.
    if (eventKey) {
        recentSourceEvents.delete(eventKey);

        if (recentSourceEvents.size >= MAX_RECENT_SOURCE_EVENTS) {
            const oldest = recentSourceEvents.keys().next().value;

            if (oldest !== undefined) recentSourceEvents.delete(oldest);
        }

        recentSourceEvents.set(eventKey, Date.now() + RECENT_SOURCE_EVENT_TTL_MS);
    }
}

export const onDashboardDerivedMetricsEventWrite = onDocumentWritten({
    region: FUNCTIONS_MANIFEST.ensureDerivedMetrics.region,
    document: 'users/{uid}/events/{eventId}',
    memory: DERIVED_METRICS_SOURCE_TRIGGER_MEMORY,
    maxInstances: 50,
    concurrency: DERIVED_METRICS_SOURCE_TRIGGER_CONCURRENCY,
    retry: true,
}, event => dispatchSourceWrite(event, 'event'));

export const onDashboardDerivedMetricsActivityWrite = onDocumentWritten({
    region: FUNCTIONS_MANIFEST.ensureDerivedMetrics.region,
    document: 'users/{uid}/activities/{activityId}',
    memory: DERIVED_METRICS_SOURCE_TRIGGER_MEMORY,
    maxInstances: 50,
    concurrency: DERIVED_METRICS_SOURCE_TRIGGER_CONCURRENCY,
    retry: true,
}, event => dispatchSourceWrite(event, 'activity'));

export const onDashboardDerivedMetricsSleepWrite = onDocumentWritten({
    region: FUNCTIONS_MANIFEST.ensureDerivedMetrics.region,
    document: 'users/{uid}/sleepSessions/{sleepSessionId}',
    memory: DERIVED_METRICS_SOURCE_TRIGGER_MEMORY,
    maxInstances: 50,
    concurrency: DERIVED_METRICS_SOURCE_TRIGGER_CONCURRENCY,
    retry: true,
}, event => dispatchSourceWrite(event, 'sleep'));

export const onDashboardDerivedMetricsHealthWrite = onDocumentWritten({
    region: FUNCTIONS_MANIFEST.ensureDerivedMetrics.region,
    document: 'users/{uid}/healthSourceRecords/{sourceRecordId}',
    memory: DERIVED_METRICS_SOURCE_TRIGGER_MEMORY,
    maxInstances: 50,
    concurrency: DERIVED_METRICS_SOURCE_TRIGGER_CONCURRENCY,
    retry: true,
}, event => dispatchSourceWrite(event, 'health'));

export const onTrainingLoadMetadataWrite = onDocumentWritten({
    region: FUNCTIONS_MANIFEST.ensureDerivedMetrics.region,
    document: 'users/{uid}/events/{eventId}/metaData/trainingLoad',
    memory: DERIVED_METRICS_SOURCE_TRIGGER_MEMORY,
    maxInstances: 50,
    concurrency: DERIVED_METRICS_SOURCE_TRIGGER_CONCURRENCY,
    retry: true,
}, event => dispatchSourceWrite(event, 'training-load'));
