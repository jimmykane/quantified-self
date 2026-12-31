import { Component, ElementRef, EventEmitter, Inject, Input, Optional, Output, ViewChild, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppEventInterface, BenchmarkResult } from '@shared/app-event.interface';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppBreakpoints } from '../../constants/breakpoints';
import { EventInterface, User, UserSummariesSettingsInterface, UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import { AppShareService } from '../../services/app.share.service';
import { environment } from '../../../environments/environment';
import { saveAs } from 'file-saver';
import { AppHapticsService } from '../../services/app.haptics.service';
import { BenchmarkReviewService } from '../../services/benchmark-review.service';
import { BenchmarkReviewTagsDialogComponent } from './benchmark-review-tags-dialog.component';

type NativeShareStatus = 'shared' | 'unsupported' | 'cancelled' | 'failed';

export interface BenchmarkReportData {
  result: BenchmarkResult;
  event?: EventInterface;
  persistEvent?: AppEventInterface;
  user?: User;
  onEventTagsSaved?: (tags: string[]) => void;
  reviewTagSuggestions?: string[];
  unitSettings?: UserUnitSettingsInterface;
  summariesSettings?: UserSummariesSettingsInterface;
  brandText?: string | null;
  allowRerun?: boolean;
  working?: boolean;
  allowAnalysis?: boolean;
}

@Component({
  selector: 'app-benchmark-bottom-sheet',
  template: `
    <div [class.bottom-sheet-container]="isSheet">
        <ng-template #shareActions>
            <button mat-icon-button class="icon-button-square" matTooltip="Share options" [matMenuTriggerFor]="shareMenu" [disabled]="isSharing" aria-busy="{{isSharing}}">
                <mat-icon>share</mat-icon>
            </button>
            <mat-menu #shareMenu="matMenu" xPosition="before" class="qs-menu-panel">
              <button mat-menu-item (click)="shareBenchmark()" [disabled]="isSharing">
                <mat-icon>share</mat-icon>
                <span>Share</span>
              </button>
              <button mat-menu-item (click)="copyBenchmarkSummary()" [disabled]="isSharing">
                <mat-icon>content_copy</mat-icon>
                <span>Copy summary</span>
              </button>
              <button mat-menu-item (click)="openReviewTagsDialog()" [disabled]="isSharing || !canEditReviewTags">
                <mat-icon>sell</mat-icon>
                <span>Edit tags</span>
              </button>
              <button mat-menu-item (click)="downloadBenchmark()" [disabled]="isSharing">
                <mat-icon>download</mat-icon>
                <span>Save image</span>
              </button>
            </mat-menu>
        </ng-template>
        @if (isSheet) {
          <app-bottom-sheet-header title="Hardware Benchmark Analysis" icon="analytics">
            <ng-container [ngTemplateOutlet]="shareActions" />
            @if (data.allowAnalysis) {
              <button mat-icon-button matTooltip="AI analysis (Beta)" aria-label="AI analysis (Beta)" (click)="openAnalysis()"><mat-icon>auto_awesome</mat-icon></button>
            }
            <button *ngIf="data.allowRerun !== false" mat-icon-button matTooltip="Re-run with different activities" (click)="rerun()">
                <mat-icon>refresh</mat-icon>
            </button>
            <button mat-icon-button (click)="close()" aria-label="Close benchmark report">
                <mat-icon>close</mat-icon>
            </button>
          </app-bottom-sheet-header>
        } @else {
          <div class="report-actions">
            @if (data.allowRerun !== false) {
              <button mat-button [disabled]="data.working" (click)="rerun()"><mat-icon>refresh</mat-icon>Choose recordings</button>
            }
            <ng-container [ngTemplateOutlet]="shareActions" />
          </div>
        }
        <mat-progress-bar *ngIf="isSharing" class="share-progress qs-progress-accent" mode="indeterminate"></mat-progress-bar>
        <div [class.bottom-sheet-content]="isSheet">
            <div #shareFrame class="benchmark-share-frame">
              <app-benchmark-report
                  [result]="data.result"
                  [event]="data.event"
                  [unitSettings]="data.unitSettings"
                  [summariesSettings]="data.summariesSettings"
                  [benchmarkReviewTags]="benchmarkReviewTags"
                  [referenceColor]="referenceColor"
                  [testColor]="testColor">
              </app-benchmark-report>
            </div>
        </div>
    </div>
  `,
  styleUrls: ['./benchmark-bottom-sheet.component.scss'],
  providers: [DatePipe],
  host: { '[class.report-page]': '!isSheet' },
  standalone: false
})
export class BenchmarkBottomSheetComponent {
  @ViewChild('shareFrame') shareFrame?: ElementRef<HTMLElement>;
  referenceColor = '';
  testColor = '';
  isSharing = false;
  shareTimestamp = new Date();
  benchmarkReviewTags: string[] = [];
  canEditReviewTags = false;
  private currentData: BenchmarkReportData | null = null;
  @Output() rerunRequested = new EventEmitter<void>();

  @Input() set reportData(value: BenchmarkReportData) { this.setData(value); }

  get data(): BenchmarkReportData {
    if (!this.currentData) throw new Error('Benchmark report data is required.');

    return this.currentData;
  }

  get isSheet(): boolean { return !!this.bottomSheetRef; }

  private datePipe = inject(DatePipe);
  private dialog = inject(MatDialog);
  private haptics = inject(AppHapticsService);

  constructor(
    @Optional() @Inject(MAT_BOTTOM_SHEET_DATA) sheetData: BenchmarkReportData | null,
    @Optional() private bottomSheetRef: MatBottomSheetRef<BenchmarkBottomSheetComponent> | null,
    private eventColorService: AppEventColorService,
    private shareService: AppShareService,
    private snackBar: MatSnackBar,
    private benchmarkReviewService: BenchmarkReviewService
  ) {
    if (sheetData) this.setData(sheetData);
  }

  private setData(data: BenchmarkReportData): void {
    this.currentData = data;
    this.benchmarkReviewTags = this.benchmarkReviewService.getEventTags(data.persistEvent);
    this.canEditReviewTags = !!data.user && !!data.persistEvent?.getID?.();
    this.calculateColors();
  }

  calculateColors() {
    this.referenceColor = '';
    this.testColor = '';

    if (!this.data.event || !this.data.result) return;

    const activities = this.data.event.getActivities();
    const reference = activities.find(a => a.getID() === this.data.result.referenceId);
    const test = activities.find(a => a.getID() === this.data.result.testId);

    if (reference) {
      this.referenceColor = this.eventColorService.getActivityColor(activities, reference);
    }

    if (test) {
      this.testColor = this.eventColorService.getActivityColor(activities, test);
    }
  }

  close() {
    this.bottomSheetRef?.dismiss();
  }

  openAnalysis(): void {
    if (!this.data.allowAnalysis) return;
    this.haptics.selection();
    this.bottomSheetRef?.dismiss({ analysis: true });
  }

  rerun() {
    if (this.data.allowRerun === false || this.data.working) {
      return;
    }

    if (this.bottomSheetRef) {
      this.bottomSheetRef.dismiss({ rerun: true });
    } else {
      this.rerunRequested.emit();
    }
  }

  copyBenchmarkSummary(): void {
    const copied = this.benchmarkReviewService.copySummary(this.data.result, this.benchmarkReviewTags, this.data.unitSettings);
    this.snackBar.open(copied ? 'Benchmark summary copied.' : 'Could not copy benchmark summary.', undefined, { duration: 2500 });
  }

  openReviewTagsDialog(): void {
    const user = this.data.user;
    const event = this.data.persistEvent;

    if (!user || !event?.getID?.()) {
      this.snackBar.open('Sign in to edit review tags.', undefined, { duration: 3000 });

      return;
    }

    const originalTags = [...this.benchmarkReviewTags];

    const dialogRef = this.dialog.open(BenchmarkReviewTagsDialogComponent, {
      width: 'min(34rem, calc(100vw - 32px))',
      maxWidth: 'calc(100vw - 32px)',
      data: {
        title: 'Benchmark tags',
        tags: originalTags,
        suggestions: this.benchmarkReviewService.normalizeTags([
          ...(this.data.reviewTagSuggestions || []),
          ...this.benchmarkReviewTags,
        ]),
        save: async (tags: string[]) => {
          const savedTags = await this.benchmarkReviewService.saveEventTags(user, event, tags, originalTags);
          this.benchmarkReviewTags = savedTags;
          this.data.onEventTagsSaved?.(savedTags);

          return savedTags;
        },
      },
    });

    dialogRef.afterClosed().subscribe((savedTags: string[] | null | undefined) => {
      if (!Array.isArray(savedTags)) {
        return;
      }

      this.benchmarkReviewTags = savedTags;
      this.snackBar.open('Review tags saved.', undefined, { duration: 2000 });
    });
  }

  async shareBenchmark(): Promise<void> {
    if (this.isSharing || !this.shareFrame?.nativeElement) {
      return;
    }

    this.isSharing = true;

    try {
      const payload = await this.buildSharePayload();

      if (!payload) {
        return;
      }

      const nativeShareStatus = await this.tryNativeShare(payload.imageBlob, payload.filename);

      if (nativeShareStatus === 'shared') {
        return;
      }

      if (nativeShareStatus === 'cancelled') {
        this.notifyShareIssue('Share canceled.');

        return;
      }

      if (nativeShareStatus === 'failed') {
        this.notifyShareIssue('Native share failed. Downloading image instead.');
      }

      if (nativeShareStatus === 'unsupported') {
        this.notifyShareIssue('Native share is not available. Downloading image instead.');
      }

      this.downloadShareImage(payload.imageBlob, payload.filename);
    } catch (error) {
      console.error('Failed to share benchmark image', error);
      const details = this.getErrorMessage(error);
      this.notifyShareIssue(`Share failed while generating image. ${details}`);
    } finally {
      this.isSharing = false;
    }
  }

  async downloadBenchmark(): Promise<void> {
    if (this.isSharing || !this.shareFrame?.nativeElement) {
      return;
    }

    this.isSharing = true;

    try {
      const payload = await this.buildSharePayload();

      if (!payload) {
        return;
      }

      this.downloadShareImage(payload.imageBlob, payload.filename);
      this.notifyShareIssue('Benchmark image downloaded.');
    } catch (error) {
      console.error('Failed to download benchmark image', error);
      const details = this.getErrorMessage(error);
      this.notifyShareIssue(`Download failed while generating image. ${details}`);
    } finally {
      this.isSharing = false;
    }
  }

  private formatShareDate(date: Date): string {
    const datePart = this.datePipe.transform(date, 'mediumDate');
    const timePart = this.datePipe.transform(date, 'shortTime');

    if (datePart && timePart) {
      return `${datePart}, ${timePart}`;
    }

    return date.toISOString();
  }

  private getDisplayUrl(appUrl: string): string {
    try {
      return new URL(appUrl).host;
    } catch {
      return appUrl.replace(/^https?:\/\//, '');
    }
  }

  private getAppLogoUrl(): string {
    return new URL('assets/logos/app/logo-100x100.png', document.baseURI).toString();
  }

  private async buildSharePayload(): Promise<{ imageBlob: Blob; filename: string } | null> {
    this.shareTimestamp = new Date();
    const isMobile = window.matchMedia(AppBreakpoints.XSmall).matches;
    const appUrl = environment.appUrl || window.location.origin;
    const displayUrl = this.getDisplayUrl(appUrl);
    const filename = `benchmark-${this.shareTimestamp.getTime()}.png`;
    const customBrandText = (this.data.brandText || '').trim();
    const shareFrameElement = this.shareFrame?.nativeElement;

    if (!shareFrameElement) {
      return null;
    }

    const dataUrl = await this.shareService.shareBenchmarkAsImage(shareFrameElement, {
      scale: isMobile ? 1.5 : 2,
      width: 1080,
      embedFonts: true,
      fast: isMobile,
      renderTimeoutMs: 15000,
      watermark: {
        brand: customBrandText,
        timestamp: this.formatShareDate(this.shareTimestamp),
        url: displayUrl,
        logoUrl: this.getAppLogoUrl(),
      }
    });

    const imageBlob = this.dataUrlToBlob(dataUrl);

    if (!imageBlob) {
      this.notifyShareIssue('Share failed while preparing the image file.');

      return null;
    }

    return { imageBlob, filename };
  }

  private downloadShareImage(imageBlob: Blob, filename: string): void {
    saveAs(imageBlob, filename);
  }

  private async tryNativeShare(imageBlob: Blob, filename: string): Promise<NativeShareStatus> {
    if (!('share' in navigator)) return 'unsupported';

    if (typeof File === 'undefined') return 'unsupported';

    const file = new File([imageBlob], filename, { type: imageBlob.type || 'image/png' });

    const shareData: ShareData = {
      files: [file],
      title: 'Benchmark Report',
    };

    if (navigator.canShare && !navigator.canShare(shareData)) {
      return 'unsupported';
    }

    try {
      await navigator.share(shareData);

      return 'shared';
    } catch (error) {
      if (this.isShareCanceled(error)) {
        return 'cancelled';
      }

      console.error('Native share failed', error);

      return 'failed';
    }
  }

  private notifyShareIssue(message: string): void {
    this.snackBar.open(message, 'Close', { duration: 6000 });
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message) {
      return error.message;
    }

    if (typeof error === 'string') {
      return error;
    }

    return 'Unknown error';
  }

  private isShareCanceled(error: unknown): boolean {
    if (!(error instanceof DOMException)) return false;

    return error.name === 'AbortError';
  }

  private dataUrlToBlob(dataUrl: string): Blob | null {
    const parts = dataUrl.split(',');

    if (parts.length !== 2) return null;

    const meta = parts[0];
    const base64 = parts[1];
    const mimeMatch = meta.match(/data:(.*?);base64/i);
    const mime = mimeMatch?.[1] ?? 'image/png';

    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    return new Blob([bytes], { type: mime });
  }
}
