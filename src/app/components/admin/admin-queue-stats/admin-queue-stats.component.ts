import { SectionComponent } from '../../shared/section/section.component';
import { AfterViewInit, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, OnInit, Output, SimpleChanges, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatButtonModule } from '@angular/material/button';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatTableModule } from '@angular/material/table';
import { MatCardModule } from '@angular/material/card';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';

import { AdminService, QueueStats, ReparseFailurePreview, RouteReparseFailurePreview } from '../../../services/admin.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { AppThemes } from '@sports-alliance/sports-lib';
import { Subject } from 'rxjs';
import { finalize, take, takeUntil } from 'rxjs/operators';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import {
    ECHARTS_CARTESIAN_MERGE_UPDATE_SETTINGS,
    EChartsHostController
} from '../../../helpers/echarts-host-controller';
import { buildOfficialEChartsThemeTokens, ECHARTS_GLOBAL_FONT_FAMILY, resolveEChartsThemeName } from '../../../helpers/echarts-theme.helper';
import {
    ConfirmationDialogComponent,
    ConfirmationDialogData,
} from '../../confirmation-dialog/confirmation-dialog.component';
import { QueueRetryHistogram, validateSportsLibReparseTargetUid } from '../../../../../shared/admin-queue-stats';
import { getLocalDateTimeFormatter } from '../../../helpers/date-time-format.helper';

export type AdminQueueStatsView = 'all' | 'workout' | 'activity-sync' | 'training-delivery' | 'route-delivery-sync' | 'route-sync' | 'sleep-sync' | 'reparse' | 'route-reparse' | 'derived';

type ReparseFailureRowView = ReparseFailurePreview & {
    outcome: 'active_failure' | 'historical_failure' | 'superseded';
    outcomeLabel: string;
    tierLabel: string;
    reasonLabel: string;
    durationLabel: string;
    updatedAtLabel: string;
    retryHeavyDisabled: boolean;
    retryHeavyTooltip: string;
    retryHeavyAriaLabel: string;
    retryingHeavy: boolean;
};

type RouteReparseFailureRowView = RouteReparseFailurePreview & {
    updatedAtLabel: string;
};

type ReparseSettingsProposal = {
    enabled: boolean;
    targetUid: string | null;
};

type ReparseSettingsBaseline = ReparseSettingsProposal & {
    configurationValid: boolean;
};

@Component({
    selector: 'app-admin-queue-stats',
    templateUrl: './admin-queue-stats.component.html',
    styleUrls: ['./admin-queue-stats.component.scss'],
    standalone: true,
    imports: [
        SectionComponent,
        CommonModule,
        FormsModule,
        MatIconModule,
        MatProgressSpinnerModule,
        MatButtonModule,
        MatTooltipModule,
        MatTableModule,
        MatCardModule,
        MatSnackBarModule,
        MatDialogModule,
        MatFormFieldModule,
        MatInputModule,
        MatSlideToggleModule
    ]
})
export class AdminQueueStatsComponent implements OnInit, OnChanges, OnDestroy, AfterViewInit {
    private _stats: QueueStats | null = null;

    @Input()
    get stats(): QueueStats | null {
        return this._stats;
    }

    set stats(value: QueueStats | null) {
        this._stats = value;
        this.updateReparseFailureRows();
        this.syncReparseSettingsForm();
    }

    @Input() loading = false;
    @Input() statsLoadFailed = false;
    @Input() queueView: AdminQueueStatsView = 'all';
    @Output() retryHeavyCompleted = new EventEmitter<void>();
    @Output() reparseSettingsChanged = new EventEmitter<void>();
    hasRetryData = false;
    readonly reparseFailureColumns = ['outcome', 'uid', 'eventId', 'attemptCount', 'processingTier', 'heavyReason', 'eventDurationMs', 'updatedAt', 'lastError', 'actions'];
    readonly routeReparseFailureColumns = ['uid', 'routeId', 'attemptCount', 'updatedAt', 'lastError'];
    readonly derivedFailureColumns = ['uid', 'generation', 'dirtyMetricKinds', 'updatedAtMs', 'lastError'];
    readonly retryingHeavyJobIds = new Set<string>();
    reparseFailureRows: ReparseFailureRowView[] = [];
    routeReparseFailureRows: RouteReparseFailureRowView[] = [];
    private reparseScanEnabledValue = false;
    private reparseTargetUidValue = '';
    isSavingReparseSettings = false;
    isConfirmingReparseSettings = false;
    reparseSettingsAvailable = false;
    reparseTargetUidValidationMessage = '';
    hasReparseSettingsChanges = false;
    persistedReparseScanEnabled = false;
    persistedReparseConfigurationValid = true;
    canSaveReparseSettings = false;
    reparseSelectedScopeLabel = 'All users';
    reparseSettingsUpdatedAtLabel = '';
    private persistedReparseTargetUid = '';

