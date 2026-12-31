import { Injectable } from '@angular/core';
import { ActivityInterface } from '@sports-alliance/sports-lib';
import { DataPositionInterface } from '@sports-alliance/sports-lib';
import { BenchmarkResult, BenchmarkOptions, BenchmarkQualityIssue } from '@shared/app-event.interface';
import { benchmarkGpsSeparation } from '@shared/benchmark-group-evidence';
import { benchmarkPearsonCorrelation, detectBenchmarkQualityIssues } from '@shared/benchmark-quality';
import {
    DataLatitudeDegrees,
    DataLongitudeDegrees,
    DataDistance,
    DataGradeAdjustedSpeed,
    DataVerticalSpeed,
    DataPace,
    DataAscent,
    DataDescent,
    DataGradeAdjustedPace,
} from '@sports-alliance/sports-lib';

export const BENCHMARK_NO_OVERLAP_MESSAGE = 'Activities do not overlap in time.';

export class BenchmarkNoOverlapError extends Error {
    constructor() {
        super(BENCHMARK_NO_OVERLAP_MESSAGE);
        this.name = 'BenchmarkNoOverlapError';
    }
}

export class BenchmarkNoSharedDataError extends Error {
    constructor() {
        super('No usable shared measurements. Choose recordings with overlapping sensor or GPS samples.');
        this.name = 'BenchmarkNoSharedDataError';
    }
}

@Injectable({
    providedIn: 'root'
})
export class AppBenchmarkService {

    /**
     * Stream types to exclude from per-point benchmarking.
     * These are either:
     * - Handled separately (GNSS position streams)
     * - Derived/calculated rather than raw sensor data
     * - Cumulative totals (not suitable for per-point comparison)
     */
    private static readonly EXCLUDED_STREAM_TYPES = new Set([
        DataLatitudeDegrees.type,           // Handled by GNSS comparison
        DataLongitudeDegrees.type,          // Handled by GNSS comparison
        DataDistance.type,           // Compared as totalDistanceDifference in GNSS metrics
        'Grade',                     // Derived from altitude + distance
        DataGradeAdjustedSpeed.type, // Calculated from speed + grade
        DataVerticalSpeed.type,      // Derived from altitude changes
        DataPace.type,               // Inverse of speed (redundant)
        'SWOLF',                     // Calculated (strokes + time)
        'FormPower',                 // Algorithm-based (Stryd-specific)
        'RunningEconomy',            // Calculated metric
        DataAscent.type,             // Cumulative total
        DataDescent.type,            // Cumulative total
        DataGradeAdjustedPace.type,  // Calculated metric
    ]);

    constructor() { }

