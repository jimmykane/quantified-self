import { Directive, inject, Input, OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { User } from '@sports-alliance/sports-lib';
import { FileInterface } from './file.interface';
import { UPLOAD_STATUS } from './upload-status/upload.status';
import { LoggerService } from '../../services/logger.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog } from '@angular/material/dialog';
import { AppProcessingService } from '../../services/app.processing.service';
import { AppUserService } from '../../services/app.user.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { isUploadErrorUserActionHandled, shouldReportUploadError } from '../../services/upload-error';

export interface UploadBatchSummary {
  totalFiles: number;
  successfulUploads: number;
  duplicateUploads: number;
  failedUploads: number;
}

@Directive()
export abstract class UploadAbstractDirective implements OnInit {

  @Input() user!: User;
  @Input() set hasProAccess(value: boolean | null) {
    this._hasProAccess = value;
  }
  get hasProAccess(): boolean {
    return this._hasProAccess !== null ? this._hasProAccess : this.userService.hasProAccessSignal();
  }
  private _hasProAccess: boolean | null = null;
  @Input() requiresPro: boolean = false;

  protected userService = inject(AppUserService);
  public isUploading = false;

  protected snackBar = inject(MatSnackBar);
  protected dialog = inject(MatDialog);
  protected processingService = inject(AppProcessingService);
  protected router = inject(Router);
  protected logger = inject(LoggerService);
  protected hapticsService = inject(AppHapticsService);

  constructor() { }


  ngOnInit(): void {
    if (!this.user) {
      throw new Error('This component can only be used with a user')
    }
  }

  abstract processAndUploadFile(file: FileInterface): Promise<any>;

  protected onUploadBatchFinished(_summary: UploadBatchSummary): void {
  }

  protected getDuplicateUploadMessage(): string {
    return 'Activity already exists';
  }

  public handleDragEnter(event: DragEvent): void {
    this.preventDragDefaults(event);
  }

  public handleDragOver(event: DragEvent): void {
    this.preventDragDefaults(event);
    (event.currentTarget as HTMLElement | null)?.classList.add('drag');
  }

  public handleDragLeave(event: DragEvent): void {
    this.preventDragDefaults(event);
    (event.currentTarget as HTMLElement | null)?.classList.remove('drag');
  }

  private preventDragDefaults(event: DragEvent): void {
    event.stopPropagation();
    event.preventDefault();
  }

  /**
   * This can be called multiple times as the user drops more files etc
   * @param event
   */
  async getFiles(event: any, selectionAlreadyAcknowledged = false) {
    event.stopPropagation();
    event.stopPropagation();
    event.preventDefault();

    if (this.requiresPro && !this.hasProAccess) {
      const snackBarRef = this.snackBar.open('This feature is available for Pro users.', 'UPGRADE', {
        duration: 5000,
      });

      snackBarRef.onAction().subscribe(() => {
        this.router.navigate(['/settings']);
      });

      return;
    }

    const rawFiles = [...(event.target.files || event.dataTransfer.files)];

    if (!rawFiles.length) return;

    // Size checks are handled in app.event.service.ts (after compression for text files)
    const filesToProcess = rawFiles.map(file => {
      const name = file.name;
      let extension = name.split('.').pop().toLowerCase();
      let filename = name.split('.').shift();

      if (extension === 'gz') {
        const parts = name.split('.');
        parts.pop(); // remove gz
        extension = parts.pop().toLowerCase();
        filename = parts.join('.');
      }

      const jobId = this.processingService.addJob('upload', `Uploading ${name}...`);

      return {
        file,
        name,
        extension,
        filename,
        jobId,
        status: UPLOAD_STATUS.PROCESSING
      }
    });

    if (filesToProcess.length === 0 && rawFiles.length > 0) {
      this.isUploading = false;
      // Clear the target
      event.target.value = '';

      return;
    }

    // Then actually start processing them
    if (!selectionAlreadyAcknowledged && filesToProcess.length > 0) {
      this.hapticsService.selection();
    }

    this.isUploading = true;
    let successfulUploads = 0;
    let failedUploads = 0;
    let duplicateUploads = 0;
    let userActionHandledFailures = 0;

    try {
      for (const fileItem of filesToProcess) {
        this.processingService.updateJob(fileItem.jobId, { status: 'processing', progress: 0 });

        try {
          const result = await this.processAndUploadFile(fileItem);
          this.processingService.completeJob(fileItem.jobId);

          // Check if result indicates a duplicate
          if (result && typeof result === 'object' && result.duplicate) {
            duplicateUploads++;
          } else {
            successfulUploads++;
          }
        } catch (error: unknown) {
          if (isUploadErrorUserActionHandled(error)) {
            userActionHandledFailures++;
          } else if (shouldReportUploadError(error)) {
            this.logger.error(error);
          }

          const errorMessage = error instanceof Error ? error.message : 'Upload failed';
          this.processingService.failJob(fileItem.jobId, errorMessage);
          failedUploads++;
        }
      }
    } finally {
      this.isUploading = false;
    }

    let message = '';

    if (filesToProcess.length === 1) {
      if (duplicateUploads === 1) {
        message = this.getDuplicateUploadMessage();
      } else if (successfulUploads === 1) {
        message = 'Successfully uploaded';
      } else {
        message = 'Upload failed';
      }
    } else {
      const parts = [];

      if (successfulUploads > 0) parts.push(`${successfulUploads} successful`);

      if (duplicateUploads > 0) parts.push(`${duplicateUploads} already exist`);

      if (failedUploads > 0) parts.push(`${failedUploads} failed`);
      message = `Processed ${filesToProcess.length} files: ${parts.join(', ')}`;
    }

    if (failedUploads === 0 || failedUploads !== userActionHandledFailures) {
      this.snackBar.open(message, 'OK', {
        duration: 5000,
      });
    }

    const summary = {
      totalFiles: filesToProcess.length,
      successfulUploads,
      duplicateUploads,
      failedUploads,
    };

    this.triggerUploadBatchHaptic(summary);
    this.onUploadBatchFinished(summary);

    // Pass event to removeDragData for cleanup
    if (event.dataTransfer && event.dataTransfer.items) {
      // Use DataTransferItemList interface to remove the drag data
      event.dataTransfer.items.clear();
    } else if (event.dataTransfer) {
      // Use DataTransfer interface to remove the drag data
      event.dataTransfer.clearData();
    }

    // Clear the target
    event.target.value = '';
  }

  private triggerUploadBatchHaptic(summary: UploadBatchSummary): void {
    if (summary.failedUploads > 0) {
      if (summary.successfulUploads > 0 || summary.duplicateUploads > 0) {
        this.hapticsService.warning();
      } else {
        this.hapticsService.error();
      }

      return;
    }

    if (summary.duplicateUploads > 0) {
      this.hapticsService.warning();

      return;
    }

    if (summary.successfulUploads > 0) {
      this.hapticsService.success();
    }
  }
}
