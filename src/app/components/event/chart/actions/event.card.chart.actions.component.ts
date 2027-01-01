import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, inject, signal } from '@angular/core';
import {
  EVENT_LINE_CONTINUITY_OPTIONS, MAX_EVENT_LINE_GAP_SECONDS, isValidEventLineGapSeconds,
  equalEventLineContinuity, resolveEventLineContinuity, type EventLineContinuityMode, type EventLineContinuitySettings,
} from '../../../../helpers/event-chart-line-continuity.helper';
import { ChartCursorBehaviours, XAxisTypes } from '@sports-alliance/sports-lib';
import { User } from '@sports-alliance/sports-lib';
import { AppAnalyticsService } from '../../../../services/app.analytics.service';
import { AppHapticsService } from '../../../../services/app.haptics.service';
import { EventInterface } from '@sports-alliance/sports-lib';
import { MenuRadioListOption } from '../../../shared/menu-radio-list/menu-radio-list.component';
import type { MatSlideToggleChange } from '@angular/material/slide-toggle';

interface ChartSeriesMenuItem {
  dataType: string;
  label: string;
  color: string;
  visible: boolean;
}

let nextGapLimitID = 0;

@Component({
  selector: 'app-event-card-chart-actions',
  templateUrl: './event.card.chart.actions.component.html',
  styleUrls: ['./event.card.chart.actions.component.scss'],
  providers: [],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false
})

export class EventCardChartActionsComponent {
  private lineSettings = resolveEventLineContinuity(undefined);
  @Input() set lineContinuity(value: EventLineContinuitySettings) {
    const settings = resolveEventLineContinuity(value);

    if (equalEventLineContinuity(settings, this.lineSettings)) return;
    this.lineSettings = settings;
    this.gapLimitDraft.set(this.lineSettings.maxGapSeconds);
    this.gapLimitInvalid.set(false);
  }
  get lineContinuity(): EventLineContinuitySettings { return this.lineSettings; }
  get lineContinuityLabel(): string {
    return EVENT_LINE_CONTINUITY_OPTIONS.find(option => option.value === this.lineSettings.mode)!.label;
  }
  @Input() canChangeLineContinuity = false;
  @Input() isSavingLineContinuity = false;
  @Output() lineContinuityChange = new EventEmitter<EventLineContinuitySettings>();
  readonly lineContinuityOptions = EVENT_LINE_CONTINUITY_OPTIONS;
  readonly maxLineGapSeconds = MAX_EVENT_LINE_GAP_SECONDS;
  readonly gapLimitDraft = signal<number | null>(10);
  readonly gapLimitInvalid = signal(false);
  readonly gapLimitErrorID = `event-line-gap-error-${nextGapLimitID++}`;
  @Input() user: User;
  @Input() event: EventInterface;
  @Input() xAxisType: XAxisTypes;
  @Input() canSelectDistanceXAxis = true;
  @Input() showAllData: boolean;
  @Input() showLaps: boolean;
  @Input() showSwimLengths: boolean;
  @Input() showSwimLengthsToggle = false;
  @Input() cursorBehaviour: ChartCursorBehaviours = ChartCursorBehaviours.ZoomX;
  @Input() syncChartHoverToMap = false;
  @Input() colorAltitudeByGrade = true;
  @Input() fillOpacity = 0;
  @Input() showDistinctLinePatternsToggle = false;
  @Input() canChangeDistinctLinePatterns = false;
  @Input() useDistinctLinePatterns = false;
  @Input() isSavingDistinctLinePatterns = false;
  @Input() showSeriesMenu = false;
  @Input() showAltitudeGradeColorToggle = false;
  @Input() showIntensityZoneColorsToggle = false;
  @Input() colorIntensityZoneLines = true;
  @Input() canChangeZoneColors = false;
  @Input() isSavingZoneColors = false;
  @Input() seriesMenuSummary = '';
  @Input() seriesMenuItems: ChartSeriesMenuItem[] = [];
  @Input() recommendedSeriesMenuItems: ChartSeriesMenuItem[] = [];
  @Input() otherSeriesMenuItems: ChartSeriesMenuItem[] = [];
  @Input() recommendedSeriesMenuLabel = 'Recommended';
  @Input() showResetToSportDefaults = false;
  @Input() resetToSportDefaultsLabel = 'Reset to recommended defaults';
  @Input() allRecordedMetricsForced = false;
  @Input() visibilityAnnouncement = '';
  @Input() showPreviousZoom = false;
  @Input() hasPreviousZoom = false;
  @Input() showResetChartState = false;
  @Output() showAllDataChange: EventEmitter<boolean> = new EventEmitter<boolean>();
  @Output() showLapsChange: EventEmitter<boolean> = new EventEmitter<boolean>();
  @Output() showSwimLengthsChange: EventEmitter<boolean> = new EventEmitter<boolean>();
  @Output() xAxisTypeChange: EventEmitter<XAxisTypes> = new EventEmitter<XAxisTypes>();
  @Output() fillOpacityChange = new EventEmitter<number>();
  @Output() distinctLinePatternsChange = new EventEmitter<boolean>();
  @Output() cursorBehaviourChange = new EventEmitter<ChartCursorBehaviours>();
  @Output() syncChartHoverToMapChange = new EventEmitter<boolean>();
  @Output() colorAltitudeByGradeChange = new EventEmitter<boolean>();
  @Output() colorIntensityZoneLinesChange = new EventEmitter<boolean>();
  @Output() seriesVisibilityToggle = new EventEmitter<{ dataType: string; visible: boolean }>();
  @Output() showAllSeries = new EventEmitter<void>();
  @Output() resetToSportDefaults = new EventEmitter<void>();
  @Output() previousZoom = new EventEmitter<void>();
  @Output() resetChartState = new EventEmitter<void>();

