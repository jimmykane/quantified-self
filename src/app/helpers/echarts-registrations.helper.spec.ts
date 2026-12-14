import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { BarChart, PictorialBarChart, CustomChart, PieChart, LineChart, ScatterChart } from 'echarts/charts';
import {
  GraphicComponent, GridComponent, TooltipComponent, LegendComponent, TitleComponent, AxisPointerComponent,
  MarkLineComponent, MarkPointComponent, MarkAreaComponent, VisualMapComponent, ToolboxComponent, DataZoomComponent, BrushComponent,
} from 'echarts/components';
import { CanvasRenderer, SVGRenderer } from 'echarts/renderers';
import { LabelLayout } from 'echarts/features';
import { registerEChartsModules } from './echarts-registrations.helper';
import { registerEChartsSvgRenderer } from './echarts-svg-renderer.helper';

describe('lazy ECharts named registrations', () => {
  it('registers charts, components, the renderer and label layout without a DOM', () => {
    const use = vi.fn();
    expect(typeof document).toBe('undefined');
    registerEChartsModules({ use });
    expect(use).toHaveBeenCalledExactlyOnceWith([
      BarChart, PictorialBarChart, CustomChart, PieChart, LineChart, ScatterChart,
      GraphicComponent, GridComponent, TooltipComponent, LegendComponent, TitleComponent, AxisPointerComponent,
      MarkLineComponent, MarkPointComponent, MarkAreaComponent, VisualMapComponent, ToolboxComponent, DataZoomComponent, BrushComponent,
      CanvasRenderer, LabelLayout,
    ]);
  });
  it('registers only the SVG renderer on the export path', () => {
    const use = vi.fn();
    registerEChartsSvgRenderer({ use });
    expect(use).toHaveBeenCalledExactlyOnceWith(SVGRenderer);
  });
  it('propagates registration errors so the loader can retry instead of caching a partial result', () => {
    const failure = new Error('registration failed');
    const use = vi.fn(() => { throw failure; });
    expect(() => registerEChartsModules({ use })).toThrow(failure);
    expect(use).toHaveBeenCalledOnce();
  });
  it('keeps feature imports statically named behind the shared lazy loader', () => {
    const loader = readFileSync(new URL('../services/echarts-loader.service.ts', import.meta.url), 'utf8');
    const registrations = readFileSync(new URL('./echarts-registrations.helper.ts', import.meta.url), 'utf8');
    expect(loader).toContain("import('../helpers/echarts-registrations.helper')");
    const wholeFeatureNamespace = /\bimport\s*\(\s*['"]echarts\/(?:charts|components|renderers|features)['"]\s*\)/;
    expect(loader).not.toMatch(wholeFeatureNamespace);
    expect(registrations).not.toMatch(wholeFeatureNamespace);
    expect(registrations).not.toMatch(/\bimport\s+\*\s+as\s+\w+\s+from\s+['"]echarts\/(?:charts|components|renderers|features)['"]/);
  });
});
