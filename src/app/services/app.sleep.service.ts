import { BrowserCompatibilityService } from './browser.compatibility.service';
import { Injectable, inject } from '@angular/core';
import {
  Firestore,
  collection,
  collectionData,
  doc,
  docData,
  limit,
  orderBy,
  query,
  where,
  getDocsFromServer,
  startAfter,
} from 'app/firebase/firestore';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import { Observable, BehaviorSubject, ReplaySubject, EMPTY, of, from, combineLatest, defer, throwError, distinctUntilChanged, finalize, share, shareReplay } from 'rxjs';
import { map, switchMap, catchError, concatMap, filter, mergeMap, take, toArray, tap } from 'rxjs/operators';
import { enrichSleepWithNightlyHrv, nightlyHrvDateRange } from '@shared/nightly-hrv';
import { HrvHistoryService } from './hrv-history.service';
import {
  SleepProvider,
  SLEEP_PROVIDERS,
  SleepSession,
  SleepSyncState,
  SLEEP_SESSIONS_COLLECTION_ID,
  SLEEP_SYNC_STATE_COLLECTION_ID,
} from '@shared/sleep';
import { decodeSleepSessionSportsLibData } from '@shared/sports-lib-health-data';
import { withHealthSleepAccountKeys, type HealthWorkspaceSleepSession } from '../helpers/health-sleep-account.helper';
import { enrichSleepWithNightlyHeartRate, nightlyHeartRateQueries, selectNightlyHeartRateSessions, type NightlyHeartRateScope } from '@shared/nightly-heart-rate';
import { resolveCurrentCorosSleepSession } from '@shared/coros-sleep-time';
import type { HealthRangeQuery, HealthRangeResult } from '@shared/health';
import { AppHealthService } from './app.health.service';

export interface SleepSummaryRangeLoad {
  sessions: HealthWorkspaceSleepSession[];
  complete: boolean;
  limitReached: 'records' | 'bytes' | null;
}

export const SLEEP_SUMMARY_READ_LIMITS = { page: 32, records: 512, bytes: 8 * 1024 * 1024 } as const;

interface DashboardSleepReadOptions {
  serverRead?: boolean; confirmFreshness?: boolean; heartRateScope?: NightlyHeartRateScope;
  onNativeSessions?: (sessions: readonly SleepSession[]) => void;
}

@Injectable({
  providedIn: 'root',
})
export class AppSleepService {
  private static readonly OVERNIGHT_LOOKBACK_MS = 18 * 60 * 60 * 1000;
  private static readonly FALLBACK_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;
  private static readonly FALLBACK_LIMIT = 250;

  private firestore = inject(Firestore);
  private browserCompatibility = inject(BrowserCompatibilityService);
  private hrvHistory = inject(HrvHistoryService);
  private health = inject(AppHealthService);
  private readonly heartRateRequests = new Map<string, Observable<HealthRangeResult[]>>();
  private readonly inFlightHeartRateRanges = new Map<string, Observable<HealthRangeResult>>();
  private readonly heartRateRangeSettled = new BehaviorSubject<void>(undefined);

  watchHasAnySleepSession(userID: string | null | undefined): Observable<boolean> {
    const uid = `${userID || ''}`.trim();

    if (!uid) {
      return of(false);
    }

    const sleepCollection = collection(this.firestore, 'users', uid, SLEEP_SESSIONS_COLLECTION_ID);
    const sleepQuery = query(sleepCollection, limit(1));

    return (collectionData(sleepQuery) as Observable<SleepSession[]>).pipe(
      map((sessions) => (sessions || []).length > 0),
    );
  }

  watchForDashboard(
    userID: string | null | undefined,
    startDate: Date | number | null | undefined,
    endDate: Date | number | null | undefined,
    options?: DashboardSleepReadOptions,
  ): Observable<HealthWorkspaceSleepSession[]> {
    const uid = `${userID || ''}`.trim();

    return this.watchSessions(userID, startDate, endDate, options).pipe(
      switchMap(sessions => options?.onNativeSessions && !options.serverRead
        ? from(withHealthSleepAccountKeys(uid, sessions)).pipe(tap(options.onNativeSessions)) : of(sessions)),
      switchMap(sessions => {
        const secureMatching = this.browserCompatibility.checkWebCryptoSupport();
        const range = nightlyHrvDateRange(sessions);

        const hrvSessions$ = range && secureMatching ? this.hrvHistory.watch(uid, range.startDate, range.endDate, options).pipe(
          switchMap(records => from(enrichSleepWithNightlyHrv(uid, sessions, records))),
          // A failed or incomplete optional Health read must not erase native Sleep evidence.
          catchError(error => options?.confirmFreshness ? throwError(() => error) : of(sessions)),
        ) : of(sessions);

        const queries = nightlyHeartRateQueries(uid, selectNightlyHeartRateSessions(sessions, options?.heartRateScope ?? 'all'));

        const heartRateRanges$ = queries.length && secureMatching
          ? this.watchHeartRateRanges(uid, queries, options).pipe(
            catchError(error => options?.confirmFreshness ? throwError(() => error) : of([])))
          : of([]);

        // Source updates must reuse these listeners, rather than restarting the other Health read.
        return combineLatest([hrvSessions$, heartRateRanges$]).pipe(
          switchMap(([hrvSessions, ranges]) => from(enrichSleepWithNightlyHeartRate(uid, hrvSessions, ranges)).pipe(
            catchError(error => options?.confirmFreshness ? throwError(() => error) : of(hrvSessions)),
          )),
        );
      }),
      switchMap(sessions => from(withHealthSleepAccountKeys(uid, sessions))),
    );
  }

