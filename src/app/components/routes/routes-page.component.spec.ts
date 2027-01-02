import { compile } from 'sass';
import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Router } from '@angular/router';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BehaviorSubject, defer, firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { encodeRoutePolyline5, ServiceNames } from '@sports-alliance/sports-lib';

import { AppAuthService } from '../../authentication/app.auth.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';

vi.mock('@shared/coros-rollout', () => ({
    COROS_ROUTE_UPLOAD_ALLOWED_UIDS: [],
    isCOROSRouteUploadUIDAllowlisted: (uid: string) => uid.length > 0,
}));

import { AppFileService } from '../../services/app.file.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { ShellNavigationEffectsService } from '../../services/shell-navigation-effects.service';
import { AppProcessingService } from '../../services/app.processing.service';
import { AppRouteGPXExportService } from '../../services/app.route-gpx-export.service';
import { AppRouteReprocessService, RouteReprocessError } from '../../services/app.route-reprocess.service';
import { AppRouteSendService } from '../../services/app.route-send.service';
import { AppRouteService } from '../../services/app.route.service';
import { AppUserService } from '../../services/app.user.service';
import { AppWindowService } from '../../services/app.window.service';
import { LoggerService } from '../../services/logger.service';
import { RoutesPageComponent } from './routes-page.component';
import { FirestoreRouteJSON } from '@shared/app-route.interface';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';
import { WahooRouteAccessReconnectDialogComponent } from '../wahoo-route-access-reconnect-dialog/wahoo-route-access-reconnect-dialog.component';
import {
    DASHBOARD_ACTION_PROMPT_GARMIN_ROUTE_PERMISSION_ID,
    DASHBOARD_ACTION_PROMPT_ROUTE_DELIVERY_AUTO_SYNC_ID,
    DASHBOARD_ACTION_PROMPT_ROUTE_DELIVERY_AUTO_SYNC_SOURCE,
    DASHBOARD_ACTION_PROMPT_SUUNTO_ROUTE_CATCH_UP_ID,
} from '../../helpers/dashboard-action-prompt.helper';
import { ROUTE_DELIVERY_SYNC_ROUTE_IDS } from '@shared/route-delivery-sync-routes';
import { AppBreakpoints } from '../../constants/breakpoints';

// Static source contracts run outside component fixture hooks.
describe('RoutesPageComponent', () => {

    it('renders compare-style route filter controls and filtered empty state', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/routes/routes-page.component.html'),
            'utf8',
        );

        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/routes/routes-page.component.scss'),
            'utf8',
        );

        const sharedTableControls = readFileSync(
            resolve(process.cwd(), 'src/styles/_table-controls.scss'),
            'utf8',
        );

        expect(template).toContain('class="routes-table-panel"');
        expect(template).toContain('class="comparison-table-controls"');
        expect(template).toContain('aria-label="Search routes"');
        expect(template).toContain('(input)="updateRouteFilter($any($event.target).value)"');
        expect(template).toContain("(selectionChange)=\"updateRouteFileTypeFilter($event ?? '')\"");
        expect(template).toContain("(selectionChange)=\"updateRouteActivityTypeFilter($event[0] ?? '')\"");
        expect(template).toContain('{{ routeResultSummary() }}');
        expect(template).toContain('loadedRouteCount() > 0');
        expect(template).toContain('class="routes-map-panel"');
        expect(template).toContain('<app-route-preview-map');
        expect(template).toContain('[routes]="mapPreview()"');
        expect(template).toContain('[mapStyle]="currentUser.settings?.mapSettings?.mapStyle || \'default\'"');
        expect(template).toContain('analyticsSource="routes_page_map"');
        expect(template).toContain('No loaded routes match this filter');
        expect(styles).toContain('.routes-summary .comparison-table-controls');
        expect(styles).toContain('.routes-map-stage');
        expect(styles).toContain('height: clamp(22rem, 46vh, 32rem);');
        expect(styles).toContain("@use '../../../styles/table-controls' as tableControls;");
        expect(styles).toContain('@include tableControls.comparisonTableControlsLayout();');
        expect(styles).toContain('@include bp.max-768 {');
        expect(sharedTableControls).toContain('.comparison-table-controls');
        expect(sharedTableControls).toContain('.filter-field');
        expect(sharedTableControls).toContain('.facet-filter-field');
        expect(sharedTableControls).toContain('.result-summary');
    });

    it('names the page without repeating the toolbar above the preview and keeps the saved routes icon', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/routes/routes-page.component.html'),
            'utf8',
        );

        expect(template).toContain('aria-labelledby="routes-page-title"');
        expect(template).toContain('id="routes-page-title">Routes</h1>');
        expect(template).toContain('headingId="saved-routes-title" icon="route"');
    });

    it('renders route type cells with the compare icon and label structure', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/routes/routes-page.component.html'),
            'utf8',
        );

        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/routes/routes-page.component.scss'),
            'utf8',
        );

        expect(template).toContain('class="route-type-line"');
        expect(template).toContain('<app-activity-type-icon');
        expect(template).toContain('[activityType]="summary.activityTypeIconValue"');
        expect(template).toContain('class="route-type-value"');
        expect(styles).toContain('.route-type-line');
        expect(styles).toContain('.route-type-line app-activity-type-icon');
        expect(styles).toContain('.route-type-value');
        expect(styles).toContain('font-weight: 500;');
    });

    it('keeps route details in the row action menu while also allowing guarded row activation', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/routes/routes-page.component.html'),
            'utf8',
        );

        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/routes/routes-page.component.scss'),
            'utf8',
        );

        expect(template).toContain('class="route-table-row"');
        const rowDefinition = template.match(/<tr\s+mat-row[\s\S]*?class="route-table-row"[\s\S]*?\*matRowDef="let item; columns: routeColumns;"[\s\S]*?>/)?.[0] ?? '';
        expect(rowDefinition).toContain('(pointerdown)="onRouteRowPointerDown($event)"');
        expect(rowDefinition).toContain('(pointermove)="onRouteRowPointerMove($event)"');
        expect(rowDefinition).toContain('(pointerup)="onRouteRowPointerUp($event)"');
        expect(rowDefinition).toContain('(pointercancel)="onRouteRowPointerCancel($event)"');
        expect(rowDefinition).toContain('(click)="onRouteRowClick(item, $event)"');
        expect(rowDefinition).toContain('(keydown.enter)="onRouteRowKeydown(item, $event)"');
        expect(rowDefinition).toContain('(keydown.space)="onRouteRowKeydown(item, $event)"');
        expect(rowDefinition).toContain('tabindex="0"');
        expect(template).toContain('matColumnDef="sourceService"');
        expect(template).toContain('matColumnDef="preview"');
        expect(template).toContain('<app-route-preview-thumbnail');
        expect(template).toContain('[preview]="item.routePreview"');
        expect(template).toContain('[routeName]="item.name"');
        expect(template).toContain('class="route-source-service-cell"');
        expect(template).toContain('[presentation]="item.sourcePresentation"');
        expect(template).toContain('class="route-original-file-cell"');
        expect(template).toContain('<span>Original</span>');
        expect(template).toContain('<app-service-source-icon');
        expect(template).toContain('matColumnDef="select"');
        expect(template).toContain('aria-label="Select all visible routes"');
        expect(template).toContain('(change)="toggleVisibleRouteSelection($event.checked)"');
        expect(template).toContain('(change)="toggleRouteSelection(item, $event.checked)"');
        expect(template).toContain('[checked]="!!item.route.id && selectedRouteIDSet().has(item.route.id)"');
        expect(template).toContain('(keydown)="$event.stopPropagation()"');
        expect(template).toContain('class="route-selection-toolbar"');
        expect(template).toContain('Export GPX');
        expect(template).toContain('(click)="exportRouteAsGPX(item.route)"');
        expect(template).toContain('(click)="downloadRouteOriginals(item.route)"');
        expect(template).toContain('(click)="sendRouteToSuunto(item.route)"');
        expect(template).toContain('(click)="sendRouteToGarmin(item.route)"');
        expect(template).toContain('(click)="sendRouteToCOROS(item.route)"');
        expect(template).toContain('(click)="$event.preventDefault(); $event.stopPropagation(); sendSelectedRoutesToSuunto()"');
        expect(template).toContain('(click)="$event.preventDefault(); $event.stopPropagation(); sendSelectedRoutesToGarmin()"');
        expect(template).toContain('(click)="$event.preventDefault(); $event.stopPropagation(); sendSelectedRoutesToCOROS()"');
        expect(template).toContain('<span>Send to</span>');
        expect(template).toContain('!(canSendRoutesToCOROS() && item.canSendToCOROS)');
        expect(template).toContain('(click)="confirmDeleteRoute(item.route)"');
        expect(template).toContain('(click)="reprocessRouteFromOriginalFile(item.route)"');
        expect(template).toContain('[matMenuTriggerFor]="routeRowActionsMenu"');
        expect(template).toContain('!item.canReprocess');
        expect(template).not.toContain('canReprocessRoute(item.route)');
        expect(template).not.toContain('isRouteSelected(item)');
        expect(template).toContain('<mat-icon>autorenew</mat-icon>');
        expect(template).toContain('<mat-icon>cloud_upload</mat-icon>');
        expect(template).toContain('<mat-icon>open_in_new</mat-icon>');
        expect(template).toContain('[matTooltipDisabled]="passiveRouteTableTooltipsDisabled()"');
        expect(template).toContain('matTooltipTouchGestures="off"');
        expect(styles).toContain('.route-table-row');
        expect(styles).toContain('cursor: pointer;');
        expect(styles).toContain('.route-table-row:focus-visible');
        expect(styles).toContain('.route-selection-toolbar');
        expect(styles).toContain('.route-table .mat-column-name');
        expect(styles).toContain('width: 14rem;');
        expect(styles).toContain('min-width: 12rem;');
        expect(styles).toContain('max-width: 16rem;');
        expect(styles).toContain('.route-table .mat-column-preview');
        expect(styles).toMatch(/\.route-table \.mat-column-preview\s*\{[^}]*width: 80px;/);
        expect(styles).toContain('.route-table .mat-column-sourceService');
        expect(styles).toContain('.route-source-service-cell');
        expect(styles).toContain('.route-original-file-cell');
        expect(styles).toContain('.route-table .mat-column-select');
        expect(template).not.toContain('class="route-provenance-item"');
    });

    it('lets the page own vertical scrolling while keeping wide route columns scrollable', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/routes/routes-page.component.html'),
            'utf8',
        );

        const styles = compile('src/app/components/routes/routes-page.component.scss', { loadPaths: ['node_modules'] }).css;

        expect(template).toContain('class="route-table-shell" tabindex="0"');
        expect(template).not.toContain('class="route-table-scroll"');
        expect(styles).toContain('.route-table-shell');
        expect(styles).toContain('--route-table-min-width: 114rem;');
        const tableShellStyles = styles.match(/\.route-table-shell\s*{(?<body>[^}]*)}/)?.groups?.['body'] ?? '';
        expect(tableShellStyles).not.toContain('max-height');
        expect(styles).toContain('max-width: 100%;');
        expect(styles).toContain('min-width: 0;');
        expect(styles).toContain('overflow: auto;');
        expect(tableShellStyles).not.toContain('overscroll-behavior: contain');
        expect(styles).not.toContain('.route-table-scroll');
        expect(styles).not.toContain('touch-action: pan-x pan-y;');
        const selectionToolbarStyles = styles.match(/\.route-selection-toolbar\s*{(?<body>[^}]*)}/)?.groups?.['body'] ?? '';
        expect(selectionToolbarStyles).toContain('position: sticky;');
        expect(selectionToolbarStyles).toContain('left: 0;');
        expect(selectionToolbarStyles).toContain('width: 100%;');
        expect(selectionToolbarStyles).toContain('justify-content: flex-start;');
        expect(selectionToolbarStyles).not.toContain('min-width');
    });

    it('keeps point count table values on the default row text color', () => {
        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/routes/routes-page.component.scss'),
            'utf8',
        );

        expect(styles).toContain('.route-detail-stack');
        expect(styles).toContain('color: inherit;');
        expect(styles).not.toContain('.route-detail-stack {\n  align-content: center;\n  color: var(--qs-secondary-text-color');
    });
});

