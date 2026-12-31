import { AppEventSummary } from '@shared/event-summary';
import { isCompleteEvent, type EventRead } from '@shared/event-read';
import { resolveActivityIdentityAssignments, type ActivityIdentityLike } from '@shared/activity-identity';
import { readActivitySourceIdentity, carryActivitySourceIdentity } from '@shared/activity-source-identity';
import { eventSourceVersion } from '../utils/event-live-reconcile';
import { inject, Injectable, OnDestroy } from '@angular/core';
import { ActivityTypes, DataActivityTypes, EventInterface } from '@sports-alliance/sports-lib';
import { EventImporterJSON } from '@sports-alliance/sports-lib';
import { ACTIVITY_ELEVATION_METRICS, activityElevationMetric, applyActivityAscentCorrection, carryActivityAscentCorrection } from '@shared/activity-ascent';
import { combineLatest, defer, from, Observable, of, throwError, zip } from 'rxjs';
import { Firestore, collection, query, orderBy, where, limit, startAfter, endBefore, collectionData, onSnapshot, doc, docData, getDoc, getDocFromServer, getDocs, getDocsFromServer, getDocsFromCache, updateDoc, deleteDoc, writeBatch, DocumentSnapshot, QueryDocumentSnapshot, Query, QuerySnapshot, DocumentData, getCountFromServer, FieldPath, runTransaction, observePreferredQuerySnapshots } from 'app/firebase/firestore';
import { catchError, filter, map, switchMap, take, distinctUntilChanged, tap } from 'rxjs/operators';
import { EventJSONInterface } from '@sports-alliance/sports-lib';
import { ActivityJSONInterface } from '@sports-alliance/sports-lib';
import { ActivityInterface } from '@sports-alliance/sports-lib';
import { User } from '@sports-alliance/sports-lib';
import { AppWindowService } from './app.window.service';
import {
  EventMetaDataInterface,
  ServiceNames
} from '@sports-alliance/sports-lib';
import { EventExporterGPX } from '@sports-alliance/sports-lib';

import { sanitizeActivityFirestoreWritePayload, sanitizeEventFirestoreWritePayload } from '@shared/firestore-write-sanitizer';
import { POWER_CURVE_STAT_TYPE } from '@shared/power-curve';
import { prepareOriginalTcx, type OriginalTcxSource } from '@shared/tcx-import';
import { originalParsingOptions } from '@shared/parsing-options';
import { normalizePersistedEventMetricSemantics } from '@shared/sports-lib-metric-semantics';
import { EventImporterSuuntoJSON } from '@sports-alliance/sports-lib';
import { EventImporterFIT } from '@sports-alliance/sports-lib';
import { EventImporterTCX } from '@sports-alliance/sports-lib';
import { EventImporterGPX } from '@sports-alliance/sports-lib';
import { EventImporterSuuntoSML } from '@sports-alliance/sports-lib';
import { EventUtilities } from '@sports-alliance/sports-lib';


import { EventJSONSanitizer } from '../utils/event-json-sanitizer';
import type { EventJSONSanitizerIssue } from '../utils/event-json-sanitizer';

import { AppEventInterface, BenchmarkResult, BenchmarkSourceChangedError, getBenchmarkPairKey } from '@shared/app-event.interface';
import { AppEventUtilities } from '../utils/app.event.utilities';
import { LoggerService } from './logger.service';
import { AppFileService } from './app.file.service';
import { AppCacheService } from './app.cache.service';
import { BenchmarkEventAdapter } from './benchmark-event.adapter';
import { AppOriginalFileHydrationService, DownloadFileOptions } from './app.original-file-hydration.service';
import { OriginalFileDownloadSource } from './app.original-file-download.service';
import { getActivityCreatorNameCarryover } from '@shared/activity-creator-name';

export interface GetEventsOnceOptions {
  confirmFreshness?: boolean;
  preferCache?: boolean;
  warmServer?: boolean;
  seedLiveQuery?: boolean;
}

export interface OriginalEventDownloadSource extends OriginalFileDownloadSource {
  eventId: string | null;
  downloadFileName: string;
}

export type EventsOnceSource = 'cache' | 'server';

export interface GetEventsOnceResult {
  events: EventInterface[];
  source: EventsOnceSource;
}

export interface EventDocumentData extends Record<string, unknown> {
  id: string;
}

export type EventQueryCursor = QueryDocumentSnapshot<DocumentData>;

export interface GetEventsPageOptions {
  startAfterCursor?: EventQueryCursor | null;
  /** Completeness-sensitive readers must not treat an offline cache as the end of history. */
  requireServer?: boolean;
}

export interface GetEventsPageResult {
  events: AppEventInterface[];
  source: EventsOnceSource;
  firstCursor: EventQueryCursor | null;
  lastCursor: EventQueryCursor | null;
  hasMore: boolean;
}

export interface GetEventSummariesOnceResult {
  events: EventRead[];
  source: EventsOnceSource;
}

interface EventQuerySeed {
  eventsById: Map<string, EventRead>;
  fingerprintsById: Map<string, string>;
  expiresAt: number;
}

/**
 * Controls how parsed data from original files is applied to an existing event.
 * - `attach_source_data` keeps existing activities and updates their source-hydrated data.
 * - `replace_activities` clears existing activities and replaces them with parsed activities.
 *
 * Use `replace_activities` only in regeneration/rebuild flows where callers explicitly
 * require full activity replacement from source files. For normal read/load flows,
 * use `attach_source_data`.
 */
export type SourceHydrationMode = 'attach_source_data' | 'replace_activities';

const SERVER_OWNED_EVENT_UPDATE_FIELDS = [
  'originalFile',
  'originalFiles',
  'isMerge',
  'mergeType',
  'toolSource',
  'sourceFilesCount',
  'activitiesCount',
  'comparisonTitle',
  'benchmarkStatus',
  'benchmarkSourceRevision',
  'benchmarkSourceWritePending',
  'privacy',
] as const;


@Injectable({
  providedIn: 'root',
})
export class AppEventService implements OnDestroy {

  private firestore = inject(Firestore);
  private fileService = inject(AppFileService);
  private logger = inject(LoggerService);
  private appEventUtilities = inject(AppEventUtilities);
  private benchmarkAdapter = inject(BenchmarkEventAdapter);
  private originalFileHydrationService = inject(AppOriginalFileHydrationService);
  // Short-lived handoff from a one-shot load to the first matching live query.
  private eventQuerySeeds = new Map<string, EventQuerySeed>();
  private eventQuerySeedCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private static readonly DEDUPE_TTL_MS = 6 * 60 * 60 * 1000;
  private static readonly SANITIZER_EVENT_TTL_MS = 30 * 60 * 1000;
  private static readonly EVENT_QUERY_SEED_TTL_MS = 30 * 1000;
  private static readonly FIRESTORE_ARRAY_CONTAINS_ANY_MAX = 10;
  private static readonly FIRESTORE_IN_QUERY_MAX_IDS = 30;
  private static readonly DEDUPE_UNKNOWN_TYPES_MAX = 500;
  private static readonly DEDUPE_SANITIZER_ISSUES_MAX = 5000;
  private static readonly DEDUPE_SANITIZER_EVENTS_MAX = 1000;
  private static readonly MAX_ISSUES_PER_REPORT = 20;
  private static reportedUnknownTypes = new Map<string, number>();
  private static reportedSanitizerIssues = new Map<string, number>();
  private static reportedSanitizerEvents = new Map<string, number>();

  constructor(
    private windowService: AppWindowService) {
  }

  private static getSanitizerIssueKey(activityID: string, issue: EventJSONSanitizerIssue): string {
    return `${activityID}|${issue.kind}|${issue.location}|${issue.path}|${issue.type || 'unknown'}|${issue.reason}`;
  }

  private static shouldReportKey(cache: Map<string, number>, key: string, ttlMs: number, maxEntries: number): boolean {
    const now = Date.now();
    const expiresAt = cache.get(key);

    if (expiresAt && expiresAt > now) {
      return false;
    }

    cache.delete(key);
    cache.set(key, now + ttlMs);
    this.pruneCache(cache, maxEntries, now);

    return true;
  }

  private static pruneCache(cache: Map<string, number>, maxEntries: number, now: number): void {
    for (const [key, expiresAt] of cache) {
      if (expiresAt <= now) {
        cache.delete(key);
      }
    }

    while (cache.size > maxEntries) {
      const oldestKey = cache.keys().next().value as string | undefined;

      if (!oldestKey) {
        break;
      }

      cache.delete(oldestKey);
    }
  }

  private static summarizeIssues(issues: EventJSONSanitizerIssue[]): Record<string, number> {
    return issues.reduce((summary: Record<string, number>, issue) => {
      const key = `${issue.kind}:${issue.location}`;
      summary[key] = (summary[key] || 0) + 1;

      return summary;
    }, {});
  }

  private static buildSanitizerFingerprint(eventID: string, activityID: string, issues: EventJSONSanitizerIssue[]): string[] {
    const kinds = [...new Set(issues.map(issue => issue.kind))].sort();

    return ['activity-sanitizer', eventID, activityID, ...kinds];
  }

  private buildSnapshotFingerprint(snapshot: any): string {
    try {
      return JSON.stringify(snapshot ?? null);
    } catch {
      return `${snapshot}`;
    }
  }

  private buildQueryKeyDigest(queryKey: string | null): string | null {
    if (!queryKey) {
      return null;
    }

    let hash = 0;

    for (let index = 0; index < queryKey.length; index += 1) {
      hash = ((hash * 31) + queryKey.charCodeAt(index)) >>> 0;
    }

    return `${queryKey.length}:${hash.toString(16)}`;
  }

  private buildEventQueryKey(
    userID: string,
    whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [],
    orderByField: string = 'startDate',
    asc: boolean = false,
    limitCount: number = 10,
  ): string {
    return this.buildSnapshotFingerprint({
      userID,
      whereClauses: whereClauses.map((clause) => ({
        fieldPath: `${clause?.fieldPath ?? ''}`,
        opStr: `${clause?.opStr ?? ''}`,
        value: clause?.value ?? null,
      })),
      orderByField,
      asc,
      limitCount,
    });
  }

  private buildEventDocFingerprint(docID: string, snapshot: unknown): string {
    return this.buildSnapshotFingerprint({
      docID,
      snapshot,
    });
  }

  private chunkValues<T>(values: readonly T[], chunkSize: number): T[][] {
    if (!values.length) {
      return [];
    }

    const chunks: T[][] = [];

    for (let startIndex = 0; startIndex < values.length; startIndex += chunkSize) {
      chunks.push(values.slice(startIndex, startIndex + chunkSize));
    }

    return chunks;
  }

  private getActivityIDsForDebug(activities: Array<Partial<ActivityInterface> | any> | null | undefined): string[] {
    return (activities || []).map((activity: any, index: number) =>
      typeof activity?.getID === 'function' ? activity.getID() : `idx-${index}-no-id`,
    );
  }

  /**
   * Firestore rules treat source-file, sharing, and comparison classification fields as server-owned.
   * Frontend write paths must never send these keys, even if the in-memory event
   * instance has them hydrated for download/reparse UX.
   */
  private stripServerOwnedEventMetadata(
    payload: Record<string, unknown>,
  ): Record<string, unknown> {
    const sanitizedPayload = { ...payload };
    SERVER_OWNED_EVENT_UPDATE_FIELDS.forEach((field) => {
      delete sanitizedPayload[field];
    });

    return sanitizedPayload;
  }

  /**
   * Activity identity fields are backend-owned denormalization fields.
   * Frontend update payloads must never modify these values.
   */
  private stripImmutableActivityIdentityFields(
    payload: Record<string, unknown>,
  ): Record<string, unknown> {
    const sanitizedPayload = { ...payload };
    delete sanitizedPayload.eventID;
    delete sanitizedPayload.userID;
    delete sanitizedPayload.eventStartDate;
    delete sanitizedPayload.sourceActivityKey;
    delete sanitizedPayload.sourceIdentity;
    delete sanitizedPayload.ascentCorrection;
    delete sanitizedPayload.descentCorrection;

    return sanitizedPayload;
  }

