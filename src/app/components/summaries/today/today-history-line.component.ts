import { afterRenderEffect, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, input } from '@angular/core';
import type { DashboardTodayHistoryBar } from '../../../helpers/dashboard-today-visuals.helper';
import { EChartsHostController } from '../../../helpers/echarts-host-controller';
import { resolveEChartsThemeName } from '../../../helpers/echarts-theme.helper';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';

/** A display-only trend. The parent supplies the existing normalized history and the accessible label. */
@Component({
  selector: 'app-today-history-line',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
  host: { role: 'img' },
})
export class TodayHistoryLineComponent {
  readonly points = input.required<readonly DashboardTodayHistoryBar[]>();
  readonly darkTheme = input(false);

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

    const host = new EChartsHostController({
      eChartsLoader: inject(EChartsLoaderService),
      logger: inject(LoggerService),
      logPrefix: '[TodayHistoryLine]',
      enableMobileTapFeedback: false,
      deferUntilNearViewport: true,
    });

    inject(DestroyRef).onDestroy(() => host.dispose());
    afterRenderEffect(() => {
      const points = this.points();
      const color = getComputedStyle(element).color;
      void host.init(element, resolveEChartsThemeName(this.darkTheme())).then(chart => {
        if (!chart || points !== this.points()) return;
        host.setOption({
          animation: false,
          backgroundColor: 'transparent',
          grid: { top: 6, right: 6, bottom: 6, left: 6 },
          xAxis: { type: 'category', show: false, boundaryGap: false },
          yAxis: { type: 'value', show: false, scale: true },
          series: [{
            type: 'line', silent: true, symbol: 'circle', showAllSymbol: true,
            itemStyle: { color }, lineStyle: { color, width: 2 },
            data: points.map(point => ({ value: point.heightPercent, symbolSize: point.current ? 9 : 5 })),
          }],
        }, { notMerge: true });
      });
    });
  }
}
