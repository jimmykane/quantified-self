import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';

import { AdminService, QueueStats } from '../../../services/admin.service';
import { LoggerService } from '../../../services/logger.service';
import { AdminQueueStatsComponent, AdminQueueStatsView } from '../admin-queue-stats/admin-queue-stats.component';
import { CompactSelectComponent } from '../../shared/compact-select/compact-select.component';

import { PageHeaderComponent } from '../../shared/page-header/page-header.component';

@Component({
    selector: 'app-admin-queue-monitor',
    templateUrl: './admin-queue-monitor.component.html',
    styleUrls: ['./admin-queue-monitor.component.scss'],
    standalone: true,
    imports: [
        PageHeaderComponent,
        CommonModule,
        RouterModule,
        MatButtonModule,
        MatIconModule,
        CompactSelectComponent,
        AdminQueueStatsComponent
    ]
})
export class AdminQueueMonitorComponent implements OnInit, OnDestroy {
    queueStats: QueueStats | null = null;
    isLoadingStats = true;
    queueStatsLoadFailed = false;
    queueView: AdminQueueStatsView = 'all';
    pageTitle = 'Queue Monitoring';
    pageSubtitle = 'Operational health for ingestion, Training delivery, route delivery, imports, reparse, and derived metrics';

    readonly queues = [
        {
            value: 'workout', label: 'Workout Queue', icon: 'fitness_center', path: '/admin/queues/workout',
            subtitle: 'Monitor ingestion queue throughput, lag, retries, and provider health',
        },
        {
            value: 'activity-sync', label: 'Activity Sync Queue', icon: 'published_with_changes', path: '/admin/queues/activity-sync',
            subtitle: 'Monitor cross-service activity sync queue depth',
        },
        {
            value: 'training-delivery', label: 'Training Delivery Queue', icon: 'event_repeat', path: '/admin/queues/training-delivery',
            subtitle: 'Monitor planned-workout delivery jobs, retries, failures, and remote-check work',
        },
        {
            value: 'route-delivery-sync', label: 'Route Delivery Sync Queue', icon: 'directions', path: '/admin/queues/route-delivery-sync',
            subtitle: 'Monitor saved route delivery sync from Quantified Self to destination providers',
        },
        {
            value: 'route-sync', label: 'Route Sync Queue', icon: 'sync_alt', path: '/admin/queues/route-sync',
            subtitle: 'Monitor provider route import queue depth, skips, retries, and failure diagnostics',
        },
        {
            value: 'sleep-sync', label: 'Sleep & Health Sync Queue', icon: 'hotel', path: '/admin/queues/sleep-sync',
            subtitle: 'Monitor Sleep and Health sync queue depth, provider disablement, retries, and failures',
        },
        {
            value: 'reparse', label: 'Event Reparse Queue', icon: 'autorenew', path: '/admin/queues/reparse',
            subtitle: 'Monitor event sports-lib reparse jobs, checkpoint progress, and failure diagnostics',
        },
        {
            value: 'route-reparse', label: 'Route Reparse Queue', icon: 'route', path: '/admin/queues/route-reparse',
            subtitle: 'Monitor route sports-lib reparse jobs, checkpoint progress, and failure diagnostics',
        },
        {
            value: 'derived', label: 'Derived Metrics Queue', icon: 'monitor_heart', path: '/admin/queues/derived-metrics',
            subtitle: 'Monitor ingress coalescing, snapshot workers, coordinator status, and failure diagnostics',
        },
    ] as const;

    private readonly destroy$ = new Subject<void>();
    private queueStatsRequestSequence = 0;

    constructor(
        private readonly adminService: AdminService,
        private readonly logger: LoggerService,
        private readonly router: Router,
        private readonly route: ActivatedRoute
    ) { }

    ngOnInit(): void {
        this.configureView();
        this.fetchQueueStats();
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    selectQueue(value: AdminQueueStatsView): void {
        const queue = this.queues.find(option => option.value === value);

        // The shell supplies selection feedback on successful navigation.
        if (queue && value !== this.queueView) void this.router.navigateByUrl(queue.path);
    }

    private configureView(): void {
        const rawView = this.route.snapshot.data['queueView'];
        const active = this.queues.find(queue => queue.value === rawView);

        if (!active) return;

        this.queueView = active.value;
        this.pageTitle = active.label;
        this.pageSubtitle = active.subtitle;
    }

    fetchQueueStats(): void {
        const requestSequence = ++this.queueStatsRequestSequence;
        this.isLoadingStats = true;
        this.queueStatsLoadFailed = false;
        this.adminService.getQueueStats(true).pipe(takeUntil(this.destroy$)).subscribe({
            next: (stats) => {
                if (requestSequence !== this.queueStatsRequestSequence) {
                    return;
                }

                this.queueStats = stats;
                this.queueStatsLoadFailed = false;
                this.isLoadingStats = false;
            },
            error: (err) => {
                if (requestSequence !== this.queueStatsRequestSequence) {
                    return;
                }

                this.logger.error('Failed to load queue stats:', err);
                this.queueStatsLoadFailed = true;
                this.isLoadingStats = false;
            }
        });
    }
}
