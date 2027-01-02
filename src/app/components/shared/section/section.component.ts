import { booleanAttribute, ChangeDetectionStrategy, Component, ElementRef, afterNextRender, inject, Injector, input } from '@angular/core';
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
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  /** Reveal the updated content without scrolling past a section that already fits. */
  reveal(): void {
    afterNextRender(() => {
      const section = this.element.nativeElement;

      section.focus({ preventScroll: true });
      section.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, { injector: this.injector });
  }

  readonly heading = input.required<string | null>();
  readonly headingId = input.required<string>();
  readonly eyebrow = input<string | null>(null);
  readonly subtitle = input<string | null>(null);
  readonly icon = input<string | null>(null);
  readonly note = input<string | null>(null);
  readonly emphasis = input<'primary' | 'secondary' | 'minimal'>('secondary');
  readonly flush = input(false, { transform: booleanAttribute });
}
