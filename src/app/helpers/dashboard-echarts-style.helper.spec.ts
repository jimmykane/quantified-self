import { describe, expect, it } from 'vitest';
import {
  buildDashboardEChartsStyleTokens,
  buildDashboardEChartsTooltipChrome,
  buildDashboardEChartsTooltipTextStyle,
  renderDashboardEChartsTooltipCard,
} from './dashboard-echarts-style.helper';

describe('buildDashboardEChartsStyleTokens', () => {
  it('should return compact layout values for narrow charts', () => {
    const tokens = buildDashboardEChartsStyleTokens(false, 420);

    expect(tokens.isCompactLayout).toBe(true);
    expect(tokens.axisFontSize).toBe(11);
    expect(tokens.tooltipTypography).toEqual({
      bodyFontSize: 12,
      labelFontSize: 11,
      valueFontSize: 13,
      titleFontSize: 12,
      dateFontSize: 12,
      textLineHeight: 1.2,
      valueLineHeight: 1.15,
      metricGapPx: 6,
      metricValueGapPx: 18,
      cardPadding: '10px 12px 9px',
      maxWidthPx: 240,
    });
    expect(tokens.textColor).toBe('#28363e');
    expect(tokens.axisColor).toBe('#667782');
    expect(tokens.gridColor).toBe('#e0e5e8');
    expect(tokens.tooltipTextColor).toBe('#28363e');
    expect(tokens.errorColor).toBe('#ba1a1a');
  });

  it('should return dark values for dark app themes', () => {
    const tokens = buildDashboardEChartsStyleTokens(true, 900);

    expect(tokens.darkTheme).toBe(true);
    expect(tokens.isCompactLayout).toBe(false);
    expect(tokens.axisFontSize).toBe(12);
    expect(tokens.tooltipTypography.bodyFontSize).toBe(13);
    expect(tokens.tooltipTypography.labelFontSize).toBe(12);
    expect(tokens.tooltipTypography.valueFontSize).toBe(14);
    expect(tokens.tooltipTypography.titleFontSize).toBe(13);
    expect(tokens.tooltipTypography.cardPadding).toBe('11px 13px 10px');
    expect(tokens.tooltipTypography.maxWidthPx).toBe(260);
    expect(tokens.textColor).toBe('#eef1f3');
    expect(tokens.tooltipBackgroundColor).toBe('#22282c');
    expect(tokens.tooltipBorderColor).toBe('#50616a');
    expect(tokens.gridColor).toBe('#343b40');
    expect(tokens.tooltipTextColor).toBe('#edf1f3');
    expect(tokens.errorColor).toBe('#ffb4ab');
  });

  it('should build the shared tooltip text style from tooltip typography tokens', () => {
    const tokens = buildDashboardEChartsStyleTokens(false, 900);

    expect(buildDashboardEChartsTooltipTextStyle(tokens)).toEqual({
      color: tokens.tooltipTextColor,
      fontFamily: "'Inter', sans-serif",
      fontSize: tokens.tooltipTypography.bodyFontSize,
    });
  });

  it('should build shared tooltip chrome without extra outer padding', () => {
    const tokens = buildDashboardEChartsStyleTokens(true, 900);

    expect(buildDashboardEChartsTooltipChrome(tokens)).toEqual({
      backgroundColor: tokens.tooltipBackgroundColor,
      borderColor: tokens.tooltipBorderColor,
      borderWidth: 1,
      padding: 0,
      textStyle: buildDashboardEChartsTooltipTextStyle(tokens),
    });
  });

  it('should render shared tooltip card typography for custom formatter html', () => {
    const tokens = buildDashboardEChartsStyleTokens(false, 900);

    const html = renderDashboardEChartsTooltipCard(tokens, {
      title: 'Freshness Forecast',
      subtitle: 'May 7, 2026 · Forecast',
      rows: [
        { label: 'TSS', value: '103' },
        { label: 'Fitness (CTL)', value: '47', markerColor: '#42a5f5' },
      ],
      notes: ['Assumes zero load.'],
    });

    expect(html).toContain('qs-dashboard-echarts-tooltip-card');
    expect(html).toContain('font-size:14px');
    expect(html).toContain('font-size:13px');
    expect(html).toContain('font-size:12px');
    expect(html).toContain('aria-label="TSS: 103"');
    expect(html).toContain('aria-label="Fitness (CTL): 47"');
    expect(html).not.toContain('<strong>');
  });

  it('separates and escapes wrapping row details while keeping the complete accessible label', () => {
    const html = renderDashboardEChartsTooltipCard(buildDashboardEChartsStyleTokens(false, 320), {
      rows: [{ label: 'Pro <monthly>', value: '50%', detail: '1 of 2 eligible Pro accounts <script>', markerColor: '#42a5f5' }],
    });

    const container = document.createElement('div');
    container.innerHTML = html;
    expect(html).toContain('width:min(240px, calc(100vw - 32px))');
    const row = container.querySelector('[aria-label]')!;
    expect(row.getAttribute('aria-label')).toBe('Pro <monthly>: 50% · 1 of 2 eligible Pro accounts <script>');
    expect(row.children).toHaveLength(2);
    expect(row.children[0].textContent).toBe('Pro <monthly>:50%');
    const detail = row.children[1] as HTMLElement;
    expect(detail.textContent).toBe('1 of 2 eligible Pro accounts <script>');
    expect(detail.style.whiteSpace).toBe('normal');
    expect(detail.style.overflowWrap).toBe('anywhere');
    expect(container.querySelector('script')).toBeNull();
  });

  it('should render an explicitly bounded two-column metric layout', () => {
    const tokens = buildDashboardEChartsStyleTokens(false, 390);

    const html = renderDashboardEChartsTooltipCard(tokens, {
      title: 'Sleep',
      rows: [
        { label: 'Deep', value: '1h 30m' },
        { label: 'HRV', value: '62 ms' },
      ],
      rowColumnCount: 2,
      maxWidthPx: 340,
      stackHeader: true,
    });

    expect(html).toContain('width:min(340px, calc(100vw - 32px))');
    expect(html).toContain('box-sizing:border-box');
    expect(html).toContain('flex-direction:column');
    expect(html).toContain('overflow-wrap:anywhere');
    expect(html).toContain('grid-template-columns:repeat(2,minmax(0,1fr))');
    expect(html).toContain('max-width:min(340px, calc(100vw - 32px))');
    expect(html).toContain('Deep');
    expect(html).toContain('1h 30m');
    expect(html).toContain('HRV');
    expect(html).toContain('62 ms');
  });

  it('allows long labels and values to wrap within a bounded card without hiding their content', () => {
    const label = 'Mountain Biking with a long activity label';
    const value = '12d 23h 59m 59s (100.0%), 100 activities';
    const container = document.createElement('div');
    container.innerHTML = renderDashboardEChartsTooltipCard(buildDashboardEChartsStyleTokens(false, 320), {
      rows: [{ label, value, markerColor: '#42a5f5' }],
    });
    const row = container.querySelector('[aria-label]')!;
    const line = row.firstElementChild as HTMLElement;
    const labelElement = line.firstElementChild!.lastElementChild as HTMLElement;
    const valueElement = line.lastElementChild as HTMLElement;

    expect(row.getAttribute('aria-label')).toBe(`${label}: ${value}`);
    expect(line.style.flexWrap).toBe('wrap');

    for (const element of [labelElement, valueElement]) {
      expect(element.style.whiteSpace).toBe('normal');
      expect(element.style.overflowWrap).toBe('anywhere');
    }

    expect(valueElement.style.maxWidth).toBe('100%');
    expect(valueElement.style.marginInlineStart).toBe('auto');
  });
});
