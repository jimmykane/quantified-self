import { DOCUMENT } from '@angular/common';
import { Injectable, NgZone, inject } from '@angular/core';
import type { EChartsCoreOption, EChartsType } from 'echarts/core';
import { deviceChartLineType } from '../helpers/device-chart-appearance.helper';
import { resolveEChartsThemeName } from '../helpers/echarts-theme.helper';
import { EChartsLoaderService } from './echarts-loader.service';

export interface ChartExportLegendItem {
  label: string;
  color: string;
  lineStyle?: Parameters<typeof deviceChartLineType>[0];
  symbol?: 'circle' | 'rect' | 'triangle' | 'diamond' | 'cross' | 'ring';
}

export interface ChartExportSnapshot {
  title: string;
  darkTheme: boolean;
  option: EChartsCoreOption;
  legend?: ChartExportLegendItem[];
  details?: string[];
  selection?: [number, number];
  plotHeight?: number;
}

export const CHART_EXPORT_PLOT_WIDTH = 1152;
export const CHART_EXPORT_PLOT_HEIGHT = 472;
export const CHART_EXPORT_SQUARE_HEIGHT = 660;

const PADDING = 24;
const ROW_HEIGHT = 23;
const WIDTH = CHART_EXPORT_PLOT_WIDTH + PADDING * 2;
const PIXEL_RATIO = 2;
const MAX_PNG_PIXELS = 9_000_000;
const SVG_NS = 'http://www.w3.org/2000/svg';
const FONT_FAMILY = 'Arial, sans-serif';
const SYMBOL_PATHS = {
  circle: 'M 5 0 A 5 5 0 1 1 -5 0 A 5 5 0 1 1 5 0',
  rect: 'M -5 -5 H 5 V 5 H -5 Z',
  triangle: 'M 0 -6 L 6 5 H -6 Z',
  diamond: 'M 0 -6 L 6 0 L 0 6 L -6 0 Z',
  cross: 'M -4 -4 L 4 4 M 4 -4 L -4 4',
  ring: 'M 5 0 A 5 5 0 1 1 -5 0 A 5 5 0 1 1 5 0',
};

interface ExportLabel {
  text: string;
  x: number;
  y: number;
  size: number;
  bold?: boolean;
  swatch?: ChartExportLegendItem;
}

function legendDash(item: ChartExportLegendItem): number[] {
  const pattern = deviceChartLineType(item.lineStyle);
  if (Array.isArray(pattern)) return pattern;
  if (pattern === 'dashed') return [8, 4];
  if (pattern === 'dotted') return [2, 4];
  return [];
}

function textFont(label: ExportLabel): string {
  return `${label.bold ? 'bold ' : ''}${label.size}px ${FONT_FAMILY}`;
}

