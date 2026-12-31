import { EventChartExportActionsComponent } from '../../chart-export/event-chart-export-actions.component';
import { CHART_EXPORT_PLOT_WIDTH, type ChartExportSnapshot } from '../../../../services/event-chart-export.service';
import {
  AfterViewInit,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  inject,
  signal,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild
} from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ChartCursorBehaviours, DataPower, LapTypes, UserUnitSettingsInterface, XAxisTypes } from '@sports-alliance/sports-lib';
import type { ECElementEvent, EChartsType } from 'echarts/core';
import { AppBreakpoints } from '../../../../constants/breakpoints';
import { EChartsLoaderService } from '../../../../services/echarts-loader.service';
import { LoggerService } from '../../../../services/logger.service';
import { AppShareService } from '../../../../services/app.share.service';
import {
  ECHARTS_INTERACTIVE_CARTESIAN_MERGE_UPDATE_SETTINGS,
  EChartsHostController
} from '../../../../helpers/echarts-host-controller';
import {
  type EChartsMobileTapFeedbackOptions,
  EChartsTooltipSurfaceConfig,
  resolveEChartsTooltipSurfaceConfig,
  resolveEChartsTooltipTriggerOn
} from '../../../../helpers/echarts-tooltip-interaction.helper';
import {
  EventChartLapMarker,
  EventChartPanelModel,
  EventChartSwimLengthMarker,
  EventChartTimelineMarker,
  findFirstEventChartSeriesPointAtOrAfter,
  getEventChartSeriesGradeColorValue,
  getEventChartSeriesPoint,
  getEventChartSeriesPointCount,
  getEventChartSeriesPackedLineValues,
  getEventChartSeriesX,
  buildEventRecordedLineValues,
  canConnectEventChartPoints,
  getEventChartLineGapPolicy,
} from '../../../../helpers/event-echarts-data.helper';
import { hasEventChartValueDependentUnit } from '../../../../helpers/event-echarts-style.helper';
import { isEventLapTypeAllowed } from '../../../../helpers/event-lap-type.helper';
import {
  buildEventCanonicalXAxisScaleOptions,
  EventChartRange,
  clampEventRange,
  formatEventXAxisValue,
  formatDurationSeconds,
  normalizeEventRange,
} from '../../../../helpers/event-echarts-xaxis.helper';
import {
  buildEventPanelYAxisConfig,
  canShareEventPanelYAxis
} from '../../../../helpers/event-echarts-yaxis.helper';
import {
  computeEventPanelRangeStats,
  EventPanelRangeStat,
} from '../../../../helpers/event-echarts-range-stats.helper';
import { buildEventEChartsVisualTokens } from '../../../../helpers/event-echarts-common.helper';
import { deviceChartLineType, resolveDeviceChartColor } from '../../../../helpers/device-chart-appearance.helper';
import { ECHARTS_GLOBAL_FONT_FAMILY, ECHARTS_TOOLTIP_FONT_FAMILY, resolveEChartsThemeName } from '../../../../helpers/echarts-theme.helper';
import { DynamicDataLoader } from '@sports-alliance/sports-lib';
import type { EventChartOverlayOption } from '../../../../helpers/event-chart-overlay.helper';
import type {
  EventChartPanelSeries,
  EventChartPoint,
  EventChartZoneColorPiece,
} from '../../../../helpers/event-echarts-data.helper';
import { AppUserUtilities } from '../../../../utils/app.user.utilities';
import type { LineSeriesOption, CustomSeriesOption } from 'echarts/charts';
import { resolveUnitAwareDisplayFromValue } from '@shared/unit-aware-display';
import {
  EChartsHorizontalTouchGestureController,
  type EChartsHorizontalTouchGesture,
  type EChartsPinchGesture,
} from '../../../../helpers/echarts-horizontal-touch-gesture.controller';
import { resolveEventChartPinchRange } from '../../../../helpers/event-chart-pinch-zoom.helper';
import type { EventChartZoomStep } from '../../../../helpers/event-chart-range.helper';
import { resolveEventChartPanRange } from '../../../../helpers/event-chart-pan-range.helper';
import { AppHapticsService } from '../../../../services/app.haptics.service';
import { buildEventPowerDisplay, buildEventPowerWhiskers, buildEventPowerWhiskerOption,
  type EventPowerDisplayMode, type EventPowerDisplayProjection } from '../../../../helpers/event-power-display.helper';
import { buildSwimTimelineLanes, buildSwimTimelineSeries, SWIM_TIMELINE_LANE_HEIGHT, SWIM_TIMELINE_SERIES_ID,
  type SwimTimelineLane } from '../../../../helpers/event-swim-timeline.helper';

type ChartOption = Parameters<EChartsType['setOption']>[0];

type ChartAction = Parameters<EChartsType['dispatchAction']>[0];

type ChartRefreshMode = 'merge' | 'replace';

type PanelSeriesModel = EventChartPanelModel['series'][number];

type ChartLineSeriesOption = LineSeriesOption;

type FullscreenHostElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenCapableDocument = Document & {
  fullscreenEnabled?: boolean;
  fullscreenElement?: Element | null;
  exitFullscreen?: () => Promise<void> | void;
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type TooltipFormatterParams = {
  value?: unknown;
  seriesId?: string;
  seriesName?: string;
  color?: string;
};

type PanelSeriesLegendItem = {
  key: string;
  label: string;
  color: string;
  lineStyle?: EventChartPanelSeries['lineStyle'];
  lineWidth?: number;
};

type GradeLegendItem = {
  key: string;
  label: string;
  color: string;
};

type EventChartGradeColorPiece = {
  label: string;
  color: string;
  gte?: number;
  lt?: number;
};

type AltitudeGradeLineGroup = {
  key: string;
  color: string;
  piece: EventChartGradeColorPiece | null;
  data: number[];
  lastRightIndex: number;
  segmentCount: number;
};

type AxisPointerEvent = {
  axesInfo?: Array<{
    value?: number | string;
  }>;
};

type BrushAreaPayload = {
  coordRange?: [number, number] | number[];
  coordRanges?: Array<[number, number] | number[]>;
};

type BrushEventParams = {
  $from?: string;
  areas?: BrushAreaPayload[];
};

type TooltipResolvedPoint = {
  panel: EventChartPanelModel;
  series: PanelSeriesModel;
  point: EventChartPoint;
  index: number;
};

type PanelBrushTouchInteraction = {
  kind: 'panelSelect' | 'panelZoom';
  startValue: number;
  lastRange: EventChartRange | null;
};

type PanelPanTouchInteraction = {
  kind: 'panelPan';
  domain: EventChartRange;
  initialRange: EventChartRange;
  axisPixelSpan: number;
  startClientX: number;
  lastRange: EventChartRange;
};

type ZoomBarTouchDragMode = 'start' | 'end' | 'pan';

type ZoomBarTouchInteraction = {
  kind: 'zoomBar';
  dragMode: ZoomBarTouchDragMode;
  domain: EventChartRange;
  initialRange: EventChartRange;
  startValue: number;
  lastRange: EventChartRange;
};

type EventChartTouchInteraction = PanelBrushTouchInteraction | PanelPanTouchInteraction | ZoomBarTouchInteraction;

type PanelPinchInteraction = {
  domain: EventChartRange;
  initialRange: EventChartRange;
  axisPixels: EventChartRange;
  initial: EChartsPinchGesture;
  lastRange: EventChartRange;
};

const PROGRESSIVE_THRESHOLD = 6000;
const PROGRESSIVE_STEP = 900;

const EVENT_CHART_ALTITUDE_GRADE_COLORS = {
  downhill: '#1E88E5',
  easy: '#43A047',
  moderate: '#F9A825',
  hard: '#E64A19',
  steep: '#B71C1C',
  verySteep: '#7F1D1D',
} as const;

const EVENT_CHART_ALTITUDE_GRADE_COLOR_PIECES: EventChartGradeColorPiece[] = [
  { label: 'Downhill', color: EVENT_CHART_ALTITUDE_GRADE_COLORS.downhill, lt: 0 },
  { label: '0-3%', color: EVENT_CHART_ALTITUDE_GRADE_COLORS.easy, gte: 0, lt: 3 },
  { label: '3-6%', color: EVENT_CHART_ALTITUDE_GRADE_COLORS.moderate, gte: 3, lt: 6 },
  { label: '6-9%', color: EVENT_CHART_ALTITUDE_GRADE_COLORS.hard, gte: 6, lt: 9 },
  { label: '9-12%', color: EVENT_CHART_ALTITUDE_GRADE_COLORS.steep, gte: 9, lt: 12 },
  { label: '12%+', color: EVENT_CHART_ALTITUDE_GRADE_COLORS.verySteep, gte: 12 },
];

const DATA_ZOOM_THROTTLE_MS = 60;
const FORMATTED_VALUE_CACHE_LIMIT = 600;
const TOOLTIP_VIEWPORT_THRESHOLD = 0.1;
const LAP_TOOLTIP_OFFSET_X = 12;
const LAP_TOOLTIP_OFFSET_Y = 12;
const ZOOM_BAR_PANEL_HEIGHT = 44; // Keep in sync with .event-chart-panel__chart--zoom-only height.
const ZOOM_BAR_SLIDER_LEFT = 12;
const ZOOM_BAR_SLIDER_RIGHT = 44;
const ZOOM_BAR_SLIDER_TOP = 4;
const ZOOM_BAR_SLIDER_HEIGHT = 24;
const ZOOM_BAR_HANDLE_SIZE = 24;
const ZOOM_BAR_TOUCH_HANDLE_HIT_RADIUS = 20;
const ZOOM_BAR_GRID_BOTTOM = Math.max(0, ZOOM_BAR_PANEL_HEIGHT - (ZOOM_BAR_SLIDER_TOP + ZOOM_BAR_SLIDER_HEIGHT));

const NON_PRIMARY_MOUSE_GUARD_EVENT_TYPES = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'auxclick',
  'contextmenu',
] as const;

const SELECTION_BRUSH_SOURCE = 'event-chart-selection-sync';
const SHARED_ZOOM_DATAZOOM_SOURCE = 'event-chart-zoom-sync';
const BRUSH_ZOOM_DATAZOOM_SOURCE = 'event-chart-brush-zoom';
const TOUCH_GESTURE_BRUSH_SOURCE = 'event-chart-touch-gesture';
const TOUCH_GESTURE_DATAZOOM_SOURCE = 'event-chart-touch-zoom';
export const ENABLE_LIVE_SELECTION_SYNC = true;
export const ENABLE_LIVE_SELECTION_PREVIEW_STATS = false;
const TOOLTIP_MAX_DURATION_DISTANCE_SECONDS = 120;
const TOOLTIP_MAX_TIME_DISTANCE_MS = TOOLTIP_MAX_DURATION_DISTANCE_SECONDS * 1000;
const TOOLTIP_MAX_DISTANCE_METERS = 500;
const OVERLAY_LINE_OPACITY = 0.82;
const EVENT_CHART_IMAGE_EXPORT_CLASS = 'event-chart-panel--image-export';
const EVENT_CHART_IMAGE_EXPORT_PADDING_LEFT_PX = 12;
const EVENT_CHART_IMAGE_EXPORT_PADDING_RIGHT_PX = 24;

