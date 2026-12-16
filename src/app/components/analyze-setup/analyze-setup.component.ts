import { Component, computed, inject, input, output } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatCardModule } from '@angular/material/card';
import { ServiceNames, User } from '@sports-alliance/sports-lib';
import { getProviderDisplayName } from '@shared/provider-presentation';
import { ServiceSourceIconComponent } from '../event-summary/service-source-icon/service-source-icon.component';
import { UploadActivitiesComponent } from '../upload/upload-activities/upload-activities.component';
import { TerrainComponent } from '../shared/terrain/terrain.component';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AnalyzeSetupService, ANALYZE_PROVIDERS } from '../../services/analyze-setup.service';

@Component({
  selector: 'app-analyze-setup',
  standalone: true,
  imports: [MatButtonModule, MatIconModule, MatCardModule, RouterLink, ServiceSourceIconComponent,
    UploadActivitiesComponent, TerrainComponent],
  templateUrl: './analyze-setup.component.html',
  styleUrl: './analyze-setup.component.scss',
})
export class AnalyzeSetupComponent {
  readonly user = input.required<User>();
  readonly pro = input(false);
  readonly choosing = input(false);
  readonly connected = input(false);
  readonly busy = input(false);
  readonly provider = input<ServiceNames>();
  readonly providerChange = output<ServiceNames | undefined>();
  readonly providers = ANALYZE_PROVIDERS;
  readonly label = getProviderDisplayName;
  readonly title = computed(() => {
    const provider = this.provider();

    if (this.choosing()) return 'Where are your workouts?';

    if (!provider) return 'Bring in your workouts automatically';
    const name = this.label(provider);

    if (!this.pro()) return 'Import from ' + name + ' with Pro';

    return this.connected() ? name + ' connected' : 'Connect ' + name;
  });
  private readonly setup = inject(AnalyzeSetupService);
  private readonly analytics = inject(AppAnalyticsService);
  private readonly router = inject(Router);
  readonly haptics = inject(AppHapticsService);

  choose(provider?: ServiceNames): void {
    if (this.busy()) return;
    this.haptics.selection();
    this.providerChange.emit(provider);
  }

  async dashboard(uploaded = false): Promise<void> {
    const uid = this.user().uid;

    if (!uploaded) {
      this.haptics.selection();

      if (!this.connected()) this.analytics.logAnalyzeSetup(uid, 'onboarding_setup_skipped');
    }

    if (await this.router.navigate(['/dashboard']) && this.setup.forOwner(uid)) this.setup.clear();
  }
}
