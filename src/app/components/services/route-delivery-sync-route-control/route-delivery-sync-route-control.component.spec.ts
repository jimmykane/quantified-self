import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConnectionsDirectoryState } from '../connections-directory/connections-directory-state';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { BehaviorSubject, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { ROUTE_DELIVERY_SYNC_ROUTE_IDS } from '@shared/route-delivery-sync-routes';
import { AppUserService } from '../../../services/app.user.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { LoggerService } from '../../../services/logger.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { RouteDeliverySyncRouteControlComponent } from './route-delivery-sync-route-control.component';

describe('RouteDeliverySyncRouteControlComponent', () => {
  let fixture: ComponentFixture<RouteDeliverySyncRouteControlComponent>;
  let component: RouteDeliverySyncRouteControlComponent;

  const connectionState = new BehaviorSubject<Record<string, boolean>>({
    [ServiceNames.COROSAPI]: true,
  });

  const userService = {
    watchActivityServiceConnectionState: vi.fn(() => connectionState.asObservable()),
    getUserMetaForService: vi.fn(() => of(undefined)),
    updateRouteDeliverySyncRouteSettings: vi.fn().mockResolvedValue(undefined),
    backfillRouteDeliverySyncRouteForCurrentUser: vi.fn().mockResolvedValue({
      scanned: 4,
      queued: 3,
      skippedByReason: { already_synced: 1 },
      failedCount: 0,
      failedRoutes: [],
    }),
  };

  const analytics = { logEvent: vi.fn() };
  const snackBar = { open: vi.fn() };

  const hapticsService = {
    selection: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    await TestBed.configureTestingModule({
      declarations: [RouteDeliverySyncRouteControlComponent],
      providers: [
        ConnectionsDirectoryState,
        { provide: AppUserService, useValue: userService },
        { provide: AppAnalyticsService, useValue: analytics },
        { provide: LoggerService, useValue: { error: vi.fn() } },
        { provide: MatSnackBar, useValue: snackBar },
        { provide: AppHapticsService, useValue: hapticsService },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(RouteDeliverySyncRouteControlComponent);
    component = fixture.componentInstance;
    component.user = {
      uid: 'route-delivery-user',
      settings: {
        serviceSyncSettings: {
          routeDeliverySyncRoutes: {
            [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI]: { enabled: true },
          },
        },
      },
    } as any;
    component.hasProAccess = true;
    component.sourceServiceName = ServiceNames.SuuntoApp;
    component.destinationServiceName = ServiceNames.COROSAPI;
    component.sourceConnected = true;
    component.ngOnChanges();
  });

  it('requires live COROS verification through a stale retry, but still allows turning sync off', async () => {
    const directory = TestBed.inject(ConnectionsDirectoryState);
    const route = { enabled: false };
    Object.assign(component.user!.settings!.serviceSyncSettings!, {
      routeDeliverySyncRoutes: { [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI]: route },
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
      expect(userService.updateRouteDeliverySyncRouteSettings).not.toHaveBeenCalled();
      expect(fixture.nativeElement.querySelector('.activity-sync-route-control__action')).toBeNull();
      await component.runBackfill(new Event('click'));
      expect(userService.backfillRouteDeliverySyncRouteForCurrentUser).not.toHaveBeenCalled();
    }

    route.enabled = true;
    directory.statuses.set({ coros: { state: 'unavailable' } });
    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector('mat-slide-toggle');
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
    await component.onRouteToggle(false);
    expect(userService.updateRouteDeliverySyncRouteSettings).toHaveBeenCalledWith(
      component.user, { [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI]: false },
    );

    route.enabled = false;
    directory.statuses.set({ coros: { state: 'connected' } });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('mat-slide-toggle').disabled).toBe(false);
    await component.onRouteToggle(true);
    expect(userService.updateRouteDeliverySyncRouteSettings).toHaveBeenLastCalledWith(
      component.user, { [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI]: true },
    );
    expect(fixture.nativeElement.querySelector('.activity-sync-route-control__action')).toBeTruthy();
    await component.runBackfill(new Event('click'));
    expect(userService.backfillRouteDeliverySyncRouteForCurrentUser).toHaveBeenCalledOnce();
  });

  it('uses the shared Suunto-to-COROS route definition and connection state', () => {
    expect(component.routeId).toBe(ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI);
    expect(component.routeAvailableForUser).toBe(true);
    expect(component.routeEnabled).toBe(true);
    expect(component.canUseRoute).toBe(true);
  });

  it('updates the opt-in route setting through the shared user service', async () => {
    await component.onRouteToggle(false);

    expect(userService.updateRouteDeliverySyncRouteSettings).toHaveBeenCalledWith(
      component.user,
      { [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI]: false },
    );
    expect(hapticsService.selection).toHaveBeenCalledOnce();
    expect(hapticsService.success).toHaveBeenCalledOnce();
  });

  it('queues a saved-route backfill independently of the automatic toggle', async () => {
    await component.runBackfill(Object.assign(new MouseEvent('click'), { preventDefault: vi.fn() }));

    expect(userService.backfillRouteDeliverySyncRouteForCurrentUser).toHaveBeenCalledWith(
      ServiceNames.SuuntoApp,
      ServiceNames.COROSAPI,
    );
    expect(component.backfillSummary).toMatchObject({ scanned: 4, queued: 3 });
  });

  it('renders COROS route controls for another eligible user', () => {
    component.user = { uid: 'another-route-delivery-user' } as any;
    component.ngOnChanges();
    fixture.detectChanges();

    expect(component.routeAvailableForUser).toBe(true);
    expect(fixture.nativeElement.querySelector('.activity-sync-route-control')).not.toBeNull();
  });
});
