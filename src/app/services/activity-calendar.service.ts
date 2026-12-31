import { inject, Injectable } from '@angular/core';
import { getEventTags } from '@shared/event-tags';
import type { AppEventInterface } from '@shared/app-event.interface';
import {
  ActivityTypesHelper,
  DataActivityTypes,
  DataAscent,
  DataDescent,
  DataDistance,
  DataDuration,
  type ActivityTypes,
  type EventInterface,
  type User,
} from '@sports-alliance/sports-lib';
import { map, Observable, of, startWith, tap, timeout } from 'rxjs';
import type { ActivityCalendarQueryWindow } from '../helpers/activity-calendar.helper';
import {
  DASHBOARD_FORM_LEGACY_TRAINING_STRESS_SCORE_TYPE,
  DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
} from '../helpers/dashboard-form.helper';
import { isNormalActivityEvent } from '../helpers/normal-activity-event.helper';
import { AppEventService, type EventDocumentData } from './app.event.service';

@Injectable({ providedIn: 'root' })
export class ActivityCalendarService {
  static readonly SUMMARY_EVENT_LIMIT = 1000;
  static readonly SUMMARY_READ_TIMEOUT_MS = 30_000;
  private static readonly CACHE_TTL_MS = 5 * 60 * 1000;
  private static readonly CACHE_MAX_ENTRIES = 12;
  private readonly eventService = inject(AppEventService);
  private readonly eventCache = new Map<string, { events: EventInterface[]; expiresAt: number }>();

  /** One lookahead record distinguishes a complete calendar period from an observed subtotal. */
  watchSummaryEvents(user: User, window: ActivityCalendarQueryWindow): Observable<{ events: EventInterface[]; complete: boolean }> {
    if (!user?.uid || !Number.isFinite(window?.startMs) || !Number.isFinite(window?.endExclusiveMs)
      || window.endExclusiveMs <= window.startMs) throw new Error('A valid owner and calendar range are required.');

    return this.eventService.watchEventDocumentsBy(user, [
      { fieldPath: 'startDate', opStr: '>=', value: window.startMs },
      { fieldPath: 'startDate', opStr: '<', value: window.endExclusiveMs },
    ], 'startDate', true, ActivityCalendarService.SUMMARY_EVENT_LIMIT + 1, { waitForServer: true }).pipe(
      timeout({ first: ActivityCalendarService.SUMMARY_READ_TIMEOUT_MS }),
      map(documents => {
        const normal = documents.slice(0, ActivityCalendarService.SUMMARY_EVENT_LIMIT).filter(isNormalActivityEvent);
        const events = normal.map(toActivityCalendarEvent).filter((event): event is EventInterface => !!event);

        return { events, complete: documents.length <= ActivityCalendarService.SUMMARY_EVENT_LIMIT && events.length === normal.length };
      }),
    );
  }

  watchEvents(
    user: User | null | undefined,
    window: ActivityCalendarQueryWindow | null | undefined,
    options?: { waitForServer: boolean },
  ): Observable<EventInterface[]> {
    if (
      !user?.uid
      || !window
      || !Number.isFinite(window.startMs)
      || !Number.isFinite(window.endExclusiveMs)
      || window.endExclusiveMs <= window.startMs
    ) {
      return of([]);
    }

    const cacheKey = `${user.uid}:${window.startMs}:${window.endExclusiveMs}`;
    const cachedEvents = options?.waitForServer ? null : this.readCachedEvents(cacheKey);

    const events$ = this.eventService.watchEventDocumentsBy(user, [{
      fieldPath: 'startDate',
      opStr: '>=',
      value: window.startMs,
    }, {
      fieldPath: 'startDate',
      opStr: '<',
      value: window.endExclusiveMs,
    }], 'startDate', true, 0, ...(options ? [options] as const : [])).pipe(
      map(documents => [...(documents || [])]
        .filter(isNormalActivityEvent)
        .map(toActivityCalendarEvent)
        .filter((event): event is EventInterface => !!event)
        .sort((left, right) => resolveStartTime(left) - resolveStartTime(right))),
      tap(events => this.cacheEvents(cacheKey, events)),
    );

    return cachedEvents ? events$.pipe(startWith(cachedEvents)) : events$;
  }