  private buildEventFromSnapshot(eventSnapshot: any, eventID: string): AppEventInterface | null {
    if (!eventSnapshot) return null;
    const { sanitizedJson } = EventJSONSanitizer.sanitize(eventSnapshot);

    const event: AppEventInterface = normalizePersistedEventMetricSemantics(
      EventImporterJSON.getEventFromJSON(<EventJSONInterface>sanitizedJson).setID(eventID),
    );

    // Hydrate with original file(s) info if present
    const rawData = eventSnapshot as any;

    if (rawData.originalFiles) {
      event.originalFiles = rawData.originalFiles.map((file: any) => {
        const startDate = this.fileService.toDate(file.startDate);

        // Legacy references can contain only a path; exports already use the recording date as fallback.
        // Do not mutate Firestore snapshots while normalizing their metadata.
        return { ...file, startDate: startDate && Number.isFinite(+startDate) ? startDate : event.startDate };
      });
    }

    if (rawData.originalFile) {
      event.originalFile = rawData.originalFile;
    }

    this.benchmarkAdapter.applyBenchmarkFieldsFromFirestore(event, rawData);

    return event;
  }

  private cloneEventWithActivities(event: AppEventInterface, activities: ActivityInterface[]): AppEventInterface {
    const eventAny = event as any;
    let clonedEvent: AppEventInterface;

    if (typeof eventAny.toJSON === 'function') {
      clonedEvent = normalizePersistedEventMetricSemantics(
        EventImporterJSON.getEventFromJSON(event.toJSON() as EventJSONInterface)
          .setID(event.getID()),
      ) as AppEventInterface;
    } else {
      const clonedFallbackEvent = Object.assign(
        Object.create(Object.getPrototypeOf(eventAny) || Object.prototype),
        eventAny,
      ) as AppEventInterface;

      clonedEvent = clonedFallbackEvent;

      if (typeof (clonedEvent as any).setID === 'function') {
        (clonedEvent as any).setID(event.getID());
      }
    }

    // Preserve original source file metadata on cloned instances.
    if (event.originalFiles) {
      clonedEvent.originalFiles = [...event.originalFiles];
    }

    if (event.originalFile) {
      clonedEvent.originalFile = event.originalFile;
    }

    clonedEvent.benchmarkSourceRevision = event.benchmarkSourceRevision;
    clonedEvent.benchmarkSourceWritePending = event.benchmarkSourceWritePending;

    // Preserve benchmark fields needed by event details UI.
    if (event.benchmarkResults) {
      clonedEvent.benchmarkResults = { ...event.benchmarkResults };
    }

    if (event.benchmarkResult) {
      clonedEvent.benchmarkResult = { ...event.benchmarkResult };
    }

    if (event.hasBenchmark !== undefined) {
      clonedEvent.hasBenchmark = event.hasBenchmark;
    }

    if (event.benchmarkDevices) {
      clonedEvent.benchmarkDevices = [...event.benchmarkDevices];
    }

    if (event.benchmarkLatestAt) {
      clonedEvent.benchmarkLatestAt = new Date(event.benchmarkLatestAt);
    }

    if (event.mergeType) {
      clonedEvent.mergeType = event.mergeType;
    }

    if (event.toolSource) {
      clonedEvent.toolSource = event.toolSource;
    }

    if (event.comparisonTitle) {
      clonedEvent.comparisonTitle = event.comparisonTitle;
    }

    if (Array.isArray(event.benchmarkReviewTags)) {
      clonedEvent.benchmarkReviewTags = [...event.benchmarkReviewTags];
    }

    if (Array.isArray(event.tags)) {
      clonedEvent.tags = [...event.tags];
    }

    if (typeof event.sourceFilesCount === 'number') {
      clonedEvent.sourceFilesCount = event.sourceFilesCount;
    }

    if (typeof event.activitiesCount === 'number') {
      clonedEvent.activitiesCount = event.activitiesCount;
    }

    if (typeof (clonedEvent as any).clearActivities === 'function' && typeof (clonedEvent as any).addActivities === 'function') {
      clonedEvent.clearActivities();
      clonedEvent.addActivities(activities);
    } else {
      (clonedEvent as any).activities = [...activities];

      if (typeof (clonedEvent as any).getActivities !== 'function') {
        (clonedEvent as any).getActivities = () => (clonedEvent as any).activities;
      }
    }

    return clonedEvent;
  }

  private buildEventDetailsFingerprint(event: AppEventInterface | null): string {
    if (!event) {
      return 'null';
    }

    const eventAny = event as any;
    const eventSnapshot = typeof eventAny?.toJSON === 'function' ? eventAny.toJSON() : eventAny;

    const activitySnapshots = (event.getActivities() || []).map((activity) => {
      const activityAny = activity as any;

      if (typeof activityAny?.toJSON === 'function') {
        return activityAny.toJSON();
      }

      return {
        id: typeof activityAny?.getID === 'function' ? activityAny.getID() : null,
        ...activityAny,
      };
    });

    return this.buildSnapshotFingerprint({
      eventID: typeof eventAny?.getID === 'function' ? eventAny.getID() : null,
      sourceVersion: eventSourceVersion(event),
      event: eventSnapshot,
      tags: Array.isArray(event.tags) ? event.tags : event.benchmarkReviewTags,
      benchmark: {
        results: event.benchmarkResults,
        legacyResult: event.benchmarkResult,
        sourceRevision: event.benchmarkSourceRevision,
        sourceWritePending: event.benchmarkSourceWritePending,
        hasBenchmark: event.hasBenchmark,
        devices: event.benchmarkDevices,
        latestAt: event.benchmarkLatestAt,
      },
      activities: activitySnapshots,
    });
  }

  private parseActivitiesFromSnapshots(eventID: string, activitySnapshots: any[]): ActivityInterface[] {
    return (activitySnapshots || []).reduce((activitiesArray: ActivityInterface[], activitySnapshot: any) => {
      try {
        // Ensure required properties exist for sports-lib 6.x compatibility
        const safeActivityData = {
          ...activitySnapshot,
          stats: activitySnapshot.stats || {},
          laps: activitySnapshot.laps || [],
          streams: activitySnapshot.streams || [],
          intensityZones: activitySnapshot.intensityZones || [],
          events: activitySnapshot.events || []
        };

        const { sanitizedJson, unknownTypes, issues } = EventJSONSanitizer.sanitize(safeActivityData);

        if (unknownTypes.length > 0) {
          const newUnknownTypes = unknownTypes.filter(type => AppEventService.shouldReportKey(
            AppEventService.reportedUnknownTypes,
            type,
            AppEventService.DEDUPE_TTL_MS,
            AppEventService.DEDUPE_UNKNOWN_TYPES_MAX
          ));

          if (newUnknownTypes.length > 0) {
            this.logger.captureMessage('Unknown Data Types in getActivities', { extra: { types: newUnknownTypes, eventID, activityID: activitySnapshot.id } });
          }
        }

        const actionableIssues = (issues || []).filter(issue => issue.kind !== 'unknown_data_type');

        if (actionableIssues.length > 0) {
          const newIssues = actionableIssues.filter(issue => {
            const issueKey = AppEventService.getSanitizerIssueKey(activitySnapshot.id, issue);

            return AppEventService.shouldReportKey(
              AppEventService.reportedSanitizerIssues,
              issueKey,
              AppEventService.DEDUPE_TTL_MS,
              AppEventService.DEDUPE_SANITIZER_ISSUES_MAX
            );
          });

          if (newIssues.length > 0) {
            const issueSummary = AppEventService.summarizeIssues(newIssues);
            const cappedIssues = newIssues.slice(0, AppEventService.MAX_ISSUES_PER_REPORT);
            const issuesTruncated = Math.max(0, newIssues.length - cappedIssues.length);
            this.logger.warn('[AppEventService] Sanitized malformed activity data', {
              eventID,
              activityID: activitySnapshot.id,
              issueCount: newIssues.length,
              issueSummary,
              issuesTruncated,
              issues: cappedIssues
            });

            const sentryEventKey = `${eventID}|${activitySnapshot.id}|${Object.keys(issueSummary).sort().join(',')}`;

            const shouldReportSanitizerEvent = AppEventService.shouldReportKey(
              AppEventService.reportedSanitizerEvents,
              sentryEventKey,
              AppEventService.SANITIZER_EVENT_TTL_MS,
              AppEventService.DEDUPE_SANITIZER_EVENTS_MAX
            );

            if (shouldReportSanitizerEvent) {
              this.logger.captureException(new Error('Sanitized malformed activity data in getActivities'), {
                fingerprint: AppEventService.buildSanitizerFingerprint(eventID, activitySnapshot.id, newIssues),
                extra: {
                  eventID,
                  activityID: activitySnapshot.id,
                  issueCount: newIssues.length,
                  issueSummary,
                  issuesTruncated,
                  issues: cappedIssues
                }
              });
            }
          }
        }

        const activity = EventImporterJSON.getActivityFromJSON(<ActivityJSONInterface>sanitizedJson).setID(activitySnapshot.id);
        const sourceIdentity = readActivitySourceIdentity(sanitizedJson.sourceIdentity, activitySnapshot.id);

        if (sourceIdentity) Object.assign(activity, { sourceIdentity });

        for (const metric of ACTIVITY_ELEVATION_METRICS) {
          const { field } = activityElevationMetric(metric);
          applyActivityAscentCorrection(activity, sanitizedJson[field], false, metric);
        }

        activitiesArray.push(activity);
      } catch (e) {
        this.logger.error('Failed to parse activity:', activitySnapshot.id, 'Error:', e);
      }

      return activitiesArray;
    }, []);
  }

  private getActivitiesForEventDetailsLive(user: User, eventID: string, waitForServer = false): Observable<ActivityInterface[]> {
    this.logger.log('[AppEventService] getActivitiesForEventDetailsLive subscribed', { userID: user.uid, eventID });
    const activitiesCollection = collection(this.firestore, 'users', user.uid, 'activities');
    const q = query(activitiesCollection, where('eventID', '==', eventID));

    return (collectionData(q, waitForServer ? { idField: 'id', waitForServer } : { idField: 'id' }) as Observable<any[]>).pipe(
      distinctUntilChanged((previousSnapshots, currentSnapshots) =>
        this.buildSnapshotFingerprint(previousSnapshots) === this.buildSnapshotFingerprint(currentSnapshots)
      ),
      map((activitySnapshots: any[]) => {
        this.logger.log('[AppEventService] getActivitiesForEventDetailsLive Firestore emission', {
          eventID,
          snapshotCount: activitySnapshots?.length || 0,
        });

        return this.parseActivitiesFromSnapshots(eventID, activitySnapshots);
      }),
      tap((activities) => {
        this.logger.log('[AppEventService] getActivitiesForEventDetailsLive parsed activities', {
          eventID,
          activityCount: activities?.length || 0,
          activityIDs: this.getActivityIDsForDebug(activities),
        });
      }),
    );
  }

  /** Complete, server-confirmed action input. Propagates read failures instead of falling back to cache. */
  public getEventAndActivitiesOnce(user: Pick<User, 'uid'>, eventID: string): Observable<AppEventInterface | null> {
    const eventDoc = doc(this.firestore, 'users', user.uid, 'events', eventID);
    const activitiesQuery = query(collection(this.firestore, 'users', user.uid, 'activities'), where('eventID', '==', eventID));

    return defer(() => Promise.all([getDocFromServer(eventDoc), getDocsFromServer(activitiesQuery)])).pipe(
      map(([snapshot, activitiesSnapshot]) => {
        const event = this.buildEventFromSnapshot(snapshot.data(), eventID);

        return event ? this.cloneEventWithActivities(event, this.parseActivitiesFromQueryDocs(eventID, activitiesSnapshot.docs)) : null;
      }),
    );
  }

