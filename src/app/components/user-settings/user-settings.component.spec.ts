import { ActivityTypesMultiSelectComponent } from '../activity-types-multi-select/activity-types-multi-select.component';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ComponentFixture, DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { DeferredLoadErrorComponent } from '../shared/deferred-load-error/deferred-load-error.component';
import { Clipboard } from '@angular/cdk/clipboard';
import { UserSettingsComponent } from './user-settings.component';
import { DeleteAccountDialogComponent } from '../delete-account-dialog/delete-account-dialog.component';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppUserService } from '../../services/app.user.service';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppWindowService } from '../../services/app.window.service';
import { MatDialog } from '@angular/material/dialog';
import { LoggerService } from '../../services/logger.service';
import { Analytics } from 'app/firebase/analytics';
import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { ReactiveFormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MaterialModule } from '../../modules/material.module';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { MatFormField } from '@angular/material/form-field';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { BehaviorSubject, of } from 'rxjs';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppLocaleService } from '../../services/app.locale.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppThemePreference } from '../../models/app-theme-preference.type';
import { RouteProgressService } from '../../services/route-progress.service';
import { SharedModule } from '../../modules/shared.module';
import {
    ACTIVITIES_EXCLUDED_FROM_ASCENT,
    ACTIVITIES_EXCLUDED_FROM_DESCENT,
    ActivityTypes,
    AppThemes,
    DistanceUnits,
    GradeAdjustedPaceUnits,
    GradeAdjustedSpeedUnits,
    PaceUnits,
    DataPotentialStamina,
    SpeedUnits,
    DataStamina,
    SwimPaceUnits,
    User,
    VerticalSpeedUnits,
    WeightUnits, ElevationUnits,
} from '@sports-alliance/sports-lib';



