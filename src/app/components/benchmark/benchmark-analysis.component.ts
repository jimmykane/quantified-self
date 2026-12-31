import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { Clipboard } from '@angular/cdk/clipboard';
import { AppThemes, ChartCursorBehaviours, XAxisTypes, type User } from '@sports-alliance/sports-lib';
import { BenchmarkSourceChangedError, type AppEventInterface } from '@shared/app-event.interface';
import type { AssistantQuotaStatus } from '@shared/assistant.types';
import { BENCHMARK_TOTAL_METRICS, benchmarkTerminalReceiptErrorSchema, type BenchmarkAnalysisRequest, type BenchmarkFindingKind, type BenchmarkSavedAnalysis } from '@shared/benchmark-analysis';
import type { BenchmarkRecording } from '@shared/benchmark-group-evidence';
import { benchmarkSourceManifest, type BenchmarkEvidenceReadiness } from '@shared/benchmark-evidence-snapshot';
import { sha256Hex } from '../../helpers/file-content-hash.helper';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { MaterialModule } from '../../modules/material.module';
import { SharedModule } from '../../modules/shared.module';
import { CompactRowComponent } from '../shared/compact-row/compact-row.component';
import { CompactSelectComponent, type CompactSelectOption } from '../shared/compact-select/compact-select.component';
import { DetailLoadStatusComponent } from '../loading/detail-load-status.component';
import { BenchmarkAnalysisService } from '../../services/benchmark-analysis.service';
import { AssistantQuotaService } from '../../services/assistant-quota.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppThemeService } from '../../services/app.theme.service';
import { BrowserCompatibilityService } from '../../services/browser.compatibility.service';
import { buildBenchmarkAnalysisChart, buildBenchmarkFindingDisplays, benchmarkNumber, benchmarkTime, replaceBenchmarkAliases,
  relatedBenchmarkFindings, type BenchmarkFindingDisplay } from './benchmark-analysis-view.helper';

export interface BenchmarkAnalysisData { event: AppEventInterface; user: User; }

