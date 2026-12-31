import type { EventRead } from '@shared/event-read';
import { ShellNavigationEffectsService } from '../../services/shell-navigation-effects.service';
import { activityRangeDates } from '../../helpers/activity-date-range.helper';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatMenuTrigger } from '@angular/material/menu';
import { TableDateFilterComponent } from '../shared/table-date-filter/table-date-filter.component';
import { DateAdapter } from '@angular/material/core';
import { MatDateRangeInput, MatDateRangePicker } from '@angular/material/datepicker';
import { OverlayContainer } from '@angular/cdk/overlay';
import { ActivatedRoute, DefaultUrlSerializer, NavigationEnd, NavigationStart, RedirectCommand, Router, UrlTree, convertToParamMap } from '@angular/router';
import { By } from '@angular/platform-browser';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import dayjs, { type Dayjs } from 'dayjs';
import { ActivityTypes, DataActivityTypes, DataDeviceNames, DataDistance, DataGradeAdjustedPaceAvg, PaceUnits, EventImporterJSON, FileType, Privacy, DistanceUnits, User, type EventInterface } from '@sports-alliance/sports-lib';
import { getDefaultUserUnitSettings, normalizeUserUnitSettings } from '@shared/unit-aware-display';
import type { AppEventInterface } from '@shared/app-event.interface';
import { AppEventSummary } from '@shared/event-summary';
import type { AppUserInterface } from '../../models/app-user.interface';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppEventService } from '../../services/app.event.service';
import { EventTagCatalogService } from '../../services/event-tag-catalog.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppUserService } from '../../services/app.user.service';
import { AppEventMergeService } from '../../services/app.event-merge.service';
import { AppEventReprocessService } from '../../services/app.event-reprocess.service';
import { AppEventSharingService } from '../../services/app.event-sharing.service';
import { CalendarDayDetailsNavigationService } from '../../services/calendar-day-details-navigation.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppFileService } from '../../services/app.file.service';
import { AppOriginalFileDownloadService } from '../../services/app.original-file-download.service';
import { AppProcessingService } from '../../services/app.processing.service';
import { AppFitUploadService } from '../../services/app.fit-upload.service';
import { AppBenchmarkFlowService } from '../../services/app.benchmark-flow.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { EventTagService } from '../../services/event-tag.service';
import { LoggerService } from '../../services/logger.service';
import { AppUserUtilities } from '../../utils/app.user.utilities';
import { EventTableModule } from '../../modules/event-table.module';
import { EventTableComponent, type EventTableEventsChange } from '../event-table/event.table.component';
import { EventTableActionsComponent } from '../event-table/actions/event.table.actions.component';
import { EventActionsComponent } from '../event-actions/event.actions.component';
import { AndroidWorkspaceResume } from '../../helpers/android-workspace-resume.helper';
import * as androidWebView from '../../helpers/android-webview.helper';
import { ActivitiesPageComponent } from './activities-page.component';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';
import { ActivityFilterPickerComponent } from '../shared/activity-filter-picker/activity-filter-picker.component';
import { USAGE_LIMITS } from '@shared/limits';
import { requireTestElement, optionalTestElement } from '../../test-support/dom-elements';

@Component({ selector: 'app-event-table', standalone: true, template: '<ng-content select="[event-table-filters]"></ng-content><ng-content select="[event-table-active-filters]"></ng-content>' })
class EventTableStub {
  @Input() user: User;
  @Input() events: EventInterface[];
  @Input() showActions: boolean;
  @Input() presentation: string;
  @Input() pageLayout = false;
  @Input() isLoading: boolean;
  @Input() showTagFilter: boolean;
  @Input() restoreListOnBack = false;
  @Input() filterContext: string;
  @Input() preserveSearchOnFilterChange: boolean;
  @Input() hideGeneratedNames: boolean;
  @Input() emptyMessage: string;
  @Input() emptyHint: string;
  @Input() hasLoadError: boolean;
  @Output() eventsChange = new EventEmitter<EventTableEventsChange>();
}

function event(id: string, tags: string[], legacy = false): AppEventInterface {
  return { getID: () => id, startDate: new Date(), getActivityTypesAsArray: () => [id === 'b' ? 'Cycling' : 'Running'], ...(legacy ? { benchmarkReviewTags: tags } : { tags }) } as AppEventInterface;
}

const records = [event('a', ['endurance']), event('b', ['ENDURANCE'], true), event('c', ['Recovery'])];

async function setup(tag = '', realTable = false) {
  const owner = { uid: 'owner' };
  const user = new User('owner') as AppUserInterface;

  if (realTable) user.settings = AppUserUtilities.fillMissingAppSettings(user);
  const user$ = new BehaviorSubject(user);
  const authState$ = new BehaviorSubject(owner);
  const auth = { user$, authState$, currentUser: owner, getUser: () => Promise.resolve(user$.value) };
  const params$ = new BehaviorSubject(convertToParamMap(tag ? { tag } : {}));

  const events = {
    getEventSummariesBy: vi.fn().mockImplementation(() => of(records.map(record => ({ ...record })))),
    getEventsPageOnceByWithMeta: vi.fn(), getEventCountBy: vi.fn(), getEventCount: vi.fn().mockResolvedValue(0),
  };

  const catalog = { listAllTags: vi.fn().mockResolvedValue(['Endurance', 'Race day', 'Recovery']) };
  const haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
  const dialogs: { close: ReturnType<typeof vi.fn>; closed$: Subject<boolean | undefined> }[] = [];

  const dialog = { open: vi.fn().mockImplementation(() => {
    const closed$ = new Subject<boolean | undefined>();
    const ref = { close: vi.fn((value?: boolean) => { closed$.next(value); closed$.complete(); }), afterClosed: () => closed$ };
    dialogs.push({ close: ref.close, closed$ });

    return ref;
  }) };

  const userService = {
    updateUserProperties: vi.fn().mockResolvedValue(undefined),
    hasProAccessSignal: vi.fn().mockReturnValue(false),
    getSubscriptionRole: vi.fn().mockResolvedValue('free'),
  };

  const uploader = { uploadActivityFile: vi.fn().mockResolvedValue({ eventId: 'new-activity' }) };
  const processing = { addJob: vi.fn().mockReturnValue('job'), updateJob: vi.fn(), completeJob: vi.fn(), failJob: vi.fn() };
  const snacks = { open: vi.fn() };

  const router = {
    navigate: vi.fn().mockResolvedValue(true), events: new Subject(),
    createUrlTree: vi.fn(() => new UrlTree()), serializeUrl: () => '/mock-event',
  };

  TestBed.configureTestingModule({
    imports: [ActivitiesPageComponent, NoopAnimationsModule, ...(realTable ? [MatIconTestingModule] : [])],
    providers: [
      { provide: AppAuthService, useValue: auth },
      { provide: AppEventService, useValue: events },
      { provide: EventTagCatalogService, useValue: catalog },
      { provide: AppHapticsService, useValue: haptics },
      { provide: AppUserService, useValue: userService },
      { provide: AppFitUploadService, useValue: uploader },
      { provide: AppProcessingService, useValue: processing },
      { provide: AppAnalyticsService, useValue: { logEvent: vi.fn() } },
      { provide: MatSnackBar, useValue: snacks },
      { provide: ActivatedRoute, useValue: { queryParamMap: params$ } },
      { provide: Router, useValue: router },
      { provide: LoggerService, useValue: { log: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() } },
      { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '#123456', getGradientForActivityTypeGroup: () => 'none' } },
      ...(realTable ? [
        ...[AppEventMergeService, AppEventReprocessService, AppEventSharingService, CalendarDayDetailsNavigationService, AppFileService, AppOriginalFileDownloadService,
          AppBenchmarkFlowService, EventTagService]
          .map(provide => ({ provide, useValue: {} })),
      ] : []),
    ],
  });
  TestBed.overrideComponent(ActivitiesPageComponent, { add: { providers: [{ provide: MatDialog, useValue: dialog }] } });

  if (!realTable) TestBed.overrideComponent(ActivitiesPageComponent, { remove: { imports: [EventTableModule] }, add: { imports: [EventTableStub] } });
  await TestBed.compileComponents();
  const fixture = TestBed.createComponent(ActivitiesPageComponent);

  return { fixture, component: fixture.componentInstance, auth, user$, authState$, params$, events, catalog, haptics, router, userService, dialog, dialogs, uploader, processing, snacks };
}

async function render(context: Awaited<ReturnType<typeof setup>>) {
  context.fixture.detectChanges();
  await context.fixture.whenStable();
  await vi.waitFor(() => {
    expect(context.component.loading()).toBe(false);
    expect(context.component.catalogLoading()).toBe(false);
  });
  context.fixture.detectChanges();
}

