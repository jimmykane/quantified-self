import {
  isDashboardPerformanceChartType,
  isDashboardActivityCalendarChartType,
  isDashboardEfficiencyTrendChartType,
  isDashboardFormChartType,
  isDashboardIntensityDistributionChartType,
  isDashboardPowerCurveChartType,
} from './dashboard-special-chart-types';
import type {
  AppDashboardChartTileDisplaySettingsInterface,
  AppDashboardDerivedChartRange,
  AppDashboardFormTimelineWindow,
  AppDashboardPowerCurveCompareMode,
} from '../models/app-user.interface';
import {
  DASHBOARD_DERIVED_CHART_DEFAULT_RANGE,
  normalizeDashboardDerivedChartRange,
} from './dashboard-derived-chart-range.helper';

import {
  DASHBOARD_POWER_CURVE_DEFAULT_COMPARE_MODE,
  normalizeDashboardPowerCurveCompareMode,
} from './dashboard-power-curve.helper';

export function normalizeDashboardPerformanceContext(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    ? value.trim() : undefined;
}

export const DASHBOARD_FORM_TIMELINE_DEFAULT_WINDOW: AppDashboardFormTimelineWindow = 'w';

const DASHBOARD_FORM_TIMELINE_WINDOWS = new Set<AppDashboardFormTimelineWindow>(['w', 'm', 'y']);

interface NormalizeDashboardChartTileDisplaySettingsOptions {
  includeCalendarView?: boolean;
  includePerformanceContext?: boolean;
  includeDerivedChartRange?: boolean;
  includeFormTimelineWindow?: boolean;
  includePowerCurveCompareMode?: boolean;
  includeDefaults?: boolean;
}

function hasOwn(value: object, key: keyof AppDashboardChartTileDisplaySettingsInterface): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function normalizeDashboardFormTimelineWindow(value: unknown): AppDashboardFormTimelineWindow {
  const stringValue = `${value || ''}`;

  return DASHBOARD_FORM_TIMELINE_WINDOWS.has(stringValue as AppDashboardFormTimelineWindow)
    ? stringValue as AppDashboardFormTimelineWindow
    : DASHBOARD_FORM_TIMELINE_DEFAULT_WINDOW;
}

export function normalizeDashboardChartTileDisplaySettings(
  value: unknown,
  options: NormalizeDashboardChartTileDisplaySettingsOptions = {},
): AppDashboardChartTileDisplaySettingsInterface | undefined {
  const source = value && typeof value === 'object'
    ? value as Partial<AppDashboardChartTileDisplaySettingsInterface>
    : {};

  const normalized: AppDashboardChartTileDisplaySettingsInterface = {};

  if (options.includeCalendarView === true && (hasOwn(source, 'calendarView') || options.includeDefaults === true)) {
    normalized.calendarView = source.calendarView === '30d' ? '30d' : 'month';
  }

  const shouldNormalizeDerivedRange = options.includeDerivedChartRange !== false
    && (hasOwn(source, 'derivedChartRange') || options.includeDefaults === true);

  const shouldNormalizeFormWindow = options.includeFormTimelineWindow !== false
    && (hasOwn(source, 'formTimelineWindow') || options.includeDefaults === true);

  const shouldNormalizePowerCurveCompareMode = options.includePowerCurveCompareMode !== false
    && (hasOwn(source, 'powerCurveCompareMode') || options.includeDefaults === true);

  if (shouldNormalizeDerivedRange) {
    normalized.derivedChartRange = normalizeDashboardDerivedChartRange(
      source.derivedChartRange || (options.includeDefaults ? DASHBOARD_DERIVED_CHART_DEFAULT_RANGE : undefined),
    ) as AppDashboardDerivedChartRange;
  }

  if (shouldNormalizeFormWindow) {
    normalized.formTimelineWindow = normalizeDashboardFormTimelineWindow(
      source.formTimelineWindow || (options.includeDefaults ? DASHBOARD_FORM_TIMELINE_DEFAULT_WINDOW : undefined),
    );
  }

  if (shouldNormalizePowerCurveCompareMode) {
    normalized.powerCurveCompareMode = normalizeDashboardPowerCurveCompareMode(
      source.powerCurveCompareMode || (options.includeDefaults ? DASHBOARD_POWER_CURVE_DEFAULT_COMPARE_MODE : undefined),
    ) as AppDashboardPowerCurveCompareMode;
  }

  if (options.includePerformanceContext) {
    const context = normalizeDashboardPerformanceContext(source.performanceContext);

    if (context) normalized.performanceContext = context;
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export function normalizeDashboardChartTileDisplaySettingsForChartType(
  chartType: unknown,
  value: unknown,
  includeDefaults = true,
): AppDashboardChartTileDisplaySettingsInterface | undefined {
  return normalizeDashboardChartTileDisplaySettings(value, {
    includeCalendarView: isDashboardActivityCalendarChartType(chartType),
    includePerformanceContext: isDashboardPerformanceChartType(chartType),
    includeDerivedChartRange: isDashboardIntensityDistributionChartType(chartType)
      || isDashboardEfficiencyTrendChartType(chartType),
    includeFormTimelineWindow: isDashboardFormChartType(chartType),
    includePowerCurveCompareMode: isDashboardPowerCurveChartType(chartType),
    includeDefaults,
  });
}

export function getDefaultDashboardChartTileDisplaySettingsForChartType(
  chartType: unknown,
): AppDashboardChartTileDisplaySettingsInterface | undefined {
  // New tiles use a shorter overview; normalization retains the legacy 1-year fallback.
  return normalizeDashboardChartTileDisplaySettingsForChartType(chartType, {
    derivedChartRange: '12w',
  }, true);
}

export function cloneDashboardChartTileDisplaySettingsForChartType(
  chartType: unknown,
  value: unknown,
): AppDashboardChartTileDisplaySettingsInterface | undefined {
  return normalizeDashboardChartTileDisplaySettingsForChartType(chartType, value, false);
}
