import { ActivityTypes } from '@sports-alliance/sports-lib';
import type { ScheduledWorkoutV1 } from '@shared/training-plans';
import { buildPlanScheduleMonth, resolvePlanScheduleDate } from './plan-schedule-calendar.helper';

describe('plan schedule calendar', () => {
  const plan = { id: 'plan', startLocalDate: '2026-09-09', endLocalDate: '2026-10-06' };
  const options = { today: '2026-09-12', locale: 'en-US' };

  const workout = (id: string, lifecycle: ScheduledWorkoutV1['lifecycle'] = 'planned', planId: string | null = 'plan'): ScheduledWorkoutV1 => ({
    schemaVersion: 1, id, planId, localDate: '2026-09-12', lifecycle, title: id,
    structure: { version: 1, sport: ActivityTypes.Running, nodes: [] }, revision: 1, createdAtMs: 1, updatedAtMs: 1,
  });

  it('opens today inside the range, otherwise the start; preserves a valid selection', () => {
    expect(resolvePlanScheduleDate(plan, null, options.today)).toBe(options.today);
    expect(resolvePlanScheduleDate(plan, null, '2027-01-01')).toBe(plan.startLocalDate);
    expect(resolvePlanScheduleDate(plan, null, '2026-01-01')).toBe(plan.startLocalDate);
    expect(resolvePlanScheduleDate(plan, '2026-10-01', options.today)).toBe('2026-10-01');
    expect(resolvePlanScheduleDate(plan, '2027-01-01', options.today)).toBe(options.today);
  });

  it('shows inclusive boundaries and empty days, bounds month navigation, and marks today', () => {
    const month = buildPlanScheduleMonth(plan, [], options.today, options);
    expect(month.days).toHaveLength(35);
    expect(month.label).toBe('September 2026');
    expect(month.weekdays.map(day => day.label)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(month.weekStartLabel).toBe('Monday');
    expect(month.previousDate).toBeNull();
    expect(month.nextDate).toBe('2026-10-01');
    expect(month.days.find(day => day.localDate === plan.startLocalDate)).toMatchObject({ boundary: 'Plan starts', inRange: true });
    expect(month.days.find(day => day.localDate === '2026-09-08')).toMatchObject({ inRange: false });
    expect(month.days.find(day => day.localDate === options.today)).toMatchObject({ selected: true, isToday: true, entries: [] });
    const last = buildPlanScheduleMonth(plan, [], '2026-10-01', options);
    expect(last.previousDate).toBe(plan.startLocalDate);
    expect(last.nextDate).toBeNull();
    expect(last.days).toHaveLength(35);
    expect(last.days[0].localDate).toBe('2026-09-28');
    expect(last.days.at(-1)?.localDate).toBe('2026-11-01');
    expect(last.days.find(day => day.localDate === plan.endLocalDate)).toMatchObject({ boundary: 'Plan ends', inRange: true });
    expect(last.days.find(day => day.localDate === '2026-10-07')).toMatchObject({ inRange: false });
    const selectedEnd = buildPlanScheduleMonth(plan, [], plan.endLocalDate, options);
    expect(selectedEnd.days.map(day => day.localDate)).toEqual(last.days.map(day => day.localDate));
    expect(selectedEnd.days.find(day => day.selected)?.localDate).toBe(plan.endLocalDate);
  });

  it('isolates the selected plan, excludes deleted workouts, and retains skipped/multiple workouts without totals', () => {
    const month = buildPlanScheduleMonth(plan, [workout('b'), workout('a', 'skipped'), workout('c'),
      workout('deleted', 'deleted'), workout('standalone', 'planned', null), workout('other', 'planned', 'other')], options.today, options);

    const day = month.days.find(item => item.selected)!;
    expect(day.entries.map(entry => entry.id)).toEqual(['a', 'b', 'c']);
    expect(day.visibleEntries).toHaveLength(2);
    expect(day.overflowCount).toBe(1);
    expect(day.ariaLabel).toContain('3 workouts. 1 skipped.');
    expect(day).not.toHaveProperty('totalDurationSeconds');
  });

  it('keeps wholly out-of-range weeks before a late plan start', () => {
    const late = { ...plan, startLocalDate: '2026-09-29' };
    const month = buildPlanScheduleMonth(late, [], late.startLocalDate, options);
    expect(month.days).toHaveLength(35);
    expect(month.days.find(day => day.localDate === '2026-09-01')).toMatchObject({ inRange: false });
    expect(month.days.find(day => day.localDate === late.startLocalDate)).toMatchObject({
      inRange: true, selected: true, boundary: 'Plan starts',
    });
    expect(month.nextDate).toBe('2026-10-01');
  });

  it('respects Sunday preferences and local dates across DST and leap years', () => {
    const leap = { id: 'plan', startLocalDate: '2024-02-29', endLocalDate: '2024-03-31' };
    const month = buildPlanScheduleMonth(leap, [], '2024-03-15', { ...options, startOfWeek: 0 });
    expect(month.weekdays[0].label).toBe('Sun');
    expect(month.days[0].localDate).toBe('2024-02-25');
    expect(new Set(month.days.map(day => day.localDate)).size).toBe(42);
    expect(month.days.some(day => day.localDate === '2024-02-29')).toBe(true);
    expect(month.days.filter(day => day.inRange)).toHaveLength(32);
  });

  it.each([0, 1, 2, 3, 4, 5, 6])('aligns headers and actual weekends across a year boundary for week start %s', startOfWeek => {
    const year = { id: 'plan', startLocalDate: '2026-12-21', endLocalDate: '2027-01-17' };
    const labels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

    for (const date of ['2026-12-31', '2027-01-01']) {
      const month = buildPlanScheduleMonth(year, [], date, { ...options, startOfWeek });
      expect(month.weekStartLabel).toBe(labels[startOfWeek]);
      expect(month.weekdays.map(day => day.dayOfWeek)).toEqual(Array.from({ length: 7 }, (_, index) => (startOfWeek + index) % 7));
      expect(month.weekdays.map(day => day.isWeekStart)).toEqual([true, false, false, false, false, false, false]);
      expect(month.weekdays.filter(day => day.isWeekend).map(day => day.label).sort()).toEqual(['Sat', 'Sun']);
      month.days.forEach((day, index) => {
        const weekday = month.weekdays[index % 7];
        expect(day.weekday).toBe(weekday.label);
        expect(day.isWeekend).toBe(weekday.isWeekend);
      });

      if (date === '2027-01-01') {
        expect(month.days.find(day => day.localDate === '2027-01-01')?.isWeekend).toBe(false);
        expect(month.days.find(day => day.localDate === '2027-01-02')?.isWeekend).toBe(true);
        expect(month.days.find(day => day.localDate === '2027-01-03')?.isWeekend).toBe(true);
      }
    }
  });

  it.each([undefined, null, -1, 7, 0.5, NaN])('falls back to Monday for absent or invalid week start %s', startOfWeek => {
    const month = buildPlanScheduleMonth(plan, [], options.today, { ...options, startOfWeek });
    expect(month.weekStartLabel).toBe('Monday');
    expect(month.weekdays[0]).toMatchObject({ dayOfWeek: 1, isWeekStart: true, isWeekend: false });
  });

  it('keeps same-day previews in the detail list order, independent of creation time and input order', () => {
    const entries = [{ ...workout('c'), createdAtMs: 1 }, { ...workout('a'), createdAtMs: 3 },
      { ...workout('b'), createdAtMs: 2 }];

    const day = buildPlanScheduleMonth(plan, entries, options.today, options).days.find(item => item.selected)!;
    expect(day.entries.map(entry => entry.id)).toEqual(['a', 'b', 'c']);
    expect(day.visibleEntries.map(entry => entry.id)).toEqual(['a', 'b']);
    expect(day.overflowCount).toBe(1);
    expect(entries.map(entry => entry.id)).toEqual(['c', 'a', 'b']);
  });

  it('navigates every month of a full-year plan in both directions with exact boundary workouts', () => {
    const year = { id: 'plan', startLocalDate: '2026-09-09', endLocalDate: '2027-09-09' };
    const dates = [year.startLocalDate, '2026-12-31', '2027-01-01', year.endLocalDate];
    const entries = dates.map(localDate => ({ ...workout(localDate), localDate }));

    const selections = [year.startLocalDate, '2026-10-01', '2026-11-01', '2026-12-01',
      '2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01', '2027-06-01',
      '2027-07-01', '2027-08-01', '2027-09-01'];

    selections.forEach((selection, index) => {
      const month = buildPlanScheduleMonth(year, entries, selection, options);
      expect(month.previousDate).toBe(selections[index - 1] ?? null);
      expect(month.nextDate).toBe(selections[index + 1] ?? null);
      expect(month.days.length).toBeLessThanOrEqual(42);
      expect(month.days.length % 7).toBe(0);
      expect(new Set(month.days.map(day => day.localDate)).size).toBe(month.days.length);
      expect(month.days.find(day => day.selected)?.localDate).toBe(selection);

      for (const day of month.days) {
        expect(day.inRange).toBe(day.localDate >= year.startLocalDate && day.localDate <= year.endLocalDate);
        expect(day.entries.map(entry => entry.localDate)).toEqual(dates.filter(date => date === day.localDate));
      }
    });
  });

  it('handles a single-day plan and a 366-day cross-year plan without unbounded rendering', () => {
    const single = buildPlanScheduleMonth({ ...plan, endLocalDate: plan.startLocalDate }, [], plan.startLocalDate, options);
    expect(single.days).toHaveLength(35);
    expect(single.days.filter(day => day.inRange)).toHaveLength(1);
    expect(single.days.find(day => day.inRange)?.boundary).toBe('Plan starts and ends');
    expect(single.previousDate).toBeNull();
    expect(single.nextDate).toBeNull();
    const year = buildPlanScheduleMonth({ id: 'plan', startLocalDate: '2026-09-09', endLocalDate: '2027-09-09' }, [], '2026-12-31', options);
    expect(year.days).toHaveLength(35);
    expect(year.nextDate).toBe('2027-01-01');
  });
});
