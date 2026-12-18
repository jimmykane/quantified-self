import { describe, expect, it } from 'vitest';
import { calendarScanComplete, formatSimpleCalendarReply, resolveSimpleCalendarTurn } from './calendar-turn';

const now = new Date('2026-11-26T23:30:00Z');
const timeZone = 'Europe/Amsterdam';

describe('specific Calendar turns', () => {
  it('resolves today and tomorrow using the user’s calendar day', () => {
    expect(resolveSimpleCalendarTurn('Check my planned workouts for today using my local time zone.', now, timeZone))
      .toEqual({ date: '2026-11-27', action: 'list' });
    expect(resolveSimpleCalendarTurn('Mark tomorrow as a Calendar rest day.', now, timeZone))
      .toEqual({ date: '2026-11-28', action: 'mark-rest' });
    expect(resolveSimpleCalendarTurn('Check my planned workouts for today. Give me feedback on the schedule without making any changes.', now, timeZone))
      .toEqual({ date: '2026-11-27', action: 'feedback' });
  });

  it.each([
    'Mark February 31, 2026 as a rest day.',
    'Should I mark tomorrow as a rest day?',
    'Mark tomorrow as a rest day, then send my workout.',
    'Check my planned workouts for today. Then mark the date as a rest day.',
    'Check my planned workouts for today. Give me feedback on the schedule based on my sleep and readiness.',
    'Check my planned workouts for today. Review my schedule. Then add a run.',
  ])('leaves mixed, invalid and indirect requests to general routing: %s', prompt => {
    expect(resolveSimpleCalendarTurn(prompt, now, timeZone)).toBeNull();
  });

  it('qualifies empty and paginated reads and quotes each returned title', () => {
    const request = { date: '2026-11-27', action: 'list' as const };
    const incomplete = { scanComplete: false, nextCursor: null, workouts: [] };
    expect(formatSimpleCalendarReply(request, incomplete)).toContain('the portion I checked');
    const workouts = [{ title: 'Workout <A>', lifecycle: 'planned' as const }, { title: 'Easy run', lifecycle: 'planned' as const }];
    const page = { scanComplete: true, nextCursor: 'more', workouts };
    expect(calendarScanComplete(page)).toBe(false);
    const answer = formatSimpleCalendarReply(request, page);
    expect(answer).toContain('Workout &lt;A\\>');
    expect(answer).toContain('“Easy run”');
    expect(answer).toContain('More workouts may exist');
  });
});
