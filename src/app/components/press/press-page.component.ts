import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { AppChartSharedModule } from '../../modules/app-chart-shared.module';
import {
  ADDITIONAL_PRESS_REFERENCES,
  ANDROID_CENTRAL_COVERAGE,
  FIVE_K_RUNNER_COVERAGE,
  PRESS_FIELD_REFERENCES,
  PRESS_PROVIDER_REFERENCES,
} from './press-coverage.content';
import { PressPublicationMarkComponent } from './press-publication-mark.component';

@Component({
  selector: 'app-press-page',
  standalone: true,
  imports: [MatButtonModule, MatCardModule, MatIconModule, AppChartSharedModule, PressPublicationMarkComponent],
  templateUrl: './press-page.component.html',
  styleUrls: ['./press-page.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PressPageComponent {
  readonly androidCentral = ANDROID_CENTRAL_COVERAGE;
  readonly fiveKRunner = FIVE_K_RUNNER_COVERAGE;
  readonly additionalCoverage = ADDITIONAL_PRESS_REFERENCES;
  readonly providerListings = PRESS_PROVIDER_REFERENCES;
  readonly fieldReferences = PRESS_FIELD_REFERENCES;
}
