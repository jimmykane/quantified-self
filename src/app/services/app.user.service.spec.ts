import { TestBed } from '@angular/core/testing';
import { AppUserService, isActionableProfileReadState } from './app.user.service';
import { Auth, authState, user } from 'app/firebase/auth';
import { Firestore, collectionData, doc, docData, setDoc, updateDoc, runTransaction } from 'app/firebase/firestore';

import { HttpClient } from '@angular/common/http';
import { AppEventService } from './app.event.service';
import { AppWindowService } from './app.window.service';
import { AppUserInterface } from '../models/app-user.interface';
import { AppUserUtilities } from '../utils/app.user.utilities';
import { of, firstValueFrom, take, from, filter, Observable, Subject, BehaviorSubject, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ServiceNames, User } from '@sports-alliance/sports-lib';
import { LoggerService } from './logger.service';
import type { ServiceConnectionMetaFields } from '@shared/service-connection';
import { ACTIVITY_SYNC_ROUTE_IDS } from '@shared/activity-sync-routes';
import { ROUTE_DELIVERY_SYNC_ROUTE_IDS } from '@shared/route-delivery-sync-routes';
import { AppCheckReadinessService } from './app-check-readiness.service';
import { AppCheckDiagnosticsService } from './app-check-diagnostics.service';
import { appCheckFailureDetails } from '../helpers/app-check-error.helper';
import { UserProfileVerificationService } from './user-profile-verification.service';
import { defaultSuuntoSwimmingGuideSettings } from '@shared/suunto-swimming-guide-settings';
import { loadUserSettingsUtilities } from '../helpers/user-settings.loader';
import { FirebaseError } from 'firebase/app';

vi.mock('../helpers/user-settings.loader', () => ({ loadUserSettingsUtilities: vi.fn() }));

const verificationSDK = vi.hoisted(() => ({ getFirestore: vi.fn(), doc: vi.fn(), getDoc: vi.fn() }));

vi.mock('firebase/firestore/lite', () => verificationSDK);

vi.mock('app/firebase/auth', async (importOriginal) => {
    const actual: any = await importOriginal();
    return {
        ...actual,
        authState: vi.fn(),
        user: vi.fn(),
    };
});

vi.mock('app/firebase/firestore', async (importOriginal) => {
    const actual: any = await importOriginal();
    const { of } = await import('rxjs');
    return {
        ...actual,
        doc: vi.fn().mockReturnValue({}),
        collection: vi.fn().mockReturnValue({}),
        docData: vi.fn().mockReturnValue(of({})),
        collectionData: vi.fn().mockReturnValue(of([])),
        setDoc: vi.fn().mockResolvedValue(undefined),
        runTransaction: vi.fn(),
        updateDoc: vi.fn().mockResolvedValue(undefined),
    };
});

import { AppFunctionsService } from './app.functions.service';

