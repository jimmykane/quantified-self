import { withoutRetiredBasicRole } from '@shared/complimentary-pro';
import { defaultDashboardTodaySettings } from '../helpers/dashboard-today-settings.helper';
import { supportsHistoryNotification, isHistoryNotificationTarget, type HistoryNotificationTarget } from '@shared/history-import-notifications';
import { loadUserSettingsUtilities } from '../helpers/user-settings.loader';
import { mergeDashboardChartLibrarySeen, newDashboardChartLibrarySeen } from '../helpers/dashboard-chart-library-revision.helper';
import { inject, Injectable, OnDestroy, computed, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';


import { Observable, Subject, from, firstValueFrom, of, combineLatest, defer, distinctUntilChanged, forkJoin, merge, NEVER, throwError, timer } from 'rxjs';
import { StripeRole } from '../models/stripe-role.model';
import { User } from '@sports-alliance/sports-lib';
import { catchError, filter, finalize, map, take, takeUntil, switchMap, share, shareReplay, retry, startWith, tap, timeout } from 'rxjs/operators';
import { Auth, authState, user } from 'app/firebase/auth';
import type { FirebaseUserType } from 'app/firebase/auth';
import { HttpClient } from '@angular/common/http';
import { AppUserInterface, AppUserServiceMetaInterface, AppUserSettingsInterface } from '../models/app-user.interface';
import { AppUserAccess } from '../helpers/user-access.helper';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { AppWindowService } from './app.window.service';
import { LoggerService } from './logger.service';
import { AppCheckReadinessService } from './app-check-readiness.service';
import { AppCheckDiagnosticsService } from './app-check-diagnostics.service';
import type { AppCheckOperationAttempt } from './app-check-diagnostics.service';
import { AppCheckFailureDetails, appCheckFailureDetails } from '../helpers/app-check-error.helper';
import { ConnectionOwnerChanged, watchConnectionMetadata } from './connection-metadata';
import { AccountStartupDiagnostics, AccountStartupStage, ProfileDocumentKind } from '../helpers/account-startup-diagnostics.helper';
import { mergeUserProfileDocuments, UserProfileVerificationService } from './user-profile-verification.service';
import { Firestore, type DocumentReference, doc, docData, setDoc, updateDoc, runTransaction } from 'app/firebase/firestore';
import { AppFunctionsService } from './app.functions.service';
import { FunctionName } from '@shared/functions-manifest';
import { googleHealthRedirectUri } from '@shared/google-health';
import { isAndroidBeta } from '../../environments/android-beta-profile';
import {
  GarminHealthSyncAvailabilityResponse,
  SleepBackfillQueueResponse,
  SleepBackfillDateRange,
  SuuntoHealthSyncAvailabilityResponse,
} from '@shared/sleep-backfill';
import { ActivitySyncRouteId } from '@shared/activity-sync-routes';
import { HistoricalSendRequest, HistoricalSendResponse } from '@shared/historical-activity-send';
import { RouteDeliverySyncRouteId } from '@shared/route-delivery-sync-routes';
import { buildSuuntoServiceConnectionViewModel, SuuntoServiceConnectionViewModel } from '../helpers/suunto-service-connection.helper';
import {
  buildSuuntoRouteCatchUpPromptSource,
  getSuuntoConnectedProviderUserIds,
  getSuuntoRouteCatchUpDateForConnectedProviders,
} from '../helpers/suunto-route-catch-up.helper';
import {
  buildGarminRoutePermissionPromptSource,
} from '../helpers/garmin-route-permission.helper';
import {
  GARMIN_ROUTE_SEND_REQUIRED_PERMISSIONS,
  getConnectedGarminProviderUserIds,
  getGarminProviderUserIdFromTokenLike,
  getMissingGarminPermissionsForTokenLike,
  hasConnectedGarminToken,
  selectPreferredGarminTokenLike,
} from '@shared/garmin-service-token';
import {
  isDisconnectPendingServiceConnection,
  isReconnectRequiredServiceConnection,
  SERVICE_DISCONNECT_RETRY_BLOCKERS,
  SERVICE_DISCONNECT_RETRY_REASON,
  serviceConnectionAccountsFromMeta,
  type ServiceOAuthCompletionResult,
  type ServiceDisconnectRetryDetails,
  type ServiceConnectionAccountProjection,
} from '@shared/service-connection';
import { CONNECTION_HISTORY_DEFAULT_RANGE, type ConnectionHistoryRangePreset } from '@shared/connection-history';
import {
  getUserLegalAgreementsPath,
  OPTIONAL_USER_LEGAL_CONSENT_FIELDS,
  REQUIRED_USER_LEGAL_AGREEMENT_FIELDS,
  USER_LEGAL_AGREEMENT_FIELDS,
} from '@shared/user-profile-firestore';

const SERVICE_DISCONNECT_RETRY_GRACE_MS = 2_000;
const SERVICE_DISCONNECT_MAX_CLIENT_RETRY_WINDOW_MS = 2 * 60 * 1000;
const SERVICE_DISCONNECT_INITIAL_RETRY_DELAY_MS = 1_000;
const SERVICE_DISCONNECT_MAX_RETRY_DELAY_MS = 15_000;

function getTokenRefreshDisconnectRetryDetails(error: unknown): ServiceDisconnectRetryDetails | null {
  const callableError = error as { code?: unknown; details?: unknown } | null;
  const code = typeof callableError?.code === 'string' ? callableError.code : '';

  if (code !== 'unavailable' && code !== 'functions/unavailable') return null;

  const details = callableError?.details as Partial<ServiceDisconnectRetryDetails> | null;

  if (
    details?.reason !== SERVICE_DISCONNECT_RETRY_REASON
    || details.blocker !== SERVICE_DISCONNECT_RETRY_BLOCKERS.TokenRefresh
  ) return null;

  const retryAt = Number(details.retryAt);
  const retryDeadlineAt = Number(details.retryDeadlineAt);

  if (!Number.isFinite(retryAt) || !Number.isFinite(retryDeadlineAt)) return null;

  return {
    reason: SERVICE_DISCONNECT_RETRY_REASON,
    blocker: SERVICE_DISCONNECT_RETRY_BLOCKERS.TokenRefresh,
    retryAt,
    retryDeadlineAt,
  };
}

export const ACTIVITY_SERVICE_CONNECTION_NAMES = [
  ServiceNames.GarminAPI,
  ServiceNames.SuuntoApp,
  ServiceNames.COROSAPI,
  ServiceNames.WahooAPI,
] as const;

export type ActivityServiceConnectionName = typeof ACTIVITY_SERVICE_CONNECTION_NAMES[number];

export type ActivityServiceConnectionState = Record<ActivityServiceConnectionName, boolean>;

export interface ActivitySyncBackfillFailedEvent {
  eventID: string;
  reason: string;
  message: string;
}

export interface ActivitySyncBackfillSummary {
  scanned: number;
  sourceActivityCount?: number;
  queued: number;
  skippedByReason: Record<string, number>;
  failedCount: number;
  failedEvents: ActivitySyncBackfillFailedEvent[];
}

export interface RouteDeliverySyncBackfillFailedRoute {
  routeID: string;
  reason: string;
  message: string;
}

export interface RouteDeliverySyncBackfillSummary {
  scanned: number;
  queued: number;
  skippedByReason: Record<string, number>;
  failedCount: number;
  failedRoutes: RouteDeliverySyncBackfillFailedRoute[];
}

export interface RouteSyncCatchUpSummary {
  queuedCount: number;
  skippedCount: number;
  failureCount: number;
  failedProviderCount?: number;
  totalCount: number;
}

export interface COROSBindingStateResult {
  status: 'bound' | 'unbound' | 'stale';
  bound: boolean | null;
  checkedAt?: number;
  retryAt?: number;
}

export interface SuuntoRouteCatchUpPromptContext {
  connectionView: SuuntoServiceConnectionViewModel;
  serviceMeta: AppUserServiceMetaInterface | null;
  didLastRouteImport: Date | null;
  promptSource: string | null;
  connectedProviderUserIds: string[];
}

export interface GarminRouteSendContext {
  connected: boolean;
  reconnectRequired: boolean;
  missingPermissions: string[];
  providerUserId: string | null;
  providerStates: GarminRouteSendProviderState[];
  serviceMeta: AppUserServiceMetaInterface | null;
  permissionPromptSource: string | null;
}

export interface GarminRouteSendProviderState {
  providerUserId: string;
  permissionsLoaded: boolean;
  missingPermissions: string[];
}

interface UserProfileReadOptions {
  requireCompleteProfile?: boolean;
  waitForServer?: boolean;
  onDocumentReady?: (kind: ProfileDocumentKind) => void;
}

export type AppUserProfileReadState =
  | { status: 'initializing' }
  | { status: 'signed-out' }
  | { status: 'loading'; uid: string }
  | { status: 'recovering'; uid: string; attempt: number; code: string | null; appCheckFailure?: AppCheckFailureDetails }
  | { status: 'ready'; uid: string; profileExists: boolean }
  | { status: 'error'; uid: string; code: string | null; appCheckFailure?: AppCheckFailureDetails };

const PROFILE_READ_ACTIONABLE_RETRY_ATTEMPT = 4;

export function isActionableProfileReadState(state: AppUserProfileReadState): boolean {
  return state.status === 'error'
    || (state.status === 'recovering'
      && (state.code === 'deadline-exceeded' || state.attempt >= PROFILE_READ_ACTIONABLE_RETRY_ATTEMPT));
}

interface AuthenticatedUserProfile {
  firebaseUser: FirebaseUserType;
  dbUser: AppUserInterface | null;
  readGeneration: number;
  diagnosticAttempt: AppCheckOperationAttempt | undefined;
}

interface MergedAuthenticatedUser {
  user: AppUserInterface | null;
  readGeneration: number | null;
  publicationGeneration: number | null;
}


/**
 * Service for managing user data, subscription roles, and settings.
 * Handles merging Firebase Authentication data with Firestore user profiles.
 * Provides reactive signals for user state across the application.
 */
@Injectable({
  providedIn: 'root',
})
export class AppUserService implements OnDestroy {
  private static readonly authManagedDateFields = [
    'creationDate',
    'lastSignInDate',
  ];
  private static readonly transientReadRetryDelayMs = 750;
  private static readonly transientReadRetryMaxDelayMs = 10000;
  private static readonly transientReadRetryCount = 4;
  private static readonly profileReadServerTimeoutMs = 10000;

  private firestore = inject(Firestore);
  private auth = inject(Auth);
  private functionsService = inject(AppFunctionsService);
  private logger = inject(LoggerService);
  private http = inject(HttpClient);
  private windowService = inject(AppWindowService);
  private readonly appCheckReadiness = inject(AppCheckReadinessService);
  private readonly appCheckDiagnostics = inject(AppCheckDiagnosticsService);
  private readonly profileVerification = inject(UserProfileVerificationService);
  private readonly startupDiagnostics = new AccountStartupDiagnostics((message, context) => this.logger.captureMessage(message, context));
  private readonly destroyed$ = new Subject<void>();
  private readonly profileReload$ = new Subject<boolean>();
  private profileRecoveryPromise: Promise<boolean> | null = null;
  private usersWithIncompleteProfileReads = new Set<string>();
  private profileReadGeneration = 0;
  private profilePublicationGeneration = 0;
  private lastPublishedProfileRead: { uid: string; generation: number } | null = null;
  private readonly pendingConnectionChecks = new Map<ServiceNames, {
    owner: FirebaseUserType;
    read$: Observable<AppUserServiceMetaInterface | undefined>;
  }>();
  private readonly corosBindingStateRequests = new Map<string, Promise<COROSBindingStateResult>>();
  private readonly profileReadStateSignal = signal<AppUserProfileReadState>({ status: 'initializing' });

  public readonly profileReadState = this.profileReadStateSignal.asReadonly();
  public readonly profileReadState$ = toObservable(this.profileReadStateSignal);
  public readonly isProfileReadBlocking = computed(() => {
    const status = this.profileReadStateSignal().status;

    return status === 'initializing' || status === 'loading' || status === 'recovering' || status === 'error';
  });
  public readonly hasActionableProfileReadFailure = computed(() =>
    isActionableProfileReadState(this.profileReadStateSignal())
  );

  private readonly authenticatedUserProfile$ = authState(this.auth).pipe(
    distinctUntilChanged((previous, current) => previous?.uid === current?.uid),
    switchMap((firebaseUser): Observable<AuthenticatedUserProfile | null> => {
      this.startupDiagnostics.reset();

      // This stream starts before the constructor's logging subscription. Establish the generation
      // before profile credential requests, including an already restored synchronous Auth snapshot.
      try {
        this.appCheckDiagnostics.setAuthState(firebaseUser ? 'signed-in' : 'signed-out');
      } catch { /* Keep the existing Auth/profile stream independent of telemetry. */ }

      if (!firebaseUser) {
        this.usersWithIncompleteProfileReads.clear();
        this.lastPublishedProfileRead = null;
        this.profileReadStateSignal.set({ status: 'signed-out' });

        return of(null);
      }

      return this.profileReload$.pipe(
        startWith(false),
        switchMap(forceRefresh => {
          this.beginProfileRead(firebaseUser.uid);
          let diagnosticAttempt: AppCheckOperationAttempt | undefined;

          try { diagnosticAttempt = this.appCheckDiagnostics.beginOperation(); } catch { /* Diagnostics must not gate profile reads. */ }

          return this.getUserProfileWithAuthRetry(firebaseUser, forceRefresh).pipe(
            tap(() => {
              this.markIncompleteProfileRead(firebaseUser.uid);
              this.profileReadStateSignal.set({ status: 'loading', uid: firebaseUser.uid });
            }),
            map((dbUser) => ({
              firebaseUser,
              dbUser,
              readGeneration: ++this.profileReadGeneration,
              diagnosticAttempt,
            })),
            catchError((error) => {
              const code = this.getErrorCode(error);
              this.markIncompleteProfileRead(firebaseUser.uid);
              const appCheckFailure = appCheckFailureDetails(error);
              this.profileReadStateSignal.set({
                status: 'error', uid: firebaseUser.uid, code,
                ...(appCheckFailure ? { appCheckFailure } : {}),
              });

              if (appCheckFailure) {
                this.trackAppCheckProfileOutcome('blocked', diagnosticAttempt, error);
                // The App Check observer/readiness boundary owns the safe, deduplicated report.
                this.logger.warn('[AppUserService] Browser verification blocked profile loading.', appCheckFailure);
              } else {
                this.logger.error('[AppUserService] User profile loading stopped after a non-recoverable error', {
                  uid: firebaseUser.uid,
                  code,
                }, error);
              }

              return of(null);
            })
          );
        })
      );
    }),
    takeUntil(this.destroyed$),
    shareReplay(1)
  );

  private readonly mergedAuthenticatedUser$ = combineLatest([this.authenticatedUserProfile$, user(this.auth)]).pipe(
    switchMap(([profile, tokenUser]): Observable<MergedAuthenticatedUser> => {
      if (!profile || !tokenUser || profile.firebaseUser.uid !== tokenUser.uid) {
        return of({ user: null, readGeneration: null, publicationGeneration: null });
      }

      const profileGenerationAlreadyPublished = this.lastPublishedProfileRead?.uid === tokenUser.uid
        && this.lastPublishedProfileRead.generation === profile.readGeneration;

      if (profileGenerationAlreadyPublished && this.hasIncompleteProfileReads(tokenUser.uid)) {
        return NEVER;
      }

      return this.mergeClaimsWithAuthRetry(tokenUser, profile.dbUser, profile.readGeneration).pipe(
        // A newer verification/retry may be pending while this async claim
        // merge finishes. It must not reopen the profile gate with stale data.
        filter(() => profile.readGeneration === this.profileReadGeneration),
        map((mergedUser) => {
          if (this.hasIncompleteProfileReads(tokenUser.uid)) {
            this.profilePublicationGeneration += 1;
          }

          this.clearIncompleteProfileRead(tokenUser.uid);
          this.profileReadStateSignal.set({
            status: 'ready',
            uid: tokenUser.uid,
            profileExists: profile.dbUser !== null,
          });
          this.startupDiagnostics.ready();
          this.trackAppCheckProfileOutcome('succeeded', profile.diagnosticAttempt);
          this.lastPublishedProfileRead = {
            uid: tokenUser.uid,
            generation: profile.readGeneration,
          };

          return {
            user: mergedUser,
            readGeneration: profile.readGeneration,
            publicationGeneration: this.profilePublicationGeneration,
          };
        }),
        catchError((error) => {
          if (profile.readGeneration !== this.profileReadGeneration) {
            return NEVER;
          }

          const code = this.getErrorCode(error);
          this.markIncompleteProfileRead(tokenUser.uid);
          this.profileReadStateSignal.set({ status: 'error', uid: tokenUser.uid, code });
          this.logger.error('[AppUserService] User claim loading stopped after a non-recoverable error', {
            uid: tokenUser.uid,
            code,
          }, error);

          return of({ user: null, readGeneration: null, publicationGeneration: null });
        })
      );
    }),
    distinctUntilChanged((previous, current) => previous.readGeneration === current.readGeneration
      && previous.publicationGeneration === current.publicationGeneration
      && JSON.stringify(previous.user) === JSON.stringify(current.user)),
    takeUntil(this.destroyed$),
    shareReplay(1)
  );

  public readonly user$ = this.mergedAuthenticatedUser$.pipe(
    switchMap(({ user: mergedUser }) => {
      const expiry = mergedUser?.complimentaryProUntil;

      if (!expiry) return of(mergedUser);

      // The signed-in profile merge has already loaded these utilities.
      return from(loadUserSettingsUtilities()).pipe(
        switchMap(utilities => utilities.observeComplimentaryMembership(mergedUser, expiry))
      );
    }),
    shareReplay(1)
  );

  /**
   * Merges Firebase Auth User claims (stripeRole, gracePeriodUntil) with Firestore database data.
   * Also handles force-refreshing the ID token if claims are outdated.
   */
  private async mergeClaims(firebaseUser: FirebaseUserType, dbUser: AppUserInterface | null): Promise<AppUserInterface | null> {
    const tokenResult = await firebaseUser.getIdTokenResult();
    const claims = tokenResult.claims;
    const stripeRole = (claims['stripeRole'] as StripeRole) || null;
    const gracePeriodUntil = (claims['gracePeriodUntil'] as number) || null;
    const isAdmin = claims['admin'] === true;
    const impersonatedBy = claims['impersonatedBy'];

    const authCreationDate = firebaseUser.metadata?.creationTime
      ? new Date(firebaseUser.metadata.creationTime)
      : null;

    const authLastSignInDate = firebaseUser.metadata?.lastSignInTime
      ? new Date(firebaseUser.metadata.lastSignInTime)
      : authCreationDate;

    const settingsUtilities = await loadUserSettingsUtilities();
    const defaultNewUserSettings = settingsUtilities.fillMissingAppSettings({} as any);
    defaultNewUserSettings.dashboardSettings.today = defaultDashboardTodaySettings();
    defaultNewUserSettings.appSettings = {
      ...defaultNewUserSettings.appSettings,
      unitSetupCompleted: false,
      dashboardChartLibrarySeen: newDashboardChartLibrarySeen(),
    };

    // Use the current DB user or create a synthetic one only for a server-confirmed missing profile.
    const identity: AppUserInterface = dbUser ? { ...dbUser } : {
      uid: firebaseUser.uid,
      email: firebaseUser.email,
      displayName: firebaseUser.displayName,
      photoURL: firebaseUser.photoURL,
      emailVerified: firebaseUser.emailVerified,
      settings: defaultNewUserSettings,
      acceptedPrivacyPolicy: false,
      acceptedDataPolicy: false,
      acceptedTrackingPolicy: false,
      acceptedDiagnosticsPolicy: true,
      creationDate: authCreationDate ?? new Date(),
      lastSignInDate: authLastSignInDate ?? authCreationDate ?? new Date()
    } as any;

    // Prioritize Claims for role and grace period, but fallback to DB data if claims are missing
    identity.uid = firebaseUser.uid;
    identity.email ??= firebaseUser.email;
    identity.displayName ??= firebaseUser.displayName;
    identity.photoURL ??= firebaseUser.photoURL;
    identity.emailVerified ??= firebaseUser.emailVerified;

    if (authCreationDate) {
      identity.creationDate = authCreationDate;
    }

    if (authLastSignInDate) {
      identity.lastSignInDate = authLastSignInDate;
    }

    if (stripeRole) {
      identity.stripeRole = stripeRole;
    }

    if (gracePeriodUntil) {
      identity.gracePeriodUntil = gracePeriodUntil;
    }

    if (isAdmin) {
      identity.admin = true;
    }

    if (typeof impersonatedBy === 'string' && impersonatedBy.length > 0) {
      identity.impersonatedBy = impersonatedBy;
    } else {
      delete identity.impersonatedBy;
    }

    // Check for force-refresh (if DB was updated more recently than token issuance)
    const claimsUpdatedAt = identity.claimsUpdatedAt;

    if (claimsUpdatedAt) {
      const updatedAtDate = claimsUpdatedAt.toDate();
      const issuedAtSeconds = Number(claims['iat']);
      const issuedAtMilliseconds = Number.isFinite(issuedAtSeconds) ? issuedAtSeconds * 1000 : null;

      if (issuedAtMilliseconds !== null && updatedAtDate.getTime() > issuedAtMilliseconds + 2000) {
        this.logger.log(`[AppUserService] Refreshing token for ${firebaseUser.uid}...`);

        try {
          await firebaseUser.getIdToken(true);
          const freshToken = await firebaseUser.getIdTokenResult();
          const freshStripeRole = freshToken.claims['stripeRole'] as StripeRole;
          const freshGracePeriodUntil = freshToken.claims['gracePeriodUntil'] as number;

          if (freshStripeRole) {
            identity.stripeRole = freshStripeRole;
          }

          if (freshGracePeriodUntil) {
            identity.gracePeriodUntil = freshGracePeriodUntil;
          }
        } catch (e) {
          this.logger.error('[AppUserService] Token refresh failed', e);
        }
      }
    }

    if (identity.stripeRole) identity.stripeRole = withoutRetiredBasicRole(identity.stripeRole);

    return identity;
  }

  private mergeClaimsWithAuthRetry(
    firebaseUser: FirebaseUserType,
    dbUser: AppUserInterface | null,
    readGeneration: number
  ): Observable<AppUserInterface | null> {
    return defer(() => {
      if (readGeneration !== this.profileReadGeneration) return NEVER;

      // A promise that never settles does not reach retry/catchError. Bound
      // each attempt, including any token refresh performed while merging.
      return this.observeStartupStage('token-claims', () => from(this.mergeClaims(firebaseUser, dbUser)),
        AppUserService.profileReadServerTimeoutMs, () => Object.assign(new Error('Timed out loading account token claims.'), {
          code: 'deadline-exceeded',
        }));
    }).pipe(
      retry({
        count: AppUserService.transientReadRetryCount,
        delay: (error, retryCount) => {
          if (readGeneration !== this.profileReadGeneration) {
            return NEVER;
          }

          if (!this.isFirestoreTransientReadError(error) || this.auth.currentUser?.uid !== firebaseUser.uid) {
            return throwError(() => error);
          }

          const code = this.getErrorCode(error);

          const retryDelayMs = Math.min(
            AppUserService.transientReadRetryDelayMs * Math.pow(2, retryCount - 1),
            AppUserService.transientReadRetryMaxDelayMs
          );

          this.markIncompleteProfileRead(firebaseUser.uid);
          this.profileReadStateSignal.set({
            status: 'recovering',
            uid: firebaseUser.uid,
            attempt: retryCount,
            code,
          });
          this.logger.warn('[AppUserService] Retrying user claim merge after a recoverable auth failure.', {
            uid: firebaseUser.uid,
            code,
            retryCount,
            retryDelayMs,
          });

          return timer(retryDelayMs);
        }
      })
    );
  }

  private getUserProfileWithAuthRetry(firebaseUser: FirebaseUserType, forceRefresh = false): Observable<AppUserInterface | null> {
    let refreshCredentials = forceRefresh;

    const loadUserProfile = () => defer(() => {
      this.profileVerification.invalidatePendingRead(firebaseUser.uid);

      return forkJoin([
        this.observeStartupStage('auth-token', () => from(firebaseUser.getIdToken(refreshCredentials))),
        // App Check owns its 15-second deadline. A surrounding ten-second profile
        // timeout must not misclassify an unfinished verification as a Firestore failure.
        this.appCheckReadiness.isConfigured()
          ? this.observeStartupStage('browser-verification', () => from(this.appCheckReadiness.getToken(refreshCredentials)), 0)
          : of(undefined),
      ]).pipe(
        switchMap(() => this.readProfileWithWatchFallback(firebaseUser)),
        switchMap(({ profile, verified }) => {
          if (verified || !this.profileVerification.needsVerification(profile)) {
            this.profileVerification.invalidatePendingRead(firebaseUser.uid);

            return of(profile);
          }

          this.beginProfileRead(firebaseUser.uid);

          return this.observeStartupStage('profile-verification', () => from(this.profileVerification.verifyIfIncomplete(firebaseUser.uid, profile)));
        }),
      );
    });

    return loadUserProfile().pipe(
      retry({
        count: AppUserService.transientReadRetryCount,
        resetOnSuccess: true,
        delay: (error, retryCount) => {
          if (!this.isRecoverableProfileReadError(error)) {
            return throwError(() => error);
          }

          const code = this.getErrorCode(error);
          const appCheckFailure = appCheckFailureDetails(error);

          const retryDelayMs = Math.max(
            Math.min(
              AppUserService.transientReadRetryDelayMs * Math.pow(2, retryCount - 1),
              AppUserService.transientReadRetryMaxDelayMs
            ),
            // SDK duration strings round to the nearest second; add one second
            // so the retry cannot land just before the actual cooldown expires.
            appCheckFailure?.cooldown ? (appCheckFailure.retryAfterSeconds + 1) * 1000 : 0,
          );

          this.markIncompleteProfileRead(firebaseUser.uid);
          this.profileReadStateSignal.set({
            status: 'recovering',
            uid: firebaseUser.uid,
            attempt: retryCount,
            code,
            ...(appCheckFailure ? { appCheckFailure } : {}),
          });
          this.profileReadGeneration += 1;
          this.logger.warn('[AppUserService] Retrying authoritative user profile read.', {
            uid: firebaseUser.uid,
            code,
            retryCount,
            retryDelayMs,
          });

          refreshCredentials = this.isFirestoreAuthenticationReadError(error)
            || code?.startsWith('appCheck/') === true;

          return timer(retryDelayMs);
        }
      })
    );
  }

  public getStartupDiagnostics() { return this.startupDiagnostics.snapshot(); }

  private observeStartupStage<T>(
    stage: AccountStartupStage,
    operation: () => Observable<T>,
    deadlineMs = AppUserService.profileReadServerTimeoutMs,
    deadlineError = () => this.createProfileReadTimeoutError(),
  ): Observable<T> {
    return defer(() => {
      const attempt = this.startupDiagnostics.begin(stage);
      let result$ = defer(operation);

      if (deadlineMs > 0) result$ = result$.pipe(timeout({ first: deadlineMs, with: () => throwError(deadlineError) }));

      return result$.pipe(
        tap({ next: () => this.startupDiagnostics.complete(attempt), error: error => this.startupDiagnostics.failed(attempt, error) }),
        finalize(() => this.startupDiagnostics.cancel(attempt)),
      );
    });
  }

  private readProfileWithWatchFallback(firebaseUser: FirebaseUserType): Observable<{ profile: AppUserInterface | null; verified: boolean }> {
    return defer(() => {
      const attempt = this.startupDiagnostics.begin('profile-listener');
      let fallbackStarted = false;

      const watch$ = this.getUserByID(firebaseUser.uid, {
        requireCompleteProfile: true, waitForServer: true,
        onDocumentReady: kind => this.startupDiagnostics.documentReady(attempt, kind),
      }).pipe(
        tap({
          next: () => {
            // A newer listener result wins over a pending independent read, including
            // when both results are null. Do not share the superseded verification.
            if (fallbackStarted) this.profileVerification.invalidatePendingRead(firebaseUser.uid);
            fallbackStarted = false;
            this.startupDiagnostics.complete(attempt);
          },
          error: error => this.startupDiagnostics.failed(attempt, error),
        }),
        finalize(() => this.startupDiagnostics.cancel(attempt)),
        shareReplay({ bufferSize: 1, refCount: true }),
      );

      const fallback$ = timer(AppUserService.profileReadServerTimeoutMs).pipe(
        takeUntil(watch$),
        switchMap(() => {
          const error = this.createProfileReadTimeoutError();
          this.startupDiagnostics.failed(attempt, error);

          // If all documents arrived, the settings merge is stalled. Re-reading
          // Firestore cannot repair a stalled dynamic import.
          if (this.startupDiagnostics.snapshot().pendingProfileDocuments.length === 0) return throwError(() => error);
          fallbackStarted = true;

          return this.observeStartupStage('profile-verification', () => from(this.profileVerification.verifyIfIncomplete(firebaseUser.uid, null))).pipe(
            catchError(failure => this.getErrorCode(failure) === 'deadline-exceeded'
              ? throwError(() => Object.assign(new Error('Both account profile readers timed out. Please retry.'), { code: 'account/profile-read-timeout' }))
              : throwError(() => failure)),
            tap(() => this.startupDiagnostics.complete(attempt)),
          );
        }),
        // Keep the original live listener. A late snapshot cancels publication
        // of the fallback; later server updates continue through the same stream.
        takeUntil(watch$),
      );

      return merge(
        watch$.pipe(map(profile => ({ profile, verified: false }))),
        fallback$.pipe(map(profile => ({ profile, verified: true }))),
      );
    });
  }

  private isFirestorePermissionDenied(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code;

    return code === 'permission-denied' || code === 'firestore/permission-denied';
  }

  private isFirestoreAuthenticationReadError(error: unknown): boolean {
    const code = this.getErrorCode(error);

    return this.isFirestorePermissionDenied(error)
      || code === 'unauthenticated'
      || code === 'firestore/unauthenticated';
  }

  private isRecoverableProfileReadError(error: unknown): boolean {
    const appCheckFailure = appCheckFailureDetails(error);

    if (appCheckFailure) return appCheckFailure.retryable;

    return this.isFirestoreAuthenticationReadError(error)
      || this.isFirestoreTransientReadError(error);
  }

  private beginProfileRead(uid: string): void {
    this.profileReadGeneration += 1;
    this.markIncompleteProfileRead(uid);
    this.profileReadStateSignal.set({ status: 'loading', uid });
  }

  private trackAppCheckProfileOutcome(outcome: 'blocked' | 'succeeded', attempt: AppCheckOperationAttempt | undefined, error?: unknown): void {
    try {
      if (!attempt) return;

      if (outcome === 'blocked') this.appCheckDiagnostics.reportOperationBlocked(error, 'profile-load', attempt);
      else this.appCheckDiagnostics.reportOperationSucceeded('profile-load', attempt);
    } catch { /* Diagnostics cannot change profile recovery or the original error. */ }
  }

  public retryProfileRead(): Promise<boolean> {
    if (this.profileRecoveryPromise) {
      return this.profileRecoveryPromise;
    }

    const firebaseUser = this.auth.currentUser;

    if (!firebaseUser) {
      return Promise.resolve(false);
    }

    this.beginProfileRead(firebaseUser.uid);

    const recovery = firstValueFrom(combineLatest([
      authState(this.auth),
      this.profileReadState$,
    ]).pipe(
      filter(([currentUser, state]) => {
        if (!currentUser || currentUser.uid !== firebaseUser.uid) {
          return true;
        }

        // toObservable can still replay the previous signal value this turn.
        return state === this.profileReadStateSignal()
          && 'uid' in state && state.uid === firebaseUser.uid
          && (state.status === 'ready' || state.status === 'error');
      }),
      take(1),
      map(([currentUser, state]) => currentUser?.uid === firebaseUser.uid && state.status === 'ready'),
    )).finally(() => {
      if (this.profileRecoveryPromise === recovery) {
        this.profileRecoveryPromise = null;
      }
    });

    this.profileRecoveryPromise = recovery;
    this.profileReload$.next(true);

    return recovery;
  }

  private createProfileReadTimeoutError(): Error & { code: string } {
    return Object.assign(new Error('Timed out waiting for an authoritative user profile snapshot.'), {
      code: 'deadline-exceeded',
    });
  }

  private getErrorCode(error: unknown): string | null {
    const code = (error as { code?: unknown } | null)?.code;

    return typeof code === 'string' ? code : null;
  }

  private isFirestoreTransientReadError(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code;

    return code === 'unavailable'
      || code === 'firestore/unavailable'
      || code === 'deadline-exceeded'
      || code === 'firestore/deadline-exceeded'
      || code === 'aborted'
      || code === 'firestore/aborted'
      || code === 'cancelled'
      || code === 'firestore/cancelled'
      || code === 'unauthenticated'
      || code === 'firestore/unauthenticated'
      || code === 'network-request-failed'
      || code === 'auth/network-request-failed';
  }

  private markIncompleteProfileRead(userID: string | null | undefined): void {
    if (!userID) {
      return;
    }

    this.usersWithIncompleteProfileReads.add(userID);
  }

  private clearIncompleteProfileRead(userID: string | null | undefined): void {
    if (!userID) {
      return;
    }

    this.usersWithIncompleteProfileReads.delete(userID);
  }

  public hasIncompleteProfileReads(userID: string | null | undefined): boolean {
    if (!userID) {
      return false;
    }

    return this.usersWithIncompleteProfileReads.has(userID);
  }

  private buildFirestoreReadErrorContext(userID: string, path: string, error: unknown) {
    const authUID = this.auth.currentUser?.uid ?? null;
    const code = (error as { code?: unknown } | null)?.code;
    const message = (error as { message?: unknown } | null)?.message;

    return {
      userID,
      path,
      code: typeof code === 'string' ? code : null,
      message: typeof message === 'string' ? message : null,
      authUID,
      authUidMatchesRequestedUser: authUID === userID,
      projectID: this.firestore.app?.options?.projectId ?? null,
    };
  }

  private async logPermissionDeniedReadDiagnostics(userID: string, path: string, sourceError: unknown): Promise<void> {
    const currentUser = this.auth.currentUser;

    if (!currentUser) {
      this.logger.error('[AppUserService] Permission-denied diagnostics: no current auth user', {
        userID,
        path,
      }, sourceError);

      return;
    }

    try {
      const tokenResult = await currentUser.getIdTokenResult();
      const claims = tokenResult?.claims ?? {};

      this.logger.error('[AppUserService] Permission-denied diagnostics snapshot', {
        userID,
        path,
        authUID: currentUser.uid,
        authUidMatchesRequestedUser: currentUser.uid === userID,
        issuedAtTime: tokenResult?.issuedAtTime ?? null,
        authTime: tokenResult?.authTime ?? null,
        expirationTime: tokenResult?.expirationTime ?? null,
        claims: {
          admin: claims['admin'] === true,
          stripeRole: typeof claims['stripeRole'] === 'string' ? claims['stripeRole'] : null,
          impersonatedBy: typeof claims['impersonatedBy'] === 'string' ? claims['impersonatedBy'] : null,
        },
        claimKeys: Object.keys(claims).sort(),
      }, sourceError);
    } catch (diagnosticsError) {
      this.logger.error('[AppUserService] Failed to capture permission-denied diagnostics snapshot', {
        userID,
        path,
      }, diagnosticsError);
    }
  }

  private logUserSubDocumentReadError(docLabel: 'legal' | 'system' | 'settings', userID: string, path: string, error: unknown): void {
    const errorContext = this.buildFirestoreReadErrorContext(userID, path, error);
    this.logger.error(`[AppUserService] Error fetching ${docLabel} doc`, errorContext, error);

    if (this.isFirestorePermissionDenied(error)) {
      void this.logPermissionDeniedReadDiagnostics(userID, path, error);
    }
  }

  private async retryCurrentUserFirestoreWriteAfterPermissionDenied<T>(
    userID: string,
    write: () => Promise<T>
  ): Promise<T> {
    try {
      return await write();
    } catch (error) {
      const currentUser = this.auth.currentUser;

      if (!this.isFirestorePermissionDenied(error) || currentUser?.uid !== userID) {
        throw error;
      }

      await currentUser.getIdToken(true);

      return write();
    }
  }

  private setLegalAgreementsWithAuthRetry(
    userID: string,
    legalUpdates: Partial<Record<typeof AppUserService.legalFields[number], boolean>>
  ): Promise<void> {
    const legalDoc = doc(this.firestore, getUserLegalAgreementsPath(userID));

    return this.retryCurrentUserFirestoreWriteAfterPermissionDenied(
      userID,
      () => setDoc(legalDoc, legalUpdates, { merge: true })
    );
  }

  public readonly user = toSignal(this.user$, { initialValue: null });

  public readonly stripeRoleSignal = computed(() => this.user()?.stripeRole || null);
  public readonly isAdminSignal = computed(() => this.user()?.admin === true);
  public readonly isProSignal = computed(() => AppUserAccess.hasProAccess(this.user(), this.isAdminSignal()));

  public readonly isGracePeriodActiveSignal = computed(() => AppUserAccess.isGracePeriodActive(this.user()));
  public readonly hasPaidAccessSignal = computed(() => AppUserAccess.hasPaidAccessUser(this.user(), this.isAdminSignal()));
  public readonly hasProAccessSignal = computed(() => AppUserAccess.hasProAccess(this.user(), this.isAdminSignal()));

  public readonly gracePeriodUntil = computed(() => {
    const user = this.user();

    if (!user) return null;
    const gracePeriodUntil = user.gracePeriodUntil;

    if (!gracePeriodUntil) return null;

    // Handle Firestore Timestamp
    if (
      typeof gracePeriodUntil === 'object'
      && 'toDate' in gracePeriodUntil
      && typeof gracePeriodUntil.toDate === 'function'
    ) {
      return gracePeriodUntil.toDate();
    }

    // Handle seconds/nanoseconds object
    if (
      typeof gracePeriodUntil === 'object'
      && 'seconds' in gracePeriodUntil
      && typeof gracePeriodUntil.seconds === 'number'
    ) {
      return new Date(gracePeriodUntil.seconds * 1000);
    }

    // Handle Date or number
    if (gracePeriodUntil instanceof Date) {
      return gracePeriodUntil;
    }

    if (typeof gracePeriodUntil === 'number') {
      return new Date(gracePeriodUntil);
    }

    return null;
  });

  public async getSubscriptionRole(): Promise<StripeRole | null> {
    const user = await this.getCurrentUserForAccessCheck();

    return user?.stripeRole || null;
  }

  public async isPro(): Promise<boolean> {
    const user = await this.getCurrentUserForAccessCheck();
    const isAdmin = user?.admin === true;

    return AppUserAccess.hasProAccess(user, isAdmin);
  }

  public async hasProAccess(): Promise<boolean> {
    return this.isPro();
  }

  public async hasPaidAccess(): Promise<boolean> {
    const user = await this.getCurrentUserForAccessCheck();
    const isAdmin = user?.admin === true;

    return AppUserAccess.hasPaidAccessUser(user, isAdmin);
  }

  private async getCurrentUserForAccessCheck(): Promise<AppUserInterface | null> {
    const [firebaseUser, appUser, profileReadState] = await firstValueFrom(
      combineLatest([
        authState(this.auth),
        this.user$.pipe(startWith(null)),
        this.profileReadState$,
      ]).pipe(
        filter(([currentFirebaseUser, currentAppUser, currentProfileReadState]) => {
          if (!currentFirebaseUser) {
            return true;
          }

          const profileStateMatchesUser = 'uid' in currentProfileReadState
            && currentProfileReadState.uid === currentFirebaseUser.uid;

          if (profileStateMatchesUser && isActionableProfileReadState(currentProfileReadState)) {
            return true;
          }

          return currentProfileReadState.status === 'ready'
            && currentProfileReadState.uid === currentFirebaseUser.uid
            && !!currentAppUser
            && currentAppUser.uid === currentFirebaseUser.uid
            && !this.hasIncompleteProfileReads(currentFirebaseUser.uid);
        }),
        take(1)
      )
    );

    const hasActionableProfileFailure = !!firebaseUser
      && 'uid' in profileReadState
      && profileReadState.uid === firebaseUser.uid
      && isActionableProfileReadState(profileReadState);

    if (!firebaseUser || hasActionableProfileFailure || appUser?.uid !== firebaseUser.uid) {
      return null;
    }

    return appUser;
  }

  private static readonly requiredLegalFields = REQUIRED_USER_LEGAL_AGREEMENT_FIELDS;

  private static readonly optionalLegalConsentFields = OPTIONAL_USER_LEGAL_CONSENT_FIELDS;

  public static readonly legalFields = USER_LEGAL_AGREEMENT_FIELDS;



  constructor() {
    authState(this.auth).pipe(takeUntil(this.destroyed$)).subscribe((user) => {
      if (user) {
        this.logger.setUser({ id: user.uid, email: user.email || undefined });
        void user.getIdTokenResult()
          .then((token) => {
            const role = token.claims['stripeRole'] as string;

            if (role) {
              this.logger.setTag("subscription_role", role);
            }
          })
          .catch((error) => {
            this.logger.warn('[AppUserService] Failed to resolve auth token claims for logging context', error);
          });
      } else {
        this.logger.setUser(null);
        this.logger.setTag("subscription_role", "anonymous");
      }
    });
  }

  public getUserByID(userID: string, options: UserProfileReadOptions = {}): Observable<AppUserInterface | null> {
    const userDoc = doc(this.firestore, 'users', userID) as any;
    const legalAgreementsPath = getUserLegalAgreementsPath(userID);
    const legalDoc = doc(this.firestore, legalAgreementsPath) as any;
    const systemDoc = doc(this.firestore, `users/${userID}/system/status`) as any;
    const settingsDoc = doc(this.firestore, `users/${userID}/config/settings`) as any;
    const snapshotOptions = options.waitForServer ? { waitForServer: true } : undefined;

    const documentReady = (kind: ProfileDocumentKind) => <T>(source: Observable<T>): Observable<T> => source.pipe(tap(() => {
      try { options.onDocumentReady?.(kind); } catch { /* Diagnostics never gate a document read. */ }
    }));

    return combineLatest({
      user: (docData(userDoc, snapshotOptions) as Observable<AppUserInterface | null>).pipe(
        documentReady('user'),
        catchError((err) => throwError(() => err))
      ),
      legal: (docData(legalDoc, snapshotOptions) as Observable<Record<string, unknown>>).pipe(
        documentReady('legal'),
        catchError((err) => {
          if (options.requireCompleteProfile) {
            return throwError(() => err);
          }

          this.logUserSubDocumentReadError('legal', userID, legalAgreementsPath, err);

          return of({});
        })
      ),
      system: (docData(systemDoc, snapshotOptions) as Observable<Record<string, unknown>>).pipe(
        documentReady('system'),
        catchError((err) => {
          if (options.requireCompleteProfile) {
            return throwError(() => err);
          }

          this.logUserSubDocumentReadError('system', userID, `users/${userID}/system/status`, err);

          return of({});
        })
      ),
      settings: (docData(settingsDoc, snapshotOptions) as Observable<Record<string, unknown>>).pipe(
        documentReady('settings'),
        catchError((err) => {
          if (options.requireCompleteProfile) {
            return throwError(() => err);
          }

          this.logUserSubDocumentReadError('settings', userID, `users/${userID}/config/settings`, err);

          return of({});
        })
      )
    }).pipe(
      distinctUntilChanged((prev, curr) => JSON.stringify(prev) === JSON.stringify(curr)),
      switchMap(documents => from(mergeUserProfileDocuments(userID, documents))));
  }

  public async createOrUpdateUser(user: AppUserInterface, options: { completeOnboarding?: boolean } = {}) {
    if (this.hasIncompleteProfileReads(user?.uid)) {
      throw new Error('Cannot create or update user while the authoritative profile read is incomplete.');
    }

    if (!user.acceptedPrivacyPolicy || !user.acceptedDataPolicy) {
      throw new Error('User has not accepted privacy or data policy');
    }

    if (options.completeOnboarding && user.acceptedTos !== true) {
      throw new Error('User has not accepted terms of service');
    }

    // We must split writes for creation: 
    // 1. Write legal first (critical)
    await this.acceptPolicies(user);

    // 2. Write rest of user
    if (options.completeOnboarding) return this.updateUser(user, options);

    return this.updateUser(user);
  }

  public async acceptPolicies(policies: Partial<AppUserInterface>) {
    if (this.hasIncompleteProfileReads(policies?.uid)) {
      throw new Error('Cannot update legal consent while the authoritative profile read is incomplete.');
    }

    const dataToWrite: Partial<Record<typeof AppUserService.legalFields[number], boolean>> = {};
    let hasChanges = false;

    AppUserService.requiredLegalFields.forEach(field => {
      if (policies[field] === true) {
        dataToWrite[field] = true;
        hasChanges = true;
      }
    });

    AppUserService.optionalLegalConsentFields.forEach(field => {
      const value = policies[field];

      if (typeof value === 'boolean') {
        dataToWrite[field] = value;
        hasChanges = true;
      }
    });

    if (hasChanges) {
      // Use set with merge true to allow "upsert" of the agreements doc
      await this.setLegalAgreementsWithAuthRetry(`${policies.uid}`, dataToWrite);
    }
  }

  public getServiceToken(
    user: User,
    serviceName: ServiceNames,
  ): Observable<ServiceConnectionAccountProjection[]> {
    switch (serviceName) {
      default:
        throw new Error(`Not implemented for service ${serviceName}`);
      case ServiceNames.COROSAPI:
      case ServiceNames.SuuntoApp:
      case ServiceNames.GarminAPI:
      case ServiceNames.GoogleHealthAPI:
      case ServiceNames.WahooAPI:
        return this.getUserMetaForService(user, serviceName).pipe(
          map(serviceMeta => serviceConnectionAccountsFromMeta(serviceMeta,
            serviceName === ServiceNames.WahooAPI || serviceName === ServiceNames.GoogleHealthAPI)),
          catchError(() => of([])),
        );
    }
  }

  public watchHasAnyActivityServiceConnection(user: User | null | undefined): Observable<boolean> {
    return this.watchActivityServiceConnectionState(user).pipe(
      map(connectionState => ACTIVITY_SERVICE_CONNECTION_NAMES.some(serviceName => connectionState[serviceName])),
      distinctUntilChanged(),
    );
  }

  private hasConnectedActivityServiceToken(
    serviceName: ActivityServiceConnectionName,
    tokens: unknown,
    serviceMeta?: AppUserServiceMetaInterface,
  ): boolean {
    if (!Array.isArray(tokens) || tokens.length === 0) {
      return false;
    }

    if (serviceName === ServiceNames.SuuntoApp) {
      return getSuuntoConnectedProviderUserIds(tokens).length > 0;
    }

    if (serviceName === ServiceNames.GarminAPI) {
      return hasConnectedGarminToken(tokens);
    }

    if (serviceName === ServiceNames.COROSAPI) {
      const connectedOpenIds = tokens
        .map(token => {
          const account = token as { providerUserId?: unknown; openId?: unknown } | null;

          return `${account?.providerUserId || account?.openId || ''}`.trim();
        })
        .filter(Boolean);

      const pinnedOpenId = `${serviceMeta?.providerUserId || ''}`.trim();

      return pinnedOpenId
        ? connectedOpenIds.includes(pinnedOpenId)
        : connectedOpenIds.length > 0;
    }

    return true;
  }

  public watchActivityServiceConnectionState(user: User | null | undefined): Observable<ActivityServiceConnectionState> {
    const uid = `${user?.uid || ''}`.trim();

    if (!uid || !user) {
      return of(this.createEmptyActivityServiceConnectionState());
    }

    return combineLatest(ACTIVITY_SERVICE_CONNECTION_NAMES.map(serviceName => (
      combineLatest([
        this.getServiceToken(user, serviceName),
        this.getUserMetaForService(user, serviceName),
      ]).pipe(
        map(([tokens, serviceMeta]) => (
          !isDisconnectPendingServiceConnection(serviceMeta)
          && !isReconnectRequiredServiceConnection(serviceMeta)
          && this.hasConnectedActivityServiceToken(serviceName, tokens, serviceMeta)
        )),
        catchError(error => {
          this.logger.warn('[AppUserService] Failed to read activity service connection state', {
            userID: uid,
            serviceName,
          }, error);

          return of(false);
        })
      )
    ))).pipe(
      map(connectionStates => ACTIVITY_SERVICE_CONNECTION_NAMES.reduce<ActivityServiceConnectionState>((state, serviceName, index) => ({
        ...state,
        [serviceName]: connectionStates[index] === true,
      }), this.createEmptyActivityServiceConnectionState())),
      distinctUntilChanged((previous, current) => (
        ACTIVITY_SERVICE_CONNECTION_NAMES.every(serviceName => previous[serviceName] === current[serviceName])
      )),
    );
  }

  public async updateActivitySyncRouteSettings(
    user: AppUserInterface,
    routeSettings: Partial<Record<ActivitySyncRouteId, boolean>>,
  ): Promise<void> {
    const uid = `${user?.uid || ''}`.trim();

    if (!uid) {
      throw new Error('Cannot update activity sync route settings without a user.');
    }

    if (this.hasIncompleteProfileReads(uid)) {
      throw new Error('Cannot update activity sync route settings until user settings finish loading.');
    }

    const activitySyncRoutes = Object.entries(routeSettings)
      .reduce<Partial<Record<ActivitySyncRouteId, { enabled: boolean }>>>((updates, [routeID, enabled]) => {
        updates[routeID as ActivitySyncRouteId] = { enabled: enabled === true };

        return updates;
      }, {});

    if (Object.keys(activitySyncRoutes).length === 0) {
      return;
    }

    await this.updateUserProperties(user, {
      settings: {
        serviceSyncSettings: {
          activitySyncRoutes,
        },
      },
    });

    this.applyActivitySyncRouteSettingsToUser(user, activitySyncRoutes);
  }

  public async updateRouteDeliverySyncRouteSettings(
    user: AppUserInterface,
    routeSettings: Partial<Record<RouteDeliverySyncRouteId, boolean>>,
  ): Promise<void> {
    const uid = `${user?.uid || ''}`.trim();

    if (!uid) {
      throw new Error('Cannot update route delivery sync route settings without a user.');
    }

    if (this.hasIncompleteProfileReads(uid)) {
      throw new Error('Cannot update route delivery sync route settings until user settings finish loading.');
    }

    const routeDeliverySyncRoutes = Object.entries(routeSettings)
      .reduce<Partial<Record<RouteDeliverySyncRouteId, { enabled: boolean }>>>((updates, [routeID, enabled]) => {
        updates[routeID as RouteDeliverySyncRouteId] = { enabled: enabled === true };

        return updates;
      }, {});

    if (Object.keys(routeDeliverySyncRoutes).length === 0) {
      return;
    }

    await this.updateUserProperties(user, {
      settings: {
        serviceSyncSettings: {
          routeDeliverySyncRoutes,
        },
      },
    });

    this.applyRouteDeliverySyncRouteSettingsToUser(user, routeDeliverySyncRoutes);
  }

  public getUserMetaForService(
    user: Pick<User, 'uid'>,
    serviceName: ServiceNames,
    options?: { waitForServer: boolean },
  ): Observable<AppUserServiceMetaInterface | undefined> {
    const uid = user.uid;
    // SAFETY: Each provider key addresses its server-owned metadata projection under the current user.
    const metaDoc = doc(this.firestore, 'users', uid, 'meta', serviceName) as DocumentReference<AppUserServiceMetaInterface>;

    if (!options?.waitForServer) return docData(metaDoc);

    return defer(() => {
      const owner = this.auth.currentUser;

      const assertCurrent = () => {
        if (!owner || owner.uid !== uid || this.auth.currentUser !== owner) {
          throw new ConnectionOwnerChanged();
        }
      };

      return watchConnectionMetadata(
        serviceName,
        onSnapshotMetadata => docData(metaDoc, { waitForServer: true, onSnapshotMetadata }).pipe(tap(() => assertCurrent())),
        () => {
          assertCurrent();

          return this.verifyConnectionMetadata(owner, serviceName, assertCurrent);
        },
        this.logger,
      );
    });
  }

  private verifyConnectionMetadata(
    owner: FirebaseUserType,
    provider: ServiceNames,
    assertCurrent: () => void,
  ): Observable<AppUserServiceMetaInterface | undefined> {
    // The account panel and a tool may be open together. Share only the pending
    // request for this exact session, never an old result or a previous retry.
    const pending = this.pendingConnectionChecks.get(provider);

    if (pending?.owner === owner) return pending.read$;

    // As with account verification, use the same Firebase app but bypass the watch and local cache.
    const read$ = from(import('firebase/firestore/lite')).pipe(
      switchMap(({ getFirestore, doc, getDoc }) => {
        assertCurrent();

        return getDoc(doc(getFirestore(this.firestore.app), 'users', owner.uid, 'meta', provider));
      }),
      map(snapshot => {
        assertCurrent();

        // SAFETY: The Lite reference uses the same owner and provider metadata path as the typed listener.
        return snapshot.data() as AppUserServiceMetaInterface | undefined;
      }),
      finalize(() => {
        if (this.pendingConnectionChecks.get(provider)?.read$ === read$) this.pendingConnectionChecks.delete(provider);
      }),
      share(),
    );

    this.pendingConnectionChecks.set(provider, { owner, read$ });

    return read$;
  }

  public watchSuuntoRouteCatchUpPromptContext(user: User | null | undefined): Observable<SuuntoRouteCatchUpPromptContext> {
    const uid = `${user?.uid || ''}`.trim();

    if (!uid || !user) {
      return of({
        connectionView: buildSuuntoServiceConnectionViewModel({
          hasToken: false,
          serviceMeta: null,
        }),
        serviceMeta: null,
        didLastRouteImport: null,
        promptSource: null,
        connectedProviderUserIds: [],
      });
    }

    return combineLatest([
      this.getServiceToken(user, ServiceNames.SuuntoApp).pipe(
        catchError(error => {
          this.logger.warn('[AppUserService] Failed to read Suunto tokens for route catch-up prompt context', {
            userID: uid,
          }, error);

          return of([]);
        }),
      ),
      this.getUserMetaForService(user, ServiceNames.SuuntoApp).pipe(
        catchError(error => {
          this.logger.warn('[AppUserService] Failed to read Suunto service meta for route catch-up prompt context', {
            userID: uid,
          }, error);

          return of(undefined);
        }),
      ),
    ]).pipe(
      map(([tokens, serviceMeta]) => {
        const normalizedServiceMeta = serviceMeta || null;
        const connectedProviderUserIds = getSuuntoConnectedProviderUserIds(tokens);

        const connectionView = buildSuuntoServiceConnectionViewModel({
          hasToken: connectedProviderUserIds.length > 0,
          serviceMeta: normalizedServiceMeta,
        });

        return {
          connectionView,
          serviceMeta: normalizedServiceMeta,
          didLastRouteImport: getSuuntoRouteCatchUpDateForConnectedProviders(normalizedServiceMeta, tokens),
          promptSource: buildSuuntoRouteCatchUpPromptSource({
            connected: connectionView.connected,
            reconnectRequired: connectionView.reconnectRequired,
            reconnectPromptSource: connectionView.reconnectPromptSource,
            serviceTokens: tokens,
          }),
          connectedProviderUserIds,
        };
      }),
      distinctUntilChanged((previous, current) => JSON.stringify(previous) === JSON.stringify(current)),
    );
  }

  public watchSuuntoServiceConnectionView(user: User | null | undefined): Observable<SuuntoServiceConnectionViewModel> {
    return this.watchSuuntoRouteCatchUpPromptContext(user).pipe(
      map(context => context.connectionView),
      distinctUntilChanged((previous, current) => JSON.stringify(previous) === JSON.stringify(current)),
    );
  }

  public watchGarminRouteSendContext(user: User | null | undefined): Observable<GarminRouteSendContext> {
    const uid = `${user?.uid || ''}`.trim();

    if (!uid || !user) {
      return of({
        connected: false,
        reconnectRequired: false,
        missingPermissions: [],
        providerUserId: null,
        providerStates: [],
        serviceMeta: null,
        permissionPromptSource: null,
      });
    }

    return combineLatest([
      this.getServiceToken(user, ServiceNames.GarminAPI).pipe(
        catchError(error => {
          this.logger.warn('[AppUserService] Failed to read Garmin tokens for route send context', {
            userID: uid,
          }, error);

          return of([]);
        }),
      ),
      this.getUserMetaForService(user, ServiceNames.GarminAPI).pipe(
        catchError(error => {
          this.logger.warn('[AppUserService] Failed to read Garmin service meta for route send context', {
            userID: uid,
          }, error);

          return of(undefined);
        }),
      ),
    ]).pipe(
      map(([tokens, serviceMeta]) => {
        const normalizedServiceMeta = serviceMeta || null;

        const serviceTokens = !isDisconnectPendingServiceConnection(normalizedServiceMeta) && Array.isArray(tokens)
          ? tokens
          : [];

        const preferredToken = selectPreferredGarminTokenLike(serviceTokens, GARMIN_ROUTE_SEND_REQUIRED_PERMISSIONS);

        const providerStates = getConnectedGarminProviderUserIds(serviceTokens).map(providerUserId => {
          const providerTokens = serviceTokens.filter(token => getGarminProviderUserIdFromTokenLike(token) === providerUserId);

          const preferredProviderToken = selectPreferredGarminTokenLike(
            providerTokens,
            GARMIN_ROUTE_SEND_REQUIRED_PERMISSIONS,
          );

          return {
            providerUserId,
            permissionsLoaded: Array.isArray((preferredProviderToken as { permissions?: unknown } | null)?.permissions),
            missingPermissions: preferredProviderToken
              ? getMissingGarminPermissionsForTokenLike(preferredProviderToken, GARMIN_ROUTE_SEND_REQUIRED_PERMISSIONS)
              : [...GARMIN_ROUTE_SEND_REQUIRED_PERMISSIONS],
          };
        });

        const missingPermissions = preferredToken
          ? getMissingGarminPermissionsForTokenLike(preferredToken, GARMIN_ROUTE_SEND_REQUIRED_PERMISSIONS)
          : [];

        const connected = hasConnectedGarminToken(serviceTokens);
        const reconnectRequired = isReconnectRequiredServiceConnection(normalizedServiceMeta);

        const permissionPromptSource = buildGarminRoutePermissionPromptSource({
          connected,
          reconnectRequired,
          tokenLike: preferredToken,
          missingPermissions,
        });

        return {
          connected,
          reconnectRequired,
          missingPermissions,
          providerUserId: getGarminProviderUserIdFromTokenLike(preferredToken),
          providerStates,
          serviceMeta: normalizedServiceMeta,
          permissionPromptSource,
        };
      }),
      distinctUntilChanged((previous, current) => JSON.stringify(previous) === JSON.stringify(current)),
    );
  }

  async importServiceHistoryForCurrentUser(serviceName: ServiceNames, startDate: Date, endDate: Date, expectedUserID?: string, notification?: HistoryNotificationTarget) {
    const canExecute = this.captureHistoryImportAccount(expectedUserID);
    let functionName: FunctionName;
    let payload: any;

    switch (serviceName) {
      case ServiceNames.GoogleHealthAPI:
      case ServiceNames.COROSAPI:
        functionName = serviceName === ServiceNames.GoogleHealthAPI ? 'addGoogleHealthAPIHistoryToQueue' : 'addCOROSAPIHistoryToQueue';
        payload = {
          startDate: this.formatLocalCalendarDate(startDate, 'startDate'),
          endDate: this.formatLocalCalendarDate(endDate, 'endDate'),
          background: true,
        };
        break;
      case ServiceNames.GarminAPI:
        functionName = 'backfillGarminAPIActivities';
        payload = { startDate: startDate.toISOString(), endDate: endDate.toISOString(), background: true };
        break;
      case ServiceNames.SuuntoApp:
        functionName = 'addSuuntoAppHistoryToQueue';
        payload = { startDate: startDate.toISOString(), endDate: endDate.toISOString(), background: true };
        break;
      case ServiceNames.WahooAPI:
        functionName = 'addWahooAPIHistoryToQueue';
        payload = { startDate: startDate.toISOString(), endDate: endDate.toISOString(), background: true };
        break;
      default:
        throw new Error(`Service ${serviceName} not supported for history import`);
    }

    if (notification !== undefined) {
      if (!supportsHistoryNotification(serviceName) || !isHistoryNotificationTarget(notification)) throw new Error('Unsupported import notification.');
      payload.notification = notification;
    }

    const result = await this.functionsService.call(functionName, payload, { canExecute });

    return result.data;
  }

  public checkCurrentUserCOROSBindingState(
    userID: string,
    providerUserId: string,
    connectionStateGeneration?: string | null,
  ): Promise<COROSBindingStateResult> {
    const normalizedUserID = `${userID || ''}`.trim();
    const normalizedProviderUserId = `${providerUserId || ''}`.trim();

    if (!normalizedUserID || !normalizedProviderUserId || this.auth.currentUser?.uid !== normalizedUserID) {
      return Promise.reject(new Error('Cannot check COROS binding state for an inactive account.'));
    }

    // A same-account reconnect must not reuse an earlier connection's request.
    // This generation is local coalescing context, never callable input.
    const requestKey = JSON.stringify([
      normalizedUserID,
      normalizedProviderUserId,
      connectionStateGeneration || null,
    ]);

    const existingRequest = this.corosBindingStateRequests.get(requestKey);

    if (existingRequest) return existingRequest;

    const request = this.functionsService
      .call<undefined, COROSBindingStateResult>('getCOROSAPIBindingState')
      .then(result => result.data)
      .finally(() => {
        if (this.corosBindingStateRequests.get(requestKey) === request) {
          this.corosBindingStateRequests.delete(requestKey);
        }
      });

    this.corosBindingStateRequests.set(requestKey, request);

    return request;
  }

  async backfillSuuntoSleepForCurrentUser(expectedUserID?: string, range?: SleepBackfillDateRange): Promise<SleepBackfillQueueResponse> {
    const canExecute = this.captureHistoryImportAccount(expectedUserID);
    const result = await this.functionsService.call<SleepBackfillDateRange | undefined, SleepBackfillQueueResponse>('backfillSuuntoAppSleep', range, { canExecute });

    return result.data;
  }

  async getSuuntoHealthSyncAvailabilityForCurrentUser(requireDateRange = false): Promise<boolean> {
    const result = await this.functionsService.call<undefined, SuuntoHealthSyncAvailabilityResponse>(
      'getSuuntoHealthSyncAvailability',
    );

    if (requireDateRange && result.data.dateRangeSupported !== true) {
      throw new Error('Sleep and Health date selection is temporarily unavailable.');
    }

    return result.data.available === true;
  }

  async backfillCorosSleepForCurrentUser(expectedUserID?: string): Promise<SleepBackfillQueueResponse> {
    const canExecute = this.captureHistoryImportAccount(expectedUserID);
    const result = await this.functionsService.call<undefined, SleepBackfillQueueResponse>('backfillCorosAPISleep', undefined, { canExecute });

    return result.data;
  }

  async getGarminHealthSyncAvailabilityForCurrentUser(requireDateRange = false): Promise<boolean> {
    const result = await this.functionsService.call<undefined, GarminHealthSyncAvailabilityResponse>(
      'getGarminHealthSyncAvailability',
    );

    if (requireDateRange && result.data.dateRangeSupported !== true) {
      throw new Error('Sleep and Health date selection is temporarily unavailable.');
    }

    return result.data.available === true;
  }

  async addSuuntoRoutesToQueueForCurrentUser(): Promise<RouteSyncCatchUpSummary> {
    const result = await this.functionsService.call<undefined, RouteSyncCatchUpSummary>('addSuuntoAppRoutesToQueue');

    return result.data;
  }

  async backfillGarminHealthForCurrentUser(expectedUserID?: string, range?: SleepBackfillDateRange): Promise<SleepBackfillQueueResponse> {
    const canExecute = this.captureHistoryImportAccount(expectedUserID);
    const result = await this.functionsService.call<SleepBackfillDateRange | undefined, SleepBackfillQueueResponse>('backfillGarminAPIHealth', range, { canExecute });

    return result.data;
  }

  async backfillActivitySyncRouteForCurrentUser(
    sourceServiceName: ServiceNames,
    destinationServiceName: ServiceNames,
    startDate: Date | string | number,
    endDate: Date | string | number,
  ): Promise<ActivitySyncBackfillSummary> {
    const coercedStartDate = this.coerceValidDate(startDate, 'startDate');
    const coercedEndDate = this.coerceValidDate(endDate, 'endDate');
    const normalizedStartDate = new Date(coercedStartDate.getTime());
    normalizedStartDate.setHours(0, 0, 0, 0);
    const normalizedEndDate = new Date(coercedEndDate.getTime());
    normalizedEndDate.setHours(23, 59, 59, 999);

    const result = await this.functionsService.call('backfillActivitySyncRoute', {
      sourceServiceName,
      destinationServiceName,
      startDate: normalizedStartDate.toISOString(),
      endDate: normalizedEndDate.toISOString(),
    });

    return result.data as ActivitySyncBackfillSummary;
  }

  async historicalSendActivityPage(request: HistoricalSendRequest): Promise<HistoricalSendResponse> {
    const result = await this.functionsService.call<HistoricalSendRequest, HistoricalSendResponse>(
      'backfillActivitySyncRoute', request,
    );

    return result.data;
  }

  async backfillRouteDeliverySyncRouteForCurrentUser(
    sourceServiceName: ServiceNames,
    destinationServiceName: ServiceNames,
  ): Promise<RouteDeliverySyncBackfillSummary> {
    const result = await this.functionsService.call('backfillRouteDeliverySyncRoute', {
      sourceServiceName,
      destinationServiceName,
    });

    return result.data as RouteDeliverySyncBackfillSummary;
  }

  private coerceValidDate(value: Date | string | number, fieldName: 'startDate' | 'endDate'): Date {
    if (value === null || value === undefined) {
      throw new Error(`Invalid ${fieldName}`);
    }

    const date = value instanceof Date ? value : new Date(value);

    if (!Number.isFinite(date.getTime())) {
      throw new Error(`Invalid ${fieldName}`);
    }

    return date;
  }

  private formatLocalCalendarDate(value: Date, fieldName: 'startDate' | 'endDate'): string {
    const date = this.coerceValidDate(value, fieldName);
    const year = date.getFullYear();
    const month = `${date.getMonth() + 1}`.padStart(2, '0');
    const day = `${date.getDate()}`.padStart(2, '0');

    return `${year}-${month}-${day}`;
  }

  async deauthorizeService(serviceName: ServiceNames, isCurrentView?: () => boolean): Promise<any> {
    const canExecute = this.captureServiceConnectionAccount(isCurrentView);
    let functionName: FunctionName;

    switch (serviceName) {
      case ServiceNames.GarminAPI:
        functionName = 'deauthorizeGarminAPI';
        break;
      case ServiceNames.COROSAPI:
        functionName = 'deauthorizeCOROSAPI';
        break;
      case ServiceNames.SuuntoApp:
        functionName = 'deauthorizeSuuntoApp';
        break;
      case ServiceNames.GoogleHealthAPI:
        functionName = 'deauthorizeGoogleHealthAPI';
        break;
      case ServiceNames.WahooAPI:
        functionName = 'deauthorizeWahooAPI';
        break;
      default:
        throw new Error(`Service ${serviceName} not supported for deauthorization`);
    }

    const result = await this.callServiceDisconnectWithRefreshRetry(functionName, canExecute);

    return result.data;
  }

  private async callServiceDisconnectWithRefreshRetry(functionName: FunctionName, canExecute: () => boolean): Promise<{ data: any }> {
    let retryAttempt = 0;
    let retryDeadlineAt: number | null = null;

    while (true) {
      if (!canExecute()) throw new Error('Operation cancelled because its account or view changed.');

      try {
        return await this.functionsService.call(functionName, undefined, { canExecute });
      } catch (error) {
        const details = getTokenRefreshDisconnectRetryDetails(error);

        if (!details) throw error;

        const nowMs = Date.now();
        retryDeadlineAt ??= Math.min(
          details.retryDeadlineAt + SERVICE_DISCONNECT_RETRY_GRACE_MS,
          nowMs + SERVICE_DISCONNECT_MAX_CLIENT_RETRY_WINDOW_MS,
        );

        const exponentialDelayMs = Math.min(
          SERVICE_DISCONNECT_INITIAL_RETRY_DELAY_MS * (2 ** retryAttempt),
          SERVICE_DISCONNECT_MAX_RETRY_DELAY_MS,
        );

        const delayMs = Math.max(0, details.retryAt - nowMs, exponentialDelayMs);

        if (nowMs + delayMs > retryDeadlineAt) throw error;

        await new Promise<void>(resolve => setTimeout(resolve, delayMs));
        retryAttempt += 1;
      }
    }
  }

  private captureServiceConnectionAccount(isCurrentView?: () => boolean): () => boolean {
    const firebaseUser = this.auth.currentUser;
    const uid = firebaseUser?.uid;

    return () => !!uid && this.auth.currentUser === firebaseUser && this.auth.currentUser.uid === uid
      && (!isCurrentView || isCurrentView());
  }

  private captureHistoryImportAccount(expectedUserID?: string): () => boolean {
    // Dialog closure does not cancel an accepted request; changing Firebase identity does.
    return this.captureServiceConnectionAccount(() => expectedUserID === undefined || this.auth.currentUser?.uid === expectedUserID);
  }

  async retryConnectionHistoryImport(runId: string, isCurrentView?: () => boolean): Promise<void> {
    const canExecute = this.captureServiceConnectionAccount(isCurrentView);

    const result = await this.functionsService.call<{ runId: string }, { accepted: boolean }>('retryConnectionHistoryImport', { runId }, { canExecute })
      .catch(error => {
        if (!canExecute()) throw new Error('Operation cancelled because its account or view changed.');
        throw error;
      });

    if (!canExecute()) throw new Error('Operation cancelled because its account or view changed.');

    if (!result.data.accepted) throw new Error('History retry was not accepted.');
  }

  async getCurrentUserServiceTokenAndRedirectURI(
    serviceName: ServiceNames,
    importRecentHistory = false,
    importHistoryRange: ConnectionHistoryRangePreset = CONNECTION_HISTORY_DEFAULT_RANGE,
    isCurrentView?: () => boolean,
  ): Promise<{ redirect_uri: string }> {
    const canExecute = this.captureServiceConnectionAccount(isCurrentView);
    const currentDomain = this.windowService.currentDomain;

    if (serviceName === ServiceNames.GoogleHealthAPI) {
      if (isAndroidBeta) throw new Error('Google Health connections require a web browser.');

      const redirectUri = googleHealthRedirectUri(currentDomain);
      const payload = importRecentHistory ? { redirectUri, importRecentHistory, importHistoryRange: '30_days' } : { redirectUri };

      const response = await this.functionsService.call<typeof payload, { redirect_uri: string }>(
        'getGoogleHealthAPIAuthRequestTokenRedirectURI', payload, { canExecute },
      );

      return response.data;
    }

    const redirectUri = encodeURI(`${currentDomain}/services?serviceName=${serviceName}&connect=1`);
    let functionName: FunctionName;

    switch (serviceName) {
      case ServiceNames.GarminAPI:
        functionName = 'getGarminAPIAuthRequestTokenRedirectURI';
        break;
      case ServiceNames.COROSAPI:
        functionName = 'getCOROSAPIAuthRequestTokenRedirectURI';
        break;
      case ServiceNames.SuuntoApp:
        functionName = 'getSuuntoAPIAuthRequestTokenRedirectURI';
        break;
      case ServiceNames.WahooAPI:
        functionName = 'getWahooAPIAuthRequestTokenRedirectURI';
        break;
      default:
        throw new Error(`Service ${serviceName} not supported for auth redirect`);
    }

    const result = await this.functionsService.call<
      { redirectUri: string; importRecentHistory: boolean; importHistoryRange: ConnectionHistoryRangePreset; importRouteHistory?: boolean; androidReturn?: boolean },
      { redirect_uri: string }
    >(functionName, { redirectUri, importRecentHistory, importHistoryRange,
      ...(isAndroidBeta ? { androidReturn: true } : {}),
      ...(serviceName === ServiceNames.SuuntoApp ? { importRouteHistory: importRecentHistory } : {}),
    }, { canExecute });

    return result.data;
  }

  async finishAndroidProviderReturn(service: ServiceNames, handoffId: string): Promise<ServiceOAuthCompletionResult> {
    const callbacks: Partial<Record<ServiceNames, FunctionName>> = {
      [ServiceNames.GarminAPI]: 'requestAndSetGarminAPIAccessToken',
      [ServiceNames.SuuntoApp]: 'requestAndSetSuuntoAPIAccessToken',
      [ServiceNames.COROSAPI]: 'requestAndSetCOROSAPIAccessToken',
      [ServiceNames.WahooAPI]: 'requestAndSetWahooAPIAccessToken',
    };

    const callback = callbacks[service];

    if (!callback) throw new Error('This provider does not support Android sign-in.');

    const canExecute = this.captureServiceConnectionAccount();

    const result = await this.functionsService.call<{ handoffId: string }, ServiceOAuthCompletionResult>(
      callback, { handoffId }, { canExecute },
    );

    if (!canExecute()) throw new Error('The active account changed during connection.');

    return result.data;
  }

  public async requestAndSetCurrentUserGarminAPIAccessToken(state: string, code: string): Promise<ServiceOAuthCompletionResult> {
    const currentDomain = this.windowService.currentDomain;
    const redirectUri = encodeURI(`${currentDomain}/services?serviceName=${ServiceNames.GarminAPI}&connect=1`);

    const result = await this.functionsService.call<{ state: string; code: string; redirectUri: string }, ServiceOAuthCompletionResult>('requestAndSetGarminAPIAccessToken', {
      state,
      code,
      redirectUri,
    });

    return result.data;
  }

  public async requestAndSetCurrentUserSuuntoAppAccessToken(state: string, code: string): Promise<ServiceOAuthCompletionResult> {
    const currentDomain = this.windowService.currentDomain;
    const redirectUri = encodeURI(`${currentDomain}/services?serviceName=${ServiceNames.SuuntoApp}&connect=1`);

    const result = await this.functionsService.call<{ state: string; code: string; redirectUri: string }, ServiceOAuthCompletionResult>(
      'requestAndSetSuuntoAPIAccessToken',
      { state, code, redirectUri }
    );

    return result.data;
  }

  public async requestAndSetCurrentUserCOROSAPIAccessToken(state: string, code: string): Promise<ServiceOAuthCompletionResult> {
    const currentDomain = this.windowService.currentDomain;
    const redirectUri = encodeURI(`${currentDomain}/services?serviceName=${ServiceNames.COROSAPI}&connect=1`);

    const result = await this.functionsService.call<{ state: string; code: string; redirectUri: string }, ServiceOAuthCompletionResult>(
      'requestAndSetCOROSAPIAccessToken',
      { state, code, redirectUri }
    );

    return result.data;
  }

  public async requestAndSetCurrentUserGoogleHealthAPIAccessToken(state: string, code: string): Promise<ServiceOAuthCompletionResult> {
    const canExecute = this.captureServiceConnectionAccount();
    const redirectUri = googleHealthRedirectUri(this.windowService.currentDomain);

    const result = await this.functionsService.call<{ state: string; code: string; redirectUri: string }, ServiceOAuthCompletionResult>(
      'requestAndSetGoogleHealthAPIAccessToken', { state, code, redirectUri }, { canExecute },
    );

    if (!canExecute()) throw new Error('The active account changed during connection.');

    return result.data;
  }

  public async requestAndSetCurrentUserWahooAPIAccessToken(state: string, code: string): Promise<ServiceOAuthCompletionResult> {
    const currentDomain = this.windowService.currentDomain;
    const redirectUri = encodeURI(`${currentDomain}/services?serviceName=${ServiceNames.WahooAPI}&connect=1`);

    const result = await this.functionsService.call<{ state: string; code: string; redirectUri: string }, ServiceOAuthCompletionResult>(
      'requestAndSetWahooAPIAccessToken',
      { state, code, redirectUri },
    );

    return result.data;
  }

  private getClientWritableSettings(settings: unknown): Record<string, unknown> {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      return {};
    }

    // Metric-affecting Training settings and benchmarks are written only by
    // validated callables. Client-owned workspace navigation preferences live
    // under appSettings and remain writable through the normal settings path.
    // Workout power has a dedicated revision-checked writer; generic profile saves
    // must not replay a stale planning profile or server-owned metric setting.
    const { trainingSettings: _trainingSettings, workoutPower: _workoutPower, ...clientWritableSettings } = settings as Record<string, unknown>;
    const appSettings = clientWritableSettings['appSettings'];

    if (appSettings && typeof appSettings === 'object' && !Array.isArray(appSettings)) {
      // Only the invitation/device services own this choice. A profile captured before a
      // dismissal on another tab must never replay its old snooze or clear the preference.
      const generalAppSettings = { ...appSettings } as Record<string, unknown>;
      delete generalAppSettings['notificationInvitation'];

      if (Object.keys(generalAppSettings).length) clientWritableSettings['appSettings'] = generalAppSettings;
      else delete clientWritableSettings['appSettings']; // Firestore merges an empty map by replacing it.
    }

    return clientWritableSettings;
  }

  private writeClientSettings(uid: string, settings: Record<string, unknown>): Promise<void> {
    const reference = doc(this.firestore, `users/${uid}/config/settings`);
    const appSettings = settings['appSettings'] as AppUserInterface['settings']['appSettings'];

    if (!appSettings?.dashboardChartLibrarySeen) return setDoc(reference, settings, { merge: true });

    // An older tab can save an entire profile after another device has browsed a release.
    // Only the acknowledgement requires a transaction; other settings keep their existing merge behavior.
    return runTransaction(this.firestore, async transaction => {
      const snapshot = await transaction.get(reference);

      const seen = mergeDashboardChartLibrarySeen(snapshot.data()?.['appSettings']?.dashboardChartLibrarySeen,
        appSettings.dashboardChartLibrarySeen);

      transaction.set(reference, { ...settings, appSettings: { ...appSettings, dashboardChartLibrarySeen: seen } }, { merge: true });
    });
  }

  public async updateUserProperties(user: Pick<AppUserInterface, 'uid'>, propertiesToUpdate: any) {
    const promises = [];
    const hasIncompleteProfileReads = this.hasIncompleteProfileReads(user?.uid);

    if (propertiesToUpdate.settings && hasIncompleteProfileReads) {
      this.logger.warn('[AppUserService] Refusing settings write because profile reads are incomplete.', {
        uid: user?.uid ?? null,
      });
      throw new Error('Cannot update user settings until user profile finishes loading.');
    }

    const hasWritableLegalUpdates = AppUserService.optionalLegalConsentFields.some((field) =>
      typeof propertiesToUpdate?.[field] === 'boolean'
    );

    if (hasWritableLegalUpdates && hasIncompleteProfileReads) {
      this.logger.warn('[AppUserService] Refusing legal write because profile reads are incomplete.', {
        uid: user?.uid ?? null,
      });
      throw new Error('Cannot update legal consent until user profile finishes loading.');
    }

    if (propertiesToUpdate.settings) {
      const clientWritableSettings = this.getClientWritableSettings(propertiesToUpdate.settings);

      if (Object.keys(clientWritableSettings).length > 0) {
        promises.push(this.writeClientSettings(user.uid, clientWritableSettings)
          .catch(err => {
            this.logger.error('[AppUserService] Settings update FAILED', err);
            throw err;
          })
        );
      }

      delete propertiesToUpdate.settings;
    }

    // Handle legal fields separately
    const legalUpdates: Partial<Record<typeof AppUserService.optionalLegalConsentFields[number], boolean>> = {};
    const allowedLegalUpdates = AppUserService.optionalLegalConsentFields as readonly string[];

    // First strip all legal fields from propertiesToUpdate to ensure they don't land in the main doc
    AppUserService.legalFields.forEach(field => {
      if (field in propertiesToUpdate) {
        // Only allow specific legal fields to be updated via this method
        if (allowedLegalUpdates.includes(field)) {
          const value = propertiesToUpdate[field];

          if (typeof value === 'boolean') {
            legalUpdates[field as typeof AppUserService.optionalLegalConsentFields[number]] = value;
          } else {
            this.logger.warn(`[AppUserService] Ignoring legal field '${field}' because value is not boolean.`);
          }
        } else {
          this.logger.warn(`[AppUserService] Stripping restricted legal field '${field}' from update payload.`);
        }

        delete propertiesToUpdate[field];
      }
    });

    if (Object.keys(legalUpdates).length > 0) {
      promises.push(this.setLegalAgreementsWithAuthRetry(user.uid, legalUpdates)
        .catch(err => {
          this.logger.error('[AppUserService] Legal update FAILED', err);
          throw err;
        })
      );
    }

    // Keep auth-claim state out of the main profile doc.
    if ('impersonatedBy' in propertiesToUpdate) {
      this.logger.warn('[AppUserService] Stripping claim-managed field \'impersonatedBy\' from update payload.');
      delete propertiesToUpdate.impersonatedBy;
    }

    // Keep auth metadata timestamps out of partial profile updates.
    // creationDate is intentionally written only through the full create flow.
    AppUserService.authManagedDateFields.forEach(field => {
      if (field in propertiesToUpdate) {
        this.logger.warn(`[AppUserService] Stripping auth-managed field '${field}' from update payload.`);
        delete propertiesToUpdate[field];
      }
    });

    if ('privacy' in propertiesToUpdate) {
      this.logger.warn('[AppUserService] Stripping deprecated account privacy field from update payload.');
      delete propertiesToUpdate.privacy;
    }

    if (Object.keys(propertiesToUpdate).length > 0) {
      const userDocRef = doc(this.firestore, 'users', user.uid);
      promises.push(updateDoc(userDocRef, propertiesToUpdate)
        .catch(async err => {
          const code = (err as { code?: string })?.code;
          const isMissingDoc = code === 'not-found' || code === 'firestore/not-found';

          if (isMissingDoc) {
            this.logger.warn('[AppUserService] Main user doc missing; falling back to upsert merge.');
            await setDoc(userDocRef, propertiesToUpdate, { merge: true });

            return;
          }

          this.logger.error('[AppUserService] Main user doc update FAILED', err);
          throw err;
        })
      );
    }

    try {
      await Promise.all(promises);
    } catch (e) {
      this.logger.error('[AppUserService] One or more updates failed', e);
      throw e;
    }
  }

  public async updateUser(user: AppUserInterface, options: { completeOnboarding?: boolean } = {}) {
    const data = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };

    // Sports Lib serialization omits this app-owned field. Include it in the
    // profile upsert only after the onboarding flow has persisted legal consent.
    if (options.completeOnboarding) data['onboardingCompleted'] = true;

    // Filter out restricted fields that should live in sub-collections or system locations
    // This prevents accidental writes to the main doc and satisfying Security Rules
    const forbiddenFields = [
      'settings', // Now in config/settings
      'gracePeriodUntil',
      'lastDowngradedAt',
      'stripeRole',
      'complimentaryProUntil',
      'basicRetirementCompleted',
      'isPro',
      'lastSignInDate',
      'impersonatedBy',
      'privacy',
      ...AppUserService.legalFields
    ];

    forbiddenFields.forEach(field => delete (data as any)[field]);

    // Use setDoc with merge: true to handle both update and create (upsert) scenarios
    // This is critical for the "synthetic user" flow in onboarding where the doc might not exist yet.
    const promises = [];
    const userDocRef = doc(this.firestore, 'users', user.uid);

    // 1. Write Main User Doc
    promises.push((async () => {
      try {
        await setDoc(userDocRef, data, { merge: true });
      } catch (error) {
        const code = (error as { code?: string })?.code;
        const isPermissionDenied = code === 'permission-denied' || code === 'firestore/permission-denied';

        if (!isPermissionDenied || !('creationDate' in data)) {
          throw error;
        }

        // Legacy docs might reject merge writes that attempt to touch creationDate.
        // Retry once without creationDate so onboarding/upsert can still succeed.
        const fallbackData = { ...data } as Record<string, unknown>;
        delete fallbackData.creationDate;
        this.logger.warn('[AppUserService] Retrying user upsert without creationDate after permission-denied.');
        await setDoc(userDocRef, fallbackData, { merge: true });
      }
    })());

    // 2. Write Settings to Subcollection
    if (user.settings) {
      const clientWritableSettings = this.getClientWritableSettings(user.settings);

      if (Object.keys(clientWritableSettings).length > 0) {
        promises.push(this.writeClientSettings(user.uid, clientWritableSettings));
      }
    }

    await Promise.all(promises);
  }

  public async setFreeTier(user: User) {
    // We update the user properties to set the role to 'free' (though role is usually claimed from token, 
    // for initial state we might want to store it or rely on the claim not being present/defaulting).
    // Actually, 'stripeRole' is a claim. We can't set it directly on the user object for Auth purposes client-side.
    // However, the guard checks `stripeRole` OR `isPro` OR `hasSubscribedOnce`.
    // If we want to allow "Free", we should explicitly set a flag or relying on the absence of a role 
    // being acceptable if they have "completed onboarding".
    // But the guard checks "hasPaidAccess".

    // Let's look at the guard again.
    // const hasPaidAccess = AppUserAccess.hasPaidAccessUser(user);
    // const onboardingCompleted = termsAccepted && (hasPaidAccess || hasSubscribedOnce);

    // So if I just set 'onboardingCompleted' property on the user in Firestore, 
    // does the guard read it?
    // The guard code:
    // const onboardingCompleted = termsAccepted && (hasPaidAccess || hasSubscribedOnce);

    // The guard DOES NOT read a 'onboardingCompleted' flag from the DB user object to determine success.
    // It logic is hardcoded.

    // So I need to change the guard first/also.
    // But for this service method, I should probably set a flag that indicates they chose the free tier.
    // Maybe `acceptedFreeTier: true`? Or just ensuring `onboardingCompleted: true` is set 
    // and valid for the guard.

    // Let's set 'onboardingCompleted: true' in the DB (standard practice) 
    // AND maybe a local property if needed. 
    // But most importantly, the guard needs to be updated to respect "Free" choice.

    return this.updateUserProperties(user, {
      onboardingCompleted: true,

    });
  }



  // ...

  public async isAdmin(): Promise<boolean> {
    const user = await this.getCurrentUserForAccessCheck();

    return user?.admin === true;
  }


  public async deleteAllUserData(_user: User) {
    try {
      await this.functionsService.call('deleteSelf');
      await this.auth.signOut();
    } catch (e) {
      this.logger.error(e);
      throw e;
    }
  }

  ngOnDestroy() {
    this.profileReadGeneration += 1;
    this.destroyed$.next();
    this.destroyed$.complete();
    this.startupDiagnostics.reset();
  }

  private createEmptyActivityServiceConnectionState(): ActivityServiceConnectionState {
    return {
      [ServiceNames.GarminAPI]: false,
      [ServiceNames.SuuntoApp]: false,
      [ServiceNames.COROSAPI]: false,
      [ServiceNames.WahooAPI]: false,
    };
  }

  private applyActivitySyncRouteSettingsToUser(
    user: AppUserInterface,
    routeSettings: Partial<Record<ActivitySyncRouteId, { enabled: boolean }>>,
  ): void {
    const settings = (user.settings || {}) as AppUserSettingsInterface;
    settings.serviceSyncSettings = settings.serviceSyncSettings || {};
    settings.serviceSyncSettings.activitySyncRoutes = {
      ...(settings.serviceSyncSettings.activitySyncRoutes || {}),
    };

    for (const [routeID, routeSetting] of Object.entries(routeSettings)) {
      settings.serviceSyncSettings.activitySyncRoutes[routeID as ActivitySyncRouteId] = {
        ...(settings.serviceSyncSettings.activitySyncRoutes[routeID as ActivitySyncRouteId] || {}),
        enabled: routeSetting.enabled,
      };
    }

    user.settings = settings;
  }

  private applyRouteDeliverySyncRouteSettingsToUser(
    user: AppUserInterface,
    routeSettings: Partial<Record<RouteDeliverySyncRouteId, { enabled: boolean }>>,
  ): void {
    const settings = (user.settings || {}) as AppUserSettingsInterface;
    settings.serviceSyncSettings = settings.serviceSyncSettings || {};
    settings.serviceSyncSettings.routeDeliverySyncRoutes = {
      ...(settings.serviceSyncSettings.routeDeliverySyncRoutes || {}),
    };

    for (const [routeID, routeSetting] of Object.entries(routeSettings)) {
      settings.serviceSyncSettings.routeDeliverySyncRoutes[routeID as RouteDeliverySyncRouteId] = {
        ...(settings.serviceSyncSettings.routeDeliverySyncRoutes[routeID as RouteDeliverySyncRouteId] || {}),
        enabled: routeSetting.enabled,
      };
    }

    user.settings = settings;
  }

}