    /**
     * Generates a benchmark report comparing a Reference activity against a Test activity.
     */
    async generateBenchmark(reference: ActivityInterface, test: ActivityInterface, options: BenchmarkOptions = { autoAlignTime: true }): Promise<BenchmarkResult> {
        console.log('AppBenchmarkService: generateBenchmark started', { referenceId: reference.getID(), testId: test.getID() });
        // 1. alignment
        const startA = reference.startDate.getTime();
        const endA = reference.endDate.getTime();
        const startB = test.startDate.getTime();
        const endB = test.endDate.getTime();

        const sharedStart = Math.max(startA, startB);
        const sharedEnd = Math.min(endA, endB);

        if (sharedEnd <= sharedStart) {
            console.info('AppBenchmarkService: No overlap found');
            throw new BenchmarkNoOverlapError();
        }

        // Auto-Alignment
        let testActivityToUse = test;
        let timeOffset = 0;
        let alignmentApplied = false;

        if (options.autoAlignTime) {
            timeOffset = this.findBestTimeOffset(reference, test, sharedStart, sharedEnd);

            if (timeOffset !== 0) {
                testActivityToUse = createOffsetActivity(test, timeOffset);
                alignmentApplied = true;
            }
        }

        console.log('AppBenchmarkService: overlaps', { sharedStart, sharedEnd, diff: sharedEnd - sharedStart, offset: timeOffset });

        // 2. Setup Result Skeleton
        const result: BenchmarkResult = {
            referenceId: reference.getID() || 'unknown_ref',
            testId: test.getID() || 'unknown_test',
            referenceName: reference.creator?.name || 'Device A',
            testName: test.creator?.name || 'Device B',
            timestamp: new Date(),
            metrics: {
                gnss: null,
                streamMetrics: {}
            }
        };

        // 3. Identify Common Streams (excluding derived/calculated types)
        const streamsA = reference.getAllStreams().map(s => s.type);
        const streamsB = testActivityToUse.getAllStreams().map(s => s.type);

        const commonTypes = streamsA.filter(type =>
            streamsB.includes(type) &&
            !AppBenchmarkService.EXCLUDED_STREAM_TYPES.has(type)
        );

        // Initialize diff streams for common types
        // Initialize diff streams for common types (removed for optimization)

        const gnssDeviations: number[] = [];
        const streamValues: { [type: string]: { a: number[], b: number[] } } = {};
        commonTypes.forEach(type => streamValues[type] = { a: [], b: [] });

        // 4. Co-Stream Iteration (1 second resolution)
        // We iterate by 1000ms steps
        let iteration = 0;

        for (let t = sharedStart; t <= sharedEnd; t += 1000) {
            iteration++;

            if (iteration % 1000 === 0) {
                console.log(`AppBenchmarkService: Iteration ${iteration}, t=${t}`);
            }

            const date = new Date(t);

            // GNSS Comparison
            const posA = this.getPositionAtTime(reference, date);
            const posB = this.getPositionAtTime(testActivityToUse, date);

            if (posA && posB) {
                const deviation = this.haversineDistance(posA.latitudeDegrees, posA.longitudeDegrees, posB.latitudeDegrees, posB.longitudeDegrees);
                gnssDeviations.push(deviation);
            }

            // Stream Comparisons
            commonTypes.forEach(type => {
                const valA = this.getValueAtTime(reference, type, date);
                const valB = this.getValueAtTime(testActivityToUse, type, date);

                if (valA !== null && valB !== null) {
                    streamValues[type].a.push(valA);
                    streamValues[type].b.push(valB);
                }
            });
        }

        // 5. Calculate GNSS Metrics
        if (gnssDeviations.length > 0) {
            gnssDeviations.sort((a, b) => a - b);
            result.metrics.gnss = { cep50: 0, cep95: 0, maxDeviation: 0, rmse: 0, totalDistanceDifference: 0 };
            result.metrics.gnss.cep50 = gnssDeviations[Math.floor(gnssDeviations.length * 0.50)];
            result.metrics.gnss.cep95 = gnssDeviations[Math.floor(gnssDeviations.length * 0.95)];
            result.metrics.gnss.maxDeviation = gnssDeviations[gnssDeviations.length - 1];
            result.metrics.gnss.meanDeviation = this.mean(gnssDeviations);
            result.metrics.gnss.meanAbsoluteError = result.metrics.gnss.meanDeviation;
            result.metrics.gnss.rmse = Math.sqrt(gnssDeviations.reduce((acc, val) => acc + (val * val), 0) / gnssDeviations.length);

            // Total Distance
            // Total Distance
            let distA = 0;
            let distB = 0;

            try {
                const distAStream = reference.getStreamData('Distance');

                if (distAStream && distAStream.length > 0) {
                    distA = (distAStream.filter(v => v !== null).pop() || 0);
                }
            } catch { /* ignore */ }

            try {
                const distBStream = test.getStreamData('Distance');

                if (distBStream && distBStream.length > 0) {
                    distB = (distBStream.filter(v => v !== null).pop() || 0);
                }
            } catch { /* ignore */ }

            result.metrics.gnss.totalDistanceDifference = Math.abs(distA - distB);
        }

        // 6. Calculate Stream Metrics
        commonTypes.forEach(type => {
            const vals = streamValues[type];

            if (vals.a.length > 1) { // Need at least 2 points for correlation
                const correlation = this.pearsonCorrelation(vals.a, vals.b);
                result.metrics.streamMetrics[type] = {
                    sourceA_mean: this.mean(vals.a),
                    sourceB_mean: this.mean(vals.b),
                    meanDeviation: this.meanDeviation(vals.a, vals.b),
                    pearsonCorrelation: Number.isFinite(correlation) ? correlation : null,
                    meanAbsoluteError: this.meanAbsoluteError(vals.a, vals.b),
                    rootMeanSquareError: this.rmse(vals.a, vals.b)
                };
            }
        });

        if (!result.metrics.gnss && Object.keys(result.metrics.streamMetrics).length === 0) {
            throw new BenchmarkNoSharedDataError();
        }

        // 7. Quality Issues & Metadata
        const issuesRef = this.detectQualityIssues(reference, {
            source: 'reference',
            deviceName: result.referenceName
        });

        const issuesTest = this.detectQualityIssues(test, {
            source: 'test',
            deviceName: result.testName
        }); // Use original test activity for artifact detection

        result.timeOffsetSeconds = timeOffset;
        result.alignmentApplied = alignmentApplied;
        result.qualityIssues = [...issuesRef, ...issuesTest];

        return result;
    }

    // --- Helpers ---

    private getPositionAtTime(activity: ActivityInterface, date: Date): DataPositionInterface | null {
        const index = activity.getDateIndex(date);

        if (!Number.isInteger(index) || index < 0) return null;

        const streams = activity.getAllStreams().map(s => s.type);

        if (!streams.includes('Latitude') || !streams.includes('Longitude')) return null;

        const latStream = activity.getStreamData('Latitude');
        const longStream = activity.getStreamData('Longitude');

        // Check bounds
        if (!latStream || !longStream || index >= latStream.length || index >= longStream.length) return null;

        const lat = latStream[index];
        const lng = longStream[index];

        if (typeof lat !== 'number' || !Number.isFinite(lat) || Math.abs(lat) > 90
            || typeof lng !== 'number' || !Number.isFinite(lng) || Math.abs(lng) > 180) return null;

        return { latitudeDegrees: lat, longitudeDegrees: lng } as DataPositionInterface;
    }

