import { AppPushService } from '../../services/app.push.service';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { HistoryImportFormComponent } from './history-import.form.component';
import { MatDatepicker, MatDatepickerInput, MatDatepickerModule } from '@angular/material/datepicker';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule, MatSelect } from '@angular/material/select';
import { By } from '@angular/platform-browser';
import { MatInputModule } from '@angular/material/input';
import { MatCheckbox, MatCheckboxModule } from '@angular/material/checkbox';
import { ReactiveFormsModule } from '@angular/forms';
import { MatDayjsDateModule } from '../../shared/adapters/mat-dayjs-date.module';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatSnackBarModule, MatSnackBar } from '@angular/material/snack-bar';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AppEventService } from '../../services/app.event.service';
import { AppUserService } from '../../services/app.user.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { LoggerService } from '../../services/logger.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppSleepService } from '../../services/app.sleep.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { APP_STORAGE } from '../../services/storage/app.storage.token';
import { Firestore } from 'app/firebase/firestore';
import { of, Subject } from 'rxjs';
import { ServiceNames, UserServiceMetaInterface } from '@sports-alliance/sports-lib';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Component, Input, NgZone, NO_ERRORS_SCHEMA } from '@angular/core';
import { CommonModule, formatDate } from '@angular/common'; // Added CommonModule
import { HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT } from '@shared/history-import.constants';
import dayjs from 'dayjs';
import { SleepSyncState } from '@shared/sleep';
import type { SleepBackfillQueueResponse } from '@shared/sleep-backfill';
import type { ConnectionHistoryStatusProjection } from '@shared/connection-history';
import { requireTestElement, queryTestElements } from '../../test-support/dom-elements';

vi.mock('../../services/app.event.service');

vi.mock('../../services/app.user.service');

vi.mock('../../services/app.analytics.service');

vi.mock('../../services/logger.service');

vi.mock('@sports-alliance/sports-lib', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@sports-alliance/sports-lib')>();

    return {
        ...actual,
        ServiceNames: {
            ...actual.ServiceNames,
            COROSAPI: 'COROSAPI',
            SuuntoApp: 'SuuntoApp',
            GarminAPI: 'GarminAPI'
        }
    };
});

