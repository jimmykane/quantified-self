export const ECHARTS_GLOBAL_FONT_FAMILY = "'Barlow Condensed', sans-serif";
export const ECHARTS_TOOLTIP_FONT_FAMILY = "'Inter', sans-serif";
export const ECHARTS_DASHBOARD_CHART_TITLE_FONT_FAMILY = ECHARTS_TOOLTIP_FONT_FAMILY;
export const ECHARTS_DASHBOARD_CHART_TITLE_FONT_SIZE = 15;
export const ECHARTS_DASHBOARD_CHART_TITLE_FONT_WEIGHT = 600;

export interface EChartsOfficialThemeTokens {
  themeName: 'light' | 'dark';
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  axisLineColor: string;
  splitLineColor: string;
  tooltipBackgroundColor: string;
  tooltipBorderColor: string;
  tooltipTextColor: string;
  subtleBorderColor: string;
  emphasisShadowColor: string;
  dataZoomTrackColor: string;
  dataZoomSelectionColor: string;
  dataZoomHandleColor: string;
  dataZoomOverviewLineColor: string;
  dataZoomOverviewFillColor: string;
  brushFillColor: string;
  brushBorderColor: string;
  watermarkColor: string;
  lapLineColor: string;
  trendLineColor: string;
}

const LIGHT_TOKENS: EChartsOfficialThemeTokens = {
  themeName: 'light',
  textPrimary: '#28363e',
  textSecondary: '#53636b',
  textTertiary: '#667782',
  axisLineColor: '#667782',
  splitLineColor: '#e0e5e8',
  tooltipBackgroundColor: '#ffffff',
  tooltipBorderColor: '#aab8c0',
  tooltipTextColor: '#28363e',
  subtleBorderColor: 'rgba(255,255,255,0.45)',
  emphasisShadowColor: 'rgba(0,0,0,0.18)',
  dataZoomTrackColor: 'rgba(224,231,236,0.55)',
  dataZoomSelectionColor: 'rgba(120,173,198,0.22)',
  dataZoomHandleColor: '#197ba6',
  dataZoomOverviewLineColor: 'rgba(25,123,166,0.7)',
  dataZoomOverviewFillColor: 'rgba(120,173,198,0.18)',
  brushFillColor: 'rgba(120,173,198,0.14)',
  brushBorderColor: 'rgba(25,123,166,0.68)',
  watermarkColor: 'rgba(0,0,0,0.16)',
  lapLineColor: 'rgba(0,0,0,0.30)',
  trendLineColor: '#6d6e73',
};

const DARK_TOKENS: EChartsOfficialThemeTokens = {
  themeName: 'dark',
  textPrimary: '#eef1f3',
  textSecondary: '#bac4ca',
  textTertiary: '#a2b0b8',
  axisLineColor: '#85959e',
  splitLineColor: '#343b40',
  tooltipBackgroundColor: '#22282c',
  tooltipBorderColor: '#50616a',
  tooltipTextColor: '#edf1f3',
  subtleBorderColor: 'rgba(91,94,100,0.65)',
  emphasisShadowColor: 'rgba(0,0,0,0.35)',
  dataZoomTrackColor: 'rgba(40,48,53,0.65)',
  dataZoomSelectionColor: 'rgba(82,122,143,0.30)',
  dataZoomHandleColor: '#8ac8e5',
  dataZoomOverviewLineColor: '#8ac8e5',
  dataZoomOverviewFillColor: 'rgba(82,122,143,0.28)',
  brushFillColor: 'rgba(82,122,143,0.18)',
  brushBorderColor: 'rgba(138,200,229,0.72)',
  watermarkColor: 'rgba(255,255,255,0.18)',
  lapLineColor: 'rgba(255,255,255,0.26)',
  trendLineColor: 'rgba(179,180,183,1)',
};

export function buildOfficialEChartsThemeTokens(darkTheme: boolean): EChartsOfficialThemeTokens {
  return darkTheme ? DARK_TOKENS : LIGHT_TOKENS;
}

export function resolveEChartsThemeName(darkTheme: boolean): 'light' | 'dark' {
  return darkTheme ? 'dark' : 'light';
}
