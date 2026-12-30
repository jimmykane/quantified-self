import { TestBed } from '@angular/core/testing';
import { AppAnalyticsService } from './app.analytics.service';
import { Analytics } from 'app/firebase/analytics';
import { logEvent, setAnalyticsCollectionEnabled } from 'firebase/analytics';
import { AppAuthService } from '../authentication/app.auth.service';
import { BehaviorSubject } from 'rxjs';
import { User } from '@sports-alliance/sports-lib';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { LoggerService } from './logger.service';
import { APP_STORAGE } from './storage/app.storage.token';

// Mock firebase/analytics (not app/firebase/analytics)
vi.mock('firebase/analytics', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        logEvent: vi.fn(),
        setAnalyticsCollectionEnabled: vi.fn()
    };
});

// Mock environment
vi.mock('../../environments/environment', () => ({
    environment: {
        forceAnalyticsCollection: false
    }
}));

import { environment } from '../../environments/environment';

describe('AppAnalyticsService', () => {
    let service: AppAnalyticsService;
    let mockAuthService: any;
    let userSubject: BehaviorSubject<User | null>;
    let mockLogger: any;
    let mockStorage: Storage;
    let storageValues: Map<string, string>;

    beforeEach(() => {
        vi.clearAllMocks();
        userSubject = new BehaviorSubject<User | null>(null);
        mockAuthService = {
            user$: userSubject.asObservable()
        };
        mockLogger = {
            warn: vi.fn(),
            error: vi.fn(),
            log: vi.fn()
        };
        storageValues = new Map<string, string>();
        mockStorage = {
            get length() {
                return storageValues.size;
            },
            clear: vi.fn(() => storageValues.clear()),
            getItem: vi.fn((key: string) => storageValues.get(key) ?? null),
            key: vi.fn(() => null),
            removeItem: vi.fn((key: string) => storageValues.delete(key)),
            setItem: vi.fn((key: string, value: string) => storageValues.set(key, value)),
        };

        TestBed.configureTestingModule({
            providers: [
                AppAnalyticsService,
                { provide: Analytics, useValue: {} },
                { provide: AppAuthService, useValue: mockAuthService },
                { provide: LoggerService, useValue: mockLogger },
                { provide: APP_STORAGE, useValue: mockStorage },
            ]
        });
        service = TestBed.inject(AppAnalyticsService);
    });

    afterEach(() => {
        userSubject.complete();
        (environment as any).forceAnalyticsCollection = false;
    });

    it('uses the existing collection gate and sends only the comparison sample stage', () => {
        service.logToolCompareSample('open');
        expect(logEvent).not.toHaveBeenCalled();
        environment.forceAnalyticsCollection = true;
        userSubject.next(null);
        service.logToolCompareSample('open');
        service.logToolCompareSample('rendered');
        expect(logEvent).toHaveBeenNthCalledWith(1, {}, 'tool_compare_sample', { stage: 'open' });
        expect(logEvent).toHaveBeenNthCalledWith(2, {}, 'tool_compare_sample', { stage: 'rendered' });
    });

    it('records guide interactions only for the current consenting user', () => {
        mockAuthService.currentUser = { uid: 'owner' };
        expect(service.logMcpGuideAction('mcp_guide_setup_clicked')).toBe(false);
        userSubject.next({ uid: 'owner', acceptedTrackingPolicy: true } as User);
        expect(service.logMcpGuideAction('mcp_guide_setup_clicked')).toBe(true);
        expect(service.logMcpGuideAction('mcp_question_copied', 'cycling')).toBe(true);
        expect(logEvent).toHaveBeenLastCalledWith({}, 'mcp_question_copied', { question_id: 'cycling' });
        mockAuthService.currentUser = { uid: 'other' };
        expect(service.logMcpGuideAction('mcp_question_copied', 'race')).toBe(false);
        expect(logEvent).toHaveBeenCalledTimes(2);
    });

    it('measures Analyze milestones only for the consenting owner, without new identifiers', () => {
        mockAuthService.currentUser = { uid: 'owner' };
        userSubject.next(Object.assign(new User('owner'), { acceptedTrackingPolicy: false }));
        expect(service.logAnalyzeSetup('owner', 'onboarding_offer_viewed')).toBe(false);
        userSubject.next(Object.assign(new User('owner'), { acceptedTrackingPolicy: true }));
        expect(service.logAnalyzeSetup('owner', 'onboarding_analyze_plan_first')).toBe(true);
        expect(service.logAnalyzeSetup('other', 'first_workout_available')).toBe(false);
        mockAuthService.currentUser = { uid: 'other' };
        expect(service.logAnalyzeSetup('owner', 'first_workout_available')).toBe(false);
        expect(logEvent).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(vi.mocked(logEvent).mock.calls[0].slice(1))).not.toContain('owner');
    });

    it('requires saved consent and a matching live identity for owned result views', () => {
        mockAuthService.currentUser = { uid: 'owner' };
        userSubject.next({ uid: 'owner', acceptedTrackingPolicy: true } as User);
        expect(service.logOwnedResultView('owner', 'recorded_workout_opened')).toBe(true);
        expect(service.logOwnedResultView('other', 'comparison_result_opened')).toBe(false);
        mockAuthService.currentUser = { uid: 'other' };
        expect(service.logOwnedResultView('owner', 'comparison_result_opened')).toBe(false);
        userSubject.next({ uid: 'other', acceptedTrackingPolicy: false } as User);
        expect(service.logOwnedResultView('other', 'comparison_result_opened')).toBe(false);
        expect(logEvent).toHaveBeenCalledTimes(1);
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    it('should NOT log event if user has not consented and forceAnalyticsCollection is FALSE', () => {
        (environment as any).forceAnalyticsCollection = false;
        // User with no tracking consent
        userSubject.next({ acceptedTrackingPolicy: false } as User);

        service.logEvent('test_event', { param: 1 });

        // Expectation: should NOT log event
        expect(logEvent).not.toHaveBeenCalled();
        expect(setAnalyticsCollectionEnabled).toHaveBeenCalledWith(expect.anything(), false);
    });

    it('should log event if user HAS consented', () => {
        // User with tracking consent
        userSubject.next({ acceptedTrackingPolicy: true } as User);

        service.logEvent('test_event', { param: 1 });

        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'test_event', { param: 1 });
        expect(setAnalyticsCollectionEnabled).toHaveBeenCalledWith(expect.anything(), true);
    });

    it('should NOT log event if user is null (logged out) and forceAnalyticsCollection is FALSE', () => {
        (environment as any).forceAnalyticsCollection = false;
        userSubject.next(null);

        service.logEvent('test_event');

        expect(logEvent).not.toHaveBeenCalled();
        expect(setAnalyticsCollectionEnabled).toHaveBeenCalledWith(expect.anything(), false);
    });

    it('disables analytics for demos even with tracking consent and a forced collection build', () => {
        environment.forceAnalyticsCollection = true;
        userSubject.next(Object.assign(new User('demo'), { acceptedTrackingPolicy: true, demoAccount: { state: 'ready' } }));
        expect(service.logEvent('demo_view')).toBe(false);
        expect(setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith(expect.anything(), false);
        expect(logEvent).not.toHaveBeenCalled();
    });

    it('should log event if forceAnalyticsCollection is TRUE, regardless of user consent', () => {
        (environment as any).forceAnalyticsCollection = true;

        // Force recreate service with new environment
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                AppAnalyticsService,
                { provide: Analytics, useValue: {} },
                { provide: AppAuthService, useValue: mockAuthService },
                { provide: LoggerService, useValue: mockLogger },
                { provide: APP_STORAGE, useValue: mockStorage },
            ]
        });
        const forceService = TestBed.inject(AppAnalyticsService);

        // User with NO consent
        userSubject.next({ acceptedTrackingPolicy: false } as User);

        forceService.logEvent('test_event', { param: 1 });

        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'test_event', { param: 1 });
        expect(setAnalyticsCollectionEnabled).toHaveBeenCalledWith(expect.anything(), true);
    });

    it.each(['analyze', 'sync', 'compare'] as const)('makes the %s onboarding flow reportable by event name, with consent', flow => {
        expect(service.logOnboardingFlow(flow, 'selected')).toBe(false);
        expect(logEvent).not.toHaveBeenCalled();
        userSubject.next({ acceptedTrackingPolicy: true } as User);
        expect(service.logOnboardingFlow(flow, 'destination_reached', { destination: 'dashboard' })).toBe(true);
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), `onboarding_${flow}_destination_reached`, {
            onboarding_goal: flow, destination: 'dashboard',
        });
        expect(`onboarding_${flow}_destination_reached`.length).toBeLessThanOrEqual(40);
        userSubject.next({ acceptedTrackingPolicy: false } as User);
        vi.mocked(logEvent).mockClear();
        expect(service.logOnboardingFlow(flow, 'failed', { failureStage: 'navigation' })).toBe(false);
        expect(logEvent).not.toHaveBeenCalled();
    });

    it('should log route metadata when toggling an activity sync route', () => {
        userSubject.next({ acceptedTrackingPolicy: true } as User);

        service.logActivitySyncRouteToggle('GarminAPI_to_SuuntoApp', true);

        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'activity_sync_route_toggle', {
            route_id: 'GarminAPI_to_SuuntoApp',
            source_service: 'Garmin API',
            destination_service: 'Suunto app',
            enabled: true,
            action: 'enable',
        });
    });

    it('does not call the SDK when the runtime boundary supplies null Analytics, even with forced collection', () => {
        (environment as any).forceAnalyticsCollection = true;
        TestBed.resetTestingModule();
        vi.clearAllMocks();
        TestBed.configureTestingModule({
            providers: [
                AppAnalyticsService,
                { provide: Analytics, useValue: null },
                { provide: AppAuthService, useValue: mockAuthService },
                { provide: LoggerService, useValue: mockLogger },
                { provide: APP_STORAGE, useValue: mockStorage },
            ]
        });
        const excludedService = TestBed.inject(AppAnalyticsService);
        userSubject.next({ acceptedTrackingPolicy: true } as User);

        expect(excludedService.logEvent('tool_compare_entry', { source: 'side_nav' })).toBe(false);
        expect(logEvent).not.toHaveBeenCalled();
        expect(setAnalyticsCollectionEnabled).not.toHaveBeenCalled();
    });

    it('should log a deduplicated subscription_started event without a subscription identifier', () => {
        userSubject.next({ acceptedTrackingPolicy: true } as User);

        service.logSubscriptionStarted('sub_123', 'pro', 'trialing');
        service.logSubscriptionStarted('sub_123', 'pro', 'trialing');

        expect(logEvent).toHaveBeenCalledTimes(1);
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'subscription_started', {
            plan: 'pro',
            subscription_status: 'trialing',
            is_trial: 1,
        });
        expect(mockStorage.setItem).toHaveBeenCalledWith('analytics.subscription_started.sub_123', '1');
    });

    it('should log summary metadata when running an activity sync route backfill', () => {
        userSubject.next({ acceptedTrackingPolicy: true } as User);

        service.logActivitySyncRouteBackfill('GarminAPI_to_SuuntoApp', {
            scanned: 12,
            queued: 9,
            failedCount: 1,
        });

        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'activity_sync_route_backfill', {
            route_id: 'GarminAPI_to_SuuntoApp',
            source_service: 'Garmin API',
            destination_service: 'Suunto app',
            scanned_count: 12,
            queued_count: 9,
            failed_count: 1,
        });
    });

    it('should log compare tool view, entry, and sign-in analytics', () => {
        userSubject.next({ acceptedTrackingPolicy: true } as User);

        service.logToolCompareView('saved', true);
        service.logToolCompareEntry('side_nav', true);
        service.logToolCompareSignIn('guest_create', 'compare');

        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'tool_compare_view', {
            view: 'saved',
            signed_in: true,
        });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'tool_compare_entry', {
            interaction_source: 'side_nav',
            signed_in: true,
        });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'tool_compare_sign_in', {
            interaction_source: 'guest_create',
            destination: 'compare',
        });
    });

    it('should log compare file selection analytics without raw file names', () => {
        userSubject.next({ acceptedTrackingPolicy: true } as User);

        service.logToolCompareFileSelection({
            selectedCount: 4,
            acceptedCount: 3,
            rejectedCount: 1,
            fileCountAfterSelection: 3,
            fileTypes: ['gpx', 'fit', 'fit'],
            compressedCount: 1,
            limitReached: false,
        });

        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'tool_compare_file_selection', {
            selected_count: 4,
            accepted_count: 3,
            rejected_count: 1,
            file_count_after_selection: 3,
            file_types: 'fit|gpx',
            compressed_count: 1,
            limit_reached: false,
        });
    });

    it('should log compare create and saved table actions with compact params', () => {
        userSubject.next({ acceptedTrackingPolicy: true } as User);

        service.logToolCompareCreate('success', {
            fileCount: 2,
            hasCustomTitle: true,
            alreadyExists: false,
        });
        service.logToolCompareSavedAction('sort', {
            sortColumn: 'distance',
            sortDirection: 'desc',
            filterActive: true,
            resultCount: 12,
        });
        service.logToolCompareSavedAction('delete', {
            status: 'partial_success',
            selectedCount: 3,
            deletedCount: 2,
            failedCount: 1,
        });

        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'tool_compare_create', {
            status: 'success',
            file_count: 2,
            has_custom_title: true,
            already_exists: false,
        });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'tool_compare_saved_action', {
            action: 'sort',
            sort_column: 'distance',
            sort_direction: 'desc',
            filter_active: true,
            result_count: 12,
        });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'tool_compare_saved_action', {
            action: 'delete',
            status: 'partial_success',
            selected_count: 3,
            deleted_count: 2,
            failed_count: 1,
        });
    });

    it('should log routes page, upload, and saved route analytics with compact params', () => {
        userSubject.next({ acceptedTrackingPolicy: true } as User);

        service.logRoutesPageView(4);
        service.logRouteUpload('success', {
            fileType: 'gpx',
            storedFileType: 'gpx.gz',
            compressed: true,
            uploadLimit: 10,
            uploadCountAfterWrite: 4,
        });
        service.logRouteUploadBatch({
            totalFiles: 3,
            successfulUploads: 1,
            duplicateUploads: 1,
            failedUploads: 1,
        });
        service.logSavedRouteAction('export_gpx', {
            status: 'partial_success',
            routeCount: null,
            fileCount: 1,
            failedCount: 1,
            skippedCount: 2,
            fileType: 'gpx',
            zipped: true,
            source: 'routes_list_bulk',
        });
        service.logSavedRouteAction('send_service_route', {
            status: 'success',
            routeCount: 1,
            destinationService: 'SuuntoApp',
            source: 'routes_list_row',
        });
        service.logSavedRouteAction('sort', {
            sortColumn: 'distance',
            sortDirection: 'asc',
            filterActive: true,
            resultCount: 4,
        });

        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'routes_page_view', {
            route_count: 4,
        });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'route_upload', {
            status: 'success',
            file_type: 'gpx',
            stored_file_type: 'gpx.gz',
            compressed: true,
            upload_limit: 10,
            upload_count_after_write: 4,
        });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'route_upload_batch', {
            total_files: 3,
            successful_uploads: 1,
            duplicate_uploads: 1,
            failed_uploads: 1,
        });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'saved_route_action', {
            action: 'export_gpx',
            status: 'partial_success',
            file_count: 1,
            failed_count: 1,
            skipped_count: 2,
            file_type: 'gpx',
            zipped: true,
            interaction_source: 'routes_list_bulk',
        });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'saved_route_action', {
            action: 'send_service_route',
            status: 'success',
            route_count: 1,
            interaction_source: 'routes_list_row',
            destination_service: 'SuuntoApp',
        });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'saved_route_action', {
            action: 'sort',
            sort_column: 'distance',
            sort_direction: 'asc',
            filter_active: true,
            result_count: 4,
        });
    });
});