  private watchHeartRateRanges(uid: string, queries: HealthRangeQuery[], options?: DashboardSleepReadOptions): Observable<HealthRangeResult[]> {
    return defer(() => {
      const key = JSON.stringify([uid, queries, !!options?.serverRead, !!options?.confirmFreshness]);
      const existing = this.heartRateRequests.get(key);

      if (existing) return existing;

      const load$ = (syncState?: string | null) => from(queries).pipe(
        mergeMap(query => this.watchServerHeartRateRange(uid, query, options?.confirmFreshness, syncState), 4), toArray());

      // Small live windows retain direct sample updates. Larger reads refresh on committed Garmin Health syncs,
      // and use finite pages so the concurrency limit does not strand later windows behind long-lived listeners.
      let latestRefresh = 0;

      const ranges$ = options?.serverRead ? load$() : queries.length <= 4
        ? combineLatest(queries.map(query => this.health.watchRange(uid, query)))
        : this.health.watchSyncStates(uid).pipe(
          map(states => states.find(state => state.provider === SLEEP_PROVIDERS.GarminAPI)),
          map(state => JSON.stringify([state?.lastSyncedAtMs, state?.lastObservedAtMs, state?.status])),
          distinctUntilChanged(), catchError(() => of(null)),
          // Server promises keep running after unsubscription. Finish the active batch and coalesce
          // any intervening sync states into a single refresh with the latest state.
          map(syncState => ({ syncState, refresh: ++latestRefresh })),
          concatMap(({ syncState, refresh }) => refresh === latestRefresh ? load$(syncState).pipe(catchError(() => of([]))) : EMPTY),
        );

      const shared$ = ranges$.pipe(finalize(() => this.heartRateRequests.delete(key)), shareReplay({ bufferSize: 1, refCount: true }));
      this.heartRateRequests.set(key, shared$);

      return shared$;
    });
  }

  private watchServerHeartRateRange(uid: string, query: HealthRangeQuery, confirmFreshness?: boolean,
    syncState?: string | null): Observable<HealthRangeResult> {
    const key = JSON.stringify([uid, query, !!confirmFreshness, syncState]);

    return this.heartRateRangeSettled.pipe(
      filter(() => this.inFlightHeartRateRanges.has(key) || this.inFlightHeartRateRanges.size < 4),
      take(1),
      switchMap(() => {
        const existing = this.inFlightHeartRateRanges.get(key);

        if (existing) return existing;

        const forget = () => this.inFlightHeartRateRanges.delete(key);

        // Retain started server reads until they settle. Waiting callers can unsubscribe without starting work.
        const request$ = defer(() => this.health.watchRange(uid, query, { serverRead: true, confirmFreshness })).pipe(
          tap({ complete: forget, error: forget }),
          finalize(() => this.heartRateRangeSettled.next()),
          share({ connector: () => new ReplaySubject<HealthRangeResult>(1), resetOnError: false,
            resetOnComplete: false, resetOnRefCountZero: false }),
        );

        this.inFlightHeartRateRanges.set(key, request$);

        return request$;
      }),
    );
  }

  private resolveViewerSleepSession(session: SleepSession, nowMs: number, timeZone: string): SleepSession {
    return resolveCurrentCorosSleepSession(decodeSleepSessionSportsLibData(session), nowMs, timeZone);
  }

