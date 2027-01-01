import { DOCUMENT } from '@angular/common';
import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, inject, input, signal } from '@angular/core';
import type { DashboardTodayBackground } from '../../../models/app-user.interface';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, fromEvent, interval, startWith, switchMap } from 'rxjs';

// An illustrative local day, independent of location, daylight data and dashboard refreshes.
function horizonAt(now: Date) {
  const hour = now.getHours() + now.getMinutes() / 60;
  const phase = ((hour + 6) % 12) / 12;
  const edge = Math.min(hour - 6, 18 - hour);
  // Keep the arc clear of the greeting and let the sun rise from behind the main ridge.
  const x = 62 + 31 * phase;
  const y = 38 + (1 - 2 * phase) ** 2 * (55 + 22 * phase);

  return {
    moon: hour < 6 || hour >= 18,
    x,
    y: 100 * y / 168,
    dusk: Math.max(0, 1 - Math.abs(edge) / 3) * 100,
    night: Math.min(1, Math.max(0, (0.5 - edge) / 1.75)) * 100,
    reflection: Math.min(1, Math.max(0, (x - 67) / 10)),
  };
}

@Component({
  selector: 'app-today-horizon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './today-horizon.component.html',
  styleUrl: './today-horizon.component.scss',
  host: {
    'aria-hidden': 'true',
    '[class.contours]': 'background() === "contours"',
    '[class.preview]': 'preview()',
    '[style.--dusk]': 'sky().dusk + "%"',
    '[style.--night]': 'sky().night + "%"',
  },
})
export class TodayHorizonComponent {
  readonly background = input<DashboardTodayBackground>('ridges');
  readonly preview = input(false);
  readonly offsets = Array.from({ length: 19 }, (_, i) => i * 6);
  readonly sky = signal(horizonAt(new Date()));

  constructor() {
    const document = inject(DOCUMENT);
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      if (this.preview()) return;
      fromEvent(document, 'visibilitychange').pipe(
        startWith(null),
        switchMap(() => document.visibilityState === 'hidden' ? EMPTY : interval(60_000).pipe(startWith(0))),
        takeUntilDestroyed(destroy),
      ).subscribe(() => this.sky.set(horizonAt(new Date())));
    });
  }
}
