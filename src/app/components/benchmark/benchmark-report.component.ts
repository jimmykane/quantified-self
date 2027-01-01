import { Component, Input, OnChanges, SimpleChanges, inject } from '@angular/core';
import {
    ActivityInterface,
    ActivityUtilities,
    DataAltitudeMax,
    DataCadenceMax,
    DataHeartRateMax,
    DataPowerMax,
    DataStrokeRateMax,
    EventInterface,
    UserSummariesSettingsInterface,
    UserUnitSettingsInterface
} from '@sports-alliance/sports-lib';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { buildDiffMapForStats, buildStatDisplayList } from '../../helpers/stats-diff.helper';
import { BenchmarkQualityIssue, BenchmarkResult } from '@shared/app-event.interface';
import { BenchmarkAtAGlanceItem, BenchmarkReviewerSummary, BenchmarkGrade, resolveBenchmarkGnssGrade, resolveBenchmarkCorrelationGrade, resolveBenchmarkOverallGrade, isBenchmarkAltitudeStream, formatBenchmarkAltitudeError } from '../../helpers/benchmark-review.helper';
import { BenchmarkReviewService } from '../../services/benchmark-review.service';
import { RR_METRICS } from '../../constants/rr-metrics';
import { buildBenchmarkRRReportRows, type BenchmarkRRReportRow } from '../../helpers/benchmark-rr.helper';

// Grade thresholds for correlation (0-1)
const CORRELATION_THRESHOLDS = {
    excellent: 0.98,
    good: 0.95,
    fair: 0.90
};

const RR_METRIC_TYPES = new Set<string>(RR_METRICS.map(metric => metric.type));

type Grade = BenchmarkGrade;

interface BenchmarkDiffChip {
    label: string;
    hasDiff: boolean;
    display?: string;
    percent?: number;
    color?: string;
    absPercent?: number;
}

interface BenchmarkIssueGroup {
    key: string;
    title: string;
    icon: string;
    deviceLabel: string | null;
    deviceColor: string;
    issues: BenchmarkQualityIssue[];
    count: number;
    firstTimestamp: Date | null;
    lastTimestamp: Date | null;
    hasRange: boolean;
}

interface InsightItem {
    label: string;
    value?: string;
    grade: Grade;
}