  public getEventAndActivities(user: User, eventID: string): Observable<AppEventInterface> {
    this.logger.log('[AppEventService] getEventAndActivities subscribed', { userID: user.uid, eventID });
    // See
    // https://stackoverflow.com/questions/42939978/avoiding-nested-subscribes-with-combine-latest-when-one-observable-depends-on-th
    const eventDoc = doc(this.firestore, 'users', user.uid, 'events', eventID);

    return combineLatest([
      docData(eventDoc).pipe(
        map(eventSnapshot => this.buildEventFromSnapshot(eventSnapshot, eventID))),
      this.getActivities(user, eventID),
    ]).pipe(
      distinctUntilChanged((prev, curr) => {
        const prevEvent = prev[0];
        const prevActivities = prev[1];
        const currEvent = curr[0];
        const currActivities = curr[1];

        // Check Event ID Equality
        if (prevEvent?.getID() !== currEvent?.getID()) {
          return false;
        }

        // Check Activities Length Equality
        if (prevActivities?.length !== currActivities?.length) {
          return false;
        }

        // Check Activities IDs Equality
        // We assume order is consistent (which it generally is for combineLatest emitting same array ref or Firestore query)
        // A safer bet is to check every ID.
        if (prevActivities && currActivities) {
          for (let i = 0; i < prevActivities.length; i++) {
            if (prevActivities[i].getID() !== currActivities[i].getID()) {
              return false;
            }
          }
        }

        return true;
      }),
      catchError((error) => {
        if (error && error.code && error.code === 'permission-denied') {
          return of([null, null] as [AppEventInterface | null, ActivityInterface[] | null]);
        }

        this.logger.error('Error fetching event or activities:', error);

        return of([null, null] as [AppEventInterface | null, ActivityInterface[] | null]); // @todo fix this
      })).pipe(map(([event, activities]: [AppEventInterface, ActivityInterface[]]) => {
        if (!event) {
          this.logger.log('[AppEventService] getEventAndActivities emission with null event', { eventID });

          return null;
        }

        const emittedEvent = this.cloneEventWithActivities(event, activities);
        this.logger.log('[AppEventService] getEventAndActivities combined emission', {
          eventID: emittedEvent.getID(),
          activityCount: activities?.length || 0,
          activityIDs: this.getActivityIDsForDebug(activities),
        });

        return emittedEvent;
      })).pipe(catchError((error) => {
        // debugger;
        this.logger.error('Error adding activities to event:', error);

        return of(null); // @todo is this the best we can do?
      }))
  }

  /**
   * Event details specific live stream. Keeps dashboard/event-list listeners untouched.
   * Emits on event metadata changes and activity metadata changes.
   */
  public getEventDetailsLive(
    user: User,
    eventID: string,
    options?: { viewerID: string; waitForServer?: boolean; onEvent: (event: AppEventInterface | null) => void } | { requirePublic: true },
  ): Observable<AppEventInterface | null> {
    this.logger.log('[AppEventService] getEventDetailsLive subscribed', { userID: user.uid, eventID });
    const eventDoc = doc(this.firestore, 'users', user.uid, 'events', eventID);
    const progressive = options && 'viewerID' in options ? options : undefined;
    const requirePublic = options && 'requirePublic' in options;
    const waitForServer = !!requirePublic || (!!progressive && (progressive.waitForServer === true || progressive.viewerID !== user.uid));
    let fromCache = false;

    const event$ = options ? docData(eventDoc, {
      waitForServer,
      onSnapshotMetadata: metadata => { fromCache = metadata.fromCache; },
    }).pipe(filter(snapshot => !!snapshot || !fromCache)) : docData(eventDoc);

    const updates$ = combineLatest([
      event$.pipe(
        distinctUntilChanged((previousSnapshot, currentSnapshot) =>
          this.buildSnapshotFingerprint(previousSnapshot) === this.buildSnapshotFingerprint(currentSnapshot)
        ),
        map((eventSnapshot) => {
          if (requirePublic && eventSnapshot?.['privacy'] !== 'public') return null;
          this.logger.log('[AppEventService] getEventDetailsLive event doc emission', {
            eventID,
            hasEventSnapshot: !!eventSnapshot,
          });

          return this.buildEventFromSnapshot(eventSnapshot, eventID);
        }),
        tap(event => progressive?.onEvent(event)),
      ),
      this.getActivitiesForEventDetailsLive(user, eventID, waitForServer),
    ]).pipe(
      map(([event, activities]: [AppEventInterface, ActivityInterface[]]) => {
        if (!event) {
          this.logger.log('[AppEventService] getEventDetailsLive combined emission with null event', { eventID });

          return null;
        }

        const emittedEvent = this.cloneEventWithActivities(event, activities);
        this.logger.log('[AppEventService] getEventDetailsLive combined emission', {
          eventID: emittedEvent.getID(),
          activityCount: activities?.length || 0,
          activityIDs: this.getActivityIDsForDebug(activities),
        });

        return emittedEvent;
      }),
      distinctUntilChanged((previousEvent, currentEvent) =>
        this.buildEventDetailsFingerprint(previousEvent) === this.buildEventDetailsFingerprint(currentEvent)
      ),
    );

    return progressive ? updates$ : updates$.pipe(catchError((error) => {
        if (error?.code === 'permission-denied') {
          return of(null);
        }

        this.logger.error('Error fetching live event details:', error);

        return of(null);
      }),
    );
  }

  public getEventsBy(user: User, where: { fieldPath: string | any, opStr: any, value: any }[] = [], orderBy: string = 'startDate', asc: boolean = false, limit: number = 10, startAfter?: EventInterface, endBefore?: EventInterface): Observable<EventInterface[]> {
    this.logger.log(`[AppEventService] getEventsBy called for user: ${user.uid}, where: ${JSON.stringify(where)}`);

    if (startAfter || endBefore) {
      return this.getEventsStartingAfterOrEndingBefore(user, false, where, orderBy, asc, limit, startAfter, endBefore);
    }

    return this._getEvents(user, where, orderBy, asc, limit);
  }

  public getEventSummariesBy(user: User, whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [], orderByField = 'startDate', asc = false, limitCount = 10,
    options?: { preferFirstServerSnapshotMs: number }): Observable<EventRead[]> {
    return this._getEventReads(user, whereClauses, orderByField, asc, limitCount, undefined, undefined, true, options?.preferFirstServerSnapshotMs);
  }

  private requireFullEvents(events: EventRead[]): AppEventInterface[] {
    if (!events.every(isCompleteEvent)) throw new Error('A summary cannot be used as a complete event');

    return events;
  }

  /**
   * Watches persisted event fields without constructing sports-lib event objects.
   * Summary views should use this path when they do not need activities or rich event behavior.
   */
  public watchEventDocumentsBy(
    user: User,
    whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [],
    orderByField: string = 'startDate',
    asc: boolean = false,
    limitCount: number = 10,
    options: { waitForServer?: boolean } = {},
  ): Observable<EventDocumentData[]> {
    const q = this.getEventQueryForUser(user, whereClauses, orderByField, asc, limitCount);

    return collectionData(q, { idField: 'id', ...options }) as Observable<EventDocumentData[]>;
  }