  public xAxisTypes = XAxisTypes;
  private analyticsService = inject(AppAnalyticsService);
  private readonly hapticsService = inject(AppHapticsService);

  public get shouldShowAllSeriesAction(): boolean {
    return !this.showResetToSportDefaults
      || this.seriesMenuItems.some((item) => !item.visible);
  }

  public get visibleSeriesCount(): number {
    return this.seriesMenuItems.filter((item) => item.visible).length;
  }

  public get totalSeriesCount(): number {
    return this.seriesMenuItems.length;
  }

  public get seriesBadgeLabel(): string {
    if (!this.totalSeriesCount) {
      return '';
    }

    return `${this.visibleSeriesCount}/${this.totalSeriesCount}`;
  }

  public get effectiveShowAllData(): boolean {
    return this.allRecordedMetricsForced || this.showAllData;
  }

  public get includeAllRecordedMetricsTooltip(): string {
    return this.allRecordedMetricsForced
      ? 'Merged and benchmark events always make every recorded chartable metric available for selection.'
      : 'Adds every chartable metric recorded by the activity to Visible charts without changing which charts are visible.';
  }

  public get xAxisOptions(): MenuRadioListOption<XAxisTypes>[] {
    return Object.entries(this.xAxisTypes).map(([label, value]) => ({
      label,
      value: value as XAxisTypes,
      disabled: value === XAxisTypes.Distance && !this.canSelectDistanceXAxis,
    }));
  }

  public get cursorBehaviourIcon(): string {
    return this.cursorBehaviour === ChartCursorBehaviours.SelectX ? 'select_all' : 'zoom_in';
  }

  public get cursorBehaviourTooltip(): string {
    return this.cursorBehaviour === ChartCursorBehaviours.SelectX
      ? 'Selection mode active. Click to switch to zoom mode.'
      : 'Zoom mode active. Click to switch to selection mode.';
  }

  public get resetChartStateTooltip(): string {
    return 'Reset zoom or selection';
  }