@Component({
    selector: 'app-benchmark-report',
    template: `
    <div class="benchmark-container" *ngIf="result">

      <section *ngIf="result.requiresRegeneration" class="metric-card qs-overlay-section" role="status">
        <div class="metric-card-content">
          <mat-icon>refresh</mat-icon>
          <strong>Regeneration required</strong>
          <p>This previous report was retained after reprocessing. Rerun the benchmark to compare the current recordings.</p>
          <p *ngIf="result.activityLinksResolved === false">The previous participants could not be matched safely. Choose the reference and test recordings again.</p>
        </div>
      </section>

      <!-- Header -->
      <div class="report-header">
        <div class="device-pill" [style.--pill-color]="referenceColor || 'var(--mat-sys-primary)'">
           <mat-icon>star</mat-icon>
           <span>{{ result.referenceName || 'Device A' }}</span>
        </div>
        
        <div class="vs-badge">VS</div>
        
        <div class="device-pill" [style.--pill-color]="testColor || 'var(--mat-sys-tertiary)'">
           <mat-icon>watch</mat-icon>
           <span>{{ result.testName || 'Device B' }}</span>
        </div>

        <!-- Auto Align Status Chip -->
        <div class="align-chip" *ngIf="result.timeOffsetSeconds !== undefined" [matTooltip]="'Time alignment offset: ' + result.timeOffsetSeconds + 's'">
            <mat-icon>history</mat-icon>
            <span>Offset {{ result.timeOffsetSeconds }}s</span>
        </div>
      </div>

      <!-- Reviewer Summary -->
      <section class="reviewer-summary-card metric-card qs-overlay-section" *ngIf="atAGlanceItems.length > 0">
        <div class="metric-card-header">
          <div class="grade-avatar" [ngClass]="reviewerSummaryGrade">
            <mat-icon>{{ reviewerSummaryIcon }}</mat-icon>
          </div>
          <div class="metric-card-heading">
            <div class="metric-card-title">At a Glance</div>
            <div class="metric-card-subtitle">Reviewer summary</div>
          </div>
        </div>
        <div class="metric-card-content">
          <div class="at-a-glance-grid">
            <div class="at-a-glance-item" *ngFor="let item of atAGlanceItems">
              <span class="at-a-glance-label">{{ item.label }}</span>
              <span class="at-a-glance-value">{{ item.value }}</span>
              <span class="at-a-glance-detail" *ngIf="item.detail">{{ item.detail }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- Verdict Summary -->
      <div class="verdict-card metric-card qs-overlay-section" [ngClass]="getOverallGrade()">
        <div class="metric-card-header">
          <div class="grade-avatar" [ngClass]="getOverallGrade()">
            <mat-icon>{{ getGradeIcon(getOverallGrade()) }}</mat-icon>
          </div>
          <div class="metric-card-heading">
            <div class="metric-card-title">{{ getVerdictTitle() }}</div>
            <div class="metric-card-subtitle">Hardware Benchmark Analysis</div>
          </div>
        </div>
        <div class="metric-card-content">
          <ul class="verdict-list">
            <li *ngFor="let insight of getInsights()">
              <mat-icon [ngClass]="insight.grade">{{ getGradeIcon(insight.grade) }}</mat-icon>
              <span class="insight-label">{{ insight.label }}</span>
              <span *ngIf="insight.value" class="insight-value">{{ insight.value }}</span>
            </li>
          </ul>
        </div>
      </div>

      <!-- Diff Chips -->
      <div class="diff-chips-section" *ngIf="diffChips.length > 0">
        <div class="diff-chips-title">Stat Differences</div>
        <div class="diff-chips">
          <div class="diff-chip qs-overlay-section" *ngFor="let chip of diffChips" [class.no-diff]="!chip.hasDiff">
            <span class="chip-label">{{ chip.label }}</span>
            <ng-container *ngIf="chip.hasDiff; else noDiff">
              <span class="chip-value">Δ {{ chip.display }}</span>
              <span class="chip-percent" [style.color]="chip.color">{{ chip.percent | number:'1.1-1' }}%</span>
            </ng-container>
            <ng-template #noDiff>
              <span class="chip-nodiff">No diff</span>
            </ng-template>
          </div>
        </div>
      </div>

      <section class="metric-card rr-summary-card qs-overlay-section" *ngIf="rrRows.length > 0">
        <div class="metric-card-header">
          <div class="grade-avatar"><mat-icon>ecg_heart</mat-icon></div>
          <div class="metric-card-heading">
            <div class="metric-card-title">R–R &amp; HRV</div>
            <div class="metric-card-subtitle">Full-recording summaries · excluded from the agreement grade</div>
          </div>
        </div>
        <div class="metric-card-content">
          <div class="rr-table-region" tabindex="0" role="region" aria-label="R–R and HRV recording comparison">
            <table class="rr-summary-table">
              <thead>
                <tr>
                  <th scope="col">Statistic</th>
                  <th scope="col">
                    <span class="rr-recording-label" [style.color]="referenceColor || 'var(--mat-sys-primary)'">{{ result.referenceName || 'Device A' }}</span>
                    <span class="rr-detail">Reference</span>
                  </th>
                  <th scope="col">
                    <span class="rr-recording-label" [style.color]="testColor || 'var(--mat-sys-tertiary)'">{{ result.testName || 'Device B' }}</span>
                    <span class="rr-detail">Test</span>
                  </th>
                  <th scope="col">Absolute difference</th>
                </tr>
              </thead>
              <tbody>
                <tr *ngFor="let row of rrRows">
                  <th scope="row">{{ row.label }}</th>
                  <td *ngFor="let cell of row.cells" [class.rr-unavailable]="cell.display === null">
                    <span class="rr-value rr-recording-value">{{ cell.display ?? 'Unavailable' }}</span>
                    <span class="rr-detail" *ngIf="cell.detail">{{ cell.detail }}</span>
                  </td>
                  <td [class.rr-unavailable]="row.difference === null">
                    <span class="rr-value">{{ row.difference?.display ?? 'Unavailable' }}</span>
                    <span class="rr-detail" *ngIf="row.difference as difference">{{ difference.percent | number:'1.1-1' }}%</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="rr-scroll-hint">Scroll horizontally to compare recordings.</p>
        </div>
      </section>

      <!-- GNSS Section -->
      <section class="metric-card gnss-card qs-overlay-section" *ngIf="result.metrics.gnss as gnss; else noGps">
        <div class="metric-card-header">
            <div class="grade-avatar" [ngClass]="getGnssGrade()">
                <mat-icon>{{ getGradeIcon(getGnssGrade()) }}</mat-icon>
            </div>
            <div class="metric-card-heading">
              <div class="metric-card-title">GNSS Accuracy</div>
              <div class="metric-card-subtitle">Positional Deviation</div>
            </div>
        </div>
        <div class="metric-card-content stats-grid">
            <div class="stat-item">
                <span class="label">CEP 50%</span>
                <span class="value">{{ gnss.cep50 | number:'1.2-2' }}m</span>
            </div>
            <div class="stat-item">
                <span class="label">CEP 95%</span>
                <span class="value">{{ gnss.cep95 | number:'1.2-2' }}m</span>
            </div>
            <div class="stat-item">
                <span class="label">RMSE</span>
                <span class="value">{{ gnss.rmse | number:'1.2-2' }}m</span>
            </div>
             <div class="stat-item">
                <span class="label">Max Dev</span>
                <span class="value highlight">{{ gnss.maxDeviation | number:'1.1-1' }}m</span>
            </div>
        </div>
      </section>

      <ng-template #noGps>
        <section class="metric-card qs-overlay-section">
          <div class="metric-card-content">No shared GPS data. GNSS is excluded from the overall grade.</div>
        </section>
      </ng-template>

      <section class="metric-card info-card qs-overlay-section" *ngIf="result && (result.alignmentApplied || (result.qualityIssues && result.qualityIssues.length > 0))">
        <div class="metric-card-header">
            <div class="grade-avatar">
                <mat-icon>tune</mat-icon>
            </div>
            <div class="metric-card-heading">
              <div class="metric-card-title">Data Quality</div>
              <div class="metric-card-subtitle">Preprocessing & Artifacts</div>
            </div>
        </div>
        <div class="metric-card-content">
            <div class="quality-item qs-overlay-section" *ngIf="result.alignmentApplied">
                <mat-icon class="info-icon">schedule</mat-icon>
                <span>Auto-aligned by <strong>{{ result.timeOffsetSeconds }}s</strong> to maximize correlation.</span>
            </div>
            
            <div class="quality-issues-list" *ngIf="qualityIssueGroups.length > 0">
                <p class="issues-title">Detected Issues:</p>
                <div class="quality-issue-group" *ngFor="let group of qualityIssueGroups">
                    <button class="issue-group-header qs-overlay-section" type="button"
                        (click)="toggleIssueGroup(group.key)"
                        [attr.aria-expanded]="isIssueGroupExpanded(group.key)">
                        <span class="issue-group-title">
                          <mat-icon>{{ group.icon }}</mat-icon>
                          <span>{{ group.title }}</span>
                          <span class="issue-device-pill issue-group-device" *ngIf="group.deviceLabel"
                            [style.--pill-color]="group.deviceColor">
                            <mat-icon>watch</mat-icon>
                            {{ group.deviceLabel }}
                          </span>
                        </span>
                        <span class="issue-group-meta">
                          <span class="issue-group-count">{{ group.count }}×</span>
                          <span class="issue-group-time" *ngIf="group.firstTimestamp">
                            {{ group.firstTimestamp | date:'shortTime' }}
                            <ng-container *ngIf="group.hasRange">–{{ group.lastTimestamp | date:'shortTime' }}</ng-container>
                          </span>
                          <mat-icon class="issue-group-chevron">
                            {{ isIssueGroupExpanded(group.key) ? 'expand_less' : 'expand_more' }}
                          </mat-icon>
                        </span>
                    </button>
                    <div class="issue-group-details" *ngIf="isIssueGroupExpanded(group.key)">
                        <div class="quality-issue qs-overlay-section" *ngFor="let issue of group.issues" [ngClass]="issue.severity">
                            <mat-icon>{{ getIssueIcon(issue.type) }}</mat-icon>
                            <div class="issue-details">
                                <span class="issue-desc">{{ formatIssueDetail(issue) }}</span>
                                <div class="issue-meta">
                                  <span>{{ toSafeDate(issue.timestamp) | date:'mediumTime' }}</span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
      </section>

      <div class="streams-container">
        <section class="metric-card stream-card qs-overlay-section" *ngFor="let stream of objectKeys(result.metrics.streamMetrics)">
            <div class="metric-card-header">
                <div class="grade-avatar" [ngClass]="getCorrelationGrade(result.metrics.streamMetrics[stream].pearsonCorrelation)">
                    <mat-icon>{{ getGradeIcon(getCorrelationGrade(result.metrics.streamMetrics[stream].pearsonCorrelation)) }}</mat-icon>
                </div>
                <div class="metric-card-heading">
                  <div class="metric-card-title">{{ stream }}</div>
                  <div class="metric-card-subtitle">{{ getCorrelationLabel(result.metrics.streamMetrics[stream].pearsonCorrelation) }}</div>
                </div>
            </div>
            <div class="metric-card-content">
                <div class="correlation-meter" *ngIf="result.metrics.streamMetrics[stream].pearsonCorrelation !== null">
                    <div class="bar-bg">
                        <div class="bar-fill" 
                             [style.width.%]="result.metrics.streamMetrics[stream].pearsonCorrelation * 100"
                             [ngClass]="getCorrelationGrade(result.metrics.streamMetrics[stream].pearsonCorrelation)">
                        </div>
                    </div>
                    <span class="corr-value">
                        {{ result.metrics.streamMetrics[stream].pearsonCorrelation | number:'1.3-3' }} Correlation
                    </span>
                </div>
                <div class="mini-stats">
                    <span>RMSE: <span class="stat-val">{{ altitudeErrors[stream]?.rmse ?? (result.metrics.streamMetrics[stream].rootMeanSquareError | number:'1.1-1') }}</span></span>
                    <span>MAE: <span class="stat-val">{{ altitudeErrors[stream]?.mae ?? (result.metrics.streamMetrics[stream].meanAbsoluteError | number:'1.1-1') }}</span></span>
                </div>
            </div>
        </section>
      </div>

    </div>
  `,
    styleUrls: ['./benchmark-report.component.scss'],
    standalone: false
})
export class BenchmarkReportComponent implements OnChanges {
    @Input() result: BenchmarkResult | null = null;
    @Input() referenceColor: string = '';
    @Input() testColor: string = '';
    @Input() event?: EventInterface;
    @Input() unitSettings?: UserUnitSettingsInterface;
    @Input() summariesSettings?: UserSummariesSettingsInterface;
    @Input() benchmarkReviewTags: string[] = [];
    objectKeys = Object.keys;
    diffChips: BenchmarkDiffChip[] = [];
    rrRows: BenchmarkRRReportRow[] = [];
    altitudeErrors: Record<string, { rmse: string; mae: string }> = {};
    qualityIssueGroups: BenchmarkIssueGroup[] = [];
    expandedIssueGroups = new Set<string>();
    reviewerSummary: BenchmarkReviewerSummary | null = null;
    atAGlanceItems: BenchmarkAtAGlanceItem[] = [];
    reviewerSummaryGrade: Grade = 'fair';
    reviewerSummaryIcon = 'warning';