function wrapExportText(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  if (context.measureText(text).width <= width) return [text];
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && context.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Preserve legend visibility when an interactive ECharts chart is redrawn for export. */
export function applyChartExportLegend(
  option: EChartsCoreOption,
  chart: EChartsType | null,
): EChartsCoreOption {
  const liveLegend = chart?.getOption()?.['legend'];
  const selected = Array.isArray(liveLegend) ? liveLegend[0]?.selected : null;
  const legend = option['legend'];
  if (!selected || !legend || typeof legend !== 'object' || Array.isArray(legend)) return option;
  return { ...option, legend: { ...legend, selected } };
}

@Injectable({ providedIn: 'root' })
export class EventChartExportService {
  private readonly document = inject(DOCUMENT);
  private readonly loader = inject(EChartsLoaderService);
  private readonly zone = inject(NgZone);

  render(snapshot: ChartExportSnapshot, format: 'png' | 'svg'): Promise<Blob> {
    return this.zone.runOutsideAngular(() => this.renderChart(snapshot, format));
  }

  download(blob: Blob, title: string, extension: 'png' | 'svg'): void {
    const url = URL.createObjectURL(blob);
    const link = this.document.createElement('a');
    link.href = url;
    const filename = title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 100);
    link.download = `${filename || 'chart'}.${extension}`;
    try {
      this.document.body.append(link);
      link.click();
    } finally {
      link.remove();
      // Safari may start reading the URL after the click handler returns.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  private async renderChart(snapshot: ChartExportSnapshot, format: 'png' | 'svg'): Promise<Blob> {
    await this.document.fonts?.ready;
    const canvas = this.document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The chart export canvas is unavailable.');

    const plotHeight = snapshot.plotHeight ?? CHART_EXPORT_PLOT_HEIGHT;
    const labels = this.layoutLabels(context, snapshot);
    const plotTop = labels[labels.length - 1].y + PADDING;
    const height = plotTop + plotHeight + PADDING;
    const background = snapshot.darkTheme ? '#121212' : '#ffffff';
    const foreground = snapshot.darkTheme ? '#eeeeee' : '#181c22';

    const svg = format === 'svg';
    if (!svg && WIDTH * height * PIXEL_RATIO ** 2 > MAX_PNG_PIXELS) {
      throw new Error('The chart is too tall for a PNG export.');
    }
    const chart = await this.loader.init(this.document.createElement('div'), resolveEChartsThemeName(snapshot.darkTheme), {
      renderer: svg ? 'svg' : 'canvas',
      ssr: svg,
      width: CHART_EXPORT_PLOT_WIDTH,
      height: plotHeight,
      devicePixelRatio: 1,
    });
    if (!chart) throw new Error('The chart export renderer is unavailable.');

    let plotCanvas: HTMLCanvasElement | undefined;
    try {
      const series = snapshot.option['series'];
      this.loader.setOption(chart, {
        ...snapshot.option,
        animation: false,
        backgroundColor: 'transparent',
        tooltip: { show: false, triggerOn: 'none' },
        axisPointer: { show: false },
        series: Array.isArray(series) ? series.map(entry => ({
          ...entry, animation: false, progressive: 0, universalTransition: false, silent: true,
        })) : series,
      }, { notMerge: true });
      if (snapshot.selection) {
        chart.dispatchAction({
          type: 'brush',
          areas: [{ brushType: 'lineX', coordRange: snapshot.selection, xAxisIndex: 0 }],
        });
      }

      if (svg) {
        return this.makeSvg(chart.renderToSVGString(), labels, plotTop, height, background, foreground);
      }

      plotCanvas = chart.renderToCanvas({ pixelRatio: PIXEL_RATIO });
      canvas.width = WIDTH * PIXEL_RATIO;
      canvas.height = height * PIXEL_RATIO;
      context.scale(PIXEL_RATIO, PIXEL_RATIO);
      context.fillStyle = background;
      context.fillRect(0, 0, WIDTH, height);
      context.drawImage(plotCanvas, PADDING, plotTop, CHART_EXPORT_PLOT_WIDTH, plotHeight);
      this.paintLabels(context, labels, foreground);
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The PNG could not be encoded.')), 'image/png');
      });
    } finally {
      this.loader.dispose(chart);
      if (plotCanvas) plotCanvas.width = 0;
      canvas.width = 0;
    }
  }

  private layoutLabels(context: CanvasRenderingContext2D, snapshot: ChartExportSnapshot): ExportLabel[] {
    const title = { text: snapshot.title, x: PADDING, y: PADDING + 18, size: 23, bold: true };
    const labels: ExportLabel[] = [title];
    let x = PADDING;
    let y = title.y + ROW_HEIGHT;
    context.font = '15px ' + FONT_FAMILY;
    for (const item of snapshot.legend ?? []) {
      const lines = wrapExportText(context, item.label, CHART_EXPORT_PLOT_WIDTH - 34);
      const width = Math.min(CHART_EXPORT_PLOT_WIDTH, 50 + context.measureText(item.label).width);
      if (x + width > WIDTH - PADDING && x > PADDING) {
        x = PADDING;
        y += ROW_HEIGHT;
      }
      for (const [index, text] of lines.entries()) {
        labels.push({ text, x: x + 34, y, size: 15, swatch: index === 0 ? item : undefined });
        if (index < lines.length - 1) y += ROW_HEIGHT;
      }
      x += width;
    }

    if (x > PADDING) y += ROW_HEIGHT;
    for (const detail of snapshot.details ?? []) {
      for (const text of wrapExportText(context, detail, CHART_EXPORT_PLOT_WIDTH)) {
        labels.push({ text, x: PADDING, y, size: 15 });
        y += ROW_HEIGHT;
      }
    }
    return labels;
  }

  private paintLabels(context: CanvasRenderingContext2D, labels: ExportLabel[], foreground: string): void {
    context.fillStyle = foreground;
    for (const label of labels) {
      context.font = textFont(label);
      context.fillText(label.text, label.x, label.y);
      if (!label.swatch) continue;
      const symbol = label.swatch.symbol;
      if (symbol) {
        context.save();
        context.translate(label.x - 21, label.y - 5);
        const path = new Path2D(SYMBOL_PATHS[symbol]);
        if (symbol === 'cross' || symbol === 'ring') {
          context.strokeStyle = label.swatch.color;
          context.lineWidth = 2;
          context.setLineDash([]);
          context.stroke(path);
        } else {
          context.fillStyle = label.swatch.color;
          context.fill(path);
        }
        context.restore();
        continue;
      }

      context.beginPath();
      context.strokeStyle = label.swatch.color;
      context.lineWidth = 3;
      context.setLineDash(legendDash(label.swatch));
      context.moveTo(label.x - 34, label.y - 5);
      context.lineTo(label.x - 8, label.y - 5);
      context.stroke();
    }
  }

  private makeSvg(
    plotMarkup: string,
    labels: ExportLabel[],
    plotTop: number,
    height: number,
    background: string,
    foreground: string,
  ): Blob {
    const svg = this.document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${WIDTH} ${height}`);
    svg.setAttribute('width', String(WIDTH));
    svg.setAttribute('height', String(height));
    const surface = this.document.createElementNS(SVG_NS, 'rect');
    surface.setAttribute('width', '100%');
    surface.setAttribute('height', '100%');
    surface.setAttribute('fill', background);
    svg.append(surface);

    for (const label of labels) {
      const text = this.document.createElementNS(SVG_NS, 'text');
      text.setAttribute('x', String(label.x));
      text.setAttribute('y', String(label.y));
      text.setAttribute('fill', foreground);
      text.setAttribute('font-family', FONT_FAMILY);
      text.setAttribute('font-size', String(label.size));
      if (label.bold) text.setAttribute('font-weight', 'bold');
      text.textContent = label.text;
      svg.append(text);
      if (!label.swatch) continue;
      const symbol = label.swatch.symbol;
      if (symbol) {
        const path = this.document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', SYMBOL_PATHS[symbol]);
        path.setAttribute('transform', `translate(${label.x - 21} ${label.y - 5})`);
        if (symbol === 'cross' || symbol === 'ring') {
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke', label.swatch.color);
          path.setAttribute('stroke-width', '2');
        } else {
          path.setAttribute('fill', label.swatch.color);
        }
        svg.append(path);
        continue;
      }

      const line = this.document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', String(label.x - 34));
      line.setAttribute('x2', String(label.x - 8));
      line.setAttribute('y1', String(label.y - 5));
      line.setAttribute('y2', String(label.y - 5));
      line.setAttribute('stroke', label.swatch.color);
      line.setAttribute('stroke-width', '3');
      const dash = legendDash(label.swatch);
      if (dash.length) line.setAttribute('stroke-dasharray', dash.join(' '));
      svg.append(line);
    }

    const plot = new DOMParser().parseFromString(plotMarkup, 'image/svg+xml').documentElement;
    if (plot.localName !== 'svg') throw new Error('The SVG chart could not be encoded.');
    plot.setAttribute('x', String(PADDING));
    plot.setAttribute('y', String(plotTop));
    svg.append(this.document.importNode(plot, true));
    return new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
  }
}