    get reparseScanEnabled(): boolean {
        return this.reparseScanEnabledValue;
    }

    set reparseScanEnabled(value: boolean) {
        this.reparseScanEnabledValue = value === true;
        this.updateReparseSettingsFormState();
    }

    get reparseTargetUid(): string {
        return this.reparseTargetUidValue;
    }

    set reparseTargetUid(value: string) {
        this.reparseTargetUidValue = typeof value === 'string' ? value : '';
        this.updateReparseSettingsFormState();
    }

    @ViewChild('retryChart')
    set retryChartRef(ref: ElementRef<HTMLDivElement> | undefined) {
        this._retryChartRef = ref;

        if (!ref) {
            this.chartHost.dispose();

            return;
        }

        if (this.viewInitialized) {
            void this.tryInitializeChartAndRender();
        }
    }

    private chartHost: EChartsHostController;
    private chartInitialization: Promise<void> | null = null;
    private viewInitialized = false;
    private _retryChartRef: ElementRef<HTMLDivElement> | undefined;
    private isDark = false;

    private destroy$ = new Subject<void>();

    constructor(
        private appThemeService: AppThemeService,
        private eChartsLoader: EChartsLoaderService,
        private adminService: AdminService,
        private snackBar: MatSnackBar,
        private dialog: MatDialog
    ) {
        this.chartHost = new EChartsHostController({
            eChartsLoader: this.eChartsLoader,
            logPrefix: '[AdminQueueStatsComponent]'
        });
    }

    ngOnInit(): void {
        this.appThemeService.getAppTheme().pipe(takeUntil(this.destroy$)).subscribe(theme => {
            this.isDark = theme === AppThemes.Dark;
            void this.updateChartTheme();
        });
    }