    private eventColorService = inject(AppEventColorService);
    private benchmarkReviewService = inject(BenchmarkReviewService);

    ngOnChanges(changes: SimpleChanges) {
        if (changes['result'] || changes['event'] || changes['unitSettings'] || changes['summariesSettings']) {
            this.updateDiffChips();
            this.updateRRRows();
            this.updateQualityIssueGroups();
        }

        if (changes['result'] || changes['unitSettings']) {
            this.altitudeErrors = Object.fromEntries(Object.entries(this.result?.metrics?.streamMetrics ?? {})
                .filter(([stream]) => isBenchmarkAltitudeStream(stream))
                .map(([stream, metrics]) => [stream, {
                    rmse: formatBenchmarkAltitudeError(metrics.rootMeanSquareError, this.unitSettings),
                    mae: formatBenchmarkAltitudeError(metrics.meanAbsoluteError, this.unitSettings),
                }]));
        }

        if (changes['result'] || changes['benchmarkReviewTags'] || changes['unitSettings']) {
            this.updateReviewerSummary();
        }
    }

    private updateReviewerSummary(): void {
        this.reviewerSummary = this.benchmarkReviewService.buildSummary(this.result, this.benchmarkReviewTags, this.unitSettings);
        this.atAGlanceItems = this.reviewerSummary.atAGlanceItems;
        this.reviewerSummaryGrade = this.getOverallGrade();
        this.reviewerSummaryIcon = this.getGradeIcon(this.reviewerSummaryGrade);
    }

