import { Component, computed, inject, Input, OnDestroy, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { Auth } from 'app/firebase/auth';
import { UploadAbstractDirective } from '../upload-abstract.directive';
import { FileInterface } from '../file.interface';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { AppFunctionsService } from '../../../services/app.functions.service';
import { UPLOAD_STATUS } from '../upload-status/upload.status';
import type { FunctionName } from '@shared/functions-manifest';
import { getProviderDisplayName } from '@shared/provider-presentation';

const MAX_ACTIVITY_UPLOAD_TO_SERVICE_BYTES = 20 * 1024 * 1024;
const MAX_ACTIVITY_UPLOAD_TO_SERVICE_BYTES_LABEL = '20MB';
const BASE64_CHUNK_SIZE = 0x8000;
const SERVICE_ACTIVITY_UPLOAD_DELAY_MS = 2000;
const WAHOO_STATUS_POLL_DELAY_MS = 2000;
const WAHOO_STATUS_POLL_MAX_DELAY_MS = 60_000;
const WAHOO_STATUS_POLL_MAX_ATTEMPTS = 8;
const SUUNTO_STATUS_POLL_MIN_DELAY_MS = 10_000;
const WAITING_FOR_NEXT_UPLOAD_MESSAGE = 'Waiting before next upload...';

const RETRYABLE_WAHOO_STATUS_ERROR_CODES = new Set([
  'aborted',
  'deadline-exceeded',
  'resource-exhausted',
  'unavailable',
]);

type ServiceUploadStatus = 'queued' | 'uploading' | 'processing' | 'success' | 'duplicate' | 'failed';

interface ServiceUploadRow {
  id: string;
  file: File;
  name: string;
  filename: string;
  extension: string;
  sizeLabel: string;
  status: ServiceUploadStatus;
  attempts: number;
  progress: number;
  message: string | null;
  jobId?: string;
  uploadId?: string;
  expectedWorkoutTypeId?: number;
  providerUserId?: string;
  ownerUid?: string;
  destinationServiceName?: ServiceNames;
  statusCheckInProgress?: boolean;
}

interface SuuntoUploadResumeState {
  uploadId: string;
  providerUserId: string;
}

interface ServiceUploadResult {
  success: boolean;
  duplicate: boolean;
  pending?: boolean;
  uploadId?: string;
  expectedWorkoutTypeId?: number;
  providerUserId?: string;
  message?: string;
}

interface ServiceUploadCallableResponse {
  status?: string;
  code?: string;
  message?: string;
  uploadId?: string;
  expectedWorkoutTypeId?: unknown;
  providerUserId?: string;
  result?: {
    status?: string;
    code?: string;
    message?: string;
    uploadId?: string;
    expectedWorkoutTypeId?: unknown;
    providerUserId?: string;
  };
}

@Component({
  selector: 'app-upload-activity-to-service',
  templateUrl: './upload-activities-to-service.component.html',
  styleUrls: ['../upload-abstract.css', './upload-activities-to-service.component.css'],
  standalone: false
})

export class UploadActivitiesToServiceComponent extends UploadAbstractDirective implements OnDestroy {
  public data = inject(MAT_DIALOG_DATA, { optional: true });
  public dialogRef = inject(MatDialogRef<UploadActivitiesToServiceComponent>, { optional: true });
  private auth = inject(Auth);
  private analyticsService = inject(AppAnalyticsService);

  private functionsService = inject(AppFunctionsService);
  private rowIdCounter = 0;
  private readonly wahooStatusPollTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly wahooStatusChecksInProgress = new Set<string>();
  private readonly wahooStatusPollAttempts = new Map<string, number>();
  private isDestroyed = false;
  private _serviceName: ServiceNames = ServiceNames.SuuntoApp;

  @Input() set serviceName(value: ServiceNames) {
    const serviceName = value || ServiceNames.SuuntoApp;

    if (this._serviceName !== serviceName) {
      this.clearAllWahooStatusPolls();
      this.removeActiveUploadJobs();
      this.uploadRows.set([]);
    }

    this._serviceName = serviceName;
    this.destinationName = getProviderDisplayName(this._serviceName, 'destination');
    this.callableFunction = this._serviceName === ServiceNames.COROSAPI
      ? 'importActivityToCOROSAPI'
      : this._serviceName === ServiceNames.WahooAPI
        ? 'importActivityToWahooAPI'
        : 'importActivityToSuuntoApp';
  }

  get serviceName(): ServiceNames {
    return this._serviceName;
  }

  public destinationName = getProviderDisplayName(ServiceNames.SuuntoApp, 'destination');
  public callableFunction: FunctionName = 'importActivityToSuuntoApp';
  public uploadDelayMs = SERVICE_ACTIVITY_UPLOAD_DELAY_MS;
  public wahooStatusPollDelayMs = WAHOO_STATUS_POLL_DELAY_MS;
  public wahooStatusPollMaxDelayMs = WAHOO_STATUS_POLL_MAX_DELAY_MS;
  public wahooStatusPollMaxAttempts = WAHOO_STATUS_POLL_MAX_ATTEMPTS;
  public readonly displayedColumns = ['file', 'status', 'attempts', 'message', 'actions'];
  public readonly uploadRows = signal<ServiceUploadRow[]>([]);
  public readonly hasRows = computed(() => this.uploadRows().length > 0);
  public readonly failedRows = computed(() => this.uploadRows().filter((row) => row.status === 'failed' && row.extension === 'fit'));
  public readonly canRetryFailed = computed(() => this.failedRows().length > 0);
  public readonly uploadSummary = computed(() => {
    const rows = this.uploadRows();

    if (rows.length === 0) {
      return '';
    }

    const uploading = rows.filter((row) => row.status === 'uploading' || row.status === 'processing' || row.status === 'queued').length;
    const complete = rows.filter((row) => row.status === 'success' || row.status === 'duplicate').length;
    const failed = rows.filter((row) => row.status === 'failed').length;
    const parts = [`${complete}/${rows.length} done`];

    if (uploading > 0) {
      parts.push(`${uploading} active`);
    }

    if (failed > 0) {
      parts.push(`${failed} failed`);
    }

    return parts.join(' · ');
  });

  public readonly statusLabelMap: Record<ServiceUploadStatus, string> = {
    queued: 'Queued',
    uploading: 'Uploading',
    processing: 'Processing',
    success: 'Uploaded',
    duplicate: 'Already exists',
    failed: 'Failed',
  };

  public readonly statusIconMap: Record<ServiceUploadStatus, string> = {
    queued: 'schedule',
    uploading: 'sync',
    processing: 'sync',
    success: 'check_circle',
    duplicate: 'info',
    failed: 'error',
  };

  constructor() {
    super();

    if (this.data?.serviceName) {
      this.serviceName = this.data.serviceName;
    }
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    this.clearAllWahooStatusPolls();
    this.removeActiveUploadJobs();
  }

  async getFiles(event: any): Promise<void> {
    event.stopPropagation();
    event.preventDefault();

    if (this.isUploading) {
      this.clearUploadEvent(event);

      return;
    }

    if (!this.hasProAccess) {
      this.snackBar.open('This feature is available for Pro users.', 'OK', { duration: 5000 });
      this.clearUploadEvent(event);

      return;
    }

    const rawFiles = this.extractFilesFromEvent(event);
    const rows = rawFiles.map((file) => this.createUploadRow(file));
    this.uploadRows.update((currentRows) => [...currentRows, ...rows]);

    if (rows.length === 0) {
      this.clearUploadEvent(event);

      return;
    }

    this.hapticsService.selection();
    await this.processRows(rows.map((row) => row.id), true);
    this.clearUploadEvent(event);
  }

  async retryUpload(row: ServiceUploadRow): Promise<void> {
    if (this.isUploading || row.status !== 'failed' || row.extension !== 'fit') {
      return;
    }

    if (!this.isCurrentUploadRow(row)) return;
    this.hapticsService.selection();
    await this.processRows([row.id], true);
  }

  async retryFailedUploads(): Promise<void> {
    if (this.isUploading) {
      return;
    }

    const rows = this.failedRows().filter(row => this.isCurrentUploadRow(row));

    if (!rows.length) return;
    this.hapticsService.selection();
    await this.processRows(rows.map((row) => row.id), true);
  }

  async refreshUpload(row: ServiceUploadRow, automatic = false): Promise<void> {
    if (!this.isCurrentUploadRow(row)) {
      this.clearWahooStatusPoll(row.id);

      if (row.jobId) this.processingService.removeJob(row.jobId);

      return;
    }

    if (row.status !== 'processing'
      || !row.uploadId
      || !this.usesAsynchronousStatusPolling
      || (this.serviceName !== ServiceNames.WahooAPI && !row.providerUserId)
      || this.wahooStatusChecksInProgress.has(row.id)) {
      return;
    }

    if (!automatic) this.hapticsService.selection();
    const serviceName = this.serviceName;
    const ownerUid = this.auth.currentUser?.uid;
    this.clearWahooStatusPoll(row.id);
    this.wahooStatusChecksInProgress.add(row.id);
    this.wahooStatusPollAttempts.set(row.id, (this.wahooStatusPollAttempts.get(row.id) || 0) + 1);
    this.updateRow(row.id, { message: `Checking ${this.destinationName} processing status...`, statusCheckInProgress: true });

    try {
      const result = await this.getServiceUploadStatusResult(row);

      if (!this.isCurrentUploadRow(row) || serviceName !== this.serviceName || ownerUid !== this.auth.currentUser?.uid) return;

      if (result.pending) {
        this.scheduleNextWahooStatusPoll(
          row,
          result.message || `${this.destinationName} is still processing the activity.`,
        );

        return;
      }

      if (result.duplicate) {
        const message = result.message || `Activity already exists in ${this.destinationName}`;
        this.updateRow(row.id, { status: 'duplicate', progress: 100, message });
        this.processingService.updateJob(row.jobId || row.id, { status: 'duplicate', progress: 100, details: message });
        this.resetWahooStatusPolling(row.id);

        if (!automatic) this.hapticsService.warning();

        return;
      }

      const message = result.message || `Uploaded to ${this.destinationName}`;
      this.updateRow(row.id, { status: 'success', progress: 100, message });
      this.processingService.completeJob(row.jobId || row.id, message);
      this.resetWahooStatusPolling(row.id);

      if (!automatic) this.hapticsService.success();
    } catch (error) {
      if (!this.isCurrentUploadRow(row) || serviceName !== this.serviceName || ownerUid !== this.auth.currentUser?.uid) return;
      const message = this.getErrorMessage(error);
      this.logger.error(error);

      if (this.isRetryableWahooStatusError(error)) {
        this.scheduleNextWahooStatusPoll(
          row,
          message || `${this.destinationName} is temporarily unavailable.`,
          this.getWahooRetryAfterMs(error),
        );

        return;
      }

      this.updateRow(row.id, {
        status: 'failed',
        progress: 0,
        message,
        ...this.getUploadResumeStateUpdate(error),
      });
      this.processingService.failJob(row.jobId || row.id, message);
      this.resetWahooStatusPolling(row.id);

      if (!automatic) this.hapticsService.error();
    } finally {
      this.wahooStatusChecksInProgress.delete(row.id);

      if (!this.isCurrentUploadRow(row) || serviceName !== this.serviceName || ownerUid !== this.auth.currentUser?.uid) {
        if (row.jobId) this.processingService.removeJob(row.jobId);
      } else {
        this.updateRow(row.id, { statusCheckInProgress: false });
      }
    }
  }

  clearRows(): void {
    if (this.isUploading || !this.hasRows()) {
      return;
    }

    this.hapticsService.selection();
    this.clearAllWahooStatusPolls();
    this.removeActiveUploadJobs();
    this.uploadRows.set([]);
  }

  private removeActiveUploadJobs(): void {
    // These jobs only represent this view's monitoring. Removing a badge does
    // not cancel, fail, or confirm a provider upload that may still be running.
    for (const row of this.uploadRows()) {
      if (row.jobId && ['queued', 'uploading', 'processing'].includes(row.status)) {
        this.processingService.removeJob(row.jobId);
      }
    }
  }

  async processAndUploadFile(
    file: FileInterface,
    suuntoResumeState?: SuuntoUploadResumeState,
  ): Promise<ServiceUploadResult> {
    this.analyticsService.logEvent('upload_activity_to_service', { service: this.serviceName });

    if (file.extension !== 'fit') {
      throw new Error('Only FIT files are supported.');
    }

    if (!this.auth.currentUser) {
      throw new Error('User not logged in');
    }

    const ownerUid = this.auth.currentUser.uid;
    const serviceName = this.serviceName;

    const assertUploadContext = () => {
      if (this.isDestroyed || ownerUid !== this.auth.currentUser?.uid || serviceName !== this.serviceName) {
        throw new Error('The upload session has changed.');
      }
    };

    const isSuuntoResume = this.serviceName === ServiceNames.SuuntoApp && !!suuntoResumeState;
    let callablePayload: Record<string, unknown>;

    if (isSuuntoResume) {
      callablePayload = {
        resumeUploadId: suuntoResumeState.uploadId,
        resumeProviderUserId: suuntoResumeState.providerUserId,
        supportsPendingStatus: true,
      };
    } else {
      if (file.file.size > MAX_ACTIVITY_UPLOAD_TO_SERVICE_BYTES) {
        throw new Error(`Cannot upload activity because the size is greater than ${MAX_ACTIVITY_UPLOAD_TO_SERVICE_BYTES_LABEL}`);
      }

      const payload = await this.readFileAsArrayBuffer(file.file);

      if (payload.byteLength > MAX_ACTIVITY_UPLOAD_TO_SERVICE_BYTES) {
        throw new Error(`Cannot upload activity because the size is greater than ${MAX_ACTIVITY_UPLOAD_TO_SERVICE_BYTES_LABEL}`);
      }

      const base64String = this.arrayBufferToBase64(payload);
      callablePayload = this.serviceName === ServiceNames.WahooAPI
        ? {
          file: base64String,
          filename: file.name,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }
        : { file: base64String, ...(this.serviceName === ServiceNames.SuuntoApp ? { supportsPendingStatus: true } : {}) };
    }

    assertUploadContext();

    if (file.jobId) {
      this.processingService.updateJob(file.jobId, { progress: 50 });
    }

    const response = await this.functionsService.call<any, ServiceUploadCallableResponse>(
      this.callableFunction,
      callablePayload,
    );

    assertUploadContext();

    if (file.jobId) {
      this.processingService.updateJob(file.jobId, { progress: 100 });
    }

    this.logger.info(`${this.destinationName} upload response:`, response.data);

    const result = this.toServiceUploadResult(response.data, suuntoResumeState);

    if (result.duplicate) {
      const message = result.message || `Activity already exists in ${this.destinationName}`;

      if (file.jobId) {
        this.processingService.updateJob(file.jobId, { status: 'duplicate', progress: 100, details: message });
      }

      return { success: true, duplicate: true, message };
    }

    return result;
  }

  private async processRows(rowIds: string[], showSummary: boolean): Promise<void> {
    if (rowIds.length === 0) {
      return;
    }

    this.isUploading = true;

    try {
      this.markUploadableRowsQueued(rowIds);

      for (let index = 0; index < rowIds.length; index++) {
        const attemptedUpload = await this.processRow(rowIds[index]);

        if (attemptedUpload) {
          await this.waitBeforeNextUpload(rowIds, index + 1);
        }
      }
    } finally {
      this.isUploading = false;
    }

    if (showSummary) {
      this.showBatchSummary(rowIds);
    }
  }

  private async processRow(rowId: string): Promise<boolean> {
    const row = this.findRow(rowId);

    if (!row || row.status === 'uploading' || !this.isCurrentUploadRow(row)) {
      return false;
    }

    if (row.extension !== 'fit') {
      this.updateRow(row.id, {
        status: 'failed',
        progress: 0,
        message: 'Only FIT files are supported.',
      });

      return false;
    }

    const jobId = this.processingService.addJob('upload', `Uploading ${row.name}...`);
    this.resetWahooStatusPolling(row.id);
    const attempts = row.attempts + 1;
    this.updateRow(row.id, {
      jobId,
      attempts,
      status: 'uploading',
      progress: 0,
      message: null,
    });
    this.processingService.updateJob(jobId, { status: 'processing', progress: 0 });

    try {
      const result = this.usesAsynchronousStatusPolling && this.serviceName !== ServiceNames.SuuntoApp && row.uploadId
        ? await this.getServiceUploadStatusResult(row)
        : await this.processAndUploadFile(
          this.toFileItem(row, jobId),
          row.uploadId && row.providerUserId
            ? { uploadId: row.uploadId, providerUserId: row.providerUserId }
            : undefined,
        );

      const completedRow = this.findRow(rowId);

      if (!completedRow || !this.isCurrentUploadRow(row)) {
        return true;
      }

      if (result.duplicate) {
        const message = result.message || `Activity already exists in ${this.destinationName}`;
        this.updateRow(row.id, {
          status: 'duplicate',
          progress: 100,
          message,
        });
        this.processingService.updateJob(jobId, { status: 'duplicate', progress: 100, details: message });

        return true;
      }

      if (result.pending) {
        const message = result.message || `${this.destinationName} is processing the activity.`;
        this.updateRow(row.id, {
          status: 'processing',
          progress: 75,
          message,
          uploadId: result.uploadId || row.uploadId,
          expectedWorkoutTypeId: result.expectedWorkoutTypeId ?? row.expectedWorkoutTypeId,
          providerUserId: result.providerUserId || row.providerUserId,
        });
        this.processingService.updateJob(jobId, { status: 'processing', progress: 75, details: message });
        this.startWahooStatusPolling(row.id);

        return true;
      }

      const message = result.message || `Uploaded to ${this.destinationName}`;
      this.updateRow(row.id, {
        status: 'success',
        progress: 100,
        message,
      });
      this.processingService.completeJob(jobId, message);

      return true;
    } catch (error: unknown) {
      if (!this.isCurrentUploadRow(row)) return false;
      this.logger.error(error);
      const message = this.getErrorMessage(error);
      const resumeStateUpdate = this.getUploadResumeStateUpdate(error);
      this.updateRow(row.id, {
        status: 'failed',
        progress: 0,
        message,
        ...resumeStateUpdate,
      });
      this.processingService.failJob(jobId, message);

      return true;
    } finally {
      if (!this.isCurrentUploadRow(row)) this.processingService.removeJob(jobId);
    }
  }

  private markUploadableRowsQueued(rowIds: string[]): void {
    const rowIdSet = new Set(rowIds);
    this.uploadRows.update((rows) => rows.map((row) => {
      if (!rowIdSet.has(row.id) || row.extension !== 'fit') {
        return row;
      }

      return {
        ...row,
        status: 'queued',
        message: null,
        progress: 0,
      };
    }));
  }

  private toFileItem(row: ServiceUploadRow, jobId: string): FileInterface {
    return {
      file: row.file,
      name: row.name,
      extension: row.extension,
      filename: row.filename,
      jobId,
      status: UPLOAD_STATUS.PROCESSING,
    };
  }

  private createUploadRow(file: File): ServiceUploadRow {
    const name = file.name || 'activity.fit';
    const extension = this.getExtension(name);
    const filename = this.getFilename(name);
    const isFitFile = extension === 'fit';

    return {
      id: `service-upload-${Date.now()}-${this.rowIdCounter++}`,
      file,
      name,
      filename,
      extension,
      sizeLabel: this.formatFileSize(file.size),
      status: isFitFile ? 'queued' : 'failed',
      attempts: 0,
      progress: 0,
      message: isFitFile ? null : 'Only FIT files are supported.',
      ownerUid: this.auth.currentUser?.uid,
      destinationServiceName: this.serviceName,
    };
  }

  private updateRow(rowId: string, updates: Partial<Omit<ServiceUploadRow, 'id' | 'file'>>): void {
    this.uploadRows.update((rows) => rows.map((row) => row.id === rowId ? { ...row, ...updates } : row));
  }

  private startWahooStatusPolling(rowId: string): void {
    this.resetWahooStatusPolling(rowId);
    this.scheduleWahooStatusPoll(rowId);
  }

  private scheduleNextWahooStatusPoll(
    row: ServiceUploadRow,
    message: string,
    retryAfterMs?: number,
  ): void {
    const delayMs = this.scheduleWahooStatusPoll(row.id, retryAfterMs);

    const details = delayMs === undefined
      ? `${message} Automatic status checks are paused to avoid rate limits. Use Check status again.`
      : `${message} Checking again in ${this.formatWahooStatusPollDelay(delayMs)}.`;

    this.updateRow(row.id, { message: details });
    this.processingService.updateJob(row.jobId || row.id, { status: 'processing', progress: 75, details });
  }

  private scheduleWahooStatusPoll(rowId: string, retryAfterMs?: number): number | undefined {
    const row = this.findRow(rowId);

    if (this.isDestroyed
      || !this.usesAsynchronousStatusPolling
      || row?.status !== 'processing'
      || !row.uploadId
      || (this.serviceName !== ServiceNames.WahooAPI && !row.providerUserId)
      || !this.isCurrentUploadRow(row)) {
      return undefined;
    }

    const pollAttemptCount = this.wahooStatusPollAttempts.get(rowId) || 0;

    if (pollAttemptCount >= this.wahooStatusPollMaxAttempts) {
      return undefined;
    }

    this.clearWahooStatusPoll(rowId);

    const exponentialDelayMs = Math.min(
      (this.serviceName === ServiceNames.SuuntoApp
        ? Math.max(SUUNTO_STATUS_POLL_MIN_DELAY_MS, this.wahooStatusPollDelayMs)
        : this.wahooStatusPollDelayMs) * (2 ** pollAttemptCount),
      this.wahooStatusPollMaxDelayMs,
    );

    const delayMs = retryAfterMs === undefined
      ? exponentialDelayMs
      : Math.max(exponentialDelayMs, retryAfterMs);

    const timer = setTimeout(() => {
      this.wahooStatusPollTimers.delete(rowId);
      const currentRow = this.findRow(rowId);

      if (currentRow) {
        void this.refreshUpload(currentRow, true);
      }
    }, delayMs);

    this.wahooStatusPollTimers.set(rowId, timer);

    return delayMs;
  }

  private clearWahooStatusPoll(rowId: string): void {
    const timer = this.wahooStatusPollTimers.get(rowId);

    if (timer !== undefined) {
      clearTimeout(timer);
      this.wahooStatusPollTimers.delete(rowId);
    }
  }

  private clearAllWahooStatusPolls(): void {
    this.wahooStatusPollTimers.forEach((timer) => clearTimeout(timer));
    this.wahooStatusPollTimers.clear();
    this.wahooStatusPollAttempts.clear();
    this.wahooStatusChecksInProgress.clear();
  }

  private resetWahooStatusPolling(rowId: string): void {
    this.clearWahooStatusPoll(rowId);
    this.wahooStatusPollAttempts.delete(rowId);
    this.wahooStatusChecksInProgress.delete(rowId);
  }

  private formatWahooStatusPollDelay(delayMs: number): string {
    const seconds = Math.ceil(delayMs / 1000);

    return `${seconds} second${seconds === 1 ? '' : 's'}`;
  }

  private isRetryableWahooStatusError(error: unknown): boolean {
    const retryMode = (error as { details?: { retryMode?: unknown } } | null)?.details?.retryMode;

    if (retryMode === 'restart' || retryMode === 'none') return false;

    const code = `${(error as { code?: unknown } | null)?.code || ''}`
      .trim()
      .toLowerCase()
      .replace(/^functions\//, '');

    return RETRYABLE_WAHOO_STATUS_ERROR_CODES.has(code);
  }

  private async getServiceUploadStatusResult(
    row: Pick<ServiceUploadRow, 'uploadId' | 'expectedWorkoutTypeId' | 'providerUserId'>,
  ): Promise<ServiceUploadResult> {
    if (!row.uploadId) {
      throw new Error(`Missing ${this.destinationName} upload identifier.`);
    }

    if (this.serviceName === ServiceNames.SuuntoApp) {
      const response = await this.functionsService.call<unknown, ServiceUploadCallableResponse>(
        'importActivityToSuuntoApp', {
          resumeUploadId: row.uploadId,
          resumeProviderUserId: row.providerUserId,
          supportsPendingStatus: true,
        },
      );

      return this.toServiceUploadResult(response.data, row);
    }

    const callableFunction: FunctionName = this.serviceName === ServiceNames.COROSAPI
      ? 'getCOROSAPIWorkoutFileUploadStatus'
      : 'getWahooAPIWorkoutFileUploadStatus';

    const payload = this.serviceName === ServiceNames.COROSAPI
      ? { uploadId: row.uploadId, providerUserId: row.providerUserId }
      : {
        uploadId: row.uploadId,
        ...(row.expectedWorkoutTypeId !== undefined
          ? { expectedWorkoutTypeId: row.expectedWorkoutTypeId }
          : {}),
      };

    const response = await this.functionsService.call<any, ServiceUploadCallableResponse>(
      callableFunction,
      payload,
    );

    return this.toServiceUploadResult(response.data, row);
  }

  private getWahooRetryAfterMs(error: unknown): number | undefined {
    const details = (error as { details?: unknown } | null)?.details;

    if (!details || typeof details !== 'object') {
      return undefined;
    }

    const retryAfterSeconds = Number((details as { retryAfterSeconds?: unknown }).retryAfterSeconds);

    if (!Number.isFinite(retryAfterSeconds) || retryAfterSeconds < 0) {
      return undefined;
    }

    return Math.ceil(retryAfterSeconds * 1000);
  }

  private findRow(rowId: string): ServiceUploadRow | undefined {
    return this.uploadRows().find((row) => row.id === rowId);
  }

  private isCurrentUploadRow(row: ServiceUploadRow): boolean {
    return !this.isDestroyed && !!this.auth.currentUser && !!this.findRow(row.id)
      && (row.ownerUid === undefined || row.ownerUid === this.auth.currentUser.uid)
      && (row.destinationServiceName === undefined || row.destinationServiceName === this.serviceName);
  }

  private async waitBeforeNextUpload(rowIds: string[], startIndex: number): Promise<void> {
    const nextRow = this.findNextUploadableRow(rowIds, startIndex);

    if (!nextRow || this.uploadDelayMs <= 0) {
      return;
    }

    this.updateRow(nextRow.id, {
      message: WAITING_FOR_NEXT_UPLOAD_MESSAGE,
    });
    await this.sleep(this.uploadDelayMs);

    const latestNextRow = this.findRow(nextRow.id);

    if (latestNextRow?.status === 'queued' && latestNextRow.message === WAITING_FOR_NEXT_UPLOAD_MESSAGE) {
      this.updateRow(nextRow.id, { message: null });
    }
  }

  private findNextUploadableRow(rowIds: string[], startIndex: number): ServiceUploadRow | undefined {
    for (let index = startIndex; index < rowIds.length; index++) {
      const row = this.findRow(rowIds[index]);

      if (row?.extension === 'fit') {
        return row;
      }
    }

    return undefined;
  }

  private showBatchSummary(rowIds: string[]): void {
    const rows = this.uploadRows().filter((row) => rowIds.includes(row.id) && this.isCurrentUploadRow(row));

    if (rows.length === 0) {
      return;
    }

    const successfulUploads = rows.filter((row) => row.status === 'success').length;
    const duplicateUploads = rows.filter((row) => row.status === 'duplicate').length;
    const pendingUploads = rows.filter((row) => row.status === 'processing').length;
    const failedUploads = rows.filter((row) => row.status === 'failed').length;

    let message = '';

    if (rows.length === 1) {
      if (duplicateUploads === 1) {
        message = 'Activity already exists';
      } else if (pendingUploads === 1) {
        message = `${this.destinationName} is processing the activity`;
      } else if (successfulUploads === 1) {
        message = 'Successfully uploaded';
      } else {
        message = 'Upload failed';
      }
    } else {
      const parts = [];

      if (successfulUploads > 0) parts.push(`${successfulUploads} successful`);

      if (duplicateUploads > 0) parts.push(`${duplicateUploads} already exist`);

      if (pendingUploads > 0) parts.push(`${pendingUploads} processing`);

      if (failedUploads > 0) parts.push(`${failedUploads} failed`);
      message = `Processed ${rows.length} files: ${parts.join(', ')}`;
    }

    this.snackBar.open(message, 'OK', { duration: 5000 });

    if (failedUploads > 0) this.hapticsService.error();
    else if (pendingUploads === 0 && successfulUploads > 0) this.hapticsService.success();
    else if (pendingUploads === 0 && duplicateUploads > 0) this.hapticsService.warning();
  }

  private readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const fileReader = new FileReader();
      fileReader.onload = () => {
        if (fileReader.result instanceof ArrayBuffer) {
          resolve(fileReader.result);

          return;
        }

        reject(new Error('Could not read FIT file.'));
      };

      fileReader.onerror = () => reject(new Error('Could not read FIT file.'));
      fileReader.readAsArrayBuffer(file);
    });
  }

  private sleep(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';

    for (let index = 0; index < bytes.length; index += BASE64_CHUNK_SIZE) {
      const chunk = bytes.subarray(index, index + BASE64_CHUNK_SIZE);
      binary += String.fromCharCode(...chunk);
    }

    return btoa(binary);
  }

  private extractFilesFromEvent(event: any): File[] {
    const targetFiles = event.target?.files;

    if (targetFiles?.length > 0) {
      return Array.from(targetFiles);
    }

    const transferFiles = event.dataTransfer?.files;

    if (transferFiles?.length > 0) {
      return Array.from(transferFiles);
    }

    return [];
  }

  private clearUploadEvent(event: any): void {
    this.removeDragState(event.currentTarget);
    this.removeDragState(event.target);

    if (event.dataTransfer?.items) {
      event.dataTransfer.items.clear();
    } else if (event.dataTransfer) {
      event.dataTransfer.clearData();
    }

    if (event.target && typeof event.target.value !== 'undefined') {
      event.target.value = '';
    }
  }

  private removeDragState(target: unknown): void {
    if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
      target.classList.remove('drag');
    }
  }

  private getExtension(name: string): string {
    return name.includes('.') ? name.split('.').pop()?.toLowerCase() || '' : '';
  }

  private getFilename(name: string): string {
    if (!name.includes('.')) {
      return name;
    }

    const parts = name.split('.');
    parts.pop();

    return parts.join('.') || name;
  }

  private formatFileSize(size: number): string {
    if (size >= 1024 * 1024) {
      return `${(size / 1024 / 1024).toFixed(1)} MB`;
    }

    if (size >= 1024) {
      return `${Math.round(size / 1024)} KB`;
    }

    return `${size} B`;
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }

    if (typeof error === 'string') {
      return error;
    }

    const message = (error as { message?: unknown; error?: unknown } | null)?.message
      || (error as { error?: unknown } | null)?.error;

    return typeof message === 'string' ? message : 'Unknown error';
  }

  private getSuuntoResumeStateUpdate(
    error: unknown,
  ): Pick<ServiceUploadRow, 'uploadId' | 'providerUserId'> | Record<string, never> {
    if (this.serviceName !== ServiceNames.SuuntoApp) {
      return {};
    }

    const details = (error as { details?: unknown } | null)?.details;

    if (!details || typeof details !== 'object') {
      return {};
    }

    const retryMode = `${(details as { retryMode?: unknown }).retryMode || ''}`.trim();
    const uploadId = `${(details as { resumeUploadId?: unknown }).resumeUploadId || ''}`.trim();
    const providerUserId = `${(details as { resumeProviderUserId?: unknown }).resumeProviderUserId || ''}`.trim();

    if (retryMode === 'resume' && uploadId && providerUserId) {
      return { uploadId, providerUserId };
    }

    if (retryMode && retryMode !== 'resume') {
      return { uploadId: undefined, providerUserId: undefined };
    }

    return {};
  }

  private getUploadResumeStateUpdate(
    error: unknown,
  ): Pick<ServiceUploadRow, 'uploadId' | 'expectedWorkoutTypeId' | 'providerUserId'> | Record<string, never> {
    return this.serviceName === ServiceNames.SuuntoApp
      ? this.getSuuntoResumeStateUpdate(error)
      : this.getAsynchronousUploadStateUpdate(error);
  }

  private getAsynchronousUploadStateUpdate(
    error: unknown,
  ): Pick<ServiceUploadRow, 'uploadId' | 'expectedWorkoutTypeId' | 'providerUserId'> | Record<string, never> {
    const details = (error as { details?: unknown } | null)?.details;

    if (!details || typeof details !== 'object') {
      return {};
    }

    const retryMode = `${(details as { retryMode?: unknown }).retryMode || ''}`.trim();

    if (retryMode === 'restart') {
      return { uploadId: undefined, expectedWorkoutTypeId: undefined, providerUserId: undefined };
    }

    if (this.serviceName === ServiceNames.WahooAPI && retryMode === 'resume') {
      const uploadId = `${(details as { resumeUploadId?: unknown }).resumeUploadId || ''}`.trim();

      const expectedWorkoutTypeId = this.normalizeExpectedWorkoutTypeId(
        (details as { expectedWorkoutTypeId?: unknown }).expectedWorkoutTypeId,
      );

      return uploadId
        ? { uploadId, expectedWorkoutTypeId, providerUserId: undefined }
        : {};
    }

    if (this.serviceName === ServiceNames.COROSAPI && retryMode === 'resume') {
      const uploadId = `${(details as { resumeUploadId?: unknown }).resumeUploadId || ''}`.trim();
      const providerUserId = `${(details as { resumeProviderUserId?: unknown }).resumeProviderUserId || ''}`.trim();

      return uploadId && providerUserId ? { uploadId, providerUserId } : {};
    }

    return {};
  }

  private toServiceUploadResult(
    response: ServiceUploadCallableResponse | undefined,
    resumeState?: Pick<ServiceUploadRow, 'uploadId' | 'expectedWorkoutTypeId' | 'providerUserId'>,
  ): ServiceUploadResult {
    const responseCode = response?.code || response?.result?.code;
    const responseMessage = response?.message || response?.result?.message;
    const responseStatus = `${response?.status || response?.result?.status || ''}`.trim().toLowerCase();
    const uploadId = response?.uploadId || response?.result?.uploadId || resumeState?.uploadId;

    const expectedWorkoutTypeId = this.normalizeExpectedWorkoutTypeId(
      response?.expectedWorkoutTypeId
        ?? response?.result?.expectedWorkoutTypeId
        ?? resumeState?.expectedWorkoutTypeId,
    );

    const providerUserId = response?.providerUserId || response?.result?.providerUserId || resumeState?.providerUserId;

    if (responseCode === 'ALREADY_EXISTS') {
      return { success: true, duplicate: true, message: responseMessage };
    }

    if (responseStatus === 'pending' || responseStatus === 'processing') {
      if (this.usesAsynchronousStatusPolling
        && (!uploadId
          || (this.serviceName !== ServiceNames.WahooAPI && !providerUserId))) {
        throw new Error(`${this.destinationName} returned an incomplete upload status.`);
      }

      return {
        success: false,
        duplicate: false,
        pending: true,
        uploadId,
        expectedWorkoutTypeId,
        providerUserId,
        message: responseMessage,
      };
    }

    if (this.usesAsynchronousStatusPolling && responseStatus !== 'success'
      && !(this.serviceName === ServiceNames.SuuntoApp && responseStatus === 'ok')) {
      throw new Error(`${this.destinationName} returned an invalid upload status.`);
    }

    return {
      success: true,
      duplicate: false,
      message: responseMessage || `Uploaded to ${this.destinationName}`,
    };
  }

  private normalizeExpectedWorkoutTypeId(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isInteger(value)
      ? value
      : undefined;
  }

  private get usesAsynchronousStatusPolling(): boolean {
    return this.serviceName === ServiceNames.WahooAPI || this.serviceName === ServiceNames.COROSAPI || this.serviceName === ServiceNames.SuuntoApp;
  }
}
