import { Directive, effect, inject, input, output } from '@angular/core';
import { BackLayers } from '../services/android-back';

@Directive({ selector: '[appBackDismiss]', standalone: true })
export class BackDismissDirective {
  private readonly layers = inject(BackLayers);
  readonly appBackActive = input(true);
  readonly appBackDismiss = output<void>();

  constructor() {
    effect(onCleanup => {
      if (this.appBackActive()) onCleanup(this.layers.register(() => this.appBackDismiss.emit()));
    });
  }
}
