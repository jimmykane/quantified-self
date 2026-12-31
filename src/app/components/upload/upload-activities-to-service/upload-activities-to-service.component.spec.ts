import { ComponentFixture, TestBed } from '@angular/core/testing';
import { UploadActivitiesToServiceComponent } from './upload-activities-to-service.component';
import { MatDialog, MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { UPLOAD_STATUS } from '../upload-status/upload.status';
import { Router } from '@angular/router';
import { Auth } from 'app/firebase/auth';
import { LoggerService } from '../../../services/logger.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { AppProcessingService } from '../../../services/app.processing.service';
import { AppFunctionsService } from '../../../services/app.functions.service';
import { AppEventService } from '../../../services/app.event.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ServiceNames } from '@sports-alliance/sports-lib';

describe('UploadActivitiesToServiceComponent', () => {
    let component: UploadActivitiesToServiceComponent;
    let fixture: ComponentFixture<UploadActivitiesToServiceComponent>;

    const mockSnackBar = { open: vi.fn() };
    const mockDialog = {};
    const mockDialogRef = {};

    const mockProcessingService = {
        addJob: vi.fn(),
        updateJob: vi.fn(),
        completeJob: vi.fn(),
        failJob: vi.fn(),
        removeJob: vi.fn(),
    };

    const mockRouter = {};
    const mockLogger = { error: vi.fn(), info: vi.fn() };
    const mockAnalytics = { logEvent: vi.fn() };
    const mockHaptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() };
    const mockAuth = { currentUser: { uid: 'user-1', getIdToken: () => Promise.resolve('token') } };
    const mockFunctionsService = { call: vi.fn().mockResolvedValue({ data: { status: 'OK' } }) };
    const mockEventService = {};

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            declarations: [UploadActivitiesToServiceComponent],
            imports: [HttpClientTestingModule, NoopAnimationsModule],
            providers: [
                { provide: MatSnackBar, useValue: mockSnackBar },
                { provide: MatDialog, useValue: mockDialog },
                { provide: MatDialogRef, useValue: mockDialogRef },
                { provide: MAT_DIALOG_DATA, useValue: {} },
                { provide: AppProcessingService, useValue: mockProcessingService },
                { provide: Router, useValue: mockRouter },
                { provide: LoggerService, useValue: mockLogger },
                { provide: AppAnalyticsService, useValue: mockAnalytics },
                { provide: AppHapticsService, useValue: mockHaptics },
                { provide: Auth, useValue: mockAuth },
                { provide: AppFunctionsService, useValue: mockFunctionsService },
                { provide: AppEventService, useValue: mockEventService },
                { provide: AppEventService, useValue: mockEventService },
                { provide: AppUserService, useValue: { hasProAccessSignal: vi.fn().mockReturnValue(true), user: vi.fn().mockReturnValue({ stripeRole: 'pro' }) } },
            ],
            schemas: [NO_ERRORS_SCHEMA]
        }).compileComponents();
    });

    beforeEach(() => {
        fixture = TestBed.createComponent(UploadActivitiesToServiceComponent);
        component = fixture.componentInstance;
        component.uploadDelayMs = 0;
        mockProcessingService.addJob.mockReset();
        mockProcessingService.updateJob.mockReset();
        mockProcessingService.completeJob.mockReset();
        mockProcessingService.failJob.mockReset();
        mockProcessingService.removeJob.mockReset();
        mockFunctionsService.call.mockReset();
        mockProcessingService.addJob.mockReturnValue('job-id');
        mockFunctionsService.call.mockResolvedValue({ data: { status: 'OK' } });
        mockSnackBar.open.mockReset();
        mockAuth.currentUser.uid = 'user-1';
        Object.values(mockHaptics).forEach(mock => mock.mockClear());
    });

    afterEach(() => {
        component.ngOnDestroy();
        vi.useRealTimers();
    });

    function suuntoProcessingRow() {
        return {
            id: 'suunto-row', file: new File(['fit'], 'activity.fit'), name: 'activity.fit',
            filename: 'activity', extension: 'fit', sizeLabel: '3 B', status: 'processing' as const,
            attempts: 1, progress: 75, message: 'Processing', jobId: 'suunto-job',
            uploadId: 'suunto-upload', providerUserId: 'suunto-user', ownerUid: 'user-1',
            destinationServiceName: ServiceNames.SuuntoApp,
        };
    }

    it.each([
        { response: { status: 'success' }, expected: 'success' },
        { response: { status: 'info', code: 'ALREADY_EXISTS' }, expected: 'duplicate' },
    ])('automatically checks a pending Suunto upload without resending its file: $expected', async ({ response, expected }) => {
        vi.useFakeTimers();
        const row = suuntoProcessingRow();

        const uploadSpy = vi.spyOn(component, 'processAndUploadFile').mockResolvedValueOnce({
            success: false, duplicate: false, pending: true,
            uploadId: row.uploadId, providerUserId: row.providerUserId,
        });

        mockFunctionsService.call.mockResolvedValueOnce({ data: response });
        await component.getFiles({
            stopPropagation: vi.fn(), preventDefault: vi.fn(), target: { files: [row.file], value: 'file' },
        });
        expect(component.uploadRows()[0].status).toBe('processing');
        expect(mockHaptics.selection).toHaveBeenCalledTimes(1);
        Object.values(mockHaptics).forEach(mock => mock.mockClear());
        await vi.advanceTimersByTimeAsync(9999);
        expect(mockFunctionsService.call).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(mockFunctionsService.call).toHaveBeenCalledExactlyOnceWith('importActivityToSuuntoApp', {
            resumeUploadId: row.uploadId, resumeProviderUserId: row.providerUserId, supportsPendingStatus: true,
        });
        expect(uploadSpy).toHaveBeenCalledTimes(1);
        expect(component.uploadRows()[0]).toMatchObject({ status: expected, attempts: 1 });
        Object.values(mockHaptics).forEach(mock => expect(mock).not.toHaveBeenCalled());
    });

    it('keeps Suunto pending after its polling budget, with a manual status-only check', async () => {
        vi.useFakeTimers();
        component.wahooStatusPollMaxAttempts = 2;
        const row = suuntoProcessingRow();
        component.uploadRows.set([row]);
        mockFunctionsService.call.mockResolvedValue({ data: { status: 'pending' } });
        await component.refreshUpload(row);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(component.uploadRows()[0]).toMatchObject({
            status: 'processing', message: expect.stringContaining('Use Check status again.'),
        });
        await vi.advanceTimersByTimeAsync(120_000);
        expect(mockFunctionsService.call).toHaveBeenCalledTimes(2);
        expect(mockProcessingService.failJob).not.toHaveBeenCalled();
        await component.refreshUpload(component.uploadRows()[0]);
        expect(mockFunctionsService.call).toHaveBeenCalledTimes(3);
        expect(mockFunctionsService.call.mock.calls.every(([, payload]) => !('file' in payload))).toBe(true);
        expect(mockHaptics.selection).toHaveBeenCalledTimes(2);
        expect(mockHaptics.error).not.toHaveBeenCalled();
    });

    it('retains Suunto pending state on a transient status request failure', async () => {
        vi.useFakeTimers();
        const row = suuntoProcessingRow();
        component.uploadRows.set([row]);
        mockFunctionsService.call.mockRejectedValueOnce({
            code: 'functions/unavailable', message: 'Temporarily unavailable', details: { retryMode: 'resume' },
        });
        await component.refreshUpload(row);
        expect(component.uploadRows()[0]).toMatchObject({ status: 'processing', uploadId: row.uploadId });
        expect(mockProcessingService.failJob).not.toHaveBeenCalled();
    });

    it('stops polling a Suunto processing ERROR and clears identifiers for an explicit restart', async () => {
        vi.useFakeTimers();
        const row = suuntoProcessingRow();
        component.uploadRows.set([row]);
        mockFunctionsService.call.mockRejectedValueOnce({
            code: 'functions/unavailable', message: 'Internal error', details: { retryMode: 'restart' },
        });
        await component.refreshUpload(row);
        expect(component.uploadRows()[0]).toMatchObject({ status: 'failed', uploadId: undefined, providerUserId: undefined });
        await vi.advanceTimersByTimeAsync(120_000);
        expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
        const uploadSpy = vi.spyOn(component, 'processAndUploadFile').mockResolvedValueOnce({ success: true, duplicate: false });
        await component.retryUpload(component.uploadRows()[0]);
        expect(uploadSpy).toHaveBeenCalledWith(expect.objectContaining({ name: row.name }), undefined);
    });

    it.each(['clear', 'destroy', 'account-change', 'provider-change'] as const)('ignores a late Suunto status result after %s', async action => {
        const row = suuntoProcessingRow();
        component.uploadRows.set([row]);
        let resolve!: (value: { data: { status: string } }) => void;
        mockFunctionsService.call.mockReturnValueOnce(new Promise(r => { resolve = r; }));
        const pending = component.refreshUpload(row, true);
        await component.refreshUpload(row);
        expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);

        if (action === 'clear') component.clearRows();
        else if (action === 'destroy') component.ngOnDestroy();
        else if (action === 'provider-change') component.serviceName = ServiceNames.WahooAPI;
        else mockAuth.currentUser.uid = 'different-user';
        resolve({ data: { status: 'success' } });
        await pending;
        expect(mockProcessingService.completeJob).not.toHaveBeenCalled();
        expect(mockProcessingService.removeJob).toHaveBeenCalledWith(row.jobId);
        expect(mockHaptics.success).not.toHaveBeenCalled();
        await component.refreshUpload(row);
        expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
    });

    it.each(['destroy', 'account-change', 'provider-change'] as const)('discards an initial upload completion after %s', async action => {
        vi.spyOn(component as any, 'readFileAsArrayBuffer').mockResolvedValue(new ArrayBuffer(12));
        let resolve!: (value: { data: { status: string } }) => void;
        mockFunctionsService.call.mockReturnValueOnce(new Promise(r => { resolve = r; }));

        const pending = component.getFiles({
            stopPropagation: vi.fn(), preventDefault: vi.fn(),
            target: { files: [new File(['fit'], 'activity.fit')], value: 'file' },
        });

        await Promise.resolve();
        expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
        mockProcessingService.updateJob.mockClear();

        if (action === 'destroy') component.ngOnDestroy();
        else if (action === 'provider-change') component.serviceName = ServiceNames.WahooAPI;
        else mockAuth.currentUser.uid = 'different-user';
        resolve({ data: { status: 'success' } });
        await pending;
        expect(mockProcessingService.updateJob).not.toHaveBeenCalled();
        expect(mockProcessingService.completeJob).not.toHaveBeenCalled();
        expect(mockProcessingService.failJob).not.toHaveBeenCalled();
        expect(mockSnackBar.open).not.toHaveBeenCalled();
        expect(mockHaptics.success).not.toHaveBeenCalled();
        expect(mockProcessingService.removeJob).toHaveBeenCalledWith('job-id');
    });

    it.each(['clear', 'destroy', 'provider-change'] as const)('removes only owned active progress jobs on %s', action => {
        const row = suuntoProcessingRow();
        component.uploadRows.set([row, { ...row, id: 'completed-row', jobId: 'completed-job', status: 'success' }]);

        if (action === 'clear') component.clearRows();
        else if (action === 'destroy') component.ngOnDestroy();
        else component.serviceName = ServiceNames.WahooAPI;
        expect(mockProcessingService.removeJob).toHaveBeenCalledExactlyOnceWith(row.jobId);
        expect(mockProcessingService.completeJob).not.toHaveBeenCalled();
        expect(mockProcessingService.failJob).not.toHaveBeenCalled();
    });

    it('removes the abandoned progress job when a scheduled poll finds a different account', async () => {
        const row = suuntoProcessingRow();
        component.uploadRows.set([row]);
        mockAuth.currentUser.uid = 'different-user';
        await component.refreshUpload(row, true);
        expect(mockFunctionsService.call).not.toHaveBeenCalled();
        expect(mockProcessingService.removeJob).toHaveBeenCalledExactlyOnceWith(row.jobId);
        Object.values(mockHaptics).forEach(mock => expect(mock).not.toHaveBeenCalled());
    });

    it('does not restore stale rows or in-flight status controls when switching providers back', async () => {
        const row = { ...suuntoProcessingRow(), statusCheckInProgress: true };
        component.uploadRows.set([row]);
        component.serviceName = ServiceNames.WahooAPI;
        component.serviceName = ServiceNames.SuuntoApp;
        expect(component.uploadRows()).toEqual([]);
        await component.refreshUpload(row);
        expect(mockFunctionsService.call).not.toHaveBeenCalled();
    });

    it('does not send a file after the signed-in account changes while reading it', async () => {
        let resolve!: (value: ArrayBuffer) => void;
        vi.spyOn(component as any, 'readFileAsArrayBuffer').mockReturnValue(new Promise(r => { resolve = r; }));

        const pending = component.getFiles({
            stopPropagation: vi.fn(), preventDefault: vi.fn(),
            target: { files: [new File(['fit'], 'activity.fit')], value: 'file' },
        });

        mockAuth.currentUser.uid = 'different-user';
        resolve(new ArrayBuffer(12));
        await pending;
        expect(mockFunctionsService.call).not.toHaveBeenCalled();
        expect(mockSnackBar.open).not.toHaveBeenCalled();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('should upload base64 file for valid fit file', async () => {
        const file = {
            file: new File(['<fit></fit>'], 'activity.fit', { type: 'application/octet-stream' }),
            filename: 'activity',
            extension: 'fit',
            data: null,
            id: '1',
            name: 'activity.fit',
            status: UPLOAD_STATUS.PROCESSING,
            jobId: '1'
        };

        const promise = component.processAndUploadFile(file);

        // Wait for async file reading
        await new Promise(resolve => setTimeout(resolve, 100));

        expect(mockFunctionsService.call).toHaveBeenCalledWith(
            'importActivityToSuuntoApp',
            expect.objectContaining({ file: expect.any(String) })
        );

        // Verify base64 string
        const callArgs = mockFunctionsService.call.mock.calls[0];
        const sentData = callArgs[1];
        expect(sentData.file.length).toBeGreaterThan(0);

        await promise;
    });

    it('should call COROS callable when serviceName is COROSAPI', async () => {
        component.serviceName = ServiceNames.COROSAPI;
        mockFunctionsService.call.mockResolvedValueOnce({
            data: {
                status: 'pending',
                uploadId: '9223372036854775806',
                providerUserId: 'coros-user-1',
            },
        });

        const file = {
            file: new File(['<fit></fit>'], 'activity.fit', { type: 'application/octet-stream' }),
            filename: 'activity',
            extension: 'fit',
            data: null,
            id: '1',
            name: 'activity.fit',
            status: UPLOAD_STATUS.PROCESSING,
            jobId: '1'
        };

        const promise = component.processAndUploadFile(file);
        await new Promise(resolve => setTimeout(resolve, 100));

        expect(mockFunctionsService.call).toHaveBeenCalledWith(
            'importActivityToCOROSAPI',
            expect.objectContaining({ file: expect.any(String) })
        );

        await promise;
    });

    it('rejects an unknown asynchronous provider response instead of reporting success', async () => {
        component.serviceName = ServiceNames.COROSAPI;
        mockFunctionsService.call.mockResolvedValueOnce({ data: {} });

        const file = {
            file: new File(['fit'], 'activity.fit', { type: 'application/octet-stream' }),
            filename: 'activity',
            extension: 'fit',
            data: null,
            id: '1',
            name: 'activity.fit',
            status: UPLOAD_STATUS.PROCESSING,
            jobId: '1',
        };

        await expect(component.processAndUploadFile(file))
            .rejects.toThrow('COROS returned an invalid upload status.');
    });

    it('rejects a pending COROS response without both resume identifiers', async () => {
        component.serviceName = ServiceNames.COROSAPI;
        mockFunctionsService.call.mockResolvedValueOnce({
            data: { status: 'pending', uploadId: '9223372036854775806' },
        });

        const file = {
            file: new File(['fit'], 'activity.fit', { type: 'application/octet-stream' }),
            filename: 'activity',
            extension: 'fit',
            data: null,
            id: '1',
            name: 'activity.fit',
            status: UPLOAD_STATUS.PROCESSING,
            jobId: '1',
        };

        await expect(component.processAndUploadFile(file))
            .rejects.toThrow('COROS returned an incomplete upload status.');
    });

    it('polls COROS with both async resume identifiers until processing completes', async () => {
        vi.useFakeTimers();
        component.serviceName = ServiceNames.COROSAPI;
        component.wahooStatusPollDelayMs = 2000;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: { files: [file], value: 'pending-upload' },
        };

        mockProcessingService.addJob.mockReturnValueOnce('coros-job');
        vi.spyOn(component, 'processAndUploadFile').mockResolvedValue({
            success: false,
            duplicate: false,
            pending: true,
            uploadId: '9223372036854775806',
            providerUserId: 'coros-user-1',
            message: 'COROS is processing the activity.',
        } as any);
        mockFunctionsService.call.mockResolvedValueOnce({
            data: { status: 'success', message: 'Activity uploaded to COROS.' },
        });

        await component.getFiles(event);
        expect(component.uploadRows()[0]).toMatchObject({
            status: 'processing',
            uploadId: '9223372036854775806',
            providerUserId: 'coros-user-1',
        });

        await vi.advanceTimersByTimeAsync(2000);
        expect(mockFunctionsService.call).toHaveBeenCalledWith(
            'getCOROSAPIWorkoutFileUploadStatus',
            { uploadId: '9223372036854775806', providerUserId: 'coros-user-1' },
        );
        expect(component.uploadRows()[0]).toMatchObject({
            status: 'success',
            message: 'Activity uploaded to COROS.',
        });
    });

    it('uses the active provider name when a COROS pending status omits its message', async () => {
        vi.useFakeTimers();
        component.serviceName = ServiceNames.COROSAPI;

        const row = {
            id: 'coros-pending-upload',
            file: new File(['fit'], 'activity.fit', { type: 'application/octet-stream' }),
            name: 'activity.fit',
            filename: 'activity',
            extension: 'fit',
            sizeLabel: '3 B',
            status: 'processing' as const,
            attempts: 1,
            progress: 75,
            message: 'COROS is processing the activity.',
            jobId: 'coros-job',
            uploadId: '9223372036854775806',
            providerUserId: 'coros-user-1',
        };

        component.uploadRows.set([row]);
        mockFunctionsService.call.mockResolvedValueOnce({ data: { status: 'pending' } });

        await component.refreshUpload(row);

        expect(component.uploadRows()[0].message).toContain('COROS is still processing the activity.');
        expect(component.uploadRows()[0].message).not.toContain('Wahoo');
        component.ngOnDestroy();
    });

    it('clears COROS resume identifiers after a confirmed processing failure', async () => {
        component.serviceName = ServiceNames.COROSAPI;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const row = {
            id: 'coros-pending-upload',
            file,
            name: 'activity.fit',
            filename: 'activity',
            extension: 'fit',
            sizeLabel: '3 B',
            status: 'processing' as const,
            attempts: 1,
            progress: 75,
            message: 'COROS is processing the activity.',
            jobId: 'coros-job',
            uploadId: 'coros-upload-1',
            providerUserId: 'coros-user-1',
        };

        component.uploadRows.set([row]);
        mockFunctionsService.call.mockRejectedValueOnce({
            code: 'functions/failed-precondition',
            message: 'COROS could not process this activity file.',
            details: { retryMode: 'restart', providerOperation: 'activity_upload_status' },
        });

        await component.refreshUpload(row);

        expect(component.uploadRows()[0]).toMatchObject({
            status: 'failed',
            uploadId: undefined,
            providerUserId: undefined,
        });
    });

    it('retains COROS resume identifiers for ambiguous status failures', async () => {
        component.serviceName = ServiceNames.COROSAPI;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const row = {
            id: 'coros-pending-upload',
            file,
            name: 'activity.fit',
            filename: 'activity',
            extension: 'fit',
            sizeLabel: '3 B',
            status: 'processing' as const,
            attempts: 1,
            progress: 75,
            message: 'COROS is processing the activity.',
            jobId: 'coros-job',
            uploadId: 'coros-upload-1',
            providerUserId: 'coros-user-1',
        };

        component.uploadRows.set([row]);
        mockFunctionsService.call.mockRejectedValueOnce({
            code: 'functions/failed-precondition',
            message: 'COROS returned an unknown activity upload status.',
            details: { retryMode: 'none', providerOperation: 'activity_upload_status' },
        });

        await component.refreshUpload(row);

        expect(component.uploadRows()[0]).toMatchObject({
            status: 'failed',
            uploadId: 'coros-upload-1',
            providerUserId: 'coros-user-1',
        });
    });

    it('should send Wahoo uploads with filename and browser time zone and retain the pending upload id', async () => {
        component.serviceName = ServiceNames.WahooAPI;
        mockFunctionsService.call.mockResolvedValueOnce({
            data: {
                status: 'pending',
                uploadId: 'wahoo-upload-1',
                expectedWorkoutTypeId: 9,
                message: 'Wahoo is processing the activity.',
            },
        });

        const file = {
            file: new File(['<fit></fit>'], 'activity.fit', { type: 'application/octet-stream' }),
            filename: 'activity',
            extension: 'fit',
            data: null,
            id: '1',
            name: 'activity.fit',
            status: UPLOAD_STATUS.PROCESSING,
            jobId: '1',
        };

        const result = await component.processAndUploadFile(file);

        expect(mockFunctionsService.call).toHaveBeenCalledWith(
            'importActivityToWahooAPI',
            expect.objectContaining({
                file: expect.any(String),
                filename: 'activity.fit',
                timeZone: expect.any(String),
            }),
        );
        expect(result).toEqual({
            success: false,
            duplicate: false,
            pending: true,
            uploadId: 'wahoo-upload-1',
            expectedWorkoutTypeId: 9,
            message: 'Wahoo is processing the activity.',
        });
    });

    it('automatically polls Wahoo processing status until the activity is uploaded', async () => {
        vi.useFakeTimers();
        component.serviceName = ServiceNames.WahooAPI;
        component.wahooStatusPollDelayMs = 2000;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [file],
                value: 'pending-upload',
            },
        };

        mockProcessingService.addJob.mockReturnValueOnce('wahoo-job');
        vi.spyOn(component, 'processAndUploadFile').mockResolvedValue({
            success: false,
            duplicate: false,
            pending: true,
            uploadId: 'wahoo-upload-1',
            expectedWorkoutTypeId: 9,
            message: 'Wahoo is processing the activity.',
        });
        mockFunctionsService.call
            .mockResolvedValueOnce({ data: { status: 'pending', message: 'Wahoo is still processing the activity.' } })
            .mockResolvedValueOnce({ data: { status: 'success', message: 'Activity uploaded to Wahoo.' } });

        await component.getFiles(event);
        expect(component.uploadRows()[0]).toMatchObject({
            status: 'processing',
            uploadId: 'wahoo-upload-1',
            expectedWorkoutTypeId: 9,
        });

        await vi.advanceTimersByTimeAsync(2000);
        expect(component.uploadRows()[0]).toMatchObject({ status: 'processing' });
        expect(mockFunctionsService.call).toHaveBeenCalledWith(
            'getWahooAPIWorkoutFileUploadStatus',
            { uploadId: 'wahoo-upload-1', expectedWorkoutTypeId: 9 },
        );

        await vi.advanceTimersByTimeAsync(4000);
        expect(component.uploadRows()[0]).toMatchObject({
            status: 'success',
            progress: 100,
            message: 'Activity uploaded to Wahoo.',
        });
        expect(mockProcessingService.completeJob).toHaveBeenCalledWith('wahoo-job', 'Activity uploaded to Wahoo.');
    });

    it('backs off Wahoo status polling and honors the provider retry-after window', async () => {
        vi.useFakeTimers();
        component.serviceName = ServiceNames.WahooAPI;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: { files: [file], value: 'pending-upload' },
        };

        mockProcessingService.addJob.mockReturnValueOnce('wahoo-job');
        vi.spyOn(component, 'processAndUploadFile').mockResolvedValue({
            success: false,
            duplicate: false,
            pending: true,
            uploadId: 'wahoo-upload-1',
            message: 'Wahoo is processing the activity.',
        });
        mockFunctionsService.call
            .mockRejectedValueOnce({
                code: 'functions/resource-exhausted',
                message: 'Wahoo is rate-limiting uploads. Please retry shortly.',
                details: { retryAfterSeconds: 30 },
            })
            .mockResolvedValueOnce({ data: { status: 'success', message: 'Activity uploaded to Wahoo.' } });

        await component.getFiles(event);
        await vi.advanceTimersByTimeAsync(2000);

        expect(component.uploadRows()[0]).toMatchObject({
            status: 'processing',
            message: expect.stringContaining('Checking again in 30 seconds.'),
        });
        expect(mockProcessingService.failJob).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(29_999);
        expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);
        expect(component.uploadRows()[0]).toMatchObject({
            status: 'success',
            message: 'Activity uploaded to Wahoo.',
        });
    });

    it('pauses automatic Wahoo status checks after the bounded retry budget is exhausted', async () => {
        vi.useFakeTimers();
        component.serviceName = ServiceNames.WahooAPI;
        component.wahooStatusPollMaxAttempts = 2;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: { files: [file], value: 'pending-upload' },
        };

        mockProcessingService.addJob.mockReturnValueOnce('wahoo-job');
        vi.spyOn(component, 'processAndUploadFile').mockResolvedValue({
            success: false,
            duplicate: false,
            pending: true,
            uploadId: 'wahoo-upload-1',
            message: 'Wahoo is processing the activity.',
        });
        mockFunctionsService.call.mockResolvedValue({ data: { status: 'pending', message: 'Wahoo is still processing the activity.' } });

        await component.getFiles(event);
        await vi.advanceTimersByTimeAsync(2000);
        await vi.advanceTimersByTimeAsync(4000);

        expect(component.uploadRows()[0]).toMatchObject({
            status: 'processing',
            message: expect.stringContaining('Automatic status checks are paused'),
        });
        expect(mockProcessingService.failJob).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(120_000);
        expect(mockFunctionsService.call).toHaveBeenCalledTimes(2);
    });

    it('stops Wahoo status polling when the upload component is destroyed', async () => {
        vi.useFakeTimers();
        component.serviceName = ServiceNames.WahooAPI;
        component.wahooStatusPollDelayMs = 2000;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [file],
                value: 'pending-upload',
            },
        };

        mockProcessingService.addJob.mockReturnValueOnce('wahoo-job');
        vi.spyOn(component, 'processAndUploadFile').mockResolvedValue({
            success: false,
            duplicate: false,
            pending: true,
            uploadId: 'wahoo-upload-1',
            message: 'Wahoo is processing the activity.',
        });

        await component.getFiles(event);
        component.ngOnDestroy();
        await vi.advanceTimersByTimeAsync(2000);

        expect(mockFunctionsService.call).not.toHaveBeenCalled();
    });

    it('does not restart Wahoo status polling when a request completes after the component is destroyed', async () => {
        component.serviceName = ServiceNames.WahooAPI;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });
        let resolveStatusRequest: ((value: { data: ServiceUploadCallableResponse }) => void) | undefined;

        const row = {
            id: 'wahoo-pending-upload',
            file,
            name: 'activity.fit',
            filename: 'activity',
            extension: 'fit',
            sizeLabel: '3 B',
            status: 'processing' as const,
            attempts: 1,
            progress: 75,
            message: 'Wahoo is processing the activity.',
            jobId: 'wahoo-job',
            uploadId: 'wahoo-upload-1',
            expectedWorkoutTypeId: 9,
        };

        component.uploadRows.set([row]);
        mockFunctionsService.call.mockImplementationOnce(() => new Promise((resolve) => {
            resolveStatusRequest = resolve;
        }));

        const refreshPromise = component.refreshUpload(row);
        expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);

        component.ngOnDestroy();
        resolveStatusRequest?.({ data: { status: 'pending', message: 'Wahoo is still processing the activity.' } });
        await refreshPromise;

        expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
    });

    it('resumes a known Wahoo upload by status instead of posting the FIT file again', async () => {
        component.serviceName = ServiceNames.WahooAPI;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const row = {
            id: 'wahoo-failed-upload',
            file,
            name: 'activity.fit',
            filename: 'activity',
            extension: 'fit',
            sizeLabel: '3 B',
            status: 'failed' as const,
            attempts: 1,
            progress: 0,
            message: 'Reconnect Wahoo before checking the upload.',
            jobId: 'wahoo-job',
            uploadId: 'wahoo-upload-1',
            expectedWorkoutTypeId: 9,
        };

        component.uploadRows.set([row]);
        mockProcessingService.addJob.mockReturnValueOnce('wahoo-retry-job');
        mockFunctionsService.call.mockResolvedValueOnce({
            data: { status: 'success', message: 'Activity uploaded to Wahoo.' },
        });
        const uploadSpy = vi.spyOn(component, 'processAndUploadFile');

        await component.retryUpload(row);

        expect(mockFunctionsService.call).toHaveBeenCalledWith(
            'getWahooAPIWorkoutFileUploadStatus',
            { uploadId: 'wahoo-upload-1', expectedWorkoutTypeId: 9 },
        );
        expect(uploadSpy).not.toHaveBeenCalled();
        expect(component.uploadRows()[0]).toMatchObject({
            status: 'success',
            attempts: 2,
            message: 'Activity uploaded to Wahoo.',
        });
    });

    it('retains a Wahoo upload id across reconnect-required status failures', async () => {
        component.serviceName = ServiceNames.WahooAPI;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const row = {
            id: 'wahoo-pending-upload',
            file,
            name: 'activity.fit',
            filename: 'activity',
            extension: 'fit',
            sizeLabel: '3 B',
            status: 'processing' as const,
            attempts: 1,
            progress: 75,
            message: 'Wahoo is processing the activity.',
            jobId: 'wahoo-job',
            uploadId: 'wahoo-upload-1',
            expectedWorkoutTypeId: 9,
        };

        component.uploadRows.set([row]);
        mockFunctionsService.call.mockRejectedValueOnce({
            code: 'functions/unauthenticated',
            message: 'Reconnect Wahoo before sending activities.',
        });

        await component.refreshUpload(row);

        expect(component.uploadRows()[0]).toMatchObject({
            status: 'failed',
            uploadId: 'wahoo-upload-1',
            expectedWorkoutTypeId: 9,
        });
    });

    it('clears a Wahoo upload id only after a definitive processing failure', async () => {
        component.serviceName = ServiceNames.WahooAPI;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const row = {
            id: 'wahoo-pending-upload',
            file,
            name: 'activity.fit',
            filename: 'activity',
            extension: 'fit',
            sizeLabel: '3 B',
            status: 'processing' as const,
            attempts: 1,
            progress: 75,
            message: 'Wahoo is processing the activity.',
            jobId: 'wahoo-job',
            uploadId: 'wahoo-upload-1',
            expectedWorkoutTypeId: 9,
        };

        component.uploadRows.set([row]);
        mockFunctionsService.call.mockRejectedValueOnce({
            code: 'functions/failed-precondition',
            message: 'Wahoo could not process this activity.',
            details: { retryMode: 'restart', providerOperation: 'activity_upload_status' },
        });

        await component.refreshUpload(row);

        expect(component.uploadRows()[0]).toMatchObject({
            status: 'failed',
            uploadId: undefined,
            expectedWorkoutTypeId: undefined,
        });
    });

    it('retains a Wahoo upload ID when an upload must resume', async () => {
        component.serviceName = ServiceNames.WahooAPI;
        const file = new File(['fit'], 'activity.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: { files: [file], value: 'pending-upload' },
        };

        mockFunctionsService.call.mockRejectedValueOnce({
            code: 'functions/unavailable',
            message: 'Wahoo is temporarily unavailable while processing the activity.',
            details: {
                retryMode: 'resume',
                resumeUploadId: 'wahoo-correction-resume',
                expectedWorkoutTypeId: 9,
            },
        });

        await component.getFiles(event);

        expect(component.uploadRows()[0]).toMatchObject({
            status: 'failed',
            uploadId: 'wahoo-correction-resume',
            expectedWorkoutTypeId: 9,
        });

        mockFunctionsService.call.mockResolvedValueOnce({
            data: { status: 'success', message: 'Activity uploaded to Wahoo.' },
        });
        await component.retryUpload(component.uploadRows()[0]);

        expect(mockFunctionsService.call).toHaveBeenLastCalledWith(
            'getWahooAPIWorkoutFileUploadStatus',
            { uploadId: 'wahoo-correction-resume', expectedWorkoutTypeId: 9 },
        );
    });

    it('should reject non-fit files', async () => {
        const file = {
            file: new File(['content'], 'test.txt'),
            filename: 'test',
            extension: 'txt',
            data: null,
            id: '1',
            name: 'test.txt',
            status: UPLOAD_STATUS.PROCESSING,
            jobId: '1'
        };

        await expect(component.processAndUploadFile(file)).rejects.toThrow('Only FIT files are supported.');
    });

    it('should reject fit files larger than 20MB before calling the service function', async () => {
        const oversizedPayload = new ArrayBuffer((20 * 1024 * 1024) + 1);

        const mockFileReader = {
            result: oversizedPayload,
            onload: null as (() => void) | null,
            onerror: null as (() => void) | null,
            readAsArrayBuffer: vi.fn(function (this: { onload: (() => void) | null }) {
                this.onload?.();
            }),
        };

        const fileReaderSpy = vi.spyOn(globalThis as any, 'FileReader').mockImplementation(() => mockFileReader);

        const file = {
            file: new File(['fit'], 'large.fit'),
            filename: 'large',
            extension: 'fit',
            data: null,
            id: '1',
            name: 'large.fit',
            status: UPLOAD_STATUS.PROCESSING,
            jobId: '1'
        };

        await expect(component.processAndUploadFile(file)).rejects.toThrow('Cannot upload activity because the size is greater than 20MB');

        expect(mockFunctionsService.call).not.toHaveBeenCalled();
        fileReaderSpy.mockRestore();
    });

    it('should handle ALREADY_EXISTS response', async () => {
        mockFunctionsService.call.mockResolvedValueOnce({ data: { status: 'info', code: 'ALREADY_EXISTS', message: 'Activity already exists in Suunto' } });

        const file = {
            file: new File(['<fit></fit>'], 'activity.fit', { type: 'application/octet-stream' }),
            filename: 'activity',
            extension: 'fit',
            data: null,
            id: '1',
            name: 'activity.fit',
            status: UPLOAD_STATUS.PROCESSING,
            jobId: '1'
        };

        const result = await component.processAndUploadFile(file);

        expect(mockProcessingService.updateJob).toHaveBeenCalledWith(
            '1',
            expect.objectContaining({ status: 'duplicate' })
        );
        expect(result).toEqual({
            success: true,
            duplicate: true,
            message: 'Activity already exists in Suunto'
        });
    });

    it('getFiles should render one status row per selected FIT file', async () => {
        const fileA = new File(['a'], 'first.fit', { type: 'application/octet-stream' });
        const fileB = new File(['b'], 'second.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [fileA, fileB],
                value: 'pending-upload'
            }
        };

        mockProcessingService.addJob
            .mockReturnValueOnce('job-1')
            .mockReturnValueOnce('job-2');

        vi.spyOn(component, 'processAndUploadFile')
            .mockResolvedValueOnce({ success: true, duplicate: false, message: 'Uploaded to Suunto App' } as any)
            .mockResolvedValueOnce({ success: true, duplicate: false, message: 'Uploaded to Suunto App' } as any);

        await component.getFiles(event);

        expect(component.uploadRows()).toHaveLength(2);
        expect(component.uploadRows().map(row => row.name)).toEqual(['first.fit', 'second.fit']);
        expect(component.uploadRows().every(row => row.status === 'success')).toBe(true);
        expect(component.uploadSummary()).toBe('2/2 done');
    });

    it('getFiles should aggregate success, duplicate, and failure results and clear drag payload', async () => {
        const fileA = new File(['a'], 'first.fit', { type: 'application/octet-stream' });
        const fileB = new File(['b'], 'second.fit', { type: 'application/octet-stream' });
        const fileC = new File(['c'], 'third.fit', { type: 'application/octet-stream' });
        const clearItemsSpy = vi.fn();
        const clearDataSpy = vi.fn();
        const stopPropagationSpy = vi.fn();
        const preventDefaultSpy = vi.fn();
        const dropZone = document.createElement('section');
        dropZone.classList.add('drag');

        const event: any = {
            stopPropagation: stopPropagationSpy,
            preventDefault: preventDefaultSpy,
            currentTarget: dropZone,
            target: {
                files: null,
                value: 'pending-upload'
            },
            dataTransfer: {
                files: [fileA, fileB, fileC],
                items: { clear: clearItemsSpy },
                clearData: clearDataSpy
            }
        };

        mockProcessingService.addJob
            .mockReturnValueOnce('job-1')
            .mockReturnValueOnce('job-2')
            .mockReturnValueOnce('job-3');

        vi.spyOn(component, 'processAndUploadFile')
            .mockResolvedValueOnce({ success: true, duplicate: false } as any)
            .mockResolvedValueOnce({ success: true, duplicate: true } as any)
            .mockRejectedValueOnce(new Error('Third upload failed'));

        await component.getFiles(event);

        expect(stopPropagationSpy).toHaveBeenCalledTimes(1);
        expect(preventDefaultSpy).toHaveBeenCalledTimes(1);
        expect(mockProcessingService.addJob).toHaveBeenCalledTimes(3);
        expect(mockProcessingService.updateJob).toHaveBeenCalledWith('job-1', { status: 'processing', progress: 0 });
        expect(mockProcessingService.updateJob).toHaveBeenCalledWith('job-2', { status: 'processing', progress: 0 });
        expect(mockProcessingService.updateJob).toHaveBeenCalledWith('job-3', { status: 'processing', progress: 0 });
        expect(mockProcessingService.completeJob).toHaveBeenCalledTimes(1);
        expect(mockProcessingService.completeJob).toHaveBeenCalledWith('job-1', 'Uploaded to Suunto App');
        expect(mockProcessingService.updateJob).toHaveBeenCalledWith(
            'job-2',
            expect.objectContaining({ status: 'duplicate', progress: 100 })
        );
        expect(mockProcessingService.failJob).toHaveBeenCalledTimes(1);
        expect(mockProcessingService.failJob).toHaveBeenCalledWith('job-3', 'Third upload failed');
        expect(component.uploadRows().map(row => row.status)).toEqual(['success', 'duplicate', 'failed']);
        expect(mockSnackBar.open).toHaveBeenCalledWith(
            'Processed 3 files: 1 successful, 1 already exist, 1 failed',
            'OK',
            { duration: 5000 }
        );
        expect(clearItemsSpy).toHaveBeenCalledTimes(1);
        expect(clearDataSpy).not.toHaveBeenCalled();
        expect(event.target.value).toBe('');
        expect(dropZone.classList.contains('drag')).toBe(false);
        expect(component.isUploading).toBe(false);
    });

    it('getFiles should fall back to dropped files when the event target has an empty file list', async () => {
        const droppedFile = new File(['a'], 'dropped.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [],
                value: 'pending-upload'
            },
            dataTransfer: {
                files: [droppedFile],
                clearData: vi.fn()
            }
        };

        mockProcessingService.addJob.mockReturnValueOnce('job-1');
        vi.spyOn(component, 'processAndUploadFile')
            .mockResolvedValueOnce({ success: true, duplicate: false, message: 'Uploaded to Suunto App' } as any);

        await component.getFiles(event);

        expect(component.uploadRows()).toHaveLength(1);
        expect(component.uploadRows()[0].name).toBe('dropped.fit');
        expect(mockProcessingService.completeJob).toHaveBeenCalledWith('job-1', 'Uploaded to Suunto App');
    });

    it('getFiles should pace multi-file provider uploads with a shared inter-file delay', async () => {
        vi.useFakeTimers();
        component.uploadDelayMs = 2000;
        const fileA = new File(['a'], 'first.fit', { type: 'application/octet-stream' });
        const fileB = new File(['b'], 'second.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [fileA, fileB],
                value: 'pending-upload'
            }
        };

        mockProcessingService.addJob
            .mockReturnValueOnce('job-1')
            .mockReturnValueOnce('job-2');

        let resolveFirstUpload!: (value: any) => void;

        const firstUpload = new Promise(resolve => {
            resolveFirstUpload = resolve;
        });

        const uploadSpy = vi.spyOn(component, 'processAndUploadFile')
            .mockReturnValueOnce(firstUpload as any)
            .mockResolvedValueOnce({ success: true, duplicate: false, message: 'Uploaded to Suunto App' } as any);

        const uploadPromise = component.getFiles(event);
        await Promise.resolve();

        expect(uploadSpy).toHaveBeenCalledTimes(1);

        resolveFirstUpload({ success: true, duplicate: false, message: 'Uploaded to Suunto App' });
        await Promise.resolve();
        await Promise.resolve();

        expect(uploadSpy).toHaveBeenCalledTimes(1);
        expect(component.uploadRows()[1].message).toBe('Waiting before next upload...');

        await vi.advanceTimersByTimeAsync(1999);
        expect(uploadSpy).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);
        await uploadPromise;

        expect(uploadSpy).toHaveBeenCalledTimes(2);
        expect(component.uploadRows().map(row => row.status)).toEqual(['success', 'success']);
        expect(event.target.value).toBe('');
    });

    it('getFiles should ignore new drops while an upload batch is active', async () => {
        component.uploadDelayMs = 0;
        const activeFile = new File(['a'], 'active.fit', { type: 'application/octet-stream' });
        const ignoredFile = new File(['b'], 'ignored.fit', { type: 'application/octet-stream' });

        const activeEvent: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [activeFile],
                value: 'active-upload'
            }
        };

        const ignoredDropZone = document.createElement('section');
        ignoredDropZone.classList.add('drag');

        const ignoredEvent: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            currentTarget: ignoredDropZone,
            target: {
                files: [ignoredFile],
                value: 'ignored-upload'
            },
            dataTransfer: {
                files: [ignoredFile],
                clearData: vi.fn()
            }
        };

        let resolveActiveUpload!: (value: any) => void;

        const activeUpload = new Promise(resolve => {
            resolveActiveUpload = resolve;
        });

        const uploadSpy = vi.spyOn(component, 'processAndUploadFile')
            .mockReturnValueOnce(activeUpload as any);

        const activeUploadPromise = component.getFiles(activeEvent);
        await Promise.resolve();

        expect(component.isUploading).toBe(true);
        expect(component.uploadRows()).toHaveLength(1);

        await component.getFiles(ignoredEvent);

        expect(uploadSpy).toHaveBeenCalledTimes(1);
        expect(component.uploadRows()).toHaveLength(1);
        expect(component.uploadRows()[0].name).toBe('active.fit');
        expect(ignoredEvent.target.value).toBe('');
        expect(ignoredEvent.dataTransfer.clearData).toHaveBeenCalledTimes(1);
        expect(ignoredDropZone.classList.contains('drag')).toBe(false);

        resolveActiveUpload({ success: true, duplicate: false, message: 'Uploaded to Suunto App' });
        await activeUploadPromise;
    });

    it('retryUpload should retry one failed row and increment attempts', async () => {
        const fileA = new File(['a'], 'only.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [fileA],
                value: 'pending-upload'
            }
        };

        mockProcessingService.addJob
            .mockReturnValueOnce('job-1')
            .mockReturnValueOnce('job-2');

        const uploadSpy = vi.spyOn(component, 'processAndUploadFile')
            .mockRejectedValueOnce(new Error('temporary failure'))
            .mockResolvedValueOnce({ success: true, duplicate: false, message: 'Uploaded to Suunto App' } as any);

        await component.getFiles(event);

        const failedRow = component.uploadRows()[0];
        expect(failedRow.status).toBe('failed');
        expect(failedRow.attempts).toBe(1);
        expect(failedRow.message).toBe('temporary failure');

        await component.retryUpload(failedRow);

        const retriedRow = component.uploadRows()[0];
        expect(uploadSpy).toHaveBeenCalledTimes(2);
        expect(retriedRow.status).toBe('success');
        expect(retriedRow.attempts).toBe(2);
        expect(retriedRow.message).toBe('Uploaded to Suunto App');
        expect(mockProcessingService.completeJob).toHaveBeenCalledWith('job-2', 'Uploaded to Suunto App');
    });

    it('should retain Suunto resume identifiers from a callable error and reuse them on retry', async () => {
        const file = new File(['a'], 'resume.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [file],
                value: 'pending-upload'
            }
        };

        const resumeError = Object.assign(new Error('Suunto is temporarily unavailable.'), {
            details: {
                retryMode: 'resume',
                resumeUploadId: 'suunto-upload-1',
                resumeProviderUserId: 'suunto-user-1',
            },
        });

        const uploadSpy = vi.spyOn(component, 'processAndUploadFile')
            .mockRejectedValueOnce(resumeError)
            .mockResolvedValueOnce({ success: true, duplicate: false, message: 'Uploaded to Suunto App' } as any);

        await component.getFiles(event);

        const failedRow = component.uploadRows()[0];
        expect(failedRow).toMatchObject({
            status: 'failed',
            uploadId: 'suunto-upload-1',
            providerUserId: 'suunto-user-1',
        });

        await component.retryUpload(failedRow);

        expect(uploadSpy).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ name: 'resume.fit' }),
            {
                uploadId: 'suunto-upload-1',
                providerUserId: 'suunto-user-1',
            },
        );
    });

    it('should resume a Suunto status check without reading or resending the FIT', async () => {
        const file = {
            file: new File(['<fit></fit>'], 'activity.fit', { type: 'application/octet-stream' }),
            filename: 'activity',
            extension: 'fit',
            data: null,
            id: '1',
            name: 'activity.fit',
            status: UPLOAD_STATUS.PROCESSING,
            jobId: '1'
        };

        const fileReadSpy = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer');

        await component.processAndUploadFile(file, {
            uploadId: 'suunto-upload-1',
            providerUserId: 'suunto-user-1',
        });

        expect(mockFunctionsService.call).toHaveBeenCalledWith('importActivityToSuuntoApp', {
            resumeUploadId: 'suunto-upload-1',
            resumeProviderUserId: 'suunto-user-1',
            supportsPendingStatus: true,
        });
        expect(fileReadSpy).not.toHaveBeenCalled();
        fileReadSpy.mockRestore();
    });

    it('retryFailedUploads should retry only failed rows', async () => {
        const fileA = new File(['a'], 'failed.fit', { type: 'application/octet-stream' });
        const fileB = new File(['b'], 'done.fit', { type: 'application/octet-stream' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [fileA, fileB],
                value: 'pending-upload'
            }
        };

        mockProcessingService.addJob
            .mockReturnValueOnce('job-1')
            .mockReturnValueOnce('job-2')
            .mockReturnValueOnce('job-3');

        const uploadSpy = vi.spyOn(component, 'processAndUploadFile')
            .mockRejectedValueOnce(new Error('temporary failure'))
            .mockResolvedValueOnce({ success: true, duplicate: false, message: 'Uploaded to Suunto App' } as any)
            .mockResolvedValueOnce({ success: true, duplicate: false, message: 'Uploaded to Suunto App' } as any);

        await component.getFiles(event);
        await component.retryFailedUploads();

        expect(uploadSpy).toHaveBeenCalledTimes(3);
        expect(component.uploadRows().map(row => row.status)).toEqual(['success', 'success']);
        expect(component.uploadRows().map(row => row.attempts)).toEqual([2, 1]);
        expect(mockProcessingService.completeJob).toHaveBeenCalledWith('job-3', 'Uploaded to Suunto App');
    });

    it('getFiles should mark unsupported rows failed before calling the service function', async () => {
        const fileA = new File(['a'], 'notes.txt', { type: 'text/plain' });

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: [fileA],
                value: 'pending-upload'
            }
        };

        await component.getFiles(event);

        expect(component.uploadRows()[0].status).toBe('failed');
        expect(component.uploadRows()[0].message).toBe('Only FIT files are supported.');
        expect(mockProcessingService.addJob).not.toHaveBeenCalled();
        expect(mockFunctionsService.call).not.toHaveBeenCalled();
        expect(mockSnackBar.open).toHaveBeenCalledWith(
            'Upload failed',
            'OK',
            { duration: 5000 }
        );
    });

    it('getFiles should clear DataTransfer via clearData fallback after failure-only single upload', async () => {
        const fileA = new File(['a'], 'only.fit', { type: 'application/octet-stream' });
        const clearDataSpy = vi.fn();

        const event: any = {
            stopPropagation: vi.fn(),
            preventDefault: vi.fn(),
            target: {
                files: null,
                value: 'pending-upload'
            },
            dataTransfer: {
                files: [fileA],
                clearData: clearDataSpy
            }
        };

        mockProcessingService.addJob.mockReturnValueOnce('job-1');
        vi.spyOn(component, 'processAndUploadFile').mockRejectedValueOnce(new Error('single upload failed'));

        await component.getFiles(event);

        expect(mockProcessingService.failJob).toHaveBeenCalledWith('job-1', 'single upload failed');
        expect(mockSnackBar.open).toHaveBeenCalledWith(
            'Upload failed',
            'OK',
            { duration: 5000 }
        );
        expect(clearDataSpy).toHaveBeenCalledTimes(1);
        expect(event.target.value).toBe('');
        expect(component.isUploading).toBe(false);
    });
});