    getGnssGrade(): Grade {
        return resolveBenchmarkGnssGrade(this.result?.metrics?.gnss?.cep50);
    }

    getStatGapGrade(): Grade | null {
        if (!this.diffChips.length) return null;
        const maxAbs = Math.max(...this.diffChips.map(c => c.absPercent ?? Math.abs(c.percent ?? 0)));

        if (maxAbs <= 5) return 'excellent';

        if (maxAbs <= 10) return 'good';

        if (maxAbs <= 20) return 'fair';

        return 'poor';
    }

    getCorrelationGrade(correlation: number | null): Grade {
        return resolveBenchmarkCorrelationGrade(correlation);
    }

    getOverallGrade(): Grade {
        return this.result ? resolveBenchmarkOverallGrade(this.result, this.getStatGapGrade()) : 'unavailable';
    }

    getStreamGrades(): Grade[] {
        return Object.values(this.result?.metrics.streamMetrics || {})
            .map(m => this.getCorrelationGrade(m.pearsonCorrelation))
            .filter(grade => grade !== 'unavailable');
    }

    getGradeIcon(grade: Grade): string {
        switch (grade) {
            case 'excellent': return 'verified';
            case 'good': return 'check_circle';
            case 'fair': return 'warning';
            case 'poor': return 'error';
            case 'unavailable': return 'info';
        }
    }

