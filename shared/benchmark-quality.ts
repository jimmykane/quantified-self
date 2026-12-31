import type { ActivityInterface } from '@sports-alliance/sports-lib';
import { DataCadence, DataHeartRate } from '@sports-alliance/sports-lib/metrics';
import type { BenchmarkQualityIssue } from './app-event.interface';

function mean(data: number[]): number {
    return data.reduce((a, b) => a + b, 0) / data.length;
}

export function benchmarkPearsonCorrelation(x: number[], y: number[]): number {
    const n = x.length;
    const mux = mean(x);
    const muy = mean(y);

    let numerator = 0;
    let denomX = 0;
    let denomY = 0;

    for (let i = 0; i < n; i++) {
        const dx = x[i] - mux;
        const dy = y[i] - muy;
        numerator += dx * dy;
        denomX += dx * dx;
        denomY += dy * dy;
    }

    return numerator / Math.sqrt(denomX * denomY);
}

export function detectBenchmarkQualityIssues(
    activity: ActivityInterface,
    context?: Pick<BenchmarkQualityIssue, 'source' | 'deviceName'>,
    allowedTypes?: ReadonlySet<string>
): BenchmarkQualityIssue[] {
    const issues: BenchmarkQualityIssue[] = [];
    const streams = activity.getAllStreams().filter(stream => !allowedTypes || allowedTypes.has(stream.type));

    for (const s of streams) {
        const data = activity.getStreamData(s.type);

        if (!data || data.length === 0) continue;

        // 1. Dropouts (Zeros/Nulls)
        // Context aware: Speed/Power can be 0. HeartRate/Cadence usually shouldn't be 0 while moving.
        if ([DataHeartRate.type, 'HeartRate', DataCadence.type].includes(s.type)) {
            detectStreamDropouts(s.type, data, activity, issues, context);
        }

        // 2. Stuck Values
        detectStuckValues(s.type, data, activity, issues, context);
    }

    // 3. Cadence Lock (HR vs Cadence)
    const hrType = streams.find(stream => stream.type === DataHeartRate.type || stream.type === 'HeartRate')?.type;
    const hasCadence = streams.some(s => s.type === DataCadence.type);

    if (hrType && hasCadence) {
        try {
            const hr = activity.getStreamData(hrType);
            const cad = activity.getStreamData(DataCadence.type);

            if (hr && cad && hr.length > 0 && cad.length > 0) {
                detectCadenceLock(hr, cad, hrType, activity, issues, context);
            }
        } catch (e) {
            console.warn('Benchmark: Failed to retrieve HR/Cadence for lock check', e);
        }
    }

    return issues;
}

function detectStreamDropouts(
    type: string,
    data: (number | null)[],
    activity: ActivityInterface,
    issues: BenchmarkQualityIssue[],
    context?: Pick<BenchmarkQualityIssue, 'source' | 'deviceName'>
) {
    let zeroRun = 0;
    // 5 seconds threshold
    const threshold = 5;

    for (let i = 0; i < data.length; i++) {
        const val = data[i];

        if (val === 0 || val === null || val === undefined) {
            zeroRun++;
        } else {
            if (zeroRun > threshold) {
                issues.push({
                    type: 'dropout',
                    streamType: type,
                    description: `Signal dropout for ${zeroRun} seconds`,
                    severity: 'warning',
                    duration: zeroRun,
                    timestamp: new Date(activity.startDate.getTime() + (i - zeroRun) * 1000),
                    ...context
                });
            }

            zeroRun = 0;
        }
    }
}

function detectStuckValues(
    type: string,
    data: (number | null)[],
    activity: ActivityInterface,
    issues: BenchmarkQualityIssue[],
    context?: Pick<BenchmarkQualityIssue, 'source' | 'deviceName'>
) {
    // Exclude Temperature as it naturally changes very slowly
    if (type === 'Temperature') return;

    if (data.length < 60) return;
    let stuckRun = 0;
    const threshold = 60; // 60 seconds (1 minute) static to avoid false positives

    for (let i = 1; i < data.length; i++) {
        // Check exact equality.
        const val = data[i];
        const prev = data[i - 1];

        if (val !== null && prev !== null && val === prev && val !== 0) {
            stuckRun++;
        } else {
            if (stuckRun > threshold) {
                issues.push({
                    type: 'stuck',
                    streamType: type,
                    description: `Sensor stuck at ${data[i - 1]} for ${stuckRun} seconds`,
                    severity: 'warning',
                    duration: stuckRun,
                    timestamp: new Date(activity.startDate.getTime() + (i - stuckRun) * 1000),
                    ...context
                });
            }

            stuckRun = 0;
        }
    }
}

function detectCadenceLock(
    hr: (number | null)[],
    cad: (number | null)[],
    hrType: string,
    activity: ActivityInterface,
    issues: BenchmarkQualityIssue[],
    context?: Pick<BenchmarkQualityIssue, 'source' | 'deviceName'>
) {
    // Simple windowed correlation check
    // Check 1-minute windows
    const windowSize = 60;
    const step = 30;
    const limit = Math.min(hr.length, cad.length);

    for (let i = 0; i < limit - windowSize; i += step) {
        const hrWindow: number[] = [];
        const cadWindow: number[] = [];

        // Build non-null windows
        for (let j = 0; j < windowSize; j++) {
            const h = hr[i + j];
            const c = cad[i + j];

            if (h != null && c != null && h > 0 && c > 0) {
                hrWindow.push(h);
                cadWindow.push(c);
            }
        }

        if (hrWindow.length < windowSize * 0.5) continue; // Need 50% data

        const corr = benchmarkPearsonCorrelation(hrWindow, cadWindow);

        if (corr > 0.95) {
            const avgDiff = mean(hrWindow.map((h, idx) => Math.abs(h - cadWindow[idx])));

            if (avgDiff < 10) {
                issues.push({
                    type: 'cadence_lock',
                    streamType: hrType,
                    description: `Possible cadence lock detected (Correlation ${corr.toFixed(2)})`,
                    severity: 'warning',
                    duration: windowSize,
                    timestamp: new Date(activity.startDate.getTime() + i * 1000),
                    ...context
                });
                // Skip ahead a bit to avoid flooding
                i += 60;
            }
        }
    }
}
