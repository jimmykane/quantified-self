import { TestBed } from '@angular/core/testing';
import { AppRemoteConfigService } from './app.remote-config.service';
import { AppWindowService } from './app.window.service';
import { AppUserService } from './app.user.service';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { APP_STORAGE } from './storage/app.storage.token';
import { PLATFORM_ID } from '@angular/core';
import { RemoteConfig } from 'app/firebase/remote-config';
import { fetchAndActivate, getString } from 'firebase/remote-config';

const runtime = vi.hoisted(() => ({ androidBeta: false }));

vi.mock('app/firebase/android-beta', () => ({
    get isAndroidBeta() { return runtime.androidBeta; },
}));

// Mock the environment
vi.mock('../../environments/environment', () => ({
    environment: {
        production: false,
        firebase: { projectId: 'test-project' },
        beta: false,
        localhost: true
    }
}));

// Mock firebase/remote-config (not app/firebase/remote-config)
vi.mock('firebase/remote-config', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        fetchAndActivate: vi.fn(),
        getString: vi.fn()
    };
});

describe('AppRemoteConfigService', () => {
    let service: AppRemoteConfigService;
    let mockWindowService: any;
    let mockUserService: any;
    let mockWindow: any;
    let mockRemoteConfig: any;
    let mockStorage: any;

    beforeEach(async () => {
        runtime.androidBeta = false;
        mockWindow = {
            location: { search: '' }
        };

        mockWindowService = {
            windowRef: mockWindow
        };

        mockUserService = {
            isAdmin: vi.fn().mockResolvedValue(false)
        };

        mockRemoteConfig = {
            settings: {}
        };

        mockStorage = {
            getItem: vi.fn().mockReturnValue(null),
            setItem: vi.fn(),
            removeItem: vi.fn(),
            clear: vi.fn(),
            key: vi.fn(),
            length: 0
        };

        // Reset mocks
        vi.clearAllMocks();
        vi.mocked(fetchAndActivate).mockResolvedValue(true);

        // Default: maintenance is off
        vi.mocked(getString).mockReturnValue('');

        TestBed.configureTestingModule({
            providers: [
                AppRemoteConfigService,
                { provide: AppWindowService, useValue: mockWindowService },
                { provide: AppUserService, useValue: mockUserService },
                { provide: APP_STORAGE, useValue: mockStorage },
                { provide: PLATFORM_ID, useValue: 'browser' },
                { provide: RemoteConfig, useValue: mockRemoteConfig }
            ]
        });

        service = TestBed.inject(AppRemoteConfigService);

        // Wait for initialization to complete
        await new Promise(resolve => setTimeout(resolve, 50));
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('defaults the separate history-import notification switch off', () => {
        expect(service.webPushActivitySyncEnabled()).toBe(false);
        expect(getString).toHaveBeenCalledWith(mockRemoteConfig, 'web_push_activity_sync_enabled');
        expect(service.webPushHistoryEnabled()).toBe(false);
        expect(service.webPushDeliveryEnabled()).toBe(false);
        expect(getString).toHaveBeenCalledWith(mockRemoteConfig, 'web_push_activity_delivery_enabled');
        expect(getString).toHaveBeenCalledWith(mockRemoteConfig, 'web_push_history_import_enabled');
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    it('should fetch config via Firebase SDK', () => {
        expect(fetchAndActivate).toHaveBeenCalled();
    });

    it('applies the maintenance configuration on Android while leaving web push off', async () => {
        runtime.androidBeta = true;
        vi.mocked(getString).mockReturnValue('true');
        const androidConfig = TestBed.runInInjectionContext(() => new AppRemoteConfigService());

        await vi.waitFor(() => expect(androidConfig.configLoaded()).toBe(true));
        expect(androidConfig.maintenanceMode()).toBe(true);
        expect(androidConfig.webPushEnabled()).toBe(false);
        expect(androidConfig.androidPushEnabled()).toBe(true);
        expect(androidConfig.androidActivitySyncEnabled()).toBe(true);
        expect(service.androidActivitySyncEnabled()).toBe(false);
        expect(androidConfig.webPushActivitySyncEnabled()).toBe(false);
        expect(androidConfig.webPushHistoryEnabled()).toBe(false);
        expect(androidConfig.webPushDeliveryEnabled()).toBe(false);
        expect(androidConfig.webPushPublicKey()).toBe('');
    });

    it('should expose isLoading signal', () => {
        expect(service.isLoading).toBeDefined();
    });

    it('should expose maintenanceMode signal', () => {
        expect(service.maintenanceMode).toBeDefined();
    });

    it('should expose maintenanceMessage signal', () => {
        expect(service.maintenanceMessage).toBeDefined();
    });

    describe('maintenanceMode signal', () => {
        it('should return false when maintenance is disabled', async () => {
            // getString returns '' for both enabled and message
            vi.mocked(getString).mockReturnValue('');

            TestBed.resetTestingModule();
            TestBed.configureTestingModule({
                providers: [
                    AppRemoteConfigService,
                    { provide: AppWindowService, useValue: mockWindowService },
                    { provide: AppUserService, useValue: mockUserService },
                    { provide: APP_STORAGE, useValue: mockStorage },
                    { provide: PLATFORM_ID, useValue: 'browser' },
                    { provide: RemoteConfig, useValue: mockRemoteConfig }
                ]
            });
            service = TestBed.inject(AppRemoteConfigService);
            await new Promise(resolve => setTimeout(resolve, 50));

            expect(service.maintenanceMode()).toBe(false);
        });

        it('should return true when maintenance is enabled for current env', async () => {
            // Mock getString to return 'true' for dev_enabled (localhost = dev)
            vi.mocked(getString).mockImplementation((_rc, key) => {
                if (key === 'dev_enabled') return 'true';

                if (key === 'dev_message') return 'Dev Maintenance';

                return '';
            });

            TestBed.resetTestingModule();
            TestBed.configureTestingModule({
                providers: [
                    AppRemoteConfigService,
                    { provide: AppWindowService, useValue: mockWindowService },
                    { provide: AppUserService, useValue: mockUserService },
                    { provide: APP_STORAGE, useValue: mockStorage },
                    { provide: PLATFORM_ID, useValue: 'browser' },
                    { provide: RemoteConfig, useValue: mockRemoteConfig }
                ]
            });
            service = TestBed.inject(AppRemoteConfigService);
            await new Promise(resolve => setTimeout(resolve, 50));

            expect(service.maintenanceMode()).toBe(true);
            expect(service.maintenanceMessage()).toBe('Dev Maintenance');
        });

        it('should return false for admin users even when maintenance is enabled', async () => {
            mockUserService.isAdmin.mockResolvedValue(true);
            vi.mocked(getString).mockImplementation((_rc, key) => {
                if (key === 'dev_enabled') return 'true';

                if (key === 'dev_message') return 'Maintenance';

                return '';
            });

            TestBed.resetTestingModule();
            TestBed.configureTestingModule({
                providers: [
                    AppRemoteConfigService,
                    { provide: AppWindowService, useValue: mockWindowService },
                    { provide: AppUserService, useValue: mockUserService },
                    { provide: APP_STORAGE, useValue: mockStorage },
                    { provide: PLATFORM_ID, useValue: 'browser' },
                    { provide: RemoteConfig, useValue: mockRemoteConfig }
                ]
            });
            service = TestBed.inject(AppRemoteConfigService);
            await new Promise(resolve => setTimeout(resolve, 50));

            expect(service.maintenanceMode()).toBe(false);
        });

        it('should use cached/default values and finish loading when fetch fails', async () => {
            vi.mocked(fetchAndActivate).mockRejectedValue(new Error('SDK error'));
            vi.mocked(getString).mockImplementation((_rc, key) => {
                if (key === 'dev_enabled') return 'true';

                if (key === 'dev_message') return 'Cached maintenance';

                return '';
            });

            TestBed.resetTestingModule();
            TestBed.configureTestingModule({
                providers: [
                    AppRemoteConfigService,
                    { provide: AppWindowService, useValue: mockWindowService },
                    { provide: AppUserService, useValue: mockUserService },
                    { provide: APP_STORAGE, useValue: mockStorage },
                    { provide: PLATFORM_ID, useValue: 'browser' },
                    { provide: RemoteConfig, useValue: mockRemoteConfig }
                ]
            });
            service = TestBed.inject(AppRemoteConfigService);
            await new Promise(resolve => setTimeout(resolve, 50));

            expect(service.configLoaded()).toBe(true);
            expect(service.isLoading()).toBe(false);
            expect(service.maintenanceMode()).toBe(true);
            expect(service.maintenanceMessage()).toBe('Cached maintenance');
        });

        it.each(['allowed', 'blocked'])('honors the maintenance query parameter with %s storage writes', async writes => {
            mockWindow.location.search = '?bypass_maintenance=true';

            if (writes === 'blocked') {
                mockStorage.setItem.mockImplementation(() => { throw new DOMException('Denied', 'SecurityError'); });
            }

            vi.mocked(getString).mockImplementation((_rc, key) => {
                if (key === 'dev_enabled') return 'true';

                if (key === 'dev_message') return 'Maintenance';

                return '';
            });

            TestBed.resetTestingModule();
            TestBed.configureTestingModule({
                providers: [
                    AppRemoteConfigService,
                    { provide: AppWindowService, useValue: mockWindowService },
                    { provide: AppUserService, useValue: mockUserService },
                    { provide: APP_STORAGE, useValue: mockStorage },
                    { provide: PLATFORM_ID, useValue: 'browser' },
                    { provide: RemoteConfig, useValue: mockRemoteConfig }
                ]
            });
            service = TestBed.inject(AppRemoteConfigService);
            await new Promise(resolve => setTimeout(resolve, 50));

            expect(service.maintenanceMode()).toBe(false);
            expect(mockStorage.setItem).toHaveBeenCalledWith('bypass_maintenance', 'true');
        });

        it('should bypass maintenance mode with localStorage flag', async () => {
            mockStorage.getItem.mockReturnValue('true');
            vi.mocked(getString).mockImplementation((_rc, key) => {
                if (key === 'dev_enabled') return 'true';

                if (key === 'dev_message') return 'Maintenance';

                return '';
            });

            TestBed.resetTestingModule();
            TestBed.configureTestingModule({
                providers: [
                    AppRemoteConfigService,
                    { provide: AppWindowService, useValue: mockWindowService },
                    { provide: AppUserService, useValue: mockUserService },
                    { provide: APP_STORAGE, useValue: mockStorage },
                    { provide: PLATFORM_ID, useValue: 'browser' },
                    { provide: RemoteConfig, useValue: mockRemoteConfig }
                ]
            });
            service = TestBed.inject(AppRemoteConfigService);
            await new Promise(resolve => setTimeout(resolve, 50));

            expect(service.maintenanceMode()).toBe(false);
        });
    });
});
