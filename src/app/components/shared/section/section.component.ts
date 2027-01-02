import { booleanAttribute, ChangeDetectionStrategy, Component, input } from '@angular/core';
import { PageHeaderComponent } from '../page-header/page-header.component';

@Component({
  selector: 'app-section',
  standalone: true,
  imports: [PageHeaderComponent],
  templateUrl: './section.component.html',
  styleUrl: './section.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'region',
    '[attr.aria-labelledby]': 'heading() ? headingId() : null',
    '[attr.data-emphasis]': 'emphasis()',
  },
})
export class SectionComponent {
  readonly heading = input.required<string | null>();
  readonly headingId = input.required<string>();
  readonly eyebrow = input<string | null>(null);
  readonly subtitle = input<string | null>(null);
  readonly icon = input<string | null>(null);
  readonly note = input<string | null>(null);
  readonly emphasis = input<'primary' | 'secondary' | 'minimal'>('secondary');
  readonly flush = input(false, { transform: booleanAttribute });
}
