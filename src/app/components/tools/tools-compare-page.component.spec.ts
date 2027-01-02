import { compile } from 'sass';
import { ComponentFixture, DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { BreakpointObserver } from '@angular/cdk/layout';
import { OverlayContainer } from '@angular/cdk/overlay';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatDialog } from '@angular/material/dialog';
import { MatTooltip } from '@angular/material/tooltip';
import { readFileSync } from 'node:fs';
import { ActivatedRoute, RouteReuseStrategy, Router } from '@angular/router';
import { RouterTestingHarness, RouterTestingModule } from '@angular/router/testing';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppThemes, ActivityTypes, DataActivityTypes, DataAltitude, DataAscent, DataDescent, DataDistance, DataHeartRate, DataRRRMSSD, DataRRSDNN, DataRRCoverage, DataRRArtifactPercentage, DataRRArtifactCount, DataRRLongestGap, DistanceUnits, DynamicDataLoader, User } from '@sports-alliance/sports-lib';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { RR_METRICS } from '../../constants/rr-metrics';
import { AppEventInterface, BenchmarkResult } from '@shared/app-event.interface';

import { AppThemeService } from '../../services/app.theme.service';
import { AppShareService } from '../../services/app.share.service';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { DeferredLoadDiagnosticsService } from '../../services/deferred-load-diagnostics.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppUserService, AppUserProfileReadState } from '../../services/app.user.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppBenchmarkFlowService } from '../../services/app.benchmark-flow.service';
import { AppEventService } from '../../services/app.event.service';
import { AppToolsComparisonService } from '../../services/app.tools-comparison.service';
import { LoggerService } from '../../services/logger.service';
import { ToolsComparePageComponent } from './tools-compare-page.component';
import { ComparisonRouteReuseStrategy } from '../../resolvers/comparison-route-reuse.strategy';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppColors } from '../../services/color/app.colors';
import { AppDeviceColorPreferenceService } from '../../services/color/app-device-color-preference.service';
import { normalizeDeviceColorKey } from '../../helpers/device-color-preferences.helper';
import { DeviceColorPreferencesDialogComponent } from './device-color-preferences-dialog.component';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppProcessingService } from '../../services/app.processing.service';
import { BenchmarkReviewService } from '../../services/benchmark-review.service';
import { BenchmarkReviewTagsDialogComponent } from '../benchmark/benchmark-review-tags-dialog.component';
import { AppBreakpoints } from '../../constants/breakpoints';
import { AppEventSharingService } from '../../services/app.event-sharing.service';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';
import { requireTestElement, optionalTestElement, queryTestElements } from '../../test-support/dom-elements';

function makeComparisonEvent(id: string, overrides: {
  title?: string;
  description?: string;
  startDate?: Date;
  sourceFilesCount?: number;
  originalFiles?: AppEventInterface['originalFiles'];
  benchmarkResults?: Record<string, unknown>;
  benchmarkDevices?: string[];
  benchmarkReviewTags?: string[];
  activities?: unknown[];
  privacy?: 'public' | 'private';
} = {}): AppEventInterface {
  return {
    getID: () => id,
    name: overrides.title || 'Benchmark comparison',
    description: overrides.description || '',
    startDate: overrides.startDate || new Date('2026-01-01T00:00:00.000Z'),
    sourceFilesCount: overrides.sourceFilesCount,
    originalFiles: overrides.originalFiles,
    benchmarkResults: overrides.benchmarkResults,
    benchmarkDevices: overrides.benchmarkDevices,
    benchmarkReviewTags: overrides.benchmarkReviewTags,
    privacy: overrides.privacy || 'private',
    getActivities: () => overrides.activities || [],
  } as unknown as AppEventInterface;
}

function makeStat(type: string, value: number, displayValue: string, displayUnit: string) {
  return {
    getType: () => type,
    getValue: () => value,
    getDisplayValue: () => displayValue,
    getDisplayUnit: () => displayUnit,
  };
}

function makeActivity(id: string, options: {
  deviceName: string;
  swInfo?: string;
  activityType: string;
  distance?: number;
  ascent?: number;
  descent?: number;
  rrStats?: ReturnType<typeof makeStat>[];
}) {
  const stats = new Map<string, ReturnType<typeof makeStat>>();

  if (typeof options.distance === 'number') {
    stats.set(DataDistance.type, makeStat(DataDistance.type, options.distance, `${(options.distance / 1000).toFixed(2)}`, 'km'));
  }

  if (typeof options.ascent === 'number') {
    stats.set(DataAscent.type, makeStat(DataAscent.type, options.ascent, `${Math.round(options.ascent)}`, 'm'));
  }

  if (typeof options.descent === 'number') {
    stats.set(DataDescent.type, makeStat(DataDescent.type, options.descent, `${Math.round(options.descent)}`, 'm'));
  }

  options.rrStats?.forEach(stat => stats.set(stat.getType(), stat));

  return {
    getID: () => id,
    creator: {
      name: options.deviceName,
      swInfo: options.swInfo,
    },
    type: options.activityType,
    getActivityTypesAsString: () => options.activityType,
    getActivityTypesAsArray: () => [options.activityType],
    getDistance: () => stats.get(DataDistance.type),
    getStat: (type: string) => stats.get(type),
    getStatsAsArray: () => Array.from(stats.values()),
  };
}

function makeBenchmarkResult(overrides: Partial<BenchmarkResult> = {}): BenchmarkResult {
  const defaultResult: BenchmarkResult = {
    referenceId: 'reference-activity',
    testId: 'test-activity',
    referenceName: 'Garmin Reference',
    testName: 'Suunto Test',
    timestamp: new Date('2026-01-01T00:00:00.000Z'),
    metrics: {
      gnss: {
        cep50: 2,
        cep95: 4,
        maxDeviation: 8,
        rmse: 3,
        totalDistanceDifference: 12,
      },
      streamMetrics: {},
    },
  };

  return {
    ...defaultResult,
    ...overrides,
    metrics: overrides.metrics || defaultResult.metrics,
  };
}

