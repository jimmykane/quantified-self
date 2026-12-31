import { getUserChartDataTypesToUse } from '../helpers/app-chart-data-types.helper';
import { TestBed } from '@angular/core/testing';
import { ResolveFn, Router, ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import {
    DataAltitude,
    DataGrade,
    DataGradeSmooth,
    DataHeartRate,
    DataIBI,
    DataPotentialStamina,
    DataStamina,
    User,
} from '@sports-alliance/sports-lib';
import { firstValueFrom, of, throwError, type Observable } from 'rxjs';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppEventService } from '../services/app.event.service';
import { AppUserService } from '../services/app.user.service';
import { AppAuthService } from '../authentication/app.auth.service';
// Moved import to top of file
import { eventResolver, EventResolverData } from './event.resolver';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { EVENT_DIVE_PROFILE_SOURCE_STREAM_TYPES } from '../helpers/event-dive-profile.helper';

vi.mock('../helpers/app-chart-data-types.helper', importOriginal => importOriginal<typeof import('../helpers/app-chart-data-types.helper')>().then(actual => Object.assign({}, actual, { getUserChartDataTypesToUse: vi.fn() })));

describe('eventResolver', () => {
    // Update ResolveFn generic type to include EventResolverData
    const executeResolver: ResolveFn<EventResolverData> = (...resolverParameters) =>
        TestBed.runInInjectionContext(() => eventResolver(...resolverParameters));

    let eventServiceSpy: any;
    let userServiceSpy: any;
    let authServiceSpy: any;
    let routerSpy: any;
    let snackBarSpy: any;

    const mockUser = new User('testUser');

    beforeEach(() => {
        vi.mocked(getUserChartDataTypesToUse).mockImplementation(user => userServiceSpy.getUserChartDataTypesToUse(user));
        mockUser.settings = {
            chartSettings: { showAllData: false },
            unitSettings: {}
        } as any;
        eventServiceSpy = { getEventActivitiesAndSomeStreams: vi.fn() };
        userServiceSpy = { getUserChartDataTypesToUse: vi.fn() };
        authServiceSpy = { user$: of(mockUser) };
        routerSpy = { navigate: vi.fn() };
        snackBarSpy = { open: vi.fn() };

        TestBed.configureTestingModule({
            providers: [
                { provide: AppEventService, useValue: eventServiceSpy },
                { provide: AppUserService, useValue: userServiceSpy },
                { provide: AppAuthService, useValue: authServiceSpy },
                { provide: Router, useValue: routerSpy },
                { provide: MatSnackBar, useValue: snackBarSpy }
            ]
        });
    });

    it('should be created', () => {
        expect(executeResolver).toBeTruthy();
    });

    it('resolves an event with HR samples even when no charts are selected', () => new Promise<void>(done => {
        const mockEvent = { id: 'testEvent' } as any;
        eventServiceSpy.getEventActivitiesAndSomeStreams.mockReturnValue(of(mockEvent));
        userServiceSpy.getUserChartDataTypesToUse.mockReturnValue([]);

        const route = new ActivatedRouteSnapshot();
        // Use Object.defineProperty to mock paramMap.get since it's read-only/managed by Angular
        vi.spyOn(route.paramMap, 'get').mockImplementation((key) => {
            if (key === 'eventID') return '123';

            if (key === 'userID') return '456';

            return null;
        });

        const state = {} as RouterStateSnapshot;

        (executeResolver(route, state) as any).subscribe((result: any) => {
            expect(result.event).toEqual(mockEvent);
            expect(result.user).toEqual(mockUser);
            expect(eventServiceSpy.getEventActivitiesAndSomeStreams).toHaveBeenCalled();
            expect(eventServiceSpy.getEventActivitiesAndSomeStreams.mock.calls[0][2]).toContain(DataHeartRate.type);
            done();
        });
    }));

    it('should request stamina streams when show all chart data is enabled', () => new Promise<void>(done => {
        const mockEvent = { id: 'testEvent' } as any;
        eventServiceSpy.getEventActivitiesAndSomeStreams.mockReturnValue(of(mockEvent));
        userServiceSpy.getUserChartDataTypesToUse.mockReturnValue([]);
        mockUser.settings.chartSettings.showAllData = true;

        const route = new ActivatedRouteSnapshot();
        vi.spyOn(route.paramMap, 'get').mockImplementation((key) => {
            if (key === 'eventID') return '123';

            if (key === 'userID') return '456';

            return null;
        });

        const state = {} as RouterStateSnapshot;

        (executeResolver(route, state) as any).subscribe(() => {
            const streamTypes = eventServiceSpy.getEventActivitiesAndSomeStreams.mock.calls[0][2];
            expect(streamTypes).toContain(DataStamina.type);
            expect(streamTypes).toContain(DataPotentialStamina.type);
            done();
        });
    }));

    it('always requests dive-profile streams for source hydration', () => new Promise<void>(done => {
        const mockEvent = { id: 'testEvent' } as any;
        eventServiceSpy.getEventActivitiesAndSomeStreams.mockReturnValue(of(mockEvent));
        userServiceSpy.getUserChartDataTypesToUse.mockReturnValue([]);

        const route = new ActivatedRouteSnapshot();
        vi.spyOn(route.paramMap, 'get').mockImplementation((key) => {
            if (key === 'eventID') return '123';

            if (key === 'userID') return '456';

            return null;
        });

        (executeResolver(route, {} as RouterStateSnapshot) as any).subscribe(() => {
            const streamTypes = eventServiceSpy.getEventActivitiesAndSomeStreams.mock.calls[0][2];
            expect(streamTypes).toEqual(expect.arrayContaining(
                EVENT_DIVE_PROFILE_SOURCE_STREAM_TYPES,
            ));
            done();
        });
    }));

    it.each(['event', 'comparison'] as const)('requests recorded R–R for a signed-out shared %s', async shareKind => {
        authServiceSpy.user$ = of(null);
        const event = { id: 'sharedEvent' };
        eventServiceSpy.getEventActivitiesAndSomeStreams.mockReturnValue(of(event));
        const route = new ActivatedRouteSnapshot();
        route.data = { publicShare: true, shareKind };
        const params = new Map([['eventID', '123'], ['userID', '456']]);
        vi.spyOn(route.paramMap, 'get').mockImplementation(key => params.get(key) ?? null);

        const result = await firstValueFrom(executeResolver(route, {} as RouterStateSnapshot) as Observable<EventResolverData>);

        expect(result).toMatchObject({ event, user: null, publicShare: true, shareKind });
        expect(eventServiceSpy.getEventActivitiesAndSomeStreams).toHaveBeenCalledWith(
            expect.objectContaining({ uid: '456' }),
            '123',
            expect.arrayContaining([DataIBI.type]),
            shareKind === 'event' ? { requirePublic: true } : undefined,
        );
    });

    it('should request grade streams when altitude charts are enabled', () => new Promise<void>(done => {
        const mockEvent = { id: 'testEvent' } as any;
        eventServiceSpy.getEventActivitiesAndSomeStreams.mockReturnValue(of(mockEvent));
        userServiceSpy.getUserChartDataTypesToUse.mockReturnValue([DataAltitude.type]);

        const route = new ActivatedRouteSnapshot();
        vi.spyOn(route.paramMap, 'get').mockImplementation((key) => {
            if (key === 'eventID') return '123';

            if (key === 'userID') return '456';

            return null;
        });

        const state = {} as RouterStateSnapshot;

        (executeResolver(route, state) as any).subscribe(() => {
            const streamTypes = eventServiceSpy.getEventActivitiesAndSomeStreams.mock.calls[0][2];
            expect(streamTypes).toContain(DataAltitude.type);
            expect(streamTypes).toContain(DataGradeSmooth.type);
            expect(streamTypes).toContain(DataGrade.type);
            done();
        });
    }));

    it('should redirect to dashboard if eventID or userID is missing', () => {
        const route = new ActivatedRouteSnapshot();
        vi.spyOn(route.paramMap, 'get').mockReturnValue(null);
        const state = {} as RouterStateSnapshot;

        executeResolver(route, state);

        expect(routerSpy.navigate).toHaveBeenCalledWith(['/dashboard']);
    });

    it('should redirect to dashboard if event service returns null', () => new Promise<void>(done => {
        eventServiceSpy.getEventActivitiesAndSomeStreams.mockReturnValue(of(null));
        userServiceSpy.getUserChartDataTypesToUse.mockReturnValue([]);

        const route = new ActivatedRouteSnapshot();
        vi.spyOn(route.paramMap, 'get').mockImplementation((key) => {
            if (key === 'eventID') return '123';

            if (key === 'userID') return '456';

            return null;
        });
        const state = {} as RouterStateSnapshot;

        (executeResolver(route, state) as any).subscribe((result) => {
            expect(result).toBeNull();
            expect(routerSpy.navigate).toHaveBeenCalledWith(['/dashboard']);
            expect(snackBarSpy.open).toHaveBeenCalled();
            done();
        });
    }));

    it('should return public fallback data instead of redirecting when shared route params are missing', () => new Promise<void>(done => {
        const route = new ActivatedRouteSnapshot();
        (route as any).data = {
            publicShare: true,
            shareKind: 'event',
        };
        vi.spyOn(route.paramMap, 'get').mockReturnValue(null);
        const state = {} as RouterStateSnapshot;

        (executeResolver(route, state) as any).subscribe((result: EventResolverData) => {
            expect(result).toEqual({
                event: null,
                user: null,
                publicShare: true,
                shareKind: 'event',
                openBenchmarkOnLoad: false,
                loadError: 'missing_params',
            });
            expect(routerSpy.navigate).not.toHaveBeenCalled();
            done();
        });
    }));

    it('should return public fallback data instead of redirecting when a shared event is unavailable', () => new Promise<void>(done => {
        eventServiceSpy.getEventActivitiesAndSomeStreams.mockReturnValue(of(null));
        userServiceSpy.getUserChartDataTypesToUse.mockReturnValue([]);

        const route = new ActivatedRouteSnapshot();
        (route as any).data = {
            publicShare: true,
            shareKind: 'comparison',
            openBenchmarkOnLoad: true,
        };
        vi.spyOn(route.paramMap, 'get').mockImplementation((key) => {
            if (key === 'eventID') return '123';

            if (key === 'userID') return '456';

            return null;
        });
        const state = {} as RouterStateSnapshot;

        (executeResolver(route, state) as any).subscribe((result: EventResolverData) => {
            expect(result).toEqual({
                event: null,
                user: mockUser,
                publicShare: true,
                shareKind: 'comparison',
                openBenchmarkOnLoad: true,
                loadError: 'not_found',
            });
            expect(routerSpy.navigate).not.toHaveBeenCalled();
            expect(snackBarSpy.open).not.toHaveBeenCalled();
            done();
        });
    }));

    it('should handle permission errors with specific message', () => new Promise<void>(done => {
        const error = new Error('Missing or insufficient permissions');
        // Simulate Firebase error code if needed, but message check involves substring
        (error as any).code = 'permission-denied';
        eventServiceSpy.getEventActivitiesAndSomeStreams.mockReturnValue(throwError(() => error));
        userServiceSpy.getUserChartDataTypesToUse.mockReturnValue([]);

        const route = new ActivatedRouteSnapshot();
        vi.spyOn(route.paramMap, 'get').mockImplementation((key) => {
            if (key === 'eventID') return '123';

            if (key === 'userID') return '456';

            return null;
        });
        const state = {} as RouterStateSnapshot;

        (executeResolver(route, state) as any).subscribe({
            next: () => { },
            error: () => { },
            complete: () => {
                expect(routerSpy.navigate).toHaveBeenCalledWith(['/dashboard']);
                expect(snackBarSpy.open).toHaveBeenCalledWith(
                    'Event data unavailable: original source files are missing or invalid.',
                    'Close',
                    { duration: 5000 }
                );
                done();
            }
        });
    }));

    it('should handle errors and redirect to dashboard', () => new Promise<void>(done => {
        eventServiceSpy.getEventActivitiesAndSomeStreams.mockReturnValue(throwError(() => new Error('Error')));
        userServiceSpy.getUserChartDataTypesToUse.mockReturnValue([]);

        const route = new ActivatedRouteSnapshot();
        vi.spyOn(route.paramMap, 'get').mockImplementation((key) => {
            if (key === 'eventID') return '123';

            if (key === 'userID') return '456';

            return null;
        });
        const state = {} as RouterStateSnapshot;

        (executeResolver(route, state) as any).subscribe({
            next: () => { },
            error: () => { },
            complete: () => {
                expect(routerSpy.navigate).toHaveBeenCalledWith(['/dashboard']);
                expect(snackBarSpy.open).toHaveBeenCalledWith('Error loading event', 'Close', { duration: 5000 });
                done();
            }
        });
    }));
});
