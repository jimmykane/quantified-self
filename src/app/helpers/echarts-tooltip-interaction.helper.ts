import { AppBreakpoints } from '../constants/breakpoints';
import { getOrCreateEChartsTooltipHost } from './echarts-tooltip-host.helper';
import { buildViewportHostedTooltipPosition, getViewportConstrainedTooltipPosition } from './echarts-tooltip-position.helper';

export type EChartsTooltipTriggerOn = 'none' | 'click' | 'mousemove|click';

export type EChartsAxisPointerHapticFeedback = 'always' | 'afterFirstInteraction' | 'off';

export type EChartsClickHapticFeedback = boolean | 'always' | 'afterFirstInteraction' | 'off';

export interface EChartsTooltipSurfaceConfig {
  appendTo?: typeof getOrCreateEChartsTooltipHost;
  confine: boolean;
  position?: typeof getViewportConstrainedTooltipPosition;
}

export interface EChartsMobileTapFeedbackOptions {
  legendScrollFeedback?: boolean;
  axisPointerFeedback?: EChartsAxisPointerHapticFeedback;
  clickFeedback?: EChartsClickHapticFeedback;
  surfaceClickFeedback?: boolean;
  surfaceDragFeedback?: boolean;
  surfaceDragThresholdPx?: number;
  surfaceDragBucketPx?: number;
}

export const DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS: EChartsMobileTapFeedbackOptions = {
  axisPointerFeedback: 'afterFirstInteraction',
  clickFeedback: 'afterFirstInteraction',
  surfaceClickFeedback: false,
  surfaceDragFeedback: true,
};

export function isEChartsMobileTooltipViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }

  return window.matchMedia(AppBreakpoints.XSmall).matches;
}

export function resolveEChartsTooltipTriggerOn(
  enabled = true,
  isMobileViewport = isEChartsMobileTooltipViewport()
): EChartsTooltipTriggerOn {
  if (!enabled) {
    return 'none';
  }

  return isMobileViewport ? 'click' : 'mousemove|click';
}

export function resolveEChartsTooltipSurfaceConfig(
  isMobileViewport = isEChartsMobileTooltipViewport()
): EChartsTooltipSurfaceConfig {
  if (isMobileViewport) {
    return {
      confine: true,
    };
  }

  return {
    appendTo: getOrCreateEChartsTooltipHost,
    confine: false,
    position: getViewportConstrainedTooltipPosition,
  };
}

/** Compact plots cannot contain a readable tooltip, including on phones. */
export function resolveEChartsMiniChartTooltipSurfaceConfig(chartContainer: HTMLElement): EChartsTooltipSurfaceConfig {
  return { ...resolveEChartsTooltipSurfaceConfig(false), position: buildViewportHostedTooltipPosition(chartContainer) };
}
