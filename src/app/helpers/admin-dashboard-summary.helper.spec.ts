import { describe, expect, it } from 'vitest';
import type { MaintenanceStatus, QueueStats } from '../services/admin.service';
import type { ChangelogPost } from '../services/app.whats-new.service';
import {
    buildAdminDashboardChangelogSummary,
    buildAdminDashboardHealthSummary,
    buildAdminDashboardMaintenanceCards,
    buildAdminDashboardQueueRows,
    formatAdminDashboardDuration,
} from './admin-dashboard-summary.helper';

describe('admin-dashboard-summary helper', () => {
    it('labels history lifetime age and finished runs without inventing unsupported metrics or a fixed range', () => {
        const rows = buildAdminDashboardQueueRows({
            pending: 0, succeeded: 0, stuck: 0, providers: [],
            cloudTasks: { pending: 3, queues: { connectionHistory: { queueId: 'history', pending: 3 } } },
            connectionHistory: { pending: 3, finished: 17, failed: 1, maxLagMs: 8 * 86400000 + 11 * 3600000 },
        });

        expect(rows.find(row => row.id === 'connection-history')).toEqual(expect.objectContaining({
            pendingDb: 3, cloudTasks: 3, completed: 17, completedLabel: 'Finished runs', dead: null,
            problemCount: 1, problemLabel: 'Retained failed runs', maxLagTitle: 'Oldest import age',
            maxLagLabel: formatAdminDashboardDuration(8 * 86400000 + 11 * 3600000),
            chips: ['Background imports'], severity: 'error',
        }));
        expect(rows.find(row => row.id === 'workout')?.maxLagTitle).toBe('Longest wait');
    });

    it('keeps missing history completion and task counts unknown for older backend responses', () => {
        const rows = buildAdminDashboardQueueRows({
            pending: 0, succeeded: 0, stuck: 0, providers: [], cloudTasks: { pending: 0, queues: {} },
            connectionHistory: { pending: 0, failed: 0, maxLagMs: 0 },
        });

        expect(rows.find(row => row.id === 'connection-history')).toEqual(expect.objectContaining({
            completed: null, cloudTasks: null, dead: null, severity: 'warning',
        }));
    });

    it('normalizes malformed financial summary numbers', () => {
        const summary = buildAdminDashboardHealthSummary(
            [],
            [],
            { total: 0, published: 0, drafts: 0, latestTitle: null, latestDate: null },
            {
                revenue: { total: 0, currency: 'usd', invoiceCount: Number.NaN },
                cost: {
                    billingAccountId: null,
                    projectId: 'p',
                    reportUrl: null,
                    currency: 'usd',
                    total: null,
                    budget: null,
                },
            },
        );

        expect(summary.revenueInvoiceCount).toBeNull();
    });

    it('builds compact queue rows for every admin queue', () => {
        const stats: QueueStats = {
            pending: 2,
            succeeded: 10,
            stuck: 0,
            providers: [
                { name: 'Garmin', pending: 2, succeeded: 5, stuck: 0, dead: 0 },
            ],
            dlq: { total: 1, byContext: [], byProvider: [] },
            cloudTasks: {
                pending: 16,
                queues: {
                    workout: { queueId: 'workout', pending: 3 },
                    trainingDelivery: { queueId: 'training', pending: 2 },
                    activitySync: { queueId: 'activity', pending: 0 },
                    routeDeliverySync: { queueId: 'delivery', pending: 1 },
                    routeSync: { queueId: 'route', pending: 0 },
                    sleepSync: { queueId: 'sleep', pending: 2 },
                    sportsLibReparse: { queueId: 'reparse', pending: 4, state: 'PAUSED', enabled: false },
                    sportsLibReparseHeavy: { queueId: 'heavy', pending: 1, state: 'RUNNING', enabled: true },
                    sportsLibRouteReparse: { queueId: 'route-reparse', pending: 0, state: 'DISABLED', enabled: false },
                    derivedMetricsIngress: { queueId: 'derived-ingress', pending: 2 },
                    derivedMetrics: { queueId: 'derived', pending: 3 },
                },
            },
            advanced: {
                throughput: 6,
                maxLagMs: 65_000,
                retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 },
                topErrors: [],
            },
            activitySync: {
                pending: 0,
                succeeded: 20,
                manualReconciliationRequired: 2,
                stuck: 0,
                dead: 0,
                dlqByContext: [],
                advanced: { throughput: 7, maxLagMs: 0, retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 }, topErrors: [] },
            },
            trainingDelivery: {
                jobsAvailable: true,
                jobs: { total: 9, due: 2, reconcile: 3, delivery: 4, verification: 2, oldestDueLagMs: 30_000 },
                statusCountsAvailable: true,
                outcomes: { delivered: 7, retrying: 1, failed: 2, needsAttention: 1 },
                providers: [],
            },
            routeDeliverySync: {
                pending: 1,
                succeeded: 12,
                skipped: 5,
                manualReconciliationRequired: 3,
                stuck: 0,
                dead: 0,
                dlqByContext: [],
                advanced: { throughput: 3, maxLagMs: 1_000, retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 }, topErrors: [] },
            },
            routeSync: {
                pending: 0,
                succeeded: 8,
                skipped: 2,
                stuck: 0,
                dead: 0,
                dlqByContext: [],
                advanced: { throughput: 2, maxLagMs: 0, retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 }, topErrors: [] },
            },
            sleepSync: {
                pending: 2,
                succeeded: 30,
                providerDisabled: 1,
                disabledProviders: ['Garmin'],
                providers: [],
                stuck: 0,
                dead: 0,
                dlqByContext: [],
                advanced: { throughput: 5, maxLagMs: 5_000, retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 }, topErrors: [] },
            },
            reparse: {
                automaticScanEnabled: false,
                queuePending: 0,
                targetSportsLibVersion: '9.1.5',
                jobs: { total: 20, pending: 6, processing: 2, completed: 12, failed: 1 },
                checkpoint: {
                    cursorEventPath: null,
                    lastScanAt: null,
                    lastPassStartedAt: null,
                    lastPassCompletedAt: null,
                    lastScanCount: 0,
                    lastEnqueuedCount: 0,
                    overrideUsersInProgress: 0,
                },
                recentFailures: [],
            },
            routeReparse: {
                automaticScanEnabled: false,
                queuePending: 2,
                targetSportsLibVersion: '9.1.5',
                jobs: { total: 10, pending: 7, processing: 0, completed: 8, skipped: 2, failed: 0 },
                checkpoint: {
                    cursorProcessingDocPath: null,
                    cursorProcessingVersionCode: null,
                    lastScanAt: null,
                    lastPassStartedAt: null,
                    lastPassCompletedAt: null,
                    lastScanCount: 0,
                    lastEnqueuedCount: 0,
                    overrideUsersInProgress: 0,
                },
                recentFailures: [],
            },
            derivedMetrics: {
                coordinators: { idle: 4, queued: 1, processing: 1, staleQueued: 0, staleProcessing: 1, failed: 0, total: 7 },
                recentFailures: [],
            },
        };

        const rows = buildAdminDashboardQueueRows(stats);

        expect(rows.map(row => row.id)).toEqual([
            'workout',
            'activity-sync',
            'training-delivery',
            'route-delivery-sync',
            'route-sync',
            'sleep-sync',
            'reparse',
            'route-reparse',
            'derived-metrics',
        ]);
        expect(rows.find(row => row.id === 'workout')?.severity).toBe('error');
        expect(rows.find(row => row.id === 'activity-sync')).toEqual(expect.objectContaining({
            problemCount: 2,
            problemLabel: 'Stuck / Manual',
            severity: 'error',
            chips: ['Manual review: 2'],
        }));
        expect(rows.find(row => row.id === 'training-delivery')).toEqual(expect.objectContaining({
            pendingDb: 2,
            cloudTasks: 2,
            completed: 7,
            problemCount: 3,
            severity: 'error',
            chips: ['Scheduled jobs: 9', 'Retrying: 1'],
        }));
        expect(rows.find(row => row.id === 'route-delivery-sync')).toEqual(expect.objectContaining({
            problemCount: 3,
            problemLabel: 'Stuck / Manual',
            severity: 'error',
            chips: ['Skipped: 5', 'Manual review: 3'],
        }));
        expect(rows.find(row => row.id === 'route-sync')?.maxLagLabel).toBe('0s');
        expect(rows.find(row => row.id === 'derived-metrics')?.maxLagLabel).toBe('-');
        expect(rows.find(row => row.id === 'reparse')?.pendingDb).toBe(6);
        expect(rows.find(row => row.id === 'reparse')?.cloudTasks).toBe(5);
        expect(rows.find(row => row.id === 'reparse')?.chips).toEqual([
            'Automatic scan: disabled',
            'Normal Cloud Tasks: paused',
            'Heavy Cloud Tasks: running',
            'Target 9.1.5',
        ]);
        expect(rows.find(row => row.id === 'route-reparse')?.pendingDb).toBe(7);
        expect(rows.find(row => row.id === 'route-reparse')?.cloudTasks).toBe(0);
        expect(rows.find(row => row.id === 'route-reparse')?.chips).toEqual(expect.arrayContaining([
            'Automatic scan: disabled',
            'Cloud Tasks: disabled',
        ]));
        expect(rows.find(row => row.id === 'route-reparse')?.severity).toBe('disabled');
        expect(rows.find(row => row.id === 'sleep-sync')?.chips).toContain('Disabled: Garmin');
        expect(rows.find(row => row.id === 'derived-metrics')?.cloudTasks).toBe(5);
        expect(rows.find(row => row.id === 'derived-metrics')?.chips).toEqual([
            'Ingress tasks: 2',
            'Worker tasks: 3',
            'Processing: 1',
            'Total: 7',
        ]);
        expect(rows.find(row => row.id === 'derived-metrics')?.problemLabel).toBe('Stale');
    });

    it('marks unavailable Training aggregates as unknown rather than healthy zeroes', () => {
        const rows = buildAdminDashboardQueueRows({
            pending: 0, succeeded: 0, stuck: 0, providers: [],
            cloudTasks: { pending: 0, queues: {
                trainingDelivery: { queueId: 'processTrainingDeliveryTask', pending: 0, state: 'UNKNOWN', enabled: null },
            } },
            trainingDelivery: {
                jobsAvailable: false,
                jobs: { total: 0, due: 0, reconcile: 0, delivery: 0, verification: 0, oldestDueLagMs: 0 },
                statusCountsAvailable: false,
                outcomes: { delivered: 0, retrying: 0, failed: 0, needsAttention: 0 },
                providers: [],
            },
        });

        const row = rows.find(item => item.id === 'training-delivery');
        expect(row).toEqual(expect.objectContaining({
            pendingDb: null, cloudTasks: null, completed: null, problemCount: null,
            maxLagLabel: '-', severity: 'warning',
            chips: ['Job counts unavailable', 'Outcome counts unavailable', 'Cloud Tasks unavailable'],
        }));
        expect(buildAdminDashboardHealthSummary(rows, [], {
            total: 0, published: 0, drafts: 0, latestTitle: null, latestDate: null,
        }, null).queueWarnings).toBe(1);
    });

    it('keeps available Training metrics when only outcome counts are unavailable', () => {
        const rows = buildAdminDashboardQueueRows({
            pending: 0, succeeded: 0, stuck: 0, providers: [],
            cloudTasks: { pending: 2, queues: {
                trainingDelivery: { queueId: 'processTrainingDeliveryTask', pending: 2, state: 'RUNNING', enabled: true },
            } },
            trainingDelivery: {
                jobsAvailable: true,
                jobs: { total: 8, due: 3, reconcile: 2, delivery: 5, verification: 1, oldestDueLagMs: 10_000 },
                statusCountsAvailable: false,
                outcomes: { delivered: 0, retrying: 0, failed: 0, needsAttention: 0 },
                providers: [],
            },
        });

        expect(rows.find(item => item.id === 'training-delivery')).toEqual(expect.objectContaining({
            pendingDb: 3, cloudTasks: 2, completed: null, problemCount: null,
            maxLagLabel: '10s', severity: 'warning',
            chips: ['Scheduled jobs: 8', 'Outcome counts unavailable'],
        }));
    });

    it('warns when Training dispatch is paused despite healthy aggregate counts', () => {
        const rows = buildAdminDashboardQueueRows({
            pending: 0, succeeded: 0, stuck: 0, providers: [],
            cloudTasks: { pending: 0, queues: {
                trainingDelivery: { queueId: 'processTrainingDeliveryTask', pending: 0, state: 'PAUSED', enabled: false },
            } },
            trainingDelivery: {
                jobsAvailable: true,
                jobs: { total: 1, due: 0, reconcile: 1, delivery: 0, verification: 0, oldestDueLagMs: 0 },
                statusCountsAvailable: true,
                outcomes: { delivered: 0, retrying: 0, failed: 0, needsAttention: 0 },
                providers: [],
            },
        });

        expect(rows.find(item => item.id === 'training-delivery')).toEqual(expect.objectContaining({
            severity: 'warning', chips: ['Scheduled jobs: 1', 'Cloud Tasks paused'],
        }));
    });

    it('builds maintenance and changelog summaries', () => {
        const maintenanceCards = buildAdminDashboardMaintenanceCards({
            prod: { enabled: false, message: '' },
            beta: { enabled: true, message: 'Deploying' },
            dev: { enabled: false, message: '' },
        });

        const changelogSummary = buildAdminDashboardChangelogSummary([
            { id: 'old', title: 'Old', description: '', date: new Date('2026-01-01T00:00:00Z'), published: true, type: 'minor' },
            { id: 'new', title: 'New Draft', description: '', date: new Date('2026-02-01T00:00:00Z'), published: false, type: 'patch' },
        ] as ChangelogPost[]);

        expect(maintenanceCards.find(card => card.id === 'beta')?.severity).toBe('error');
        expect(changelogSummary).toMatchObject({
            total: 2,
            published: 1,
            drafts: 1,
            latestTitle: 'Old',
        });
    });

    it('does not treat drafts as the latest published release', () => {
        const changelogSummary = buildAdminDashboardChangelogSummary([
            { id: 'draft', title: 'Upcoming Draft', description: '', date: new Date('2026-03-01T00:00:00Z'), published: false, type: 'patch' },
        ] as ChangelogPost[]);

        expect(changelogSummary).toMatchObject({
            total: 1,
            published: 0,
            drafts: 1,
            latestTitle: null,
            latestDate: null,
        });
    });

    it('keeps partial maintenance payloads presentable', () => {
        const maintenanceCards = buildAdminDashboardMaintenanceCards({
            prod: { enabled: true, message: 'Deploying' },
        } as unknown as MaintenanceStatus);

        expect(maintenanceCards.find(card => card.id === 'prod')?.severity).toBe('error');
        expect(maintenanceCards.find(card => card.id === 'beta')?.value).toBe('Unknown');
        expect(maintenanceCards.find(card => card.id === 'beta')?.severity).toBe('warning');
    });

    it('builds health summary and formats durations', () => {
        const maintenanceCards = buildAdminDashboardMaintenanceCards({
            prod: { enabled: true, message: 'Maintenance' },
            beta: { enabled: false, message: '' },
            dev: { enabled: false, message: '' },
        });

        const queueRows = buildAdminDashboardQueueRows({
            pending: 0,
            succeeded: 1,
            stuck: 0,
            providers: [],
            cloudTasks: { pending: 0, queues: {} },
        });

        const summary = buildAdminDashboardHealthSummary(
            queueRows,
            maintenanceCards,
            { total: 3, published: 2, drafts: 1, latestTitle: null, latestDate: null },
            { revenue: { total: 100, currency: 'usd', invoiceCount: 4 }, cost: { billingAccountId: null, projectId: 'p', reportUrl: null, currency: 'usd', total: null, budget: null } }
        );

        expect(summary.maintenanceIssues).toBe(1);
        expect(summary.maintenanceWarnings).toBe(0);
        expect(summary.draftChangelogs).toBe(1);
        expect(summary.revenueInvoiceCount).toBe(4);
        expect(formatAdminDashboardDuration(3_661_000)).toBe('1h 1m');
    });

    it('separates queue warnings from queue errors in health summary', () => {
        const summary = buildAdminDashboardHealthSummary(
            [
                {
                    id: 'warning',
                    label: 'Warning',
                    icon: 'warning',
                    route: '/warning',
                    pendingDb: 1,
                    cloudTasks: 0,
                    completed: 0,
                    completedLabel: 'Completed',
                    problemCount: 0,
                    problemLabel: 'Stuck',
                    dead: 0,
                    deadLabel: 'Dead',
                    throughput: null,
                    maxLagMs: null,
                    maxLagLabel: '0s',
                    chips: [],
                    severity: 'warning',
                },
                {
                    id: 'error',
                    label: 'Error',
                    icon: 'error',
                    route: '/error',
                    pendingDb: 0,
                    cloudTasks: 0,
                    completed: 0,
                    completedLabel: 'Completed',
                    problemCount: 1,
                    problemLabel: 'Failed',
                    dead: 0,
                    deadLabel: 'Dead',
                    throughput: null,
                    maxLagMs: null,
                    maxLagLabel: '0s',
                    chips: [],
                    severity: 'error',
                },
            ],
            [],
            { total: 0, published: 0, drafts: 0, latestTitle: null, latestDate: null },
            null
        );

        expect(summary.queueIssues).toBe(2);
        expect(summary.queueWarnings).toBe(1);
        expect(summary.queueErrors).toBe(1);
    });

    it('includes provider stuck and dead counts in workout queue chips', () => {
        const rows = buildAdminDashboardQueueRows({
            pending: 0,
            succeeded: 1,
            stuck: 2,
            providers: [
                { name: 'Garmin', pending: 0, succeeded: 1, stuck: 2, dead: 1 },
                { name: 'Suunto', pending: 3, succeeded: 0, stuck: 0, dead: 0 },
            ],
            cloudTasks: { pending: 0, queues: {} },
        });

        expect(rows.find(row => row.id === 'workout')?.chips).toEqual([
            'Garmin: 2 stuck, 1 dead',
            'Suunto: 3 pending',
        ]);
    });
});
