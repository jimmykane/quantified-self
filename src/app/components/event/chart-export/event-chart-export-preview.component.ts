import { ChangeDetectionStrategy, Component, OnDestroy, inject, signal } from '@angular/core';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppShareService } from '../../../services/app.share.service';
import { BrowserCompatibilityService } from '../../../services/browser.compatibility.service';
import { EventChartExportService, type ChartExportSnapshot } from '../../../services/event-chart-export.service';

export interface ChartExportPreviewData {
  snapshot: ChartExportSnapshot;
  png?: Promise<Blob>;
  clipboardFailed?: boolean;
}

@Component({
  selector: 'app-event-chart-export-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule, MatProgressSpinnerModule],
  templateUrl: './event-chart-export-preview.component.html',
  styleUrl: './event-chart-export-preview.component.scss',
})
export class EventChartExportPreviewComponent implements OnDestroy {
  private readonly dialogRef = inject(MatDialogRef<EventChartExportPreviewComponent>, { optional: true });
  private readonly sheetRef = inject(MatBottomSheetRef<EventChartExportPreviewComponent>, { optional: true });
  private readonly dialogData = inject<ChartExportPreviewData>(MAT_DIALOG_DATA, { optional: true });
  private readonly sheetData = inject<ChartExportPreviewData>(MAT_BOTTOM_SHEET_DATA, { optional: true });
  readonly data = this.dialogData ?? this.sheetData!;

  private readonly renderer = inject(EventChartExportService);
  private readonly haptics = inject(AppHapticsService);
  private readonly shareService = inject(AppShareService);
  private readonly compatibility = inject(BrowserCompatibilityService);
  private destroyed = false;

  readonly imageUrl = signal<string | null>(null);
  readonly image = signal<File | null>(null);
  readonly canShare = signal(false);
  readonly preparing = signal(true);
  readonly busy = signal(false);
  readonly status = signal('');

  constructor() {
    void this.prepare(this.data.png, this.data.clipboardFailed);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    const url = this.imageUrl();
    if (url) URL.revokeObjectURL(url);
  }

  retry(): void {
    if (this.preparing() || this.busy()) return;
    this.haptics.selection();
    this.status.set('');
    void this.prepare();
  }

  close(): void {
    this.haptics.selection();
    this.dialogRef?.close();
    this.sheetRef?.dismiss();
  }

  async copy(): Promise<void> {
    const image = this.image();
    if (!image || this.busy()) return;
    this.busy.set(true);
    try {
      await this.shareService.copyPngToClipboard(() => Promise.resolve(image));
      if (this.destroyed) return;
      this.status.set('Chart image copied');
      this.haptics.success();
    } catch {
      this.reportError('Clipboard unavailable. Download the PNG to save it.');
    } finally {
      this.busy.set(false);
    }
  }

  async download(format: 'png' | 'svg'): Promise<void> {
    const image = this.image();
    if (this.busy() || this.preparing() || (format === 'png' && !image)) return;
    this.busy.set(true);
    this.status.set(format === 'svg' ? 'Preparing SVG…' : '');
    try {
      const file = format === 'svg' ? await this.renderer.render(this.data.snapshot, 'svg') : image;
      if (!file) return;
      if (this.destroyed) return;
      this.renderer.download(file, this.data.snapshot.title, format);
      this.status.set('');
      this.haptics.success();
    } catch {
      this.reportError(`Could not download the ${format.toUpperCase()}. Try again.`);
    } finally {
      this.busy.set(false);
    }
  }

  async share(): Promise<void> {
    const image = this.image();
    if (!image || !this.canShare() || this.busy()) return;
    this.busy.set(true);
    this.status.set('');
    try {
      await navigator.share({ files: [image] });
      if (!this.destroyed) this.haptics.success();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        this.reportError('Could not share the chart. Download the PNG to save it.');
      }
    } finally {
      this.busy.set(false);
    }
  }

  private async prepare(png?: Promise<Blob>, clipboardFailed = false): Promise<void> {
    this.preparing.set(true);
    try {
      const blob = await (png ?? this.renderer.render(this.data.snapshot, 'png'));
      if (this.destroyed) return;
      const file = new File([blob], 'chart.png', { type: 'image/png' });
      this.imageUrl.set(URL.createObjectURL(blob));
      this.image.set(file);
      this.canShare.set(this.compatibility.canShareFile(file));
      if (clipboardFailed) this.reportError('Clipboard unavailable. Download the PNG to save it.');
    } catch {
      this.reportError('Could not prepare the chart image. Try again.');
    } finally {
      if (!this.destroyed) this.preparing.set(false);
    }
  }

  private reportError(message: string): void {
    if (this.destroyed) return;
    this.status.set(message);
    this.haptics.error();
  }
}