describe('ToolsComparePageComponent', () => {
  let fixture: ComponentFixture<ToolsComparePageComponent>;
  let component: ToolsComparePageComponent;
  let userSubject: BehaviorSubject<User | null>;
  const profileUser = signal<User | null>(null);
  let profileReadState: WritableSignal<AppUserProfileReadState>;
  let routerNavigateSpy: ReturnType<typeof vi.spyOn>;

  function seedWorkspace(user: User): void {
    profileUser.set(user);
    profileReadState.set({ status: 'ready', uid: user.uid, profileExists: true });
    component.currentUser.set(user);
  }

  let eventServiceMock: {
    deleteAllEventData: ReturnType<typeof vi.fn>;
    getActivitiesOnceByEventWithOptions: ReturnType<typeof vi.fn>;
    getActivitiesOnceByEventsWithOptions: ReturnType<typeof vi.fn>;
    updateEventProperties: ReturnType<typeof vi.fn>;
  };

  let authServiceMock: {
    user$: ReturnType<BehaviorSubject<User | null>['asObservable']>;
    redirectUrl: string | null;
  };

  let comparisonServiceMock: {
    validateFiles: ReturnType<typeof vi.fn>;
    createComparison: ReturnType<typeof vi.fn>;
    getBenchmarkComparisonCount: ReturnType<typeof vi.fn>;
    getBenchmarkComparisonPage: ReturnType<typeof vi.fn>;
  };

  let eventColorServiceMock: {
    getActivityColor: ReturnType<typeof vi.fn>;
    getAutomaticActivityColor: ReturnType<typeof vi.fn>;
    getColorForActivityTypeByActivityTypeGroup: ReturnType<typeof vi.fn>;
    getDifferenceColor: ReturnType<typeof vi.fn>;
  };

  let benchmarkFlowServiceMock: {
    openBenchmarkReport: ReturnType<typeof vi.fn>;
    openBenchmarkSelectionDialog: ReturnType<typeof vi.fn>;
  };

  let hapticsServiceMock: {
    selection: ReturnType<typeof vi.fn>;
    success: ReturnType<typeof vi.fn>;
    warning: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };

  let processingServiceMock: {
    addJob: ReturnType<typeof vi.fn>;
    updateJob: ReturnType<typeof vi.fn>;
    completeJob: ReturnType<typeof vi.fn>;
    failJob: ReturnType<typeof vi.fn>;
  };

  let benchmarkReviewServiceMock: {
    normalizeTags: ReturnType<typeof vi.fn>;
    getEventTags: ReturnType<typeof vi.fn>;
    saveEventTags: ReturnType<typeof vi.fn>;
  };

  let eventSharingServiceMock: {
    setEventSharing: ReturnType<typeof vi.fn>;
    copyShareUrl: ReturnType<typeof vi.fn>;
  };

  let deviceColorByNameState: Record<string, string>;

  let deviceColorPreferenceServiceMock: {
    deviceColorByName: ReturnType<typeof vi.fn>;
    normalizeDeviceColorKey: ReturnType<typeof vi.fn>;
  };

  const createAnalyticsMock = () => ({
    logToolCompareView: vi.fn(),
    logToolCompareSample: vi.fn(),
    logToolCompareCreate: vi.fn(),
    logToolCompareFileSelection: vi.fn(),
    logToolCompareSavedAction: vi.fn(),
    logToolCompareSignIn: vi.fn(),
  });

  let analyticsServiceMock: ReturnType<typeof createAnalyticsMock>;

  let loggerMock: {
    warn: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };

  let breakpointObserverMock: {
    observe: ReturnType<typeof vi.fn>;
  };

  let overlayContainer: OverlayContainer;

  beforeEach(async () => {
    userSubject = new BehaviorSubject<User | null>(null);
    profileReadState = signal<AppUserProfileReadState>({ status: 'signed-out' });
    userSubject.subscribe(user => {
      profileUser.set(user);
      profileReadState.set(user ? { status: 'ready', uid: user.uid, profileExists: true } : { status: 'signed-out' });
    });
    authServiceMock = {
      user$: userSubject.asObservable(),
      redirectUrl: null,
    };
    comparisonServiceMock = {
      validateFiles: vi.fn().mockReturnValue(null),
      createComparison: vi.fn().mockResolvedValue({
        eventId: 'event-1',
        mergeType: 'benchmark',
        sourceFilesCount: 2,
        activitiesCount: 2,
        uploadLimit: 100,
        uploadCountAfterWrite: 1,
      }),
      getBenchmarkComparisonCount: vi.fn().mockReturnValue(of(0)),
      getBenchmarkComparisonPage: vi.fn().mockReturnValue(of({
        events: [],
        nextCursor: null,
        hasMore: false,
      })),
    };
    eventServiceMock = {
      deleteAllEventData: vi.fn().mockResolvedValue(true),
      getActivitiesOnceByEventWithOptions: vi.fn().mockReturnValue(of([])),
      getActivitiesOnceByEventsWithOptions: vi.fn().mockReturnValue(of(new Map())),
      updateEventProperties: vi.fn().mockResolvedValue(undefined),
    };
    eventColorServiceMock = {
      getActivityColor: vi.fn((_activities, activity) => {
        const activityID = activity?.getID?.();
        if (activityID === 'activity-1') {
          return '#123456';
        }
        if (activityID === 'activity-2') {
          return '#abcdef';
        }
        if (activityID === 'activity-3') {
          return '#654321';
        }
        if (activityID === 'activity-4') {
          return '#fedcba';
        }
        return '#16B4EA';
      }),
      getAutomaticActivityColor: vi.fn((_activities, activity) => {
        const activityID = activity?.getID?.();
        if (activityID === 'activity-1') {
          return '#123456';
        }
        if (activityID === 'activity-2') {
          return '#abcdef';
        }
        if (activityID === 'activity-3') {
          return '#654321';
        }
        if (activityID === 'activity-4') {
          return '#fedcba';
        }
        return '#16B4EA';
      }),
      getColorForActivityTypeByActivityTypeGroup: vi.fn().mockReturnValue('#16B4EA'),
      getDifferenceColor: vi.fn((value: number) => {
        if (value <= 2) {
          return AppColors.Green;
        }
        if (value <= 5) {
          return AppColors.Orange;
        }
        return AppColors.Red;
      }),
    };
    benchmarkFlowServiceMock = {
      openBenchmarkReport: vi.fn().mockResolvedValue(undefined),
      openBenchmarkSelectionDialog: vi.fn().mockResolvedValue(undefined),
    };
    hapticsServiceMock = {
      selection: vi.fn(),
      success: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    };
    processingServiceMock = {
      addJob: vi.fn().mockReturnValue('job-1'),
      updateJob: vi.fn(),
      completeJob: vi.fn(),
      failJob: vi.fn(),
    };
    benchmarkReviewServiceMock = {
      normalizeTags: vi.fn((tags: unknown) => Array.isArray(tags)
        ? tags.filter((tag): tag is string => typeof tag === 'string').map(tag => tag.trim()).filter(Boolean)
        : []),
      getEventTags: vi.fn((event: AppEventInterface) => Array.isArray(event.tags)
        ? event.tags
        : (Array.isArray(event.benchmarkReviewTags) ? event.benchmarkReviewTags : [])),
      saveEventTags: vi.fn(async (_user: User, event: AppEventInterface, tags: unknown) => {
        const normalizedTags = benchmarkReviewServiceMock.normalizeTags(tags);
        event.tags = normalizedTags;
        return normalizedTags;
      }),
    };
    eventSharingServiceMock = {
      setEventSharing: vi.fn().mockResolvedValue({
        eventID: 'comparison-1',
        privacy: 'public',
        publicEventUrl: '/share/event/user-1/comparison-1',
        publicComparisonUrl: '/share/comparison/user-1/comparison-1',
      }),
      copyShareUrl: vi.fn(() => true),
    };
    deviceColorByNameState = {};
    deviceColorPreferenceServiceMock = {
      deviceColorByName: vi.fn(() => deviceColorByNameState),
      normalizeDeviceColorKey: vi.fn((name: string) => normalizeDeviceColorKey(name)),
    };
    analyticsServiceMock = createAnalyticsMock();
    loggerMock = {
      warn: vi.fn(),
      error: vi.fn(),
    };
    breakpointObserverMock = {
      observe: vi.fn().mockReturnValue(of({
        matches: false,
        breakpoints: {},
      })),
    };

    await TestBed.configureTestingModule({
      deferBlockBehavior: DeferBlockBehavior.Manual,
      imports: [ToolsComparePageComponent, RouterTestingModule.withRoutes([]), NoopAnimationsModule],
      providers: [
        {
          provide: AppAuthService,
          useValue: authServiceMock,
        },
        { provide: AppUserService, useValue: { profileReadState, user: profileUser } },
        { provide: AppToolsComparisonService, useValue: comparisonServiceMock },
        { provide: AppAnalyticsService, useValue: analyticsServiceMock },
        { provide: AppBenchmarkFlowService, useValue: benchmarkFlowServiceMock },
        { provide: AppHapticsService, useValue: hapticsServiceMock },
        { provide: AppProcessingService, useValue: processingServiceMock },
        { provide: BenchmarkReviewService, useValue: benchmarkReviewServiceMock },
        { provide: AppEventSharingService, useValue: eventSharingServiceMock },
        { provide: AppEventService, useValue: eventServiceMock },
        { provide: AppEventColorService, useValue: eventColorServiceMock },
        { provide: AppDeviceColorPreferenceService, useValue: deviceColorPreferenceServiceMock },
        { provide: LoggerService, useValue: loggerMock },
        { provide: DeferredLoadDiagnosticsService, useValue: { report: vi.fn() } },
        { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
        { provide: AppShareService, useValue: {} },
        { provide: EChartsLoaderService, useValue: {
          init: vi.fn().mockResolvedValue(null), dispose: vi.fn(), subscribeToViewportResize: () => () => undefined,
        } },
        { provide: BreakpointObserver, useValue: breakpointObserverMock },
        { provide: ActivatedRoute, useValue: { snapshot: { data: {} }, data: of({}) } },
        { provide: RouteReuseStrategy, useClass: ComparisonRouteReuseStrategy },
      ],
    }).compileComponents();

    routerNavigateSpy = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    fixture = TestBed.createComponent(ToolsComparePageComponent);
    component = fixture.componentInstance;
    overlayContainer = TestBed.inject(OverlayContainer);
    fixture.detectChanges();
    fixture.detectChanges();
  });

  it('keeps chart preferences out of the Compare header', () => {
    userSubject.next(new User('user-1'));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Distinct line patterns');
    expect(fixture.nativeElement.querySelector('[aria-label="Comparison chart options"]')).toBeNull();
    expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
  });

  it('tracks the initial comparison route view', () => {
    expect(analyticsServiceMock.logToolCompareView).toHaveBeenCalledWith('new', false);
  });

  it('renders the public compare tool and guest sign-in state', () => {
    const text = fixture.nativeElement.textContent;

    expect(text).toContain('Compare GPX files online');
    expect(text).toContain('Overlay GPS tracks on one map');
    expect(text).toContain('Sign in to compare files');
    expect(text).toContain('File comparison is available on Starter');
    expect(text).toContain('Uploads and new comparisons use your activity allowance');
    expect(text).toContain('How to compare two GPX files');
    expect(text).toContain('timestamped recordings with overlapping times');
    expect(text).toContain('You can also compare GPX with FIT, TCX, JSON or SML activity files');
    expect(text).toContain('Choose two or more recordings');
    expect(text).toContain('See where the tracks diverge');
    expect(text).toContain('when both files contain those measurements');
    expect(text).toContain('Save comparisons for later review');
    expect(text).toContain('Compare two FIT files from the same ride');
    expect(text).toContain('If both recorded power, overlay the traces to see whether they agree on a climb');
    expect(text).not.toContain('New comparison');
    expect(text).not.toContain('Saved comparisons');
    expect(text).not.toContain('Select Files');
    expect(text).not.toContain('No files selected');
    expect(text).not.toContain('Sign in to view saved comparisons.');
    expect(fixture.nativeElement.querySelector('a[href="/features/workout-data-comparison"]')?.textContent)
      .toContain('Comparison overview and sample');
    expect(fixture.nativeElement.querySelector('a[href="/guides/compare-garmin-suunto-gps"]')?.textContent)
      .toContain('Compare Garmin and Suunto GPS tracks');
    expect(component.guestSignInRedirectUrl()).toBe('/tools/compare');
    expect(comparisonServiceMock.getBenchmarkComparisonPage).not.toHaveBeenCalled();
  });

  it('does not render the signed-in workspace for guests', () => {
    expect(fixture.nativeElement.querySelector('mat-tab-group')).toBeNull();
    expect(fixture.nativeElement.querySelector('table')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Sign in to view saved comparisons.');
  });

  it('keeps prerendered instructions and a neutral status until Firebase resolves', () => {
    profileReadState.set({ status: 'initializing' });
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Checking account');
    expect(text).toContain('Show sample comparison');
    expect(fixture.nativeElement.querySelector('.guest-sign-in-panel')).toBeNull();
    expect(text).toContain('How to compare two GPX files');
    expect(text).not.toContain('Sign in to compare files');
    expect(text).not.toContain('New comparison');
  });

  it('shows a status on direct Saved visits including recovery, without exposing guest actions', () => {
    component.showSavedComparisonsFirst.set(true);
    profileReadState.set({ status: 'initializing' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=status]')?.textContent).toContain('Checking account');
    profileReadState.set({ status: 'error', uid: 'user-1', code: 'unavailable' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Couldn’t load your account');
    expect(fixture.nativeElement.querySelector('.guest-sign-in-panel')).toBeNull();
    expect(comparisonServiceMock.getBenchmarkComparisonPage).not.toHaveBeenCalled();
    userSubject.next(new User('user-1'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.signed-in-workspace')).not.toBeNull();
  });

  it('renders the signed-in workspace while the app user profile is loading', () => {
    profileReadState.set({ status: 'loading', uid: 'user-1' });
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Compare & benchmark');
    expect(text).toContain('New comparison');
    expect(text).toContain('Loading your account');
    expect(text).toContain('Loading comparisons');
    expect(text).not.toContain('Sign in to compare files');
    expect(text).not.toContain('Review file recordings without rebuilding a dashboard');
    expect(comparisonServiceMock.getBenchmarkComparisonPage).not.toHaveBeenCalled();

    const addFilesButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
      .find(button => button.textContent?.includes('Add files'));

    expect(addFilesButton?.disabled).toBe(true);
  });

  it('returns to the guest experience when auth signs out before the app user profile loads', () => {
    profileReadState.set({ status: 'loading', uid: 'user-1' });
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Loading your account');

    userSubject.next(null);
    fixture.detectChanges();

    expect(component.session.guest()).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Sign in to compare files');
    expect(fixture.nativeElement.textContent).not.toContain('Loading your account');
  });

  it('loads the first saved benchmark comparison page for signed-in users', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('h1#tools-compare-workspace-title')?.textContent).toBe('Compare & benchmark');
    expect(fixture.nativeElement.querySelector('.qs-page-header--compact nav[mat-tab-nav-bar]')).toBeTruthy();
    expect(fixture.nativeElement.textContent).toContain('New comparison');
    expect(fixture.nativeElement.textContent).toContain('No saved comparisons yet');
    const page: HTMLElement = fixture.nativeElement;
    const tabs = Array.from(page.querySelectorAll<HTMLAnchorElement>('nav[mat-tab-nav-bar] a'));
    expect(tabs.map(tab => tab.getAttribute('aria-label'))).toEqual(['New comparison', 'Saved comparisons']);
    expect(tabs.map(tab => [tab.textContent.trim(), tab.getAttribute('href'), tab.getAttribute('aria-selected')])).toEqual([
      ['New comparison', '/tools/compare', 'true'],
      ['Saved comparisons', '/tools/compare/saved', 'false'],
    ]);
    expect(fixture.nativeElement.querySelector('.comparison-panel').firstElementChild.classList.contains('upload-panel')).toBe(true);
    expect(fixture.nativeElement.textContent).not.toContain('Previous comparisons');
    expect(fixture.nativeElement.textContent).not.toContain('Create one saved benchmark event from multiple source files');
    expect(fixture.nativeElement.querySelector('mat-tab-group')).toBeNull();
    expect(comparisonServiceMock.getBenchmarkComparisonCount).toHaveBeenCalledWith(user);
    expect(comparisonServiceMock.getBenchmarkComparisonPage).toHaveBeenCalledWith(user, {
      pageSize: 25,
      sort: { active: 'date', direction: 'desc' },
    });
  });

  it('offers JSON and SML files in the comparison picker', async () => {
    userSubject.next(new User('user-1'));
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const fileInput = optionalTestElement(fixture.nativeElement.querySelector('input[type="file"]'), HTMLInputElement);

    expect(fileInput?.accept).toBe('.fit,.gpx,.tcx,.json,.sml,.fit.gz,.gpx.gz,.tcx.gz,.json.gz,.sml.gz');
  });

  it('loads later saved benchmark comparison pages with stored cursors', async () => {
    const user = new User('user-1');
    const nextCursor = { id: 'page-1-last-doc' };

    const firstPageEvents = Array.from({ length: 25 }, (_value, index) =>
      makeComparisonEvent(`page-1-comparison-${index + 1}`, {
        startDate: new Date(Date.UTC(2026, 0, 31 - index)),
      }),
    );

    const secondPageEvent = makeComparisonEvent('page-2-comparison-1', {
      startDate: new Date('2026-01-01T00:00:00.000Z'),
    });

    comparisonServiceMock.getBenchmarkComparisonCount.mockReturnValue(of(26));
    comparisonServiceMock.getBenchmarkComparisonPage
      .mockReturnValueOnce(of({
        events: firstPageEvents,
        nextCursor,
        hasMore: true,
      }))
      .mockReturnValueOnce(of({
        events: [secondPageEvent],
        nextCursor: null,
        hasMore: false,
      }));

    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();

    expect(component.comparisonPaginatorLength()).toBe(26);
    expect(component.paginatedComparisonItems()).toHaveLength(25);

    await component.onComparisonPageChange({
      pageIndex: 1,
      pageSize: 25,
      length: 26,
      previousPageIndex: 0,
    });

    expect(comparisonServiceMock.getBenchmarkComparisonPage).toHaveBeenNthCalledWith(1, user, {
      pageSize: 25,
      sort: { active: 'date', direction: 'desc' },
    });
    expect(comparisonServiceMock.getBenchmarkComparisonPage).toHaveBeenNthCalledWith(2, user, {
      pageSize: 25,
      cursor: nextCursor,
      sort: { active: 'date', direction: 'desc' },
    });
    expect(component.paginatedComparisonItems().map(item => item.id)).toEqual(['page-2-comparison-1']);
  });

  it('uses warning haptics when user pagination cannot load the requested comparison page', async () => {
    const user = new User('user-1');
    const nextCursor = { id: 'page-1-last-doc' };

    const firstPageEvents = Array.from({ length: 25 }, (_value, index) =>
      makeComparisonEvent(`page-1-comparison-${index + 1}`, {
        startDate: new Date(Date.UTC(2026, 0, 31 - index)),
      }),
    );

    const pageError = { message: 'page load failed' };
    comparisonServiceMock.getBenchmarkComparisonCount.mockReturnValue(of(26));
    comparisonServiceMock.getBenchmarkComparisonPage
      .mockReturnValueOnce(of({
        events: firstPageEvents,
        nextCursor,
        hasMore: true,
      }))
      .mockReturnValueOnce(throwError(() => pageError));

    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();

    await component.onComparisonPageChange({
      pageIndex: 1,
      pageSize: 25,
      length: 26,
      previousPageIndex: 0,
    });

    expect(loggerMock.warn).toHaveBeenCalledWith(
      '[ToolsComparePageComponent] Could not load saved comparisons.',
      pageError,
    );
    expect(component.comparisonPage()).toEqual({ pageIndex: 0, pageSize: 25 });
    expect(hapticsServiceMock.warning).toHaveBeenCalled();
  });

  it('shows the saved comparisons panel and hides upload controls on the saved route', async () => {
    component.showSavedComparisonsFirst.set(true);
    userSubject.next(new User('user-1'));
    await Promise.resolve();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    const panel = fixture.nativeElement.querySelector('.comparison-panel');
    expect(panel.firstElementChild.classList.contains('saved-panel')).toBe(true);
    expect(panel.lastElementChild.classList.contains('upload-panel')).toBe(true);
    expect(panel.lastElementChild.hidden).toBe(true);
    expect(panel.firstElementChild.hidden).toBe(false);
    expect(fixture.nativeElement.querySelector('a[href="/tools/compare/saved"]').getAttribute('aria-selected')).toBe('true');
    expect(fixture.nativeElement.querySelector('a[href="/tools/compare"]').getAttribute('aria-selected')).toBe('false');
    expect(text).not.toContain('Previous comparisons');
  });

  it('preserves selected recordings and their title across comparison route links for the same account', async () => {
    fixture.destroy();
    const router = TestBed.inject(Router);
    router.resetConfig([
      { path: 'tools/compare', component: ToolsComparePageComponent },
      { path: 'tools/compare/saved', component: ToolsComparePageComponent, data: { defaultTab: 'saved' } },
      { path: 'elsewhere', children: [] },
    ]);
    userSubject.next(new User('user-1'));
    const harness = await RouterTestingHarness.create('/tools/compare');
    const files = [new File(['reference'], 'reference.fit'), new File(['watch'], 'watch.gpx')];
    const title = 'Firmware comparison';

    const stageDraft = () => {
      const page = harness.routeNativeElement!;
      const fileInput = page.querySelector<HTMLInputElement>('input[type="file"]')!;
      const titleInput = page.querySelector<HTMLInputElement>('input[aria-label="Comparison title"]')!;
      Object.defineProperty(fileInput, 'files', { value: files, configurable: true });
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      titleInput.value = title;
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      harness.detectChanges();
    };

    const clickSection = async (path: string) => {
      harness.routeNativeElement!.querySelector<HTMLAnchorElement>(`nav a[href="${path}"]`)!.click();
      await harness.fixture.whenStable();
      harness.detectChanges();
      expect(router.url).toBe(path);
    };

    const expectDraft = () => {
      const page = harness.routeNativeElement!;
      const current: ToolsComparePageComponent = harness.routeDebugElement!.componentInstance;
      expect(current.selectedFiles()).toEqual(files);
      expect(page.querySelector<HTMLInputElement>('input[aria-label="Comparison title"]')?.value).toBe(title);
      expect(page.querySelector('.selected-files')?.textContent).toContain('reference.fit');
      expect(page.querySelector('.selected-files')?.textContent).toContain('watch.gpx');
    };

    stageDraft();
    expectDraft();
    const workspace = harness.routeDebugElement!.componentInstance;
    const originalTabs = harness.routeNativeElement!.querySelector('nav[mat-tab-nav-bar]');
    const originalUpload = harness.routeNativeElement!.querySelector('.upload-panel');
    const originalSaved = harness.routeNativeElement!.querySelector('.saved-panel');
    const initialRequestCount = comparisonServiceMock.getBenchmarkComparisonPage.mock.calls.length;
    await clickSection('/tools/compare/saved');
    expectDraft();
    expect(harness.routeDebugElement!.componentInstance).toBe(workspace);
    expect(harness.routeNativeElement!.querySelector('.comparison-panel')?.firstElementChild).toBe(originalSaved);
    expect(originalUpload?.hasAttribute('hidden')).toBe(true);
    expect(harness.routeNativeElement!.querySelector('nav[mat-tab-nav-bar]')).toBe(originalTabs);
    expect(comparisonServiceMock.getBenchmarkComparisonPage).toHaveBeenCalledTimes(initialRequestCount);
    await clickSection('/tools/compare');
    expectDraft();
    expect(harness.routeDebugElement!.componentInstance).toBe(workspace);
    expect(harness.routeNativeElement!.querySelector('.comparison-panel')?.firstElementChild).toBe(originalUpload);
    expect(originalUpload?.hasAttribute('hidden')).toBe(false);
    expect(harness.routeNativeElement!.querySelector('nav[mat-tab-nav-bar]')).toBe(originalTabs);
    expect(comparisonServiceMock.getBenchmarkComparisonPage).toHaveBeenCalledTimes(initialRequestCount);
    expect(analyticsServiceMock.logToolCompareView).toHaveBeenLastCalledWith('new', true);

    await harness.navigateByUrl('/elsewhere');
    const reopened = await harness.navigateByUrl('/tools/compare', ToolsComparePageComponent);
    expect(reopened.selectedFiles()).toEqual([]);
    expect(reopened.comparisonTitle()).toBe('');

    stageDraft();
    await clickSection('/tools/compare/saved');
    expectDraft();
    userSubject.next(new User('user-2'));
    harness.detectChanges();
    await clickSection('/tools/compare');
    const otherAccount: ToolsComparePageComponent = harness.routeDebugElement!.componentInstance;
    expect(otherAccount.selectedFiles()).toEqual([]);
    expect(otherAccount.comparisonTitle()).toBe('');
  });

  it('clears the saved comparisons loading state after the first page resolves', async () => {
    const savedPage$ = new Subject<any>();
    comparisonServiceMock.getBenchmarkComparisonPage.mockReturnValue(savedPage$);

    userSubject.next(new User('user-1'));
    expect(component.isLoadingComparisons()).toBe(true);

    savedPage$.next({
      events: [],
      nextCursor: null,
      hasMore: false,
    });
    savedPage$.complete();
    await Promise.resolve();
    await Promise.resolve();

    expect(component.isLoadingComparisons()).toBe(false);
  });

  it('logs saved comparison load errors so missing-index URLs are visible', async () => {
    const missingIndexError = {
      code: 'failed-precondition',
      message: 'The query requires an index. Create it here: https://console.firebase.google.com/index-url',
    };

    comparisonServiceMock.getBenchmarkComparisonPage.mockReturnValue(throwError(() => missingIndexError));

    userSubject.next(new User('user-1'));
    await Promise.resolve();
    await Promise.resolve();

    expect(component.isLoadingComparisons()).toBe(false);
    expect(loggerMock.warn).toHaveBeenCalledWith(
      '[ToolsComparePageComponent] Could not load saved comparisons.',
      missingIndexError,
    );
    expect(hapticsServiceMock.error).not.toHaveBeenCalled();
    expect(hapticsServiceMock.warning).not.toHaveBeenCalled();
  });

  it('clears staged files and title when the user signs out', () => {
    userSubject.next(new User('user-1'));
    component.selectedFiles.set([
      new File([new Uint8Array([1])], 'staged.fit'),
      new File([new Uint8Array([2])], 'staged.gpx'),
    ]);
    component.comparisonTitle.set('Session files');

    userSubject.next(null);

    expect(component.selectedFiles()).toEqual([]);
    expect(component.comparisonTitle()).toBe('');
    expect(component.canCreateComparison()).toBe(false);
  });

  it('clears previous user comparison and file state when the signed-in user changes', () => {
    userSubject.next(new User('user-1'));
    component.comparisons.set([
      {
        getID: () => 'user-1-comparison',
        name: 'User 1 comparison',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
      } as any,
    ]);
    component.selectedFiles.set([
      new File([new Uint8Array([1])], 'user-1.fit'),
      new File([new Uint8Array([2])], 'user-1.gpx'),
    ]);
    component.comparisonTitle.set('User 1 files');
    component.descriptionDrafts.set({ 'user-1-comparison': 'Draft note' });
    component.editingDescriptionEventID.set('user-1-comparison');

    userSubject.next(new User('user-2'));

    expect(component.comparisons()).toEqual([]);
    expect(component.selectedFiles()).toEqual([]);
    expect(component.comparisonTitle()).toBe('');
    expect(component.descriptionDrafts()).toEqual({});
    expect(component.editingDescriptionEventID()).toBeNull();
  });

  it('shows the instructions first and records only a mounted sample, without guest uploads', async () => {
    const root: HTMLElement = fixture.nativeElement;
    const toggle = root.querySelector<HTMLButtonElement>('button[aria-controls="comparison-sample"]')!;
    const sample = root.querySelector<HTMLElement>('#comparison-sample')!;
    expect(sample.hidden).toBe(true);
    expect(sample.querySelector('app-reviewer-benchmark-preview')).toBeNull();
    expect(hapticsServiceMock.selection).not.toHaveBeenCalled();

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(sample.hidden).toBe(false);
    expect(analyticsServiceMock.logToolCompareSample.mock.calls).toEqual([['open']]);
    expect(sample.querySelector('.comparison-placeholder')).toBeTruthy();
    expect(sample.querySelector('app-reviewer-benchmark-preview')).toBeNull();

    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(sample.querySelector('app-reviewer-benchmark-preview')?.closest('div[data-nosnippet]')).toBeTruthy();
    expect(analyticsServiceMock.logToolCompareSample.mock.calls).toEqual([['open'], ['rendered']]);
    expect(root.querySelector('input[type="file"]')).toBeNull();
    expect(comparisonServiceMock.getBenchmarkComparisonPage).not.toHaveBeenCalled();
    expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(1);

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(sample.hidden).toBe(true);
    expect(sample.querySelector('app-reviewer-benchmark-preview')).toBeNull();
    component.onSampleRendered();
    expect(analyticsServiceMock.logToolCompareSample).toHaveBeenCalledTimes(2);
    expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
  });

  it('offers manual recovery without counting a failed import as a rendered sample', async () => {
    component.toggleSample();
    fixture.detectChanges();
    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Error);
    fixture.detectChanges();

    const recovery = fixture.nativeElement.querySelector('#comparison-sample app-deferred-load-error');
    expect(recovery.textContent).toContain("Preview couldn't load");
    expect(recovery.querySelector('button').textContent.trim()).toBe('Reload page');
    expect(analyticsServiceMock.logToolCompareSample.mock.calls).toEqual([['open']]);
    expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
  });

  it('drops a pending guest sample across account changes', () => {
    component.toggleSample();
    fixture.detectChanges();
    userSubject.next(new User('user-1'));
    fixture.detectChanges();
    userSubject.next(null);
    fixture.detectChanges();
    component.onSampleRendered();

    expect(component.sampleOpen()).toBe(false);
    expect(analyticsServiceMock.logToolCompareSample.mock.calls).toEqual([['open']]);
  });

  it('sends guests to login when they try to create a comparison', async () => {
    await component.createComparison();

    expect(analyticsServiceMock.logToolCompareSignIn).toHaveBeenCalledWith('guest_create', 'compare');
    expect(authServiceMock.redirectUrl).toBe('/tools/compare');
    expect(routerNavigateSpy).toHaveBeenCalledWith(['/login'], {
      queryParams: { returnUrl: '/tools/compare' },
    });
    expect(hapticsServiceMock.selection).toHaveBeenCalled();
  });

  it('ignores guest file selection so uploads are not staged before sign-in', () => {
    const inputTarget = {
      files: [new File([new Uint8Array([1])], 'guest.fit')],
      value: 'guest.fit',
    };

    component.onFilesSelected({ target: inputTarget } as unknown as Event);

    expect(inputTarget.value).toBe('');
    expect(component.selectedFiles()).toEqual([]);
    expect(component.canCreateComparison()).toBe(false);
    expect(analyticsServiceMock.logToolCompareFileSelection).not.toHaveBeenCalled();
    expect(hapticsServiceMock.warning).toHaveBeenCalled();
  });

  it.each([false, true])('preserves the comparison destination during account setup (saved first: %s)', async savedFirst => {
    component.showSavedComparisonsFirst.set(savedFirst);
    userSubject.next(new User('user-1'));
    profileReadState.set({ status: 'ready', uid: 'user-1', profileExists: false });
    fixture.detectChanges();

    expect(component.needsAccountSetup()).toBe(true);

    const input = requireTestElement(fixture.nativeElement.querySelector('input[type="file"]'), HTMLInputElement);
    expect(input.disabled).toBe(true);

    const setupButton = (queryTestElements(fixture.nativeElement, 'button', HTMLButtonElement))
      .find(button => button.textContent?.includes('Finish account setup') && !button.closest('[hidden]'));

    expect(setupButton).toBeTruthy();
    setupButton.click();
    await fixture.whenStable();

    expect(routerNavigateSpy).toHaveBeenCalledWith(['/onboarding'], {
      queryParams: { returnUrl: savedFirst ? '/tools/compare/saved' : '/tools/compare' },
    });
    // The shell owns selection feedback for route navigation.
    expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
    expect(hapticsServiceMock.success).not.toHaveBeenCalled();
    expect(comparisonServiceMock.createComparison).not.toHaveBeenCalled();
  });

  it('omits the Explore more of QS link when comparisons exist', async () => {
    userSubject.next(new User('user-1'));
    await Promise.resolve();
    component.comparisons.set([makeComparisonEvent('first-comparison')]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('Explore more of QS');
  });

  it('shows file-specific guidance when recordings are selected', async () => {
    userSubject.next(new User('user-1'));
    await Promise.resolve();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Add two or more recordings of the same workout');
    expect(fixture.nativeElement.textContent).not.toContain('For benchmark reports, choose recordings that overlap in time.');
    component.selectedFiles.set([new File(['a'], 'watch.fit'), new File(['b'], 'reference.fit')]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('For benchmark reports, choose recordings that overlap in time.');
  });

  it('does not upload or stage files for a missing profile even if the disabled controls are bypassed', async () => {
    userSubject.next(new User('user-1'));
    profileReadState.set({ status: 'ready', uid: 'user-1', profileExists: false });
    const files = [new File(['a'], 'a.fit'), new File(['b'], 'b.fit')];
    component.onFilesSelected({ target: { files, value: 'selected' } } as unknown as Event);
    expect(component.selectedFiles()).toEqual([]);

    component.selectedFiles.set(files);
    expect(component.canCreateComparison()).toBe(false);
    await component.createComparison();

    expect(comparisonServiceMock.validateFiles).not.toHaveBeenCalled();
    expect(comparisonServiceMock.createComparison).not.toHaveBeenCalled();
    expect(routerNavigateSpy).toHaveBeenCalledWith(['/onboarding'], {
      queryParams: { returnUrl: '/tools/compare' },
    });
  });

  it('allows comparison creation after account setup provides a saved profile', async () => {
    userSubject.next(new User('user-1'));
    profileReadState.set({ status: 'ready', uid: 'user-1', profileExists: false });
    expect(component.uploadControlsDisabled()).toBe(true);

    profileReadState.set({ status: 'ready', uid: 'user-1', profileExists: true });
    const files = [new File(['a'], 'a.fit'), new File(['b'], 'b.fit')];
    component.onFilesSelected({ target: { files, value: 'selected' } } as unknown as Event);
    await component.createComparison();

    expect(component.needsAccountSetup()).toBe(false);
    expect(comparisonServiceMock.createComparison).toHaveBeenCalledWith(files, '');
    expect(routerNavigateSpy).toHaveBeenCalledWith(['/user', 'user-1', 'event', 'event-1'], {
      queryParams: { benchmark: '1' },
    });
  });

  it('logs comparison file selection summaries without filenames', () => {
    userSubject.next(new User('user-1'));

    const inputTarget = {
      files: [
        new File([new Uint8Array([1])], 'review-alpha.json'),
        new File([new Uint8Array([2])], 'review-beta.sml.gz'),
        new File([new Uint8Array([3])], 'notes.txt'),
      ],
      value: 'selected',
    };

    component.onFilesSelected({ target: inputTarget } as unknown as Event);

    expect(analyticsServiceMock.logToolCompareFileSelection).toHaveBeenCalledWith({
      selectedCount: 3,
      acceptedCount: 2,
      rejectedCount: 1,
      fileCountAfterSelection: 2,
      fileTypes: ['json', 'sml'],
      compressedCount: 1,
      limitReached: false,
    });
    expect(hapticsServiceMock.warning).toHaveBeenCalled();
    expect(inputTarget.value).toBe('');
  });

  it('uses haptics for accepted staged files and file list changes', () => {
    userSubject.next(new User('user-1'));

    const inputTarget = {
      files: [
        new File([new Uint8Array([1])], 'review-alpha.fit'),
        new File([new Uint8Array([2])], 'review-beta.gpx'),
      ],
      value: 'selected',
    };

    component.onFilesSelected({ target: inputTarget } as unknown as Event);
    component.removeFile(0);
    component.clearFiles();

    expect(hapticsServiceMock.success).toHaveBeenCalledTimes(1);
    expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
  });

  it('creates a comparison and opens event details with benchmark auto-open', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    const firstFile = new File([new Uint8Array([1])], 'one.fit');
    const secondFile = new File([new Uint8Array([2])], 'two.gpx');
    component.selectedFiles.set([firstFile, secondFile]);
    component.comparisonTitle.set('Review pair');

    await component.createComparison();

    expect(comparisonServiceMock.createComparison).toHaveBeenCalledWith([firstFile, secondFile], 'Review pair');
    expect(analyticsServiceMock.logToolCompareCreate).toHaveBeenCalledWith('start', {
      fileCount: 2,
      hasCustomTitle: true,
    });
    expect(analyticsServiceMock.logToolCompareCreate).toHaveBeenCalledWith('success', {
      fileCount: 2,
      hasCustomTitle: true,
      alreadyExists: false,
    });
    expect(routerNavigateSpy).toHaveBeenCalledWith(['/user', 'user-1', 'event', 'event-1'], {
      queryParams: { benchmark: '1' },
    });
    expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(1);
    expect(hapticsServiceMock.success).toHaveBeenCalledTimes(1);
  });

  it('logs validation failures before comparison creation starts', async () => {
    userSubject.next(new User('user-1'));
    component.selectedFiles.set([
      new File([new Uint8Array([1])], 'one.txt'),
      new File([new Uint8Array([2])], 'two.txt'),
    ]);
    comparisonServiceMock.validateFiles.mockReturnValueOnce('Only FIT, GPX, TCX, JSON, and SML files are supported for comparisons.');

    await component.createComparison();

    expect(comparisonServiceMock.createComparison).not.toHaveBeenCalled();
    expect(analyticsServiceMock.logToolCompareCreate).toHaveBeenCalledWith('validation_failure', {
      fileCount: 2,
      hasCustomTitle: false,
      errorCategory: 'unsupported_format',
    });
    expect(hapticsServiceMock.warning).toHaveBeenCalled();
  });

  it('caps staged files at the comparison upload limit', () => {
    userSubject.next(new User('user-1'));

    const files = Array.from({ length: 12 }, (_value, index) =>
      new File([new Uint8Array([index])], `file-${index}.fit`),
    );

    component['addFiles'](files);

    expect(component.selectedFiles()).toHaveLength(10);
  });

  it('does not change selected files while a comparison is being created', () => {
    const initialFile = new File([new Uint8Array([1])], 'initial.fit');
    component.selectedFiles.set([initialFile]);
    component.comparisonTitle.set('Locked title');
    component.isCreating.set(true);

    component['addFiles']([
      new File([new Uint8Array([2])], 'next.gpx'),
    ]);
    component.removeFile(0);
    component.clearFiles();
    component.updateTitle('Changed title');

    expect(component.selectedFiles()).toEqual([initialFile]);
    expect(component.comparisonTitle()).toBe('Locked title');
  });

  it('disables section navigation while an upload is in progress', () => {
    userSubject.next(new User('user-1'));
    component.isCreating.set(true);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const links = Array.from(page.querySelectorAll<HTMLAnchorElement>('nav[mat-tab-nav-bar] a'));
    expect(links).toHaveLength(2);
    expect(links.map(link => link.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    expect(links.map(link => link.getAttribute('href'))).toEqual([null, null]);
  });

  it('does not start a second comparison while creation is already in progress', async () => {
    component.isCreating.set(true);

    await component.createComparison();

    expect(comparisonServiceMock.createComparison).not.toHaveBeenCalled();
    expect(routerNavigateSpy).not.toHaveBeenCalled();
  });

  it('keeps files with matching browser metadata so backend content validation can decide duplicates', () => {
    userSubject.next(new User('user-1'));

    const files = [
      new File([new Uint8Array([1])], 'activity.fit', { lastModified: 1000 }),
      new File([new Uint8Array([2])], 'activity.fit', { lastModified: 1000 }),
    ];

    component['addFiles'](files);

    expect(component.selectedFiles()).toEqual(files);
  });

  it('marks saved comparison reports only when actual benchmark result data exists', () => {
    component.comparisons.set([
      {
        getID: () => 'stale-has-benchmark',
        name: 'Stale flag',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        hasBenchmark: true,
        benchmarkResults: {},
      } as any,
      {
        getID: () => 'legacy-result',
        name: 'Legacy result',
        startDate: new Date('2026-01-02T00:00:00.000Z'),
        benchmarkResult: { score: 90 },
      } as any,
    ]);

    expect(component.comparisonItems()[0]).toEqual(expect.objectContaining({
      id: 'stale-has-benchmark',
      hasReport: false,
      reportCount: 0,
    }));
    expect(component.comparisonItems()[1]).toEqual(expect.objectContaining({
      id: 'legacy-result',
      hasReport: true,
      reportCount: 1,
    }));
  });

  it('logs saved comparison open actions without event metadata', async () => {
    const user = new User('user-1');

    const reportResult = makeBenchmarkResult({
      referenceId: 'activity-1',
      testId: 'activity-2',
      timestamp: new Date('2026-01-02T00:00:00.000Z'),
    });

    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('ready-comparison', {
        title: 'Private title',
        description: 'Private note',
        benchmarkResults: { 'activity-1_activity-2': reportResult },
      }),
      makeComparisonEvent('draft-comparison', {
        title: 'Draft title',
        activities: [
          makeActivity('activity-1', {
            deviceName: 'Garmin Edge',
            activityType: 'Cycling',
          }),
          makeActivity('activity-2', {
            deviceName: 'Suunto Race',
            activityType: 'Cycling',
          }),
        ],
      }),
    ]);

    await component.openComparison(component.comparisonItems()[0], false);
    await component.openComparison(component.comparisonItems()[1], true);
    await component.openComparison(component.comparisonItems()[0], true);

    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('open_details', {
      hasReport: true,
      reportCount: 1,
      filterActive: false,
      resultCount: 2,
    });
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('run_report', {
      hasReport: false,
      reportCount: 0,
      filterActive: false,
      resultCount: 2,
    });
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('open_report', {
      hasReport: true,
      reportCount: 1,
      filterActive: false,
      resultCount: 2,
    });
    expect(routerNavigateSpy).toHaveBeenCalledWith(['/user', 'user-1', 'event', 'ready-comparison'], {
      queryParams: undefined,
    });
    expect(routerNavigateSpy).toHaveBeenCalledTimes(1);
    expect(benchmarkFlowServiceMock.openBenchmarkSelectionDialog).toHaveBeenCalledWith(expect.objectContaining({
      event: component.comparisonItems()[1].event,
      persistEvent: component.comparisonItems()[1].event,
      user,
      initialSelection: component.comparisonItems()[1].event.getActivities().slice(0, 2),
      hydrateStreamsForGeneration: true,
    }));
    expect(benchmarkFlowServiceMock.openBenchmarkReport).toHaveBeenCalledWith(expect.objectContaining({
      event: component.comparisonItems()[0].event,
      persistEvent: component.comparisonItems()[0].event,
      user,
      result: reportResult,
      hydrateStreamsForGeneration: true,
    }));
    const reportConfig = benchmarkFlowServiceMock.openBenchmarkReport.mock.calls[0][0];
    reportConfig.onEventTagsSaved?.(['firmware']);
    expect(component.comparisonItems()[0].benchmarkReviewTags).toEqual(['firmware']);
    expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(3);
  });

  it('updates saved comparison report metadata after an in-place benchmark run', async () => {
    const user = new User('user-1');

    const generatedResult = makeBenchmarkResult({
      referenceId: 'activity-1',
      testId: 'activity-2',
      referenceName: 'Garmin Edge',
      testName: 'Suunto Race',
      timestamp: new Date('2026-01-03T00:00:00.000Z'),
    });

    benchmarkFlowServiceMock.openBenchmarkSelectionDialog.mockImplementationOnce(async (config: { onResult?: (result: BenchmarkResult) => void }) => {
      config.onResult?.(generatedResult);
    });
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('draft-comparison', {
        title: 'Draft title',
      }),
    ]);

    await component.openComparison(component.comparisonItems()[0], true);

    const item = component.comparisonItems()[0];
    expect(item.hasReport).toBe(true);
    expect(item.reportCount).toBe(1);
    expect(item.event.benchmarkResults?.['activity-1_activity-2']).toBe(generatedResult);
    expect(item.event.benchmarkLatestAt).toBe(generatedResult.timestamp);
    expect(item.event.benchmarkDevices).toEqual(['garmin edge', 'suunto race']);
    expect(hapticsServiceMock.success).toHaveBeenCalled();
  });

  it('runs a benchmark from an empty metric cell with a loading state', async () => {
    const user = new User('user-1');
    let resolveFlow: (() => void) | null = null;

    const flowPromise = new Promise<void>((resolve) => {
      resolveFlow = resolve;
    });

    benchmarkFlowServiceMock.openBenchmarkSelectionDialog.mockReturnValueOnce(flowPromise);
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('draft-comparison', {
        title: 'Draft title',
        activities: [
          makeActivity('activity-1', {
            deviceName: 'Garmin Edge',
            activityType: 'Cycling',
          }),
          makeActivity('activity-2', {
            deviceName: 'Suunto Race',
            activityType: 'Cycling',
          }),
        ],
      }),
    ]);
    fixture.detectChanges();

    const metricButton = requireTestElement(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.mat-column-gnss .benchmark-summary-action'), HTMLButtonElement);
    expect(metricButton).toBeTruthy();
    expect(metricButton.getAttribute('title')).toContain('Run the benchmark report');
    expect(metricButton.textContent).toContain('Run');

    metricButton.click();
    fixture.detectChanges();

    expect(component.benchmarkingEventID()).toBe('draft-comparison');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.mat-column-gnss mat-progress-spinner')).toBeTruthy();
    expect(benchmarkFlowServiceMock.openBenchmarkSelectionDialog).toHaveBeenCalledWith(expect.objectContaining({
      event: component.comparisonItems()[0].event,
      persistEvent: component.comparisonItems()[0].event,
      user,
      initialSelection: component.comparisonItems()[0].event.getActivities().slice(0, 2),
      hydrateStreamsForGeneration: true,
    }));
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('run_report', {
      hasReport: false,
      reportCount: 0,
      filterActive: false,
      resultCount: 1,
    });

    await component.openComparison(component.comparisonItems()[0], true);
    expect(benchmarkFlowServiceMock.openBenchmarkSelectionDialog).toHaveBeenCalledTimes(1);

    resolveFlow?.();
    await flowPromise;
    await Promise.resolve();

    expect(component.benchmarkingEventID()).toBeNull();
  });

  it('reruns a benchmark from a legacy GNSS metric cell with missing mean fields', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('legacy-gnss-report', {
        title: 'Legacy GNSS report',
        activities: [
          makeActivity('activity-1', {
            deviceName: 'Garmin Edge',
            activityType: 'Cycling',
          }),
          makeActivity('activity-2', {
            deviceName: 'Suunto Race',
            activityType: 'Cycling',
          }),
        ],
        benchmarkResults: {
          'activity-1_activity-2': makeBenchmarkResult({
            referenceId: 'activity-1',
            testId: 'activity-2',
            metrics: {
              gnss: {
                cep50: 42.3,
                rmse: 42.6,
              },
            },
          }),
        },
      }),
    ]);
    fixture.detectChanges();

    const item = component.comparisonItems()[0];
    expect(item.gnssBenchmark.canRerunReport).toBe(true);
    expect(item.gnssBenchmark.title).toContain('Click to rerun the benchmark');

    const metricButton = requireTestElement(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.mat-column-gnss .benchmark-rerun-action'), HTMLButtonElement);
    expect(metricButton).toBeTruthy();
    expect(metricButton.textContent).toContain('Rerun');
    expect(metricButton.getAttribute('aria-label')).toContain('Rerun benchmark report');

    metricButton.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(benchmarkFlowServiceMock.openBenchmarkSelectionDialog).toHaveBeenCalledWith(expect.objectContaining({
      event: item.event,
      persistEvent: item.event,
      user,
      initialSelection: item.event.getActivities().slice(0, 2),
      hydrateStreamsForGeneration: true,
    }));
    expect(benchmarkFlowServiceMock.openBenchmarkReport).not.toHaveBeenCalled();
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('rerun_report', {
      hasReport: true,
      reportCount: 1,
      filterActive: false,
      resultCount: 1,
    });
    expect(hapticsServiceMock.selection).toHaveBeenCalled();
  });

  it('keeps row loading feedback active while benchmark generation callbacks are pending', async () => {
    const user = new User('user-1');

    let capturedConfig: {
      onGenerationStart?: () => void;
      onGenerationComplete?: (status: 'success' | 'failure', failureReason?: 'no_overlap' | 'unknown') => void;
    } | null = null;

    benchmarkFlowServiceMock.openBenchmarkSelectionDialog.mockImplementationOnce(async (config) => {
      capturedConfig = config;
    });
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('draft-comparison', {
        title: 'Draft title',
        activities: [
          makeActivity('activity-1', {
            deviceName: 'Garmin Edge',
            activityType: 'Cycling',
          }),
          makeActivity('activity-2', {
            deviceName: 'Suunto Race',
            activityType: 'Cycling',
          }),
        ],
      }),
    ]);

    await component.openBenchmarkFromMetricCell(component.comparisonItems()[0]);
    expect(component.benchmarkingEventID()).toBeNull();

    capturedConfig?.onGenerationStart?.();
    fixture.detectChanges();

    expect(component.benchmarkingEventID()).toBe('draft-comparison');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.mat-column-gnss mat-progress-spinner')).toBeTruthy();

    capturedConfig?.onGenerationComplete?.('failure');
    fixture.detectChanges();

    expect(component.benchmarkingEventID()).toBeNull();
    expect(hapticsServiceMock.warning).toHaveBeenCalled();
  });

  it('shows no-overlap benchmark failures as a comparison row error', async () => {
    const user = new User('user-1');

    let capturedConfig: {
      onGenerationStart?: () => void;
      onGenerationComplete?: (status: 'success' | 'failure', failureReason?: 'no_overlap' | 'unknown') => void;
    } | null = null;

    benchmarkFlowServiceMock.openBenchmarkSelectionDialog.mockImplementationOnce(async (config) => {
      capturedConfig = config;
      config.onGenerationStart?.();
      config.onGenerationComplete?.('failure', 'no_overlap');
    });
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('draft-comparison', {
        title: 'Draft title',
        activities: [
          makeActivity('activity-1', {
            deviceName: 'Garmin Edge',
            activityType: 'Cycling',
          }),
          makeActivity('activity-2', {
            deviceName: 'Suunto Race',
            activityType: 'Cycling',
          }),
        ],
      }),
    ]);

    await component.openComparison(component.comparisonItems()[0], true);
    fixture.detectChanges();

    let item = component.comparisonItems()[0];
    expect(item.statusLabel).toBe('No time overlap');
    expect(item.statusIcon).toBe('error');
    expect(item.statusState).toBe('error');
    expect(item.statusTitle).toContain('Last benchmark attempt failed');
    expect(item.statusTitle).toContain('Activities do not overlap in time.');
    const statusCell = requireTestElement(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.mat-column-status .status-cell'), HTMLElement);
    expect(statusCell.classList.contains('status-cell--error')).toBe(true);
    expect(statusCell.textContent).toContain('No time overlap');
    expect(statusCell.getAttribute('title')).toContain('Choose overlapping activities');
    expect(hapticsServiceMock.warning).toHaveBeenCalled();

    capturedConfig?.onGenerationStart?.();
    fixture.detectChanges();

    item = component.comparisonItems()[0];
    expect(item.statusLabel).toBe('Draft');
    expect(item.statusState).toBe('draft');
  });

  it('filters and paginates server-ordered previous comparison rows', async () => {
    profileReadState.set({ status: 'loading', uid: 'user-1' });
    component.comparisons.set([
      makeComparisonEvent('new-ready', {
        title: 'New ready',
        description: 'Race file',
        startDate: new Date('2026-01-03T00:00:00.000Z'),
        sourceFilesCount: 4,
        benchmarkResults: { 'a_b': { score: 90 } },
      }),
      makeComparisonEvent('middle-ready', {
        title: 'Middle ready',
        description: 'Review file',
        startDate: new Date('2026-01-02T00:00:00.000Z'),
        sourceFilesCount: 3,
        benchmarkResults: { 'c_d': { score: 85 }, 'e_f': { score: 80 } },
      }),
      makeComparisonEvent('older-draft', {
        title: 'Older draft',
        description: 'Lab test',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        sourceFilesCount: 2,
      }),
    ]);
    fixture.detectChanges();

    expect(component.sortedComparisonItems().map(item => item.id)).toEqual([
      'new-ready',
      'middle-ready',
      'older-draft',
    ]);
    expect(component.displayedComparisonColumns).not.toContain('activities');
    expect(component.displayedComparisonColumns.indexOf('sharing')).toBeLessThan(
      component.displayedComparisonColumns.indexOf('actions'),
    );

    const tableHeaders = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('th'))
      .map(header => header.textContent?.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    expect(tableHeaders).not.toContain('Activities');
    const template = readFileSync('src/app/components/tools/tools-compare-page.component.html', 'utf8');
    const sortHeaderColumns = [...template.matchAll(/mat-sort-header="([^"]+)"/g)].map(match => match[1]);
    expect(sortHeaderColumns).toEqual(['date']);

    component.comparisonTotalCount.set(50);
    expect(component.comparisonResultSummary()).toBe('3 of 50 loaded');

    expect(component.comparisonPage()).toEqual({
      pageIndex: 0,
      pageSize: 25,
    });
    expect(component.comparisonPageSizeOptions).toEqual([10, 25, 50, 100]);

    component.comparisonPage.set({ pageIndex: 0, pageSize: 1 });
    await component.onComparisonPageChange({ pageIndex: 1, pageSize: 1, length: 3, previousPageIndex: 0 });
    expect(component.paginatedComparisonItems().map(item => item.id)).toEqual(['middle-ready']);
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('page', {
      pageIndex: 1,
      pageSize: 1,
      filterActive: false,
      resultCount: 3,
    });

    component.updateComparisonFilter('race');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['new-ready']);
    expect(component.comparisonResultSummary()).toBe('1 of 3 loaded comparisons');
    expect(component.comparisonPage().pageIndex).toBe(0);
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('filter', {
      status: 'applied',
      filterActive: true,
      resultCount: 1,
    });
    expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
  });

  it('marks public saved comparisons as shared and filters loaded rows by shared text', () => {
    profileReadState.set({ status: 'loading', uid: 'user-1' });
    component.comparisons.set([
      makeComparisonEvent('public-comparison', {
        title: 'Public comparison',
        privacy: 'public',
      }),
      makeComparisonEvent('private-comparison', {
        title: 'Private comparison',
        privacy: 'private',
      }),
    ]);

    const publicItem = component.comparisonItems().find(item => item.id === 'public-comparison');
    const privateItem = component.comparisonItems().find(item => item.id === 'private-comparison');
    expect(publicItem).toEqual(expect.objectContaining({
      isShared: true,
      sharingLabel: 'Shared',
    }));
    expect(publicItem?.sharingTitle).toContain('Anyone with the link can view this saved comparison');
    expect(privateItem).toEqual(expect.objectContaining({
      isShared: false,
      sharingLabel: '',
      sharingTitle: '',
    }));

    component.comparisonFilter.set('shared');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['public-comparison']);

    component.comparisonFilter.set('public');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['public-comparison']);
  });

  it('renders shared state cells for saved comparison rows', () => {
    const user = new User('user-1');
    seedWorkspace(user);
    component.comparisons.set([
      makeComparisonEvent('public-comparison', {
        title: 'Public comparison',
        privacy: 'public',
      }),
      makeComparisonEvent('private-comparison', {
        title: 'Private comparison',
        privacy: 'private',
      }),
    ]);

    fixture.detectChanges();

    const sharingCells = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.sharing-cell'));
    const publicCell = sharingCells.find(cell => cell.textContent?.includes('Shared'));
    const privateCell = sharingCells.find(cell => cell.getAttribute('aria-label') === 'Not shared');
    expect(publicCell?.textContent).toContain('Shared');
    expect(publicCell?.getAttribute('aria-label')).toContain('Anyone with the link can view this saved comparison');
    expect(privateCell?.textContent?.trim()).toBe('-');
  });

  it('reloads saved comparison pages when date sort changes', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    comparisonServiceMock.getBenchmarkComparisonCount.mockClear();
    comparisonServiceMock.getBenchmarkComparisonPage.mockClear();

    await component.onComparisonSortChange({ active: 'date', direction: 'asc' });

    expect(component.comparisonSort()).toEqual({ active: 'date', direction: 'asc' });
    expect(component.comparisonPage()).toEqual({ pageIndex: 0, pageSize: 25 });
    expect(comparisonServiceMock.getBenchmarkComparisonCount).toHaveBeenCalledWith(user);
    expect(comparisonServiceMock.getBenchmarkComparisonPage).toHaveBeenCalledWith(user, {
      pageSize: 25,
      sort: { active: 'date', direction: 'asc' },
    });
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('sort', {
      sortColumn: 'date',
      sortDirection: 'asc',
      filterActive: false,
      resultCount: 0,
    });
  });

  it('ignores non-server-sortable comparison sort columns', async () => {
    await component.onComparisonSortChange({ active: 'title', direction: 'asc' });

    expect(component.comparisonSort()).toEqual({ active: 'date', direction: 'desc' });
    expect(analyticsServiceMock.logToolCompareSavedAction).not.toHaveBeenCalledWith(
      'sort',
      expect.objectContaining({ sortColumn: 'title' }),
    );
  });

  it('labels saved comparison filtering as scoped to loaded rows', async () => {
    userSubject.next(new User('user-1'));
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: 'Morning reference',
      }),
      makeComparisonEvent('comparison-2', {
        title: 'Evening candidate',
      }),
    ]);
    component.comparisonTotalCount.set(40);
    component.updateComparisonFilter('missing');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Filter loaded comparisons');
    expect(text).toContain('0 of 2 loaded comparisons');
    expect(text).toContain('No loaded comparisons match this filter');
    expect(component.comparisonPaginatorLength()).toBe(0);
  });

  it('uses the shared comparison-style table controls layout', () => {
    const styles = readFileSync('src/app/components/tools/tools-compare-page.component.scss', 'utf8');
    const sharedTableControls = readFileSync('src/styles/_table-controls.scss', 'utf8');

    expect(styles).toContain("@use '../../../styles/table-controls' as tableControls;");
    expect(styles).toContain('@include tableControls.comparisonTableControlsLayout();');
    expect(styles).toContain('@include bp.max-768 {');
    expect(sharedTableControls).toContain('.comparison-table-controls');
    expect(sharedTableControls).toContain('.comparison-table-actions');
    expect(sharedTableControls).toContain('.filter-field');
    expect(sharedTableControls).toContain('.facet-filter-field');
  });

  it('keeps saved comparison bulk actions within the horizontal scroller and allows page scrolling', () => {
    const styles = compile('src/app/components/tools/tools-compare-page.component.scss', { loadPaths: ['node_modules'] }).css;
    const tableShellStyles = styles.match(/\.comparison-table-shell\s*{(?<body>[^}]*)}/)?.groups?.['body'] ?? '';
    const selectionToolbarStyles = styles.match(/\.comparison-selection-toolbar\s*{(?<body>[^}]*)}/)?.groups?.['body'] ?? '';

    expect(styles).toContain('max-width: 100%;');
    expect(styles).toContain('min-width: 0;');
    expect(styles).toContain('overflow: auto;');
    expect(tableShellStyles).not.toContain('max-height');
    expect(tableShellStyles).not.toContain('overscroll-behavior: contain');
    expect(selectionToolbarStyles).toContain('position: sticky;');
    expect(selectionToolbarStyles).toContain('left: 0;');
    expect(selectionToolbarStyles).toContain('width: 100%;');
    expect(selectionToolbarStyles).toContain('justify-content: flex-start;');
    expect(selectionToolbarStyles).not.toContain('min-width');
  });

  it('uses the comparison fallback for an imported placeholder name and keeps meaningful titles', () => {
    userSubject.next(new User('user-1'));
    const placeholder = makeComparisonEvent('comparison-1', { title: ' New Event ' });
    const custom = makeComparisonEvent('comparison-2', { title: 'New Event training ride' });
    component.comparisons.set([placeholder, custom]);
    const rows = component.comparisonItems();
    const row = rows.find(item => item.id === 'comparison-1');
    expect(row?.title).toBe('Benchmark comparison');
    expect(row?.filterText.toLowerCase()).not.toContain('new event');
    expect(rows.find(item => item.id === 'comparison-2')?.title).toBe('New Event training ride');
    expect(placeholder.name).toBe(' New Event ');
  });

  it('exposes the full previous comparison title when the table truncates it', () => {
    const fullTitle = 'Benchmark comparison: morning-device-reference.fit vs evening-device-candidate.gpx';
    userSubject.next(new User('user-1'));
    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: fullTitle,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);
    fixture.detectChanges();

    const titleCell = requireTestElement(fixture.nativeElement.querySelector('.title-cell'), HTMLElement);
    expect(titleCell.getAttribute('title')).toBe(fullTitle);
  });

  it('shows previous comparison devices with filtering and tooltip text', () => {
    userSubject.next(new User('user-1'));
    component.comparisons.set([
      makeComparisonEvent('report-devices', {
        title: 'Report devices',
        benchmarkResults: {
          pair: {
            referenceName: 'Garmin Forerunner 265',
            testName: 'COROS PACE 3',
          },
        },
      }),
      makeComparisonEvent('metadata-devices', {
        title: 'Metadata devices',
        benchmarkDevices: ['suunto race'],
      }),
      makeComparisonEvent('unknown-devices', {
        title: 'Unknown devices',
      }),
    ]);
    fixture.detectChanges();

    expect(component.comparisonItems().map(item => ({
      id: item.id,
      devicesLabel: item.devicesLabel,
    }))).toEqual([
      { id: 'report-devices', devicesLabel: 'Garmin Forerunner 265, COROS PACE 3' },
      { id: 'metadata-devices', devicesLabel: 'Suunto Race' },
      { id: 'unknown-devices', devicesLabel: 'Devices unknown' },
    ]);

    const devicesCell = requireTestElement(fixture.nativeElement.querySelector('.devices-cell'), HTMLElement);
    expect(devicesCell.getAttribute('title')).toBe('Garmin Forerunner 265, COROS PACE 3');

    component.updateComparisonFilter('pace 3');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['report-devices']);
  });

  it('shows per-device activity type, distance, ascent, and descent summaries', () => {
    const user = new User('user-1');
    (user as User & { settings: { unitSettings: null } }).settings = { unitSettings: null };
    userSubject.next(user);
    component.comparisons.set([
      makeComparisonEvent('long-course', {
        title: 'Long course',
        activities: [
          makeActivity('activity-1', {
            deviceName: 'Garmin Edge',
            swInfo: '3130',
            activityType: 'Cycling',
            distance: 10000,
            ascent: 120,
            descent: 118,
          }),
          makeActivity('activity-2', {
            deviceName: 'Suunto Race',
            activityType: 'Cycling',
            distance: 10020,
            ascent: 121,
            descent: 117,
          }),
        ],
      }),
      makeComparisonEvent('short-course', {
        title: 'Short course',
        activities: [
          makeActivity('activity-3', {
            deviceName: 'Polar Vantage',
            activityType: 'Running',
            distance: 5000,
            ascent: 30,
            descent: 28,
          }),
        ],
      }),
      makeComparisonEvent('unknown-course', {
        title: 'Unknown course metrics',
        activities: [
          makeActivity('activity-4', {
            deviceName: 'Wahoo ELEMNT',
            activityType: 'Cycling',
          }),
        ],
      }),
    ]);
    fixture.detectChanges();

    const longCourse = component.comparisonItems().find(item => item.id === 'long-course');
    expect(longCourse?.activitySummaries.map(summary => summary.id)).toEqual(['activity-1-0', 'activity-2-1']);
    expect(longCourse?.activityTypesLabel).toBe('Cycling');
    expect(longCourse?.activitySummaries.map(summary => ({
      deviceLabel: summary.deviceLabel,
      deviceColor: summary.deviceColor,
      activityTypeLabel: summary.activityTypeLabel,
      activityTypeIconValue: summary.activityTypeIconValue,
      distanceLabel: summary.distanceLabel,
      ascentLabel: summary.ascentLabel,
      descentLabel: summary.descentLabel,
    }))).toEqual([
      {
        deviceLabel: 'Garmin Edge 3130',
        deviceColor: '#123456',
        activityTypeLabel: 'Cycling',
        activityTypeIconValue: 'Cycling',
        distanceLabel: '10.00 km',
        ascentLabel: '120 m',
        descentLabel: '118 m',
      },
      {
        deviceLabel: 'Suunto Race',
        deviceColor: '#abcdef',
        activityTypeLabel: 'Cycling',
        activityTypeIconValue: 'Cycling',
        distanceLabel: '10.02 km',
        ascentLabel: '121 m',
        descentLabel: '117 m',
      },
    ]);

    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('Distance');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('Ascent');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('Descent');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('Garmin Edge 3130');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).toContain('10.02 km');

    const deviceLines = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.device-summary-line'))
      .map(line => ({
        label: line.querySelector('.device-name-label')?.textContent?.trim(),
        style: line.getAttribute('style') || '',
      }));

    expect(deviceLines).toContainEqual({ label: 'Garmin Edge 3130', style: '--device-accent-color: #123456;' });
    expect(deviceLines).toContainEqual({ label: 'Suunto Race', style: '--device-accent-color: #abcdef;' });
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.device-name-swatch').length).toBeGreaterThanOrEqual(2);

    const sportTypeLines = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.summary-type-line'))
      .map(line => line.querySelector('.summary-type-value')?.textContent?.trim());

    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.summary-type-device')).toBeNull();
    expect(sportTypeLines).toContain('Cycling');
    expect(sportTypeLines).toContain('Running');
    const activityTypeIcons = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.summary-type-line app-activity-type-icon'));
    expect(activityTypeIcons.length).toBeGreaterThanOrEqual(4);
    const firstActivityTypeIconStyle = activityTypeIcons[0].querySelector('mat-icon')?.getAttribute('style') || '';
    expect(firstActivityTypeIconStyle).toContain('var(--qs-icon-size-sm)');
    expect(firstActivityTypeIconStyle.toLowerCase()).toMatch(/#16b4ea|rgb\(22,\s*180,\s*234\)/);
    expect(eventColorServiceMock.getColorForActivityTypeByActivityTypeGroup).toHaveBeenCalled();
    expect(longCourse?.activityTypesTitle).toBe('Cycling');
    expect(longCourse?.distanceTitle).toContain('Suunto Race: 10.02 km');

    component.updateComparisonFilter('cycling');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['long-course', 'unknown-course']);

    expect(component.comparisonDeviceFilterOptions().map(option => option.label)).toEqual([
      'Garmin Edge 3130',
      'Polar Vantage',
      'Suunto Race',
      'Wahoo ELEMNT',
    ]);
    expect(component.comparisonActivityTypeFilterOptions().map(option => option.label)).toEqual([
      'Cycling',
      'Running',
    ]);

    component.updateComparisonFilter('');
    component.updateComparisonDeviceFilter('Suunto Race');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['long-course']);

    component.updateComparisonDeviceFilter('');
    component.updateComparisonActivityTypeFilter('Running');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['short-course']);
  });

  it('shows benchmark GNSS, heart-rate, and altitude metrics with old-report fallbacks', () => {
    userSubject.next(new User('user-1'));
    component.comparisons.set([
      makeComparisonEvent('latest-report-metrics', {
        title: 'Latest report metrics',
        startDate: new Date('2026-01-03T00:00:00.000Z'),
        benchmarkResults: {
          older: makeBenchmarkResult({
            referenceName: 'Old Reference',
            testName: 'Old Test',
            timestamp: new Date('2026-01-01T00:00:00.000Z'),
            metrics: {
              gnss: {
                meanDeviation: 99,
                meanAbsoluteError: 99,
                cep50: 99,
                cep95: 99,
                maxDeviation: 99,
                rmse: 99,
                totalDistanceDifference: 99,
              },
              streamMetrics: {
                [DataHeartRate.type]: {
                  sourceA_mean: 120,
                  sourceB_mean: 140,
                  meanDeviation: 20,
                  pearsonCorrelation: 1,
                  meanAbsoluteError: 20,
                  rootMeanSquareError: 20,
                },
              },
            },
          }),
          latest: makeBenchmarkResult({
            referenceName: 'Garmin Forerunner 965',
            testName: 'Suunto Race',
            timestamp: new Date('2026-01-02T00:00:00.000Z'),
            metrics: {
              gnss: {
                meanDeviation: 2.4,
                meanAbsoluteError: 2.4,
                cep50: 1.8,
                cep95: 4,
                maxDeviation: 7,
                rmse: 3.3,
                totalDistanceDifference: 12,
              },
              streamMetrics: {
                HeartRate: {
                  sourceA_mean: 150,
                  sourceB_mean: 148,
                  meanDeviation: -2,
                  pearsonCorrelation: 0.98,
                  meanAbsoluteError: 4.2,
                  rootMeanSquareError: 5,
                },
                [DataAltitude.type]: {
                  sourceA_mean: 100,
                  sourceB_mean: 106.5,
                  meanDeviation: 6.5,
                  pearsonCorrelation: 0.97,
                  meanAbsoluteError: 8.4,
                  rootMeanSquareError: 9,
                },
              },
            },
          }),
        },
      }),
      makeComparisonEvent('old-stream-metrics', {
        title: 'Old stream metrics',
        startDate: new Date('2026-01-02T00:00:00.000Z'),
        benchmarkResults: {
          old: makeBenchmarkResult({
            timestamp: new Date('2026-01-01T00:00:00.000Z'),
            metrics: {
              gnss: {
                cep50: 5,
                cep95: 8,
                maxDeviation: 12,
                rmse: 7,
                totalDistanceDifference: 20,
              },
              streamMetrics: {
                [DataHeartRate.type]: {
                  sourceA_mean: 120,
                  sourceB_mean: 123,
                  pearsonCorrelation: 0.98,
                  meanAbsoluteError: 5,
                  rootMeanSquareError: 6,
                },
                [DataAltitude.type]: {
                  sourceA_mean: 100,
                  sourceB_mean: 95,
                  pearsonCorrelation: 0.95,
                  meanAbsoluteError: 6,
                  rootMeanSquareError: 7,
                },
              },
            },
          }),
        },
      }),
      makeComparisonEvent('draft-no-report', {
        title: 'Draft no report',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);
    fixture.detectChanges();

    const latest = component.comparisonItems().find(item => item.id === 'latest-report-metrics');
    expect(latest?.gnssBenchmark.lines.map(line => `${line.label} ${line.value}`)).toEqual([
      'MD 2.4 m',
      'MAE 2.4 m',
      'CEP50 1.8 m',
      'RMSE 3.3 m',
    ]);
    expect(latest?.heartRateBenchmark.lines.map(line => `${line.label} ${line.value}`)).toEqual([
      'MD -2 bpm',
      'MAE 4 bpm',
    ]);
    expect(latest?.altitudeBenchmark.lines.map(line => `${line.label} ${line.value}`)).toEqual([
      'MD +6.5 m',
      'MAE 8.4 m',
    ]);
    expect(latest?.gnssBenchmark.color).toBe(AppColors.Orange);
    expect(latest?.gnssBenchmark.severityLabel).toBe('moderate error');
    expect(latest?.gnssBenchmark.dominantLineLabel).toBe('MAE');
    expect(latest?.gnssBenchmark.canRerunReport).toBe(false);
    expect(latest?.heartRateBenchmark.color).toBe(AppColors.Orange);
    expect(latest?.altitudeBenchmark.color).toBe(AppColors.Red);
    expect(latest?.altitudeBenchmark.severityLabel).toBe('high error');
    expect(latest?.benchmarkPairLabel).toBe('Garmin Forerunner 965 -> Suunto Race');
    expect(latest?.reportTitle).toContain('Benchmark pair: Garmin Forerunner 965 -> Suunto Race.');
    expect(latest?.gnssBenchmark.title).toContain('Showing latest of 2 reports.');
    expect(latest?.gnssBenchmark.title).toContain('Benchmark pair: Garmin Forerunner 965 -> Suunto Race.');
    expect(latest?.gnssBenchmark.title).toContain('Color: moderate error (MAE 2.4 m; green <=2, orange <=5, red >5).');

    const old = component.comparisonItems().find(item => item.id === 'old-stream-metrics');
    expect(old?.gnssBenchmark.lines.map(line => `${line.label} ${line.value}`)).toEqual([
      'MD -',
      'MAE -',
      'CEP50 5 m',
      'RMSE 7 m',
    ]);
    expect(old?.gnssBenchmark.sortValue).toBe(5);
    expect(old?.gnssBenchmark.color).toBe(AppColors.Orange);
    expect(old?.gnssBenchmark.dominantLineLabel).toBe('CEP50');
    expect(old?.gnssBenchmark.title).toContain('MD/MAE are unavailable for older GNSS reports');
    expect(old?.gnssBenchmark.canRerunReport).toBe(true);
    expect(old?.heartRateBenchmark.lines.map(line => `${line.label} ${line.value}`)).toEqual([
      'MD +3 bpm',
      'MAE 5 bpm',
    ]);
    expect(old?.altitudeBenchmark.lines.map(line => `${line.label} ${line.value}`)).toEqual([
      'MD -5 m',
      'MAE 6 m',
    ]);
    expect(old?.heartRateBenchmark.color).toBe(AppColors.Orange);
    expect(old?.altitudeBenchmark.color).toBe(AppColors.Red);

    const draft = component.comparisonItems().find(item => item.id === 'draft-no-report');
    expect(draft?.gnssBenchmark.color).toBeNull();
    expect(draft?.gnssBenchmark.severityLabel).toBe('missing');
    expect(draft?.gnssBenchmark.title).toBe(
      'No benchmark report yet. Run the benchmark report from this row to generate GNSS, heart-rate, and altitude metrics.',
    );
    expect(draft?.heartRateBenchmark.title).toBe(draft?.gnssBenchmark.title);
    expect(draft?.altitudeBenchmark.title).toBe(draft?.gnssBenchmark.title);

    const text = requireTestElement(fixture.nativeElement, HTMLElement).textContent;
    expect(text).toContain('GNSS');
    expect(text).toContain('HR');
    expect(text).toContain('Alt');
    expect(text).toContain('CEP50');
    expect(text).toContain('Rerun');
    expect(text).toContain('+6.5 m');
    expect(text).toContain('Garmin Forerunner 965 -> Suunto Race');
    const renderedGnssCells = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.mat-column-gnss .benchmark-summary-stack'));
    expect(renderedGnssCells.map(cell => cell.getAttribute('data-severity'))).toEqual([
      'moderate error',
      'moderate error',
      'missing',
    ]);

    component.updateComparisonFilter('mae');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual([
      'latest-report-metrics',
      'old-stream-metrics',
    ]);
  });

  it('opens the device color editor from the page header and device dot', async () => {
    const user = new User('user-1');
    eventColorServiceMock.getActivityColor.mockImplementation((_activities, activity) =>
      activity?.getID?.() === 'activity-1' ? '#FF00FF' : '#16B4EA',
    );
    seedWorkspace(user);
    component.comparisons.set([
      makeComparisonEvent('long-course', {
        title: 'Long course',
        activities: [
          makeActivity('activity-1', {
            deviceName: 'Garmin Edge',
            swInfo: '3129',
            activityType: 'Cycling',
          }),
        ],
      }),
    ]);
    const dialogOpenSpy = vi.spyOn((component as any).dialog, 'open').mockReturnValue({ afterClosed: () => of(false) } as any);
    fixture.detectChanges();

    const colorButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
      .find(button => button.textContent?.includes('Device colors'));

    expect(colorButton?.disabled).toBe(false);
    expect(colorButton?.closest('.workspace-header-actions')).not.toBeNull();
    expect(colorButton?.closest('.comparison-table-controls')).toBeNull();
    colorButton?.dispatchEvent(new Event('click'));

    await vi.waitFor(() => {
      expect(dialogOpenSpy).toHaveBeenCalledWith(DeviceColorPreferencesDialogComponent, {
        width: 'min(40rem, calc(100vw - 32px))',
        maxWidth: 'calc(100vw - 32px)',
        data: {
          devices: [
            {
              key: 'garmin edge',
              label: 'Garmin Edge 3129',
              automaticColor: '#123456',
            },
          ],
          initialDeviceKey: null,
        },
      });
    });

    dialogOpenSpy.mockClear();
    const deviceDotButton = requireTestElement(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.device-color-trigger'), HTMLButtonElement);
    deviceDotButton.click();

    await vi.waitFor(() => {
      expect(dialogOpenSpy).toHaveBeenCalledWith(DeviceColorPreferencesDialogComponent, {
        width: 'min(40rem, calc(100vw - 32px))',
        maxWidth: 'calc(100vw - 32px)',
        data: {
          devices: [
            {
              key: 'garmin edge',
              label: 'Garmin Edge 3129',
              automaticColor: '#123456',
            },
          ],
          initialDeviceKey: 'garmin edge',
        },
      });
    });
    expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
  });

  it('filters loaded comparisons by review tags and saves row tag edits', async () => {
    const user = new User('user-1');

    const firmwareEvent = makeComparisonEvent('firmware-comparison', {
      title: 'Firmware comparison',
      benchmarkReviewTags: ['Firmware'],
    });

    const routeEvent = makeComparisonEvent('route-comparison', {
      title: 'Route comparison',
      benchmarkReviewTags: ['Route'],
    });

    const untaggedEvent = makeComparisonEvent('untagged-comparison', {
      title: 'Untagged comparison',
    });

    seedWorkspace(user);
    component.comparisons.set([firmwareEvent, routeEvent, untaggedEvent]);
    fixture.detectChanges();

    expect(component.displayedComparisonColumns.indexOf('tags')).toBeLessThan(
      component.displayedComparisonColumns.indexOf('devices'),
    );

    const tagButtonLabels = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.tags-summary-button'))
      .map(button => button.textContent?.replace(/\s+/g, ' ').trim() || '');

    expect(tagButtonLabels).toEqual(expect.arrayContaining([
      expect.stringContaining('Firmware'),
      expect.stringContaining('Route'),
      expect.stringContaining('Add tags'),
    ]));

    expect(component.comparisonTagFilterOptions()).toEqual([
      { value: 'Firmware', label: 'Firmware' },
      { value: 'Route', label: 'Route' },
    ]);

    component.updateComparisonTagFilter('Firmware');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['firmware-comparison']);

    component.updateComparisonTagFilter('');

    let dialogData: any;
    const afterClosed$ = new Subject<string[] | null>();

    const dialogOpenSpy = vi.spyOn(component['dialog'], 'open').mockImplementationOnce((_component, config) => {
      dialogData = config.data;

      return { afterClosed: () => afterClosed$ } as any;
    });

    const editPromise = component.openBenchmarkReviewTagsDialog(component.comparisonItems()[0]);
    await vi.waitFor(() => expect(dialogData).toBeTruthy());
    const savedTags = await dialogData.save([' review ']);
    afterClosed$.next(savedTags);
    afterClosed$.complete();
    await editPromise;

    expect(dialogOpenSpy).toHaveBeenCalledWith(BenchmarkReviewTagsDialogComponent, expect.objectContaining({
      width: 'min(34rem, calc(100vw - 32px))',
      data: expect.objectContaining({
        title: 'Comparison tags',
        tags: ['Firmware'],
        suggestions: ['Firmware', 'Route'],
      }),
    }));
    expect(benchmarkReviewServiceMock.saveEventTags).toHaveBeenCalledWith(
      user,
      firmwareEvent,
      [' review '],
      ['Firmware'],
    );
    expect(firmwareEvent.tags).toEqual(['review']);
    expect(firmwareEvent.benchmarkReviewTags).toBeUndefined();
    expect(component.comparisonItems()[0].benchmarkReviewTags).toEqual(['review']);
    expect(hapticsServiceMock.success).toHaveBeenCalled();
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('tags_save', {
      hasReport: false,
      reportCount: 0,
      filterActive: false,
      resultCount: 3,
      status: 'success',
      tagCount: 1,
    });
  });

  it('keeps the active tag filter aligned when a comparison tag is recased', () => {
    const firmwareEvent = makeComparisonEvent('firmware-comparison', {
      title: 'Firmware comparison',
      benchmarkReviewTags: ['Firmware'],
    });

    component.comparisons.set([firmwareEvent]);

    component.updateComparisonTagFilter('firmware');
    expect(component.comparisonTagFilter()).toBe('Firmware');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['firmware-comparison']);

    component['updateComparisonEventInLoadedRows']('firmware-comparison', (event: AppEventInterface) => {
      event.tags = ['firmware'];

      return event;
    });

    expect(component.comparisonTagFilterOptions()).toEqual([{ value: 'firmware', label: 'firmware' }]);
    expect(component.comparisonTagFilter()).toBe('firmware');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['firmware-comparison']);

    component['updateComparisonEventInLoadedRows']('firmware-comparison', (event: AppEventInterface) => {
      event.tags = [];

      return event;
    });

    expect(component.comparisonTagFilter()).toBe('');
    expect(component.filteredComparisonItems().map(item => item.id)).toEqual(['firmware-comparison']);
  });

  it('renders dashboard-style icons in previous comparison table headers', () => {
    const user = new User('user-1');
    seedWorkspace(user);
    component.comparisons.set([
      makeComparisonEvent('header-icons', {
        title: 'Header icons',
        sourceFilesCount: 2,
        activities: [
          makeActivity('activity-1', {
            deviceName: 'Garmin Edge',
            activityType: 'Cycling',
          }),
          makeActivity('activity-2', {
            deviceName: 'Suunto Race',
            activityType: 'Cycling',
          }),
        ],
      }),
    ]);

    fixture.detectChanges();

    const headerLabels = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('th .comparison-header-label'));
    const headerTexts = headerLabels.map(header => header.textContent?.replace(/\s+/g, ' ').trim() || '');
    expect(headerTexts).toEqual(expect.arrayContaining([
      expect.stringContaining('Date'),
      expect.stringContaining('Title'),
      expect.stringContaining('Devices'),
      expect.stringContaining('Type'),
      expect.stringContaining('Distance'),
      expect.stringContaining('Ascent'),
      expect.stringContaining('Descent'),
      expect.stringContaining('GNSS'),
      expect.stringContaining('HR'),
      expect.stringContaining('Alt'),
      expect.stringContaining('Description'),
      expect.stringContaining('Tags'),
      expect.stringContaining('Files'),
      expect.stringContaining('Status'),
      expect.stringContaining('Reports'),
      expect.stringContaining('Shared'),
      expect.stringContaining('Actions'),
    ]));

    const headerIcons = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('th .comparison-header-label mat-icon'))
      .map(icon => icon.textContent?.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    expect(headerIcons).toEqual(expect.arrayContaining([
      'date_range',
      'badge',
      'watch',
      'filter_none',
      'route',
      'elevation',
      'satellite_alt',
      'ecg_heart',
      'landscape',
      'font_download',
      'sell',
      'attach_file',
      'task_alt',
      'analytics',
      'public',
      'more_horiz',
    ]));
  });

  it('keeps the saved reference/test selection when reparsed comparison activities are reordered', () => {
    const activities = ['third', 'test', 'ref'].map(id => ({ getID: () => id }));

    const event = { getActivities: () => activities, benchmarkResults: { pair: {
      referenceId: 'ref', testId: 'test', timestamp: new Date(), requiresRegeneration: true,
    } } } as any;

    expect(component['resolveBenchmarkInitialSelection'](event)).toEqual([activities[2], activities[1]]);
  });

  it('shows retained reports as requiring regeneration and offers rerun for every metric', () => {
    const result = {
      referenceId: 'old-a', testId: 'old-b', timestamp: new Date(), requiresRegeneration: true,
      metrics: { gnss: null, streamMetrics: {} },
    };

    const event = {
      getID: () => 'retained-report', getActivities: () => [], startDate: new Date(),
      benchmarkResults: { 'old-a_old-b': result },
    } as any;

    const row = component['toComparisonListItem'](event);
    expect(row.hasReport).toBe(true);
    expect(row.statusLabel).toBe('Regeneration required');

    for (const metric of [row.gnssBenchmark, row.heartRateBenchmark, row.altitudeBenchmark]) {
      expect(metric.isPlaceholder).toBe(true);
      expect(metric.canRerunReport).toBe(true);
    }
  });

  it('resolves per-device sport types from activity stats and raw activity type aliases', () => {
    const roadRunning = (ActivityTypes as Record<string, string>).RoadRunning ?? ActivityTypes.Running;
    const user = new User('user-1');
    userSubject.next(user);
    const cyclingActivityTypes = new DataActivityTypes([ActivityTypes.Cycling]);

    component.comparisons.set([
      makeComparisonEvent('mixed-source-types', {
        title: 'Mixed source types',
        activities: [
          {
            getID: () => 'activity-stat-type',
            creator: {
              name: 'Garmin Edge',
            },
            getStat: (type: string) => type === DataActivityTypes.type ? cyclingActivityTypes : null,
          },
          {
            getID: () => 'activity-raw-type',
            creator: {
              name: 'Suunto Race',
            },
            type: 'running_road',
            getStat: () => null,
          },
        ],
      }),
    ]);
    fixture.detectChanges();

    const item = component.comparisonItems()[0];
    expect(item.activityTypesLabel).toBe(`Cycling, ${roadRunning}`);
    expect(item.activitySummaries.map(summary => ({
      deviceLabel: summary.deviceLabel,
      activityTypeLabel: summary.activityTypeLabel,
    }))).toEqual([
      { deviceLabel: 'Garmin Edge', activityTypeLabel: 'Cycling' },
      { deviceLabel: 'Suunto Race', activityTypeLabel: roadRunning },
    ]);

    const sportTypeLines = Array.from(requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.summary-type-line'))
      .map(line => line.querySelector('.summary-type-value')?.textContent?.trim());

    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.summary-type-device')).toBeNull();
    expect(sportTypeLines).toContain('Cycling');
    expect(sportTypeLines).toContain(roadRunning);
    expect(item.activityTypesTitle).toBe(`Cycling\n${roadRunning}`);
  });

  it.each(['default', 'imperial'])('shows per-recording RMSSD without extra reads for %s unit preferences', async preference => {
    const user = new User('user-1');
    user.settings = { ...user.settings, unitSettings: {
      ...getDefaultUserUnitSettings(),
      ...(preference === 'imperial' ? { distanceUnits: DistanceUnits.Miles } : {}),
    } };
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    const getAllStreams = vi.fn(() => { throw new Error('Table must not inspect streams'); });
    component.comparisons.set([makeComparisonEvent('saved-rr', {
      activities: [
        { ...makeActivity('activity-1', { deviceName: 'Watch without RR', activityType: 'Running' }), getAllStreams },
        { ...makeActivity('activity-2', { deviceName: 'RR recording', activityType: 'Running',
          rrStats: [new DataRRRMSSD(8.14), new DataRRSDNN(37.2), new DataRRCoverage(100)],
        }), getAllStreams },
      ],
    })]);
    fixture.detectChanges();

    const row = component.comparisonItems()[0];
    expect(row.activitySummaries.map(summary => summary.rrLabel)).toEqual(['—', '8.1 ms']);
    expect(row.rrTitle).toContain('RR recording: RMSSD 8.1 ms');
    expect(row.hasRRStats).toBe(true);
    const lines = fixture.nativeElement.querySelectorAll('td.mat-column-rr .summary-line') as NodeListOf<HTMLElement>;
    expect(Array.from(lines, line => line.textContent?.trim())).toEqual(['—', '8.1 ms']);
    expect(lines[0].getAttribute('aria-label')).toContain('Watch without RR: No saved');
    expect(lines[1].getAttribute('aria-label')).toContain('RR recording: RMSSD');
    const headers = Array.from(fixture.nativeElement.querySelectorAll('th')) as HTMLElement[];
    expect(headers.findIndex(header => header.classList.contains('mat-column-rr')))
      .toBe(headers.findIndex(header => header.classList.contains('mat-column-heartRate')) + 1);
    expect(getAllStreams).not.toHaveBeenCalled();
    expect(processingServiceMock.addJob).not.toHaveBeenCalled();
    expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).not.toHaveBeenCalled();
    expect(eventServiceMock.getActivitiesOnceByEventWithOptions).not.toHaveBeenCalled();
    expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
  });

  it('preserves zero, rejects invalid saved HRV values and keeps a fallback for stats without RMSSD', () => {
    userSubject.next(new User('user-1'));
    component.comparisons.set([makeComparisonEvent('rr-states', { activities: [
      makeActivity('zero', { deviceName: 'Zero', activityType: 'Running', rrStats: [new DataRRRMSSD(0)] }),
      makeActivity('fallback', { deviceName: 'Artifact only', activityType: 'Running', rrStats: [new DataRRArtifactCount(0)] }),
      ...[NaN, Infinity, -1].map((value, index) => makeActivity(`invalid-${index}`, {
        deviceName: `Invalid ${index}`, activityType: 'Running',
        rrStats: [makeStat(DataRRRMSSD.type, value, 'incorrect display', 'incorrect unit'), makeStat(DataRRCoverage.type, 101, '101', '%')],
      })),
    ] })]);
    fixture.detectChanges();
    const summaries = component.comparisonItems()[0].activitySummaries;
    expect(summaries.map(summary => summary.rrLabel)).toEqual(['0.0 ms', 'Stats available', '—', '—', '—']);
    expect(summaries[1].rrTitle).toContain('RMSSD unavailable');
    expect(summaries.slice(2).every(summary => summary.rrStats.length === 0)).toBe(true);
  });

  it.each(['default', 'imperial'])('renders all saved RR metrics in a neutral dialog for %s preferences, excluding unavailable devices', async preference => {
    const user = new User('user-1');
    user.settings = { ...user.settings, unitSettings: {
      ...getDefaultUserUnitSettings(),
      ...(preference === 'imperial' ? { distanceUnits: DistanceUnits.Miles } : {}),
    } };
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    const stats = RR_METRICS.map(metric => DynamicDataLoader.getDataInstanceFromDataType(metric.type, 1));
    component.comparisons.set([makeComparisonEvent('rr-details', { title: 'Synthetic comparison', activities: [
      makeActivity('no-rr', { deviceName: 'No RR device', activityType: 'Cycling' }),
      makeActivity('activity-2', { deviceName: 'Recorded RR device', activityType: 'Cycling', rrStats: [
        ...stats.filter(stat => ![DataRRRMSSD.type, DataRRSDNN.type, DataRRArtifactPercentage.type, DataRRLongestGap.type].includes(stat.getType())),
        new DataRRRMSSD(8.14), new DataRRSDNN(37.2), new DataRRArtifactPercentage(0), new DataRRLongestGap(2.5),
      ] }),
    ] })]);
    fixture.detectChanges();
    const button = requireTestElement(fixture.nativeElement.querySelector('.rr-summary-button'), HTMLButtonElement);
    // Native keyboard activation belongs to the button, never to the row's open-details handler.
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(routerNavigateSpy).not.toHaveBeenCalled();
    button.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const overlay = overlayContainer.getContainerElement();

    try {
      expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(1);
      expect(overlay.querySelectorAll('.rr-dialog-source')).toHaveLength(1);
      expect(overlay.querySelector('.rr-dialog-device')?.textContent).toBe('Recorded RR device');
      expect(overlay.querySelectorAll('.rr-dialog-metric')).toHaveLength(20);

      const displayedMetrics = Array.from(overlay.querySelectorAll('.rr-dialog-metric'), metric => [
        metric.querySelector('dt')?.textContent?.trim(), metric.querySelector('dd')?.textContent?.trim(),
      ]);

      expect(displayedMetrics).toEqual(expect.arrayContaining([
        ['RMSSD', '8.1 ms'], ['SDNN', '37.2 ms'], ['Strap artifacts', '0.0 %'], ['Longest gap', '2.5 s'],
      ]));
      expect(overlay.textContent).toContain('HRV values do not measure device accuracy');
      expect(overlay.textContent).not.toContain('No RR device');
      expect(requireTestElement(overlay.querySelector('.rr-dialog-device'), HTMLElement).style.borderColor).toBe('rgb(171, 205, 239)');
      expect(routerNavigateSpy).not.toHaveBeenCalled();
      expect(benchmarkFlowServiceMock.openBenchmarkReport).not.toHaveBeenCalled();
      expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).not.toHaveBeenCalled();
      expect(processingServiceMock.addJob).not.toHaveBeenCalled();
      const close = Array.from(overlay.querySelectorAll('button')).find(candidate => candidate.textContent?.trim() === 'Close')!;
      close.click();
      fixture.detectChanges();
      expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
    } finally {
      TestBed.inject(MatDialog).closeAll();
      await fixture.whenStable();
    }
  });

  it('opens event details from the HRV dialog with one haptic and no benchmark generation', async () => {
    userSubject.next(new User('user-1'));
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([makeComparisonEvent('rr-event', { activities: [
      makeActivity('rr', { deviceName: 'RR device', activityType: 'Running', rrStats: [new DataRRRMSSD(12)] }),
    ] })]);
    fixture.detectChanges();
    requireTestElement(fixture.nativeElement.querySelector('.rr-summary-button'), HTMLButtonElement).click();
    fixture.detectChanges();

    try {
      const openDetails = Array.from(overlayContainer.getContainerElement().querySelectorAll('button'))
        .find(candidate => candidate.textContent?.trim() === 'Open event details')!;

      openDetails.click();
      fixture.detectChanges();
      await Promise.resolve();
      expect(routerNavigateSpy).toHaveBeenCalledExactlyOnceWith(['/user', 'user-1', 'event', 'rr-event'], { queryParams: undefined });
      expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
      expect(benchmarkFlowServiceMock.openBenchmarkSelectionDialog).not.toHaveBeenCalled();
      expect(benchmarkFlowServiceMock.openBenchmarkReport).not.toHaveBeenCalled();
    } finally {
      TestBed.inject(MatDialog).closeAll();
      await fixture.whenStable();
    }
  });

  it('keeps unavailable stats noninteractive and disabled/no-op HRV actions silent', () => {
    userSubject.next(new User('user-1'));
    component.comparisons.set([makeComparisonEvent('no-rr', { activities: [
      makeActivity('none', { deviceName: 'No RR', activityType: 'Cycling' }),
    ] })]);
    fixture.detectChanges();
    const dialog = vi.spyOn(TestBed.inject(MatDialog), 'open');
    expect(fixture.nativeElement.querySelector('td.mat-column-rr button')).toBeNull();
    component.openRRStats(component.comparisonItems()[0], null!);
    component.comparisons.set([makeComparisonEvent('with-rr', { activities: [
      makeActivity('rr', { deviceName: 'RR', activityType: 'Cycling', rrStats: [new DataRRRMSSD(12)] }),
    ] })]);
    component.bulkActionInProgress.set(true);
    fixture.detectChanges();
    const button = requireTestElement(fixture.nativeElement.querySelector('.rr-summary-button'), HTMLButtonElement);
    expect(button.disabled).toBe(true);
    button.click();
    component.openRRStats(component.comparisonItems()[0], null!);
    expect(dialog).not.toHaveBeenCalled();
    expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
  });

  it('hydrates previous comparison report rows cache-first when activity summaries are missing', async () => {
    const user = new User('user-1');

    const activity = {
      getID: () => 'activity-1',
      creator: {
        name: 'Garmin Edge Mtb',
        swInfo: '3130',
      },
      getStat: (type: string) => type === DataRRRMSSD.type ? new DataRRRMSSD(8.14) : null,
    };

    eventServiceMock.getActivitiesOnceByEventsWithOptions.mockReturnValueOnce(of(new Map([
      ['comparison-1', [activity]],
    ])));

    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: 'Activity-backed devices',
        benchmarkDevices: ['garmin edge mtb'],
        benchmarkResults: {
          pair: {
            referenceName: 'Garmin Edge Mtb',
            testName: 'Suunto Race',
          },
        },
      }),
    ]);
    fixture.detectChanges();

    await Promise.resolve();
    await Promise.resolve();

    expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).toHaveBeenCalledWith(
      user,
      ['comparison-1'],
      { preferCache: true, warmServer: false },
    );
    expect(eventServiceMock.getActivitiesOnceByEventWithOptions).not.toHaveBeenCalled();
    expect(component.comparisonItems()[0].devicesLabel).toContain('Garmin Edge Mtb 3130');
    expect(component.comparisonItems()[0].activitySummaries[0].deviceLabel).toBe('Garmin Edge Mtb 3130');
    expect(component.comparisonItems()[0].activitySummaries[0].rrLabel).toBe('8.1 ms');
    expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).toHaveBeenCalledTimes(1);
  });

  it('does not hydrate draft rows that already have event-level device metadata', async () => {
    const user = new User('user-1');

    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: 'Draft with metadata devices',
        benchmarkDevices: ['garmin edge mtb'],
      }),
    ]);
    fixture.detectChanges();

    await Promise.resolve();
    await Promise.resolve();

    expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).not.toHaveBeenCalled();
    expect(component.comparisonItems()[0].devicesLabel).toBe('Garmin Edge Mtb');
    expect(fixture.nativeElement.querySelector('td.mat-column-rr')?.textContent?.trim()).toBe('Not loaded');
    expect(component.comparisonItems()[0].rrTitle).toContain('have not been loaded');
  });

  it('does not repeatedly retry previous comparison activity summary hydration after a failed activity read', async () => {
    const user = new User('user-1');
    const readError = new Error('activity read failed');
    eventServiceMock.getActivitiesOnceByEventsWithOptions.mockImplementation(() => {
      throw readError;
    });

    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: 'Activity-backed devices',
      }),
    ]);
    fixture.detectChanges();

    await Promise.resolve();
    await Promise.resolve();

    component.updateComparisonFilter('activity');
    fixture.detectChanges();
    await Promise.resolve();
    component.updateComparisonFilter('');
    fixture.detectChanges();
    await Promise.resolve();

    expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).toHaveBeenCalledTimes(1);
    expect(loggerMock.warn).toHaveBeenCalledWith(
      '[ToolsComparePageComponent] Could not hydrate comparison activity summaries.',
      { eventIDs: ['comparison-1'], error: readError },
    );
  });

  it('batches visible activity summary hydration reads without duplicate pending requests', async () => {
    const user = new User('user-1');
    const activitiesByEvent$ = new Subject<Map<string, unknown[]>>();
    eventServiceMock.getActivitiesOnceByEventsWithOptions.mockReturnValueOnce(activitiesByEvent$);

    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: 'First activity-backed devices',
      }),
      makeComparisonEvent('comparison-2', {
        title: 'Second activity-backed devices',
      }),
    ]);
    fixture.detectChanges();
    await Promise.resolve();

    expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).toHaveBeenCalledTimes(1);
    expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).toHaveBeenCalledWith(
      user,
      ['comparison-1', 'comparison-2'],
      { preferCache: true, warmServer: false },
    );

    component.updateComparisonFilter('activity');
    fixture.detectChanges();
    await Promise.resolve();

    expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).toHaveBeenCalledTimes(1);

    activitiesByEvent$.next(new Map());
    activitiesByEvent$.complete();
    await Promise.resolve();
    expect(eventServiceMock.getActivitiesOnceByEventsWithOptions).toHaveBeenCalledTimes(1);
  });

  it('renders previous comparison descriptions as compact text until editing', async () => {
    userSubject.next(new User('user-1'));
    await Promise.resolve();
    await Promise.resolve();

    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: 'Comparison',
        description: 'Original note',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.description-display')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.description-editor')).toBeNull();
    expect(fixture.nativeElement.querySelector('.description-display mat-icon')).toBeNull();

    const editButton = requireTestElement(fixture.nativeElement.querySelector(
      'button[aria-label="Edit comparison description"]',
    ), HTMLButtonElement);

    expect(editButton.textContent).toContain('Original note');
    editButton.click();
    fixture.detectChanges();

    expect(component.editingDescriptionEventID()).toBe('comparison-1');
    expect(fixture.nativeElement.querySelector('.description-display')).toBeNull();
    expect(fixture.nativeElement.querySelector('.description-editor')).not.toBeNull();
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('description_edit', {
      hasReport: false,
      reportCount: 0,
      filterActive: false,
      resultCount: 1,
      hadDescription: true,
    });
  });

  it('renders missing comparison descriptions as an add note button', () => {
    userSubject.next(new User('user-1'));
    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: 'Comparison',
        description: '',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);
    fixture.detectChanges();

    const addButton = requireTestElement(fixture.nativeElement.querySelector(
      'button[aria-label="Add comparison description"]',
    ), HTMLButtonElement);

    expect(addButton.textContent?.trim()).toBe('Add note');
    expect(addButton.querySelector('mat-icon')).toBeNull();
  });

  it('saves previous comparison descriptions inline', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();

    const event = makeComparisonEvent('comparison-1', {
      title: 'Comparison',
      description: 'Original note',
      startDate: new Date('2026-01-01T00:00:00.000Z'),
    });

    component.comparisons.set([event]);
    const item = component.comparisonItems()[0];

    component.updateDescriptionDraft(item, 'Updated note');
    await component.saveDescription(component.comparisonItems()[0]);

    expect(eventServiceMock.updateEventProperties).toHaveBeenCalledWith(user, 'comparison-1', {
      description: 'Updated note',
    });
    expect(event.description).toBe('Updated note');
    expect(component.descriptionDrafts()).toEqual({});
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('description_save', {
      hasReport: false,
      reportCount: 0,
      filterActive: false,
      resultCount: 1,
      status: 'success',
      hadDescription: true,
    });
    expect(hapticsServiceMock.success).toHaveBeenCalled();
  });

  it('keeps comparison row data stable while editing description drafts', () => {
    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: 'Comparison',
        description: 'Original note',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);
    const itemBeforeDraft = component.comparisonItems()[0];

    component.updateDescriptionDraft(itemBeforeDraft, 'Draft note');

    expect(component.comparisonItems()[0]).toBe(itemBeforeDraft);
    expect(component.descriptionDrafts()).toEqual({ 'comparison-1': 'Draft note' });
  });

  it('does not save unchanged previous comparison descriptions', async () => {
    userSubject.next(new User('user-1'));
    component.comparisons.set([
      makeComparisonEvent('comparison-1', {
        title: 'Comparison',
        description: 'Original note',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ]);

    await component.saveDescription(component.comparisonItems()[0]);

    expect(eventServiceMock.updateEventProperties).not.toHaveBeenCalled();
  });

  it('reverts previous comparison description drafts when saving fails', async () => {
    userSubject.next(new User('user-1'));
    eventServiceMock.updateEventProperties.mockRejectedValueOnce(new Error('write failed'));

    const event = makeComparisonEvent('comparison-1', {
      title: 'Comparison',
      description: 'Original note',
      startDate: new Date('2026-01-01T00:00:00.000Z'),
    });

    component.comparisons.set([event]);

    component.updateDescriptionDraft(component.comparisonItems()[0], 'Failed note');
    await component.saveDescription(component.comparisonItems()[0]);

    expect(event.description).toBe('Original note');
    expect(component.descriptionDrafts()).toEqual({});
    expect(hapticsServiceMock.error).toHaveBeenCalled();
  });

  it('resets pagination after deleting a comparison from a later page', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    (component as any).dialog = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of(true),
      }),
    };
    component.comparisons.set([
      makeComparisonEvent('comparison-1'),
      makeComparisonEvent('comparison-2'),
      makeComparisonEvent('comparison-3'),
    ]);
    component.comparisonPage.set({ pageIndex: 0, pageSize: 2 });
    await component.onComparisonPageChange({ pageIndex: 1, pageSize: 2, length: 3, previousPageIndex: 0 });

    await component.deleteComparison(component.comparisonItems()[2]);

    expect(eventServiceMock.deleteAllEventData).toHaveBeenCalledWith(user, 'comparison-3');
    expect(component.comparisonPage().pageIndex).toBe(0);
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('delete', {
      hasReport: false,
      reportCount: 0,
      filterActive: false,
      resultCount: 3,
      status: 'confirmed',
    });
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('delete', {
      hasReport: false,
      reportCount: 0,
      filterActive: false,
      resultCount: 2,
      status: 'success',
    });
    expect(hapticsServiceMock.success).toHaveBeenCalled();
  });

  it('shares a saved comparison and copies the public comparison link', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    (component as any).dialog = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of(true),
      }),
    };
    component.comparisons.set([
      makeComparisonEvent('comparison-1', { privacy: 'private' }),
    ]);

    await component.shareComparisonLink(component.comparisonItems()[0]);

    expect(eventSharingServiceMock.setEventSharing).toHaveBeenCalledWith(user, 'comparison-1', true);
    expect(eventSharingServiceMock.copyShareUrl).toHaveBeenCalledWith('comparison', 'user-1', 'comparison-1');
    expect(component.comparisonItems()[0].event.privacy).toBe('public');
    expect(hapticsServiceMock.success).toHaveBeenCalled();
  });

  it('requires confirmation before sharing a saved comparison', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();

    const dialogOpen = vi.fn().mockReturnValue({
      afterClosed: () => of(false),
    });

    (component as any).dialog = {
      open: dialogOpen,
    };
    component.comparisons.set([
      makeComparisonEvent('comparison-1', { privacy: 'private' }),
    ]);

    await component.shareComparisonLink(component.comparisonItems()[0]);

    expect(dialogOpen).toHaveBeenCalledWith(ConfirmationDialogComponent, expect.objectContaining({
      data: expect.objectContaining({
        title: 'Share comparison publicly?',
        message: expect.stringContaining('every source-file object stored under this event folder'),
      }),
    }));
    expect(eventSharingServiceMock.setEventSharing).not.toHaveBeenCalled();
    expect(eventSharingServiceMock.copyShareUrl).not.toHaveBeenCalled();
    expect(component.comparisonItems()[0].event.privacy).toBe('private');
  });

  it('handles a lazy confirmation dialog failure without changing sharing', async () => {
    const user = new User('user-1');
    const dialogError = new Error('confirmation chunk unavailable');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    (component as any).dialog = {
      open: vi.fn(() => {
        throw dialogError;
      }),
    };
    const snackBarOpen = vi.spyOn(component['snackBar'], 'open');
    component.comparisons.set([
      makeComparisonEvent('comparison-1', { privacy: 'private' }),
    ]);

    await component.shareComparisonLink(component.comparisonItems()[0]);

    expect(loggerMock.error).toHaveBeenCalledWith(
      '[ToolsComparePageComponent] Failed to open confirmation dialog',
      dialogError,
    );
    expect(snackBarOpen).toHaveBeenCalledWith(
      'Could not open confirmation dialog.',
      undefined,
      { duration: 3000 },
    );
    expect(hapticsServiceMock.error).toHaveBeenCalled();
    expect(eventSharingServiceMock.setEventSharing).not.toHaveBeenCalled();
    expect(component.comparisonItems()[0].event.privacy).toBe('private');
  });

  it('copies an existing public comparison link without enabling sharing again', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    component.comparisons.set([
      makeComparisonEvent('comparison-1', { privacy: 'public' }),
    ]);

    await component.copyComparisonShareLink(component.comparisonItems()[0]);

    expect(eventSharingServiceMock.setEventSharing).not.toHaveBeenCalled();
    expect(eventSharingServiceMock.copyShareUrl).toHaveBeenCalledWith('comparison', 'user-1', 'comparison-1');
  });

  it('stops sharing a saved comparison', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    (component as any).dialog = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of(true),
      }),
    };
    eventSharingServiceMock.setEventSharing.mockResolvedValueOnce({
      eventID: 'comparison-1',
      privacy: 'private',
      publicEventUrl: '/share/event/user-1/comparison-1',
      publicComparisonUrl: '/share/comparison/user-1/comparison-1',
    });
    component.comparisons.set([
      makeComparisonEvent('comparison-1', { privacy: 'public' }),
    ]);

    await component.stopSharingComparison(component.comparisonItems()[0]);

    expect(eventSharingServiceMock.setEventSharing).toHaveBeenCalledWith(user, 'comparison-1', false);
    expect(component.comparisonItems()[0].event.privacy).toBe('private');
  });

  it('bulk deletes selected saved comparisons through event cleanup', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    (component as any).dialog = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of(true),
      }),
    };
    component.comparisons.set([
      makeComparisonEvent('comparison-1'),
      makeComparisonEvent('comparison-2'),
      makeComparisonEvent('comparison-3'),
    ]);
    component.comparisonTotalCount.set(3);

    component.toggleComparisonSelection(component.comparisonItems()[0], true);
    component.toggleComparisonSelection(component.comparisonItems()[1], true);
    await component.confirmDeleteSelectedComparisons();

    expect(eventServiceMock.deleteAllEventData).toHaveBeenCalledWith(user, 'comparison-1');
    expect(eventServiceMock.deleteAllEventData).toHaveBeenCalledWith(user, 'comparison-2');
    expect(component.comparisons().map(event => event.getID())).toEqual(['comparison-3']);
    expect(component.comparisonTotalCount()).toBe(1);
    expect(component.selectedComparisonIDs()).toEqual([]);
    expect(processingServiceMock.addJob).toHaveBeenCalledWith('process', 'Deleting selected comparisons...');
    expect(processingServiceMock.completeJob).toHaveBeenCalledWith('job-1', 'Deleted 2 comparisons.');
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('delete', {
      status: 'confirmed',
      filterActive: false,
      resultCount: 3,
      selectedCount: 2,
    });
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('delete', {
      status: 'success',
      filterActive: false,
      resultCount: 1,
      selectedCount: 2,
      deletedCount: 2,
      failedCount: 0,
    });
  });

  it('keeps failed rows selected after a partial bulk comparison delete', async () => {
    const user = new User('user-1');
    userSubject.next(user);
    await Promise.resolve();
    await Promise.resolve();
    (component as any).dialog = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of(true),
      }),
    };
    eventServiceMock.deleteAllEventData.mockImplementation((_user: User, eventID: string) => (
      eventID === 'comparison-2'
        ? Promise.reject(new Error('delete failed'))
        : Promise.resolve(true)
    ));
    component.comparisons.set([
      makeComparisonEvent('comparison-1'),
      makeComparisonEvent('comparison-2'),
      makeComparisonEvent('comparison-3'),
    ]);
    component.comparisonTotalCount.set(3);

    component.toggleVisibleComparisonSelection(true);
    await component.confirmDeleteSelectedComparisons();

    expect(component.comparisons().map(event => event.getID())).toEqual(['comparison-2']);
    expect(component.comparisonTotalCount()).toBe(1);
    expect(component.selectedComparisonIDs()).toEqual(['comparison-2']);
    expect(loggerMock.error).toHaveBeenCalledWith(
      '[ToolsComparePageComponent] Failed to delete selected comparison',
      { eventID: 'comparison-2' },
      expect.any(Error),
    );
    expect(processingServiceMock.completeJob).toHaveBeenCalledWith('job-1', 'Deleted 2 comparisons. Failed 1.');
    expect(analyticsServiceMock.logToolCompareSavedAction).toHaveBeenCalledWith('delete', {
      status: 'partial_success',
      filterActive: false,
      resultCount: 1,
      selectedCount: 3,
      deletedCount: 2,
      failedCount: 1,
    });
    expect(hapticsServiceMock.warning).toHaveBeenCalled();
  });

  it('uses source file metadata count fallbacks instead of showing fake zeroes for saved benchmarks', () => {
    component.comparisons.set([
      {
        getID: () => 'with-original-files',
        name: 'Original files',
        startDate: new Date('2026-01-03T00:00:00.000Z'),
        originalFiles: [
          { path: 'users/user-1/events/event-1/one.fit', startDate: new Date(), originalFilename: 'reference.fit' },
          { path: 'users/user-1/events/event-1/test-route.tcx', startDate: new Date() },
        ],
        getActivities: () => [{ getID: () => 'activity-1' }],
      } as any,
      {
        getID: () => 'unknown-counts',
        name: 'Unknown counts',
        startDate: new Date('2026-01-04T00:00:00.000Z'),
        getActivities: () => [],
      } as any,
    ]);

    expect(component.comparisonItems()[0]).toEqual(expect.objectContaining({
      sourceFilesCount: 2,
      sourceFilesLabel: '2 files',
      sourceFilesTitle: 'reference.fit\ntest-route.tcx',
    }));
    expect(component.comparisonItems()[1]).toEqual(expect.objectContaining({
      sourceFilesCount: null,
      sourceFilesLabel: 'Files unknown',
      sourceFilesTitle: 'Files unknown',
    }));
  });

  it('shows original comparison filenames in the files cell tooltip', () => {
    seedWorkspace(new User('user-1'));
    component.comparisons.set([
      makeComparisonEvent('files-tooltip', {
        title: 'Files tooltip',
        sourceFilesCount: 2,
        originalFiles: [
          { path: 'users/user-1/events/event-1/uploaded-a.fit', startDate: new Date(), originalFilename: 'Garmin Edge.fit' },
          { path: 'users/user-1/events/event-1/Suunto%20Vertical.gpx', startDate: new Date() },
        ],
      }),
    ]);
    fixture.detectChanges();

    const filesCell = (fixture.nativeElement as HTMLElement).querySelector('.source-files-cell') as HTMLElement;

    expect(filesCell?.textContent?.trim()).toBe('2 files');
    expect(filesCell?.getAttribute('title')).toBe('Garmin Edge.fit\nSuunto Vertical.gpx');
  });

  it('renders saved comparison row actions as a menu like routes', async () => {
    seedWorkspace(new User('user-1'));
    component.comparisons.set([
      makeComparisonEvent('ready-comparison', {
        title: 'Ready comparison',
        benchmarkResults: { 'activity-1_activity-2': makeBenchmarkResult() },
      }),
      makeComparisonEvent('draft-comparison', {
        title: 'Draft comparison',
      }),
    ]);
    fixture.detectChanges();

    const actionButtons = fixture.debugElement.queryAll(By.css('.row-actions button[aria-label="Comparison row actions"]'));
    expect(actionButtons).toHaveLength(2);

    actionButtons[0].nativeElement.click();
    fixture.detectChanges();
    await fixture.whenStable();

    let overlayText = overlayContainer.getContainerElement().textContent || '';
    expect(overlayText).toContain('Open details');
    expect(overlayText).toContain('Open report');
    expect(overlayText).toContain('Delete');
    expect(overlayText).not.toContain('Run report');

    actionButtons[1].nativeElement.click();
    fixture.detectChanges();
    await fixture.whenStable();

    overlayText = overlayContainer.getContainerElement().textContent || '';
    expect(overlayText).toContain('Open details');
    expect(overlayText).toContain('Run report');
    expect(overlayText).toContain('Delete');
  });

  it('wires saved comparison rows for guarded row activation', () => {
    const template = readFileSync(
      'src/app/components/tools/tools-compare-page.component.html',
      'utf8',
    );

    const styles = readFileSync(
      'src/app/components/tools/tools-compare-page.component.scss',
      'utf8',
    );

    const rowDefinition = template.match(/<tr\s+mat-row[\s\S]*?class="comparison-table-row"[\s\S]*?\*matRowDef="let row; columns: displayedComparisonColumns;"[\s\S]*?>/)?.[0] ?? '';
    expect(rowDefinition).toContain('(pointerdown)="onComparisonRowPointerDown($event)"');
    expect(rowDefinition).toContain('(pointermove)="onComparisonRowPointerMove($event)"');
    expect(rowDefinition).toContain('(pointerup)="onComparisonRowPointerUp($event)"');
    expect(rowDefinition).toContain('(pointercancel)="onComparisonRowPointerCancel($event)"');
    expect(rowDefinition).toContain('(click)="onComparisonRowClick(row, $event)"');
    expect(rowDefinition).toContain('(keydown.enter)="onComparisonRowKeydown(row, $event)"');
    expect(rowDefinition).toContain('(keydown.space)="onComparisonRowKeydown(row, $event)"');
    expect(rowDefinition).toContain('tabindex="0"');
    expect(styles).toContain('.comparison-table-row');
    expect(styles).toContain('cursor: pointer;');
    expect(readFileSync('src/styles/_table-controls.scss', 'utf8')).toContain('.mat-mdc-row:hover > .mat-mdc-cell:not(.mat-column-sticky)');
    expect(styles).toContain('.comparison-table-row:focus-visible');
  });

  it('disables dense table tooltips in touch table mode without removing native titles', () => {
    seedWorkspace(new User('user-1'));
    component.comparisons.set([
      makeComparisonEvent('tooltip-mode', {
        title: 'Tooltip mode comparison',
        activities: [
          makeActivity('activity-1', {
            deviceName: 'Garmin Edge',
            activityType: 'Cycling',
          }),
          makeActivity('activity-2', {
            deviceName: 'Suunto Race',
            activityType: 'Cycling',
          }),
        ],
      }),
    ]);
    fixture.detectChanges();

    const titleDebugElement = fixture.debugElement.query(By.css('.title-cell'));
    const titleTooltip = titleDebugElement.injector.get(MatTooltip);
    const actionDebugElement = fixture.debugElement.query(By.css('.row-actions button[aria-label="Comparison row actions"]'));
    const actionTooltip = actionDebugElement.injector.get(MatTooltip);

    expect(breakpointObserverMock.observe).toHaveBeenCalledWith(['(pointer: coarse)', '(hover: none)', AppBreakpoints.Handset]);
    expect(titleTooltip.disabled).toBe(false);
    expect(titleTooltip.touchGestures).toBe('off');
    expect(actionTooltip.disabled).toBe(false);
    expect(actionTooltip.touchGestures).toBe('off');

    component.passiveComparisonTableTooltipsDisabled.set(true);
    fixture.detectChanges();

    expect(titleTooltip.disabled).toBe(true);
    expect(titleDebugElement.nativeElement.getAttribute('title')).toBe('Tooltip mode comparison');
    expect(actionTooltip.disabled).toBe(true);
  });
});