describe('AppUserService', () => {
    let service: AppUserService;
    let mockAuth: any;
    let mockFunctionsService: any;
    let mockAppCheck: any;
    let mockVerification: any;

    let diagnostics: { authRevision: number; beginOperation: ReturnType<typeof vi.fn>; setAuthState: ReturnType<typeof vi.fn>;
        reportOperationBlocked: ReturnType<typeof vi.fn>; reportOperationSucceeded: ReturnType<typeof vi.fn> };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(loadUserSettingsUtilities).mockReset().mockResolvedValue(AppUserUtilities);
        vi.mocked(authState).mockImplementation((auth: any) => of(auth?.currentUser || null));
        vi.mocked(user).mockImplementation((auth: any) => of(auth?.currentUser || null));
        vi.mocked(docData).mockReset();
        vi.mocked(docData).mockReturnValue(of({}));
        vi.mocked(collectionData).mockReset();
        vi.mocked(collectionData).mockReturnValue(of([]));
        vi.mocked(setDoc).mockReset();
        vi.mocked(setDoc).mockResolvedValue(undefined);
        vi.mocked(runTransaction).mockImplementation(async (_db, callback) => callback({
            get: async () => ({ data: () => ({}) }), set: setDoc,
        } as never));
        vi.mocked(updateDoc).mockReset();
        vi.mocked(updateDoc).mockResolvedValue(undefined);

        mockAuth = {
            currentUser: {
                getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
                getIdToken: vi.fn().mockResolvedValue('test-token'),
                uid: 'u1',
                email: 'test@example.com',
                displayName: 'Test User',
                photoURL: 'https://example.com/photo.jpg',
                emailVerified: true,
                metadata: {
                    creationTime: new Date().toISOString(),
                    lastSignInTime: new Date().toISOString()
                }
            },
            signOut: vi.fn().mockResolvedValue(undefined),
            onIdTokenChanged: vi.fn().mockReturnValue(() => { }),
        };

        mockFunctionsService = {
            call: vi.fn().mockResolvedValue({ success: true })
        };
        mockAppCheck = { isConfigured: vi.fn().mockReturnValue(true), getToken: vi.fn().mockResolvedValue('app-check-token') };
        mockVerification = {
            invalidatePendingRead: vi.fn(),
            needsVerification: vi.fn().mockImplementation(UserProfileVerificationService.prototype.needsVerification),
            verifyIfIncomplete: vi.fn().mockImplementation((_uid, profile) => Promise.resolve(profile)),
        };
        let sequence = 0;
        diagnostics = { authRevision: 1, beginOperation: vi.fn(() => ({ authRevision: diagnostics.authRevision, sequence: ++sequence })),
            setAuthState: vi.fn(), reportOperationBlocked: vi.fn(), reportOperationSucceeded: vi.fn() };

        TestBed.configureTestingModule({
            providers: [
                AppUserService,
                { provide: Auth, useValue: mockAuth },
                { provide: Firestore, useValue: {} },
                { provide: AppFunctionsService, useValue: mockFunctionsService },
                { provide: AppCheckReadinessService, useValue: mockAppCheck },
                { provide: AppCheckDiagnosticsService, useValue: diagnostics },
                { provide: UserProfileVerificationService, useValue: mockVerification },
                { provide: HttpClient, useValue: {} },
                { provide: AppEventService, useValue: { getUserEvents: vi.fn().mockReturnValue(of([])) } },
                { provide: AppWindowService, useValue: { currentDomain: 'http://localhost' } }
            ]
        });
    });

    afterEach(() => {
        TestBed.resetTestingModule();
    });

    it('should be created', () => {
        service = TestBed.inject(AppUserService);
        expect(service).toBeTruthy();
    });

    describe('bounded account startup', () => {
        const complete = { uid: 'u1', email: 'live@example.test', acceptedPrivacyPolicy: true,
            acceptedDataPolicy: true, acceptedTos: true, onboardingCompleted: true } as AppUserInterface;

        it('allows verification to finish after ten seconds before starting the profile-read deadline', async () => {
            vi.useFakeTimers();

            try {
                let verify!: (token: string) => void;
                mockAppCheck.getToken.mockReturnValue(new Promise(resolve => { verify = resolve; }));
                vi.mocked(docData).mockReturnValue(of(complete));
                const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(12_000);
                expect(docData).not.toHaveBeenCalled();
                expect(service.getStartupDiagnostics().activeStages).toEqual(['browser-verification']);
                expect(service.profileReadState().status).toBe('loading');
                expect(report).not.toHaveBeenCalled();
                verify('verified-token');
                await vi.advanceTimersByTimeAsync(0);
                expect(service.user()?.uid).toBe('u1');
                expect(mockAppCheck.getToken).toHaveBeenCalledOnce();
                expect(mockAuth.currentUser.getIdToken).toHaveBeenCalledOnce();
                expect(mockVerification.verifyIfIncomplete).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

        it('reports a stalled Auth token independently of successful browser verification', async () => {
            vi.useFakeTimers();

            try {
                mockAuth.currentUser.getIdToken.mockReturnValue(new Promise(() => {}));
                const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(10_000);
                expect(report).toHaveBeenCalledWith('Account startup stage failed', expect.objectContaining({
                    tags: { startup_stage: 'auth-token', startup_error_code: 'deadline-exceeded' },
                }));
                expect(service.user()).toBeNull();
                expect(docData).not.toHaveBeenCalled();
                expect(mockVerification.verifyIfIncomplete).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

        it('recovers a stalled listener with one independent read and retains live profile updates', async () => {
            vi.useFakeTimers();

            try {
                const settings = new Subject<Record<string, unknown>>();
                vi.mocked(docData).mockReturnValueOnce(of(complete)).mockReturnValueOnce(of({}))
                    .mockReturnValueOnce(of({})).mockReturnValueOnce(settings);
                mockVerification.verifyIfIncomplete.mockResolvedValue({ ...complete, email: 'restored@example.test' });
                const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(9_999);
                expect(mockVerification.verifyIfIncomplete).not.toHaveBeenCalled();
                expect(service.user()).toBeNull();
                await vi.advanceTimersByTimeAsync(1);
                expect(mockVerification.verifyIfIncomplete).toHaveBeenCalledExactlyOnceWith('u1', null);
                expect(service.user()?.email).toBe('restored@example.test');
                expect(service.profileReadState().status).toBe('ready');
                expect(report).toHaveBeenCalledWith('Account startup stage failed', expect.objectContaining({
                    contexts: { accountStartup: expect.objectContaining({ pendingProfileDocuments: ['settings'] }) },
                }));
                expect(report).toHaveBeenCalledWith('Account startup recovered', expect.any(Object));
                settings.next({});
                await vi.advanceTimersByTimeAsync(0);
                expect(service.user()?.email).toBe('live@example.test');
                expect(mockVerification.verifyIfIncomplete).toHaveBeenCalledOnce();
                expect(setDoc).not.toHaveBeenCalled();
                expect(updateDoc).not.toHaveBeenCalled();
                expect(mockAuth.signOut).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

        it('discards an older independent result when the listener recovers first', async () => {
            vi.useFakeTimers();

            try {
                const settings = new Subject<Record<string, unknown>>();
                vi.mocked(docData).mockReturnValueOnce(of(complete)).mockReturnValueOnce(of({}))
                    .mockReturnValueOnce(of({})).mockReturnValueOnce(settings);
                let restore!: (profile: AppUserInterface) => void;
                mockVerification.verifyIfIncomplete.mockReturnValue(new Promise(resolve => { restore = resolve; }));
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(10_000);
                expect(service.getStartupDiagnostics().activeStages).toContain('profile-verification');
                settings.next({});
                await vi.advanceTimersByTimeAsync(0);
                expect(service.user()?.email).toBe('live@example.test');
                restore({ ...complete, email: 'stale@example.test' });
                await vi.advanceTimersByTimeAsync(0);
                expect(service.user()?.email).toBe('live@example.test');
                expect(service.getStartupDiagnostics().activeStages).toEqual([]);
            } finally { vi.useRealTimers(); }
        });

        it('re-verifies a newer missing snapshot instead of reusing an older pending fallback', async () => {
            vi.useFakeTimers();

            try {
                TestBed.overrideProvider(UserProfileVerificationService, { useClass: UserProfileVerificationService });
                verificationSDK.getFirestore.mockReturnValue({});
                verificationSDK.doc.mockImplementation((_db, path) => path);
                const oldReads: Array<(snapshot: { data: () => undefined }) => void> = [];
                verificationSDK.getDoc.mockReset().mockImplementation(() => new Promise(resolve => { oldReads.push(resolve); }));
                const snapshots = new Subject<undefined>();
                vi.mocked(docData).mockReturnValue(snapshots);
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(10_000);
                expect(verificationSDK.getDoc).toHaveBeenCalledTimes(4);
                verificationSDK.getDoc.mockImplementation(async path => ({ data: () => path === 'users/u1' ? complete : {} }));
                snapshots.next(undefined);
                await vi.advanceTimersByTimeAsync(0);
                expect(verificationSDK.getDoc).toHaveBeenCalledTimes(8);
                expect(service.user()?.onboardingCompleted).toBe(true);

                for (const resolve of oldReads) resolve({ data: () => undefined });
                await vi.advanceTimersByTimeAsync(0);
                expect(service.profileReadState()).toEqual({ status: 'ready', uid: 'u1', profileExists: true });
                expect(service.user()?.onboardingCompleted).toBe(true);
                expect(setDoc).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

        it.each(['switch', 'sign out', 'destroy'])('ignores a pending fallback after account %s', async change => {
            vi.useFakeTimers();

            try {
                const authChanges = new BehaviorSubject<any>(mockAuth.currentUser);
                const tokenChanges = new BehaviorSubject<any>(mockAuth.currentUser);
                vi.mocked(authState).mockReturnValue(authChanges);
                vi.mocked(user).mockReturnValue(tokenChanges);
                vi.mocked(docData).mockReturnValueOnce(new Subject()).mockReturnValue(of(complete));
                let restore!: (profile: AppUserInterface) => void;
                mockVerification.verifyIfIncomplete.mockReturnValue(new Promise(resolve => { restore = resolve; }));
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(10_000);

                if (change === 'destroy') service.ngOnDestroy();
                else {
                    mockAuth.currentUser = change === 'switch' ? { ...mockAuth.currentUser, uid: 'u2' } : null;
                    authChanges.next(mockAuth.currentUser);
                    tokenChanges.next(mockAuth.currentUser);
                }

                await vi.advanceTimersByTimeAsync(0);
                restore({ ...complete, email: 'stale@example.test' });
                await vi.advanceTimersByTimeAsync(0);
                expect(service.user()?.uid ?? null).toBe(change === 'switch' ? 'u2' : null);
                expect(service.getStartupDiagnostics().lastFailedStage).toBeNull();
                expect(setDoc).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

        it('cancels the fallback deadline on destruction before adding any independent reads', async () => {
            vi.useFakeTimers();

            try {
                vi.mocked(docData).mockReturnValue(new Subject());
                const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(9_000);
                service.ngOnDestroy();
                await vi.advanceTimersByTimeAsync(20_000);
                expect(mockVerification.verifyIfIncomplete).not.toHaveBeenCalled();
                expect(report).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

        it('stops automatic retries when both readers stall and keeps the session available for Retry', async () => {
            vi.useFakeTimers();

            try {
                vi.mocked(docData).mockReturnValue(new Subject());
                mockVerification.verifyIfIncomplete.mockReturnValue(new Promise(() => {}));
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(20_000);
                expect(service.profileReadState()).toMatchObject({ status: 'error', code: 'account/profile-read-timeout' });
                await vi.advanceTimersByTimeAsync(60_000);
                expect(mockVerification.verifyIfIncomplete).toHaveBeenCalledOnce();
                expect(mockAuth.currentUser.getIdToken).toHaveBeenCalledOnce();
                expect(service.user()).toBeNull();
                expect(mockAuth.signOut).not.toHaveBeenCalled();
                expect(setDoc).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

        it('does not use the fallback to bypass an explicit listener permission error', async () => {
            vi.useFakeTimers();

            try {
                vi.mocked(docData).mockReturnValue(throwError(() => ({ code: 'permission-denied' })));
                service = TestBed.inject(AppUserService);
                await vi.runAllTimersAsync();
                expect(mockVerification.verifyIfIncomplete).not.toHaveBeenCalled();
                expect(service.user()).toBeNull();
                expect(service.profileReadState()).toMatchObject({ status: 'error', code: 'permission-denied' });
                expect(setDoc).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

        it('accepts a server-confirmed missing profile once without repeating independent reads', async () => {
            vi.useFakeTimers();

            try {
                TestBed.overrideProvider(UserProfileVerificationService, { useClass: UserProfileVerificationService });
                verificationSDK.getFirestore.mockReturnValue({});
                verificationSDK.doc.mockImplementation((_db, path) => path);
                verificationSDK.getDoc.mockReset().mockResolvedValue({ data: () => undefined });
                vi.mocked(docData).mockReturnValue(new Subject());
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(10_000);
                expect(verificationSDK.getDoc).toHaveBeenCalledTimes(4);
                expect(service.profileReadState()).toEqual({ status: 'ready', uid: 'u1', profileExists: false });
                expect(service.user()?.acceptedPrivacyPolicy).toBe(false);
                expect(service.user()?.acceptedDataPolicy).toBe(false);
                expect(setDoc).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

        it('identifies a stalled settings merge without reading the same documents again', async () => {
            vi.useFakeTimers();

            try {
                vi.mocked(docData).mockReturnValue(of(complete));
                vi.mocked(loadUserSettingsUtilities).mockReturnValue(new Promise(() => {}));
                const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(10_000);
                expect(report).toHaveBeenCalledWith('Account startup stage failed', expect.objectContaining({
                    tags: { startup_stage: 'profile-merge', startup_error_code: 'deadline-exceeded' },
                }));
                expect(mockVerification.verifyIfIncomplete).not.toHaveBeenCalled();
                expect(service.user()).toBeNull();
                expect(setDoc).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });
    });

    it('does not load chart/settings utilities for an anonymous account', () => {
        vi.mocked(authState).mockReturnValue(of(null));
        vi.mocked(user).mockReturnValue(of(null));
        service = TestBed.inject(AppUserService);
        expect(service.user()).toBeNull();
        expect(service.profileReadState()).toEqual({ status: 'signed-out' });
        expect(loadUserSettingsUtilities).not.toHaveBeenCalled();
    });

    it.each([['basic', 'free'], ['pro', 'pro']])(
        'preserves complimentary Pro until expiry and then resolves a %s claim to %s', async (claim, expiredRole) => {
            vi.useFakeTimers();

            try {
                const expiry = Date.now() + 1_000;
                mockAuth.currentUser.getIdTokenResult.mockResolvedValue({ claims: { stripeRole: claim } });
                vi.mocked(docData)
                    .mockReturnValueOnce(of({}))
                    .mockReturnValueOnce(of({}))
                    .mockReturnValueOnce(of({ complimentaryProUntil: expiry, basicRetirementCompleted: true }));

                service = TestBed.inject(AppUserService);
                await vi.advanceTimersByTimeAsync(999);
                expect(service.user()).toMatchObject({ stripeRole: 'pro', complimentaryProUntil: expiry });
                expect(service.hasProAccessSignal()).toBe(true);

                await vi.advanceTimersByTimeAsync(1);
                expect(service.stripeRoleSignal()).toBe(expiredRole);
                expect(service.hasProAccessSignal()).toBe(expiredRole === 'pro');
            } finally { vi.useRealTimers(); }
        }
    );

    it.each(['switch', 'sign out'])('never publishes a pending settings profile after %s', async change => {
        const authChanges = new BehaviorSubject<any>(mockAuth.currentUser);
        const tokenChanges = new BehaviorSubject<any>(mockAuth.currentUser);
        vi.mocked(authState).mockReturnValue(authChanges);
        vi.mocked(user).mockReturnValue(tokenChanges);
        let complete!: (utilities: typeof AppUserUtilities) => void;
        vi.mocked(loadUserSettingsUtilities).mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
        service = TestBed.inject(AppUserService);
        const seen: string[] = [];
        const subscription = service.user$.subscribe(value => { if (value) seen.push(value.uid); });
        await vi.waitFor(() => expect(loadUserSettingsUtilities).toHaveBeenCalledOnce());
        expect(service.isProfileReadBlocking()).toBe(true);
        expect(seen).toEqual([]);
        mockAuth.currentUser = change === 'switch' ? { ...mockAuth.currentUser, uid: 'u2' } : null;
        authChanges.next(mockAuth.currentUser);
        tokenChanges.next(mockAuth.currentUser);

        if (change === 'switch') await vi.waitFor(() => expect(service.user()?.uid).toBe('u2'));
        complete(AppUserUtilities);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(seen).not.toContain('u1');
        expect(service.user()?.uid ?? null).toBe(change === 'switch' ? 'u2' : null);
        expect(service.profileReadState().status).toBe(change === 'switch' ? 'ready' : 'signed-out');
        subscription.unsubscribe();
    });

    it('discards an older snapshot if settings loading finishes after a newer one', async () => {
        vi.mocked(authState).mockReturnValue(of(null));
        vi.mocked(user).mockReturnValue(of(null));
        service = TestBed.inject(AppUserService);
        const snapshots = new Subject<any>();
        vi.mocked(docData).mockReturnValueOnce(snapshots).mockReturnValue(of({}));
        let complete!: (utilities: typeof AppUserUtilities) => void;
        vi.mocked(loadUserSettingsUtilities).mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
        const seen: string[] = [];
        const subscription = service.getUserByID('u1').subscribe(value => { if (value?.email) seen.push(value.email); });
        snapshots.next({ email: 'old@example.test' });
        await vi.waitFor(() => expect(loadUserSettingsUtilities).toHaveBeenCalledOnce());
        snapshots.next({ email: 'new@example.test' });
        await vi.waitFor(() => expect(seen).toEqual(['new@example.test']));
        complete(AppUserUtilities);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(seen).toEqual(['new@example.test']);
        subscription.unsubscribe();
    });

    it('keeps access blocked while the browser retains a failed settings import', async () => {
        const error = Object.assign(new TypeError('Failed to fetch dynamically imported module'), { code: 'account/settings-load-failed' });
        vi.mocked(loadUserSettingsUtilities).mockRejectedValue(error);
        mockAuth.currentUser.getIdTokenResult.mockResolvedValue({ claims: { stripeRole: 'pro' } });
        service = TestBed.inject(AppUserService);
        await vi.waitFor(() => expect(service.profileReadState().status).toBe('error'));
        expect(service.user()).toBeNull();
        expect(service.hasProAccessSignal()).toBe(false);
        expect(service.hasIncompleteProfileReads('u1')).toBe(true);
        expect(service.profileReadState()).toMatchObject({ code: 'account/settings-load-failed' });
        expect(await service.retryProfileRead()).toBe(false);
        expect(service.user()).toBeNull();
        expect(service.hasProAccessSignal()).toBe(false);
    });

    it('feeds only resolved Auth state from the existing subscription, never user details', () => {
        const states = new BehaviorSubject(mockAuth.currentUser);
        vi.mocked(authState).mockReturnValue(states);
        service = TestBed.inject(AppUserService);
        states.next(null);
        expect(diagnostics.setAuthState.mock.calls).toEqual([['signed-in'], ['signed-out']]);
        expect(JSON.stringify(diagnostics.setAuthState.mock.calls)).not.toContain('u1');
    });

    it('does not let diagnostic Auth failures break the existing Auth observer', () => {
        diagnostics.setAuthState.mockImplementation(() => { throw new Error('telemetry failed'); });
        expect(() => TestBed.inject(AppUserService)).not.toThrow();
    });

    it.each([false, true])('preserves the profile outcome when starting diagnostics fails (blocked: %s)', async blocked => {
        diagnostics.beginOperation.mockImplementation(() => { throw new Error('telemetry failed'); });
        const failure = { code: 'appCheck/recaptcha-error' };

        if (blocked) mockAppCheck.getToken.mockRejectedValue(failure);
        service = TestBed.inject(AppUserService);
        await firstValueFrom(service.user$);
        expect(service.profileReadState().status).toBe(blocked ? 'error' : 'ready');
        expect(mockAppCheck.getToken.mock.calls).toEqual([[false]]);
        expect(diagnostics.reportOperationBlocked).not.toHaveBeenCalled();
        expect(diagnostics.reportOperationSucceeded).not.toHaveBeenCalled();
        expect(setDoc).not.toHaveBeenCalled();
    });

    it('establishes the Auth generation before an initial profile credential rejection', async () => {
        diagnostics.setAuthState.mockImplementation(() => { diagnostics.authRevision += 1; });
        const failure = { code: 'appCheck/recaptcha-error' };
        mockAppCheck.getToken.mockRejectedValue(failure);
        service = TestBed.inject(AppUserService);
        await firstValueFrom(service.user$);
        expect(diagnostics.authRevision).toBe(2);
        expect(diagnostics.reportOperationBlocked).toHaveBeenCalledExactlyOnceWith(failure, 'profile-load', { authRevision: 2, sequence: 1 });
        expect(mockAppCheck.getToken).toHaveBeenCalledTimes(1);
    });

    it('reports a blocked profile only after the existing App Check request fails, preserving the rejection state', async () => {
        const failure = { code: 'appCheck/recaptcha-error' };
        mockAppCheck.getToken.mockRejectedValue(failure);
        service = TestBed.inject(AppUserService);
        await firstValueFrom(service.user$);
        expect(diagnostics.reportOperationBlocked).toHaveBeenCalledExactlyOnceWith(failure, 'profile-load', { authRevision: 1, sequence: 1 });
        expect(mockAppCheck.getToken).toHaveBeenCalledTimes(1);
        expect(service.profileReadState().status).toBe('error');
        expect(setDoc).not.toHaveBeenCalled();
    });

    it('keeps profile recovery working when blocked-outcome reporting throws', async () => {
        const failure = { code: 'appCheck/recaptcha-error' };
        mockAppCheck.getToken.mockRejectedValue(failure);
        diagnostics.reportOperationBlocked.mockImplementation(() => { throw new Error('telemetry failed'); });
        service = TestBed.inject(AppUserService);
        await firstValueFrom(service.user$);
        expect(service.profileReadState()).toMatchObject({ status: 'error', code: failure.code });
    });

    it('observes a completed profile recovery without changing credential request counts or writing data', async () => {
        mockAppCheck.getToken.mockRejectedValueOnce({ code: 'appCheck/recaptcha-error' });
        vi.mocked(docData).mockReturnValue(of({ uid: 'u1', acceptedPrivacyPolicy: true,
            acceptedDataPolicy: true, acceptedTos: true, onboardingCompleted: true }));
        service = TestBed.inject(AppUserService);
        const subscription = service.user$.subscribe();

        try {
            await vi.waitFor(() => expect(service.profileReadState().status).toBe('error'));
            diagnostics.reportOperationSucceeded.mockImplementation(() => { throw new Error('telemetry failed'); });
            const recovering = service.retryProfileRead();
            await vi.waitFor(() => { TestBed.flushEffects(); expect(service.profileReadState().status).toBe('ready'); });
            await expect(recovering).resolves.toBe(true);
            expect(diagnostics.reportOperationSucceeded).toHaveBeenCalledWith('profile-load', { authRevision: 1, sequence: 2 });
            expect(mockAppCheck.getToken.mock.calls).toEqual([[false], [true]]);
            expect(setDoc).not.toHaveBeenCalled();
        } finally { subscription.unsubscribe(); }
    });

    it('should classify terminal, timed-out, and repeatedly failing profile reads as actionable', () => {
        expect(isActionableProfileReadState({ status: 'error', uid: 'u1', code: 'permission-denied' })).toBe(true);
        expect(isActionableProfileReadState({
            status: 'recovering', uid: 'u1', attempt: 1, code: 'deadline-exceeded'
        })).toBe(true);
        expect(isActionableProfileReadState({
            status: 'recovering', uid: 'u1', attempt: 3, code: 'permission-denied'
        })).toBe(false);
        expect(isActionableProfileReadState({
            status: 'recovering', uid: 'u1', attempt: 4, code: 'permission-denied'
        })).toBe(true);
    });

    it('should surface impersonatedBy from auth claims on the merged user', async () => {
        mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
            claims: {
                impersonatedBy: 'admin-uid'
            }
        });

        service = TestBed.inject(AppUserService);
        const mergedUser = await firstValueFrom(service.user$.pipe(filter((user): user is AppUserInterface => !!user), take(1)));

        expect(mergedUser.impersonatedBy).toBe('admin-uid');
    });

    it('should clear stale impersonatedBy when the auth claim is absent', async () => {
        vi.mocked(docData).mockReturnValue(of({
            impersonatedBy: 'admin-uid'
        }));
        mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
            claims: {}
        });

        service = TestBed.inject(AppUserService);
        const mergedUser = await firstValueFrom(service.user$.pipe(filter((user): user is AppUserInterface => !!user), take(1)));

        expect(mergedUser.impersonatedBy).toBeUndefined();
    });

    it('should merge auth metadata dates onto existing database users', async () => {
        const creationTime = '2026-02-01T12:00:00.000Z';
        const lastSignInTime = '2026-03-01T13:30:00.000Z';

        mockAuth.currentUser.metadata = {
            creationTime,
            lastSignInTime
        };
        vi.mocked(docData)
            .mockReturnValueOnce(of({ acceptedPrivacyPolicy: true }))
            .mockReturnValueOnce(of({}))
            .mockReturnValueOnce(of({}))
            .mockReturnValueOnce(of({}));

        service = TestBed.inject(AppUserService);
        const mergedUser = await firstValueFrom(service.user$.pipe(filter((user): user is AppUserInterface => !!user), take(1)));

        expect(mergedUser.acceptedPrivacyPolicy).toBe(true);
        expect(mergedUser.creationDate).toEqual(new Date(creationTime));
        expect(mergedUser.lastSignInDate).toEqual(new Date(lastSignInTime));
    });

    it('should recover repeated permission-denied profile reads without emitting a synthetic user', async () => {
        const permissionDeniedError = Object.assign(new Error('Missing or insufficient permissions.'), {
            code: 'permission-denied'
        });

        let docDataCallCount = 0;

        vi.mocked(docData).mockImplementation(() => {
            docDataCallCount += 1;

            if (docDataCallCount === 1 || docDataCallCount === 5) {
                return throwError(() => permissionDeniedError);
            }

            if (docDataCallCount === 9) {
                return of({ uid: 'u1', email: 'authoritative@example.com' });
            }

            if (docDataCallCount === 10) {
                return of({
                    acceptedPrivacyPolicy: true,
                    acceptedDataPolicy: true,
                    acceptedTos: true,
                });
            }

            return of({});
        });

        vi.useFakeTimers();

        try {
            service = TestBed.inject(AppUserService);
            const emittedUsers: AppUserInterface[] = [];

            const recoveredUserPromise = firstValueFrom(service.user$.pipe(
                filter((profileUser): profileUser is AppUserInterface => !!profileUser),
                take(1)
            ));

            const subscription = service.user$.pipe(
                filter((profileUser): profileUser is AppUserInterface => !!profileUser)
            ).subscribe((profileUser) => emittedUsers.push(profileUser));

            await vi.runAllTimersAsync();
            const recoveredUser = await recoveredUserPromise;

            expect(mockAuth.currentUser.getIdToken).toHaveBeenCalledWith(true);
            expect(mockAppCheck.getToken).toHaveBeenCalledWith(true);
            expect(recoveredUser.email).toBe('authoritative@example.com');
            expect(recoveredUser.acceptedPrivacyPolicy).toBe(true);
            expect(recoveredUser.acceptedDataPolicy).toBe(true);
            expect(recoveredUser.acceptedTos).toBe(true);
            expect(emittedUsers).toEqual([recoveredUser]);
            expect(service.hasIncompleteProfileReads('u1')).toBe(false);
            expect(service.profileReadState()).toEqual({
                status: 'ready',
                uid: 'u1',
                profileExists: true,
            });
            expect(docData).toHaveBeenCalledWith(expect.anything(), { waitForServer: true });
            subscription.unsubscribe();
        } finally {
            vi.useRealTimers();
        }
    });

    it('should stop retrying and expose recovery after persistent permission-denied profile reads', async () => {
        const permissionDeniedError = Object.assign(new Error('Missing or insufficient permissions.'), {
            code: 'permission-denied'
        });

        const authStateSubject = new Subject<any>();
        vi.mocked(authState).mockReturnValue(authStateSubject);

        vi.useFakeTimers();

        try {
            service = TestBed.inject(AppUserService);

            const profileReadSpy = vi.spyOn(service, 'getUserByID').mockReturnValue(
                throwError(() => permissionDeniedError)
            );

            const emittedUsers: Array<AppUserInterface | null> = [];
            const subscription = service.user$.subscribe((profileUser) => emittedUsers.push(profileUser));
            const rolePromise = service.getSubscriptionRole();
            const proPromise = service.isPro();
            const paidAccessPromise = service.hasPaidAccess();
            const adminPromise = service.isAdmin();

            authStateSubject.next(mockAuth.currentUser);
            await vi.runAllTimersAsync();

            expect(profileReadSpy).toHaveBeenCalledTimes(5);
            expect(service.profileReadState()).toEqual({
                status: 'error',
                uid: 'u1',
                code: 'permission-denied',
            });
            expect(service.hasActionableProfileReadFailure()).toBe(true);
            expect(service.hasIncompleteProfileReads('u1')).toBe(true);
            expect(emittedUsers).toEqual([null]);
            await expect(rolePromise).resolves.toBeNull();
            await expect(proPromise).resolves.toBe(false);
            await expect(paidAccessPromise).resolves.toBe(false);
            await expect(adminPromise).resolves.toBe(false);
            subscription.unsubscribe();
        } finally {
            vi.useRealTimers();
        }
    });

    it('should reset profile retry backoff after each successful listener emission', async () => {
        const unavailableError = Object.assign(new Error('Service unavailable'), {
            code: 'unavailable'
        });

        let profileSubscriptionCount = 0;
        const authStateSubject = new Subject<any>();
        vi.mocked(authState).mockReturnValue(authStateSubject);

        vi.useFakeTimers();

        try {
            service = TestBed.inject(AppUserService);
            vi.spyOn(service, 'getUserByID').mockImplementation(() => new Observable<AppUserInterface | null>((subscriber) => {
                profileSubscriptionCount += 1;
                const version = profileSubscriptionCount;
                subscriber.next({ uid: 'u1', email: 'unchanged-profile@example.com' });

                if (version >= 3) {
                    return undefined;
                }

                const timeoutID = setTimeout(() => subscriber.error(unavailableError), 1);

                return () => clearTimeout(timeoutID);
            }));

            const recoveryAttempts: number[] = [];
            const emittedEmails: string[] = [];

            const stateSubscription = service.profileReadState$.subscribe((state) => {
                if (state.status === 'recovering') {
                    recoveryAttempts.push(state.attempt);
                }
            });

            const userSubscription = service.user$.pipe(
                filter((profileUser): profileUser is AppUserInterface => !!profileUser)
            ).subscribe((profileUser) => emittedEmails.push(profileUser.email || ''));

            authStateSubject.next(mockAuth.currentUser);
            await vi.runAllTimersAsync();

            expect(profileSubscriptionCount).toBe(3);
            expect(recoveryAttempts).toEqual([1, 1]);
            expect(emittedEmails).toEqual([
                'unchanged-profile@example.com',
                'unchanged-profile@example.com',
                'unchanged-profile@example.com',
            ]);
            stateSubscription.unsubscribe();
            userSubscription.unsubscribe();
        } finally {
            vi.useRealTimers();
        }
    });

    it('should keep the profile recovery gate closed until a transient claim read recovers', async () => {
        const authStateSubject = new Subject<any>();

        const claimReadError = Object.assign(new Error('Network unavailable'), {
            code: 'auth/network-request-failed'
        });

        vi.mocked(authState).mockReturnValue(authStateSubject);
        mockAuth.currentUser.getIdTokenResult
            .mockResolvedValueOnce({ claims: {} })
            .mockRejectedValueOnce(claimReadError)
            .mockResolvedValue({ claims: {} });

        vi.useFakeTimers();

        try {
            service = TestBed.inject(AppUserService);
            const emittedUsers: AppUserInterface[] = [];
            const emittedErrors: unknown[] = [];

            const subscription = service.user$.pipe(
                filter((profileUser): profileUser is AppUserInterface => !!profileUser)
            ).subscribe({
                next: (profileUser) => emittedUsers.push(profileUser),
                error: (error) => emittedErrors.push(error),
            });

            authStateSubject.next(mockAuth.currentUser);
            await vi.advanceTimersByTimeAsync(0);

            expect(emittedUsers).toEqual([]);
            expect(service.hasIncompleteProfileReads('u1')).toBe(true);
            expect(service.profileReadState()).toEqual(expect.objectContaining({
                status: 'recovering',
                uid: 'u1',
                code: 'auth/network-request-failed',
            }));

            await vi.advanceTimersByTimeAsync(750);

            expect(emittedUsers).toHaveLength(1);
            expect(emittedErrors).toEqual([]);
            expect(service.hasIncompleteProfileReads('u1')).toBe(false);
            expect(service.profileReadState()).toEqual({
                status: 'ready',
                uid: 'u1',
                profileExists: true,
            });
            subscription.unsubscribe();
        } finally {
            vi.useRealTimers();
        }
    });

    it('times out a stalled claim lookup, ignores its late result and recovers on retry', async () => {
        vi.useFakeTimers();
        let resolveOldClaims!: (value: { claims: object }) => void;
        mockAuth.currentUser.getIdTokenResult
            .mockResolvedValueOnce({ claims: {} }) // Logging context.
            .mockReturnValueOnce(new Promise(resolve => { resolveOldClaims = resolve; }))
            .mockResolvedValue({ claims: { stripeRole: 'basic' } });
        let subscription: ReturnType<typeof service.user$.subscribe> | undefined;

        try {
            service = TestBed.inject(AppUserService);
            const users: Array<AppUserInterface | null> = [];
            subscription = service.user$.subscribe(value => users.push(value));
            await vi.advanceTimersByTimeAsync(9_999);
            expect(users).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(service.profileReadState()).toMatchObject({
                status: 'recovering', uid: 'u1', code: 'deadline-exceeded', attempt: 1,
            });
            expect(service.hasIncompleteProfileReads('u1')).toBe(true);
            resolveOldClaims({ claims: { stripeRole: 'pro' } });
            await vi.advanceTimersByTimeAsync(0);
            expect(users).toEqual([]);
            await vi.advanceTimersByTimeAsync(750);
            expect(users).toHaveLength(1);
            expect(users[0]?.stripeRole).toBe('free');
            expect(service.profileReadState().status).toBe('ready');
            expect(service.hasIncompleteProfileReads('u1')).toBe(false);
            expect(mockAuth.signOut).not.toHaveBeenCalled();
            expect(setDoc).not.toHaveBeenCalled();
        } finally {
            subscription?.unsubscribe();
            vi.useRealTimers();
        }
    });

    it('exhausts stalled claim attempts and exposes recovery without signing out', async () => {
        vi.useFakeTimers();
        mockAuth.currentUser.getIdTokenResult
            .mockResolvedValueOnce({ claims: {} })
            .mockImplementation(() => new Promise(() => {}));
        let subscription: ReturnType<typeof service.user$.subscribe> | undefined;

        try {
            service = TestBed.inject(AppUserService);
            const errors = vi.spyOn(TestBed.inject(LoggerService), 'error').mockImplementation(() => {});
            const users: Array<AppUserInterface | null> = [];
            subscription = service.user$.subscribe(value => users.push(value));
            await vi.advanceTimersByTimeAsync(61_250);
            expect(users).toEqual([null]);
            expect(service.profileReadState()).toEqual({ status: 'error', uid: 'u1', code: 'deadline-exceeded' });
            expect(mockAuth.currentUser.getIdTokenResult).toHaveBeenCalledTimes(6);
            expect(errors).toHaveBeenCalledWith(
                '[AppUserService] User claim loading stopped after a non-recoverable error',
                { uid: 'u1', code: 'deadline-exceeded' },
                expect.objectContaining({ message: 'Timed out loading account token claims.' }),
            );
            expect(mockAuth.signOut).not.toHaveBeenCalled();
            expect(setDoc).not.toHaveBeenCalled();
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({ claims: {} });
            const retry = service.retryProfileRead();
            await vi.advanceTimersByTimeAsync(0);
            TestBed.flushEffects();
            await vi.advanceTimersByTimeAsync(0);
            await expect(retry).resolves.toBe(true);
            expect(service.profileReadState().status).toBe('ready');
        } finally {
            subscription?.unsubscribe();
            vi.useRealTimers();
        }
    });

    it('should contain a non-recoverable claim read error without poisoning the user stream', async () => {
        const authStateSubject = new Subject<any>();
        vi.mocked(authState).mockReturnValue(authStateSubject);
        mockAuth.currentUser.getIdTokenResult.mockRejectedValue(new Error('Malformed token result'));

        service = TestBed.inject(AppUserService);
        const emittedUsers: Array<AppUserInterface | null> = [];
        const emittedErrors: unknown[] = [];

        const subscription = service.user$.subscribe({
            next: (profileUser) => emittedUsers.push(profileUser),
            error: (error) => emittedErrors.push(error),
        });

        authStateSubject.next(mockAuth.currentUser);
        await vi.waitFor(() => expect(emittedUsers).toEqual([null]));

        expect(emittedErrors).toEqual([]);
        expect(emittedUsers).toEqual([null]);
        expect(service.hasIncompleteProfileReads('u1')).toBe(true);
        expect(service.profileReadState()).toEqual({
            status: 'error',
            uid: 'u1',
            code: null,
        });
        expect(() => service.user()).not.toThrow();
        expect(service.user()).toBeNull();
        subscription.unsubscribe();
    });

    it('should not republish a stale profile when auth refresh emits during profile recovery', async () => {
        const permissionDeniedError = Object.assign(new Error('Missing or insufficient permissions.'), {
            code: 'permission-denied'
        });

        const authStateSubject = new Subject<any>();
        const tokenUserSubject = new Subject<any>();
        let recoveredProfileSubscriber: any;
        let profileSubscriptionCount = 0;
        vi.mocked(authState).mockReturnValue(authStateSubject);
        vi.mocked(user).mockReturnValue(tokenUserSubject);
        mockAuth.currentUser.getIdToken.mockImplementation(async (forceRefresh?: boolean) => {
            if (forceRefresh) {
                tokenUserSubject.next(mockAuth.currentUser);
            }

            return 'test-token';
        });

        vi.useFakeTimers();

        try {
            service = TestBed.inject(AppUserService);
            vi.spyOn(service, 'getUserByID').mockImplementation(() => new Observable<AppUserInterface | null>((subscriber) => {
                profileSubscriptionCount += 1;

                if (profileSubscriptionCount === 1) {
                    subscriber.next({
                        uid: 'u1',
                        email: 'stale-profile@example.com',
                        acceptedPrivacyPolicy: true,
                    });
                    const timeoutID = setTimeout(() => subscriber.error(permissionDeniedError), 1);

                    return () => clearTimeout(timeoutID);
                }

                recoveredProfileSubscriber = subscriber;

                return undefined;
            }));
            const emittedEmails: string[] = [];

            const subscription = service.user$.pipe(
                filter((profileUser): profileUser is AppUserInterface => !!profileUser)
            ).subscribe((profileUser) => emittedEmails.push(profileUser.email || ''));

            authStateSubject.next(mockAuth.currentUser);
            tokenUserSubject.next(mockAuth.currentUser);
            await vi.advanceTimersByTimeAsync(0);

            expect(emittedEmails).toEqual(['stale-profile@example.com']);

            await vi.advanceTimersByTimeAsync(1);

            expect(emittedEmails).toEqual(['stale-profile@example.com']);
            expect(service.hasIncompleteProfileReads('u1')).toBe(true);
            expect(service.profileReadState()).toEqual(expect.objectContaining({
                status: 'recovering',
                uid: 'u1',
            }));

            await vi.advanceTimersByTimeAsync(750);
            expect(mockAuth.currentUser.getIdToken).toHaveBeenCalledWith(true);
            expect(emittedEmails).toEqual(['stale-profile@example.com']);
            recoveredProfileSubscriber.next({
                uid: 'u1',
                email: 'recovered-profile@example.com',
                acceptedPrivacyPolicy: true,
            });
            await vi.advanceTimersByTimeAsync(0);

            expect(emittedEmails).toEqual([
                'stale-profile@example.com',
                'recovered-profile@example.com',
            ]);
            expect(service.hasIncompleteProfileReads('u1')).toBe(false);
            expect(service.profileReadState()).toEqual({
                status: 'ready',
                uid: 'u1',
                profileExists: true,
            });
            subscription.unsubscribe();
        } finally {
            vi.useRealTimers();
        }
    });

    it('should recover from sub-document read failures without leaving incomplete flag set', async () => {
        const unavailableError = Object.assign(new Error('Service unavailable'), {
            code: 'unavailable'
        });

        vi.mocked(authState).mockReturnValue(of(null));
        vi.mocked(user).mockReturnValue(of(null));
        vi.mocked(docData)
            .mockReturnValueOnce(of({ uid: 'u1' }))
            .mockReturnValueOnce(throwError(() => unavailableError))
            .mockReturnValueOnce(of({}))
            .mockReturnValueOnce(throwError(() => unavailableError));

        service = TestBed.inject(AppUserService);
        const loadedUser = await firstValueFrom(service.getUserByID('u1').pipe(take(1)));

        expect(loadedUser?.uid).toBe('u1');
        expect(service.hasIncompleteProfileReads('u1')).toBe(false);
    });

    it('should not let a non-authoritative profile lookup clear the current-user recovery gate', async () => {
        vi.mocked(authState).mockReturnValue(of(null));
        vi.mocked(user).mockReturnValue(of(null));
        vi.mocked(docData).mockReturnValue(of({ uid: 'u1' }));

        service = TestBed.inject(AppUserService);
        service['markIncompleteProfileRead']('u1');

        await firstValueFrom(service.getUserByID('u1').pipe(take(1)));

        expect(service.hasIncompleteProfileReads('u1')).toBe(true);
    });

    it('should retry a transient legal-document failure without treating consent as missing', async () => {
        const unavailableError = Object.assign(new Error('Service unavailable'), {
            code: 'unavailable'
        });

        let docDataCallCount = 0;

        vi.mocked(docData).mockImplementation(() => {
            docDataCallCount += 1;

            if (docDataCallCount === 1 || docDataCallCount === 5) {
                return of({ uid: 'u1', email: 'transient-recovered@example.com' });
            }

            if (docDataCallCount === 2) {
                return throwError(() => unavailableError);
            }

            if (docDataCallCount === 6) {
                return of({
                    acceptedPrivacyPolicy: true,
                    acceptedDataPolicy: true,
                    acceptedTos: true,
                });
            }

            return of({});
        });

        vi.useFakeTimers();

        try {
            service = TestBed.inject(AppUserService);

            const mergedUserPromise = firstValueFrom(service.user$.pipe(
                filter((profileUser): profileUser is AppUserInterface => !!profileUser),
                take(1)
            ));

            await vi.runAllTimersAsync();
            const mergedUser = await mergedUserPromise;

            expect(mergedUser.email).toBe('transient-recovered@example.com');
            expect(mergedUser.acceptedPrivacyPolicy).toBe(true);
            expect(mergedUser.acceptedDataPolicy).toBe(true);
            expect(mergedUser.acceptedTos).toBe(true);
            expect(mockAuth.currentUser.getIdToken).not.toHaveBeenCalledWith(true);
            expect(service.hasIncompleteProfileReads('u1')).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('should refresh the auth token and retry when a legal sub-document read is permission-denied during current-user loading', async () => {
        const permissionDeniedError = Object.assign(new Error('Missing or insufficient permissions.'), {
            code: 'permission-denied'
        });

        const logger = TestBed.inject(LoggerService);
        const loggerErrorSpy = vi.spyOn(logger, 'error');
        let docDataCallCount = 0;

        vi.mocked(docData).mockImplementation(() => {
            docDataCallCount += 1;

            if (docDataCallCount === 1 || docDataCallCount === 5) {
                return of({ uid: 'u1', acceptedPrivacyPolicy: false });
            }

            if (docDataCallCount === 2) {
                return throwError(() => permissionDeniedError);
            }

            if (docDataCallCount === 6) {
                return of({
                    acceptedPrivacyPolicy: true,
                    acceptedDataPolicy: true,
                    acceptedTos: true,
                });
            }

            return of({});
        });

        service = TestBed.inject(AppUserService);
        const mergedUser = await firstValueFrom(service.user$.pipe(filter((user): user is AppUserInterface => !!user), take(1)));

        expect(mockAuth.currentUser.getIdToken).toHaveBeenCalledWith(false);
        expect(mockAuth.currentUser.getIdToken).toHaveBeenCalledWith(true);
        expect(mergedUser.acceptedPrivacyPolicy).toBe(true);
        expect(mergedUser.acceptedDataPolicy).toBe(true);
        expect(mergedUser.acceptedTos).toBe(true);
        expect(service.hasIncompleteProfileReads('u1')).toBe(false);
        expect(loggerErrorSpy).not.toHaveBeenCalledWith(
            '[AppUserService] Error fetching legal doc',
            expect.anything(),
            expect.anything()
        );
    });

    it('should remain in recovery instead of emitting a synthetic user while transient failures persist', async () => {
        const unavailableError = Object.assign(new Error('Service unavailable'), {
            code: 'unavailable'
        });

        let docDataCallCount = 0;

        vi.mocked(docData).mockImplementation(() => {
            docDataCallCount += 1;

            if ((docDataCallCount - 1) % 4 === 0) {
                return throwError(() => unavailableError);
            }

            return of({});
        });

        vi.useFakeTimers();

        try {
            service = TestBed.inject(AppUserService);
            const emittedUsers: AppUserInterface[] = [];

            const subscription = service.user$.pipe(
                filter((profileUser): profileUser is AppUserInterface => !!profileUser)
            ).subscribe((profileUser) => emittedUsers.push(profileUser));

            await vi.advanceTimersByTimeAsync(2400);

            expect(docDataCallCount).toBeGreaterThanOrEqual(12);
            expect(emittedUsers).toEqual([]);
            expect(service.hasIncompleteProfileReads('u1')).toBe(true);
            expect(service.profileReadState()).toEqual(expect.objectContaining({
                status: 'recovering',
                uid: 'u1',
                code: 'unavailable',
            }));
            subscription.unsubscribe();
        } finally {
            vi.useRealTimers();
        }
    });

    it('should create a synthetic onboarding user only after a confirmed missing profile', async () => {
        vi.mocked(docData)
            .mockReturnValueOnce(of(undefined))
            .mockReturnValueOnce(of(undefined))
            .mockReturnValueOnce(of(undefined))
            .mockReturnValueOnce(of(undefined));

        service = TestBed.inject(AppUserService);

        const mergedUser = await firstValueFrom(service.user$.pipe(
            filter((profileUser): profileUser is AppUserInterface => !!profileUser),
            take(1)
        ));

        expect(mergedUser.uid).toBe('u1');
        expect(mergedUser.email).toBe('test@example.com');
        expect(mergedUser.acceptedPrivacyPolicy).toBe(false);
        expect(mergedUser.acceptedDataPolicy).toBe(false);
        expect(mergedUser.settings.appSettings.unitSetupCompleted).toBe(false);
        expect(mergedUser.settings.dashboardSettings.today).toEqual({ version: 1, trainingState: true, readiness: true, recovery: false, suggestion: false, recordedActivities: false, metrics: ['load', 'sleep'] });
        expect(service.profileReadState()).toEqual({
            status: 'ready',
            uid: 'u1',
            profileExists: false,
        });
        expect(service.hasIncompleteProfileReads('u1')).toBe(false);
        expect(mockVerification.verifyIfIncomplete).toHaveBeenCalledWith('u1', null);
    });

    it('should recover incorrect missing snapshots before publishing any onboarding user', async () => {
        vi.mocked(docData).mockReturnValue(of(undefined));
        let confirm!: (profile: AppUserInterface) => void;
        mockVerification.verifyIfIncomplete.mockReturnValue(new Promise(resolve => { confirm = resolve; }));
        service = TestBed.inject(AppUserService);
        const emitted: AppUserInterface[] = [];
        const subscription = service.user$.pipe(filter((profile): profile is AppUserInterface => !!profile)).subscribe(profile => emitted.push(profile));
        await vi.waitFor(() => expect(mockVerification.verifyIfIncomplete).toHaveBeenCalledTimes(1));
        expect(service.hasIncompleteProfileReads('u1')).toBe(true);
        expect(emitted).toEqual([]);

        confirm({ uid: 'u1', acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true, onboardingCompleted: true } as AppUserInterface);
        await vi.waitFor(() => expect(service.profileReadState().status).toBe('ready'));
        expect(emitted).toHaveLength(1);
        expect(emitted[0].onboardingCompleted).toBe(true);
        expect(emitted[0].acceptedTos).toBe(true);
        expect(setDoc).not.toHaveBeenCalled();
        expect(updateDoc).not.toHaveBeenCalled();
        subscription.unsubscribe();
    });

    it('should never treat failed independent verification as a new account', async () => {
        vi.useFakeTimers();

        try {
            vi.mocked(docData).mockReturnValue(of(undefined));
            mockVerification.verifyIfIncomplete.mockRejectedValue(Object.assign(new Error('offline'), { code: 'unavailable' }));
            service = TestBed.inject(AppUserService);
            const emitted: AppUserInterface[] = [];
            const subscription = service.user$.pipe(filter((profile): profile is AppUserInterface => !!profile)).subscribe(profile => emitted.push(profile));
            await vi.runAllTimersAsync();
            expect(service.profileReadState()).toEqual({ status: 'error', uid: 'u1', code: 'unavailable' });
            expect(mockVerification.verifyIfIncomplete).toHaveBeenCalledTimes(5);
            expect(emitted).toEqual([]);
            expect(mockAuth.signOut).not.toHaveBeenCalled();
            subscription.unsubscribe();
        } finally {
            vi.useRealTimers();
        }
    });

    describe('Lite profile transport recovery', () => {
        const complete = { uid: 'u1', acceptedPrivacyPolicy: true, acceptedDataPolicy: true,
            acceptedTos: true, onboardingCompleted: true };

        beforeEach(() => {
            TestBed.overrideProvider(UserProfileVerificationService, { useClass: UserProfileVerificationService });
            verificationSDK.getFirestore.mockReturnValue({});
            verificationSDK.doc.mockImplementation((_db, path) => path);
            verificationSDK.getDoc.mockReset().mockImplementation(async path => ({ data: () => path === 'users/u1' ? complete : undefined }));
            vi.mocked(docData).mockReturnValue(of(undefined));
        });

        it.each(['undefined', 'Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'])(
            'recovers a Lite fetch rejection (%s) after the existing backoff without publishing missing account data', async message => {
            vi.useFakeTimers();

            try {
                verificationSDK.getDoc.mockRejectedValueOnce(new FirebaseError('unknown', `Request failed with error: ${message}`));
                service = TestBed.inject(AppUserService);
                const emitted: AppUserInterface[] = [];
                const subscription = service.user$.pipe(filter((profile): profile is AppUserInterface => !!profile)).subscribe(profile => emitted.push(profile));
                await vi.advanceTimersByTimeAsync(0);
                expect(service.profileReadState()).toMatchObject({ status: 'recovering', attempt: 1, code: 'unavailable' });
                expect(verificationSDK.getDoc).toHaveBeenCalledTimes(4);
                expect(emitted).toEqual([]);
                await vi.advanceTimersByTimeAsync(749);
                expect(verificationSDK.getDoc).toHaveBeenCalledTimes(4);
                await vi.advanceTimersByTimeAsync(1);
                expect(verificationSDK.getDoc).toHaveBeenCalledTimes(8);
                expect(service.profileReadState()).toEqual({ status: 'ready', uid: 'u1', profileExists: true });
                expect(emitted).toHaveLength(1);
                expect(emitted[0].onboardingCompleted).toBe(true);
                expect(setDoc).not.toHaveBeenCalled();
                expect(updateDoc).not.toHaveBeenCalled();
                expect(mockAuth.signOut).not.toHaveBeenCalled();
                subscription.unsubscribe();
            } finally { vi.useRealTimers(); }
        });

        it.each(['undefined', 'Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'])(
            'exhausts the existing four-retry budget for %s and leaves manual recovery available', async message => {
            vi.useFakeTimers();

            try {
                verificationSDK.getDoc.mockRejectedValue(new FirebaseError('unknown', `Request failed with error: ${message}`));
                service = TestBed.inject(AppUserService);
                await vi.runAllTimersAsync();
                expect(verificationSDK.getDoc).toHaveBeenCalledTimes(20);
                expect(service.profileReadState()).toEqual({ status: 'error', uid: 'u1', code: 'unavailable' });
                expect(service.user()).toBeNull();
                expect(setDoc).not.toHaveBeenCalled();
                expect(updateDoc).not.toHaveBeenCalled();
                expect(mockAuth.signOut).not.toHaveBeenCalled();
                verificationSDK.getDoc.mockImplementation(async path => ({ data: () => path === 'users/u1' ? complete : undefined }));
                const retry = service.retryProfileRead();
                await vi.advanceTimersByTimeAsync(0);
                expect(await retry).toBe(true);
                expect(verificationSDK.getDoc).toHaveBeenCalledTimes(24);
                expect(service.profileReadState()).toEqual({ status: 'ready', uid: 'u1', profileExists: true });
            } finally { vi.useRealTimers(); }
        });

        it('does not retry an unrelated unknown Lite failure', async () => {
            vi.useFakeTimers();

            try {
                verificationSDK.getDoc.mockRejectedValue(new FirebaseError('unknown', 'Unexpected server response'));
                service = TestBed.inject(AppUserService);
                await vi.runAllTimersAsync();
                expect(verificationSDK.getDoc).toHaveBeenCalledTimes(4);
                expect(service.profileReadState()).toEqual({ status: 'error', uid: 'u1', code: 'unknown' });
                expect(service.user()).toBeNull();
            } finally { vi.useRealTimers(); }
        });
    });

    it('should not repeat verification for identical incomplete listener snapshots', async () => {
        const snapshots = new BehaviorSubject(undefined);
        vi.mocked(docData).mockReturnValue(snapshots);
        mockVerification.verifyIfIncomplete.mockResolvedValue({ uid: 'u1', acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true });
        service = TestBed.inject(AppUserService);
        await vi.waitFor(() => expect(service.profileReadState().status).toBe('ready'));
        snapshots.next(undefined);
        snapshots.next(undefined);
        await Promise.resolve();
        expect(mockVerification.verifyIfIncomplete).toHaveBeenCalledTimes(1);
        expect(docData).toHaveBeenCalledTimes(4);
    });

    it('should retry App Check failures without starting Firestore reads or signing out', async () => {
        vi.useFakeTimers();

        try {
            mockAppCheck.getToken.mockRejectedValue(Object.assign(new Error('App Check rejected'), { code: 'appCheck/fetch-status-error' }));
            service = TestBed.inject(AppUserService);
            await vi.runAllTimersAsync();
            expect(mockAppCheck.getToken).toHaveBeenCalledTimes(5);
            expect(mockAppCheck.getToken).toHaveBeenCalledWith(true);
            expect(docData).not.toHaveBeenCalled();
            expect(service.profileReadState()).toEqual({ status: 'error', uid: 'u1', code: 'appCheck/fetch-status-error',
                appCheckFailure: appCheckFailureDetails({ code: 'appCheck/fetch-status-error' }) });
            expect(mockAuth.signOut).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['initial-throttle', 'throttled', 'recaptcha-error'])(
        'stops profile retries immediately for appCheck/%s and preserves the signed-in account', async code => {
            vi.useFakeTimers();

            try {
                const failure = Object.assign(new Error('verification failed'), {
                    code: `appCheck/${code}`, customData: { httpStatus: 403, time: '23h:59m:59s' },
                });

                mockAppCheck.getToken.mockRejectedValue(failure);
                const logger = TestBed.inject(LoggerService);
                const logError = vi.spyOn(logger, 'error');
                service = TestBed.inject(AppUserService);
                await vi.runAllTimersAsync();
                expect(mockAppCheck.getToken).toHaveBeenCalledTimes(1);
                expect(service.profileReadState()).toEqual({ status: 'error', uid: 'u1', code: `appCheck/${code}`,
                    appCheckFailure: appCheckFailureDetails(failure) });
                expect(docData).not.toHaveBeenCalled();
                expect(mockAuth.signOut).not.toHaveBeenCalled();
                expect(logError).not.toHaveBeenCalled();
            } finally { vi.useRealTimers(); }
        });

    it('does not force-refresh App Check after a direct 403 exchange rejection', async () => {
        mockAppCheck.getToken.mockRejectedValue({ code: 'appCheck/fetch-status-error', customData: { httpStatus: 403 } });
        service = TestBed.inject(AppUserService);
        await vi.waitFor(() => expect(service.profileReadState().status).toBe('error'));
        expect(mockAppCheck.getToken).toHaveBeenCalledTimes(1);
        expect(service.profileReadState()).toEqual({ status: 'error', uid: 'u1', code: 'appCheck/fetch-status-error',
            appCheckFailure: appCheckFailureDetails({ code: 'appCheck/fetch-status-error', customData: { httpStatus: 403 } }) });
    });

    it.each([429, 503])('waits through a temporary SDK cooldown before retrying HTTP %s', async httpStatus => {
        vi.useFakeTimers();

        try {
            const failure = { code: 'appCheck/initial-throttle', customData: { httpStatus, time: '00m:02s' } };
            mockAppCheck.getToken.mockRejectedValueOnce(failure);
            service = TestBed.inject(AppUserService);
            await vi.advanceTimersByTimeAsync(2999);
            expect(mockAppCheck.getToken).toHaveBeenCalledTimes(1);
            expect(service.profileReadState()).toEqual({ status: 'recovering', uid: 'u1', attempt: 1,
                code: failure.code, appCheckFailure: appCheckFailureDetails(failure) });
            expect(docData).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(mockAppCheck.getToken).toHaveBeenCalledTimes(2);
            expect(service.profileReadState().status).toBe('ready');
            expect(mockAuth.signOut).not.toHaveBeenCalled();
        } finally { vi.useRealTimers(); }
    });

    it('bounds repeated temporary SDK cooldowns with the existing retry budget', async () => {
        vi.useFakeTimers();

        try {
            const failure = { code: 'appCheck/throttled', customData: { httpStatus: 503, time: '00m:02s' } };
            mockAppCheck.getToken.mockRejectedValue(failure);
            service = TestBed.inject(AppUserService);
            await vi.runAllTimersAsync();
            expect(mockAppCheck.getToken).toHaveBeenCalledTimes(5);
            expect(service.profileReadState()).toEqual({ status: 'error', uid: 'u1', code: failure.code,
                appCheckFailure: appCheckFailureDetails(failure) });
            expect(docData).not.toHaveBeenCalled();
            expect(mockAuth.signOut).not.toHaveBeenCalled();
        } finally { vi.useRealTimers(); }
    });

    it('should restart a failed profile stream with refreshed credentials and coalesce manual retries', async () => {
        vi.mocked(docData).mockReturnValue(throwError(() => Object.assign(new Error('failed'), { code: 'internal' })));
        service = TestBed.inject(AppUserService);
        await vi.waitFor(() => expect(service.profileReadState().status).toBe('error'));
        TestBed.flushEffects();
        vi.mocked(docData).mockReturnValue(of({ acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true, onboardingCompleted: true }));

        const recovery = service.retryProfileRead();
        expect(service.retryProfileRead()).toBe(recovery);
        await vi.waitFor(() => expect(service.profileReadState().status).toBe('ready'));
        TestBed.flushEffects();
        expect(await recovery).toBe(true);
        expect(mockAppCheck.getToken).toHaveBeenCalledWith(true);
        expect(mockAuth.currentUser.getIdToken).toHaveBeenCalledWith(true);
        expect(mockAuth.signOut).not.toHaveBeenCalled();
        expect(mockVerification.verifyIfIncomplete).not.toHaveBeenCalled();
    });

    it('should finish a manual recovery as unsuccessful when the account signs out', async () => {
        const firebaseUser = mockAuth.currentUser;
        const authChanges = new BehaviorSubject(firebaseUser);
        vi.mocked(authState).mockReturnValue(authChanges);
        vi.mocked(docData).mockReturnValue(new Observable(() => undefined));
        service = TestBed.inject(AppUserService);
        const recovery = service.retryProfileRead();
        mockAuth.currentUser = null;
        authChanges.next(null);
        expect(await recovery).toBe(false);
        expect(service.profileReadState().status).toBe('signed-out');
    });

    it('should discard a stale claim merge while a newer profile verification is pending', async () => {
        const profiles = new Subject<AppUserInterface | null>();
        let resolveClaims!: (result: { claims: object }) => void;
        mockAuth.currentUser.getIdTokenResult
            .mockResolvedValueOnce({ claims: {} }) // Constructor logging context.
            .mockReturnValueOnce(new Promise(resolve => { resolveClaims = resolve; }));
        let confirm!: (profile: AppUserInterface) => void;
        mockVerification.verifyIfIncomplete.mockReturnValue(new Promise(resolve => { confirm = resolve; }));
        service = TestBed.inject(AppUserService);
        const read = vi.spyOn(service, 'getUserByID').mockReturnValue(profiles);
        const emitted: AppUserInterface[] = [];
        const subscription = service.user$.pipe(filter((profile): profile is AppUserInterface => !!profile)).subscribe(profile => emitted.push(profile));
        await vi.waitFor(() => expect(read).toHaveBeenCalled());
        const complete = { uid: 'u1', acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true, onboardingCompleted: true } as AppUserInterface;
        profiles.next(complete);
        profiles.next(null);
        resolveClaims({ claims: {} });
        await Promise.resolve();
        await Promise.resolve();
        expect(service.hasIncompleteProfileReads('u1')).toBe(true);
        expect(emitted).toEqual([]);
        confirm({ ...complete, onboardingCompleted: true });
        await vi.waitFor(() => expect(service.profileReadState().status).toBe('ready'));
        expect(emitted).toHaveLength(1);
        expect(emitted[0].onboardingCompleted).toBe(true);
        subscription.unsubscribe();
    });

    it.each(['before', 'after'])('should stop claim retries when the failure arrives %s a newer verification starts', async (failureTiming) => {
        vi.useFakeTimers();

        try {
            const profiles = new Subject<AppUserInterface | null>();
            let rejectClaims!: (error: Error) => void;
            mockAuth.currentUser.getIdTokenResult
                .mockResolvedValueOnce({ claims: {} }) // Constructor logging context.
                .mockReturnValueOnce(new Promise((_resolve, reject) => { rejectClaims = reject; }));
            let confirm!: (profile: AppUserInterface) => void;
            mockVerification.verifyIfIncomplete.mockReturnValue(new Promise(resolve => { confirm = resolve; }));
            service = TestBed.inject(AppUserService);
            vi.spyOn(service, 'getUserByID').mockReturnValue(profiles);
            await vi.advanceTimersByTimeAsync(0);
            const complete = { uid: 'u1', acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true, onboardingCompleted: true } as AppUserInterface;
            profiles.next(complete);
            const error = Object.assign(new Error('old token failure'), { code: 'auth/network-request-failed' });

            if (failureTiming === 'before') {
                rejectClaims(error);
                await vi.advanceTimersByTimeAsync(0);
            }

            profiles.next(null);

            if (failureTiming === 'after') {
                rejectClaims(error);
            }

            await vi.advanceTimersByTimeAsync(750);

            expect(service.profileReadState()).toEqual({ status: 'loading', uid: 'u1' });
            expect(mockAuth.currentUser.getIdTokenResult).toHaveBeenCalledTimes(2);
            confirm({ ...complete, onboardingCompleted: true });
            await vi.advanceTimersByTimeAsync(0);
            expect(service.profileReadState().status).toBe('ready');
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['complete snapshot', 'manual retry'])('should discard old missing verification across a %s', async (recoveryTrigger) => {
        const profiles = new Subject<AppUserInterface | null>();

        const complete = {
            uid: 'u1', acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true, onboardingCompleted: true,
        } as AppUserInterface;

        let resolveOld!: (snapshot: { data: () => undefined }) => void;
        verificationSDK.getDoc.mockReturnValue(new Promise(resolve => { resolveOld = resolve; }));
        verificationSDK.doc.mockImplementation((_firestore, path) => path);
        TestBed.overrideProvider(UserProfileVerificationService, { useFactory: () => new UserProfileVerificationService() });
        service = TestBed.inject(AppUserService);
        const read = vi.spyOn(service, 'getUserByID').mockReturnValue(profiles);
        const emitted: AppUserInterface[] = [];
        const subscription = service.user$.pipe(filter((profile): profile is AppUserInterface => !!profile)).subscribe(profile => emitted.push(profile));
        await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
        profiles.next(null);
        await vi.waitFor(() => expect(verificationSDK.getDoc).toHaveBeenCalledTimes(4));

        let recovery: Promise<boolean> | undefined;

        if (recoveryTrigger === 'complete snapshot') {
            profiles.next(complete);
            await vi.waitFor(() => expect(service.profileReadState().status).toBe('ready'));
        } else {
            recovery = service.retryProfileRead();
            await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
        }

        verificationSDK.getDoc.mockResolvedValue({ data: () => complete });
        profiles.next(null);
        resolveOld({ data: () => undefined });
        await vi.waitFor(() => expect(service.profileReadState().status).toBe('ready'));
        TestBed.flushEffects();

        if (recovery) {
            expect(await recovery).toBe(true);
        }

        expect(emitted.length).toBeGreaterThan(0);
        expect(emitted.every(profile => profile.onboardingCompleted === true)).toBe(true);
        expect(verificationSDK.getDoc).toHaveBeenCalledTimes(8);
        expect(setDoc).not.toHaveBeenCalled();
        expect(updateDoc).not.toHaveBeenCalled();
        expect(mockAuth.signOut).not.toHaveBeenCalled();
        subscription.unsubscribe();
    });

    it('should verify a free account with missing onboarding history before publishing it', async () => {
        const agreements = { acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true };
        vi.mocked(docData)
            .mockReturnValueOnce(of(undefined))
            .mockReturnValueOnce(of(agreements))
            .mockReturnValueOnce(of({ stripeRole: 'free' }))
            .mockReturnValueOnce(of({}));
        let resolveVerification!: (snapshot: { data: () => object }) => void;
        verificationSDK.getDoc.mockReturnValue(new Promise(resolve => { resolveVerification = resolve; }));
        TestBed.overrideProvider(UserProfileVerificationService, { useFactory: () => new UserProfileVerificationService() });
        service = TestBed.inject(AppUserService);
        const emitted: AppUserInterface[] = [];
        const subscription = service.user$.pipe(filter((profile): profile is AppUserInterface => !!profile)).subscribe(profile => emitted.push(profile));
        await vi.waitFor(() => expect(docData).toHaveBeenCalledTimes(4));
        expect(emitted).toEqual([]);
        expect(service.hasIncompleteProfileReads('u1')).toBe(true);
        await vi.waitFor(() => expect(verificationSDK.getDoc).toHaveBeenCalledTimes(4));
        resolveVerification({ data: () => ({ ...agreements, onboardingCompleted: true }) });
        await vi.waitFor(() => expect(service.profileReadState().status).toBe('ready'));
        expect(emitted).toHaveLength(1);
        expect(emitted[0].onboardingCompleted).toBe(true);
        expect(setDoc).not.toHaveBeenCalled();
        expect(updateDoc).not.toHaveBeenCalled();
        subscription.unsubscribe();
    });

    it('should preserve legal and system data when the legacy main profile document is missing', async () => {
        vi.mocked(docData)
            .mockReturnValueOnce(of(undefined))
            .mockReturnValueOnce(of({
                acceptedPrivacyPolicy: true,
                acceptedDataPolicy: true,
                acceptedTos: true,
            }))
            .mockReturnValueOnce(of({ stripeRole: 'basic' }))
            .mockReturnValueOnce(of({}));

        service = TestBed.inject(AppUserService);

        const mergedUser = await firstValueFrom(service.user$.pipe(
            filter((profileUser): profileUser is AppUserInterface => !!profileUser),
            take(1)
        ));

        expect(mergedUser).toEqual(expect.objectContaining({
            uid: 'u1',
            email: 'test@example.com',
            acceptedPrivacyPolicy: true,
            acceptedDataPolicy: true,
            acceptedTos: true,
            stripeRole: 'free',
        }));
        expect(service.profileReadState()).toEqual({
            status: 'ready',
            uid: 'u1',
            profileExists: true,
        });
        expect(service.hasIncompleteProfileReads('u1')).toBe(false);
    });

    it('should retain the requested uid when only profile sub-documents exist', async () => {
        vi.mocked(authState).mockReturnValue(of(null));
        vi.mocked(user).mockReturnValue(of(null));
        vi.mocked(docData)
            .mockReturnValueOnce(of(undefined))
            .mockReturnValueOnce(of({ acceptedPrivacyPolicy: true }))
            .mockReturnValueOnce(of({}))
            .mockReturnValueOnce(of({}));

        service = TestBed.inject(AppUserService);
        const profile = await firstValueFrom(service.getUserByID('partial-user').pipe(take(1)));

        expect(profile).toEqual(expect.objectContaining({
            uid: 'partial-user',
            acceptedPrivacyPolicy: true,
        }));
    });

    it('should log permission-denied diagnostics as error events for legal sub-document reads', async () => {
        const permissionDeniedError = Object.assign(new Error('Missing or insufficient permissions.'), {
            code: 'permission-denied'
        });

        const logger = TestBed.inject(LoggerService);
        const loggerErrorSpy = vi.spyOn(logger, 'error');
        const issuedAtTime = '2026-03-29T19:28:12.000Z';
        const authTime = '2026-03-29T19:28:11.000Z';
        const expirationTime = '2026-03-29T20:28:12.000Z';

        mockAuth.currentUser.uid = 'u1';
        mockAuth.currentUser.getIdTokenResult
            .mockResolvedValueOnce({
                claims: {}
            })
            .mockResolvedValueOnce({
                issuedAtTime,
                authTime,
                expirationTime,
                claims: {
                    admin: false,
                    stripeRole: 'pro'
                }
            });

        vi.mocked(docData)
            .mockReturnValueOnce(of({ uid: 'u1' }))
            .mockReturnValueOnce(throwError(() => permissionDeniedError))
            .mockReturnValueOnce(of({}))
            .mockReturnValueOnce(of({}));

        service = TestBed.inject(AppUserService);
        const loadedUser = await firstValueFrom(service.getUserByID('u1').pipe(take(1)));
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(loadedUser?.uid).toBe('u1');
        expect(loggerErrorSpy).toHaveBeenCalledWith(
            '[AppUserService] Error fetching legal doc',
            expect.objectContaining({
                userID: 'u1',
                path: 'users/u1/legal/agreements',
                code: 'permission-denied',
                authUID: 'u1',
                authUidMatchesRequestedUser: true
            }),
            expect.objectContaining({
                code: 'permission-denied'
            })
        );
        expect(loggerErrorSpy).toHaveBeenCalledWith(
            '[AppUserService] Permission-denied diagnostics snapshot',
            expect.objectContaining({
                userID: 'u1',
                path: 'users/u1/legal/agreements',
                authUID: 'u1',
                authUidMatchesRequestedUser: true,
                issuedAtTime,
                authTime,
                expirationTime,
                claimKeys: ['admin', 'stripeRole']
            }),
            expect.objectContaining({
                code: 'permission-denied'
            })
        );
    });

    it('should continue profile loading when legal/system/settings reads fail', async () => {
        const unavailableError = Object.assign(new Error('Service unavailable'), {
            code: 'unavailable'
        });

        vi.mocked(authState).mockReturnValue(of(null));
        vi.mocked(user).mockReturnValue(of(null));
        vi.mocked(docData)
            .mockReturnValueOnce(of({ uid: 'u1', acceptedPrivacyPolicy: true }))
            .mockReturnValueOnce(throwError(() => unavailableError))
            .mockReturnValueOnce(throwError(() => unavailableError))
            .mockReturnValueOnce(throwError(() => unavailableError));

        service = TestBed.inject(AppUserService);
        const loggerErrorSpy = vi.spyOn(service['logger'], 'error');
        const loadedUser = await firstValueFrom(service.getUserByID('u1').pipe(take(1)));

        expect(loadedUser?.uid).toBe('u1');
        expect(loadedUser?.acceptedPrivacyPolicy).toBe(true);
        expect(loadedUser?.settings).toBeTruthy();
        expect(loggerErrorSpy).toHaveBeenCalledTimes(3);
    });

    it('builds the shared Suunto connection view from tokens and service meta', async () => {
        service = TestBed.inject(AppUserService);
        const user = { uid: 'u1' } as any;

        vi.mocked(docData).mockReturnValue(of({
            connectionState: 'reconnect_required',
            lastDisconnectedAt: 123,
            lastAuthFailureMessage: 'invalid_grant',
            connectionAccounts: [{ providerUserId: 'suunto-user' }],
        }));

        const result = await firstValueFrom(service.watchSuuntoServiceConnectionView(user).pipe(take(1)));

        expect(result).toMatchObject({
            connected: true,
            reconnectRequired: true,
            failureMessage: 'invalid_grant',
            connectButtonLabel: 'Reconnect',
            reconnectPromptSource: 'suunto-reconnect-required:123',
        });
    });

    it('builds shared Suunto route catch-up prompt context from tokens and service meta', async () => {
        service = TestBed.inject(AppUserService);
        const testUser = { uid: 'u1' } as any;

        vi.mocked(docData).mockReturnValue(of({
            connectionAccounts: [
                { providerUserId: 'suunto-user-a', connectedAtMs: 1710000000000 },
                { providerUserId: 'suunto-user-b', connectedAtMs: 1710001000000 },
            ],
            routeImportStatesByProviderSourceKey: [
                {
                    sourceKey: 'suunto-user-a:1710000000000',
                    providerUserId: 'suunto-user-a',
                    didLastRouteImport: {
                        toDate: () => new Date('2026-06-11T08:30:00.000Z'),
                    },
                },
                {
                    sourceKey: 'suunto-user-b:1710001000000',
                    providerUserId: 'suunto-user-b',
                    didLastRouteImport: {
                        toDate: () => new Date('2026-06-12T09:45:00.000Z'),
                    },
                },
            ],
        }));

        const result = await firstValueFrom(service.watchSuuntoRouteCatchUpPromptContext(testUser).pipe(take(1)));

        expect(result.connectionView).toMatchObject({
            connected: true,
            reconnectRequired: false,
        });
        expect(result.connectedProviderUserIds).toEqual(['suunto-user-a', 'suunto-user-b']);
        expect(result.didLastRouteImport?.toISOString()).toBe('2026-06-12T09:45:00.000Z');
        expect(result.promptSource).toBe('suunto-route-catch-up:connected:suunto-user-a:1710000000000|suunto-user-b:1710001000000');
        expect(result.serviceMeta).toMatchObject({
            routeImportStatesByProviderSourceKey: expect.any(Array),
        });
    });

    it('keeps Suunto route catch-up incomplete for connected accounts when only legacy global route metadata exists', async () => {
        service = TestBed.inject(AppUserService);
        const testUser = { uid: 'u1' } as any;

        vi.mocked(docData).mockReturnValue(of({
            connectionAccounts: [
                { providerUserId: 'suunto-user-a', connectedAtMs: 1710000000000 },
                { providerUserId: 'suunto-user-b', connectedAtMs: 1710001000000 },
            ],
            didLastRouteImport: {
                toDate: () => new Date('2026-06-12T09:45:00.000Z'),
            },
        }));

        const result = await firstValueFrom(service.watchSuuntoRouteCatchUpPromptContext(testUser).pipe(take(1)));

        expect(result.didLastRouteImport).toBeNull();
        expect(result.connectedProviderUserIds).toEqual(['suunto-user-a', 'suunto-user-b']);
    });

    it('treats a same-account reconnect as incomplete until the new source key completes', async () => {
        service = TestBed.inject(AppUserService);
        const testUser = { uid: 'u1' } as any;

        vi.mocked(docData).mockReturnValue(of({
            connectionAccounts: [
                { providerUserId: 'suunto-user-a', connectedAtMs: 1711000000000 },
            ],
            didLastRouteImport: {
                toDate: () => new Date('2026-06-12T09:45:00.000Z'),
            },
            routeImportStatesByProviderSourceKey: [
                {
                    sourceKey: 'suunto-user-a:1710000000000',
                    providerUserId: 'suunto-user-a',
                    didLastRouteImport: {
                        toDate: () => new Date('2026-06-12T09:45:00.000Z'),
                    },
                },
            ],
        }));

        const result = await firstValueFrom(service.watchSuuntoRouteCatchUpPromptContext(testUser).pipe(take(1)));

        expect(result.didLastRouteImport).toBeNull();
        expect(result.promptSource).toBe('suunto-route-catch-up:connected:suunto-user-a:1711000000000');
        expect(result.connectedProviderUserIds).toEqual(['suunto-user-a']);
    });

    it('does not treat malformed Suunto tokens without a provider identity as connected', async () => {
        service = TestBed.inject(AppUserService);
        const testUser = { uid: 'u1' } as any;

        vi.mocked(docData).mockReturnValue(of({
            connectionAccounts: [],
            didLastRouteImport: {
                toDate: () => new Date('2026-06-12T09:45:00.000Z'),
            },
        }));

        const result = await firstValueFrom(service.watchSuuntoRouteCatchUpPromptContext(testUser).pipe(take(1)));

        expect(result.connectionView).toMatchObject({
            connected: false,
            reconnectRequired: false,
        });
        expect(result.connectedProviderUserIds).toEqual([]);
        expect(result.promptSource).toBeNull();
        expect(result.didLastRouteImport?.toISOString()).toBe('2026-06-12T09:45:00.000Z');
    });

    it('builds Garmin route send context with a permission prompt source when Course Import is missing', async () => {
        service = TestBed.inject(AppUserService);
        const testUser = { uid: 'u1' } as any;

        vi.mocked(docData).mockReturnValue(of({
            connectionAccounts: [{
                providerUserId: 'garmin-user-1',
                permissions: ['ACTIVITY_EXPORT'],
                permissionsUpdatedAtMs: 1710000000000,
                connectedAtMs: 1700000000000,
            }],
        }));

        const result = await firstValueFrom(service.watchGarminRouteSendContext(testUser).pipe(take(1)));

        expect(result).toMatchObject({
            connected: true,
            reconnectRequired: false,
            missingPermissions: ['COURSE_IMPORT'],
            providerUserId: 'garmin-user-1',
            permissionPromptSource: 'garmin-route-course-import:garmin-user-1:1710000000000:COURSE_IMPORT',
        });
        expect(result.providerStates).toEqual([{
            providerUserId: 'garmin-user-1',
            permissionsLoaded: true,
            missingPermissions: ['COURSE_IMPORT'],
        }]);
    });

    it('builds Garmin route permission prompt source for legacy tokens without stored permissions', async () => {
        service = TestBed.inject(AppUserService);
        const testUser = { uid: 'u1' } as any;

        vi.mocked(docData).mockReturnValue(of({
            connectionAccounts: [{
                providerUserId: 'garmin-user-1',
                connectedAtMs: 1700000000000,
            }],
        }));

        const result = await firstValueFrom(service.watchGarminRouteSendContext(testUser).pipe(take(1)));

        expect(result).toMatchObject({
            connected: true,
            reconnectRequired: false,
            missingPermissions: ['COURSE_IMPORT'],
            providerUserId: 'garmin-user-1',
            permissionPromptSource: 'garmin-route-course-import:garmin-user-1:1700000000000:COURSE_IMPORT',
        });
        expect(result.providerStates).toEqual([{
            providerUserId: 'garmin-user-1',
            permissionsLoaded: false,
            missingPermissions: ['COURSE_IMPORT'],
        }]);
    });

    it('treats pending Garmin disconnect as unavailable for route send context even when tokens exist', async () => {
        service = TestBed.inject(AppUserService);
        const testUser = { uid: 'u1' } as any;

        vi.mocked(docData).mockReturnValue(of({
            connectionAccounts: [{
                providerUserId: 'garmin-user-1',
                permissions: ['ACTIVITY_EXPORT'],
                permissionsUpdatedAtMs: 1710000000000,
                connectedAtMs: 1700000000000,
            }],
            connectionState: 'disconnect_pending',
        }));

        const result = await firstValueFrom(service.watchGarminRouteSendContext(testUser).pipe(take(1)));

        expect(result).toMatchObject({
            connected: false,
            reconnectRequired: false,
            missingPermissions: [],
            providerUserId: null,
            providerStates: [],
            permissionPromptSource: null,
        });
    });

    describe('createOrUpdateUser policy flow', () => {
        beforeEach(async () => {
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(
                filter((profileUser): profileUser is AppUserInterface => !!profileUser),
                take(1)
            ));
        });

        it('should reject when required legal policies are not accepted', async () => {
            const user = {
                uid: 'u1',
                acceptedPrivacyPolicy: false,
                acceptedDataPolicy: true,
            } as AppUserInterface;

            const updateUserSpy = vi.spyOn(service, 'updateUser');

            await expect(service.createOrUpdateUser(user)).rejects.toThrow('User has not accepted privacy or data policy');

            expect(updateUserSpy).not.toHaveBeenCalled();
            expect(setDoc).not.toHaveBeenCalled();
        });

        it('should reject onboarding profile writes while the authoritative profile is recovering', async () => {
            const user = {
                uid: 'u1',
                acceptedPrivacyPolicy: true,
                acceptedDataPolicy: true,
            } as AppUserInterface;

            service['markIncompleteProfileRead']('u1');

            await expect(service.createOrUpdateUser(user)).rejects.toThrow(
                'Cannot create or update user while the authoritative profile read is incomplete.'
            );

            expect(setDoc).not.toHaveBeenCalled();
        });

        it('should reject direct legal writes while the authoritative profile is recovering', async () => {
            const policies = {
                uid: 'u1',
                acceptedPrivacyPolicy: true,
                acceptedDataPolicy: true,
            };

            service['markIncompleteProfileRead']('u1');

            await expect(service.acceptPolicies(policies)).rejects.toThrow(
                'Cannot update legal consent while the authoritative profile read is incomplete.'
            );

            expect(setDoc).not.toHaveBeenCalled();
        });

        it('should write legal agreements before updating the main user profile', async () => {
            const user = {
                uid: 'u1',
                acceptedPrivacyPolicy: true,
                acceptedDataPolicy: true,
            } as AppUserInterface;

            const acceptPoliciesSpy = vi.spyOn(service, 'acceptPolicies');
            const updateUserSpy = vi.spyOn(service, 'updateUser').mockResolvedValue(undefined);

            await service.createOrUpdateUser(user);

            expect(acceptPoliciesSpy).toHaveBeenCalledWith(user);
            expect(updateUserSpy).toHaveBeenCalledWith(user);
            const acceptOrder = acceptPoliciesSpy.mock.invocationCallOrder[0];
            const updateOrder = updateUserSpy.mock.invocationCallOrder[0];
            expect(acceptOrder).toBeLessThan(updateOrder);
        });

        it('saves onboarding completion with the profile even when Sports Lib serialization omits it', async () => {
            const user: AppUserInterface = Object.assign(new User('u1'), {
                acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true,
            });

            expect(user.toJSON()).not.toHaveProperty('onboardingCompleted');
            await service.createOrUpdateUser(user, { completeOnboarding: true });
            const writes = vi.mocked(setDoc).mock.calls.map(call => call[1]);
            expect(writes).toHaveLength(2);
            expect(writes[0]).toMatchObject({ acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true });
            expect(writes[0]).not.toHaveProperty('onboardingCompleted');
            expect(writes[1]).toMatchObject({ uid: 'u1', onboardingCompleted: true });
            expect(writes[1]).not.toHaveProperty('acceptedTos');
        });

        it('requires Terms of Service before completing onboarding in the profile save', async () => {
            const user = { uid: 'u1', acceptedPrivacyPolicy: true, acceptedDataPolicy: true } as AppUserInterface;
            await expect(service.createOrUpdateUser(user, { completeOnboarding: true }))
                .rejects.toThrow('User has not accepted terms of service');
            expect(setDoc).not.toHaveBeenCalled();
        });

        it('does not complete onboarding in ordinary profile saves', async () => {
            await service.createOrUpdateUser({ uid: 'u1', acceptedPrivacyPolicy: true, acceptedDataPolicy: true } as AppUserInterface);
            expect(vi.mocked(setDoc).mock.calls.every(call => !('onboardingCompleted' in call[1]))).toBe(true);
        });

        it('never persists onboarding completion when the preceding legal write fails', async () => {
            vi.spyOn(service, 'acceptPolicies').mockRejectedValueOnce(new Error('offline'));
            await expect(service.createOrUpdateUser({ uid: 'u1', acceptedPrivacyPolicy: true,
                acceptedDataPolicy: true, acceptedTos: true } as AppUserInterface, { completeOnboarding: true }))
                .rejects.toThrow('offline');
            expect(setDoc).not.toHaveBeenCalled();
        });

        it('should preserve creationDate during create-or-update onboarding upserts', async () => {
            const user = {
                uid: 'u1',
                acceptedPrivacyPolicy: true,
                acceptedDataPolicy: true,
                displayName: 'New User',
                creationDate: new Date('2026-01-01T00:00:00.000Z'),
            } as AppUserInterface;

            await service.createOrUpdateUser(user);

            const mainUserDocWrite = (setDoc as any).mock.calls.find(([, payload]: [unknown, any]) => payload?.displayName === 'New User');
            expect(mainUserDocWrite).toBeDefined();
            expect(mainUserDocWrite[1].creationDate).toEqual(new Date('2026-01-01T00:00:00.000Z'));
        });

        it('acceptPolicies should persist required true policies and explicit optional consent choices', async () => {
            const policies = {
                uid: 'u1',
                acceptedPrivacyPolicy: true,
                acceptedDataPolicy: false,
                acceptedTrackingPolicy: false,
                acceptedMarketingPolicy: false,
                acceptedDiagnosticsPolicy: true,
                acceptedTos: false,
                displayName: 'Should be ignored',
            };

            await service.acceptPolicies(policies);

            expect(setDoc).toHaveBeenCalledTimes(1);
            expect(vi.mocked(setDoc).mock.calls[0][1]).toEqual({
                acceptedPrivacyPolicy: true,
                acceptedDiagnosticsPolicy: true,
                acceptedTrackingPolicy: false,
                acceptedMarketingPolicy: false,
            });
            expect(vi.mocked(setDoc).mock.calls[0][2]).toEqual({ merge: true });
        });

        it('should not call updateUser when legal agreement write fails', async () => {
            const user = {
                uid: 'u1',
                acceptedPrivacyPolicy: true,
                acceptedDataPolicy: true,
            } as AppUserInterface;

            const writeError = Object.assign(new Error('permission-denied'), {
                code: 'permission-denied'
            });

            const updateUserSpy = vi.spyOn(service, 'updateUser');

            try {
                vi.mocked(setDoc)
                    .mockRejectedValueOnce(writeError)
                    .mockRejectedValueOnce(writeError);

                await expect(service.createOrUpdateUser(user)).rejects.toThrow('permission-denied');

                expect(updateUserSpy).not.toHaveBeenCalled();
            } finally {
                vi.mocked(setDoc).mockResolvedValue(undefined);
            }
        });
    });

    describe('role checks', () => {



        it('normalizes a retired Basic claim to Starter', async () => {
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
                claims: { stripeRole: 'basic' }
            });
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const role = await service.getSubscriptionRole();
            expect(role).toBe('free');
        });

        it('denies paid access for a stale Basic profile', async () => {
            vi.mocked(docData).mockReturnValue(of({ stripeRole: 'basic' }));
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const hasAccess = await service.hasPaidAccess();
            expect(hasAccess).toBe(false);
        });

        it('isPro should return false for basic', async () => {
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
                claims: { stripeRole: 'basic' }
            });
            vi.mocked(docData).mockReturnValue(of({ stripeRole: 'basic' }));
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const isPro = await service.isPro();
            expect(isPro).toBe(false);
        });

        it('isPro should return true for free user in active grace period', async () => {
            // Mock docData to have active grace period
            const futureDate = new Date();
            futureDate.setDate(futureDate.getDate() + 1);
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
                claims: { stripeRole: 'free' }
            });
            vi.mocked(docData).mockReturnValue(of({
                stripeRole: 'free',
                gracePeriodUntil: { toMillis: () => futureDate.getTime() }
            }));
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const isPro = await service.isPro();
            expect(isPro).toBe(true);
        });

        it('should return pro role', async () => {
            vi.mocked(docData).mockReturnValue(of({ stripeRole: 'pro' }));
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
                claims: { stripeRole: 'pro' }
            });
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const role = await service.getSubscriptionRole();
            expect(role).toBe('pro');
        });

        it('hasPaidAccess should return true for pro', async () => {
            vi.mocked(docData).mockReturnValue(of({ stripeRole: 'pro' }));
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
                claims: { stripeRole: 'pro' }
            });
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const hasAccess = await service.hasPaidAccess();
            expect(hasAccess).toBe(true);
        });

        it('should return true for admin', async () => {
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
                claims: { admin: true }
            });
            vi.mocked(docData).mockReturnValue(of({}));
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const isAdmin = await service.isAdmin();
            expect(isAdmin).toBe(true);
        });

        it('signals treat a stale Basic claim as Starter', async () => {
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
                claims: { stripeRole: 'basic' }
            });
            vi.mocked(docData).mockReturnValue(of({ stripeRole: 'basic' }));
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            expect(await service.getSubscriptionRole()).toBe('free');

            expect(service.isProSignal()).toBe(false);
            expect(service.hasPaidAccessSignal()).toBe(false);
        });

        it('signals should reflect pro role', async () => {
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
                claims: { stripeRole: 'pro' }
            });
            vi.mocked(docData).mockReturnValue(of({ stripeRole: 'pro' }));
            service = TestBed.inject(AppUserService);
            // Wait for signal to update since mergeClaims is async
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const u = service.user();
            expect(u).not.toBeNull();
            expect(service.isProSignal()).toBe(true);

            expect(service.hasPaidAccessSignal()).toBe(true);
        });

        it('signals should reflect grace period as pro access', async () => {
            const futureDate = new Date();
            futureDate.setDate(futureDate.getDate() + 1);
            mockAuth.currentUser.getIdTokenResult.mockResolvedValue({
                claims: { stripeRole: 'free', gracePeriodUntil: futureDate.getTime() }
            });
            vi.mocked(docData).mockReturnValue(of({
                stripeRole: 'free',
                gracePeriodUntil: { toMillis: () => futureDate.getTime() }
            }));
            service = TestBed.inject(AppUserService);
            // Wait for signal to update
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const u = service.user();
            expect(u).not.toBeNull();
            expect(u.gracePeriodUntil).toBeDefined();
            expect(service.isProSignal()).toBe(true);
            expect(service.hasPaidAccessSignal()).toBe(true);
        });
    });

    describe('connection metadata', () => {
        const owner = { uid: 'u1' };
        const connected: ServiceConnectionMetaFields = { connectionState: 'connected', connectionAccounts: [{ providerUserId: 'private-account' }] };
        const watch = (provider = ServiceNames.GarminAPI) => service.getUserMetaForService(owner, provider, { waitForServer: true });
        let listener: Subject<ServiceConnectionMetaFields | undefined>;
        let report: ReturnType<typeof vi.fn>;
        let next: ReturnType<typeof vi.fn>;
        let error: ReturnType<typeof vi.fn>;

        beforeEach(async () => {
            vi.useFakeTimers();
            report = vi.fn();
            next = vi.fn();
            error = vi.fn();
            vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(report);
            service = TestBed.inject(AppUserService);
            await vi.advanceTimersByTimeAsync(0);
            listener = new Subject();
            vi.mocked(docData).mockClear().mockReturnValue(listener);
            verificationSDK.getFirestore.mockReturnValue('lite');
            verificationSDK.doc.mockImplementation((_db, ...path) => path.join('/'));
            verificationSDK.getDoc.mockReset().mockResolvedValue({ data: () => connected });
        });

        afterEach(() => {
            listener.complete();
            vi.useRealTimers();
        });

        it('keeps ordinary reads unchanged and trusts server-confirmed absence without a second read', async () => {
            const ordinary = service.getUserMetaForService(owner, ServiceNames.SuuntoApp).subscribe();
            expect(docData).toHaveBeenCalledWith(expect.anything());
            const sub = watch().subscribe({ next, error });
            expect(docData).toHaveBeenCalledWith(expect.anything(), { waitForServer: true, onSnapshotMetadata: expect.any(Function) });
            listener.next(undefined);
            await vi.advanceTimersByTimeAsync(30_000);
            expect(next).toHaveBeenCalledExactlyOnceWith(undefined);
            expect(verificationSDK.getDoc).not.toHaveBeenCalled();
            expect(report).not.toHaveBeenCalled();
            ordinary.unsubscribe();
            sub.unsubscribe();
        });

        it.each([true, false])('uses one independent read for a stalled listener and keeps updates, exists=%s', async exists => {
            const value = exists ? connected : undefined;
            verificationSDK.getDoc.mockResolvedValue({ data: () => value });
            const sub = watch(ServiceNames.SuuntoApp).subscribe({ next, error });
            vi.mocked(docData).mock.calls[0][1]?.onSnapshotMetadata?.({ fromCache: true, hasPendingWrites: false });
            await vi.advanceTimersByTimeAsync(9_999);
            expect(verificationSDK.getDoc).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(verificationSDK.doc).toHaveBeenCalledExactlyOnceWith('lite', 'users', owner.uid, 'meta', ServiceNames.SuuntoApp);
            expect(verificationSDK.getDoc).toHaveBeenCalledExactlyOnceWith('users/u1/meta/Suunto app');
            expect(next).toHaveBeenCalledExactlyOnceWith(value);
            expect(report).toHaveBeenCalledExactlyOnceWith('Service connection metadata confirmed', expect.objectContaining({
                level: 'info',
                fingerprint: ['connection-metadata', ServiceNames.SuuntoApp, 'initial', 'lite', 'confirmed', 'ok'],
                contexts: { connectionRead: { elapsedMs: 10_000, fallbackStarted: true, lastSnapshot: 'cache' } },
            }));
            expect(JSON.stringify(report.mock.calls)).not.toContain('private-account');
            await vi.advanceTimersByTimeAsync(30_000);
            listener.next({ connectionState: 'reconnect_required' });
            expect(next).toHaveBeenCalledTimes(2);
            expect(next).toHaveBeenLastCalledWith({ connectionState: 'reconnect_required' });
            expect(report).toHaveBeenCalledOnce();
            expect(docData).toHaveBeenCalledOnce();
            expect(error).not.toHaveBeenCalled();
            expect(mockFunctionsService.call).not.toHaveBeenCalled();
            sub.unsubscribe();
            expect(listener.observed).toBe(false);
        });

        it('shares pending Lite reads across views but releases them on teardown and completion', async () => {
            const pending = new Subject<{ data: () => ServiceConnectionMetaFields }>();
            verificationSDK.getDoc.mockReturnValueOnce(firstValueFrom(pending));
            const panel = watch().subscribe({ next, error });
            const tool = watch().subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(10_000);
            expect(verificationSDK.getDoc).toHaveBeenCalledOnce();
            panel.unsubscribe();
            pending.next({ data: () => connected });
            await vi.advanceTimersByTimeAsync(0);
            expect(next).toHaveBeenCalledExactlyOnceWith(connected);
            tool.unsubscribe();
            watch().subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(10_000);
            expect(verificationSDK.getDoc).toHaveBeenCalledTimes(2);
            expect(next).toHaveBeenCalledTimes(2);
        });

        it('keeps new listener updates scoped to the original session after a Lite recovery', async () => {
            watch().subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(10_000);
            mockAuth.currentUser = { ...mockAuth.currentUser, uid: 'another-owner' };
            listener.next(undefined);
            expect(next).toHaveBeenCalledExactlyOnceWith(connected);
            expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: 'cancelled' }));
            expect(report).toHaveBeenCalledOnce();
            expect(report).toHaveBeenCalledWith('Service connection metadata confirmed', expect.any(Object));
        });

        it.each(['resolve', 'reject'])('gives a live missing snapshot priority over a late Lite %s', async action => {
            const pending = new Subject<{ data: () => ServiceConnectionMetaFields }>();
            verificationSDK.getDoc.mockReturnValue(firstValueFrom(pending));
            watch().subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(10_000);
            expect(verificationSDK.getDoc).toHaveBeenCalledOnce();
            listener.next(undefined);

            if (action === 'resolve') pending.next({ data: () => connected });
            else pending.error(new Error('late error'));
            await vi.advanceTimersByTimeAsync(10_000);
            expect(next).toHaveBeenCalledExactlyOnceWith(undefined);
            expect(error).not.toHaveBeenCalled();
            expect(report).toHaveBeenCalledExactlyOnceWith('Service connection metadata confirmed', expect.objectContaining({
                tags: expect.objectContaining({ connection_source: 'listener' }),
            }));
        });

        it('does not send an explicit listener error to Lite or copy private error details into diagnostics', async () => {
            const failure = new FirebaseError('firestore/permission-denied', 'private-account');
            watch().subscribe({ next, error });
            listener.error(failure);
            await vi.advanceTimersByTimeAsync(20_000);
            expect(verificationSDK.getDoc).not.toHaveBeenCalled();
            expect(error).toHaveBeenCalledExactlyOnceWith(failure);
            expect(report).toHaveBeenCalledExactlyOnceWith('Service connection status unavailable', expect.objectContaining({
                level: 'error',
                fingerprint: ['connection-metadata', ServiceNames.GarminAPI, 'initial', 'listener', 'failed', 'permission-denied'],
            }));
            expect(JSON.stringify(report.mock.calls)).not.toContain('private-account');
        });

        it('identifies a live listener failure after successful confirmation without another read', async () => {
            watch().subscribe({ next, error });
            listener.next(connected);
            listener.error(new FirebaseError('unavailable', 'private-account'));
            await vi.advanceTimersByTimeAsync(15_000);
            expect(verificationSDK.getDoc).not.toHaveBeenCalled();
            expect(report).toHaveBeenCalledExactlyOnceWith('Service connection status unavailable', expect.objectContaining({
                tags: expect.objectContaining({ connection_stage: 'live', connection_source: 'listener', connection_code: 'unavailable' }),
            }));
        });

        it('distinguishes simultaneous provider timeouts and allows a fresh read on retry', async () => {
            verificationSDK.getDoc.mockReturnValue(new Promise(() => {}));
            const providers = Object.values(ServiceNames);

            for (const provider of providers) watch(provider).subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(14_999);
            expect(error).not.toHaveBeenCalled();
            expect(verificationSDK.getDoc).toHaveBeenCalledTimes(providers.length);
            await vi.advanceTimersByTimeAsync(1);
            expect(listener.observed).toBe(false);
            expect(error).toHaveBeenCalledTimes(providers.length);
            expect(report.mock.calls.map(([, context]) => context.fingerprint)).toEqual(providers.map(provider =>
                ['connection-metadata', provider, 'initial', 'lite', 'failed', 'deadline-exceeded']));
            verificationSDK.getDoc.mockResolvedValue({ data: () => connected });
            watch().subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(10_000);
            expect(next).toHaveBeenCalledExactlyOnceWith(connected);
        });

        it.each([
            [new FirebaseError('firestore/unavailable', 'private-account'), 'unavailable'],
            [new TypeError('private-module-url'), 'unknown'],
        ] as const)('keeps listening after a failed Lite read (%s) and accepts a result at 12 seconds', async (failure, code) => {
            const pending = new Subject<never>();
            verificationSDK.getDoc.mockReturnValueOnce(firstValueFrom(pending));
            watch().subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(10_100);
            pending.error(failure);
            await vi.advanceTimersByTimeAsync(1_900);
            expect(listener.observed).toBe(true);
            expect(report).not.toHaveBeenCalled();
            listener.next(connected);
            expect(next).toHaveBeenCalledExactlyOnceWith(connected);
            expect(report).toHaveBeenCalledExactlyOnceWith('Service connection metadata confirmed', expect.objectContaining({
                fingerprint: ['connection-metadata', ServiceNames.GarminAPI, 'initial', 'listener', 'confirmed', 'ok'],
                contexts: { connectionRead: expect.objectContaining({ elapsedMs: 12_000, fallbackErrorCode: code }) },
            }));
            expect(JSON.stringify(report.mock.calls)).not.toContain('private-');
            await vi.advanceTimersByTimeAsync(10_000);
            listener.next(undefined);
            expect(next).toHaveBeenLastCalledWith(undefined);
            expect(error).not.toHaveBeenCalled();
            expect(verificationSDK.getDoc).toHaveBeenCalledOnce();
        });

        it.each(['permission-denied', 'unauthenticated'])('stops immediately when Lite reports %s', async code => {
            const failure = new FirebaseError('firestore/' + code, 'private-account');
            verificationSDK.getDoc.mockRejectedValue(failure);
            watch().subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(10_000);
            expect(error).toHaveBeenCalledExactlyOnceWith(failure);
            expect(listener.observed).toBe(false);
            expect(report).toHaveBeenCalledExactlyOnceWith('Service connection status unavailable', expect.objectContaining({
                tags: expect.objectContaining({ connection_source: 'lite', connection_code: code }),
            }));
        });

        it('keeps the original deadline after a Lite failure and redacts errors even if reporting throws', async () => {
            const failure = new FirebaseError('private-code', 'private-account');
            verificationSDK.getDoc.mockRejectedValue(failure);
            report.mockImplementation(() => { throw new Error('telemetry failed'); });
            watch().subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(14_999);
            expect(error).not.toHaveBeenCalled();
            expect(report).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(listener.observed).toBe(false);
            expect(error).toHaveBeenCalledExactlyOnceWith(failure);
            expect(report).toHaveBeenCalledExactlyOnceWith('Service connection status unavailable', expect.objectContaining({
                tags: expect.objectContaining({ connection_code: 'unknown', connection_source: 'lite' }),
            }));
            expect(JSON.stringify(report.mock.calls)).not.toContain('private-');
        });

        it.each(['sign out', 'replace session', 'unsubscribe'])('discards pending verification on %s', async change => {
            const pending = new Subject<{ data: () => ServiceConnectionMetaFields }>();
            verificationSDK.getDoc.mockReturnValue(firstValueFrom(pending));
            const sub = watch().subscribe({ next, error });
            await vi.advanceTimersByTimeAsync(10_000);
            expect(verificationSDK.getDoc).toHaveBeenCalledOnce();

            if (change === 'unsubscribe') sub.unsubscribe();
            else mockAuth.currentUser = change === 'sign out' ? null : { ...mockAuth.currentUser };
            pending.next({ data: () => connected });
            await vi.advanceTimersByTimeAsync(15_000);
            expect(next).not.toHaveBeenCalled();
            expect(listener.observed).toBe(false);
            expect(report).not.toHaveBeenCalled();

            if (change === 'unsubscribe') expect(error).not.toHaveBeenCalled();
            else expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: 'cancelled' }));
        });
    });

    describe('service token routing', () => {
        beforeEach(() => {
            service = TestBed.inject(AppUserService);
        });

        it('supports server-confirmed service metadata without treating cached absence as disconnected', async () => {
            const metadata = { connectionAccounts: [{ providerUserId: 'garmin-account' }] };
            vi.mocked(docData).mockReturnValueOnce(of(metadata));
            expect(await firstValueFrom(service.getUserMetaForService({ uid: 'u1' },
                ServiceNames.GarminAPI, { waitForServer: true }))).toEqual(metadata);
            expect(docData).toHaveBeenCalledWith(expect.anything(), { waitForServer: true, onSnapshotMetadata: expect.any(Function) });
        });

        it('getServiceToken should read Suunto accounts from safe service metadata', async () => {
            const user = { uid: 'u1' } as any;
            const accounts = [{ providerUserId: 'suunto-user' }];
            vi.mocked(docData).mockReturnValueOnce(of({ connectionAccounts: accounts }));

            const result = await firstValueFrom(service.getServiceToken(user, ServiceNames.SuuntoApp));

            expect(doc).toHaveBeenCalledWith(expect.anything(), 'users', 'u1', 'meta', ServiceNames.SuuntoApp);
            expect(result).toEqual(accounts);
            expect(collectionData).not.toHaveBeenCalled();
        });

        it('getServiceToken should read COROS accounts from safe service metadata', async () => {
            const user = { uid: 'u2' } as any;
            const accounts = [{ providerUserId: 'coros-user' }];
            vi.mocked(docData).mockReturnValueOnce(of({ connectionAccounts: accounts }));

            const result = await firstValueFrom(service.getServiceToken(user, ServiceNames.COROSAPI));

            expect(doc).toHaveBeenCalledWith(expect.anything(), 'users', 'u2', 'meta', ServiceNames.COROSAPI);
            expect(result).toEqual(accounts);
            expect(collectionData).not.toHaveBeenCalled();
        });

        it('should fail closed when COROS metadata pins a token that is no longer present', () => {
            service = TestBed.inject(AppUserService);
            const hasConnectedToken = service['hasConnectedActivityServiceToken'].bind(service);

            expect(hasConnectedToken(
                ServiceNames.COROSAPI,
                [{ providerUserId: 'remaining-coros-account' }],
                { providerUserId: 'missing-pinned-account' },
            )).toBe(false);
            expect(hasConnectedToken(
                ServiceNames.COROSAPI,
                [{ providerUserId: 'active-coros-account' }],
                { providerUserId: 'active-coros-account' },
            )).toBe(true);
        });

        it('should recognize an unpinned legacy COROS token until the backend pins it', () => {
            service = TestBed.inject(AppUserService);
            const hasConnectedToken = service['hasConnectedActivityServiceToken'].bind(service);

            expect(hasConnectedToken(
                ServiceNames.COROSAPI,
                [{ providerUserId: 'legacy-coros-account' }],
                {},
            )).toBe(true);
            expect(hasConnectedToken(ServiceNames.COROSAPI, [{ accessToken: 'malformed' }], {})).toBe(false);
        });

        it('getServiceToken should read Garmin accounts from safe service metadata', async () => {
            const user = { uid: 'u3' } as any;
            const accounts = [{ providerUserId: 'garmin-user', permissions: [] }];
            vi.mocked(docData).mockReturnValueOnce(of({ connectionAccounts: accounts }));

            const result = await firstValueFrom(service.getServiceToken(user, ServiceNames.GarminAPI));

            expect(doc).toHaveBeenCalledWith(expect.anything(), 'users', 'u3', 'meta', ServiceNames.GarminAPI);
            expect(result).toEqual(accounts);
            expect(collectionData).not.toHaveBeenCalled();
        });

        it.each([
            ServiceNames.SuuntoApp,
            ServiceNames.COROSAPI,
            ServiceNames.GarminAPI,
        ])('getServiceToken should fail closed without a %s projection', async (serviceName) => {
            const user = { uid: 'missing-projection-user' } as any;
            vi.mocked(docData).mockReturnValueOnce(of({ connectionState: 'connected' }));

            const result = await firstValueFrom(service.getServiceToken(user, serviceName));

            expect(result).toEqual([]);
            expect(collectionData).not.toHaveBeenCalled();
        });

        it('getServiceToken should treat an explicit empty projection as authoritative', async () => {
            const user = { uid: 'projected-user' } as any;
            vi.mocked(docData).mockReturnValueOnce(of({ connectionAccounts: [] }));

            const result = await firstValueFrom(service.getServiceToken(user, ServiceNames.GarminAPI));

            expect(result).toEqual([]);
            expect(collectionData).not.toHaveBeenCalled();
        });

        it('getServiceToken should derive Wahoo connection state from safe user metadata', async () => {
            const user = { uid: 'u-wahoo' } as any;
            vi.mocked(docData).mockReturnValueOnce(of({ connectionState: 'connected' }));

            const result = await firstValueFrom(service.getServiceToken(user, ServiceNames.WahooAPI));

            expect(doc).toHaveBeenCalledWith(expect.anything(), 'users', 'u-wahoo', 'meta', ServiceNames.WahooAPI);
            expect(result).toEqual([{}]);
            expect(collectionData).not.toHaveBeenCalled();
        });

        it('getServiceToken should throw for unsupported service names', () => {
            const user = { uid: 'u4' } as any;

            expect(() => service.getServiceToken(user, 'Unsupported service' as any)).toThrow(
                'Not implemented for service Unsupported service'
            );
        });

        it('getServiceToken should recover with empty array when Suunto projection read fails', async () => {
            const user = { uid: 'u5' } as any;
            vi.mocked(docData).mockReturnValueOnce(throwError(() => new Error('Suunto read failed')));

            const result = await firstValueFrom(service.getServiceToken(user, ServiceNames.SuuntoApp));

            expect(result).toEqual([]);
        });

        it('getServiceToken should recover with empty array when Garmin projection read fails', async () => {
            const user = { uid: 'u6' } as any;
            vi.mocked(docData).mockReturnValueOnce(throwError(() => new Error('Garmin read failed')));

            const result = await firstValueFrom(service.getServiceToken(user, ServiceNames.GarminAPI));

            expect(result).toEqual([]);
        });

        it('watchHasAnyActivityServiceConnection should emit false without a user', async () => {
            const result = await firstValueFrom(service.watchHasAnyActivityServiceConnection(null));

            expect(result).toBe(false);
            expect(collectionData).not.toHaveBeenCalled();
        });

        it('watchActivityServiceConnectionState should emit per-service connection state', async () => {
            const user = { uid: 'u10' } as any;
            vi.spyOn(service, 'getServiceToken').mockImplementation((_user, serviceName) => of(
                serviceName === ServiceNames.GarminAPI
                    ? [{ providerUserId: 'garmin-user' }]
                    : serviceName === ServiceNames.SuuntoApp
                        ? [{ providerUserId: 'suunto-user' }]
                        : []
            ));
            vi.spyOn(service, 'getUserMetaForService').mockReturnValue(of(undefined));

            const result = await firstValueFrom(service.watchActivityServiceConnectionState(user));

            expect(result).toEqual({
                [ServiceNames.GarminAPI]: true,
                [ServiceNames.SuuntoApp]: true,
                [ServiceNames.COROSAPI]: false,
                [ServiceNames.WahooAPI]: false,
            });
        });

        it('watchActivityServiceConnectionState should ignore malformed Suunto tokens without provider identity', async () => {
            const user = { uid: 'u10b' } as any;
            vi.spyOn(service, 'getServiceToken').mockImplementation((_user, serviceName) => of(
                serviceName === ServiceNames.SuuntoApp ? [{}] : []
            ));
            vi.spyOn(service, 'getUserMetaForService').mockReturnValue(of(undefined));

            const result = await firstValueFrom(service.watchActivityServiceConnectionState(user));

            expect(result).toEqual({
                [ServiceNames.GarminAPI]: false,
                [ServiceNames.SuuntoApp]: false,
                [ServiceNames.COROSAPI]: false,
                [ServiceNames.WahooAPI]: false,
            });
        });

        it('watchActivityServiceConnectionState should not expose reconnect-required COROS tokens as usable', async () => {
            const user = { uid: 'u10c' } as any;
            service = TestBed.inject(AppUserService);
            vi.spyOn(service, 'getServiceToken').mockImplementation((_user, serviceName) => of(
                serviceName === ServiceNames.COROSAPI
                    ? [{ accessToken: 'coros-token', openId: 'coros-user' }]
                    : []
            ) as any);
            vi.spyOn(service, 'getUserMetaForService').mockImplementation((_user, serviceName) => of(
                serviceName === ServiceNames.COROSAPI
                    ? { connectionState: 'reconnect_required' }
                    : undefined
            ) as any);

            const result = await firstValueFrom(service.watchActivityServiceConnectionState(user));

            expect(result).toEqual({
                [ServiceNames.GarminAPI]: false,
                [ServiceNames.SuuntoApp]: false,
                [ServiceNames.COROSAPI]: false,
                [ServiceNames.WahooAPI]: false,
            });
        });

        it.each(['connected', 'reconnect_required', 'disconnect_pending'] as const)(
            'watchActivityServiceConnectionState exposes Wahoo only when its state is connected (%s)', async connectionState => {
                const user = new User('wahoo-route-user');
                vi.spyOn(service, 'getServiceToken').mockImplementation((_user, serviceName) => of(
                    serviceName === ServiceNames.WahooAPI ? [{ providerUserId: 'wahoo-user' }] : [],
                ));
                vi.spyOn(service, 'getUserMetaForService').mockImplementation((_user, serviceName) => of(
                    serviceName === ServiceNames.WahooAPI ? { connectionState } : undefined,
                ));

                const result = await firstValueFrom(service.watchActivityServiceConnectionState(user));
                expect(result[ServiceNames.WahooAPI]).toBe(connectionState === 'connected');
            },
        );

        it('watchHasAnyActivityServiceConnection should emit false when activity service token streams are empty', async () => {
            const user = { uid: 'u7' } as any;

            const result = await firstValueFrom(service.watchHasAnyActivityServiceConnection(user));

            expect(result).toBe(false);
        });

        it('watchHasAnyActivityServiceConnection should emit true when any activity service has a token', async () => {
            const user = { uid: 'u8' } as any;
            vi.spyOn(service, 'getServiceToken').mockImplementation((_user, serviceName) => of(
                serviceName === ServiceNames.SuuntoApp ? [{ providerUserId: 'suunto-user' }] : []
            ));
            vi.spyOn(service, 'getUserMetaForService').mockReturnValue(of(undefined));

            const result = await firstValueFrom(service.watchHasAnyActivityServiceConnection(user));

            expect(result).toBe(true);
        });

        it('watchHasAnyActivityServiceConnection should stay false when the only Suunto token is malformed', async () => {
            const user = { uid: 'u8b' } as any;
            vi.spyOn(service, 'getServiceToken').mockImplementation((_user, serviceName) => of(
                serviceName === ServiceNames.SuuntoApp ? [{}] : []
            ));
            vi.spyOn(service, 'getUserMetaForService').mockReturnValue(of(undefined));

            const result = await firstValueFrom(service.watchHasAnyActivityServiceConnection(user));

            expect(result).toBe(false);
        });

        it('watchHasAnyActivityServiceConnection should fail closed when projection reads fail', async () => {
            const user = { uid: 'u9' } as any;
            vi.spyOn(service, 'getServiceToken').mockReturnValue(
                throwError(() => new Error('Projection read failed')),
            );
            vi.spyOn(service, 'getUserMetaForService').mockReturnValue(of(undefined));

            const result = await firstValueFrom(service.watchHasAnyActivityServiceConnection(user));

            expect(result).toBe(false);
        });

        it('updateActivitySyncRouteSettings should write only route settings and preserve local settings', async () => {
            const user = {
                uid: 'u11',
                settings: {
                    appSettings: { theme: 'dark' },
                    dashboardSettings: { tiles: [{ name: 'Existing' }] },
                    serviceSyncSettings: {
                        activitySyncRoutes: {
                            [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: true },
                        },
                    },
                },
            } as any;

            await service.updateActivitySyncRouteSettings(user, {
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: true,
            });

            expect(setDoc).toHaveBeenCalledWith(expect.anything(), {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: {
                            enabled: true,
                        },
                    },
                },
            }, { merge: true });
            expect(user.settings.appSettings.theme).toBe('dark');
            expect(user.settings.dashboardSettings.tiles).toEqual([{ name: 'Existing' }]);
            expect(user.settings.serviceSyncSettings.activitySyncRoutes).toEqual({
                [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: true },
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
            });
        });

        it('updateActivitySyncRouteSettings should fail without local mutation when profile reads are incomplete', async () => {
            const user = {
                uid: 'u12',
                settings: {
                    appSettings: { theme: 'dark' },
                    serviceSyncSettings: {
                        activitySyncRoutes: {
                            [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: false },
                        },
                    },
                },
            } as any;

            service['usersWithIncompleteProfileReads'].add('u12');

            await expect(service.updateActivitySyncRouteSettings(user, {
                [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: true,
            })).rejects.toThrow('Cannot update activity sync route settings until user settings finish loading.');

            expect(setDoc).not.toHaveBeenCalled();
            expect(user.settings.serviceSyncSettings.activitySyncRoutes).toEqual({
                [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: false },
            });
        });

        it('updateRouteDeliverySyncRouteSettings should write only route delivery settings and preserve local settings', async () => {
            const user = {
                uid: 'u13',
                settings: {
                    appSettings: { theme: 'dark' },
                    serviceSyncSettings: {
                        activitySyncRoutes: {
                            [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
                        },
                    },
                },
            } as any;

            await service.updateRouteDeliverySyncRouteSettings(user, {
                [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: true,
            });

            expect(setDoc).toHaveBeenCalledWith(expect.anything(), {
                serviceSyncSettings: {
                    routeDeliverySyncRoutes: {
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: {
                            enabled: true,
                        },
                    },
                },
            }, { merge: true });
            expect(user.settings.appSettings.theme).toBe('dark');
            expect(user.settings.serviceSyncSettings.activitySyncRoutes).toEqual({
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
            });
            expect(user.settings.serviceSyncSettings.routeDeliverySyncRoutes).toEqual({
                [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: true },
            });
        });

        it('updateRouteDeliverySyncRouteSettings should fail without local mutation when profile reads are incomplete', async () => {
            const user = {
                uid: 'u14',
                settings: {
                    serviceSyncSettings: {
                        routeDeliverySyncRoutes: {
                            [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: false },
                        },
                    },
                },
            } as any;

            service['usersWithIncompleteProfileReads'].add('u14');

            await expect(service.updateRouteDeliverySyncRouteSettings(user, {
                [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: true,
            })).rejects.toThrow('Cannot update route delivery sync route settings until user settings finish loading.');

            expect(setDoc).not.toHaveBeenCalled();
            expect(user.settings.serviceSyncSettings.routeDeliverySyncRoutes).toEqual({
                [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: false },
            });
        });
    });

    describe('gracePeriodUntil signal', () => {
        it('should return null if user is not logged in', async () => {
            vi.mocked(authState).mockReturnValue(of(null));
            vi.mocked(user).mockReturnValue(of(null));
            service = TestBed.inject(AppUserService);
            expect(service.gracePeriodUntil()).toBeNull();
        });

        it('should return null if no grace period is set', async () => {
            (authState as any).mockReturnValue(of({
                uid: 'u1',
                getIdToken: vi.fn().mockResolvedValue('test-token'),
                getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
            }));
            (user as any).mockReturnValue(of({
                uid: 'u1',
                getIdToken: vi.fn().mockResolvedValue('test-token'),
                getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
            }));
            vi.mocked(docData).mockReturnValue(of({}));
            service = TestBed.inject(AppUserService);
            expect(service.gracePeriodUntil()).toBeNull();
        });

        it('should return Date if grace period is set', async () => {
            const mockDate = new Date();
            (authState as any).mockReturnValue(of({
                uid: 'u1',
                getIdToken: vi.fn().mockResolvedValue('test-token'),
                getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
            }));
            (user as any).mockReturnValue(of({
                uid: 'u1',
                getIdToken: vi.fn().mockResolvedValue('test-token'),
                getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} })
            }));
            vi.mocked(docData).mockReturnValue(of({
                gracePeriodUntil: { toDate: () => mockDate, toMillis: () => mockDate.getTime() }
            }));

            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(filter(u => !!u), take(1)));
            const u = service.user();
            expect(u).not.toBeNull();
            expect(u.gracePeriodUntil).toBeDefined();
            expect(service.gracePeriodUntil()?.getTime()).toEqual(mockDate.getTime());
        });
    });
    describe('updateUserProperties', () => {
        beforeEach(async () => {
            service = TestBed.inject(AppUserService);
            await firstValueFrom(service.user$.pipe(
                filter((profileUser): profileUser is AppUserInterface => !!profileUser),
                take(1)
            ));
        });

        it('should reject settings writes when profile reads are incomplete', async () => {
            const user = { uid: 'u1' };
            const settings = { theme: 'dark' };

            service['usersWithIncompleteProfileReads'].add('u1');
            await expect(service.updateUserProperties(user, { settings }))
                .rejects.toThrow('Cannot update user settings until user profile finishes loading.');

            expect(setDoc).not.toHaveBeenCalled();
            expect(updateDoc).not.toHaveBeenCalled();
        });

        it('should reject optional legal writes when profile reads are incomplete', async () => {
            const user = { uid: 'u1' };

            const updates = {
                displayName: 'New Name',
                acceptedTrackingPolicy: false,
                acceptedMarketingPolicy: false
            };

            service['usersWithIncompleteProfileReads'].add('u1');
            await expect(service.updateUserProperties(user, updates))
                .rejects.toThrow('Cannot update legal consent until user profile finishes loading.');

            expect(setDoc).not.toHaveBeenCalled();
            expect(updateDoc).not.toHaveBeenCalled();
            expect(updates).toEqual({
                displayName: 'New Name',
                acceptedTrackingPolicy: false,
                acceptedMarketingPolicy: false,
            });
        });

        it('should split settings and other properties', async () => {
            const user = { uid: 'u1' };
            const settings = { theme: 'dark' };
            const updates = { displayName: 'New Name', settings };

            await service.updateUserProperties(user, updates);

            // Expect updateDoc to be called with strictly the non-settings properties
            expect(updateDoc).toHaveBeenCalledWith(expect.anything(), { displayName: 'New Name' });

            // Expect setDoc to be called for the settings
            expect(setDoc).toHaveBeenCalledWith(expect.anything(), settings, { merge: true });
        });

        it('persists swimming Guide display preferences only in canonical owner config without changing Training authority', async () => {
            const user = { uid: 'u1' };
            const preferences = { ...defaultSuuntoSwimmingGuideSettings(), workFields: ['strokes'] };
            vi.mocked(doc).mockClear();
            await service.updateUserProperties(user, { settings: { suuntoSwimmingGuide: preferences } });
            expect(doc).toHaveBeenCalledWith(expect.anything(), 'users/u1/config/settings');
            expect(setDoc).toHaveBeenCalledExactlyOnceWith(expect.anything(), { suuntoSwimmingGuide: preferences }, { merge: true });
            expect(updateDoc).not.toHaveBeenCalled();
            expect(mockFunctionsService.call).not.toHaveBeenCalled();
        });

        it('strips server-owned Training and independently revised power settings while retaining workspace preferences', async () => {
            const user = { uid: 'u1' };

            const updates = {
                displayName: 'New Name',
                settings: {
                    theme: 'dark',
                    appSettings: {
                        trainingWorkspace: {
                            preferredDestination: 'cycling',
                            sportShortcuts: ['running', 'cycling'],
                        },
                    },
                    workoutPower: { version: 1, revision: 1, profiles: [] },
                    trainingSettings: {
                        visibleDisciplines: ['cycling'],
                        buildBenchmarks: {
                            running: { mode: 'period', durationWeeks: 12, endDayMs: 1_746_403_200_000 },
                        },
                    },
                },
            };

            await service.updateUserProperties(user, updates);

            expect(setDoc).toHaveBeenCalledWith(expect.anything(), {
                theme: 'dark',
                appSettings: {
                    trainingWorkspace: {
                        preferredDestination: 'cycling',
                        sportShortcuts: ['running', 'cycling'],
                    },
                },
            }, { merge: true });
            expect(updateDoc).toHaveBeenCalledWith(expect.anything(), { displayName: 'New Name' });
        });

        it.each(['profile', 'properties'])('does not replay a stale notification invitation in a %s save', async mode => {
            const invitation = { version: 1, choice: 'snoozed', until: 100 };
            const owner = { uid: 'u1', settings: { appSettings: { theme: 'dark', notificationInvitation: invitation } } } as AppUserInterface;

            if (mode === 'profile') await service.updateUser(owner);
            else await service.updateUserProperties(owner, { settings: owner.settings });
            expect(setDoc).toHaveBeenCalledWith(expect.anything(), { appSettings: { theme: 'dark' } }, { merge: true });
            expect(owner.settings.appSettings.notificationInvitation).toEqual(invitation);
        });

        it.each([{}, { notificationInvitation: { version: 1, choice: 'snoozed', until: 100 } }])(
            'does not erase the invitation through an empty general settings map', async appSettings => {
                await service.updateUserProperties({ uid: 'u1' }, { settings: { appSettings } });
                expect(setDoc).not.toHaveBeenCalled();
            });

        it.each(['profile', 'properties'])('preserves newer chart acknowledgements in a stale %s save', async mode => {
            const set = vi.fn();
            vi.mocked(runTransaction).mockImplementation(async (_db, callback) => callback({
                get: async () => ({ data: () => ({ appSettings: { dashboardChartLibrarySeen: { kpi: 4, 'section:trainingState': 3 } } }) }), set,
            } as never));

            const owner = { uid: 'u1', settings: { appSettings: { theme: 'dark', dashboardChartLibrarySeen: { kpi: 2 },
                notificationInvitation: { version: 1, choice: 'snoozed', until: 100 } } } } as AppUserInterface;

            if (mode === 'profile') await service.updateUser(owner);
            else await service.updateUserProperties(owner, { settings: owner.settings });
            expect(set).toHaveBeenCalledWith(expect.anything(), { appSettings: {
                theme: 'dark', dashboardChartLibrarySeen: { kpi: 4, 'section:trainingState': 3 },
            } }, { merge: true });
            expect(owner.settings.appSettings.dashboardChartLibrarySeen).toEqual({ kpi: 2 });
        });

        it('should split writes for legal fields', async () => {
            const user = { uid: 'test-uid' };

            const propertiesToUpdate = {
                displayName: 'New Name',
                acceptedMarketingPolicy: true
            };

            await service.updateUserProperties(user, propertiesToUpdate);

            // Should write legal fields to legal/agreements using setDoc
            // We need to verify which call to setDoc was for legal
            // The previous test expects setDoc for settings, here we might have multiple if settings were included.
            // But here we only have legal. So we expect 1 setDoc call.

            // Find the call that writes to the legal path ?? 
            // Since we mocked `doc`, checking the path is hard without examining the doc() mock calls.
            // But we can check the data passed to setDoc.
            expect(setDoc).toHaveBeenCalledWith(
                expect.anything(), // doc ref
                { acceptedMarketingPolicy: true },
                { merge: true }
            );

            // Should update remaining propeties on user doc
            expect(updateDoc).toHaveBeenCalledWith(
                expect.anything(), // doc ref
                { displayName: 'New Name' }
            );
        });

        it('should refresh the auth token and retry optional legal writes after permission-denied', async () => {
            const user = { uid: 'u1' };

            const permissionDeniedError = Object.assign(new Error('Missing or insufficient permissions.'), {
                code: 'permission-denied'
            });

            vi.mocked(setDoc)
                .mockRejectedValueOnce(permissionDeniedError)
                .mockResolvedValueOnce(undefined);

            await service.updateUserProperties(user, {
                acceptedMarketingPolicy: true
            });

            expect(mockAuth.currentUser.getIdToken).toHaveBeenCalledWith(true);
            expect(setDoc).toHaveBeenCalledTimes(2);
            expect(setDoc).toHaveBeenNthCalledWith(
                2,
                expect.anything(),
                { acceptedMarketingPolicy: true },
                { merge: true }
            );
            expect(updateDoc).not.toHaveBeenCalled();
        });

        it('should ignore non-boolean optional legal field updates', async () => {
            const user = { uid: 'test-uid' };

            const propertiesToUpdate = {
                displayName: 'New Name',
                acceptedTrackingPolicy: undefined,
                acceptedMarketingPolicy: null
            };

            await service.updateUserProperties(user, propertiesToUpdate);

            expect(setDoc).not.toHaveBeenCalled();
            expect(updateDoc).toHaveBeenCalledWith(
                expect.anything(),
                { displayName: 'New Name' }
            );
        });

        it('should strip restricted legal fields from update', async () => {
            const user = { uid: 'test-uid' };

            const propertiesToUpdate = {
                displayName: 'New Name',
                acceptedMarketingPolicy: true,       // Allowed
                acceptedPrivacyPolicy: true,         // Restricted (should be stripped)
                acceptedDataPolicy: true             // Restricted (should be stripped)
            };

            await service.updateUserProperties(user, propertiesToUpdate);

            // Should write ONLY allowed legal fields to legal/agreements
            expect(setDoc).toHaveBeenCalledWith(
                expect.anything(), // doc ref
                { acceptedMarketingPolicy: true },
                { merge: true }
            );

            // Should update main user doc WITHOUT restricted fields
            expect(updateDoc).toHaveBeenCalledWith(
                expect.anything(), // doc ref
                { displayName: 'New Name' }
            );
        });

        it('should fallback to setDoc merge when main user doc is missing', async () => {
            const user = { uid: 'test-uid' };

            const propertiesToUpdate = {
                onboardingCompleted: true
            };

            vi.mocked(updateDoc).mockRejectedValueOnce({ code: 'not-found' });

            await service.updateUserProperties(user, propertiesToUpdate);

            expect(updateDoc).toHaveBeenCalledWith(
                expect.anything(),
                { onboardingCompleted: true }
            );
            expect(setDoc).toHaveBeenCalledWith(
                expect.anything(),
                { onboardingCompleted: true },
                { merge: true }
            );
        });

        it('should throw when main user doc update fails for non-not-found errors', async () => {
            const user = { uid: 'test-uid' };

            const propertiesToUpdate = {
                displayName: 'New Name'
            };

            vi.mocked(updateDoc).mockRejectedValueOnce(new Error('permission-denied'));

            await expect(service.updateUserProperties(user, propertiesToUpdate)).rejects.toThrow('permission-denied');
        });

        it('should strip impersonatedBy from partial updates before writing the main user doc', async () => {
            const user = { uid: 'test-uid' };

            const propertiesToUpdate = {
                displayName: 'New Name',
                impersonatedBy: 'admin-uid'
            };

            await service.updateUserProperties(user, propertiesToUpdate);

            expect(updateDoc).toHaveBeenCalledWith(
                expect.anything(),
                { displayName: 'New Name' }
            );
        });

        it('should strip auth-managed date fields from partial updates', async () => {
            const user = { uid: 'test-uid' };

            const propertiesToUpdate = {
                displayName: 'New Name',
                creationDate: new Date('2026-01-01T00:00:00.000Z'),
                lastSignInDate: new Date('2026-01-02T00:00:00.000Z')
            };

            await service.updateUserProperties(user, propertiesToUpdate);

            expect(updateDoc).toHaveBeenCalledWith(
                expect.anything(),
                { displayName: 'New Name' }
            );
        });

        it('should strip deprecated account privacy from partial updates', async () => {
            const user = { uid: 'test-uid' };

            const propertiesToUpdate = {
                displayName: 'New Name',
                privacy: 'public'
            };

            await service.updateUserProperties(user, propertiesToUpdate);

            expect(updateDoc).toHaveBeenCalledWith(
                expect.anything(),
                { displayName: 'New Name' }
            );
        });
    });

    describe('updateUser', () => {
        beforeEach(() => {
            service = TestBed.inject(AppUserService);
        });

        it('should strip impersonatedBy and lastSignInDate from full user writes', async () => {
            const user = {
                uid: 'test-uid',
                displayName: 'Test User',
                impersonatedBy: 'admin-uid',
                privacy: 'public',
                creationDate: new Date('2026-01-01T00:00:00.000Z'),
                lastSignInDate: new Date('2026-01-02T00:00:00.000Z')
            } as AppUserInterface;

            await service.updateUser(user);

            const [, writtenData] = (setDoc as any).mock.calls[0];
            expect(writtenData.displayName).toBe('Test User');
            expect(writtenData.creationDate).toEqual(new Date('2026-01-01T00:00:00.000Z'));
            expect(writtenData.lastSignInDate).toBeUndefined();
            expect(writtenData.impersonatedBy).toBeUndefined();
            expect(writtenData.privacy).toBeUndefined();
        });

        it('does not replay server-owned Training or independently revised power settings in full user writes', async () => {
            const user = {
                uid: 'test-uid',
                displayName: 'Test User',
                settings: {
                    appSettings: { theme: 'dark' },
                    workoutPower: { version: 1, revision: 1, profiles: [] },
                    trainingSettings: {
                        visibleDisciplines: ['cycling'],
                        buildBenchmarks: {
                            cycling: { mode: 'period', durationWeeks: 8, endDayMs: 1_746_403_200_000 },
                        },
                    },
                },
            } as AppUserInterface;

            await service.updateUser(user);

            expect(setDoc).toHaveBeenNthCalledWith(
                2,
                expect.anything(),
                { appSettings: { theme: 'dark' } },
                { merge: true },
            );
        });

        it('should retry full user write without creationDate when merge write is permission-denied', async () => {
            const user = {
                uid: 'test-uid',
                displayName: 'Retry User',
                creationDate: new Date('2026-01-01T00:00:00.000Z'),
            } as AppUserInterface;

            vi.mocked(setDoc)
                .mockRejectedValueOnce({ code: 'permission-denied' })
                .mockResolvedValueOnce(undefined);

            await service.updateUser(user);

            expect(setDoc).toHaveBeenCalledTimes(2);
            expect((setDoc as any).mock.calls[0][1].creationDate).toEqual(new Date('2026-01-01T00:00:00.000Z'));
            expect((setDoc as any).mock.calls[1][1].creationDate).toBeUndefined();
        });
    });

    describe('deleteAllUserData', () => {
        beforeEach(() => {
            service = TestBed.inject(AppUserService);
        });
        it('should call deleteSelf cloud function and sign out', async () => {
            await service.deleteAllUserData({ uid: 'u1' } as any);

            expect(mockFunctionsService.call).toHaveBeenCalledWith('deleteSelf');
            expect(mockAuth.signOut).toHaveBeenCalled();
        });

        it('should handle errors', async () => {
            const error = new Error('Delete failed');
            mockFunctionsService.call.mockRejectedValue(error);
            const loggerSpy = vi.spyOn(service['logger'], 'error');

            await expect(service.deleteAllUserData({ uid: 'u1' } as any)).rejects.toThrow(error);
            expect(loggerSpy).toHaveBeenCalledWith(error);
        });
    });

    describe('Service Integration', () => {
        beforeEach(() => {
            service = TestBed.inject(AppUserService);
        });
        const startDate = new Date('2023-01-01');
        const endDate = new Date('2023-01-31');

        describe('retryConnectionHistoryImport', () => {
            it('rejects an unaccepted retry while preserving the current view', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({ data: { accepted: false } });
                await expect(service.retryConnectionHistoryImport('run-id')).rejects.toThrow('History retry was not accepted.');
            });
            it('pins retry dispatch to the initiating Firebase account and view', async () => {
                let currentView = true;
                mockFunctionsService.call.mockResolvedValueOnce({ data: { accepted: true } });
                await service.retryConnectionHistoryImport('run-id', () => currentView);
                expect(mockFunctionsService.call).toHaveBeenCalledWith('retryConnectionHistoryImport', { runId: 'run-id' }, { canExecute: expect.any(Function) });
                const canExecute = mockFunctionsService.call.mock.calls.at(-1)![2].canExecute;
                expect(canExecute()).toBe(true);
                currentView = false; expect(canExecute()).toBe(false);
                currentView = true;
                const original = mockAuth.currentUser;
                mockAuth.currentUser = { ...original, uid: 'other-owner' }; expect(canExecute()).toBe(false);
                mockAuth.currentUser = null; expect(canExecute()).toBe(false);
                mockAuth.currentUser = { ...original }; expect(canExecute()).toBe(false);
            });
            it.each(['account', 'view'])('cancels a late accepted response after the %s changes', async change => {
                let currentView = true;
                let finish!: (value: { data: { accepted: boolean } }) => void;
                mockFunctionsService.call.mockReturnValueOnce(new Promise(resolve => finish = resolve));
                const pending = service.retryConnectionHistoryImport('run-id', () => currentView);

                if (change === 'account') mockAuth.currentUser = { ...mockAuth.currentUser };
                else currentView = false;
                finish({ data: { accepted: true } });
                await expect(pending).rejects.toThrow('Operation cancelled because its account or view changed.');
            });
            it.each(['account', 'view'])('cancels a late failed response after the %s changes', async change => {
                let currentView = true;
                let fail!: (error: Error) => void;
                mockFunctionsService.call.mockReturnValueOnce(new Promise((_, reject) => fail = reject));
                const pending = service.retryConnectionHistoryImport('run-id', () => currentView);

                if (change === 'account') mockAuth.currentUser = { ...mockAuth.currentUser };
                else currentView = false;
                fail(new Error('Delayed provider failure'));
                await expect(pending).rejects.toThrow('Operation cancelled because its account or view changed.');
            });
            it('preserves a genuine retry failure while its account and view are current', async () => {
                const error = Object.assign(new Error('Retry unavailable'), { code: 'functions/unavailable' });
                mockFunctionsService.call.mockRejectedValueOnce(error);
                await expect(service.retryConnectionHistoryImport('run-id', () => true)).rejects.toBe(error);
            });
        });

        describe.each(['activity', 'suunto-sleep', 'coros-sleep', 'garmin-health'] as const)('%s history account guard', kind => {
            async function request(expectedUserID = 'u1') {
                switch (kind) {
                    case 'activity': return service.importServiceHistoryForCurrentUser(ServiceNames.COROSAPI, startDate, endDate, expectedUserID);
                    case 'suunto-sleep': return service.backfillSuuntoSleepForCurrentUser(expectedUserID);
                    case 'coros-sleep': return service.backfillCorosSleepForCurrentUser(expectedUserID);
                    case 'garmin-health': return service.backfillGarminHealthForCurrentUser(expectedUserID);
                }
            }

            it('fences dispatch after identity replacement, logout, and a return to the same UID', async () => {
                await request();
                const canExecute = mockFunctionsService.call.mock.calls.at(-1)![2].canExecute;
                expect(canExecute()).toBe(true);
                const original = mockAuth.currentUser;
                mockAuth.currentUser = { ...original, uid: 'other-owner' };
                expect(canExecute()).toBe(false);
                mockAuth.currentUser = null;
                expect(canExecute()).toBe(false);
                mockAuth.currentUser = { ...original };
                expect(canExecute()).toBe(false);
            });

            it('rejects an originating UID that already differs from the authenticated account', async () => {
                await request('different-owner');
                expect(mockFunctionsService.call.mock.calls.at(-1)![2].canExecute()).toBe(false);
            });
        });

        describe('importServiceHistoryForCurrentUser', () => {
            it('includes explicit one-import consent only for supported providers', async () => {
                const notification = { installationId: '00000000-0000-4000-8000-000000000001', generation: '00000000-0000-4000-8000-000000000002' };
                await service.importServiceHistoryForCurrentUser(ServiceNames.WahooAPI, startDate, endDate, undefined, notification);
                expect(mockFunctionsService.call).toHaveBeenCalledWith('addWahooAPIHistoryToQueue', expect.objectContaining({ notification }), { canExecute: expect.any(Function) });
                mockFunctionsService.call.mockClear();
                await expect(service.importServiceHistoryForCurrentUser(ServiceNames.GarminAPI, startDate, endDate, undefined, notification)).rejects.toThrow();
                expect(mockFunctionsService.call).not.toHaveBeenCalled();
            });

            it('should call cloud function for COROS', async () => {
                const serviceName = 'COROS API' as any; // Matches encoded value
                await service.importServiceHistoryForCurrentUser(serviceName, startDate, endDate);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('addCOROSAPIHistoryToQueue', {
                    startDate: '2023-01-01',
                    endDate: '2023-01-31',
                    background: true,
                }, { canExecute: expect.any(Function) });
            });

            it('sends COROS history dates as local calendar dates rather than UTC timestamps', async () => {
                const localStart = new Date(2023, 0, 1, 23, 30);
                const localEnd = new Date(2023, 0, 2, 1, 30);

                await service.importServiceHistoryForCurrentUser(ServiceNames.COROSAPI, localStart, localEnd);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('addCOROSAPIHistoryToQueue', {
                    startDate: '2023-01-01',
                    endDate: '2023-01-02',
                    background: true,
                }, { canExecute: expect.any(Function) });
            });

            it('should call cloud function for Suunto', async () => {
                const serviceName = 'Suunto app' as any; // Matches encoded value
                await service.importServiceHistoryForCurrentUser(serviceName, startDate, endDate);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('addSuuntoAppHistoryToQueue', {
                    startDate: startDate.toISOString(),
                    endDate: endDate.toISOString(),
                    background: true,
                }, { canExecute: expect.any(Function) });
            });

            it('should call cloud function for Garmin', async () => {
                const serviceName = 'Garmin API' as any;
                await service.importServiceHistoryForCurrentUser(serviceName, startDate, endDate);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('backfillGarminAPIActivities', {
                    startDate: startDate.toISOString(),
                    endDate: endDate.toISOString(),
                    background: true,
                }, { canExecute: expect.any(Function) });
            });

            it('should call cloud function for Wahoo', async () => {
                await service.importServiceHistoryForCurrentUser(ServiceNames.WahooAPI, startDate, endDate);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('addWahooAPIHistoryToQueue', {
                    startDate: startDate.toISOString(),
                    endDate: endDate.toISOString(),
                    background: true,
                }, { canExecute: expect.any(Function) });
            });
        });

        describe('backfillSuuntoSleepForCurrentUser', () => {
            it('should call cloud function for Suunto sleep backfill', async () => {
                const response = {
                    queued: 135,
                    startDate: '2016-01-01T00:00:00.000Z',
                    endDate: '2026-04-30T12:00:00.000Z',
                    nextAllowedAtMs: 1_778_244_000_000,
                };

                mockFunctionsService.call.mockResolvedValueOnce({ data: response });

                await expect(service.backfillSuuntoSleepForCurrentUser()).resolves.toEqual(response);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('backfillSuuntoAppSleep', undefined, { canExecute: expect.any(Function) });
            });
        });

        describe('getSuuntoHealthSyncAvailabilityForCurrentUser', () => {
            it('returns the current server-owned Suunto Health availability', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({ data: { available: true } });

                await expect(service.getSuuntoHealthSyncAvailabilityForCurrentUser()).resolves.toBe(true);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('getSuuntoHealthSyncAvailability');
            });

            it('fails closed when the callable response does not explicitly enable Health', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({ data: {} });

                await expect(service.getSuuntoHealthSyncAvailabilityForCurrentUser()).resolves.toBe(false);
            });
        });

        it.each([
            ['Suunto', 'backfillSuuntoAppSleep'],
            ['Garmin', 'backfillGarminAPIHealth'],
        ] as const)('sends the selected %s Sleep/Health dates', async (provider, callable) => {
            const range = { startDate: '2026-03-01', endDate: '2026-04-01' };
            const response = { queued: 1 };
            mockFunctionsService.call.mockResolvedValueOnce({ data: response });

            const result = provider === 'Suunto'
                ? await service.backfillSuuntoSleepForCurrentUser(undefined, range)
                : await service.backfillGarminHealthForCurrentUser(undefined, range);

            expect(result).toEqual(response);
            expect(mockFunctionsService.call).toHaveBeenCalledWith(callable, range, { canExecute: expect.any(Function) });
        });

        it.each(['Suunto', 'Garmin'] as const)('blocks date selection against an older %s backend', async provider => {
            const check = () => provider === 'Suunto'
                ? service.getSuuntoHealthSyncAvailabilityForCurrentUser(true)
                : service.getGarminHealthSyncAvailabilityForCurrentUser(true);

            mockFunctionsService.call.mockResolvedValueOnce({ data: { available: true } });
            await expect(check()).rejects.toThrow('date selection is temporarily unavailable');
            mockFunctionsService.call.mockResolvedValueOnce({ data: { available: false, dateRangeSupported: true } });
            await expect(check()).resolves.toBe(false);
        });

        describe('backfillCorosSleepForCurrentUser', () => {
            it('should call cloud function for COROS sleep backfill', async () => {
                const response = {
                    queued: 4,
                    startDate: '2026-01-30T12:00:00.000Z',
                    endDate: '2026-04-30T12:00:00.000Z',
                    nextAllowedAtMs: 1_778_244_000_000,
                };

                mockFunctionsService.call.mockResolvedValueOnce({ data: response });

                await expect(service.backfillCorosSleepForCurrentUser()).resolves.toEqual(response);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('backfillCorosAPISleep', undefined, { canExecute: expect.any(Function) });
            });
        });

        describe('addSuuntoRoutesToQueueForCurrentUser', () => {
            it('should call cloud function for Suunto route catch-up', async () => {
                const response = {
                    queuedCount: 12,
                    skippedCount: 3,
                    failureCount: 1,
                    totalCount: 16,
                };

                mockFunctionsService.call.mockResolvedValueOnce({ data: response });

                await expect(service.addSuuntoRoutesToQueueForCurrentUser()).resolves.toEqual(response);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('addSuuntoAppRoutesToQueue');
            });
        });

        describe('getGarminHealthSyncAvailabilityForCurrentUser', () => {
            it('returns the current server-owned Garmin Health availability', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({ data: { available: true } });

                await expect(service.getGarminHealthSyncAvailabilityForCurrentUser()).resolves.toBe(true);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('getGarminHealthSyncAvailability');
            });

            it('fails closed when the callable response does not explicitly enable Health', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({ data: {} });

                await expect(service.getGarminHealthSyncAvailabilityForCurrentUser()).resolves.toBe(false);
            });
        });

        describe('backfillGarminHealthForCurrentUser', () => {
            it('should call the combined Garmin sleep and Health backfill function', async () => {
                const response = {
                    queued: 43,
                    startDate: '2016-01-01T00:00:00.000Z',
                    endDate: '2026-04-30T12:00:00.000Z',
                    nextAllowedAtMs: 1_780_231_200_000,
                };

                mockFunctionsService.call.mockResolvedValueOnce({ data: response });

                await expect(service.backfillGarminHealthForCurrentUser()).resolves.toEqual(response);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('backfillGarminAPIHealth', undefined, { canExecute: expect.any(Function) });
            });
        });

        describe('backfillActivitySyncRouteForCurrentUser', () => {
            it('should call cloud function for activity sync route backfill', async () => {
                const expectedStartDate = new Date(startDate.getTime());
                expectedStartDate.setHours(0, 0, 0, 0);
                const expectedEndDate = new Date(endDate.getTime());
                expectedEndDate.setHours(23, 59, 59, 999);
                await service.backfillActivitySyncRouteForCurrentUser('Garmin API' as any, 'Suunto app' as any, startDate, endDate);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('backfillActivitySyncRoute', {
                    sourceServiceName: 'Garmin API',
                    destinationServiceName: 'Suunto app',
                    startDate: expectedStartDate.toISOString(),
                    endDate: expectedEndDate.toISOString(),
                });
            });

            it('should normalize backfill request dates to local day boundaries', async () => {
                const startDateWithTime = new Date('2026-04-01T14:21:00.000Z');
                const endDateAtMidnight = new Date('2026-04-16T00:00:00.000Z');
                const expectedStartDate = new Date(startDateWithTime.getTime());
                expectedStartDate.setHours(0, 0, 0, 0);
                const expectedEndDate = new Date(endDateAtMidnight.getTime());
                expectedEndDate.setHours(23, 59, 59, 999);

                await service.backfillActivitySyncRouteForCurrentUser(
                    'Garmin API' as any,
                    'Suunto app' as any,
                    startDateWithTime,
                    endDateAtMidnight,
                );

                expect(mockFunctionsService.call).toHaveBeenCalledWith('backfillActivitySyncRoute', {
                    sourceServiceName: 'Garmin API',
                    destinationServiceName: 'Suunto app',
                    startDate: expectedStartDate.toISOString(),
                    endDate: expectedEndDate.toISOString(),
                });
            });

            it('should accept ISO date string inputs and normalize to local day boundaries', async () => {
                const startDateIso = '2026-04-01T14:21:00.000Z';
                const endDateIso = '2026-04-16T00:00:00.000Z';
                const expectedStartDate = new Date(startDateIso);
                expectedStartDate.setHours(0, 0, 0, 0);
                const expectedEndDate = new Date(endDateIso);
                expectedEndDate.setHours(23, 59, 59, 999);

                await service.backfillActivitySyncRouteForCurrentUser(
                    'Garmin API' as any,
                    'Suunto app' as any,
                    startDateIso,
                    endDateIso,
                );

                expect(mockFunctionsService.call).toHaveBeenCalledWith('backfillActivitySyncRoute', {
                    sourceServiceName: 'Garmin API',
                    destinationServiceName: 'Suunto app',
                    startDate: expectedStartDate.toISOString(),
                    endDate: expectedEndDate.toISOString(),
                });
            });

            it('should reject null startDate values and avoid triggering backfill', async () => {
                await expect(
                    service.backfillActivitySyncRouteForCurrentUser(
                        'Garmin API' as any,
                        'Suunto app' as any,
                        null,
                        endDate,
                    )
                ).rejects.toThrow('Invalid startDate');

                expect(mockFunctionsService.call).not.toHaveBeenCalledWith('backfillActivitySyncRoute', expect.anything());
            });

            it('should reject undefined endDate values and avoid triggering backfill', async () => {
                await expect(
                    service.backfillActivitySyncRouteForCurrentUser(
                        'Garmin API' as any,
                        'Suunto app' as any,
                        startDate,
                        undefined,
                    )
                ).rejects.toThrow('Invalid endDate');

                expect(mockFunctionsService.call).not.toHaveBeenCalledWith('backfillActivitySyncRoute', expect.anything());
            });
        });

        describe('backfillRouteDeliverySyncRouteForCurrentUser', () => {
            it('should call cloud function for route delivery sync route backfill', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({
                    data: {
                        scanned: 3,
                        queued: 2,
                        skippedByReason: { already_synced: 1 },
                        failedCount: 0,
                        failedRoutes: [],
                    },
                });

                const summary = await service.backfillRouteDeliverySyncRouteForCurrentUser(
                    ServiceNames.SuuntoApp,
                    ServiceNames.GarminAPI,
                );

                expect(mockFunctionsService.call).toHaveBeenCalledWith('backfillRouteDeliverySyncRoute', {
                    sourceServiceName: ServiceNames.SuuntoApp,
                    destinationServiceName: ServiceNames.GarminAPI,
                });
                expect(summary).toEqual({
                    scanned: 3,
                    queued: 2,
                    skippedByReason: { already_synced: 1 },
                    failedCount: 0,
                    failedRoutes: [],
                });
            });
        });

        describe('deauthorizeService', () => {
            it('should call cloud function for COROS', async () => {
                const serviceName = 'COROS API' as any;
                await service.deauthorizeService(serviceName);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('deauthorizeCOROSAPI', undefined, { canExecute: expect.any(Function) });
            });

            it('should call cloud function for Suunto', async () => {
                const serviceName = 'Suunto app' as any;
                await service.deauthorizeService(serviceName);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('deauthorizeSuuntoApp', undefined, { canExecute: expect.any(Function) });
            });

            it('should call cloud function for Garmin', async () => {
                const serviceName = 'Garmin API' as any;
                await service.deauthorizeService(serviceName);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('deauthorizeGarminAPI', undefined, { canExecute: expect.any(Function) });
            });

            it('should call cloud function for Wahoo', async () => {
                await service.deauthorizeService(ServiceNames.WahooAPI);
                expect(mockFunctionsService.call).toHaveBeenCalledWith('deauthorizeWahooAPI', undefined, { canExecute: expect.any(Function) });
            });

            it('retries a disconnect blocked by token refresh', async () => {
                vi.useFakeTimers();

                try {
                    const nowMs = Date.now();
                    mockFunctionsService.call
                        .mockRejectedValueOnce({
                            code: 'functions/unavailable',
                            details: {
                                reason: 'service_disconnect_in_progress',
                                blocker: 'token_refresh',
                                retryAt: nowMs + 100,
                                retryDeadlineAt: nowMs + 90_000,
                            },
                        })
                        .mockResolvedValueOnce({ data: { result: 'Deauthorized' } });

                    const resultPromise = service.deauthorizeService(ServiceNames.WahooAPI);
                    await vi.advanceTimersByTimeAsync(1_000);

                    await expect(resultPromise).resolves.toEqual({ result: 'Deauthorized' });
                    expect(mockFunctionsService.call).toHaveBeenCalledTimes(2);
                } finally {
                    vi.useRealTimers();
                }
            });

            it('does not retry another disconnect already in progress', async () => {
                const error = {
                    code: 'functions/unavailable',
                    details: {
                        reason: 'service_disconnect_in_progress',
                        blocker: 'disconnect_operation',
                        retryAt: Date.now() + 1_000,
                        retryDeadlineAt: Date.now() + 10 * 60_000,
                    },
                };

                mockFunctionsService.call.mockRejectedValueOnce(error);

                await expect(service.deauthorizeService(ServiceNames.WahooAPI)).rejects.toBe(error);
                expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
            });

            it.each(['switch', 'sign out', 'close view'])('cancels a delayed disconnect retry on %s', async change => {
                vi.useFakeTimers();

                try {
                    let currentView = true;
                    mockFunctionsService.call.mockRejectedValueOnce({
                        code: 'functions/unavailable', details: {
                            reason: 'service_disconnect_in_progress', blocker: 'token_refresh',
                            retryAt: Date.now() + 100, retryDeadlineAt: Date.now() + 90_000,
                        },
                    });
                    const result = service.deauthorizeService(ServiceNames.GarminAPI, () => currentView);
                    const cancelled = expect(result).rejects.toThrow('Operation cancelled');
                    await vi.advanceTimersByTimeAsync(0);

                    if (change === 'switch') mockAuth.currentUser = { ...mockAuth.currentUser, uid: 'other-user' };
                    else if (change === 'sign out') mockAuth.currentUser = null;
                    else currentView = false;
                    await vi.advanceTimersByTimeAsync(1_000);
                    await cancelled;
                    expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
                    expect(mockFunctionsService.call.mock.calls[0][2].canExecute()).toBe(false);
                } finally { vi.useRealTimers(); }
            });
        });

        describe('getCurrentUserServiceTokenAndRedirectURI', () => {
            it('uses the same web callback and only requests Google history with explicit opt-in', async () => {
                const redirectUri = 'http://localhost/services?serviceName=Google%20Health%20API&connect=1';
                const guard = { canExecute: expect.any(Function) };

                await service.getCurrentUserServiceTokenAndRedirectURI(ServiceNames.GoogleHealthAPI);
                expect(mockFunctionsService.call).toHaveBeenCalledWith('getGoogleHealthAPIAuthRequestTokenRedirectURI', { redirectUri }, guard);
                await service.getCurrentUserServiceTokenAndRedirectURI(ServiceNames.GoogleHealthAPI, true, '30_days');
                expect(mockFunctionsService.call).toHaveBeenCalledWith('getGoogleHealthAPIAuthRequestTokenRedirectURI', {
                    redirectUri, importRecentHistory: true, importHistoryRange: '30_days',
                }, guard);
                await service.importServiceHistoryForCurrentUser(ServiceNames.GoogleHealthAPI, new Date(2026, 2, 1), new Date(2026, 2, 30));
                expect(mockFunctionsService.call).toHaveBeenCalledWith('addGoogleHealthAPIHistoryToQueue', {
                    startDate: '2026-03-01', endDate: '2026-03-30', background: true,
                }, guard);
                await service.requestAndSetCurrentUserGoogleHealthAPIAccessToken('state', 'code');
                expect(mockFunctionsService.call).toHaveBeenCalledWith('requestAndSetGoogleHealthAPIAccessToken', {
                    redirectUri, state: 'state', code: 'code',
                }, guard);
                await service.deauthorizeService(ServiceNames.GoogleHealthAPI);
                expect(mockFunctionsService.call).toHaveBeenCalledWith('deauthorizeGoogleHealthAPI', undefined, guard);
                await expect(service.finishAndroidProviderReturn(ServiceNames.GoogleHealthAPI, 'handoff')).rejects.toThrow('Android');
            });

            it('should call cloud function for COROS', async () => {
                const serviceName = 'COROS API' as any;

                await service.getCurrentUserServiceTokenAndRedirectURI(serviceName);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('getCOROSAPIAuthRequestTokenRedirectURI', {
                    redirectUri: 'http://localhost/services?serviceName=COROS%20API&connect=1',
                    importRecentHistory: false,
                    importHistoryRange: 'maximum',
                }, { canExecute: expect.any(Function) });
            });

            it('should call cloud function for Suunto', async () => {
                const serviceName = 'Suunto app' as any;
                await service.getCurrentUserServiceTokenAndRedirectURI(serviceName);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('getSuuntoAPIAuthRequestTokenRedirectURI', {
                    redirectUri: 'http://localhost/services?serviceName=Suunto%20app&connect=1',
                    importRouteHistory: false,
                    importRecentHistory: false,
                    importHistoryRange: 'maximum',
                }, { canExecute: expect.any(Function) });
            });

            it('should call cloud function for Garmin', async () => {
                const serviceName = 'Garmin API' as any;
                await service.getCurrentUserServiceTokenAndRedirectURI(serviceName);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('getGarminAPIAuthRequestTokenRedirectURI', {
                    redirectUri: 'http://localhost/services?serviceName=Garmin%20API&connect=1',
                    importRecentHistory: false,
                    importHistoryRange: 'maximum',
                }, { canExecute: expect.any(Function) });
            });

            it('should call cloud function for Wahoo', async () => {
                await service.getCurrentUserServiceTokenAndRedirectURI(ServiceNames.WahooAPI);

                expect(mockFunctionsService.call).toHaveBeenCalledWith('getWahooAPIAuthRequestTokenRedirectURI', {
                    redirectUri: 'http://localhost/services?serviceName=Wahoo%20API&connect=1',
                    importRecentHistory: false,
                    importHistoryRange: 'maximum',
                }, { canExecute: expect.any(Function) });
            });

            it('pins OAuth dispatch to the initiating Firebase user and view', async () => {
                let currentView = true;
                await service.getCurrentUserServiceTokenAndRedirectURI(ServiceNames.GarminAPI, false, '30_days', () => currentView);
                const canExecute = mockFunctionsService.call.mock.calls[0][2].canExecute;
                expect(canExecute()).toBe(true);
                currentView = false;
                expect(canExecute()).toBe(false);
                currentView = true;
                mockAuth.currentUser = { ...mockAuth.currentUser };
                expect(canExecute()).toBe(false);
            });

            it('includes routes only with the Suunto history option selected', async () => {
                await service.getCurrentUserServiceTokenAndRedirectURI(ServiceNames.SuuntoApp, true, '30_days');
                expect(mockFunctionsService.call).toHaveBeenCalledWith('getSuuntoAPIAuthRequestTokenRedirectURI',
                    expect.objectContaining({ importRecentHistory: true, importRouteHistory: true }),
                    { canExecute: expect.any(Function) });
            });

            it('forwards a shorter history range selected before connecting', async () => {
                await service.getCurrentUserServiceTokenAndRedirectURI(ServiceNames.WahooAPI, true, '30_days');
                expect(mockFunctionsService.call).toHaveBeenCalledWith('getWahooAPIAuthRequestTokenRedirectURI', {
                    redirectUri: 'http://localhost/services?serviceName=Wahoo%20API&connect=1',
                    importRecentHistory: true,
                    importHistoryRange: '30_days',
                }, { canExecute: expect.any(Function) });
            });
        });

        describe('requestAndSetCurrentUserWahooAPIAccessToken', () => {
            it('should return the backend completion result', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({
                    data: { connected: true, outcome: 'connected' },
                });

                await expect(service.requestAndSetCurrentUserWahooAPIAccessToken('state', 'code'))
                    .resolves.toEqual({ connected: true, outcome: 'connected' });

                expect(mockFunctionsService.call).toHaveBeenCalledWith('requestAndSetWahooAPIAccessToken', {
                    state: 'state',
                    code: 'code',
                    redirectUri: 'http://localhost/services?serviceName=Wahoo%20API&connect=1',
                });
            });
        });

        describe('requestAndSetCurrentUserCOROSAPIAccessToken', () => {
            it('should return the backend completion result', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({
                    data: { connected: true, outcome: 'connected' },
                });

                await expect(service.requestAndSetCurrentUserCOROSAPIAccessToken('state', 'code'))
                    .resolves.toEqual({ connected: true, outcome: 'connected' });

                expect(mockFunctionsService.call).toHaveBeenCalledWith('requestAndSetCOROSAPIAccessToken', {
                    state: 'state',
                    code: 'code',
                    redirectUri: 'http://localhost/services?serviceName=COROS%20API&connect=1',
                });
            });
        });

        describe('checkCurrentUserCOROSBindingState', () => {
            it('coalesces only within the same connection generation after reconnecting the same account', async () => {
                let rejectOldCall!: (reason: unknown) => void;
                let resolveNewCall!: (value: unknown) => void;
                mockFunctionsService.call
                    .mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOldCall = reject; }))
                    .mockReturnValueOnce(new Promise(resolve => { resolveNewCall = resolve; }));

                const oldCheck = service.checkCurrentUserCOROSBindingState('u1', 'open-id', 'old-generation');
                const oldFailure = expect(oldCheck).rejects.toThrow('old connection');
                const newCheck = service.checkCurrentUserCOROSBindingState('u1', 'open-id', 'new-generation');
                expect(newCheck).not.toBe(oldCheck);
                expect(service.checkCurrentUserCOROSBindingState('u1', 'open-id', 'new-generation')).toBe(newCheck);
                expect(mockFunctionsService.call).toHaveBeenCalledTimes(2);
                expect(mockFunctionsService.call).toHaveBeenNthCalledWith(1, 'getCOROSAPIBindingState');
                expect(mockFunctionsService.call).toHaveBeenNthCalledWith(2, 'getCOROSAPIBindingState');

                rejectOldCall(new Error('old connection'));
                await oldFailure;
                expect(service.checkCurrentUserCOROSBindingState('u1', 'open-id', 'new-generation')).toBe(newCheck);
                resolveNewCall({ data: { status: 'bound', bound: true } });
                await expect(newCheck).resolves.toEqual({ status: 'bound', bound: true });
            });

            it('coalesces concurrent checks for the same local and provider account', async () => {
                let resolveCall!: (value: unknown) => void;
                mockFunctionsService.call.mockReturnValueOnce(new Promise(resolve => {
                    resolveCall = resolve;
                }));

                const first = service.checkCurrentUserCOROSBindingState('u1', 'open-id');
                const second = service.checkCurrentUserCOROSBindingState('u1', 'open-id');

                expect(second).toBe(first);
                expect(mockFunctionsService.call).toHaveBeenCalledTimes(1);
                expect(mockFunctionsService.call).toHaveBeenCalledWith('getCOROSAPIBindingState');

                resolveCall({ data: { status: 'bound', bound: true, checkedAt: 123 } });
                await expect(first).resolves.toEqual({ status: 'bound', bound: true, checkedAt: 123 });

                mockFunctionsService.call.mockResolvedValueOnce({ data: { status: 'bound', bound: true } });
                await service.checkCurrentUserCOROSBindingState('u1', 'open-id');
                expect(mockFunctionsService.call).toHaveBeenCalledTimes(2);
            });

            it('rejects a binding check for a user other than the authenticated user', async () => {
                await expect(service.checkCurrentUserCOROSBindingState('other-user', 'open-id'))
                    .rejects.toThrow('inactive account');
                expect(mockFunctionsService.call).not.toHaveBeenCalled();
            });
        });

        describe('requestAndSetCurrentUserSuuntoAppAccessToken', () => {
            it('should return the backend completion result', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({
                    data: { connected: true, outcome: 'connected' },
                });

                await expect(service.requestAndSetCurrentUserSuuntoAppAccessToken('state', 'code'))
                    .resolves.toEqual({ connected: true, outcome: 'connected' });

                expect(mockFunctionsService.call).toHaveBeenCalledWith('requestAndSetSuuntoAPIAccessToken', {
                    state: 'state',
                    code: 'code',
                    redirectUri: 'http://localhost/services?serviceName=Suunto%20app&connect=1',
                });
            });
        });

        describe('requestAndSetCurrentUserGarminAPIAccessToken', () => {
            it('should return the backend completion result', async () => {
                mockFunctionsService.call.mockResolvedValueOnce({
                    data: { connected: true, outcome: 'connected' },
                });

                await expect(service.requestAndSetCurrentUserGarminAPIAccessToken('state', 'code'))
                    .resolves.toEqual({ connected: true, outcome: 'connected' });

                expect(mockFunctionsService.call).toHaveBeenCalledWith('requestAndSetGarminAPIAccessToken', {
                    state: 'state',
                    code: 'code',
                    redirectUri: 'http://localhost/services?serviceName=Garmin%20API&connect=1',
                });
            });
        });
    });
});
