import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UploadActivitiesComponent } from './upload-activities.component';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { AppEventService } from '../../../services/app.event.service';
import { AppFitUploadService } from '../../../services/app.fit-upload.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { AppProcessingService } from '../../../services/app.processing.service';
import { LoggerService } from '../../../services/logger.service';
import { BrowserCompatibilityService } from '../../../services/browser.compatibility.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { UPLOAD_STATUS } from '../upload-status/upload.status';
import { USAGE_LIMITS } from '@shared/limits';
import { UploadError } from '../../../services/upload-error';
import { Subject } from 'rxjs';
import { isUploadErrorUserActionHandled } from '../../../services/upload-error';
import { requireTestElement } from '../../../test-support/dom-elements';

describe('UploadActivitiesComponent', () => {
  let component: UploadActivitiesComponent;
  let fixture: ComponentFixture<UploadActivitiesComponent>;

  let authServiceMock: any;
  let eventServiceMock: any;
  let fitUploadServiceMock: any;
  let userServiceMock: any;
  let analyticsServiceMock: any;
  let processingServiceMock: any;
  let browserCompatibilityServiceMock: any;
  let loggerMock: any;
  let snackBarMock: any;
  let hapticsServiceMock: any;

  beforeEach(async () => {
    authServiceMock = {
      getUser: vi.fn().mockResolvedValue({ uid: 'u1' }),
      currentUser: { uid: 'u1' },
      signOut: vi.fn().mockResolvedValue(undefined),
    };
    eventServiceMock = {
      getEventCount: vi.fn().mockResolvedValue(5),
    };
    fitUploadServiceMock = {
      uploadActivityFile: vi.fn().mockResolvedValue({
        eventId: 'event-1',
        activitiesCount: 1,
        uploadLimit: 10,
        uploadCountAfterWrite: 6,
      }),
    };
    userServiceMock = {
      hasProAccessSignal: vi.fn().mockReturnValue(false),
      getSubscriptionRole: vi.fn().mockResolvedValue('free'),
    };
    analyticsServiceMock = {
      logEvent: vi.fn(),
    };
    processingServiceMock = {
      addJob: vi.fn().mockReturnValue('job-id'),
      updateJob: vi.fn(),
      completeJob: vi.fn(),
      failJob: vi.fn(),
    };
    browserCompatibilityServiceMock = {
      checkCompressionSupport: vi.fn().mockReturnValue(true),
    };
    loggerMock = {
      log: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
    };
    snackBarMock = { open: vi.fn() };
    hapticsServiceMock = {
      selection: vi.fn(),
      success: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [UploadActivitiesComponent],
      providers: [
        { provide: AppAuthService, useValue: authServiceMock },
        { provide: AppEventService, useValue: eventServiceMock },
        { provide: AppFitUploadService, useValue: fitUploadServiceMock },
        { provide: AppUserService, useValue: userServiceMock },
        { provide: AppAnalyticsService, useValue: analyticsServiceMock },
        { provide: AppProcessingService, useValue: processingServiceMock },
        { provide: BrowserCompatibilityService, useValue: browserCompatibilityServiceMock },
        { provide: LoggerService, useValue: loggerMock },
        { provide: MatSnackBar, useValue: snackBarMock },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        { provide: Router, useValue: { navigate: vi.fn() } },
        { provide: AppHapticsService, useValue: hapticsServiceMock },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(UploadActivitiesComponent);
    component = fixture.componentInstance;
  });

  function mockFileReaderResult(result: ArrayBuffer): void {
    const mockFileReader = {
      result,
      onload: null as any,
      onerror: null as any,
      readAsArrayBuffer: vi.fn().mockImplementation(function () {
        this.onload?.();
      }),
    };

    vi.spyOn(globalThis as any, 'FileReader').mockImplementation(() => mockFileReader);
  }

  function makeUploadFile(name: string, extension: string) {
    return {
      file: new File(['abc'], name),
      name,
      extension,
      filename: name.replace(/\.[^/.]+$/, ''),
      status: UPLOAD_STATUS.PROCESSING,
    } as any;
  }

  function mockFileReaderError(error: DOMException | null = null): void {
    const mockFileReader = {
      error,
      result: null as any,
      onload: null as any,
      onerror: null as any,
      readAsArrayBuffer: vi.fn().mockImplementation(function () {
        this.onerror?.();
      }),
    };

    vi.spyOn(globalThis as any, 'FileReader').mockImplementation(() => mockFileReader);
  }

  it('should initialize user and upload limits on init', async () => {
    await component.ngOnInit();

    expect(authServiceMock.getUser).toHaveBeenCalled();
    expect(eventServiceMock.getEventCount).toHaveBeenCalledWith({ uid: 'u1' });
    expect(component.uploadCount).toBe(5);
    expect(component.uploadLimit).toBe(USAGE_LIMITS.free);
  });

  it('should render a custom upload label when provided', async () => {
    component.uploadLabel = 'Upload first activity';

    await component.ngOnInit();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Upload first activity');
    expect(fixture.nativeElement.textContent).not.toContain('remaining');
  });

  it('should show remaining uploads with a custom label when requested', async () => {
    component.uploadLabel = 'Upload first activity';
    component.showRemainingCountWithCustomLabel = true;

    await component.ngOnInit();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Upload first activity');
    expect(fixture.nativeElement.textContent).toContain(`${USAGE_LIMITS.free - 5} remaining`);
  });

  it('should use the prompt action Material styling when embedded in a prompt', async () => {
    component.uploadLabel = 'Upload first activity';
    component.promptAction = true;
    component.showUploadIcon = true;

    await component.ngOnInit();
    fixture.detectChanges();

    const button = requireTestElement(fixture.nativeElement.querySelector('button'), HTMLButtonElement);

    expect(button.classList.contains('qs-mat-primary')).toBe(true);
    expect(button.classList.contains('prompt-action')).toBe(true);
    expect(button.classList.contains('upload-cta')).toBe(false);
    expect(button.querySelector('.upload-button-content mat-icon')?.textContent?.trim()).toBe('upload_file');
  });

  it('should support full-width prompt actions when requested', async () => {
    component.uploadLabel = 'Upload activity';
    component.promptAction = true;
    component.fullWidth = true;

    await component.ngOnInit();
    fixture.detectChanges();

    const button = requireTestElement(fixture.nativeElement.querySelector('button'), HTMLButtonElement);

    expect(button.classList.contains('full-width-action')).toBe(true);
  });

  it('should manage drag state without inline event handlers', () => {
    const dropzone = document.createElement('div');
    const dragOverEvent = new Event('dragover', { cancelable: true }) as DragEvent;
    const dragLeaveEvent = new Event('dragleave', { cancelable: true }) as DragEvent;
    Object.defineProperty(dragOverEvent, 'currentTarget', { value: dropzone });
    Object.defineProperty(dragLeaveEvent, 'currentTarget', { value: dropzone });
    const dragOverStopPropagation = vi.spyOn(dragOverEvent, 'stopPropagation');
    const dragLeaveStopPropagation = vi.spyOn(dragLeaveEvent, 'stopPropagation');

    component.handleDragOver(dragOverEvent);

    expect(dragOverEvent.defaultPrevented).toBe(true);
    expect(dragOverStopPropagation).toHaveBeenCalledTimes(1);
    expect(dropzone.classList.contains('drag')).toBe(true);

    component.handleDragLeave(dragLeaveEvent);

    expect(dragLeaveEvent.defaultPrevented).toBe(true);
    expect(dragLeaveStopPropagation).toHaveBeenCalledTimes(1);
    expect(dropzone.classList.contains('drag')).toBe(false);
  });

  it('should skip upload count checks for pro users', async () => {
    component.user = { uid: 'u1' } as any;
    userServiceMock.hasProAccessSignal.mockReturnValueOnce(true);

    await component.calculateRemainingUploads();

    expect(eventServiceMock.getEventCount).not.toHaveBeenCalled();
    expect(component.uploadCount).toBeNull();
    expect(component.uploadLimit).toBeNull();
  });

  it('should skip upload count when auth user does not match component user', async () => {
    component.user = { uid: 'u1' } as any;
    authServiceMock.currentUser = { uid: 'u2' };

    await component.calculateRemainingUploads();

    expect(eventServiceMock.getEventCount).not.toHaveBeenCalled();
    expect(userServiceMock.getSubscriptionRole).not.toHaveBeenCalled();
  });

  it('should swallow permission-denied when auth transitions away mid-count', async () => {
    component.user = { uid: 'u1' } as any;
    eventServiceMock.getEventCount.mockImplementation(async () => {
      authServiceMock.currentUser = null;
      throw { code: 'permission-denied' };
    });

    await expect(component.calculateRemainingUploads()).resolves.toBeUndefined();

    expect(loggerMock.warn).toHaveBeenCalledWith(
      '[UploadActivitiesComponent] Skipping upload count during auth transition',
      { requestedUid: 'u1', authUid: null },
    );
    expect(userServiceMock.getSubscriptionRole).not.toHaveBeenCalled();
  });

  it('should rethrow permission-denied when auth user is still current', async () => {
    component.user = { uid: 'u1' } as any;
    const error = { code: 'permission-denied' };
    eventServiceMock.getEventCount.mockRejectedValue(error);

    await expect(component.calculateRemainingUploads()).rejects.toBe(error);
  });

  it('should reject unsupported files', async () => {
    await expect(component.processAndUploadFile(makeUploadFile('activity.csv', 'csv')))
      .rejects.toThrow('Only FIT, GPX, TCX, JSON, and SML files are supported.');
  });

  it('offers route upload without retrying the file or overwriting the actionable snackbar', async () => {
    await component.ngOnInit();
    mockFileReaderResult(new ArrayBuffer(20));
    browserCompatibilityServiceMock.checkCompressionSupport.mockReturnValue(false);
    const routeError = new UploadError('Use route upload', 400, 'route_file_in_activity_upload');
    fitUploadServiceMock.uploadActivityFile.mockRejectedValue(routeError);
    const action = new Subject<void>();
    snackBarMock.open.mockReturnValue({ onAction: () => action });
    await component.getFiles({
      stopPropagation: vi.fn(), preventDefault: vi.fn(), target: { files: [new File(['route'], 'route.gpx')], value: 'file' },
    });
    expect(isUploadErrorUserActionHandled(routeError)).toBe(true);
    expect(snackBarMock.open).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('select the file there'), 'Upload as route', { duration: 10000 },
    );
    expect(fitUploadServiceMock.uploadActivityFile).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(Router).navigate).not.toHaveBeenCalled();
    const before = hapticsServiceMock.selection.mock.calls.length;
    action.next();
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledExactlyOnceWith(['/routes']);
    expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(before + 1);
    action.next();
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledTimes(1);
  });

  it.each(['account-change', 'destroy'])('ignores the route upload action after %s', async change => {
    mockFileReaderResult(new ArrayBuffer(4));
    fitUploadServiceMock.uploadActivityFile.mockRejectedValue(new UploadError('Use routes', 400, 'route_file_in_activity_upload'));
    const action = new Subject<void>();
    snackBarMock.open.mockReturnValue({ onAction: () => action });
    await expect(component.processAndUploadFile(makeUploadFile('course.fit', 'fit'))).rejects.toBeInstanceOf(UploadError);

    if (change === 'destroy') fixture.destroy();
    else authServiceMock.currentUser = { uid: 'other-user' };
    action.next();
    expect(TestBed.inject(Router).navigate).not.toHaveBeenCalled();
    expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
  });

  it('shows the route action after a mixed failure batch finishes, not while files are still uploading', async () => {
    await component.ngOnInit();
    mockFileReaderResult(new ArrayBuffer(20));
    const routeError = new UploadError('Use route upload', 400, 'route_file_in_activity_upload');
    let rejectSecond!: (error: UploadError) => void;
    fitUploadServiceMock.uploadActivityFile.mockRejectedValueOnce(routeError)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSecond = reject; }));
    const action = new Subject<void>();
    snackBarMock.open.mockReturnValue({ onAction: () => action });

    const pending = component.getFiles({
      stopPropagation: vi.fn(), preventDefault: vi.fn(),
      target: { files: [new File(['route'], 'course.fit'), new File(['bad'], 'bad.fit')], value: 'file' },
    });

    await vi.waitFor(() => expect(fitUploadServiceMock.uploadActivityFile).toHaveBeenCalledTimes(2));
    expect(snackBarMock.open).not.toHaveBeenCalledWith(expect.any(String), 'Upload as route', expect.anything());
    rejectSecond(new UploadError('Could not parse file', 400, 'invalid_upload'));
    await pending;
    expect(snackBarMock.open).toHaveBeenLastCalledWith(
      expect.stringContaining('select the file there'), 'Upload as route', { duration: 10000 },
    );
    action.next();
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledExactlyOnceWith(['/routes']);
    const actionCount = snackBarMock.open.mock.calls.filter(([, label]) => label === 'Upload as route').length;
    await component.getFiles({
      stopPropagation: vi.fn(), preventDefault: vi.fn(),
      target: { files: [new File(['fit'], 'workout.fit')], value: 'file' },
    });
    expect(snackBarMock.open.mock.calls.filter(([, label]) => label === 'Upload as route')).toHaveLength(actionCount);
  });

  it('waits for overlapping upload batches before showing the route action', async () => {
    mockFileReaderResult(new ArrayBuffer(20));
    let rejectFirst!: (error: UploadError) => void;
    let resolveSecond!: (result: { eventId: string }) => void;
    fitUploadServiceMock.uploadActivityFile
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));
    const action = new Subject<void>();
    snackBarMock.open.mockReturnValue({ onAction: () => action });

    const fileEvent = (name: string) => ({
      stopPropagation: vi.fn(), preventDefault: vi.fn(),
      target: { files: [new File(['fit'], name)], value: 'file' },
    });

    const first = component.getFiles(fileEvent('course.fit'));
    const second = component.getFiles(fileEvent('workout.fit'));
    await vi.waitFor(() => expect(fitUploadServiceMock.uploadActivityFile).toHaveBeenCalledTimes(2));
    rejectFirst(new UploadError('Use route upload', 400, 'route_file_in_activity_upload'));
    await first;
    expect(snackBarMock.open).not.toHaveBeenCalledWith(expect.any(String), 'Upload as route', expect.anything());
    resolveSecond({ eventId: 'workout' });
    await second;
    expect(snackBarMock.open).toHaveBeenLastCalledWith(
      expect.stringContaining('select the file there'), 'Upload as route', { duration: 10000 },
    );
  });

  it('should upload fit files through AppFitUploadService', async () => {
    component.user = { uid: 'u1' } as any;
    mockFileReaderResult(new Uint8Array([1, 2, 3]).buffer);

    const result = await component.processAndUploadFile(makeUploadFile('run.fit', 'fit'));

    expect(analyticsServiceMock.logEvent).toHaveBeenCalledWith('upload_file', { method: 'fit' });
    expect(fitUploadServiceMock.uploadActivityFile).toHaveBeenCalledWith(
      new Uint8Array([1, 2, 3]).buffer,
      'fit',
      'run.fit',
    );
    expect(result.eventId).toBe('event-1');
  });

  it('should emit activityUploadComplete after a successful upload batch', async () => {
    component.user = { uid: 'u1' } as any;
    const uploadCompleteSpy = vi.fn();
    component.activityUploadComplete.subscribe(uploadCompleteSpy);
    mockFileReaderResult(new Uint8Array([1, 2, 3]).buffer);

    const fileInputEvent = {
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
      target: {
        files: [makeUploadFile('run.fit', 'fit').file],
        value: 'run.fit',
      },
    };

    await component.getFiles(fileInputEvent);

    expect(uploadCompleteSpy).toHaveBeenCalled();
    expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
    expect(hapticsServiceMock.success).toHaveBeenCalledOnce();
  });

  it('keeps a recovered upload successful when refreshing the free allowance fails', async () => {
    await component.ngOnInit();
    mockFileReaderResult(new Uint8Array([1, 2, 3]).buffer);
    fitUploadServiceMock.uploadActivityFile.mockResolvedValueOnce({ eventId: 'recovered' });
    let rejectRefresh!: (error: Error) => void;
    eventServiceMock.getEventCount.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectRefresh = reject;
    }));
    const completed = vi.fn();
    component.activityUploadComplete.subscribe(completed);

    await component.getFiles({
      stopPropagation: vi.fn(), preventDefault: vi.fn(),
      target: { files: [new File(['fit'], 'run.fit')], value: 'run.fit' },
    });

    expect(completed).toHaveBeenCalledOnce();
    const failure = new Error('Offline');
    rejectRefresh(failure);
    await vi.waitFor(() => expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('upload allowance'), failure));
    expect(component.uploadCount).toBe(5);
    expect(fitUploadServiceMock.uploadActivityFile).toHaveBeenCalledOnce();
    expect(processingServiceMock.completeJob).toHaveBeenCalledExactlyOnceWith('job-id');
    expect(processingServiceMock.failJob).not.toHaveBeenCalled();
    expect(snackBarMock.open).toHaveBeenCalledExactlyOnceWith('Successfully uploaded', 'OK', { duration: 5000 });
    expect(hapticsServiceMock.success).toHaveBeenCalledOnce();
    expect(hapticsServiceMock.error).not.toHaveBeenCalled();
  });

  it('should not report expected client upload failures', async () => {
    component.user = { uid: 'u1' } as any;
    const uploadError = new UploadError('Could not parse uploaded payload.', 400, 'invalid_payload');
    vi.spyOn(component, 'processAndUploadFile').mockRejectedValueOnce(uploadError);

    await component.getFiles({
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
      target: {
        files: [new File(['invalid'], 'invalid.fit')],
        value: 'invalid.fit',
      },
    });

    expect(loggerMock.error).not.toHaveBeenCalled();
    expect(processingServiceMock.failJob).toHaveBeenCalledWith('job-id', uploadError.message);
    expect(hapticsServiceMock.error).toHaveBeenCalledOnce();
  });

  it('continues a 100-file batch after a timeout without retrying the uncertain file', async () => {
    component.user = { uid: 'u1' } as any;
    userServiceMock.hasProAccessSignal.mockReturnValue(true);
    mockFileReaderResult(new Uint8Array([1, 2, 3]).buffer);

    const timeout = new UploadError(
      'Upload timed out. Processing may still finish. Check your activities before uploading this file again.',
      408, 'upload_timeout',
    );

    fitUploadServiceMock.uploadActivityFile
      .mockResolvedValueOnce({ eventId: 'event-1' })
      .mockResolvedValueOnce({ eventId: 'event-2' })
      .mockRejectedValueOnce(timeout);
    const completed = vi.fn();
    component.activityUploadComplete.subscribe(completed);
    const files = Array.from({ length: 100 }, (_, index) => new File(['fit'], `activity-${index}.fit`));

    await component.getFiles({ stopPropagation: vi.fn(), preventDefault: vi.fn(), target: { files, value: 'selected' } });

    expect(fitUploadServiceMock.uploadActivityFile).toHaveBeenCalledTimes(100);
    expect(fitUploadServiceMock.uploadActivityFile.mock.calls.map(([, , name]) => name)).toEqual(files.map(file => file.name));
    expect(processingServiceMock.completeJob).toHaveBeenCalledTimes(99);
    expect(processingServiceMock.failJob).toHaveBeenCalledExactlyOnceWith('job-id', timeout.message);
    expect(snackBarMock.open).toHaveBeenCalledWith('Processed 100 files: 99 successful, 1 failed', 'OK', { duration: 5000 });
    expect(component.isUploading).toBe(false);
    expect(completed).toHaveBeenCalledOnce();
    expect(hapticsServiceMock.warning).toHaveBeenCalledOnce();
  });

  it('should report server upload failures', async () => {
    component.user = { uid: 'u1' } as any;
    const uploadError = new UploadError('Upload service is unavailable.', 500, 'server_error');
    vi.spyOn(component, 'processAndUploadFile').mockRejectedValueOnce(uploadError);

    await component.getFiles({
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
      target: {
        files: [new File(['valid'], 'run.fit')],
        value: 'run.fit',
      },
    });

    expect(loggerMock.error).toHaveBeenCalledWith(uploadError);
  });

  it('should gzip text files and upload with .gz extension', async () => {
    component.user = { uid: 'u1' } as any;
    mockFileReaderResult(new Uint8Array([1, 2, 3, 4]).buffer);

    const compressedBytes = new Uint8Array([0x1f, 0x8b, 0x08]).buffer;
    vi.spyOn(component as any, 'gzipPayload').mockResolvedValue(compressedBytes);

    await component.processAndUploadFile(makeUploadFile('run.gpx', 'gpx'));

    expect(browserCompatibilityServiceMock.checkCompressionSupport).toHaveBeenCalled();
    expect(fitUploadServiceMock.uploadActivityFile).toHaveBeenCalledWith(
      compressedBytes,
      'gpx.gz',
      'run.gpx',
    );
  });

  it('should keep already gzipped text payloads without recompressing', async () => {
    component.user = { uid: 'u1' } as any;
    mockFileReaderResult(new Uint8Array([0x1f, 0x8b, 0x08, 0x00]).buffer);
    const gzipSpy = vi.spyOn(component as any, 'gzipPayload');

    await component.processAndUploadFile(makeUploadFile('run.gpx', 'gpx'));

    expect(gzipSpy).not.toHaveBeenCalled();
    expect(fitUploadServiceMock.uploadActivityFile).toHaveBeenCalledWith(
      new Uint8Array([0x1f, 0x8b, 0x08, 0x00]).buffer,
      'gpx.gz',
      'run.gpx',
    );
  });

  it('should upload text payload without gzip when compression is unsupported', async () => {
    component.user = { uid: 'u1' } as any;
    browserCompatibilityServiceMock.checkCompressionSupport.mockReturnValue(false);
    mockFileReaderResult(new Uint8Array([1, 2, 3, 4]).buffer);
    const gzipSpy = vi.spyOn(component as any, 'gzipPayload');

    await component.processAndUploadFile(makeUploadFile('run.gpx', 'gpx'));

    expect(gzipSpy).not.toHaveBeenCalled();
    expect(fitUploadServiceMock.uploadActivityFile).toHaveBeenCalledWith(
      new Uint8Array([1, 2, 3, 4]).buffer,
      'gpx',
      'run.gpx',
    );
  });

  it('should show snackbar when upload fails', async () => {
    component.user = { uid: 'u1' } as any;
    fitUploadServiceMock.uploadActivityFile.mockRejectedValueOnce(new Error('Upload failed'));
    mockFileReaderResult(new Uint8Array([1]).buffer);

    await expect(component.processAndUploadFile(makeUploadFile('run.fit', 'fit')))
      .rejects.toThrow('Upload failed');

    expect(snackBarMock.open).toHaveBeenCalled();
  });

  it('should clear the matching stale session when account deletion rejects an upload', async () => {
    component.user = { uid: 'u1' } as any;

    const deletionError = new UploadError(
      'Account deletion is in progress. Please sign in again.',
      409,
      'user_deleted_or_deleting',
    );

    fitUploadServiceMock.uploadActivityFile.mockRejectedValueOnce(deletionError);
    mockFileReaderResult(new Uint8Array([1]).buffer);

    await expect(component.processAndUploadFile(makeUploadFile('run.fit', 'fit')))
      .rejects.toBe(deletionError);

    expect(authServiceMock.signOut).toHaveBeenCalledTimes(1);
    expect(snackBarMock.open).toHaveBeenCalledWith(
      'Could not upload run.fit, reason: Account deletion is in progress. Please sign in again.',
      'OK',
      { duration: 4000 },
    );
  });

  it('should not clear a session that changed after an upload started', async () => {
    component.user = { uid: 'u1' } as any;

    const deletionError = new UploadError(
      'Account deletion is in progress. Please sign in again.',
      409,
      'user_deleted_or_deleting',
    );

    fitUploadServiceMock.uploadActivityFile.mockImplementationOnce(async () => {
      authServiceMock.currentUser = { uid: 'u2' };
      throw deletionError;
    });
    mockFileReaderResult(new Uint8Array([1]).buffer);

    await expect(component.processAndUploadFile(makeUploadFile('run.fit', 'fit')))
      .rejects.toBe(deletionError);

    expect(authServiceMock.signOut).not.toHaveBeenCalled();
  });

  it('should not clear the session for an unrelated upload conflict', async () => {
    component.user = { uid: 'u1' } as any;
    const conflictError = new UploadError('Upload conflict.', 409, 'conflict');
    fitUploadServiceMock.uploadActivityFile.mockRejectedValueOnce(conflictError);
    mockFileReaderResult(new Uint8Array([1]).buffer);

    await expect(component.processAndUploadFile(makeUploadFile('run.fit', 'fit')))
      .rejects.toBe(conflictError);

    expect(authServiceMock.signOut).not.toHaveBeenCalled();
  });

  it.each(['NotFoundError', 'SecurityError', 'NotReadableError', 'AbortError', 'EncodingError', null, 'private-user-file.fit'])(
    'reports only an allowlisted native file-read error name and explains how to retry (%s)', async nativeName => {
      component.user = { uid: 'u1' } as any;
      mockFileReaderError(nativeName ? new DOMException('private/path/private-user-file.fit', nativeName) : null);

      const expectedName = nativeName && nativeName !== 'private-user-file.fit' ? nativeName : 'UnknownError';
      const error = await component.processAndUploadFile(makeUploadFile('private-user-file.fit', 'fit')).catch(error => error);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe(`Could not read file (${expectedName}).`);
      expect(error.cause).toBeUndefined();
      expect(error.stack).not.toContain('private-user-file.fit');
      expect(loggerMock.error).toHaveBeenCalledExactlyOnceWith(error);
      expect(isUploadErrorUserActionHandled(error)).toBe(true);

      expect(fitUploadServiceMock.uploadActivityFile).not.toHaveBeenCalled();
      expect(snackBarMock.open).toHaveBeenCalledWith(
        'Your browser could not read this file. Save a copy on this device, then select it again. The upload has not started.',
        'OK',
        { duration: 10000 },
      );
  });

  it('reports a failed local read once and keeps the recovery guidance after the batch finishes', async () => {
    component.user = { uid: 'u1' } as any;
    mockFileReaderError(new DOMException('private/path/private-user-file.fit', 'NotReadableError'));
    await component.getFiles({
      stopPropagation: vi.fn(), preventDefault: vi.fn(),
      target: { files: [new File(['fit'], 'private-user-file.fit')], value: 'selected' },
    });
    expect(loggerMock.error).toHaveBeenCalledOnce();
    const [error] = loggerMock.error.mock.calls[0];
    expect(error.message).toBe('Could not read file (NotReadableError).');
    expect(error.cause).toBeUndefined();
    expect(fitUploadServiceMock.uploadActivityFile).not.toHaveBeenCalled();
    expect(processingServiceMock.failJob).toHaveBeenCalledExactlyOnceWith('job-id', error.message);
    expect(hapticsServiceMock.error).toHaveBeenCalledOnce();
    expect(snackBarMock.open).toHaveBeenCalledExactlyOnceWith(
      'Your browser could not read this file. Save a copy on this device, then select it again. The upload has not started.',
      'OK', { duration: 10000 },
    );
  });

  it('should translate generic server upload errors into friendly snackbar message', async () => {
    component.user = { uid: 'u1' } as any;
    fitUploadServiceMock.uploadActivityFile.mockRejectedValueOnce(new Error('Upload failed (500).'));
    mockFileReaderResult(new Uint8Array([1]).buffer);

    await expect(component.processAndUploadFile(makeUploadFile('run.fit', 'fit')))
      .rejects.toThrow('Upload failed (500).');

    expect(snackBarMock.open).toHaveBeenCalledWith(
      'Could not upload run.fit, reason: Upload failed because the server is temporarily unavailable. Please try again shortly.',
      'OK',
      { duration: 4000 },
    );
  });

  it('should translate upload status 429 into tier limit snackbar message', async () => {
    component.user = { uid: 'u1' } as any;
    fitUploadServiceMock.uploadActivityFile.mockRejectedValueOnce(new Error('Upload failed (429).'));
    mockFileReaderResult(new Uint8Array([1]).buffer);

    await expect(component.processAndUploadFile(makeUploadFile('run.fit', 'fit')))
      .rejects.toThrow('Upload failed (429).');

    expect(snackBarMock.open).toHaveBeenCalledWith(
      'Could not upload run.fit, reason: Upload limit reached for your current plan.',
      'OK',
      { duration: 4000 },
    );
  });

  it('should translate upload status 401 into re-auth snackbar message', async () => {
    component.user = { uid: 'u1' } as any;
    fitUploadServiceMock.uploadActivityFile.mockRejectedValueOnce(new Error('Upload failed (401).'));
    mockFileReaderResult(new Uint8Array([1]).buffer);

    await expect(component.processAndUploadFile(makeUploadFile('run.fit', 'fit')))
      .rejects.toThrow('Upload failed (401).');

    expect(snackBarMock.open).toHaveBeenCalledWith(
      'Could not upload run.fit, reason: Upload is not authorized. Please sign in again.',
      'OK',
      { duration: 4000 },
    );
  });

  it('should translate upload status 400 into invalid file snackbar message', async () => {
    component.user = { uid: 'u1' } as any;
    fitUploadServiceMock.uploadActivityFile.mockRejectedValueOnce(new Error('Upload failed (400).'));
    mockFileReaderResult(new Uint8Array([1]).buffer);

    await expect(component.processAndUploadFile(makeUploadFile('run.fit', 'fit')))
      .rejects.toThrow('Upload failed (400).');

    expect(snackBarMock.open).toHaveBeenCalledWith(
      'Could not upload run.fit, reason: Could not process uploaded file. Check file format and try again.',
      'OK',
      { duration: 4000 },
    );
  });
});