  constructor() {
  }

  onOptionsMenuOpened(): void {
    if (this.user) {
      this.hapticsService.selection();
    }
  }

  onLineContinuityModeChange(mode: EventLineContinuityMode): void {
    if (!this.user || !this.canChangeLineContinuity || this.isSavingLineContinuity
      || mode === this.lineContinuity.mode) return;
    this.gapLimitDraft.set(this.lineContinuity.maxGapSeconds);
    this.gapLimitInvalid.set(false);
    this.lineContinuityChange.emit({ ...this.lineContinuity, mode });
    this.analyticsService.logEvent('event_chart_settings_change', { property: 'eventLineContinuity' });
  }

  onGapLimitInput(event: Event): void {
    if (!this.user || !this.canChangeLineContinuity || this.isSavingLineContinuity) return;
    const value = (event.target as HTMLInputElement).valueAsNumber;
    this.gapLimitDraft.set(Number.isFinite(value) ? value : null);
    this.gapLimitInvalid.set(!isValidEventLineGapSeconds(value));
  }

  onGapLimitKeydown(event: KeyboardEvent): void {
    // Let the input own editing keys, but retain the menu's normal Tab/Escape dismissal.
    if (event.key !== 'Tab' && event.key !== 'Escape') event.stopPropagation();

    if (event.key === 'Enter') {
      event.preventDefault();
      this.onGapLimitCommit();
    }
  }

  onGapLimitCommit(): void {
    const seconds = this.gapLimitDraft();

    if (!this.user || !this.canChangeLineContinuity || this.isSavingLineContinuity
      || this.lineContinuity.mode !== 'custom' || !isValidEventLineGapSeconds(seconds)
      || seconds === this.lineContinuity.maxGapSeconds) return;
    // Keep the entered draft until the parent supplies its saved/optimistic value.
    // Resetting the native input here can leave it stale when Angular batches the
    // optimistic update back to the same draft value. A fast rejection keeps the
    // draft available for retry without changing the active chart preference.
    this.lineContinuityChange.emit({ mode: 'custom', maxGapSeconds: seconds });
    this.analyticsService.logEvent('event_chart_settings_change', { property: 'eventLineContinuity' });
  }

  onDistinctLinePatternsChange(change: MatSlideToggleChange): void {
    const enabled = change.checked;
    // Keep the switch controlled by the parent even if a save fails before the next render.
    change.source.checked = this.useDistinctLinePatterns;

    if (!this.showDistinctLinePatternsToggle || !this.canChangeDistinctLinePatterns
      || this.isSavingDistinctLinePatterns || enabled === this.useDistinctLinePatterns) {
      return;
    }

    this.distinctLinePatternsChange.emit(enabled);
    this.analyticsService.logEvent('event_chart_settings_change', { property: 'useDistinctComparisonLinePatterns' });
  }

  onColorIntensityZoneLinesChange(change: Pick<MatSlideToggleChange, 'checked'> & { source: Pick<MatSlideToggleChange['source'], 'checked'> }): void {
    change.source.checked = this.colorIntensityZoneLines;

    if (!this.user || !this.showIntensityZoneColorsToggle || !this.canChangeZoneColors
      || this.isSavingZoneColors || change.checked === this.colorIntensityZoneLines) {
      return;
    }

    this.colorIntensityZoneLinesChange.emit(change.checked);
    this.analyticsService.logEvent('event_chart_settings_change', { property: 'colorIntensityZoneLines' });
  }

  async onShowLapsToggle(checked: boolean) {
    this.showLaps = checked;
    await this.somethingChanged('showLaps');
  }

  async onShowSwimLengthsToggle(checked: boolean) {
    this.showSwimLengths = checked;
    await this.somethingChanged('showSwimLengths');
  }

  async onShowAllDataToggle(checked: boolean) {
    if (this.allRecordedMetricsForced) {
      return;
    }

    this.showAllData = checked;
    await this.somethingChanged('showAllData');
  }