describe('UserSettingsComponent', () => {
    let component: UserSettingsComponent;
    let fixture: ComponentFixture<UserSettingsComponent>;
    let mockActivatedRoute: any;
    let mockRouter: any;
    let clipboardMock: { copy: ReturnType<typeof vi.fn> };
    let snackBarMock: { open: ReturnType<typeof vi.fn> };
    let queryParamMapSubject: BehaviorSubject<any>;
    let hapticsServiceMock: any;
    let localeServiceMock: any;

    const mockUser: Partial<User> = {
        uid: 'test-uid',
        displayName: 'Test User',
        settings: {
            chartSettings: {
                dataTypeSettings: {
                    'altitude': { enabled: true }
                },
                theme: 'material',
                downSamplingLevel: 4,
                strokeWidth: 2,
                gainAndLossThreshold: 1,
                strokeOpacity: 1,
                extraMaxForPower: 0,
                extraMaxForPace: 0,
                fillOpacity: 1,
                lapTypes: [],
                showLaps: true,
                showSwimLengths: true,
                showGrid: true,
                stackYAxes: true,
                xAxisType: 'time',
                useAnimations: true,
                hideAllSeriesOnInit: false,
                showAllData: true,
                disableGrouping: false,
                chartCursorBehaviour: 'zoomX'
            } as any,
            appSettings: { theme: 'normal' } as any,
            unitSettings: {
                speedUnits: ['kph'],
                paceUnits: ['min/km'],
                swimPaceUnits: ['min/100m'],
                verticalSpeedUnits: ['m/h'],
                distanceUnits: DistanceUnits.Kilometers,
                startOfTheWeek: 1
            } as any,
            mapSettings: {
                theme: 'normal',
                mapType: 'roadmap',
                strokeWidth: 4,
                showLaps: true,

                showArrows: true,
                lapTypes: []
            } as any,
            dashboardSettings: {
                tableSettings: {
                    eventsPerPage: 10
                }
            } as any,
            summariesSettings: {
                removeAscentForEventTypes: []
            } as any
        } as any
    };

    beforeEach(async () => {
        component = undefined;
        fixture = undefined;
        queryParamMapSubject = new BehaviorSubject(convertToParamMap({}));
        mockRouter = {
            navigate: vi.fn().mockImplementation(async (_commands, extras) => {
                queryParamMapSubject.next(convertToParamMap(extras?.queryParams || {}));
                return true;
            }),
            createUrlTree: vi.fn(() => ({})),
            serializeUrl: vi.fn(() => '/subscriptions'),
            events: of(),
        };
        mockActivatedRoute = {
            snapshot: {
                data: {},
                queryParams: {},
                queryParamMap: convertToParamMap({})
            },
            queryParamMap: queryParamMapSubject.asObservable()
        };
        hapticsServiceMock = {
            selection: vi.fn(),
            success: vi.fn(),
            warning: vi.fn(),
            error: vi.fn(),
        };
        localeServiceMock = {
            cachePreference: vi.fn().mockReturnValue('unchanged'),
            pauseAccountReconciliation: vi.fn(() => () => {}),
            reload: vi.fn(),
        };
        clipboardMock = { copy: vi.fn(() => true) };
        snackBarMock = { open: vi.fn() };

        const themePreference = signal<AppThemePreference>(AppThemes.Normal);
        const themeService = {
            themePreference,
            setPreferredTheme: vi.fn(async (preference: AppThemePreference) => { themePreference.set(preference); }),
        };
        await TestBed.configureTestingModule({
            declarations: [UserSettingsComponent],
            imports: [DeferredLoadErrorComponent, ReactiveFormsModule, MaterialModule, SharedModule, NoopAnimationsModule],
            providers: [
                UserSettingsComponent,
                { provide: AppAuthService, useValue: { user$: of(null) } },
                { provide: AppThemeService, useValue: themeService },
                { provide: Clipboard, useValue: clipboardMock },
                { provide: ActivatedRoute, useValue: mockActivatedRoute },
                { provide: AppUserService, useValue: { isBranded: vi.fn().mockResolvedValue(false), updateUserProperties: vi.fn(), deleteAllUserData: vi.fn(), isAdmin: vi.fn().mockResolvedValue(false) } },
                { provide: Router, useValue: mockRouter },
                { provide: MatSnackBar, useValue: snackBarMock },
                { provide: AppWindowService, useValue: {} },
                {
                    provide: MatDialog,
                    useValue: {
                        open: vi.fn(() => ({
                            afterClosed: () => of(false)
                        }))
                    }
                },
                { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn(), captureMessage: vi.fn() } },
                { provide: AppAnalyticsService, useValue: { logEvent: vi.fn() } },
                { provide: AppHapticsService, useValue: hapticsServiceMock },
                { provide: AppLocaleService, useValue: localeServiceMock },
                { provide: Analytics, useValue: null },
            ],
            schemas: [NO_ERRORS_SCHEMA]
        }).compileComponents();
    });

    // Form/payload/route tests need DI and lifecycle hooks, but not the Material view.
    // TestBed owns and destroys the provided instance, including its subscriptions.
    async function createSettings(): Promise<void> {
        component = TestBed.inject(UserSettingsComponent);
        component.user = mockUser as User;
        component.ngOnChanges();
        component.ngOnInit();
        // Match the original async beforeEach's initialization promise settlement.
        await Promise.resolve();
    }

    // UI tests keep the real template, controls, Angular lifecycle and teardown.
    async function renderSettings(): Promise<void> {
        fixture = TestBed.createComponent(UserSettingsComponent);
        component = fixture.componentInstance;
        component.user = mockUser as User;
        component.ngOnChanges();
        fixture.detectChanges();
        await Promise.resolve();
    }

    it('applies and saves a theme selection immediately without staging the general form', async () => {
        await renderSettings();
        const theme = fixture.nativeElement.querySelector('.settings-theme-control');
        const dark = Array.from(theme.querySelectorAll('mat-button-toggle'))
            .find((button: HTMLElement) => button.textContent.trim() === 'Dark') as HTMLElement;
        const service = TestBed.inject(AppThemeService);
        const progress = TestBed.inject(RouteProgressService);
        const setTheme = vi.mocked(service.setPreferredTheme);
        let finish!: () => void;
        setTheme.mockImplementationOnce(preference => {
            (service.themePreference as ReturnType<typeof signal<AppThemePreference>>).set(preference);
            return new Promise<void>(resolve => { finish = resolve; });
        });

        dark.querySelector('button').click();
        fixture.detectChanges();
        expect(component.themePreference()).toBe(AppThemes.Dark);
        expect(setTheme).toHaveBeenCalledExactlyOnceWith(AppThemes.Dark);
        expect(progress.savingSettings()).toBe(true);
        expect(theme.textContent).toContain('Saving theme');
        expect(component.userSettingsFormGroup.pristine).toBe(true);
        expect(fixture.nativeElement.querySelector('.settings-save-bar')).toBeNull();
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
        expect(hapticsServiceMock.success).not.toHaveBeenCalled();

        finish();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(progress.savingSettings()).toBe(false);
        expect(theme.textContent).toContain('Theme saved');
        expect(hapticsServiceMock.success).toHaveBeenCalledOnce();
        await component.onThemeChange(AppThemes.Dark);
        expect(setTheme).toHaveBeenCalledTimes(1);
    });

    it('reports a theme failure while preserving any general settings draft', async () => {
        await renderSettings();
        const name = component.userSettingsFormGroup.get('displayName');
        name.setValue('Keep this edit');
        name.markAsDirty();
        vi.mocked(TestBed.inject(AppThemeService).setPreferredTheme).mockRejectedValueOnce(new Error('offline'));
        await component.onThemeChange(AppThemes.Dark);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.settings-theme-control [role="alert"]').textContent).toContain('Theme could not be saved');
        expect(name.dirty).toBe(true);
        expect(name.value).toBe('Keep this edit');
        expect(TestBed.inject(RouteProgressService).savingSettings()).toBe(false);
        expect(hapticsServiceMock.error).toHaveBeenCalledOnce();
    });

    it.each([['training', 0, 'training-settings'], ['workout-power', 1, 'power-settings'], ['notifications', 2, 'notification-settings']] as const)(
        'keeps staged settings and reports the failed %s area without changing account data', async (section, index, area) => {
            TestBed.configureTestingModule({ deferBlockBehavior: DeferBlockBehavior.Manual });
            await renderSettings();
            const name = component.userSettingsFormGroup.get('displayName'); name.setValue('Unsaved name'); name.markAsDirty();
            component.activeSection = section; fixture.detectChanges();
            const blocks = await fixture.getDeferBlocks();
            await blocks[index].render(DeferBlockState.Placeholder); fixture.detectChanges();
            expect(fixture.nativeElement.querySelector(`#settings-${section}-content [role="status"]`).textContent).toContain('Loading');
            await blocks[index].render(DeferBlockState.Error); fixture.detectChanges();
            expect(fixture.nativeElement.querySelector(`#settings-${section}-content .settings-section-loading`)).toBeNull();
            expect(fixture.nativeElement.querySelector(`#settings-${section}-content app-deferred-load-error button`)).toBeTruthy();
            expect(name.value).toBe('Unsaved name'); expect(name.dirty).toBe(true);
            expect(TestBed.inject(AppUserService).updateUserProperties).not.toHaveBeenCalled();
            expect(TestBed.inject(LoggerService).captureMessage).toHaveBeenCalledWith('Deferred content failed to load', expect.objectContaining({
                tags: { operation: 'deferred-load', area },
            }));
            expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        });

    it('hides Save while pristine and ignores an implicit submit', async () => {
        await renderSettings();
        expect(fixture.nativeElement.querySelector('.settings-save-bar')).toBeNull();
        await component.onSubmit(new Event('submit'));
        expect(TestBed.inject(AppUserService).updateUserProperties).not.toHaveBeenCalled();
        expect(hapticsServiceMock.success).not.toHaveBeenCalled();
    });

    it('places name in Account, watermark in Charts, and week start in Units', async () => {
        await renderSettings();
        const account = fixture.nativeElement.querySelector('#settings-account-content');
        const charts = fixture.nativeElement.querySelector('#settings-charts-content');
        const units = fixture.nativeElement.querySelector('#settings-units-content');
        expect(account.querySelector('[formControlName="displayName"]')).toBeTruthy();
        expect(account.querySelector('[formControlName="brandText"]')).toBeNull();
        expect(charts.querySelector('[formControlName="brandText"]')).toBeTruthy();
        expect(units.querySelector('[formControlName="startOfTheWeek"]')).toBeTruthy();
        const controls = Array.from(fixture.nativeElement.querySelectorAll('[formControlName]'))
            .map((element: Element) => element.getAttribute('formControlName'));
        expect(new Set(controls).size).toBe(controls.length);
    });

    it('updates summaries from staged settings and retains them when a control is disabled', async () => {
        await createSettings();
        const form = component.userSettingsFormGroup;
        form.patchValue({ distanceUnitsToUse: DistanceUnits.Miles, weightUnitsToUse: WeightUnits.Pounds,
            acceptedTrackingPolicy: false, acceptedMarketingPolicy: true, dataTypesToUse: ['Heart Rate'], eventsPerPage: 50 });
        form.markAsDirty();
        expect(component.sectionSummaries().units).toContain('Miles');
        expect(component.sectionSummaries().units).toContain('Pounds');
        expect(component.sectionSummaries().charts).toContain('1 default metric');
        expect(component.sectionSummaries().dashboard).toBe('50 activities per page');
        expect(component.sectionSummaries().privacy).toBe('Analytics off · Marketing on');
        form.get('acceptedMarketingPolicy').disable();
        expect(component.sectionSummaries().privacy).toBe('Analytics off · Marketing on');
        await component.selectSettingsSection('charts');
        await component.selectSettingsSection('privacy');
        expect(form.dirty).toBe(true);
        expect(component.sectionSummaries().units).toContain('Miles');
    });

    it('refreshes untouched remote consent summaries without losing local edits', async () => {
        await renderSettings();
        const name = component.userSettingsFormGroup.get('displayName');
        name.setValue('Local name'); name.markAsDirty();
        component.user = { ...component.user, acceptedMarketingPolicy: true };
        component.ngOnChanges();
        expect(name.value).toBe('Local name');
        expect(component.sectionSummaries().privacy).toContain('Marketing on');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('#settings-profile-name').textContent).toContain('Local name');
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    });

    it.each([{ section: 'profile', active: 'account' }, { section: 'app', active: null }])(
        'retains the old $section link without an extra disclosure or haptic', async ({ section, active }) => {
            await renderSettings();
            queryParamMapSubject.next(convertToParamMap({ section }));
            fixture.detectChanges();
            expect(component.activeSection).toBe(active);
            expect(fixture.nativeElement.querySelector('.settings-theme-control')).toBeTruthy();
            expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        });

    it('opens Customize units without dirtying the form and retains edits across collapse', async () => {
        await renderSettings();
        component.activeSection = 'units'; fixture.detectChanges();
        const toggle = fixture.nativeElement.querySelector('.settings-customize-units') as HTMLButtonElement;
        const custom = fixture.nativeElement.querySelector('#settings-custom-units') as HTMLElement;
        toggle.click(); fixture.detectChanges();
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(custom.hidden).toBe(false);
        expect(component.userSettingsFormGroup.pristine).toBe(true);
        const weight = component.userSettingsFormGroup.get('weightUnitsToUse');
        weight.setValue(WeightUnits.Pounds); weight.markAsDirty();
        toggle.click(); fixture.detectChanges();
        expect(custom.hidden).toBe(true);
        expect(weight.value).toBe(WeightUnits.Pounds);
        expect(weight.dirty).toBe(true);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
        component.isSaving = true;
        component.toggleCustomUnits(); component.onPreferenceChange();
        expect(component.customUnitsExpanded()).toBe(true);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(4);
    });

    it('reports failure and retry success in the footer without opening a snackbar', async () => {
        await renderSettings();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const update = vi.mocked(TestBed.inject(AppUserService).updateUserProperties);
            update.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
            const name = component.userSettingsFormGroup.get('displayName');
            name.setValue('Retry name');
            name.markAsDirty();
            await component.onSubmit(new Event('submit'));
            fixture.detectChanges();
            const footer = fixture.nativeElement.querySelector('.settings-save-bar');
            const status = footer.querySelector('.settings-save-status');
            const save = footer.querySelector('button');
            expect(status.getAttribute('role')).toBe('alert');
            expect(status.textContent).toContain('Try again');
            expect(save.disabled).toBe(false);
            expect(name.value).toBe('Retry name');
            expect(name.dirty).toBe(true);

            await component.onSubmit(new Event('submit'));
            fixture.detectChanges();
            expect(component.errorSaving).toBeNull();
            expect(status.getAttribute('role')).toBe('status');
            expect(status.textContent).toContain('Settings saved.');
            expect(save.disabled).toBe(true);
            expect(snackBarMock.open).not.toHaveBeenCalled();
            expect(hapticsServiceMock.error).toHaveBeenCalledOnce();
            expect(hapticsServiceMock.success).toHaveBeenCalledOnce();

            vi.advanceTimersByTime(2000);
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('.settings-save-bar')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('defaults comparison line patterns off and emits one selection haptic for accepted toggle changes', async () => {
        await renderSettings();
        component.activeSection = 'charts';
        fixture.detectChanges();
        const control = component.userSettingsFormGroup.get('useDistinctComparisonLinePatterns');
        const toggle = fixture.debugElement.queryAll(By.directive(MatSlideToggle))
            .find(element => element.attributes['formControlName'] === 'useDistinctComparisonLinePatterns');
        expect(control.value).toBe(false);
        expect(toggle).toBeTruthy();
        expect(toggle.nativeElement.closest('.settings-slider-block')?.querySelector('[formControlName="chartStrokeWidth"]')).toBeTruthy();
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        toggle.triggerEventHandler('change', { checked: true });
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
        component.onDistinctLinePatternsChange(true);
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
        component.isSaving = true;
        component.onDistinctLinePatternsChange(false);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
    });

    it('keeps the line pattern editable and retains a newer value after saving', async () => {
        await createSettings();
        const control = component.userSettingsFormGroup.get('useDistinctComparisonLinePatterns');
        control.setValue(true);
        let finishSave!: () => void;
        control.markAsDirty();
        vi.mocked(TestBed.inject(AppUserService).updateUserProperties).mockImplementationOnce(() => new Promise<[]>(resolve => {
            finishSave = () => resolve([]);
        }));
        component.userSettingsFormGroup.markAsDirty();
        const save = component.onSubmit(new Event('submit'));
        expect(control.enabled).toBe(true);
        control.setValue(false);
        expect(hapticsServiceMock.success).not.toHaveBeenCalled();
        finishSave();
        await save;
        expect(control.dirty).toBe(true);
        expect(control.value).toBe(false);
        expect(hapticsServiceMock.success).toHaveBeenCalledOnce();
    });

    it.each([false, true])('hydrates saved patterns %s and saves an explicit toggle change', async (enabled) => {
        await createSettings();
        component.user = {
            ...component.user,
            settings: { ...component.user.settings, chartSettings: {
                ...component.user.settings.chartSettings, useDistinctComparisonLinePatterns: enabled,
            } },
        } as User;
        component.ngOnChanges();
        expect(component.userSettingsFormGroup.get('useDistinctComparisonLinePatterns').value).toBe(enabled);
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        const control = component.userSettingsFormGroup.get('useDistinctComparisonLinePatterns');
        control.setValue(!enabled);
        control.markAsDirty();
        const userService = TestBed.inject(AppUserService);
        const update = vi.mocked(userService.updateUserProperties).mockResolvedValue(undefined);
        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));
        expect(update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            settings: expect.objectContaining({ chartSettings: expect.objectContaining({ useDistinctComparisonLinePatterns: !enabled }) }),
        }));
        expect(hapticsServiceMock.success).toHaveBeenCalledOnce();
    });

    it('does not overwrite a remotely changed pattern preference when saving unrelated settings', async () => {
        await createSettings();
        component.userSettingsFormGroup.get('displayName').setValue('Edited name');
        component.userSettingsFormGroup.get('displayName').markAsDirty();
        const update = vi.mocked(TestBed.inject(AppUserService).updateUserProperties).mockResolvedValue([]);
        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));
        expect(update).toHaveBeenCalledExactlyOnceWith(component.user, { displayName: 'Edited name' });
    });

    it('saves edited leaves and refreshes untouched preferences from a concurrent profile update', async () => {
        await createSettings();
        const form = component.userSettingsFormGroup;
        const name = form.get('displayName');
        const strokeWidth = form.get('chartStrokeWidth');
        name.setValue('Edited name');
        name.markAsDirty();
        strokeWidth.setValue(5);
        strokeWidth.markAsDirty();

        component.user = { ...component.user, displayName: 'Other name', settings: {
            ...component.user.settings,
            chartSettings: { ...component.user.settings.chartSettings, strokeWidth: 3, showAllData: true },
            mapSettings: { ...component.user.settings.mapSettings, showArrows: false },
        } } as User;
        component.ngOnChanges();
        expect(form.get('showAllData').value).toBe(true);
        expect(form.get('showMapArrows').value).toBe(false);
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();

        const update = vi.mocked(TestBed.inject(AppUserService).updateUserProperties).mockResolvedValue([]);
        await component.onSubmit(new Event('submit'));
        expect(update).toHaveBeenCalledExactlyOnceWith(component.user, {
            displayName: 'Edited name',
            settings: { chartSettings: { strokeWidth: 5 } },
        });
    });

    it('refreshes untouched patterns while preserving unrelated dirty edits without haptics', async () => {
        await createSettings();
        const form = component.userSettingsFormGroup;
        form.get('displayName').setValue('Edited name');
        form.get('displayName').markAsDirty();
        component.user = { ...component.user, settings: { ...component.user.settings, chartSettings: {
            ...component.user.settings.chartSettings, useDistinctComparisonLinePatterns: true,
        } } } as User;
        component.ngOnChanges();
        expect(component.userSettingsFormGroup).toBe(form);
        expect(form.get('displayName').value).toBe('Edited name');
        expect(form.get('useDistinctComparisonLinePatterns').value).toBe(true);
        expect(form.get('useDistinctComparisonLinePatterns').pristine).toBe(true);
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    });

    it('keeps explicitly edited line patterns through a background preference refresh', async () => {
        await createSettings();
        const control = component.userSettingsFormGroup.get('useDistinctComparisonLinePatterns');
        control.setValue(true);
        control.markAsDirty();
        component.user = { ...component.user, settings: { ...component.user.settings, chartSettings: {
            ...component.user.settings.chartSettings, useDistinctComparisonLinePatterns: false,
        } } } as User;
        component.ngOnChanges();
        expect(control.value).toBe(true);
        expect(control.dirty).toBe(true);
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    });

    it('defaults continuity to Continuous, validates Custom only, and keeps hydration silent', async () => {
        await renderSettings();
        component.activeSection = 'charts';
        fixture.detectChanges();
        const form = component.userSettingsFormGroup;
        expect(form.get('eventLineContinuityMode').value).toBe('continuous');
        expect(fixture.nativeElement.textContent).toContain('Event chart line continuity');
        expect(fixture.nativeElement.querySelector('[formControlName="eventLineGapSeconds"]')).toBeNull();
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        form.get('eventLineContinuityMode').setValue('custom');
        component.onLineContinuityChange();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[formControlName="eventLineGapSeconds"]')).toBeTruthy();
        expect(fixture.nativeElement.textContent).toContain('Maximum gap (seconds)');
        for (const value of [null, 0, -1, 1.5, 86401]) {
            form.get('eventLineGapSeconds').setValue(value);
            expect(form.valid).toBe(false);
        }
        form.get('eventLineContinuityMode').setValue('detect');
        component.onLineContinuityChange();
        expect(form.valid).toBe(true);
        expect(form.get('eventLineGapSeconds').value).toBe(10);
        component.onLineContinuityChange();
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
    });

    it('saves the submitted continuity pair and retains a newer edit after a failure', async () => {
        await createSettings();
        const mode = component.userSettingsFormGroup.get('eventLineContinuityMode');
        const limit = component.userSettingsFormGroup.get('eventLineGapSeconds');
        mode.setValue('custom'); mode.markAsDirty();
        limit.setValue(20); limit.markAsDirty();
        let reject!: (reason: Error) => void;
        const update = vi.mocked(TestBed.inject(AppUserService).updateUserProperties)
            .mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
        const pending = component.onSubmit(new Event('submit'));
        expect(mode.enabled && limit.enabled).toBe(true);
        limit.setValue(30);
        expect(update.mock.calls[0][1].settings.chartSettings).toMatchObject({
            eventLineContinuity: { mode: 'custom', maxGapSeconds: 20 },
        });
        reject(new Error('Offline'));
        await pending;
        expect(mode.enabled && limit.enabled).toBe(true);
        expect(mode.value).toBe('custom');
        expect(limit.value).toBe(30);
        expect(mode.dirty).toBe(true);
        expect(hapticsServiceMock.error).toHaveBeenCalledOnce();
        expect(hapticsServiceMock.success).not.toHaveBeenCalled();
    });

    it('refreshes the pristine continuity pair and omits it from an unrelated save', async () => {
        await createSettings();
        const form = component.userSettingsFormGroup;
        form.get('displayName').setValue('New name'); form.get('displayName').markAsDirty();
        component.user = { ...component.user, settings: { ...component.user.settings, chartSettings: {
            ...component.user.settings.chartSettings, eventLineContinuity: { mode: 'custom', maxGapSeconds: 30 },
        } } } as any;
        component.ngOnChanges();
        expect(form.get('eventLineContinuityMode').value).toBe('custom');
        expect(form.get('eventLineGapSeconds').value).toBe(30);
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        const update = vi.mocked(TestBed.inject(AppUserService).updateUserProperties).mockResolvedValue([]);
        await component.onSubmit(new Event('submit'));
        expect(update).toHaveBeenCalledExactlyOnceWith(component.user, { displayName: 'New name' });
    });

    it('preserves both continuity fields when either one has local edits', async () => {
        await createSettings();
        const form = component.userSettingsFormGroup;
        form.get('eventLineContinuityMode').setValue('custom');
        form.get('eventLineContinuityMode').markAsDirty();
        component.user = { ...component.user, settings: { ...component.user.settings, chartSettings: {
            ...component.user.settings.chartSettings, eventLineContinuity: { mode: 'detect', maxGapSeconds: 90 },
        } } } as any;
        component.ngOnChanges();
        expect(form.get('eventLineContinuityMode').value).toBe('custom');
        expect(form.get('eventLineGapSeconds').value).toBe(10);
    });

    it('should create', async () => {
        await renderSettings();
        expect(component).toBeTruthy();
    });

    it('labels expanded chart availability as recorded metrics', () => {
        const template = readFileSync(resolve(process.cwd(), 'src/app/components/user-settings/user-settings.component.html'), 'utf8');

        expect(template).toContain('Include all recorded metrics');
        expect(template).not.toContain('Show All Data Points');
    });

    it('shows email in the Account identity strip when available', async () => {
        await renderSettings();
        component.user = { ...(component.user as any), email: 'runner@example.com' } as any;
        component.ngOnChanges();
        fixture.detectChanges();

        const emailLine = fixture.nativeElement.querySelector('.user-email') as HTMLElement | null;
        expect(emailLine).toBeTruthy();
        expect(emailLine?.textContent).toContain('runner@example.com');
    });

    it('hides the Account identity strip email when unavailable', async () => {
        await renderSettings();
        component.user = { ...(component.user as any), email: null } as any;
        component.ngOnChanges();
        fixture.detectChanges();

        const emailLine = fixture.nativeElement.querySelector('.user-email');
        expect(emailLine).toBeNull();
    });

    it('copies the Account user ID to the clipboard from the profile editor', async () => {
        await renderSettings();
        component.activeSection = 'account';
        fixture.detectChanges();

        const copyButton = fixture.nativeElement.querySelector('button[aria-label="Copy user ID"]') as HTMLButtonElement;
        copyButton.click();

        expect(clipboardMock.copy).toHaveBeenCalledWith('test-uid');
        expect(snackBarMock.open).toHaveBeenCalledWith('User ID copied.', undefined, { duration: 2000 });
    });

    it('keeps the profile summary above Theme while editing or browsing other sections', async () => {
        await renderSettings();
        const overview: HTMLElement = fixture.nativeElement.querySelector('.settings-overview');
        const summary = overview.querySelector<HTMLElement>('.settings-profile-shell')!;
        const profilePanel = summary.querySelector<HTMLElement>('#settings-account-content')!;
        const edit = summary.querySelector<HTMLButtonElement>('#settings-account-title')!;
        expect(overview.firstElementChild).toBe(summary);
        expect(summary.nextElementSibling.classList.contains('settings-theme-control')).toBe(true);
        expect(summary.querySelector('.user-profile-header')).toBeTruthy();
        expect(edit.getAttribute('aria-label')).toBe('Edit profile');
        expect(edit.getAttribute('aria-expanded')).toBe('false');
        expect(profilePanel.hidden).toBe(true);
        expect(summary.querySelector('.settings-plan-label')?.textContent).toContain('Starter');

        edit.click();
        await fixture.whenStable(); fixture.detectChanges();
        expect(edit.getAttribute('aria-expanded')).toBe('true');
        expect(edit.getAttribute('aria-label')).toBe('Close editor');
        expect(profilePanel.hidden).toBe(false);
        expect(overview.querySelector<HTMLElement>('#settings-data-management-content')!.hidden).toBe(true);
        component.userSettingsFormGroup.get('displayName').setValue('Draft name');
        component.userSettingsFormGroup.get('displayName').markAsDirty();
        await component.selectSettingsSection('units');
        fixture.detectChanges();
        expect(profilePanel.hidden).toBe(true);
        expect(summary.querySelector('#settings-profile-name').textContent).toContain('Draft name');
        expect(overview.firstElementChild).toBe(summary);
        expect(fixture.nativeElement.querySelector('.settings-save-bar button')).toBeTruthy();
    });

    it('does not expose the About You profile description in user settings', async () => {
        await renderSettings();
        component.user = { ...(component.user as any), description: 'Legacy profile bio' } as any;
        component.ngOnChanges();
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).not.toContain('About You');
        expect(fixture.nativeElement.textContent).not.toContain('Legacy profile bio');
        expect(fixture.nativeElement.querySelector('[formControlName="description"]')).toBeNull();
        expect(fixture.nativeElement.querySelector('.user-bio')).toBeNull();
        expect(component.userSettingsFormGroup.get('description')).toBeNull();
    });

    it('does not expose account public or private privacy state in user settings', async () => {
        await renderSettings();
        component.user = { ...(component.user as any), privacy: 'public' } as any;
        component.ngOnChanges();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('app-privacy-icon')).toBeNull();
        expect(fixture.nativeElement.querySelector('[formControlName="privacy"]')).toBeNull();
        expect(component.userSettingsFormGroup.get('privacy')).toBeNull();
    });

    it('should expose settings navigation sections in display order', async () => {
        await createSettings();
        expect(component.settingsSectionOptions.map(section => section.id)).toEqual([
            'units',
            'dashboard',
            'training',
            'workout-power',
            'charts',
            'map',
            'notifications',
            'privacy',
            'data-management',
        ]);
    });

    it('renders every settings disclosure in two ordered groups with Material buttons', async () => {
        await renderSettings();
        const groups = fixture.nativeElement.querySelectorAll('.settings-group');
        expect(groups).toHaveLength(2);
        expect(groups[0].querySelector('.settings-group-title').textContent).toBe('Preferences');
        expect(groups[1].querySelector('.settings-group-title').textContent).toBe('Privacy & data');
        const triggers = Array.from(fixture.nativeElement.querySelectorAll('.settings-section-trigger')) as HTMLButtonElement[];
        expect(triggers.map(button => button.getAttribute('aria-label'))).toEqual([
            'Units & formatting', 'Dashboard', 'Training load', 'Workout power', 'Charts', 'Maps', 'Notifications', 'Privacy & emails', 'Data management',
        ]);
        expect(triggers.every(button => button.classList.contains('mat-mdc-button'))).toBe(true);
        expect(triggers.every(button => button.type === 'button')).toBe(true);
        expect(triggers.every(button => button.getAttribute('aria-expanded') === 'false')).toBe(true);
        expect(fixture.nativeElement.querySelector('app-workspace-section-navigation')).toBeNull();
        for (const button of triggers) {
            const panel = fixture.nativeElement.querySelector('#' + button.getAttribute('aria-controls'));
            expect(panel.getAttribute('aria-labelledby')).toBe(button.id);
            expect(panel.hidden).toBe(true);
        }
    });

    it('replaces only the open section summary and restores the draft summary on collapse', async () => {
        await renderSettings();
        const root: HTMLElement = fixture.nativeElement;
        const dashboard = root.querySelector<HTMLButtonElement>('#settings-dashboard-title')!;
        dashboard.click();
        await fixture.whenStable(); fixture.detectChanges();
        expect(dashboard.querySelector('.settings-section-description')).toBeNull();
        expect(root.querySelector('#settings-dashboard-content')!.hasAttribute('hidden')).toBe(false);
        const count = component.userSettingsFormGroup.get('eventsPerPage');
        count.setValue(50); count.markAsDirty();
        const maps = root.querySelector<HTMLButtonElement>('#settings-map-title')!;
        maps.scrollIntoView = vi.fn();
        maps.click();
        await fixture.whenStable(); fixture.detectChanges();
        fixture.ngZone!.run(() => TestBed.tick());
        expect(maps.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'start' });
        expect(dashboard.textContent).toContain('50 activities per page');
        expect(root.querySelector('#settings-dashboard-content')!.hasAttribute('hidden')).toBe(true);
        expect(root.querySelectorAll('.settings-section-trigger[aria-expanded="true"]')).toHaveLength(1);
        expect(root.querySelector('.settings-save-bar')).toBeTruthy();
        maps.click();
        await fixture.whenStable(); fixture.detectChanges();
        expect(maps.scrollIntoView).toHaveBeenCalledOnce();
    });

    it('renders the settings heading before the overview', async () => {
        await renderSettings();
        const pageHeader = fixture.nativeElement.querySelector('.settings-page-header');
        expect(pageHeader).toBeTruthy();
        expect(pageHeader.nextElementSibling.classList.contains('settings-overview')).toBe(true);
    });

    it('expands and collapses a section through its button without discarding edits', async () => {
        await renderSettings();
        const root: HTMLElement = fixture.nativeElement;
        const trigger = root.querySelector<HTMLButtonElement>('#settings-account-title')!;
        trigger.click();
        await fixture.whenStable(); fixture.detectChanges();
        expect(component.activeSection).toBe('account');
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        const form = component.userSettingsFormGroup;
        form.get('displayName').setValue('Unsaved name');
        form.get('displayName').markAsDirty();
        trigger.click();
        await fixture.whenStable(); fixture.detectChanges();
        expect(component.activeSection).toBeNull();
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(form.get('displayName').value).toBe('Unsaved name');
        expect(form.dirty).toBe(true);
        expect(mockRouter.navigate).toHaveBeenLastCalledWith([], {
            relativeTo: mockActivatedRoute, queryParams: { section: null }, queryParamsHandling: 'merge',
        });
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
    });

    it('keeps save available for edits when Account is open', async () => {
        await renderSettings();
        component.userSettingsFormGroup.get('displayName').markAsDirty();
        await component.selectSettingsSection('account');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.settings-save-bar button')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('.settings-save-status').textContent).toContain('Unsaved changes');
    });

    it('loads Training preferences on first expansion and retains them when collapsed', async () => {
        await renderSettings();
        expect(fixture.nativeElement.querySelector('app-training-load-settings')).toBeNull();
        await component.selectSettingsSection('training');
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        const preferences = fixture.nativeElement.querySelector('app-training-load-settings');
        expect(preferences).toBeTruthy();
        expect(fixture.debugElement.query(By.css('app-training-load-settings')).properties['unitSettings'])
            .toBe(component.user.settings.unitSettings);
        expect(fixture.nativeElement.querySelector('#settings-training-content').hidden).toBe(false);
        expect(component.userSettingsFormGroup.pristine).toBe(true);
        expect(fixture.nativeElement.querySelector('.settings-save-bar')).toBeNull();

        component.userSettingsFormGroup.get('displayName').markAsDirty();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.settings-save-bar button')).toBeTruthy();
        await component.selectSettingsSection('map');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-training-load-settings')).toBe(preferences);
        expect(fixture.nativeElement.querySelector('#settings-training-content').hidden).toBe(true);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
    });

    it('makes Save changes the only submit action, including inside collapsed sections', async () => {
        await renderSettings();
        component.userSettingsFormGroup.markAsDirty();
        fixture.detectChanges();
        const buttons = Array.from(fixture.nativeElement.querySelectorAll('form button')) as HTMLButtonElement[];
        const saveButton = fixture.nativeElement.querySelector('.settings-save-bar button') as HTMLButtonElement;
        expect(buttons.filter(button => button.type === 'submit')).toEqual([saveButton]);
        expect(saveButton.textContent.trim()).toBe('Save changes');
        expect(saveButton.querySelector('mat-icon')).toBeNull();
        const deleteButton = buttons.find(button => button.textContent?.includes('Delete account…'))!;
        expect(deleteButton.type).toBe('button');
    });

    it.each([false, true])('keeps Settings editable while blocking duplicate saves and deletion, failure=%s', async fail => {
        await renderSettings();
        const name = component.userSettingsFormGroup.get('displayName');
        name.setValue('Pending name');
        name.markAsDirty();
        component.activeSection = 'data-management';
        let finishSave!: () => void;
        const update = vi.mocked(TestBed.inject(AppUserService).updateUserProperties).mockImplementationOnce(() => new Promise<[]>(
            (resolve, reject) => { finishSave = () => fail ? reject(new Error('offline')) : resolve([]); }
        ));
        component.userSettingsFormGroup.markAsDirty();
        const save = component.onSubmit(new Event('submit'));
        fixture.detectChanges();
        const overview = fixture.nativeElement.querySelector('.settings-overview') as HTMLElement;
        const deleteButton = fixture.nativeElement.querySelector('#settings-data-management-content button') as HTMLButtonElement;
        expect(overview.hasAttribute('inert')).toBe(false);
        expect(deleteButton.disabled).toBe(true);
        const saveButton = fixture.nativeElement.querySelector('.settings-save-bar button') as HTMLButtonElement;
        expect(saveButton.disabled).toBe(true);
        expect(TestBed.inject(RouteProgressService).savingSettings()).toBe(true);
        expect(saveButton.textContent.trim()).toBe('Save changes');
        expect(saveButton.querySelector('mat-spinner')).toBeNull();
        const pages = component.userSettingsFormGroup.get('eventsPerPage');
        pages.setValue(100);
        pages.markAsDirty();
        await component.onSubmit(new Event('submit'));
        deleteButton.click();
        component.deleteUser(new Event('click'));
        expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
        expect(update).toHaveBeenCalledTimes(1);
        finishSave();
        await save;
        fixture.detectChanges();
        expect(overview.hasAttribute('inert')).toBe(false);
        expect(deleteButton.disabled).toBe(false);
        expect(name.value).toBe('Pending name');
        expect(name.dirty).toBe(fail);
        expect(pages.dirty).toBe(true);
        expect(pages.value).toBe(100);
        expect(TestBed.inject(RouteProgressService).savingSettings()).toBe(false);
        expect(fixture.nativeElement.querySelector('.settings-content').classList.contains('settings-content--has-save-bar'))
            .toBe(true);
    });

    it('keeps subsection headings beneath their group and disclosure headings', async () => {
        await renderSettings();
        const panels = Array.from(fixture.nativeElement.querySelectorAll('.settings-panel-section')) as HTMLElement[];
        for (const panel of panels) {
            const headings = Array.from(panel.querySelectorAll('h1,h2,h3,h4,h5,h6'));
            expect(headings.every(heading => Number(heading.tagName.slice(1)) >= 4)).toBe(true);
        }
        const units = fixture.nativeElement.querySelector('#settings-units-content');
        expect(units.querySelectorAll('h4')).toHaveLength(3);
    });

    it('allows disclosure while saving and ignores it during deletion', async () => {
        await createSettings();
        component.isSaving = true;
        await component.toggleSettingsSection('privacy');
        component.isSaving = false; component.isDeleting = true;
        await component.toggleSettingsSection('account');
        expect(component.activeSection).toBe('privacy');
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
        expect(mockRouter.navigate).toHaveBeenCalledOnce();
    });

    it('lays out the overview in one column at every width with a sticky save action', () => {
        const styles = readFileSync(resolve(process.cwd(), 'src/app/components/user-settings/user-settings.component.scss'), 'utf8');
        const overviewColumns = Array.from(styles.matchAll(/\.settings-overview\s*\{([^}]*)\}/g))
            .flatMap(rule => Array.from(rule[1].matchAll(/grid-template-columns:\s*([^;]+);/g), match => match[1]));
        expect(styles).toContain('max-width: var(--qs-page-width-focused)');
        expect(overviewColumns).toEqual(['minmax(0, 1fr)']);
        expect(styles).toContain('position: sticky');
        expect(styles).not.toContain('position: fixed');
    });

    it('uses dynamic Material subscript sizing for settings form fields', async () => {
        await renderSettings();
        const sectionsWithFormFields = ['account', 'dashboard', 'map', 'charts', 'units'] as const;

        for (const section of sectionsWithFormFields) {
            component.activeSection = section;
            fixture.detectChanges();

            const formFields = fixture.debugElement
                .queryAll(By.directive(MatFormField))
                .map(field => field.componentInstance as MatFormField);

            expect(formFields.length).toBeGreaterThan(0);
            expect(formFields.every(field => field.subscriptSizing === 'dynamic')).toBe(true);
        }
    });

    it('places Data management last while Account remains a direct section at the top', async () => {
        await createSettings();
        const sectionIds = component.settingsSectionOptions.map(section => section.id);

        expect(sectionIds.slice(-2)).toEqual(['privacy', 'data-management']);
        expect(component.sectionOrder).toEqual(['account', ...sectionIds]);
        expect(component.settingsGroups.flatMap(group => group.sections.map(section => section.id))).toEqual(sectionIds);
    });

    it('should update section query param when a settings section is selected', async () => {
        await createSettings();
        component.activeSection = 'account';
        const selection = component.selectSettingsSection('map');

        expect(component.activeSection).toBe('map');
        await selection;

        expect(mockRouter.navigate).toHaveBeenCalledWith([], {
            relativeTo: mockActivatedRoute,
            queryParams: { section: 'map' },
            queryParamsHandling: 'merge',
        });
        expect(component.activeSection).toBe('map');
    });

    it('keeps settings panels mounted while switching the visible section', async () => {
        await renderSettings();
        component.activeSection = 'account';
        fixture.detectChanges();

        const panels = fixture.nativeElement.querySelectorAll('.settings-panel-section');
        const profilePanel = fixture.nativeElement.querySelector('[aria-labelledby="settings-account-title"]');
        const mapPanel = fixture.nativeElement.querySelector('[aria-labelledby="settings-map-title"]');

        expect(panels).toHaveLength(10);
        expect(profilePanel.hidden).toBe(false);
        expect(mapPanel.hidden).toBe(true);

        component.activeSection = 'map';
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[aria-labelledby="settings-account-title"]')).toBe(profilePanel);
        expect(fixture.nativeElement.querySelector('[aria-labelledby="settings-map-title"]')).toBe(mapPanel);
        expect(profilePanel.hidden).toBe(true);
        expect(mapPanel.hidden).toBe(false);
    });

    it('brings the expanded Notifications panel into view on navigation without a second haptic', async () => {
        await renderSettings();
        const title = fixture.nativeElement.querySelector('#settings-notifications-title');

        title.scrollIntoView = vi.fn();
        queryParamMapSubject.next(convertToParamMap({ section: 'notifications' }));
        fixture.detectChanges();
        fixture.ngZone!.run(() => TestBed.tick());
        expect(title.getAttribute('aria-expanded')).toBe('true');
        expect(fixture.nativeElement.querySelector('#settings-notifications-content').hidden).toBe(false);
        expect(title.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'start' });
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    });

    it('should update the active section from account query param changes', async () => {
        await createSettings();
        component.activeSection = 'account';

        queryParamMapSubject.next(convertToParamMap({ section: 'account' }));

        expect(component.activeSection).toBe('account');
    });

    it.each(['data-management', 'delete-account'])('opens Data management from the %s section query', async section => {
        await createSettings();
        component.activeSection = 'account';

        queryParamMapSubject.next(convertToParamMap({ section }));

        expect(component.activeSection).toBe('data-management');
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
    });

    it.each(['data-management', 'delete-account'])('initializes the %s link without opening the deletion dialog', async section => {
        mockActivatedRoute.snapshot.queryParamMap = convertToParamMap({ section });
        queryParamMapSubject.next(convertToParamMap({ section }));
        await renderSettings();

        expect(component.activeSection).toBe('data-management');
        expect(fixture.nativeElement.querySelector('#settings-data-management-content').hidden).toBe(false);
        expect(fixture.nativeElement.querySelector('#settings-account-content').hidden).toBe(true);
        expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    });

    it('collapses the overview when the section query param is missing', async () => {
        await createSettings();
        component.activeSection = 'units';

        queryParamMapSubject.next(convertToParamMap({}));

        expect(component.activeSection).toBeNull();
    });

    it('keeps deletion collapsed on arrival and separate from Account and profile links', async () => {
        await renderSettings();
        const accountPanel = fixture.nativeElement.querySelector('[aria-labelledby="settings-account-title"]');
        const dataPanel = fixture.nativeElement.querySelector('#settings-data-management-content');
        expect(component.activeSection).toBeNull();
        expect(dataPanel.hidden).toBe(true);
        expect(dataPanel.textContent).toContain('Delete account…');
        expect(accountPanel.textContent).not.toContain('Delete account');
        expect(fixture.nativeElement.textContent).not.toContain('Danger Zone');
        expect(accountPanel.querySelector('app-mcp-connections')).toBeNull();
        expect(accountPanel.textContent).not.toContain('MCP connections');
        expect(accountPanel.querySelector('[formControlName="displayName"]')).toBeTruthy();

        for (const section of ['account', 'profile']) {
            queryParamMapSubject.next(convertToParamMap({ section }));
            fixture.detectChanges();
            expect(accountPanel.hidden).toBe(false);
            expect(dataPanel.hidden).toBe(true);
        }

        expect(fixture.nativeElement.querySelector('.settings-save-bar')).toBeNull();
        expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    });

    it('opens Data management by disclosure and requires the existing deletion confirmation', async () => {
        await renderSettings();
        const trigger = fixture.nativeElement.querySelector('#settings-data-management-title') as HTMLButtonElement;
        const panel = fixture.nativeElement.querySelector('#settings-data-management-content') as HTMLElement;
        trigger.click();
        await fixture.whenStable(); fixture.detectChanges();

        expect(component.activeSection).toBe('data-management');
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        expect(panel.hidden).toBe(false);
        expect(component.userSettingsFormGroup.pristine).toBe(true);
        expect(mockRouter.navigate).toHaveBeenCalledWith([], {
            relativeTo: mockActivatedRoute,
            queryParams: { section: 'data-management' },
            queryParamsHandling: 'merge',
        });
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();

        panel.querySelector('button').click();
        expect(TestBed.inject(MatDialog).open).toHaveBeenCalledExactlyOnceWith(DeleteAccountDialogComponent, {
            data: { displayName: component.user.displayName, hasActiveSubscription: false },
        });
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
        expect(TestBed.inject(AppUserService).deleteAllUserData).not.toHaveBeenCalled();

        trigger.click();
        await fixture.whenStable(); fixture.detectChanges();
        expect(panel.hidden).toBe(true);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(3);
    });

    it('should initialize acceptedTrackingPolicy from user data', async () => {
        await createSettings();
        component.user.acceptedTrackingPolicy = true;
        component.ngOnChanges();
        expect(component.userSettingsFormGroup.get('acceptedTrackingPolicy').value).toBe(true);

        component.user.acceptedTrackingPolicy = false;
        component.ngOnChanges();
        expect(component.userSettingsFormGroup.get('acceptedTrackingPolicy').value).toBe(false);
    });

    it('opens both consent switches through the Privacy disclosure and direct section link', async () => {
        await renderSettings();
        component.activeSection = 'account';
        fixture.detectChanges();
        const privacyTab = fixture.nativeElement.querySelector('#settings-privacy-title') as HTMLButtonElement;
        privacyTab.click();
        await fixture.whenStable(); fixture.detectChanges();
        expect(component.activeSection).toBe('privacy');
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(1);
        const privacy = fixture.nativeElement.querySelector('[aria-labelledby="settings-privacy-title"]') as HTMLElement;
        const appearance = fixture.nativeElement.querySelector('.settings-theme-control') as HTMLElement;
        expect(privacy.hidden).toBe(false);
        expect(appearance.querySelector('mat-button-toggle-group[aria-label="Theme"]')).toBeTruthy();
        expect(privacy.querySelectorAll('mat-slide-toggle')).toHaveLength(2);
        expect(appearance.querySelector('mat-slide-toggle')).toBeNull();
        expect(privacy.textContent).toContain('Save changes');
        expect(privacy.textContent).toContain('Account and billing emails will still be sent.');
        queryParamMapSubject.next(convertToParamMap({ section: 'profile' }));
        queryParamMapSubject.next(convertToParamMap({ section: 'privacy' }));
        fixture.detectChanges();
        expect(component.activeSection).toBe('privacy');
        expect(privacy.hidden).toBe(false);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(1);
    });

    it.each([
        { field: 'acceptedTrackingPolicy', label: 'Usage analytics', other: 'acceptedMarketingPolicy' },
        { field: 'acceptedMarketingPolicy', label: 'Marketing emails', other: 'acceptedTrackingPolicy' },
    ])('turns $label off through the visible switch and saves explicit false consent', async ({ field, label, other }) => {
        await renderSettings();
        component.user = { ...component.user, acceptedTrackingPolicy: true, acceptedMarketingPolicy: true };
        component.ngOnChanges();
        queryParamMapSubject.next(convertToParamMap({ section: 'privacy' }));
        fixture.detectChanges();
        const toggle = fixture.nativeElement.querySelector(`mat-slide-toggle[formControlName="${field}"] button[role="switch"]`) as HTMLButtonElement;
        expect(toggle.getAttribute('aria-label')).toBe(label);
        expect(toggle.getAttribute('aria-checked')).toBe('true');
        toggle.click(); fixture.detectChanges();
        expect(toggle.getAttribute('aria-checked')).toBe('false');
        expect(component.userSettingsFormGroup.get(field)?.value).toBe(false);
        expect(component.userSettingsFormGroup.get(field)?.dirty).toBe(true);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(1);
        const update = vi.spyOn(TestBed.inject(AppUserService), 'updateUserProperties').mockResolvedValue(true);
        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));
        expect(update).toHaveBeenCalledWith(expect.objectContaining({ uid: 'test-uid' }), expect.objectContaining({ [field]: false }));
        expect(update.mock.calls[0][1]).not.toHaveProperty(other);
        expect(hapticsServiceMock.success).toHaveBeenCalledTimes(1);
        component.user = { ...component.user, [field]: false };
        component.ngOnChanges(); fixture.detectChanges();
        expect(toggle.getAttribute('aria-checked')).toBe('false');
    });

    it('allows consent feedback during saves and keeps unchanged or deleting actions silent', async () => {
        await createSettings();
        await component.selectSettingsSection(component.activeSection);
        expect(mockRouter.navigate).not.toHaveBeenCalled();
        component.isSaving = true;
        await component.selectSettingsSection('privacy');
        component.onPrivacyPreferenceChange();
        component.isSaving = false; component.isDeleting = true;
        component.onPrivacyPreferenceChange();
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
        expect(component.activeSection).toBe('privacy');
    });

    it.each(['acceptedTrackingPolicy', 'acceptedMarketingPolicy'])('refreshes untouched %s while preserving unrelated edits', async (field) => {
        await createSettings();
        component.user = { ...component.user, [field]: true };
        component.ngOnChanges();
        const form = component.userSettingsFormGroup;
        const name = form.get('displayName');
        name.setValue('Unsaved name');
        name.markAsDirty();
        component.user = { ...component.user, [field]: false };
        component.ngOnChanges();

        expect(component.userSettingsFormGroup).toBe(form);
        expect(name.value).toBe('Unsaved name');
        expect(name.dirty).toBe(true);
        expect(form.get(field).value).toBe(false);
        expect(form.get(field).pristine).toBe(true);
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    });

    it.each(['acceptedTrackingPolicy', 'acceptedMarketingPolicy'])('preserves an explicit %s edit during a background update', async (field) => {
        await createSettings();
        component.user = { ...component.user, [field]: true };
        component.ngOnChanges();
        const control = component.userSettingsFormGroup.get(field);
        control.setValue(false);
        control.markAsDirty();
        component.user = { ...component.user, [field]: true, displayName: 'Remote name' };
        component.ngOnChanges();

        expect(control.value).toBe(false);
        expect(control.dirty).toBe(true);
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    });

    it.each([false, true])('keeps privacy switches editable during save, failure=%s', async (fail) => {
        await renderSettings();
        component.user = { ...component.user, acceptedTrackingPolicy: true, acceptedMarketingPolicy: true };
        component.ngOnChanges();
        queryParamMapSubject.next(convertToParamMap({ section: 'privacy' }));
        fixture.detectChanges();
        const marketing = component.userSettingsFormGroup.get('acceptedMarketingPolicy');
        marketing.setValue(false);
        marketing.markAsDirty();
        let finishSave!: () => void;
        const update = vi.mocked(TestBed.inject(AppUserService).updateUserProperties).mockImplementationOnce(() => new Promise<[]>(
            (resolve, reject) => { finishSave = () => fail ? reject(new Error('offline')) : resolve([]); }
        ));
        component.userSettingsFormGroup.markAsDirty();
        const save = component.onSubmit(new Event('submit'));
        fixture.detectChanges();
        const switches = Array.from(fixture.nativeElement.querySelectorAll('[aria-labelledby="settings-privacy-title"] button[role="switch"]')) as HTMLButtonElement[];
        expect(switches).toHaveLength(2);
        expect(switches.every(button => !button.disabled)).toBe(true);
        switches[0].click();
        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));
        expect(update).toHaveBeenCalledTimes(1);
        expect(marketing.value).toBe(false);
        finishSave();
        await save;
        fixture.detectChanges();

        expect(switches.every(button => !button.disabled)).toBe(true);
        expect(marketing.value).toBe(false);
        expect(marketing.dirty).toBe(fail);
        expect(component.userSettingsFormGroup.get('acceptedTrackingPolicy').dirty).toBe(true);
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
        expect(hapticsServiceMock[fail ? 'error' : 'success']).toHaveBeenCalledTimes(1);
    });

    it('should initialize acceptedMarketingPolicy from user data', async () => {
        await createSettings();
        component.user.acceptedMarketingPolicy = true;
        component.ngOnChanges();
        expect(component.userSettingsFormGroup.get('acceptedMarketingPolicy').value).toBe(true);

        component.user.acceptedMarketingPolicy = false;
        component.ngOnChanges();
        expect(component.userSettingsFormGroup.get('acceptedMarketingPolicy').value).toBe(false);
    });

    it('should initialize missing optional legal preferences as false', async () => {
        await createSettings();
        delete (component.user as any).acceptedTrackingPolicy;
        delete (component.user as any).acceptedMarketingPolicy;

        component.ngOnChanges();

        expect(component.userSettingsFormGroup.get('acceptedTrackingPolicy').value).toBe(false);
        expect(component.userSettingsFormGroup.get('acceptedMarketingPolicy').value).toBe(false);
    });

    it('should initialize brandText from user data', async () => {
        await createSettings();
        (component.user as any).stripeRole = 'basic';
        (component.user as any).brandText = 'My Team';
        component.ngOnChanges();

        expect(component.userSettingsFormGroup.get('brandText').value).toBe('My Team');
    });

    it('should initialize brandText as empty string when user has no value', async () => {
        await createSettings();
        (component.user as any).stripeRole = 'basic';
        delete (component.user as any).brandText;
        component.ngOnChanges();

        expect(component.userSettingsFormGroup.get('brandText').value).toBe('');
    });

    it('allows brand text editing for Pro and treats stale Basic as Starter', async () => {
        await createSettings();
        (component.user as any).stripeRole = 'basic';
        component.ngOnChanges();
        expect(component.canEditBrandText).toBe(false);
        expect(component.userSettingsFormGroup.get('brandText').disabled).toBe(true);

        (component.user as any).stripeRole = 'pro';
        component.ngOnChanges();
        expect(component.canEditBrandText).toBe(true);
        expect(component.userSettingsFormGroup.get('brandText').disabled).toBe(false);

        (component.user as any).stripeRole = 'free';
        component.ngOnChanges();
        expect(component.canEditBrandText).toBe(false);
        expect(component.userSettingsFormGroup.get('brandText').disabled).toBe(true);
    });

    it('should allow brandText editing during active grace period', async () => {
        await createSettings();
        (component.user as any).stripeRole = 'free';
        (component.user as any).gracePeriodUntil = Date.now() + 60_000;
        component.ngOnChanges();

        expect(component.canEditBrandText).toBe(true);
        expect(component.userSettingsFormGroup.get('brandText').disabled).toBe(false);
    });

    it('should save acceptedTrackingPolicy when form is submitted', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);
        const analyticsService = TestBed.inject(AppAnalyticsService) as any;
        vi.spyOn(analyticsService, 'logEvent');

        component.user.acceptedTrackingPolicy = false;
        component.ngOnChanges();

        // Change the value
        component.userSettingsFormGroup.get('acceptedTrackingPolicy').setValue(true);
        component.userSettingsFormGroup.get('acceptedTrackingPolicy').markAsDirty();

        // Submit the form
        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(updateUserPropertiesSpy).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'test-uid' }),
            expect.objectContaining({
                acceptedTrackingPolicy: true
            })
        );
    });

    it('should save acceptedMarketingPolicy when form is submitted', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        component.user.acceptedMarketingPolicy = false;
        component.ngOnChanges();

        // Change the value
        component.userSettingsFormGroup.get('acceptedMarketingPolicy').setValue(true);
        component.userSettingsFormGroup.get('acceptedMarketingPolicy').markAsDirty();

        // Submit the form
        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(updateUserPropertiesSpy).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'test-uid' }),
            expect.objectContaining({
                acceptedMarketingPolicy: true
            })
        );
    });

    it('should not save missing optional legal preferences when consent controls are unchanged', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);
        delete (component.user as any).acceptedTrackingPolicy;
        delete (component.user as any).acceptedMarketingPolicy;
        component.ngOnChanges();

        component.userSettingsFormGroup.get('displayName').markAsDirty();
        await component.onSubmit(new Event('submit'));

        const payload = updateUserPropertiesSpy.mock.calls[0][1];
        expect(payload.acceptedTrackingPolicy).toBeUndefined();
        expect(payload.acceptedMarketingPolicy).toBeUndefined();
    });

    it('should save dirty missing optional legal preferences as strict false booleans', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);
        delete (component.user as any).acceptedTrackingPolicy;
        delete (component.user as any).acceptedMarketingPolicy;
        component.ngOnChanges();
        component.userSettingsFormGroup.get('acceptedTrackingPolicy').markAsDirty();
        component.userSettingsFormGroup.get('acceptedMarketingPolicy').markAsDirty();

        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(updateUserPropertiesSpy).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'test-uid' }),
            expect.objectContaining({
                acceptedTrackingPolicy: false,
                acceptedMarketingPolicy: false
            })
        );
    });

    it('should not include profile description when settings are saved', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        component.user = { ...(component.user as any), description: 'Legacy profile bio' } as any;
        component.ngOnChanges();
        component.userSettingsFormGroup.get('acceptedMarketingPolicy').setValue(true);
        component.userSettingsFormGroup.get('acceptedMarketingPolicy').markAsDirty();
        await component.onSubmit(new Event('submit'));

        const payload = updateUserPropertiesSpy.mock.calls[0][1];
        expect(payload.description).toBeUndefined();
    });

    it('should initialize and save distance unit preference when form is submitted', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        component.ngOnChanges();

        expect(component.userSettingsFormGroup.get('distanceUnitsToUse').value).toBe(DistanceUnits.Kilometers);

        component.userSettingsFormGroup.get('distanceUnitsToUse').setValue(DistanceUnits.Miles);

        component.userSettingsFormGroup.get('distanceUnitsToUse').markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(updateUserPropertiesSpy).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'test-uid' }),
            expect.objectContaining({
                settings: expect.objectContaining({
                    unitSettings: expect.objectContaining({
                        distanceUnits: DistanceUnits.Miles
                    })
                })
            })
        );
    });

    it('saves pounds independently and keeps them when applying a distance preset', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);
        component.ngOnChanges();
        expect(component.userSettingsFormGroup.get('weightUnitsToUse').value).toBe(WeightUnits.Kilograms);
        component.userSettingsFormGroup.get('weightUnitsToUse').setValue(WeightUnits.Pounds);
        component.onUnitPresetChange('miles');
        expect(component.userSettingsFormGroup.get('weightUnitsToUse').value).toBe(WeightUnits.Pounds);
        component.userSettingsFormGroup.get('weightUnitsToUse').markAsDirty();
        await component.onSubmit(new Event('submit'));
        expect(updateUserPropertiesSpy).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'test-uid' }),
            expect.objectContaining({ settings: expect.objectContaining({
                unitSettings: expect.objectContaining({ weightUnits: WeightUnits.Pounds, distanceUnits: DistanceUnits.Miles }),
            }) }),
        );
    });

    it('keeps weight-unit hydration silent and gives one selection feedback for a deliberate choice', async () => {
        await renderSettings();
        component.activeSection = 'units';
        fixture.detectChanges();
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();

        const weightSelect = fixture.debugElement.query(By.css('mat-select[formControlName="weightUnitsToUse"]'));
        expect(weightSelect).toBeTruthy();
        weightSelect.triggerEventHandler('selectionChange', { value: WeightUnits.Pounds });
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
    });

    it('should complete unit setup when saving a changed unit preference', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        (component.user.settings.appSettings as any).unitSetupCompleted = false;
        component.ngOnChanges();
        component.userSettingsFormGroup.get('distanceUnitsToUse').setValue(DistanceUnits.Miles);

        component.userSettingsFormGroup.get('distanceUnitsToUse').markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(updateUserPropertiesSpy).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'test-uid' }),
            expect.objectContaining({
                settings: expect.objectContaining({
                    appSettings: expect.objectContaining({
                        unitSetupCompleted: true
                    }),
                    unitSettings: expect.objectContaining({
                        distanceUnits: DistanceUnits.Miles
                    })
                })
            })
        );
    });

    it('should not complete unit setup when saving without unit changes', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        (component.user.settings.appSettings as any).unitSetupCompleted = false;
        component.ngOnChanges();
        component.userSettingsFormGroup.get('displayName').setValue('Same Units');

        component.userSettingsFormGroup.get('displayName').markAsDirty();
        await component.onSubmit(new Event('submit'));

        const payload = updateUserPropertiesSpy.mock.calls[0][1];
        expect(payload).toEqual({ displayName: 'Same Units' });
    });

    it('should expose kilometers and miles labels for distance unit choices', async () => {
        await createSettings();
        expect(component.distanceUnitOptions).toEqual([
            { label: 'Kilometers', value: DistanceUnits.Kilometers },
            { label: 'Miles', value: DistanceUnits.Miles },
        ]);
    });

    it('initializes missing regional formatting as Automatic', async () => {
        await createSettings();
        expect(component.userSettingsFormGroup.get('formatLocale').value).toBe('auto');
        expect(component.selectedFormatLocaleLabel).toBe('Automatic (browser)');
        expect(component.formatLocaleOptions).toHaveLength(10);
        expect(component.formatLocaleOptions.map(option => option.value)).toEqual([
            'auto', 'en-GB', 'en-US', 'de-DE', 'fr-FR', 'es-ES', 'it-IT', 'nl-NL', 'pl-PL', 'el-GR',
        ]);
        expect(component.formatLocaleOptions.every(option => option.preview.date && option.preview.number)).toBe(true);
    });

    it('shows the unit preset before regional formatting and individual overrides', async () => {
        await renderSettings();
        component.activeSection = 'units';
        fixture.detectChanges();

        const regionalFormat = fixture.nativeElement.querySelector('.settings-regional-format');
        const presetGroup = fixture.nativeElement.querySelector('mat-button-toggle-group[aria-label="Unit preset"]');
        expect(regionalFormat).toBeTruthy();
        expect(presetGroup.compareDocumentPosition(regionalFormat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(regionalFormat.textContent).toContain('Regional formatting');
        expect(regionalFormat.textContent).toContain('exported dates stay separate');
    });

    it('keeps regional options and previews readable at the narrow settings breakpoint', () => {
        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/user-settings/user-settings.component.scss'),
            'utf8',
        );

        expect(styles).toMatch(/\.settings-regional-format mat-form-field\s*\{[^}]*flex:\s*0 1 auto/s);
        expect(styles).toContain('width: min(100%, 390px)');
        expect(styles).toMatch(/\.regional-format-option\s*\{[^}]*min-height:\s*64px/s);
        expect(styles).toMatch(/\.regional-format-option__content\s*\{[^}]*grid-template-columns:\s*1fr/s);
    });

    it('uses selection haptics only when the regional format changes deliberately', async () => {
        await createSettings();
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();

        component.onFormatLocaleChange();

        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
    });

    it('saves and applies a changed regional format', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);
        localeServiceMock.cachePreference.mockReturnValue('updated');
        component.userSettingsFormGroup.get('formatLocale').setValue('fr-FR');
        component.userSettingsFormGroup.get('formatLocale').markAsDirty();

        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(updateUserPropertiesSpy).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'test-uid' }),
            expect.objectContaining({
                settings: expect.objectContaining({
                    appSettings: expect.objectContaining({ formatLocale: 'fr-FR' }),
                }),
            }),
        );
        expect(localeServiceMock.cachePreference).toHaveBeenCalledWith('fr-FR');
        expect(localeServiceMock.reload).toHaveBeenCalledOnce();
        expect(hapticsServiceMock.success).toHaveBeenCalledOnce();
    });

    it('applies a saved regional format after newer edits have also been saved', async () => {
        await createSettings();
        const update = vi.mocked(TestBed.inject(AppUserService).updateUserProperties);
        let finish!: () => void;
        update.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        localeServiceMock.cachePreference.mockReturnValue('updated');
        const form = component.userSettingsFormGroup;
        const locale = form.get('formatLocale');
        locale.setValue('fr-FR');
        locale.markAsDirty();

        const saving = component.onSubmit(new Event('submit'));
        const name = form.get('displayName');
        name.setValue('Edited while saving');
        name.markAsDirty();
        finish();
        await saving;

        expect(locale.pristine).toBe(true);
        expect(name.dirty).toBe(true);
        expect(localeServiceMock.pauseAccountReconciliation).toHaveBeenCalledExactlyOnceWith('test-uid');
        expect(localeServiceMock.reload).not.toHaveBeenCalled();
        await component.onSubmit(new Event('submit'));
        expect(localeServiceMock.reload).toHaveBeenCalledOnce();
    });

    it('does not reconcile or reload an unchanged regional format', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(localeServiceMock.cachePreference).not.toHaveBeenCalled();
        expect(localeServiceMock.reload).not.toHaveBeenCalled();
    });

    it('reports when a saved regional format cannot be cached by the browser', async () => {
        await renderSettings();
        const userService = TestBed.inject(AppUserService);
        vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);
        localeServiceMock.cachePreference.mockReturnValue('storage-unavailable');
        component.userSettingsFormGroup.get('formatLocale').setValue('pl-PL');

        component.userSettingsFormGroup.get('formatLocale').markAsDirty();
        await component.onSubmit(new Event('submit'));
        fixture.detectChanges();

        const status = fixture.nativeElement.querySelector('.settings-save-status');
        expect(status.textContent).toContain(
            'Settings saved, but this browser could not apply the regional format.',
        );
        expect(snackBarMock.open).not.toHaveBeenCalled();
        expect(hapticsServiceMock.warning).toHaveBeenCalledOnce();
        expect(hapticsServiceMock.success).not.toHaveBeenCalled();
        expect(localeServiceMock.reload).not.toHaveBeenCalled();
    });

    it('does not cache or reload a changed regional format when the account save fails', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        vi.spyOn(userService, 'updateUserProperties').mockRejectedValueOnce(new Error('offline'));
        component.userSettingsFormGroup.get('formatLocale').setValue('el-GR');

        component.userSettingsFormGroup.get('formatLocale').markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(localeServiceMock.cachePreference).not.toHaveBeenCalled();
        expect(localeServiceMock.reload).not.toHaveBeenCalled();
        expect(hapticsServiceMock.error).toHaveBeenCalledOnce();
    });

    it('should apply a simple miles unit preset to advanced controls', async () => {
        await createSettings();
        component.ngOnChanges();

        component.onUnitPresetChange('miles');

        expect(component.selectedUnitPreset).toBe('miles');
        expect(component.userSettingsFormGroup.get('elevationUnitsToUse').value).toBe(ElevationUnits.Feet);
        expect(component.userSettingsFormGroup.get('distanceUnitsToUse').value).toBe(DistanceUnits.Miles);
        expect(component.userSettingsFormGroup.get('speedUnitsToUse').value).toEqual([SpeedUnits.MilesPerHour]);
        expect(component.userSettingsFormGroup.get('paceUnitsToUse').value).toEqual([PaceUnits.MinutesPerMile]);
        expect(component.userSettingsFormGroup.get('swimPaceUnitsToUse').value).toEqual([SwimPaceUnits.MinutesPer100Yard]);
        expect(component.userSettingsFormGroup.get('verticalSpeedUnitsToUse').value).toEqual([VerticalSpeedUnits.FeetPerSecond]);
        expect(component.userSettingsFormGroup.dirty).toBe(true);
    });

    it('saves a separate elevation preference while retaining kilometre distance', async () => {
        await renderSettings();
        const userService = TestBed.inject(AppUserService);
        vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);
        component.onUnitPresetChange('kilometers');
        component.userSettingsFormGroup.get('elevationUnitsToUse').setValue(ElevationUnits.Feet);
        expect(component.selectedUnitPreset).toBeNull();
        await component.onSubmit(new Event('submit'));
        expect(userService.updateUserProperties).toHaveBeenCalledWith(component.user, expect.objectContaining({settings: expect.objectContaining({
            unitSettings: expect.objectContaining({ distanceUnits: DistanceUnits.Kilometers, elevationUnits: ElevationUnits.Feet }),
        })}));
    });
    it('allows reapplying the same preset after customizing its unit choices', async () => {
        await renderSettings();
        component.activeSection = 'units';
        component.onUnitPresetChange('kilometers');
        component.userSettingsFormGroup.get('paceUnitsToUse').setValue([PaceUnits.MinutesPerMile]);
        fixture.detectChanges();
        expect(component.selectedUnitPreset).toBeNull();
        const group = fixture.nativeElement.querySelector('mat-button-toggle-group[aria-label="Unit preset"]');
        expect(group.querySelector('[aria-checked="true"]')).toBeNull();
        expect(group.parentElement.textContent).toContain('Custom unit choices');
        const kilometers = Array.from(group.querySelectorAll('mat-button-toggle'))
            .find((toggle: HTMLElement) => toggle.textContent.trim() === 'Kilometers') as HTMLElement;
        hapticsServiceMock.selection.mockClear();
        kilometers.querySelector('button').click();
        fixture.detectChanges();
        expect(component.selectedUnitPreset).toBe('kilometers');
        expect(component.userSettingsFormGroup.get('paceUnitsToUse').value).toEqual([PaceUnits.MinutesPerKilometer]);
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
        expect(group.parentElement.textContent).not.toContain('Custom unit choices');
        component.onUnitPresetChange('kilometers');
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
    });

    it.each([
        { preset: 'kilometers' as const, distance: DistanceUnits.Kilometers, speed: SpeedUnits.KilometersPerHour,
            pace: PaceUnits.MinutesPerKilometer, swim: SwimPaceUnits.MinutesPer100Meter, vertical: VerticalSpeedUnits.MetersPerSecond,
            gap: GradeAdjustedPaceUnits.MinutesPerKilometer, gas: GradeAdjustedSpeedUnits.KilometersPerHour },
        { preset: 'miles' as const, distance: DistanceUnits.Miles, speed: SpeedUnits.MilesPerHour,
            pace: PaceUnits.MinutesPerMile, swim: SwimPaceUnits.MinutesPer100Yard, vertical: VerticalSpeedUnits.FeetPerSecond,
            gap: GradeAdjustedPaceUnits.MinutesPerMile, gas: GradeAdjustedSpeedUnits.MilesPerHour },
    ])('stages and saves $preset while preserving independent preferences', async expected => {
        await createSettings();
        const independent = { weightUnitsToUse: WeightUnits.Pounds, startOfTheWeek: 0, formatLocale: 'en-GB' };
        component.userSettingsFormGroup.patchValue(independent);
        component.onUnitPresetChange(expected.preset === 'miles' ? 'kilometers' : 'miles');
        component.onUnitPresetChange(expected.preset);
        expect(TestBed.inject(AppUserService).updateUserProperties).not.toHaveBeenCalled();
        component.activeSection = 'account';
        await component.onSubmit(new Event('submit'));
        expect(TestBed.inject(AppUserService).updateUserProperties).toHaveBeenCalledWith(
            component.user,
            { settings: {
                unitSettings: {
                    distanceUnits: expected.distance, speedUnits: [expected.speed], paceUnits: [expected.pace],
                    swimPaceUnits: [expected.swim], verticalSpeedUnits: [expected.vertical],
                    gradeAdjustedPaceUnits: [expected.gap], gradeAdjustedSpeedUnits: [expected.gas],
                    elevationUnits: expected.preset === 'miles' ? ElevationUnits.Feet : ElevationUnits.Meters,
                },
                appSettings: { unitSetupCompleted: true },
            } },
        );
        expect(component.userSettingsFormGroup.getRawValue()).toMatchObject(independent);
        expect(component.selectedUnitPreset).toBe(expected.preset);
        expect(component.userSettingsFormGroup.pristine).toBe(true);
    });

    it('keeps individual unit controls mounted behind Customize units', async () => {
        await renderSettings();
        component.activeSection = 'units';
        fixture.detectChanges();

        const presetGroup = fixture.nativeElement.querySelector('mat-button-toggle-group[aria-label="Unit preset"]');
        const unitsFieldList = fixture.nativeElement.querySelector('.settings-field-list--units');
        const formFields = fixture.nativeElement.querySelectorAll('mat-form-field');

        expect(presetGroup).toBeTruthy();
        expect(unitsFieldList).toBeTruthy();
        expect(presetGroup.hasAttribute('hideSingleSelectionIndicator')).toBe(true);
        expect(fixture.nativeElement.querySelector('mat-expansion-panel')).toBeFalsy();
        expect(fixture.nativeElement.textContent).toContain('Customize units');
        expect(fixture.nativeElement.querySelector('#settings-custom-units').hidden).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('Health and Training body weight');
        expect(fixture.nativeElement.textContent).toContain('first preference selects swim distance in meters or yards');
        expect(fixture.nativeElement.textContent).toContain('dive depth and rate units');
        expect(formFields.length).toBeGreaterThanOrEqual(5);
        expect(fixture.nativeElement.querySelector('.unit-simple-settings')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('.unit-advanced-settings')).toBeFalsy();
    });

    it('should save trimmed brandText for paid users', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        (component.user as any).stripeRole = 'basic';
        component.ngOnChanges();
        component.userSettingsFormGroup.get('brandText').setValue('  My Brand  ');

        component.userSettingsFormGroup.get('brandText').markAsDirty();
        await component.onSubmit(new Event('submit'));

        const payload = updateUserPropertiesSpy.mock.calls[0][1];
        expect(payload.brandText).toBe('My Brand');
    });

    it('should save null brandText when paid user submits only whitespace', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        (component.user as any).stripeRole = 'pro';
        component.ngOnChanges();
        component.userSettingsFormGroup.get('brandText').setValue('   ');

        component.userSettingsFormGroup.get('brandText').markAsDirty();
        await component.onSubmit(new Event('submit'));

        const payload = updateUserPropertiesSpy.mock.calls[0][1];
        expect(payload.brandText).toBeNull();
    });

    it('should not include brandText in payload for free users', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        (component.user as any).stripeRole = 'free';
        delete (component.user as any).gracePeriodUntil;
        component.ngOnChanges();
        component.userSettingsFormGroup.get('brandText').setValue('Should Not Save');

        component.userSettingsFormGroup.get('brandText').markAsDirty();
        component.userSettingsFormGroup.get('displayName').markAsDirty();
        await component.onSubmit(new Event('submit'));

        const payload = updateUserPropertiesSpy.mock.calls[0][1];
        expect(payload.brandText).toBeUndefined();
    });

    it('should save trimmed brandText during active grace period', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        (component.user as any).stripeRole = 'free';
        (component.user as any).gracePeriodUntil = Date.now() + 60_000;
        component.ngOnChanges();
        component.userSettingsFormGroup.get('brandText').setValue('  Grace Brand  ');

        component.userSettingsFormGroup.get('brandText').markAsDirty();
        await component.onSubmit(new Event('submit'));

        const payload = updateUserPropertiesSpy.mock.calls[0][1];
        expect(payload.brandText).toBe('Grace Brand');
    });

    it('should not include legacy showPoints in saved map settings', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        component.ngOnChanges();
        const arrows = component.userSettingsFormGroup.get('showMapArrows');
        arrows.setValue(false);
        arrows.markAsDirty();
        await component.onSubmit(new Event('submit'));

        const payload = updateUserPropertiesSpy.mock.calls[0][1];
        expect(payload.settings.mapSettings).toEqual({ showArrows: false });
    });

    it('does not rewrite dashboard-specific settings when saving general settings', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);
        const dashboardActionPrompts = {
            unitSetup: { state: 'dismissed', dismissedAt: 123 },
        };
        component.user = {
            ...(component.user as any),
            settings: {
                ...(component.user as any).settings,
                appSettings: {
                    ...(component.user as any).settings.appSettings,
                    dashboardActionPrompts,
                },
                dashboardSettings: {
                    ...(component.user as any).settings.dashboardSettings,
                    eventTableFilters: {
                        searchTerm: 'tempo',
                        dateRange: 1,
                        startDate: 1000,
                        endDate: 2000,
                        activityTypes: ['Running'],
                        includeMergedEvents: false,
                    },
                    sleepTrend: { range: '30d' },
                    autoTiles: {
                        sleepTrend: { state: 'added', addedAt: 456 },
                    },
                    tableSettings: {
                        eventsPerPage: 10,
                        selectedColumns: ['Name', 'Start Date'],
                        active: 'startDate',
                        direction: 'asc',
                    },
                },
            },
        } as any;

        component.ngOnChanges();
        component.userSettingsFormGroup.get('eventsPerPage').setValue(25);

        component.userSettingsFormGroup.get('eventsPerPage').markAsDirty();
        await component.onSubmit(new Event('submit'));

        const payload = updateUserPropertiesSpy.mock.calls[0][1];
        expect(payload).toEqual({ settings: { dashboardSettings: { tableSettings: { eventsPerPage: 25 } } } });
    });

    it('should reject brandText values longer than 60 chars after trim', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        (component.user as any).stripeRole = 'basic';
        component.ngOnChanges();
        component.userSettingsFormGroup.get('brandText').setValue('A'.repeat(61));

        expect(component.userSettingsFormGroup.get('brandText').hasError('maxTrimmedLength')).toBe(true);
        expect(component.userSettingsFormGroup.valid).toBe(false);

        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));
        expect(updateUserPropertiesSpy).not.toHaveBeenCalled();
    });

    it('should correctly save chart settings including visible metrics', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        const updateUserPropertiesSpy = vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        component.ngOnChanges();

        // Simulate changing visible metrics
        // Initial state from mockUser is ['altitude']
        // Select only these 3 metrics
        const newMetrics = ['Altitude', 'Heart Rate', 'Speed'];
        component.userSettingsFormGroup.get('dataTypesToUse').setValue(newMetrics);

        // Submit the form
        component.userSettingsFormGroup.get('dataTypesToUse').markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(updateUserPropertiesSpy).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'test-uid' }),
            expect.objectContaining({
                settings: expect.objectContaining({
                    chartSettings: expect.objectContaining({
                        dataTypeSettings: expect.objectContaining({
                            'Altitude': { enabled: true },
                            'Heart Rate': { enabled: true },
                            'Speed': { enabled: true },
                            // Verify a non-selected item is set to false
                            'Power': { enabled: false }
                        })
                    })
                })
            })
        );
    });

    it('should expose stamina metrics as selectable chart metrics', async () => {
        await createSettings();
        const advancedGroup = component.dataGroups.find((group) => group.name === 'Advanced Data');

        expect(advancedGroup?.data).toContain(DataStamina.type);
        expect(advancedGroup?.data).toContain(DataPotentialStamina.type);
    });

    it('should initialize removeAscentForActivitiesSummaries with mandatory exclusions merged with user settings', async () => {
        await createSettings();
        component.user.settings.summariesSettings = {
            removeAscentForEventTypes: ['Running']
        } as any;
        component.ngOnChanges();

        const formValue = component.userSettingsFormGroup.get('removeAscentForActivitiesSummaries').value;

        // Should contain 'Running' (from user)
        expect(formValue).toContain('Running');

        // Should contain mandatory exclusions (e.g., Alpine Skiing)
        ACTIVITIES_EXCLUDED_FROM_ASCENT.forEach(type => {
            expect(formValue).toContain(type);
        });

        // Should be unique
        expect(new Set(formValue).size).toBe(formValue.length);
    });
    it('should initialize removeDescentForActivitiesSummaries with mandatory exclusions merged with user settings', async () => {
        await createSettings();
        component.user.settings.summariesSettings = {
            removeDescentForEventTypes: ['Running']
        } as any;
        component.ngOnChanges();

        const formValue = component.userSettingsFormGroup.get('removeDescentForActivitiesSummaries').value;

        // Should contain 'Running' (from user)
        expect(formValue).toContain('Running');

        // Should contain mandatory exclusions
        ACTIVITIES_EXCLUDED_FROM_DESCENT.forEach(type => {
            expect(formValue).toContain(type);
        });

        // Should be unique
        expect(new Set(formValue).size).toBe(formValue.length);
    });

    it('stages searchable elevation exclusions without saving, preserves mandatory sports and hydrates silently', async () => {
        await renderSettings();
        component.user = { ...component.user, settings: { ...component.user.settings,
            summariesSettings: { removeAscentForEventTypes: [], removeDescentForEventTypes: [] },
        } };
        component.ngOnChanges();
        component.activeSection = 'dashboard'; fixture.detectChanges();
        const selectors = fixture.debugElement.queryAll(By.directive(ActivityTypesMultiSelectComponent))
            .map(element => element.componentInstance as ActivityTypesMultiSelectComponent);
        expect(selectors).toHaveLength(2);
        const [ascent, descent] = selectors;
        expect(ascent.lockedActivityTypes).toEqual(ACTIVITIES_EXCLUDED_FROM_ASCENT);
        expect(descent.lockedActivityTypes).toEqual(ACTIVITIES_EXCLUDED_FROM_DESCENT);
        expect(fixture.nativeElement.querySelector('input[aria-label="Exclude Ascent for Sport Types"]')).toBeTruthy();
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        expect(component.userSettingsFormGroup.pristine).toBe(true);
        ascent.selectSports([...ascent.selectedActivityTypes, ActivityTypes.Running]); fixture.detectChanges();
        expect(component.userSettingsFormGroup.get('removeAscentForActivitiesSummaries').value).toContain(ActivityTypes.Running);
        expect(component.userSettingsFormGroup.dirty).toBe(true);
        expect(fixture.nativeElement.querySelector('.settings-save-bar')).toBeTruthy();
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
        expect(TestBed.inject(AppUserService).updateUserProperties).not.toHaveBeenCalled();
        ascent.selectSports([]); fixture.detectChanges();
        expect(new Set(component.userSettingsFormGroup.get('removeAscentForActivitiesSummaries').value)).toEqual(new Set(ACTIVITIES_EXCLUDED_FROM_ASCENT));
        ascent.selectSports([]); component.changeElevationExclusions('ascent', []);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
        descent.selectSports([...descent.selectedActivityTypes, ActivityTypes.Running]); fixture.detectChanges();
        expect(component.userSettingsFormGroup.get('removeDescentForActivitiesSummaries').value).toContain(ActivityTypes.Running);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(3);
        const stagedDescent = [...component.userSettingsFormGroup.get('removeDescentForActivitiesSummaries').value];
        component.ngOnChanges(); fixture.detectChanges();
        expect(component.userSettingsFormGroup.dirty).toBe(true);
        expect(component.userSettingsFormGroup.get('removeDescentForActivitiesSummaries').value).toEqual(stagedDescent);
        expect(ascent.selectedActivityTypes).not.toContain(ActivityTypes.Running);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(3);
        expect(TestBed.inject(AppUserService).updateUserProperties).not.toHaveBeenCalled();
    });

    it('allows elevation edits during a save and blocks them during deletion', async () => {
        await renderSettings(); component.activeSection = 'dashboard'; fixture.detectChanges();
        const picker = fixture.debugElement.query(By.directive(ActivityTypesMultiSelectComponent)).componentInstance as ActivityTypesMultiSelectComponent;
        const initial = [...component.userSettingsFormGroup.get('removeAscentForActivitiesSummaries').value];
        component.isSaving = true; fixture.detectChanges(); expect(picker.disabled).toBe(false);
        picker.selectSports([...initial, ActivityTypes.Running]); component.changeElevationExclusions('ascent', [ActivityTypes.Running]);
        component.isSaving = false; component.isDeleting = true; fixture.detectChanges(); expect(picker.disabled).toBe(true);
        picker.selectSports([]); component.changeElevationExclusions('ascent', []);
        expect(component.userSettingsFormGroup.get('removeAscentForActivitiesSummaries').value).toEqual([...initial, ActivityTypes.Running]);
        expect(component.userSettingsFormGroup.dirty).toBe(true);
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
        expect(TestBed.inject(AppUserService).updateUserProperties).not.toHaveBeenCalled();
    });

    it('should make every Diving-group activity mandatory for both elevation exclusions', async () => {
        await createSettings();
        component.ngOnChanges();
        const ascentFormValue = component.userSettingsFormGroup.get('removeAscentForActivitiesSummaries').value;
        const descentFormValue = component.userSettingsFormGroup.get('removeDescentForActivitiesSummaries').value;

        [
            ActivityTypes.Diving,
            ActivityTypes.ScubaDiving,
            ActivityTypes.FreeDiving,
            ActivityTypes.Snorkeling,
            ActivityTypes.Mermaiding,
        ].forEach((activityType) => {
            expect(ascentFormValue).toContain(activityType);
            expect(descentFormValue).toContain(activityType);
            expect(component.isMandatoryExclusion(activityType)).toBe(true);
            expect(component.isMandatoryDescentExclusion(activityType)).toBe(true);
        });
    });

    it('keeps save actions visible and disabled when form is invalid', async () => {
        await renderSettings();
        component.ngOnChanges();
        component.userSettingsFormGroup.markAsDirty();
        component.userSettingsFormGroup.get('dataTypesToUse').setValue([]);
        fixture.detectChanges();

        const saveButton = fixture.nativeElement.querySelector('.settings-save-bar button') as HTMLButtonElement;
        expect(saveButton).toBeTruthy();
        expect(saveButton.disabled).toBe(true);
    });

    it('allows an empty display name', async () => {
        await createSettings();
        component.ngOnChanges();
        component.userSettingsFormGroup.get('displayName').setValue('');

        expect(component.userSettingsFormGroup.get('displayName').valid).toBe(true);
        expect(component.userSettingsFormGroup.valid).toBe(true);
    });

    it('should not open delete dialog when a deletion is already in progress', async () => {
        await createSettings();
        const dialog = TestBed.inject(MatDialog) as { open: ReturnType<typeof vi.fn> };
        component.isDeleting = true;

        component.deleteUser(new Event('click'));

        expect(dialog.open).not.toHaveBeenCalled();
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    });

    it('shows validation helper when required profile controls are invalid', async () => {
        await createSettings();
        component.ngOnChanges();
        component.userSettingsFormGroup.get('dataTypesToUse').setValue([]);
        expect(component.userSettingsFormGroup.invalid).toBe(true);
        expect(component.shouldShowValidationDebug).toBe(true);
        expect(component.invalidControlDiagnostics).toEqual(expect.arrayContaining([
            expect.objectContaining({
                control: 'dataTypesToUse'
            })
        ]));
    });

    it('logs invalid control diagnostics when submit is blocked by validation', async () => {
        await createSettings();
        const logger = TestBed.inject(LoggerService);
        const warnSpy = vi.spyOn(logger, 'warn');

        component.ngOnChanges();
        component.userSettingsFormGroup.get('dataTypesToUse').setValue([]);
        component.userSettingsFormGroup.get('dataTypesToUse').markAsTouched();

        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(warnSpy).toHaveBeenCalledWith(
            '[UserSettingsComponent] Save blocked by invalid form controls',
            expect.objectContaining({
                uid: 'test-uid',
                invalidControls: expect.arrayContaining([
                    expect.objectContaining({
                        control: 'dataTypesToUse'
                    })
                ])
            })
        );
    });

    it('preserves dirty chart edits when the same user input refreshes', async () => {
        await createSettings();
        component.ngOnChanges();
        component.userSettingsFormGroup.get('chartStrokeWidth').setValue(5);
        component.userSettingsFormGroup.get('chartStrokeWidth').markAsDirty();
        component.userSettingsFormGroup.markAsDirty();
        expect(component.userSettingsFormGroup.dirty).toBe(true);

        component.user = { ...(component.user as any), displayName: 'Remote Update' } as any;
        component.ngOnChanges();

        expect(component.userSettingsFormGroup.get('chartStrokeWidth').value).toBe(5);
        expect(component.userSettingsFormGroup.dirty).toBe(true);
    });

    it('marks the form pristine after successful save', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        vi.spyOn(userService, 'updateUserProperties').mockResolvedValue(true as any);

        component.ngOnChanges();
        component.userSettingsFormGroup.get('chartStrokeWidth').setValue(7);
        component.userSettingsFormGroup.get('chartStrokeWidth').markAsDirty();
        component.userSettingsFormGroup.markAsDirty();
        expect(component.userSettingsFormGroup.dirty).toBe(true);

        component.userSettingsFormGroup.markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(component.userSettingsFormGroup.pristine).toBe(true);
        expect(hapticsServiceMock.success).toHaveBeenCalledOnce();
    });

    it('uses an error haptic when a settings save fails', async () => {
        await createSettings();
        const userService = TestBed.inject(AppUserService);
        vi.spyOn(userService, 'updateUserProperties').mockRejectedValueOnce(new Error('offline'));

        component.ngOnChanges();
        component.userSettingsFormGroup.get('chartStrokeWidth').setValue(7);
        component.userSettingsFormGroup.get('chartStrokeWidth').markAsDirty();

        component.userSettingsFormGroup.get('chartStrokeWidth').markAsDirty();
        await component.onSubmit(new Event('submit'));

        expect(hapticsServiceMock.error).toHaveBeenCalledOnce();
    });

    it('normalizes malformed legacy settings so required chart/unit controls stay valid', async () => {
        await createSettings();
        component.user = {
            ...(component.user as any),
            settings: {
                ...(component.user as any).settings,
                chartSettings: {
                    ...(component.user as any).settings.chartSettings,
                    dataTypeSettings: {
                        Altitude: { enabled: false },
                        Speed: { enabled: false }
                    }
                },
                unitSettings: {
                    ...(component.user as any).settings.unitSettings,
                    speedUnits: [],
                    paceUnits: [],
                    swimPaceUnits: [],
                    verticalSpeedUnits: [],
                    distanceUnits: 'not-real'
                },
                dashboardSettings: {
                    ...(component.user as any).settings.dashboardSettings,
                    tableSettings: {}
                }
            }
        } as any;

        component.ngOnChanges();

        expect(component.userSettingsFormGroup.get('dataTypesToUse').value.length).toBeGreaterThan(0);
        expect(component.userSettingsFormGroup.get('speedUnitsToUse').value.length).toBeGreaterThan(0);
        expect(component.userSettingsFormGroup.get('paceUnitsToUse').value.length).toBeGreaterThan(0);
        expect(component.userSettingsFormGroup.get('swimPaceUnitsToUse').value.length).toBeGreaterThan(0);
        expect(component.userSettingsFormGroup.get('verticalSpeedUnitsToUse').value.length).toBeGreaterThan(0);
        expect(component.userSettingsFormGroup.get('distanceUnitsToUse').value).toBe(DistanceUnits.Kilometers);
        expect(component.userSettingsFormGroup.get('eventsPerPage').value).toBe(10);
    });

    it('exposes invalid control diagnostics with labels', async () => {
        await createSettings();
        component.ngOnChanges();
        component.userSettingsFormGroup.get('dataTypesToUse').setValue([]);
        component.userSettingsFormGroup.get('dataTypesToUse').markAsTouched();

        const diagnostics = component.invalidControlDiagnostics;
        const dataTypeDiagnostic = diagnostics.find(entry => entry.control === 'dataTypesToUse');

        expect(dataTypeDiagnostic).toBeTruthy();
        expect(dataTypeDiagnostic?.label).toBe('Default chart metrics');
        expect(dataTypeDiagnostic?.errors).toContain('required');
    });
});
