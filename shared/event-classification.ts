export type EventTrainingClassification = 'standard' | 'benchmark';

type EventClassificationSource = { mergeType?: unknown; isMerge?: unknown };

export function classifyEventForTrainingMetrics(
    eventData: EventClassificationSource | null | undefined
): EventTrainingClassification {
    if (!eventData) {
        return 'standard';
    }

    const mergeType = typeof eventData.mergeType === 'string'
        ? eventData.mergeType.trim().toLowerCase()
        : '';

    if (mergeType === 'benchmark') {
        return 'benchmark';
    }

    if (mergeType === 'multi') {
        return 'standard';
    }

    if (eventData.isMerge === true) {
        return 'benchmark';
    }

    return 'standard';
}

export function isBenchmarkEventForTrainingMetrics(
    eventData: EventClassificationSource | null | undefined
): boolean {
    return isBenchmarkEvent(eventData);
}

/** Shared persistence-level benchmark classification for non-Training boundaries. */
export function isBenchmarkEvent(
    eventData: EventClassificationSource | null | undefined
): boolean {
    return classifyEventForTrainingMetrics(eventData) === 'benchmark';
}

/** Persisted comparison types accepted by AI benchmark analysis. */
export function isBenchmarkAnalysisEvent(eventData: EventClassificationSource | null | undefined): boolean {
    return !!eventData && (eventData.mergeType === 'benchmark' || (eventData.isMerge === true && !eventData.mergeType));
}
