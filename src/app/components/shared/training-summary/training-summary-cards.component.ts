import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { segmentTrainingMetricText } from '../../../helpers/training-metric-text.helper';
import { MetricIndicatorComponent } from '../metric-indicator/metric-indicator.component';
import { NgTemplateOutlet } from '@angular/common';
import { FeaturedSummaryComponent } from '../featured-summary/featured-summary.component';
import { MetricHistoryChartComponent } from '../metric-history-chart/metric-history-chart.component';
import { CompactSelectComponent } from '../compact-select/compact-select.component';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppColors } from '../../../services/color/app.colors';
import type { MetricHistory } from '../../../helpers/metric-history-chart.helper';
import type { TrainingSummaryCard, TrainingSummaryMetric } from './training-summary.models';

@Component({
  selector: 'app-training-summary-cards',
  standalone: true,
  imports: [MetricIndicatorComponent, FeaturedSummaryComponent, MetricHistoryChartComponent, CompactSelectComponent, NgTemplateOutlet],
  templateUrl: './training-summary-cards.component.html',
  styleUrl: './training-summary-cards.component.scss',
  host: { '[class.training-summary-cards--preview]': "mode() === 'preview'" },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrainingSummaryCardsComponent {
  readonly cards = input<readonly TrainingSummaryCard[]>([]);
  readonly mode = input<'workspace' | 'preview'>('workspace');
  readonly ariaLabel = input('Current Training overview');
  /** Optional presentation context; never changes the state or comparison metrics. */
  readonly stateCaptionOverride = input<string | null>(null);

  readonly loadMetrics = input<readonly TrainingSummaryMetric[] | null>(null);
  readonly darkTheme = input(false);
  private readonly haptics = inject(AppHapticsService);
  readonly weeks = signal('4');
  readonly ranges = [{ value: '4', label: '4 weeks' }, { value: '8', label: '8 weeks' }];
  readonly state = computed(() => this.loadMetrics() ? this.cards().find(card => card.kind === 'state') : null);
  readonly metrics = computed(() => [
    { id: 'ctl', label: 'Fitness', unit: ' CTL' },
    { id: 'atl', label: 'Fatigue', unit: ' ATL' },
    { id: 'now', label: 'Form', unit: '' },
  ].flatMap(({ id, label, unit }) => {
    const value = this.loadMetrics()?.find(item => item.id === id)?.valueText;

    return value && value !== '--' ? [{ label, value: value + unit }] : [];
  }));
  readonly history = computed<MetricHistory | null>(() => {
    const metrics = this.loadMetrics();
    const fitness = metrics?.find(item => item.id === 'ctl')?.history?.points ?? [];
    const fatigue = metrics?.find(item => item.id === 'atl')?.history?.points ?? [];
    const latest = Math.max(...fitness.concat(fatigue).map(point => point.time));

    if (!Number.isFinite(latest)) return null;

    const points = (source: MetricHistory['points']) => Array.from({ length: Number(this.weeks()) }, (_, index) => {
      const time = latest - (Number(this.weeks()) - index - 1) * 7 * 86400000;

      return source.find(point => point.time === time) ?? { time, value: null, valueText: '--' };
    });

    const ctl = points(fitness);
    const atl = points(fatigue);

    if (![ctl, atl].some(series => series.filter(point => Number.isFinite(point.value)).length >= 2)) return null;

    return { caption: this.weeks() + '-week history', points: ctl,
      featured: { kind: 'comparison', label: 'Fatigue', color: AppColors.StrongOrange, points: atl } };
  });

  changeWeeks(weeks: string): void {
    if (weeks === this.weeks() || !this.ranges.some(range => range.value === weeks)) return;
    this.weeks.set(weeks);
    this.haptics.selection();
  }

  protected readonly presentedCards = computed(() => this.cards().filter(card => card !== this.state()).map(card => ({
    ...card,
    captionText: card.kind === 'state' ? (this.stateCaptionOverride() ?? card.captionText) : card.captionText,
    valueSegments: segmentTrainingMetricText(card.valueText),
  })));
}
