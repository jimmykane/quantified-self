import { DeferredLoadErrorComponent } from '../shared/deferred-load-error/deferred-load-error.component';
import { isPlatformBrowser } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, PLATFORM_ID, afterNextRender, afterRenderEffect, inject, input, output, signal, viewChild } from '@angular/core';
import { chartViewportQueue } from '../../helpers/chart-viewport-queue';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { HomeDashboardPreviewComponent } from '../home/home-dashboard-preview.component';
import { HomeMyTracksPreviewComponent } from '../home/home-my-tracks-preview.component';
import { HomeSignalChartsPreviewComponent } from '../home/home-signal-charts-preview.component';
import { HomeWorkoutPreviewComponent } from '../home/home-workout-preview.component';
import { ProviderDataFlowMatrixComponent } from '../shared/provider-data-flow-matrix/provider-data-flow-matrix.component';
import { buildPublicProviderDataFlowRows } from '../shared/provider-data-flow-matrix/provider-data-flow-matrix.helper';
import { TrainingSnapshotPreviewComponent } from '../shared/training-summary/training-snapshot-preview.component';
import { ReviewerBenchmarkPreviewComponent } from '../shared/reviewer-benchmark-preview/reviewer-benchmark-preview.component';
import { AssistantExamplePreviewComponent } from '../shared/assistant-example-preview/assistant-example-preview.component';
import { McpReadOnlyFlowPreviewComponent } from '../shared/mcp-read-only-flow-preview/mcp-read-only-flow-preview.component';
import type { PublicFeaturePreviewKey } from './public-feature-preview.types';
import { HealthPreviewComponent } from './health-preview.component';
import { HealthOverviewPreviewComponent } from './health-overview-preview.component';
import { HealthNoteComparisonPreviewComponent } from './health-note-comparison-preview.component';
import { TrainingExplorerPreviewComponent } from './training-explorer-preview.component';
import { TrainingPlansPreviewComponent } from './training-plans-preview.component';
import { DailyWorkoutPreviewComponent } from './daily-workout-preview.component';

@Component({
  selector: 'app-public-feature-preview',
  standalone: true,
  imports: [
    DeferredLoadErrorComponent,
    HealthPreviewComponent,
    HealthOverviewPreviewComponent,
    HealthNoteComparisonPreviewComponent,
    TrainingExplorerPreviewComponent,
    TrainingPlansPreviewComponent,
    DailyWorkoutPreviewComponent,
    HomeDashboardPreviewComponent,
    HomeMyTracksPreviewComponent,
    HomeSignalChartsPreviewComponent,
    HomeWorkoutPreviewComponent,
    ProviderDataFlowMatrixComponent,
    TrainingSnapshotPreviewComponent,
    ReviewerBenchmarkPreviewComponent,
    AssistantExamplePreviewComponent,
    McpReadOnlyFlowPreviewComponent,
  ],
  templateUrl: './public-feature-preview.component.html',
  styleUrls: ['./public-feature-preview.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.preview-prepares-ahead]': 'prepareAhead()',
    '[class.preview--hero]': 'previewKey() === "training-hero"',
  },
})
export class PublicFeaturePreviewComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly charts = inject(EChartsLoaderService);
  readonly previewKey = input.required<PublicFeaturePreviewKey>();
  readonly prepareAhead = input(false);
  readonly benchmarkRendered = output<void>();
  private readonly benchmark = viewChild('reviewerPreview');
  readonly previewReady = signal(false);
  readonly providerDataFlowRows = buildPublicProviderDataFlowRows();

  constructor() {
    // The trigger can be off screen or the deferred import can fail.
    afterRenderEffect(() => {
      if (this.benchmark()) this.benchmarkRendered.emit();
    });

    afterNextRender(() => {
      if (!this.isBrowser) return;
      if (this.previewKey() === 'training-hero') {
        // Start the hero component and chart library together, without waiting
        // for the below-fold preparation queue. SSR keeps its reserved layout.
        this.previewReady.set(true);
        // Best-effort warming: the shared loader retries on the chart's real init.
        void this.charts.load().catch(() => undefined);
        return;
      }
      if (!this.prepareAhead()) return;
      // Share the plots' scroll root, 600px lookahead and one-per-frame scheduling.
      const pending = chartViewportQueue.wait(this.host.nativeElement);
      this.destroyRef.onDestroy(pending.cancel);
      void pending.ready.then(ready => {
        if (ready && !this.destroyRef.destroyed) this.previewReady.set(true);
      });
    });
  }
}
