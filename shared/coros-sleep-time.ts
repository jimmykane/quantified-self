import { MAX_SLEEP_TIMEZONE_OFFSET_SECONDS, SLEEP_PROVIDERS, type SleepSession } from './sleep';

export const COROS_SLEEP_TIME_LOOKAHEAD_MS = MAX_SLEEP_TIMEZONE_OFFSET_SECONDS * 1000;

export type CorosSleepTiming = Pick<SleepSession, 'sleepDate' | 'startTimeMs' | 'endTimeMs' | 'timezoneOffsetSeconds' | 'isNap'> & {
  source: Pick<SleepSession['source'], 'provider' | 'sourceSessionKey' | 'receivedAtMs'>;
};

const LOCAL_TIMESTAMP = '\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,3})?)?';
const COROS_LOCAL_SESSION_KEY = new RegExp(`^(\\d{8}):(${LOCAL_TIMESTAMP}):(${LOCAL_TIMESTAMP})$`);
const DAY_MS = 86_400_000;

/** A missing offset alone is insufficient: older COROS records may have explicit timestamp suffixes. */
export function hasUnresolvedCorosSleepTime(session: CorosSleepTiming): boolean {
  if (session.source?.provider !== SLEEP_PROVIDERS.COROSAPI || session.isNap || session.timezoneOffsetSeconds != null) return false;
  const match = COROS_LOCAL_SESSION_KEY.exec(session.source.sourceSessionKey || '');

  if (!match || `${match[1].slice(0, 4)}-${match[1].slice(4, 6)}-${match[1].slice(6, 8)}` !== session.sleepDate) return false;
  const nominal = (value: string) => Date.parse(`${value.replace(' ', 'T')}Z`);

  return Number.isSafeInteger(session.startTimeMs) && Number.isSafeInteger(session.endTimeMs)
    && session.endTimeMs > session.startTimeMs && session.endTimeMs - session.startTimeMs <= DAY_MS
    && nominal(match[2]) === session.startTimeMs && nominal(match[3]) === session.endTimeMs;
}

function formatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
}

function wallClockMs(format: Intl.DateTimeFormat, epochMs: number): number {
  const parts = Object.fromEntries(format.formatToParts(new Date(epochMs)).map(part => [part.type, Number(part.value)]));

  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, ((epochMs % 1000) + 1000) % 1000);
}

function unambiguousInstant(format: Intl.DateTimeFormat, nominalMs: number): number | null {
  // Probe both sides of the date to discover offsets around daylight-saving transitions.
  const offsets = new Set([-DAY_MS, 0, DAY_MS].map(delta => {
    const probe = nominalMs + delta;

    return wallClockMs(format, probe) - probe;
  }));

  const candidates = [...offsets].flatMap(offset => {
    const candidate = nominalMs - offset;

    return wallClockMs(format, candidate) === nominalMs ? [candidate] : [];
  });

  return candidates.length === 1 ? candidates[0] : null;
}

/** Interpret provider-local timestamps using a supplied zone. Ambiguous/gap times and changes in duration need explicit evidence. */
export function resolveCorosSleepWallClock(session: CorosSleepTiming, timeZone: string): Pick<CorosSleepTiming, 'startTimeMs' | 'endTimeMs' | 'timezoneOffsetSeconds'> | null {
  if (!hasUnresolvedCorosSleepTime(session)) return null;

  try {
    const format = formatter(timeZone);
    const startTimeMs = unambiguousInstant(format, session.startTimeMs);
    const endTimeMs = unambiguousInstant(format, session.endTimeMs);

    if (startTimeMs === null || endTimeMs === null || endTimeMs - startTimeMs !== session.endTimeMs - session.startTimeMs) return null;
    const timezoneOffsetSeconds = (session.endTimeMs - endTimeMs) / 1000;

    if (Math.abs(timezoneOffsetSeconds) > MAX_SLEEP_TIMEZONE_OFFSET_SECONDS) return null;

    return { startTimeMs, endTimeMs, timezoneOffsetSeconds };
  } catch {
    return null;
  }
}

/** Current-day display/readiness may use the viewer's zone for an already completed provider-local night. Historical records retain their original timing. */
export function resolveCurrentCorosSleepSession<T extends CorosSleepTiming>(session: T, nowMs: number, timeZone: string): T {
  const receipt = session.source?.receivedAtMs;

  if (receipt == null || !Number.isSafeInteger(receipt) || receipt > nowMs || !hasUnresolvedCorosSleepTime(session)) return session;

  try {
    const format = formatter(timeZone);
    const localDate = (timeMs: number) => new Date(wallClockMs(format, timeMs)).toISOString().slice(0, 10);

    if (localDate(nowMs) !== session.sleepDate || localDate(receipt) !== session.sleepDate) return session;
    const timing = resolveCorosSleepWallClock(session, timeZone);

    if (!timing || timing.endTimeMs > receipt) return session;

    // The viewer's zone is read-time context, not a confirmed provider offset. Keep provenance unknown.
    return { ...session, startTimeMs: timing.startTimeMs, endTimeMs: timing.endTimeMs };
  } catch {
    return session;
  }
}