    private getValueAtTime(activity: ActivityInterface, type: string, date: Date): number | null {
        const index = activity.getDateIndex(date);

        if (!Number.isInteger(index) || index < 0) return null;

        const stream = activity.getStreamData(type);

        if (!stream || index >= stream.length) return null;

        const value = stream[index];

        return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }

    // Math Helpers
    private mean(data: number[]): number {
        return data.reduce((a, b) => a + b, 0) / data.length;
    }

    private meanAbsoluteError(a: number[], b: number[]): number {
        return a.reduce((acc, val, i) => acc + Math.abs(val - b[i]), 0) / a.length;
    }

    private meanDeviation(a: number[], b: number[]): number {
        return a.reduce((acc, val, i) => acc + (b[i] - val), 0) / a.length;
    }

    private rmse(a: number[], b: number[]): number {
        return Math.sqrt(a.reduce((acc, val, i) => acc + Math.pow(val - b[i], 2), 0) / a.length);
    }

    private pearsonCorrelation(x: number[], y: number[]): number {
        return benchmarkPearsonCorrelation(x, y);
    }

    private haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
        return benchmarkGpsSeparation([lat1, lon1], [lat2, lon2]);
    }

    private findBestTimeOffset(reference: ActivityInterface, test: ActivityInterface, sharedStart: number, sharedEnd: number, maxShiftSeconds: number = 15): number {
        // Prefer Speed, fallback to Altitude
        const refStreams = reference.getAllStreams().map(s => s.type);
        const testStreams = test.getAllStreams().map(s => s.type);

        const hasSpeed = refStreams.includes('Speed') && testStreams.includes('Speed');
        const hasAltitude = refStreams.includes('Altitude') && testStreams.includes('Altitude');

        const type = hasAltitude ? 'Altitude' : (hasSpeed ? 'Speed' : null);

        if (!type) return 0;

        // Take a representative sample (middle 5 mins or full duration if shorter)
        const duration = sharedEnd - sharedStart;
        const sampleDur = Math.min(300 * 1000, duration); // 5 mins
        const sampleStart = sharedStart + (duration - sampleDur) / 2;
        const sampleEnd = sampleStart + sampleDur;

        // Sample data at 1Hz
        const refData: number[] = [];

        // Get Reference data
        for (let t = sampleStart; t <= sampleEnd; t += 1000) {
            const v = this.getValueAtTime(reference, type, new Date(t));
            refData.push(typeof v === 'number' ? v : 0);
        }

        // Search window
        let bestCorrelation = -2; // Pearson is between -1 and 1
        let bestOffset = 0;

        for (let offset = -maxShiftSeconds; offset <= maxShiftSeconds; offset++) {
            const currentTestData: number[] = [];

            for (let t = sampleStart; t <= sampleEnd; t += 1000) {
                // Apply offset to test time lookup
                const v = this.getValueAtTime(test, type, new Date(t - (offset * 1000)));
                currentTestData.push(typeof v === 'number' ? v : 0);
            }

            const corr = this.pearsonCorrelation(refData, currentTestData);

            if (corr > bestCorrelation) {
                bestCorrelation = corr;
                bestOffset = offset;
            }
        }

        console.log(`Time Alignment (${type}): Found best offset ${bestOffset}s with correlation ${bestCorrelation}`);

        return bestOffset;
    }

    detectQualityIssues(
        activity: ActivityInterface,
        context?: Pick<BenchmarkQualityIssue, 'source' | 'deviceName'>
    ): BenchmarkQualityIssue[] {
        return detectBenchmarkQualityIssues(activity, context);
    }
}

/**
 * Wraps an activity to apply a time offset to all data requests.
 * We rely on intercepting getDateIndex, because AppBenchmarkService uses it to query data/position.
 */
export function createOffsetActivity(activity: ActivityInterface, offsetSeconds: number): ActivityInterface {
    if (offsetSeconds === 0) return activity;

    // Use a proxy to intercept getDateIndex
    return new Proxy(activity, {
        get(target, prop, receiver) {
            if (prop === 'getDateIndex') {
                return (date: Date) => {
                    // Usage: service calls getDateIndex(queryTime)
                    // We want to return data from (queryTime - offset)
                    // So we delegate to target.getDateIndex(queryTime - offset)
                    const shiftedDate = new Date(date.getTime() - (offsetSeconds * 1000));

                    return target.getDateIndex(shiftedDate);
                };
            }

            return Reflect.get(target, prop, receiver);
        }
    });
}

/**
 * Wraps an activity to apply a time offset to all data requests.
 * We rely on intercepting getDateIndex, because AppBenchmarkService uses it to query data/position.
 */
