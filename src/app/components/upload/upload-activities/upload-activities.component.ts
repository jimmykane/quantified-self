import { CommonModule } from '@angular/common';
import { Component, DestroyRef, EventEmitter, inject, Input, OnInit, Output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { take } from 'rxjs';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';

import { AppAuthService } from '../../../authentication/app.auth.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { AppEventService } from '../../../services/app.event.service';
import { AppFitUploadService } from '../../../services/app.fit-upload.service';
import { UploadAbstractDirective, UploadBatchSummary } from '../upload-abstract.directive';
import { FileInterface } from '../file.interface';
import { USAGE_LIMITS } from '@shared/limits';
import { isSupportedActivityFileBaseExtension } from '@shared/activity-file-formats';
import { BrowserCompatibilityService } from '../../../services/browser.compatibility.service';
import { markUploadErrorUserActionHandled, UploadError } from '../../../services/upload-error';

const TEXT_COMPRESSIBLE_EXTENSIONS = new Set(['gpx', 'tcx', 'json', 'sml']);
const ACCOUNT_DELETION_UPLOAD_ERROR_CODE = 'user_deleted_or_deleting';
const FILE_READ_ERROR_NAMES = new Set(['NotFoundError', 'SecurityError', 'NotReadableError', 'AbortError', 'EncodingError']);

@Component({
  selector: 'app-upload-activities',
  templateUrl: './upload-activities.component.html',
  styleUrls: ['../upload-abstract.css', './upload-activities.component.css'],
  standalone: true,
  imports: [CommonModule, RouterLink, MatButtonModule, MatIconModule, MatTooltipModule],
})
export class UploadActivitiesComponent extends UploadAbstractDirective implements OnInit {
  @Input() isHandset: boolean = false;
  @Input() uploadLabel: string | null = null;
  @Input() upgradeLabel: string | null = null;
  @Input() disabled = false;
  @Input() promptAction = false;
  @Input() showUploadIcon = false;
  @Input() fullWidth = false;
  @Input() showRemainingCountWithCustomLabel = false;
  @Input() pickerTapFeedback = false;
  @Input() uploadIcon = 'upload_file';
  @Output() activityUploadComplete = new EventEmitter<void>();

  protected eventService = inject(AppEventService);
  protected analyticsService = inject(AppAnalyticsService);
  protected authService = inject(AppAuthService);
  protected fitUploadService = inject(AppFitUploadService);
  protected browserCompatibilityService = inject(BrowserCompatibilityService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly allowance = signal<{ count: number; limit: number } | null>(null);
  private allowanceReadVersion = 0;
  get uploadCount(): number | null { return this.allowance()?.count ?? null; }
  get uploadLimit(): number | null { return this.allowance()?.limit ?? null; }
  private accountDeletionSignOut: { userID: string; promise: Promise<void> } | null = null;
  private pendingRouteActionUserID: string | null = null;
  private activeUploadBatches = 0;

  constructor() {
    super();
  }

  async ngOnInit() {
    const user = await this.authService.getUser();

    if (user) {
      this.user = user;
    }

    super.ngOnInit();
    await this.calculateRemainingUploads();
  }

  async calculateRemainingUploads(): Promise<void> {
    const user = this.user;
    const version = ++this.allowanceReadVersion;

    if (!user || this.destroyRef.destroyed) return;

    if (this.userService.hasProAccessSignal()) {
      this.allowance.set(null);

      return;
    }

    const authUser = this.authService.currentUser;

    if (!authUser || authUser.uid !== user.uid) return;

    let count: number;

    try {
      count = await this.eventService.getEventCount(user);
    } catch (error: unknown) {
      if (this.isPermissionDeniedError(error)) {
        const currentAuthUser = this.authService.currentUser;

        if (!currentAuthUser || currentAuthUser.uid !== user.uid) {
          this.logger.warn('[UploadActivitiesComponent] Skipping upload count during auth transition', {
            requestedUid: user.uid,
            authUid: currentAuthUser?.uid || null,
          });

          return;
        }
      }

      throw error;
    }

    const role = await this.userService.getSubscriptionRole() || 'free';

    if (this.destroyRef.destroyed || version !== this.allowanceReadVersion || this.authService.currentUser?.uid !== user.uid) return;
    this.allowance.set({ count, limit: USAGE_LIMITS[role] || USAGE_LIMITS['free'] });
  }

  private isPermissionDeniedError(error: unknown): boolean {
    const code = (error as { code?: unknown } | null)?.code;

    return code === 'permission-denied' || code === 'firestore/permission-denied';
  }

  private hasGzipMagic(data: ArrayBuffer): boolean {
    const bytes = new Uint8Array(data);

    return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  }

  private async gzipPayload(data: ArrayBuffer): Promise<ArrayBuffer> {
    const sourceStream = new Response(data).body;

    if (!sourceStream) {
      throw new Error('Could not initialize compression stream.');
    }

    const compressedStream = sourceStream.pipeThrough(new CompressionStream('gzip'));

    return new Response(compressedStream).arrayBuffer();
  }

  private async prepareUploadPayload(extension: string, payload: ArrayBuffer): Promise<{ bytes: ArrayBuffer; extension: string }> {
    if (!TEXT_COMPRESSIBLE_EXTENSIONS.has(extension)) {
      return { bytes: payload, extension };
    }

    if (this.hasGzipMagic(payload)) {
      return { bytes: payload, extension: `${extension}.gz` };
    }

    if (!this.browserCompatibilityService.checkCompressionSupport()) {
      return { bytes: payload, extension };
    }

    const compressed = await this.gzipPayload(payload);

    return { bytes: compressed, extension: `${extension}.gz` };
  }

  openPicker(input: HTMLInputElement): void {
    if (this.disabled) return;

    if (this.pickerTapFeedback) this.hapticsService.selection();
    input.click();
  }

  override async getFiles(event: Parameters<UploadAbstractDirective['getFiles']>[0], selectionAlreadyAcknowledged = false): Promise<void> {
    this.activeUploadBatches++;

    try {
      await super.getFiles(event, selectionAlreadyAcknowledged);
    } finally {
      this.activeUploadBatches--;
      this.isUploading = this.activeUploadBatches > 0;

      if (!this.isUploading) {
        const routeActionUserID = this.pendingRouteActionUserID;
        this.pendingRouteActionUserID = null;

        if (routeActionUserID) this.showRouteUploadAction(routeActionUserID);
      }
    }
  }

  processAndUploadFile(file: FileInterface): Promise<{ eventId: string }> {
    const extension = file.extension.toLowerCase().trim();
    this.analyticsService.logEvent('upload_file', { method: extension });

    return new Promise((resolve, reject) => {
      if (!isSupportedActivityFileBaseExtension(extension)) {
        reject(new UploadError(
          'Only FIT, GPX, TCX, JSON, and SML files are supported.',
          415,
          'unsupported_format',
        ));

        return;
      }

      const fileReader = new FileReader();
      fileReader.onload = async () => {
        let uploadUserID: string | null = null;

        try {
          const payload = fileReader.result;

          if (!(payload instanceof ArrayBuffer)) {
            throw new Error('Could not read file payload.');
          }

          const preparedUpload = await this.prepareUploadPayload(extension, payload);

          const originalFilename = file.name && file.name.trim().length > 0
            ? file.name
            : `${file.filename}.${extension}`;

          uploadUserID = this.authService.currentUser?.uid ?? null;

          const uploadResult = await this.fitUploadService.uploadActivityFile(
            preparedUpload.bytes,
            preparedUpload.extension,
            originalFilename,
          );

          this.logger.log('[UploadActivitiesComponent] Uploaded event', uploadResult.eventId);
          resolve({ eventId: uploadResult.eventId });
          void this.calculateRemainingUploads().catch(error => {
            this.logger.warn('[UploadActivitiesComponent] Could not refresh the upload allowance', error);
          });
        } catch (error: unknown) {
          if (this.isAccountDeletionUploadError(error)) {
            await this.clearDeletedAccountSession(uploadUserID);
          }

          if (error instanceof UploadError && error.status === 400 && error.code === 'route_file_in_activity_upload') {
            // Present the action after the whole batch, so later failures do
            // not replace it and navigation cannot interrupt remaining files.
            if (this.activeUploadBatches > 0) this.pendingRouteActionUserID = uploadUserID;
            else this.showRouteUploadAction(uploadUserID);
            reject(markUploadErrorUserActionHandled(error));

            return;
          }

          const message = this.getUploadErrorMessage(error);
          this.snackBar.open(`Could not upload ${file.name}, reason: ${message}`, 'OK', { duration: 4000 });
          reject(error);
        }
      };

      fileReader.onerror = () => {
        // Native messages and selected file details can contain private paths.
        const nativeName = fileReader.error?.name;
        const reason = FILE_READ_ERROR_NAMES.has(nativeName) ? nativeName : 'UnknownError';
        const error = new Error(`Could not read file (${reason}).`);
        this.logger.error(error);
        this.snackBar.open(
          'Your browser could not read this file. Save a copy on this device, then select it again. The upload has not started.',
          'OK',
          { duration: 10000 },
        );
        // Keep the recovery guidance visible instead of replacing it with the batch summary.
        reject(markUploadErrorUserActionHandled(error));
      };

      fileReader.readAsArrayBuffer(file.file);
    });
  }

  private showRouteUploadAction(uploadUserID: string | null): void {
    if (this.destroyRef.destroyed || !uploadUserID || this.authService.currentUser?.uid !== uploadUserID) return;
    this.snackBar.open(
      'This file contains a route, not a workout. Open Routes and select the file there.',
      'Upload as route', { duration: 10000 },
    ).onAction().pipe(take(1), takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.activeUploadBatches > 0 || this.authService.currentUser?.uid !== uploadUserID) return;
      this.hapticsService.selection();
      void this.router.navigate(['/routes']);
    });
  }

  private isAccountDeletionUploadError(error: unknown): error is UploadError {
    return error instanceof UploadError
      && error.status === 409
      && error.code === ACCOUNT_DELETION_UPLOAD_ERROR_CODE;
  }

  private async clearDeletedAccountSession(uploadUserID: string | null): Promise<void> {
    if (!uploadUserID || this.authService.currentUser?.uid !== uploadUserID) {
      return;
    }

    if (!this.accountDeletionSignOut || this.accountDeletionSignOut.userID !== uploadUserID) {
      const promise = Promise.resolve()
        .then(() => this.authService.signOut())
        .catch((signOutError: unknown) => {
          this.logger.warn('[UploadActivitiesComponent] Failed to clear stale session after account deletion response', signOutError);
        });

      this.accountDeletionSignOut = { userID: uploadUserID, promise };
    }

    await this.accountDeletionSignOut.promise;
  }

  private getUploadErrorMessage(error: unknown): string {
    const rawMessage = error instanceof Error ? error.message : 'Unknown upload error.';
    const genericStatusMatch = rawMessage.match(/^Upload failed \((\d{3})\)\.?$/);

    if (!genericStatusMatch) {
      return rawMessage;
    }

    const status = Number(genericStatusMatch[1]);

    if (status >= 500) {
      return 'Upload failed because the server is temporarily unavailable. Please try again shortly.';
    }

    if (status === 429) {
      return 'Upload limit reached for your current plan.';
    }

    if (status === 401) {
      return 'Upload is not authorized. Please sign in again.';
    }

    if (status === 400) {
      return 'Could not process uploaded file. Check file format and try again.';
    }

    return rawMessage;
  }

  protected override onUploadBatchFinished(summary: UploadBatchSummary): void {
    if (summary.successfulUploads > 0) {
      this.activityUploadComplete.emit();
    }
  }
}
