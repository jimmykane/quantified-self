import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'app-featured-summary',
  standalone: true,
  templateUrl: './featured-summary.component.html',
  styleUrl: './featured-summary.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FeaturedSummaryComponent {
  readonly title = input.required<string | null>();
  readonly metrics = input<readonly { label: string; value: string }[]>([]);
  readonly layout = input<'chart' | 'map'>('chart');
}
