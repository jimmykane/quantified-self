import { afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, LOCALE_ID, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { distinctUntilChanged, map, skip } from 'rxjs';
import { DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DateAdapter, MAT_DATE_FORMATS, MAT_DATE_LOCALE } from '@angular/material/core';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import dayjs, { type Dayjs } from 'dayjs';
import { PageHeaderComponent } from '../shared/page-header/page-header.component';
import { CompactSelectComponent } from '../shared/compact-select/compact-select.component';
import { TrainingCalendarDateAdapter } from '../../shared/adapters/training-calendar-date-adapter';
import { MAT_DAYJS_DATE_FORMATS } from '../../shared/adapters/mat-dayjs-date.module';
import { AppHapticsService } from '../../services/app.haptics.service';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink, ActivatedRoute } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatListModule } from '@angular/material/list';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatIconModule } from '@angular/material/icon';
import { SummaryDisclosureComponent } from '../shared/summary-disclosure/summary-disclosure.component';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { EChartsHostController, ECHARTS_CARTESIAN_IMMEDIATE_UPDATE_SETTINGS } from '../../helpers/echarts-host-controller';
import { RenderedThemeService } from '../../services/rendered-theme.service';
import { resolveEChartsThemeName } from '../../helpers/echarts-theme.helper';
import { buildDashboardEChartsStyleTokens, buildDashboardEChartsTooltipChrome, renderDashboardEChartsTooltipCard } from '../../helpers/dashboard-echarts-style.helper';
import { LoggerService } from '../../services/logger.service';
import { Auth } from 'app/firebase/auth';
import { AppFunctionsService } from '../../services/app.functions.service';
import { AppUserService } from '../../services/app.user.service';
import { PlanAttributionComponent } from './plan-attribution.component';
import { templateScheduleMode, TRAINING_PLAN_CATALOG, type PlanTemplate, type TemplateScheduleOptions } from '@shared/training-plan-templates';
import { PLAN_WEEKDAYS } from '@shared/training-plan-generation';
import { formatManualWorkoutStructure } from '../../helpers/planned-workout-editor.helper';
import { aggregateWorkoutAnalysesV1, analyzeWorkoutStructureV1 } from '@shared/planned-workout-analysis';
import { formatWorkoutAnalysisSummaryV1, formatWorkoutPrescriptionSummaryV1 } from '@shared/planned-workout-analysis-display';
import { WorkoutProfileComponent } from './workout-profile.component';

type Summary = Omit<PlanTemplate, 'sessions' | 'rest' | 'phases'> & { workoutCount: number };

type Preview = { id: string; name: string; start: string; end: string; dates: string[]; restDays: string[]; conflicts: string[] };