  private readCachedEvents(cacheKey: string): EventInterface[] | null {
    const cached = this.eventCache.get(cacheKey);

    if (!cached) {
      return null;
    }

    if (cached.expiresAt <= Date.now()) {
      this.eventCache.delete(cacheKey);

      return null;
    }

    this.eventCache.delete(cacheKey);
    this.eventCache.set(cacheKey, cached);

    return cached.events;
  }

  private cacheEvents(cacheKey: string, events: EventInterface[]): void {
    this.eventCache.delete(cacheKey);
    this.eventCache.set(cacheKey, {
      events,
      expiresAt: Date.now() + ActivityCalendarService.CACHE_TTL_MS,
    });

    while (this.eventCache.size > ActivityCalendarService.CACHE_MAX_ENTRIES) {
      const oldestKey = this.eventCache.keys().next().value;

      if (!oldestKey) {
        break;
      }

      this.eventCache.delete(oldestKey);
    }
  }
}

function toActivityCalendarEvent(document: EventDocumentData): EventInterface | null {
  const id = `${document.id || ''}`.trim();
  const startDate = resolveDate(document.startDate);

  if (!id || !startDate) {
    return null;
  }

  const stats = isRecord(document.stats) ? document.stats : {};

  const statValues: Record<string, number | null> = {
    [DataDuration.type]: resolveNonNegativeStatValue(stats[DataDuration.type]),
    [DataDistance.type]: resolveNonNegativeStatValue(stats[DataDistance.type]),
    [DataAscent.type]: resolveNonNegativeStatValue(stats[DataAscent.type]),
    [DataDescent.type]: resolveNonNegativeStatValue(stats[DataDescent.type]),
    [DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE]: resolveNonNegativeStatValue(
      stats[DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE],
    ),
    [DASHBOARD_FORM_LEGACY_TRAINING_STRESS_SCORE_TYPE]: resolveNonNegativeStatValue(
      stats[DASHBOARD_FORM_LEGACY_TRAINING_STRESS_SCORE_TYPE],
    ),
  };

  const activityTypes = resolveActivityTypes(stats[DataActivityTypes.type]);
  const name = typeof document.name === 'string' ? document.name : '';
  const description = typeof document.description === 'string' ? document.description : null;

  // The Calendar API historically returns this read-only projection as EventInterface;
  // it deliberately omits mutation/serialization methods and rich Sports Lib hydration.
  return {
    name,
    description,
    tags: getEventTags({ tags: document.tags, benchmarkReviewTags: document.benchmarkReviewTags }),
    startDate,
    getID: () => id,
    // Summary events are not serializable Sports Lib events. Retain source fields for load validation.
    endDate: resolveDate(document.endDate) ?? undefined,
    stats,
    getActivities: () => [],
    getStat: (type) => {
      const value = statValues[type];
      return value === null || value === undefined ? null : { getValue: () => value };
    },
    getActivityTypesAsArray: () => activityTypes,
    getActivityTypesAsString: () => activityTypes.join(', '),
  } as unknown as AppEventInterface;
}

function resolveDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }

  if (typeof value === 'number' || typeof value === 'string') {
    const parsed = new Date(value);

    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }

  if (value && typeof (value as { toDate?: () => unknown }).toDate === 'function') {
    const parsed = (value as { toDate: () => unknown }).toDate();

    return parsed instanceof Date && Number.isFinite(parsed.getTime()) ? parsed : null;
  }

  return null;
}

function resolveNonNegativeStatValue(value: unknown): number | null {
  const candidate = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>).value
      ?? (value as Record<string, unknown>).rawValue
      ?? (value as Record<string, unknown>)._value
    : value;

  if (candidate === null || candidate === undefined || candidate === '') {
    return null;
  }

  const numericValue = Number(candidate);

  return Number.isFinite(numericValue) && numericValue >= 0 ? numericValue : null;
}

function resolveActivityTypes(value: unknown): ActivityTypes[] {
  const values = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];

  const activityTypes = values
    .map(activityType => ActivityTypesHelper.resolveActivityType(activityType))
    .filter((activityType): activityType is ActivityTypes => !!activityType);

  return [...new Set(activityTypes)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function resolveStartTime(event: EventInterface): number {
  const value = (event as { startDate?: unknown } | null)?.startDate;

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : Number.POSITIVE_INFINITY;
  }

  if (typeof value === 'number' || typeof value === 'string') {
    const parsed = new Date(value).getTime();

    return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
  }

  return Number.POSITIVE_INFINITY;
}