  /** One-shot persisted projection for metadata-only consumers; uses the same owner-scoped query. */
  public getEventDocumentsOnceBy(user: User, whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [], orderByField = 'startDate', asc = false, limitCount = 10): Observable<EventDocumentData[]> {
    const q = this.getEventQueryForUser(user, whereClauses, orderByField, asc, limitCount);

    return from(getDocs(q)).pipe(map(snapshot => snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }))));
  }

  public getEventsOnceBy(
    user: User,
    whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [],
    orderByField: string = 'startDate',
    asc: boolean = false,
    limitCount: number = 10,
    options: GetEventsOnceOptions = {}
  ): Observable<EventInterface[]> {
    return this.getEventsOnceByWithMeta(
      user,
      whereClauses,
      orderByField,
      asc,
      limitCount,
      options
    ).pipe(map(result => result.events));
  }

  public getEventsOnceByWithMeta(user: User, whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [], orderByField = 'startDate', asc = false, limitCount = 10, options: GetEventsOnceOptions = {}): Observable<GetEventsOnceResult> {
    return this.getEventReadsOnceByWithMeta(user, whereClauses, orderByField, asc, limitCount, options)
      .pipe(map(result => ({ ...result, events: this.requireFullEvents(result.events) })));
  }

  public getEventSummariesOnceByWithMeta(user: Pick<User, 'uid'>, whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [], orderByField = 'startDate', asc = false, limitCount = 10, options: GetEventsOnceOptions = {}): Observable<GetEventSummariesOnceResult> {
    return this.getEventReadsOnceByWithMeta(user, whereClauses, orderByField, asc, limitCount, options, true);
  }

  public getEventSummariesOnceBy(...args: Parameters<AppEventService['getEventSummariesOnceByWithMeta']>): Observable<EventRead[]> {
    return this.getEventSummariesOnceByWithMeta(...args).pipe(map(result => result.events));
  }

  private getEventReadsOnceByWithMeta(
    user: Pick<User, 'uid'>,
    whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [],
    orderByField: string = 'startDate',
    asc: boolean = false,
    limitCount: number = 10,
    options: GetEventsOnceOptions = {},
    summary = false,
  ): Observable<GetEventSummariesOnceResult> {
    const q = this.getEventQueryForUser(user, whereClauses, orderByField, asc, limitCount);
    const queryStart = performance.now();
    const preferCache = options.preferCache === true;
    const warmServer = options.warmServer === true;
    const seedLiveQuery = options.seedLiveQuery === true;
    const queryKey = `${summary ? 'summary:' : ''}${this.buildEventQueryKey(user.uid, whereClauses, orderByField, asc, limitCount)}`;
    const queryKeyDigest = this.buildQueryKeyDigest(queryKey);

    this.logger.log('[perf] app_event_service_get_events_once_query', {
      userID: user.uid,
      preferCache,
      warmServer,
      seedLiveQuery,
      whereClauses: whereClauses.length,
      queryKeyDigest,
    });

    if (!preferCache) {
      return from(this.fetchEventsOnceFromServer(q, user.uid, queryStart, queryKey, seedLiveQuery, summary, options.confirmFreshness));
    }

    return from(this.fetchEventsOnceCacheFirst(q, user.uid, queryStart, warmServer, queryKey, seedLiveQuery, summary));
  }

  public getEventsPageOnceByWithMeta(
    user: User,
    whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [],
    orderByField: string = 'startDate',
    asc: boolean = false,
    pageSize: number = 25,
    options: GetEventsPageOptions = {},
  ): Observable<GetEventsPageResult> {
    const normalizedPageSize = Math.max(1, Math.floor(pageSize));

    const q: Query<DocumentData> = this.getEventQueryForUser(
      user,
      whereClauses,
      orderByField,
      asc,
      normalizedPageSize + 1,
      options.startAfterCursor || undefined,
    );

    const queryStart = performance.now();

    this.logger.log('[perf] app_event_service_get_events_page_once_query', {
      userID: user.uid,
      whereClauses: whereClauses.length,
      orderByField,
      asc,
      pageSize: normalizedPageSize,
      hasStartAfterCursor: !!options.startAfterCursor,
    });

    return from(this.fetchEventsPageOnceFromServer(q, user.uid, queryStart, normalizedPageSize, options.requireServer === true));
  }

  /**
   * @Deprecated
   * @param user
   * @param where
   * @param orderBy
   * @param asc
   * @param limit
   * @param startAfter
   * @param endBefore
   */
  public getEventsAndActivitiesBy(user: User, where: { fieldPath: string | any, opStr: any, value: any }[] = [], orderBy: string = 'startDate', asc: boolean = false, limit: number = 10, startAfter?: EventInterface, endBefore?: EventInterface): Observable<EventInterface[]> {
    if (startAfter || endBefore) {
      return this.getEventsStartingAfterOrEndingBefore(user, true, where, orderBy, asc, limit, startAfter, endBefore);
    }

    return this._getEventsAndActivities(user, where, orderBy, asc, limit);
  }

  /**
   * Gets the event, activities and some streams depending on the types provided
   * @param user
   * @param eventID
   * @param streamTypes
   */
  public getEventActivitiesAndSomeStreams(user: User, eventID: string, streamTypes: string[], options?: { requirePublic: boolean }) {
    this.logger.log('[AppEventService] getEventActivitiesAndSomeStreams called', {
      userID: user.uid,
      eventID,
      streamTypes,
    });

    if (options?.requirePublic) {
      // Reconfirm sharing before hydration. Keep watching while source files load so revocation
      // cancels delivery of an earlier hydration result, even if the viewer owns the recording.
      return this.getEventDetailsLive(user, eventID, { requirePublic: true }).pipe(
        switchMap(event => event ? this.attachStreamsToEventWithActivities(user, event, streamTypes) : of(null)),
      );
    }

    return this._getEventActivitiesAndAllOrSomeStreams(user, eventID, streamTypes);
  }

  /**
   * Get's the event, activities and all available streams
   * @param user
   * @param eventID
   */
  public getEventActivitiesAndAllStreams(user: User, eventID: string) {
    return this._getEventActivitiesAndAllOrSomeStreams(user, eventID);
  }

  public getActivities(user: Pick<User, 'uid'>, eventID: string): Observable<ActivityInterface[]> {
    this.logger.log(`[AppEventService] getActivities called for event: ${eventID}`);
    const activitiesCollection = collection(this.firestore, 'users', user.uid, 'activities');
    const q = query(activitiesCollection, where('eventID', '==', eventID));

    return (collectionData(q, { idField: 'id' }) as Observable<any[]>).pipe(
      map((activitySnapshots: any[]) => {
        this.logger.log(`[AppEventService] getActivities emitted ${activitySnapshots?.length || 0} activity snapshots for event: ${eventID}`);

        return this.parseActivitiesFromSnapshots(eventID, activitySnapshots);
      }),
    )
  }

  /**
   * One-shot activities fetch for flows that do not require realtime updates.
   */
  public getActivitiesOnceByEvent(user: User, eventID: string): Observable<ActivityInterface[]> {
    return this.getActivitiesOnceByEventWithOptions(user, eventID);
  }

  public getActivitiesOnceByEventWithOptions(
    user: Pick<User, 'uid'>,
    eventID: string,
    options: GetEventsOnceOptions = {},
  ): Observable<ActivityInterface[]> {
    this.logger.log(`[AppEventService] getActivitiesOnceByEvent called for event: ${eventID}`);
    const activitiesCollection = collection(this.firestore, 'users', user.uid, 'activities');
    const q = query(activitiesCollection, where('eventID', '==', eventID));
    const queryStart = performance.now();
    const preferCache = options.preferCache === true;
    const warmServer = options.warmServer === true;

    if (!preferCache) {
      return from(this.fetchActivitiesOnceFromServer(q, user.uid, eventID, queryStart));
    }

    return from(this.fetchActivitiesOnceCacheFirst(q, user.uid, eventID, queryStart, warmServer));
  }

  public getActivitiesOnceByEventsWithOptions(
    user: Pick<User, 'uid'>,
    eventIDs: string[],
    options: GetEventsOnceOptions = {},
  ): Observable<Map<string, ActivityInterface[]>> {
    const normalizedEventIDs = Array.from(new Set(
      (eventIDs || []).map(eventID => `${eventID || ''}`.trim()).filter(Boolean)
    ));

    if (!normalizedEventIDs.length) {
      return of(new Map<string, ActivityInterface[]>());
    }

    this.logger.log('[AppEventService] getActivitiesOnceByEvents called', {
      userID: user.uid,
      eventCount: normalizedEventIDs.length,
      queryChunkCount: Math.ceil(normalizedEventIDs.length / AppEventService.FIRESTORE_IN_QUERY_MAX_IDS),
    });

    const activitiesCollection = collection(this.firestore, 'users', user.uid, 'activities');

    const eventIDChunks = this.chunkValues(
      normalizedEventIDs,
      AppEventService.FIRESTORE_IN_QUERY_MAX_IDS,
    );

    const queryStart = performance.now();
    const preferCache = options.preferCache === true;
    const warmServer = options.warmServer === true;

    const activityQueries = eventIDChunks.map(eventIDChunk =>
      query(activitiesCollection, where('eventID', 'in', eventIDChunk)),
    );

    if (!preferCache) {
      return from(this.fetchActivitiesOnceByEventsFromServer(
        activityQueries,
        user.uid,
        normalizedEventIDs,
        queryStart,
      ));
    }

    return from(this.fetchActivitiesOnceByEventsCacheFirst(
      activityQueries,
      user.uid,
      normalizedEventIDs,
      queryStart,
      warmServer,
    ));
  }

  public getEventMetaData(user: User, eventID: string, serviceName: ServiceNames): Observable<EventMetaDataInterface> {
    const metaDataDoc = doc(this.firestore, 'users', user.uid, 'events', eventID, 'metaData', serviceName);

    return docData(metaDataDoc).pipe(
      map(metaDataSnapshot => {
        return <EventMetaDataInterface>metaDataSnapshot;
      }),
    )
  }

  public observeSavedBenchmarkAnalysis(uid: string, eventId: string): Observable<boolean> {
    const metadata = doc(this.firestore, 'users', uid, 'events', eventId, 'metaData', 'benchmarkAnalysis');

    return docData(metadata, { waitForServer: true }).pipe(map(state => !!state?.['result']));
  }

  public getEventMetaDataKeys(user: User, eventID: string): Observable<string[]> {
    const metaDataCollection = collection(this.firestore, 'users', user.uid, 'events', eventID, 'metaData');

    return from(getDocs(metaDataCollection)).pipe(
      map((querySnapshot) => querySnapshot.docs.map(doc => doc.id))
    );
  }

  public async updateActivityProperties(user: Pick<User, 'uid'>, activityID: string, propertiesToUpdate: any) {
    let sanitizedProperties = propertiesToUpdate;

    if (propertiesToUpdate && typeof propertiesToUpdate === 'object' && !Array.isArray(propertiesToUpdate)) {
      sanitizedProperties = this.stripImmutableActivityIdentityFields(
        sanitizeActivityFirestoreWritePayload(propertiesToUpdate as Record<string, unknown>)
      );
    }

    return updateDoc(doc(this.firestore, 'users', user.uid, 'activities', activityID), sanitizedProperties);
  }

  /**
   * Atomic patch update for activity + parent event edit flows.
   * Both patch payloads are sanitized at the write boundary.
   */
  public async updateActivityAndEventProperties(
    user: Pick<User, 'uid'>,
    eventID: string,
    activityID: string,
    activityPatch: any,
    eventPatch: any,
  ): Promise<void> {
    let sanitizedActivityPatch = activityPatch;

    if (activityPatch && typeof activityPatch === 'object' && !Array.isArray(activityPatch)) {
      sanitizedActivityPatch = this.stripImmutableActivityIdentityFields(
        sanitizeActivityFirestoreWritePayload(activityPatch as Record<string, unknown>)
      );
    }

    let sanitizedEventPatch = eventPatch;

    if (eventPatch && typeof eventPatch === 'object' && !Array.isArray(eventPatch)) {
      sanitizedEventPatch = this.stripServerOwnedEventMetadata(
        sanitizeEventFirestoreWritePayload(eventPatch as Record<string, unknown>)
      );
    }

    const activityPatchIsObject = !!sanitizedActivityPatch && typeof sanitizedActivityPatch === 'object' && !Array.isArray(sanitizedActivityPatch);
    const eventPatchIsObject = !!sanitizedEventPatch && typeof sanitizedEventPatch === 'object' && !Array.isArray(sanitizedEventPatch);
    const hasActivityPatch = activityPatchIsObject && Object.keys(sanitizedActivityPatch as Record<string, unknown>).length > 0;
    const hasEventPatch = eventPatchIsObject && Object.keys(sanitizedEventPatch as Record<string, unknown>).length > 0;

    if (!hasActivityPatch && !hasEventPatch) {
      return;
    }

    const batch = writeBatch(this.firestore);

    if (hasActivityPatch) {
      const activityRef = doc(this.firestore, 'users', user.uid, 'activities', activityID);
      batch.update(activityRef, sanitizedActivityPatch);
    }

    if (hasEventPatch) {
      const eventRef = doc(this.firestore, 'users', user.uid, 'events', eventID);
      batch.update(eventRef, sanitizedEventPatch);
    }

    await batch.commit();
  }

  /** Owner-scoped transaction: retain other pairs and reject a report overtaken by reparse. */
  public async saveBenchmarkResult(user: Pick<User, 'uid'>, eventID: string, result: BenchmarkResult, expectedSourceRevision = 0) {
    const eventRef = doc(this.firestore, 'users', user.uid, 'events', eventID);

    return runTransaction(this.firestore, async transaction => {
      const snapshot = await transaction.get(eventRef);

      if (!snapshot.exists()) throw new BenchmarkSourceChangedError();
      const current = snapshot.data();

      if (current['benchmarkSourceWritePending'] === true
        || (current['benchmarkSourceRevision'] ?? 0) !== expectedSourceRevision) throw new BenchmarkSourceChangedError();
      const legacy = current['benchmarkResult'] as BenchmarkResult | undefined;

      const previousResults = Object.keys(current['benchmarkResults'] || {}).length ? current['benchmarkResults'] : (legacy
        ? { [getBenchmarkPairKey(legacy.referenceId, legacy.testId)]: legacy } : {});

      const benchmarkResults: Record<string, BenchmarkResult> = {
        ...previousResults,
        [getBenchmarkPairKey(result.referenceId, result.testId)]: result,
      };

      const benchmarkDevices = [...new Set(Object.values(benchmarkResults).flatMap(report =>
        [report.referenceName, report.testName]
          .filter((name): name is string => typeof name === 'string' && !!name.trim())
          .map(name => name.trim().replace(/\s+/g, ' ').toLowerCase()),
      ))];

      const benchmarkLatestAt = Object.values(benchmarkResults).reduce((latest, report) => {
        const timestamp = this.fileService.toDate(report.timestamp);

        return timestamp && Number.isFinite(timestamp.getTime()) && timestamp.getTime() > latest.getTime()
          ? timestamp : latest;
      }, result.timestamp);

      const patch = sanitizeEventFirestoreWritePayload({ benchmarkResults, hasBenchmark: true, benchmarkDevices, benchmarkLatestAt });
      transaction.update(eventRef, patch);
      // Firestore returns Timestamp objects for retained pairs; normalize before caching them in the UI.
      const hydrated = {} as AppEventInterface;
      this.benchmarkAdapter.applyBenchmarkFieldsFromFirestore(hydrated, patch);

      return { ...patch, benchmarkResults: hydrated.benchmarkResults! };
    });
  }

  public async updateEventProperties(user: Pick<User, 'uid'>, eventID: string, propertiesToUpdate: any) {
    // @todo check if properties are allowed on object via it's JSON export interface keys
    // Mandatory shared write policy: sanitize ad-hoc event patch payloads before updateDoc.
    let sanitizedProperties = propertiesToUpdate;

    if (propertiesToUpdate && typeof propertiesToUpdate === 'object' && !Array.isArray(propertiesToUpdate)) {
      sanitizedProperties = this.stripServerOwnedEventMetadata(
        sanitizeEventFirestoreWritePayload(propertiesToUpdate as Record<string, unknown>)
      );
    }

    return updateDoc(doc(this.firestore, 'users', user.uid, 'events', eventID), sanitizedProperties);
  }

  /**
   * Deletes an event document from Firestore.
   * 
   * Note: Storage cleanup (original files) and linked activity deletion
   * are handled by the `cleanupEventFile` Cloud Function which triggers
   * on document deletion. See: functions/src/events/cleanup.ts
   */
  public async deleteAllEventData(user: Pick<User, 'uid'>, eventID: string): Promise<boolean> {
    await deleteDoc(doc(this.firestore, 'users', user.uid, 'events', eventID));

    return true;
  }

  public async getEventAsGPXBloB(user: User, event: AppEventInterface): Promise<Blob> {
    const populatedEvent = await this.attachStreamsToEventWithActivities(user, event, undefined, false, true).pipe(take(1)).toPromise();

    const hasPositionData = (populatedEvent?.getActivities?.() || []).some((activity) => {
      try {
        return activity?.hasPositionData?.() === true;
      } catch {
        return false;
      }
    });

    if (!hasPositionData) {
      throw new Error('No positional data found for GPX export.');
    }

    const gpxString = await new EventExporterGPX().getAsString(populatedEvent);

    return (new Blob(
      [gpxString],
      { type: new EventExporterGPX().fileType },
    ));
  }

  public ngOnDestroy() {
    this.clearEventQuerySeeds();
  }

  /**
   * Requires an event with activities
   * @todo this should be internal
   * @param user
   * @param event
   * @param streamTypes
   * @param merge
   * @param skipEnrichment
   * @param hydrationMode `replace_activities` is intended for regeneration callers only.
   * @private
   */
  public attachStreamsToEventWithActivities(
    user: User,
    event: AppEventInterface,
    streamTypes?: string[],
    merge: boolean = true,
    skipEnrichment: boolean = false,
    hydrationMode: SourceHydrationMode = 'attach_source_data',
    downloadFileOptions?: DownloadFileOptions,
  ): Observable<EventInterface> {
    this.logger.log(`[AppEventService] attachStreams for ${event.getID()}. originalFile: ${!!event.originalFile}, originalFiles: ${!!event.originalFiles}`);

    const hasOriginalFiles = (event.originalFiles && event.originalFiles.length > 0)
      || (event.originalFile && event.originalFile.path);

    if (!hasOriginalFiles) {
      this.logger.error('[AppEventService] Failed to hydrate event due to missing original source file metadata', {
        eventID: event.getID(),
      });

      return throwError(() => new Error('No original source file metadata found for event hydration.'));
    }

    const parseOptions = {
      skipEnrichment,
      strictAllFilesRequired: true,
      preserveActivityIdsFromEvent: true,
      mergeMultipleFiles: true,
      ...(streamTypes && streamTypes.length > 0 ? { streamTypes } : {}),
    };

    const parseOptionsWithDownload = {
      ...parseOptions,
      ...(downloadFileOptions?.metadataCacheTtlMs === undefined ? {} : { metadataCacheTtlMs: downloadFileOptions.metadataCacheTtlMs }),
      ...(downloadFileOptions?.bypassCachedBytes ? { bypassCachedBytes: true } : {}),
    };

    return from(this.originalFileHydrationService.parseEventFromOriginalFiles(event, parseOptionsWithDownload)).pipe(
      map((parseResult) => {
        const fullEvent = parseResult.finalEvent;

        if (!fullEvent) {
          throw new Error('Could not build event from original source files');
        }

        if (merge === false) {
          fullEvent.setID(event.getID());

          return fullEvent;
        }

        // Regeneration mode: replace activity objects with parsed ones from source files.
        if (hydrationMode === 'replace_activities') {
          event.clearActivities();
          event.addActivities(fullEvent.getActivities());

          return event;
        }

        this.attachParsedSourceDataToExistingActivities(event, fullEvent);

        return event;
      }),
      catchError((error) => {
        this.logger.error('[AppEventService] Failed to hydrate streams from original files', {
          eventID: event.getID(),
          hydrationMode,
          error,
        });

        return throwError(() => error);
      }),
    );
  }

  private attachParsedSourceDataToExistingActivities(
    event: AppEventInterface,
    parsedEvent: EventInterface,
  ): void {
    const existingActivities = event.getActivities() || [];
    const parsedActivities = parsedEvent.getActivities() || [];
    const parsedActivitiesByID = new Map<string, ActivityInterface>();
    const duplicateParsedIDs = new Set<string>();
    let parsedActivitiesMissingID = 0;

    parsedActivities.forEach((parsedActivity) => {
      const parsedActivityID = parsedActivity.getID();

      if (!parsedActivityID) {
        parsedActivitiesMissingID += 1;

        return;
      }

      if (parsedActivitiesByID.has(parsedActivityID)) {
        duplicateParsedIDs.add(parsedActivityID);
      }

      parsedActivitiesByID.set(parsedActivityID, parsedActivity);
    });

    const unmatchedExistingActivityIDs: string[] = [];
    let attachedCount = 0;
    existingActivities.forEach((existingActivity) => {
      const existingActivityID = existingActivity.getID();

      if (!existingActivityID) {
        unmatchedExistingActivityIDs.push('(missing-id)');

        return;
      }

      const parsedActivity = parsedActivitiesByID.get(existingActivityID);

      if (!parsedActivity) {
        unmatchedExistingActivityIDs.push(existingActivityID);

        return;
      }

      const parsedStreams = parsedActivity.getAllStreams();
      existingActivity.clearStreams();
      existingActivity.addStreams(parsedStreams);

      // Carry only explicit parsed manufacturer evidence into this in-memory view.
      // Friendly/user-edited device names cannot establish metric provenance.
      if (parsedActivity.creator?.manufacturer && existingActivity.creator && !existingActivity.creator.manufacturer) {
        existingActivity.creator.manufacturer = parsedActivity.creator.manufacturer;
      }

      existingActivity.setDiveSourceRecords(parsedActivity.getDiveSourceRecords());
      parsedActivitiesByID.delete(existingActivityID);
      attachedCount += 1;
    });

    const unmatchedParsedActivityIDs = Array.from(parsedActivitiesByID.keys());

    if (
      unmatchedExistingActivityIDs.length > 0
      || unmatchedParsedActivityIDs.length > 0
      || parsedActivitiesMissingID > 0
      || duplicateParsedIDs.size > 0
    ) {
      this.logger.warn('[AppEventService] Source hydration attached matched activity IDs only', {
        eventID: event.getID(),
        attachedCount,
        existingActivitiesCount: existingActivities.length,
        parsedActivitiesCount: parsedActivities.length,
        unmatchedExistingActivityIDs,
        unmatchedParsedActivityIDs,
        parsedActivitiesMissingID,
        duplicateParsedActivityIDs: Array.from(duplicateParsedIDs),
      });
    }
  }

  private async calculateStreamsFromWithOrchestration(event: AppEventInterface, skipEnrichment: boolean = false): Promise<EventInterface> {
    this.logger.log('Calculating streams orchestration for event', event.getID());

    // 1. Array Strategy
    if (event.originalFiles && event.originalFiles.length > 0) {
      this.logger.log(`Orchestrating fetch and merge for ${event.originalFiles.length} files`);
      const promises = event.originalFiles.map(fileMeta => this.fetchAndParseOneFile(fileMeta, skipEnrichment));
      const parsedEvents = await Promise.all(promises);

      // remove nulls if any failure
      const validEvents = parsedEvents.filter(e => !!e);

      if (validEvents.length === 0) return null;

      const finalEvent = validEvents.length === 1 ? validEvents[0] : EventUtilities.mergeEvents(validEvents);

      this.carryMatchedActivityEdits(event, finalEvent);

      return finalEvent;
    }

    // 2. Legacy Single Strategy
    const originalFile = event.originalFile;

    if (!originalFile || !originalFile.path) {
      this.logger.warn('Original file path missing', originalFile);

      return null;
    }

    const res = await this.fetchAndParseOneFile(originalFile, skipEnrichment);

    if (res && res.getActivities().length > 0) {
      this.carryMatchedActivityEdits(event, res);
    }

    return res;
  }

  private carryMatchedActivityEdits(saved: EventInterface, parsed: EventInterface): void {
    const before = saved.getActivities(), after = parsed.getActivities();
    const { assignments } = resolveActivityIdentityAssignments(before as ActivityIdentityLike[], after as ActivityIdentityLike[]);
    assignments.forEach((existingIndex, parsedIndex) => {
      const id = before[existingIndex].getID();

      if (!id) return;
      after[parsedIndex].setID(id);
      this.applyUserActivityOverrides(before[existingIndex], after[parsedIndex]);
    });
  }

  /**
   * Preserve user-edited fields from Firestore activity docs when source-file parsing rebuilds activities.
   * Currently used for device rename persistence across reload.
   */
  private applyUserActivityOverrides(existingActivity: ActivityInterface, parsedActivity: ActivityInterface): void {
    if (!existingActivity || !parsedActivity) return;
    carryActivitySourceIdentity(existingActivity, parsedActivity);
    carryActivityAscentCorrection(existingActivity, parsedActivity);

    const existingCreatorName = getActivityCreatorNameCarryover(
      existingActivity.creator?.name,
      parsedActivity.creator?.name,
    );

    if (existingCreatorName && parsedActivity.creator) {
      parsedActivity.creator.name = existingCreatorName;
    }
  }

  private cacheService = inject(AppCacheService);

  // ... (imports)

  public async downloadFile(path: string, options?: DownloadFileOptions): Promise<ArrayBuffer> {
    if (options === undefined) {
      return this.originalFileHydrationService.downloadFile(path);
    }

    return this.originalFileHydrationService.downloadFile(path, options);
  }

  public async downloadOriginalFile(path: string, options?: DownloadFileOptions): Promise<ArrayBuffer> {
    return this.downloadFile(path, {
      ...options,
      decompress: false,
    });
  }

  public getOriginalEventFiles(event: Pick<AppEventInterface, 'originalFiles' | 'originalFile'>): NonNullable<AppEventInterface['originalFiles']> {
    if (Array.isArray(event.originalFiles) && event.originalFiles.length > 0) {
      return event.originalFiles.filter(file => typeof file?.path === 'string' && file.path.trim().length > 0);
    }

    return typeof event.originalFile?.path === 'string' && event.originalFile.path.trim().length > 0
      ? [event.originalFile]
      : [];
  }

  public getOriginalEventDownloadSources(
    event: Pick<AppEventInterface, 'originalFiles' | 'originalFile' | 'startDate'> & { getID?: () => string },
  ): OriginalEventDownloadSource[] {
    const originalFiles = this.getOriginalEventFiles(event);

    if (!originalFiles.length) {
      return [];
    }

    const eventDate = this.fileService.toDate(event.startDate);
    const eventId = typeof event.getID === 'function' ? event.getID() : null;
    const totalFiles = originalFiles.length;

    return originalFiles.map((file, index) => {
      const extension = this.fileService.getExtensionFromPath(file.originalFilename || file.path, 'fit');
      const fileDate = this.fileService.toDate(file.startDate) || eventDate;
      const hasOriginalFilename = typeof file.originalFilename === 'string' && file.originalFilename.trim().length > 0;

      const downloadFileName = hasOriginalFilename
        ? this.fileService.resolveOriginalSourceFileName(file, extension, 'original-file')
        : this.fileService.generateDateBasedFilename(
          fileDate,
          extension,
          totalFiles > 1 ? index + 1 : undefined,
          totalFiles,
          eventId,
        );

      return {
        ...file,
        fallbackDate: eventDate,
        eventId,
        downloadFileName,
      };
    });
  }

  private async fetchAndParseOneFile(fileMeta: OriginalTcxSource, skipEnrichment: boolean = false): Promise<EventInterface> {
    try {
      const arrayBuffer = await this.downloadFile(fileMeta.path);

      const parts = fileMeta.path.split('.');
      let extension = parts.pop()?.toLowerCase();

      if (extension === 'gz') {
        extension = parts.pop()?.toLowerCase();
      }

      let newEvent: EventInterface;

      const options = originalParsingOptions(fileMeta.path);

      if (extension === 'fit') {
        newEvent = await EventImporterFIT.getFromArrayBuffer(arrayBuffer, options);
      } else if (extension === 'gpx') {
        const text = new TextDecoder().decode(arrayBuffer);
        newEvent = await EventImporterGPX.getFromString(text, null, options);
      } else if (extension === 'tcx') {
        const text = new TextDecoder().decode(arrayBuffer);
        const xml = new DOMParser().parseFromString(text, 'application/xml');
        newEvent = await EventImporterTCX.getFromXML(prepareOriginalTcx(xml, fileMeta), options);
      } else if (extension === 'json') {
        const text = new TextDecoder().decode(arrayBuffer);
        const json = JSON.parse(text);
        const { sanitizedJson } = EventJSONSanitizer.sanitize(json);
        newEvent = await EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(sanitizedJson));
      } else if (extension === 'sml') {
        const text = new TextDecoder().decode(arrayBuffer);
        newEvent = await EventImporterSuuntoSML.getFromXML(text);
      } else {
        throw new Error(`Unsupported original file extension: ${extension}`);
      }

      // Polyfill Time stream if missing
      if (newEvent) {
        if (!skipEnrichment) {
          newEvent.getActivities().forEach(activity => {
            try {
              this.appEventUtilities.enrich(activity, ['Time', 'Duration']);
            } catch (e) {
              // Ignore duplicate stream errors as it means the stream already exists (possibly due to caching)
              if (e.message && e.message.indexOf('Duplicate type of stream') > -1) {
                this.logger.warn('Duplicate stream warning during enrichment:', e);
              } else {
                throw e;
              }
            }
          });
        }
      }

      return newEvent;
    } catch (e) {
      this.logger.error('Error in fetchAndParseOneFile', e);

      // throw e; // Don't throw to allow partial success in array? 
      // Actually if one fails in array, what do we do? 
      // For now, let's return null and filter it out, logging error
      return null;
    }
  }

  private _getEventActivitiesAndAllOrSomeStreams(user: User, eventID, streamTypes?: string[]) {
    this.logger.log('[AppEventService] _getEventActivitiesAndAllOrSomeStreams started', {
      userID: user.uid,
      eventID,
      streamTypes: streamTypes || 'all',
    });

    return this.getEventAndActivities(user, eventID).pipe(switchMap((event) => { // Not sure about switch or merge
      if (!event) {
        this.logger.log('[AppEventService] _getEventActivitiesAndAllOrSomeStreams received null event', { eventID });

        return of(null);
      }

      this.logger.log('[AppEventService] _getEventActivitiesAndAllOrSomeStreams attaching streams', {
        eventID: event.getID(),
        activityCount: event.getActivities()?.length || 0,
        streamTypes: streamTypes || 'all',
      });

      // Get all the streams for all activities and subscribe to them with latest emition for all streams
      return this.attachStreamsToEventWithActivities(user, event, streamTypes)
    }), tap((resultEvent) => {
      this.logger.log('[AppEventService] _getEventActivitiesAndAllOrSomeStreams emission', {
        eventID: resultEvent?.getID?.() ?? null,
        activityCount: resultEvent?.getActivities?.()?.length || 0,
      });
    }))
  }

  private getEventsStartingAfterOrEndingBefore(user: User, getActivities: boolean, whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [], orderByField: string = 'startDate', asc: boolean = false, limitCount: number = 10, startAfterDoc: EventInterface, endBeforeDoc?: EventInterface): Observable<EventInterface[]> {
    const observables: Observable<DocumentSnapshot>[] = [];

    if (startAfterDoc) {
      observables.push(
        from(getDoc(doc(this.firestore, 'users', user.uid, 'events', startAfterDoc.getID())))
      )
    }

    if (endBeforeDoc) {
      observables.push(
        from(getDoc(doc(this.firestore, 'users', user.uid, 'events', endBeforeDoc.getID())))
      )
    }

    return zip(...observables).pipe(switchMap(([resultA, resultB]) => {
      // resultA is startAfter snapshot, resultB is endBefore snapshot (if both exist) or resultA if only one exists
      // Wait, zip emits inputs in order.
      const startAfterSnap = startAfterDoc ? resultA : null;
      const endBeforeSnap = endBeforeDoc ? (startAfterDoc ? resultB : resultA) : null;

      if (startAfterDoc && endBeforeDoc) {
        return getActivities ? this._getEventsAndActivities(user, whereClauses, orderByField, asc, limitCount, startAfterSnap, endBeforeSnap) : this._getEvents(user, whereClauses, orderByField, asc, limitCount, startAfterSnap, endBeforeSnap);
      }

      // If only start after
      if (startAfterDoc) {
        return getActivities ? this._getEventsAndActivities(user, whereClauses, orderByField, asc, limitCount, startAfterSnap) : this._getEvents(user, whereClauses, orderByField, asc, limitCount, startAfterSnap);
      }

      // If only endAt
      return getActivities ? this._getEventsAndActivities(user, whereClauses, orderByField, asc, limitCount, null, endBeforeSnap) : this._getEvents(user, whereClauses, orderByField, asc, limitCount, null, endBeforeSnap);
    }));
  }

  private _getEvents(...args: Parameters<AppEventService['_getEventReads']>): Observable<EventInterface[]> {
    return this._getEventReads(...args).pipe(map(events => this.requireFullEvents(events)));
  }

  private _getEventReads(user: User, whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [], orderByField: string = 'startDate', asc: boolean = false, limitCount: number = 10, startAfterDoc?: any, endBeforeDoc?: any, summary = false, preferFirstServerSnapshotMs?: number): Observable<EventRead[]> {
    this.logger.log('[AppEventService] _getEvents fetching. user:', user.uid, 'where:', JSON.stringify(whereClauses));
    const q: Query<DocumentData> = this.getEventQueryForUser(user, whereClauses, orderByField, asc, limitCount, startAfterDoc, endBeforeDoc);
    const queryStart = performance.now();

    const queryKey = (!startAfterDoc && !endBeforeDoc)
      ? `${summary ? 'summary:' : ''}${this.buildEventQueryKey(user.uid, whereClauses, orderByField, asc, limitCount)}`
      : null;

    const queryKeyDigest = this.buildQueryKeyDigest(queryKey);
    this.logger.log('[perf] app_event_service_get_events_live_query', {
      userID: user.uid,
      whereClauses: whereClauses.length,
      orderByField,
      asc,
      limitCount,
      queryKeyDigest,
    });

    return this.listenToEventQueryData(q, user.uid, queryStart, queryKey, summary, preferFirstServerSnapshotMs).pipe(
      tap((events: EventRead[]) => {
        this.logger.log(`[AppEventService] _getEvents emitted ${events?.length || 0} event snapshots for user: ${user.uid}`);
      })
    );
  }

  private listenToEventQueryData(
    q: Query<DocumentData>,
    userID: string,
    queryStart: number,
    queryKey: string | null,
    summary = false,
    preferFirstServerSnapshotMs?: number,
  ): Observable<EventRead[]> {
    return new Observable<EventRead[]>((subscriber) => {
      let emissionCount = 0;
      let hasEmitted = false;
      const initialSeed = this.consumeEventQuerySeed(queryKey);
      const seedEventsById = initialSeed?.eventsById ?? new Map<string, EventRead>();
      const seedFingerprintsById = initialSeed?.fingerprintsById ?? new Map<string, string>();
      const queryKeyDigest = this.buildQueryKeyDigest(queryKey);
      const eventsById = new Map<string, EventRead>();
      let orderedIds: string[] = [];
      let seedMatchCount = 0;
      let seedMismatchCount = 0;
      let seedMissingCount = 0;

      this.logger.log('[perf] app_event_service_live_query_seed_context', {
        userID,
        queryKeyDigest,
        hasSeed: !!initialSeed,
        seedEventCount: seedEventsById.size,
        seedFingerprintCount: seedFingerprintsById.size,
      });

      const hydrateEventForDoc = (
        doc: QueryDocumentSnapshot<DocumentData>,
      ): { event: EventRead; reusedSeed: boolean } => {
        const seedEvent = seedEventsById.get(doc.id);
        const docFingerprint = seedEvent ? this.buildEventDocFingerprint(doc.id, doc.data()) : null;

        if (seedEvent && seedFingerprintsById.get(doc.id) === docFingerprint) {
          seedMatchCount += 1;

          return { event: seedEvent, reusedSeed: true };
        }

        if (seedEvent) {
          seedMismatchCount += 1;
        } else {
          seedMissingCount += 1;
        }

        return {
          event: this.deserializeEventReadFromDoc(doc, 'Unknown Data Types in _getEvents', summary),
          reusedSeed: false,
        };
      };

      const removeIdFromOrder = (id: string, expectedIndex?: number): void => {
        if (typeof expectedIndex === 'number' && expectedIndex >= 0 && orderedIds[expectedIndex] === id) {
          orderedIds.splice(expectedIndex, 1);

          return;
        }

        const index = orderedIds.indexOf(id);

        if (index >= 0) {
          orderedIds.splice(index, 1);
        }
      };

      const resyncOrderIfNeeded = (
        querySnapshot: QuerySnapshot<DocumentData>,
        updateCount: { changedDocs: number; reusedSeedDocs: number },
      ): void => {
        if (orderedIds.length === querySnapshot.size) {
          return;
        }

        orderedIds = querySnapshot.docs.map((doc) => doc.id);
        const nextIds = new Set(orderedIds);

        for (const id of eventsById.keys()) {
          if (!nextIds.has(id)) {
            eventsById.delete(id);
          }
        }

        for (const doc of querySnapshot.docs) {
          if (!eventsById.has(doc.id)) {
            const { event, reusedSeed } = hydrateEventForDoc(doc);
            eventsById.set(doc.id, event);

            if (reusedSeed) {
              updateCount.reusedSeedDocs += 1;
            } else {
              updateCount.changedDocs += 1;
            }
          }
        }
      };

      const listen = (next: (snapshot: QuerySnapshot<DocumentData>) => void, error: (error: unknown) => void) => (
        preferFirstServerSnapshotMs
          ? observePreferredQuerySnapshots(q, preferFirstServerSnapshotMs).subscribe({ next, error })
          : onSnapshot(q, { includeMetadataChanges: false }, next, error)
      );

      return listen(
        (querySnapshot: QuerySnapshot<DocumentData>) => {
          const docChanges = querySnapshot.docChanges({ includeMetadataChanges: false });

          // Ignore follow-up snapshots that have zero document changes.
          // These can occur during cache/server reconciliation and are duplicates for dashboard usage.
          if (hasEmitted && docChanges.length === 0) {
            this.logger.log('[perf] app_event_service_get_events_collection_emit_skipped', {
              durationMs: Number((performance.now() - queryStart).toFixed(2)),
              snapshots: querySnapshot?.size || 0,
              userID,
              reason: 'no_doc_changes',
              queryKeyDigest,
            });

            return;
          }

          hasEmitted = true;
          emissionCount += 1;
          this.logger.log('[perf] app_event_service_get_events_collection_emit', {
            durationMs: Number((performance.now() - queryStart).toFixed(2)),
            emissionCount,
            snapshots: querySnapshot?.size || 0,
            userID,
            queryKeyDigest,
          });

          const deserializeStart = performance.now();
          const updateCount = { changedDocs: 0, reusedSeedDocs: 0 };

          for (const change of docChanges) {
            const docId = change.doc.id;

            if (change.type === 'removed') {
              eventsById.delete(docId);
              removeIdFromOrder(docId, change.oldIndex);
              continue;
            }

            const { event, reusedSeed } = hydrateEventForDoc(change.doc);
            eventsById.set(docId, event);

            if (reusedSeed) {
              updateCount.reusedSeedDocs += 1;
            } else {
              updateCount.changedDocs += 1;
            }

            removeIdFromOrder(docId, change.oldIndex);
            const insertIndex = change.newIndex >= 0 ? change.newIndex : orderedIds.length;
            orderedIds.splice(insertIndex, 0, docId);
          }

          resyncOrderIfNeeded(querySnapshot, updateCount);

          const events = orderedIds
            .map((id) => eventsById.get(id))
            .filter((event): event is EventRead => !!event);

          this.logger.log('[perf] app_event_service_get_events_deserialize', {
            durationMs: Number((performance.now() - deserializeStart).toFixed(2)),
            snapshots: querySnapshot?.size || 0,
            changedDocs: updateCount.changedDocs,
            reusedSeedDocs: updateCount.reusedSeedDocs,
            seedMatchDocs: seedMatchCount,
            seedMismatchDocs: seedMismatchCount,
            seedMissingDocs: seedMissingCount,
            seedEventCount: seedEventsById.size,
            queryKeyDigest,
            userID,
          });

          subscriber.next(events);
        },
        (error) => subscriber.error(error)
      );
    });
  }

  private async fetchEventsOnceCacheFirst(
    q: any,
    userID: string,
    queryStart: number,
    warmServer: boolean,
    queryKey: string,
    seedLiveQuery: boolean,
    summary = false,
  ): Promise<GetEventSummariesOnceResult> {
    const cacheStart = performance.now();

    try {
      const cacheSnapshot = await getDocsFromCache(q);
      const cacheEvents = this.deserializeEventReadsFromQueryDocs(cacheSnapshot.docs, userID, 'app_event_service_get_events_once_cache_deserialize', cacheSnapshot.size, summary);
      this.logger.info('[perf] app_event_service_get_events_once_cache_first_hit', {
        durationMs: Number((performance.now() - cacheStart).toFixed(2)),
        snapshots: cacheSnapshot?.size || 0,
        fromCache: cacheSnapshot?.metadata?.fromCache,
        hasPendingWrites: cacheSnapshot?.metadata?.hasPendingWrites,
        userID,
      });

      if ((cacheSnapshot?.size || 0) > 0) {
        if (seedLiveQuery) {
          this.storeEventQuerySeed(queryKey, cacheSnapshot.docs, cacheEvents);
        }

        if (warmServer) {
          this.warmEventsOnceServerQuery(q, userID);
        }

        return {
          events: cacheEvents,
          source: 'cache',
        };
      }

      this.logger.info('[perf] app_event_service_get_events_once_cache_first_fallback', {
        reason: 'empty_cache',
        userID,
      });
    } catch (error: any) {
      this.logger.warn('[perf] app_event_service_get_events_once_cache_first_failed', {
        durationMs: Number((performance.now() - cacheStart).toFixed(2)),
        userID,
        code: error?.code,
        message: error?.message,
      });
    }

    return this.fetchEventsOnceFromServer(q, userID, queryStart, queryKey, seedLiveQuery, summary);
  }

  private async fetchEventsOnceFromServer(
    q: any,
    userID: string,
    queryStart: number,
    queryKey: string,
    seedLiveQuery: boolean,
    summary = false,
    confirmFreshness = false,
  ): Promise<GetEventSummariesOnceResult> {
    const querySnapshot = await getDocs(q);

    if (confirmFreshness && (querySnapshot.metadata?.fromCache !== false || querySnapshot.metadata?.hasPendingWrites !== false)) {
      return { events: [], source: 'cache' };
    }

    this.logger.info('[perf] app_event_service_get_events_once_get_docs', {
      durationMs: Number((performance.now() - queryStart).toFixed(2)),
      snapshots: querySnapshot?.size || 0,
      fromCache: querySnapshot?.metadata?.fromCache,
      hasPendingWrites: querySnapshot?.metadata?.hasPendingWrites,
      userID,
    });
    const events = this.deserializeEventReadsFromQueryDocs(querySnapshot.docs, userID, 'app_event_service_get_events_once_deserialize', querySnapshot.size, summary);

    if (seedLiveQuery) {
      this.storeEventQuerySeed(queryKey, querySnapshot.docs, events);
    }

    return {
      events,
      source: 'server',
    };
  }

  private async fetchEventsPageOnceFromServer(
    q: Query<DocumentData>,
    userID: string,
    queryStart: number,
    pageSize: number,
    requireServer = false,
  ): Promise<GetEventsPageResult> {
    const querySnapshot = await (requireServer ? getDocsFromServer(q) : getDocs(q));
    const pageDocs = querySnapshot.docs.slice(0, pageSize);
    this.logger.info('[perf] app_event_service_get_events_page_once_get_docs', {
      durationMs: Number((performance.now() - queryStart).toFixed(2)),
      snapshots: querySnapshot?.size || 0,
      returnedDocs: pageDocs.length,
      fromCache: querySnapshot?.metadata?.fromCache,
      hasPendingWrites: querySnapshot?.metadata?.hasPendingWrites,
      userID,
      pageSize,
    });

    return {
      events: this.deserializeEventsFromQueryDocs(
        pageDocs,
        userID,
        'app_event_service_get_events_page_once_deserialize',
        pageDocs.length,
      ),
      source: 'server',
      firstCursor: pageDocs[0] || null,
      lastCursor: pageDocs[pageDocs.length - 1] || null,
      hasMore: querySnapshot.docs.length > pageSize,
    };
  }

  private warmEventsOnceServerQuery(q: any, userID: string): void {
    const warmStart = performance.now();
    void getDocs(q).then((snapshot) => {
      this.logger.info('[perf] app_event_service_get_events_once_warm_server', {
        durationMs: Number((performance.now() - warmStart).toFixed(2)),
        snapshots: snapshot?.size || 0,
        fromCache: snapshot?.metadata?.fromCache,
        hasPendingWrites: snapshot?.metadata?.hasPendingWrites,
        userID,
      });
    }).catch((error: any) => {
      this.logger.warn('[perf] app_event_service_get_events_once_warm_server_failed', {
        durationMs: Number((performance.now() - warmStart).toFixed(2)),
        userID,
        code: error?.code,
        message: error?.message,
      });
    });
  }

  private async fetchActivitiesOnceCacheFirst(
    q: any,
    userID: string,
    eventID: string,
    queryStart: number,
    warmServer: boolean,
  ): Promise<ActivityInterface[]> {
    const cacheStart = performance.now();

    try {
      const cacheSnapshot = await getDocsFromCache(q);
      const cacheActivities = this.parseActivitiesFromQueryDocs(eventID, cacheSnapshot.docs);
      this.logger.info('[perf] app_event_service_get_activities_once_cache_first_hit', {
        durationMs: Number((performance.now() - cacheStart).toFixed(2)),
        snapshots: cacheSnapshot?.size || 0,
        fromCache: cacheSnapshot?.metadata?.fromCache,
        hasPendingWrites: cacheSnapshot?.metadata?.hasPendingWrites,
        userID,
        eventID,
      });

      if ((cacheSnapshot?.size || 0) > 0) {
        if (warmServer) {
          this.warmActivitiesOnceServerQuery(q, userID, eventID);
        }

        return cacheActivities;
      }

      this.logger.info('[perf] app_event_service_get_activities_once_cache_first_fallback', {
        reason: 'empty_cache',
        userID,
        eventID,
      });
    } catch (error: any) {
      this.logger.warn('[perf] app_event_service_get_activities_once_cache_first_failed', {
        durationMs: Number((performance.now() - cacheStart).toFixed(2)),
        userID,
        eventID,
        code: error?.code,
        message: error?.message,
      });
    }

    return this.fetchActivitiesOnceFromServer(q, userID, eventID, queryStart);
  }

  private async fetchActivitiesOnceByEventsCacheFirst(
    activityQueries: Query<DocumentData>[],
    userID: string,
    eventIDs: string[],
    queryStart: number,
    warmServer: boolean,
  ): Promise<Map<string, ActivityInterface[]>> {
    const cacheStart = performance.now();

    try {
      const cacheSnapshots = await Promise.all(activityQueries.map(q => getDocsFromCache(q)));
      const cacheDocs = cacheSnapshots.flatMap(snapshot => snapshot.docs);
      const cacheCoversRequestedEvents = this.queryDocsCoverEventIDs(cacheDocs, eventIDs);
      this.logger.info('[perf] app_event_service_get_activities_once_by_events_cache_first_hit', {
        durationMs: Number((performance.now() - cacheStart).toFixed(2)),
        snapshots: cacheDocs.length,
        queryChunks: activityQueries.length,
        eventCount: eventIDs.length,
        userID,
      });

      if (cacheCoversRequestedEvents) {
        if (warmServer) {
          this.warmActivitiesOnceByEventsServerQueries(activityQueries, userID, eventIDs.length);
        }

        return this.parseActivitiesFromQueryDocsByEvent(eventIDs, cacheDocs);
      }

      this.logger.info('[perf] app_event_service_get_activities_once_by_events_cache_first_fallback', {
        reason: cacheDocs.length > 0 ? 'partial_cache' : 'empty_cache',
        userID,
        eventCount: eventIDs.length,
      });
    } catch (error: any) {
      this.logger.warn('[perf] app_event_service_get_activities_once_by_events_cache_first_failed', {
        durationMs: Number((performance.now() - cacheStart).toFixed(2)),
        userID,
        eventCount: eventIDs.length,
        code: error?.code,
        message: error?.message,
      });
    }

    return this.fetchActivitiesOnceByEventsFromServer(activityQueries, userID, eventIDs, queryStart);
  }

  private async fetchActivitiesOnceFromServer(
    q: any,
    userID: string,
    eventID: string,
    queryStart: number,
  ): Promise<ActivityInterface[]> {
    const querySnapshot = await getDocs(q);
    this.logger.info('[perf] app_event_service_get_activities_once_get_docs', {
      durationMs: Number((performance.now() - queryStart).toFixed(2)),
      snapshots: querySnapshot?.size || 0,
      fromCache: querySnapshot?.metadata?.fromCache,
      hasPendingWrites: querySnapshot?.metadata?.hasPendingWrites,
      userID,
      eventID,
    });

    return this.parseActivitiesFromQueryDocs(eventID, querySnapshot.docs);
  }

  private async fetchActivitiesOnceByEventsFromServer(
    activityQueries: Query<DocumentData>[],
    userID: string,
    eventIDs: string[],
    queryStart: number,
  ): Promise<Map<string, ActivityInterface[]>> {
    const querySnapshots = await Promise.all(activityQueries.map(q => getDocs(q)));
    const docs = querySnapshots.flatMap(snapshot => snapshot.docs);
    this.logger.info('[perf] app_event_service_get_activities_once_by_events_get_docs', {
      durationMs: Number((performance.now() - queryStart).toFixed(2)),
      snapshots: docs.length,
      queryChunks: activityQueries.length,
      eventCount: eventIDs.length,
      userID,
    });

    return this.parseActivitiesFromQueryDocsByEvent(eventIDs, docs);
  }

  private queryDocsCoverEventIDs(docs: QueryDocumentSnapshot[], eventIDs: string[]): boolean {
    if (!docs.length) {
      return false;
    }

    const eventIDsWithDocs = new Set<string>();
    docs.forEach((queryDocumentSnapshot) => {
      const eventID = `${(queryDocumentSnapshot.data() as Record<string, unknown>).eventID || ''}`.trim();

      if (eventID) {
        eventIDsWithDocs.add(eventID);
      }
    });

    return eventIDs.every(eventID => eventIDsWithDocs.has(eventID));
  }

  private warmActivitiesOnceServerQuery(q: any, userID: string, eventID: string): void {
    const warmStart = performance.now();
    void getDocs(q).then((snapshot) => {
      this.logger.info('[perf] app_event_service_get_activities_once_warm_server', {
        durationMs: Number((performance.now() - warmStart).toFixed(2)),
        snapshots: snapshot?.size || 0,
        fromCache: snapshot?.metadata?.fromCache,
        hasPendingWrites: snapshot?.metadata?.hasPendingWrites,
        userID,
        eventID,
      });
    }).catch((error: any) => {
      this.logger.warn('[perf] app_event_service_get_activities_once_warm_server_failed', {
        durationMs: Number((performance.now() - warmStart).toFixed(2)),
        userID,
        eventID,
        code: error?.code,
        message: error?.message,
      });
    });
  }

  private warmActivitiesOnceByEventsServerQueries(
    activityQueries: Query<DocumentData>[],
    userID: string,
    eventCount: number,
  ): void {
    const warmStart = performance.now();
    void Promise.all(activityQueries.map(q => getDocs(q))).then((snapshots) => {
      const snapshotsCount = snapshots.reduce((count, snapshot) => count + (snapshot?.size || 0), 0);
      this.logger.info('[perf] app_event_service_get_activities_once_by_events_warm_server', {
        durationMs: Number((performance.now() - warmStart).toFixed(2)),
        snapshots: snapshotsCount,
        queryChunks: activityQueries.length,
        eventCount,
        userID,
      });
    }).catch((error: any) => {
      this.logger.warn('[perf] app_event_service_get_activities_once_by_events_warm_server_failed', {
        durationMs: Number((performance.now() - warmStart).toFixed(2)),
        userID,
        eventCount,
        code: error?.code,
        message: error?.message,
      });
    });
  }

  private parseActivitiesFromQueryDocs(eventID: string, docs: QueryDocumentSnapshot[]): ActivityInterface[] {
    const activitySnapshots = docs.map((queryDocumentSnapshot) => ({
      ...(queryDocumentSnapshot.data() as Record<string, unknown>),
      id: queryDocumentSnapshot.id,
    }));

    return this.parseActivitiesFromSnapshots(eventID, activitySnapshots);
  }

  private parseActivitiesFromQueryDocsByEvent(
    eventIDs: string[],
    docs: QueryDocumentSnapshot[],
  ): Map<string, ActivityInterface[]> {
    const activitySnapshotsByEvent = new Map<string, Record<string, unknown>[]>();
    eventIDs.forEach(eventID => activitySnapshotsByEvent.set(eventID, []));

    docs.forEach((queryDocumentSnapshot) => {
      const activitySnapshot: Record<string, unknown> = {
        ...(queryDocumentSnapshot.data() as Record<string, unknown>),
        id: queryDocumentSnapshot.id,
      };

      const eventID = `${activitySnapshot.eventID || ''}`.trim();

      if (!eventID || !activitySnapshotsByEvent.has(eventID)) {
        return;
      }

      activitySnapshotsByEvent.get(eventID)?.push(activitySnapshot);
    });

    const activitiesByEvent = new Map<string, ActivityInterface[]>();
    activitySnapshotsByEvent.forEach((activitySnapshots, eventID) => {
      activitiesByEvent.set(eventID, this.parseActivitiesFromSnapshots(eventID, activitySnapshots));
    });

    return activitiesByEvent;
  }

  private deserializeEventFromDoc(doc: QueryDocumentSnapshot, message: string): AppEventInterface {
    return this.requireFullEvents([this.deserializeEventReadFromDoc(doc, message)])[0];
  }

  private deserializeEventsFromQueryDocs(...args: Parameters<AppEventService['deserializeEventReadsFromQueryDocs']>): AppEventInterface[] {
    return this.requireFullEvents(this.deserializeEventReadsFromQueryDocs(...args));
  }

  private deserializeEventReadFromDoc(
    queryDocumentSnapshot: QueryDocumentSnapshot,
    unknownTypesMessage: string,
    summary = false,
  ): EventRead {
    const eventSnapshot = queryDocumentSnapshot.data();
    const { sanitizedJson, unknownTypes } = EventJSONSanitizer.sanitize(eventSnapshot);

    if (unknownTypes.length > 0) {
      const newUnknownTypes = unknownTypes.filter(type => AppEventService.shouldReportKey(
        AppEventService.reportedUnknownTypes,
        type,
        AppEventService.DEDUPE_TTL_MS,
        AppEventService.DEDUPE_UNKNOWN_TYPES_MAX
      ));

      if (newUnknownTypes.length > 0) {
        this.logger.captureMessage(unknownTypesMessage, { extra: { types: newUnknownTypes, eventID: queryDocumentSnapshot.id } });
      }
    }

    const event: EventRead = summary
      ? new AppEventSummary({ ...sanitizedJson, id: queryDocumentSnapshot.id }, eventSnapshot)
      : normalizePersistedEventMetricSemantics(
        EventImporterJSON.getEventFromJSON(<EventJSONInterface>sanitizedJson).setID(queryDocumentSnapshot.id),
      ) as AppEventInterface;

    // Hydrate with original file(s) info if present
    const rawData = eventSnapshot as any;

    if (rawData.originalFiles) {
      event.originalFiles = rawData.originalFiles;
    }

    if (rawData.originalFile) {
      event.originalFile = rawData.originalFile;
    }

    this.benchmarkAdapter.applyBenchmarkFieldsFromFirestore(event, rawData);

    return event;
  }

  private deserializeEventReadsFromQueryDocs(
    docs: QueryDocumentSnapshot[],
    userID: string,
    perfEventName: string,
    snapshotsCount?: number,
    summary = false,
  ): EventRead[] {
    const deserializeStart = performance.now();

    const events = docs.map((queryDocumentSnapshot) => (
      this.deserializeEventReadFromDoc(queryDocumentSnapshot, 'Unknown Data Types in getEventsOnceBy', summary)
    ));

    this.logger.info(`[perf] ${perfEventName}`, {
      durationMs: Number((performance.now() - deserializeStart).toFixed(2)),
      snapshots: snapshotsCount ?? docs.length,
      userID,
    });

    return events;
  }

  private storeEventQuerySeed(
    queryKey: string,
    docs: QueryDocumentSnapshot[],
    events: EventRead[],
  ): void {
    this.deleteEventQuerySeed(queryKey);

    if (!docs.length || !events.length) {
      return;
    }

    const eventsById = new Map<string, EventRead>();
    const fingerprintsById = new Map<string, string>();
    let storedCount = 0;

    docs.forEach((doc, index) => {
      const event = events[index];

      if (!event) {
        return;
      }

      eventsById.set(doc.id, event);
      fingerprintsById.set(doc.id, this.buildEventDocFingerprint(doc.id, doc.data()));
      storedCount += 1;
    });

    if (!storedCount) {
      return;
    }

    const expiresAt = Date.now() + AppEventService.EVENT_QUERY_SEED_TTL_MS;
    this.eventQuerySeeds.set(queryKey, {
      eventsById,
      fingerprintsById,
      expiresAt,
    });
    this.logger.log('[perf] app_event_service_seed_store', {
      queryKeyDigest: this.buildQueryKeyDigest(queryKey),
      storedCount,
      expiresInMs: AppEventService.EVENT_QUERY_SEED_TTL_MS,
      totalSeedsAfterStore: this.eventQuerySeeds.size,
    });

    const cleanupTimer = setTimeout(() => {
      this.deleteEventQuerySeed(queryKey);
    }, AppEventService.EVENT_QUERY_SEED_TTL_MS);

    this.eventQuerySeedCleanupTimers.set(queryKey, cleanupTimer);
  }

  private consumeEventQuerySeed(queryKey: string | null): EventQuerySeed | null {
    if (!queryKey) {
      return null;
    }

    const seed = this.eventQuerySeeds.get(queryKey) || null;

    if (!seed) {
      this.logger.log('[perf] app_event_service_seed_consume_miss', {
        queryKeyDigest: this.buildQueryKeyDigest(queryKey),
        totalSeedsAvailable: this.eventQuerySeeds.size,
      });

      return null;
    }

    if (seed.expiresAt <= Date.now()) {
      this.logger.log('[perf] app_event_service_seed_consume_expired', {
        queryKeyDigest: this.buildQueryKeyDigest(queryKey),
        seedEventCount: seed.eventsById.size,
      });
      this.deleteEventQuerySeed(queryKey);

      return null;
    }

    this.logger.log('[perf] app_event_service_seed_consume_hit', {
      queryKeyDigest: this.buildQueryKeyDigest(queryKey),
      seedEventCount: seed.eventsById.size,
      seedFingerprintCount: seed.fingerprintsById.size,
    });
    this.deleteEventQuerySeed(queryKey);

    return seed;
  }

  private deleteEventQuerySeed(queryKey: string): void {
    const cleanupTimer = this.eventQuerySeedCleanupTimers.get(queryKey);

    if (cleanupTimer) {
      clearTimeout(cleanupTimer);
      this.eventQuerySeedCleanupTimers.delete(queryKey);
    }

    this.eventQuerySeeds.delete(queryKey);
  }

  private clearEventQuerySeeds(): void {
    for (const cleanupTimer of this.eventQuerySeedCleanupTimers.values()) {
      clearTimeout(cleanupTimer);
    }

    this.eventQuerySeedCleanupTimers.clear();
    this.eventQuerySeeds.clear();
  }

  private _getEventsAndActivities(user: User, whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [], orderByField: string = 'startDate', asc: boolean = false, limitCount: number = 10, startAfterDoc?: any, endBeforeDoc?: any): Observable<EventInterface[]> {
    const q = this.getEventQueryForUser(user, whereClauses, orderByField, asc, limitCount, startAfterDoc, endBeforeDoc);

    return (collectionData(q, { idField: 'id' }) as Observable<any[]>).pipe(
      distinctUntilChanged((p, c) => JSON.stringify(p) === JSON.stringify(c)),
      map((eventSnapshots: any[]) => {
        this.logger.log(`[AppEventService] _getEventsAndActivities emitted ${eventSnapshots?.length || 0} event snapshots for user: ${user.uid}`);

        return eventSnapshots.reduce((events: EventInterface[], eventSnapshot) => {
          const { sanitizedJson, unknownTypes } = EventJSONSanitizer.sanitize(eventSnapshot);

          if (unknownTypes.length > 0) {
            const newUnknownTypes = unknownTypes.filter(type => AppEventService.shouldReportKey(
              AppEventService.reportedUnknownTypes,
              type,
              AppEventService.DEDUPE_TTL_MS,
              AppEventService.DEDUPE_UNKNOWN_TYPES_MAX
            ));

            if (newUnknownTypes.length > 0) {
              this.logger.captureMessage('Unknown Data Types in _getEventsAndActivities', { extra: { types: newUnknownTypes, eventID: eventSnapshot.id } });
            }
          }

          const event: AppEventInterface = normalizePersistedEventMetricSemantics(
            EventImporterJSON.getEventFromJSON(<EventJSONInterface>sanitizedJson)
              .setID(eventSnapshot.id),
          );

          // Hydrate with original file(s) info if present
          const rawData = eventSnapshot as any;

          if (rawData.originalFiles) {
            event.originalFiles = rawData.originalFiles;
          }

          if (rawData.originalFile) {
            event.originalFile = rawData.originalFile;
          }

          this.benchmarkAdapter.applyBenchmarkFieldsFromFirestore(event, rawData);

          events.push(event);

          return events;
        }, []);
      })).pipe(switchMap((events: EventInterface[]) => {
        if (events.length === 0) {
          return of([]);
        }

        return combineLatest(events.map((event) => {
          return this.getActivities(user, event.getID()).pipe(map((activities) => {
            event.addActivities(activities)

            return event;
          }));
        }))
      }));
  }

  private getEventQueryForUser(user: Pick<User, 'uid'>, whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [], orderByField: string = 'startDate', asc: boolean = false, limitCount: number = 10, startAfterDoc?: any, endBeforeDoc?: any) {
    const eventsRef = collection(this.firestore, `users/${user.uid}/events`);
    const constraints: any[] = [];

    // Replicate legacy logic for startDate ordering when filtering
    if (whereClauses.length) {
      whereClauses.forEach(clause => {
        if (clause.fieldPath === 'startDate' && (orderByField !== 'startDate')) {
          constraints.push(orderBy('startDate', 'asc'));
        }
      });
    }

    // Main Sort
    constraints.push(orderBy(orderByField, asc ? 'asc' : 'desc'));

    // Filters
    whereClauses.forEach(clause => {
      constraints.push(where(clause.fieldPath, clause.opStr, clause.value));
    });

    if (limitCount > 0) {
      constraints.push(limit(limitCount));
    }

    if (startAfterDoc) {
      constraints.push(startAfter(startAfterDoc));
    }

    if (endBeforeDoc) {
      constraints.push(endBefore(endBeforeDoc));
    }

    return query(eventsRef, ...constraints);
  }

  // Legacy method kept for other consumers if any (though _getEvents was main one)
  // DEPRECATED and likely broken in original but ported best-effort
  /*
  private getEventCollectionForUser(user: User, where: { fieldPath: string | any, opStr: any, value: any }[] = [], orderBy: string = 'startDate', asc: boolean = false, limit: number = 10, startAfter?: any, endBefore?: any) {
    // ... logic was mixed with query building in Compat.
    // In modular, we just return Query.
    return this.getEventQueryForUser(user, where, orderBy, asc, limit, startAfter, endBefore);
  }
  */

  /**
   * Uses Firestore Aggregation Queries to count events efficiently.
   *
   * Cost Efficiency:
   * - Does NOT read actual documents, only scans the index.
   * - Cost is 1 document read per 1,000 index entries.
   * - Example: 5,000 events = 5 billable reads.
   *
   * @todo Cache this result (e.g., in a Signal or BehaviorSubject) to avoid unnecessary server calls on every navigation.
   */
  public async getEventCount(user: User): Promise<number> {
    return this.getEventCountBy(user);
  }

  public async hasAnyEvent(user: Pick<User, 'uid'>): Promise<boolean> {
    const path = `users/${user.uid}/events`;
    const eventsRef = collection(this.firestore, path);
    const eventsQuery = query(eventsRef, limit(1));
    const snapshot = await getDocs(eventsQuery);

    return !snapshot.empty && snapshot.size > 0;
  }

  public hasAnyActivity(user: User): Promise<boolean> {
    return this.hasAnyEvent(user);
  }

  public watchHasAnyPowerCurveEventForActivityTypes(
    userID: string | null | undefined,
    activityTypes: readonly ActivityTypes[] | null | undefined,
  ): Observable<boolean> {
    const uid = `${userID || ''}`.trim();
    const normalizedActivityTypes = this.normalizeActivityTypeFilter(activityTypes);

    if (!uid || !normalizedActivityTypes.length) {
      return of(false);
    }

    const eventsRef = collection(this.firestore, `users/${uid}/events`);

    const activityTypeChunks = this.chunkValues(
      normalizedActivityTypes,
      AppEventService.FIRESTORE_ARRAY_CONTAINS_ANY_MAX,
    );

    const activityTypeFieldPath = new FieldPath('stats', DataActivityTypes.type);

    const eligibilityQueries = activityTypeChunks.map(activityTypeChunk => (
      collectionData(query(
        eventsRef,
        where(`stats.${POWER_CURVE_STAT_TYPE}`, '!=', null),
        where(activityTypeFieldPath, 'array-contains-any', activityTypeChunk),
        limit(1),
      )) as Observable<unknown[]>
    ).pipe(
      map((events) => (events || []).length > 0),
      catchError((error) => {
        this.logger.warn('[AppEventService] Failed to watch scoped Power Curve eligibility', error);

        return of(false);
      }),
    ));

    return combineLatest(eligibilityQueries).pipe(
      map(results => results.some(Boolean)),
      distinctUntilChanged(),
    );
  }

  private normalizeActivityTypeFilter(
    activityTypes: readonly ActivityTypes[] | null | undefined,
  ): ActivityTypes[] {
    if (!Array.isArray(activityTypes)) {
      return [];
    }

    return [...new Set(activityTypes.filter((activityType): activityType is ActivityTypes => (
      typeof activityType === 'string' && activityType.trim().length > 0
    )))];
  }

  public async getEventCountBy(
    user: User,
    whereClauses: { fieldPath: string | any, opStr: any, value: any }[] = [],
  ): Promise<number> {
    const path = `users/${user.uid}/events`;
    const startedAt = performance.now();
    this.logger.info('[debug] app_event_service_event_count_request_start', {
      path,
      whereClauses: whereClauses.length,
      source: 'server_aggregation',
      localCache: 'skipped_by_getCountFromServer',
    });

    try {
      const eventsRef = collection(this.firestore, path);

      const countQuery = query(
        eventsRef,
        ...whereClauses.map(clause => where(clause.fieldPath, clause.opStr, clause.value)),
      );

      const snapshot = await getCountFromServer(countQuery);
      const count = snapshot.data().count;
      this.logger.info('[debug] app_event_service_event_count_request_success', {
        path,
        whereClauses: whereClauses.length,
        source: 'server_aggregation',
        localCache: 'skipped_by_getCountFromServer',
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
        total: count,
      });

      return count;
    } catch (error: unknown) {
      this.logger.info('[debug] app_event_service_event_count_request_failed', {
        path,
        whereClauses: whereClauses.length,
        source: 'server_aggregation',
        localCache: 'skipped_by_getCountFromServer',
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}