  async onXAxisTypeChange(value: XAxisTypes) {
    if (!this.user || this.event?.isMultiSport() || value === this.xAxisType
      || (value === XAxisTypes.Distance && !this.canSelectDistanceXAxis)) {
      return;
    }

    this.xAxisType = value;
    await this.somethingChanged('xAxisType');
  }

  async onCursorBehaviourChange(value: ChartCursorBehaviours) {
    this.cursorBehaviour = value;
    await this.somethingChanged('cursorBehaviour');
  }

  async onCursorBehaviourToggle() {
    await this.onCursorBehaviourChange(
      this.cursorBehaviour === ChartCursorBehaviours.SelectX
        ? ChartCursorBehaviours.ZoomX
        : ChartCursorBehaviours.SelectX
    );
  }

  onResetChartState(): void {
    this.resetChartState.emit();
    this.analyticsService.logEvent('event_chart_settings_change', { property: 'resetChartState' });
  }

  async onFillOpacityChange(value: number | null) {
    const normalizedValue = Math.min(1, Math.max(0, Number(value ?? 0)));
    this.fillOpacity = Number.isFinite(normalizedValue) ? normalizedValue : 0;
    await this.somethingChanged('fillOpacity');
  }

  async onSyncChartHoverToMapToggle(checked: boolean) {
    this.syncChartHoverToMap = checked;
    await this.somethingChanged('syncChartHoverToMap');
  }

  async onColorAltitudeByGradeToggle(checked: boolean) {
    this.colorAltitudeByGrade = checked;
    await this.somethingChanged('colorAltitudeByGrade');
  }

  async somethingChanged(prop?: string) {
    if (prop === 'xAxisType') {
      this.xAxisTypeChange.emit(this.xAxisType);
    } else if (prop === 'fillOpacity') {
      this.fillOpacityChange.emit(this.fillOpacity);
    } else if (prop === 'cursorBehaviour') {
      this.cursorBehaviourChange.emit(this.cursorBehaviour);
    } else if (prop === 'syncChartHoverToMap') {
      this.syncChartHoverToMapChange.emit(this.syncChartHoverToMap);
    } else if (prop === 'colorAltitudeByGrade') {
      this.colorAltitudeByGradeChange.emit(this.colorAltitudeByGrade);
    } else if (prop === 'showAllData') {
      this.showAllDataChange.emit(this.showAllData);
    } else if (prop === 'showLaps') {
      this.showLapsChange.emit(this.showLaps);
    } else if (prop === 'showSwimLengths') {
      this.showSwimLengthsChange.emit(this.showSwimLengths);
    } else {
      // Fallback for safety if called without prop
      this.xAxisTypeChange.emit(this.xAxisType);
      this.fillOpacityChange.emit(this.fillOpacity);
      this.cursorBehaviourChange.emit(this.cursorBehaviour);
      this.syncChartHoverToMapChange.emit(this.syncChartHoverToMap);
      this.colorAltitudeByGradeChange.emit(this.colorAltitudeByGrade);
      this.showAllDataChange.emit(this.showAllData);
      this.showLapsChange.emit(this.showLaps);
      this.showSwimLengthsChange.emit(this.showSwimLengths);
    }

    this.analyticsService.logEvent('event_chart_settings_change', { property: prop });
  }

  onSeriesVisibilityToggle(dataType: string, visible: boolean): void {
    this.seriesVisibilityToggle.emit({ dataType, visible });
  }

  onShowAllSeries(): void {
    this.showAllSeries.emit();
  }

  onResetToSportDefaults(): void {
    this.resetToSportDefaults.emit();
    this.analyticsService.logEvent('event_chart_settings_change', { property: 'resetToSportDefaults' });
  }

  get fillOpacityPercentLabel(): string {
    return `${Math.round(this.fillOpacity * 100)}%`;
  }
}