  /** Bounded native summaries for consumers already loading Health HRV. No enrichment or sample reads. */
  async loadSummaryRange(uid: string, startMs: number, endMs: number,
    isCurrent: () => boolean): Promise<SleepSummaryRangeLoad> {
    if (!uid || !Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs
      || endMs - startMs > 64 * 86_400_000) throw new Error('Invalid Sleep summary range.');
    const nowMs = Date.now();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    let cursor: QueryDocumentSnapshot | null = null;
    let records = 0, bytes = 0;
    const sessions: SleepSession[] = [];

    const result = (limitReached: SleepSummaryRangeLoad['limitReached']): SleepSummaryRangeLoad => ({
      sessions, complete: limitReached === null, limitReached,
    });

    do {
      if (!isCurrent()) throw new Error('Sleep summary read cancelled.');
      const size = Math.min(SLEEP_SUMMARY_READ_LIMITS.page, SLEEP_SUMMARY_READ_LIMITS.records - records);

      const snapshot = await getDocsFromServer(query(collection(this.firestore, 'users', uid, SLEEP_SESSIONS_COLLECTION_ID),
        where('startTimeMs', '>=', Math.max(0, startMs - AppSleepService.OVERNIGHT_LOOKBACK_MS)),
        where('startTimeMs', '<=', endMs), orderBy('startTimeMs', 'desc'),
        ...(cursor ? [startAfter(cursor)] : []), limit(size + 1)));

      if (!isCurrent()) throw new Error('Sleep summary read cancelled.');

      for (const document of snapshot.docs.slice(0, size)) {
        records++;
        const raw = document.data();
        bytes += new TextEncoder().encode(JSON.stringify(raw)).byteLength;

        if (bytes > SLEEP_SUMMARY_READ_LIMITS.bytes) return result('bytes');
        // SAFETY: this is the owner-scoped Sleep collection; the canonical decoder validates the stored metric envelope.
        const session = this.resolveViewerSleepSession({ ...raw, id: document.id } as SleepSession, nowMs, timeZone);

        if (this.overlapsDashboardRange(session, startMs, endMs)) sessions.push(session);
      }

      if (snapshot.size <= size) return result(null);

      if (records >= SLEEP_SUMMARY_READ_LIMITS.records) return result('records');
      cursor = snapshot.docs[size - 1];
    } while (cursor);

    throw new Error('Sleep summary paging could not continue.');
  }

  /** Native Sleep records for consumers that already own a complete Health HRV read. */
  watchSessions(
    userID: string | null | undefined,
    startDate: Date | number | null | undefined,
    endDate: Date | number | null | undefined,
    options?: DashboardSleepReadOptions,
  ): Observable<SleepSession[]> {
    const uid = `${userID || ''}`.trim();

    if (!uid) {
      return of([]);
    }

    const requestedStartTimeMs = this.toMs(startDate);
    const endTimeMs = this.toMs(endDate) ?? Date.now();
    const startTimeMs = requestedStartTimeMs ?? (endTimeMs - AppSleepService.FALLBACK_LOOKBACK_MS);
    const queryStartMs = Math.max(0, startTimeMs - AppSleepService.OVERNIGHT_LOOKBACK_MS);
    const isFallbackWindow = requestedStartTimeMs === null;
    const sleepCollection = collection(this.firestore, 'users', uid, SLEEP_SESSIONS_COLLECTION_ID);

    const sleepQuery = query(
      sleepCollection,
      where('startTimeMs', '>=', queryStartMs),
      where('startTimeMs', '<=', endTimeMs),
      orderBy('startTimeMs', 'desc'),
      ...(isFallbackWindow ? [limit(AppSleepService.FALLBACK_LIMIT)] : []),
    );

    // One-shot range consumers must not finish on an incomplete local-cache snapshot.
    const sessions$ = options?.serverRead
      ? defer(() => getDocsFromServer(sleepQuery)).pipe(
        map(snapshot => {
          if (options.confirmFreshness && (snapshot.metadata?.fromCache !== false || snapshot.metadata?.hasPendingWrites !== false)) {
            throw new Error('Sleep snapshot is not server-confirmed.');
          }

          return snapshot.docs.map(document => ({ ...document.data(), id: document.id } as SleepSession));
        }),
      )
      : collectionData(sleepQuery, { idField: 'id' }) as Observable<SleepSession[]>;

    return sessions$.pipe(
      map((sessions) => {
        const nowMs = Date.now();
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

        return sessions.map(session => this.resolveViewerSleepSession(session, nowMs, timeZone))
          .filter(session => this.overlapsDashboardRange(session, startTimeMs, endTimeMs))
          .sort((left, right) => left.startTimeMs - right.startTimeMs);
      }),
    );
  }

  watchSyncState(
    userID: string | null | undefined,
    provider: SleepProvider,
    options?: { waitForServer: boolean },
  ): Observable<SleepSyncState | null> {
    const uid = `${userID || ''}`.trim();

    if (!uid) {
      return of(null);
    }

    const stateDoc = doc(this.firestore, 'users', uid, SLEEP_SYNC_STATE_COLLECTION_ID, provider);
    const state$ = options ? docData(stateDoc, options) : docData(stateDoc);

    return (state$ as Observable<SleepSyncState | undefined>).pipe(
      map((state) => state || null),
    );
  }

  private overlapsDashboardRange(session: SleepSession, startTimeMs: number, endTimeMs: number): boolean {
    const sessionStartMs = Number(session.startTimeMs);
    const sessionEndMs = Number(session.endTimeMs);

    return Number.isFinite(sessionStartMs)
      && Number.isFinite(sessionEndMs)
      && sessionEndMs >= startTimeMs
      && sessionStartMs <= endTimeMs;
  }

  private toMs(value: Date | number | null | undefined): number | null {
    if (value instanceof Date) {
      const timestamp = value.getTime();

      return Number.isFinite(timestamp) ? timestamp : null;
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }

    return null;
  }
}