    getVerdictTitle(): string {
        switch (this.getOverallGrade()) {
            case 'excellent': return 'Excellent Agreement';
            case 'good': return 'Good Agreement';
            case 'fair': return 'Fair Agreement';
            case 'poor': return 'Poor Agreement';
            case 'unavailable': return this.result?.requiresRegeneration ? 'Regeneration required' : 'Insufficient measurements';
        }
    }

    getInsights(): InsightItem[] {
        if (!this.result) return [];

        const insights: InsightItem[] = [];
        const gnssGrade = this.getGnssGrade();
        const cep50 = this.result.metrics.gnss?.cep50;

        // GNSS insights
        if (gnssGrade === 'unavailable') {
            insights.push({ label: 'No shared GPS data', grade: 'unavailable' });
        } else if (gnssGrade === 'excellent') {
            insights.push({ label: 'GNSS accuracy is excellent', value: `${cep50.toFixed(1)}m CEP50`, grade: 'excellent' });
        } else if (gnssGrade === 'good') {
            insights.push({ label: 'GNSS accuracy is good', value: `${cep50.toFixed(1)}m CEP50`, grade: 'good' });
        } else if (gnssGrade === 'fair') {
            insights.push({ label: 'GNSS shows moderate deviation', value: `${cep50.toFixed(1)}m CEP50`, grade: 'fair' });
        } else {
            insights.push({ label: 'GNSS has significant deviation', value: `${cep50.toFixed(1)}m CEP50`, grade: 'poor' });
        }

        // Stream insights
        for (const [name, metrics] of Object.entries(this.result.metrics.streamMetrics)) {
            const correlation = metrics.pearsonCorrelation;
            const streamGrade = this.getCorrelationGrade(correlation);

            if (streamGrade === 'unavailable') continue;

            if (streamGrade === 'excellent') {
                insights.push({ label: `${name} correlation is excellent`, value: `${(correlation * 100).toFixed(1)}%`, grade: 'excellent' });
            } else if (streamGrade === 'good') {
                insights.push({ label: `${name} correlation is good`, value: `${(correlation * 100).toFixed(1)}%`, grade: 'good' });
            } else if (streamGrade === 'fair') {
                insights.push({ label: `${name} shows moderate correlation`, value: `${(correlation * 100).toFixed(1)}%`, grade: 'fair' });
            } else {
                insights.push({ label: `${name} has weak correlation`, value: `${(correlation * 100).toFixed(1)}%`, grade: 'poor' });
            }
        }

        const statInsight = this.getStatDiffInsight();

        if (statInsight) {
            insights.unshift(statInsight);
        }

        return insights;
    }