async function openCustomDates(c: Awaited<ReturnType<typeof setup>>) {
  c.fixture.debugElement.query(By.directive(TableDateFilterComponent)).componentInstance.open(); await render(c);
  const overlay = TestBed.inject(OverlayContainer).getContainerElement();
  [...overlay.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(option => option.textContent?.includes('Custom dates'))!.click();
  await render(c);
}

describe('ActivitiesPageComponent', () => {
  it('applies the Android workspace filters to the first read without putting them in a URL', async () => {
    const c = await setup();
    const history = TestBed.inject(ShellNavigationEffectsService);
    const bridge = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
    const store = new AndroidWorkspaceResume(() => window.localStorage);

    try {
      const owner = c.auth.currentUser.uid;
      store.capture(store.accountChanged(owner), {
        workspace: 'activities',
        list: { period: 'custom', startDate: '2026-10-04', endDate: '2026-10-08', sports: ['Cycling'], tags: ['Endurance'], merged: true },
      });
      const serializer = new DefaultUrlSerializer();
      const currentNavigation = vi.fn();
      Object.assign(c.router, { parseUrl: (url: string) => serializer.parse(url), currentNavigation });
      const redirect = history.prepareWorkspaceRestore('cold-launcher', owner) as RedirectCommand;
      expect(redirect.redirectTo.toString()).toBe('/activities');
      currentNavigation.mockReturnValue({ extras: redirect.navigationBehaviorOptions });
      c.router.events.next(new NavigationStart(1, '/activities'));
      const atRead = vi.fn();
      c.events.getEventSummariesBy.mockImplementationOnce(() => {
        atRead(c.component.selectedSports(), c.component.selectedTags(), c.component.includeMergedEvents());

        return of([]);
      });
      await render(c);
      expect(atRead).toHaveBeenCalledWith(['Cycling'], ['Endurance'], true);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(1);
      expect(c.events.getEventSummariesBy.mock.calls[0][1]).toEqual([
        { fieldPath: 'startDate', opStr: '>=', value: +new Date(2026, 9, 4) },
        { fieldPath: 'startDate', opStr: '<', value: +new Date(2026, 9, 9) },
      ]);
      expect(c.events.getEventSummariesBy.mock.calls[0][5]).toEqual({ preferFirstServerSnapshotMs: 2000 });
      expect(c.router.navigate).not.toHaveBeenCalled();
    } finally {
      bridge.mockRestore();
      store.accountChanged(null);
    }
  });

  it('restores table search and pagination after a returning list receives its rows', async () => {
    const c = await setup('', true);
    const history = TestBed.inject(ShellNavigationEffectsService);
    const scroll = document.createElement('div');
    history.setShellScroller(scroll);
    history.setHistoryAccount(c.user$.value.uid);

    const disconnect = history.registerHistoryState(() => ({
      eventTable: { search: 'Demo', page: 1, tags: [], untagged: false },
    }));

    c.router.events.next(new NavigationEnd(1, '/activities', '/activities'));
    c.router.events.next(new NavigationStart(2, '/details', 'imperative'));
    disconnect();
    c.router.events.next(new NavigationEnd(2, '/details', '/details'));
    c.router.events.next(new NavigationStart(3, '/activities', 'popstate', { navigationId: 1 }));
    c.router.events.next(new NavigationEnd(3, '/activities', '/activities'));

    const rows = new Subject<EventRead[]>();
    c.events.getEventSummariesBy.mockReturnValue(rows);
    c.fixture.detectChanges();
    expect(c.component.loading()).toBe(true);
    rows.next(Array.from({ length: 14 }, (_, index) => new AppEventSummary({
      id: 'walk-' + index, name: 'Demo walk ' + index, startDate: Date.now() - index * 1000, endDate: Date.now(),
      srcFileType: FileType.FIT, description: null, isMerge: false, privacy: Privacy.Private, stats: { 'Activity Types': [ActivityTypes.Walking] },
    })));
    await render(c);

    const search = c.fixture.nativeElement.querySelector('input[placeholder="Search activities"]');
    expect(search.value).toBe('Demo');
    expect(c.fixture.nativeElement.querySelector('.mat-mdc-paginator-range-label').textContent.trim()).toBe('11 – 14 of 14');
  });

  it('restores a previously confirmed All dates history entry without reopening the warning', async () => {
    const c = await setup();
    const history = TestBed.inject(ShellNavigationEffectsService);
    history.setShellScroller(document.createElement('div'));
    history.setHistoryAccount(c.user$.value.uid);
    const disconnect = history.registerHistoryState(() => ({ allActivityDates: true }));
    c.router.events.next(new NavigationEnd(1, '/activities?period=all', '/activities?period=all'));
    c.router.events.next(new NavigationStart(2, '/details', 'imperative'));
    disconnect();
    c.router.events.next(new NavigationEnd(2, '/details', '/details'));
    c.router.events.next(new NavigationStart(3, '/activities?period=all', 'popstate', { navigationId: 1 }));
    c.router.events.next(new NavigationEnd(3, '/activities?period=all', '/activities?period=all'));
    c.params$.next(convertToParamMap({ period: 'all' }));
    await render(c);

    expect(c.dialog.open).not.toHaveBeenCalled();
    expect(c.component.period()).toBe('all');
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(1);
    expect(c.events.getEventSummariesBy.mock.calls[0][1]).toEqual([]);
  });

  it('opens the existing file picker from the visible page-header action with one selection haptic', async () => {
    const c = await setup();
    await render(c);
    const header: HTMLElement = c.fixture.nativeElement.querySelector('app-page-header');
    const action = optionalTestElement(header.querySelector('app-upload-activities button'), HTMLButtonElement);
    expect(action?.textContent).toContain('Upload');
    expect(action.textContent).toContain(`${USAGE_LIMITS.free} remaining`);
    const picker = requireTestElement(header.querySelector('input[type="file"]'), HTMLInputElement);
    expect(picker.multiple).toBe(true);
    expect(picker.accept).toContain('.fit');
    const open = vi.spyOn(picker, 'click').mockImplementation(() => {});
    expect(c.haptics.selection).not.toHaveBeenCalled();
    action.click();
    expect(open).toHaveBeenCalledOnce();
    expect(c.haptics.selection).toHaveBeenCalledOnce();
  });

  it('keeps focus on Upload and leaves processing untouched on picker cancellation', async () => {
    const c = await setup();
    await render(c);
    const host: HTMLElement = c.fixture.nativeElement;
    const action = requireTestElement(host.querySelector('app-upload-activities button'), HTMLButtonElement);
    const picker = requireTestElement(host.querySelector('app-upload-activities input'), HTMLInputElement);
    expect(picker).not.toBeNull();
    vi.spyOn(picker, 'click').mockImplementation(() => {});
    action.focus();
    action.click();
    picker.dispatchEvent(new Event('cancel'));
    picker.dispatchEvent(new Event('change', { bubbles: true })); // Empty selection is also a no-op.
    await render(c);
    expect(document.activeElement).toBe(action);
    expect(c.processing.addJob).not.toHaveBeenCalled();
    expect(c.uploader.uploadActivityFile).not.toHaveBeenCalled();
    expect(c.snacks.open).not.toHaveBeenCalled();
    expect(c.haptics.selection).toHaveBeenCalledOnce();
  });

  it('passes a selected activity to the shared upload flow and uses its processing and completion feedback', async () => {
    const c = await setup();
    await render(c);
    const picker = requireTestElement(c.fixture.nativeElement.querySelector('app-upload-activities input'), HTMLInputElement);
    expect(picker).not.toBeNull();
    vi.spyOn(picker, 'click').mockImplementation(() => {});
    requireTestElement(c.fixture.nativeElement.querySelector('app-upload-activities button'), HTMLButtonElement).click();
    Object.defineProperty(picker, 'files', { value: [new File(['fixture'], 'synthetic.fit')] });
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(c.processing.completeJob).toHaveBeenCalledWith('job'));
    expect(c.processing.failJob).not.toHaveBeenCalled();

    expect(c.processing.addJob).toHaveBeenCalledWith('upload', 'Uploading synthetic.fit...');
    expect(c.uploader.uploadActivityFile).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'fit', 'synthetic.fit');
    expect(c.haptics.selection).toHaveBeenCalledOnce();
    expect(c.haptics.success).toHaveBeenCalledOnce();
  });

  it('shows the existing upgrade action in the header when the account reaches its limit', async () => {
    const c = await setup();
    c.events.getEventCount.mockResolvedValue(USAGE_LIMITS.free);
    await render(c);
    const header: HTMLElement = c.fixture.nativeElement.querySelector('app-page-header');
    const upgrade = optionalTestElement(header.querySelector('app-upload-activities a'), HTMLAnchorElement);
    expect(upgrade?.textContent).toContain('Upgrade to Pro');
    expect(header.querySelector('app-upload-activities button')).toBeNull();
    expect(c.router.createUrlTree).toHaveBeenCalledWith(['/subscriptions'], expect.anything());
    expect(c.haptics.selection).not.toHaveBeenCalled();
  });

  it('renders the allowance after an asynchronous count without another page interaction', async () => {
    const c = await setup();
    let resolveCount: (count: number) => void;
    c.events.getEventCount.mockReturnValue(new Promise<number>(resolve => { resolveCount = resolve; }));
    c.fixture.autoDetectChanges();
    await c.fixture.whenStable();
    const header: HTMLElement = c.fixture.nativeElement.querySelector('app-page-header');
    expect(header.querySelector('app-upload-activities input')).not.toBeNull();
    expect(header.querySelector('app-upload-activities button')).toBeNull();

    c.fixture.ngZone!.run(() => resolveCount!(0));
    await vi.waitFor(() => expect(header.querySelector('app-upload-activities button')?.textContent).toContain('Upload'));
  });

  it('restores Upload after a confirmed deletion frees a slot without restarting the live list', async () => {
    const c = await setup();
    c.events.getEventCount.mockResolvedValue(USAGE_LIMITS.free);
    await render(c);
    const header: HTMLElement = c.fixture.nativeElement.querySelector('app-page-header');
    expect(header.querySelector('app-upload-activities a')).not.toBeNull();

    c.events.getEventCount.mockResolvedValue(USAGE_LIMITS.free - 1);
    c.fixture.autoDetectChanges();
    c.fixture.ngZone!.run(() => c.component.onEventsChange({ userID: c.user$.value.uid, deletedEventIDs: ['a'], updatedTags: {} }));
    await vi.waitFor(() => expect(header.querySelector('app-upload-activities button')?.textContent).toContain('1 remaining'));
    expect(header.querySelector('app-upload-activities a')).toBeNull();
    expect(c.events.getEventCount).toHaveBeenCalledTimes(2);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    expect(c.haptics.selection).not.toHaveBeenCalled();
  });

  it('preserves the shared sort order when switching between custom dates and calendar weeks', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 4, 12));

    try {
      const c = await setup('', true);
      c.user$.value.settings.dashboardSettings.tableSettings.eventsPerPage = 25;
      c.params$.next(convertToParamMap({ period: 'custom', start: '2026-11-02', end: '2026-11-08' }));

      const data = [
        new AppEventSummary({ id: 'early', name: 'Morning run', startDate: +new Date(2026, 10, 2), endDate: +new Date(2026, 10, 2, 1),
          srcFileType: FileType.FIT, description: null, isMerge: false, privacy: Privacy.Private, stats: { 'Activity Types': [ActivityTypes.Running], Distance: 1000 } }),
        new AppEventSummary({ id: 'late', name: 'Evening run', startDate: +new Date(2026, 10, 4), endDate: +new Date(2026, 10, 4, 1),
          srcFileType: FileType.FIT, description: null, isMerge: false, privacy: Privacy.Private, stats: { 'Activity Types': [ActivityTypes.Running], Distance: 2000 } }),
      ];

      c.events.getEventSummariesBy.mockReturnValue(of(data)); await render(c);
      const names = () => [...c.fixture.nativeElement.querySelectorAll('tr.activity-row .activity-custom-name')].map((element: Element) => element.textContent?.trim());
      expect(names()).toEqual(['Evening run', 'Morning run']);
      c.component.selectPeriod('calendar-week'); await render(c);
      const table = c.fixture.debugElement.query(By.directive(EventTableComponent)).componentInstance as EventTableComponent;
      expect(table.sort.direction).toBe('desc');
      expect(names()).toEqual(['Evening run', 'Morning run']);
      c.component.selectPeriod('month'); await render(c);
      expect(table.sort.direction).toBe('desc');
      expect(names()).toEqual(['Evening run', 'Morning run']);
      expect(c.userService.updateUserProperties).not.toHaveBeenCalled();
      expect(c.haptics.selection).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('shares saved columns between calendar weeks and rolling date ranges', async () => {
    const c = await setup('', true);
    c.events.getEventSummariesBy.mockReturnValue(of([])); await render(c);
    c.component.selectPeriod('calendar-week'); await render(c);
    const table = c.fixture.debugElement.query(By.directive(EventTableComponent)).componentInstance as EventTableComponent;
    c.component.selectPeriod('month'); await render(c);
    await table.selectedColumnsChange(['Distance']); await render(c);
    c.component.selectPeriod('calendar-week'); await render(c);
    expect(table.selectedColumns).toEqual(['Distance']);
    expect(c.userService.updateUserProperties).toHaveBeenCalledOnce();
  });

  it('keeps an empty saved activity-table layout after a profile round trip', async () => {
    const c = await setup('', true);
    c.events.getEventSummariesBy.mockReturnValue(of([])); await render(c);
    const table = c.fixture.debugElement.query(By.directive(EventTableComponent)).componentInstance as EventTableComponent;
    await table.selectedColumnsChange([]); await render(c);
    const saved = c.userService.updateUserProperties.mock.lastCall[1].settings.dashboardSettings.tableSettings.selectedColumns;
    expect(saved).toEqual([]);

    const profile = Object.assign(new User('owner'), c.user$.value, { settings: AppUserUtilities.fillMissingAppSettings({
      ...c.user$.value, settings: { ...c.user$.value.settings, dashboardSettings: {
        ...c.user$.value.settings.dashboardSettings, tableSettings: {
          ...c.user$.value.settings.dashboardSettings.tableSettings, selectedColumns: saved,
        },
      } },
    }) });

    c.user$.next(profile); await render(c);
    expect(table.selectedColumns).toEqual([]);
    expect(table.displayedColumns).not.toContain('Distance');
    expect(table.displayedColumns).not.toContain('Duration');
    const picker = c.fixture.debugElement.query(By.directive(EventTableActionsComponent)).componentInstance as EventTableActionsComponent;
    expect(picker.selectedColumns).toEqual([]);
  });

  it('opens a linked Training log week using the account week start without loading all history', async () => {
    const c = await setup();
    c.user$.value.settings = AppUserUtilities.fillMissingAppSettings(c.user$.value);
    c.user$.value.settings.unitSettings.startOfTheWeek = 0;
    c.params$.next(convertToParamMap({ view: 'training-log', week: '2026-11-04', period: 'all', sport: 'Running' }));
    await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledExactlyOnceWith(c.user$.value, [
      { fieldPath: 'startDate', opStr: '>=', value: new Date(2026, 10, 1).getTime() },
      { fieldPath: 'startDate', opStr: '<', value: new Date(2026, 10, 8).getTime() },
    ], 'startDate', false, 0);
    expect(c.fixture.debugElement.query(By.directive(EventTableStub)).componentInstance.presentation).toBe('dashboard');
    expect(c.fixture.debugElement.query(By.directive(EventTableStub)).componentInstance.pageLayout).toBe(true);
    expect(c.fixture.nativeElement.querySelector('[aria-label="Previous period"]')).toBeTruthy();
    expect(c.fixture.nativeElement.querySelector('app-table-date-filter')).toBeTruthy();
    expect(c.fixture.nativeElement.querySelector('app-compact-select[label=View]')).toBeNull();
    expect(c.dialog.open).not.toHaveBeenCalled();
    expect(c.haptics.selection).not.toHaveBeenCalled();
  });

  it('navigates weeks and browser history with one query and one accepted-action haptic', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 4, 12));

    try {
      const c = await setup('Endurance'); await render(c);
      c.component.selectPeriod('calendar-week'); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
      c.haptics.selection.mockClear();
      c.fixture.nativeElement.querySelector('[aria-label="Previous period"]').click(); await render(c);
      expect(activityRangeDates(c.component.historyRange()!)).toEqual({ startDate: '2026-10-26', endDate: '2026-11-01' });
      expect(c.router.navigate.mock.lastCall[1].queryParams).toMatchObject({ view: null, period: 'calendar-week', anchor: '2026-10-26', tag: ['Endurance'] });
      expect(c.haptics.selection).toHaveBeenCalledOnce();
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(3);
      c.params$.next(convertToParamMap(Object.fromEntries(Object.entries(c.router.navigate.mock.lastCall[1].queryParams)
        .filter(([, value]) => value !== null)))); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(3);
      c.fixture.nativeElement.querySelector('[aria-label="Next period"]').click(); await render(c);
      expect(c.component.isCurrentPeriod()).toBe(true);
      c.component.goToCurrentPeriod(); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(4);
      c.params$.next(convertToParamMap({ view: 'training-log', week: '2026-10-26', tag: 'Endurance' })); await render(c);
      expect(c.component.isCurrentPeriod()).toBe(false);
      c.component.goToCurrentPeriod(); await render(c);
      expect(c.component.isCurrentPeriod()).toBe(true);
      expect(c.router.navigate.mock.lastCall[1].queryParams.anchor).toBeNull();
      c.component.selectPeriod('month'); await render(c);
      expect(c.fixture.nativeElement.querySelector('app-table-date-filter')).toBeTruthy();
      expect(c.component.selectedTags()).toEqual(['Endurance']);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    { preset: 'week', start: '2026-10-28', end: '2026-11-03' },
    { preset: 'month', start: '2026-09-12', end: '2026-10-11' },
    { preset: 'quarter', start: '2026-05-15', end: '2026-08-12' },
    { preset: 'calendar-week', start: '2026-11-02', end: '2026-11-08' },
    { preset: 'year', start: '2025-01-01', end: '2025-12-31' },
    { preset: 'custom', start: '2026-10-26', end: '2026-10-29' },
  ] as const)('navigates $preset ranges once, retains URL history and returns to the current period', async ({ preset, start, end }) => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 10, 12));

    try {
      const c = await setup('Endurance');
      c.params$.next(convertToParamMap({ period: preset, tag: 'Endurance', ...(preset === 'custom' ? { start: '2026-10-30', end: '2026-11-02' } : {}) }));
      await render(c); c.haptics.selection.mockClear();
      const dateFilter = c.fixture.debugElement.query(By.directive(TableDateFilterComponent)).componentInstance as TableDateFilterComponent;
      const dateButton = c.fixture.nativeElement.querySelector('.table-date-filter-button');

      if (preset !== 'custom') expect(dateButton.textContent).toContain(c.component.periodLabel());
      c.fixture.nativeElement.querySelector('[aria-label="Previous period"]').click(); await render(c);
      expect(activityRangeDates(c.component.historyRange()!)).toEqual({ startDate: start, endDate: end });
      expect(dateButton.textContent).toContain(dateFilter.rangeLabel());
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(c.haptics.selection).toHaveBeenCalledOnce();
      const saved = Object.fromEntries(Object.entries(c.router.navigate.mock.lastCall[1].queryParams).filter(([, value]) => value !== null));
      c.params$.next(convertToParamMap(saved)); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
      c.component.goToCurrentPeriod(); await render(c);
      expect(c.component.isCurrentPeriod()).toBe(true);
      expect(dateButton.textContent).toContain(preset === 'custom' ? dateFilter.rangeLabel() : c.component.periodLabel());
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(3);
      expect(c.fixture.nativeElement.querySelector('[aria-label="Next period"]').disabled).toBe(true);
      c.component.navigateRange(1); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(3);
      expect(c.component.selectedTags()).toEqual(['Endurance']);
      expect(c.haptics.selection).toHaveBeenCalledTimes(2);
      c.params$.next(convertToParamMap(saved)); await render(c);
      expect(activityRangeDates(c.component.historyRange()!)).toEqual({ startDate: start, endDate: end });
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(4);
      vi.setSystemTime(new Date(2026, 10, 11, 12)); c.component.refreshLocalDay(); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(4);
    } finally { vi.useRealTimers(); }
  });

  it.each(['week', 'custom'] as const)('caps an off-cycle %s range at today and blocks further forward requests', async preset => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 10, 12));

    try {
      const c = await setup();
      c.params$.next(convertToParamMap({ period: preset, ...(preset === 'custom'
        ? { start: '2026-11-03', end: '2026-11-09' } : { anchor: '2026-11-09' }) }));
      await render(c); c.haptics.selection.mockClear();
      expect(c.fixture.nativeElement.querySelector('[aria-label="Next period"]').disabled).toBe(false);
      c.fixture.nativeElement.querySelector('[aria-label="Next period"]').click(); await render(c);
      expect(activityRangeDates(c.component.historyRange()!)).toEqual({ startDate: '2026-11-04', endDate: '2026-11-10' });
      expect(c.component.rangeAnchor()).toBeNull();
      expect(c.fixture.nativeElement.querySelector('[aria-label="Next period"]').disabled).toBe(true);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
      c.component.navigateRange(1); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(c.haptics.selection).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('moves the live current week at rollover and reloads a changed start-of-week preference', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 8, 12));

    try {
      const c = await setup();
      c.user$.value.settings = AppUserUtilities.fillMissingAppSettings(c.user$.value);
      c.params$.next(convertToParamMap({ view: 'training-log' })); await render(c);
      vi.setSystemTime(new Date(2026, 10, 9, 0, 1)); c.component.refreshLocalDay(); await render(c);
      expect(activityRangeDates(c.component.historyRange()!).startDate).toBe('2026-11-09');
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
      vi.setSystemTime(new Date(2026, 10, 10, 0, 1)); c.component.refreshLocalDay(); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);

      const profile = Object.assign(new User('owner'), c.user$.value, { settings: {
        ...c.user$.value.settings, unitSettings: { ...c.user$.value.settings.unitSettings, startOfTheWeek: 0 },
      } });

      c.user$.next(profile); await render(c);
      expect(activityRangeDates(c.component.historyRange()!).startDate).toBe('2026-11-08');
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(3);
      c.component.navigateRange(-1); await render(c);
      vi.setSystemTime(new Date(2026, 10, 15, 0, 1)); c.component.refreshLocalDay(); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(4);
      expect(activityRangeDates(c.component.historyRange()!).startDate).toBe('2026-11-01');
    } finally { vi.useRealTimers(); }
  });

  it('seeds Custom dates from the selected anchored calendar week and account week start', async () => {
    const c = await setup();
    c.user$.value.settings = AppUserUtilities.fillMissingAppSettings(c.user$.value);
    c.user$.value.settings.unitSettings.startOfTheWeek = 0;
    c.params$.next(convertToParamMap({ period: 'calendar-week', week: '2026-11-04' })); await render(c);
    c.component.selectPeriod('custom'); await render(c);
    expect(c.component.customDateForm.value.start?.format('YYYY-MM-DD')).toBe('2026-11-01');
    expect(c.component.customDateForm.value.end?.format('YYYY-MM-DD')).toBe('2026-11-07');
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
  });

  it.each(['clear', 'custom', 'all'] as const)('clears a historical week anchor when leaving weeks through %s without a duplicate URL query', async action => {
    const c = await setup();
    c.params$.next(convertToParamMap({ period: 'calendar-week', week: '2026-10-05' })); await render(c);
    c.events.getEventSummariesBy.mockClear();

    if (action === 'clear') c.component.clearFilters();
    else if (action === 'custom') {
      c.component.selectPeriod('custom');
      c.component.customDateForm.setValue({ start: dayjs('2026-09-01'), end: dayjs('2026-09-10') });
      c.component.applyCustomRange();
    } else {
      c.component.selectPeriod('all');
      c.dialogs[0].closed$.next(true);
    }

    await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    c.params$.next(convertToParamMap(Object.fromEntries(Object.entries(c.router.navigate.mock.lastCall[1].queryParams)
      .filter(([, value]) => value !== null)))); await render(c);
    expect(c.component.rangeAnchor()).toBeNull();
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
  });

  it('retains the selected calendar week when cancelling All dates', async () => {
    const c = await setup();
    c.params$.next(convertToParamMap({ period: 'calendar-week', week: '2026-11-04' })); await render(c);
    c.params$.next(convertToParamMap({ period: 'all' })); await render(c);
    expect(c.dialog.open).toHaveBeenCalledOnce();
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    c.dialogs[0].closed$.next(false); await render(c);
    expect(c.component.period()).toBe('calendar-week');
    expect(c.component.rangeAnchor()).toBe('2026-11-04');
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
  });

  it.each([
    { anchor: '2026-11-04', timezone: 'America/New_York',
      before: ['2026-11-01T22:00:00Z', '2026-11-08T22:00:00Z'],
      after: ['2026-11-02T05:00:00Z', '2026-11-09T05:00:00Z'], dates: ['2026-11-02', '2026-11-08'] },
    { anchor: '2026-07-16', timezone: 'Africa/Johannesburg',
      before: ['2026-07-12T21:00:00Z', '2026-07-19T21:00:00Z'],
      after: ['2026-07-12T22:00:00Z', '2026-07-19T22:00:00Z'], dates: ['2026-07-13', '2026-07-19'] },
  ])('reloads an anchored week after a timezone change to $timezone', async ({ anchor, timezone, before, after, dates }) => {
    const originalTimezone = process.env.TZ;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));

    try {
      process.env.TZ = 'Europe/Helsinki';
      const c = await setup();
      c.params$.next(convertToParamMap({ view: 'training-log', week: anchor })); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledExactlyOnceWith(c.user$.value, [
        { fieldPath: 'startDate', opStr: '>=', value: +new Date(before[0]) },
        { fieldPath: 'startDate', opStr: '<', value: +new Date(before[1]) },
      ], 'startDate', false, 0);
      process.env.TZ = timezone;
      c.component.refreshLocalDay(); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(c.events.getEventSummariesBy.mock.lastCall[1]).toEqual([
        { fieldPath: 'startDate', opStr: '>=', value: +new Date(after[0]) },
        { fieldPath: 'startDate', opStr: '<', value: +new Date(after[1]) },
      ]);
      expect(c.component.rangeAnchor()).toBe(anchor);
      expect(activityRangeDates(c.component.historyRange()!)).toEqual({ startDate: dates[0], endDate: dates[1] });
      expect(c.haptics.selection).not.toHaveBeenCalled();
    } finally {
      if (originalTimezone === undefined) delete process.env.TZ; else process.env.TZ = originalTimezone;
      vi.useRealTimers();
    }
  });

  it.each(['asc', 'desc'] as const)('keeps missing GAP last when sorting %s, including recorded zero', async direction => {
    const c = await setup('', true);
    c.params$.next(convertToParamMap({ view: 'training-log' }));

    const records = [undefined, 300, 0].map((gap, index) => new AppEventSummary({ id: `gap-${index}`,
      name: gap === undefined ? 'No GAP' : `GAP ${gap}`, startDate: Date.now(), endDate: Date.now(),
      srcFileType: FileType.FIT, description: null, isMerge: false, privacy: Privacy.Private,
      stats: { 'Activity Types': [ActivityTypes.Running], ...(gap === undefined ? {} : { [DataGradeAdjustedPaceAvg.type]: gap }) },
    }));

    c.events.getEventSummariesBy.mockReturnValue(of(records)); await render(c);
    const table = c.fixture.debugElement.query(By.directive(EventTableComponent)).componentInstance as EventTableComponent;
    table.sort.sort({ id: DataGradeAdjustedPaceAvg.type, start: direction, disableClear: true }); await render(c);

    const names = [...c.fixture.nativeElement.querySelectorAll('tr.activity-row .activity-custom-name')]
      .map((element: Element) => element.textContent?.trim());

    expect(names).toEqual(direction === 'asc' ? ['GAP 0', 'GAP 300', 'No GAP'] : ['GAP 300', 'GAP 0', 'No GAP']);
  });

  it.each([false, true])('renders shared Running columns and GAP with selected units (imperial=%s), sorting and full-week filtered totals', async imperial => {
    const c = await setup('', true);
    c.user$.value.settings.unitSettings = normalizeUserUnitSettings({ paceUnits: [imperial ? PaceUnits.MinutesPerMile : PaceUnits.MinutesPerKilometer],
      distanceUnits: imperial ? DistanceUnits.Miles : DistanceUnits.Kilometers });
    const savedColumns = ['Activity Types', 'Duration', 'Distance', 'Ascent', 'Average Speed', DataGradeAdjustedPaceAvg.type];
    c.user$.value.settings.dashboardSettings.tableSettings.selectedColumns = savedColumns;
    c.user$.value.settings.dashboardSettings.tableSettings.eventsPerPage = 25;
    c.params$.next(convertToParamMap({ view: 'training-log' }));

    const records = Array.from({ length: 27 }, (_, index) => {
      const stats: ConstructorParameters<typeof AppEventSummary>[0]['stats'] = {
        'Activity Types': [index < 26 ? ActivityTypes.Running : ActivityTypes.Cycling], Distance: 10_000,
        Ascent: 100, 'Average Speed': 3, 'Average Cadence': 170,
      };

      if (index !== 0) stats.Duration = 3600;

      if (index < 26) stats[DataGradeAdjustedPaceAvg.type] = index === 0 ? 280 : 300;

      return new AppEventSummary({ id: `log-${index}`,
        name: index < 26 ? `Run ${index}` : 'Ride', startDate: Date.now(), endDate: Date.now(),
        srcFileType: FileType.FIT, description: null, isMerge: false, privacy: Privacy.Private, stats,
      });
    });

    const hydrate = vi.spyOn(EventImporterJSON, 'getEventFromJSON');
    c.events.getEventSummariesBy.mockReturnValue(of(records)); await render(c);
    const table = c.fixture.debugElement.query(By.directive(EventTableComponent)).componentInstance as EventTableComponent;
    expect(table.displayedColumns).toContain(DataGradeAdjustedPaceAvg.type);
    expect(table.displayedColumns).toContain('Description');
    expect(table.displayedColumns).toContain('Shared');
    expect(table.tablePageSize).toBe(25);
    expect(table.sportTotals.map(row => [row.sport, row.count])).toEqual([['Cycling', 1], ['Running', 26]]);
    const totalsPanel = requireTestElement(c.fixture.nativeElement.querySelector('.activity-totals'), HTMLElement);
    const visibleSportRows = () => totalsPanel.querySelectorAll('.activity-total-details:not([hidden]) .activity-total-sport');
    expect(table.totalsExpanded).toBe(false);
    expect(visibleSportRows()).toHaveLength(0);
    expect(totalsPanel.closest('.table-wrapper')).toBeNull();
    expect(table.periodTotal?.count).toBe(27);
    expect(table.periodTotal?.distance.value).toBe(imperial ? '167.81 mi' : '270.00 Km');
    expect(totalsPanel.querySelector('.activity-total-overall')?.textContent).toContain(table.periodTotal?.distance.value);
    expect(totalsPanel.querySelector('.activity-total-overall .activity-total-coverage')?.textContent.trim()).toBe('26/27 activities');
    const activityCount = c.fixture.nativeElement.querySelectorAll('tr.activity-row').length;
    const metricReads = records.map(record => vi.spyOn(record, 'getStat'));
    const selections = c.haptics.selection.mock.calls.length;
    const expandTotals = requireTestElement(c.fixture.nativeElement.querySelector('.activity-total-toggle'), HTMLButtonElement);
    expect(expandTotals.getAttribute('aria-expanded')).toBe('false');
    expandTotals.click(); await render(c);
    expect(expandTotals.getAttribute('aria-expanded')).toBe('true');
    expect(visibleSportRows()).toHaveLength(2);
    expect(c.haptics.selection).toHaveBeenCalledTimes(selections + 1);
    expect(c.fixture.nativeElement.querySelectorAll('tr.activity-row')).toHaveLength(activityCount);
    expect(table.data.data).toHaveLength(27);

    for (const read of metricReads) expect(read).not.toHaveBeenCalled();
    const details = requireTestElement(c.fixture.nativeElement.querySelector(`[id="${expandTotals.getAttribute('aria-controls')}"]`), HTMLElement);
    expect(details?.hidden).toBe(false);
    expandTotals.click(); await render(c);
    expect(visibleSportRows()).toHaveLength(0);
    expect(details?.hidden).toBe(true);
    expect(expandTotals.getAttribute('aria-expanded')).toBe('false');
    expandTotals.click(); await render(c);
    expect(c.fixture.nativeElement.querySelectorAll('table[mat-table]')).toHaveLength(1);
    expect(totalsPanel.textContent).toContain('Totals');

    const totalNames = () => [...totalsPanel.querySelectorAll<HTMLElement>('.activity-total-sport .activity-total-name')]
      .map(name => name.textContent?.trim());

    expect(totalNames()).toEqual(['Cycling', 'Running']);
    expect(totalsPanel.querySelectorAll('.activity-total-sport app-activity-type-icon')).toHaveLength(2);
    expect(totalsPanel.querySelector('.activity-total-sport .activity-total-coverage')?.textContent.trim()).toBe('25/26 activities');
    expect(totalsPanel.querySelector<HTMLElement>('.activity-total-sport app-activity-type-icon mat-icon')?.style.color).toBe('rgb(18, 52, 86)');
    const gap = table.data.data.find(row => row.Event.getID() === 'log-0')[DataGradeAdjustedPaceAvg.type];
    expect(gap).toBe(imperial ? '07:30 min/m' : '04:40 min/km');
    expect(table.data.data.find(row => row.Event.getID() === 'log-26')[DataGradeAdjustedPaceAvg.type]).toBe('');
    expect(hydrate).not.toHaveBeenCalled();
    hydrate.mockRestore();
    expect(c.fixture.nativeElement.querySelector('th.mat-column-Average-Grade-Adjusted-Pace').textContent).toContain('GAP');
    const wrapper: HTMLElement = c.fixture.nativeElement.querySelector('.table-wrapper');
    wrapper.scrollIntoView = vi.fn();
    table.paginator.nextPage(); await render(c);
    expect(wrapper.scrollIntoView).toHaveBeenCalledOnce();
    expect(table.sportTotals.find(row => row.sport === 'Running')?.count).toBe(26);
    expect(visibleSportRows()).toHaveLength(2);
    table.search('Run 0'); await render(c);
    expect(table.sportTotals.map(row => [row.sport, row.count])).toEqual([['Running', 1]]);
    table.clearSearch(); await render(c);
    table.sort.sort({ id: DataGradeAdjustedPaceAvg.type, start: 'asc', disableClear: true }); await render(c);
    expect(table.data.sortData(table.data.filteredData, table.sort)
      .filter(row => row[DataGradeAdjustedPaceAvg.type] !== '')[0].Event.getID()).toBe('log-0');
    await table.selectedColumnsChange(['Distance']); await render(c);
    expect(totalNames()).toEqual(['Cycling', 'Running']);
    expect(totalsPanel.querySelectorAll('.activity-total-sport app-activity-type-icon')).toHaveLength(2);
    expect([...totalsPanel.querySelectorAll('.activity-total-overall dt')].map(label => label.textContent?.trim())).toEqual(['Time', 'Distance', 'Ascent']);
    await table.selectedColumnsChange(savedColumns); await render(c);
    expect(table.displayedColumns).toContain(DataGradeAdjustedPaceAvg.type);
    expect(c.user$.value.settings.dashboardSettings.tableSettings.selectedColumns).toEqual(savedColumns);
    expect(c.userService.updateUserProperties).toHaveBeenCalledTimes(3);
    c.component.selectSports(['Cycling']); await render(c);
    expect(table.sportTotals.map(row => row.sport)).toEqual(['Cycling']);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    c.component.selectPeriod('month'); await render(c);
    expect(table.selectedColumns).toEqual(savedColumns);
    expect(table.sportTotals.map(row => row.sport)).toEqual(['Cycling']);
  });

  it('uses Dashboard’s full-range query with bounded numeric dates by default', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 21, 12));

    try {
      const c = await setup();
      const data = records.map(record => ({ ...record, startDate: new Date(2026, 9, 21) }));
      c.events.getEventSummariesBy.mockReturnValue(of(data)); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledExactlyOnceWith(c.user$.value, [
        { fieldPath: 'startDate', opStr: '>=', value: new Date(2026, 8, 22).getTime() },
        { fieldPath: 'startDate', opStr: '<', value: new Date(2026, 9, 22).getTime() },
      ], 'startDate', false, 0);
      const table = c.fixture.debugElement.query(By.directive(EventTableStub)).componentInstance as EventTableStub;
      expect(table.events).toEqual(data); expect(table.presentation).toBe('dashboard');
      expect(table.hideGeneratedNames).toBe(true);
      expect(c.fixture.nativeElement.querySelector('.table-date-filter-button').textContent).toContain('30 days');
      expect(c.haptics.selection).not.toHaveBeenCalled();
      expect(c.events.getEventsPageOnceByWithMeta).not.toHaveBeenCalled();
      expect(c.events.getEventCountBy).not.toHaveBeenCalled();
      // Only the upload allowance needs an unfiltered count.
      expect(c.events.getEventCount).toHaveBeenCalledExactlyOnceWith(c.user$.value);
    } finally { vi.useRealTimers(); }
  });

  it('filters tags, sports and untagged locally without starting new queries', async () => {
    const c = await setup(); await render(c);
    c.component.selectTags(['ENDURANCE']); await render(c);
    expect(c.component.filteredEvents().map(e => e.getID())).toEqual(['a', 'b']);
    c.component.selectSports(['Ride']); await render(c);
    expect(c.component.filteredEvents().map(e => e.getID())).toEqual(['b']);
    c.component.selectSports(['Cycling']); c.component.selectTags(['endurance']);
    expect(c.haptics.selection).toHaveBeenCalledTimes(2);
    c.component.clearFilters(); await render(c);
    expect(c.component.period()).toBe('month'); expect(c.component.filteredEvents()).toHaveLength(3);
    c.component.selectTags([], true); await render(c);
    expect(c.component.filteredEvents()).toEqual([]);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    expect(c.catalog.listAllTags).toHaveBeenCalledOnce();
  });

  it('combines searchable tag and sport checkbox selections locally and removes each filter independently', async () => {
    const c = await setup();
    c.events.getEventSummariesBy.mockReturnValue(of([...records, event('no-tag', [])])); await render(c);

    const pickers = c.fixture.debugElement.queryAll(By.directive(ActivityFilterPickerComponent))
      .map(element => element.componentInstance as ActivityFilterPickerComponent);

    const tags = pickers.find(picker => picker.label() === 'Tags')!;
    const sports = pickers.find(picker => picker.label() === 'Sports')!;
    sports.selectionChange.emit(['Run', 'Ride']); await render(c);
    expect(c.component.selectedSports()).toEqual(['Cycling', 'Running']);
    tags.selectionChange.emit(['tag:endurance', 'untagged']); await render(c);
    expect(c.component.filteredEvents().map(record => record.getID())).toEqual(['a', 'b', 'no-tag']);
    expect(c.router.navigate.mock.lastCall[1].queryParams).toMatchObject({
      tag: ['Endurance'], untagged: '1', sport: ['Cycling', 'Running'],
    });
    expect(c.fixture.nativeElement.querySelectorAll('[event-table-active-filters]')).toHaveLength(0);
    expect(c.fixture.nativeElement.querySelector('.activity-explorer-filters').textContent).toContain('2 sports');
    expect(c.fixture.nativeElement.querySelector('.activity-explorer-filters').textContent).toContain('2 tags');
    c.component.removeTag('Endurance'); await render(c);
    expect(c.component.filteredEvents().map(record => record.getID())).toEqual(['no-tag']);
    c.component.removeSport('Running'); await render(c);
    expect(c.component.filteredEvents()).toEqual([]);
    c.component.clearFilters(); await render(c);
    expect(tags.summary()).toBe('All tags'); expect(sports.summary()).toBe('All sports');
    expect(c.component.filteredEvents()).toHaveLength(4);
    expect(c.haptics.selection).toHaveBeenCalledTimes(5);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce(); expect(c.catalog.listAllTags).toHaveBeenCalledOnce();
    expect(c.events.getEventCount).toHaveBeenCalledOnce(); expect(c.events.getEventCountBy).not.toHaveBeenCalled();
    expect(c.events.getEventsPageOnceByWithMeta).not.toHaveBeenCalled();
  });

  it('hydrates repeated tag and sport URL parameters silently and retains selected choices absent from the range', async () => {
    const c = await setup();
    c.params$.next(convertToParamMap({ tag: ['ENDURANCE', 'Recovery', 'endurance'], sport: ['run', 'Running', 'Ride'] })); await render(c);
    expect(c.component.selectedTags()).toEqual(['ENDURANCE', 'Recovery']);
    expect(c.component.selectedTagNames()).toEqual(['Endurance', 'Recovery']);
    expect(c.component.selectedSports()).toEqual(['Cycling', 'Running']);
    expect(c.component.filteredEvents()).toHaveLength(3);
    c.params$.next(convertToParamMap({ tag: ['Missing saved', 'Recovery'], sport: ['Rowing', 'Run'] })); await render(c);
    expect(c.component.tagOptions().some(option => option.value === 'tag:missing saved')).toBe(true);
    expect(c.component.sports()).toContain('Rowing');
    c.component.selectSports(['Running', 'Rowing', 'Run']);
    c.component.selectTags(['recovery', 'missing saved']); await render(c);
    expect(c.haptics.selection).not.toHaveBeenCalled(); expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
  });

  it('applies one bounded custom range only after submitting both dates, with inclusive results', async () => {
    const c = await setup(); await render(c);
    c.component.selectPeriod('custom'); await render(c);
    expect(c.component.period()).toBe('month'); expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    expect(c.fixture.nativeElement.querySelector('mat-select[aria-label="Date range"]')).toBeNull();
    const controls = [...c.fixture.nativeElement.querySelectorAll('.activity-explorer-filters > *')];
    expect(controls.map(control => control.tagName)).toEqual(['APP-TABLE-DATE-FILTER', 'APP-ACTIVITY-FILTER-PICKER', 'APP-ACTIVITY-FILTER-PICKER']);
    expect(c.fixture.nativeElement.querySelector('.activity-explorer-filters mat-form-field')).toBeNull();
    expect(c.fixture.nativeElement.querySelector('form')).toBeNull();
    c.component.customDateForm.setValue({ start: dayjs('2026-09-03'), end: null }); await render(c);
    c.component.applyCustomRange(); expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    c.component.customDateForm.setValue({ start: dayjs('2026-09-03'), end: dayjs('2026-09-04') }); await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce(); expect(c.haptics.selection).not.toHaveBeenCalled();

    const data = [
      { ...event('before', []), startDate: new Date(2026, 8, 2, 23, 59, 59, 999) },
      { ...event('first', []), startDate: new Date(2026, 8, 3) },
      { ...event('last', []), startDate: new Date(2026, 8, 4, 23, 59, 59, 999) },
      { ...event('after', []), startDate: new Date(2026, 8, 5) },
    ];

    c.events.getEventSummariesBy.mockReturnValue(of(data));
    c.component.applyCustomRange();
    await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    expect(c.events.getEventSummariesBy).toHaveBeenLastCalledWith(c.user$.value, [
      { fieldPath: 'startDate', opStr: '>=', value: new Date(2026, 8, 3).getTime() },
      { fieldPath: 'startDate', opStr: '<', value: new Date(2026, 8, 5).getTime() },
    ], 'startDate', false, 0);
    expect(c.component.filteredEvents().map(event => event.getID())).toEqual(['first', 'last']);
    expect(c.router.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({
      queryParams: expect.objectContaining({ period: 'custom', start: '2026-09-03', end: '2026-09-04' }),
    }));
    expect(c.haptics.selection).toHaveBeenCalledOnce();
    c.component.applyCustomRange(); c.component.selectPeriod('custom'); await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2); expect(c.haptics.selection).toHaveBeenCalledOnce();
    expect(c.events.getEventCountBy).not.toHaveBeenCalled(); expect(c.events.getEventCount).toHaveBeenCalledOnce();
    expect(c.events.getEventsPageOnceByWithMeta).not.toHaveBeenCalled();
  });

  it('validates incomplete and reversed custom dates without queries and cancels without changing the range', async () => {
    const c = await setup(); await render(c); c.component.selectPeriod('custom'); await render(c);
    c.component.customDateForm.setValue({ start: dayjs('2026-09-03'), end: null }); c.component.applyCustomRange();
    expect(c.component.customDateForm.invalid).toBe(true);
    c.component.customDateForm.controls.end.setValue(dayjs('2026-09-02')); c.component.applyCustomRange();
    expect(c.component.customDateForm.hasError('dateOrder')).toBe(true);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce(); expect(c.haptics.selection).not.toHaveBeenCalled();
    c.component.cancelCustomRange(); await render(c);
    expect(c.component.period()).toBe('month'); expect(c.component.showCustomRange()).toBe(false);
    expect(c.fixture.nativeElement.querySelector('.table-date-filter-button').textContent).toContain('30 days');
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce(); expect(c.haptics.selection).toHaveBeenCalledOnce();
  });

  it('supports selecting both dates in the calendar without a query until Apply', async () => {
    const c = await setup(); await render(c);
    const picker = c.fixture.debugElement.query(By.directive(MatDateRangePicker)).componentInstance as MatDateRangePicker<Dayjs>;
    picker.startAt = dayjs('2026-09-01');
    const adapter = c.fixture.debugElement.query(By.directive(MatDateRangeInput)).injector.get(DateAdapter) as DateAdapter<Dayjs>;
    await openCustomDates(c);
    const previousStart = c.component.customDateForm.controls.start.value?.format('YYYY-MM-DD');
    expect(c.haptics.selection).toHaveBeenCalledTimes(2);
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    expect(overlay.querySelector('mat-calendar')).not.toBeNull();

    const clickDate = (date: string) => {
      const label = adapter.format(dayjs(date), 'LL');
      const cell = Array.from(overlay.querySelectorAll<HTMLElement>('[aria-label]')).find(element => element.getAttribute('aria-label') === label);
      expect(cell, `Calendar date ${label}`).toBeDefined(); cell!.click();
    };

    clickDate('2026-09-03'); await render(c);
    expect(c.component.customDateForm.controls.start.value?.format('YYYY-MM-DD')).toBe(previousStart);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    clickDate('2026-09-04'); await render(c);
    expect(c.component.customDateForm.controls.end.value?.format('YYYY-MM-DD')).not.toBe('2026-09-04');
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    const apply = requireTestElement(overlay.querySelector('button[matDateRangePickerApply]'), HTMLButtonElement);
    expect(apply.disabled).toBe(false); apply.click(); await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    expect(c.component.customDateForm.controls.start.value?.format('YYYY-MM-DD')).toBe('2026-09-03');
    expect(c.component.customDateForm.controls.end.value?.format('YYYY-MM-DD')).toBe('2026-09-04');
    expect(c.events.getEventSummariesBy.mock.lastCall[1][1].value).toBe(new Date(2026, 8, 5).getTime());
    expect(c.haptics.selection).toHaveBeenCalledTimes(3);

    // Calendar actions keep their pending model separate from the applied field.
    await openCustomDates(c);
    clickDate('2026-09-10'); await render(c);
    clickDate('2026-09-11'); await render(c);
    expect(c.component.customDateForm.controls.start.value?.format('YYYY-MM-DD')).toBe('2026-09-03');
    overlay.querySelector<HTMLButtonElement>('button[matDateRangePickerCancel]')!.click(); await render(c);
    expect(c.component.customDateForm.controls.end.value?.format('YYYY-MM-DD')).toBe('2026-09-04');
    expect(c.component.showCustomRange()).toBe(true);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    expect(c.haptics.selection).toHaveBeenCalledTimes(6);
  });

  it('clears applied custom dates back to Last 30 days and preserves other filters', async () => {
    const c = await setup('Endurance'); await render(c);
    c.component.selectPeriod('week'); await render(c); c.component.selectPeriod('custom'); await render(c);
    c.component.cancelCustomRange(); await render(c);
    expect(c.component.period()).toBe('week'); expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    c.component.selectPeriod('custom'); await render(c);
    c.component.customDateForm.setValue({ start: dayjs('2026-09-03'), end: dayjs('2026-09-04') }); c.component.applyCustomRange(); await render(c);
    expect(c.fixture.nativeElement.querySelector('.table-date-filter-button').textContent).toContain('3–4 Sep 2026');
    const clear = requireTestElement(c.fixture.nativeElement.querySelector('button[aria-label="Clear custom dates and show date presets"]'), HTMLButtonElement);
    clear.focus(); clear.click(); await render(c);
    expect(c.component.period()).toBe('month'); expect(c.component.selectedTags()).toEqual(['Endurance']);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(4); expect(c.events.getEventSummariesBy.mock.lastCall[1]).toHaveLength(2);
    expect(c.fixture.nativeElement.querySelector('.table-date-filter-button').textContent).toContain('30 days');
    expect(document.activeElement).toBe(c.fixture.nativeElement.querySelector('.table-date-filter-button'));
    expect(c.router.navigate.mock.lastCall[1].queryParams).toMatchObject({ period: 'month', start: null, end: null });
  });

  it('restores keyboard focus after cancelling a custom calendar without changing the range', async () => {
    const c = await setup(); await render(c); await openCustomDates(c);
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const cancel = overlay.querySelector<HTMLButtonElement>('button[matDateRangePickerCancel]')!;
    cancel.focus(); cancel.click(); await render(c);
    expect(document.activeElement).toBe(c.fixture.nativeElement.querySelector('.table-date-filter-button'));
    expect(c.component.period()).toBe('month'); expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    expect(c.events.getEventCountBy).not.toHaveBeenCalled(); expect(c.events.getEventsPageOnceByWithMeta).not.toHaveBeenCalled();
  });

  it('hydrates saved custom dates silently and queries once when only their bounds change', async () => {
    const c = await setup('Endurance');
    const query = { tag: 'Endurance', period: 'custom', start: '2026-09-03', end: '2026-09-04' };
    c.params$.next(convertToParamMap(query)); await render(c);
    expect(c.component.period()).toBe('custom'); expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    expect(c.events.getEventSummariesBy.mock.lastCall[1]).toEqual([
      { fieldPath: 'startDate', opStr: '>=', value: new Date(2026, 8, 3).getTime() },
      { fieldPath: 'startDate', opStr: '<', value: new Date(2026, 8, 5).getTime() },
    ]);
    expect(c.component.customDateForm.controls.start.value?.format('YYYY-MM-DD')).toBe(query.start);
    c.params$.next(convertToParamMap(query)); await render(c); expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    c.params$.next(convertToParamMap({ ...query, end: '2026-09-05' })); await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    expect(c.events.getEventSummariesBy.mock.lastCall[1][1].value).toBe(new Date(2026, 8, 6).getTime());
    expect(c.haptics.selection).not.toHaveBeenCalled();
    c.component.customDateForm.controls.end.setValue(dayjs('2026-09-09')); c.component.customDateForm.markAsDirty();
    c.component.cancelCustomRange(); await render(c);
    expect(c.component.customDateForm.controls.end.value?.format('YYYY-MM-DD')).toBe('2026-09-05');
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    c.component.selectTags(['Race day']); await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    c.component.selectPeriod('week'); await render(c);
    expect(c.component.customDates()).toBeNull(); expect(c.component.showCustomRange()).toBe(false);
    expect(c.router.navigate.mock.lastCall[1].queryParams).toMatchObject({ period: 'week', start: null, end: null });
  });

  it.each([
    { period: 'custom' },
    { period: 'custom', start: '2026-10-02', end: '2026-10-01' },
    { period: 'custom', start: '2026-02-30', end: '2026-03-01' },
  ])('falls back to the bounded default for an invalid custom link: %j', async query => {
    const c = await setup(); c.params$.next(convertToParamMap(query)); await render(c);
    expect(c.component.period()).toBe('month'); expect(c.component.customDates()).toBeNull();
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce(); expect(c.events.getEventSummariesBy.mock.lastCall[1]).toHaveLength(2);
    expect(c.router.navigate.mock.lastCall[1]).toMatchObject({ replaceUrl: true, queryParams: { period: 'month', start: null, end: null } });
    expect(c.haptics.selection).not.toHaveBeenCalled();
  });

  it('keeps fixed custom bounds across midnight and does not discard unsubmitted edits on a tag URL update', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 9, 21, 23, 59));

    try {
      const c = await setup();
      const query = { period: 'custom', start: '2026-10-01', end: '2026-10-21' };
      c.params$.next(convertToParamMap(query)); await render(c);
      c.component.customDateForm.controls.end.setValue(dayjs('2026-10-25')); c.component.customDateForm.markAsDirty();
      c.params$.next(convertToParamMap({ ...query, tag: 'Endurance' })); await render(c);
      expect(c.component.customDateForm.controls.end.value?.format('YYYY-MM-DD')).toBe('2026-10-25');
      vi.setSystemTime(new Date(2026, 9, 22, 0, 1)); c.component.refreshLocalDay(); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
      c.component.clearFilters(); await render(c);
      expect(c.component.period()).toBe('month'); expect(c.component.customDates()).toBeNull();
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('places All dates last and keeps the displayed range and query until confirmation', async () => {
    const c = await setup(); await render(c);
    const select = c.fixture.debugElement.query(By.directive(TableDateFilterComponent)).componentInstance as TableDateFilterComponent;
    expect(select.options().at(-1)?.value).toBe('all');
    select.selectionChange.emit('all'); await render(c);
    expect(select.value()).toBe('month'); expect(c.component.period()).toBe('month');
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    expect(c.dialog.open).toHaveBeenCalledExactlyOnceWith(ConfirmationDialogComponent, {
      data: {
        title: 'Load all activity history?',
        message: expect.stringContaining('entire activity history'),
        confirmText: 'Load all activities', cancelText: 'Keep current range',
      },
    });
    expect(c.dialog.open.mock.lastCall[1].data.message).toContain('uses more data');
    c.component.selectPeriod('all'); expect(c.dialog.open).toHaveBeenCalledOnce();
    c.dialogs[0].close(true); await render(c);
    expect(select.value()).toBe('all'); expect(c.component.period()).toBe('all');
    const dateField = c.fixture.nativeElement.querySelector('.table-date-filter-button');
    expect(dateField.textContent).toContain('All dates');
    // The shared dialog owns its confirmation button's feedback; do not repeat it here.
    expect(c.haptics.selection).toHaveBeenCalledOnce();
    expect(c.events.getEventSummariesBy).toHaveBeenLastCalledWith(c.user$.value, [], 'startDate', false, 0);
    c.params$.next(convertToParamMap({ period: 'all' })); await render(c);
    expect(c.dialog.open).toHaveBeenCalledOnce(); expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    c.component.selectTags(['Endurance']); await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    c.component.clearFilters(); await render(c);
    expect(c.component.period()).toBe('month');
    expect(c.events.getEventSummariesBy.mock.lastCall[1]).toHaveLength(2);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(3);
    c.component.clearFilters(); expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(3);
  });

  it.each([false, undefined])('keeps the current range without a query when All dates is dismissed with %s', async result => {
    const c = await setup(); await render(c);
    c.component.selectPeriod('week'); await render(c);
    c.component.selectPeriod('all'); c.dialogs[0].close(result); await render(c);
    expect(c.component.period()).toBe('week');
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    expect(c.events.getEventSummariesBy.mock.calls.every(call => call[1].length === 2)).toBe(true);
  });

  it('hydrates saved filters silently and only queries again when the date range changes', async () => {
    const c = await setup('Endurance'); await render(c);
    expect(c.component.filteredEvents()).toHaveLength(2);
    c.params$.next(convertToParamMap({ tag: 'Recovery', sport: 'Run', period: 'month' })); await render(c);
    expect(c.component.filteredEvents().map(e => e.getID())).toEqual(['c']);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    c.params$.next(convertToParamMap({ untagged: '1', period: 'week' })); await render(c);
    expect(c.component.untagged()).toBe(true); expect(c.component.filteredEvents()).toEqual([]);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    expect(c.haptics.selection).not.toHaveBeenCalled();
  });

  it('warns for an initial All dates link before any activity query and safely falls back on cancel', async () => {
    const c = await setup(); c.params$.next(convertToParamMap({ tag: 'Endurance', period: 'all' })); await render(c);
    expect(c.dialog.open).toHaveBeenCalledOnce(); expect(c.events.getEventSummariesBy).not.toHaveBeenCalled();
    expect(c.haptics.selection).not.toHaveBeenCalled();
    c.dialogs[0].close(false); await render(c);
    expect(c.component.period()).toBe('month'); expect(c.component.selectedTags()).toEqual(['Endurance']);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce(); expect(c.events.getEventSummariesBy.mock.lastCall[1]).toHaveLength(2);
    expect(c.router.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({
      queryParams: expect.objectContaining({ tag: ['Endurance'], period: 'month' }), replaceUrl: true,
    }));
    expect(c.haptics.selection).not.toHaveBeenCalled();
  });

  it('requires confirmation for browser navigation to All dates and does not requery on cancel', async () => {
    const c = await setup(); await render(c);
    c.params$.next(convertToParamMap({ period: 'all' })); await render(c);
    expect(c.component.period()).toBe('month'); expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    c.dialogs[0].close(false); await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    c.params$.next(convertToParamMap({ period: 'all' })); c.dialogs[1].close(true); await render(c);
    expect(c.component.period()).toBe('all');
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2); expect(c.events.getEventSummariesBy.mock.lastCall[1]).toEqual([]);
    expect(c.haptics.selection).not.toHaveBeenCalled();
  });

  it('closes a pending warning on date navigation, account changes and teardown', async () => {
    const c = await setup(); await render(c);
    c.component.selectPeriod('all');
    c.params$.next(convertToParamMap({ period: 'week' })); await render(c);
    expect(c.dialogs[0].close).toHaveBeenCalledExactlyOnceWith(false);
    c.dialogs[0].closed$.next(true); expect(c.component.period()).toBe('week');
    c.component.selectPeriod('all');
    c.auth.currentUser = { uid: 'owner' }; c.authState$.next(c.auth.currentUser); await render(c);
    expect(c.dialogs[1].close).toHaveBeenCalledExactlyOnceWith(false);
    c.component.selectPeriod('all'); c.fixture.destroy();
    expect(c.dialogs[2].close).toHaveBeenCalledExactlyOnceWith(false);
    expect(c.events.getEventSummariesBy.mock.calls.every(call => call[1].length === 2)).toBe(true);
  });

  it('does not reuse full-history confirmation after the signed-in session changes', async () => {
    const c = await setup(); await render(c);
    c.component.selectPeriod('all'); c.dialogs[0].close(true); await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    c.auth.currentUser = { uid: 'owner' }; c.authState$.next(c.auth.currentUser); await render(c);
    expect(c.component.period()).toBe('month'); expect(c.dialog.open).toHaveBeenCalledTimes(2);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    c.dialogs[1].close(false); await render(c);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(3);
    expect(c.events.getEventSummariesBy.mock.lastCall[1]).toHaveLength(2);
  });

  it('keeps literal tag names separate from the Untagged option', async () => {
    const c = await setup();
    c.events.getEventSummariesBy.mockReturnValue(of([event('empty', []), event('named', ['__none', 'untagged'])])); await render(c);
    c.component.selectTags([], true); await render(c);
    expect(c.component.filteredEvents().map(e => e.getID())).toEqual(['empty']);
    c.component.selectTags(['__none']); await render(c);
    expect(c.component.filteredEvents().map(e => e.getID())).toEqual(['named']);
    c.component.selectTagFilters(['untagged']); await render(c);
    expect(c.component.filteredEvents().map(e => e.getID())).toEqual(['empty']);
    c.component.selectTagFilters(['tag:untagged']); await render(c);
    expect(c.component.filteredEvents().map(e => e.getID())).toEqual(['named']);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
  });

  it('matches canonical sport aliases and excludes generated comparisons from the table', async () => {
    const c = await setup();
    c.events.getEventSummariesBy.mockReturnValue(of([
      { ...event('run', []), getActivityTypesAsArray: () => ['Run'] },
      { ...event('running', []), getActivityTypesAsArray: () => ['Running'] },
      { ...event('comparison', []), isMerge: true },
      { ...event('benchmark', []), hasBenchmark: true },
    ]));
    c.params$.next(convertToParamMap({ sport: 'run' })); await render(c);
    expect(c.component.selectedSports()).toEqual(['Running']); expect(c.component.filteredEvents()).toHaveLength(2);
    expect(c.component.sports()).toContain('Cycling');
    c.component.selectSports(['Run']); expect(c.haptics.selection).not.toHaveBeenCalled();
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
  });

  it('toggles loaded merged rows locally, preserves other filters and restores URL choices silently', async () => {
    const c = await setup();
    c.events.getEventSummariesBy.mockReturnValue(of([
      event('run', ['Endurance']),
      { ...event('merged', ['Endurance']), isMerge: true },
      { ...event('benchmark', ['Endurance']), hasBenchmark: true },
    ]));
    await render(c);
    const toggle = c.fixture.debugElement.query(By.css('app-merged-activities-toggle'));
    expect(toggle).toBeTruthy();
    c.component.selectTags(['Endurance']);
    c.haptics.selection.mockClear();
    toggle.componentInstance.checkedChange.emit(true);
    await render(c);
    expect(c.component.filteredEvents().map(record => record.getID())).toEqual(['run', 'merged']);
    expect(c.component.selectedTags()).toEqual(['Endurance']);
    expect(c.router.navigate.mock.lastCall[1].queryParams.merged).toBe('1');
    expect(c.haptics.selection).toHaveBeenCalledTimes(1);
    c.component.selectMergedEvents(true);
    expect(c.haptics.selection).toHaveBeenCalledTimes(1);
    c.component.selectMergedEvents(false);
    expect(c.component.filteredEvents().map(record => record.getID())).toEqual(['run']);
    c.haptics.selection.mockClear();
    c.params$.next(convertToParamMap({ merged: '1' })); await render(c);
    expect(c.component.includeMergedEvents()).toBe(true);
    expect(c.haptics.selection).not.toHaveBeenCalled();
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    expect(c.events.getEventCountBy).not.toHaveBeenCalled();
    expect(c.events.getEventsPageOnceByWithMeta).not.toHaveBeenCalled();
  });

  it('uses one live listener for subsequent activity updates without repeating the query', async () => {
    const c = await setup(); const live = new Subject<AppEventInterface[]>();
    c.events.getEventSummariesBy.mockReturnValue(live); c.fixture.detectChanges();
    expect(c.component.loading()).toBe(true);
    live.next(records); await render(c);
    live.next([...records, event('new', [])]); await render(c);
    expect(c.component.events()).toHaveLength(4); expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    expect(c.haptics.selection).not.toHaveBeenCalled(); expect(c.haptics.error).not.toHaveBeenCalled();
  });

  it('cancels the previous listener on range changes, account changes and teardown', async () => {
    const c = await setup(); const first = new Subject<AppEventInterface[]>();
    const session = new Subject<AppEventInterface[]>();
    c.events.getEventSummariesBy.mockReturnValueOnce(first); c.fixture.detectChanges();
    expect(first.observed).toBe(true);
    c.component.selectPeriod('year'); await render(c); expect(first.observed).toBe(false);
    first.next([event('old-range', ['Private'])]); expect(c.component.events()).toEqual(records);
    c.events.getEventSummariesBy.mockReturnValueOnce(session); c.component.refresh();
    c.auth.currentUser = { uid: 'owner' }; c.authState$.next(c.auth.currentUser); await render(c);
    expect(session.observed).toBe(false);
    session.next([event('old-owner', ['Private'])]); expect(c.component.events()).toEqual(records);
    const last = new Subject<AppEventInterface[]>(); c.events.getEventSummariesBy.mockReturnValueOnce(last); c.component.refresh();
    expect(last.observed).toBe(true); c.fixture.destroy(); expect(last.observed).toBe(false);
    last.next([event('destroyed', [])]); expect(c.component.events()).toEqual([]);
  });

  it('retries a failed range query with one action feedback and only reports explicit failures', async () => {
    const c = await setup();
    c.events.getEventSummariesBy.mockReturnValueOnce(throwError(() => new Error('offline')))
      .mockReturnValueOnce(throwError(() => new Error('still offline')));
    await render(c); expect(c.component.historyError()).toBe(true);
    expect(c.haptics.error).not.toHaveBeenCalled();
    c.component.retryActivities(); await render(c);
    expect(c.haptics.selection).toHaveBeenCalledOnce(); expect(c.haptics.error).toHaveBeenCalledOnce();
    c.component.retryActivities(); await render(c);
    expect(c.component.events()).toEqual(records); expect(c.component.historyError()).toBe(false);
    const reads = c.events.getEventSummariesBy.mock.calls.length;
    c.component.retryActivities(); expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(reads);
  });

  it('applies confirmed edits and deletions without restarting the live query', async () => {
    const c = await setup('Endurance'); await render(c);
    c.component.onEventsChange({ userID: 'owner', updatedTags: { b: ['New label'] }, deletedEventIDs: ['a'] }); await render(c);
    expect(c.component.filteredEvents()).toEqual([]);
    expect(c.component.library().map(t => t.name)).toContain('New label');
    c.component.selectTags(['New label']); await render(c);
    expect(c.component.filteredEvents().map(e => e.getID())).toEqual(['b']);
    expect(c.component.filteredEvents()[0].benchmarkReviewTags).toBeUndefined();
    c.component.onEventsChange({ userID: 'owner', updatedTags: { b: [] }, deletedEventIDs: [] });
    c.component.selectTags([], true); await render(c);
    expect(c.component.filteredEvents().map(e => e.getID())).toEqual(['b']);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
  });

  it('ignores detached table mutations from a previous account', async () => {
    const c = await setup(); await render(c);
    const table = c.fixture.debugElement.query(By.directive(EventTableStub)).componentInstance as EventTableStub;
    c.auth.currentUser = { uid: 'other' }; c.authState$.next(c.auth.currentUser); c.user$.next(new User('other') as AppUserInterface); await render(c);
    table.eventsChange.emit({ userID: 'owner', updatedTags: { a: ['Private'] }, deletedEventIDs: ['b'] }); await render(c);
    expect(c.component.events()).toEqual(records); expect(c.component.library().map(t => t.name)).not.toContain('Private');
  });

  it('keeps the table instance and query when unit, column, sort or page-size preferences change', async () => {
    const c = await setup(); await render(c);
    const table = c.fixture.debugElement.query(By.directive(EventTableStub)).componentInstance as EventTableStub;
    const previousEvents = table.events;
    const profile = new User('owner') as AppUserInterface;
    profile.settings = AppUserUtilities.fillMissingAppSettings(profile);
    profile.settings.unitSettings = { ...getDefaultUserUnitSettings(), distanceUnits: DistanceUnits.Miles };
    profile.settings.dashboardSettings.tableSettings.eventsPerPage = 25;
    c.user$.next(profile); await render(c);
    expect(c.fixture.debugElement.query(By.directive(EventTableStub)).componentInstance).toBe(table);
    expect(table.user.settings.unitSettings.distanceUnits).toBe(DistanceUnits.Miles);
    expect(table.events).not.toBe(previousEvents); expect(table.events).toEqual(previousEvents);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
  });

  it('retries tag catalog errors without refetching activities', async () => {
    const c = await setup(); c.catalog.listAllTags.mockRejectedValueOnce(new Error('offline')); await render(c);
    expect(c.component.catalogError()).toBe(true); c.component.retryCatalog(); await render(c);
    expect(c.catalog.listAllTags).toHaveBeenLastCalledWith('owner', true);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
  });

  it('retains an in-flight tag catalog across date range changes', async () => {
    const c = await setup(); let resolveTags: (tags: string[]) => void;
    c.catalog.listAllTags.mockReturnValueOnce(new Promise<string[]>(resolve => { resolveTags = resolve; }));
    c.fixture.detectChanges(); c.component.selectPeriod('year');
    resolveTags!(['Saved tag']); await render(c);
    expect(c.component.catalogLoading()).toBe(false); expect(c.component.library().map(t => t.name)).toContain('Saved tag');
    expect(c.catalog.listAllTags).toHaveBeenCalledOnce();
  });

  it('rolls relative date bounds forward at midnight silently and cleans up its listener and clock', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }); vi.setSystemTime(new Date(2026, 9, 21, 23, 59, 30));
    const c = await setup();

    try {
      c.params$.next(convertToParamMap({ period: 'week' })); await render(c);
      const clock = vi.spyOn(c.component, 'refreshLocalDay');
      await vi.advanceTimersByTimeAsync(60_000); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(c.events.getEventSummariesBy.mock.lastCall[1]).toEqual([
        { fieldPath: 'startDate', opStr: '>=', value: new Date(2026, 9, 16).getTime() },
        { fieldPath: 'startDate', opStr: '<', value: new Date(2026, 9, 23).getTime() },
      ]);
      expect(c.haptics.selection).not.toHaveBeenCalled();
      c.fixture.destroy(); await vi.advanceTimersByTimeAsync(60_000); expect(clock).toHaveBeenCalledOnce();
    } finally { c.fixture.destroy(); vi.useRealTimers(); }
  });

  it('keeps the merged control in place through consecutive range changes and clears it on account changes', async () => {
    const c = await setup();
    c.events.getEventSummariesBy.mockReturnValue(of([{ ...records[0], isMerge: true }]));
    await render(c);
    expect(c.component.hasMergedEvents()).toBe(true);
    c.events.getEventSummariesBy.mockReturnValue(new Subject());
    c.component.selectPeriod('week'); c.fixture.detectChanges();
    expect(c.component.loading()).toBe(true); expect(c.component.hasMergedEvents()).toBe(true);
    c.component.selectPeriod('year'); c.fixture.detectChanges();
    expect(c.component.hasMergedEvents()).toBe(true);
    c.auth.currentUser = null; c.authState$.next(null); c.fixture.detectChanges();
    expect(c.component.hasMergedEvents()).toBe(false);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(3);
    c.fixture.destroy();
  });

  it('uses aligned skeleton cells initially and retains real rows and the merged control while refreshing without extra reads', async () => {
    const c = await setup('', true);
    const stream = new Subject<AppEventInterface[]>();
    c.events.getEventSummariesBy.mockReturnValue(stream);
    const settle = async () => { c.fixture.detectChanges(); await c.fixture.whenStable(); c.fixture.detectChanges(); };

    await settle();
    const root = requireTestElement(c.fixture.nativeElement, HTMLElement);
    const table = c.fixture.debugElement.query(By.directive(EventTableComponent)).componentInstance as EventTableComponent;
    const header = root.querySelector('.event-table-header');
    const paginator = table.paginator;
    const placeholders = root.querySelectorAll('.activity-table-skeleton-row');
    expect(placeholders).toHaveLength(4);

    for (const row of placeholders) expect(row.querySelectorAll('.activity-table-skeleton')).toHaveLength(table.displayedColumns.length);
    expect(root.querySelector('mat-progress-bar')).toBeNull();
    expect(root.querySelector('mat-spinner, app-loading-overlay, app-shade')).toBeNull();
    expect(root.querySelector('table[mat-table]')?.hasAttribute('inert')).toBe(true);
    expect(root.querySelector('.table-wrapper')?.hasAttribute('inert')).toBe(false);
    expect(root.querySelector('.activity-table-loading-status')?.textContent).toContain('Loading activities');

    const makeRecord = (id: string, merged = false) => {
      const record: AppEventInterface = EventImporterJSON.getEventFromJSON({ name: 'Sample ride', startDate: Date.now(), endDate: Date.now(), srcFileType: FileType.FIT, privacy: Privacy.Private, stats: {}, activities: [] });
      record.setID(id); record.isMerge = merged;
      record.addStat(new DataActivityTypes([ActivityTypes.Cycling])); record.addStat(new DataDeviceNames([])); record.addStat(new DataDistance(1000));

      return record;
    };

    stream.next([makeRecord('initial'), makeRecord('merged', true)]); await render(c);
    const row = root.querySelector('tr.activity-row');
    const rowActions = c.fixture.debugElement.query(By.directive(EventActionsComponent)).componentInstance as EventActionsComponent;
    expect(rowActions.disabled).toBe(false);
    const columnPicker = c.fixture.debugElement.query(By.directive(EventTableActionsComponent)).componentInstance as EventTableActionsComponent;
    expect(columnPicker.disabled).toBe(false);
    expect(row).toBeTruthy(); expect(root.querySelector('.merged-events-button')).toBeTruthy();
    expect(root.querySelectorAll('.activity-table-skeleton')).toHaveLength(0);
    expect(paginator.length).toBe(1);
    table.search('ride'); await render(c);
    c.component.refresh(); await settle();
    expect(root.querySelector('tr.activity-row')).toBe(row);
    expect(c.fixture.debugElement.query(By.directive(EventActionsComponent)).componentInstance).toBe(rowActions);
    expect(rowActions.disabled).toBe(true);
    expect(columnPicker.disabled).toBe(true);
    expect(root.querySelector('.event-table-header')).toBe(header);
    expect(table.paginator).toBe(paginator); expect(paginator.length).toBe(1); expect(paginator.disabled).toBe(true);
    expect(root.querySelector('.activity-table-loading-status')?.textContent).toContain('Updating activities');
    expect(root.querySelector('.activity-table-loading-status')?.textContent).toContain('Showing previous results');
    expect(root.querySelectorAll('mat-progress-bar')).toHaveLength(1);
    expect(root.querySelector('mat-progress-bar')?.getAttribute('aria-label')).toBe('Updating activities');
    const clearSearch = root.querySelector<HTMLButtonElement>('.table-search-clear');
    expect(clearSearch.disabled).toBe(true);
    clearSearch.click();
    expect(table.searchTerm).toBe('ride');
    expect(root.querySelector('.merged-events-button')).toBeTruthy(); expect(root.querySelector('.merge-toggle-hint')).toBeNull();
    stream.next([makeRecord('refreshed')]); await render(c);
    expect(table.data.data.map(row => row.Event.getID())).toEqual(['refreshed']);
    expect(c.fixture.debugElement.query(By.directive(EventActionsComponent)).componentInstance.disabled).toBe(false);
    expect(columnPicker.disabled).toBe(false);
    expect(paginator.disabled).toBe(false); expect(root.querySelector('mat-progress-bar')).toBeNull();
    expect(clearSearch.disabled).toBe(false);
    expect(root.querySelector('table[mat-table]')?.hasAttribute('inert')).toBe(false);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    expect(c.events.getEventCount).toHaveBeenCalledTimes(2); expect(c.events.getEventCountBy).not.toHaveBeenCalled();
    expect(c.events.getEventsPageOnceByWithMeta).not.toHaveBeenCalled();
    c.fixture.destroy();
  });

  it('shows the compact notice only for ready empty results and opens existing date controls without queries or duplicate feedback', async () => {
    const c = await setup('', true);
    const stream = new Subject<AppEventInterface[]>();
    c.events.getEventSummariesBy.mockReturnValue(stream);
    const settle = async () => { c.fixture.detectChanges(); await c.fixture.whenStable(); c.fixture.detectChanges(); };

    await settle();
    const root = requireTestElement(c.fixture.nativeElement, HTMLElement);
    expect(c.component.loading()).toBe(true); expect(root.querySelector('.activity-table-empty')).toBeNull();
    stream.next([]); await render(c);
    const table = c.fixture.debugElement.query(By.directive(EventTableComponent)).componentInstance as EventTableComponent;
    const paginator = table.paginator, sort = table.sort, columns = [...table.selectedColumns];
    expect(root.querySelector('.activity-table-empty-copy')?.textContent).toContain('No activities in this date range');
    expect(root.querySelector('.activity-table-empty-copy p')?.textContent).toBe('Try a wider date range.');
    expect(root.querySelector('.event-table-header').textContent).toContain('Date');
    expect(root.querySelector('.qs-glass-card-panel')).not.toBeNull();
    expect(root.querySelector<HTMLElement>('mat-paginator')?.hidden).toBe(true);
    expect(c.haptics.selection).not.toHaveBeenCalled();
    root.querySelector<HTMLButtonElement>('[event-table-empty-action]')!.click(); await settle();
    const presets = c.fixture.debugElement.query(By.directive(TableDateFilterComponent)).query(By.directive(MatMenuTrigger)).injector.get(MatMenuTrigger);
    expect(presets.menuOpen).toBe(true); expect(c.haptics.selection).toHaveBeenCalledOnce();
    c.component.openDateFilter(); expect(c.haptics.selection).toHaveBeenCalledOnce();
    presets.closeMenu(); await settle();
    expect(document.activeElement?.classList.contains('table-date-filter-button')).toBe(true);
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    await openCustomDates(c); c.haptics.selection.mockClear();
    const picker = c.fixture.debugElement.query(By.directive(MatDateRangePicker)).componentInstance as MatDateRangePicker<Dayjs>;
    expect(picker.opened).toBe(true); c.component.openDateFilter(); await settle();
    expect(c.haptics.selection).not.toHaveBeenCalled(); expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    picker.close(); await settle(); expect(document.activeElement?.classList.contains('table-date-filter-button')).toBe(true);

    const record: AppEventInterface = EventImporterJSON.getEventFromJSON({ name: 'Sample ride', startDate: Date.now(), endDate: Date.now(),
      srcFileType: FileType.FIT, privacy: Privacy.Private, stats: {}, activities: [] });

    record.setID('empty-notice-example'); record.addStat(new DataActivityTypes([ActivityTypes.Cycling]));
    record.addStat(new DataDeviceNames([])); record.addStat(new DataDistance(1000));
    stream.next([record]); await render(c);
    expect(root.querySelector('.activity-table-empty')).toBeNull();
    expect(root.querySelector<HTMLElement>('mat-paginator')?.hidden).toBe(false);
    expect(table.paginator).toBe(paginator); expect(table.sort).toBe(sort); expect(table.selectedColumns).toEqual(columns);
    table.search('not recorded'); await settle();
    expect(root.querySelector('.activity-table-empty-copy')?.textContent).toContain('No activities match your filters');
    expect(root.querySelector('.activity-table-empty-copy p')?.textContent).toBe('Change your dates or clear a filter.');
    table.clearSearch(); await settle();
    expect(root.querySelector('.activity-table-empty')).toBeNull();
    stream.next([]); await render(c);
    expect(root.querySelector('.activity-table-empty-copy p')?.textContent).toBe('Try a wider date range.');
    c.component.refresh(); await settle();
    expect(c.component.loading()).toBe(true); expect(root.querySelector('.activity-table-empty')).toBeNull();
    stream.error(new Error('unavailable')); await settle();
    expect(c.component.historyError()).toBe(true); expect(root.querySelector('.activity-table-empty')).toBeNull();
    expect(c.userService.updateUserProperties).not.toHaveBeenCalled();
    c.fixture.destroy();
  });

  it('keeps empty-result hints specific to date ranges and filters, including All dates', async () => {
    const c = await setup();
    c.events.getEventSummariesBy.mockReturnValue(of([])); await render(c);
    const table = () => c.fixture.debugElement.query(By.directive(EventTableStub)).componentInstance as EventTableStub;
    expect(table().emptyHint).toBe('Try a wider date range.');
    c.component.selectPeriod('year'); await render(c);
    expect(table().emptyHint).toBe('Try a wider date range.');
    c.component.selectTags(['Recovery']); await render(c);
    expect(table().emptyMessage).toBe('No activities with this tag');
    expect(table().emptyHint).toBe('Change your dates or clear a filter.');
    c.component.selectTags([]); c.component.selectPeriod('all');
    c.dialogs.at(-1)!.closed$.next(true); await render(c);
    expect(table().emptyMessage).toBe('No activities to show'); expect(table().emptyHint).toBe('');
    c.component.selectSports(['Cycling']); await render(c);
    expect(table().emptyMessage).toBe('No activities match these filters');
    expect(table().emptyHint).toBe('Change your dates or clear a filter.');
    expect(c.userService.updateUserProperties).not.toHaveBeenCalled();
  });

  it.each([false, true])('defaults to newest-first dates across year boundaries and retains an explicit ascending choice (%s)', async (ascending) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2027, 0, 2, 12));

    try {
      const c = await setup('', true);
      const settings = c.user$.value.settings.dashboardSettings.tableSettings;
      delete settings.active; delete settings.direction;

      if (ascending) { settings.active = 'Start Date'; settings.direction = 'asc'; }

      const summary = (name: string, date: Date) => new AppEventSummary({
        id: name, name, startDate: +date, endDate: +date + 60_000, srcFileType: FileType.FIT,
        privacy: Privacy.Private, description: null, isMerge: false,
        stats: { 'Activity Types': [ActivityTypes.Cycling], 'Device Names': [], Distance: 1000 },
      });

      const data = [summary('Oldest ride', new Date(2026, 11, 6)), summary('Newest ride', new Date(2027, 0, 1)), summary('Middle ride', new Date(2026, 11, 31))];
      const updates$ = new BehaviorSubject(data);
      c.events.getEventSummariesBy.mockReturnValue(updates$); await render(c);
      const table = c.fixture.debugElement.query(By.directive(EventTableComponent)).componentInstance as EventTableComponent;

      const names = () => [...c.fixture.nativeElement.querySelectorAll('tr.activity-row .activity-custom-name')]
        .map((node: HTMLElement) => node.textContent?.trim());

      expect(table.sort.active).toBe('Start Date'); expect(table.sort.direction).toBe(ascending ? 'asc' : 'desc');
      const expected = ['Newest ride', 'Middle ride', 'Oldest ride'];
      expect(names()).toEqual(ascending ? [...expected].reverse() : expected);
      updates$.next([...data, summary('Latest arrival', new Date(2027, 0, 2, 10))]); await render(c);
      expect(names()).toEqual(ascending ? [...expected].reverse().concat('Latest arrival') : ['Latest arrival', ...expected]);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
      expect(c.userService.updateUserProperties).not.toHaveBeenCalled(); expect(c.haptics.selection).not.toHaveBeenCalled();
      c.fixture.destroy();
    } finally { vi.useRealTimers(); }
  });

  it('uses the real shared paginator, totals, full search and metric sorting without extra queries', async () => {
    const c = await setup('', true);
    c.user$.value.settings.dashboardSettings.tableSettings.eventsPerPage = 10;

    const data = Array.from({ length: 12 }, (_, i) => {
      const record: AppEventInterface = EventImporterJSON.getEventFromJSON({
        name: 'Workout ' + i, startDate: Date.now(), endDate: Date.now(), srcFileType: FileType.FIT,
        description: null, isMerge: false, privacy: Privacy.Private, stats: {}, activities: [],
      });

      record.setID('activity-' + i);
      record.addStat(new DataActivityTypes([ActivityTypes.Running]));
      record.addStat(new DataDeviceNames([])); record.addStat(new DataDistance(1000 + i * 100));
      record.tags = [i < 6 ? 'Endurance' : 'Recovery'];

      return record;
    });

    c.events.getEventSummariesBy.mockReturnValue(of(data)); await render(c);
    const table = c.fixture.debugElement.query(By.directive(EventTableComponent)).componentInstance as EventTableComponent;
    expect(c.fixture.nativeElement.querySelectorAll('mat-paginator')).toHaveLength(1);
    expect(table.data.paginator).toBe(table.paginator); expect(table.data.sort).toBe(table.sort);
    expect(c.fixture.nativeElement.querySelector('mat-paginator').textContent).toContain('1 – 10 of 12');
    const wrapper: HTMLElement = c.fixture.nativeElement.querySelector('.table-wrapper');
    wrapper.scrollIntoView = vi.fn();
    table.paginator.nextPage(); await render(c);
    expect(wrapper.scrollIntoView).toHaveBeenCalledOnce();
    expect(c.fixture.nativeElement.querySelector('mat-paginator').textContent).toContain('11 – 12 of 12');
    table.search('Workout 2'); await render(c);
    expect(table.data.filteredData).toHaveLength(1);
    expect(c.fixture.nativeElement.querySelector('mat-paginator').textContent).toContain('1 – 1 of 1');
    table.clearSearch(); await render(c);
    table.sort.sort({ id: 'Distance', start: 'asc', disableClear: true }); await render(c);
    expect(table.data.sortData(table.data.filteredData, table.sort)[0].Event.getID()).toBe('activity-0');
    c.component.selectTags(['Endurance']); await render(c);
    expect(c.fixture.nativeElement.querySelector('mat-paginator').textContent).toContain('1 – 6 of 6');
    c.component.clearFilters(); await render(c);
    const columns = c.fixture.debugElement.query(By.directive(EventTableActionsComponent)).componentInstance as EventTableActionsComponent;
    columns.selectedDataTypesChange.emit(['Duration', 'Distance']); await render(c);
    expect(c.userService.updateUserProperties).toHaveBeenCalled();
    expect(c.events.getEventSummariesBy).toHaveBeenCalledOnce();
    expect(c.events.getEventsPageOnceByWithMeta).not.toHaveBeenCalled();
    expect(c.events.getEventCountBy).not.toHaveBeenCalled(); expect(c.events.getEventCount).toHaveBeenCalledOnce();
  });

  it('does not duplicate a date query when a range is changed after midnight or its URL is updated', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 9, 21, 23, 59));

    try {
      const c = await setup(); await render(c);
      vi.setSystemTime(new Date(2026, 9, 22, 0, 1));
      c.component.selectPeriod('week'); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(c.events.getEventSummariesBy.mock.lastCall[1]).toEqual([
        { fieldPath: 'startDate', opStr: '>=', value: new Date(2026, 9, 16).getTime() },
        { fieldPath: 'startDate', opStr: '<', value: new Date(2026, 9, 23).getTime() },
      ]);
      c.params$.next(convertToParamMap({ tag: 'Endurance', period: 'week' })); await render(c);
      expect(c.events.getEventSummariesBy).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
});

