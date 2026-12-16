import { dayWorkoutDateOffset, dayWorkoutLocalDate } from '../../../shared/day-workout';
import { normalizeTrainingLocalDate } from '../../../shared/training-plans';
import { ASSISTANT_MAX_RESPONSE_CHARS } from '../../../shared/assistant.types';
import { z } from 'zod';
import { TRAINING_READ_OUTPUTS } from '../mcp/training-plans.schemas';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december'];

const MONTH_DATE = new RegExp(`^(${MONTHS.join('|')}) (\\d{1,2}),? (\\d{4})$`, 'iu');
const SCHEDULE_QUERY = /^(?:please )?(?:(?:check|show(?: me)?|list) (?:my |the )?(?:planned|scheduled) workouts|what workouts (?:are|do i have) (?:planned|scheduled)) (?:for|on) (.+?)$/iu;
const MARK_REST = /^(?:please )?(?:mark|set) (.+?) as (?:a )?(?:calendar )?rest day$/iu;
const CHOOSE_WORKOUT = /^which (?:workout|session|ride|run) should (?:i|we) (?:discuss )?(?:extend(?:ing)?|edit(?:ing)?|chang(?:e|ing))$/iu;
const SCHEDULE_FEEDBACK = /^(?:please )?(?:give me feedback (?:on|about)|review) (?:my |the )?schedule(?: without (?:making )?(?:any )?changes)?$/iu;

const scheduledWorkoutReadFields = TRAINING_READ_OUTPUTS.query_planned_workouts_by_date.shape;
const scheduledWorkoutFields = scheduledWorkoutReadFields.workouts.element.shape;

export const simpleCalendarRead = z.object({
  scanComplete: scheduledWorkoutReadFields.scanComplete,
  nextCursor: scheduledWorkoutReadFields.nextCursor,
  workouts: z.array(z.object({ title: scheduledWorkoutFields.title, lifecycle: scheduledWorkoutFields.lifecycle })),
});

interface SimpleCalendarTurn {
  date: string;
  action: 'list' | 'clarify' | 'feedback' | 'mark-rest';
}

function calendarDate(value: string, now: Date, timeZone: string): string | null {
  const date = value.toLowerCase();

  if (date === 'today' || date === 'tomorrow') return dayWorkoutDateOffset(dayWorkoutLocalDate(now, timeZone), date === 'today' ? 0 : 1);
  const monthDate = MONTH_DATE.exec(date);

  const iso = monthDate
    ? `${monthDate[3]}-${String(MONTHS.indexOf(monthDate[1]) + 1).padStart(2, '0')}-${monthDate[2].padStart(2, '0')}`
    : date;

  try { return normalizeTrainingLocalDate(iso); }
  catch { return null; }
}

/** Match bounded single-date Calendar requests. Mixed intents keep the ordinary Assistant flow. */
export function resolveSimpleCalendarTurn(prompt: string, now: Date, timeZone: string): SimpleCalendarTurn | null {
  const text = prompt.trim().replace(/\s+/gu, ' ').replace(/[.!?]$/u, '');
  const rest = MARK_REST.exec(text);

  if (rest) {
    const date = calendarDate(rest[1], now, timeZone);

    return date ? { date, action: 'mark-rest' } : null;
  }

  const [query, followup, ...extra] = text.split(/[.!?] +/u);
  const action = !followup ? 'list' : CHOOSE_WORKOUT.test(followup) ? 'clarify' : SCHEDULE_FEEDBACK.test(followup) ? 'feedback' : null;

  if (extra.length || !action) return null;
  const schedule = SCHEDULE_QUERY.exec(query.replace(/ using (?:my|the) (?:local )?time zone$/iu, ''));

  if (!schedule) return null;
  const date = calendarDate(schedule[1], now, timeZone);

  return date ? { date, action } : null;
}

type SimpleCalendarRead = z.infer<typeof simpleCalendarRead>;

export function calendarScanComplete(result: SimpleCalendarRead): boolean {
  return result.scanComplete && result.nextCursor === null;
}

export function formatSimpleCalendarReply(request: SimpleCalendarTurn, result: SimpleCalendarRead): string {
  const complete = calendarScanComplete(result);

  const titles = result.workouts.map(row => {
    const label = row.title.replace(/[\r\n\t]/gu, ' ')
      .replace(/</gu, '&lt;').replace(/([\\`*_{}[\]()#+.!|>~-])/gu, '\\$1');

    return `- “${label}”${row.lifecycle === 'skipped' ? ' (skipped)' : ''}`;
  });

  if (!titles.length) {
    return complete ? `You have no planned workouts for ${request.date}.`
      : `I couldn’t finish checking planned workouts for ${request.date}. No workouts appeared in the portion I checked.`;
  }

  const heading = `Planned workouts for ${request.date}:\n\n`;
  const followup = request.action === 'clarify' ? '\n\nWhich workout would you like to discuss?' : '';
  const suffix = complete ? '' : '\n\nThis calendar read is incomplete. More workouts may exist.';
  const available = ASSISTANT_MAX_RESPONSE_CHARS - heading.length - followup.length - suffix.length - 40;
  const lines: string[] = [];
  let length = 0;

  for (const line of titles) {
    if (length + line.length + 1 > available) break;
    lines.push(line);
    length += line.length + 1;
  }

  return `${heading}${lines.join('\n')}${lines.length < titles.length ? '\n\nMore workouts are listed in Calendar.' : ''}${suffix}${followup}`;
}
