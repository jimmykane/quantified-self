import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, signal } from '@angular/core';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppShareService } from '../../../services/app.share.service';
import { EventChartExportService, type ChartExportSnapshot } from '../../../services/event-chart-export.service';
import { EventChartExportPreviewComponent, type ChartExportPreviewData } from './event-chart-export-preview.component';

@Component({
  selector: 'app-event-chart-export-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatIconModule, MatTooltipModule],
  templateUrl: './event-chart-export-actions.component.html',
  styleUrl: './event-chart-export-actions.component.scss',
})
export class EventChartExportActionsComponent {
  readonly capture = input.required<() => ChartExportSnapshot | null>();
  readonly busy = signal(false);

  private readonly destroyRef = inject(DestroyRef);
  private readonly renderer = inject(EventChartExportService);
  private readonly share = inject(AppShareService);
  private readonly haptics = inject(AppHapticsService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly sheet = inject(MatBottomSheet);

  async copy(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);

    try {
      const snapshot = this.capture()();

      if (!snapshot) {
        this.snackBar.open('Chart is not ready to export', 'Dismiss', { duration: 2500 });

        return;
      }

      const png = this.renderer.render(snapshot, 'png');
      // Observe a render failure even if clipboard capability checks reject first.
      void png.catch(() => undefined);

      try {
        await this.share.copyPngToClipboard(() => png);

        if (this.destroyRef.destroyed) return;
        this.haptics.success();
        this.snackBar.open('Chart image copied', 'Dismiss', { duration: 2500 });
      } catch {
        if (this.destroyRef.destroyed) return;
        this.openPreview({ snapshot, png, clipboardFailed: true });
      }
    } catch {
      this.haptics.error();
      this.snackBar.open('Could not prepare chart image', 'Dismiss', { duration: 3500 });
    } finally {
      this.busy.set(false);
    }
  }

  exportChart(): void {
    if (this.busy()) return;

    try {
      const snapshot = this.capture()();

      if (!snapshot) {
        this.snackBar.open('Chart is not ready to export', 'Dismiss', { duration: 2500 });

        return;
      }

      this.haptics.selection();
      this.openPreview({ snapshot });
    } catch {
      this.haptics.error();
      this.snackBar.open('Could not prepare chart image', 'Dismiss', { duration: 3500 });
    }
  }

  private openPreview(data: ChartExportPreviewData): void {
    this.sheet.open(EventChartExportPreviewComponent, { data, ariaLabel: 'Export chart' });
  }
}