    private getStatDiffInsight(): InsightItem | null {
        if (!this.diffChips.length) return null;
        const statGrade = this.getStatGapGrade() || 'poor';
        const sorted = [...this.diffChips].sort((a, b) => (b.absPercent ?? 0) - (a.absPercent ?? 0));
        const top = sorted.slice(0, 2);
        const parts = top.map(c => `${c.label} ${c.display || ''}`.trim());
        const joined = parts.join(' • ');
        let qualifier = '';

        switch (statGrade) {
            case 'excellent': qualifier = 'Stat differences are negligible'; break;
            case 'good': qualifier = 'Stat differences are small'; break;
            case 'fair': qualifier = 'Stat differences are noticeable'; break;
            case 'poor': qualifier = 'Stat differences are large'; break;
        }

        return { label: qualifier, value: joined || undefined, grade: statGrade };
    }

    getIssueIcon(type: string): string {
        switch (type) {
            case 'dropout': return 'signal_disconnected';
            case 'stuck': return 'horizontal_rule';
            case 'cadence_lock': return 'lock';
            default: return 'warning';
        }
    }

    getIssueDeviceLabel(issue: BenchmarkQualityIssue): string | null {
        if (!issue) return null;

        if (issue.deviceName) return issue.deviceName;

        if (issue.source === 'reference') return this.result?.referenceName || null;

        if (issue.source === 'test') return this.result?.testName || null;

        return null;
    }

    getIssueDeviceColor(issue: BenchmarkQualityIssue): string {
        if (issue?.source === 'reference') {
            return this.referenceColor || 'var(--mat-sys-primary)';
        }

        if (issue?.source === 'test') {
            return this.testColor || 'var(--mat-sys-tertiary)';
        }

        if (issue?.deviceName && this.result) {
            if (issue.deviceName === this.result.referenceName) {
                return this.referenceColor || 'var(--mat-sys-primary)';
            }

            if (issue.deviceName === this.result.testName) {
                return this.testColor || 'var(--mat-sys-tertiary)';
            }
        }

        return 'var(--mat-sys-primary)';
    }

