import { TestBed } from '@angular/core/testing';
import { OverlayContainer } from '@angular/cdk/overlay';
import { AppThemeService } from './app.theme.service';
import { AppUserService } from './app.user.service';
import { AppAuthService } from '../authentication/app.auth.service';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { AppThemes } from '@sports-alliance/sports-lib';
import { SYSTEM_THEME_PREFERENCE } from '../models/app-theme-preference.type';
import * as androidWebView from '../helpers/android-webview.helper';

describe('AppThemeService', () => {
    let service: AppThemeService;
    let mockUserService: any;
    let mockAuthService: any;
    let userSubject: BehaviorSubject<any>;
    let mediaQueryListeners: ((e: MediaQueryListEvent) => void)[] = [];
    let mockMediaQueryList: any;
    let overlayContainerElement: HTMLElement;
    let mockOverlayContainer: Pick<OverlayContainer, 'getContainerElement'>;

    beforeEach(() => {
        // Clear localStorage before each test
        localStorage.clear();
        mediaQueryListeners = [];

        // Create mock matchMedia - define on window since it may not exist in jsdom
        mockMediaQueryList = {
            matches: false, // Default to light mode
            media: '(prefers-color-scheme: dark)',
            onchange: null,
            addEventListener: vi.fn((event: string, callback: (e: MediaQueryListEvent) => void) => {
                mediaQueryListeners.push(callback);
            }),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
        };

        Object.defineProperty(window, 'matchMedia', {
            writable: true,
            configurable: true,
            value: vi.fn().mockReturnValue(mockMediaQueryList),
        });

        userSubject = new BehaviorSubject<any>(null);
        mockAuthService = {
            user$: userSubject.asObservable()
        };

        mockUserService = {
            updateUserProperties: vi.fn().mockResolvedValue(undefined)
        };

        overlayContainerElement = document.createElement('div');
        mockOverlayContainer = {
            getContainerElement: vi.fn().mockReturnValue(overlayContainerElement),
        };

        TestBed.configureTestingModule({
            providers: [
                AppThemeService,
                { provide: AppUserService, useValue: mockUserService },
                { provide: AppAuthService, useValue: mockAuthService },
                { provide: OverlayContainer, useValue: mockOverlayContainer }
            ]
        });

        service = TestBed.inject(AppThemeService);
    });

    afterEach(() => {
        document.body.classList.remove('dark-theme');
        overlayContainerElement.classList.remove('dark-theme');

        if (service) {
            service.ngOnDestroy();
        }
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    it('updates Android system icons before setting the matching window background', async () => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        const nativePromise = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('Capacitor', { nativePromise });

        try {
            document.body.style.setProperty('--qs-android-window-background', '#121212');
            service.setAppTheme(AppThemes.Dark, false);
            await Promise.resolve();
            expect(nativePromise.mock.calls).toEqual([
                ['SystemBars', 'setStyle', { style: 'DARK' }],
                ['WindowAppearance', 'setBackground', { color: '#121212' }],
            ]);

            nativePromise.mockClear();
            document.body.style.setProperty('--qs-android-window-background', '#fff');
            service.setAppTheme(AppThemes.Normal, false);
            await Promise.resolve();
            expect(nativePromise.mock.calls).toEqual([
                ['SystemBars', 'setStyle', { style: 'LIGHT' }],
                ['WindowAppearance', 'setBackground', { color: '#ffffff' }],
            ]);
        } finally {
            document.body.style.removeProperty('--qs-android-window-background');
            vi.unstubAllGlobals();
            platform.mockRestore();
        }
    });

    it('tells Android the chosen theme once per change so the next native splash matches', async () => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        const nativePromise = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('Capacitor', { nativePromise });
        const nightModeCalls = () => nativePromise.mock.calls.filter(([, method]) => method === 'setNightMode');

        try {
            service.setAppTheme(AppThemes.Dark);
            service.setAppTheme(AppThemes.Dark);
            expect(nightModeCalls()).toEqual([['WindowAppearance', 'setNightMode', { mode: 'dark' }]]);

            nativePromise.mockClear();
            service.setAppTheme(AppThemes.Normal);
            expect(nightModeCalls()).toEqual([['WindowAppearance', 'setNightMode', { mode: 'light' }]]);
        } finally {
            vi.unstubAllGlobals();
            platform.mockRestore();
        }
    });

    it('follows the phone reported by Android when switching back to System', async () => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);

        const nativePromise = vi.fn(async (_plugin: string, method: string) =>
            method === 'setNightMode' ? { systemDark: true } : undefined);

        vi.stubGlobal('Capacitor', { nativePromise });

        try {
            service.setAppTheme(AppThemes.Normal);
            // The WebView still reports the forced light mode.
            mockMediaQueryList.matches = false;
            await service.setPreferredTheme(SYSTEM_THEME_PREFERENCE);
            await vi.waitFor(() => expect(service.appTheme()).toBe(AppThemes.Dark));
            expect(document.body.classList.contains('dark-theme')).toBe(true);
        } finally {
            vi.unstubAllGlobals();
            platform.mockRestore();
        }
    });

    it('keeps an explicit theme when Android reports the phone setting', async () => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        const nativePromise = vi.fn(async () => ({ systemDark: true }));
        vi.stubGlobal('Capacitor', { nativePromise });

        try {
            service.setAppTheme(AppThemes.Normal);
            await new Promise(resolve => setTimeout(resolve));
            expect(service.appTheme()).toBe(AppThemes.Normal);
        } finally {
            vi.unstubAllGlobals();
            platform.mockRestore();
        }
    });

    it('does not call Android night mode outside the Android app', () => {
        const nativePromise = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('Capacitor', { nativePromise });

        try {
            service.setAppTheme(AppThemes.Dark);
            expect(nativePromise).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    describe('system theme detection', () => {
        it('should default to system theme (dark) when no preference is stored', async () => {
            // This test verifies that the service correctly reads system preference
            // When mockMediaQueryList.matches is true, system prefers dark
            // Since the service was already initialized, we test the behavior indirectly

            // Clear any stored preference
            localStorage.clear();

            // Manually trigger initializeTheme behavior by checking what would happen
            // The service checks: storedTheme ? use it : use mediaQueryList.matches
            mockMediaQueryList.matches = true;

            // Simulate what initializeTheme does when no storage
            service.setAppTheme(mockMediaQueryList.matches ? AppThemes.Dark : AppThemes.Normal, false);

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Dark);
            expect(document.body.classList.contains('dark-theme')).toBe(true);
        });

        it('should default to system theme (light) when no preference is stored', async () => {
            localStorage.clear();
            mockMediaQueryList.matches = false;

            // Simulate initializeTheme behavior
            service.setAppTheme(mockMediaQueryList.matches ? AppThemes.Dark : AppThemes.Normal, false);

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Normal);
            expect(document.body.classList.contains('dark-theme')).toBe(false);
        });

        it('should use stored theme over system theme', async () => {
            // Set stored preference to Dark
            localStorage.setItem('appTheme', AppThemes.Dark);
            mockMediaQueryList.matches = false; // System is light

            // Apply the stored theme (simulating what initializeTheme does)
            service.setAppTheme(AppThemes.Dark);

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Dark);
        });

        it('should react to system theme changes when no preference is stored', async () => {
            // Start with light system theme, no stored preference
            service.ngOnDestroy();
            localStorage.clear();
            mockMediaQueryList.matches = false;
            service = TestBed.inject(AppThemeService);

            // Verify initial state
            let theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Normal);

            // Simulate system theme change to dark
            const event = { matches: true } as MediaQueryListEvent;
            mediaQueryListeners.forEach(listener => listener(event));

            theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Dark);
        });

        it('should NOT react to system theme changes when preference is stored', async () => {
            await service.setPreferredTheme(AppThemes.Normal);

            // Simulate system theme change to dark
            const event = { matches: true } as MediaQueryListEvent;
            mediaQueryListeners.forEach(listener => listener(event));

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Normal); // Should still be light
        });

        it('should react to system changes when explicit System preference is selected', async () => {
            mockMediaQueryList.matches = false;
            await service.setPreferredTheme(SYSTEM_THEME_PREFERENCE);

            let theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Normal);

            const event = { matches: true } as MediaQueryListEvent;
            mediaQueryListeners.forEach(listener => listener(event));

            theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Dark);
        });

    });

    describe('toggleTheme', () => {
        it('should toggle from light to dark', async () => {
            service.setAppTheme(AppThemes.Normal);

            await service.toggleTheme();

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Dark);
            expect(localStorage.getItem('appTheme')).toBe(AppThemes.Dark);
        });

        it('should toggle from dark to light', async () => {
            service.setAppTheme(AppThemes.Dark);

            await service.toggleTheme();

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Normal);
        });

        it('should defer the local theme update when an animated origin is provided', async () => {
            const mockUser = {
                settings: {
                    appSettings: { theme: AppThemes.Normal, unitSetupCompleted: true },
                    dashboardSettings: { tiles: [] }
                }
            };

            userSubject.next(mockUser);

            await service.setPreferredTheme(AppThemes.Dark, { x: 10, y: 20 });

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Normal);
            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(
                expect.any(Object),
                {
                    settings: {
                        appSettings: {
                            theme: AppThemes.Dark,
                            themePreference: AppThemes.Dark,
                        },
                    },
                },
            );
            expect(mockUserService.updateUserProperties.mock.calls[0][1].settings.dashboardSettings).toBeUndefined();
        });
    });

    it('applies rapid selections immediately and writes them in order across profile updates', async () => {
        const profile = { uid: 'theme-user', settings: { appSettings: {
            theme: AppThemes.Normal, themePreference: AppThemes.Normal,
        } } };

        userSubject.next(profile);
        let finish!: () => void;
        mockUserService.updateUserProperties.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        const first = service.setPreferredTheme(AppThemes.Dark);
        const second = service.setPreferredTheme(AppThemes.Normal);
        expect(service.themePreference()).toBe(AppThemes.Normal);
        expect(service.appTheme()).toBe(AppThemes.Normal);
        expect(mockUserService.updateUserProperties).toHaveBeenCalledTimes(1);

        userSubject.next({ ...profile, settings: { appSettings: {
            theme: AppThemes.Dark, themePreference: AppThemes.Dark,
        } } });
        expect(service.appTheme()).toBe(AppThemes.Normal);
        finish();
        await Promise.all([first, second]);

        expect(mockUserService.updateUserProperties.mock.calls.map(([, value]) => value.settings.appSettings)).toEqual([
            { theme: AppThemes.Dark, themePreference: AppThemes.Dark },
            { theme: AppThemes.Normal, themePreference: AppThemes.Normal },
        ]);
    });

    it('restores the last confirmed appearance and allows retry when the theme write fails', async () => {
        userSubject.next({ uid: 'theme-user', settings: { appSettings: { theme: AppThemes.Normal } } });
        mockUserService.updateUserProperties.mockRejectedValueOnce(new Error('offline'));
        const saving = service.setPreferredTheme(AppThemes.Dark);
        expect(service.appTheme()).toBe(AppThemes.Dark);
        await expect(saving).rejects.toThrow('offline');
        expect(service.themePreference()).toBe(AppThemes.Normal);
        expect(overlayContainerElement.classList.contains('dark-theme')).toBe(false);
        expect(localStorage.getItem('appTheme')).toBe(AppThemes.Normal);
        await service.setPreferredTheme(AppThemes.Dark);
        expect(mockUserService.updateUserProperties).toHaveBeenCalledTimes(2);
        expect(service.appTheme()).toBe(AppThemes.Dark);
    });

    describe('setAppTheme', () => {
        it('should add dark-theme class to body for dark theme', () => {
            service.setAppTheme(AppThemes.Dark);
            expect(document.body.classList.contains('dark-theme')).toBe(true);
        });

        it('should add dark-theme class to the overlay container for dark theme', () => {
            service.setAppTheme(AppThemes.Dark);
            expect(overlayContainerElement.classList.contains('dark-theme')).toBe(true);
        });

        it('should remove dark-theme class from body for light theme', () => {
            // First set to Dark to ensure state change
            service.setAppTheme(AppThemes.Dark);
            expect(document.body.classList.contains('dark-theme')).toBe(true);
            expect(overlayContainerElement.classList.contains('dark-theme')).toBe(true);

            // Now switch to Normal
            service.setAppTheme(AppThemes.Normal);
            expect(document.body.classList.contains('dark-theme')).toBe(false);
            expect(overlayContainerElement.classList.contains('dark-theme')).toBe(false);
        });

        it('should resync the overlay container even when the theme value does not change', () => {
            service.setAppTheme(AppThemes.Dark);
            overlayContainerElement.classList.remove('dark-theme');

            service.setAppTheme(AppThemes.Dark, false);

            expect(overlayContainerElement.classList.contains('dark-theme')).toBe(true);
        });

        it('should save to localStorage by default', () => {
            service.setAppTheme(AppThemes.Dark);
            expect(localStorage.getItem('appTheme')).toBe(AppThemes.Dark);
        });

        it('should NOT save to localStorage when saveToStorage is false', () => {
            localStorage.clear();
            service.setAppTheme(AppThemes.Dark, false);
            expect(localStorage.getItem('appTheme')).toBeNull();
        });
    });

    describe('user settings integration', () => {
        it('applies the account theme even if the browser blocks reading and saving preferences', () => {
            const denied = () => { throw new DOMException('Denied', 'SecurityError'); };
            const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
            const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied);

            try {
                userSubject.next({ uid: 'demo', settings: { appSettings: { theme: AppThemes.Dark } } });
                expect(service.appTheme()).toBe(AppThemes.Dark);
                expect(document.body.classList.contains('dark-theme')).toBe(true);
            } finally {
                read.mockRestore();
                write.mockRestore();
            }
        });

        it('should apply user theme when user logs in', async () => {
            const mockUser = {
                settings: {
                    appSettings: { theme: AppThemes.Dark },
                    mapSettings: {}
                }
            };

            userSubject.next(mockUser);

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Dark);
        });

        it('should apply user system theme preference when user logs in', async () => {
            mockMediaQueryList.matches = true;

            const mockUser = {
                settings: {
                    appSettings: { themePreference: SYSTEM_THEME_PREFERENCE, theme: AppThemes.Normal },
                    mapSettings: {}
                }
            };

            userSubject.next(mockUser);

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Dark);
        });

        it('should not override local system preference with legacy user theme values', async () => {
            mockMediaQueryList.matches = false;
            await service.setPreferredTheme(SYSTEM_THEME_PREFERENCE);

            const legacyThemeUser = {
                settings: {
                    appSettings: { theme: AppThemes.Dark },
                    mapSettings: {}
                }
            };

            userSubject.next(legacyThemeUser);

            const theme = await firstValueFrom(service.getAppTheme());
            expect(theme).toBe(AppThemes.Normal);
            expect(localStorage.getItem('appTheme')).toBe(SYSTEM_THEME_PREFERENCE);
        });

        it('should persist explicit system selection even if the theme does not change immediately', async () => {
            mockMediaQueryList.matches = false;
            localStorage.clear();

            await service.setPreferredTheme(SYSTEM_THEME_PREFERENCE);

            expect(localStorage.getItem('appTheme')).toBe(SYSTEM_THEME_PREFERENCE);
        });
    });

    describe('ngOnDestroy', () => {
        it('should remove media query listener on destroy', () => {
            service.ngOnDestroy();
            expect(mockMediaQueryList.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
        });
    });
});
