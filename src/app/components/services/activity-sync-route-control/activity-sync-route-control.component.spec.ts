import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConnectionsDirectoryState } from '../connections-directory/connections-directory-state';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_SYNC_ROUTE_IDS } from '@shared/activity-sync-routes';
import { ActivitySyncRouteControlComponent } from './activity-sync-route-control.component';
import { AppUserService } from '../../../services/app.user.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { LoggerService } from '../../../services/logger.service';
import { AppHapticsService } from '../../../services/app.haptics.service';

describe('ActivitySyncRouteControlComponent', () => {
  let component: ActivitySyncRouteControlComponent;
  let fixture: ComponentFixture<ActivitySyncRouteControlComponent>;

  const userService = {
    watchActivityServiceConnectionState: vi.fn(),
    getUserMetaForService: vi.fn(),
    updateActivitySyncRouteSettings: vi.fn(),
    backfillActivitySyncRouteForCurrentUser: vi.fn(),
  };

  const analyticsService = {
    logActivitySyncRouteToggle: vi.fn(),
    logActivitySyncRouteBackfill: vi.fn(),
  };

  const snackBar = { open: vi.fn() };

  const hapticsService = {
    selection: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [ActivitySyncRouteControlComponent],
      providers: [
        ConnectionsDirectoryState,
        { provide: AppUserService, useValue: userService },
        { provide: AppAnalyticsService, useValue: analyticsService },
        { provide: LoggerService, useValue: { error: vi.fn() } },
        { provide: MatSnackBar, useValue: snackBar },
        { provide: AppHapticsService, useValue: hapticsService },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    userService.watchActivityServiceConnectionState.mockReturnValue(of({
      [ServiceNames.GarminAPI]: true,
      [ServiceNames.SuuntoApp]: true,
      [ServiceNames.COROSAPI]: true,
      [ServiceNames.WahooAPI]: true,
    }));
    userService.getUserMetaForService.mockReturnValue(of({ connectionState: 'connected' }));
    userService.updateActivitySyncRouteSettings.mockResolvedValue(undefined);
    userService.backfillActivitySyncRouteForCurrentUser.mockResolvedValue({
      scanned: 2,
      queued: 2,
      skippedByReason: {},
      failedCount: 0,
      failedEvents: [],
    });
    vi.clearAllMocks();

    fixture = TestBed.createComponent(ActivitySyncRouteControlComponent);
    component = fixture.componentInstance;
    component.user = { uid: 'user-1', settings: { serviceSyncSettings: {} } } as any;
    component.hasProAccess = true;
    component.sourceServiceName = ServiceNames.GarminAPI;
    component.destinationServiceName = ServiceNames.WahooAPI;
    component.sourceConnected = true;
    component.ngOnChanges();
  });

  it.each([ServiceNames.WahooAPI, ServiceNames.COROSAPI])('honors known Garmin Activity Export access for %s', async destination => {
    const directory = TestBed.inject(ConnectionsDirectoryState);
    component.destinationServiceName = destination;
    component.inPanel = true;
    component.ngOnChanges();
    const route = { enabled: true };
    Object.assign(component.user!.settings!.serviceSyncSettings!, { activitySyncRoutes: { [component.routeId!]: route } });

    const setAccess = (activityExportGranted?: boolean) => {
      directory.statuses.set({ garmin: { state: 'connected', activityExportGranted }, coros: { state: 'connected' } });
      fixture.detectChanges();
    };

    setAccess(false);
    expect(fixture.nativeElement.textContent).toContain('Activity Export');
    expect(fixture.nativeElement.querySelector('mat-slide-toggle').disabled).toBe(false);
    await component.onRouteToggle(false);
    expect(userService.updateActivitySyncRouteSettings).toHaveBeenCalledWith(component.user, { [component.routeId!]: false });
    route.enabled = false;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('mat-slide-toggle')).toBeNull();
    await component.onRouteToggle(true);
    expect(userService.updateActivitySyncRouteSettings).toHaveBeenCalledOnce();

    setAccess();
    expect(fixture.nativeElement.textContent).not.toContain('Allow Activity Export');
    expect(component.canUseRoute).toBe(true);
    setAccess(true);
    expect(fixture.nativeElement.textContent).not.toContain('Allow Activity Export');
    await component.onRouteToggle(true);
    expect(userService.updateActivitySyncRouteSettings).toHaveBeenLastCalledWith(component.user, { [component.routeId!]: true });
  });

  it('allows disabling COROS to Wahoo while the source is unverified and blocks re-enabling', async () => {
    const routeId = ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_WahooAPI;
    const route = { enabled: true };
    Object.assign(component.user!.settings!.serviceSyncSettings!, { activitySyncRoutes: { [routeId]: route } });
    component.sourceServiceName = ServiceNames.COROSAPI;
    component.sourceVerified = false;
    component.inPanel = true;
    component.ngOnChanges();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('mat-slide-toggle').disabled).toBe(false);
    await component.onRouteToggle(false);
    expect(userService.updateActivitySyncRouteSettings).toHaveBeenCalledWith(component.user, { [routeId]: false });

    route.enabled = false;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('mat-slide-toggle')).toBeNull();
    await component.onRouteToggle(true);
    expect(userService.updateActivitySyncRouteSettings).toHaveBeenCalledOnce();

    component.sourceVerified = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('mat-slide-toggle').disabled).toBe(false);
    await component.onRouteToggle(true);
    expect(userService.updateActivitySyncRouteSettings).toHaveBeenLastCalledWith(component.user, { [routeId]: true });
  });

  it('requires live COROS verification through a stale retry, but still allows turning sync off', async () => {
    const directory = TestBed.inject(ConnectionsDirectoryState);
    const route = { enabled: false };
    Object.assign(component.user!.settings!.serviceSyncSettings!, {
      activitySyncRoutes: { [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI]: route },
    });
    component.destinationServiceName = ServiceNames.COROSAPI;
    component.inPanel = true;
    component.ngOnChanges();
    expect(component.destinationConnected).toBe(true);
    expect(component.canUseRoute).toBe(false);

    for (const state of ['checking', 'unavailable', 'reconnect', 'checking'] as const) {
      directory.statuses.set({ coros: { state } });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('mat-slide-toggle')).toBeNull();
      await component.onRouteToggle(true);
      expect(userService.updateActivitySyncRouteSettings).not.toHaveBeenCalled();
    }

    route.enabled = true;
    directory.statuses.set({ coros: { state: 'unavailable' } });
    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector('mat-slide-toggle');
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
    await component.onRouteToggle(false);
    expect(userService.updateActivitySyncRouteSettings).toHaveBeenCalledWith(
      component.user, { [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI]: false },
    );

    route.enabled = false;
    directory.statuses.set({ coros: { state: 'connected' } });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('mat-slide-toggle').disabled).toBe(false);
    await component.onRouteToggle(true);
    expect(userService.updateActivitySyncRouteSettings).toHaveBeenLastCalledWith(
      component.user, { [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI]: true },
    );
  });

  it.each([
    [false, false, 'Connect Wahoo'],
    [false, true, 'Reconnect Wahoo'],
    [true, false, 'Reconnect Wahoo'],
  ] as const)('reviews the destination without switching sync on (%s, %s)', (connected, reconnect, label) => {
    component.inPanel = true;
    component.destinationConnected = connected;
    component.destinationReconnectRequired = reconnect;
    const review = vi.fn();
    component.reviewAccount.subscribe(review);
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('button');
    expect(button.textContent.trim()).toBe(label);
    button.click();
    expect(review).toHaveBeenCalledWith(ServiceNames.WahooAPI);
    expect(userService.updateActivitySyncRouteSettings).not.toHaveBeenCalled();
    expect(hapticsService.selection).not.toHaveBeenCalled();
  });

  it('keeps recovery out of setup, pending disconnects and locked routes', () => {
    component.destinationConnected = false;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
    component.inPanel = true;
    component.destinationDisconnectPending = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
    component.destinationDisconnectPending = false;
    component.hasProAccess = false;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
  });

  it('resolves the Garmin to Wahoo route and requires both connections', () => {
    expect(component.routeId).toBe(ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI);
    expect(component.destinationConnected).toBe(true);
    expect(component.canUseRoute).toBe(true);
  });

  it('resolves the Wahoo to Suunto route through the same control', () => {
    component.sourceServiceName = ServiceNames.WahooAPI;
    component.destinationServiceName = ServiceNames.SuuntoApp;
    component.ngOnChanges();

    expect(component.routeId).toBe(ACTIVITY_SYNC_ROUTE_IDS.WahooAPI_to_SuuntoApp);
    expect(component.sourceName).toBe('Wahoo');
    expect(component.destinationName).toBe('Suunto App');
    expect(component.canUseRoute).toBe(true);
  });

  it('shows a clear route header for Wahoo activity sync', () => {
    fixture.detectChanges();

    const providerIcons = fixture.nativeElement.querySelectorAll('.activity-sync-route-control__provider-icons app-service-source-icon');

    expect(providerIcons).toHaveLength(2);
    expect(fixture.nativeElement.textContent).toContain('Send Garmin activities to Wahoo');
  });

  it('keeps historical sending out of automatic route controls', () => {
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Sync past activities');
    expect(fixture.nativeElement.querySelector('mat-slide-toggle')).toBeTruthy();
  });

  it('writes the specific route setting and analytics event when automatic delivery is enabled', async () => {
    await component.onRouteToggle(true);

    expect(userService.updateActivitySyncRouteSettings).toHaveBeenCalledWith(component.user, {
      [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI]: true,
    });
    expect(analyticsService.logActivitySyncRouteToggle).toHaveBeenCalledWith(
      ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      true,
    );
    expect(hapticsService.selection).toHaveBeenCalledOnce();
    expect(hapticsService.success).toHaveBeenCalledOnce();
  });

  it('does not enable delivery while Wahoo is disconnected', async () => {
    component.destinationConnected = false;

    await component.onRouteToggle(true);

    expect(userService.updateActivitySyncRouteSettings).not.toHaveBeenCalled();
    expect(snackBar.open).toHaveBeenCalledWith(
      expect.stringContaining('Connect Garmin and Wahoo'),
      undefined,
      expect.anything(),
    );
  });
});