    formatIssueDetail(issue: BenchmarkQualityIssue): string {
        if (!issue) return '';

        if (issue.type === 'stuck') {
            const description = issue.description ? issue.description.replace(/^Sensor\s+/i, '') : '';
            const trimmed = description.replace(/^sensor\s+/i, '').trim();

            return trimmed.length > 0 ? `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}` : '';
        }

        return issue.description || '';
    }

    getIssueGroupTitle(issue: BenchmarkQualityIssue): string {
        if (!issue) return '';
        const streamLabel = issue.streamType ? `${issue.streamType} ` : '';
        let title = '';

        switch (issue.type) {
            case 'stuck':
                title = `${streamLabel}sensor stuck`;
                break;
            case 'dropout':
                title = `${streamLabel}signal dropout`;
                break;
            case 'cadence_lock':
                title = `${streamLabel}cadence lock`;
                break;
            default:
                title = issue.description || issue.type;
                break;
        }

        return title.charAt(0).toUpperCase() + title.slice(1);
    }

    /** Safely convert Firestore Timestamp or any date-like value to Date */
    toSafeDate(val: any): Date | null {
        if (!val) return null;

        if (val instanceof Date) return val;

        if (typeof val.toDate === 'function') return val.toDate();

        if (val.seconds !== undefined) return new Date(val.seconds * 1000);

        return new Date(val);
    }

    getCorrelationLabel(score: number | null): string {
        if (score === null || !Number.isFinite(score)) return 'Correlation unavailable';
        const absScore = Math.abs(score);

        if (absScore >= CORRELATION_THRESHOLDS.excellent) return 'Excellent Match';

        if (absScore >= CORRELATION_THRESHOLDS.good) return 'Strong Correlation';

        if (absScore >= CORRELATION_THRESHOLDS.fair) return 'Moderate Correlation';

        return 'Weak Correlation';
    }

    toggleIssueGroup(key: string) {
        if (this.expandedIssueGroups.has(key)) {
            this.expandedIssueGroups.delete(key);
        } else {
            this.expandedIssueGroups.add(key);
        }
    }

    isIssueGroupExpanded(key: string): boolean {
        return this.expandedIssueGroups.has(key);
    }

    private updateRRRows(): void {
        this.rrRows = [];
        const result = this.result;

        if (!result || !this.event || result.requiresRegeneration || result.activityLinksResolved === false
            || !result.referenceId || !result.testId || result.referenceId === result.testId) return;

        const activities = this.event.getActivities();
        const references = activities.filter(activity => activity.getID() === result.referenceId);
        const tests = activities.filter(activity => activity.getID() === result.testId);

        if (references.length !== 1 || tests.length !== 1) return;
        this.rrRows = buildBenchmarkRRReportRows(references[0], tests[0], this.unitSettings);
    }