const today = () => {
  const d = new Date();

  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

@Component({
  selector: 'app-plan-catalog', standalone: true, imports: [
    FormsModule, RouterLink, MatButtonModule, MatFormFieldModule, MatInputModule, MatDatepickerModule,
    DatePipe, CompactSelectComponent, PageHeaderComponent, WorkoutProfileComponent, PlanAttributionComponent,
    MatButtonToggleModule, MatListModule, MatProgressSpinnerModule, MatIconModule, SummaryDisclosureComponent,
  ],
  providers: [
    { provide: DateAdapter, useFactory: (locale: string, users: AppUserService) => new TrainingCalendarDateAdapter(locale, users),
      deps: [MAT_DATE_LOCALE, AppUserService] },
    { provide: MAT_DATE_FORMATS, useValue: MAT_DAYJS_DATE_FORMATS },
  ],
  templateUrl: './plan-catalog.component.html', styleUrls: ['./plan-catalog.component.scss'], changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlanCatalogComponent {
  readonly users = inject(AppUserService);
  private readonly auth = inject(Auth);
  private readonly functions = inject(AppFunctionsService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  readonly haptics = inject(AppHapticsService);
  private readonly reviewHeading = viewChild<ElementRef<HTMLElement>>('reviewHeading');
  private readonly errorMessage = viewChild<ElementRef<HTMLElement>>('errorMessage');
  private generation = 0;
  private chartGeneration = 0;
  private readonly chartElement = viewChild<ElementRef<HTMLElement>>('workloadChart');
  private readonly theme = inject(RenderedThemeService);
  private readonly chartHost = new EChartsHostController({
    eChartsLoader: inject(EChartsLoaderService), logger: inject(LoggerService), logPrefix: '[PlanCatalog]',
    deferUntilNearViewport: true, enableMobileTapFeedback: false,
  });
  private readonly onWeekChartClick = (event: { dataIndex?: number }) => {
    if (event.dataIndex !== undefined && Number.isInteger(event.dataIndex)) this.selectWeek(String(event.dataIndex));
  };
  readonly source = signal<PlanTemplate['source']>('catalog');
  readonly items = signal<Summary[]>([]);
  readonly planOptions = computed(() => this.items().map(item => ({ value: item.id, label: item.name })));
  readonly weekKey = computed(() => String(this.week()));
  readonly weekOptions = computed(() => this.weeks().map(index => ({ value: String(index), label: `Week ${index + 1}` })));
  readonly anchorOptions = computed(() => [
    { value: 'start' as const, label: this.flexibleDays() ? 'Start on or after' : 'Start on' },
    { value: 'finish' as const, label: 'Finish on' },
  ]);
  readonly longDayOptions = PLAN_WEEKDAYS.map(day => ({ value: String(day.value), label: day.label }));
  readonly longDayKey = computed(() => String(this.options().longDay));
  readonly patternOptions = computed(() => [
    { value: 'standard' as const, label: this.patternLabel('standard') },
    { value: 'early' as const, label: this.patternLabel('early') },
  ]);
  readonly selected = signal<PlanTemplate | null>(null);
  readonly flexibleDays = computed(() => {
    const plan = this.selected();

    return !!plan && templateScheduleMode(plan) === 'flexible';
  });
  readonly week = signal(0);
  readonly options = signal<TemplateScheduleOptions>({ anchor: 'start', date: today(), longDay: 0, pattern: 'standard' });
  readonly pickerDate = computed(() => this.options().date ? dayjs(this.options().date) : null);
  readonly weekdays = PLAN_WEEKDAYS;
  readonly preview = signal<Preview | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly weeks = computed(() => Array.from({ length: Math.ceil((this.selected()?.days ?? 0) / 7) }, (_, i) => i));
  readonly sessions = computed(() => this.selected()?.sessions.filter(s => Math.floor(s.day / 7) === this.week()) ?? []);
  private readonly locale = inject(LOCALE_ID);
  readonly weekRows = computed(() => this.sessions().map(s => ({ ...s,
    totals: formatWorkoutPrescriptionSummaryV1(s.structure, this.users.user()?.settings?.unitSettings ?? null, s.structure.sport, this.locale),
    steps: formatManualWorkoutStructure(s.structure, this.users.user()?.settings?.unitSettings ?? null, this.locale, true) })));
  readonly workloads = computed(() => {
    const plan = this.selected();

    if (!plan) return [];
    const settings = this.users.user()?.settings?.unitSettings ?? null;

    const weeks = this.weeks().map(index => {
      const workouts = plan.sessions.filter(s => Math.floor(s.day / 7) === index);

      try {
        const total = aggregateWorkoutAnalysesV1(workouts.map(s => analyzeWorkoutStructureV1(s.structure)), { sourceComplete: true });
        const sport = workouts.length && workouts.every(s => s.structure.sport === workouts[0].structure.sport) ? workouts[0].structure.sport : undefined;

        return { seconds: total.summary.duration.coveredSubtotalRange?.maximumSeconds ?? 0,
          partial: !total.summary.duration.completeRange, text: formatWorkoutAnalysisSummaryV1(total.summary, settings, sport, this.locale) };
      } catch { return { seconds: 0, partial: true, text: 'Weekly totals unavailable' }; }
    });

    return weeks;
  });
  readonly hasPartialWorkloads = computed(() => this.workloads().some(load => load.partial));
  patternLabel(pattern: TemplateScheduleOptions['pattern']): string {
    const plan = this.selected();

    if (!plan) return '';

    return plan.sessions.filter(s => s.day < 7).map(s => this.dayLabel(s.day, true, pattern)).join(' · ');
  }
  dayLabel(offset: number, workout = false, pattern = this.options().pattern): string {
    if (!this.flexibleDays()) return 'Day ' + (offset + 1);
    const index = workout && pattern === 'early' && offset % 7 === 1 ? offset - 1 : offset;
    const weekday = (this.options().longDay + 1 + index) % 7;

    return this.weekdays.find(d => d.value === weekday)?.label ?? '';
  }
  readonly weekRest = computed(() => (this.selected()?.rest ?? []).filter(day => Math.floor(day / 7) === this.week()));
  readonly ownerUid = computed(() => this.users.user()?.uid);
  readonly weekPhases = computed(() => {
    const firstDay = this.week() * 7;

    return this.selected()?.phases.filter(phase => phase.start < firstDay + 7 && phase.end >= firstDay) ?? [];
  });
  constructor() {
    afterRenderEffect(() => {
      const host = this.chartElement()?.nativeElement;
      const workloads = this.workloads();
      const selectedWeek = this.week();
      const dark = this.theme.darkTheme();
      const generation = ++this.chartGeneration;

      if (!host || !workloads.length) {
        this.chartHost.dispose();

        return;
      }

      void this.chartHost.init(host, resolveEChartsThemeName(dark)).then(chart => {
        if (!chart || generation !== this.chartGeneration) return;

        chart.off('click', this.onWeekChartClick);
        chart.on('click', this.onWeekChartClick);
        const style = buildDashboardEChartsStyleTokens(dark, host.clientWidth);
        const colors = getComputedStyle(host);
        const primary = colors.getPropertyValue('--mat-sys-primary').trim() || style.textColor;
        const secondary = colors.getPropertyValue('--mat-sys-secondary').trim() || style.secondaryTextColor;
        this.chartHost.setOption({
          animation: false, backgroundColor: 'transparent',
          grid: { top: 8, right: 12, bottom: 32, left: 44 },
          xAxis: { type: 'category', data: workloads.map((_, index) => String(index + 1)),
            axisLabel: { color: style.secondaryTextColor }, axisTick: { show: false } },
          yAxis: { type: 'value', min: 0, splitLine: { lineStyle: { color: style.gridColor } },
            axisLabel: { color: style.secondaryTextColor, formatter: '{value} h' } },
          tooltip: {
            ...buildDashboardEChartsTooltipChrome(style),
            trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true,
            formatter: params => {
              const entry = Array.isArray(params) ? params[0] : params;
              const workload = entry && workloads[entry.dataIndex];

              return workload ? renderDashboardEChartsTooltipCard(style, {
                title: `Week ${entry.dataIndex + 1}`, subtitle: workload.text,
              }) : '';
            },
          },
          series: [{ type: 'bar', barMaxWidth: 42, data: workloads.map((load, index) => ({
            value: load.seconds / 3600,
            itemStyle: { color: index === selectedWeek ? primary : secondary,
              opacity: load.partial ? 0.5 : 1, borderRadius: [4, 4, 0, 0] },
          })) }],
        }, ECHARTS_CARTESIAN_IMMEDIATE_UPDATE_SETTINGS);
        this.chartHost.scheduleResize();
      });
    });
    this.destroy.onDestroy(() => { this.chartGeneration++; this.chartHost.dispose(); });
    this.route.queryParamMap.pipe(
      map(params => params.get('template')), distinctUntilChanged(), skip(1), takeUntilDestroyed(),
    ).subscribe(() => { void this.openSource('catalog'); });
    effect(() => {
      const uid = this.ownerUid();
      untracked(() => { void this.openSource('catalog', uid); });
    });
  }
  selectSource(source: PlanTemplate['source']): void {
    if (source === this.source() || this.busy()) return;
    this.haptics.selection();
    void this.openSource(source);
  }
  selectWeek(value: string | null): void {
    const index = Number(value);

    if (value === null || !this.weeks().includes(index) || this.week() === index || this.busy()) return;
    this.week.set(index);
    this.haptics.selection();
  }
  selectAnchor(anchor: TemplateScheduleOptions['anchor']): void {
    if (this.busy() || anchor === this.options().anchor) return;
    this.haptics.selection(); this.change({ anchor });
  }
  selectLongDay(value: string | null): void {
    const longDay = Number(value);

    if (value === null || this.busy() || this.options().anchor === 'finish' || !this.weekdays.some(day => day.value === longDay) || this.options().longDay === longDay) return;
    this.haptics.selection(); this.change({ longDay });
  }
  selectPattern(pattern: TemplateScheduleOptions['pattern']): void {
    if (this.busy() || pattern === this.options().pattern) return;
    this.haptics.selection(); this.change({ pattern });
  }
  setDate(value: Dayjs | null) {
    const date = value?.isValid() ? value.format('YYYY-MM-DD') : '';

    if (date !== this.options().date) this.change({ date });
  }
  private async request<T>(payload: Record<string, unknown>, current: () => boolean) {
    return (await this.functions.call<Record<string, unknown>, T>('trainingPlanTemplates', payload, { canExecute: current })).data;
  }
  private async run(work: (current: () => boolean) => Promise<void>) {
    const generation = ++this.generation, uid = this.users.user()?.uid, session = this.auth.currentUser;

    const current = () => !this.destroy.destroyed && !!uid && session?.uid === uid && session === this.auth.currentUser &&
      this.users.user()?.uid === uid && generation === this.generation;

    this.error.set('');

    if (!current()) { this.busy.set(false);

      return; }

    this.busy.set(true);

    try { await work(current); }
    catch (error) {
      if (!current()) return;
      const details = (error as { details?: { requiresNewPreview?: boolean } } | null)?.details;

      if (details?.requiresNewPreview === true) {
        this.preview.set(null);
        this.error.set('This preview is out of date. Preview the dates again before adding your plan.');
        this.haptics.error();
        afterNextRender(() => { if (current()) this.errorMessage()?.nativeElement.focus(); }, { injector: this.injector });
      } else {
        this.error.set(error instanceof Error ? error.message : 'Could not load the plan. Try again.');
        this.haptics.error();
      }
    }
    finally { if (current()) this.busy.set(false); }
  }
  async openSource(source: PlanTemplate['source'], uid = this.users.user()?.uid) {
    this.generation++;
    this.source.set(source); this.selected.set(null); this.items.set([]); this.preview.set(null); this.week.set(0); this.error.set('');

    if (!uid) { this.busy.set(false);

      return; }

    if (source === 'catalog') {
      this.items.set(TRAINING_PLAN_CATALOG.map(t => ({ ...t, workoutCount: t.sessions.length })));
      const id = this.route.snapshot.queryParamMap.get('template');
      this.selected.set(TRAINING_PLAN_CATALOG.find(plan => plan.id === id) ?? TRAINING_PLAN_CATALOG[0]);
      this.busy.set(false);
    } else await this.run(async current => {
      const items = await this.request<Summary[]>({ action: 'list', source }, current);

      if (!current()) return;
      this.items.set(items);

      if (items.length) await this.loadPrivateTemplate(items[0].id, current);
    });
  }
  async selectById(id: string): Promise<void> {
    if (this.busy() || this.selected()?.id === id) return;
    const item = this.items().find(t => t.id === id);

    if (!item) return;
    this.haptics.selection();

    if (item.source === 'private') {
      this.preview.set(null);
      this.week.set(0);
      this.selected.set(null);
      await this.run(current => this.loadPrivateTemplate(id, current));

      return;
    }

    await this.router.navigate([], { relativeTo: this.route, queryParams: { template: id }, queryParamsHandling: 'merge' });
  }
  private async loadPrivateTemplate(id: string, current: () => boolean) {
    const template = await this.request<PlanTemplate>({ action: 'get', source: 'private', id }, current);

    if (current()) this.selected.set(template);
  }
  change(options: Partial<TemplateScheduleOptions>) {
    this.generation++; this.busy.set(false); this.preview.set(null); this.error.set('');
    const next = { ...this.options(), ...options };

    if (next.anchor === 'finish' && next.date) next.longDay = new Date(next.date + 'T12:00:00Z').getUTCDay();
    this.options.set(next);
  }
  async review() {
    const item = this.selected();

    if (!item || this.busy() || !this.options().date) return;
    this.haptics.selection();
    this.preview.set(null);
    await this.run(async current => {
      const result = await this.request<Preview>({ action: 'preview', source: item.source, id: item.id, version: item.version, options: this.options() }, current);

      if (!current()) return;
      this.preview.set(result);
      afterNextRender(() => {
        if (!current() || this.preview() !== result) return;
        const heading = this.reviewHeading()?.nativeElement;
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView?.({ block: 'start' });
      }, { injector: this.injector });
    });
  }
  async confirm() {
    const review = this.preview();

    if (!review || this.busy()) return;
    await this.run(async current => {
      const result = await this.request<{planId: string}>({ action: 'apply', proposalId: review.id }, current);

      if (current()) {
        this.haptics.success();
        await this.router.navigate(['/training/plans/plan', result.planId]);
      }
    });
  }
}