describe('RoutesPageComponent', () => {
    let component: RoutesPageComponent;
    let authServiceMock: any;
    let routeServiceMock: any;
    let dialogMock: any;
    let snackBarMock: any;
    let fileServiceMock: any;
    let analyticsServiceMock: any;
    let hapticsServiceMock: any;
    let processingServiceMock: any;
    let routeGPXExportServiceMock: any;
    let routeReprocessServiceMock: any;
    let routeSendServiceMock: any;
    let userServiceMock: any;
    let loggerMock: any;
    let routerMock: any;
    let windowServiceMock: any;
    let breakpointObserverMock: any;
    let suuntoRouteCatchUpPromptContext$: BehaviorSubject<any>;
    let garminRouteSendContext$: BehaviorSubject<any>;
    let activityServiceConnectionState$: BehaviorSubject<any>;

    const route: FirestoreRouteJSON = {
        id: 'route-1',
        userID: 'user-1',
        name: 'Morning Route',
        srcFileType: 'gpx',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
        stats: {
            Distance: 10000,
            Ascent: 120,
            Descent: 118,
            'Minimum Grade': -3.2,
            'Maximum Grade': 8.6,
        },
        routes: [{
            id: 'segment-1',
            name: 'Segment',
            activityType: 'Running',
            stats: {
                Distance: 10000,
                Ascent: 120,
                Descent: 118,
                'Minimum Grade': -3.2,
                'Maximum Grade': 8.6,
            },
            pointCount: 2,
            streamTypes: [],
        }],
        routeCount: 1,
        waypointCount: 0,
        pointCount: 2,
        activityTypes: ['Running'],
        streamTypes: [],
        previewReady: true,
        preview: {
            version: 1,
            encoding: 'polyline5',
            precision: 5,
            sourcePointCount: 2,
            pointCount: 2,
            segments: [{
                id: 'segment-1',
                name: 'Segment',
                sourcePointCount: 2,
                pointCount: 2,
                encodedPolyline: encodeRoutePolyline5([
                    { latitudeDegrees: 39.1, longitudeDegrees: 20.1 },
                    { latitudeDegrees: 39.2, longitudeDegrees: 20.2 },
                ]),
            }],
        },
        originalFiles: [{
            path: 'users/user-1/routes/route-1/original.gpx',
            startDate: new Date('2026-01-02T00:00:00.000Z'),
            extension: 'gpx',
        }],
    };

    function withoutTopLevelStats(sourceRoute: FirestoreRouteJSON): FirestoreRouteJSON {
        const routeClone = { ...sourceRoute };
        delete routeClone.stats;

        return routeClone;
    }

    beforeEach(async () => {
        const currentUser = {
            uid: 'user-1',
            settings: {
                appSettings: {},
            },
        };

        suuntoRouteCatchUpPromptContext$ = new BehaviorSubject({
            connectionView: {
                connected: true,
                reconnectRequired: false,
                showDetails: true,
                description: 'Connected',
                failureMessage: null,
                statusLabelOverride: null,
                statusIconOverride: null,
                statusTone: 'default',
                connectButtonLabel: 'Connect',
                reconnectPromptSource: 'test-reconnect-source',
            },
            didLastRouteImport: new Date('2026-06-10T10:00:00.000Z'),
            promptSource: 'suunto-route-catch-up:connected:1710000000000',
            connectedProviderUserIds: ['suunto-user-1'],
        });
        garminRouteSendContext$ = new BehaviorSubject({
            connected: false,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: null,
            providerStates: [],
            serviceMeta: null,
            permissionPromptSource: null,
        });
        activityServiceConnectionState$ = new BehaviorSubject({
            [ServiceNames.GarminAPI]: false,
            [ServiceNames.SuuntoApp]: true,
            [ServiceNames.COROSAPI]: false,
            [ServiceNames.WahooAPI]: false,
        });
        authServiceMock = {
            getUser: vi.fn().mockResolvedValue(currentUser),
        };
        routeServiceMock = {
            getAllRoutes: vi.fn().mockReturnValue(of([route])),
            getRouteCount: vi.fn().mockResolvedValue(1),
            getOriginalRouteFiles: vi.fn((sourceRoute: FirestoreRouteJSON) => sourceRoute.originalFiles || []),
            downloadFile: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]).buffer),
            downloadOriginalFile: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]).buffer),
            deleteRoute: vi.fn().mockResolvedValue(undefined),
        };
        dialogMock = {
            open: vi.fn().mockReturnValue({
                afterClosed: () => of(true),
            }),
        };
        snackBarMock = {
            open: vi.fn(),
        };
        fileServiceMock = {
            getExtensionFromPath: vi.fn().mockReturnValue('gpx'),
            toDate: vi.fn((value: unknown) => value instanceof Date ? value : null),
            generateDateBasedFilename: vi.fn().mockReturnValue('2026-01-02_Morning_Route.gpx'),
            generateDateRangeZipFilename: vi.fn((_minDate: Date | null, _maxDate: Date | null, suffix = 'originals') => (
                `2026-01-02_${suffix}.zip`
            )),
            resolveOriginalSourceFileName: vi.fn((file: { originalFilename?: string; path?: string }, fallbackExtension = 'gpx') => (
                file.originalFilename
                    || file.path?.split('/').filter(Boolean).pop()
                    || `route.${fallbackExtension}`
            )),
            getUniqueFileName: vi.fn((fileName: string) => fileName),
            downloadFile: vi.fn(),
            downloadNamedFile: vi.fn(),
            downloadAsZip: vi.fn().mockResolvedValue(undefined),
        };
        analyticsServiceMock = {
            logEvent: vi.fn(),
            logRoutesPageView: vi.fn(),
            logSavedRouteAction: vi.fn(),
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
        routeGPXExportServiceMock = {
            getRouteDocumentAsGPXBlob: vi.fn().mockResolvedValue({
                blob: new Blob(['<gpx></gpx>'], { type: 'application/gpx+xml' }),
                hydratedRoute: {
                    routeDocument: route,
                },
            }),
        };
        routeReprocessServiceMock = {
            reprocessRouteDocumentFromOriginalFile: vi.fn().mockResolvedValue({
                routeDocument: {
                    ...route,
                    stats: { Distance: 12000 },
                    routeCount: 1,
                    waypointCount: 1,
                    pointCount: 4,
                },
                sourceFilesCount: 1,
                routeCount: 1,
                waypointCount: 1,
                pointCount: 4,
            }),
        };
        routeSendServiceMock = {
            sendRoutesToService: vi.fn().mockResolvedValue({
                destinationServiceName: ServiceNames.SuuntoApp,
                status: 'success',
                routeCount: 1,
                successCount: 1,
                failureCount: 0,
                skippedCount: 0,
                results: [{
                    routeId: 'route-1',
                    destinationServiceName: ServiceNames.SuuntoApp,
                    status: 'success',
                }],
            }),
        };
        userServiceMock = {
            hasProAccessSignal: vi.fn().mockReturnValue(true),
            watchSuuntoRouteCatchUpPromptContext: vi.fn().mockReturnValue(suuntoRouteCatchUpPromptContext$.asObservable()),
            watchGarminRouteSendContext: vi.fn().mockReturnValue(garminRouteSendContext$.asObservable()),
            watchActivityServiceConnectionState: vi.fn().mockReturnValue(activityServiceConnectionState$.asObservable()),
            addSuuntoRoutesToQueueForCurrentUser: vi.fn().mockResolvedValue({
                queuedCount: 2,
                skippedCount: 1,
                failureCount: 0,
                totalCount: 3,
            }),
            getCurrentUserServiceTokenAndRedirectURI: vi.fn().mockResolvedValue({
                redirect_uri: 'https://suunto.example/reconnect',
            }),
            updateRouteDeliverySyncRouteSettings: vi.fn().mockImplementation(async (user: any, routeSettings: Record<string, boolean>) => {
                user.settings = user.settings || {};
                user.settings.serviceSyncSettings = user.settings.serviceSyncSettings || {};
                user.settings.serviceSyncSettings.routeDeliverySyncRoutes = {
                    ...(user.settings.serviceSyncSettings.routeDeliverySyncRoutes || {}),
                };
                Object.entries(routeSettings).forEach(([routeID, enabled]) => {
                    user.settings.serviceSyncSettings.routeDeliverySyncRoutes[routeID] = { enabled };
                });
            }),
            updateUserProperties: vi.fn().mockResolvedValue(undefined),
        };
        loggerMock = {
            error: vi.fn(),
        };
        routerMock = {
            events: of(),
            navigate: vi.fn().mockResolvedValue(true),
        };
        windowServiceMock = {
            windowRef: {
                location: {
                    href: '',
                },
            },
        };
        breakpointObserverMock = {
            observe: vi.fn().mockReturnValue(of({ matches: false })),
        };

        TestBed.configureTestingModule({
            imports: [RoutesPageComponent],
            providers: [
                { provide: AppAuthService, useValue: authServiceMock },
                { provide: AppRouteService, useValue: routeServiceMock },
                { provide: MatDialog, useValue: dialogMock },
                { provide: MatSnackBar, useValue: snackBarMock },
                { provide: AppFileService, useValue: fileServiceMock },
                { provide: AppAnalyticsService, useValue: analyticsServiceMock },
                { provide: AppHapticsService, useValue: hapticsServiceMock },
                { provide: AppProcessingService, useValue: processingServiceMock },
                { provide: AppRouteGPXExportService, useValue: routeGPXExportServiceMock },
                { provide: AppRouteReprocessService, useValue: routeReprocessServiceMock },
                { provide: AppRouteSendService, useValue: routeSendServiceMock },
                { provide: AppUserService, useValue: userServiceMock },
                { provide: AppWindowService, useValue: windowServiceMock },
                { provide: LoggerService, useValue: loggerMock },
                { provide: Router, useValue: routerMock },
                { provide: BreakpointObserver, useValue: breakpointObserverMock },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
        TestBed.overrideComponent(RoutesPageComponent, {
            set: {
                imports: [CommonModule],
            },
        });
        await TestBed.compileComponents();

        component = TestBed.createComponent(RoutesPageComponent).componentInstance;
    });

    it('initializes owner routes and count', async () => {
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(authServiceMock.getUser).toHaveBeenCalled();
        expect(routeServiceMock.getAllRoutes).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'user-1' }),
        );
        expect(routeServiceMock.getRouteCount).toHaveBeenCalledWith(expect.objectContaining({ uid: 'user-1' }));
        expect(component.routeCount()).toBe(1);
        expect(analyticsServiceMock.logRoutesPageView).toHaveBeenCalledWith(1);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('view', {
            routeCount: 1,
        });
    });

    it('keeps errors distinct from an empty list and retries only on request', async () => {
        let attempts = 0;
        routeServiceMock.getAllRoutes.mockReturnValueOnce(defer(() =>
            ++attempts === 1 ? throwError(() => new Error('offline')) : of([])));
        await component.ngOnInit();
        expect(component.listState()).toBe('loading');
        const result = firstValueFrom(component.routes$!);
        expect(component.listState()).toBe('error');
        expect(attempts).toBe(1);
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        component.retryList();
        expect(await result).toEqual([]);
        expect(component.listState()).toBe('ready');
        component.retryList();
        expect(attempts).toBe(2);
        expect(hapticsServiceMock.selection).toHaveBeenCalledOnce();
    });

    it('starts on the first usable preview and keeps routes without geometry in the list', async () => {
        const olderFormat = {
            ...route, id: 'legacy', name: 'Legacy course', createdAt: new Date('2026-01-03T00:00:00.000Z'),
            previewReady: false, preview: undefined,
        };

        routeServiceMock.getAllRoutes.mockReturnValueOnce(of([olderFormat, route]));
        await component.ngOnInit();
        const rows = await firstValueFrom(component.routes$!);

        expect(rows.map(row => row.route.id)).toEqual(['legacy', route.id]);
        expect(component.featuredRoute()?.route.id).toBe(route.id);
        component.updateRouteFilter('Legacy course');
        expect(await firstValueFrom(component.routes$!)).toHaveLength(1);
        expect(component.featuredRoute()).toBeUndefined();
        expect(component.previewableRoutes()).toHaveLength(0);
        component.updateRouteFilter('');
        expect(await firstValueFrom(component.routes$!)).toHaveLength(2);
        expect(component.featuredRoute()?.route.id).toBe(route.id);
        expect(component.selectedRouteIDs()).toEqual([]);
    });

    it('applies saved Routes filters and sort before subscribing to the first restored list read', async () => {
        const history = TestBed.inject(ShellNavigationEffectsService);

        const getSaved = vi.spyOn(history, 'getRestoredListState').mockReturnValue({
            text: 'loop', fileType: 'gpx', activityType: '', sort: 'name', direction: 'asc',
        });

        const getOptions = vi.spyOn(history, 'workspaceListReadOptions').mockReturnValue({ preferFirstServerSnapshotMs: 2000 });
        routeServiceMock.getAllRoutes.mockImplementationOnce(() => {
            expect(component.routeFilter()).toBe('loop');
            expect(component.showAllRoutes()).toBe(true);
            expect(component.routeFileTypeFilter()).toBe('gpx');
            expect(component.routeSortActive()).toBe('name');
            expect(component.routeSortDirection()).toBe('asc');

            return of([]);
        });

        try {
            await component.ngOnInit();
            await firstValueFrom(component.routes$!);
            expect(getSaved).toHaveBeenCalledWith('routes', 'user-1');
            expect(routeServiceMock.getAllRoutes).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ uid: 'user-1' }), { preferFirstServerSnapshotMs: 2000 },
            );
        } finally { getSaved.mockRestore(); getOptions.mockRestore(); }
    });

    it('restores a preview by ID from list history without an extra selection pulse', async () => {
        const history = TestBed.inject(ShellNavigationEffectsService);

        const saved = vi.spyOn(history, 'getRestoredListState').mockReturnValue({
            text: '', fileType: '', activityType: '', sort: 'name', direction: 'asc', previewId: route.id, fullTable: true,
        });

        const capture = vi.spyOn(history, 'registerHistoryState');
        routeServiceMock.getAllRoutes.mockReturnValueOnce(of([{ ...route, id: 'other', name: 'Another route' }, route]));

        try {
            await component.ngOnInit();
            await firstValueFrom(component.routes$!);
            expect(component.featuredRoute()?.route.id).toBe(route.id);
            expect(component.fullTable()).toBe(true);
            expect(capture.mock.calls[0][0]().routes).toMatchObject({ previewId: route.id, fullTable: true });
            expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        } finally { saved.mockRestore(); capture.mockRestore(); }
    });

    it('uses the live all-routes collection as the displayed route total', () => {
        component.routeCount.set(50);
        component.loadedRouteCount.set(2);
        component.filteredRouteCount.set(2);

        expect(component.routeResultSummary()).toBe('2 routes');
    });

    it('shows the actionable Suunto route catch-up prompt when manual catch-up has never run', async () => {
        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            didLastRouteImport: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.suuntoRouteCatchUpPrompt()).toMatchObject({
            primaryAction: {
                id: 'queueSuuntoRouteCatchUp',
            },
            secondaryAction: {
                id: 'dismissSuuntoRouteCatchUp',
            },
        });
    });

    it('shows the locked Suunto route catch-up prompt for non-pro users', async () => {
        userServiceMock.hasProAccessSignal.mockReturnValue(false);
        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            didLastRouteImport: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.suuntoRouteCatchUpPrompt()).toMatchObject({
            primaryAction: {
                id: 'upgradeToPro',
            },
        });
    });

    it('shows the reconnect Suunto route catch-up prompt when reconnect is required', async () => {
        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            didLastRouteImport: null,
            connectionView: {
                ...suuntoRouteCatchUpPromptContext$.value.connectionView,
                connected: false,
                reconnectRequired: true,
            },
            promptSource: 'suunto-route-catch-up:suunto-reconnect-required:1710000000000',
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.suuntoRouteCatchUpPrompt()).toMatchObject({
            primaryAction: {
                id: 'reconnectSuuntoService',
            },
        });
    });

    it('hides the Suunto route catch-up prompt after route catch-up metadata exists', async () => {
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.suuntoRouteCatchUpPrompt()).toBeNull();
    });

    it('queues Suunto route catch-up from the shared routes prompt', async () => {
        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            didLastRouteImport: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        await component.queueSuuntoRouteCatchUpPrompt();

        expect(userServiceMock.addSuuntoRoutesToQueueForCurrentUser).toHaveBeenCalled();
        expect(snackBarMock.open).toHaveBeenLastCalledWith('Route import started for 2 routes. Already up to date: 1.', undefined, { duration: 3500 });
        expect(component.suuntoRouteCatchUpPromptError()).toBeNull();
        expect(component.suuntoRouteCatchUpPrompt()).toBeNull();
    });

    it('keeps the Suunto route catch-up prompt visible after partial connected-account failures', async () => {
        userServiceMock.addSuuntoRoutesToQueueForCurrentUser.mockResolvedValueOnce({
            queuedCount: 2,
            skippedCount: 1,
            failureCount: 0,
            failedProviderCount: 1,
            totalCount: 3,
        });
        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            didLastRouteImport: null,
            connectedProviderUserIds: ['suunto-user-1', 'suunto-user-2'],
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        await component.queueSuuntoRouteCatchUpPrompt();

        expect(snackBarMock.open).toHaveBeenLastCalledWith(
            'Route import started for 2 routes. Already up to date: 1. Could not check 1 connected account.',
            undefined,
            { duration: 4500 },
        );
        expect(component.didLastSuuntoRouteCatchUp()).toBeNull();
        expect(component.suuntoRouteCatchUpPrompt()).not.toBeNull();
    });

    it('keeps the Suunto route catch-up prompt visible after per-route queue failures', async () => {
        userServiceMock.addSuuntoRoutesToQueueForCurrentUser.mockResolvedValueOnce({
            queuedCount: 1,
            skippedCount: 1,
            failureCount: 1,
            failedProviderCount: 0,
            totalCount: 3,
        });
        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            didLastRouteImport: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        await component.queueSuuntoRouteCatchUpPrompt();

        expect(snackBarMock.open).toHaveBeenLastCalledWith(
            'Route import started for 1 route. Already up to date: 1. Could not import: 1.',
            undefined,
            { duration: 4500 },
        );
        expect(component.didLastSuuntoRouteCatchUp()).toBeNull();
        expect(component.suuntoRouteCatchUpPrompt()).not.toBeNull();
    });

    it('dismisses the Suunto route catch-up prompt through dashboardActionPrompts', async () => {
        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            didLastRouteImport: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        await component.dismissSuuntoRouteCatchUpPrompt();

        expect(userServiceMock.updateUserProperties).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'user-1' }),
            {
                settings: {
                    appSettings: {
                        dashboardActionPrompts: {
                            [DASHBOARD_ACTION_PROMPT_SUUNTO_ROUTE_CATCH_UP_ID]: expect.objectContaining({
                                state: 'dismissed',
                                source: 'suunto-route-catch-up:connected:1710000000000',
                            }),
                        },
                    },
                },
            },
        );
        expect(component.suuntoRouteCatchUpPrompt()).toBeNull();
    });

    it('re-shows the Suunto route catch-up prompt when the dismissal source changes', async () => {
        authServiceMock.getUser.mockResolvedValueOnce({
            uid: 'user-1',
            settings: {
                appSettings: {
                    dashboardActionPrompts: {
                        [DASHBOARD_ACTION_PROMPT_SUUNTO_ROUTE_CATCH_UP_ID]: {
                            state: 'dismissed',
                            source: 'suunto-route-catch-up:connected:1710000000000',
                        },
                    },
                },
            },
        });
        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            didLastRouteImport: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        expect(component.suuntoRouteCatchUpPrompt()).toBeNull();

        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            promptSource: 'suunto-route-catch-up:connected:1810000000000',
        });

        expect(component.suuntoRouteCatchUpPrompt()).toMatchObject({
            primaryAction: {
                id: 'queueSuuntoRouteCatchUp',
            },
        });
    });

    it('shows the Garmin route permission prompt when Course Import is missing', async () => {
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: ['COURSE_IMPORT'],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: ['COURSE_IMPORT'],
            }],
            serviceMeta: null,
            permissionPromptSource: 'garmin-route-course-import:garmin-user-1:1710000000:COURSE_IMPORT',
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.garminRoutePermissionPrompt()).toMatchObject({
            id: DASHBOARD_ACTION_PROMPT_GARMIN_ROUTE_PERMISSION_ID,
            primaryAction: {
                id: 'reconnectGarminRoutePermission',
            },
            secondaryAction: {
                id: 'dismissGarminRoutePermission',
            },
        });
    });

    it('starts Garmin reconnect from the route permission prompt', async () => {
        userServiceMock.getCurrentUserServiceTokenAndRedirectURI.mockResolvedValueOnce({
            redirect_uri: 'https://garmin.example/reconnect',
        });
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: ['COURSE_IMPORT'],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: ['COURSE_IMPORT'],
            }],
            serviceMeta: null,
            permissionPromptSource: 'garmin-route-course-import:garmin-user-1:1710000000:COURSE_IMPORT',
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.onGarminRoutePermissionPromptPrimary({
            promptId: DASHBOARD_ACTION_PROMPT_GARMIN_ROUTE_PERMISSION_ID,
            action: {
                id: 'reconnectGarminRoutePermission',
                label: 'Reconnect Garmin',
            },
        });
        await Promise.resolve();

        expect(userServiceMock.getCurrentUserServiceTokenAndRedirectURI).not.toHaveBeenCalled();
        expect(routerMock.navigate).toHaveBeenCalledWith(['/services'], { queryParams: { serviceName: ServiceNames.GarminAPI, reconnect: '1' } });
    });

    it('dismisses the Garmin route permission prompt through dashboardActionPrompts', async () => {
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: ['COURSE_IMPORT'],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: ['COURSE_IMPORT'],
            }],
            serviceMeta: null,
            permissionPromptSource: 'garmin-route-course-import:garmin-user-1:1710000000:COURSE_IMPORT',
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        await component.dismissGarminRoutePermissionPrompt();

        expect(userServiceMock.updateUserProperties).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'user-1' }),
            {
                settings: {
                    appSettings: {
                        dashboardActionPrompts: {
                            [DASHBOARD_ACTION_PROMPT_GARMIN_ROUTE_PERMISSION_ID]: expect.objectContaining({
                                state: 'dismissed',
                                source: 'garmin-route-course-import:garmin-user-1:1710000000:COURSE_IMPORT',
                            }),
                        },
                    },
                },
            },
        );
        expect(component.garminRoutePermissionPrompt()).toBeNull();
    });

    it('hides the Garmin route permission prompt after it is dismissed for the same source', async () => {
        authServiceMock.getUser.mockResolvedValueOnce({
            uid: 'user-1',
            settings: {
                appSettings: {
                    dashboardActionPrompts: {
                        [DASHBOARD_ACTION_PROMPT_GARMIN_ROUTE_PERMISSION_ID]: {
                            state: 'dismissed',
                            source: 'garmin-route-course-import:garmin-user-1:1710000000:COURSE_IMPORT',
                        },
                    },
                },
            },
        });
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: ['COURSE_IMPORT'],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: ['COURSE_IMPORT'],
            }],
            serviceMeta: null,
            permissionPromptSource: 'garmin-route-course-import:garmin-user-1:1710000000:COURSE_IMPORT',
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.garminRoutePermissionPrompt()).toBeNull();

        garminRouteSendContext$.next({
            ...garminRouteSendContext$.value,
            permissionPromptSource: 'garmin-route-course-import:garmin-user-1:1810000000:COURSE_IMPORT',
        });

        expect(component.garminRoutePermissionPrompt()).toMatchObject({
            primaryAction: {
                id: 'reconnectGarminRoutePermission',
            },
        });
    });

    it('shows Suunto to Garmin route sync prompt when both services are ready and route delivery is disabled', async () => {
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
            permissionPromptSource: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.suuntoToGarminRouteDeliveryPrompt()).toMatchObject({
            id: DASHBOARD_ACTION_PROMPT_ROUTE_DELIVERY_AUTO_SYNC_ID,
            primaryAction: {
                id: 'enableRouteDeliveryAutoSync',
                label: 'Send routes automatically',
            },
            secondaryAction: {
                id: 'dismissRouteDeliveryAutoSync',
            },
        });
    });

    it('hides Suunto to Garmin route sync prompt when route delivery is already enabled', async () => {
        authServiceMock.getUser.mockResolvedValueOnce({
            uid: 'user-1',
            settings: {
                appSettings: {},
                serviceSyncSettings: {
                    routeDeliverySyncRoutes: {
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: true },
                    },
                },
            },
        });
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
            permissionPromptSource: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.suuntoToGarminRouteDeliveryPrompt()).toBeNull();
    });

    it('hides Suunto to Garmin route sync prompt for non-pro users', async () => {
        userServiceMock.hasProAccessSignal.mockReturnValue(false);
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
            permissionPromptSource: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.suuntoToGarminRouteDeliveryPrompt()).toBeNull();
    });

    it('does not show Suunto to Garmin route sync prompt while Garmin Course Import is missing', async () => {
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: ['COURSE_IMPORT'],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: ['COURSE_IMPORT'],
            }],
            serviceMeta: null,
            permissionPromptSource: 'garmin-route-course-import:garmin-user-1:1710000000:COURSE_IMPORT',
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(component.garminRoutePermissionPrompt()).not.toBeNull();
        expect(component.suuntoToGarminRouteDeliveryPrompt()).toBeNull();
    });

    it('enables Suunto to Garmin route delivery from the routes prompt', async () => {
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
            permissionPromptSource: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        await component.enableRouteDeliveryAutoSyncPrompt();

        expect(userServiceMock.updateRouteDeliverySyncRouteSettings).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'user-1' }),
            {
                [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: true,
            },
        );
        expect(analyticsServiceMock.logEvent).toHaveBeenCalledWith('route_delivery_sync_route_toggle', {
            route_id: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
            enabled: true,
            source: 'routes_prompt',
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('New Suunto routes will be sent to Garmin automatically.', undefined, { duration: 3000 });
        expect(component.suuntoToGarminRouteDeliveryPrompt()).toBeNull();
    });

    it('dismisses Suunto to Garmin route sync prompt through dashboardActionPrompts', async () => {
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
            permissionPromptSource: null,
        });

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        await component.dismissRouteDeliveryAutoSyncPrompt();

        expect(userServiceMock.updateUserProperties).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'user-1' }),
            {
                settings: {
                    appSettings: {
                        dashboardActionPrompts: {
                            [DASHBOARD_ACTION_PROMPT_ROUTE_DELIVERY_AUTO_SYNC_ID]: expect.objectContaining({
                                state: 'dismissed',
                                source: DASHBOARD_ACTION_PROMPT_ROUTE_DELIVERY_AUTO_SYNC_SOURCE,
                            }),
                        },
                    },
                },
            },
        );
        expect(component.suuntoToGarminRouteDeliveryPrompt()).toBeNull();
    });

    it('projects route display values for table rendering', async () => {
        await component.ngOnInit();

        const routes = await firstValueFrom(component.routes$!);

        expect(routes).toHaveLength(1);
        expect(routes[0]).toMatchObject({
            route,
            routePreview: route.preview,
            sourceServiceLabel: 'Saved route',
            sourceServiceTitle: 'Saved route',
            sourceServiceName: null,
            activityTypes: 'Running',
            activityTypesTitle: 'Running',
            activityTypeFilterValues: ['Running'],
            activityTypeSummaries: [{
                id: 'running-0',
                activityTypeLabel: 'Running',
                activityTypeIconValue: 'Running',
            }],
            fileTypeFilterValue: 'gpx',
            originalFilename: 'original.gpx',
            routeCountLabel: '1 route',
            pointCountLabel: '2 points',
            waypointCountLabel: null,
            provenanceSummary: 'Saved route',
            provenanceItems: [{
                id: 'source',
                label: 'Saved route',
                title: 'Saved route',
                serviceName: null,
            }],
            distance: {
                label: '10.00 Km',
                sortValue: 10000,
                title: 'Distance: 10.00 Km',
            },
            ascent: {
                label: '120 m',
                sortValue: 120,
                title: 'Ascent: 120 m',
            },
            descent: {
                label: '118 m',
                sortValue: 118,
                title: 'Descent: 118 m',
            },
            minGrade: {
                label: '-3 %',
                sortValue: -3.2,
                title: 'Minimum grade: -3 %',
            },
            maxGrade: {
                label: '9 %',
                sortValue: 8.6,
                title: 'Maximum grade: 9 %',
            },
            canReprocess: true,
            canExportGPX: true,
            canDownloadOriginals: true,
            canDelete: true,
        });
        expect(routes[0].routeDate?.toISOString()).toBe('2026-01-02T00:00:00.000Z');
        expect(component.trackByRouteID(0, routes[0])).toBe('route-1');
    });

    it('keeps Suunto-synced routes sendable when another connected Suunto account exists and exposes provenance text', async () => {
        suuntoRouteCatchUpPromptContext$.next({
            ...suuntoRouteCatchUpPromptContext$.value,
            connectedProviderUserIds: ['suunto-user-1', 'suunto-user-2'],
        });
        routeServiceMock.getAllRoutes.mockReturnValueOnce(of([{
            ...route,
            sourceSummary: {
                sourceType: 'service_sync',
                sourceServiceName: ServiceNames.SuuntoApp,
                providerUserId: 'suunto-user-1',
            },
            syncedDestinationServiceNames: [ServiceNames.GarminAPI],
        }]));
        await component.ngOnInit();

        const routes = await firstValueFrom(component.routes$!);

        expect(routes[0].canSendToSuunto).toBe(true);
        expect(routes[0].sourceServiceLabel).toBe('Suunto');
        expect(routes[0].sourceServiceTitle).toBe('Synced from Suunto');
        expect(routes[0].sourceServiceName).toBe(ServiceNames.SuuntoApp);
        expect(routes[0].provenanceSummary).toBe('Synced from Suunto · Sent to Garmin Connect');
        expect(routes[0].provenanceItems).toEqual([
            {
                id: 'source',
                label: 'Synced from Suunto',
                title: 'Synced from Suunto',
                serviceName: ServiceNames.SuuntoApp,
            },
            {
                id: 'destination-Garmin API',
                label: 'Sent to Garmin Connect',
                title: 'Sent to Garmin Connect',
                serviceName: ServiceNames.GarminAPI,
            },
        ]);
    });

    it('keeps same-account Suunto routes blocked from resend', async () => {
        routeServiceMock.getAllRoutes.mockReturnValueOnce(of([{
            ...route,
            sourceSummary: {
                sourceType: 'service_sync',
                sourceServiceName: ServiceNames.SuuntoApp,
                providerUserId: 'suunto-user-1',
            },
        }]));
        await component.ngOnInit();

        const routes = await firstValueFrom(component.routes$!);

        expect(routes[0].canSendToSuunto).toBe(false);
    });

    it('reads persisted route-file aggregate stats for table metrics', async () => {
        const routeWithAggregateStats: FirestoreRouteJSON = {
            ...route,
            stats: {
                Distance: 12000,
                Ascent: 150,
                Descent: 145,
                'Minimum Grade': -5,
                'Maximum Grade': 11,
            },
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([routeWithAggregateStats]));
        await component.ngOnInit();

        const routes = await firstValueFrom(component.routes$!);

        expect(routes[0].distance).toMatchObject({
            label: '12.00 Km',
            sortValue: 12000,
            title: 'Distance: 12.00 Km',
        });
        expect(routes[0].ascent.sortValue).toBe(150);
        expect(routes[0].descent.sortValue).toBe(145);
        expect(routes[0].minGrade.sortValue).toBe(-5);
        expect(routes[0].maxGrade.sortValue).toBe(11);
    });

    it('does not aggregate table metrics from segment summaries when top-level stats are missing', async () => {
        const routeWithoutTopLevelStats = withoutTopLevelStats(route);
        routeServiceMock.getAllRoutes.mockReturnValue(of([routeWithoutTopLevelStats]));
        await component.ngOnInit();

        const routes = await firstValueFrom(component.routes$!);

        expect(routes[0].distance).toMatchObject({
            label: '-',
            sortValue: null,
            title: 'Distance unknown',
        });
        expect(routes[0].ascent.sortValue).toBeNull();
        expect(routes[0].descent.sortValue).toBeNull();
        expect(routes[0].minGrade.sortValue).toBeNull();
        expect(routes[0].maxGrade.sortValue).toBeNull();
    });

    it('filters loaded route rows with compare-style search and facets', async () => {
        const cyclingRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Evening Ride',
            srcFileType: 'fit',
            stats: {
                Distance: 24000,
                Ascent: 420,
                Descent: 410,
            },
            routes: [{
                id: 'segment-2',
                name: 'Ride segment',
                activityType: 'Cycling',
                stats: {
                    Distance: 24000,
                    Ascent: 420,
                    Descent: 410,
                },
                pointCount: 3,
                streamTypes: [],
            }],
            routeCount: 1,
            waypointCount: 2,
            pointCount: 3,
            activityTypes: ['Cycling'],
            originalFiles: [{
                path: 'users/user-1/routes/route-2/evening.fit',
                originalFilename: 'evening.fit',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'fit',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, cyclingRoute]));
        routeServiceMock.getRouteCount.mockResolvedValueOnce(2);
        await component.ngOnInit();

        let routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-2', 'route-1']);
        expect(component.routeMapRoutes().map(item => item.id)).toEqual(['route-2', 'route-1']);
        expect(component.featuredRoute()?.route.id).toBe('route-2');
        expect(hapticsServiceMock.selection).not.toHaveBeenCalled();
        expect(component.mapPreview()).toEqual([cyclingRoute]);
        component.nextRoute();
        expect(component.featuredRoute()?.route.id).toBe('route-1');
        expect(component.selectedRouteIDs()).toEqual([]);
        component.showAllRoutes.set(true);
        expect(component.mapPreview()).toEqual(component.routeMapRoutes());
        component.previewRoute(routes[1]);
        expect(component.mapPreview()).toEqual([route]);
        component.previewRoute(routes[1]);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(2);
        hapticsServiceMock.selection.mockClear();
        component.showAllRoutes.set(true);
        expect(component.loadedRouteCount()).toBe(2);
        expect(component.filteredRouteCount()).toBe(2);
        expect(component.routeResultSummary()).toBe('2 routes');
        expect(component.routeFileTypeFilterOptions()).toEqual([
            { value: 'fit', label: 'FIT' },
            { value: 'gpx', label: 'GPX' },
        ]);
        expect(component.routeActivityTypeFilterOptions()).toEqual([
            { value: 'cycling', label: 'Cycling' },
            { value: 'running', label: 'Running' },
        ]);

        component.updateRouteFilter('ride');
        routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-2']);
        expect(component.routeMapRoutes().map(item => item.id)).toEqual(['route-2']);
        expect(component.mapPreview()).toEqual([cyclingRoute]);
        expect(component.featuredRoute()).toBeUndefined();
        component.showAllRoutes.set(false);
        expect(component.featuredRoute()?.route.id).toBe('route-2');
        component.showAllRoutes.set(true);
        expect(component.routeResultSummary()).toBe('1 of 2 loaded routes');
        expect(component.routeFilterActive()).toBe(true);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('filter', {
            status: 'applied',
            filterActive: true,
            resultCount: 1,
        });

        component.updateRouteFilter('');
        routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-2', 'route-1']);
        expect(component.mapPreview()).toEqual([cyclingRoute, route]);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('filter', {
            status: 'cleared',
            filterActive: false,
            resultCount: 2,
        });

        component.updateRouteFileTypeFilter('gpx');
        routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-1']);
        expect(component.routeMapRoutes().map(item => item.id)).toEqual(['route-1']);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('filter', {
            status: 'applied',
            filterActive: true,
            resultCount: 1,
        });

        component.updateRouteActivityTypeFilter('Running');
        routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-1']);
        expect(component.routeMapRoutes().map(item => item.id)).toEqual(['route-1']);
        expect(hapticsServiceMock.selection).toHaveBeenCalledTimes(4);
    });

    it('does not rebuild route view models when only table filters change', async () => {
        const projectionSpy = vi.spyOn(component as any, 'toRouteViewModel');
        await component.ngOnInit();
        const subscription = component.routes$!.subscribe();

        expect(projectionSpy).toHaveBeenCalledTimes(1);
        projectionSpy.mockClear();

        component.updateRouteFilter('Morning');
        component.updateRouteFileTypeFilter('gpx');
        component.updateRouteActivityTypeFilter('Running');

        expect(component.routeMapRoutes().map(item => item.id)).toEqual(['route-1']);
        expect(projectionSpy).not.toHaveBeenCalled();
        subscription.unsubscribe();
    });

    it('selects only visible rows and drops hidden selections after filtering', async () => {
        const cyclingRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Evening Ride',
            srcFileType: 'fit',
            activityTypes: ['Cycling'],
            originalFiles: [{
                path: 'users/user-1/routes/route-2/evening.fit',
                originalFilename: 'evening.fit',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'fit',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, cyclingRoute]));
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        component.toggleVisibleRouteSelection(true);

        expect([...component.selectedRouteIDs()].sort()).toEqual(['route-1', 'route-2']);
        expect(component.selectedRouteCount()).toBe(2);
        expect(component.allVisibleRoutesSelected()).toBe(true);

        component.updateRouteFilter('Morning');
        await firstValueFrom(component.routes$!);

        expect(component.selectedRouteIDs()).toEqual(['route-1']);
        expect(component.selectedRouteCount()).toBe(1);
        expect(component.allVisibleRoutesSelected()).toBe(true);
    });

    it('disables passive route table tooltips on touch-oriented layouts', async () => {
        breakpointObserverMock.observe.mockReturnValue(of({ matches: true }));

        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        expect(breakpointObserverMock.observe).toHaveBeenCalledWith(['(pointer: coarse)', '(hover: none)', AppBreakpoints.Handset]);
        expect(component.passiveRouteTableTooltipsDisabled()).toBe(true);
    });

    it('sorts route table rows by normalized route stats', async () => {
        const shorterRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Short Route',
            stats: {
                Distance: 5000,
                Ascent: 40,
                Descent: 39,
                'Minimum Grade': -7,
                'Maximum Grade': 5,
            },
            routes: [{
                id: 'segment-2',
                name: 'Short segment',
                activityType: 'Running',
                stats: {
                    Distance: 5000,
                    Ascent: 40,
                    Descent: 39,
                    'Minimum Grade': -7,
                    'Maximum Grade': 5,
                },
                pointCount: 1,
                streamTypes: [],
            }],
            pointCount: 1,
            originalFiles: [{
                path: 'users/user-1/routes/route-2/original.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, shorterRoute]));
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        component.onRouteSortChange({ active: 'distance', direction: 'asc' });
        const routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-2', 'route-1']);
        expect(routes.map(item => item.distance.label)).toEqual(['5.00 Km', '10.00 Km']);
        expect(routeServiceMock.getAllRoutes).not.toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'user-1' }),
            { active: 'distance', direction: 'asc' },
        );
        expect(routeServiceMock.getAllRoutes).toHaveBeenLastCalledWith(
            expect.objectContaining({ uid: 'user-1' }),
        );
        expect(hapticsServiceMock.selection).toHaveBeenCalled();
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('sort', {
            sortColumn: 'distance',
            sortDirection: 'asc',
            filterActive: false,
            resultCount: 2,
        });
    });

    it('sorts route table rows by synced-from source label', async () => {
        const manualUploadRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Manual Upload Route',
            sourceSummary: {
                sourceType: 'manual_upload',
            },
            originalFiles: [{
                path: 'users/user-1/routes/route-2/manual-upload.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        const syncedRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-3',
            name: 'Suunto Route',
            sourceSummary: {
                sourceType: 'service_sync',
                sourceServiceName: ServiceNames.SuuntoApp,
                providerUserId: 'suunto-user-1',
            },
            originalFiles: [{
                path: 'users/user-1/routes/route-3/suunto-route.gpx',
                startDate: new Date('2026-01-04T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([syncedRoute, manualUploadRoute]));
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        component.onRouteSortChange({ active: 'sourceService', direction: 'asc' });
        const routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-2', 'route-3']);
        expect(routes.map(item => item.sourceServiceTitle)).toEqual(['Manual upload', 'Synced from Suunto']);
        expect(routeServiceMock.getAllRoutes).toHaveBeenLastCalledWith(
            expect.objectContaining({ uid: 'user-1' }),
        );
    });

    it('keeps routes without top-level metric stats visible when metric sorting', async () => {
        const routeWithoutTopLevelStats = withoutTopLevelStats({
            ...route,
            id: 'route-2',
            name: 'No Elevation Route',
            originalFiles: [{
                path: 'users/user-1/routes/route-2/original.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        });

        routeServiceMock.getAllRoutes.mockReturnValue(of([routeWithoutTopLevelStats, route]));
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        component.onRouteSortChange({ active: 'ascent', direction: 'asc' });
        const routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-1', 'route-2']);
        expect(routes.map(item => item.ascent.label)).toEqual(['120 m', '-']);
        expect(routeServiceMock.getAllRoutes).not.toHaveBeenCalledWith(
            { uid: 'user-1' },
            { active: 'ascent', direction: 'asc' },
        );
    });

    it('sorts route table rows by min and max grade stats', async () => {
        const steeperRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Steeper Route',
            stats: {
                Distance: 5000,
                Ascent: 400,
                Descent: 300,
                'Minimum Grade': -12,
                'Maximum Grade': 18,
            },
            routes: [{
                id: 'segment-2',
                name: 'Steep segment',
                activityType: 'Running',
                stats: {
                    Distance: 5000,
                    Ascent: 400,
                    Descent: 300,
                    'Minimum Grade': -12,
                    'Maximum Grade': 18,
                },
                pointCount: 1,
                streamTypes: [],
            }],
            pointCount: 1,
            originalFiles: [{
                path: 'users/user-1/routes/route-2/original.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, steeperRoute]));
        await component.ngOnInit();

        component.onRouteSortChange({ active: 'minGrade', direction: 'asc' });
        let routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-2', 'route-1']);
        expect(routes.map(item => item.minGrade.label)).toEqual(['-12 %', '-3 %']);

        component.onRouteSortChange({ active: 'maxGrade', direction: 'desc' });
        routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-2', 'route-1']);
        expect(routes.map(item => item.maxGrade.label)).toEqual(['18 %', '9 %']);
    });

    it('sorts zero point routes as zero instead of missing data', async () => {
        const emptyRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Empty Route',
            routes: [],
            pointCount: 0,
            originalFiles: [{
                path: 'users/user-1/routes/route-2/original.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, emptyRoute]));
        await component.ngOnInit();

        component.onRouteSortChange({ active: 'pointCount', direction: 'asc' });
        const routes = await firstValueFrom(component.routes$!);

        expect(routes.map(item => item.route.id)).toEqual(['route-2', 'route-1']);
        expect(routes[0].pointCountLabel).toBe('0 points');
    });

    it('opens route details from the table row handler', async () => {
        await component.ngOnInit();
        const routes = await firstValueFrom(component.routes$!);

        component.openRouteDetails(routes[0]);

        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('open_details', {
            fileType: 'gpx',
        });
        expect(routerMock.navigate).toHaveBeenCalledWith(['/user', 'user-1', 'route', 'route-1']);
    });

    it('exports a row route as generated GPX', async () => {
        await component.ngOnInit();

        await component.exportRouteAsGPX(route);

        expect(routeGPXExportServiceMock.getRouteDocumentAsGPXBlob).toHaveBeenCalledWith(route);
        expect(fileServiceMock.downloadFile).toHaveBeenCalledWith(
            expect.any(Blob),
            'Morning_Route',
            'gpx',
        );
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('export_gpx', {
            status: 'success',
            fileCount: 1,
            fileType: 'gpx',
            zipped: false,
            source: 'routes_list_row',
        });
        expect(component.exportingRouteID()).toBeNull();
    });

    it('exports selected route GPX files as a zip for bulk selections', async () => {
        const secondRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Evening Ride',
            createdAt: new Date('2026-01-03T00:00:00.000Z'),
            originalFiles: [{
                path: 'users/user-1/routes/route-2/evening.fit',
                originalFilename: 'evening.fit',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'fit',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, secondRoute]));
        routeGPXExportServiceMock.getRouteDocumentAsGPXBlob.mockImplementation(async (routeDocument: FirestoreRouteJSON) => ({
            blob: new Blob([`<gpx>${routeDocument.id}</gpx>`], { type: 'application/gpx+xml' }),
            hydratedRoute: { routeDocument },
        }));
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.exportSelectedRoutesAsGPX();

        expect(routeGPXExportServiceMock.getRouteDocumentAsGPXBlob).toHaveBeenCalledTimes(2);
        expect(fileServiceMock.generateDateRangeZipFilename).toHaveBeenCalledWith(
            new Date('2026-01-02T00:00:00.000Z'),
            new Date('2026-01-03T00:00:00.000Z'),
            'route_gpx',
        );
        expect(fileServiceMock.downloadAsZip).toHaveBeenCalledWith(
            expect.arrayContaining([
                expect.objectContaining({ data: expect.any(Blob), fileName: '2026-01-02_Morning_Route.gpx' }),
            ]),
            '2026-01-02_route_gpx.zip',
        );
        expect(processingServiceMock.completeJob).toHaveBeenCalledWith('job-1', 'Exported 2 route GPX files');
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('export_gpx', {
            status: 'success',
            routeCount: 2,
            fileCount: 2,
            failedCount: 0,
            skippedCount: 0,
            fileType: 'gpx',
            zipped: true,
            source: 'routes_list_bulk',
        });
        expect(hapticsServiceMock.success).toHaveBeenCalledOnce();
        expect(component.bulkActionInProgress()).toBe(false);
    });

    it('sends a row route to Suunto', async () => {
        await component.ngOnInit();

        await component.sendRouteToSuunto(route);

        expect(routeSendServiceMock.sendRoutesToService).toHaveBeenCalledWith(['route-1'], ServiceNames.SuuntoApp);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('send_service_route', {
            status: 'success',
            routeCount: 1,
            failedCount: 0,
            skippedCount: 0,
            fileType: 'gpx',
            source: 'routes_list_row',
            destinationService: ServiceNames.SuuntoApp,
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Route sent to Suunto.', undefined, { duration: 2500 });
        expect(component.sendingToServiceRouteID()).toBeNull();
    });

    it('labels Suunto resends as updated copies when a route was already sent to Suunto', async () => {
        const suuntoDeliveredRoute: FirestoreRouteJSON = {
            ...route,
            syncedDestinationServiceNames: [ServiceNames.SuuntoApp],
            deliverySummaries: [{
                serviceName: ServiceNames.SuuntoApp,
                providerUserIds: ['suunto-user-1'],
                latestProviderUserId: 'suunto-user-1',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValueOnce(of([suuntoDeliveredRoute]));
        await component.ngOnInit();
        const routes = await firstValueFrom(component.routes$!);

        component.toggleVisibleRouteSelection(true);

        expect(routes[0].hasSuuntoDelivery).toBe(true);
        expect(routes[0].suuntoSendMenuLabel).toBe('Send updated copy to Suunto');
        expect(component.selectedSuuntoSendMenuLabel()).toBe('Suunto (updated copies)');
    });

    it('confirms before resending a row route that was already sent to Suunto', async () => {
        const suuntoDeliveredRoute: FirestoreRouteJSON = {
            ...route,
            syncedDestinationServiceNames: [ServiceNames.SuuntoApp],
        };

        dialogMock.open.mockReturnValueOnce({ afterClosed: () => of(false) });
        await component.ngOnInit();

        await component.sendRouteToSuunto(suuntoDeliveredRoute);

        expect(dialogMock.open).toHaveBeenCalledWith(ConfirmationDialogComponent, expect.objectContaining({
            data: expect.objectContaining({
                title: 'Send updated copy to Suunto?',
                confirmLabel: 'Send copy',
            }),
        }));
        expect(routeSendServiceMock.sendRoutesToService).not.toHaveBeenCalled();
        expect(component.sendingToServiceRouteID()).toBeNull();
    });

    it('sends an updated Suunto copy after resend confirmation', async () => {
        const suuntoDeliveredRoute: FirestoreRouteJSON = {
            ...route,
            deliverySummaries: [{
                serviceName: ServiceNames.SuuntoApp,
                providerUserIds: ['suunto-user-1'],
                latestProviderUserId: 'suunto-user-1',
            }],
        };

        await component.ngOnInit();

        await component.sendRouteToSuunto(suuntoDeliveredRoute);

        expect(routeSendServiceMock.sendRoutesToService).toHaveBeenCalledWith(
            ['route-1'],
            ServiceNames.SuuntoApp,
            { forceCopy: true },
        );
        expect(snackBarMock.open).toHaveBeenCalledWith('Route copy sent to Suunto.', undefined, { duration: 2500 });
        expect(component.sendingToServiceRouteID()).toBeNull();
    });

    it('enables Garmin as a route-send destination when Garmin route delivery is ready', async () => {
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
        });
        await component.ngOnInit();
        const routes = await firstValueFrom(component.routes$!);

        expect(routes[0].canSendToGarmin).toBe(true);
        expect(component.canSendRoutesToGarmin()).toBe(true);
    });

    it('does not count selected Garmin routes for bulk send when the user is not Pro', async () => {
        userServiceMock.hasProAccessSignal.mockReturnValue(false);
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
        });
        await component.ngOnInit();
        const routes = await firstValueFrom(component.routes$!);

        component.toggleVisibleRouteSelection(true);

        expect(routes[0].canSendToGarmin).toBe(true);
        expect(component.canSendRoutesToGarmin()).toBe(false);
        expect(component.selectedSendableRoutesToGarminCount()).toBe(0);
    });

    it('sends a row route to Garmin', async () => {
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
        });
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.GarminAPI,
            status: 'success',
            routeCount: 1,
            successCount: 1,
            failureCount: 0,
            skippedCount: 0,
            results: [{
                routeId: 'route-1',
                destinationServiceName: ServiceNames.GarminAPI,
                status: 'success',
            }],
        });
        await component.ngOnInit();

        await component.sendRouteToGarmin(route);

        expect(routeSendServiceMock.sendRoutesToService).toHaveBeenCalledWith(['route-1'], ServiceNames.GarminAPI);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('send_service_route', {
            status: 'success',
            routeCount: 1,
            failedCount: 0,
            skippedCount: 0,
            fileType: 'gpx',
            source: 'routes_list_row',
            destinationService: ServiceNames.GarminAPI,
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Route sent to Garmin.', undefined, { duration: 2500 });
        expect(component.sendingToServiceRouteID()).toBeNull();
    });

    it('enables Wahoo as a route-send destination and sends a row route', async () => {
        activityServiceConnectionState$.next({
            ...activityServiceConnectionState$.value,
            [ServiceNames.WahooAPI]: true,
        });
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.WahooAPI,
            status: 'success',
            routeCount: 1,
            successCount: 1,
            failureCount: 0,
            skippedCount: 0,
            results: [{
                routeId: 'route-1',
                destinationServiceName: ServiceNames.WahooAPI,
                status: 'success',
            }],
        });
        await component.ngOnInit();
        const routes = await firstValueFrom(component.routes$!);

        expect(routes[0].canSendToWahoo).toBe(true);
        expect(component.canSendRoutesToWahoo()).toBe(true);

        await component.sendRouteToWahoo(route);

        expect(routeSendServiceMock.sendRoutesToService).toHaveBeenCalledWith(['route-1'], ServiceNames.WahooAPI);
        expect(snackBarMock.open).toHaveBeenCalledWith('Route sent to Wahoo.', undefined, { duration: 2500 });
    });

    it('enables COROS as a route-send destination and sends a row route', async () => {
        activityServiceConnectionState$.next({
            ...activityServiceConnectionState$.value,
            [ServiceNames.COROSAPI]: true,
        });
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.COROSAPI,
            status: 'success',
            routeCount: 1,
            successCount: 1,
            failureCount: 0,
            skippedCount: 0,
            results: [{
                routeId: 'route-1',
                destinationServiceName: ServiceNames.COROSAPI,
                status: 'success',
            }],
        });
        await component.ngOnInit();
        const routes = await firstValueFrom(component.routes$!);

        expect(routes[0].canSendToCOROS).toBe(true);
        expect(component.canSendRoutesToCOROS()).toBe(true);

        await component.sendRouteToCOROS(route);

        expect(routeSendServiceMock.sendRoutesToService).toHaveBeenCalledWith(['route-1'], ServiceNames.COROSAPI);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('send_service_route', {
            status: 'success',
            routeCount: 1,
            failedCount: 0,
            skippedCount: 0,
            fileType: 'gpx',
            source: 'routes_list_row',
            destinationService: ServiceNames.COROSAPI,
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Route sent to COROS.', undefined, { duration: 2500 });
    });

    it('opens Wahoo reconnect instead of showing only route-access guidance', async () => {
        activityServiceConnectionState$.next({
            ...activityServiceConnectionState$.value,
            [ServiceNames.WahooAPI]: true,
        });
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.WahooAPI,
            status: 'failure',
            routeCount: 1,
            successCount: 0,
            failureCount: 1,
            skippedCount: 0,
            results: [{
                routeId: 'route-1',
                destinationServiceName: ServiceNames.WahooAPI,
                status: 'failure',
                reason: 'DESTINATION_PERMISSION_REQUIRED',
                message: 'Reconnect Wahoo and allow route access before sending routes.',
            }],
        });
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);

        await component.sendRouteToWahoo(route);

        expect(dialogMock.open).toHaveBeenCalledWith(WahooRouteAccessReconnectDialogComponent);
        expect(snackBarMock.open).not.toHaveBeenCalledWith(
            'Reconnect Wahoo and allow route access before sending routes.',
            undefined,
            { duration: 3500 },
        );
        expect(component.sendingToServiceRouteID()).toBeNull();
    });

    it('disables Garmin resend for routes pinned to a different Garmin account', async () => {
        const garminDeliveredRoute: FirestoreRouteJSON = {
            ...route,
            syncedDestinationServiceNames: [ServiceNames.GarminAPI],
            deliverySummaries: [{
                serviceName: ServiceNames.GarminAPI,
                providerUserIds: ['garmin-user-1'],
                latestProviderUserId: 'garmin-user-1',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValueOnce(of([garminDeliveredRoute]));
        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-2',
            providerStates: [{
                providerUserId: 'garmin-user-2',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
        });
        await component.ngOnInit();
        const routes = await firstValueFrom(component.routes$!);

        expect(routes[0].canSendToGarmin).toBe(false);
        expect(routes[0].garminSendDisabledReason).toBe('Reconnect the Garmin account previously used for this route before sending it again.');
        expect(routes[0].garminSendMenuLabel).toBe('Garmin (reconnect original account)');
    });

    it('shows reconnect guidance when a row send returns an auth-required response', async () => {
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.SuuntoApp,
            status: 'failure',
            routeCount: 1,
            successCount: 0,
            failureCount: 1,
            skippedCount: 0,
            results: [{
                routeId: 'route-1',
                destinationServiceName: ServiceNames.SuuntoApp,
                status: 'failure',
                reason: 'DESTINATION_AUTH_REQUIRED',
                message: 'Authentication failed. Please re-connect your Suunto account.',
            }],
        });
        await component.ngOnInit();

        await component.sendRouteToSuunto(route);

        expect(snackBarMock.open).toHaveBeenCalledWith('Connect Suunto again before sending routes.', undefined, { duration: 3500 });
        expect(component.sendingToServiceRouteID()).toBeNull();
    });

    it('keeps failed rows selected after bulk Garmin sends', async () => {
        const secondRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Evening Ride',
            originalFiles: [{
                path: 'users/user-1/routes/route-2/evening.gpx',
                originalFilename: 'evening.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        garminRouteSendContext$.next({
            connected: true,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: 'garmin-user-1',
            providerStates: [{
                providerUserId: 'garmin-user-1',
                permissionsLoaded: true,
                missingPermissions: [],
            }],
            serviceMeta: null,
        });
        routeServiceMock.getAllRoutes.mockReturnValue(of([route, secondRoute]));
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.GarminAPI,
            status: 'partial_success',
            routeCount: 2,
            successCount: 1,
            failureCount: 1,
            skippedCount: 0,
            results: [
                { routeId: 'route-1', destinationServiceName: ServiceNames.GarminAPI, status: 'success' },
                { routeId: 'route-2', destinationServiceName: ServiceNames.GarminAPI, status: 'failure', reason: 'PROVIDER_ERROR' },
            ],
        });
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.sendSelectedRoutesToGarmin();

        expect(routeSendServiceMock.sendRoutesToService).toHaveBeenCalledWith(
            expect.arrayContaining(['route-1', 'route-2']),
            ServiceNames.GarminAPI,
            expect.objectContaining({ onProgress: expect.any(Function) }),
        );
        expect(component.selectedRouteIDs()).toEqual(['route-2']);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('send_service_route', {
            status: 'partial_success',
            routeCount: 2,
            failedCount: 1,
            skippedCount: 0,
            source: 'routes_list_bulk',
            destinationService: ServiceNames.GarminAPI,
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Sent 1 route to Garmin. Failed 1.', undefined, { duration: 4000 });
        expect(component.bulkActionInProgress()).toBe(false);
    });

    it('bulk sends all selected routes to COROS and clears successful selections', async () => {
        const secondRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Evening Ride',
            originalFiles: [{
                path: 'users/user-1/routes/route-2/evening.gpx',
                originalFilename: 'evening.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        activityServiceConnectionState$.next({
            ...activityServiceConnectionState$.value,
            [ServiceNames.COROSAPI]: true,
        });
        routeServiceMock.getAllRoutes.mockReturnValue(of([route, secondRoute]));
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.COROSAPI,
            status: 'success',
            routeCount: 2,
            successCount: 2,
            failureCount: 0,
            skippedCount: 0,
            results: [
                { routeId: 'route-1', destinationServiceName: ServiceNames.COROSAPI, status: 'success' },
                { routeId: 'route-2', destinationServiceName: ServiceNames.COROSAPI, status: 'success' },
            ],
        });
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        expect(component.selectedSendableRoutesToCOROSCount()).toBe(2);

        await component.sendSelectedRoutesToCOROS();

        expect(routeSendServiceMock.sendRoutesToService).toHaveBeenCalledWith(
            expect.arrayContaining(['route-1', 'route-2']),
            ServiceNames.COROSAPI,
            expect.objectContaining({ onProgress: expect.any(Function) }),
        );
        expect(component.selectedRouteIDs()).toEqual([]);
        expect(processingServiceMock.completeJob).toHaveBeenCalledWith('job-1', 'Sent 2 routes to COROS');
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('send_service_route', {
            status: 'success',
            routeCount: 2,
            failedCount: 0,
            skippedCount: 0,
            source: 'routes_list_bulk',
            destinationService: ServiceNames.COROSAPI,
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Sent 2 routes to COROS.', undefined, { duration: 2500 });
        expect(component.bulkActionInProgress()).toBe(false);
    });

    it('keeps failed rows selected after bulk Suunto sends', async () => {
        const secondRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Evening Ride',
            originalFiles: [{
                path: 'users/user-1/routes/route-2/evening.gpx',
                originalFilename: 'evening.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, secondRoute]));
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.SuuntoApp,
            status: 'partial_success',
            routeCount: 2,
            successCount: 1,
            failureCount: 1,
            skippedCount: 0,
            results: [
                { routeId: 'route-1', destinationServiceName: ServiceNames.SuuntoApp, status: 'success' },
                { routeId: 'route-2', destinationServiceName: ServiceNames.SuuntoApp, status: 'failure', reason: 'PROVIDER_ERROR' },
            ],
        });
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.sendSelectedRoutesToSuunto();

        expect(routeSendServiceMock.sendRoutesToService).toHaveBeenCalledWith(
            expect.arrayContaining(['route-1', 'route-2']),
            ServiceNames.SuuntoApp,
            expect.objectContaining({ onProgress: expect.any(Function) }),
        );
        expect(component.selectedRouteIDs()).toEqual(['route-2']);
        expect(processingServiceMock.completeJob).toHaveBeenCalledWith('job-1', 'Sent 1 route to Suunto');
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('send_service_route', {
            status: 'partial_success',
            routeCount: 2,
            failedCount: 1,
            skippedCount: 0,
            source: 'routes_list_bulk',
            destinationService: ServiceNames.SuuntoApp,
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Sent 1 route to Suunto. Failed 1.', undefined, { duration: 4000 });
        expect(component.bulkActionInProgress()).toBe(false);
    });

    it('confirms before bulk sending selected routes that were already sent to Suunto', async () => {
        const suuntoDeliveredRoute: FirestoreRouteJSON = {
            ...route,
            syncedDestinationServiceNames: [ServiceNames.SuuntoApp],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([suuntoDeliveredRoute]));
        dialogMock.open.mockReturnValueOnce({ afterClosed: () => of(false) });
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.sendSelectedRoutesToSuunto();

        expect(dialogMock.open).toHaveBeenCalledWith(ConfirmationDialogComponent, expect.objectContaining({
            data: expect.objectContaining({
                title: 'Send updated copy to Suunto?',
                confirmLabel: 'Send copy',
            }),
        }));
        expect(routeSendServiceMock.sendRoutesToService).not.toHaveBeenCalled();
        expect(component.bulkActionInProgress()).toBe(false);
    });

    it('forces confirmed Suunto copies during a bulk resend', async () => {
        const suuntoDeliveredRoute: FirestoreRouteJSON = {
            ...route,
            deliverySummaries: [{
                serviceName: ServiceNames.SuuntoApp,
                providerUserIds: ['suunto-user-1'],
                latestProviderUserId: 'suunto-user-1',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([suuntoDeliveredRoute]));
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.sendSelectedRoutesToSuunto();

        expect(routeSendServiceMock.sendRoutesToService).toHaveBeenCalledWith(
            ['route-1'],
            ServiceNames.SuuntoApp,
            expect.objectContaining({
                forceCopy: true,
                onProgress: expect.any(Function),
            }),
        );
    });

    it('reports skipped bulk Suunto rows as skipped instead of failed', async () => {
        const routeWithoutOriginals: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'No Source Route',
            originalFiles: [],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, routeWithoutOriginals]));
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.SuuntoApp,
            status: 'success',
            routeCount: 1,
            successCount: 1,
            failureCount: 0,
            skippedCount: 0,
            results: [
                { routeId: 'route-1', destinationServiceName: ServiceNames.SuuntoApp, status: 'success' },
            ],
        });
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.sendSelectedRoutesToSuunto();

        expect(component.selectedRouteIDs()).toEqual(['route-2']);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('send_service_route', {
            status: 'partial_success',
            routeCount: 2,
            failedCount: 0,
            skippedCount: 1,
            source: 'routes_list_bulk',
            destinationService: ServiceNames.SuuntoApp,
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Sent 1 route to Suunto. Skipped 1.', undefined, { duration: 4000 });
        expect(component.bulkActionInProgress()).toBe(false);
    });

    it('includes reconnect guidance in partial-success bulk Suunto sends when later routes require re-authentication', async () => {
        const secondRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Evening Ride',
            originalFiles: [{
                path: 'users/user-1/routes/route-2/evening.gpx',
                originalFilename: 'evening.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, secondRoute]));
        routeSendServiceMock.sendRoutesToService.mockResolvedValueOnce({
            destinationServiceName: ServiceNames.SuuntoApp,
            status: 'partial_success',
            routeCount: 2,
            successCount: 1,
            failureCount: 1,
            skippedCount: 0,
            results: [
                { routeId: 'route-1', destinationServiceName: ServiceNames.SuuntoApp, status: 'success' },
                {
                    routeId: 'route-2',
                    destinationServiceName: ServiceNames.SuuntoApp,
                    status: 'failure',
                    reason: 'DESTINATION_AUTH_REQUIRED',
                    message: 'Authentication failed. Please re-connect your Suunto account.',
                },
            ],
        });
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.sendSelectedRoutesToSuunto();

        expect(snackBarMock.open).toHaveBeenCalledWith(
            'Sent 1 route to Suunto. Failed 1. Connect Suunto again before sending routes.',
            undefined,
            { duration: 4000 },
        );
        expect(component.bulkActionInProgress()).toBe(false);
    });

    it('reports partial success when bulk original downloads skip routes without source files', async () => {
        const routeWithoutOriginals: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'No Source Route',
            originalFiles: [],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, routeWithoutOriginals]));
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.downloadSelectedRouteOriginals();

        expect(routeServiceMock.downloadOriginalFile).toHaveBeenCalledTimes(1);
        expect(routeServiceMock.downloadOriginalFile).toHaveBeenCalledWith('users/user-1/routes/route-1/original.gpx');
        expect(fileServiceMock.generateDateRangeZipFilename).toHaveBeenCalledWith(
            new Date('2026-01-02T00:00:00.000Z'),
            new Date('2026-01-02T00:00:00.000Z'),
            'route_originals',
        );
        expect(fileServiceMock.downloadAsZip).toHaveBeenCalledWith(
            [expect.objectContaining({ data: expect.any(ArrayBuffer), fileName: 'original.gpx' })],
            '2026-01-02_route_originals.zip',
        );
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('download', {
            status: 'partial_success',
            routeCount: 2,
            fileCount: 1,
            failedCount: 0,
            skippedCount: 1,
            zipped: true,
            source: 'routes_list_bulk',
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Downloaded 1 original file. Skipped 1.', undefined, { duration: 4000 });
    });

    it('reports failed and skipped route original downloads separately during bulk download', async () => {
        const secondRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Broken Source Route',
            originalFiles: [{
                path: 'users/user-1/routes/route-2/original.fit',
                originalFilename: 'broken.fit',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'fit',
            }],
        };

        const routeWithoutOriginals: FirestoreRouteJSON = {
            ...route,
            id: 'route-3',
            name: 'No Source Route',
            originalFiles: [],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, secondRoute, routeWithoutOriginals]));
        routeServiceMock.downloadOriginalFile
            .mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer)
            .mockRejectedValueOnce(new Error('download failed'));
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.downloadSelectedRouteOriginals();

        expect(routeServiceMock.downloadOriginalFile).toHaveBeenCalledTimes(2);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('download', {
            status: 'partial_success',
            routeCount: 3,
            fileCount: 1,
            failedCount: 1,
            skippedCount: 1,
            zipped: true,
            source: 'routes_list_bulk',
        });
        expect(snackBarMock.open).toHaveBeenCalledWith(
            'Downloaded 1 original file. Failed 1. Skipped 1.',
            undefined,
            { duration: 4000 },
        );
    });

    it('keeps failed rows selected after bulk delete partial failures', async () => {
        const secondRoute: FirestoreRouteJSON = {
            ...route,
            id: 'route-2',
            name: 'Evening Ride',
            originalFiles: [{
                path: 'users/user-1/routes/route-2/evening.gpx',
                originalFilename: 'evening.gpx',
                startDate: new Date('2026-01-03T00:00:00.000Z'),
                extension: 'gpx',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([route, secondRoute]));
        routeServiceMock.deleteRoute.mockImplementation(async (_user: unknown, routeID: string) => {
            if (routeID === 'route-2') {
                throw new Error('delete failed');
            }
        });
        await component.ngOnInit();
        await firstValueFrom(component.routes$!);
        component.toggleVisibleRouteSelection(true);

        await component.confirmDeleteSelectedRoutes();

        expect(routeServiceMock.deleteRoute).toHaveBeenCalledWith(expect.objectContaining({ uid: 'user-1' }), 'route-1');
        expect(routeServiceMock.deleteRoute).toHaveBeenCalledWith(expect.objectContaining({ uid: 'user-1' }), 'route-2');
        expect(component.selectedRouteIDs()).toEqual(['route-2']);
        expect(processingServiceMock.completeJob).toHaveBeenCalledWith('job-1', 'Deleted 1 route');
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('delete', {
            status: 'partial_success',
            routeCount: 1,
            failedCount: 1,
            source: 'routes_list_bulk',
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Deleted 1 route. Failed 1.', undefined, { duration: 4000 });
    });

    it('reprocesses a route from the table action', async () => {
        routeReprocessServiceMock.reprocessRouteDocumentFromOriginalFile.mockImplementationOnce(async (
            _user: unknown,
            _route: FirestoreRouteJSON,
            options: { onProgress?: (progress: unknown) => void },
        ) => {
            options.onProgress?.({ phase: 'parsing', progress: 45, details: 'Parsing route' });

            return {
                routeDocument: {
                    ...route,
                    stats: { Distance: 12000 },
                    routeCount: 1,
                    waypointCount: 1,
                    pointCount: 4,
                },
                sourceFilesCount: 1,
                routeCount: 1,
                waypointCount: 1,
                pointCount: 4,
            };
        });
        await component.ngOnInit();

        await component.reprocessRouteFromOriginalFile(route);

        expect(dialogMock.open).toHaveBeenCalledWith(
            ConfirmationDialogComponent,
            expect.objectContaining({
                data: expect.objectContaining({
                    title: 'Reprocess route from original file?',
                    confirmLabel: 'Reprocess',
                }),
            }),
        );
        expect(processingServiceMock.addJob).toHaveBeenCalledWith('process', 'Reprocessing route from source file...');
        expect(processingServiceMock.updateJob).toHaveBeenCalledWith('job-1', { status: 'processing', progress: 5 });
        expect(processingServiceMock.updateJob).toHaveBeenCalledWith('job-1', {
            status: 'processing',
            title: 'Parsing route...',
            progress: 45,
            details: 'Parsing route',
        });
        expect(routeReprocessServiceMock.reprocessRouteDocumentFromOriginalFile).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'user-1' }),
            route,
            expect.objectContaining({ onProgress: expect.any(Function) }),
        );
        expect(processingServiceMock.completeJob).toHaveBeenCalledWith('job-1', 'Route reprocess completed');
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('reprocess', {
            status: 'success',
            fileCount: 1,
            routeCount: 1,
            fileType: 'gpx',
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Route reprocessed from source file.', undefined, { duration: 2500 });
        expect(component.reprocessingRouteID()).toBeNull();
    });

    it('reports missing original files for table reprocesses', async () => {
        await component.ngOnInit();

        const routeWithoutOriginalFile: FirestoreRouteJSON = {
            ...route,
            originalFiles: [],
        };

        await component.reprocessRouteFromOriginalFile(routeWithoutOriginalFile);

        expect(dialogMock.open).not.toHaveBeenCalled();
        expect(routeReprocessServiceMock.reprocessRouteDocumentFromOriginalFile).not.toHaveBeenCalled();
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('reprocess', {
            status: 'missing_file',
            fileCount: 0,
            fileType: 'gpx',
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('No original route file found.', undefined, { duration: 3000 });
    });

    it('logs and reports table reprocess failures without leaving the row disabled', async () => {
        await component.ngOnInit();
        const error = new RouteReprocessError('PARSE_FAILED', 'parse failed');
        routeReprocessServiceMock.reprocessRouteDocumentFromOriginalFile.mockRejectedValueOnce(error);

        await component.reprocessRouteFromOriginalFile(route);

        expect(processingServiceMock.failJob).toHaveBeenCalledWith('job-1', 'Route reprocess failed');
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('reprocess', {
            status: 'failure',
            fileCount: 1,
            fileType: 'gpx',
        });
        expect(loggerMock.error).toHaveBeenCalledWith(
            '[RoutesPageComponent] Failed to reprocess route',
            { routeID: 'route-1' },
            error,
        );
        expect(snackBarMock.open).toHaveBeenCalledWith('Could not parse the original route source file.', undefined, { duration: 4000 });
        expect(component.reprocessingRouteID()).toBeNull();
    });

    it('deletes owner route documents after confirmation and refreshes count', async () => {
        await component.ngOnInit();

        const routeWithMarkupName = {
            ...route,
            name: '<strong>Morning Route</strong>',
        };

        await component.confirmDeleteRoute(routeWithMarkupName);

        expect(dialogMock.open).toHaveBeenCalledWith(
            ConfirmationDialogComponent,
            expect.objectContaining({
                data: expect.objectContaining({
                    message: 'Delete <strong>Morning Route</strong> and its original file?',
                }),
            }),
        );
        expect(dialogMock.open.mock.calls[0][1].data.htmlMessage).toBeUndefined();
        expect(routeServiceMock.deleteRoute).toHaveBeenCalledWith(expect.objectContaining({ uid: 'user-1' }), 'route-1');
        expect(routeServiceMock.getRouteCount).toHaveBeenCalledTimes(2);
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('delete', {
            status: 'success',
            routeCount: 1,
            fileType: 'gpx',
        });
        expect(snackBarMock.open).toHaveBeenCalledWith('Route deleted.', undefined, { duration: 2500 });
        expect(component.deletingRouteID()).toBeNull();
    });

    it('logs and reports route delete failures without leaving the row disabled', async () => {
        await component.ngOnInit();
        const error = new Error('delete failed');
        routeServiceMock.deleteRoute.mockRejectedValueOnce(error);

        await component.confirmDeleteRoute(route);

        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('delete', {
            status: 'failure',
            fileType: 'gpx',
        });
        expect(loggerMock.error).toHaveBeenCalledWith(
            '[RoutesPageComponent] Failed to delete route',
            { routeID: 'route-1' },
            error,
        );
        expect(snackBarMock.open).toHaveBeenCalledWith('Failed to delete route.', undefined, { duration: 3000 });
        expect(component.deletingRouteID()).toBeNull();
    });

    it('downloads the canonical original route file', async () => {
        await component.ngOnInit();

        await component.downloadRouteOriginals(route);

        expect(routeServiceMock.getOriginalRouteFiles).toHaveBeenCalledWith(route);
        expect(routeServiceMock.downloadOriginalFile).toHaveBeenCalledWith('users/user-1/routes/route-1/original.gpx');
        expect(fileServiceMock.downloadNamedFile).toHaveBeenCalledWith(
            expect.any(Blob),
            'original.gpx',
            'gpx',
        );
        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('download', {
            status: 'success',
            fileCount: 1,
            fileType: 'gpx',
            zipped: false,
        });
        expect(component.downloadingRouteID()).toBeNull();
    });

    it('preserves gzipped original filenames for row downloads', async () => {
        const gzRoute: FirestoreRouteJSON = {
            ...route,
            name: 'Edited Route Name',
            srcFileType: 'fit',
            originalFiles: [{
                path: 'users/user-1/routes/route-1/original.fit.gz',
                originalFilename: 'source-route.fit.gz',
                extension: 'fit',
            }],
        };

        routeServiceMock.getAllRoutes.mockReturnValue(of([gzRoute]));
        routeServiceMock.getOriginalRouteFiles.mockReturnValue(gzRoute.originalFiles || []);
        fileServiceMock.getExtensionFromPath.mockReturnValue('fit');

        await component.ngOnInit();
        await component.downloadRouteOriginals(gzRoute);

        expect(routeServiceMock.downloadOriginalFile).toHaveBeenCalledWith('users/user-1/routes/route-1/original.fit.gz');
        expect(fileServiceMock.downloadNamedFile).toHaveBeenCalledWith(
            expect.any(Blob),
            'source-route.fit.gz',
            'fit',
        );
    });

    it('logs and reports route download failures without leaving the row disabled', async () => {
        await component.ngOnInit();
        const error = new Error('download failed');
        routeServiceMock.downloadOriginalFile.mockRejectedValueOnce(error);

        await component.downloadRouteOriginals(route);

        expect(analyticsServiceMock.logSavedRouteAction).toHaveBeenCalledWith('download', {
            status: 'failure',
            fileCount: 1,
            fileType: 'gpx',
            zipped: false,
        });
        expect(loggerMock.error).toHaveBeenCalledWith(
            '[RoutesPageComponent] Failed to download route original file',
            { routeID: 'route-1' },
            error,
        );
        expect(snackBarMock.open).toHaveBeenCalledWith('Failed to download route file.', undefined, { duration: 3000 });
        expect(component.downloadingRouteID()).toBeNull();
    });
});
