import { describe, expect, it, vi, afterEach } from 'vitest';
import { ActivityTypes, DateRanges, DaysOfTheWeek } from '@sports-alliance/sports-lib';
import { CompatibleTrainingActivityTypes } from '@shared/activity-type-compatibility';
import {
  AppDashboardTileEventFilterRange,
} from '../models/app-user.interface';
import {
  DASHBOARD_TILE_EVENT_RANGE_OPTIONS,
  dashboardTileEventRangeDays,
  cloneDashboardTileEventFilters,
  eventMatchesDashboardActivityTypes,
  filterDashboardTileEventsByActivityTypes,
  normalizeActivityTypes,
  normalizeDashboardEventTableFilters,
  normalizeDashboardTileEventFilters,
  navigateDashboardTileEventWindow,
  resolveDashboardTileEventWindow,
  resolveLegacyDashboardTileEventFilterRange,
  resolveDashboardEventTableRange,
  resolveDashboardEventTableNavigation,
} from './dashboard-tile-event-filters.helper';

function makeEvent(activityTypes: ActivityTypes[]): any {
  return {
    getActivityTypesAsArray: () => [...activityTypes],
  };
}

describe('dashboard-tile-event-filters.helper', () => {
  it('preserves explicitly saved custom calendar dates across timezone changes', () => {
    const original = process.env.TZ;

    try {
      process.env.TZ = 'Europe/Helsinki';

      const saved = { dateRange: DateRanges.custom, startDate: +new Date(2026, 9, 30), endDate: +new Date(2026, 10, 2, 23, 59, 59, 999),
        rangeNavigation: { preset: 'custom' as const, anchor: null, customDates: { startDate: '2026-10-30', endDate: '2026-11-02' } } };

      process.env.TZ = 'America/New_York';
      expect(resolveDashboardEventTableRange(normalizeDashboardEventTableFilters(saved)))
        .toEqual({ start: new Date(2026, 9, 30), end: new Date(2026, 10, 3) });
    } finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; }
  });
  it('restores fixed table windows and keeps live 90-day windows moving independently of stored date bounds', () => {
    const historical = { dateRange: DateRanges.custom, rangeNavigation: { preset: 'month' as const, anchor: '2026-10-11' } };
    expect(resolveDashboardEventTableRange(historical, new Date(2026, 10, 10))).toEqual({ start: new Date(2026, 8, 12), end: new Date(2026, 9, 12) });
    const live = { dateRange: DateRanges.custom, rangeNavigation: { preset: 'quarter' as const, anchor: null } };
    expect(resolveDashboardEventTableRange(live, new Date(2026, 10, 10))?.end).toEqual(new Date(2026, 10, 11));
    expect(resolveDashboardEventTableRange(live, new Date(2026, 10, 11))?.end).toEqual(new Date(2026, 10, 12));
    expect(normalizeDashboardEventTableFilters(historical).rangeNavigation).toEqual(historical.rangeNavigation);
  });
  it('restores legacy last-period choices and distinguishes them from inclusive custom ranges', () => {
    expect(resolveDashboardEventTableNavigation({ dateRange: DateRanges.lastWeek }, new Date(2026, 10, 10), 0))
      .toEqual({ preset: 'calendar-week', anchor: '2026-11-01' });
    expect(resolveDashboardEventTableRange({ dateRange: DateRanges.custom, startDate: +new Date(2026, 10, 2), endDate: +new Date(2026, 10, 9) }))
      .toEqual({ start: new Date(2026, 10, 2), end: new Date(2026, 10, 10) });
    expect(normalizeDashboardEventTableFilters({ dateRange: DateRanges.thisWeek, rangeNavigation: { preset: 'all', anchor: null } }).rangeNavigation).toBeUndefined();
  });
  it('ignores stale navigation metadata when a legacy client changes the selected date preset', () => {
    const saved = { dateRange: DateRanges.thisWeek, rangeNavigation: { preset: 'quarter' as const, anchor: null } };
    expect(normalizeDashboardEventTableFilters(saved).rangeNavigation).toBeUndefined();
    expect(resolveDashboardEventTableNavigation(saved)).toEqual({ preset: 'calendar-week', anchor: null });
    expect(resolveDashboardEventTableRange(saved, new Date(2026, 10, 10)))
      .toEqual({ start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('normalizes missing tile filters to 90d and all activities', () => {
    expect(normalizeDashboardTileEventFilters(null)).toEqual({
      range: '90d',
      activityTypes: [],
    });
  });

  it('maps legacy All dashboard ranges to 1y for tile migration', () => {
    expect(resolveLegacyDashboardTileEventFilterRange(DateRanges.all)).toBe('1y');
  });

  it('resolves duration windows for rolling ranges', () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);

    const cases: Array<[AppDashboardTileEventFilterRange, number]> = [
      ['7d', 7],
      ['14d', 14],
      ['30d', 30],
      ['90d', 90],
      ['1y', 365],
      ['2y', 365 * 2],
      ['3y', 365 * 3],
      ['4y', 365 * 4],
    ];

    cases.forEach(([range, days]) => {
      const window = resolveDashboardTileEventWindow({ range, activityTypes: [] }, DaysOfTheWeek.Monday, null, nowMs);
      expect(window).toEqual({
        range,
        startMs: nowMs - (days * 24 * 60 * 60 * 1000),
        endMs: nowMs,
      });
      expect(dashboardTileEventRangeDays(range)).toBe(days);
    });
  });

  it('keeps tile range menu labels separate from button and mobile labels', () => {
    expect(DASHBOARD_TILE_EVENT_RANGE_OPTIONS).toEqual(expect.arrayContaining([
      expect.objectContaining({ range: 'thisWeek', label: 'This week', buttonLabel: 'Week', shortLabel: 'W' }),
      expect.objectContaining({ range: 'thisMonth', label: 'This month', buttonLabel: 'Month', shortLabel: 'M' }),
      expect.objectContaining({ range: 'lastMonth', label: 'Last month', buttonLabel: 'Last month', shortLabel: 'Last mo' }),
      expect.objectContaining({ range: '7d', label: 'Last 7 days', buttonLabel: '7d', shortLabel: '7d' }),
      expect.objectContaining({ range: '90d', label: '90d', buttonLabel: '90d', shortLabel: '90d' }),
    ]));
  });

  it('resolves this week and this month as bounded current calendar windows', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-30T12:00:00.000Z'));

    const weekWindow = resolveDashboardTileEventWindow({ range: 'thisWeek', activityTypes: [] }, DaysOfTheWeek.Monday);
    const monthWindow = resolveDashboardTileEventWindow({ range: 'thisMonth', activityTypes: [] }, DaysOfTheWeek.Monday);

    expect(weekWindow.startMs).toBe(new Date('2026-04-27T00:00:00.000').getTime());
    expect(weekWindow.endMs).toBe(new Date('2026-05-03T23:59:59.999').getTime());
    expect(monthWindow.startMs).toBe(new Date('2026-04-01T00:00:00.000').getTime());
    expect(monthWindow.endMs).toBe(new Date('2026-05-01T00:00:00.000').getTime());
  });

  it('returns an unbounded window for all', () => {
    expect(resolveDashboardTileEventWindow({ range: 'all', activityTypes: [] })).toEqual({
      range: 'all',
      startMs: null,
      endMs: null,
    });
  });

  it.each([
    ['2026-01-15T12:00:00', '2025-12-01T00:00:00', '2025-12-31T23:59:59.999'],
    ['2024-03-15T12:00:00', '2024-02-01T00:00:00', '2024-02-29T23:59:59.999'],
    ['2026-03-15T12:00:00', '2026-02-01T00:00:00', '2026-02-28T23:59:59.999'],
    ['2026-04-15T12:00:00', '2026-03-01T00:00:00', '2026-03-31T23:59:59.999'],
    ['2026-11-15T12:00:00', '2026-10-01T00:00:00', '2026-10-31T23:59:59.999'],
  ])('resolves last month from %s using complete local calendar boundaries', (now, start, end) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));

    expect(resolveDashboardTileEventWindow({ range: 'lastMonth' }, DaysOfTheWeek.Monday)).toEqual({
      range: 'lastMonth',
      startMs: new Date(start).getTime(),
      endMs: new Date(end).getTime(),
    });
    expect(dashboardTileEventRangeDays('lastMonth')).toBeNull();
    expect(navigateDashboardTileEventWindow({ range: 'lastMonth' }, 'older', null)).toBeNull();
  });

  it('navigates rolling seven-day windows and returns to the latest window', () => {
    const nowMs = Date.UTC(2026, 3, 30, 12);
    const weekMs = 7 * 24 * 60 * 60 * 1000;
    const filters = { range: '7d' as const };
    const olderAnchor = navigateDashboardTileEventWindow(filters, 'older', null, nowMs);

    expect(olderAnchor).toBe(nowMs - weekMs);
    expect(resolveDashboardTileEventWindow(filters, DaysOfTheWeek.Monday, olderAnchor, nowMs)).toEqual({
      range: '7d', startMs: nowMs - 2 * weekMs, endMs: nowMs - weekMs,
    });
    expect(navigateDashboardTileEventWindow(filters, 'newer', olderAnchor, nowMs)).toBeNull();
  });

  it.each(['7d', 'lastMonth'] as const)('preserves the saved %s range and activity selection when cloning', range => {
    const saved = JSON.parse(JSON.stringify({ range, activityTypes: [ActivityTypes.Hiking] }));

    expect(cloneDashboardTileEventFilters(saved)).toEqual(saved);
  });

  it('migrates legacy seven-day and last-month selections to their exact ranges', () => {
    expect(resolveLegacyDashboardTileEventFilterRange(DateRanges.lastSevenDays)).toBe('7d');
    expect(resolveLegacyDashboardTileEventFilterRange(DateRanges.lastMonth)).toBe('lastMonth');
    expect(resolveLegacyDashboardTileEventFilterRange(DateRanges.lastThirtyDays)).toBe('30d');
  });

  it('migrates custom windows of up to seven days to 7d and longer windows to 14d', () => {
    const startMs = Date.UTC(2026, 3, 1);
    const dayMs = 24 * 60 * 60 * 1000;

    expect(resolveLegacyDashboardTileEventFilterRange(DateRanges.custom, startMs, startMs + 7 * dayMs)).toBe('7d');
    expect(resolveLegacyDashboardTileEventFilterRange(DateRanges.custom, startMs, startMs + 8 * dayMs)).toBe('14d');
  });

  it('filters activities only when activity filters are selected', () => {
    const running = makeEvent([ActivityTypes.Running]);
    const cycling = makeEvent([ActivityTypes.Cycling]);
    const events = [running, cycling];

    expect(filterDashboardTileEventsByActivityTypes(events, [])).toEqual(events);
    expect(filterDashboardTileEventsByActivityTypes(events, [ActivityTypes.Cycling])).toEqual([cycling]);
  });

  it('normalizes activity lists and ignores invalid values', () => {
    expect(normalizeActivityTypes([
      ActivityTypes.Running,
      ActivityTypes.Running,
      'not-valid' as ActivityTypes,
    ])).toEqual([ActivityTypes.Running]);
  });

  it.each(Object.values(CompatibleTrainingActivityTypes))('retains the exact saved %s filter before the catalog upgrade', sport => {
    const filters = { range: '30d' as const, activityTypes: [sport, sport, 'not-valid' as ActivityTypes] };
    expect(normalizeDashboardTileEventFilters(filters)).toEqual({ range: '30d', activityTypes: [sport] });
    expect(cloneDashboardTileEventFilters(filters)?.activityTypes).toEqual([sport]);
    expect(normalizeDashboardEventTableFilters({ activityTypes: [sport] }).activityTypes).toEqual([sport]);
  });

  it('matches specific saved filters exactly instead of silently falling back to all activities', () => {
    const roadRunning = makeEvent([CompatibleTrainingActivityTypes.RoadRunning]);
    const running = makeEvent([ActivityTypes.Running]);
    const cycling = makeEvent([ActivityTypes.Cycling]);
    expect(filterDashboardTileEventsByActivityTypes([roadRunning, running, cycling], [CompatibleTrainingActivityTypes.RoadRunning]))
      .toEqual([roadRunning]);
    expect(filterDashboardTileEventsByActivityTypes([roadRunning, running, cycling], [ActivityTypes.Running])).toEqual([running]);
  });

  it('matches event activity types defensively', () => {
    expect(eventMatchesDashboardActivityTypes({} as any, [ActivityTypes.Running])).toBe(false);
    expect(eventMatchesDashboardActivityTypes(makeEvent([ActivityTypes.Running]), [ActivityTypes.Running])).toBe(true);
    expect(eventMatchesDashboardActivityTypes(makeEvent([ActivityTypes.Running]), [])).toBe(true);
  });

  it('normalizes invalid event table date ranges to this week by default', () => {
    expect(normalizeDashboardEventTableFilters({ dateRange: 999 }).dateRange).toBe(DateRanges.thisWeek);
  });

  it('preserves explicit legacy event table all range', () => {
    expect(normalizeDashboardEventTableFilters(null, { dateRange: DateRanges.all }).dateRange).toBe(DateRanges.all);
  });

  it('clones tile event filter activity arrays', () => {
    const original = { range: '90d' as const, activityTypes: [ActivityTypes.Running] };
    const cloned = cloneDashboardTileEventFilters(original);

    expect(cloned).toEqual(original);
    expect(cloned).not.toBe(original);
    expect(cloned?.activityTypes).not.toBe(original.activityTypes);
  });

  it('normalizes malformed tile filters while cloning', () => {
    expect(cloneDashboardTileEventFilters({
      range: 'legacy' as AppDashboardTileEventFilterRange,
      activityTypes: ['not-valid' as ActivityTypes, ActivityTypes.Cycling],
    })).toEqual({
      range: '90d',
      activityTypes: [ActivityTypes.Cycling],
    });
  });
});
