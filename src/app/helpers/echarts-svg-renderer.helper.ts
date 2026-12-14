import { SVGRenderer } from 'echarts/renderers';

export function registerEChartsSvgRenderer(core: Pick<typeof import('echarts/core'), 'use'>): void {
  core.use(SVGRenderer);
}
