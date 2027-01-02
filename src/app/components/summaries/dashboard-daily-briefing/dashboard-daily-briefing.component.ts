import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import type { AppUserInterface, DashboardTodayBackground } from '../../../models/app-user.interface';
import { AppUserService } from '../../../services/app.user.service';
import { buildDashboardDailyBriefing } from '../../../helpers/dashboard-daily-briefing.helper';
import type { HealthChangeSignal } from '../../../helpers/health-change-summary.helper';
import { MatButtonModule } from '@angular/material/button';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { TodayHorizonComponent } from './today-horizon.component';

/** Owner-only presentation of already-loaded Today assessments; no independent readers or clock. */
@Component({
  selector: 'app-dashboard-daily-briefing', standalone: true, imports: [MatButtonModule, TodayHorizonComponent],
  templateUrl: './dashboard-daily-briefing.component.html', styleUrl: './dashboard-daily-briefing.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DashboardDailyBriefingComponent {
  readonly user = input.required<AppUserInterface>();
  readonly signals = input.required<readonly HealthChangeSignal[]>();
  readonly greeting = input('');
  // Keep the localized greeting intact for the button name. Break only before the display name.
  readonly greetingLines = computed(() => this.greeting().replace(', ', ',\n'));
  readonly background = input<DashboardTodayBackground>();
  readonly detailsExpanded = input(true);
  readonly detailsId = input('dashboard-today-details');
  readonly detailsToggle = output<void>();
  private readonly users = inject(AppUserService);
  private readonly haptics = inject(AppHapticsService);
  readonly owner = computed(() => this.user()?.uid && this.users.user()?.uid === this.user().uid ? this.user().uid : null);
  readonly briefing = computed(() => buildDashboardDailyBriefing(this.signals()));
  readonly fullSentence = computed(() => [this.greeting(), this.briefing().headline].filter(Boolean).join(' — '));

  toggleDetails(): void {
    if (!this.owner()) return;
    this.haptics.selection();
    this.detailsToggle.emit();
  }
}