@Component({
  selector: 'app-event-card-chart-panel',
  templateUrl: './event.card.chart.panel.component.html',
  styleUrls: ['./event.card.chart.panel.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false
})
export class EventCardChartPanelComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() panel: EventChartPanelModel | null = null;
  @Input() overlayPanel: EventChartPanelModel | null = null;
  @Input() overlayOptions: EventChartOverlayOption[] = [];
  @Input() selectedOverlayDataType: string | null = null;
  @Input() overlayPickerDisabled = false;
  @Input() xAxisType: XAxisTypes = XAxisTypes.Duration;
  @Input() darkTheme = false;
  @Input() useAnimations = false;
  @Input() showZoomBar = false;
  @Input() xDomain: EventChartRange | null = null;
  @Input() cursorBehaviour: ChartCursorBehaviours = ChartCursorBehaviours.ZoomX;
  @Input() previewRange: EventChartRange | null = null;
  @Input() selectedRange: EventChartRange | null = null;
  @Input() showDateOnTimeAxis = true;
  @Input() showLaps = true;
  @Input() lapTypes: LapTypes[] = [];
  @Input() lapMarkers: EventChartLapMarker[] = [];
  @Input() showSwimLengths = true;
  @Input() swimLengthMarkers: EventChartSwimLengthMarker[] = [];
  @Input() emitAxisPointerCursor = false;
  @Input() gainAndLossThreshold = AppUserUtilities.getDefaultGainAndLossThreshold();
  @Input() strokeWidth = AppUserUtilities.getDefaultChartStrokeWidth();
  @Input() fillOpacity = AppUserUtilities.getDefaultChartFillOpacity();
  @Input() areaFillOrigin: 'auto' | 'start' | 'end' = 'auto';
  @Input() areaFillColor: string | null = null;
  @Input() colorAltitudeByGrade = true;
  @Input() waterMark = '';
  @Input() showActivityNamesInTooltip = false;
  @Input() showResetChartState = false;
  @Input() zoomBarOverviewData: Array<[number, number]> = [];
  @Input() sharedZoomRange: EventChartRange | null = null;
  @Input() zoomHistoryVersion: number | null = null;
  @Input() hasPreviousZoom = false;
  @Input() userUnitSettings: UserUnitSettingsInterface | null = null;
  @Input() previewMode = false;
  @Input() chartExportEnabled = false;
  @Input() previewInteractions = false;
  @Input() mobileTapFeedbackOptions?: EChartsMobileTapFeedbackOptions | null;
  @Input() showGradeLegend = true;
  @Input() showZoneLegend = false;

  @Output() cursorPositionChange = new EventEmitter<number>();
  @Output() previewRangeChange = new EventEmitter<EventChartRange | null>();
  @Output() selectedRangeChange = new EventEmitter<EventChartRange | null>();
  @Output() zoomRangeChange = new EventEmitter<EventChartRange | null>();
  @Output() zoomGestureEnd = new EventEmitter<EventChartZoomStep>();
  @Output() previousZoom = new EventEmitter<void>();
  @Output() overlayDataTypeChange = new EventEmitter<string | null>();
  @Output() resetChartState = new EventEmitter<void>();

  @ViewChild('chartDiv', { static: true }) chartDiv!: ElementRef<HTMLDivElement>;
  @ViewChild(EventChartExportActionsComponent) private chartExportActions?: EventChartExportActionsComponent;
  @ViewChild('panelRoot', { static: true }) panelRoot!: ElementRef<HTMLElement>;

  public rangeStats: EventPanelRangeStat[] = [];
  public readonly swimTimelineLanes = signal<SwimTimelineLane[]>([]);
  public isFullscreen = false;
  public readonly zoomCursorBehaviour = ChartCursorBehaviours.ZoomX;
  public readonly powerView = signal<EventPowerDisplayMode>('raw');
  private readonly haptics = inject(AppHapticsService);
  private powerViews = new WeakMap<EventChartPanelSeries, EventPowerDisplayProjection>();

  public get canSmoothPower(): boolean {
    return this.panel?.dataType === DataPower.type
      && this.panel.series.some(series => this.powerProjection(series).hasAverage);
  }

  private get powerIs3s(): boolean {
    return this.powerView() === '3s' && this.canSmoothPower;
  }

  public setPowerView(mode: EventPowerDisplayMode): void {
    if (this.destroyed || !this.canSmoothPower || (mode !== 'raw' && mode !== '3s') || mode === this.powerView()) return;
    this.powerView.set(mode);
    this.haptics.selection();
    this.queueChartRefresh('powerDisplay');
  }

  private readonly chartHost: EChartsHostController;
  private eventsBound = false;
  private wheelPassThroughListener: ((event: Event) => void) | null = null;
  private nonPrimaryMouseButtonGuardBound = false;
  private viewportObserver: IntersectionObserver | null = null;
  private viewportVisible = true;
  private tooltipVisibleForViewport = true;
  private zoomBarVisibleForViewport = true;
  private zoomSyncVisibleForViewport = true;
  private seriesByID = new Map<string, PanelSeriesModel>();
  private formattedValueCache = new Map<string, string>();
  private activeMarkerTooltipKey: string | null = null;
  private applyingSharedSelectionRange = false;
  private applyingSharedZoomRange = false;
  private selectionBrushActive = false;
  private touchInteraction: EventChartTouchInteraction | null = null;
  private pinchInteraction: PanelPinchInteraction | null = null;
  private mouseZoomGesture: {
    initialRange: EventChartRange | null;
    lastRange?: EventChartRange | null;
  } | null = null;
  private mouseZoomEndTimer: ReturnType<typeof setTimeout> | null = null;
  private chartRefreshSequence: Promise<void> = Promise.resolve();
  private renderedZoneColoredSeriesKey = '[]';
  private pendingAxisScaleFrame: number | null = null;
  private lastKnownVisibleZoomRange: EventChartRange | null = null;
  private pendingFullscreenZoomRange: EventChartRange | null | undefined = undefined;
  private axisPointerCursorBoundChart: EChartsType | null = null;
  private copyingPanelImage = false;
  private destroyed = false;
  private readonly axisPointerCursorHandler = (params: AxisPointerEvent) => {
    const value = Number(params?.axesInfo?.[0]?.value);

    if (Number.isFinite(value)) {
      this.cursorPositionChange.emit(value);
    }
  };
  private readonly touchGestureController = new EChartsHorizontalTouchGestureController({
    onHorizontalStart: (gesture) => this.ngZone.run(() => this.startHorizontalTouchInteraction(gesture)),
    onHorizontalMove: (gesture) => this.ngZone.run(() => this.updateHorizontalTouchInteraction(gesture)),
    onHorizontalEnd: (gesture) => this.ngZone.run(() => this.finishHorizontalTouchInteraction(gesture)),
    onHorizontalCancel: () => this.ngZone.run(() => this.cancelHorizontalTouchInteraction()),
    onPinchStart: (gesture) => this.ngZone.run(() => this.startPinchInteraction(gesture)),
    onPinchMove: (gesture) => this.ngZone.run(() => this.updatePinchInteraction(gesture)),
    onPinchEnd: () => this.finishPinchInteraction(),
  });
  private readonly nonPrimaryMouseButtonGuard = (event: Event) => {
    if (!this.isNonPrimaryMouseButtonEvent(event)) {
      return;
    }

    if (event.type === 'contextmenu') {
      event.preventDefault();
      event.stopPropagation();

      if (typeof (event as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation === 'function') {
        (event as Event & { stopImmediatePropagation: () => void }).stopImmediatePropagation();
      }

      if (this.chartExportActions) {
        void this.chartExportActions.copy();
      } else {
        void this.copyPanelImageToClipboard();
      }

      return;
    }

    if (this.shouldPreventDefaultForNonPrimaryMouseButtonEvent(event)) {
      event.preventDefault();
    }

    event.stopPropagation();

    if (typeof (event as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation === 'function') {
      (event as Event & { stopImmediatePropagation: () => void }).stopImmediatePropagation();
    }
  };
  private readonly fullscreenChangeHandler = () => {
    this.syncViewportObserver();
    this.syncFullscreenState();
  };

  private get isMobile(): boolean {
    return typeof window !== 'undefined' && window.matchMedia(AppBreakpoints.XSmall).matches;
  }

  constructor(
    private eChartsLoader: EChartsLoaderService,
    private logger: LoggerService,
    private cdr: ChangeDetectorRef,
    private ngZone: NgZone,
    private shareService: AppShareService,
    private snackBar: MatSnackBar,
  ) {
    this.chartHost = new EChartsHostController({
      eChartsLoader: this.eChartsLoader,
      logger: this.logger,
      logPrefix: '[EventCardChartPanelComponent]',
      initOptions: {
        useDirtyRect: true,
      },
      mobileTapFeedbackOptions: () => this.mobileTapFeedbackOptions,
      onContainerResize: () => {
        if (this.powerIs3s) this.scheduleCanonicalAxisScaleUpdate();
      },
    });
  }

  private get interactionsEnabled(): boolean {
    return !this.previewMode || this.previewInteractions;
  }

  public get hasSelection(): boolean {
    return !!this.getActiveSelectionRange();
  }

  public get hasCommittedSelection(): boolean {
    return !!normalizeEventRange(this.selectedRange);
  }

  public get seriesLegendItems(): PanelSeriesLegendItem[] {
    if (!this.showActivityNamesInTooltip || !this.panel?.series?.length) {
      return [];
    }

    const primaryStrokeWidth = this.resolveSeriesStrokeWidth();

    const legendItems = this.buildSeriesLegendItems(this.panel, {
      scope: 'primary',
      includeMetricName: false,
      lineWidth: primaryStrokeWidth,
    });

    const overlayPanel = this.getActiveOverlayPanel();

    if (!overlayPanel) {
      return legendItems;
    }

    return legendItems.concat(this.buildSeriesLegendItems(overlayPanel, {
      scope: 'overlay',
      includeMetricName: true,
      lineWidth: this.resolveOverlayStrokeWidth(primaryStrokeWidth),
    }));
  }

  public get gradeLegendItems(): GradeLegendItem[] {
    if (!this.showGradeLegend || !this.hasActiveAltitudeGradeColoring(this.panel)) {
      return [];
    }

    return EVENT_CHART_ALTITUDE_GRADE_COLOR_PIECES.map((piece) => ({
      key: piece.label,
      label: piece.label,
      color: piece.color,
    }));
  }

  public get zoneLegendItems(): PanelSeriesLegendItem[] {
    if (!this.showZoneLegend || !this.panel?.series?.length) {
      return [];
    }

    const series = this.panel.series.find(candidate => candidate.zoneColorPieces?.length);

    return (series?.zoneColorPieces || []).map((piece) => ({
      key: piece.zone,
      label: piece.zone,
      color: piece.color,
    }));
  }

  private buildSeriesLegendItems(
    panel: EventChartPanelModel,
    options: {
      scope: string;
      includeMetricName: boolean;
      lineWidth: number;
    }
  ): PanelSeriesLegendItem[] {
    const legendItems: PanelSeriesLegendItem[] = [];
    const seenKeys = new Set<string>();
    const metricLabel = `${panel.displayName || ''}`.trim();

    for (let index = 0; index < panel.series.length; index += 1) {
      const series = panel.series[index];
      const activityID = `${series.activityID || ''}`.trim();
      const activityLabel = `${series.activityName || 'Activity'}`.trim() || 'Activity';
      const activityKey = activityID || activityLabel;

      if (seenKeys.has(activityKey)) {
        continue;
      }

      seenKeys.add(activityKey);
      legendItems.push({
        key: `${options.scope}::${activityKey}`,
        label: options.includeMetricName && metricLabel
          ? `${metricLabel} · ${activityLabel}`
          : activityLabel,
        color: series.color,
        lineStyle: series.lineStyle,
        lineWidth: options.lineWidth,
      });
    }

    return legendItems;
  }

  public get canToggleFullscreen(): boolean {
    if (this.previewMode || !this.panel || this.showZoomBar) {
      return false;
    }

    const documentRef = this.getFullscreenDocument();
    const panelElement = this.panelRoot?.nativeElement as FullscreenHostElement | undefined;

    return !!panelElement && (
      typeof panelElement.requestFullscreen === 'function'
      || typeof panelElement.webkitRequestFullscreen === 'function'
      || documentRef.fullscreenEnabled === true
      || documentRef.webkitFullscreenEnabled === true
    );
  }

  public get fullscreenIcon(): string {
    return this.isFullscreen ? 'fullscreen_exit' : 'fullscreen';
  }

  public get fullscreenTooltip(): string {
    return this.isFullscreen ? 'Exit fullscreen' : 'Open panel fullscreen';
  }

  public get resetChartStateTooltip(): string {
    return 'Reset zoom or selection';
  }

  public get canSelectOverlay(): boolean {
    return !this.previewMode && !!this.panel && !this.showZoomBar && this.overlayOptions.length > 0;
  }

  public get overlayTooltip(): string {
    if (this.overlayPickerDisabled) {
      return 'Sign in to choose chart overlay';
    }

    const selectedOption = this.overlayOptions.find((option) => option.dataType === this.selectedOverlayDataType);

    if (selectedOption) {
      return `Overlay: ${selectedOption.label}`;
    }

    return 'Choose overlay metric';
  }

  public get selectedRangeStartLabel(): string {
    const normalizedRange = this.getActiveSelectionRange();

    if (!normalizedRange) {
      return '';
    }

    return formatEventXAxisValue(
      normalizedRange.start,
      this.xAxisType,
      { includeDateForTime: this.showDateOnTimeAxis, unitSettings: this.userUnitSettings }
    );
  }

  public get selectedRangeEndLabel(): string {
    const normalizedRange = this.getActiveSelectionRange();

    if (!normalizedRange) {
      return '';
    }

    return formatEventXAxisValue(
      normalizedRange.end,
      this.xAxisType,
      { includeDateForTime: this.showDateOnTimeAxis, unitSettings: this.userUnitSettings }
    );
  }

  public get selectedRangeSpanLabel(): string {
    const normalizedRange = this.getActiveSelectionRange();

    if (!normalizedRange) {
      return '';
    }

    const span = normalizedRange.end - normalizedRange.start;

    if (!Number.isFinite(span) || span < 0) {
      return '';
    }

    switch (this.xAxisType) {
      case XAxisTypes.Time:
        return formatDurationSeconds(span / 1000);
      case XAxisTypes.Distance:
        return formatEventXAxisValue(span, XAxisTypes.Distance, { unitSettings: this.userUnitSettings });
      case XAxisTypes.Duration:
      default:
        return formatDurationSeconds(span);
    }
  }


  async ngAfterViewInit(): Promise<void> {
    await this.chartHost.init(this.chartDiv?.nativeElement, resolveEChartsThemeName(this.darkTheme));

    if (this.destroyed) {
      return;
    }

    this.bindTouchGestureController();

    if (!this.previewMode) {
      this.bindFullscreenEvents();
      this.syncFullscreenState();
      this.bindWheelPassThrough();
      this.bindNonPrimaryMouseButtonGuard();
    }

    if (this.interactionsEnabled) {
      this.bindChartEvents();
    }

    this.queueChartRefresh('ngAfterViewInit');
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.panel) {
      this.powerViews = new WeakMap();
      const previous = changes.panel.previousValue as EventChartPanelModel | null;

      if (previous?.dataType !== this.panel?.dataType
        || previous?.series.map(series => series.id).join('|') !== this.panel?.series.map(series => series.id).join('|')) {
        this.powerView.set('raw');
      }
    }

    if (!this.chartHost.getChart()) {
      return;
    }

    if (changes.zoomHistoryVersion) {
      this.clearMouseZoomGesture();

      if (this.touchInteraction?.kind === 'panelZoom') {
        this.cancelHorizontalTouchInteraction();
      }

      this.touchInteraction = null;
      this.pinchInteraction = null;
    }

    if (
      changes.cursorBehaviour
      || changes.panel
      || changes.showZoomBar
      || changes.xAxisType
      || changes.xDomain
      || changes.darkTheme
      || changes.previewMode
      || changes.previewInteractions
    ) {
      this.cancelHorizontalTouchInteraction();
      this.pinchInteraction = null;
    }

    if (
      changes.panel
      || changes.overlayPanel
      || changes.xAxisType
      || changes.darkTheme
      || changes.useAnimations
      || changes.showZoomBar
      || changes.xDomain
      || changes.showLaps
      || changes.lapMarkers
      || changes.showSwimLengths
      || changes.swimLengthMarkers
      || changes.emitAxisPointerCursor
      || changes.strokeWidth
      || changes.fillOpacity
      || changes.areaFillOrigin
      || changes.areaFillColor
      || changes.colorAltitudeByGrade
      || changes.waterMark
      || changes.zoomBarOverviewData
      || changes.userUnitSettings
    ) {
      if (changes.userUnitSettings) {
        this.formattedValueCache.clear();
      }

      this.queueChartRefresh('ngOnChanges');
    }

    if (changes.cursorBehaviour && !changes.cursorBehaviour.firstChange) {
      this.syncInteractionMode();
    }

    if (
      (changes.emitAxisPointerCursor && !changes.emitAxisPointerCursor.firstChange)
      || (changes.panel && !changes.panel.firstChange)
    ) {
      this.syncAxisPointerCursorEmitBinding();
    }

    const previewRangeChanged = !!changes.previewRange && !changes.previewRange.firstChange;
    const selectedRangeChanged = !!changes.selectedRange && !changes.selectedRange.firstChange;
    const sharedZoomRangeChanged = !!changes.sharedZoomRange && !changes.sharedZoomRange.firstChange;
    const xDomainChanged = !!changes.xDomain && !changes.xDomain.firstChange;

    if (previewRangeChanged || selectedRangeChanged || xDomainChanged) {
      this.applySharedSelectionRange();

      if (selectedRangeChanged || xDomainChanged || (ENABLE_LIVE_SELECTION_PREVIEW_STATS && previewRangeChanged)) {
        this.updateRangeStats(ENABLE_LIVE_SELECTION_PREVIEW_STATS ? this.getActiveSelectionRange() : this.selectedRange);
      }

      this.cdr.markForCheck();
    }

    if (sharedZoomRangeChanged) {
      this.applyStoredZoomRange();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.clearMouseZoomGesture();
    this.cancelPendingFrame('axisScale');
    this.unbindFullscreenEvents();
    this.teardownViewportObserver();
    this.unbindWheelPassThrough();
    this.unbindNonPrimaryMouseButtonGuard();
    this.touchGestureController.dispose();
    this.unbindAxisPointerCursorEmit();
    this.chartHost.dispose();
  }

  public async onFullscreenToggle(): Promise<void> {
    if (!this.canToggleFullscreen) {
      return;
    }

    try {
      if (this.isPanelFullscreen()) {
        await this.exitFullscreen();
      } else {
        await this.enterFullscreen();
      }
    } catch (error) {
      this.logger.error('[EventCardChartPanelComponent] Failed to toggle fullscreen', error);
    }
  }

  public onOverlayDataTypeSelect(dataType: string | null): void {
    this.overlayDataTypeChange.emit(dataType);
  }

  public onResetChartState(): void {
    this.resetChartState.emit();
  }

  private queueChartRefresh(source: string): void {
    this.chartRefreshSequence = this.chartRefreshSequence
      .then(async () => {
        if (this.destroyed) {
          return;
        }

        const previousChart = this.chartHost.getChart();
        await this.chartHost.init(this.chartDiv?.nativeElement, resolveEChartsThemeName(this.darkTheme));

        if (this.destroyed) {
          return;
        }

        this.resetInstanceBindingsIfChartChanged(previousChart);

        if (this.interactionsEnabled) {
          this.bindChartEvents();
        }

        this.refreshChart();

        if (this.interactionsEnabled) {
          this.syncViewportObserver();
        }
      })
      .catch((error) => {
        this.logger.error('[EventCardChartPanelComponent] Failed to queue chart refresh', {
          source,
          error,
        });
      });
  }

  private resetInstanceBindingsIfChartChanged(previousChart: EChartsType | null): void {
    if (this.chartHost.getChart() === previousChart) {
      return;
    }

    this.eventsBound = false;
    this.clearMouseZoomGesture();
    this.axisPointerCursorBoundChart = null;
  }

  private refreshChart(mode: ChartRefreshMode = 'merge'): void {
    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    // ECharts retains axis-tooltip series indices until the next refresh. Clear
    // that state before replacing series so its delayed tooltip refresh cannot
    // look up a series that no longer exists.
    this.hideTooltipBeforeStructuralRefresh(chart);

    if (!this.panel) {
      this.swimTimelineLanes.set([]);
      this.seriesByID.clear();
      this.renderedZoneColoredSeriesKey = '[]';
      this.rangeStats = [];

      if (this.showZoomBar) {
        this.chartHost.setOption(this.buildZoomBarOnlyOption(), { notMerge: true, lazyUpdate: true });
        this.syncAxisPointerCursorEmitBinding();
        this.applyStoredZoomRange();
        this.chartHost.scheduleResize();
        this.cdr.markForCheck();

        return;
      }

      this.syncAxisPointerCursorEmitBinding();
      this.chartHost.setOption({
        animation: this.useAnimations === true,
        xAxis: [],
        yAxis: [],
        series: []
      }, { notMerge: true, lazyUpdate: true });

      return;
    }

    if (!this.panel.series.length) {
      this.swimTimelineLanes.set([]);
      this.seriesByID.clear();
      this.renderedZoneColoredSeriesKey = '[]';
      this.rangeStats = [];
      this.syncAxisPointerCursorEmitBinding();
      this.chartHost.setOption({
        animation: this.useAnimations === true,
        xAxis: [],
        yAxis: [],
        series: []
      }, { notMerge: true, lazyUpdate: true });

      return;
    }

    this.seriesByID = new Map(this.panel.series.map((series) => [series.id, series]));

    const zoneColoredSeriesKey = JSON.stringify(this.panel.series
      .filter(series => series.zoneColorPieces?.length)
      .map(series => series.id));

    // Merging retains removed visual maps and explicit line colors. Replace the
    // option when zone coloring changes, then restore the shared zoom/selection.
    const replaceOption = mode === 'replace' || zoneColoredSeriesKey !== this.renderedZoneColoredSeriesKey;
    this.chartHost.setOption(
      this.buildOption(),
      replaceOption
        ? { notMerge: true, lazyUpdate: false }
        : ECHARTS_INTERACTIVE_CARTESIAN_MERGE_UPDATE_SETTINGS
    );
    this.renderedZoneColoredSeriesKey = zoneColoredSeriesKey;
    this.syncAxisPointerCursorEmitBinding();
    this.applyCanonicalAxisScales();
    this.syncInteractionMode();
    this.applySharedSelectionRange();
    this.updateRangeStats(this.selectedRange);
    this.applyStoredZoomRange();
    this.chartHost.scheduleResize();
    this.cdr.markForCheck();
  }

  readonly captureChartForExport = (): ChartExportSnapshot | null => {
    const panel = this.panel;

    if (!panel?.series.length || !this.chartHost.getChart()) return null;

    const range = this.getActiveSelectionRange();
    const details: string[] = [];

    if (this.powerIs3s) details.push('3s average');

    if (this.swimTimelineLanes().length) details.push('Swim and rest timeline · Gaps: unavailable');

    if (range) {
      details.push([this.selectedRangeStartLabel, this.selectedRangeEndLabel].join(' → '));

      if (this.hasCommittedSelection) {
        for (const stat of this.rangeStats) {
          const values = stat.entries.map(entry => `${entry.label} ${entry.value}`).join(' · ');
          details.push(this.showActivityNamesInTooltip ? `${stat.activityName} · ${values}` : values);
        }
      }
    }

    return {
      title: panel.unit ? `${panel.displayName} (${panel.unit})` : panel.displayName,
      darkTheme: this.darkTheme,
      option: this.buildOption(true),
      legend: [...this.seriesLegendItems, ...this.gradeLegendItems, ...this.zoneLegendItems],
      details,
      selection: range ? [range.start, range.end] : undefined,
    };
  };

  private buildOption(exporting = false): ChartOption {
    const isMobile = !exporting && this.isMobile;
    const axisType = this.xAxisType;
    const unitSettings = this.userUnitSettings;
    const includeDateForTime = this.showDateOnTimeAxis;
    const panel = this.panel as EventChartPanelModel;
    const hoverTooltipEnabled = this.isHoverTooltipEnabled();
    const interactionEnabled = this.interactionsEnabled;
    const chartStyle = buildEventEChartsVisualTokens(this.darkTheme, isMobile);
    const textColor = chartStyle.textColor;
    const axisLabelColor = textColor;
    const axisColor = this.darkTheme ? 'rgba(255,255,255,0.28)' : 'rgba(0,0,0,0.28)';
    const gridColor = chartStyle.gridColor;
    const axisLabelFontSize = chartStyle.axisLabelFontSize;
    const tooltipBackgroundColor = chartStyle.tooltipBackgroundColor;
    const tooltipBorderColor = chartStyle.tooltipBorderColor;
    const domain = this.getActiveDomain();
    const restoredZoomRange = this.getStoredZoomRange() ?? (exporting ? this.getVisibleXAxisRange() : null);
    const visibleRange = restoredZoomRange ?? this.getVisibleXAxisRange();
    const overlayPanel = this.getActiveOverlayPanel();
    // Native clipping retains connected endpoints through narrow zooms.
    // Each series still supplies its own real gap separators.
    const shareOverlayYAxis = canShareEventPanelYAxis(panel, overlayPanel);

    const primaryYAxisPanel = shareOverlayYAxis && overlayPanel
      ? this.buildSharedYAxisPanel(this.powerYAxisPanel(panel), overlayPanel)
      : this.powerYAxisPanel(panel);

    const yAxisConfig = buildEventPanelYAxisConfig({
      panel: primaryYAxisPanel,
      visibleRange,
    });

    const overlayYAxisConfig = overlayPanel && !shareOverlayYAxis
      ? buildEventPanelYAxisConfig({
        panel: overlayPanel,
        visibleRange,
      })
      : null;

    const seriesStrokeWidth = this.resolveSeriesStrokeWidth();
    const resolvedFillOpacity = Number(this.fillOpacity);

    const seriesFillOpacity = Number.isFinite(resolvedFillOpacity)
      ? Math.min(1, Math.max(0, resolvedFillOpacity))
      : AppUserUtilities.getDefaultChartFillOpacity();

    const primaryAreaFillOrigin: 'start' | 'end' = this.areaFillOrigin === 'auto'
      ? (yAxisConfig.inverse ? 'end' : 'start')
      : this.areaFillOrigin;

    const tooltipSurfaceConfig = this.buildTooltipSurfaceConfig();
    const tooltipTriggerOn = resolveEChartsTooltipTriggerOn(hoverTooltipEnabled && interactionEnabled, isMobile);
    const activityIDs = new Set(panel.series.map(series => series.activityID));

    const swimTimelineLanes = this.showSwimLengths && this.xAxisType !== XAxisTypes.Distance
      ? buildSwimTimelineLanes(this.swimLengthMarkers.filter(marker => activityIDs.has(marker.activityID)), this.darkTheme) : [];

    if (!exporting) this.swimTimelineLanes.set(swimTimelineLanes);
    const timelineHeight = swimTimelineLanes.length * SWIM_TIMELINE_LANE_HEIGHT;

    const seriesOptions: Array<ChartLineSeriesOption | CustomSeriesOption> = [];
    const seriesVisualMaps: Record<string, unknown>[] = [];
    panel.series.forEach((series) => {
      if (this.isAltitudeGradeColorSeries(series)) {
        seriesOptions.push(...this.buildAltitudeGradeSeriesOptions(
          series,
          seriesStrokeWidth,
          seriesFillOpacity,
          primaryAreaFillOrigin
        ));

        return;
      }

      const connectAcrossMissingValues = getEventChartLineGapPolicy(series) === 'connect';
      const useZoneColors = !!series.zoneColorPieces?.length;
      const seriesIndex = seriesOptions.length;
      seriesOptions.push({
        id: series.id,
        name: series.activityName,
        type: 'line',
        yAxisIndex: 0,
        smooth: false,
        showSymbol: false,
        symbolSize: 5,
        connectNulls: connectAcrossMissingValues,
        progressive: getEventChartSeriesPointCount(series) >= PROGRESSIVE_THRESHOLD ? PROGRESSIVE_STEP : 0,
        progressiveThreshold: PROGRESSIVE_THRESHOLD,
        progressiveChunkMode: 'mod',
        animation: this.useAnimations === true,
        lineStyle: {
          width: seriesStrokeWidth,
          type: deviceChartLineType(series.lineStyle),
          ...(!useZoneColors ? { color: series.color } : {}),
        },
        ...(!useZoneColors ? {
          itemStyle: {
            color: series.color,
          },
        } : {}),
        areaStyle: {
          ...(this.areaFillColor
            ? { color: this.areaFillColor }
            : (!useZoneColors ? { color: series.color } : {})),
          opacity: this.powerIs3s ? 0 : seriesFillOpacity,
          origin: primaryAreaFillOrigin,
        },
        emphasis: {
          disabled: true,
        },
        silent: !this.interactionsEnabled,
        dimensions: ['x', 'y'],
        data: this.powerIs3s
          ? this.powerProjection(series).lineValues as unknown as ChartLineSeriesOption['data']
          : this.getSeriesLineData(series),
      });

      if (useZoneColors) {
        seriesVisualMaps.push(this.buildZoneVisualMapOption(series, seriesIndex));
      }

      if (this.powerIs3s) seriesOptions.push(this.powerWhiskers(series, visibleRange, exporting ? CHART_EXPORT_PLOT_WIDTH : undefined));
    });

    if (seriesOptions[0]?.type === 'line') {
      seriesOptions[0].markLine = this.buildMarkerMarkLine(chartStyle);
    }

    if (overlayPanel) {
      seriesOptions.push(...this.buildOverlaySeriesOptions(
        overlayPanel,
        seriesStrokeWidth,
        shareOverlayYAxis ? 0 : 1
      ));
    }

    if (swimTimelineLanes.length) {
      seriesOptions.push({
        ...buildSwimTimelineSeries(swimTimelineLanes, interactionEnabled),
        tooltip: { trigger: 'item', show: false },
      });
    }

    const primaryYAxisOption = this.buildValueYAxisOption(panel, yAxisConfig, {
      axisColor,
      axisLabelColor,
      axisLabelFontSize,
      gridColor,
      position: 'left',
      showSplitLine: true,
      axisLabelMargin: isMobile ? 8 : 10,
    });

    const yAxisOption = overlayPanel && overlayYAxisConfig
      ? [
        primaryYAxisOption,
        this.buildValueYAxisOption(overlayPanel, overlayYAxisConfig, {
          axisColor,
          axisLabelColor,
          axisLabelFontSize,
          gridColor,
          position: 'right',
          showSplitLine: false,
          axisLabelMargin: isMobile ? 8 : 10,
        })
      ]
      : primaryYAxisOption;

    // SAFETY: Brush and visual-map helpers construct registered ECharts options but expose record types.
    return {
      animation: this.useAnimations === true,
      animationThreshold: PROGRESSIVE_THRESHOLD,
      backgroundColor: 'transparent',
      textStyle: {
        color: textColor,
        fontFamily: ECHARTS_GLOBAL_FONT_FAMILY
      },
      grid: {
        left: 0,
        right: 0,
        top: 8 + timelineHeight,
        bottom: 16,
        outerBoundsMode: 'same',
        outerBoundsContain: 'axisLabel',
      },
      tooltip: {
        trigger: 'axis',
        show: this.tooltipVisibleForViewport && hoverTooltipEnabled && interactionEnabled,
        triggerOn: tooltipTriggerOn,
        renderMode: 'html',
        ...tooltipSurfaceConfig,
        axisPointer: {
          type: 'line',
          animation: false,
          lineStyle: { color: axisColor },
        },
        transitionDuration: 0,
        backgroundColor: tooltipBackgroundColor,
        borderColor: tooltipBorderColor,
        borderWidth: 1,
        textStyle: {
          color: chartStyle.tooltipTextColor,
          fontFamily: ECHARTS_TOOLTIP_FONT_FAMILY,
          fontSize: 12,
        },
        formatter: (params: TooltipFormatterParams | TooltipFormatterParams[]) => this.formatTooltip(params)
      },
      toolbox: {
        show: false,
        feature: {
          // Keep brush feature typed to prevent ECharts from injecting default
          // visible toolbox buttons when brush is enabled.
          brush: {
            type: ['lineX'],
          },
        },
      },
      brush: this.buildBrushOption(chartStyle),
      xAxis: {
        ...(buildEventCanonicalXAxisScaleOptions(axisType, exporting ? visibleRange : domain, isMobile) || {}),
        type: axisType === XAxisTypes.Time ? 'time' : 'value',
        min: domain.start,
        max: domain.end,
        axisLine: {
          lineStyle: { color: axisColor }
        },
        axisTick: {
          show: false,
        },
        splitLine: {
          show: false,
        },
        axisLabel: {
          color: axisLabelColor,
          fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
          fontSize: axisLabelFontSize,
          hideOverlap: true,
          margin: isMobile ? 10 : 12,
          formatter: (value: number) => formatEventXAxisValue(
            Number(value),
            axisType,
            { includeDateForTime, unitSettings }
          )
        }
      },
      yAxis: yAxisOption,
      graphic: this.buildWatermarkGraphic(chartStyle, timelineHeight),
      dataZoom: [
        {
          type: 'inside',
          xAxisIndex: 0,
          startValue: restoredZoomRange?.start,
          endValue: restoredZoomRange?.end,
          disabled: !interactionEnabled || this.cursorBehaviour === ChartCursorBehaviours.SelectX,
          filterMode: 'none',
          throttle: DATA_ZOOM_THROTTLE_MS,
          zoomOnMouseWheel: false,
          moveOnMouseMove: true,
          moveOnMouseWheel: false,
          preventDefaultMouseMove: false,
        },
        {
          type: 'slider',
          xAxisIndex: 0,
          startValue: restoredZoomRange?.start,
          endValue: restoredZoomRange?.end,
          show: this.showZoomBar,
          height: 16,
          top: 8,
          filterMode: 'none',
          showDataShadow: false,
          throttle: DATA_ZOOM_THROTTLE_MS,
          borderColor: axisColor,
          backgroundColor: chartStyle.dataZoomTrackColor,
          fillerColor: chartStyle.dataZoomSelectionColor,
          handleStyle: { color: chartStyle.dataZoomHandleColor, borderColor: axisColor },
          moveHandleStyle: { color: chartStyle.dataZoomSelectionColor },
          textStyle: { color: chartStyle.textColor, fontFamily: ECHARTS_GLOBAL_FONT_FAMILY },
        }
      ],
      ...(seriesVisualMaps.length > 0 ? { visualMap: seriesVisualMaps } : {}),
      series: seriesOptions
    } as ChartOption;
  }

  private getActiveOverlayPanel(): EventChartPanelModel | null {
    if (!this.panel || !this.overlayPanel || this.overlayPanel.dataType === this.panel.dataType) {
      return null;
    }

    return this.overlayPanel.series?.length ? this.overlayPanel : null;
  }

  private powerProjection(series: EventChartPanelSeries): EventPowerDisplayProjection {
    let projection = this.powerViews.get(series);

    if (!projection) {
      projection = buildEventPowerDisplay(series);
      this.powerViews.set(series, projection);
    }

    return projection;
  }

  private powerYAxisPanel(panel: EventChartPanelModel): EventChartPanelModel {
    if (!this.powerIs3s) return panel;

    return {
      ...panel,
      series: [
        // Whiskers contribute only recorded values inside the viewport.
        ...panel.series.map(series => ({ ...series, lineGapPolicy: 'none' as const })),
        ...panel.series.map(series => ({
          ...series,
          lineGapPolicy: 'adjacent' as const,
          lineValues: this.powerProjection(series).lineValues,
          timeValues: series.timeValues ?? Float64Array.from((series.points ?? []).map(point => point.time)),
          pointCount: getEventChartSeriesPointCount(series),
        })),
      ],
    };
  }

  private powerWhiskers(series: EventChartPanelSeries, range: EventChartRange, width?: number): CustomSeriesOption {
    width ??= this.chartHost.getChart()?.getWidth?.() || this.chartDiv?.nativeElement?.clientWidth || 360;
    const points = buildEventPowerWhiskers(series, this.powerProjection(series), range, Math.max(1, width - 64));
    const color = this.showActivityNamesInTooltip ? series.color : buildEventEChartsVisualTokens(this.darkTheme, this.isMobile).textColor;

    return buildEventPowerWhiskerOption(series.id, points, color);
  }

  private buildSharedYAxisPanel(
    primaryPanel: EventChartPanelModel,
    overlayPanel: EventChartPanelModel
  ): EventChartPanelModel {
    return {
      ...primaryPanel,
      series: [
        ...primaryPanel.series,
        ...overlayPanel.series,
      ],
      minX: Math.min(primaryPanel.minX, overlayPanel.minX),
      maxX: Math.max(primaryPanel.maxX, overlayPanel.maxX),
    };
  }

  private buildValueYAxisOption(
    panel: EventChartPanelModel,
    yAxisConfig: ReturnType<typeof buildEventPanelYAxisConfig>,
    options: {
      axisColor: string;
      axisLabelColor: string;
      axisLabelFontSize: number;
      gridColor: string;
      position: 'left' | 'right';
      showSplitLine: boolean;
      axisLabelMargin: number;
    }
  ): Record<string, unknown> {
    const includeTickUnit = hasEventChartValueDependentUnit(panel.dataType);
    const unitSettings = this.userUnitSettings;

    return {
      type: 'value',
      position: options.position,
      inverse: yAxisConfig.inverse,
      min: yAxisConfig.min,
      max: yAxisConfig.max,
      interval: yAxisConfig.interval,
      axisLine: {
        lineStyle: { color: options.axisColor }
      },
      axisTick: {
        show: false,
      },
      splitLine: {
        show: options.showSplitLine,
        lineStyle: {
          color: options.gridColor,
          width: 1,
        }
      },
      axisLabel: {
        show: true,
        hideOverlap: true,
        showMinLabel: true,
        showMaxLabel: true,
        color: options.axisLabelColor,
        fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
        fontSize: options.axisLabelFontSize,
        margin: options.axisLabelMargin,
        formatter: (value: number) => this.formatDataValue(panel.dataType, value, includeTickUnit, unitSettings)
      }
    };
  }

  private resolveSeriesStrokeWidth(): number {
    const resolvedStrokeWidth = Number(this.strokeWidth);

    return Number.isFinite(resolvedStrokeWidth) && resolvedStrokeWidth > 0
      ? resolvedStrokeWidth
      : AppUserUtilities.getDefaultChartStrokeWidth();
  }

  private resolveOverlayStrokeWidth(primaryStrokeWidth: number): number {
    return Math.max(1, primaryStrokeWidth - 0.5);
  }

  private buildOverlaySeriesOptions(
    overlayPanel: EventChartPanelModel,
    primaryStrokeWidth: number,
    yAxisIndex = 1
  ): ChartLineSeriesOption[] {
    const overlayStrokeWidth = this.resolveOverlayStrokeWidth(primaryStrokeWidth);

    return overlayPanel.series.map((series) => ({
      id: `overlay::${series.id}`,
      name: series.activityName,
      type: 'line',
      yAxisIndex,
      smooth: false,
      showSymbol: false,
      symbolSize: 5,
      connectNulls: getEventChartLineGapPolicy(series) === 'connect',
      progressive: getEventChartSeriesPointCount(series) >= PROGRESSIVE_THRESHOLD ? PROGRESSIVE_STEP : 0,
      progressiveThreshold: PROGRESSIVE_THRESHOLD,
      progressiveChunkMode: 'mod',
      animation: this.useAnimations === true,
      lineStyle: {
        width: overlayStrokeWidth,
        type: deviceChartLineType(series.lineStyle),
        color: series.color,
        opacity: series.lineStyle ? 1 : OVERLAY_LINE_OPACITY,
      },
      itemStyle: {
        color: series.color,
        opacity: series.lineStyle ? 1 : OVERLAY_LINE_OPACITY,
      },
      emphasis: {
        disabled: true,
      },
      silent: !this.interactionsEnabled,
      dimensions: ['x', 'y'],
      data: this.getSeriesLineData(series),
    }));
  }

  private buildAltitudeGradeSeriesOptions(
    series: PanelSeriesModel,
    strokeWidth: number,
    fillOpacity: number,
    areaFillOrigin: 'start' | 'end'
  ): ChartLineSeriesOption[] {
    const pointCount = getEventChartSeriesPointCount(series);

    if (pointCount < 2) {
      return [];
    }

    const groups = this.buildAltitudeGradeLineGroups(series);
    const progressive = pointCount >= PROGRESSIVE_THRESHOLD ? PROGRESSIVE_STEP : 0;

    return groups
      .filter((group) => group.segmentCount > 0)
      .map((group) => ({
        id: `${series.id}::grade-color::${group.key}`,
        name: series.activityName,
        type: 'line',
        yAxisIndex: 0,
        smooth: false,
        showSymbol: false,
        symbolSize: 5,
        connectNulls: false,
        progressive,
        progressiveThreshold: PROGRESSIVE_THRESHOLD,
        progressiveChunkMode: 'mod',
        animation: this.useAnimations === true,
        lineStyle: {
          width: strokeWidth,
          type: deviceChartLineType(series.lineStyle),
          color: group.color,
        },
        itemStyle: {
          color: group.color,
        },
        areaStyle: {
          color: this.areaFillColor || group.color,
          opacity: fillOpacity,
          origin: areaFillOrigin,
        },
        emphasis: {
          disabled: true,
        },
        silent: !this.interactionsEnabled,
        dimensions: ['x', 'y'],
        data: new Float64Array(group.data) as unknown as ChartLineSeriesOption['data'],
      }));
  }

  private buildAltitudeGradeLineGroups(series: PanelSeriesModel): AltitudeGradeLineGroup[] {
    const groups = EVENT_CHART_ALTITUDE_GRADE_COLOR_PIECES.map((piece, index) => this.createAltitudeGradeLineGroup(
      `grade-${index}`,
      piece.color,
      piece
    ));

    const ungradedGroupIndex = groups.length;
    groups.push(this.createAltitudeGradeLineGroup('ungraded', series.color, null));

    const pointCount = getEventChartSeriesPointCount(series);
    let leftIndex = 0;
    let leftPoint = getEventChartSeriesPoint(series, leftIndex);

    for (let pointIndex = 1; pointIndex < pointCount; pointIndex += 1) {
      const rightPoint = getEventChartSeriesPoint(series, pointIndex);

      // Empty grid rows are not measurements. Skip them only for activity
      // readings; route/derived rows retain their explicit gaps.
      if (rightPoint && Number.isFinite(rightPoint.x) && rightPoint.y === null
        && getEventChartLineGapPolicy(series) === 'recorded-time') continue;

      if (!this.isRenderableSegmentPoint(leftPoint) || !this.isRenderableSegmentPoint(rightPoint)
        || !canConnectEventChartPoints(series, leftIndex, pointIndex)) {
        leftIndex = pointIndex;
        leftPoint = rightPoint;
        continue;
      }

      const gradeValue = getEventChartSeriesGradeColorValue(series, pointIndex);

      const gradeGroupIndex = typeof gradeValue === 'number'
        ? groups.findIndex((group) => group.piece && this.isValueInsideGradeColorPiece(gradeValue, group.piece))
        : -1;

      const group = groups[gradeGroupIndex >= 0 ? gradeGroupIndex : ungradedGroupIndex];
      this.appendAltitudeGradeSegment(group, leftIndex, pointIndex, leftPoint, rightPoint);
      leftIndex = pointIndex;
      leftPoint = rightPoint;
    }

    return groups;
  }

  private createAltitudeGradeLineGroup(
    key: string,
    color: string,
    piece: EventChartGradeColorPiece | null
  ): AltitudeGradeLineGroup {
    return {
      key,
      color,
      piece,
      data: [],
      lastRightIndex: -1,
      segmentCount: 0,
    };
  }

  private appendAltitudeGradeSegment(
    group: AltitudeGradeLineGroup,
    leftIndex: number,
    rightIndex: number,
    leftPoint: EventChartPoint & { y: number },
    rightPoint: EventChartPoint & { y: number }
  ): void {
    if (group.segmentCount > 0 && group.lastRightIndex !== leftIndex) {
      group.data.push(leftPoint.x, Number.NaN);
    }

    if (group.segmentCount > 0 && group.lastRightIndex === leftIndex) {
      group.data.push(rightPoint.x, rightPoint.y);
    } else {
      group.data.push(leftPoint.x, leftPoint.y, rightPoint.x, rightPoint.y);
    }

    group.lastRightIndex = rightIndex;
    group.segmentCount += 1;
  }

  private isRenderableSegmentPoint(point: EventChartPoint | null): point is EventChartPoint & { y: number } {
    return !!point
      && Number.isFinite(point.x)
      && typeof point.y === 'number'
      && Number.isFinite(point.y);
  }

  private buildZoneVisualMapOption(series: PanelSeriesModel, seriesIndex: number): Record<string, unknown> {
    return {
      type: 'piecewise',
      show: false,
      hoverLink: false,
      seriesIndex,
      dimension: 1,
      pieces: this.toZoneVisualMapPieces(series.zoneColorPieces || []),
      outOfRange: {
        color: series.color,
      },
    };
  }

  private hasActiveAltitudeGradeColoring(panel: EventChartPanelModel | null | undefined): boolean {
    return this.colorAltitudeByGrade === true
      && !!panel?.series?.some((series) => this.isAltitudeGradeColorSeries(series));
  }

  private isAltitudeGradeColorSeries(series: PanelSeriesModel | null | undefined): boolean {
    return this.colorAltitudeByGrade === true
      && !!series?.gradeColorValues?.length
      && getEventChartSeriesPointCount(series) > 1;
  }

  private toZoneVisualMapPieces(pieces: EventChartZoneColorPiece[]): Record<string, unknown>[] {
    return pieces.map((piece) => ({
      ...(Number.isFinite(piece.gte) ? { gte: piece.gte } : {}),
      ...(Number.isFinite(piece.lt) ? { lt: piece.lt } : {}),
      color: piece.color,
      label: piece.zone,
    }));
  }

  private buildWatermarkGraphic(chartStyle: ReturnType<typeof buildEventEChartsVisualTokens>, topOffset = 0): Record<string, unknown>[] {
    const waterMarkText = `${this.waterMark || ''}`.trim();

    if (!waterMarkText || this.showZoomBar) {
      return [];
    }

    return [
      {
        type: 'text',
        right: 8,
        top: 10 + topOffset,
        silent: true,
        z: 0,
        style: {
          text: waterMarkText,
          fill: chartStyle.watermarkColor,
          font: '600 16px "Barlow Condensed", sans-serif',
          textAlign: 'right',
          textVerticalAlign: 'top',
        },
      }
    ];
  }

  private buildMarkerMarkLine(chartStyle: ReturnType<typeof buildEventEChartsVisualTokens>): Record<string, unknown> {
    const visibleLapMarkers = this.showLaps
      ? this.lapMarkers.filter((marker) => this.shouldDisplayLapMarker(marker))
      : [];

    const visibleSwimLengthMarkers = this.showSwimLengths ? this.swimLengthMarkers : [];

    const visibleMarkers = [...visibleLapMarkers, ...visibleSwimLengthMarkers]
      .sort((left, right) => left.xValue - right.xValue);

    return {
      symbol: 'none',
      silent: false,
      animation: false,
      label: {
        show: false,
      },
      tooltip: {
        show: false,
      },
      lineStyle: {
        type: 'dashed',
        width: 1,
        color: chartStyle.lapLineColor,
      },
      data: visibleMarkers.map((marker) => ({
        ...marker,
        xAxis: marker.xValue,
        name: marker.label,
        value: marker.xValue,
        lineStyle: this.buildMarkerLineStyle(marker),
      }))
    };
  }

  private buildMarkerLineStyle(marker: EventChartTimelineMarker): Record<string, unknown> {
    const color = resolveDeviceChartColor(marker.color, this.darkTheme);

    if (marker.markerType === 'swimLength') {
      return {
        color,
        type: marker.isIdle ? 'dotted' : 'solid',
        width: 1,
        opacity: marker.isIdle ? 0.24 : 0.38,
      };
    }

    return {
      color,
      type: 'dashed',
      width: 1,
      opacity: 0.45,
    };
  }

  private buildBrushOption(chartStyle: ReturnType<typeof buildEventEChartsVisualTokens>): Record<string, unknown> {
    return {
      brushLink: 'none',
      xAxisIndex: 0,
      brushMode: 'single',
      transformable: false,
      removeOnClick: true,
      throttleType: 'fixRate',
      throttleDelay: DATA_ZOOM_THROTTLE_MS,
      brushStyle: {
        color: chartStyle.brushFillColor,
        borderColor: chartStyle.brushBorderColor,
        borderWidth: 1,
      }
    };
  }

  private shouldDisplayLapMarker(marker: EventChartLapMarker): boolean {
    return isEventLapTypeAllowed(marker.lapType, this.lapTypes);
  }

  private bindChartEvents(): void {
    const chart = this.chartHost.getChart();

    if (!this.interactionsEnabled || !chart || this.eventsBound || (!this.panel && !this.showZoomBar)) {
      return;
    }

    if (this.panel) {
      chart.on('mousemove', (params: ECElementEvent) => {
        if (params?.componentType === 'series' && params.seriesId === SWIM_TIMELINE_SERIES_ID) {
          if (!this.isMobile) this.showLocalLapTooltip(params);

          return;
        }

        if (params?.componentType === 'markLine') {
          this.showLocalLapTooltip(params);

          return;
        }

        this.hideLocalLapTooltip();
      });

      chart.on('click', { seriesId: SWIM_TIMELINE_SERIES_ID }, (params: ECElementEvent) => {
        // Keep item tooltips local to this panel; ECharts connect would replay series indices
        // in other panels. The existing shared chart feedback owns accepted taps.
        this.showLocalLapTooltip(params);
      });

      chart.on('globalout', () => {
        this.hideLocalLapTooltip();
      });
    }

    chart.on('datazoom', (params?: { $from?: string }) => {
      if (this.panel) {
        this.scheduleCanonicalAxisScaleUpdate();
      }

      if (!this.applyingSharedZoomRange) {
        const range = this.emitVisibleZoomRange();

        if (!params?.$from && this.mouseZoomGesture) {
          this.mouseZoomGesture.lastRange = range;
        }
      }
    });

    if (this.zoomHistoryVersion !== null) {
      const renderer = chart.getZr();
      renderer.on('mousedown', ({ event }) => {
        if ('button' in event && event.button !== 0) return;
        this.finishMouseZoomGesture();
        this.mouseZoomGesture = {
          initialRange: this.lastKnownVisibleZoomRange,
        };
      });
      renderer.on('mouseup', () => {
        if (!this.mouseZoomGesture || this.mouseZoomEndTimer !== null) return;
        // ECharts can emit the final dataZoom action on the trailing throttle tick.
        this.mouseZoomEndTimer = setTimeout(() => this.finishMouseZoomGesture(), DATA_ZOOM_THROTTLE_MS);
      });
    }

    if (this.panel) {
      chart.on('brush', (params: BrushEventParams) => {
        this.handleBrushEvent(params);
      });
      chart.on('brushEnd', (params: BrushEventParams) => {
        this.handleBrushEnd(params);
      });
    }

    this.eventsBound = true;
  }

  private syncAxisPointerCursorEmitBinding(): void {
    const chart = this.chartHost.getChart();
    const shouldEmitAxisPointerCursor = !!this.panel && this.emitAxisPointerCursor;

    if (this.axisPointerCursorBoundChart && (this.axisPointerCursorBoundChart !== chart || !shouldEmitAxisPointerCursor)) {
      this.axisPointerCursorBoundChart.off('updateAxisPointer', this.axisPointerCursorHandler);
      this.axisPointerCursorBoundChart = null;
    }

    if (!chart || !shouldEmitAxisPointerCursor || this.axisPointerCursorBoundChart === chart) {
      return;
    }

    chart.on('updateAxisPointer', this.axisPointerCursorHandler);
    this.axisPointerCursorBoundChart = chart;
  }

  private unbindAxisPointerCursorEmit(): void {
    if (!this.axisPointerCursorBoundChart) {
      return;
    }

    this.axisPointerCursorBoundChart.off('updateAxisPointer', this.axisPointerCursorHandler);
    this.axisPointerCursorBoundChart = null;
  }

  private syncViewportObserver(): void {
    const chart = this.chartHost.getChart();
    const container = this.chartDiv?.nativeElement;

    if (!chart || !container) {
      return;
    }

    if (!this.shouldObserveViewportVisibility()) {
      const shouldRestoreViewportState = !this.viewportVisible
        || !this.tooltipVisibleForViewport
        || !this.zoomBarVisibleForViewport
        || !this.zoomSyncVisibleForViewport;

      this.teardownViewportObserver();

      if (shouldRestoreViewportState) {
        this.viewportVisible = true;
        this.applyTooltipVisibilityForViewport(true);
        this.applyZoomBarVisibilityForViewport(true);
        this.applyZoomSyncVisibilityForViewport(true);
        this.applyViewportAnimationMode(true);
      }

      return;
    }

    if (typeof IntersectionObserver === 'undefined') {
      this.viewportVisible = true;
      this.applyTooltipVisibilityForViewport(true);
      this.applyZoomBarVisibilityForViewport(true);
      this.applyZoomSyncVisibilityForViewport(true);
      this.applyViewportAnimationMode(true);

      return;
    }

    if (!this.viewportObserver) {
      const observerRoot = this.resolveViewportObserverRoot(container);
      this.viewportObserver = new IntersectionObserver(
        (entries) => this.handleViewportEntries(entries),
        {
          root: observerRoot,
          threshold: [0, TOOLTIP_VIEWPORT_THRESHOLD],
        }
      );
      this.viewportObserver.observe(container);
    }
  }

  private shouldObserveViewportVisibility(): boolean {
    if (this.isPanelFullscreen()) {
      return false;
    }

    if (this.showZoomBar) {
      return true;
    }

    return !!this.panel;
  }

  private teardownViewportObserver(): void {
    if (!this.viewportObserver) {
      return;
    }

    this.viewportObserver.disconnect();
    this.viewportObserver = null;
  }

  private handleViewportEntries(entries: IntersectionObserverEntry[]): void {
    if (!entries.length) {
      return;
    }

    const primaryEntry = entries[0];
    const isVisible = primaryEntry.isIntersecting;

    if (this.viewportVisible === isVisible) {
      return;
    }

    this.viewportVisible = isVisible;
    this.applyViewportAnimationMode(isVisible);

    if (this.showZoomBar) {
      this.applyZoomBarVisibilityForViewport(isVisible);

      return;
    }

    this.applyZoomSyncVisibilityForViewport(isVisible);
    this.applyTooltipVisibilityForViewport(isVisible);

    if (isVisible) {
      this.applyStoredZoomRange();
    }
  }

  private resolveViewportObserverRoot(container: HTMLElement): Element | Document | null {
    let current: HTMLElement | null = container.parentElement;

    while (current) {
      try {
        const computedStyle = getComputedStyle(current);
        const overflowY = `${computedStyle.overflowY || ''}`.toLowerCase();
        const overflow = `${computedStyle.overflow || ''}`.toLowerCase();

        if (
          overflowY === 'auto'
          || overflowY === 'scroll'
          || overflowY === 'overlay'
          || overflow === 'auto'
          || overflow === 'scroll'
          || overflow === 'overlay'
        ) {
          return current;
        }
      } catch {
        // Ignore style lookup failures and keep walking up.
      }

      current = current.parentElement;
    }

    return null;
  }

  private applyTooltipVisibilityForViewport(isVisible: boolean): void {
    if (this.tooltipVisibleForViewport === isVisible) {
      return;
    }

    this.tooltipVisibleForViewport = isVisible;
    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    if (!isVisible) {
      this.safeHideTip(chart);
    }

    this.chartHost.setOption({
      tooltip: {
        show: isVisible && this.isHoverTooltipEnabled() && this.interactionsEnabled,
      },
    }, {
      notMerge: false,
      lazyUpdate: true,
      silent: true,
    });
  }

  private applyZoomSyncVisibilityForViewport(isVisible: boolean): void {
    if (this.zoomSyncVisibleForViewport === isVisible) {
      return;
    }

    this.zoomSyncVisibleForViewport = isVisible;
  }

  private applyZoomBarVisibilityForViewport(isVisible: boolean): void {
    if (this.zoomBarVisibleForViewport === isVisible) {
      return;
    }

    this.zoomBarVisibleForViewport = isVisible;
    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    this.chartHost.setOption({
      dataZoom: [
        { show: isVisible }
      ],
    }, {
      notMerge: false,
      lazyUpdate: true,
      silent: true,
    });
  }

  private safeHideTip(chart: EChartsType): void {
    try {
      chart.dispatchAction({ type: 'hideTip' });
    } catch (error) {
      this.logger.warn('[EventCardChartPanelComponent] Failed to hide tooltip for offscreen panel', error);
    }
  }

  private hideTooltipBeforeStructuralRefresh(chart: EChartsType): void {
    this.activeMarkerTooltipKey = null;

    try {
      chart.dispatchAction({
        type: 'hideTip',
        escapeConnect: true,
      });
    } catch (error) {
      this.logger.warn('[EventCardChartPanelComponent] Failed to hide tooltip before chart refresh', error);
    }
  }

  private applyViewportAnimationMode(isVisible: boolean): void {
    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    this.chartHost.setOption({
      animation: isVisible ? (this.useAnimations === true) : false,
      animationDurationUpdate: isVisible ? undefined : 0,
    }, {
      notMerge: false,
      lazyUpdate: true,
      silent: true,
    });
  }

  private buildZoomBarOnlyOption(): ChartOption {
    const chartStyle = buildEventEChartsVisualTokens(this.darkTheme, this.isMobile);
    const interactionEnabled = this.interactionsEnabled;
    const axisColor = chartStyle.axisColor;
    const sliderTrackColor = chartStyle.dataZoomTrackColor;
    const sliderSelectionColor = chartStyle.dataZoomSelectionColor;
    const sliderHandleColor = chartStyle.dataZoomHandleColor;
    const overviewLineColor = chartStyle.dataZoomOverviewLineColor;
    const overviewFillColor = chartStyle.dataZoomOverviewFillColor;
    const domain = this.getActiveDomain();

    const overviewData = this.zoomBarOverviewData.length > 0
      ? this.zoomBarOverviewData
      : [
        [domain.start, 0],
        [domain.end, 0],
      ];

    return {
      animation: false,
      backgroundColor: 'transparent',
      grid: {
        left: ZOOM_BAR_SLIDER_LEFT,
        right: ZOOM_BAR_SLIDER_RIGHT,
        top: ZOOM_BAR_SLIDER_TOP,
        bottom: ZOOM_BAR_GRID_BOTTOM,
        containLabel: false
      },
      tooltip: { show: false },
      xAxis: {
        type: this.xAxisType === XAxisTypes.Time ? 'time' : 'value',
        min: domain.start,
        max: domain.end,
        show: false
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 1,
        show: false
      },
      dataZoom: [
        {
          type: 'slider',
          xAxisIndex: 0,
          show: this.zoomBarVisibleForViewport,
          left: ZOOM_BAR_SLIDER_LEFT,
          right: ZOOM_BAR_SLIDER_RIGHT,
          top: ZOOM_BAR_SLIDER_TOP,
          height: ZOOM_BAR_SLIDER_HEIGHT,
          filterMode: 'filter',
          showDataShadow: true,
          showDetail: true,
          labelFormatter: (value: number) => formatEventXAxisValue(
            Number(value),
            this.xAxisType,
            { includeDateForTime: this.showDateOnTimeAxis, unitSettings: this.userUnitSettings }
          ),
          handleSize: ZOOM_BAR_HANDLE_SIZE,
          disabled: !interactionEnabled,
          borderColor: axisColor,
          backgroundColor: sliderTrackColor,
          fillerColor: sliderSelectionColor,
          dataBackground: {
            lineStyle: {
              color: overviewLineColor,
              width: 1,
            },
            areaStyle: {
              color: overviewFillColor,
            }
          },
          selectedDataBackground: {
            lineStyle: {
              color: overviewLineColor,
              width: 1.2,
            },
            areaStyle: {
              color: overviewFillColor,
            }
          },
          textStyle: {
            color: chartStyle.textColor,
            fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
          },
          handleStyle: {
            color: sliderHandleColor,
            borderColor: axisColor,
            borderWidth: 1,
            shadowBlur: 4,
            shadowColor: chartStyle.emphasisShadowColor,
          },
          moveHandleStyle: {
            color: sliderSelectionColor
          },
          emphasis: {
            moveHandleStyle: {
              color: sliderSelectionColor
            }
          },
        }
      ],
      series: [
        {
          type: 'line',
          silent: true,
          symbol: 'none',
          animation: false,
          lineStyle: {
            color: overviewLineColor,
            width: 1,
            opacity: 0,
          },
          areaStyle: {
            color: overviewFillColor,
            opacity: 0,
          },
          data: overviewData,
          markLine: this.buildMarkerMarkLine(chartStyle),
        } satisfies ChartLineSeriesOption
      ]
    } as ChartOption;
  }

  private formatTooltip(params: TooltipFormatterParams | TooltipFormatterParams[]): string {
    const tooltipParams = Array.isArray(params) ? params : [params];

    if (!this.panel || tooltipParams.length === 0) {
      return '';
    }

    const xValue = this.getTooltipXAxisValue(tooltipParams);

    if (!Number.isFinite(xValue)) {
      return '';
    }

    // Context retained for clipped lines must not become an offscreen tooltip.
    const visibleRange = this.getVisibleXAxisRange();

    if (xValue < visibleRange.start || xValue > visibleRange.end) {
      return '';
    }

    const header = formatEventXAxisValue(
      xValue,
      this.xAxisType,
      { includeDateForTime: this.showDateOnTimeAxis, unitSettings: this.userUnitSettings }
    );

    const tooltipLines: string[] = [];
    const resolvedPoints = this.resolveTooltipPointsAtX(xValue, visibleRange);
    const hasOverlay = !!this.getActiveOverlayPanel();

    for (let index = 0; index < resolvedPoints.length; index += 1) {
      const resolvedPoint = resolvedPoints[index];
      const formatted = this.formatDataValue(resolvedPoint.series.streamType || '', resolvedPoint.point.y as number);
      const label = this.buildTooltipRowLabel(resolvedPoint, hasOverlay);
      const markerColor = this.resolveSeriesPointColor(resolvedPoint.series, resolvedPoint.point.y, resolvedPoint.index);
      const gradeLabel = this.buildTooltipGradeLabel(resolvedPoint.series, resolvedPoint.index);

      if (this.powerIs3s && resolvedPoint.panel === this.panel) {
        const average = this.powerProjection(resolvedPoint.series).lineValues[resolvedPoint.index * 2 + 1];
        const formattedAverage = Number.isFinite(average) ? this.formatDataValue(resolvedPoint.series.streamType, average) : '—';
        tooltipLines.push(`<div>${label ? `${label} · ` : ''}3s average: ${formattedAverage}</div>`);
        tooltipLines.push(`<div>${label ? `${label} · ` : ''}Recorded: ${formatted}</div>`);
        continue;
      }

      tooltipLines.push(
        `<div><span style="display:inline-block;margin-right:6px;border-radius:50%;width:8px;height:8px;background:${markerColor};"></span>${label ? `${label}: ` : ''}${formatted}${gradeLabel}</div>`
      );
    }

    if (!tooltipLines.length) {
      return '';
    }

    return `<div style="font-weight:600;margin-bottom:4px;">${header}</div>${tooltipLines.join('')}`;
  }

  private buildTooltipRowLabel(resolvedPoint: TooltipResolvedPoint, hasOverlay: boolean): string {
    const activityName = `${resolvedPoint.series.activityName || ''}`.trim();
    const metricName = `${resolvedPoint.panel.displayName || resolvedPoint.series.displayName || ''}`.trim();

    if (hasOverlay) {
      return [
        metricName,
        this.showActivityNamesInTooltip ? activityName : '',
      ].filter((part) => part.length > 0).join(' · ');
    }

    return this.showActivityNamesInTooltip ? activityName : '';
  }

  private buildTooltipGradeLabel(series: PanelSeriesModel, pointIndex: number): string {
    if (!this.isAltitudeGradeColorSeries(series)) {
      return '';
    }

    const gradeValue = getEventChartSeriesGradeColorValue(series, pointIndex);

    if (typeof gradeValue !== 'number' || !Number.isFinite(gradeValue)) {
      return '';
    }

    const formattedGrade = this.formatDataValue(series.gradeColorSourceType || 'Grade', gradeValue);

    return ` <span style="opacity:0.72;">· Grade ${formattedGrade}</span>`;
  }

  private resolveSeriesPointColor(series: PanelSeriesModel, value: number | null, pointIndex?: number): string {
    if (this.isAltitudeGradeColorSeries(series) && typeof pointIndex === 'number') {
      const gradeValue = getEventChartSeriesGradeColorValue(series, pointIndex);

      const gradePiece = typeof gradeValue === 'number'
        ? EVENT_CHART_ALTITUDE_GRADE_COLOR_PIECES.find((piece) => this.isValueInsideGradeColorPiece(gradeValue, piece))
        : null;

      return gradePiece?.color || series.color;
    }

    if (typeof value !== 'number' || !Number.isFinite(value) || !series.zoneColorPieces?.length) {
      return series.color;
    }

    const zonePiece = series.zoneColorPieces.find((piece) => this.isValueInsideZoneColorPiece(value, piece));

    return zonePiece?.color || series.color;
  }

  private isValueInsideZoneColorPiece(value: number, piece: EventChartZoneColorPiece): boolean {
    if (Number.isFinite(piece.gte) && value < (piece.gte as number)) {
      return false;
    }

    if (Number.isFinite(piece.lt) && value >= (piece.lt as number)) {
      return false;
    }

    return true;
  }

  private isValueInsideGradeColorPiece(value: number, piece: EventChartGradeColorPiece): boolean {
    if (Number.isFinite(piece.gte) && value < (piece.gte as number)) {
      return false;
    }

    if (Number.isFinite(piece.lt) && value >= (piece.lt as number)) {
      return false;
    }

    return true;
  }

  private getTooltipXAxisValue(params: TooltipFormatterParams[]): number {
    for (let index = 0; index < params.length; index += 1) {
      const point = params[index];
      const value = point?.value;

      if (this.isSeriesTupleValue(value) && Number.isFinite(Number(value[0]))) {
        return Number(value[0]);
      }
    }

    return Number.NaN;
  }

  private isSeriesTupleValue(value: unknown): value is ArrayLike<unknown> {
    return Array.isArray(value)
      || (ArrayBuffer.isView(value) && typeof (value as unknown as ArrayLike<unknown>).length === 'number');
  }

  private resolveTooltipPointsAtX(
    xValue: number,
    visibleRange = this.getVisibleXAxisRange()
  ): TooltipResolvedPoint[] {
    if (!this.panel) {
      return [];
    }

    const pixelTolerance = this.getTooltipMaxXDistance(visibleRange);

    const panels = [
      this.panel,
      this.getActiveOverlayPanel(),
    ].filter((panel): panel is EventChartPanelModel => !!panel);

    const resolvedPoints: TooltipResolvedPoint[] = [];

    for (let panelIndex = 0; panelIndex < panels.length; panelIndex += 1) {
      const panel = panels[panelIndex];

      for (let seriesIndex = 0; seriesIndex < panel.series.length; seriesIndex += 1) {
        const series = panel.series[seriesIndex];
        const nearestPoint = this.findNearestTooltipPoint(series, xValue);

        if (!nearestPoint || typeof nearestPoint.point.y !== 'number' || !Number.isFinite(nearestPoint.point.y)) {
          continue;
        }

        // Line clipping retains context points, including in overlays/comparisons.
        // They may draw a segment through the view but are not visible readings.
        if (nearestPoint.point.x < visibleRange.start || nearestPoint.point.x > visibleRange.end) {
          continue;
        }

        const maxAcceptedDistance = this.getTooltipAcceptedXDistance(series, nearestPoint.index, pixelTolerance);

        if (nearestPoint.distance > maxAcceptedDistance) {
          continue;
        }

        resolvedPoints.push({
          panel,
          series,
          point: nearestPoint.point,
          index: nearestPoint.index,
        });
      }
    }

    return resolvedPoints;
  }

  private getTooltipMaxXDistance(visibleRange: EventChartRange): number {
    const span = Math.max(0, visibleRange.end - visibleRange.start);

    if (!Number.isFinite(span) || span <= 0) {
      return 0;
    }

    const chartWidth = this.chartDiv?.nativeElement?.clientWidth || 360;
    const hoverTolerancePixels = this.isMobile ? 24 : 18;

    return (span / Math.max(chartWidth, 1)) * hoverTolerancePixels;
  }

  private findNearestTooltipPoint(
    series: EventChartPanelSeries,
    xValue: number
  ): { point: EventChartPoint; distance: number; index: number } | null {
    const pointCount = getEventChartSeriesPointCount(series);

    if (!pointCount || !Number.isFinite(xValue)) {
      return null;
    }

    const exactIndex = findFirstEventChartSeriesPointAtOrAfter(series, xValue);

    if (exactIndex < pointCount && getEventChartSeriesX(series, exactIndex) === xValue) {
      return {
        point: getEventChartSeriesPoint(series, exactIndex) as EventChartPoint,
        distance: 0,
        index: exactIndex,
      };
    }

    const lowerIndex = Math.max(0, exactIndex - 1);
    const upperIndex = Math.min(pointCount - 1, exactIndex);

    const candidates = [
      { point: getEventChartSeriesPoint(series, lowerIndex), index: lowerIndex },
      { point: getEventChartSeriesPoint(series, upperIndex), index: upperIndex }
    ].filter((candidate): candidate is { point: EventChartPoint; index: number } => !!candidate.point && Number.isFinite(candidate.point.x));

    if (!candidates.length) {
      return null;
    }

    let nearestCandidate = candidates[0];
    let nearestDistance = Math.abs(nearestCandidate.point.x - xValue);

    for (let index = 1; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      const candidateDistance = Math.abs(candidate.point.x - xValue);

      if (candidateDistance < nearestDistance) {
        nearestCandidate = candidate;
        nearestDistance = candidateDistance;
      }
    }

    return {
      point: nearestCandidate.point,
      distance: nearestDistance,
      index: nearestCandidate.index,
    };
  }

  private getTooltipAcceptedXDistance(
    series: EventChartPanelSeries,
    pointIndex: number,
    pixelTolerance: number
  ): number {
    const localSpacingBound = this.getTooltipLocalSpacingBound(series, pointIndex);
    const hardCap = this.getTooltipHardDistanceCap();

    return Math.min(pixelTolerance, localSpacingBound, hardCap);
  }

  private getTooltipLocalSpacingBound(series: EventChartPanelSeries, pointIndex: number): number {
    const point = getEventChartSeriesPoint(series, pointIndex);

    if (!point || !Number.isFinite(point.x)) {
      return 0;
    }

    const pointCount = getEventChartSeriesPointCount(series);
    const previousPoint = pointIndex > 0 ? getEventChartSeriesPoint(series, pointIndex - 1) : null;
    const nextPoint = pointIndex < pointCount - 1 ? getEventChartSeriesPoint(series, pointIndex + 1) : null;

    const neighborDistances = [
      previousPoint && Number.isFinite(previousPoint.x) ? Math.abs(point.x - previousPoint.x) : Number.NaN,
      nextPoint && Number.isFinite(nextPoint.x) ? Math.abs(nextPoint.x - point.x) : Number.NaN,
    ].filter((distance) => Number.isFinite(distance) && distance > 0);

    if (!neighborDistances.length) {
      return Number.POSITIVE_INFINITY;
    }

    return Math.max(...neighborDistances) / 2;
  }

  private getTooltipHardDistanceCap(): number {
    switch (this.xAxisType) {
      case XAxisTypes.Time:
        return TOOLTIP_MAX_TIME_DISTANCE_MS;
      case XAxisTypes.Distance:
        return TOOLTIP_MAX_DISTANCE_METERS;
      case XAxisTypes.Duration:
      default:
        return TOOLTIP_MAX_DURATION_DISTANCE_SECONDS;
    }
  }

  private formatLapMarkerTooltip(params: any): string {
    const marker = params?.data as EventChartTimelineMarker | undefined;

    if (!marker && !params) {
      return '';
    }

    const fallbackTitle = marker?.markerType === 'swimLength'
      ? `Length ${marker.swimLengthIndex || ''}`
      : (marker?.markerType === 'lap' ? `Lap ${marker.lapNumber || ''}` : '');

    const markerTitle = `${marker?.tooltipTitle || params?.name || marker?.label || fallbackTitle}`.trim();
    const lines = [`<div style="font-weight:600;margin-bottom:4px;">${markerTitle}</div>`];
    const detailRows = Array.isArray(marker?.tooltipDetails) ? marker.tooltipDetails : [];

    for (let index = 0; index < detailRows.length; index += 1) {
      const row = detailRows[index];

      if (!row?.label || !row?.value) {
        continue;
      }

      lines.push(`<div>${row.label}: ${row.value}</div>`);
    }

    return lines.join('');
  }

  private showLocalLapTooltip(params: ECElementEvent): void {
    if (!this.isHoverTooltipEnabled()) {
      this.hideLocalLapTooltip();

      return;
    }

    const chart = this.chartHost.getChart();
    const marker = params?.data as EventChartTimelineMarker | undefined;
    const offsetX = Number(params?.event?.offsetX);
    const offsetY = Number(params?.event?.offsetY);

    if (!chart || !marker || !Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
      return;
    }

    const tooltipKey = `${marker.markerType}|${marker.activityID}|${marker.label}|${marker.xValue}`;
    this.activeMarkerTooltipKey = tooltipKey;

    const chartStyle = buildEventEChartsVisualTokens(this.darkTheme, this.isMobile);
    const tooltipHtml = this.formatLapMarkerTooltip({ data: marker, name: marker.label });
    const tooltipSurfaceConfig = this.buildTooltipSurfaceConfig();

    const showTipAction: ChartAction = {
      type: 'showTip',
      x: offsetX + LAP_TOOLTIP_OFFSET_X,
      y: offsetY + LAP_TOOLTIP_OFFSET_Y,
      escapeConnect: true,
      tooltip: {
        trigger: 'item',
        renderMode: 'html',
        ...tooltipSurfaceConfig,
        backgroundColor: chartStyle.tooltipBackgroundColor,
        borderColor: chartStyle.tooltipBorderColor,
        borderWidth: 1,
        textStyle: {
          color: chartStyle.tooltipTextColor,
          fontFamily: ECHARTS_TOOLTIP_FONT_FAMILY,
          fontSize: 12,
        },
        formatter: () => tooltipHtml,
      },
    };

    chart.dispatchAction(showTipAction);
  }

  private hideLocalLapTooltip(): void {
    if (!this.activeMarkerTooltipKey) {
      return;
    }

    const chart = this.chartHost.getChart();
    this.activeMarkerTooltipKey = null;

    if (!chart) {
      return;
    }

    const hideTipAction: ChartAction = {
      type: 'hideTip',
      escapeConnect: true,
    };

    chart.dispatchAction(hideTipAction);
  }

  private hideTooltipForFullscreenTransition(chart: EChartsType): void {
    this.activeMarkerTooltipKey = null;

    try {
      const hideTipAction: ChartAction = {
        type: 'hideTip',
        escapeConnect: true,
      };

      chart.dispatchAction(hideTipAction);
    } catch (error) {
      this.logger.warn('[EventCardChartPanelComponent] Failed to hide tooltip during fullscreen transition', error);
    }
  }

  private scheduleCanonicalAxisScaleUpdate(): void {
    if (this.pendingAxisScaleFrame !== null) {
      return;
    }

    this.pendingAxisScaleFrame = this.requestFrame(() => {
      this.pendingAxisScaleFrame = null;
      this.applyCanonicalAxisScales();
    });
  }

  private applyCanonicalAxisScales(): void {
    if (!this.panel) {
      return;
    }

    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    const scaleOptions = buildEventCanonicalXAxisScaleOptions(this.xAxisType, this.getVisibleXAxisRange(), this.isMobile);
    const visibleRange = this.getVisibleXAxisRange();
    const overlayPanel = this.getActiveOverlayPanel();
    const shareOverlayYAxis = canShareEventPanelYAxis(this.panel, overlayPanel);

    const primaryYAxisPanel = shareOverlayYAxis && overlayPanel
      ? this.buildSharedYAxisPanel(this.powerYAxisPanel(this.panel), overlayPanel)
      : this.powerYAxisPanel(this.panel);

    const yAxisConfig = buildEventPanelYAxisConfig({
      panel: primaryYAxisPanel,
      visibleRange,
    });

    const overlayYAxisConfig = overlayPanel && !shareOverlayYAxis
      ? buildEventPanelYAxisConfig({
        panel: overlayPanel,
        visibleRange,
      })
      : null;

    const yAxisUpdate = overlayPanel && overlayYAxisConfig
      ? [
        {
          inverse: yAxisConfig.inverse,
          min: yAxisConfig.min,
          max: yAxisConfig.max,
          interval: yAxisConfig.interval,
        },
        {
          inverse: overlayYAxisConfig.inverse,
          min: overlayYAxisConfig.min,
          max: overlayYAxisConfig.max,
          interval: overlayYAxisConfig.interval,
        }
      ]
      : {
        inverse: yAxisConfig.inverse,
        min: yAxisConfig.min,
        max: yAxisConfig.max,
        interval: yAxisConfig.interval,
      };

    const seriesUpdates: Array<ChartLineSeriesOption | CustomSeriesOption> = this.powerIs3s
      ? this.panel.series.map(series => this.powerWhiskers(series, visibleRange))
      : [];

    this.chartHost.setOption({
      ...(scaleOptions ? { xAxis: scaleOptions } : {}),
      yAxis: yAxisUpdate,
      ...(seriesUpdates.length ? { series: seriesUpdates } : {}),
    }, {
      notMerge: false,
      lazyUpdate: true,
      silent: true,
    });
  }

  private syncInteractionMode(): void {
    if (this.showZoomBar) {
      return;
    }

    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    const selectModeActive = this.cursorBehaviour === ChartCursorBehaviours.SelectX;
    const interactionEnabled = this.interactionsEnabled;

    if (!selectModeActive) {
      this.updateSelectionBrushState(false);
    }

    this.chartHost.setOption({
      tooltip: {
        show: this.tooltipVisibleForViewport && this.isHoverTooltipEnabled() && interactionEnabled,
        triggerOn: resolveEChartsTooltipTriggerOn(this.isHoverTooltipEnabled() && interactionEnabled, this.isMobile),
      },
      dataZoom: [
        {
          disabled: !interactionEnabled || selectModeActive,
        }
      ],
    }, {
      notMerge: false,
      lazyUpdate: true,
      silent: true,
    });

    const takeGlobalCursorAction: ChartAction = {
      type: 'takeGlobalCursor',
      key: 'brush',
      brushOption: {
        brushType: interactionEnabled ? 'lineX' : false,
        brushMode: 'single',
        removeOnClick: true,
      },
    };

    chart.dispatchAction(takeGlobalCursorAction);

    if (this.selectionBrushActive) {
      this.hideLocalLapTooltip();
      this.safeHideTip(chart);
    }

    this.applySharedSelectionRange();
  }

  private handleBrushEvent(params: BrushEventParams): void {
    if (this.showZoomBar || !this.interactionsEnabled || this.cursorBehaviour !== ChartCursorBehaviours.SelectX) {
      return;
    }

    if (
      this.applyingSharedSelectionRange
      || params?.$from === SELECTION_BRUSH_SOURCE
      || params?.$from === TOUCH_GESTURE_BRUSH_SOURCE
    ) {
      return;
    }

    const nextRange = this.extractBrushRange(params);
    this.updateSelectionBrushState(!!nextRange);

    if (!ENABLE_LIVE_SELECTION_SYNC) {
      return;
    }

    const currentRange = this.getActiveSelectionRange();

    if (
      currentRange?.start === nextRange?.start
      && currentRange?.end === nextRange?.end
    ) {
      return;
    }

    this.previewRangeChange.emit(nextRange);
  }

  private handleBrushEnd(params: BrushEventParams): void {
    if (this.showZoomBar || !this.interactionsEnabled) {
      return;
    }

    if (params?.$from === SELECTION_BRUSH_SOURCE || params?.$from === TOUCH_GESTURE_BRUSH_SOURCE) {
      return;
    }

    const nextRange = this.extractBrushRange(params);
    this.updateSelectionBrushState(false);

    if (this.cursorBehaviour === ChartCursorBehaviours.SelectX) {
      this.previewRangeChange.emit(nextRange);
      this.selectedRangeChange.emit(nextRange);

      return;
    }

    if (this.cursorBehaviour !== ChartCursorBehaviours.ZoomX) {
      return;
    }

    if (nextRange) {
      this.previewRangeChange.emit(nextRange);
    }

    const previousRange = this.mouseZoomGesture ? this.mouseZoomGesture.initialRange : this.lastKnownVisibleZoomRange;
    this.finishBrushZoom(nextRange, previousRange);
  }

  private finishBrushZoom(nextRange: EventChartRange | null, previousRange: EventChartRange | null): void {
    this.clearSelectionOverlay();
    const chart = this.chartHost.getChart();

    if (!chart || !nextRange || nextRange.end <= nextRange.start) {
      return;
    }

    // Record the final range before the user can request Previous zoom.
    this.clearMouseZoomGesture();
    const range = this.normalizeZoomRange(nextRange);
    this.zoomRangeChange.emit(range);

    const dataZoomAction: ChartAction = {
      type: 'dataZoom',
      startValue: nextRange.start,
      endValue: nextRange.end,
      $from: BRUSH_ZOOM_DATAZOOM_SOURCE,
    };

    chart.dispatchAction(dataZoomAction);
    this.emitZoomGestureEnd(previousRange, range);
  }

  private applySharedSelectionRange(): void {
    if (this.showZoomBar) {
      this.clearSelectionOverlay();

      return;
    }

    const chart = this.chartHost.getChart();
    const domain = this.getActiveDomain();
    const activeRange = this.getActiveSelectionRange();

    if (!chart) {
      return;
    }

    const nextRange = activeRange
      ? clampEventRange(activeRange, domain.start, domain.end)
      : null;

    this.applyingSharedSelectionRange = true;

    try {
      const brushAction: ChartAction = {
        type: 'brush',
        areas: nextRange ? [this.buildBrushArea(nextRange)] : [],
        $from: SELECTION_BRUSH_SOURCE,
      };

      chart.dispatchAction(brushAction);
    } finally {
      this.applyingSharedSelectionRange = false;
    }
  }

  private updateRangeStats(range: EventChartRange | null): void {
    if (!this.panel || !this.panel.series.length) {
      this.rangeStats = [];

      return;
    }

    const primaryStats = computeEventPanelRangeStats({
      panel: this.panel,
      range,
      xAxisType: this.xAxisType,
      gainAndLossThreshold: this.gainAndLossThreshold,
      userUnitSettings: this.userUnitSettings,
    });

    const overlayPanel = this.getActiveOverlayPanel();

    if (!overlayPanel) {
      this.rangeStats = primaryStats;

      return;
    }

    const overlayStats = computeEventPanelRangeStats({
      panel: overlayPanel,
      range,
      xAxisType: this.xAxisType,
      gainAndLossThreshold: this.gainAndLossThreshold,
      userUnitSettings: this.userUnitSettings,
    });

    this.rangeStats = this.mergeRangeStatsByActivity([
      ...this.prefixRangeStats(primaryStats, this.panel.displayName),
      ...this.prefixRangeStats(overlayStats, overlayPanel.displayName),
    ]);
  }

  private prefixRangeStats(stats: EventPanelRangeStat[], metricLabel: string): EventPanelRangeStat[] {
    const normalizedMetricLabel = `${metricLabel || ''}`.trim();

    if (!normalizedMetricLabel) {
      return stats;
    }

    return stats.map((stat) => ({
      ...stat,
      entries: stat.entries.map((entry) => ({
        ...entry,
        label: `${normalizedMetricLabel} ${entry.label}`,
      })),
    }));
  }

  private mergeRangeStatsByActivity(stats: EventPanelRangeStat[]): EventPanelRangeStat[] {
    const mergedStats: EventPanelRangeStat[] = [];
    const mergedByActivity = new Map<string, EventPanelRangeStat>();

    for (let index = 0; index < stats.length; index += 1) {
      const stat = stats[index];
      const key = this.buildActivityStatKey(stat.activityID, stat.activityName);
      const existing = mergedByActivity.get(key);

      if (existing) {
        existing.entries = existing.entries.concat(stat.entries);
        continue;
      }

      const nextStat = {
        ...stat,
        entries: [...stat.entries],
      };

      mergedByActivity.set(key, nextStat);
      mergedStats.push(nextStat);
    }

    return mergedStats;
  }

  private buildActivityStatKey(activityID: string, activityName: string): string {
    return `${activityID || ''}|${activityName || ''}`;
  }

  private clearSelectionOverlay(): void {
    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    this.applyingSharedSelectionRange = true;

    try {
      const clearBrushAction: ChartAction = {
        type: 'brush',
        areas: [],
        $from: SELECTION_BRUSH_SOURCE,
      };

      chart.dispatchAction(clearBrushAction);
    } finally {
      this.applyingSharedSelectionRange = false;
    }
  }

  private buildBrushArea(range: EventChartRange): Record<string, unknown> {
    return {
      brushType: 'lineX',
      xAxisIndex: 0,
      coordRange: [range.start, range.end],
    };
  }

  private extractBrushRange(params: BrushEventParams): EventChartRange | null {
    const rawAreas = Array.isArray(params?.areas) ? params.areas : [];
    const firstArea = rawAreas[0];

    if (!firstArea) {
      return null;
    }

    const coordRange = Array.isArray(firstArea.coordRange)
      ? firstArea.coordRange
      : Array.isArray(firstArea.coordRanges?.[0])
        ? firstArea.coordRanges[0]
        : null;

    if (!coordRange || coordRange.length < 2) {
      return null;
    }

    const domain = this.getActiveDomain();

    return clampEventRange(
      {
        start: Number(coordRange[0]),
        end: Number(coordRange[1]),
      },
      domain.start,
      domain.end
    );
  }

  private formatDataValue(
    streamType: string,
    value: number,
    includeUnit = true,
    unitSettings = this.userUnitSettings,
  ): string {
    if (!Number.isFinite(value)) {
      return '--';
    }

    const cacheKey = `${streamType}|${includeUnit ? 1 : 0}|${value}|${JSON.stringify(unitSettings || {})}`;
    const cachedValue = this.formattedValueCache.get(cacheKey);

    if (cachedValue !== undefined) {
      return cachedValue;
    }

    let formattedValue: string;

    try {
      const unitAwareDisplay = unitSettings
        ? resolveUnitAwareDisplayFromValue(streamType, value, unitSettings, {
          stripRepeatedUnit: true,
          preferredType: streamType,
        })
        : null;

      if (unitAwareDisplay) {
        formattedValue = includeUnit
          ? unitAwareDisplay.text.replace(/\s+(?=\S+$)/, '')
          : unitAwareDisplay.value;
      } else {
        const dataInstance = DynamicDataLoader.getDataInstanceFromDataType(streamType, value);
        formattedValue = includeUnit
          ? `${dataInstance.getDisplayValue()}${dataInstance.getDisplayUnit()}`
          : `${dataInstance.getDisplayValue()}`;
      }
    } catch {
      formattedValue = `${value.toFixed(2)}`;
    }

    this.formattedValueCache.set(cacheKey, formattedValue);

    if (this.formattedValueCache.size > FORMATTED_VALUE_CACHE_LIMIT) {
      const oldestKey = this.formattedValueCache.keys().next().value as string | undefined;

      if (oldestKey) {
        this.formattedValueCache.delete(oldestKey);
      }
    }

    return formattedValue;
  }

  private bindWheelPassThrough(): void {
    const container = this.chartDiv?.nativeElement;

    if (!container || this.wheelPassThroughListener) {
      return;
    }

    // Keep page scrolling natural when wheel is over the chart area.
    this.wheelPassThroughListener = (event: Event) => {
      event.stopPropagation();
    };

    container.addEventListener('wheel', this.wheelPassThroughListener, { capture: true, passive: true });
  }

  private unbindWheelPassThrough(): void {
    const container = this.chartDiv?.nativeElement;

    if (!container || !this.wheelPassThroughListener) {
      return;
    }

    container.removeEventListener('wheel', this.wheelPassThroughListener, { capture: true });
    this.wheelPassThroughListener = null;
  }

  private bindNonPrimaryMouseButtonGuard(): void {
    const container = this.chartDiv?.nativeElement;

    if (!container || this.nonPrimaryMouseButtonGuardBound) {
      return;
    }

    for (const eventType of NON_PRIMARY_MOUSE_GUARD_EVENT_TYPES) {
      container.addEventListener(eventType, this.nonPrimaryMouseButtonGuard, { capture: true });
    }

    this.nonPrimaryMouseButtonGuardBound = true;
  }

  private unbindNonPrimaryMouseButtonGuard(): void {
    const container = this.chartDiv?.nativeElement;

    if (!container || !this.nonPrimaryMouseButtonGuardBound) {
      return;
    }

    for (const eventType of NON_PRIMARY_MOUSE_GUARD_EVENT_TYPES) {
      container.removeEventListener(eventType, this.nonPrimaryMouseButtonGuard, { capture: true });
    }

    this.nonPrimaryMouseButtonGuardBound = false;
  }

  private bindFullscreenEvents(): void {
    if (typeof document === 'undefined') {
      return;
    }

    document.addEventListener('fullscreenchange', this.fullscreenChangeHandler);
    document.addEventListener('webkitfullscreenchange', this.fullscreenChangeHandler as EventListener);
  }

  private unbindFullscreenEvents(): void {
    if (typeof document === 'undefined') {
      return;
    }

    document.removeEventListener('fullscreenchange', this.fullscreenChangeHandler);
    document.removeEventListener('webkitfullscreenchange', this.fullscreenChangeHandler as EventListener);
  }

  private syncFullscreenState(): void {
    const nextFullscreenState = this.isPanelFullscreen();

    if (nextFullscreenState === this.isFullscreen) {
      if (nextFullscreenState) {
        this.chartHost.scheduleResize();
      }

      return;
    }

    this.isFullscreen = nextFullscreenState;
    this.refreshChartForFullscreenState();
    this.cdr.markForCheck();
  }

  private refreshChartForFullscreenState(): void {
    const chart = this.chartHost.getChart();

    if (!chart) {
      this.queueChartRefresh('fullscreenchange');

      return;
    }

    this.captureFullscreenTransitionZoomRange();
    this.hideTooltipForFullscreenTransition(chart);
    this.cancelPendingFrame('axisScale');
    this.refreshChart('replace');
  }

  private isPanelFullscreen(): boolean {
    const fullscreenElement = this.getFullscreenElement();

    return !!fullscreenElement && fullscreenElement === this.panelRoot?.nativeElement;
  }

  private getFullscreenElement(): Element | null {
    const documentRef = this.getFullscreenDocument();

    return documentRef.fullscreenElement ?? documentRef.webkitFullscreenElement ?? null;
  }

  private getFullscreenDocument(): FullscreenCapableDocument {
    return document as FullscreenCapableDocument;
  }

  private async enterFullscreen(): Promise<void> {
    const panelElement = this.panelRoot?.nativeElement as FullscreenHostElement | undefined;

    if (!panelElement) {
      return;
    }

    if (typeof panelElement.requestFullscreen === 'function') {
      await panelElement.requestFullscreen();

      return;
    }

    if (typeof panelElement.webkitRequestFullscreen === 'function') {
      await panelElement.webkitRequestFullscreen();
    }
  }

  private async exitFullscreen(): Promise<void> {
    const documentRef = this.getFullscreenDocument();

    if (typeof documentRef.exitFullscreen === 'function') {
      await documentRef.exitFullscreen();

      return;
    }

    if (typeof documentRef.webkitExitFullscreen === 'function') {
      await documentRef.webkitExitFullscreen();
    }
  }

  private getActiveDomain(): EventChartRange {
    const normalizedDomain = this.xDomain
      ? clampEventRange(this.xDomain, this.xDomain.start, this.xDomain.end)
      : null;

    if (normalizedDomain) {
      return normalizedDomain;
    }

    const panelMin = Number(this.panel?.minX);
    const panelMax = Number(this.panel?.maxX);

    if (Number.isFinite(panelMin) && Number.isFinite(panelMax) && panelMax > panelMin) {
      return {
        start: panelMin,
        end: panelMax,
      };
    }

    return {
      start: 0,
      end: 1,
    };
  }

  private getVisibleXAxisRange(): EventChartRange {
    const domain = this.getActiveDomain();
    const chart = this.chartHost.getChart();
    const chartOption = chart?.getOption?.();
    const dataZoomOption = Array.isArray(chartOption?.dataZoom) ? chartOption.dataZoom[0] : null;

    const startValue = Number(dataZoomOption?.startValue);
    const endValue = Number(dataZoomOption?.endValue);

    if (Number.isFinite(startValue) && Number.isFinite(endValue)) {
      return clampEventRange({ start: startValue, end: endValue }, domain.start, domain.end) || domain;
    }

    const startPercent = Number(dataZoomOption?.start);
    const endPercent = Number(dataZoomOption?.end);

    if (Number.isFinite(startPercent) && Number.isFinite(endPercent)) {
      const domainSpan = domain.end - domain.start;

      return clampEventRange({
        start: domain.start + (domainSpan * startPercent) / 100,
        end: domain.start + (domainSpan * endPercent) / 100,
      }, domain.start, domain.end) || domain;
    }

    return domain;
  }

  private getActiveSelectionRange(): EventChartRange | null {
    if (ENABLE_LIVE_SELECTION_SYNC) {
      return normalizeEventRange(this.previewRange ?? this.selectedRange);
    }

    return normalizeEventRange(this.selectedRange);
  }

  private isHoverTooltipEnabled(): boolean {
    return !this.selectionBrushActive;
  }

  private updateSelectionBrushState(isActive: boolean): void {
    if (this.selectionBrushActive === isActive) {
      return;
    }

    this.selectionBrushActive = isActive;
    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    if (isActive) {
      this.hideLocalLapTooltip();
      this.safeHideTip(chart);
    }

    const interactionEnabled = this.interactionsEnabled;
    this.chartHost.setOption({
      tooltip: {
        show: this.tooltipVisibleForViewport && this.isHoverTooltipEnabled() && interactionEnabled,
        triggerOn: resolveEChartsTooltipTriggerOn(this.isHoverTooltipEnabled() && interactionEnabled, this.isMobile),
      },
    }, {
      notMerge: false,
      lazyUpdate: true,
      silent: true,
    });
  }

  private emitVisibleZoomRange(): EventChartRange | null {
    const normalizedRange = this.normalizeZoomRange(this.getVisibleXAxisRange());
    this.lastKnownVisibleZoomRange = normalizedRange;
    this.zoomRangeChange.emit(normalizedRange);

    return normalizedRange;
  }

  private finishMouseZoomGesture(): void {
    const gesture = this.mouseZoomGesture;
    this.clearMouseZoomGesture();

    if (gesture?.lastRange !== undefined) {
      this.emitZoomGestureEnd(gesture.initialRange, gesture.lastRange);
    }
  }

  private clearMouseZoomGesture(): void {
    if (this.mouseZoomEndTimer !== null) {
      clearTimeout(this.mouseZoomEndTimer);
      this.mouseZoomEndTimer = null;
    }

    this.mouseZoomGesture = null;
  }

  private emitZoomGestureEnd(previousRange: EventChartRange | null, range: EventChartRange | null): void {
    if (this.destroyed || this.zoomHistoryVersion === null) return;
    const previous = this.normalizeZoomRange(previousRange);
    const current = this.normalizeZoomRange(range);

    if (!this.areRangesEqual(previous, current)) {
      this.zoomGestureEnd.emit({ previousRange: previous, range: current, version: this.zoomHistoryVersion });
    }
  }

  private normalizeZoomRange(range: EventChartRange | null): EventChartRange | null {
    const domain = this.getActiveDomain();
    const clampedRange = range ? clampEventRange(range, domain.start, domain.end) : null;

    if (!clampedRange) {
      return null;
    }

    return clampedRange.start === domain.start && clampedRange.end === domain.end
      ? null
      : clampedRange;
  }

  private captureFullscreenTransitionZoomRange(): void {
    const currentRange = this.lastKnownVisibleZoomRange ?? this.normalizeZoomRange(this.getVisibleXAxisRange());
    this.pendingFullscreenZoomRange = currentRange;
    this.lastKnownVisibleZoomRange = currentRange;

    if (this.areRangesEqual(currentRange, this.normalizeZoomRange(this.sharedZoomRange))) {
      return;
    }

    this.zoomRangeChange.emit(currentRange);
  }

  private getStoredZoomRange(): EventChartRange | null {
    return this.pendingFullscreenZoomRange !== undefined
      ? this.pendingFullscreenZoomRange
      : this.normalizeZoomRange(this.sharedZoomRange);
  }

  private areRangesEqual(left: EventChartRange | null, right: EventChartRange | null): boolean {
    return left?.start === right?.start && left?.end === right?.end;
  }

  private applyStoredZoomRange(): void {
    const chart = this.chartHost.getChart();

    if (!chart || (!this.showZoomBar && !this.zoomSyncVisibleForViewport)) {
      return;
    }

    const normalizedRange = this.getStoredZoomRange();
    const currentRange = this.normalizeZoomRange(this.getVisibleXAxisRange());

    if (this.areRangesEqual(currentRange, normalizedRange)) {
      this.lastKnownVisibleZoomRange = currentRange;

      if (this.pendingFullscreenZoomRange !== undefined) {
        this.pendingFullscreenZoomRange = undefined;
      }

      return;
    }

    const domain = this.getActiveDomain();
    const targetRange = normalizedRange ?? domain;

    this.applyingSharedZoomRange = true;

    try {
      this.lastKnownVisibleZoomRange = normalizedRange;

      const syncZoomAction: ChartAction = {
        type: 'dataZoom',
        startValue: targetRange.start,
        endValue: targetRange.end,
        $from: SHARED_ZOOM_DATAZOOM_SOURCE,
      };

      chart.dispatchAction(syncZoomAction);
    } finally {
      this.applyingSharedZoomRange = false;

      if (this.pendingFullscreenZoomRange !== undefined) {
        this.pendingFullscreenZoomRange = undefined;
      }
    }
  }

  private getSeriesLineData(series: EventChartPanelSeries): ChartLineSeriesOption['data'] {
    if (getEventChartLineGapPolicy(series) === 'recorded-time') {
      return buildEventRecordedLineValues(series) as unknown as ChartLineSeriesOption['data'];
    }

    const packedLineValues = getEventChartSeriesPackedLineValues(series);

    if (packedLineValues) {
      return packedLineValues as unknown as ChartLineSeriesOption['data'];
    }

    return (series.points || []).map((point) => [
      point.x,
      typeof point.y === 'number' && Number.isFinite(point.y) ? point.y : null,
    ]) as ChartLineSeriesOption['data'];
  }

  private requestFrame(callback: () => void): number {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      return window.requestAnimationFrame(callback);
    }

    return globalThis.setTimeout(callback, 16) as unknown as number;
  }

  private cancelPendingFrame(_target: 'axisScale'): void {
    const handle = this.pendingAxisScaleFrame;

    if (handle === null) {
      return;
    }

    if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(handle);
    } else {
      globalThis.clearTimeout(handle);
    }

    this.pendingAxisScaleFrame = null;
  }

  private buildTooltipSurfaceConfig(): EChartsTooltipSurfaceConfig {
    if (this.isFullscreen) {
      return {
        confine: true,
      };
    }

    return resolveEChartsTooltipSurfaceConfig(this.isMobile);
  }

  private isNonPrimaryMouseButtonEvent(event: Event): boolean {
    const eventWithButton = event as Event & { button?: unknown };
    const button = Number(eventWithButton.button);

    return Number.isFinite(button) && button !== 0;
  }

  private shouldPreventDefaultForNonPrimaryMouseButtonEvent(event: Event): boolean {
    const eventWithButton = event as Event & { button?: unknown };

    return Number(eventWithButton.button) !== 2;
  }

  private async copyPanelImageToClipboard(): Promise<void> {
    const panelElement = this.panelRoot?.nativeElement;

    if (!panelElement || this.copyingPanelImage) {
      return;
    }

    this.copyingPanelImage = true;

    try {
      const panelWidth = Math.ceil(panelElement.getBoundingClientRect().width || panelElement.offsetWidth);
      const exportWidth = panelWidth + EVENT_CHART_IMAGE_EXPORT_PADDING_LEFT_PX + EVENT_CHART_IMAGE_EXPORT_PADDING_RIGHT_PX;
      await this.shareService.copyElementImageToClipboard(panelElement, {
        scale: this.isMobile ? 1.5 : 2,
        width: exportWidth,
        embedFonts: true,
        fast: this.isMobile,
        renderTimeoutMs: 15000,
        exportClassName: EVENT_CHART_IMAGE_EXPORT_CLASS,
        backgroundColor: this.darkTheme ? '#121212' : '#ffffff',
      });
      this.snackBar.open('Chart image copied', 'Dismiss', { duration: 2500 });
    } catch (error) {
      this.logger.error('[EventCardChartPanelComponent] Failed to copy chart image', error);
      this.snackBar.open('Could not copy chart image', 'Dismiss', { duration: 3500 });
    } finally {
      this.copyingPanelImage = false;
    }
  }

  private bindTouchGestureController(): void {
    const element = this.chartDiv?.nativeElement;

    if (!element) {
      return;
    }

    // Vertical flings only arbitrate native input and must not schedule an
    // Angular change-detection pass for every passive touchmove.
    this.ngZone.runOutsideAngular(() => this.touchGestureController.bind(element));
  }

  private startHorizontalTouchInteraction(gesture: EChartsHorizontalTouchGesture): void {
    this.touchInteraction = null;

    if (!this.interactionsEnabled) {
      return;
    }

    if (!this.panel && this.showZoomBar) {
      this.startZoomBarTouchInteraction(gesture);

      return;
    }

    if (
      !this.panel
      || (this.cursorBehaviour !== ChartCursorBehaviours.SelectX
        && this.cursorBehaviour !== ChartCursorBehaviours.ZoomX)
    ) {
      return;
    }

    const zoomMode = this.cursorBehaviour === ChartCursorBehaviours.ZoomX;
    const zoomedRange = zoomMode ? this.normalizeZoomRange(this.getVisibleXAxisRange()) : null;

    if (zoomedRange) {
      const chart = this.chartHost.getChart();

      if (!chart) {
        return;
      }

      const pixelStart = Number(chart.convertToPixel({ xAxisIndex: 0 }, zoomedRange.start));
      const pixelEnd = Number(chart.convertToPixel({ xAxisIndex: 0 }, zoomedRange.end));

      if (!Number.isFinite(pixelStart) || !Number.isFinite(pixelEnd) || pixelEnd <= pixelStart) {
        return;
      }

      this.touchInteraction = {
        kind: 'panelPan',
        domain: this.getActiveDomain(),
        initialRange: zoomedRange,
        axisPixelSpan: pixelEnd - pixelStart,
        startClientX: gesture.start.clientX,
        lastRange: zoomedRange,
      };

      return;
    }

    const startValue = this.resolvePanelTouchValue(gesture.start.clientX);

    if (!Number.isFinite(startValue)) {
      return;
    }

    this.touchInteraction = {
      kind: zoomMode ? 'panelZoom' : 'panelSelect',
      startValue,
      lastRange: null,
    };
  }

  private startPinchInteraction(gesture: EChartsPinchGesture): void {
    this.pinchInteraction = null;

    if (
      !this.interactionsEnabled || !this.panel || this.showZoomBar
      || this.cursorBehaviour !== ChartCursorBehaviours.ZoomX
    ) {
      return;
    }

    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    const initialRange = this.getVisibleXAxisRange();
    const pixelStart = Number(chart.convertToPixel({ xAxisIndex: 0 }, initialRange.start));
    const pixelEnd = Number(chart.convertToPixel({ xAxisIndex: 0 }, initialRange.end));

    if (!Number.isFinite(pixelStart) || !Number.isFinite(pixelEnd) || pixelEnd <= pixelStart) {
      return;
    }

    const chartLeft = this.chartDiv.nativeElement.getBoundingClientRect().left;
    this.pinchInteraction = {
      domain: this.getActiveDomain(),
      initialRange,
      axisPixels: { start: chartLeft + pixelStart, end: chartLeft + pixelEnd },
      initial: gesture,
      lastRange: initialRange,
    };
  }

  private updatePinchInteraction(gesture: EChartsPinchGesture): void {
    const interaction = this.pinchInteraction;
    const chart = this.chartHost.getChart();

    if (!interaction || !chart) {
      return;
    }

    const nextRange = resolveEventChartPinchRange(
      interaction.domain,
      interaction.initialRange,
      interaction.axisPixels,
      interaction.initial,
      gesture,
    );

    if (!nextRange || this.areRangesEqual(interaction.lastRange, nextRange)) {
      return;
    }

    interaction.lastRange = nextRange;
    this.lastKnownVisibleZoomRange = this.normalizeZoomRange(nextRange);
    this.applyingSharedZoomRange = true;

    try {
      chart.dispatchAction({
        type: 'dataZoom',
        startValue: nextRange.start,
        endValue: nextRange.end,
        $from: TOUCH_GESTURE_DATAZOOM_SOURCE,
      });
    } finally {
      this.applyingSharedZoomRange = false;
    }

    this.zoomRangeChange.emit(this.lastKnownVisibleZoomRange);
  }

  private finishPinchInteraction(): void {
    const interaction = this.pinchInteraction;
    this.pinchInteraction = null;

    if (interaction) {
      this.emitZoomGestureEnd(interaction.initialRange, interaction.lastRange);
    }
  }

  private updateHorizontalTouchInteraction(gesture: EChartsHorizontalTouchGesture): void {
    const touchInteraction = this.touchInteraction;

    if (!touchInteraction) {
      return;
    }

    if (touchInteraction.kind === 'zoomBar') {
      this.updateZoomBarTouchInteraction(touchInteraction, gesture.current.clientX);

      return;
    }

    if (touchInteraction.kind === 'panelPan') {
      this.updatePanelPanTouchInteraction(touchInteraction, gesture.current.clientX);

      return;
    }

    this.updatePanelTouchInteraction(touchInteraction, gesture.current.clientX);
  }

  private finishHorizontalTouchInteraction(gesture: EChartsHorizontalTouchGesture): void {
    const touchInteraction = this.touchInteraction;

    if (!touchInteraction) {
      return;
    }

    this.updateHorizontalTouchInteraction(gesture);
    this.touchInteraction = null;

    if (touchInteraction.kind === 'zoomBar' || touchInteraction.kind === 'panelPan') {
      this.emitZoomGestureEnd(touchInteraction.initialRange, touchInteraction.lastRange);

      return;
    }

    const nextRange = touchInteraction.lastRange;
    this.updateSelectionBrushState(false);

    if (touchInteraction.kind === 'panelZoom') {
      this.finishBrushZoom(nextRange, null);

      return;
    }

    if (!nextRange) {
      this.clearSelectionOverlay();

      return;
    }

    this.previewRangeChange.emit(nextRange);
    this.selectedRangeChange.emit(nextRange);
  }

  private cancelHorizontalTouchInteraction(): void {
    const touchInteraction = this.touchInteraction;
    this.touchInteraction = null;

    if (!touchInteraction) {
      return;
    }

    if (touchInteraction.kind === 'zoomBar') {
      const chart = this.chartHost.getChart();

      if (!chart || this.areRangesEqual(touchInteraction.lastRange, touchInteraction.initialRange)) {
        return;
      }

      const restoreZoomAction: ChartAction = {
        type: 'dataZoom',
        startValue: touchInteraction.initialRange.start,
        endValue: touchInteraction.initialRange.end,
        $from: TOUCH_GESTURE_DATAZOOM_SOURCE,
      };

      chart.dispatchAction(restoreZoomAction);

      return;
    }

    if (touchInteraction.kind === 'panelPan') {
      // The applied pan stays visible when canceled, including when a second finger starts a pinch.
      this.emitZoomGestureEnd(touchInteraction.initialRange, touchInteraction.lastRange);

      return;
    }

    this.updateSelectionBrushState(false);
    this.clearSelectionOverlay();

    if (touchInteraction.kind === 'panelSelect') {
      this.previewRangeChange.emit(null);
    }
  }

  private updatePanelTouchInteraction(
    touchInteraction: PanelBrushTouchInteraction,
    currentClientX: number,
  ): void {
    const currentValue = this.resolvePanelTouchValue(currentClientX);

    const nextRange = normalizeEventRange({
      start: Math.min(touchInteraction.startValue, currentValue),
      end: Math.max(touchInteraction.startValue, currentValue),
    });

    if (!nextRange || this.areRangesEqual(touchInteraction.lastRange, nextRange)) {
      return;
    }

    touchInteraction.lastRange = nextRange;
    this.updateSelectionBrushState(true);
    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    const brushAction: ChartAction = {
      type: 'brush',
      areas: [this.buildBrushArea(nextRange)],
      $from: TOUCH_GESTURE_BRUSH_SOURCE,
    };

    chart.dispatchAction(brushAction);

    if (touchInteraction.kind !== 'panelSelect' || !ENABLE_LIVE_SELECTION_SYNC) {
      return;
    }

    const currentRange = this.getActiveSelectionRange();

    if (this.areRangesEqual(currentRange, nextRange)) {
      return;
    }

    this.previewRangeChange.emit(nextRange);
  }

  private updatePanelPanTouchInteraction(
    touchInteraction: PanelPanTouchInteraction,
    currentClientX: number,
  ): void {
    const chart = this.chartHost.getChart();

    if (!chart || this.cursorBehaviour !== ChartCursorBehaviours.ZoomX) {
      return;
    }

    const nextRange = resolveEventChartPanRange(
      touchInteraction.domain,
      touchInteraction.initialRange,
      touchInteraction.axisPixelSpan,
      currentClientX - touchInteraction.startClientX,
    );

    if (!nextRange || this.areRangesEqual(touchInteraction.lastRange, nextRange)) {
      return;
    }

    touchInteraction.lastRange = nextRange;
    this.lastKnownVisibleZoomRange = this.normalizeZoomRange(nextRange);
    this.applyingSharedZoomRange = true;

    try {
      chart.dispatchAction({
        type: 'dataZoom',
        startValue: nextRange.start,
        endValue: nextRange.end,
        $from: TOUCH_GESTURE_DATAZOOM_SOURCE,
      });
    } finally {
      this.applyingSharedZoomRange = false;
    }

    this.zoomRangeChange.emit(this.lastKnownVisibleZoomRange);
  }

  private resolvePanelTouchValue(clientX: number): number {
    const chart = this.chartHost.getChart();
    const element = this.chartDiv?.nativeElement;

    if (!chart || !element) {
      return Number.NaN;
    }

    const bounds = element.getBoundingClientRect();
    const offsetX = Math.max(0, Math.min(bounds.width, clientX - bounds.left));
    const convertedValue = chart.convertFromPixel({ xAxisIndex: 0 }, offsetX);

    if (convertedValue == null) {
      return Number.NaN;
    }

    const value = Array.isArray(convertedValue) ? Number(convertedValue[0]) : Number(convertedValue);
    const domain = this.getActiveDomain();

    return Number.isFinite(value)
      ? Math.max(domain.start, Math.min(domain.end, value))
      : Number.NaN;
  }

  private startZoomBarTouchInteraction(gesture: EChartsHorizontalTouchGesture): void {
    const domain = this.getActiveDomain();
    const initialRange = this.getVisibleXAxisRange();
    const startValue = this.resolveZoomBarTouchValue(gesture.start.clientX, domain);

    if (!Number.isFinite(startValue)) {
      return;
    }

    this.touchInteraction = {
      kind: 'zoomBar',
      dragMode: this.resolveZoomBarTouchDragMode(gesture.start.clientX, initialRange, domain),
      domain,
      initialRange,
      startValue,
      lastRange: initialRange,
    };
  }

  private updateZoomBarTouchInteraction(
    touchInteraction: ZoomBarTouchInteraction,
    currentClientX: number,
  ): void {
    const chart = this.chartHost.getChart();

    if (!chart) {
      return;
    }

    const currentValue = this.resolveZoomBarTouchValue(currentClientX, touchInteraction.domain);
    const nextRange = this.resolveZoomBarTouchRange(touchInteraction, currentValue);

    if (this.areRangesEqual(touchInteraction.lastRange, nextRange)) {
      return;
    }

    touchInteraction.lastRange = nextRange;

    const dataZoomAction: ChartAction = {
      type: 'dataZoom',
      startValue: nextRange.start,
      endValue: nextRange.end,
      $from: TOUCH_GESTURE_DATAZOOM_SOURCE,
    };

    chart.dispatchAction(dataZoomAction);
  }

  private resolveZoomBarTouchRange(
    touchInteraction: ZoomBarTouchInteraction,
    currentValue: number,
  ): EventChartRange {
    const { domain, initialRange, dragMode, startValue } = touchInteraction;

    if (dragMode === 'start') {
      return {
        start: Math.max(domain.start, Math.min(initialRange.end, currentValue)),
        end: initialRange.end,
      };
    }

    if (dragMode === 'end') {
      return {
        start: initialRange.start,
        end: Math.min(domain.end, Math.max(initialRange.start, currentValue)),
      };
    }

    const rangeSpan = initialRange.end - initialRange.start;
    const requestedStart = initialRange.start + (currentValue - startValue);
    const nextStart = Math.max(domain.start, Math.min(domain.end - rangeSpan, requestedStart));

    return {
      start: nextStart,
      end: nextStart + rangeSpan,
    };
  }

  private resolveZoomBarTouchDragMode(
    clientX: number,
    range: EventChartRange,
    domain: EventChartRange,
  ): ZoomBarTouchDragMode {
    const bounds = this.getZoomBarTrackBounds();

    if (!bounds) {
      return 'pan';
    }

    const domainSpan = domain.end - domain.start;
    const startHandleX = bounds.left + ((range.start - domain.start) / domainSpan) * bounds.width;
    const endHandleX = bounds.left + ((range.end - domain.start) / domainSpan) * bounds.width;
    const startDistance = Math.abs(clientX - startHandleX);
    const endDistance = Math.abs(clientX - endHandleX);

    if (Math.min(startDistance, endDistance) <= ZOOM_BAR_TOUCH_HANDLE_HIT_RADIUS) {
      return startDistance <= endDistance ? 'start' : 'end';
    }

    if (clientX < startHandleX) {
      return 'start';
    }

    if (clientX > endHandleX) {
      return 'end';
    }

    return 'pan';
  }

  private resolveZoomBarTouchValue(clientX: number, domain: EventChartRange): number {
    const bounds = this.getZoomBarTrackBounds();

    if (!bounds) {
      return Number.NaN;
    }

    const ratio = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));

    return domain.start + ratio * (domain.end - domain.start);
  }

  private getZoomBarTrackBounds(): { left: number; width: number } | null {
    const element = this.chartDiv?.nativeElement;

    if (!element) {
      return null;
    }

    const bounds = element.getBoundingClientRect();
    const width = bounds.width - ZOOM_BAR_SLIDER_LEFT - ZOOM_BAR_SLIDER_RIGHT;

    if (!(width > 0)) {
      return null;
    }

    return {
      left: bounds.left + ZOOM_BAR_SLIDER_LEFT,
      width,
    };
  }
}
