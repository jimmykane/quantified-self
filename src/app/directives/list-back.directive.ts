import { Directive, inject, input } from '@angular/core';
import { ShellNavigationEffectsService } from '../services/shell-navigation-effects.service';

/** Preserve native link behaviour for new tabs and modified clicks. */
@Directive({
  selector: 'a[appListBack]',
  standalone: true,
  host: { '[attr.href]': 'appListBack()', '(click)': 'follow($event)' },
})
export class ListBackDirective {
  readonly appListBack = input.required<'/routes' | '/activities' | '/training/plans'>();
  private readonly navigation = inject(ShellNavigationEffectsService);

  follow(event: MouseEvent): void {
    if (event.defaultPrevented || event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    this.navigation.returnToList(this.appListBack());
  }
}