@Component({
  selector: 'app-benchmark-analysis', standalone: true,
  imports: [CommonModule, MaterialModule, SharedModule, CompactRowComponent, CompactSelectComponent, DetailLoadStatusComponent],
  templateUrl: './benchmark-analysis.component.html', styleUrls: ['./benchmark-analysis.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BenchmarkAnalysisComponent implements OnInit {
  readonly data = input.required<BenchmarkAnalysisData>();
  private readonly service = inject(BenchmarkAnalysisService);
  private readonly quotaService = inject(AssistantQuotaService);
  private readonly colors = inject(AppEventColorService);
  private readonly haptics = inject(AppHapticsService);
  private readonly browser = inject(BrowserCompatibilityService);
  private readonly clipboard = inject(Clipboard);
  private readonly destroyRef = inject(DestroyRef);
  private readonly theme = inject(AppThemeService);
  private request: BenchmarkAnalysisRequest | null = null;
  private preparedRecordings: BenchmarkRecording[] | null = null;
  private readonly chartRecordings = signal<BenchmarkRecording[] | null>(null);

  readonly activities = computed(() => this.data().event.getActivities());
  readonly choices = computed(() => this.activities().flatMap(activity => {
    const id = activity.getID();

    return id ? [{ id, label: activity.creator?.name || 'Recording', color: this.colors.getActivityColor(this.activities(), activity) }] : [];
  }));
  readonly selectedIds = signal<string[]>([]);
  readonly referenceId = signal<string | null>(null);
  readonly language = signal<'en' | 'sl'>('en');
  readonly autoAlignTime = signal(true);
  readonly quota = signal<AssistantQuotaStatus | null>(null);
  readonly loading = signal(true);
  readonly evidenceReadiness = signal<{ status: BenchmarkEvidenceReadiness['status'] | 'unavailable'; revision: number } | null>(null);
  readonly shareDeviceLabels = signal(false);
  readonly evidenceError = signal('');
  readonly generationPhase = signal<'savingEvidence' | 'preparing' | 'generating' | 'checking' | 'refreshing' | null>(null);
  readonly generating = computed(() => this.generationPhase() !== null);
  readonly generationMessage = computed(() => {
    switch (this.generationPhase()) {
      case 'savingEvidence': return 'Preparing comparison evidence…';
      case 'preparing': return 'Preparing recordings…';
      case 'generating': return 'Generating AI analysis…';
      case 'checking': return 'Checking analysis status…';
      case 'refreshing': return 'Refreshing credit balance…';
      default: return '';
    }
  });
  readonly loadError = signal(false);
  readonly loadingChart = signal(false);
  readonly chartError = signal(false);
  readonly error = signal('');
  private readonly sourceStatus = linkedSignal<BenchmarkAnalysisData, { revision: number; pending: boolean }>({
    source: this.data,
    computation: (data, previous) => {
      const revision = data.event.benchmarkSourceRevision ?? 0;

      return previous && previous.value.revision > revision
        ? previous.value : { revision, pending: data.event.benchmarkSourceWritePending === true };
    },
  });
  readonly pendingSource = computed(() => this.sourceStatus().pending);
  private readonly reportSourceManifest = signal<string | null>(null);
  private readonly currentSourceManifest = computed(() => {
    try { return benchmarkSourceManifest(this.data().event); } catch { return null; }
  });
  readonly result = signal<BenchmarkSavedAnalysis | null>(null);
  readonly stale = computed(() => {
    const result = this.result();

    const manifest = this.reportSourceManifest();

    return !!result && (!result.sourceDigest || manifest === null || manifest !== this.currentSourceManifest()
      || this.pendingSource() || this.sourceStatus().revision !== result.sourceRevision
      || result.activityIds.some(id => !this.choices().some(choice => choice.id === id)));
  });
  readonly tab = signal(0);
  readonly kindFilter = signal<BenchmarkFindingKind | 'all'>('all');
  readonly metricFilter = signal('all');
  readonly activeId = signal<string | null>(null);
  readonly metricType = signal<string | null>(null);
  readonly focus = signal<{ start: number; end: number } | null>(null);
  readonly copied = signal(false);
  readonly copying = signal(false);
  readonly configurationOpen = signal(true);
  readonly darkTheme = computed(() => this.theme.appTheme() === AppThemes.Dark);
  readonly units = computed(() => normalizeUserUnitSettings(this.data().user.settings?.unitSettings));
  readonly durationAxis = XAxisTypes.Duration;
  readonly cursor = ChartCursorBehaviours.ZoomX;
  readonly selectedChoices = computed(() => this.choices().filter(choice => this.selectedIds().includes(choice.id)));
  readonly referenceOptions = computed<CompactSelectOption[]>(() => [
    { value: null, label: 'No reference' },
    ...this.selectedChoices().map(choice => ({ value: choice.id, label: choice.label })),
  ]);
  readonly languageOptions: readonly CompactSelectOption<'en' | 'sl'>[] = [
    { value: 'en', label: 'English' }, { value: 'sl', label: 'Slovenščina' },
  ];
  readonly findingKinds: readonly CompactSelectOption<BenchmarkFindingKind | 'all'>[] = [
    { value: 'all', label: 'All findings' }, { value: 'agreement', label: 'Agreement' },
    { value: 'difference', label: 'Differences' }, { value: 'quality', label: 'Data quality' },
  ];
  readonly canPrepare = computed(() => !this.loadError() && !this.loading() && !this.generating() && !this.pendingSource()
    && this.selectedIds().length >= 2 && this.selectedIds().length <= 10 && this.selectedChoices().length === this.selectedIds().length);
  readonly canGenerate = computed(() => this.canPrepare() && (this.quota()?.remainingCount ?? 0) > 0);
  readonly evidenceStatus = computed(() => {
    const readiness = this.evidenceReadiness();

    if (this.pendingSource()) return 'Recordings are updating';

    if (!readiness || readiness.status === 'needs_preparation') return 'Evidence needs preparation';

    if (readiness.status === 'unavailable' || readiness.status === 'write_pending') return 'Evidence availability could not be verified';

    return readiness.status === 'current' && readiness.revision === this.sourceStatus().revision
      ? 'Evidence available through MCP' : 'Historical evidence; refresh to compare current recordings';
  });
  readonly resultDevices = computed(() => (this.result()?.activityIds ?? []).map((id, i) => this.choices().find(choice => choice.id === id)
    ?? { id, label: `Recording ${i + 1}`, color: 'var(--mat-sys-outline)' }));
  readonly findings = computed(() => {
    const result = this.result();

    return result ? buildBenchmarkFindingDisplays(result, this.resultDevices(), this.units()) : [];
  });
  readonly filteredFindings = computed(() => this.findings().filter(item => (this.kindFilter() === 'all' || this.kindFilter() === item.finding.kind)
    && (this.metricFilter() === 'all' || this.metricFilter() === item.finding.type)));
  readonly active = computed(() => this.findings().find(item => item.finding.id === this.activeId()) ?? this.filteredFindings()[0] ?? null);
  readonly related = computed(() => this.active() ? relatedBenchmarkFindings(this.active()!.finding, this.findings()) : []);
  readonly metrics = computed(() => this.result()?.evidence.metrics ?? []);
  readonly metricOptions = computed(() => this.metrics().map(item => ({ value: item.type, label: item.type })));
  readonly metricFilterOptions = computed(() => [{ value: 'all', label: 'All metrics' }, ...this.metricOptions()]);
  readonly metric = computed(() => this.metrics().find(item => item.type === this.metricType()) ?? this.metrics()[0] ?? null);
  readonly missingReference = computed(() => {
    const metric = this.metric(), reference = this.result()?.reference;

    return !!metric && reference !== null && reference !== undefined && !BENCHMARK_TOTAL_METRICS.includes(metric.type)
      && !metric.pairs.some(pair => pair.a === reference || pair.b === reference);
  });
  readonly metricFindings = computed(() => this.findings().filter(item => item.finding.type === this.metric()?.type));
  readonly overall = computed(() => this.result() ? replaceBenchmarkAliases(this.result()!.interpretation.summary, this.resultDevices()) : '');
  readonly metricInterpretation = computed(() => {
    const metric = this.result()?.interpretation.metrics.find(item => item.type === this.metric()?.type);

    return replaceBenchmarkAliases(metric?.interpretation ?? '', this.resultDevices());
  });
  readonly metricRows = computed(() => {
    const metric = this.metric(), evidence = this.result()?.evidence;

    return metric && evidence ? this.resultDevices().map((device, i) => ({ ...device, value: benchmarkNumber(metric.type, metric.values[i], this.units()),
      coverage: !BENCHMARK_TOTAL_METRICS.includes(metric.type) ? `${(metric.counts[i] / evidence.expectedSamples * 100).toFixed(1)}%` : '—' })) : [];
  });
  readonly matrix = computed(() => {
    const metric = this.metric();

    return metric ? this.resultDevices().map((device, a) => ({ label: device.label, cells: this.resultDevices().map((_, b) => {
      const pair = metric.pairs.find(item => item.a === Math.min(a, b) && item.b === Math.max(a, b));

      return a === b ? '—' : pair ? benchmarkNumber(metric.type, pair.mae, this.units()) : 'Unavailable';
    }) })) : [];
  });
  readonly chart = computed(() => {
    const result = this.result(), recordings = this.chartRecordings(), type = this.tab() === 1 ? this.active()?.finding.type : this.metric()?.type;

    return result && recordings && type && !this.stale()
      ? buildBenchmarkAnalysisChart(recordings, result, this.resultDevices(), type, this.units(), this.focus()) : null;
  });
  readonly chartDomain = computed(() => ({ start: this.chart()?.minX ?? 0, end: this.chart()?.maxX ?? 1 }));
  readonly activeInterval = computed(() => {
    const finding = this.active()?.finding;

    return finding?.from !== null && finding?.from !== undefined && finding.to !== null
      ? `${benchmarkTime(finding.from, this.units())} – ${benchmarkTime(finding.to, this.units())}` : '';
  });
  readonly measurementContext = computed(() => {
    const result = this.result();

    if (!result) return '';
    const devices = this.resultDevices();
    const reference = result.reference === null ? 'No reference device' : `Reference: ${devices[result.reference]?.label}`;
    const offsets = result.evidence.offsets.map((seconds, index) => `${devices[index]?.label}: ${seconds > 0 ? '+' : ''}${seconds}s${result.evidence.alignment[index] === 'unavailable' ? ' (timing uncertain)' : ''}`).join(' · ');

    return `${reference} · ${result.evidence.expectedSamples.toLocaleString()} comparison points, ${result.evidence.stepSeconds}s apart · Time adjustments: ${offsets}`;
  });
  readonly reportSections = computed(() => this.metrics().map(metric => ({ type: metric.type,
    interpretation: replaceBenchmarkAliases(this.result()?.interpretation.metrics.find(item => item.type === metric.type)?.interpretation ?? '', this.resultDevices()),
    findings: this.findings().filter(item => item.finding.type === metric.type).slice(0, 3) })));

  ngOnInit(): void {
    this.selectedIds.set(this.choices().slice(0, 10).map(choice => choice.id));
    void this.load();
  }

  private get eventId(): string { return this.data().event.getID() ?? ''; }
  private get current(): boolean { return !this.destroyRef.destroyed && this.service.isOwner(this.data().user.uid); }

  async load(): Promise<void> {
    this.loading.set(true); this.loadError.set(false); this.error.set('');
    const comparison = this.data();

    try {
      const [saved, quota] = await Promise.all([this.service.load(this.data().user, this.eventId), this.quotaService.loadQuotaStatus()]);

      const manifest = saved.result ? await this.verifiedManifest(saved.result, saved.savedReportCurrent === true) : null;

      if (!this.current) return;
      this.quota.set(quota);
      this.evidenceReadiness.set({ status: saved.status, revision: saved.sourceRevision });

      if (saved.sourceRevision > this.sourceStatus().revision
        || (comparison === this.data() && saved.sourceRevision === this.sourceStatus().revision)) {
        this.sourceStatus.set({ revision: saved.sourceRevision, pending: saved.pending });
      }

      if (saved.result) {
        this.setResult(saved.result, manifest);
        this.tab.set(0);

        if (saved.result.activityIds.every(id => this.choices().some(choice => choice.id === id))) {
          this.selectedIds.set(saved.result.activityIds);
          this.referenceId.set(saved.result.reference === null ? null : saved.result.activityIds[saved.result.reference]);
          this.language.set(saved.result.language); this.autoAlignTime.set(saved.result.autoAlignTime);
        }
      } else this.reportSourceManifest.set(null);
    } catch { if (this.current) this.loadError.set(true); }
    finally { if (this.current) this.loading.set(false); }
  }

  private async verifiedManifest(result: BenchmarkSavedAnalysis, serverCurrent: boolean): Promise<string | null> {
    const manifest = this.currentSourceManifest();

    if (!serverCurrent || !result.sourceDigest || manifest === null) return null;

    try { return await sha256Hex([manifest]) === result.sourceDigest ? manifest : null; } catch { return null; }
  }

  private setResult(result: BenchmarkSavedAnalysis, manifest: string | null): void {
    this.reportSourceManifest.set(manifest);
    this.chartRecordings.set(null);
    this.loadingChart.set(false);
    this.configurationOpen.set(false);
    this.result.set(result); this.activeId.set(result.interpretation.findings[0]?.id ?? result.evidence.findings[0]?.id ?? null);
    this.metricType.set(result.evidence.metrics[0]?.type ?? null); this.focus.set(null); this.chartError.set(false);
    this.kindFilter.set('all'); this.metricFilter.set('all');
  }

  selectDevices(ids: string[]): void {
    if (ids.length > 10) return;
    this.selectedIds.set(this.choices().filter(choice => ids.includes(choice.id)).map(choice => choice.id));

    if (this.referenceId() && !ids.includes(this.referenceId()!)) this.referenceId.set(null);
    this.request = null; this.haptics.selection();
  }
  selectReference(id: string | null): void { if (id !== this.referenceId()) { this.referenceId.set(id); this.request = null; this.haptics.selection(); } }
  selectLanguage(language: 'en' | 'sl'): void { if (language !== this.language()) { this.language.set(language); this.request = null; this.haptics.selection(); } }
  selectAlignment(value: boolean): void { if (value !== this.autoAlignTime()) { this.autoAlignTime.set(value); this.request = null; this.haptics.selection(); } }

  toggleShareDeviceLabels(checked: boolean): void {
    if (checked === this.shareDeviceLabels()) return;
    this.shareDeviceLabels.set(checked); this.haptics.selection();
  }

  async prepareExternalEvidence(): Promise<void> {
    if (!this.canPrepare()) return;
    this.generationPhase.set('savingEvidence'); this.evidenceError.set(''); this.haptics.selection();

    try {
      const activityIds = [...this.selectedIds()];

      const readiness = await this.service.saveEvidence(this.data().user, { eventId: this.eventId, activityIds,
        reference: this.referenceId() ? activityIds.indexOf(this.referenceId()!) : null, autoAlignTime: this.autoAlignTime() }, this.shareDeviceLabels());

      if (this.current) {
        this.evidenceReadiness.set({ status: readiness.status, revision: readiness.sourceRevision });

        if (readiness.savedReportCurrent === false) this.reportSourceManifest.set(null);
        this.haptics.success();
      }
    } catch (error) {
      if (this.current) { this.evidenceError.set(error instanceof Error ? error.message : 'Could not prepare evidence.'); this.haptics.error(); }
    } finally { if (this.current) this.generationPhase.set(null); }
  }

  async generate(retry = false): Promise<void> {
    if (this.generating() || (!retry && !this.canGenerate()) || (retry && !this.request)) return;
    this.generationPhase.set(retry ? 'checking' : 'preparing'); this.error.set(''); this.haptics.selection();

    try {
      if (!retry || !this.request) {
        const requestId = this.browser.createRandomUUID();

        if (!requestId) throw new Error('Secure request IDs are unavailable.');
        const activityIds = [...this.selectedIds()];

        const prepared = await this.service.prepare(this.data().user, { eventId: this.eventId, requestId, activityIds,
          reference: this.referenceId() ? activityIds.indexOf(this.referenceId()!) : null, autoAlignTime: this.autoAlignTime(), language: this.language() });

        if (!this.current) return;
        this.request = prepared.request; this.preparedRecordings = prepared.recordings;
      }

      if (!retry) this.generationPhase.set('generating');
      const result = await this.service.generate(this.data().user, this.request);
      const manifest = await this.verifiedManifest(result, true);

      if (!this.current) return;

      if (result.sourceRevision > this.sourceStatus().revision) this.sourceStatus.set({ revision: result.sourceRevision, pending: false });
      this.setResult(result, manifest); this.chartRecordings.set(this.preparedRecordings);
      this.request = null; this.preparedRecordings = null; this.tab.set(0); this.haptics.success();
    } catch (error) {
      if (this.current) {
        if (benchmarkTerminalReceiptErrorSchema.safeParse(error).success) {
          this.request = null;
          this.preparedRecordings = null;
          this.error.set('The previous analysis could not be recovered.');
        } else {
          this.error.set(error instanceof Error ? error.message : 'Analysis could not finish.');
        }

        this.haptics.error();
      }
    } finally {
      if (this.current) {
        this.generationPhase.set('refreshing');
        const quota = await this.quotaService.loadQuotaStatus();

        if (this.current) {
          this.quota.set(quota);
          this.generationPhase.set(null);
        }
      }
    }
  }

  get canRetry(): boolean { return this.request !== null; }

  async ensureChart(): Promise<void> {
    const result = this.result();

    if (!result?.sourceDigest || this.stale() || this.chartRecordings() || this.loadingChart()) return;
    this.loadingChart.set(true); this.chartError.set(false);

    try {
      const data = await this.service.recordings(this.data().user, this.eventId, result.activityIds, result.sourceRevision, result.sourceDigest);

      if (this.current && result === this.result()) this.chartRecordings.set(data.recordings);
    } catch (error) {
      if (this.current && result === this.result()) {
        if (error instanceof BenchmarkSourceChangedError) this.reportSourceManifest.set(null);
        else this.chartError.set(true);
      }
    }
    finally { if (this.current && result === this.result()) this.loadingChart.set(false); }
  }

  selectTab(value: number): void {
    if (value !== this.tab()) {
      this.tab.set(value);
      this.focus.set(value === 1 ? this.findingRange(this.active()) : null);
      this.haptics.selection();
    }

    if (value === 1 || value === 2) void this.ensureChart();
  }
  viewAllFindings(): void {
    const first = this.findings()[0];

    if (first) this.selectFinding(first, true);
  }
  selectFinding(item: BenchmarkFindingDisplay, navigate = false): void {
    this.activeId.set(item.finding.id); this.metricType.set(item.finding.type);
    this.focus.set(this.findingRange(item));

    if (navigate) { this.kindFilter.set('all'); this.metricFilter.set('all'); this.tab.set(1); }

    this.haptics.selection(); void this.ensureChart();
  }
  private findingRange(item: BenchmarkFindingDisplay | null): { start: number; end: number } | null {
    const finding = item?.finding;

    return finding && finding.from !== null && finding.to !== null ? { start: finding.from, end: finding.to } : null;
  }
  filterMetric(value: string): void { this.metricFilter.set(value); this.activeId.set(this.filteredFindings()[0]?.finding.id ?? null); this.focus.set(this.findingRange(this.active())); this.haptics.selection(); }
  filterKind(value: BenchmarkFindingKind | 'all'): void { this.kindFilter.set(value); this.activeId.set(this.filteredFindings()[0]?.finding.id ?? null); this.focus.set(this.findingRange(this.active())); this.haptics.selection(); }
  selectMetric(value: string): void { if (value !== this.metricType()) { this.metricType.set(value); this.focus.set(null); this.haptics.selection(); } }
  toggleConfiguration(): void { this.configurationOpen.update(value => !value); this.haptics.selection(); }

  resetFocus(): void { this.focus.set(null); this.haptics.selection(); }
  async copyReport(): Promise<void> {
    const result = this.result();

    if (!result || !this.current || this.copying()) return;

    if (!this.stale()) {
      this.copying.set(true);
      let verified = false;

      try { verified = await this.service.isSavedReportCurrent(this.data().user, this.eventId, result); }
      catch { /* Without fresh confirmation, the saved report can still be copied as historical. */ }
      finally { this.copying.set(false); }

      if (!this.current || this.result() !== result) return;

      if (!verified) this.reportSourceManifest.set(null);
    }

    const text = [this.stale() ? 'Historical AI benchmark analysis' : 'AI benchmark analysis', this.overall(), ...this.reportSections().flatMap(section => [section.type, section.interpretation,
      ...section.findings.map(item => `${item.title}: ${item.detail}. ${item.interpretation}`)]),
    this.measurementContext(), 'Measurements describe recorded agreement and differences. Accuracy requires an independent reference.'].join('\n');

    this.copied.set(this.clipboard.copy(text));

    if (this.copied()) this.haptics.success(); else this.haptics.error();
  }
}