describe('HistoryImportFormComponent', () => {
    let component: HistoryImportFormComponent;
    let fixture: ComponentFixture<HistoryImportFormComponent>;
    let mockEventService: any;
    let mockUserService: any;
    let mockAnalyticsService: any;
    let mockLoggerService: any;
    let mockAuthService: any;
    let mockSleepService: any;
    let snackBar: MatSnackBar;
    let haptics: { selection: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

    beforeEach(async () => {
        haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
        mockEventService = {};
        mockUserService = {
            isPro: vi.fn().mockResolvedValue(true),
            importServiceHistoryForCurrentUser: vi.fn().mockResolvedValue(true),
            getSuuntoHealthSyncAvailabilityForCurrentUser: vi.fn().mockResolvedValue(false),
            getGarminHealthSyncAvailabilityForCurrentUser: vi.fn().mockResolvedValue(false),
            backfillSuuntoSleepForCurrentUser: vi.fn().mockResolvedValue({
                queued: 135,
                startDate: '2000-01-01T00:00:00.000Z',
                endDate: '2026-04-30T12:00:00.000Z',
                nextAllowedAtMs: 1_778_244_000_000,
            }),
            backfillCorosSleepForCurrentUser: vi.fn().mockResolvedValue({
                queued: 4,
                sleepQueued: 4,
                healthQueued: 4,
                startDate: '2026-01-30T12:00:00.000Z',
                endDate: '2026-04-30T12:00:00.000Z',
                nextAllowedAtMs: 1_778_244_000_000,
            }),
            backfillGarminHealthForCurrentUser: vi.fn().mockResolvedValue({
                queued: 43,
                startDate: '2021-04-30T12:00:00.000Z',
                endDate: '2026-04-30T12:00:00.000Z',
                nextAllowedAtMs: 1_780_231_200_000,
            }),
            user$: of({ uid: '123' }),
            hasPaidAccessSignal: vi.fn(() => true)
        };
        mockAnalyticsService = {
            logEvent: vi.fn()
        };
        mockLoggerService = {
            error: vi.fn()
        };
        mockAuthService = {
            getUser: vi.fn().mockResolvedValue({ uid: '123', stripeRole: 'pro' }),
            user$: of({ uid: '123', stripeRole: 'pro' })
        };
        mockSleepService = {
            watchSyncState: vi.fn().mockReturnValue(of(null)),
        };

        await TestBed.configureTestingModule({
            declarations: [HistoryImportFormComponent],
            schemas: [NO_ERRORS_SCHEMA],
            imports: [
                CommonModule, // Added CommonModule
                MatDatepickerModule,
                MatFormFieldModule,
                MatInputModule,
                MatSelectModule,
                MatCheckboxModule,
                ReactiveFormsModule,
                MatDayjsDateModule,
                MatIconModule,
                MatButtonModule,
                MatCardModule,
                MatSnackBarModule,
                MatProgressSpinnerModule,
                NoopAnimationsModule
            ],
            providers: [
                { provide: AppEventService, useValue: mockEventService },
                { provide: AppPushService, useValue: { historyNotificationsAvailable: vi.fn(() => false), canNotifyHistory: vi.fn(() => false), canEnable: vi.fn(() => false), operation: () => null, enable: vi.fn(), historyNotificationTarget: vi.fn() } },
                { provide: AppUserService, useValue: mockUserService },
                { provide: AppAnalyticsService, useValue: mockAnalyticsService },
                { provide: LoggerService, useValue: mockLoggerService },
                { provide: AppAuthService, useValue: mockAuthService },
                { provide: AppSleepService, useValue: mockSleepService },
                { provide: AppHapticsService, useValue: haptics },
                { provide: Firestore, useValue: {} },
                { provide: APP_STORAGE, useValue: localStorage },
            ]
        }).compileComponents();

        snackBar = TestBed.inject(MatSnackBar);
    });

    beforeEach(() => {
        fixture = TestBed.createComponent(HistoryImportFormComponent);
        component = fixture.componentInstance;
        component.serviceName = ServiceNames.COROSAPI;
        // These tests verify feedback requests; real snackbar dismissal timers delay fixture stability.
        vi.spyOn(snackBar, 'open').mockReturnValue(null);
        fixture.detectChanges();
    });

    it('only signals a change when switching history tabs and preserves confirmation', () => {
        component.inPanel = true;
        component.formGroup.get('accepted')!.setValue(true);
        component.selectSleep(false);
        expect(haptics.selection).not.toHaveBeenCalled();
        component.selectSleep(true);
        component.selectSleep(true);
        expect(component.showSleep).toBe(true);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        component.selectSleep(false);
        expect(component.formGroup.get('accepted')!.value).toBe(true);
        expect(haptics.selection).toHaveBeenCalledTimes(2);
    });

    it('defaults Google Health to 30 days and rejects longer custom ranges', async () => {
        const google = TestBed.createComponent(HistoryImportFormComponent);
        const form = google.componentInstance;
        form.serviceName = ServiceNames.GoogleHealthAPI;
        google.detectChanges();
        await google.whenStable();
        google.detectChanges();
        expect(google.nativeElement.querySelector('.confirmation-section .checkbox-label').textContent.trim())
            .toBe('I understand this import continues in the background.');
        expect(form.selectedHistoryRange).toBe('30_days');
        expect(form.historyRangeOptions.map(option => option.value)).toEqual(['30_days']);
        form.formGroup.enable();
        form.formGroup.patchValue({ startDate: new Date(2026, 2, 1), endDate: new Date(2026, 2, 31) });
        expect(form.formGroup.hasError('googleHistoryTooLong')).toBe(true);
        form.formGroup.patchValue({ endDate: new Date(2026, 2, 30) });
        expect(form.formGroup.hasError('googleHistoryTooLong')).toBe(false);
    });

    it('shows Google cooldown dates as the original calendar labels in every timezone', async () => {
        await fixture.whenStable();
        fixture.componentRef.setInput('serviceName', ServiceNames.GoogleHealthAPI);
        fixture.componentRef.setInput('userMetaForService', {
            didLastHistoryImport: Date.now(), processedActivitiesFromLastHistoryImportCount: 2,
            lastHistoryImportStartDate: Date.UTC(2026, 2, 1),
            lastHistoryImportEndDate: Date.UTC(2026, 2, 31) - 1,
        });
        fixture.detectChanges();
        const timing = fixture.nativeElement.querySelector('.history-import-timing').textContent;
        expect(timing).toContain('2 activities scheduled');
        expect(timing).toContain(formatDate(Date.UTC(2026, 2, 1), 'mediumDate', 'en-US', 'UTC'));
        expect(timing).toContain(formatDate(Date.UTC(2026, 2, 30), 'mediumDate', 'en-US', 'UTC'));
    });

    it('renders provider presets, applies local dates, and clears confirmation after a range change', async () => {
        await fixture.whenStable();
        fixture.detectChanges();
        const select = fixture.debugElement.query(By.directive(MatSelect)).componentInstance as MatSelect;
        expect(select.options.map(option => option.value)).toEqual(['30_days', '60_days', 'maximum', 'custom']);
        expect(select.value).toBe('maximum');
        await fixture.whenStable();
        fixture.detectChanges();
        expect(fixture.debugElement.query(By.css('mat-select-trigger')).nativeElement.textContent).toBe('Maximum available');
        expect(haptics.selection).not.toHaveBeenCalled();
        component.formGroup.get('accepted')!.setValue(true);
        select.selectionChange.emit({ source: select, value: '30_days' });
        fixture.detectChanges();
        expect(dayjs(component.formGroup.get('startDate')!.value).format('YYYY-MM-DD'))
            .toBe(dayjs().startOf('day').subtract(29, 'day').format('YYYY-MM-DD'));
        expect(component.formGroup.get('accepted')!.value).toBe(false);
        expect(fixture.nativeElement.textContent).toContain('Selected dates:');
        expect(fixture.nativeElement.textContent).toContain('This imports activities only.');
        expect(fixture.nativeElement.textContent).toContain('This is not a completion estimate.');
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        component.onHistoryRangeChange('30_days');
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
    });

    it('returns edited dates to Custom and requires confirmation again without feedback for unchanged dates', async () => {
        await fixture.whenStable();
        component.formGroup.get('accepted')!.setValue(true);
        component.onHistoryDatesChange();
        expect(component.formGroup.get('accepted')!.value).toBe(true);
        expect(haptics.selection).not.toHaveBeenCalled();
        component.formGroup.get('startDate')!.setValue(dayjs().subtract(7, 'day'));
        component.onHistoryDatesChange();
        expect(component.selectedHistoryRange).toBe('custom');
        expect(component.formGroup.get('accepted')!.value).toBe(false);
        expect(haptics.selection).not.toHaveBeenCalled();
        component.formGroup.disable();
        component.onHistoryRangeChange('60_days');
        expect(component.selectedHistoryRange).toBe('custom');
        expect(haptics.selection).not.toHaveBeenCalled();
    });

    it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.WahooAPI])('keeps the two-year default and submits only the explicitly selected dates for %s', async provider => {
        fixture.destroy();
        fixture = TestBed.createComponent(HistoryImportFormComponent);
        component = fixture.componentInstance;
        component.serviceName = provider;
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        const select = fixture.debugElement.query(By.directive(MatSelect)).componentInstance as MatSelect;
        expect(select.value).toBe('2_years');
        expect(select.options.map(option => option.value)).toEqual(['30_days', '90_days', '1_year', '2_years', 'maximum', 'custom']);
        expect(dayjs(component.formGroup.get('startDate')!.value).format('YYYY-MM-DD')).toBe(dayjs().subtract(2, 'year').format('YYYY-MM-DD'));
        select.selectionChange.emit({ source: select, value: 'maximum' });
        fixture.detectChanges();
        expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();

        if (provider !== ServiceNames.GarminAPI) {
            expect(fixture.nativeElement.textContent).toContain('All available history through');
            expect(fixture.nativeElement.textContent).not.toMatch(/1970|Jan 1, 2000/);
            expect(fixture.debugElement.query(By.directive(MatDatepickerInput))).toBeNull();
        }

        const expectedStart = dayjs(component.formGroup.get('startDate')!.value).startOf('day').toDate();
        component.formGroup.get('accepted')!.setValue(true);
        await component.onSubmit(Object.assign(new Event('submit'), { preventDefault: vi.fn() }));
        expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledWith(provider, expectedStart, dayjs().endOf('day').toDate(), '123');
    });

    it.each(['startDate', 'endDate'])('clears confirmation immediately when %s is typed, before blur or submission', async field => {
        await fixture.whenStable();
        fixture.detectChanges();
        component.formGroup.get('accepted')!.setValue(true);
        const input = requireTestElement(fixture.debugElement.query(By.css(`input[formControlName="${field}"]`)).nativeElement, HTMLInputElement);
        const date = dayjs().subtract(field === 'startDate' ? 10 : 2, 'day');
        input.value = date.format('MM/DD/YYYY');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        fixture.detectChanges();
        expect(dayjs(component.formGroup.get(field)!.value).format('YYYY-MM-DD')).toBe(date.format('YYYY-MM-DD'));
        expect(component.formGroup.get('accepted')!.value).toBe(false);
        expect(component.selectedHistoryRange).toBe('custom');
        expect(haptics.selection).not.toHaveBeenCalled();
        input.dispatchEvent(new Event('change', { bubbles: true }));
        expect(haptics.selection).not.toHaveBeenCalled();
        await component.onSubmit(Object.assign(new Event('submit'), { preventDefault: vi.fn() }));
        expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
    });

    it('clears confirmation and gives one selection feedback for a calendar choice', async () => {
        await fixture.whenStable();
        fixture.detectChanges();
        component.formGroup.get('accepted')!.setValue(true);
        const picker = fixture.debugElement.query(By.directive(MatDatepicker)).componentInstance as MatDatepicker<dayjs.Dayjs>;
        // Avoid a provider-minimum month with only one enabled day at month end.
        picker.startAt = dayjs().subtract(10, 'day');
        picker.open();
        fixture.detectChanges();
        await fixture.whenStable();

        const choice = [...document.querySelectorAll<HTMLButtonElement>('mat-calendar button.mat-calendar-body-cell:not([disabled])')]
            .find(button => button.getAttribute('aria-disabled') !== 'true' && !button.querySelector('.mat-calendar-body-selected'))!;

        expect(choice).toBeDefined();
        choice.click();
        fixture.detectChanges();
        expect(component.selectedHistoryRange).toBe('custom');
        expect(component.formGroup.get('accepted')!.value).toBe(false);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        const checkbox = fixture.debugElement.query(By.directive(MatCheckbox)).componentInstance as MatCheckbox;
        checkbox.change.emit({ source: checkbox, checked: true });
        expect(haptics.selection).toHaveBeenCalledTimes(2);
        expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    describe('shared request lifecycle', () => {
        afterEach(() => vi.useRealTimers());

        async function reopen(provider = ServiceNames.COROSAPI) {
            fixture.destroy();
            fixture = TestBed.createComponent(HistoryImportFormComponent);
            component = fixture.componentInstance;
            component.serviceName = provider;
            component.providerConnected = true;
            fixture.detectChanges();
            await fixture.whenStable();
            const today = dayjs().startOf('day');
            component.formGroup.patchValue({
                startDate: today.subtract(7, 'day').toDate(),
                endDate: today.subtract(6, 'day').toDate(),
                accepted: true,
            });
            fixture.detectChanges();
        }

        async function submit(domain: 'activity' | 'sleep') {
            return domain === 'activity'
                ? component.onSubmit(new Event('submit'))
                : component.onSleepBackfill(new Event('click'));
        }

        it('omits duplicate tracked progress in the details dialog but keeps a newer optimistic acceptance visible', async () => {
            await reopen(ServiceNames.WahooAPI);

            const history: ConnectionHistoryStatusProjection = {runId: 'tracked', rangePreset: 'custom', startMs: 1, endMs: 2, updatedAtMs: Date.now(),
                active: true, canRetry: false, steps: [{id: 'activities', resources: ['activities'], status: 'retrying', count: 128}]};

            fixture.componentRef.setInput('showTrackedHistoryStatus', false);
            fixture.componentRef.setInput('userMetaForService', {connectionHistoryImport: history}); fixture.detectChanges();
            expect(component.backgroundActivityImport()?.runId).toBe('tracked');
            expect(fixture.nativeElement.textContent).not.toContain('Your selected history is importing in the background');
            component.backgroundActivityImport.set({...history, runId: 'newly-accepted'});
            fixture.detectChanges();
            expect(fixture.nativeElement.textContent).toContain('Your selected history is importing in the background');
            expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
        });

        it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])('retains %s background acceptance across reopen and unlocks only after live completion', async provider => {
            await reopen(provider);

            const history = { runId: 'manual-run', rangePreset: 'custom', startMs: 1, endMs: 2, updatedAtMs: Date.now(),
                active: true, canRetry: false, steps: [{ id: 'activities', resources: ['activities'], status: 'queued', count: 0 }] };

            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce({ historyImport: history });
            await submit('activity');
            fixture.detectChanges();
            const activeTitle = provider === ServiceNames.GarminAPI ? 'Requesting Garmin history' : 'History import in progress';
            expect(fixture.nativeElement.querySelector('app-status-info').title).toBe(activeTitle);
            expect(fixture.nativeElement.textContent).not.toContain('0 activities scheduled');
            expect(component.formGroup.disabled).toBe(true);
            await reopen(provider);
            await submit('activity');
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
            expect(fixture.nativeElement.querySelector('app-status-info').title).toBe(activeTitle);
            fixture.componentRef.setInput('userMetaForService', { connectionHistoryImport: { ...history, active: false,
                steps: [{ ...history.steps[0], status: provider === ServiceNames.GarminAPI ? 'requested' : 'processed' }] } });
            fixture.detectChanges();

            if (provider === ServiceNames.GarminAPI) {
                expect(fixture.nativeElement.querySelector('app-status-info').title).toBe('History requested');
                expect(fixture.nativeElement.textContent).toContain('Garmin sends available records separately');
                expect(fixture.nativeElement.textContent).not.toContain('Your selected history has been processed.');
            } else expect(fixture.nativeElement.textContent).toContain('Your selected history has been processed.');
            expect(component.formGroup.enabled).toBe(true);
            expect(component.isHistoryImportPending()).toBe(false);
            expect(haptics.success).toHaveBeenCalledTimes(1); // Acceptance only; background updates are silent.
        });

        it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])('shows the next allowed %s import after background completion while the cooldown is active', async provider => {
            await reopen(provider);
            fixture.componentRef.setInput('userMetaForService', { didLastHistoryImport: Date.now(),
                processedActivitiesFromLastHistoryImportCount: 100,
                connectionHistoryImport: { runId: 'finished-manual', rangePreset: 'custom', active: false,
                    startMs: 1, endMs: 2, canRetry: false, updatedAtMs: Date.now(),
                    steps: [{ id: 'activities', resources: ['activities'], status: provider === ServiceNames.GarminAPI ? 'requested' : 'processed', count: 100 }] } });
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('app-status-info').title).toBe(provider === ServiceNames.GarminAPI ? 'History requested' : 'History import finished');
            expect(fixture.nativeElement.textContent).toContain('New import available on');
            expect(component.nextImportAvailableDate.getTime()).toBeGreaterThan(Date.now());
            expect(component.formGroup.disabled).toBe(true);
            fixture.componentRef.setInput('showTrackedHistoryStatus', false); fixture.detectChanges();
            expect(fixture.nativeElement.textContent).toContain('New import available on');
            expect(fixture.nativeElement.textContent).toContain(formatDate(component.nextImportAvailableDate, 'medium', 'en-US'));
            expect(fixture.nativeElement.textContent).not.toContain('Your selected history has been processed');
            expect(component.formGroup.disabled).toBe(true);
            expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
        });

        it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])('keeps live %s counts when background acceptance arrives after the metadata update', async provider => {
            await reopen(provider);

            const history = { runId: 'manual-run', rangePreset: 'custom', startMs: 1, endMs: 2, updatedAtMs: Date.now(),
                active: true, canRetry: false, steps: [{ id: 'activities', resources: ['activities'], status: 'queued', count: 0 }] };

            let resolve!: (result: unknown) => void;
            mockUserService.importServiceHistoryForCurrentUser.mockReturnValueOnce(new Promise(yes => resolve = yes));

            // Existing parent consumers interpret this event as a completed legacy
            // scan and replace the displayed cooldown count with response stats.
            const legacyScanResult = vi.fn(() => fixture.componentRef.setInput('userMetaForService', {
                ...component.userMetaForService, didLastHistoryImport: Date.now(), processedActivitiesFromLastHistoryImportCount: 0,
            }));

            component.importInitiated.subscribe(legacyScanResult);
            const submission = submit('activity');
            const importStartedAt = Date.now() - 1000;
            fixture.componentRef.setInput('userMetaForService', { didLastHistoryImport: importStartedAt,
                processedActivitiesFromLastHistoryImportCount: 100,
                connectionHistoryImport: { ...history, active: false, steps: [{ ...history.steps[0], status: 'processed', count: 100 }] } });
            fixture.detectChanges();
            resolve({ historyImport: history }); await submission; fixture.detectChanges();
            expect(legacyScanResult).not.toHaveBeenCalled();
            expect(component.userMetaForService).toMatchObject({ didLastHistoryImport: importStartedAt, processedActivitiesFromLastHistoryImportCount: 100 });
            expect(component.formGroup.disabled).toBe(true);
            expect(fixture.nativeElement.textContent).toContain('New import available on');
        });

        it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])('restores %s background failures from metadata and directs the owner to the existing retry control', async provider => {
            await reopen(provider);
            fixture.componentRef.setInput('userMetaForService', { connectionHistoryImport: { runId: 'failed-manual', rangePreset: 'custom',
                active: false, canRetry: true, updatedAtMs: Date.now(), steps: [{ id: 'activities', status: 'failed', count: 12 }] } });
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('app-status-info').title).toBe('History import needs attention');
            expect(fixture.nativeElement.textContent).toContain('retry options');
            expect(fixture.nativeElement.textContent).not.toContain('has been processed');
            expect(haptics.success).not.toHaveBeenCalled();
        });

        it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])('blocks a new %s manual request while an automatic coordinator is active even without a manual lease', async provider => {
            await reopen(provider);
            fixture.componentRef.setInput('userMetaForService', { connectionHistoryImport: { runId: 'automatic', rangePreset: '30_days', active: true } });
            fixture.detectChanges();
            await submit('activity');
            expect(component.formGroup.disabled).toBe(true);
            expect(fixture.nativeElement.querySelector('app-status-info').title).toBe('Import already running');
            expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
        });

        it('still accepts the legacy Garmin void response when no coordinator is active', async () => {
            await reopen(ServiceNames.GarminAPI);
            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce(undefined);
            fixture.componentRef.setInput('userMetaForService', {});
            fixture.detectChanges();
            expect(component.isActivityHistoryImportRunning()).toBe(false);
            expect(component.formGroup.enabled).toBe(true);
            const emit = vi.spyOn(component.importInitiated, 'emit');
            await submit('activity');
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
            expect(emit).toHaveBeenCalledTimes(1);
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('app-status-info').title).toBe('Import Requested');
            expect(component.nextImportAvailableDate.getTime()).toBeGreaterThan(Date.now() + 29 * 86400000);
        });

        it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])('discards an old optimistic %s background receipt after reconnecting the same account', async provider => {
            await reopen(provider);
            fixture.componentRef.setInput('userMetaForService', { connectionStateGeneration: 'old' }); fixture.detectChanges();
            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce({ historyImport: {
                runId: 'old-run', rangePreset: 'custom', active: true, steps: [], updatedAtMs: Date.now(),
            } });
            await submit('activity');
            fixture.componentRef.setInput('userMetaForService', { connectionStateGeneration: 'new' }); fixture.detectChanges();
            expect(component.backgroundActivityImport()).toBeNull();
            expect(component.isHistoryImportPending()).toBe(false);
            expect(component.formGroup.enabled).toBe(true);
        });

        it.each([false, true])('refreshes history eligibility when the same account changes from Pro=%s', async initiallyPro => {
            const user$ = new Subject<any>();
            mockAuthService.user$ = user$;
            mockAuthService.getUser.mockResolvedValue({ uid: '123', stripeRole: initiallyPro ? 'pro' : 'free' });
            await reopen();
            const startDate = component.formGroup.get('startDate')!.value;
            const endDate = component.formGroup.get('endDate')!.value;
            expect(component.isPro).toBe(initiallyPro);

            user$.next({ uid: '123', stripeRole: initiallyPro ? 'free' : 'pro' });
            fixture.detectChanges();
            expect(component.isPro).toBe(!initiallyPro);
            expect(component.formGroup.enabled).toBe(!initiallyPro);
            expect(component.canSubmitSleepBackfill).toBe(!initiallyPro);
            expect(component.formGroup.get('startDate')!.value).toBe(startDate);
            expect(component.formGroup.get('endDate')!.value).toBe(endDate);
            expect(haptics.selection).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();

            if (initiallyPro) {
                expect(fixture.nativeElement.textContent).toContain('History import is a Pro feature');
                await submit('activity');
                await submit('sleep');
                expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
                expect(mockUserService.backfillCorosSleepForCurrentUser).not.toHaveBeenCalled();
                expect(haptics.selection).not.toHaveBeenCalled();
            } else {
                expect(fixture.nativeElement.querySelector('.history-import-form')).not.toBeNull();
                expect(fixture.nativeElement.querySelector('.sleep-backfill-button')).not.toBeNull();
            }
        });

        it.each(['activity', 'sleep'] as const)('preserves a pending %s request through same-account access changes', async domain => {
            const user$ = new Subject<any>();
            mockAuthService.user$ = user$;
            await reopen();
            const call = domain === 'activity' ? mockUserService.importServiceHistoryForCurrentUser : mockUserService.backfillCorosSleepForCurrentUser;
            let resolve!: (value: unknown) => void;
            call.mockReturnValueOnce(new Promise(value => resolve = value));
            const submission = submit(domain);
            expect(call).toHaveBeenCalledTimes(1);

            user$.next({ uid: '123', stripeRole: 'free' });
            user$.next({ uid: '123', stripeRole: 'pro' });
            fixture.detectChanges();
            expect(domain === 'activity' ? component.isSubmitting : component.isSleepBackfillSubmitting()).toBe(true);
            await submit(domain);
            expect(call).toHaveBeenCalledTimes(1);

            resolve(domain === 'activity'
                ? { stats: { successCount: 11 } }
                : { queued: 4, nextAllowedAtMs: Date.now() + 60_000 });
            await submission;
            expect(domain === 'activity' ? component.pendingImportResult()?.successCount : component.pendingSleepBackfillResult()?.queued)
                .toBe(domain === 'activity' ? 11 : 4);
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            expect(haptics.success).toHaveBeenCalledTimes(1);
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it('expires Pro grace access while the dialog stays open without another profile update', async () => {
            vi.useFakeTimers();
            mockAuthService.user$ = new Subject<{ uid: string; stripeRole: string; gracePeriodUntil: number }>();
            mockAuthService.getUser.mockResolvedValue({ uid: '123', stripeRole: 'free', gracePeriodUntil: Date.now() + 1_000 });
            await reopen();
            expect(component.isPro).toBe(true);
            expect(component.formGroup.enabled).toBe(true);
            expect(component.canSubmitSleepBackfill).toBe(true);

            await vi.advanceTimersByTimeAsync(1_000);
            fixture.detectChanges();
            expect(component.isPro).toBe(false);
            expect(component.formGroup.disabled).toBe(true);
            expect(component.canSubmitSleepBackfill).toBe(false);
            expect(fixture.nativeElement.textContent).toContain('History import is a Pro feature');
            expect(haptics.selection).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it.each(['activity', 'sleep'] as const)('rechecks Pro grace expiry before %s submission when a background timer has not fired', async domain => {
            vi.useFakeTimers();
            mockAuthService.user$ = new Subject<{ uid: string; stripeRole: string; gracePeriodUntil: number }>();
            const expiresAtMs = Date.now() + 1_000;
            mockAuthService.getUser.mockResolvedValue({ uid: '123', stripeRole: 'free', gracePeriodUntil: expiresAtMs });
            await reopen();
            vi.setSystemTime(expiresAtMs);

            await submit(domain);
            expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
            expect(mockUserService.backfillCorosSleepForCurrentUser).not.toHaveBeenCalled();
            expect(haptics.selection).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it.each([
            ['extended', 1_000, 2_000],
            ['shortened', 2_000, 1_000],
        ] as const)('uses the latest %s grace deadline even when Pro eligibility is unchanged', async (_change, initialDuration, updatedDuration) => {
            vi.useFakeTimers();
            const user$ = new Subject<{ uid: string; stripeRole: string; gracePeriodUntil: number }>();
            mockAuthService.user$ = user$;
            const startedAtMs = Date.now();
            mockAuthService.getUser.mockResolvedValue({ uid: '123', stripeRole: 'free', gracePeriodUntil: startedAtMs + initialDuration });
            await reopen();
            await vi.advanceTimersByTimeAsync(500);
            user$.next({ uid: '123', stripeRole: 'free', gracePeriodUntil: startedAtMs + updatedDuration });

            const firstDeadline = Math.min(initialDuration, updatedDuration);
            await vi.advanceTimersByTimeAsync(firstDeadline - 500);
            expect(component.isPro).toBe(updatedDuration > firstDeadline);
            await vi.advanceTimersByTimeAsync(Math.max(initialDuration, updatedDuration) - firstDeadline);
            expect(component.isPro).toBe(false);
            expect(component.formGroup.disabled).toBe(true);
            expect(haptics.selection).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it('keeps paid Pro access available after its old grace deadline expires', async () => {
            vi.useFakeTimers();
            mockAuthService.user$ = new Subject<{ uid: string; stripeRole: string; gracePeriodUntil: number }>();
            mockAuthService.getUser.mockResolvedValue({ uid: '123', stripeRole: 'pro', gracePeriodUntil: Date.now() + 1_000 });
            await reopen();
            await vi.advanceTimersByTimeAsync(1_000);
            fixture.detectChanges();
            expect(component.isPro).toBe(true);
            expect(component.formGroup.enabled).toBe(true);
            expect(component.canSubmitSleepBackfill).toBe(true);
            expect(haptics.selection).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it.each(['activity', 'sleep'] as const)('preserves an accepted %s request through grace expiry and restored access', async domain => {
            vi.useFakeTimers();
            const user$ = new Subject<{ uid: string; stripeRole: string; gracePeriodUntil?: number }>();
            mockAuthService.user$ = user$;
            mockAuthService.getUser.mockResolvedValue({ uid: '123', stripeRole: 'free', gracePeriodUntil: Date.now() + 1_000 });
            await reopen();
            const call = domain === 'activity' ? mockUserService.importServiceHistoryForCurrentUser : mockUserService.backfillCorosSleepForCurrentUser;
            let resolve!: (value: unknown) => void;
            call.mockReturnValueOnce(new Promise(value => resolve = value));
            const submission = submit(domain);

            await vi.advanceTimersByTimeAsync(1_000);
            expect(component.isPro).toBe(false);
            await submit(domain);
            user$.next({ uid: '123', stripeRole: 'pro' });
            expect(component.isPro).toBe(true);
            await submit(domain);
            expect(call).toHaveBeenCalledTimes(1);

            resolve(domain === 'activity'
                ? { stats: { successCount: 11 } }
                : { queued: 4, nextAllowedAtMs: Date.now() + 60_000 });
            await submission;
            expect(domain === 'activity' ? component.pendingImportResult()?.successCount : component.pendingSleepBackfillResult()?.queued)
                .toBe(domain === 'activity' ? 11 : 4);
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            expect(haptics.success).toHaveBeenCalledTimes(1);
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it.each(['activity', 'sleep'] as const)('keeps %s locked on reopen and retains late success without stale feedback', async domain => {
            await reopen();
            const call = domain === 'activity' ? mockUserService.importServiceHistoryForCurrentUser : mockUserService.backfillCorosSleepForCurrentUser;
            let resolve!: (value: unknown) => void;
            call.mockReturnValueOnce(new Promise(value => resolve = value));
            const first = component;
            const submission = submit(domain);
            await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
            const staleDetection = vi.spyOn(first['changeDetectorRef'], 'detectChanges');
            const emit = vi.spyOn(first.importInitiated, 'emit');
            await reopen();
            expect(fixture.nativeElement.textContent).toContain('Closing this dialog does not cancel it');

            if (domain === 'activity') expect(component.formGroup.disabled).toBe(true);
            else expect(requireTestElement(fixture.nativeElement.querySelector('.sleep-backfill-button'), HTMLButtonElement).disabled).toBe(true);
            await submit(domain);
            expect(call).toHaveBeenCalledTimes(1);
            const nextAllowedAtMs = Date.now() + 7 * 86_400_000;
            resolve(domain === 'activity'
                ? { stats: { successCount: 11, failureCount: 0, processedBatches: 1, failedBatches: 0 } }
                : { queued: 4, sleepQueued: 4, healthQueued: 4, startDate: '2026-07-09', endDate: '2026-10-09', nextAllowedAtMs });
            await submission;
            fixture.detectChanges();
            expect(fixture.nativeElement.textContent).toContain(domain === 'activity' ? '11 activities scheduled' : 'import started for 4 date ranges');
            expect(staleDetection).not.toHaveBeenCalled();
            expect(emit).not.toHaveBeenCalled();
            expect(snackBar.open).not.toHaveBeenCalled();
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
            await reopen();
            expect(fixture.nativeElement.textContent).toContain(domain === 'activity' ? '11 activities scheduled' : 'import started for 4 date ranges');
            await submit(domain);
            expect(call).toHaveBeenCalledTimes(1);
        });

        it('retains a selected Suunto range while its manual request is pending across reopen', async () => {
            await reopen(ServiceNames.SuuntoApp);
            const startDate = component.sleepHistoryToday.subtract(12, 'day');
            const endDate = component.sleepHistoryToday.subtract(9, 'day');
            component.sleepHistoryDates.patchValue({ startDate, endDate });
            const selected = component.sleepHistoryDateRange;
            let resolve!: (value: SleepBackfillQueueResponse) => void;
            mockUserService.backfillSuuntoSleepForCurrentUser.mockReturnValueOnce(new Promise(value => resolve = value));
            const submission = submit('sleep');
            await vi.waitFor(() => expect(mockUserService.backfillSuuntoSleepForCurrentUser).toHaveBeenCalledOnce());
            await reopen(ServiceNames.SuuntoApp);
            expect(component.sleepHistoryDisplayRange).toEqual(selected);
            expect(component.isSleepBackfillSubmitting()).toBe(true);
            expect(fixture.nativeElement.querySelector('.sleep-history-range-toggle')).toBeNull();
            resolve({ queued: 1, startDate: startDate.toISOString(), endDate: endDate.toISOString(), nextAllowedAtMs: Date.now() + 60_000 });
            await submission;
        });

        it.each(['activity', 'sleep'] as const)('retains a late %s failure on reopen and reports it without stale UI feedback', async domain => {
            await reopen();
            const call = domain === 'activity' ? mockUserService.importServiceHistoryForCurrentUser : mockUserService.backfillCorosSleepForCurrentUser;
            let reject!: (error: Error) => void;
            call.mockReturnValueOnce(new Promise((_resolve, failure) => reject = failure));
            const submission = submit(domain);
            await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
            fixture.destroy();
            const error = new Error('provider unavailable');
            reject(error);
            await submission;
            expect(mockLoggerService.error).toHaveBeenCalledWith(error);
            expect(snackBar.open).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
            await reopen();
            expect(fixture.nativeElement.textContent).toContain('request did not complete successfully');
        });

        it('dispatches activity immediately and retains a request when the dialog closes right after the click', async () => {
            await reopen();
            let resolve!: (value: unknown) => void;
            mockUserService.importServiceHistoryForCurrentUser.mockReturnValueOnce(new Promise(value => resolve = value));
            const submission = submit('activity');
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
            fixture.destroy();
            resolve({ stats: { successCount: 11 } });
            await submission;
            await reopen();
            expect(component.formGroup.disabled).toBe(true);
            expect(fixture.nativeElement.textContent).toContain('11 activities scheduled');
            expect(snackBar.open).not.toHaveBeenCalled();
        });

        it.each(['activity', 'sleep'] as const)('displays %s cooldowns without error reports and retains them through reopen until expiry', async domain => {
            await reopen();
            vi.useFakeTimers();
            const call = domain === 'activity' ? mockUserService.importServiceHistoryForCurrentUser : mockUserService.backfillCorosSleepForCurrentUser;
            const nextAllowedAtMs = Date.now() + 60_000;
            const code = domain === 'activity' ? 'functions/permission-denied' : 'functions/resource-exhausted';
            const prefix = domain === 'activity' ? 'History import is not allowed until ' : 'Sleep backfill is not allowed until ';
            call.mockRejectedValueOnce(Object.assign(new Error(prefix + new Date(nextAllowedAtMs).toISOString()), { code }));
            const submission = submit(domain);
            await vi.advanceTimersByTimeAsync(100);
            await submission;
            expect(mockLoggerService.error).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            await reopen();

            if (domain === 'activity') {
                expect(fixture.nativeElement.querySelector('app-status-info[title="Next Available Import"]')).not.toBeNull();
                expect(component.nextImportAvailableDate.getTime()).toBe(nextAllowedAtMs);
            } else {
                expect(fixture.nativeElement.textContent).toContain('Next available');
                component.sleepSyncStatus.set('error'); fixture.detectChanges();
                expect(fixture.nativeElement.querySelector('[aria-label="Sleep history import timing"]').textContent)
                    .toContain(formatDate(nextAllowedAtMs, 'medium', 'en-US'));
                expect(component.canSubmitSleepBackfill).toBe(false);
                component.sleepSyncStatus.set('ready'); fixture.detectChanges();
            }

            await submit(domain);
            expect(call).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(nextAllowedAtMs - Date.now());
            fixture.detectChanges();
            expect(domain === 'activity' ? component.formGroup.enabled : component.canSubmitSleepBackfill).toBe(true);
        });

        it.each(['activity', 'sleep'] as const)('still reports unrelated %s permission/rate-limit failures', async domain => {
            await reopen();
            const call = domain === 'activity' ? mockUserService.importServiceHistoryForCurrentUser : mockUserService.backfillCorosSleepForCurrentUser;

            const error = Object.assign(new Error('Provider access rejected'), {
                code: domain === 'activity' ? 'functions/permission-denied' : 'functions/resource-exhausted',
            });

            call.mockRejectedValueOnce(error);
            await submit(domain);
            expect(mockLoggerService.error).toHaveBeenCalledWith(error);
            expect(haptics.error).toHaveBeenCalledTimes(1);
        });

        it('waits for a successful Sleep sync-state read and stays locked after a read error', async () => {
            const state$ = new Subject<SleepSyncState | null>();
            mockSleepService.watchSyncState.mockReturnValueOnce(state$);
            await reopen();
            expect(component.sleepSyncStatus()).toBe('loading');
            expect(component.canSubmitSleepBackfill).toBe(false);
            expect(fixture.nativeElement.textContent).toContain('Checking when the next import is available');
            await submit('sleep');
            expect(mockUserService.backfillCorosSleepForCurrentUser).not.toHaveBeenCalled();
            expect(haptics.selection).not.toHaveBeenCalled();
            state$.next({ nextBackfillAllowedAtMs: Date.now() + 60_000 } as SleepSyncState);
            state$.error(new Error('sync-state unavailable'));
            fixture.detectChanges();
            expect(component.sleepSyncStatus()).toBe('error');
            expect(component.canSubmitSleepBackfill).toBe(false);
            expect(component.isSleepBackfillCooldownActive).toBe(true);
            expect(fixture.nativeElement.textContent).toContain('Retry status check');
            const retry$ = new Subject<SleepSyncState | null>();
            mockSleepService.watchSyncState.mockReturnValueOnce(retry$);
            component.retrySleepSyncState();
            expect(component.sleepSyncStatus()).toBe('loading');
            expect(component.isSleepBackfillCooldownActive).toBe(true);
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            retry$.next(null);
            expect(component.sleepSyncStatus()).toBe('ready');
            expect(component.canSubmitSleepBackfill).toBe(true);
        });

        it('keeps a missing Sleep sync-state error locked until Retry resolves successfully', async () => {
            const state$ = new Subject<SleepSyncState | null>();
            mockSleepService.watchSyncState.mockReturnValueOnce(state$);
            await reopen();
            state$.error(new Error('no readable sync state'));
            expect(component.canSubmitSleepBackfill).toBe(false);
            mockSleepService.watchSyncState.mockReturnValueOnce(of(null));
            component.retrySleepSyncState();
            expect(component.canSubmitSleepBackfill).toBe(true);
        });

        it('times out an unconfirmed server Sleep status read, stays locked, and permits a successful retry', async () => {
            const state$ = new Subject<SleepSyncState | null>();
            mockSleepService.watchSyncState.mockReturnValueOnce(state$);
            vi.useFakeTimers();
            await reopen();
            expect(mockSleepService.watchSyncState).toHaveBeenCalledWith('123', 'COROSAPI', { waitForServer: true });
            await vi.advanceTimersByTimeAsync(10_000);
            fixture.detectChanges();
            expect(component.sleepSyncStatus()).toBe('error');
            expect(component.canSubmitSleepBackfill).toBe(false);
            expect(fixture.nativeElement.textContent).toContain('Retry status check');
            expect(state$.observed).toBe(false);
            expect(haptics.error).not.toHaveBeenCalled();
            expect(mockUserService.backfillCorosSleepForCurrentUser).not.toHaveBeenCalled();
            mockSleepService.watchSyncState.mockReturnValueOnce(of(null));
            component.retrySleepSyncState();
            expect(component.sleepSyncStatus()).toBe('ready');
            expect(component.canSubmitSleepBackfill).toBe(true);
            expect(haptics.selection).toHaveBeenCalledTimes(1);
        });

        it('keeps a confirmed Sleep status listener alive beyond its initial read timeout', async () => {
            const state$ = new Subject<SleepSyncState | null>();
            mockSleepService.watchSyncState.mockReturnValueOnce(state$);
            vi.useFakeTimers();
            await reopen();
            state$.next(null);
            await vi.advanceTimersByTimeAsync(20_000);
            expect(component.sleepSyncStatus()).toBe('ready');
            expect(state$.observed).toBe(true);
            state$.next({ nextBackfillAllowedAtMs: Date.now() + 60_000 } as SleepSyncState);
            expect(component.canSubmitSleepBackfill).toBe(false);
            expect(mockLoggerService.error).not.toHaveBeenCalled();
        });

        it('gives Sleep success feedback once for an accepted request and stays silent on initialization', async () => {
            await reopen();
            expect(haptics.selection).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
            await submit('sleep');
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            expect(haptics.success).toHaveBeenCalledTimes(1);
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it('does not apply a late Sleep result or feedback to a different account', async () => {
            const user$ = new Subject<any>();
            mockAuthService.user$ = user$;
            await reopen();
            let resolve!: (value: unknown) => void;
            mockUserService.backfillCorosSleepForCurrentUser.mockReturnValueOnce(new Promise(value => resolve = value));
            const submission = submit('sleep');
            user$.next({ uid: 'different-owner', stripeRole: 'pro' });
            resolve({ queued: 4, nextAllowedAtMs: Date.now() + 60_000 });
            await submission;
            fixture.detectChanges();
            expect(component.pendingSleepBackfillResult()).toBeNull();
            expect(snackBar.open).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
            expect(component.canSubmitSleepBackfill).toBe(true);
        });

        it('does not apply a late Sleep result or feedback to a different provider', async () => {
            await reopen();
            let resolve!: (value: unknown) => void;
            mockUserService.backfillCorosSleepForCurrentUser.mockReturnValueOnce(new Promise(value => resolve = value));
            const submission = submit('sleep');
            fixture.componentRef.setInput('serviceName', ServiceNames.SuuntoApp);
            fixture.detectChanges();
            resolve({ queued: 4, nextAllowedAtMs: Date.now() + 60_000 });
            await submission;
            expect(component.pendingSleepBackfillResult()).toBeNull();
            expect(snackBar.open).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
        });

        it.each(['account', 'provider'] as const)('keeps late feedback silent after leaving and returning to the same %s', async context => {
            const user$ = new Subject<any>();
            mockAuthService.user$ = user$;
            await reopen();
            let resolve!: (value: unknown) => void;
            mockUserService.backfillCorosSleepForCurrentUser.mockReturnValueOnce(new Promise(value => resolve = value));
            const submission = submit('sleep');

            if (context === 'account') {
                user$.next({ uid: 'other', stripeRole: 'pro' });
                user$.next({ uid: '123', stripeRole: 'pro' });
            } else {
                fixture.componentRef.setInput('serviceName', ServiceNames.SuuntoApp);
                fixture.detectChanges();
                fixture.componentRef.setInput('serviceName', ServiceNames.COROSAPI);
                fixture.detectChanges();
            }

            resolve({ queued: 4, nextAllowedAtMs: Date.now() + 60_000 });
            await submission;
            expect(component.pendingSleepBackfillResult()?.queued).toBe(4);
            expect(snackBar.open).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
        });

        it('retains an empty activity acknowledgement while allowing a new range', async () => {
            await reopen();
            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce({ stats: { successCount: 0 } });
            await submit('activity');
            await reopen();
            expect(fixture.nativeElement.textContent).toContain('0 activities scheduled');
            expect(component.formGroup.enabled).toBe(true);
        });

        it('unlocks an accepted activity request at expiry and clears its active confirmation', async () => {
            await reopen();
            vi.useFakeTimers();
            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce({ stats: { successCount: HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT } });
            const submission = submit('activity');
            await vi.advanceTimersByTimeAsync(100);
            await submission;
            fixture.detectChanges();
            expect(component.formGroup.disabled).toBe(true);
            expect(fixture.nativeElement.querySelector('app-status-info[title="Import started"]')).not.toBeNull();
            await vi.advanceTimersByTimeAsync(86_400_000);
            fixture.detectChanges();
            expect(component.formGroup.enabled).toBe(true);
            expect(fixture.nativeElement.querySelector('app-status-info[title="Import started"]')).toBeNull();
        });

        it.each([ServiceNames.COROSAPI, ServiceNames.SuuntoApp, ServiceNames.WahooAPI, ServiceNames.GarminAPI])(
            'unlocks %s metadata cooldown at the exact timer deadline', async provider => {
                await reopen(provider);
                vi.useFakeTimers();
                const cooldownMs = provider === ServiceNames.GarminAPI ? component.garminCooldownDays * 86_400_000 : 86_400_000;
                fixture.componentRef.setInput('userMetaForService', {
                    didLastHistoryImport: Date.now() - cooldownMs + 1_000,
                    processedActivitiesFromLastHistoryImportCount: HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT,
                });
                fixture.detectChanges();
                expect(component.formGroup.disabled).toBe(true);
                await vi.advanceTimersByTimeAsync(1_000);
                fixture.detectChanges();
                expect(component.isAllowedToDoHistoryImport).toBe(true);
                expect(component.formGroup.enabled).toBe(true);
            },
        );

        it.each(['activity cooldown', 'sleep cooldown', 'activity lease'] as const)(
            'keeps Angular stable while waiting for the %s deadline', async deadline => {
                const sleepState$ = new Subject<SleepSyncState | null>();
                mockSleepService.watchSyncState.mockReturnValueOnce(sleepState$);
                await reopen(deadline === 'activity lease' ? ServiceNames.GarminAPI : ServiceNames.COROSAPI);
                // Vitest does not install a ProxyZone per test. Keep Angular's timer tracking
                // active while controlling the deadline; generic fake timers would bypass it.
                // SAFETY: src/test-setup.ts loads zone.js/testing, which installs ProxyZoneSpec on Zone.
                const { ProxyZoneSpec } = Zone as typeof Zone & { ProxyZoneSpec: new () => ZoneSpec };
                Zone.current.fork(new ProxyZoneSpec()).run(fakeAsync(() => {
                    // Keep the separate midnight refresh outside this deadline's time window.
                    const midday = new Date();
                    midday.setDate(midday.getDate() + 1);
                    midday.setHours(12, 0, 0, 0);
                    tick(midday.getTime() - Date.now());
                    const zone = new NgZone({ enableLongStackTrace: false });
                    Reflect.set(component, 'ngZone', zone);
                    const nextAllowedAtMs = Date.now() + 100;
                    const expiryZone = vi.fn(() => NgZone.isInAngularZone());
                    let expirySubscription: ReturnType<typeof zone.onUnstable.subscribe> | undefined;

                    try {
                        zone.run(() => {
                            if (deadline === 'sleep cooldown') {
                                sleepState$.next({
                                    provider: ServiceNames.COROSAPI,
                                    status: 'ready',
                                    nextBackfillAllowedAtMs: nextAllowedAtMs,
                                    updatedAtMs: Date.now(),
                                });
                            } else {
                                component.userMetaForService = deadline === 'activity lease'
                                    ? { historyImportLeaseExpiresAt: nextAllowedAtMs }
                                    : {
                                        didLastHistoryImport: nextAllowedAtMs - 86_400_000,
                                        processedActivitiesFromLastHistoryImportCount: HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT,
                                    };
                                component.ngOnChanges({});
                            }
                        });

                        if (deadline === 'sleep cooldown') expect(component.canSubmitSleepBackfill).toBe(false);
                        else expect(component.formGroup.disabled).toBe(true);
                        expect(zone.hasPendingMacrotasks).toBe(false);
                        expirySubscription = zone.onUnstable.subscribe(expiryZone);
                        tick(99);
                        expect(expiryZone).not.toHaveBeenCalled();

                        if (deadline === 'sleep cooldown') expect(component.canSubmitSleepBackfill).toBe(false);
                        else expect(component.formGroup.disabled).toBe(true);
                        tick(1);
                        expect(expiryZone).toHaveBeenCalled();

                        if (deadline === 'sleep cooldown') expect(component.canSubmitSleepBackfill).toBe(true);
                        else expect(component.formGroup.enabled).toBe(true);
                        expect(expiryZone.mock.results.every(result => result.value === true)).toBe(true);
                        expect(haptics.selection).not.toHaveBeenCalled();
                        expect(haptics.success).not.toHaveBeenCalled();
                        expect(haptics.error).not.toHaveBeenCalled();
                    } finally {
                        expirySubscription?.unsubscribe();
                        fixture.destroy();
                    }

                    expect(zone.hasPendingMacrotasks).toBe(false);
                }, { flush: false }));
            },
        );

        it.each([ServiceNames.COROSAPI, ServiceNames.SuuntoApp, ServiceNames.WahooAPI, ServiceNames.GarminAPI])(
            'allows the current day when the %s cooldown expires on a later day', async provider => {
                await reopen(provider);
                vi.useFakeTimers();
                const cooldownMs = provider === ServiceNames.GarminAPI ? component.garminCooldownDays * 86_400_000 : 86_400_000;
                fixture.componentRef.setInput('userMetaForService', {
                    didLastHistoryImport: Date.now(),
                    processedActivitiesFromLastHistoryImportCount: HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT,
                });
                fixture.detectChanges();
                expect(component.formGroup.disabled).toBe(true);

                await vi.advanceTimersByTimeAsync(cooldownMs);
                fixture.detectChanges();
                expect(component.formGroup.enabled).toBe(true);
                const endDate = component.formGroup.get('endDate')!;
                endDate.setValue(dayjs().endOf('day'));
                fixture.detectChanges();
                expect(endDate.hasError('matDatepickerMax')).toBe(false);
                expect(component.today.isSame(dayjs(), 'day')).toBe(true);

                endDate.setValue(dayjs().add(1, 'day').endOf('day'));
                fixture.detectChanges();
                expect(endDate.hasError('matDatepickerMax')).toBe(true);
            },
        );

        it.each([
            ['2026-12-31', '2026-09-30'],
            ['2026-05-31', '2026-02-28'],
            ['2024-05-31', '2024-02-29'],
        ])('allows the default COROS range at month end on %s', async (currentDate, minimumDate) => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date(`${currentDate}T12:00:00`));
            fixture.destroy();
            fixture = TestBed.createComponent(HistoryImportFormComponent);
            component = fixture.componentInstance;
            component.serviceName = ServiceNames.COROSAPI;
            component.providerConnected = true;
            fixture.detectChanges();
            await fixture.whenStable();
            component.formGroup.get('accepted')!.setValue(true);
            fixture.detectChanges();

            expect(dayjs(component.minDate).format('YYYY-MM-DD')).toBe(minimumDate);
            expect(dayjs(component.formGroup.get('startDate')!.value).format('YYYY-MM-DD')).toBe(minimumDate);
            expect(component.formGroup.get('startDate')!.hasError('matDatepickerMin')).toBe(false);
            expect(component.formGroup.valid).toBe(true);
        });

        it.each([ServiceNames.COROSAPI, ServiceNames.SuuntoApp, ServiceNames.WahooAPI, ServiceNames.GarminAPI])(
            'refreshes %s calendar limits when an idle dialog stays open overnight', async provider => {
                fixture.destroy();
                vi.useFakeTimers();
                vi.setSystemTime(new Date(2026, 9, 10, 23, 59, 59));
                fixture = TestBed.createComponent(HistoryImportFormComponent);
                component = fixture.componentInstance;
                component.serviceName = provider;
                component.providerConnected = true;
                fixture.detectChanges();
                await fixture.whenStable();
                component.formGroup.get('accepted')!.setValue(true);
                fixture.detectChanges();
                const selectedStart = component.formGroup.get('startDate')!.value;
                const selectedEnd = component.formGroup.get('endDate')!.value;

                await vi.advanceTimersByTimeAsync(1_000);
                fixture.detectChanges();
                expect(component.today.isSame(dayjs(), 'day')).toBe(true);
                expect(component.formGroup.get('startDate')!.value).toBe(selectedStart);
                expect(component.formGroup.get('endDate')!.value).toBe(selectedEnd);
                component.formGroup.get('endDate')!.setValue(dayjs().endOf('day'));
                fixture.detectChanges();
                expect(component.formGroup.get('endDate')!.hasError('matDatepickerMax')).toBe(false);
                const updatedEnd = component.formGroup.get('endDate')!.value;
                const currentDate = new Date();
                const nextMidnight = new Date(currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate() + 1);
                await vi.advanceTimersByTimeAsync(nextMidnight.getTime() - Date.now());
                fixture.detectChanges();
                expect(component.today.isSame(dayjs(), 'day')).toBe(true);
                expect(component.formGroup.get('startDate')!.value).toBe(selectedStart);
                expect(component.formGroup.get('endDate')!.value).toBe(updatedEnd);
                expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
                expect(haptics.selection).not.toHaveBeenCalled();
                expect(haptics.success).not.toHaveBeenCalled();
                expect(haptics.error).not.toHaveBeenCalled();

                const refreshTimer = component['cooldownTimer'];
                const clearTimer = vi.spyOn(globalThis, 'clearTimeout');
                const refresh = vi.spyOn(component as any, 'processChanges');
                fixture.destroy();
                expect(clearTimer).toHaveBeenCalledWith(refreshTimer);
                await vi.advanceTimersByTimeAsync(86_400_000);
                expect(refresh).not.toHaveBeenCalled();
            },
        );

        it.each([ServiceNames.COROSAPI, ServiceNames.GarminAPI])(
            'revalidates the %s minimum before submission when the midnight refresh is delayed', async provider => {
                vi.useFakeTimers();
                vi.setSystemTime(new Date(2026, 9, 10, 23, 59, 59));
                await reopen(provider);
                component.formGroup.get('startDate')!.setValue(dayjs(component.minDate));
                fixture.detectChanges();
                const selectedStart = component.formGroup.get('startDate')!.value;
                expect(component.formGroup.valid).toBe(true);

                vi.setSystemTime(new Date(2026, 9, 11, 0, 0, 1));
                await submit('activity');

                expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
                expect(component.formGroup.get('startDate')!.hasError('historyDateMin')).toBe(true);
                expect(component.formGroup.get('startDate')!.value).toBe(selectedStart);
                expect(haptics.selection).not.toHaveBeenCalled();
                expect(haptics.success).not.toHaveBeenCalled();
                expect(haptics.error).not.toHaveBeenCalled();

                fixture.detectChanges();
                expect(fixture.nativeElement.textContent).toContain(`Start date must be on or after ${formatDate(component.minDate!, 'mediumDate', 'en-US')}`);
                expect(fixture.nativeElement.querySelector('.qs-form-actions button').disabled).toBe(true);

                component.formGroup.get('startDate')!.setValue(dayjs(component.minDate));
                fixture.detectChanges();
                expect(component.formGroup.valid).toBe(true);
                await submit('activity');
                expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
                expect(haptics.selection).toHaveBeenCalledTimes(1);
                expect(haptics.success).toHaveBeenCalledTimes(1);
            },
        );

        it.each([ServiceNames.COROSAPI, ServiceNames.SuuntoApp, ServiceNames.WahooAPI, ServiceNames.GarminAPI])(
            'shows the stored %s cooldown without claiming that its import is still running', async provider => {
                await reopen(provider);
                fixture.componentRef.setInput('userMetaForService', {
                    didLastHistoryImport: Date.now() - 12 * 3_600_000,
                    processedActivitiesFromLastHistoryImportCount: HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT,
                });
                fixture.detectChanges();

                expect(component.formGroup.disabled).toBe(true);
                expect(component.isActivityHistoryImportRunning()).toBe(false);
                const timing = requireTestElement(fixture.nativeElement.querySelector('[aria-label="Activity history import timing"]'), HTMLElement);
                expect(timing).not.toBeNull();
                expect(timing.textContent).toContain('Last requested: ' + formatDate(component.userMetaForService!.didLastHistoryImport!, 'medium', 'en-US'));
                expect(timing.textContent).toContain('Next available: ' + formatDate(component.nextImportAvailableDate, 'medium', 'en-US'));
                expect(fixture.nativeElement.querySelector('app-status-info[title="History import cooldown"]')).toBeNull();
                expect(fixture.nativeElement.querySelector('app-status-info[title="Import In Progress"]')).toBeNull();
                expect(fixture.nativeElement.querySelector('app-status-info[title="Import Active"]')).toBeNull();
                expect(fixture.nativeElement.textContent).not.toContain('Activities are arriving via Garmin push.');
                expect(fixture.nativeElement.textContent).toContain(formatDate(component.nextImportAvailableDate, 'medium', 'en-US'));
            },
        );

        it('retains a Garmin request acknowledgement without renewing a delivery promise after reopening', async () => {
            await reopen(ServiceNames.GarminAPI);
            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce(undefined);
            await submit('activity');
            vi.useFakeTimers();
            await vi.advanceTimersByTimeAsync(86_400_000);
            await reopen(ServiceNames.GarminAPI);

            expect(component.formGroup.disabled).toBe(true);
            expect(fixture.nativeElement.textContent).toContain('Garmin accepted this history request.');
            expect(fixture.nativeElement.textContent).not.toContain('over the coming hours/days');
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
        });

        it.each([
            [ServiceNames.GarminAPI, 'getGarminHealthSyncAvailabilityForCurrentUser', 'backfillGarminHealthForCurrentUser', 'Sleep & available Health history'],
            [ServiceNames.SuuntoApp, 'getSuuntoHealthSyncAvailabilityForCurrentUser', 'backfillSuuntoSleepForCurrentUser', 'Sleep & 24/7 Health history'],
        ] as const)('retains the accepted %s Health scope when availability changes on reopen', async (provider, availability, backfill, scope) => {
            mockUserService[availability].mockResolvedValueOnce(true);
            await reopen(provider);
            mockUserService[backfill].mockResolvedValueOnce({
                queued: 10, sleepQueued: 10, healthQueued: 20,
                startDate: '2026-07-09', endDate: '2026-10-09', nextAllowedAtMs: Date.now() + 60_000,
            });
            await submit('sleep');
            await reopen(provider);
            expect(component.isSleepAndHealthBackfill).toBe(false);
            expect(component.historyBackfillResultText).toBe(`${scope} import started for 10 Sleep date ranges and 20 Health requests`);
        });

        it('handles the actual Garmin activity cooldown message across reopenings', async () => {
            await reopen(ServiceNames.GarminAPI);
            const nextAllowedAtMs = Date.now() + 60_000;
            mockUserService.importServiceHistoryForCurrentUser.mockRejectedValueOnce(Object.assign(
                new Error(`History import cannot happen before ${new Date(nextAllowedAtMs).toISOString()}`),
                { code: 'functions/permission-denied' },
            ));
            await submit('activity');
            await reopen(ServiceNames.GarminAPI);
            expect(mockLoggerService.error).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
            expect(component.formGroup.disabled).toBe(true);
            expect(component.nextImportAvailableDate.getTime()).toBe(nextAllowedAtMs);
        });

        it.each([ServiceNames.COROSAPI, ServiceNames.GarminAPI])('shows the retained %s next-available date after reopening later', async provider => {
            await reopen(provider);
            vi.useFakeTimers();
            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce({ stats: { successCount: HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT } });
            await submit('activity');
            const deadline = component.nextImportAvailableDate.getTime();
            await vi.advanceTimersByTimeAsync(3_600_000);
            await reopen(provider);
            const text = fixture.nativeElement.textContent;
            expect(text).toContain(`Next import available on ${formatDate(deadline, 'medium', 'en-US')}`);
            expect(text).not.toContain('Next import available in 30 days');
        });

        it.each([ServiceNames.WahooAPI, ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('retains a late %s running response and blocks immediate retries across reopening', async provider => {
            await reopen(provider);
            vi.useFakeTimers();
            let reject!: (error: Error) => void;
            mockUserService.importServiceHistoryForCurrentUser.mockReturnValueOnce(new Promise((_resolve, failure) => reject = failure));
            const submission = submit('activity');
            fixture.destroy();
            reject(Object.assign(new Error('History import is already running.'), { code: 'functions/already-exists' }));
            await submission;
            await reopen(provider);
            expect(component.isActivityHistoryImportRunning()).toBe(true);
            expect(component.formGroup.disabled).toBe(true);
            expect(fixture.nativeElement.querySelector('app-status-info[title="Import already running"]')).not.toBeNull();
            await submit('activity');
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
            expect(snackBar.open).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(5_000);
            fixture.detectChanges();
            expect(component.formGroup.enabled).toBe(true);
        });

        it.each([ServiceNames.WahooAPI, ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('keeps a late %s busy reply scoped to the original account', async provider => {
            const user$ = new Subject<{ uid: string; stripeRole: string }>();
            mockAuthService.user$ = user$;
            await reopen(provider);
            let reject!: (error: Error) => void;
            mockUserService.importServiceHistoryForCurrentUser.mockReturnValueOnce(new Promise((_resolve, failure) => reject = failure));
            const submission = submit('activity');
            user$.next({ uid: 'different-owner', stripeRole: 'pro' });
            reject(Object.assign(new Error('A recent-history import is already running. Please wait for it to finish.'), { code: 'functions/already-exists' }));
            await submission;
            fixture.detectChanges();

            expect(component.isActivityHistoryImportRunning()).toBe(false);
            expect(component.formGroup.enabled).toBe(true);
            expect(mockLoggerService.error).not.toHaveBeenCalled();
            expect(snackBar.open).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it.each([ServiceNames.WahooAPI, ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('keeps %s locked by live metadata after its local retry buffer expires', async provider => {
            await reopen(provider);
            vi.useFakeTimers();
            mockUserService.importServiceHistoryForCurrentUser.mockRejectedValueOnce(Object.assign(
                new Error('History import is already running.'), { code: 'functions/already-exists' },
            ));
            await submit('activity');
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: Date.now() + 10_000 });
            fixture.detectChanges();
            await vi.advanceTimersByTimeAsync(5_000);
            expect(component.formGroup.disabled).toBe(true);
            await vi.advanceTimersByTimeAsync(5_000);
            expect(component.formGroup.enabled).toBe(true);
        });

        it.each([1250, 6250])('keeps queued feedback honest after reopening and elapsed time for %i activities', async count => {
            await reopen();
            vi.useFakeTimers();
            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce({ stats: { successCount: count } });
            await submit('activity');
            await vi.advanceTimersByTimeAsync(2 * 86_400_000);
            await reopen();
            const copy = fixture.nativeElement.textContent;
            expect(copy).toContain(`${count} activities scheduled.`);
            expect(copy).toContain('Timing depends on the provider and queued work.');
            expect(copy).not.toMatch(/Estimated to finish|estimate has passed|very soon|day capacity/);
            expect(component.formGroup.disabled).toBe(true);
        });

        it.each(['activity', 'sleep'] as const)('releases a cancelled %s request without error feedback', async domain => {
            await reopen();
            const call = domain === 'activity' ? mockUserService.importServiceHistoryForCurrentUser : mockUserService.backfillCorosSleepForCurrentUser;
            call.mockRejectedValueOnce(new Error('Operation cancelled because its account or view changed.'));
            await submit(domain);
            const args = call.mock.calls[0];
            expect(args[domain === 'activity' ? 3 : 0]).toBe('123');
            expect(mockLoggerService.error).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
            await reopen();
            expect(domain === 'activity' ? component.formGroup.enabled : component.canSubmitSleepBackfill).toBe(true);
        });
    });

    describe.each([
        [ServiceNames.WahooAPI, 'Wahoo'],
        [ServiceNames.GarminAPI, 'Garmin'],
        [ServiceNames.SuuntoApp, 'Suunto'],
        [ServiceNames.COROSAPI, 'COROS'],
    ] as const)('%s running activity history imports', (serviceName, providerName) => {
        beforeEach(async () => {
            await fixture.whenStable();
            fixture.componentRef.setInput('serviceName', serviceName);
            fixture.componentRef.setInput('userMetaForService', {});
            fixture.detectChanges();
            component.formGroup.patchValue({ startDate: new Date(), endDate: new Date(), accepted: true });
        });

        afterEach(() => {
            fixture.destroy();
            vi.useRealTimers();
        });

        it('blocks a reopened dialog from submitting while its live history lease is active', async () => {
            fixture.destroy();
            fixture = TestBed.createComponent(HistoryImportFormComponent);
            component = fixture.componentInstance;
            fixture.componentRef.setInput('serviceName', serviceName);
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: Date.now() + 60_000 });
            fixture.detectChanges();
            await Promise.resolve();
            fixture.detectChanges();
            component.formGroup.patchValue({ startDate: new Date(), endDate: new Date(), accepted: true });

            expect(component.formGroup.disabled).toBe(true);
            expect(fixture.nativeElement.textContent).toContain(`A ${providerName} history import is already running`);
            expect(fixture.nativeElement.querySelector('.history-import-form')).toBeNull();
            await component.onSubmit(new Event('submit'));
            expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
            expect(haptics.selection).not.toHaveBeenCalled();
        });

        it.each(['clears', 'expires'] as const)('resumes the form when the live lease %s', async change => {
            vi.useFakeTimers();
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: Date.now() + 5_000 });
            fixture.detectChanges();
            expect(component.formGroup.disabled).toBe(true);

            if (change === 'clears') {
                fixture.componentRef.setInput('userMetaForService', {});
            } else {
                await vi.advanceTimersByTimeAsync(5_000);
            }

            fixture.detectChanges();

            expect(component.formGroup.enabled).toBe(true);
            expect(fixture.nativeElement.querySelector('.history-import-form')).not.toBeNull();
            expect(haptics.selection).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
        });

        it('preserves the normal cooldown when a running import completes', () => {
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: Date.now() + 60_000 });
            fixture.detectChanges();
            fixture.componentRef.setInput('userMetaForService', {
                didLastHistoryImport: Date.now(),
                processedActivitiesFromLastHistoryImportCount: 100,
            });
            fixture.detectChanges();

            expect(component.formGroup.disabled).toBe(true);
            expect(component.isAllowedToDoHistoryImport).toBe(false);
            expect(fixture.nativeElement.textContent).not.toContain(`A ${providerName} history import is already running`);
            expect(component.nextImportAvailableDate.getTime()).toBeGreaterThan(Date.now());
        });

        it('keeps a renewed lease active after the previous expiry passes', async () => {
            vi.useFakeTimers();
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: Date.now() + 5_000 });
            fixture.detectChanges();
            await vi.advanceTimersByTimeAsync(1_000);
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: Date.now() + 10_000 });
            fixture.detectChanges();
            await vi.advanceTimersByTimeAsync(4_000);
            fixture.detectChanges();

            expect(component.formGroup.disabled).toBe(true);
            expect(component.isActivityHistoryImportRunning()).toBe(true);
            await vi.advanceTimersByTimeAsync(6_000);
            fixture.detectChanges();
            expect(component.formGroup.enabled).toBe(true);
        });

        it('cleans up the expiry timer when the dialog is closed', async () => {
            vi.useFakeTimers();
            const setTimer = vi.spyOn(globalThis, 'setTimeout');
            const clearTimer = vi.spyOn(globalThis, 'clearTimeout');
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: Date.now() + 5_000 });
            fixture.detectChanges();
            const timerIndex = setTimer.mock.calls.findIndex(([, delay]) => delay === 5_000);
            expect(timerIndex).toBeGreaterThanOrEqual(0);
            const expiryTimer = setTimer.mock.results[timerIndex].value;
            fixture.destroy();
            expect(clearTimer).toHaveBeenCalledWith(expiryTimer);
            await vi.advanceTimersByTimeAsync(5_000);
            expect(component.isActivityHistoryImportRunning()).toBe(true);
            expect(haptics.selection).not.toHaveBeenCalled();
        });

        it('does not initialize live import state after a dialog closes during authentication', async () => {
            let resolveUser!: (value: { uid: string; stripeRole: string }) => void;
            mockAuthService.getUser.mockReturnValueOnce(new Promise(resolve => { resolveUser = resolve; }));
            fixture.destroy();
            fixture = TestBed.createComponent(HistoryImportFormComponent);
            component = fixture.componentInstance;
            fixture.componentRef.setInput('serviceName', serviceName);
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: Date.now() + 60_000 });
            fixture.detectChanges();
            fixture.destroy();
            resolveUser({ uid: '123', stripeRole: 'pro' });
            await Promise.resolve();

            expect(component.isActivityHistoryImportRunning()).toBe(false);
            expect(component.isAllowedToDoHistoryImport).toBe(false);
            expect(haptics.selection).not.toHaveBeenCalled();
        });

        it('keeps the dispatched request locked when live metadata becomes busy', async () => {
            vi.useFakeTimers();
            let resolveImport!: (value: boolean) => void;
            mockUserService.importServiceHistoryForCurrentUser.mockReturnValueOnce(new Promise<boolean>(resolve => { resolveImport = resolve; }));
            const submission = component.onSubmit(new Event('submit'));
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: Date.now() + 5_000 });
            fixture.detectChanges();
            await component.onSubmit(new Event('submit'));
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
            expect(component.isSubmitting).toBe(true);
            resolveImport(true);
            await submission;

            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
            expect(component.formGroup.disabled).toBe(true);
            expect(component.isSubmitting).toBe(false);
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            expect(haptics.success).toHaveBeenCalledTimes(1);
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it('keeps submission disabled through metadata refresh and after success', async () => {
            vi.useFakeTimers();
            let resolveImport!: (value: boolean) => void;
            mockUserService.importServiceHistoryForCurrentUser.mockReturnValueOnce(new Promise<boolean>(resolve => { resolveImport = resolve; }));
            const submission = component.onSubmit(new Event('submit'));
            await vi.advanceTimersByTimeAsync(100);
            fixture.componentRef.setInput('userMetaForService', {});
            fixture.detectChanges();
            expect(component.formGroup.disabled).toBe(true);
            await component.onSubmit(new Event('submit'));
            resolveImport(true);
            await submission;
            await component.onSubmit(new Event('submit'));

            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
            expect(component.formGroup.disabled).toBe(true);
            expect(component.isHistoryImportPending()).toBe(true);
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            expect(haptics.success).toHaveBeenCalledTimes(1);
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it.each([undefined, null, Number.NaN, Number.POSITIVE_INFINITY, 0])('ignores an absent or invalid lease expiry %s', expiry => {
            fixture.componentRef.setInput('userMetaForService', { historyImportLeaseExpiresAt: expiry });
            fixture.detectChanges();
            expect(component.formGroup.enabled).toBe(true);
        });

        it('does not use an automatic reservation expiry as a browser lock deadline', () => {
            fixture.componentRef.setInput('userMetaForService', { connectionHistoryReservationExpiresAt: Date.now() + 7 * 86_400_000 });
            fixture.detectChanges();

            expect(component.isActivityHistoryImportRunning()).toBe(false);
            expect(component.formGroup.enabled).toBe(true);
        });

        it.each(['functions/already-exists', 'already-exists'])('handles %s as a normal running status without a false success', async code => {
            const error = Object.assign(new Error(`A ${providerName} history import is already running.`), { code });
            mockUserService.importServiceHistoryForCurrentUser.mockRejectedValueOnce(error);
            const emit = vi.spyOn(component.importInitiated, 'emit');

            await component.onSubmit(new Event('submit'));

            expect(mockLoggerService.error).not.toHaveBeenCalled();
            expect(snackBar.open).toHaveBeenCalledWith(
                `A ${providerName} history import is already running. Please wait for it to finish.`,
                undefined,
                { duration: 4000 },
            );
            expect(emit).not.toHaveBeenCalled();
            expect(component.isHistoryImportPending()).toBe(false);
            expect(component.pendingImportResult()).toBeNull();
            expect(haptics.selection).toHaveBeenCalledTimes(1);
            expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
        });

        it.each([['provider failure', serviceName, 'functions/unavailable'], ['permission failure', serviceName, 'functions/permission-denied']] as const)(
            'still reports an unexpected import error for %s', async (_case, service, code) => {
                fixture.componentRef.setInput('serviceName', service);
                fixture.detectChanges();
                const error = Object.assign(new Error('Import failed'), { code });
                mockUserService.importServiceHistoryForCurrentUser.mockRejectedValueOnce(error);

                await component.onSubmit(new Event('submit'));

                expect(mockLoggerService.error).toHaveBeenCalledWith(error);
                expect(haptics.error).toHaveBeenCalledTimes(1);
            },
        );

        it.each(['success', 'failure'] as const)('discards late %s feedback after the dialog is closed', async outcome => {
            let resolveImport!: (value: boolean) => void;
            let rejectImport!: (error: Error) => void;
            mockUserService.importServiceHistoryForCurrentUser.mockReturnValueOnce(new Promise<boolean>((resolve, reject) => {
                resolveImport = resolve;
                rejectImport = reject;
            }));
            const emit = vi.spyOn(component.importInitiated, 'emit');
            const submission = component.onSubmit(new Event('submit'));
            await vi.waitFor(() => expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1));
            fixture.destroy();
            const error = new Error('late failure');

            if (outcome === 'success') {
                resolveImport(true);
            } else {
                rejectImport(error);
            }

            await submission;

            expect(emit).not.toHaveBeenCalled();

            if (outcome === 'failure') {
                expect(mockLoggerService.error).toHaveBeenCalledWith(error);
            } else {
                expect(mockLoggerService.error).not.toHaveBeenCalled();
            }

            expect(snackBar.open).not.toHaveBeenCalled();
            expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.error).not.toHaveBeenCalled();
        });
    });

    it.each([
        [ServiceNames.GarminAPI, 2, 'year'],
        [ServiceNames.SuuntoApp, 2, 'year'],
        [ServiceNames.COROSAPI, 3, 'month'],
        [ServiceNames.WahooAPI, 2, 'year'],
    ] as const)('defaults %s activity history to its provider-aware range', (serviceName, amount, unit) => {
        const providerFixture = TestBed.createComponent(HistoryImportFormComponent);
        const providerComponent = providerFixture.componentInstance;
        providerComponent.serviceName = serviceName;

        try {
            providerFixture.detectChanges();

            const actualStart = dayjs(providerComponent.formGroup.get('startDate')?.value).startOf('day');
            const actualEnd = dayjs(providerComponent.formGroup.get('endDate')?.value).startOf('day');
            expect(actualStart.format('YYYY-MM-DD')).toBe(
                actualEnd.subtract(amount, unit).format('YYYY-MM-DD'),
            );
        } finally {
            providerFixture.destroy();
        }
    });

    it.each([
        [ServiceNames.GarminAPI, '2019-02-28T12:34:56.789Z'],
        [ServiceNames.SuuntoApp, '2000-01-01T00:00:00.000Z'],
        [ServiceNames.COROSAPI, '2023-11-29T12:34:56.789Z'],
    ])('uses the same Health boundary as the backend for %s', (provider, expected) => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2024-02-29T12:34:56.789Z'));

        try {
            component.serviceName = provider;
            expect(component.sleepBackfillStartDate?.toISOString()).toBe(expected);
        } finally {
            clock.mockRestore();
        }
    });

    it.each([ServiceNames.SuuntoApp, ServiceNames.GarminAPI])('defaults %s Sleep/Health history to one year with dates collapsed', async provider => {
        await fixture.whenStable();
        component.serviceName = provider;
        component.userMetaForService = { didLastHistoryImport: 0, processedActivitiesFromLastHistoryImportCount: 0 };
        component.providerConnected = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const today = component.sleepHistoryToday;
        const toggle = requireTestElement(fixture.nativeElement.querySelector('.sleep-history-range-toggle'), HTMLButtonElement);
        const editor = requireTestElement(fixture.nativeElement.querySelector('#sleep-history-dates'), HTMLElement);
        expect(component.sleepHistoryDateRange).toEqual({
            startDate: today.subtract(1, 'year').format('YYYY-MM-DD'), endDate: today.format('YYYY-MM-DD'),
        });
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(editor.hidden).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('Selected range:');
        haptics.selection.mockClear();
        toggle.click();
        fixture.detectChanges();
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(editor.hidden).toBe(false);
        expect(haptics.selection).toHaveBeenCalledOnce();

        const start = today.subtract(10, 'day');
        const end = today.subtract(8, 'day');
        component.sleepHistoryDates.patchValue({ startDate: start, endDate: end });
        fixture.detectChanges();
        toggle.click();
        fixture.detectChanges();
        expect(editor.hidden).toBe(true);

        await component.onSleepBackfill(new MouseEvent('click'));

        const request = provider === ServiceNames.SuuntoApp ? mockUserService.backfillSuuntoSleepForCurrentUser
            : mockUserService.backfillGarminHealthForCurrentUser;

        expect(request).toHaveBeenCalledWith('123', { startDate: start.format('YYYY-MM-DD'), endDate: end.format('YYYY-MM-DD') });
    });

    it.each([ServiceNames.SuuntoApp, ServiceNames.GarminAPI])('reuses quick ranges and switches individual date edits to custom for %s', async provider => {
        await fixture.whenStable();
        component.serviceName = provider;
        component.userMetaForService = { didLastHistoryImport: 0, processedActivitiesFromLastHistoryImportCount: 0 };
        component.providerConnected = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();
        component.toggleSleepHistoryDates();
        fixture.detectChanges();

        const select = fixture.debugElement.query(By.css('#sleep-history-dates mat-select')).injector.get(MatSelect);
        expect(select.options.map(option => option.value)).toEqual(['30_days', '90_days', '1_year', '2_years', 'maximum', 'custom']);
        expect(select.value).toBe('1_year');
        const initialActivityRange = component.formGroup.getRawValue();
        const today = component.sleepHistoryToday;
        haptics.selection.mockClear();
        select.selectionChange.emit({ source: select, value: '30_days' });
        fixture.detectChanges();
        expect(component.sleepHistoryDateRange).toEqual({ startDate: today.subtract(29, 'day').format('YYYY-MM-DD'), endDate: today.format('YYYY-MM-DD') });
        expect(haptics.selection).toHaveBeenCalledOnce();
        expect(component.formGroup.getRawValue()).toEqual(initialActivityRange);
        component.onSleepHistoryRangeChange('maximum');
        fixture.detectChanges();
        expect(component.sleepHistoryDateRange?.startDate).toBe(component.sleepHistoryMinimum?.format('YYYY-MM-DD'));
        component.onSleepHistoryRangeChange('90_days');
        fixture.detectChanges();
        expect(component.sleepHistoryDateRange?.startDate).toBe(today.subtract(89, 'day').format('YYYY-MM-DD'));
        component.sleepHistoryDates.patchValue({ endDate: today.subtract(2, 'day') });
        component.onSleepHistoryDatesChange(false);
        fixture.detectChanges();
        expect(select.value).toBe('custom');
        expect(component.sleepHistoryDateRange?.endDate).toBe(today.subtract(2, 'day').format('YYYY-MM-DD'));
    });

    it('marks a cleared date as custom after choosing a preset from an older custom range', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = { didLastHistoryImport: 0, processedActivitiesFromLastHistoryImportCount: 0 };
        component.providerConnected = true;
        component['processChanges']();
        await fixture.whenStable();
        component.toggleSleepHistoryDates();
        fixture.detectChanges();

        const today = component.sleepHistoryToday;
        component.sleepHistoryDates.patchValue({ startDate: today.subtract(12, 'month'), endDate: today.subtract(11, 'month') });
        component.onSleepHistoryDatesChange(false);
        fixture.detectChanges();
        expect(component.selectedSleepHistoryRange).toBe('custom');
        component.onSleepHistoryRangeChange('30_days');
        fixture.detectChanges();
        expect(component.sleepHistoryDateRange).not.toBeNull();
        component.sleepHistoryDates.patchValue({ startDate: null });
        component.onSleepHistoryDatesChange(false);
        fixture.detectChanges();
        expect(component.selectedSleepHistoryRange).toBe('custom');
        expect(component.canSubmitSleepBackfill).toBe(false);
    });

    it('blocks invalid Sleep/Health dates even when the editor is collapsed', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = { didLastHistoryImport: 0, processedActivitiesFromLastHistoryImportCount: 0 };
        component.providerConnected = true;
        component['processChanges']();
        await fixture.whenStable();
        component.sleepHistoryDates.patchValue({ startDate: component.sleepHistoryToday, endDate: component.sleepHistoryToday.subtract(1, 'day') });
        fixture.detectChanges();

        const button = requireTestElement(fixture.nativeElement.querySelector('.sleep-backfill-button'), HTMLButtonElement);
        expect(button.disabled).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('Select valid dates within the available range.');
        await component.onSleepBackfill(new MouseEvent('click'));
        expect(mockUserService.backfillSuuntoSleepForCurrentUser).not.toHaveBeenCalled();
    });

    it('keeps the existing full-range COROS import without a date selector', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.COROSAPI;
        component.userMetaForService = { didLastHistoryImport: 0, processedActivitiesFromLastHistoryImportCount: 0 };
        component.providerConnected = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.sleep-history-range-toggle')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('COROS retains daily data for up to three months.');
        await component.onSleepBackfill(new MouseEvent('click'));
        expect(mockUserService.backfillCorosSleepForCurrentUser).toHaveBeenCalledWith('123');
    });

    it('should render Suunto sleep backfill button for connected Pro users', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const text = fixture.nativeElement.textContent;
        expect(text).toContain('Import Sleep history');
        expect(text).toContain('Requests Suunto sleep');
        expect(text).toContain('Jan 1, 2000');
        expect(text).toContain('Only history available from Suunto can be imported');
        expect(text).toContain('Available now');
    });

    it('should render the combined Suunto Sleep and Health action when Health is enabled', async () => {
        await fixture.whenStable();
        mockUserService.getSuuntoHealthSyncAvailabilityForCurrentUser.mockResolvedValueOnce(true);
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const text = fixture.nativeElement.textContent;
        expect(text).toContain('Sleep & 24/7 Health history');
        expect(text).toContain('Import Sleep & 24/7 Health history');
        expect(text).toContain('Requests Suunto sleep and available 24/7 Health metrics');
    });

    it('keeps the Suunto action sleep-only when the current rollback signal is disabled', async () => {
        await fixture.whenStable();
        mockUserService.getSuuntoHealthSyncAvailabilityForCurrentUser.mockResolvedValueOnce(false);
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const text = fixture.nativeElement.textContent;
        expect(text).toContain('Import Sleep history');
        expect(text).not.toContain('Import Sleep & 24/7 Health history');
        expect(text).not.toContain('available 24/7 Health metrics');
        const sleepButton = requireTestElement(fixture.nativeElement.querySelector('.sleep-backfill-button'), HTMLButtonElement);
        expect(sleepButton.disabled).toBe(false);
    });

    it('keeps Suunto backfill disabled until Health availability resolves', async () => {
        await fixture.whenStable();
        let resolveAvailability!: (available: boolean) => void;
        mockUserService.getSuuntoHealthSyncAvailabilityForCurrentUser.mockReturnValueOnce(
            new Promise<boolean>(resolve => {
                resolveAvailability = resolve;
            }),
        );
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const pendingButton = requireTestElement(fixture.nativeElement.querySelector('.sleep-backfill-button'), HTMLButtonElement);
        const pendingSection = requireTestElement(fixture.nativeElement.querySelector('.sleep-backfill-section'), HTMLElement);
        expect(pendingButton.disabled).toBe(true);
        expect(pendingButton.textContent).toContain('Checking Health availability');
        expect(pendingSection.getAttribute('aria-label')).toBe('Checking Suunto import scope');
        await component.onSleepBackfill(Object.assign(new MouseEvent('click'), {
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        }));
        expect(mockUserService.backfillSuuntoSleepForCurrentUser).not.toHaveBeenCalled();

        resolveAvailability(true);
        await fixture.whenStable();
        fixture.detectChanges();

        const resolvedButton = requireTestElement(fixture.nativeElement.querySelector('.sleep-backfill-button'), HTMLButtonElement);
        expect(resolvedButton.disabled).toBe(false);
        expect(resolvedButton.textContent).toContain('Import Sleep & 24/7 Health history');
    });

    it('fails closed on an availability error and recovers through Retry', async () => {
        await fixture.whenStable();
        mockUserService.getSuuntoHealthSyncAvailabilityForCurrentUser
            .mockRejectedValueOnce(new Error('availability unavailable'));
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const failedButton = requireTestElement(fixture.nativeElement.querySelector('.sleep-backfill-button'), HTMLButtonElement);
        const failedSection = requireTestElement(fixture.nativeElement.querySelector('.sleep-backfill-section'), HTMLElement);
        expect(failedButton.disabled).toBe(true);
        expect(failedButton.textContent).toContain('Health availability unavailable');
        expect(failedButton.textContent).not.toContain('Import Sleep history');
        expect(failedSection.getAttribute('aria-label')).toBe('Suunto import scope unavailable');
        expect(fixture.nativeElement.textContent).toContain('Suunto import scope unavailable');
        expect(fixture.nativeElement.textContent).toContain(
            'Could not determine whether this import includes Health metrics',
        );
        expect(fixture.nativeElement.textContent).toContain('Retry availability check');
        await component.onSleepBackfill(Object.assign(new MouseEvent('click'), {
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        }));
        expect(mockUserService.backfillSuuntoSleepForCurrentUser).not.toHaveBeenCalled();

        mockUserService.getSuuntoHealthSyncAvailabilityForCurrentUser.mockResolvedValueOnce(false);
        component.retryHealthAvailability();
        expect(component.healthAvailabilityState()).toBe('loading');
        await fixture.whenStable();
        fixture.detectChanges();

        expect(mockUserService.getSuuntoHealthSyncAvailabilityForCurrentUser).toHaveBeenCalledTimes(2);
        expect(component.healthAvailabilityState()).toBe('unavailable');
        const retriedButton = requireTestElement(fixture.nativeElement.querySelector('.sleep-backfill-button'), HTMLButtonElement);
        expect(retriedButton.disabled).toBe(false);
        expect(retriedButton.textContent).toContain('Import Sleep history');
    });

    it('should render Garmin sleep backfill button for connected Pro users', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.GarminAPI;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.missingPermissions = [];
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const text = fixture.nativeElement.textContent;
        expect(text).toContain('Import Sleep history');
        expect(text).toContain('Imports Garmin sleep');
        expect(text).toContain('Records may appear gradually');
        expect(text).toContain('Available now');
    });

    it('should render Garmin sleep backfill for newly connected users without activity history meta', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.GarminAPI;
        component.userMetaForService = undefined;
        component.providerConnected = true;
        component.missingPermissions = [];
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const text = fixture.nativeElement.textContent;
        const buttons = queryTestElements(fixture.nativeElement, 'button', HTMLButtonElement);
        const sleepButton = buttons.find(button => button.textContent?.includes('Import Sleep history'));

        expect(text).toContain('Import Sleep history');
        expect(text).toContain('Imports Garmin sleep');
        expect(sleepButton?.disabled).toBe(false);
    });

    it('should not render sleep backfill when the parent provider is disconnected', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.GarminAPI;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = false;
        component.missingPermissions = [];
        component.isPro = true;
        component['processChanges']();
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).not.toContain('Import Sleep history');
    });

    it('should render COROS Sleep and Health backfill for connected Pro users within the provider lookback', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.COROSAPI;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const text = fixture.nativeElement.textContent;
        expect(text).toContain('Sleep & daily Health history');
        expect(text).toContain('Import Sleep & daily Health history');
        expect(text).toContain('Imports available COROS sleep and daily Health metrics');
        expect(text).toContain('up to three months');
        expect(text).toContain('Available now');
    });

    it('should disable sleep backfill during the provider cooldown', async () => {
        await fixture.whenStable();
        const lastRequestedAt = Date.now() - 86_400_000;
        const nextAllowedAt = Date.now() + 60_000;
        mockSleepService.watchSyncState.mockReturnValueOnce(of({
            provider: 'SuuntoApp',
            status: 'ready',
            lastBackfillQueuedAtMs: lastRequestedAt,
            nextBackfillAllowedAtMs: nextAllowedAt,
            updatedAtMs: Date.now(),
        }));
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const buttons = queryTestElements(fixture.nativeElement, 'button', HTMLButtonElement);
        const sleepButton = buttons.find(button => button.textContent?.includes('Import Sleep history'));
        expect(sleepButton?.disabled).toBe(true);
        const timing = requireTestElement(fixture.nativeElement.querySelector('[aria-label="Sleep history import timing"]'), HTMLElement);
        expect(timing.textContent).toContain('Last requested: ' + formatDate(lastRequestedAt, 'medium', 'en-US'));
        expect(timing.textContent).toContain('Next available: ' + formatDate(nextAllowedAt, 'medium', 'en-US'));
        expect(timing.textContent).not.toContain('Available now');
    });

    it('should queue Suunto sleep backfill from the separate action', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();

        await component.onSleepBackfill(Object.assign(new MouseEvent('click'), {
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        }));

        expect(mockUserService.backfillSuuntoSleepForCurrentUser).toHaveBeenCalled();
        expect(mockAnalyticsService.logEvent).toHaveBeenCalledWith('backfilled_sleep_history', {
            method: ServiceNames.SuuntoApp,
            source: 'history_import',
        });
        expect(component.pendingSleepBackfillResult()?.queued).toBe(135);
    });

    it('uses the server Health queue count in the Suunto confirmation', async () => {
        await fixture.whenStable();
        mockUserService.getSuuntoHealthSyncAvailabilityForCurrentUser.mockResolvedValueOnce(true);
        mockUserService.backfillSuuntoSleepForCurrentUser.mockResolvedValueOnce({
            queued: 270,
            sleepQueued: 135,
            healthQueued: 135,
            startDate: '2000-01-01T00:00:00.000Z',
            endDate: '2026-04-30T12:00:00.000Z',
            nextAllowedAtMs: 1_778_244_000_000,
        });
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();

        await component.onSleepBackfill(Object.assign(new MouseEvent('click'), {
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        }));

        expect(snackBar.open).toHaveBeenCalledWith(
            'Suunto Sleep & 24/7 Health history import started for 135 date ranges.',
            undefined,
            { duration: 3000 },
        );
    });

    it('allows another Garmin selection after the provider reports that the first Sleep range is unavailable', async () => {
        await fixture.whenStable();
        mockUserService.getGarminHealthSyncAvailabilityForCurrentUser.mockResolvedValueOnce(false);
        mockUserService.backfillGarminHealthForCurrentUser.mockRejectedValueOnce(Object.assign(
            new Error('Garmin does not provide Sleep history for this date range.'), { code: 'functions/failed-precondition' },
        ));
        component.serviceName = ServiceNames.GarminAPI;
        component.userMetaForService = { didLastHistoryImport: 0, processedActivitiesFromLastHistoryImportCount: 0 };
        component.providerConnected = true;
        component['processChanges']();
        await fixture.whenStable();
        await component.onSleepBackfill(new MouseEvent('click'));
        expect(component.pendingSleepBackfillResult()).toBeNull();
        expect(component.isSleepBackfillCooldownActive).toBe(false);
        expect(component.canSubmitSleepBackfill).toBe(true);
        expect(snackBar.open).toHaveBeenCalledWith('Could not start the Sleep history import: Garmin does not provide Sleep history for this date range.', undefined, { duration: 3000 });
        component.onSleepHistoryRangeChange('30_days');
        await component.onSleepBackfill(new MouseEvent('click'));
        expect(mockUserService.backfillGarminHealthForCurrentUser).toHaveBeenCalledTimes(2);
    });

    it('reports the Garmin Health request count when the selected range has no Sleep requests', async () => {
        await fixture.whenStable();
        mockUserService.getGarminHealthSyncAvailabilityForCurrentUser.mockResolvedValueOnce(true);
        mockUserService.backfillGarminHealthForCurrentUser.mockResolvedValueOnce({
            queued: 0, sleepQueued: 0, healthQueued: 10,
            startDate: '2026-03-01T00:00:00.000Z', endDate: '2026-03-02T23:59:59.999Z',
            nextAllowedAtMs: Date.now() + 60_000,
        });
        component.serviceName = ServiceNames.GarminAPI;
        component.userMetaForService = { didLastHistoryImport: 0, processedActivitiesFromLastHistoryImportCount: 0 };
        component.providerConnected = true;
        component['processChanges']();
        await fixture.whenStable();
        await component.onSleepBackfill(new MouseEvent('click'));
        expect(component.historyBackfillResultText).toBe('Health history import started for 10 Health requests');
        expect(snackBar.open).toHaveBeenCalledWith('Garmin Health history import started for 10 Health requests.', undefined, { duration: 3000 });
    });

    it('should queue COROS Sleep and Health backfill from the separate action', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.COROSAPI;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();

        await component.onSleepBackfill(Object.assign(new MouseEvent('click'), {
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        }));

        expect(mockUserService.backfillCorosSleepForCurrentUser).toHaveBeenCalled();
        expect(mockAnalyticsService.logEvent).toHaveBeenCalledWith('backfilled_sleep_history', {
            method: ServiceNames.COROSAPI,
            source: 'history_import',
        });
        expect(snackBar.open).toHaveBeenCalledWith(
            'COROS Sleep & daily Health history import started for 4 date ranges.',
            undefined,
            { duration: 3000 },
        );
        expect(component.pendingSleepBackfillResult()?.queued).toBe(4);
        expect(component.historyBackfillResultText).toBe(
            'Sleep & daily Health history import started for 4 date ranges',
        );
    });

    it('should request Garmin sleep backfill from the separate action', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.GarminAPI;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.missingPermissions = [];
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();

        await component.onSleepBackfill(Object.assign(new MouseEvent('click'), {
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        }));

        expect(mockUserService.backfillGarminHealthForCurrentUser).toHaveBeenCalled();
        expect(mockAnalyticsService.logEvent).toHaveBeenCalledWith('backfilled_sleep_history', {
            method: ServiceNames.GarminAPI,
            source: 'history_import',
        });
        expect(component.pendingSleepBackfillResult()?.queued).toBe(43);
    });

    it('requests Garmin Sleep and Health history when Health is available', async () => {
        await fixture.whenStable();
        mockUserService.getGarminHealthSyncAvailabilityForCurrentUser.mockResolvedValueOnce(true);
        mockUserService.backfillGarminHealthForCurrentUser.mockResolvedValueOnce({
            queued: 43,
            sleepQueued: 43,
            healthQueued: 1,
            startDate: '2021-04-30T12:00:00.000Z',
            endDate: '2026-04-30T12:00:00.000Z',
            nextAllowedAtMs: 1_780_231_200_000,
        });
        component.serviceName = ServiceNames.GarminAPI;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.missingPermissions = [];
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(component.isSleepAndHealthBackfill).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('Import Sleep & available Health history');
        expect(fixture.nativeElement.textContent).toContain('and available Health metrics');

        await component.onSleepBackfill(Object.assign(new MouseEvent('click'), {
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        }));

        expect(snackBar.open).toHaveBeenCalledWith(
            'Garmin Sleep & available Health history import started for 43 date ranges.',
            undefined,
            { duration: 3000 },
        );
    });

    it.each([
        { sleep: false, missing: 'ACTIVITY_EXPORT' },
        { sleep: true, missing: 'HEALTH_EXPORT' },
    ])('offers a non-submitting permission review in the Garmin panel for $missing', async ({ sleep, missing }) => {
        await fixture.whenStable();
        fixture.componentRef.setInput('serviceName', ServiceNames.GarminAPI);
        fixture.componentRef.setInput('userMetaForService', {});
        fixture.componentRef.setInput('providerConnected', true);
        fixture.componentRef.setInput('missingPermissions', [missing]);
        fixture.componentRef.setInput('inPanel', true);
        fixture.detectChanges();
        component.selectSleep(sleep);
        await fixture.whenStable();
        fixture.detectChanges();
        const button = () => fixture.nativeElement.querySelector('.review-garmin-permissions');
        expect(button()?.type).toBe('button');
        const reviewed = vi.fn();
        component.reviewGarminPermissions.subscribe(reviewed);
        button().click();
        expect(reviewed).toHaveBeenCalledOnce();
        expect(sleep ? component.canSubmitSleepBackfill : component.formGroup.enabled).toBe(false);
        fixture.componentRef.setInput('inPanel', false);
        fixture.detectChanges();
        expect(button()).toBeNull();
    });

    it('should disable Garmin sleep backfill when health permissions are missing', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.GarminAPI;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.missingPermissions = ['HEALTH_EXPORT'];
        component.isPro = true;
        component['processChanges']();
        await fixture.whenStable();
        fixture.detectChanges();

        const buttons = queryTestElements(fixture.nativeElement, 'button', HTMLButtonElement);
        const sleepButton = buttons.find(button => button.textContent?.includes('Import Sleep history'));
        expect(sleepButton?.disabled).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('Reconnect Garmin');
    });

    it('should still queue Suunto sleep backfill when analytics logging fails', async () => {
        await fixture.whenStable();
        component.serviceName = ServiceNames.SuuntoApp;
        component.userMetaForService = {} as UserServiceMetaInterface;
        component.providerConnected = true;
        component.isPro = true;
        mockAnalyticsService.logEvent.mockImplementationOnce(() => {
            throw new Error('analytics unavailable');
        });
        component['processChanges']();
        await fixture.whenStable();

        await component.onSleepBackfill(Object.assign(new MouseEvent('click'), {
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        }));

        expect(mockLoggerService.error).toHaveBeenCalledWith(expect.any(Error));
        expect(mockUserService.backfillSuuntoSleepForCurrentUser).toHaveBeenCalled();
        expect(component.pendingSleepBackfillResult()?.queued).toBe(135);
    });

    it('should calculate cooldownDays correctly', () => {
        // Hardcoded 500 to match constant HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT
        const limit = 500;

        // Inject mock limit since component might import real one but we want to assert logic
        component.activitiesPerDayLimit = limit;

        component.userMetaForService = {
            processedActivitiesFromLastHistoryImportCount: limit
        } as UserServiceMetaInterface;
        expect(component.cooldownDays).toBe(1);

        component.userMetaForService = {
            processedActivitiesFromLastHistoryImportCount: limit * 2
        } as UserServiceMetaInterface;
        expect(component.cooldownDays).toBe(2);

        component.userMetaForService = {
            processedActivitiesFromLastHistoryImportCount: limit + 1
        } as UserServiceMetaInterface;
        expect(component.cooldownDays).toBe(2); // Should ceil

        component.userMetaForService = {
            processedActivitiesFromLastHistoryImportCount: 100
        } as UserServiceMetaInterface;
        expect(component.cooldownDays).toBe(1); // Minimum 1 day calculation effectively (ceil(0.2) = 1)

        component.userMetaForService = {
            processedActivitiesFromLastHistoryImportCount: 0
        } as UserServiceMetaInterface;
        expect(component.cooldownDays).toBe(0);
    });

    it('should disable form when missing required Garmin permissions', () => {
        component.serviceName = ServiceNames.GarminAPI;
        component.missingPermissions = ['HISTORICAL_DATA_EXPORT'];
        component.userMetaForService = {
            didLastHistoryImport: 0 // Never imported
        } as any;

        component['processChanges']();

        expect(component.isMissingGarminPermissions).toBe(true);
        expect(component.isAllowedToDoHistoryImport).toBe(true); // Should be true to show the form
        expect(component.formGroup.disabled).toBe(true);
    });

    describe('isHistoryImportPending (optimistic UI)', () => {
        it('should initially be false', () => {
            expect(component.isHistoryImportPending()).toBe(false);
        });

        it('should be set to true after successful import submission', async () => {
            // Setup component for allowed import
            component.serviceName = ServiceNames.COROSAPI;
            component.userMetaForService = {} as UserServiceMetaInterface; // No previous import
            component.isPro = true;
            component['processChanges']();

            // Enable form and set valid values
            component.formGroup.enable();
            component.formGroup.patchValue({
                startDate: new Date(),
                endDate: new Date(),
                accepted: true
            });

            expect(component.isHistoryImportPending()).toBe(false);

            // Submit the form
            const mockEvent = { preventDefault: vi.fn() } as any;
            await component.onSubmit(mockEvent);

            expect(component.isHistoryImportPending()).toBe(true);
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalled();
        });

        it('should label the immediate Garmin dates as the requested range', async () => {
            component.serviceName = ServiceNames.GarminAPI;
            component.userMetaForService = {} as UserServiceMetaInterface;
            component.missingPermissions = [];
            component.isPro = true;
            component['processChanges']();
            const today = dayjs().startOf('day');
            component.formGroup.patchValue({
                startDate: today.subtract(7, 'day').toDate(),
                endDate: today.subtract(6, 'day').toDate(),
                accepted: true,
            });

            await component.onSubmit(Object.assign(new Event('submit'), { preventDefault: vi.fn() }));
            fixture.detectChanges();

            expect(fixture.nativeElement.textContent).toContain('Requested range:');
            expect(fixture.nativeElement.textContent).not.toContain('Last import range:');
        });

        it('should store pendingImportResult from backend response (COROS/Suunto/Wahoo)', async () => {
            // Setup component for allowed import
            component.serviceName = ServiceNames.COROSAPI;
            component.userMetaForService = {} as UserServiceMetaInterface;
            component.isPro = true;
            component['processChanges']();

            // Enable form and set valid values
            component.formGroup.enable();
            component.formGroup.patchValue({
                startDate: new Date(),
                endDate: new Date(),
                accepted: true
            });

            // Mock backend response with stats (like COROS/Suunto returns)
            const mockStats = {
                successCount: 150,
                failureCount: 5,
                processedBatches: 2,
                failedBatches: 0
            };

            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce({
                result: 'History items added to queue',
                stats: mockStats
            });

            expect(component.pendingImportResult()).toBeNull();

            const mockEvent = { preventDefault: vi.fn() } as any;
            await component.onSubmit(mockEvent);

            expect(component.pendingImportResult()).toEqual(mockStats);
            fixture.detectChanges();
            const copy = fixture.nativeElement.textContent;
            expect(copy).toContain('150 activities scheduled.');
            expect(copy).toContain('Timing depends on the provider and queued work.');
            expect(copy).not.toMatch(/very soon|day capacity|Estimated to finish/);
        });

        it('should show "No new activities" snackbar when successCount is 0', async () => {
            // Setup component for allowed import
            component.serviceName = ServiceNames.COROSAPI;
            component.userMetaForService = {} as UserServiceMetaInterface;
            component.isPro = true;
            component['processChanges']();

            // Enable form and set valid values
            component.formGroup.enable();
            component.formGroup.patchValue({
                startDate: new Date(),
                endDate: new Date(),
                accepted: true
            });

            // Mock backend response with 0 items
            const mockStats = {
                successCount: 0,
                failureCount: 0,
                processedBatches: 1,
                failedBatches: 0
            };

            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce({
                result: 'History items added to queue',
                stats: mockStats
            });

            const mockEvent = { preventDefault: vi.fn() } as any;
            await component.onSubmit(mockEvent);

            expect(component.pendingImportResult()).toEqual(mockStats);
            expect(snackBar.open).toHaveBeenCalledWith(
                'No new activities found to import.',
                undefined,
                { duration: 3000 }
            );
        });

        it('should show error when start date is after end date', () => {
            // Valid simple form
            component.serviceName = ServiceNames.GarminAPI;
            component.userMetaForService = {} as UserServiceMetaInterface;
            component['processChanges']();
            component.formGroup.enable();

            const startDate = new Date();
            const endDate = new Date(startDate.getTime() - 86400000); // Yesterday

            component.formGroup.patchValue({
                startDate: startDate,
                endDate: endDate,
                accepted: true
            });

            expect(component.formGroup.valid).toBe(false);
            expect(component.formGroup.errors?.['dateRangeInvalid']).toBe(true);
        });

        describe('COROS three-month calendar limit', () => {
            afterEach(() => vi.useRealTimers());

            it.each([
                ['2026-10-15', '2026-07-15'],
                ['2026-12-31', '2026-09-30'],
                ['2026-05-31', '2026-02-28'],
                ['2024-05-31', '2024-02-29'],
                ['2026-01-31', '2025-10-31'],
            ])('sets the COROS minimum on %s to %s', async (currentDate, minimumDate) => {
                await fixture.whenStable();
                vi.useFakeTimers({ toFake: ['Date'] });
                vi.setSystemTime(new Date(`${currentDate}T12:00:00`));
                fixture.componentRef.setInput('serviceName', ServiceNames.COROSAPI);
                fixture.componentRef.setInput('userMetaForService', {});
                fixture.detectChanges();

                expect(component.minDate).toEqual(new Date(`${minimumDate}T00:00:00`));
            });
        });

        it('should enforce Garmin 5-year limit on minDate', () => {
            component.serviceName = ServiceNames.GarminAPI;
            component.userMetaForService = {} as UserServiceMetaInterface;

            // Trigger logic
            component['processChanges']();

            expect(component.minDate).toBeTruthy();
            const expectedMinDate = new Date();
            expectedMinDate.setFullYear(expectedMinDate.getFullYear() - 5);

            // Check roughly equal (within slightly different execution times)
            expect(component.minDate!.getDate()).toBe(expectedMinDate.getDate());
            expect(component.minDate!.getFullYear()).toBe(expectedMinDate.getFullYear());
            expect(component.minDate!.getMonth()).toBe(expectedMinDate.getMonth());
        });

        it('should keep the Garmin 5-year minimum after a previous import cooldown expires', () => {
            component.serviceName = ServiceNames.GarminAPI;
            component.userMetaForService = {
                didLastHistoryImport: Date.now() - ((component.garminCooldownDays + 1) * 24 * 60 * 60 * 1000),
            } as UserServiceMetaInterface;

            component['processChanges']();

            const expectedMinDate = new Date();
            expectedMinDate.setHours(0, 0, 0, 0);
            expectedMinDate.setFullYear(expectedMinDate.getFullYear() - component.garminHistoryLimitYears);

            expect(component.isAllowedToDoHistoryImport).toBe(true);
            expect(component.minDate?.getTime()).toBe(expectedMinDate.getTime());
        });

        it('should NOT be set to true if import fails', async () => {
            // Setup component for allowed import
            component.serviceName = ServiceNames.SuuntoApp;
            component.userMetaForService = {} as UserServiceMetaInterface;
            component.isPro = true;
            component['processChanges']();

            // Enable form and set valid values
            component.formGroup.enable();
            component.formGroup.patchValue({
                startDate: new Date(),
                endDate: new Date(),
                accepted: true
            });

            // Make the import fail
            mockUserService.importServiceHistoryForCurrentUser.mockRejectedValueOnce(new Error('API Error'));

            expect(component.isHistoryImportPending()).toBe(false);

            const mockEvent = { preventDefault: vi.fn() } as any;
            await component.onSubmit(mockEvent);

            // Should remain false on error
            expect(component.isHistoryImportPending()).toBe(false);
        });

        it('should normalize dates to start of day and end of day on submission', async () => {
            fixture.destroy();
            fixture = TestBed.createComponent(HistoryImportFormComponent);
            component = fixture.componentInstance;
            component.serviceName = ServiceNames.SuuntoApp;
            component.userMetaForService = {} as UserServiceMetaInterface;
            fixture.detectChanges();
            await fixture.whenStable();

            // Set arbitrary dates
            const start = new Date(2024, 0, 15, 12, 30); // Jan 15, 12:30
            const end = new Date(2024, 0, 16, 14, 45);   // Jan 16, 14:45

            component.formGroup.patchValue({
                startDate: start,
                endDate: end,
                accepted: true
            });
            fixture.detectChanges();
            expect(component.formGroup.valid).toBe(true);

            const mockEvent = { preventDefault: vi.fn() } as any;
            await component.onSubmit(mockEvent);

            // Verify normalization
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
            const sentStart = mockUserService.importServiceHistoryForCurrentUser.mock.calls[0][1];
            const sentEnd = mockUserService.importServiceHistoryForCurrentUser.mock.calls[0][2];

            expect(sentStart.getTime()).toBe(dayjs(start).startOf('day').valueOf());
            expect(sentEnd.getTime()).toBe(dayjs(end).endOf('day').valueOf());

            expect(sentStart.getHours()).toBe(0);
            expect(sentStart.getMinutes()).toBe(0);
            expect(sentStart.getSeconds()).toBe(0);

            expect(sentEnd.getHours()).toBe(23);
            expect(sentEnd.getMinutes()).toBe(59);
            expect(sentEnd.getSeconds()).toBe(59);
        });

        it('should work for all service types', async () => {
            for (const serviceName of [ServiceNames.COROSAPI, ServiceNames.SuuntoApp, ServiceNames.GarminAPI, ServiceNames.WahooAPI]) {
                // Reset the signal
                component.isHistoryImportPending.set(false);

                component.serviceName = serviceName;
                component.userMetaForService = {} as UserServiceMetaInterface;
                component.missingPermissions = [];
                component.isPro = true;
                component['processChanges']();

                component.formGroup.enable();
                component.formGroup.patchValue({
                    startDate: new Date(),
                    endDate: new Date(),
                    accepted: true
                });

                mockUserService.importServiceHistoryForCurrentUser.mockResolvedValue({ success: true });

                const mockEvent = { preventDefault: vi.fn() } as any;
                await component.onSubmit(mockEvent);

                expect(component.isHistoryImportPending()).toBe(true);
            }
        });
    });

    describe('Wahoo history imports', () => {
        it('enables a first import and renders the generic confirmation copy', () => {
            component.serviceName = ServiceNames.WahooAPI;
            component.userMetaForService = {} as UserServiceMetaInterface;
            component.isPro = true;

            component['processChanges']();
            fixture.detectChanges();

            expect(component.isAllowedToDoHistoryImport).toBe(true);
            expect(component.formGroup.enabled).toBe(true);
            expect(fixture.nativeElement.textContent).toContain('I understand this import continues in the background.');
        });

        it('disables a repeated import during the activity-based cooldown and renders its status', () => {
            component.serviceName = ServiceNames.WahooAPI;
            component.userMetaForService = {
                didLastHistoryImport: Date.now(),
                processedActivitiesFromLastHistoryImportCount: HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT,
            };
            component.isPro = true;

            component['processChanges']();
            fixture.detectChanges();

            expect(component.isAllowedToDoHistoryImport).toBe(false);
            expect(component.formGroup.disabled).toBe(true);
            expect(fixture.nativeElement.textContent).toContain('500 activities scheduled from the last import.');
            const timing = requireTestElement(fixture.nativeElement.querySelector('[aria-label="Activity history import timing"]'), HTMLElement);
            expect(timing.textContent).toContain('Last requested:');
            expect(timing.textContent).toContain('Next available:');
            expect(timing.textContent).not.toContain('Cooldown');
            expect(component.nextImportAvailableDate.getTime()).toBeGreaterThan(Date.now());
        });

        it('enables a repeated import after the activity-based cooldown', () => {
            component.serviceName = ServiceNames.WahooAPI;
            component.userMetaForService = {
                didLastHistoryImport: Date.now() - (2 * 24 * 60 * 60 * 1000),
                processedActivitiesFromLastHistoryImportCount: HISTORY_IMPORT_ACTIVITIES_PER_DAY_LIMIT,
            };
            component.isPro = true;

            component['processChanges']();

            expect(component.isAllowedToDoHistoryImport).toBe(true);
            expect(component.formGroup.enabled).toBe(true);
        });

        it('renders Wahoo queue statistics after a successful import request', async () => {
            component.serviceName = ServiceNames.WahooAPI;
            component.userMetaForService = {} as UserServiceMetaInterface;
            component.isPro = true;
            component['processChanges']();
            component.formGroup.patchValue({
                startDate: new Date(),
                endDate: new Date(),
                accepted: true,
            });
            mockUserService.importServiceHistoryForCurrentUser.mockResolvedValueOnce({
                result: 'History items added to queue',
                stats: {
                    successCount: 42,
                    failureCount: 0,
                    processedBatches: 1,
                    failedBatches: 0,
                },
            });

            await component.onSubmit(Object.assign(new Event('submit'), { preventDefault: vi.fn() }));
            fixture.detectChanges();

            expect(component.isHistoryImportPending()).toBe(true);
            expect(fixture.nativeElement.textContent).toContain('42 activities scheduled.');
            expect(fixture.nativeElement.textContent).toContain('Timing depends on the provider and queued work.');
        });
    });
    describe('explicit completion notification', () => {
        const target = { installationId: '00000000-0000-4000-8000-000000000001', generation: '00000000-0000-4000-8000-000000000002' };

        async function prepare() {
            await fixture.whenStable();
            const push = TestBed.inject(AppPushService);
            vi.mocked(push.historyNotificationsAvailable).mockReturnValue(true);
            vi.mocked(push.canNotifyHistory).mockReturnValue(true);
            vi.mocked(push.historyNotificationTarget).mockResolvedValue(target);
            component.formGroup.patchValue({ startDate: dayjs().subtract(1, 'day'), endDate: dayjs(), accepted: true });
            fixture.detectChanges();

            return push;
        }

        it('renders an unchecked opt-in and makes no permission request during initialization', async () => {
            const push = await prepare();
            const option = fixture.debugElement.query(By.css('.history-notification-option mat-checkbox'));
            expect(option.componentInstance.checked).toBe(false);
            expect(fixture.nativeElement.textContent).toContain('This checkbox controls the browser alert');
            expect(fixture.nativeElement.textContent).toContain('Up to two import alerts in 24 hours');
            expect(push.enable).not.toHaveBeenCalled();
            haptics.selection.mockClear();
            option.componentInstance.change.emit({ checked: true });
            expect(component.notifyHistory()).toBe(true); expect(haptics.selection).toHaveBeenCalledTimes(1);
            component.onHistoryNotificationChange(true); expect(haptics.selection).toHaveBeenCalledTimes(1);
        });
        it('sends consent only for a checked import, using the starting account', async () => {
            const push = await prepare(); component.onHistoryNotificationChange(true);
            await component.onSubmit(new Event('submit'));
            expect(push.historyNotificationTarget).toHaveBeenCalledWith('123');
            expect(component.notifyHistory()).toBe(false);
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledWith(ServiceNames.COROSAPI,
                expect.any(Date), expect.any(Date), '123', target);
        });
        it('allows unchecking after the device or feature becomes unavailable', async () => {
            const push = await prepare(); component.onHistoryNotificationChange(true);
            vi.mocked(push.canNotifyHistory).mockReturnValue(false);
            vi.mocked(push.historyNotificationsAvailable).mockReturnValue(false); fixture.detectChanges();
            const option = fixture.debugElement.query(By.css('.history-notification-option mat-checkbox'));
            expect(option.componentInstance.disabled).toBe(false);
            option.componentInstance.change.emit({ checked: false });
            await component.onSubmit(new Event('submit'));
            expect(push.historyNotificationTarget).not.toHaveBeenCalled();
            expect(mockUserService.importServiceHistoryForCurrentUser.mock.calls[0]).toHaveLength(4);
        });
        it('directs an opted-out account to its category settings without prompting permission', async () => {
            const push = await prepare(); vi.mocked(push.canNotifyHistory).mockReturnValue(false); fixture.detectChanges();
            expect(fixture.nativeElement.textContent).toContain('History imports category');
            expect(fixture.debugElement.query(By.css('.history-notification-option mat-checkbox')).componentInstance.disabled).toBe(true);
            expect(push.enable).not.toHaveBeenCalled();
        });
        it('does not start an import if its view closes while resolving device consent', async () => {
            const push = await prepare(); component.onHistoryNotificationChange(true);
            let resolve: (value: typeof target) => void;
            vi.mocked(push.historyNotificationTarget).mockReturnValue(new Promise(done => { resolve = done; }));
            const pending = component.onSubmit(new Event('submit')); component.ngOnDestroy(); resolve!(target); await pending;
            expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
        });
        it.each(['replacement', undefined])('does not transfer a pending notification import to connection %s', async connectionStateGeneration => {
            const push = await prepare();
            component.userMetaForService = { ...component.userMetaForService, connectionStateGeneration: 'original' };
            component.onHistoryNotificationChange(true);
            let resolve: (value: typeof target) => void;
            vi.mocked(push.historyNotificationTarget).mockReturnValue(new Promise(done => { resolve = done; }));
            haptics.error.mockClear();
            const pending = component.onSubmit(new Event('submit'));
            component.userMetaForService = { ...component.userMetaForService, connectionStateGeneration };
            component.ngOnChanges({}); resolve!(target); await pending;
            expect(mockUserService.importServiceHistoryForCurrentUser).not.toHaveBeenCalled();
            expect(component.notifyHistory()).toBe(false);
            expect(component.isSubmitting).toBe(false);
            expect(haptics.error).toHaveBeenCalledTimes(1);
            expect(snackBar.open).toHaveBeenCalledWith(expect.stringContaining('Connection changed'), undefined, expect.anything());
        });
        it('allows a same-connection metadata refresh during the notification lookup', async () => {
            const push = await prepare();
            component.userMetaForService = { ...component.userMetaForService, connectionStateGeneration: 'original' };
            component.onHistoryNotificationChange(true);
            let resolve: (value: typeof target) => void;
            vi.mocked(push.historyNotificationTarget).mockReturnValue(new Promise(done => { resolve = done; }));
            const pending = component.onSubmit(new Event('submit'));
            component.userMetaForService = { ...component.userMetaForService }; component.ngOnChanges({});
            resolve!(target); await pending;
            expect(mockUserService.importServiceHistoryForCurrentUser).toHaveBeenCalledTimes(1);
        });
        it('hides the option for Garmin and resets consent after changing provider', async () => {
            await prepare(); component.onHistoryNotificationChange(true);
            component.serviceName = ServiceNames.GarminAPI; component.ngOnChanges({}); fixture.detectChanges();
            expect(component.notifyHistory()).toBe(false);
            expect(fixture.debugElement.query(By.css('.history-notification-option'))).toBeNull();
        });
        it('retains the unchecked option and reports failure haptics after permission fails', async () => {
            const push = await prepare(); vi.mocked(push.canEnable).mockReturnValue(true);
            vi.mocked(push.enable).mockRejectedValue(new Error('Permission denied'));
            haptics.success.mockClear(); haptics.error.mockClear();
            await component.enableHistoryNotifications();
            expect(component.notifyHistory()).toBe(false); expect(haptics.success).not.toHaveBeenCalled();
            expect(haptics.error).toHaveBeenCalledTimes(1); expect(component.notificationError()).toContain('still import');
        });
        it('enables the device only from the button and retains the separate unchecked import choice', async () => {
            const push = await prepare(); vi.mocked(push.canEnable).mockReturnValue(true);
            vi.mocked(push.canNotifyHistory).mockReturnValue(false); haptics.selection.mockClear(); haptics.success.mockClear();
            await component.enableHistoryNotifications();
            expect(push.enable).toHaveBeenCalledTimes(1); expect(component.notifyHistory()).toBe(false);
            expect(haptics.selection).toHaveBeenCalledTimes(1); expect(haptics.success).toHaveBeenCalledTimes(1);
        });
    });

});
