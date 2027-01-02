import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { MoonPhase } from '../../../helpers/moon-phase.helper';

@Component({
  selector: 'app-moon-phase',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './moon-phase.component.html',
  styleUrl: './moon-phase.component.scss',
})
export class MoonPhaseComponent {
  readonly phase = input.required<MoonPhase>();

  readonly litFace = computed(() => {
    const { illumination } = this.phase();
    // The day/night boundary projects to a half ellipse. It flattens into a
    // line at quarter phase, then curves the other way as the disc fills.
    const radius = 26 * (1 - 2 * illumination);

    return `M0 -26 A26 26 0 0 1 0 26 A${Math.abs(radius)} 26 0 0 ${radius < 0 ? 1 : 0} 0 -26 Z`;
  });
}
