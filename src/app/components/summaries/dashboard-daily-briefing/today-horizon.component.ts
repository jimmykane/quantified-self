import { DOCUMENT } from '@angular/common';
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import type { DashboardTodayBackground } from '../../../models/app-user.interface';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, fromEvent, interval, startWith, switchMap } from 'rxjs';
import { todayHorizonAt } from '../../../helpers/dashboard-today-daylight.helper';
import { DEFAULT_TODAY_BACKGROUND } from '../../../helpers/dashboard-today-settings.helper';
import { MoonPhaseComponent } from '../../shared/moon-phase/moon-phase.component';

function currentSky() {
  // Resolve on each visible tick so travel doesn't require a dashboard reload.
  let timeZone: string;

  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    timeZone = '';
  }

  return todayHorizonAt(new Date(), timeZone);
}

@Component({
  selector: 'app-today-horizon',
  imports: [MoonPhaseComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './today-horizon.component.html',
  styleUrl: './today-horizon.component.scss',
  host: {
    'aria-hidden': 'true',
    '[class.ridgeline]': 'background() === "ridgeline"',
    '[class.contours]': 'background() === "contours"',
    '[class.preview]': 'preview()',
    '[style.--dusk]': 'sky().dusk + "%"',
    '[style.--shade]': 'sky().shade + "%"',
    '[style.--dimming]': 'sky().dimming + "%"',
    '[style.--sun-x]': 'orbit().sunX + "%"',
  },
})
export class TodayHorizonComponent {
  readonly background = input<DashboardTodayBackground, DashboardTodayBackground | undefined>(
    DEFAULT_TODAY_BACKGROUND, { transform: value => value ?? DEFAULT_TODAY_BACKGROUND }
  );
  readonly preview = input(false);
  readonly offsets = Array.from({ length: 19 }, (_, i) => i * 6);
  readonly sky = signal(currentSky());
  readonly orbit = computed(() => this.background() === 'ridgeline' ? this.sky().ridgeline : this.sky());

  constructor() {
    const document = inject(DOCUMENT);
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      if (this.preview()) return;
      fromEvent(document, 'visibilitychange').pipe(
        startWith(null),
        switchMap(() => document.visibilityState === 'hidden' ? EMPTY : interval(60_000).pipe(startWith(0))),
        takeUntilDestroyed(destroy),
      ).subscribe(() => this.sky.set(currentSky()));
    });
  }
}
