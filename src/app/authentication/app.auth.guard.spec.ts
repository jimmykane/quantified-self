import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { authGuard } from './app.auth.guard';
import { AppAuthService } from './app.auth.service';
import { AppUserService } from '../services/app.user.service';
import * as androidWebView from '../helpers/android-webview.helper';
import { loadDashboard } from '../modules/load-dashboard';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { BehaviorSubject, of, Observable } from 'rxjs';
import { firstValueFrom } from 'rxjs';

vi.mock('../modules/load-dashboard', () => ({ loadDashboard: vi.fn().mockResolvedValue(null) }));

describe('authGuard', () => {
    let router: Router;
    let authServiceStub: any;
    let userServiceStub: any;
    let profileReadStateSubject: BehaviorSubject<any>;
    let snackBarSpy: any;

    beforeEach(() => {
        authServiceStub = {
            authState$: of(null),
            user$: of(null),
            redirectUrl: null
        };

        profileReadStateSubject = new BehaviorSubject<any>({ status: 'signed-out' });
        userServiceStub = {
            hasIncompleteProfileReads: vi.fn().mockReturnValue(false),
            profileReadState$: profileReadStateSubject,
        };

        const routerSpy = {
            createUrlTree: vi.fn().mockImplementation((commands) => ({
                toString: () => commands.join('/')
            })),
            getCurrentNavigation: vi.fn().mockReturnValue(null),
            lastSuccessfulNavigation: null,
            navigate: vi.fn()
        };

        snackBarSpy = {
            open: vi.fn()
        };

        TestBed.configureTestingModule({
            providers: [
                { provide: AppAuthService, useValue: authServiceStub },
                { provide: AppUserService, useValue: userServiceStub },
                { provide: Router, useValue: routerSpy },
                { provide: MatSnackBar, useValue: snackBarSpy }
            ]
        });

        router = TestBed.inject(Router);
        vi.mocked(loadDashboard).mockClear();
    });

    const runGuard = async (user: any, path = 'test') => {
        authServiceStub.authState$ = of(user ? { uid: user.uid } : null);
        authServiceStub.user$ = of(user);
        profileReadStateSubject.next(user
            ? { status: 'ready', uid: user.uid, profileExists: true }
            : { status: 'signed-out' });
        const result = TestBed.runInInjectionContext(() => authGuard({} as any, [{ path }] as any) as Observable<boolean>);

        return await firstValueFrom(result);
    };

    it('should allow access if user is logged in', async () => {
        const result = await runGuard({ uid: '123' });
        expect(result).toBe(true);
        expect(authServiceStub.redirectUrl).toBeNull();
    });

    it('should redirect to login if user is not logged in', async () => {
        const result = await runGuard(null);

        // Expect UrlTree
        expect(result).not.toBe(true);
        expect(result).not.toBe(false);
        expect((result as any).toString()).toContain('/login');

        expect(snackBarSpy.open).toHaveBeenCalledWith('You must login first', undefined, { duration: 2000 });
        expect(authServiceStub.redirectUrl).toBe('/test');
        expect(router.createUrlTree).toHaveBeenCalledWith(['/login'], {
            queryParams: { returnUrl: '/test' },
        });
    });

    it('does not pass the interrupted workspace detail to sign-in as a return URL', async () => {
        vi.mocked(router.getCurrentNavigation).mockReturnValue({
            extras: { info: new androidWebView.AndroidWorkspaceRestoreNavigation() },
            extractedUrl: { toString: () => '/user/synthetic-owner/route/private-detail' },
        } as ReturnType<Router['getCurrentNavigation']>);
        await runGuard(null);
        expect(authServiceStub.redirectUrl).toBe('/dashboard');
        expect(router.createUrlTree).toHaveBeenCalledWith(['/login'], { queryParams: { returnUrl: '/dashboard' } });
    });

    it('opens Login quietly from a signed-out Android launcher without warming Dashboard', async () => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);

        try {
            const result = TestBed.runInInjectionContext(() => authGuard(
                { path: 'dashboard' }, [{ path: 'dashboard' }] as any
            )) as Observable<unknown>;

            await firstValueFrom(result);

            expect(router.createUrlTree).toHaveBeenCalledWith(['/login'], { queryParams: { returnUrl: '/dashboard' } });
            expect(snackBarSpy.open).not.toHaveBeenCalled();
            expect(loadDashboard).not.toHaveBeenCalled();
        } finally { platform.mockRestore(); }
    });

    it('warms Dashboard code once while the signed-in profile check is pending', () => {
        const appUsers = new BehaviorSubject<any>(null);
        authServiceStub.authState$ = of({ uid: 'current-user' });
        authServiceStub.user$ = appUsers;
        userServiceStub.hasIncompleteProfileReads.mockReturnValue(true);
        profileReadStateSubject.next({ status: 'loading', uid: 'current-user' });

        const result = TestBed.runInInjectionContext(() => authGuard(
            { path: 'dashboard' }, [{ path: 'dashboard' }] as any
        )) as Observable<unknown>;

        const resolved: unknown[] = [];
        const subscription = result.subscribe(value => resolved.push(value));

        expect(loadDashboard).toHaveBeenCalledOnce();
        expect(resolved).toEqual([]);
        profileReadStateSubject.next({ status: 'ready', uid: 'current-user', profileExists: true });
        userServiceStub.hasIncompleteProfileReads.mockReturnValue(false);
        appUsers.next({ uid: 'current-user' });
        expect(resolved).toEqual([true]);
        expect(loadDashboard).toHaveBeenCalledOnce();
        subscription.unsubscribe();
    });

    it.each([
        { path: '/mcp/authorize?request_id=request-1', segments: ['mcp', 'authorize'] },
        { path: '/dashboard?focus=readiness', segments: ['dashboard'] },
    ])('preserves $path when login is required', async ({ path, segments }) => {
        vi.mocked(router.getCurrentNavigation).mockReturnValue({
            extractedUrl: {
                toString: () => path,
            },
        } as any);

        const guardResult = TestBed.runInInjectionContext(() => authGuard(
            {} as any,
            segments.map(path => ({ path })) as any
        )) as Observable<unknown>;

        const result = await firstValueFrom(guardResult);

        expect(result).not.toBe(true);
        expect(authServiceStub.redirectUrl).toBe(path);
        expect(router.createUrlTree).toHaveBeenCalledWith(['/login'], {
            queryParams: { returnUrl: path },
        });
    });

    it('keeps service setup as the destination when sign-in is required', async () => {
        const result = await runGuard(null, 'services');

        expect(result).not.toBe(true);
        expect(authServiceStub.redirectUrl).toBe('/services');
        expect(router.createUrlTree).toHaveBeenCalledWith(['/login'], {
            queryParams: { returnUrl: '/services' },
        });
    });

    it.each(['Wahoo%20API', 'COROS%20API', 'Suunto%20app', 'mcp'])('preserves the %s setup tab through sign-in', async service => {
        vi.mocked(router.getCurrentNavigation).mockReturnValue({
            extractedUrl: { toString: () => `/services?serviceName=${service}` },
        } as any);
        const result = await runGuard(null, 'services');
        expect(result).not.toBe(true);
        expect(authServiceStub.redirectUrl).toBe(`/services?serviceName=${service}`);
        expect(router.createUrlTree).toHaveBeenCalledWith(['/login'], {
            queryParams: { returnUrl: `/services?serviceName=${service}` },
        });
    });

    it('should treat Firebase sign-out as authoritative over a replayed app user', async () => {
        authServiceStub.authState$ = of(null);
        authServiceStub.user$ = of({ uid: 'stale-user' });

        const guardResult = TestBed.runInInjectionContext(() => authGuard(
            {} as any,
            [{ path: 'dashboard' }] as any
        )) as Observable<unknown>;

        const result = await firstValueFrom(guardResult);

        expect(result).not.toBe(true);
        expect((result as any).toString()).toContain('/login');
        expect(authServiceStub.redirectUrl).toBe('/dashboard');
    });

    it('should redirect a signed-in user to login recovery when profile loading becomes actionable', async () => {
        authServiceStub.authState$ = of({ uid: 'current-user' });
        authServiceStub.user$ = new BehaviorSubject<any>({ uid: 'stale-current-user' });
        userServiceStub.hasIncompleteProfileReads.mockReturnValue(true);
        profileReadStateSubject.next({
            status: 'recovering',
            uid: 'current-user',
            attempt: 4,
            code: 'permission-denied',
        });

        const guardResult = TestBed.runInInjectionContext(() => authGuard(
            {} as any,
            [{ path: 'dashboard' }] as any
        )) as Observable<unknown>;

        const result = await firstValueFrom(guardResult);

        expect(result).not.toBe(true);
        expect(router.createUrlTree).toHaveBeenCalledWith(['/login'], {
            queryParams: { returnUrl: '/dashboard' },
        });
        expect(authServiceStub.redirectUrl).toBe('/dashboard');
        expect(snackBarSpy.open).not.toHaveBeenCalled();
    });

    it('should wait for a matching recovered app user before allowing a signed-in account', async () => {
        const firebaseUsers$ = new BehaviorSubject<any>({ uid: 'current-user' });
        const appUsers$ = new BehaviorSubject<any>({ uid: 'stale-user' });
        const userService = TestBed.inject(AppUserService) as any;
        userService.hasIncompleteProfileReads.mockReturnValue(true);
        authServiceStub.authState$ = firebaseUsers$;
        authServiceStub.user$ = appUsers$;

        const guardResult = TestBed.runInInjectionContext(() => authGuard(
            {} as any,
            [{ path: 'dashboard' }] as any
        )) as Observable<unknown>;

        const results: unknown[] = [];
        const subscription = guardResult.subscribe((result) => results.push(result));

        expect(results).toEqual([]);
        expect(snackBarSpy.open).not.toHaveBeenCalled();

        userService.hasIncompleteProfileReads.mockReturnValue(false);
        appUsers$.next({ uid: 'current-user' });

        expect(results).toEqual([true]);
        expect(authServiceStub.redirectUrl).toBeNull();
        subscription.unsubscribe();
    });
});