    async ngAfterViewInit(): Promise<void> {
        this.viewInitialized = true;
        await this.tryInitializeChartAndRender();
    }

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['stats']) {
            this.updateReparseFailureRows();
        }

        if (changes['loading'] || changes['statsLoadFailed']) {
            this.updateReparseSettingsFormState();
        }

        if (changes['stats'] || changes['loading']) {
            void this.tryInitializeChartAndRender();
        }
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
        this.chartHost.dispose();
    }

    private async tryInitializeChartAndRender(): Promise<void> {
        await this.initializeChart();
        this.updateChartData();
    }

    private async initializeChart(): Promise<void> {
        if (this.chartHost.getChart() || this.chartInitialization || !this._retryChartRef?.nativeElement) {
            return;
        }

        const container = this._retryChartRef.nativeElement;
        this.chartInitialization = (async () => {
            try {
                await this.chartHost.init(container, resolveEChartsThemeName(this.isDark));
            } catch (error) {
                console.error('[AdminQueueStatsComponent] Failed to initialize ECharts', error);
            } finally {
                this.chartInitialization = null;
            }
        })();

        await this.chartInitialization;
    }

    private updateChartData(): void {
        if (!this.chartHost.getChart() || !this._retryChartRef?.nativeElement) {
            return;
        }

        const histogram = this.getActiveRetryHistogram();
        const buckets: Array<keyof QueueRetryHistogram> = ['0-3', '4-7', '8-9'];

        if (histogram?.['10-19'] !== undefined) {
            buckets.push('10-19');
        }

        const values = buckets.map(bucket => histogram?.[bucket] ?? 0);
        const maxValue = Math.max(...values);
        this.hasRetryData = maxValue > 0;

        const themeTokens = buildOfficialEChartsThemeTokens(this.isDark);
        const textColor = themeTokens.textSecondary;
        const gridColor = themeTokens.splitLineColor;

        const option = {
            backgroundColor: 'transparent',
            tooltip: {
                trigger: 'axis',
                axisPointer: { type: 'shadow' },
                textStyle: { fontFamily: ECHARTS_GLOBAL_FONT_FAMILY },
                formatter: (params: any) => {
                    const item = Array.isArray(params) ? params[0] : params;

                    return `${item?.axisValueLabel || item?.name}: ${item?.value ?? 0}`;
                }
            },
            grid: {
                left: 18,
                right: 18,
                bottom: 32,
                top: 16,
                outerBoundsMode: 'same',
                outerBoundsContain: 'axisLabel'
            },
            xAxis: {
                type: 'category',
                data: buckets.map(bucket => `${bucket} Retries`),
                axisLabel: { color: textColor },
                axisLine: { lineStyle: { color: gridColor } },
                axisTick: { alignWithLabel: true }
            },
            yAxis: {
                type: 'value',
                min: 0,
                minInterval: 1,
                max: maxValue === 0 ? 1 : undefined,
                axisLabel: { color: textColor },
                splitLine: { lineStyle: { color: gridColor, width: 1.2 } }
            },
            series: [
                {
                    type: 'bar',
                    name: 'Pending Items',
                    data: values,
                    barMaxWidth: 54,
                    barCategoryGap: '30%',
                    barMinHeight: 8,
                    itemStyle: {
                        color: (params: any) => {
                            const idx = params?.dataIndex ?? 0;

                            if (idx === 0) return '#4caf50';

                            if (idx === 1) return '#ffb300';

                            return '#f44336';
                        },
                        borderRadius: [6, 6, 0, 0],
                        shadowBlur: 6,
                        shadowColor: this.isDark ? 'rgba(0,0,0,0.35)' : 'rgba(0,0,0,0.18)'
                    },
                    label: {
                        show: true,
                        position: 'top',
                        color: textColor,
                        fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
                        fontWeight: 600,
                        fontSize: 12,
                        distance: 6
                    }
                }
            ]
        };

        this.chartHost.setOption(option, ECHARTS_CARTESIAN_MERGE_UPDATE_SETTINGS);
        this.chartHost.scheduleResize();
    }

    private getActiveRetryHistogram(): QueueRetryHistogram | null {
        if (this.queueView === 'activity-sync') {
            return this.stats?.activitySync?.advanced?.retryHistogram || null;
        }

        if (this.queueView === 'route-sync') {
            return this.stats?.routeSync?.advanced?.retryHistogram || null;
        }

        if (this.queueView === 'route-delivery-sync') {
            return this.stats?.routeDeliverySync?.advanced?.retryHistogram || null;
        }

        if (this.queueView === 'sleep-sync') {
            return this.stats?.sleepSync?.advanced?.retryHistogram || null;
        }

        return this.stats?.advanced?.retryHistogram || null;
    }

    private async updateChartTheme(): Promise<void> {
        if (!this._retryChartRef?.nativeElement) {
            return;
        }

        await this.chartHost.init(this._retryChartRef.nativeElement, resolveEChartsThemeName(this.isDark));
        this.updateChartData();
    }

    formatDuration(ms: number): string {
        if (!ms) return '0s';
        const seconds = Math.floor(ms / 1000);
        const minutes = Math.floor(seconds / 60);
        const hours = Math.floor(minutes / 60);

        if (hours > 0) return `${hours}h ${minutes % 60}m`;

        if (minutes > 0) return `${minutes}m ${seconds % 60}s`;

        return `${seconds}s`;
    }

    getServiceLogo(provider: string): string {
        switch (provider.toLowerCase()) {
            case 'garmin': return 'assets/logos/garmin.svg';
            case 'suunto': return 'assets/logos/suunto.svg';
            case 'coros': return 'assets/logos/coros.svg';
            case 'wahoo': return 'assets/logos/wahoo.svg';
            case 'google health': return 'assets/logos/google-health.svg';
            default: return '';
        }
    }

    private updateReparseFailureRows(): void {
        this.reparseFailureRows = (this.stats?.reparse?.recentFailures || []).map(row => {
            const jobId = `${row.jobId || ''}`.trim();
            const retryingHeavy = !!jobId && this.retryingHeavyJobIds.has(jobId);
            const outcome = this.resolveReparseOutcome(row);

            return {
                ...row,
                outcome,
                outcomeLabel: this.getReparseOutcomeLabel(row, outcome),
                tierLabel: this.getReparseTierLabel(row),
                reasonLabel: this.getReparseReasonLabel(row),
                durationLabel: this.formatOptionalDuration(row.eventDurationMs),
                updatedAtLabel: this.formatTimestamp(row.updatedAt),
                retryHeavyDisabled: !jobId || retryingHeavy || outcome !== 'active_failure',
                retryHeavyTooltip: outcome === 'active_failure'
                    ? 'Retry this failed reparse job on the heavy queue'
                    : 'Old-target outcomes are resolved records and cannot be retried',
                retryHeavyAriaLabel: outcome === 'active_failure'
                    ? 'Retry failed reparse job on heavy queue'
                    : 'Resolved reparse outcome cannot be retried',
                retryingHeavy,
            };
        });
        this.routeReparseFailureRows = (this.stats?.routeReparse?.recentFailures || []).map(row => ({
            ...row,
            updatedAtLabel: this.formatTimestamp(row.updatedAt),
        }));
    }

    private getReparseTierLabel(row: ReparseFailurePreview): string {
        return row.processingTier === 'heavy' ? 'Heavy' : 'Normal';
    }

    private resolveReparseOutcome(
        row: ReparseFailurePreview,
    ): 'active_failure' | 'historical_failure' | 'superseded' {
        if (row.outcome) {
            return row.outcome;
        }

        const targetVersion = `${row.targetSportsLibVersion || ''}`.trim();
        const currentTargetVersion = `${this.stats?.reparse?.targetSportsLibVersion || ''}`.trim();

        return targetVersion && currentTargetVersion && targetVersion !== currentTargetVersion
            ? 'historical_failure'
            : 'active_failure';
    }

    private getReparseOutcomeLabel(
        row: ReparseFailurePreview,
        outcome: 'active_failure' | 'historical_failure' | 'superseded',
    ): string {
        if (outcome === 'superseded') {
            return row.supersededBySportsLibVersion
                ? `Superseded by ${row.supersededBySportsLibVersion}`
                : 'Superseded';
        }

        if (outcome === 'historical_failure') {
            return row.targetSportsLibVersion
                ? `Historical (${row.targetSportsLibVersion})`
                : 'Historical';
        }

        return 'Active failure';
    }

    private getReparseReasonLabel(row: ReparseFailurePreview): string {
        if (row.failureReason === 'TOO_HEAVY_FOR_AUTO_REPARSE') {
            return 'Too heavy for auto reparse';
        }

        if (row.heavyReason === 'duration_gt_32h') {
            return 'Duration > 32h';
        }

        if (row.heavyReason === 'duration_gt_24h' || row.heavyReason === 'duration_gte_24h') {
            return 'Duration > 24h';
        }

        if (row.heavyReason === 'manual_admin') {
            return 'Manual admin';
        }

        return row.heavyReason || 'N/A';
    }

    private formatOptionalDuration(ms: number | null | undefined): string {
        return typeof ms === 'number' && Number.isFinite(ms) && ms > 0
            ? this.formatDuration(ms)
            : 'N/A';
    }

    retryHeavy(row: ReparseFailurePreview): void {
        const jobId = `${row.jobId || ''}`.trim();

        if (!jobId || this.retryingHeavyJobIds.has(jobId) || this.resolveReparseOutcome(row) !== 'active_failure') {
            return;
        }

        this.retryingHeavyJobIds.add(jobId);
        this.updateReparseFailureRows();
        this.adminService.retrySportsLibReparseHeavyJob(jobId)
            .pipe(
                takeUntil(this.destroy$),
                finalize(() => {
                    this.retryingHeavyJobIds.delete(jobId);
                    this.updateReparseFailureRows();
                })
            )
            .subscribe({
                next: (response) => {
                    const action = response.taskCreated ? 'created' : 'already exists';
                    this.snackBar.open(`Heavy reparse task ${action}.`, 'Dismiss', { duration: 4000 });
                    this.retryHeavyCompleted.emit();
                },
                error: (error) => {
                    this.snackBar.open(this.getRetryHeavyErrorMessage(error), 'Dismiss', { duration: 6000 });
                },
            });
    }

    saveReparseSettings(): void {
        this.updateReparseSettingsFormState();

        if (!this.canSaveReparseSettings) {
            return;
        }

        const targetValidation = validateSportsLibReparseTargetUid(this.reparseTargetUidValue);
        const baseline = this.getReparseSettingsBaseline();

        if (!targetValidation.valid || !baseline) {
            return;
        }

        const proposal: ReparseSettingsProposal = {
            enabled: this.reparseScanEnabledValue,
            targetUid: targetValidation.targetUid,
        };

        this.isConfirmingReparseSettings = true;
        this.updateReparseSettingsFormState();

        const dialogRef = this.dialog.open(ConfirmationDialogComponent, {
            width: '440px',
            data: this.getReparseSettingsConfirmation(proposal, baseline),
        });

        dialogRef.afterClosed().pipe(
            take(1),
            takeUntil(this.destroy$),
            finalize(() => {
                this.isConfirmingReparseSettings = false;
                this.updateReparseSettingsFormState();
            }),
        ).subscribe(confirmed => {
            if (!confirmed) {
                return;
            }

            if (!this.canApplyConfirmedReparseSettings(proposal, baseline)) {
                this.snackBar.open(
                    'Scanner settings changed or became unavailable. Review them and save again.',
                    'Dismiss',
                    { duration: 6000 },
                );

                return;
            }

            this.persistReparseSettings(
                proposal.enabled,
                proposal.targetUid,
                proposal.enabled && proposal.targetUid === null,
            );
        });
    }

    private persistReparseSettings(
        enabled: boolean,
        targetUid: string | null,
        confirmGlobal = false,
    ): void {
        this.isSavingReparseSettings = true;
        this.updateReparseSettingsFormState();
        this.adminService.setSportsLibReparseSettings(enabled, targetUid, confirmGlobal)
            .pipe(
                takeUntil(this.destroy$),
                finalize(() => {
                    this.isSavingReparseSettings = false;
                    this.updateReparseSettingsFormState();
                })
            )
            .subscribe({
                next: (response) => {
                    this.reparseScanEnabledValue = response.settings.enabled;
                    this.reparseTargetUidValue = response.settings.targetUid || '';
                    this.persistedReparseScanEnabled = response.settings.enabled;
                    this.persistedReparseTargetUid = response.settings.targetUid || '';
                    this.persistedReparseConfigurationValid = response.settings.configurationValid;
                    this.updateReparseSettingsFormState();

                    const scope = response.settings.targetUid
                        ? `user ${response.settings.targetUid}`
                        : 'all users';

                    const state = response.settings.enabled ? 'enabled' : 'disabled';
                    this.snackBar.open(`Event reparse scanner ${state} for ${scope}.`, 'Dismiss', { duration: 5000 });
                    this.reparseSettingsChanged.emit();
                },
                error: (error) => {
                    this.snackBar.open(this.getReparseSettingsErrorMessage(error), 'Dismiss', { duration: 6000 });
                },
            });
    }

    private syncReparseSettingsForm(): void {
        const runtimeSettings = this._stats?.reparse?.runtimeSettings;
        this.reparseSettingsAvailable = !!runtimeSettings;
        this.reparseSettingsUpdatedAtLabel = runtimeSettings?.updatedAt
            ? this.formatTimestamp(runtimeSettings.updatedAt)
            : '';

        if (this.isSavingReparseSettings || !runtimeSettings) {
            this.updateReparseSettingsFormState();

            return;
        }

        this.persistedReparseScanEnabled = runtimeSettings.enabled;
        this.persistedReparseTargetUid = runtimeSettings.targetUid || '';
        this.persistedReparseConfigurationValid = runtimeSettings.configurationValid;

        if (!this.isConfirmingReparseSettings) {
            this.reparseScanEnabledValue = runtimeSettings.enabled;
            this.reparseTargetUidValue = runtimeSettings.targetUid || '';
        }

        this.updateReparseSettingsFormState();
    }

    private updateReparseSettingsFormState(): void {
        const targetValidation = validateSportsLibReparseTargetUid(this.reparseTargetUidValue);

        const normalizedTargetUid = targetValidation.valid
            ? targetValidation.targetUid || ''
            : this.reparseTargetUidValue.trim();

        this.reparseTargetUidValidationMessage = 'reason' in targetValidation
            ? targetValidation.reason
            : '';
        this.reparseSelectedScopeLabel = normalizedTargetUid || 'All users';
        this.hasReparseSettingsChanges = !this.persistedReparseConfigurationValid
            || this.reparseScanEnabledValue !== this.persistedReparseScanEnabled
            || normalizedTargetUid !== this.persistedReparseTargetUid;
        this.canSaveReparseSettings = this.reparseSettingsAvailable
            && !this.loading
            && !this.statsLoadFailed
            && !this.isSavingReparseSettings
            && !this.isConfirmingReparseSettings
            && !this.reparseTargetUidValidationMessage
            && this.hasReparseSettingsChanges;
    }

    private getReparseSettingsBaseline(): ReparseSettingsBaseline | null {
        if (!this._stats?.reparse?.runtimeSettings) {
            return null;
        }

        return {
            enabled: this.persistedReparseScanEnabled,
            targetUid: this.persistedReparseTargetUid || null,
            configurationValid: this.persistedReparseConfigurationValid,
        };
    }

    private getReparseSettingsConfirmation(
        proposal: ReparseSettingsProposal,
        baseline: ReparseSettingsBaseline,
    ): ConfirmationDialogData {
        if (proposal.enabled !== baseline.enabled) {
            if (proposal.enabled && proposal.targetUid === null) {
                return {
                    title: 'Enable Global Event Reparse?',
                    message: 'No Firebase UID is set. Automatic scheduled discovery will scan eligible events for every user and can enqueue new reparse jobs.',
                    confirmText: 'Enable Global Scan',
                    cancelText: 'Cancel',
                    confirmColor: 'warn',
                };
            }

            if (proposal.enabled) {
                return {
                    title: 'Enable Event Reparse Scanner?',
                    message: `Automatic scheduled discovery will start for Firebase UID "${proposal.targetUid}" and can enqueue new event reparse jobs.`,
                    confirmText: 'Enable Scanner',
                    cancelText: 'Cancel',
                    confirmColor: 'warn',
                };
            }

            const targetChange = proposal.targetUid !== baseline.targetUid
                ? proposal.targetUid
                    ? ` The saved target will also change to Firebase UID "${proposal.targetUid}" for the next time the scanner is enabled.`
                    : ' The saved target will also change to all users for the next time the scanner is enabled.'
                : '';

            return {
                title: 'Disable Event Reparse Scanner?',
                message: `Later scheduled discovery passes will stop. A pass already running and reparse jobs already queued will continue.${targetChange}`,
                confirmText: 'Disable Scanner',
                cancelText: 'Cancel',
                confirmColor: 'warn',
            };
        }

        if (proposal.enabled && proposal.targetUid === null) {
            return {
                title: 'Change Event Reparse Scope to All Users?',
                message: 'The enabled scanner will scan eligible events for every user on later scheduled passes and can enqueue new reparse jobs.',
                confirmText: 'Use All Users',
                cancelText: 'Cancel',
                confirmColor: 'warn',
            };
        }

        if (proposal.enabled) {
            return {
                title: 'Change Event Reparse Target?',
                message: `Later scheduled passes will scan only Firebase UID "${proposal.targetUid}". Jobs already queued for other users will continue.`,
                confirmText: 'Change Target',
                cancelText: 'Cancel',
                confirmColor: 'warn',
            };
        }

        if (!baseline.configurationValid) {
            const scope = proposal.targetUid
                ? `with Firebase UID "${proposal.targetUid}" as its saved target`
                : 'with all users as its saved scope';

            return {
                title: 'Repair Event Reparse Settings?',
                message: `This will replace the malformed runtime setting with an explicit disabled configuration ${scope}. Automatic discovery will remain disabled.`,
                confirmText: 'Repair Settings',
                cancelText: 'Cancel',
                confirmColor: 'primary',
            };
        }

        return {
            title: 'Change Saved Event Reparse Target?',
            message: proposal.targetUid
                ? `The scanner will remain disabled. If it is enabled later, automatic discovery will be limited to Firebase UID "${proposal.targetUid}".`
                : 'The scanner will remain disabled. If it is enabled later, automatic discovery will scan eligible events for all users.',
            confirmText: 'Save Target',
            cancelText: 'Cancel',
            confirmColor: 'primary',
        };
    }

    private canApplyConfirmedReparseSettings(
        proposal: ReparseSettingsProposal,
        baseline: ReparseSettingsBaseline,
    ): boolean {
        const targetValidation = validateSportsLibReparseTargetUid(this.reparseTargetUidValue);

        return this.reparseSettingsAvailable
            && !this.loading
            && !this.statsLoadFailed
            && !this.isSavingReparseSettings
            && this.hasReparseSettingsChanges
            && targetValidation.valid
            && this.reparseScanEnabledValue === proposal.enabled
            && targetValidation.targetUid === proposal.targetUid
            && this.persistedReparseScanEnabled === baseline.enabled
            && (this.persistedReparseTargetUid || null) === baseline.targetUid
            && this.persistedReparseConfigurationValid === baseline.configurationValid;
    }

    private getReparseSettingsErrorMessage(error: unknown): string {
        const rawMessage = (error as { message?: unknown } | undefined)?.message;
        const message = typeof rawMessage === 'string' ? rawMessage.trim() : '';

        return message || 'Failed to save event reparse scanner settings.';
    }

    getDerivedMetricsFailureRows(): {
        uid: string;
        generation: number;
        dirtyMetricKinds: string[];
        lastError: string;
        updatedAtMs: number;
    }[] {
        return this.stats?.derivedMetrics?.recentFailures || [];
    }

    getSleepDisabledProvidersLabel(): string {
        const providers = this.stats?.sleepSync?.disabledProviders || [];

        return providers.length ? providers.join(', ') : 'None';
    }

    private getRetryHeavyErrorMessage(error: unknown): string {
        const rawMessage = (error as { message?: unknown } | undefined)?.message;
        const message = typeof rawMessage === 'string' ? rawMessage.trim() : '';

        return message || 'Failed to enqueue heavy reparse task.';
    }

    get showWorkoutSection(): boolean {
        return this.queueView === 'all' || this.queueView === 'workout';
    }

    get showActivitySyncSection(): boolean {
        return this.queueView === 'all' || this.queueView === 'activity-sync';
    }

    get showTrainingDeliverySection(): boolean {
        return this.queueView === 'training-delivery' || (this.queueView === 'all' && !!this.stats?.trainingDelivery);
    }

    get showRouteDeliverySyncSection(): boolean {
        return this.queueView === 'all' || this.queueView === 'route-delivery-sync';
    }

    get showSleepSyncSection(): boolean {
        return this.queueView === 'all' || this.queueView === 'sleep-sync';
    }

    get showRouteSyncSection(): boolean {
        return this.queueView === 'all' || this.queueView === 'route-sync';
    }

    get showReparseSection(): boolean {
        return this.queueView === 'all' || this.queueView === 'reparse';
    }

    get showRouteReparseSection(): boolean {
        return this.queueView === 'all' || this.queueView === 'route-reparse';
    }

    get showDerivedSection(): boolean {
        return this.queueView === 'all' || this.queueView === 'derived';
    }

    formatTimestamp(value: unknown): string {
        if (!value) {
            return 'N/A';
        }

        const formatter = getLocalDateTimeFormatter();

        if (typeof value === 'number' && Number.isFinite(value)) {
            const parsedFromEpoch = new Date(value);

            if (!Number.isNaN(parsedFromEpoch.getTime())) {
                return formatter.format(parsedFromEpoch);
            }
        }

        if (typeof (value as { toDate?: unknown }).toDate === 'function') {
            const tsDate = (value as { toDate: () => Date }).toDate();

            return formatter.format(tsDate);
        }

        if (typeof (value as { toMillis?: unknown }).toMillis === 'function') {
            const tsMillis = (value as { toMillis: () => number }).toMillis();

            if (!Number.isNaN(tsMillis)) {
                return formatter.format(new Date(tsMillis));
            }
        }

        if (value instanceof Date) {
            return formatter.format(value);
        }

        if (typeof value === 'object' && value !== null) {
            const obj = value as Record<string, unknown>;
            const rawSeconds = obj.seconds ?? obj._seconds;

            if (rawSeconds !== undefined && rawSeconds !== null) {
                const tsSeconds = Number(rawSeconds);

                if (!Number.isNaN(tsSeconds)) {
                    return formatter.format(new Date(tsSeconds * 1000));
                }
            }
        }

        const date = new Date(`${value}`);

        if (Number.isNaN(date.getTime())) {
            return `${value}`;
        }

        return formatter.format(date);
    }
}