describe('Activity filter picker Material integration', () => {
  it('uses an opt-in text button with sport icons and counts while keeping the existing searchable picker', async () => {
    const haptics = { selection: vi.fn() };
    TestBed.configureTestingModule({ imports: [ActivityFilterPickerComponent, NoopAnimationsModule], providers: [
      { provide: AppHapticsService, useValue: haptics },
      { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '#123456' } },
    ] });
    const fixture = TestBed.createComponent(ActivityFilterPickerComponent);
    fixture.componentRef.setInput('label', 'Sports'); fixture.componentRef.setInput('allLabel', 'All sports');
    fixture.componentRef.setInput('searchLabel', 'Search sports'); fixture.componentRef.setInput('textButton', true); fixture.componentRef.setInput('triggerIcon', 'directions_run');
    fixture.componentRef.setInput('options', ['Running', 'Cycling'].map(value => ({ value, label:value, activityType:value })));
    fixture.componentRef.setInput('selectedValues', ['Running', 'Cycling']);
    const selected = vi.fn((values: string[]) => fixture.componentRef.setInput('selectedValues', values));
    fixture.componentInstance.selectionChange.subscribe(selected);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await settle();
    const trigger = requireTestElement(fixture.nativeElement.querySelector('.activity-picker-text-trigger'), HTMLButtonElement);
    expect(trigger.textContent).toContain('2 sports'); expect(trigger.querySelector('app-activity-type-icon')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('mat-form-field')).toBeNull(); expect(haptics.selection).not.toHaveBeenCalled();
    trigger.focus(); trigger.click(); await settle();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    expect(overlay.querySelector('input[aria-label="Search sports"]')).toBeTruthy();
    [...overlay.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Clear selection')!.click(); await settle();
    expect(selected).toHaveBeenCalledExactlyOnceWith([]); expect(trigger.textContent).toContain('All sports');
    expect(haptics.selection).toHaveBeenCalledOnce();
    [...overlay.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Done')!.click(); await settle();
    expect(document.activeElement).toBe(trigger); expect(haptics.selection).toHaveBeenCalledTimes(2);
  });

  it('searches single choices, replaces the selection, closes and restores keyboard focus without bulk actions', async () => {
    const haptics = { selection: vi.fn() };
    TestBed.configureTestingModule({ imports: [ActivityFilterPickerComponent, NoopAnimationsModule], providers: [
      { provide: AppHapticsService, useValue: haptics },
      { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '#123456' } },
    ] });
    const fixture = TestBed.createComponent(ActivityFilterPickerComponent);
    fixture.componentRef.setInput('label', 'Sport'); fixture.componentRef.setInput('allLabel', 'Choose sport');
    fixture.componentRef.setInput('searchLabel', 'Search sports'); fixture.componentRef.setInput('multiple', false);
    fixture.componentRef.setInput('options', ['Running', 'Cycling'].map(value => ({ value, label: value, activityType: value })));
    fixture.componentRef.setInput('shortcuts', [{ label: 'All sports', values: ['Running', 'Cycling'] }]);
    fixture.componentRef.setInput('selectedValues', ['Cycling']);
    const selected = vi.fn((values: string[]) => fixture.componentRef.setInput('selectedValues', values));
    fixture.componentInstance.selectionChange.subscribe(selected);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await settle();
    expect(haptics.selection).not.toHaveBeenCalled();
    const trigger = requireTestElement(fixture.nativeElement.querySelector('input'), HTMLInputElement);
    trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await settle();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    expect(overlay.querySelector('mat-selection-list')?.getAttribute('aria-multiselectable')).toBe('false');
    expect(overlay.querySelector('mat-checkbox')).toBeNull();
    expect(overlay.textContent).not.toContain('Clear selection');
    fixture.componentInstance.clearSelection(); fixture.componentInstance.toggleShortcut({ label: 'All', values: ['Running'] }, true);
    expect(selected).not.toHaveBeenCalled();
    const search = overlay.querySelector<HTMLInputElement>('input[aria-label="Search sports"]')!;
    search.value = 'run'; search.dispatchEvent(new Event('input', { bubbles: true })); await settle();
    expect(overlay.querySelectorAll('mat-list-option')).toHaveLength(1);
    overlay.querySelector<HTMLElement>('mat-list-option[aria-label="Running"]')!.click(); await settle();
    expect(selected).toHaveBeenCalledExactlyOnceWith(['Running']);
    expect(trigger.value).toBe('Running'); expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(haptics.selection).toHaveBeenCalledOnce(); // The caller owns accepted-selection feedback.
  });

  it('shows partial sport families and changes only that family when its checkbox is toggled', async () => {
    TestBed.configureTestingModule({
      imports: [ActivityFilterPickerComponent, NoopAnimationsModule],
      providers: [
        { provide: AppHapticsService, useValue: { selection: vi.fn() } },
        { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '#123456' } },
      ],
    });
    const fixture = TestBed.createComponent(ActivityFilterPickerComponent);
    fixture.componentRef.setInput('label', 'Sports');
    fixture.componentRef.setInput('allLabel', 'All sports');
    fixture.componentRef.setInput('searchLabel', 'Search sports');
    fixture.componentRef.setInput('options', ['Running', 'Trail Running', 'Cycling'].map(value => ({ value, label: value, activityType: value })));
    fixture.componentRef.setInput('shortcuts', [{ label: 'All Running / Trail', values: ['Running', 'Trail Running'] }]);
    fixture.componentRef.setInput('selectedValues', ['Cycling', 'Running']);
    const selected = vi.fn((values: string[]) => fixture.componentRef.setInput('selectedValues', values));
    fixture.componentInstance.selectionChange.subscribe(selected);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await settle(); fixture.componentInstance.openPicker(); await settle();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const checkbox = overlay.querySelector<HTMLInputElement>('mat-checkbox input')!;
    expect(checkbox.indeterminate).toBe(true);
    checkbox.click(); await settle();
    expect(selected).toHaveBeenLastCalledWith(['Cycling', 'Running', 'Trail Running']);
    expect(checkbox.checked).toBe(true); expect(checkbox.indeterminate).toBe(false);
    checkbox.click(); await settle();
    expect(selected).toHaveBeenLastCalledWith(['Cycling']);
    fixture.componentInstance.closePicker(); await settle();
  });

  it('searches checkbox choices with sport icons and preserves selected choices hidden by search', async () => {
    const haptics = { selection: vi.fn() };
    TestBed.configureTestingModule({
      imports: [ActivityFilterPickerComponent, NoopAnimationsModule],
      providers: [
        { provide: AppHapticsService, useValue: haptics },
        { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '#123456' } },
      ],
    });
    const fixture = TestBed.createComponent(ActivityFilterPickerComponent);
    fixture.componentRef.setInput('label', 'Sports');
    fixture.componentRef.setInput('allLabel', 'All sports');
    fixture.componentRef.setInput('searchLabel', 'Search sports');
    fixture.componentRef.setInput('options', [
      { value: 'Running', label: 'Running', activityType: 'Running' },
      { value: 'Cycling', label: 'Cycling', activityType: 'Cycling' },
    ]);
    fixture.componentRef.setInput('selectedValues', ['Cycling']);
    const selected = vi.fn((values: string[]) => fixture.componentRef.setInput('selectedValues', values));
    fixture.componentInstance.selectionChange.subscribe(selected);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await settle();
    const trigger = requireTestElement(fixture.nativeElement.querySelector('input'), HTMLInputElement);
    trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await settle();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    expect(overlay.querySelectorAll('app-activity-type-icon')).toHaveLength(2);
    expect(overlay.querySelector('[aria-label="Cycling"]')?.getAttribute('aria-selected')).toBe('true');
    const search = overlay.querySelector<HTMLInputElement>('input[aria-label="Search sports"]')!;
    search.value = 'run'; search.dispatchEvent(new Event('input', { bubbles: true })); await settle();
    expect(overlay.querySelectorAll('mat-list-option')).toHaveLength(1);
    expect(haptics.selection).toHaveBeenCalledOnce();
    overlay.querySelector<HTMLElement>('mat-list-option[aria-label="Running"]')!.click(); await settle();
    expect(selected).toHaveBeenLastCalledWith(['Cycling', 'Running']);
    expect(trigger.value).toBe('2 selected');
    search.value = 'no match'; search.dispatchEvent(new Event('input', { bubbles: true })); await settle();
    expect(overlay.textContent).toContain('No matching sports.');
    expect(fixture.componentInstance.selectedValues()).toEqual(['Cycling', 'Running']);
    const clearSearch = overlay.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!;
    clearSearch.focus(); clearSearch.click(); await settle();
    expect(document.activeElement).toBe(search);
    expect(overlay.querySelector('[aria-label="Cycling"]')?.getAttribute('aria-selected')).toBe('true');
    const clear = Array.from(overlay.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.trim() === 'Clear selection')!;
    clear.click(); await settle();
    expect(selected).toHaveBeenLastCalledWith([]); expect(trigger.value).toBe('All sports');
    const done = Array.from(overlay.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.trim() === 'Done')!;
    done.click(); await settle();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(haptics.selection).toHaveBeenCalledTimes(3);
  });
  it('retains locked choices on clear, family toggles and attempted removal, including while searched', async () => {
    const haptics = { selection: vi.fn() };
    TestBed.configureTestingModule({ imports: [ActivityFilterPickerComponent, NoopAnimationsModule], providers: [
      { provide: AppHapticsService, useValue: haptics },
      { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '#123456' } },
    ] });
    const fixture = TestBed.createComponent(ActivityFilterPickerComponent);
    fixture.componentRef.setInput('label', 'Excluded sports'); fixture.componentRef.setInput('allLabel', 'None excluded');
    fixture.componentRef.setInput('searchLabel', 'Search sports');
    fixture.componentRef.setInput('options', [
      { value: 'Cycling', label: 'Cycling', disabled: true, description: 'Required exclusion' },
      { value: 'Running', label: 'Running' }, { value: 'Yoga', label: 'Yoga', disabled: true },
    ]);
    fixture.componentRef.setInput('selectedValues', ['Cycling', 'Running']);
    fixture.componentRef.setInput('shortcuts', [{ label: 'Family', values: ['Cycling', 'Running', 'Yoga'] }]);
    const selected = vi.fn((values: string[]) => fixture.componentRef.setInput('selectedValues', values));
    fixture.componentInstance.selectionChange.subscribe(selected);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    await settle(); fixture.componentInstance.openPicker(); await settle();
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    expect(overlay.querySelector('[aria-label="Cycling"]')?.getAttribute('aria-disabled')).toBe('true');
    expect(overlay.textContent).toContain('Required exclusion');
    const lockedOption = overlay.querySelector('[aria-label="Cycling"]')!;
    const descriptionId = lockedOption.getAttribute('aria-describedby');
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(descriptionId!)?.textContent).toBe('Required exclusion');
    expect(overlay.querySelector('[aria-label="Running"]')?.hasAttribute('aria-describedby')).toBe(false);
    fixture.componentInstance.search.set('run'); await settle();
    fixture.componentInstance.clearSelection(); await settle();
    expect(selected).toHaveBeenLastCalledWith(['Cycling']);
    fixture.componentInstance.toggleShortcut({ label: 'Family', values: ['Cycling', 'Running', 'Yoga'] }, true); await settle();
    expect(selected).toHaveBeenLastCalledWith(['Cycling', 'Running']);
    fixture.componentInstance.toggleShortcut({ label: 'Family', values: ['Cycling', 'Running', 'Yoga'] }, false); await settle();
    expect(selected).toHaveBeenLastCalledWith(['Cycling']);
    const calls = selected.mock.calls.length;
    fixture.componentInstance.clearSelection(); expect(selected).toHaveBeenCalledTimes(calls);
    fixture.componentInstance.search.set(''); await settle();
    const clear = [...overlay.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Clear selection');
    expect(clear?.disabled).toBe(true);
  });

  it('uses an accessible compact trigger and ignores disabled or unchanged selections', async () => {
    const haptics = { selection: vi.fn() };
    TestBed.configureTestingModule({ imports: [ActivityFilterPickerComponent, NoopAnimationsModule], providers: [{ provide: AppHapticsService, useValue: haptics }] });
    const fixture = TestBed.createComponent(ActivityFilterPickerComponent);
    fixture.componentRef.setInput('label', 'Sports'); fixture.componentRef.setInput('allLabel', 'All sports');
    fixture.componentRef.setInput('searchLabel', 'Search sports'); fixture.componentRef.setInput('options', [{ value: 'Running', label: 'Running' }]);
    fixture.componentRef.setInput('compact', true); fixture.componentRef.setInput('triggerLabel', 'Filter tile activities');
    fixture.componentRef.setInput('disabled', true);
    const emit = vi.spyOn(fixture.componentInstance.selectionChange, 'emit'); fixture.detectChanges();
    const trigger = optionalTestElement(fixture.nativeElement.querySelector('button'), HTMLButtonElement);
    expect(trigger.getAttribute('aria-label')).toBe('Filter tile activities: All sports');
    expect(trigger.disabled).toBe(true); trigger.click(); fixture.componentInstance.openPicker();
    fixture.componentInstance.toggleShortcut({ label: 'Running', values: ['Running'] }, true);
    expect(emit).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
    fixture.componentRef.setInput('disabled', false); fixture.detectChanges(); trigger.focus(); trigger.click();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fixture.componentRef.setInput('disabled', true); fixture.detectChanges();
    fixture.componentInstance.clearSelection(); fixture.componentInstance.toggleShortcut({ label: 'Running', values: ['Running'] }, true);
    expect(emit).not.toHaveBeenCalled();
    fixture.componentInstance.closePicker(); fixture.detectChanges(); await fixture.whenStable();
    expect(document.activeElement === trigger || trigger.disabled).toBe(true);
  });

});