    private updateDiffChips() {
        if (!this.result || !this.event || this.result.requiresRegeneration) {
            this.diffChips = [];

            return;
        }

        const unitSettings = this.unitSettings;

        if (!unitSettings) {
            this.diffChips = [];

            return;
        }

        const activities = this.event.getActivities?.() || [];
        const reference = activities.find(activity => activity.getID?.() === this.result?.referenceId);
        const test = activities.find(activity => activity.getID?.() === this.result?.testId);

        if (!reference || !test) {
            this.diffChips = [];

            return;
        }

        const compareActivities: ActivityInterface[] = [reference, test];
        const stats = ActivityUtilities.getSummaryStatsForActivities(compareActivities);
        const statsByType = new Map(stats.map(stat => [stat.getType(), stat]));

        const extraStatTypes = [
            DataAltitudeMax.type,
            DataCadenceMax.type,
            DataHeartRateMax.type,
            DataPowerMax.type,
            DataStrokeRateMax.type,
        ];

        extraStatTypes.forEach((statType) => {
            const statA = reference.getStat(statType as any);
            const statB = test.getStat(statType as any);

            if (statA && statB && !statsByType.has(statType)) {
                statsByType.set(statType, statA);
            }
        });

        const statsList = Array.from(statsByType.values()).filter(stat => !RR_METRIC_TYPES.has(stat.getType()));
        const displayedStatsToShow = statsList.map(stat => stat.getType());
        const displayList = buildStatDisplayList(statsList, displayedStatsToShow, unitSettings, compareActivities.map(activity => activity.type));
        const diffMap = buildDiffMapForStats(statsList, displayedStatsToShow, compareActivities, unitSettings);

        this.diffChips = displayList
            .filter(stat => diffMap.has(stat.type))
            .map<BenchmarkDiffChip | null>((stat) => {
                const diff = diffMap.get(stat.type);

                if (!diff) {
                    return null;
                }

                return {
                    label: stat.label,
                    hasDiff: true,
                    display: diff.display,
                    percent: diff.percent,
                    color: this.eventColorService.getDifferenceColor(diff.percent),
                    absPercent: Math.abs(diff.percent ?? 0),
                };
            })
            .filter((chip): chip is BenchmarkDiffChip => chip !== null)
            .sort((left, right) => {
                const leftValue = Number.isFinite(left.percent) ? left.percent : 0;
                const rightValue = Number.isFinite(right.percent) ? right.percent : 0;

                return rightValue - leftValue;
            });
    }

    private updateQualityIssueGroups() {
        const issues = this.result?.qualityIssues ?? [];

        if (!issues.length) {
            this.qualityIssueGroups = [];
            this.expandedIssueGroups.clear();

            return;
        }

        const groups = new Map<string, BenchmarkIssueGroup>();

        for (const issue of issues) {
            const deviceLabel = this.getIssueDeviceLabel(issue);
            const key = [issue.type, issue.streamType || '', deviceLabel || ''].join('|');
            let group = groups.get(key);

            if (!group) {
                group = {
                    key,
                    title: this.getIssueGroupTitle(issue),
                    icon: this.getIssueIcon(issue.type),
                    deviceLabel,
                    deviceColor: this.getIssueDeviceColor(issue),
                    issues: [],
                    count: 0,
                    firstTimestamp: null,
                    lastTimestamp: null,
                    hasRange: false,
                };
                groups.set(key, group);
            }

            group.issues.push(issue);
        }

        const grouped = Array.from(groups.values()).map(group => {
            group.issues.sort((a, b) => this.getIssueTime(a) - this.getIssueTime(b));
            group.count = group.issues.length;
            group.firstTimestamp = this.toSafeDate(group.issues[0]?.timestamp);
            group.lastTimestamp = this.toSafeDate(group.issues[group.issues.length - 1]?.timestamp);
            group.hasRange = group.count > 1 &&
                !!group.firstTimestamp &&
                !!group.lastTimestamp &&
                group.firstTimestamp.getTime() !== group.lastTimestamp.getTime();

            return group;
        });

        grouped.sort((left, right) => {
            if (left.count !== right.count) {
                return right.count - left.count;
            }

            return this.getIssueGroupTime(right) - this.getIssueGroupTime(left);
        });

        this.qualityIssueGroups = grouped;

        const validKeys = new Set(grouped.map(group => group.key));

        for (const key of Array.from(this.expandedIssueGroups)) {
            if (!validKeys.has(key)) {
                this.expandedIssueGroups.delete(key);
            }
        }
    }

    private getIssueTime(issue: BenchmarkQualityIssue): number {
        const date = this.toSafeDate(issue?.timestamp);

        return date ? date.getTime() : 0;
    }

    private getIssueGroupTime(group: BenchmarkIssueGroup): number {
        if (group.lastTimestamp) return group.lastTimestamp.getTime();

        if (group.firstTimestamp) return group.firstTimestamp.getTime();

        return 0;
    }
}
